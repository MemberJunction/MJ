import { IsAnonymousUserIdentity, IsSystemUserIdentity, ResolvePublicOperationError, IsClientSafeRefusal, MarkClientSafeRefusal, EntityInfo, IMetadataProvider, LogError, LogStatus, Metadata, RLSSessionContext, UserInfo } from "@memberjunction/core";
import { setupSQLServerClient, SQLServerProviderConfigData } from "@memberjunction/sqlserver-dataprovider";
import { DiscoverMJConfig, LoadDynamicPackages } from "@memberjunction/dynamic-packages";
import { UserCache } from "@memberjunction/generic-database-provider";
import { GetAPIKeyEngine } from "@memberjunction/api-keys";
import express, { Request, Response, NextFunction } from 'express';
import sql from 'mssql';
import { z } from "zod";
import { configInfo, dbDatabase, dbHost, dbPassword, dbPort, dbUsername, dbInstanceName, dbTrustServerCertificate, a2aServerSettings } from './config.js';
import type { OperationResult } from './EntityOperations.js';
import { AIEngine } from "@memberjunction/aiengine";
import { MJAIAgentEntityExtended } from "@memberjunction/ai-core-plus";
import { randomUUID } from "crypto";
import { ShutdownRegistry } from "@memberjunction/global";
import { CreateA2ATaskStore, DurableEntityA2ATaskStore, RESUBSCRIBE_STALE_AFTER_MS, TERMINAL_STATUSES, Task, TaskStatus, Message, Artifact } from "./TaskStore.js";
import { AgentCard, AgentCardAgentCapability, AgentCardEntityCapability, BuildAgentCard, ResolveAgentCardIdentity } from "./AgentCard.js";
import { CreateTaskOperations } from "./TaskOperations.js";
import { HandleTaskSend, TASK_NOT_FOUND_MESSAGE, TASK_NOT_SAVED_MESSAGE, type TaskSendOutcome, type TaskSendRequest } from "./TaskSend.js";

// A2A Server Configuration
const a2aServerPort = a2aServerSettings?.port || 3200;

// Database Configuration
const poolConfig: sql.config = {
    server: dbHost,
    port: dbPort,
    user: dbUsername,
    password: dbPassword,
    database: dbDatabase,
    requestTimeout: configInfo.databaseSettings.requestTimeout,
    connectionTimeout: configInfo.databaseSettings.connectionTimeout,
    options: {
        encrypt: true,
        enableArithAbort: true,
        trustServerCertificate: dbTrustServerCertificate === 'Y'
    },
};

if (dbInstanceName !== null && dbInstanceName !== undefined && dbInstanceName.trim().length > 0) {
    poolConfig.options!.instanceName = dbInstanceName;
}

// In-process by default; `a2aServerSettings.taskStoreMode: 'entity'` opts into the durable `MJ: Tasks` store,
// which needs every A2A caller to hold Create and Update on `MJ: Tasks` (see CreateA2ATaskStore).
const taskStore = CreateA2ATaskStore(a2aServerSettings?.taskStoreMode);
taskStore.Start();
ShutdownRegistry.Instance.Register(taskStore);
const tasks = taskStore;

// Express application
const app = express();
app.use(express.json());

/**
 * Extract request context from an Express request for API key logging.
 */
function extractRequestContext(req: Request): {
    endpoint: string;
    method: string;
    ipAddress: string | null;
    userAgent: string | null;
} {
    return {
        endpoint: req.path || req.url || '/a2a',
        method: req.method || 'POST',
        ipAddress: req.ip || req.socket?.remoteAddress || null,
        userAgent: req.headers['user-agent'] as string || null,
    };
}

/**
 * Authorization context for task processing
 */
interface AuthorizationContext {
    apiKeyHash: string;
    user: UserInfo;
}

/**
 * Authorize an operation against the API key's scope permissions.
 * Uses the two-level scope evaluation (application ceiling + key scopes).
 *
 * @param authContext - The authorization context with API key hash and user
 * @param scopePath - The scope path (e.g., 'action:execute', 'agent:execute')
 * @param resource - The specific resource being accessed
 * @returns Object with allowed flag and error message if denied
 */
