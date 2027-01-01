import { ResolvePublicOperationError, MarkClientSafeRefusal, IMetadataProvider, UserInfo } from "@memberjunction/core";
import { UUIDsEqual } from "@memberjunction/global";
import { AIEngine } from "@memberjunction/aiengine";
import { MJAIAgentEntityExtended, MJAIAgentRunEntityExtended } from "@memberjunction/ai-core-plus";
import { AgentRunner } from "@memberjunction/ai-agents";
import { ChatMessage } from "@memberjunction/ai";

export interface OperationResult {
    success: boolean;  // case-violation-ok-legacy-back-compat: the A2A protocol wire shape — these field names ARE the protocol, serialized to every A2A client
    result?: any;  // case-violation-ok-legacy-back-compat: the A2A protocol wire shape — these field names ARE the protocol, serialized to every A2A client
    errorMessage?: string;  // case-violation-ok-legacy-back-compat: the A2A protocol wire shape — these field names ARE the protocol, serialized to every A2A client
}

function agentFailure<T>(error: T): OperationResult {
    const failure = ResolvePublicOperationError({ Operation: 'Other', Error: error instanceof Error ? error : undefined });
    return MarkClientSafeRefusal({ success: false, errorMessage: failure.Message });
}

export interface OperationParameters {
    [key: string]: any;
}

/**
 * Handles agent-related operations for the A2A server.
 *
 * **Multi-provider note:** every entity load/save inside this class binds to the
 * `IMetadataProvider` passed at construction. The A2A server resolves the provider once
 * per request and passes it down — when A2AServer gains a per-request provider model, only
 * the request handler changes; this class is already correct.
 */
export class AgentOperations {
    private contextUser: UserInfo;
    private provider: IMetadataProvider;

    constructor(contextUser: UserInfo, provider: IMetadataProvider) {
        this.contextUser = contextUser;
        this.provider = provider;
    }

    /**
     * Discovers available agents based on pattern
     * @param parameters Parameters containing the pattern
     * @returns The operation result with list of agents
     */
    public async DiscoverAgents(parameters: OperationParameters): Promise<OperationResult> {
        try {
            const pattern = parameters.pattern || '*';
            
            // Ensure AIEngine is configured
            const aiEngine = AIEngine.Instance;
            await aiEngine.Config(false, this.contextUser);
            
            const allAgents = aiEngine.Agents;
            let agents: MJAIAgentEntityExtended[] = [];
            
            if (pattern === '*') {
                agents = allAgents;
            } else {
                const isWildcardPattern = pattern.includes('*');
                if (!isWildcardPattern) {
                    // Exact match
                    agents = allAgents.filter(a => a.Name === pattern);
                } else {
                    // Convert wildcard pattern to regex
                    const regexPattern = pattern
                        .replace(/[.*+?^${}()|[\]\\]/g, '\\$&') // Escape special chars except *
                        .replace(/\*/g, '.*'); // Convert * to .*
                    
                    const regex = new RegExp(`^${regexPattern}$`, 'i');
                    agents = allAgents.filter(a => a.Name && regex.test(a.Name));
                }
            }
            
            return { 
                success: true, 
                result: agents.map(agent => ({
                    id: agent.ID,
                    name: agent.Name,
                    description: agent.Description || '',
                    typeID: agent.TypeID,
                    parentID: agent.ParentID
                }))
            };
        } catch (error) {
            return agentFailure(error);
        }
    }

    /** @deprecated Use {@link DiscoverAgents}. */
    public async discoverAgents(parameters: OperationParameters): Promise<OperationResult> {
        return this.DiscoverAgents(parameters);
    }

    /**
     * Executes an agent
     * @param parameters Parameters containing agent ID/name and execution params
     * @returns The operation result with run info
     */
    public async ExecuteAgent(parameters: OperationParameters, cancellationToken?: AbortSignal): Promise<OperationResult> {
        try {
            // Find the agent
            const aiEngine = AIEngine.Instance;
            await aiEngine.Config(false, this.contextUser);
            
            let agent: MJAIAgentEntityExtended | null = null;
            
            if (parameters.agentId) {
                agent = aiEngine.Agents.find(a => UUIDsEqual(a.ID, parameters.agentId)) || null;
                if (!agent) {
                    return { success: false, errorMessage: `Agent not found with ID: ${parameters.agentId}` };
                }
            } else if (parameters.agentName) {
                agent = aiEngine.Agents.find(a => a.Name?.toLowerCase() === parameters.agentName.toLowerCase()) || null;
                if (!agent) {
                    return { success: false, errorMessage: `Agent not found with name: ${parameters.agentName}` };
                }
            } else {
                return { success: false, errorMessage: 'Either agentId or agentName must be provided' };
            }
            
            // Convert conversation history
            const messages: ChatMessage[] = parameters.conversationHistory as ChatMessage[] || [];
            
            // Execute the agent
            const agentRunner = new AgentRunner();
            const result = await agentRunner.RunAgent({
                agent,
                conversationMessages: messages,
                contextUser: this.contextUser,
                data: parameters.data || {},
                ...(cancellationToken ? { cancellationToken } : {})
            });
            
            if (!result.success) {
                return { success: false, errorMessage: ResolvePublicOperationError({ Operation: 'Other' }).Message };
            }
            return {
                success: true,
                result: {
                    runId: result.agentRun?.ID,
                    agentName: agent.Name,
                    status: result.agentRun?.Status || 'Completed',
                    startTime: result.agentRun?.StartedAt,
                    endTime: result.agentRun?.CompletedAt,
                    errorMessage: result.agentRun?.ErrorMessage ? ResolvePublicOperationError({ Operation: 'Other' }).Message : result.agentRun?.ErrorMessage,
                    finalStep: result.agentRun?.FinalStep,
                    result: result.payload
                }
            };
        } catch (error) {
            return agentFailure(error);
        }
    }