async function authorizeOperation(
    authContext: AuthorizationContext,
    scopePath: string,
    resource: string
): Promise<{ allowed: boolean; error?: string }> {
    const systemUser = UserCache.Instance.GetSystemUser();
    if (!systemUser) {
        return { allowed: false, error: 'System user not available for authorization' };
    }

    try {
        const apiKeyEngine = GetAPIKeyEngine();
        const result = await apiKeyEngine.Authorize(
            authContext.apiKeyHash,
            'A2AServer',
            scopePath,
            resource,
            systemUser,
            {
                endpoint: '/a2a/tasks',
                method: 'POST',
                operation: scopePath,
            }
        );

        if (!result.Allowed) {
            LogStatus(`A2A Server: Authorization denied - ${result.Reason}`);
            return { allowed: false, error: result.Reason };
        }

        return { allowed: true };
    } catch (error) {
        LogError('A2A Server: Authorization error', undefined, error);
        return { allowed: false, error: 'Authorization failed' };
    }
}

/**
 * Authentication middleware for A2A endpoints.
 * Validates MJ API keys (X-API-Key header with mj_sk_* format).
 */
async function authenticateRequest(req: Request, res: Response, next: NextFunction): Promise<void> {
    const apiKey = req.headers['x-api-key'] as string | undefined;

    if (!apiKey) {
        res.status(401).json({
            error: {
                code: 401,
                message: 'Missing API key. Provide X-API-Key header with a valid MJ API key.'
            }
        });
        return;
    }

    try {
        // Get system user for validation context
        const systemUser = UserCache.Instance.GetSystemUser();
        if (!systemUser) {
            LogError('A2A Server: No system user available for API key validation');
            res.status(500).json({
                error: {
                    code: 500,
                    message: 'Server configuration error'
                }
            });
            return;
        }

        const requestContext = extractRequestContext(req);

        const apiKeyEngine = GetAPIKeyEngine();
        const validationResult = await apiKeyEngine.ValidateAPIKey(
            {
                RawKey: apiKey,
                ApplicationName: 'A2AServer', // Check if key is bound to this application
                Endpoint: requestContext.endpoint,
                Method: requestContext.method,
                Operation: undefined, // Could extract from request body if available
                StatusCode: 200, // Auth succeeded if we get past validation
                ResponseTimeMs: undefined, // Not available at auth time
                IPAddress: requestContext.ipAddress ?? undefined,
                UserAgent: requestContext.userAgent ?? undefined,
            },
            systemUser
        );

        if (!validationResult.IsValid || !validationResult.User) {
            LogStatus(`A2A Server: Invalid API key attempt from ${requestContext.ipAddress}`);
            res.status(401).json({
                error: {
                    code: 401,
                    message: 'Invalid API key'
                }
            });
            return;
        }

        // Hydrate from UserCache so UserRoles are populated for permission/RLS evaluation,
        // and refuse inactive, System, or Anonymous principals on user API keys.
        const hydratedUser = UserCache.Instance.UserByID(validationResult.User.ID) ?? validationResult.User;
        if (
            !hydratedUser.IsActive ||
            IsSystemUserIdentity(hydratedUser) ||
            IsAnonymousUserIdentity(hydratedUser)
        ) {
            LogStatus(`A2A Server: Refused API key for disallowed or inactive principal from ${requestContext.ipAddress}`);
            res.status(401).json({
                error: {
                    code: 401,
                    message: 'Invalid API key'
                }
            });
            return;
        }

        // Store the authenticated user on the request for use in handlers
        (req as RequestWithUser).authenticatedUser = hydratedUser;
        (req as RequestWithUser).apiKeyId = validationResult.APIKeyId;
        (req as RequestWithUser).apiKeyHash = validationResult.APIKeyHash;

        RLSSessionContext.Instance.RunWithUser(hydratedUser, () => next());
    } catch (error) {
        LogError('A2A Server: API key validation error', undefined, error);
        res.status(500).json({
            error: {
                code: 500,
                message: 'Authentication error'
            }
        });
    }
}

/**
 * Extended Request type with authenticated user information.
 */
interface RequestWithUser extends Request {
    authenticatedUser?: UserInfo;
    apiKeyId?: string;
    apiKeyHash?: string;
}

/** The authenticated caller's user ID, or an empty string, which owns no task, when there is none. */
function callerId(req: Request): string {
    return (req as RequestWithUser).authenticatedUser?.ID ?? '';
}

/** Process ID this server identifies itself with to the dynamic-package loader (entry `Processes` filters match it). */
export const A2A_SERVER_PROCESS_ID = 'a2a';

// Initialize A2A server
export async function InitializeA2AServer() {
    try {
        if (!a2aServerSettings?.enableA2AServer) {
            console.log("A2A Server is disabled in the configuration.");
            throw new Error("A2A Server is disabled in the configuration.");
        }

        // Load installed Open App server packages (and the host's generated packages) BEFORE the
        // provider exists, as MJAPI does, so entity operations construct the apps' real subclasses.
        // configInfo is Zod-parsed and drops `dynamicPackages`; re-discover the raw config.
        const raw = DiscoverMJConfig(undefined, { searchStrategy: 'none' }); // same cwd-only search as ./config.ts
        await LoadDynamicPackages({ processId: A2A_SERVER_PROCESS_ID, tier: 'server', config: raw.config, configFilePath: raw.configFilePath });

        // Initialize database connection
        const pool = new sql.ConnectionPool(poolConfig);
        await pool.connect();
        
        // Setup SQL Server client
        const config = new SQLServerProviderConfigData(pool, configInfo.mjCoreSchema);
        await setupSQLServerClient(config);
        console.log("Database connection setup completed.");

        // Set up routes
        setupRoutes();
        
        // Start the server
        app.listen(a2aServerPort, () => {
            console.log(`MemberJunction A2A Server running on port ${a2aServerPort}`);
            console.log(`Agent card available at: http://localhost:${a2aServerPort}/a2a/agent-card`);
        });
    } catch (error) {
        console.error("Failed to initialize A2A server:", error);
    }
}

/** @deprecated Use {@link InitializeA2AServer}. */
export async function initializeA2AServer() {
    return InitializeA2AServer();
}

function setupRoutes() {
    // Agent Card endpoint (public - for discovery)
    app.get('/a2a/agent-card', async (req, res) => {
        try {
            const agentCard = await generateAgentCard();
            res.json(agentCard);
        } catch (error) {
            LogError('A2A Server: Agent card generation failed', undefined, error);
            res.status(503).json({ error: { code: 503, message: 'Agent card unavailable' } });
        }
    });

    // Apply authentication middleware to all /a2a/tasks routes
    app.use('/a2a/tasks', authenticateRequest);

    // Send a message to a task
    app.post('/a2a/tasks/send', async (req: Request, res: Response) => {
        try {
            const reqWithUser = req as RequestWithUser;
            const authContext = reqWithUser.apiKeyHash && reqWithUser.authenticatedUser
                ? { apiKeyHash: reqWithUser.apiKeyHash, user: reqWithUser.authenticatedUser }
                : undefined;
            const result = await handleTaskSend(req.body, reqWithUser.authenticatedUser, authContext);
            if ('ErrorCode' in result) {
                res.status(result.ErrorCode).json({
                    error: { code: result.ErrorCode, message: result.ErrorMessage }
                });
                return;
            }
            res.json(result);
        } catch (err: unknown) {
            LogError('A2A Server: Task send failed', undefined, err);
            res.status(500).json({
                error: { code: 500, message: ResolvePublicOperationError({ Operation: 'Other', Error: err instanceof Error ? err : undefined }).Message }
            });
        }
    });

    // Send a message to a task with streaming response
    app.post('/a2a/tasks/sendSubscribe', async (req: Request, res: Response) => {
        if (!a2aServerSettings?.streamingEnabled) {
            res.status(400).json({
                error: {
                    code: 400,
                    message: "Streaming is not enabled for this agent"
                }
            });
            return;
        }

        // Set up SSE connection
        res.setHeader('Content-Type', 'text/event-stream');
        res.setHeader('Cache-Control', 'no-cache');
        res.setHeader('Connection', 'keep-alive');

        try {
            const reqWithUser = req as RequestWithUser;
            const authContext = reqWithUser.apiKeyHash && reqWithUser.authenticatedUser
                ? { apiKeyHash: reqWithUser.apiKeyHash, user: reqWithUser.authenticatedUser }
                : undefined;
            await handleTaskSendSubscribe(req.body, res, reqWithUser.authenticatedUser, authContext);
        } catch (err: unknown) {
            LogError('A2A Server: Task sendSubscribe failed', undefined, err);
            res.write(`data: ${JSON.stringify({ error: { code: 500, message: ResolvePublicOperationError({ Operation: 'Other', Error: err instanceof Error ? err : undefined }).Message } })}\n\n`);
            res.end();
        }
    });

    // Get a task's status
    app.get('/a2a/tasks/:taskId', async (req: Request, res: Response) => {
        const taskId = req.params.taskId as string;
        const reqWithUser = req as RequestWithUser;
        const task = (await tasks.LoadTaskForUser(taskId, reqWithUser.authenticatedUser, resolveProviderForRequest()))
            ?? tasks.GetForUser(taskId, callerId(req));

        if (!task) {
            res.status(404).json({
                error: {
                    code: 404,
                    message: TASK_NOT_FOUND_MESSAGE
                }
            });
            return;
        }

        res.json(task);
    });

    // Cancel a task
    app.post('/a2a/tasks/:taskId/cancel', async (req: Request, res: Response) => {
        const taskId = req.params.taskId as string;
        const reqWithUser = req as RequestWithUser;
        const task = (await tasks.LoadTaskForUser(taskId, reqWithUser.authenticatedUser, resolveProviderForRequest()))
            ?? tasks.GetForUser(taskId, callerId(req));

        if (!task) {
            res.status(404).json({
                error: {
                    code: 404,
                    message: TASK_NOT_FOUND_MESSAGE
                }
            });
            return;
        }

        // Cancel a task and propagate cancellation to any in-flight agent execution and durable MJ: Tasks row
        const cancelled = await tasks.CancelTaskForUser(
            taskId,
            reqWithUser.authenticatedUser,
            'Task cancelled via A2A',
            resolveProviderForRequest()
        );
        if (!cancelled) {
            res.status(500).json({ error: { code: 500, message: 'The cancellation could not be saved' } });
            return;
        }

        res.json({ success: true });
    });
}