    /** @deprecated Use {@link ExecuteAgent}. */
    public async executeAgent(parameters: OperationParameters, cancellationToken?: AbortSignal): Promise<OperationResult> {
        return this.ExecuteAgent(parameters, cancellationToken);
    }

    /**
     * Gets the status of an agent run
     * @param parameters Parameters containing the run ID
     * @returns The operation result with run status
     */
    public async GetAgentRunStatus(parameters: OperationParameters): Promise<OperationResult> {
        try {
            const runId = parameters.runId;
            
            if (!runId) {
                return { 
                    success: false, 
                    errorMessage: 'Run ID is required' 
                };
            }
            
            // Load the agent run from database via the per-request provider.
            const agentRun = await this.provider.GetEntityObject<MJAIAgentRunEntityExtended>('MJ: AI Agent Runs', this.contextUser);
            const loaded = await agentRun.Load(runId);
            
            if (!loaded) {
                return { 
                    success: false, 
                    errorMessage: `Run not found: ${runId}` 
                };
            }
            
            return { 
                success: true, 
                result: {
                    runId: agentRun.ID,
                    agentName: agentRun.Agent,
                    status: agentRun.Status,
                    startTime: agentRun.StartedAt,
                    endTime: agentRun.CompletedAt,
                    errorMessage: agentRun.ErrorMessage ? ResolvePublicOperationError({ Operation: 'Other' }).Message : agentRun.ErrorMessage,
                    totalTokens: agentRun.TotalTokensUsed
                }
            };
        } catch (error) {
            return agentFailure(error);
        }
    }

    /** @deprecated Use {@link GetAgentRunStatus}. */
    public async getAgentRunStatus(parameters: OperationParameters): Promise<OperationResult> {
        return this.GetAgentRunStatus(parameters);
    }

    /**
     * Cancels an agent run
     * @param parameters Parameters containing the run ID
     * @returns The operation result
     */
    public async CancelAgentRun(parameters: OperationParameters): Promise<OperationResult> {
        try {
            const runId = parameters.runId;
            
            if (!runId) {
                return { 
                    success: false, 
                    errorMessage: 'Run ID is required' 
                };
            }
            
            // Load the agent run from database via the per-request provider.
            const agentRun = await this.provider.GetEntityObject<MJAIAgentRunEntityExtended>('MJ: AI Agent Runs', this.contextUser);
            const loaded = await agentRun.Load(runId);
            
            if (!loaded) {
                return { 
                    success: false, 
                    errorMessage: `Run not found: ${runId}` 
                };
            }
            
            if (agentRun.Status !== 'Running') {
                return { 
                    success: false,
                    errorMessage: `Cannot cancel run with status: ${agentRun.Status}`
                };
            }
            
            // Update status to cancelled
            agentRun.Status = 'Cancelled';
            agentRun.CompletedAt = new Date();
            const saved = await agentRun.Save();
            
            return { 
                success: saved,
                result: { cancelled: saved },
                errorMessage: saved ? undefined : 'Failed to update run status'
            };
        } catch (error) {
            return agentFailure(error);
        }
    }

    /** @deprecated Use {@link CancelAgentRun}. */
    public async cancelAgentRun(parameters: OperationParameters): Promise<OperationResult> {
        return this.CancelAgentRun(parameters);
    }

    /**
     * Processes an agent operation
     * @param operation The operation to perform
     * @param parameters The operation parameters
     * @returns The operation result
     */
    public async ProcessOperation(operation: string, parameters: OperationParameters, cancellationToken?: AbortSignal): Promise<OperationResult> {
        switch(operation) {
            case 'discoverAgents':
                return await this.DiscoverAgents(parameters);
                
            case 'executeAgent':
                return await this.ExecuteAgent(parameters, cancellationToken);
                
            case 'getAgentRunStatus':
                return await this.GetAgentRunStatus(parameters);
                
            case 'cancelAgentRun':
                return await this.CancelAgentRun(parameters);
                
            default:
                return { 
                    success: false, 
                    errorMessage: `Unsupported agent operation: ${operation}` 
                };
        }
    }

    /** @deprecated Use {@link ProcessOperation}. */
    public async processOperation(operation: string, parameters: OperationParameters, cancellationToken?: AbortSignal): Promise<OperationResult> {
        return this.ProcessOperation(operation, parameters, cancellationToken);
    }
}