/**
 * Resolve the metadata provider for the current request.
 *
 * A2AServer doesn't yet expose a per-request `AppContext.providers` array — every request
 * currently shares the process-global provider. When per-request provider plumbing lands,
 * change THIS function to read from the request, and every downstream operation is
 * automatically multi-tenant correct (because EntityOperations / AgentOperations and
 * generateAgentCard already accept an injected provider).
 */
function resolveProviderForRequest(): IMetadataProvider {
    return Metadata.Provider; // global-provider-ok: A2A server lacks per-request provider plumbing today; centralized boundary so future migration is one-line
}

let cachedAgentCard: AgentCard | null = null;
let cachedAgentCardEntityCount = -1;
let cachedAgentCardAgentCount = -1;

/** Clears the cached AgentCard so the next discovery request rebuilds it. */
export function ClearAgentCardCache(): void {
    cachedAgentCard = null;
    cachedAgentCardEntityCount = -1;
    cachedAgentCardAgentCount = -1;
}

let warnedMinimalAgentCard = false;

/** Logs, once per process, that the agent card is minimal because no service identity is configured. */
function warnMinimalAgentCardOnce(): void {
    if (warnedMinimalAgentCard) return;
    warnedMinimalAgentCard = true;
    console.warn('A2A Server: a2aServerSettings.userEmail is not set, so the public agent card lists no entities or agents. Set it to a service user to advertise what that user may see.');
}

async function generateAgentCard(): Promise<AgentCard> {
    const identity = ResolveAgentCardIdentity(a2aServerSettings, UserCache.Instance.Users);
    if (identity.Kind === 'unresolved') {
        throw new Error('No service user is available to build the agent card; check a2aServerSettings.userEmail.');
    }
    if (identity.Kind === 'anonymous') {
        warnMinimalAgentCardOnce();
        return BuildAgentCard(a2aServerSettings);
    }
    const contextUser = identity.User;
    return RLSSessionContext.Instance.RunWithUser(contextUser, async () => {
        const md = resolveProviderForRequest();
        const aiEngine = AIEngine.Instance;
        await aiEngine.Config(false, contextUser);

        if (
            cachedAgentCard !== null &&
            cachedAgentCardEntityCount === md.Entities.length &&
            cachedAgentCardAgentCount === aiEngine.Agents.length
        ) {
            return cachedAgentCard;
        }

        cachedAgentCard = BuildAgentCard(a2aServerSettings, {
            entities: getEntityCapabilities(md.Entities, contextUser),
            agents: await getAgentCapabilities(contextUser)
        });
        cachedAgentCardEntityCount = md.Entities.length;
        cachedAgentCardAgentCount = aiEngine.Agents.length;

        return cachedAgentCard;
    });
}

function getEntityCapabilities(allEntities: EntityInfo[], contextUser: UserInfo): AgentCardEntityCapability[] {
    const capabilities: AgentCardEntityCapability[] = [];
    const entityCapabilitiesConfig = a2aServerSettings?.entityCapabilities || [];

    for (const config of entityCapabilitiesConfig) {
        const matchingEntities = getMatchingEntitiesForConfig(allEntities, config);
        
        for (const entity of matchingEntities) {
            const operations = [];
            if (config.get) operations.push('get');
            if (config.create) operations.push('create');
            if (config.update) operations.push('update');
            if (config.delete) operations.push('delete');
            if (config.runView) operations.push('query');

            if (operations.length > 0) {
                capabilities.push({
                    name: entity.Name,
                    schema: entity.SchemaName,
                    operations: operations
                });
            }
        }
    }

    return capabilities;
}

async function getAgentCapabilities(contextUser: UserInfo): Promise<AgentCardAgentCapability[]> {
    const capabilities: AgentCardAgentCapability[] = [];
    const agentCapabilitiesConfig = a2aServerSettings?.agentCapabilities || [];

    // Ensure AIEngine is configured
    const aiEngine = AIEngine.Instance;
    await aiEngine.Config(false, contextUser);

    for (const config of agentCapabilitiesConfig) {
        const agentPattern = config.agentName || "*";
        
        try {
            const allAgents = aiEngine.Agents;
            let agents: MJAIAgentEntityExtended[] = [];
            
            if (agentPattern === '*') {
                agents = allAgents;
            } else {
                const isWildcardPattern = agentPattern.includes('*');
                if (!isWildcardPattern) {
                    // Exact match
                    agents = allAgents.filter(a => a.Name === agentPattern);
                } else {
                    // Convert wildcard pattern to regex
                    const regexPattern = agentPattern
                        .replace(/[.*+?^${}()|[\]\\]/g, '\\$&') // Escape special chars except *
                        .replace(/\*/g, '.*'); // Convert * to .*
                    
                    const regex = new RegExp(`^${regexPattern}$`, 'i');
                    agents = allAgents.filter(a => a.Name && regex.test(a.Name));
                }
            }
            
            for (const agent of agents) {
                const operations = [];
                if (config.discover) operations.push('discover');
                if (config.execute) operations.push('execute');
                if (config.monitor) operations.push('monitor');
                if (config.cancel) operations.push('cancel');

                if (operations.length > 0 && agent.Name) {
                    capabilities.push({
                        name: agent.Name,
                        operations: operations
                    });
                }
            }
        } catch (error) {
            LogError('Failed to discover agents', '', error);
        }
    }

    // Add general agent operations if any capability is enabled
    const hasAnyCapability = agentCapabilitiesConfig.some(c => c.discover || c.execute || c.monitor || c.cancel);
    if (hasAnyCapability) {
        const generalOps = [];
        if (agentCapabilitiesConfig.some(c => c.discover)) generalOps.push('discoverAgents');
        if (agentCapabilitiesConfig.some(c => c.monitor)) generalOps.push('getAgentRunStatus');
        if (agentCapabilitiesConfig.some(c => c.cancel)) generalOps.push('cancelAgentRun');
        
        if (generalOps.length > 0) {
            capabilities.push({
                name: '_general',
                operations: generalOps
            });
        }
    }

    return capabilities;
}

function getMatchingEntitiesForConfig(allEntities: EntityInfo[], config: any) {
    return allEntities.filter((entity) => {
        const entityName = entity.Name.toLowerCase();
        const schemaName = entity.SchemaName.toLowerCase();
        const configEntityName = config.entityName?.trim().toLowerCase() || "*";
        const configSchemaName = config.schemaName?.trim().toLowerCase() || "*";

        let schemaMatch = false;
        let entityMatch = false;

        // Schema matching
        if (configSchemaName === "*") {
            schemaMatch = true;
        } else if (configSchemaName.startsWith("*") && configSchemaName.endsWith("*")) {
            schemaMatch = schemaName.includes(configSchemaName.slice(1, -1));
        } else if (configSchemaName.endsWith("*")) {
            schemaMatch = schemaName.startsWith(configSchemaName.slice(0, -1));
        } else if (configSchemaName.startsWith("*")) {
            schemaMatch = schemaName.endsWith(configSchemaName.slice(1));
        } else {
            schemaMatch = schemaName === configSchemaName;
        }

        // Entity matching (only checked if schema matches)
        if (schemaMatch) {
            if (configEntityName === "*") {
                entityMatch = true;
            } else if (configEntityName.startsWith("*") && configEntityName.endsWith("*")) {
                entityMatch = entityName.includes(configEntityName.slice(1, -1));
            } else if (configEntityName.endsWith("*")) {
                entityMatch = entityName.startsWith(configEntityName.slice(0, -1));
            } else if (configEntityName.startsWith("*")) {
                entityMatch = entityName.endsWith(configEntityName.slice(1));
            } else {
                entityMatch = entityName === configEntityName;
            }
        }

        return schemaMatch && entityMatch;
    });
}

async function handleTaskSend(
    requestBody: Record<string, unknown>,
    authenticatedUser?: UserInfo,
    authContext?: AuthorizationContext
): Promise<TaskSendOutcome> {
    const result = await HandleTaskSend(requestBody as TaskSendRequest, authenticatedUser, {
        Store: tasks,
        Provider: resolveProviderForRequest(),
        StartProcessing: (task) => void processTask(task, authenticatedUser, authContext),
        NewID: generateId,
    });
    if (!('ErrorCode' in result)) return result;
    // Both JSON and streaming replies use the protocol's fixed messages. Discard persisted status text.
    // HTTP 404 conceals inaccessible tasks. HTTP 500 reports a task-store failure.
    switch (result.ErrorCode) {
        case 404: return { ErrorCode: result.ErrorCode, ErrorMessage: TASK_NOT_FOUND_MESSAGE };
        case 500: return { ErrorCode: result.ErrorCode, ErrorMessage: TASK_NOT_SAVED_MESSAGE };
        default: return { ErrorCode: result.ErrorCode, ErrorMessage: 'The task cannot be updated.' };
    }
}

async function handleTaskSendSubscribe(requestBody: Record<string, unknown>, res: Response, authenticatedUser?: UserInfo, authContext?: AuthorizationContext) {
    const isResubscribe = typeof requestBody.taskId === 'string' && !requestBody.message;
    let task: Task | undefined;

    if (isResubscribe) {
        const taskId = requestBody.taskId as string;
        task = authenticatedUser
            ? ((await tasks.LoadTaskForUser(taskId, authenticatedUser, resolveProviderForRequest())) ?? tasks.GetForUser(taskId, authenticatedUser.ID))
            : undefined;
        if (!task) {
            res.write(`data: ${JSON.stringify({ error: { code: 404, message: TASK_NOT_FOUND_MESSAGE } })}\n\n`);
            res.end();
            return;
        }
    } else {
        const result = await handleTaskSend(requestBody, authenticatedUser, authContext);
        if ('ErrorCode' in result) {
            res.write(`data: ${JSON.stringify({ error: { code: result.ErrorCode, message: result.ErrorMessage } })}\n\n`);
            res.end();
            return;
        }
        task = authenticatedUser
            ? (tasks.GetForUser(result.taskId, authenticatedUser.ID)
                ?? (await tasks.LoadTaskForUser(result.taskId, authenticatedUser, resolveProviderForRequest())))
            : undefined;

        if (!task) {
            res.write(`data: ${JSON.stringify({ error: { code: 404, message: TASK_NOT_FOUND_MESSAGE } })}\n\n`);
            res.end();
            return;
        }
    }

    // Send initial task state
    res.write(`data: ${JSON.stringify({
        taskId: task.id,
        status: task.status
    })}\n\n`);

    if (task.status === 'completed' || task.status === 'cancelled' || task.status === 'failed') {
        if (task.artifacts.length > 0) {
            res.write(`data: ${JSON.stringify({
                taskId: task.id,
                artifacts: task.artifacts
            })}\n\n`);
        }
        res.end();
        return;
    }

    // Subscribe to task updates (event-driven locally; cross-replica status polling in durable mode)
    let lastStatus: TaskStatus = task.status;
    const provider = resolveProviderForRequest();
    const pollInterval = a2aServerSettings?.statusPollIntervalMs ?? 5000;

    const onUpdate = (updatedTask: Task) => {
        if (updatedTask.status !== lastStatus || TERMINAL_STATUSES.has(updatedTask.status)) {
            lastStatus = updatedTask.status;
            res.write(`data: ${JSON.stringify({
                taskId: updatedTask.id,
                status: updatedTask.status
            })}\n\n`);
        }

        if (TERMINAL_STATUSES.has(updatedTask.status)) {
            unsubscribe();

            if (updatedTask.artifacts.length > 0) {
                res.write(`data: ${JSON.stringify({
                    taskId: updatedTask.id,
                    artifacts: updatedTask.artifacts
                })}\n\n`);
            }

            res.end();
        }
    };

    // A task that stops changing (its replica died) ends the stream with that status instead of polling forever.
    const subscribedTaskId = task.id;
    const onStale = () => {
        res.write(`data: ${JSON.stringify({
            taskId: subscribedTaskId,
            status: lastStatus,
            error: {
                code: 408,
                message: `The task has not changed for ${RESUBSCRIBE_STALE_AFTER_MS / 60_000} minutes, so this stream has ended. ` +
                    'It may still finish: check it with tasks/get or resubscribe.'
            }
        })}\n\n`);
        res.end();
    };

    const unsubscribe = tasks instanceof DurableEntityA2ATaskStore && authenticatedUser
        ? tasks.SubscribeWithPolling(task.id, authenticatedUser, provider, onUpdate, pollInterval, onStale)
        : tasks.Subscribe(task.id, onUpdate);

    // Handle client disconnect
    res.on('close', () => {
        unsubscribe();
    });
}

// Process a task using MemberJunction APIs
async function processTask(task: Task, authenticatedUser?: UserInfo, authContext?: AuthorizationContext) {
    const abortController = tasks.RegisterAbortController(task.id);
    let stopCancellationWatcher: (() => void) | undefined;
    if (tasks instanceof DurableEntityA2ATaskStore && authenticatedUser) {
        stopCancellationWatcher = tasks.WatchCancellation(
            task.id,
            authenticatedUser,
            resolveProviderForRequest(),
            a2aServerSettings?.statusPollIntervalMs ?? 5000
        );
    }
    try {
        task.status = 'in_progress';
        task.updated = new Date();
        await tasks.NotifyTask(task, authenticatedUser, resolveProviderForRequest());

        // Get the last user message
        const lastMessage = task.messages.filter(m => m.role === 'user').pop();

        if (!lastMessage) {
            throw new Error("No user message found");
        }

        // Work on behalf of the caller runs as the caller: never as a fallback user. The handlers
        // bind to the request's metadata provider so every downstream entity operation routes
        // through the right connection (see resolveProviderForRequest for the multi-tenant plan).
        const provider = resolveProviderForRequest();
        const { EntityOps: entityOps, AgentOps: agentOps } = CreateTaskOperations(authenticatedUser, UserCache.Instance.Users, provider);

        // Extract text content and parse operation
        const textParts = lastMessage.parts.filter(p => p.type === 'text');
        const textContent = textParts.map(p => typeof p.content === 'string' ? p.content : JSON.stringify(p.content)).join(" ");

        // Extract structured data if any
        const dataParts = lastMessage.parts.filter(p => p.type === 'data');
        const dataContent = dataParts.length > 0 ? dataParts[0].content : null;

        // Parse the command and parameters
        let operation = 'unknown';
        let entityName = '';
        let parameters: Record<string, unknown> = {};

        // Try to extract command and parameters from structured data first
        if (dataContent && typeof dataContent === 'object') {
            operation = (dataContent as Record<string, unknown>).operation as string || 'unknown';
            entityName = (dataContent as Record<string, unknown>).entity as string || '';
            parameters = (dataContent as Record<string, unknown>).parameters as Record<string, unknown> || {};
        }
        // Otherwise parse from text
        else if (textContent) {
            const parsedCommand = entityOps.parseCommandFromText(textContent);
            operation = parsedCommand.operation;
            entityName = parsedCommand.entityName;
            parameters = parsedCommand.parameters;
        }

        // Perform the operation
        let operationResult: OperationResult;

        try {
            // Check if this is an agent operation
            const agentOperations = ['discoverAgents', 'executeAgent', 'getAgentRunStatus', 'cancelAgentRun'];

            if (agentOperations.includes(operation)) {
                // Authorize agent operations if authContext is provided
                if (authContext) {
                    let scopePath: string | undefined;
                    let resource: string = '*';

                    switch (operation) {
                        case 'discoverAgents':
                            scopePath = 'metadata:agents:read';
                            resource = (parameters.pattern as string) || '*';
                            break;
                        case 'executeAgent':
                            scopePath = 'agent:execute';
                            resource = (parameters.agentName as string) || (parameters.agentId as string) || '*';
                            break;
                        case 'getAgentRunStatus':
                            scopePath = 'agent:monitor';
                            resource = (parameters.runId as string) || '*';
                            break;
                        case 'cancelAgentRun':
                            scopePath = 'agent:cancel';
                            resource = (parameters.runId as string) || '*';
                            break;
                    }

                    if (scopePath) {
                        const authResult = await authorizeOperation(authContext, scopePath, resource);
                        if (!authResult.allowed) {
                            throw MarkClientSafeRefusal(new Error('Access denied.'));
                        }
                    }
                }

                // Agent operation
                operationResult = await agentOps.processOperation(operation, parameters, abortController.signal);
            } else {
                // Authorize entity operation if authContext is provided
                if (authContext && entityName) {
                    // Map entity operations to scopes
                    const operationScopeMap: Record<string, string> = {
                        'get': 'entity:read',
                        'create': 'entity:create',
                        'update': 'entity:update',
                        'delete': 'entity:delete',
                        'query': 'view:run',
                        'runView': 'view:run'
                    };
                    const scopePath = operationScopeMap[operation];
                    if (scopePath) {
                        const authResult = await authorizeOperation(authContext, scopePath, entityName);
                        if (!authResult.allowed) {
                            throw MarkClientSafeRefusal(new Error('Access denied.'));
                        }
                    }
                }

                // Regular entity operation
                if (!entityName) {
                    throw new Error("Entity name not specified");
                }
                operationResult = await entityOps.processOperation(operation, entityName, parameters);
            }
            if (!operationResult.success && !IsClientSafeRefusal(operationResult)) {
                operationResult = { success: false, errorMessage: ResolvePublicOperationError({ Operation: 'Other' }).Message };
            }
        } catch (error) {
            operationResult = {
                success: false,
                errorMessage: ResolvePublicOperationError({ Operation: 'Other', Error: error instanceof Error ? error : undefined }).Message
            };
        }
        
        // Create response message
        const responseMessage: Message = {
            id: generateId(),
            taskId: task.id,
            role: 'agent',
            parts: [
                {
                    id: generateId(),
                    type: 'text',
                    content: operationResult.success
                        ? `Successfully performed ${operation} operation on ${entityName}`
                        : `Failed to perform ${operation} operation on ${entityName}: ${operationResult.errorMessage}`
                }
            ],
            created: new Date()
        };

        // Create artifact with result data
        const artifact: Artifact = {
            id: generateId(),
            taskId: task.id,
            name: `${operation}_result`,
            parts: [
                {
                    id: generateId(),
                    type: 'data',
                    content: {
                        success: operationResult.success,
                        operation,
                        entity: entityName,
                        result: operationResult.success ? operationResult.result : undefined,
                        error: operationResult.success ? undefined : operationResult.errorMessage,
                        timestamp: new Date().toISOString()
                    }
                }
            ],
            created: new Date()
        };

        // Update the task (preserve 'cancelled' if cancelled while in flight)
        task.messages.push(responseMessage);
        task.artifacts.push(artifact);
        if ((task.status as TaskStatus) !== 'cancelled' && !abortController.signal.aborted) {
            task.status = 'completed';
        } else {
            task.status = 'cancelled';
        }
        task.updated = new Date();
        await tasks.NotifyTask(task, authenticatedUser, provider);

    } catch (error) {
        console.error("Error processing task:", error);

        // Create error response
        const message = ResolvePublicOperationError({ Operation: 'Other', Error: error instanceof Error ? error : undefined }).Message;
        const errorMessage: Message = {
            id: generateId(),
            taskId: task.id,
            role: 'agent',
            parts: [
                {
                    id: generateId(),
                    type: 'text',
                    content: `An error occurred while processing your request: ${message}`
                }
            ],
            created: new Date()
        };

        // Create error artifact
        const errorArtifact: Artifact = {
            id: generateId(),
            taskId: task.id,
            name: 'error',
            parts: [
                {
                    id: generateId(),
                    type: 'data',
                    content: {
                        success: false,
                        error: message,
                        timestamp: new Date().toISOString()
                    }
                }
            ],
            created: new Date()
        };

        task.messages.push(errorMessage);
        task.artifacts.push(errorArtifact);
        if ((task.status as TaskStatus) !== 'cancelled' && !abortController.signal.aborted) {
            task.status = 'failed';
        } else {
            task.status = 'cancelled';
        }
        task.updated = new Date();
        await tasks.NotifyTask(task, authenticatedUser, resolveProviderForRequest());
    } finally {
        stopCancellationWatcher?.();
    }
}

// Utility function to generate a UUID v4 identifier compatible with MJ: Tasks PK
function generateId(): string {
    return randomUUID();
}