import { Resolver, Mutation, Query, Arg, Ctx, ObjectType, Field, Int } from 'type-graphql';
import { AppContext, UserPayload } from '../types.js';
import { DatabaseProviderBase, EntityPermissionType, IsClientSafeRefusal, ResolvePublicOperationError, LimitsConfigResolver, LogError, LogStatus, Metadata, type UserInfo } from '@memberjunction/core';
import { MJAIPromptEntityExtended, MJAIModelEntityExtended } from '@memberjunction/ai-core-plus';
import { AIPromptRunner } from '@memberjunction/ai-prompts';
import { AIPromptParams } from '@memberjunction/ai-core-plus';
import { ResolverBase } from '../generic/ResolverBase.js';
import { RequireSystemUser } from '../directives/RequireSystemUser.js';
import type { ServerPromptRequest } from '../services/UsageReservations.js';
import { PromptUsagePolicy as SharedPromptUsagePolicy, type PromptUsageReservation } from '@memberjunction/ai-agents';
import { AIEngineBase } from '@memberjunction/ai-engine-base';
import type { ModelUsage } from '@memberjunction/ai';
import { AIEngine } from '@memberjunction/aiengine';
import { GetTextFromContent, ChatParams, ChatMessage, ChatMessageRole, GetAIAPIKey, BaseLLM } from '@memberjunction/ai';
import { MJGlobal, UUIDsEqual } from '@memberjunction/global';
import { MJAIModelVendorEntity, MJAIPromptRunEntity } from '@memberjunction/core-entities';
import { GetReadWriteProvider } from '../util.js';
import { RefuseImpersonationSessions, RefuseScopeLimitedPrincipals } from '../auth/scopeLimitedAccess.js';
import { AssertNotImpersonationSession } from '../auth/impersonationGuard.js';

// Keep the shared policy dispatcher so every resolver uses the same installed budget.
const PromptUsagePolicy: { Reserve(request: ServerPromptRequest): Promise<PromptUsageReservation> } = SharedPromptUsagePolicy;

type PromptContext = Pick<AppContext, 'userPayload' | 'providers'>;

/** Track only completed work, including successful entries before an interrupted embedding batch. */
class DirectUsage {
    private readonly start = Date.now();
    private tokens = 0;
    private cost = 0;
    private unpriced = 0;
    private completed = false;

    public constructor(private readonly reservation: PromptUsageReservation | undefined, private readonly modelID: string,
        private readonly vendorID?: string) {}

    public Record(usage?: ModelUsage): void {
        this.completed = true;
        this.tokens += (usage?.promptTokens ?? 0) + (usage?.completionTokens ?? 0);
        const price = usage?.cost != null && usage.costCurrency?.toUpperCase() === 'USD'
            ? usage.cost : this.catalogCost(usage);
        if (price != null && Number.isFinite(price) && price >= 0) this.cost += price;
        else this.unpriced++;
    }

    private catalogCost(usage?: ModelUsage): number | undefined {
        if (!usage || !this.vendorID) return;
        try {
            const price = AIEngineBase.Instance.CalculateModelCost(this.modelID, this.vendorID, usage);
            return price?.currency?.toUpperCase() === 'USD' ? price.cost : undefined;
        } catch {
            // Retain the reserved estimate if pricing metadata cannot be read after a paid call.
            return;
        }
    }

    public async Finish(): Promise<void> {
        if (!this.reservation) return;
        if (!this.completed) return this.reservation.Release();
        await this.reservation.Complete({
            CostUsd: this.cost, TokensUsed: this.tokens, UnpricedUnits: this.unpriced, DurationMs: Date.now() - this.start,
        });
    }
}

@ObjectType()
export class AIPromptRunResult {
    @Field()
    success: boolean;  // case-violation-ok-legacy-back-compat: the property name is the GraphQL schema field name — renaming it breaks every client query

    @Field({ nullable: true })
    output?: string;  // case-violation-ok-legacy-back-compat: the property name is the GraphQL schema field name — renaming it breaks every client query

    @Field({ nullable: true })
    parsedResult?: string;  // case-violation-ok-legacy-back-compat: the property name is the GraphQL schema field name — renaming it breaks every client query

    @Field({ nullable: true })
    error?: string;  // case-violation-ok-legacy-back-compat: the property name is the GraphQL schema field name — renaming it breaks every client query

    @Field({ nullable: true })
    executionTimeMs?: number;  // case-violation-ok-legacy-back-compat: the property name is the GraphQL schema field name — renaming it breaks every client query

    @Field({ nullable: true })
    tokensUsed?: number;  // case-violation-ok-legacy-back-compat: the property name is the GraphQL schema field name — renaming it breaks every client query

    @Field({ nullable: true })
    promptRunId?: string;  // case-violation-ok-legacy-back-compat: the property name is the GraphQL schema field name — renaming it breaks every client query

    @Field({ nullable: true })
    rawResult?: string;  // case-violation-ok-legacy-back-compat: the property name is the GraphQL schema field name — renaming it breaks every client query

    @Field({ nullable: true })
    validationResult?: string;  // case-violation-ok-legacy-back-compat: the property name is the GraphQL schema field name — renaming it breaks every client query

    @Field({ nullable: true })
    chatResult?: string;  // case-violation-ok-legacy-back-compat: the property name is the GraphQL schema field name — renaming it breaks every client query

    @Field({ nullable: true })
    modelName?: string;  // case-violation-ok-legacy-back-compat: the property name is the GraphQL schema field name — renaming it breaks every client query
}

@ObjectType()
export class SimplePromptResult {
    @Field()
    success: boolean;  // case-violation-ok-legacy-back-compat: the property name is the GraphQL schema field name — renaming it breaks every client query

    @Field({ nullable: true })
    result?: string;  // case-violation-ok-legacy-back-compat: the property name is the GraphQL schema field name — renaming it breaks every client query

    @Field({ nullable: true })
    resultObject?: string; // JSON stringified object — case-violation-ok-legacy-back-compat: the property name is the GraphQL schema field name — renaming it breaks every client query

    @Field()
    modelName: string;  // case-violation-ok-legacy-back-compat: the property name is the GraphQL schema field name — renaming it breaks every client query

    @Field({ nullable: true })
    error?: string;  // case-violation-ok-legacy-back-compat: the property name is the GraphQL schema field name — renaming it breaks every client query

    @Field({ nullable: true })
    executionTimeMs?: number;  // case-violation-ok-legacy-back-compat: the property name is the GraphQL schema field name — renaming it breaks every client query
}

@ObjectType()
export class EmbedTextResult {
    @Field(() => [[Number]])
    embeddings: number[][];  // case-violation-ok-legacy-back-compat: the property name is the GraphQL schema field name — renaming it breaks every client query

    @Field()
    modelName: string;  // case-violation-ok-legacy-back-compat: the property name is the GraphQL schema field name — renaming it breaks every client query

    @Field(() => Int)
    vectorDimensions: number;  // case-violation-ok-legacy-back-compat: the property name is the GraphQL schema field name — renaming it breaks every client query

    @Field({ nullable: true })
    error?: string;  // case-violation-ok-legacy-back-compat: the property name is the GraphQL schema field name — renaming it breaks every client query
}

/**
 * A runnable model for `ExecuteSimplePrompt`: the model row PLUS the vendor implementation that will
 * serve it (#3532).
 *
 * Both halves are required, and that is the correction the issue is about. `DriverClass` and
 * `APIName` moved to `AIModelVendor`, so a model on its own no longer says which driver to
 * instantiate or what name to put on the wire — selecting a model without also selecting its vendor
 * yields something that cannot be run, and fails as a 404 with an empty message.
 *
 * Carried as a pair rather than stamped back onto the model entity, deliberately: those entities are
 * the ENGINE'S CACHE, so writing the winning vendor onto one would leak into every other caller in
 * the process and make the next request's answer depend on this one's.
 */
interface SimplePromptModelChoice {
    VendorID: string;
    /** The selected model row. */
    Model: MJAIModelEntityExtended;
    /** The vendor's driver class — what resolves the API key and instantiates the LLM. */
    DriverClass: string;
    /** The vendor's wire name for this model, falling back to the model's own APIName/Name. */
    APIName: string;
}

/** The caller-supplied `RunAIPrompt` arguments that change how a stored prompt runs. */
export interface PromptOverrideArguments {
    SystemPromptOverride?: string | null;
    SkipValidation?: boolean | null;
    OmitResultAndMessagesInRunLog?: boolean | null;
    OverrideModelId?: string | null;
    OverrideVendorId?: string | null;
    ConfigurationId?: string | null;
    ResponseFormat?: string | null;
    ConversationMessages?: Array<{ role?: string; content?: unknown }>;
}

/**
 * Whether a `RunAIPrompt` call changes the stored prompt's configuration or instructions, which
 * requires Update permission on `MJ: AI Prompts`.
 *
 * `systemPromptOverride` counts whenever it is present, including the empty string: the prompt
 * runner applies any non-null override, so `''` replaces the stored system instructions with
 * nothing. The model, vendor, configuration and response-format arguments only take effect when
 * non-empty, so an empty value for those is not an override.
 */
export function HasPromptMutatingOverride(args: PromptOverrideArguments): boolean {
    const hasPrivilegedMessageRole = Boolean(
        args.ConversationMessages?.some((m) => {
            const role = typeof m?.role === 'string' ? m.role.trim().toLowerCase() : '';
            return role === 'system' || role === 'developer';
        })
    );
    return (
        args.SystemPromptOverride != null ||
        args.SkipValidation === true ||
        args.OmitResultAndMessagesInRunLog === true ||
        Boolean(args.OverrideModelId) ||
        Boolean(args.OverrideVendorId) ||
        Boolean(args.ConfigurationId) ||
        Boolean(args.ResponseFormat) ||
        hasPrivilegedMessageRole
    );
}

@RefuseScopeLimitedPrincipals()
@RefuseImpersonationSessions()
@Resolver()
export class RunAIPromptResolver extends ResolverBase {
    /**
     * Internal method that handles the core AI prompt execution logic.
     * This method is called by both the regular and system user resolvers.
     * @private
     */
    private async executeAIPrompt(
        p: DatabaseProviderBase,
        promptId: string,
        userPayload: UserPayload,
        data?: string,
        overrideModelId?: string,
        overrideVendorId?: string,
        configurationId?: string,
        skipValidation?: boolean,
        templateData?: string,
        responseFormat?: string,
        temperature?: number,
        topP?: number,
        topK?: number,
        minP?: number,
        frequencyPenalty?: number,
        presencePenalty?: number,
        seed?: number,
        stopSequences?: string[],
        includeLogProbs?: boolean,
        topLogProbs?: number,
        messages?: string,
        rerunFromPromptRunID?: string,
        systemPromptOverride?: string,
        effortLevel?: string,
        omitResultAndMessagesInRunLog?: boolean
    ): Promise<AIPromptRunResult> {
        const startTime = Date.now();
        
        try {
            LogStatus(`=== RUNNING AI PROMPT FOR ID: ${promptId} ===`);

            // Parse data contexts (JSON strings)
            let parsedData = {};
            let parsedTemplateData = {};
            
            if (data) {
                try {
                    parsedData = JSON.parse(data);
                } catch (parseError) {
                    return {
                        success: false,
                        error: `Invalid JSON in data: ${(parseError as Error).message}`,
                        executionTimeMs: Date.now() - startTime
                    };
                }
            }

            if (templateData) {
                try {
                    parsedTemplateData = JSON.parse(templateData);
                } catch (parseError) {
                    return {
                        success: false,
                        error: `Invalid JSON in template data: ${(parseError as Error).message}`,
                        executionTimeMs: Date.now() - startTime
                    };
                }
            }

            // Get current user from payload
            const currentUser = this.GetUserFromPayload(userPayload);
            if (!currentUser) {
                return {
                    success: false,
                    error: 'Unable to determine current user',
                    executionTimeMs: Date.now() - startTime
                };
            }

            // Load the AI prompt entity
            const promptEntity = await p.GetEntityObject<MJAIPromptEntityExtended>('MJ: AI Prompts', currentUser);
            if (userPayload.isSystemUser !== true) {
                const canReadPrompt = promptEntity.EntityInfo.CheckPermissions(currentUser, EntityPermissionType.Read, false);
                if (!canReadPrompt) {
                    return {
                        success: false,
                        error: 'AI Prompt does not exist or you do not have access to it',
                        executionTimeMs: Date.now() - startTime
                    };
                }
            }
            await promptEntity.Load(promptId);
            
            if (!promptEntity.IsSaved) {
                return {
                    success: false,
                    error: 'AI Prompt does not exist or you do not have access to it',
                    executionTimeMs: Date.now() - startTime
                };
            }

            // Parse conversation messages early so we can inspect for privileged system/developer roles.
            let parsedConversationMessages: Array<{ role?: string; content?: unknown }> | undefined;
            if (messages) {
                try {
                    const parsed = JSON.parse(messages);
                    parsedConversationMessages = Array.isArray(parsed) ? parsed : [{ role: 'user', content: messages }];
                } catch {
                    parsedConversationMessages = [{ role: 'user', content: messages }];
                }
            }

            if (userPayload.isSystemUser !== true) {
                // Rerun ownership / readability gate: prevent cross-user prompt-run message exfiltration
                if (rerunFromPromptRunID && currentUser.IsOwner !== true) {
                    const priorRun = await p.GetEntityObject<MJAIPromptRunEntity>('MJ: AI Prompt Runs', currentUser); // prompt-run-writer-ok: caller-scoped read verifying ownership and RLS on rerunFromPromptRunID
                    const priorRunLoaded = await priorRun.Load(rerunFromPromptRunID);
                    if (!priorRunLoaded || !priorRun.IsSaved) {
                        return {
                            success: false,
                            error: 'AI Prompt Run does not exist or you do not have access to it',
                            executionTimeMs: Date.now() - startTime
                        };
                    }
                }

                // Override gate: require Update permission on MJ: AI Prompts when mutating prompt configuration or system instructions
                const hasPromptMutatingOverride = HasPromptMutatingOverride({
                    SystemPromptOverride: systemPromptOverride,
                    SkipValidation: skipValidation,
                    OmitResultAndMessagesInRunLog: omitResultAndMessagesInRunLog,
                    OverrideModelId: overrideModelId,
                    OverrideVendorId: overrideVendorId,
                    ConfigurationId: configurationId,
                    ResponseFormat: responseFormat,
                    ConversationMessages: parsedConversationMessages,
                });

                if (hasPromptMutatingOverride) {
                    const canUpdatePrompt = promptEntity.EntityInfo.CheckPermissions(currentUser, EntityPermissionType.Update, false);
                    if (!canUpdatePrompt) {
                        return {
                            success: false,
                            error: 'Modifying prompt configuration or system instructions requires Update permission on MJ: AI Prompts',
                            executionTimeMs: Date.now() - startTime
                        };
                    }
                }
            }

            // Check if prompt is active
            if (promptEntity.Status !== 'Active') {
                return {
                    success: false,
                    error: `AI Prompt "${promptEntity.Name}" is not active (Status: ${promptEntity.Status})`,
                    executionTimeMs: Date.now() - startTime
                };
            }

            // Create AI prompt runner and execute
            const promptRunner = new AIPromptRunner();
            
            // Build execution parameters
            const promptParams = new AIPromptParams();
            promptParams.prompt = promptEntity;
            promptParams.data = parsedData;
            promptParams.templateData = parsedTemplateData;
            promptParams.configurationId = configurationId;
            promptParams.contextUser = currentUser;
            promptParams.skipValidation = skipValidation || false;
            promptParams.rerunFromPromptRunID = rerunFromPromptRunID;
            promptParams.systemPromptOverride = systemPromptOverride;
            if (effortLevel != null && effortLevel.trim().length > 0) {
                promptParams.effortLevel = effortLevel.trim();
            }
            const isPrivateVisionPrompt =
                promptEntity.Name?.trim().toLowerCase() === 'desktop control - vision planner';
            if (omitResultAndMessagesInRunLog === true || isPrivateVisionPrompt) {
                promptParams.OmitResultAndMessagesInRunLog = true;
            }
            
            // Set override if model or vendor ID provided
            if (overrideModelId || overrideVendorId) {
                promptParams.override = {
                    modelId: overrideModelId,
                    vendorId: overrideVendorId
                };
            }
            
            // Apply parsed conversation messages if provided
            if (parsedConversationMessages) {
                promptParams.conversationMessages = parsedConversationMessages as AIPromptParams['conversationMessages'];
            }
            
            // If responseFormat is provided, override the prompt's default response format
            if (responseFormat) {
                // We'll need to override the prompt's response format setting
                // This will be handled in the AIPromptRunner when it builds the ChatParams
                promptEntity.ResponseFormat = responseFormat as MJAIPromptEntityExtended['ResponseFormat'];
            }

            // Build additional parameters for chat-specific settings
            const additionalParams: Record<string, number | boolean | string[]> = {};
            if (temperature != null) additionalParams.temperature = temperature;
            if (topP != null) additionalParams.topP = topP;
            if (topK != null) additionalParams.topK = topK;
            if (minP != null) additionalParams.minP = minP;
            if (frequencyPenalty != null) additionalParams.frequencyPenalty = frequencyPenalty;
            if (presencePenalty != null) additionalParams.presencePenalty = presencePenalty;
            if (seed != null) additionalParams.seed = seed;
            if (stopSequences != null) additionalParams.stopSequences = stopSequences;
            if (includeLogProbs != null) additionalParams.includeLogProbs = includeLogProbs;
            if (topLogProbs != null) additionalParams.topLogProbs = topLogProbs;

            // Only set additionalParameters if we have any
            if (Object.keys(additionalParams).length > 0) {
                promptParams.additionalParameters = additionalParams;
            }

            const reservation = userPayload.isSystemUser === true ? undefined : await PromptUsagePolicy.Reserve({
                Kind: 'StoredPrompt', User: currentUser, Provider: p, ModelID: overrideModelId,
                InputBytes: [data, templateData, messages, systemPromptOverride].reduce(
                    (sum, value) => sum + Buffer.byteLength(value ?? ''), 0),
                MaxTokens: promptParams.additionalParameters?.maxOutputTokens,
            });
            const result = await this.runStoredPrompt(promptRunner, promptParams, reservation);

            const executionTime = Date.now() - startTime;

            if (result.success) {
                LogStatus(`=== AI PROMPT RUN COMPLETED FOR: ${promptEntity.Name} (${executionTime}ms) ===`);
                
                return {
                    success: true,
                    output: result.rawResult,
                    parsedResult: typeof result.result === 'string' ? result.result : JSON.stringify(result.result),
                    rawResult: result.rawResult,
                    executionTimeMs: executionTime,
                    tokensUsed: result.tokensUsed,
                    promptRunId: result.promptRun?.ID,
                    validationResult: result.validationResult ? JSON.stringify(result.validationResult) : undefined,
                    chatResult: result.chatResult ? JSON.stringify(result.chatResult) : undefined,
                    modelName: result.modelInfo?.modelName ?? result.promptRun?.Model ?? undefined
                };
            } else {
                LogError('AI prompt execution failed:', undefined, result.errorMessage || result.promptRun?.ErrorMessage);
                return {
                    success: false,
                    error: 'AI prompt execution failed.',
                    executionTimeMs: executionTime,
                    promptRunId: result.promptRun?.ID,
                    modelName: result.modelInfo?.modelName ?? result.promptRun?.Model ?? undefined
                };
            }

        } catch (error) {
            const executionTime = Date.now() - startTime;
            LogError('AI prompt execution failed:', undefined, error);
            return {
                success: false,
                error: ResolvePublicOperationError({ Operation: 'Other', Error: error instanceof Error ? error : undefined }).Message,
                executionTimeMs: executionTime
            };
        }
    }

    private async runStoredPrompt(runner: AIPromptRunner, params: AIPromptParams, reservation?: PromptUsageReservation) {
        const started = Date.now();
        let result: Awaited<ReturnType<AIPromptRunner['ExecutePrompt']>>;
        try {
            result = await runner.ExecutePrompt(params);
        } catch (error) {
            await reservation?.Complete({ CostUsd: 0, TokensUsed: 0, DurationMs: Date.now() - started, UnpricedUnits: 1 });
            throw error;
        }
        if (!reservation) return result;
        const run = result.promptRun;
        if (!run) {
            await reservation.Release();
            return result;
        }
        const cost = run.TotalCost ?? run.Cost;
        const currency = run.CostCurrency?.trim().toUpperCase() || 'USD';
        const priced = currency === 'USD' && cost != null && Number.isFinite(cost) && cost >= 0;
        await reservation.Complete({
            PromptRunID: run.ID, DurationMs: Date.now() - started,
            TokensUsed: run.TokensUsedRollup ?? run.TokensUsed ?? result.tokensUsed ?? 0,
            CostUsd: priced ? cost : 0, UnpricedUnits: priced ? 0 : 1,
        });
        return result;
    }

    /**
     * Public mutation for regular users to run AI prompts with authentication.
     */
    @Mutation(() => AIPromptRunResult)
    async RunAIPrompt(
        @Arg('promptId') promptId: string,
        @Ctx() { userPayload, providers }: AppContext,
        @Arg('data', { nullable: true }) data?: string,
        @Arg('overrideModelId', { nullable: true }) overrideModelId?: string,
        @Arg('overrideVendorId', { nullable: true }) overrideVendorId?: string,
        @Arg('configurationId', { nullable: true }) configurationId?: string,
        @Arg('skipValidation', { nullable: true }) skipValidation?: boolean,
        @Arg('templateData', { nullable: true }) templateData?: string,
        @Arg('responseFormat', { nullable: true }) responseFormat?: string,
        @Arg('temperature', { nullable: true }) temperature?: number,
        @Arg('topP', { nullable: true }) topP?: number,
        @Arg('topK', () => Int, { nullable: true }) topK?: number,
        @Arg('minP', { nullable: true }) minP?: number,
        @Arg('frequencyPenalty', { nullable: true }) frequencyPenalty?: number,
        @Arg('presencePenalty', { nullable: true }) presencePenalty?: number,
        @Arg('seed', () => Int, { nullable: true }) seed?: number,
        @Arg('stopSequences', () => [String], { nullable: true }) stopSequences?: string[],
        @Arg('includeLogProbs', { nullable: true }) includeLogProbs?: boolean,
        @Arg('topLogProbs', () => Int, { nullable: true }) topLogProbs?: number,
        @Arg('messages', { nullable: true }) messages?: string,
        @Arg('rerunFromPromptRunID', { nullable: true }) rerunFromPromptRunID?: string,
        @Arg('systemPromptOverride', { nullable: true }) systemPromptOverride?: string,
        @Arg('effortLevel', { nullable: true }) effortLevel?: string,
        @Arg('omitResultAndMessagesInRunLog', { nullable: true }) omitResultAndMessagesInRunLog?: boolean
    ): Promise<AIPromptRunResult> {
        AssertNotImpersonationSession(userPayload, 'RunAIPrompt');
        // Check API key scope authorization for prompt execution
        await this.CheckAPIKeyScopeAuthorization('prompt:execute', promptId, userPayload);

        const p = GetReadWriteProvider(providers);
        return this.executeAIPrompt(
            p,
            promptId,
            userPayload,
            data,
            overrideModelId,
            overrideVendorId,
            configurationId,
            skipValidation,
            templateData,
            responseFormat,
            temperature,
            topP,
            topK,
            minP,
            frequencyPenalty,
            presencePenalty,
            seed,
            stopSequences,
            includeLogProbs,
            topLogProbs,
            messages,
            rerunFromPromptRunID,
            systemPromptOverride,
            effortLevel,
            omitResultAndMessagesInRunLog
        );
    }

    /**
     * System user query for running AI prompts with elevated privileges.
     * Requires the @RequireSystemUser decorator to ensure only system users can access.
     */
    @RequireSystemUser()
    @Query(() => AIPromptRunResult)
    async RunAIPromptSystemUser(
        @Arg('promptId') promptId: string,
        @Ctx() { userPayload, providers }: AppContext,
        @Arg('data', { nullable: true }) data?: string,
        @Arg('overrideModelId', { nullable: true }) overrideModelId?: string,
        @Arg('overrideVendorId', { nullable: true }) overrideVendorId?: string,
        @Arg('configurationId', { nullable: true }) configurationId?: string,
        @Arg('skipValidation', { nullable: true }) skipValidation?: boolean,
        @Arg('templateData', { nullable: true }) templateData?: string,
        @Arg('responseFormat', { nullable: true }) responseFormat?: string,
        @Arg('temperature', { nullable: true }) temperature?: number,
        @Arg('topP', { nullable: true }) topP?: number,
        @Arg('topK', () => Int, { nullable: true }) topK?: number,
        @Arg('minP', { nullable: true }) minP?: number,
        @Arg('frequencyPenalty', { nullable: true }) frequencyPenalty?: number,
        @Arg('presencePenalty', { nullable: true }) presencePenalty?: number,
        @Arg('seed', () => Int, { nullable: true }) seed?: number,
        @Arg('stopSequences', () => [String], { nullable: true }) stopSequences?: string[],
        @Arg('includeLogProbs', { nullable: true }) includeLogProbs?: boolean,
        @Arg('topLogProbs', () => Int, { nullable: true }) topLogProbs?: number,
        @Arg('messages', { nullable: true }) messages?: string,
        @Arg('rerunFromPromptRunID', { nullable: true }) rerunFromPromptRunID?: string,
        @Arg('systemPromptOverride', { nullable: true }) systemPromptOverride?: string,
        @Arg('effortLevel', { nullable: true }) effortLevel?: string
    ): Promise<AIPromptRunResult> {
        const p = GetReadWriteProvider(providers);
        return this.executeAIPrompt(
            p,
            promptId,
            userPayload,
            data,
            overrideModelId,
            overrideVendorId,
            configurationId,
            skipValidation,
            templateData,
            responseFormat,
            temperature,
            topP,
            topK,
            minP,
            frequencyPenalty,
            presencePenalty,
            seed,
            stopSequences,
            includeLogProbs,
            topLogProbs,
            messages,
            rerunFromPromptRunID,
            systemPromptOverride,
            effortLevel
        );
    }

    /** The `AI Model Types.Name` that means "a chat LLM", compared lowercased. */
    private static readonly simplePromptLLMTypeName = 'llm';

    /**
     * Selects a runnable model + vendor for simple prompt execution.
     *
     * ## What was wrong (#3532)
     *
     * Four defects stacked here, and each reported as something unrelated to its actual cause:
     *
     * 1. `GetAIAPIKey(model.DriverClass)` threw on a row with a null `DriverClass`, so ONE malformed
     *    row took out prompt execution with `Cannot read properties of null (reading 'toUpperCase')`.
     *    Fixed at the source in `AIAPIKeys.GetAPIKey` — a row with no driver has no key, which is an
     *    answer, not a crash.
     * 2. The filter read `m.AIModelType`, a VIRTUAL column that is not populated on the engine's
     *    model objects, so the candidate list came out empty and the caller was told "No AI models
     *    with valid API keys found" — a message about keys for a problem with nothing to do with
     *    keys. This now resolves the type through `ModelTypesByID` (an ID lookup that cannot be
     *    absent), falling back to the virtual column rather than depending on it.
     * 3. `DriverClass` lives on the model's VENDOR now, so `GetAIAPIKey(model.DriverClass)` could
     *    never match and the list stayed empty — the same misleading key message again.
     * 4. `APIName` also moved to the vendor, so `chatParams.model` went out empty and the provider
     *    answered 404 with an empty error message, which reads as "that model doesn't exist" and
     *    sends you to check a model list where the model is plainly present.
     *
     * ## How it selects now
     *
     * Vendor-first, through MJ's own rules rather than a local guess: for each Active LLM model, its
     * Active **inference-provider** vendors (`AIEngine.IsInferenceProvider` — the same predicate
     * `AIPromptRunner` uses) in `Priority` order, and the first whose `DriverClass` resolves an API
     * key wins. Deliberately NOT "any vendor whose driver class ends in LLM": that heuristic admits
     * model-developer vendor rows that are not serving endpoints at all.
     *
     * @throws When nothing is runnable — with a message that says WHICH of the three reasons it was.
     */
    private async selectModelForSimplePrompt(
        preferredModels: string[] | undefined,
        modelPower: string,
        contextUser: UserInfo,
        provider: DatabaseProviderBase
    ): Promise<SimplePromptModelChoice> {
        // Ensure AI Engine is configured
        await AIEngine.Instance.Config(false, contextUser, provider);

        const llmModels = AIEngine.Instance.Models.filter(m => m.IsActive === true && this.isLLMModel(m));
        if (llmModels.length === 0) {
            throw new Error('No Active LLM models are configured. Check the AI Models list and their AI Model Type.');
        }

        const candidates: SimplePromptModelChoice[] = [];
        let modelsWithAnInferenceVendor = 0;
        for (const model of llmModels) {
            const vendors = this.inferenceVendorsFor(model);
            if (vendors.length === 0) {
                continue;
            }
            modelsWithAnInferenceVendor++;
            const runnable = vendors.find(v => {
                const apiKey = GetAIAPIKey(v.DriverClass);
                return !!apiKey && apiKey.trim().length > 0;
            });
            if (runnable) {
                candidates.push({
                    Model: model,
                    VendorID: runnable.VendorID,
                    DriverClass: runnable.DriverClass,
                    APIName: runnable.APIName?.trim() || model.APINameOrName
                });
            }
        }

        if (candidates.length === 0) {
            // Say which wall was hit. The old single message blamed API keys for every cause, which
            // is what made this expensive: it sends you to your environment for a metadata problem.
            throw new Error(
                modelsWithAnInferenceVendor === 0
                    ? `${llmModels.length} Active LLM model(s) found, but none has an Active inference-provider vendor. `
                      + 'Check the AI Model Vendors rows (Status and Vendor Type).'
                    : `${modelsWithAnInferenceVendor} LLM model(s) have an Active inference-provider vendor, but no API `
                      + 'key resolved for any of their driver classes. Check AI_VENDOR_API_KEY__<DriverClass> in the environment.'
            );
        }

        // Try preferred models first if provided
        if (preferredModels && preferredModels.length > 0) {
            for (const preferred of preferredModels) {
                // All three names a caller could plausibly hold. `c.APIName` is the VENDOR's wire
                // name, which is an implementation detail the caller has no reason to know — before
                // the vendor split, `preferredModels` was matched against the MODEL's own APIName,
                // and dropping it would silently downgrade those callers to power selection.
                const choice = candidates.find(c =>
                    c.Model.Name === preferred ||
                    c.Model.APIName === preferred ||
                    c.APIName === preferred
                );
                if (choice) {
                    LogStatus(`Selected preferred model: ${choice.Model.Name} (${choice.DriverClass}/${choice.APIName})`);
                    return choice;
                }
            }
            LogStatus('No preferred models available, falling back to power selection');
        }

        // Sort by PowerRank for power-based selection
        candidates.sort((a, b) => (b.Model.PowerRank || 0) - (a.Model.PowerRank || 0));

        let selected: SimplePromptModelChoice;
        switch (modelPower) {
            case 'lowest':
                selected = candidates[candidates.length - 1];
                break;
            case 'highest':
                selected = candidates[0];
                break;
            case 'medium':
            default:
                const midIndex = Math.floor(candidates.length / 2);
                selected = candidates[midIndex];
                break;
        }

        LogStatus(`Selected model by power (${modelPower || 'medium'}): ${selected.Model.Name} (${selected.DriverClass}/${selected.APIName})`);
        return selected;
    }

    /**
     * Whether a model is an LLM, resolved through the model TYPE rather than the `AIModelType`
     * virtual column (#3532 defect 2).
     *
     * `AIModelTypeID` is a real FK the engine always carries; `AIModelType` is a view column that may
     * not survive onto the cached objects. Reading the column directly is what silently emptied the
     * candidate list. The column is still consulted as a fallback so this is strictly more tolerant
     * than before, never less.
     */
    private isLLMModel(model: MJAIModelEntityExtended): boolean {
        const typeName = AIEngine.Instance.ModelTypesByID.get(model.AIModelTypeID)?.Name ?? model.AIModelType;
        return typeName?.trim().toLowerCase() === RunAIPromptResolver.simplePromptLLMTypeName;
    }

    /**
     * This model's Active INFERENCE-PROVIDER vendors, lowest numeric `Priority` first (so direct
     * vendors like priority `1` precede aggregators like priority `50`) — the rows that can
     * actually serve it.
     *
     * Uses `AIEngine.IsInferenceProvider`, the same memoized predicate `AIPromptRunner` selects with,
     * rather than pattern-matching the driver class name. A vendor can be attached to a model as its
     * DEVELOPER without serving an endpoint, and treating those as runnable is how you get a driver
     * that instantiates and then cannot answer.
     */
    private inferenceVendorsFor(model: MJAIModelEntityExtended): MJAIModelVendorEntity[] {
        const vendors = AIEngine.Instance.ModelVendorsByModelID.get(model.ID) ?? model.ModelVendors ?? [];
        return vendors
            .filter(v => v.Status === 'Active' && AIEngine.Instance.IsInferenceProvider(v) && !!v.DriverClass)
            .sort((a, b) => (a.Priority ?? Number.MAX_SAFE_INTEGER) - (b.Priority ?? Number.MAX_SAFE_INTEGER));
    }
    
    /**
     * Selects a local embedding model by size: `'small'` is the lowest-PowerRank active local model;
     * `'medium'` and anything else is the platform default (`AIEngine.DefaultLocalEmbeddingModel`).
     * Picking by position in the list would shift whenever a model is added.
     * @private
     */
    private selectEmbeddingModelBySize(modelSize: string): MJAIModelEntityExtended {
        const engine = AIEngine.Instance;
        const model = modelSize === 'small' ? engine.LowestPowerLocalEmbeddingModel : engine.DefaultLocalEmbeddingModel;
        if (!model) {
            throw new Error('No local embedding models available');
        }
        return model;
    }
    
    /**
     * Helper method to build chat messages from system prompt and optional message history
     * @private
     */
    private buildChatMessages(systemPrompt: string, messagesJson?: string): ChatMessage[] {
        const messages: ChatMessage[] = [];
        
        // Add system prompt
        if (systemPrompt && systemPrompt.trim().length > 0) {
            messages.push({
                role: ChatMessageRole.system,
                content: systemPrompt
            });
        }
        
        // Add message history if provided
        if (messagesJson) {
            try {
                const parsedMessages = JSON.parse(messagesJson);
                if (Array.isArray(parsedMessages)) {
                    for (const msg of parsedMessages) {
                        if (msg.message && msg.role) {
                            messages.push({
                                role: msg.role === 'user' ? ChatMessageRole.user : ChatMessageRole.assistant,
                                content: msg.message
                            });
                        }
                    }
                }
                else if (messagesJson?.length > 0) {
                    // messages maybe just has a simple string in it so add
                    // as a single message
                    messages.push({
                        role: ChatMessageRole.user,
                        content: messagesJson
                    });
                }
            } catch (e) {
                if (messagesJson?.length > 0) {
                    // messages maybe just has a simple string in it so add
                    // as a single message
                    messages.push({
                        role: ChatMessageRole.user,
                        content: messagesJson
                    });
                }
                LogError('Failed to parse messages JSON.');
            }
        }
        
        return messages;
    }
    
    /**
     * Helper method to format simple prompt result
     * @private
     */
    private formatSimpleResult(chatResult: Awaited<ReturnType<BaseLLM['ChatCompletion']>>, model: MJAIModelEntityExtended, executionTime: number): SimplePromptResult {
        if (!chatResult || !chatResult.success) {
            return {
                success: false,
                error: 'Simple prompt execution failed.',
                modelName: model.Name,
                executionTimeMs: executionTime
            };
        }
        
        const resultContent = GetTextFromContent(chatResult.data?.choices?.[0]?.message?.content ?? '');
        
        // Try to extract JSON from the result
        let resultObject: object | string | number | boolean | null = null;
        try {
            // First try to parse the entire result as JSON
            resultObject = JSON.parse(resultContent);
        } catch (e) {
            // Try to find JSON within the text
            const jsonMatch = resultContent.match(/\{[\s\S]*\}|\[[\s\S]*\]/);
            if (jsonMatch) {
                try {
                    resultObject = JSON.parse(jsonMatch[0]);
                } catch (e2) {
                    // No valid JSON found
                }
            }
        }
        
        return {
            success: true,
            result: resultContent,
            resultObject: resultObject ? JSON.stringify(resultObject) : undefined,
            modelName: model.Name,
            executionTimeMs: executionTime
        };
    }
    
    /**
     * Execute a simple prompt without requiring a stored AI Prompt entity.
     * This is designed for interactive components that need quick AI responses.
     */
    @Mutation(() => SimplePromptResult)
    async ExecuteSimplePrompt(
        @Arg('systemPrompt') systemPrompt: string,
        @Ctx() { userPayload, providers }: PromptContext,
        @Arg('messages', { nullable: true }) messages?: string,
        @Arg('preferredModels', () => [String], { nullable: true }) preferredModels?: string[],
        @Arg('modelPower', { nullable: true }) modelPower?: string,
        @Arg('responseFormat', { nullable: true }) responseFormat?: string,
        @Arg('effortLevel', { nullable: true }) effortLevel?: string
    ): Promise<SimplePromptResult> {
        AssertNotImpersonationSession(userPayload, 'ExecuteSimplePrompt');
        // Check API key scope authorization for simple prompt execution
        await this.CheckAPIKeyScopeAuthorization('prompt:execute', '*', userPayload);

        const startTime = Date.now();

        try {
            LogStatus(`=== EXECUTING SIMPLE PROMPT ===`);
            
            // Get current user
            const currentUser = this.GetUserFromPayload(userPayload);
            const provider = GetReadWriteProvider(providers);
            if (!currentUser?.ID?.trim() || !provider) {
                return {
                    success: false,
                    error: 'Unable to determine current user',
                    modelName: 'Unknown',
                    executionTimeMs: Date.now() - startTime
                };
            }
            
            // Select a runnable model + vendor (#3532 — the driver and wire name live on the vendor)
            const choice = await this.selectModelForSimplePrompt(
                preferredModels,
                modelPower || 'medium',
                currentUser, provider
            );
            const model = choice.Model;
            
            // Build chat messages
            const chatMessages = this.buildChatMessages(systemPrompt, messages);
            
            if (chatMessages.length === 0) {
                return {
                    success: false,
                    error: 'No messages to send to model',
                    modelName: model.Name,
                    executionTimeMs: Date.now() - startTime
                };
            }
            
            // Match the exact active inference AIModelVendor row for choice.DriverClass so privacy
            // evaluation inspects the exact vendor/hosting-type being instantiated (P1-3).
            const matchedModelVendor = (AIEngine.Instance.ModelVendors ?? []).find(
                (mv) =>
                    UUIDsEqual(mv.ModelID, model.ID) &&
                    typeof mv.Status === 'string' && mv.Status.trim().toLowerCase() === 'active' &&
                    AIEngine.Instance.IsInferenceProvider(mv) &&
                    mv.DriverClass === choice.DriverClass
            );

            // Create LLM instance through AIEngine's privacy-governed driver gateway
            const { driver: llm } = await AIEngine.Instance.CreateGovernedAIDriver<BaseLLM>({
                Model: model,
                VendorID: matchedModelVendor?.VendorID,
                ModelVendorID: matchedModelVendor?.ID,
                ModelVendor: matchedModelVendor,
                DriverClass: choice.DriverClass,
                BaseClass: BaseLLM,
                Subsystem: 'MJServer.ExecuteSimplePrompt',
                ContextUser: currentUser,
            });
            
            if (!llm) {
                return {
                    success: false,
                    error: `Failed to create LLM instance for model ${model.Name}`,
                    modelName: model.Name,
                    executionTimeMs: Date.now() - startTime
                };
            }
            
            // Build chat parameters
            const chatParams = new ChatParams();
            chatParams.messages = chatMessages;
            chatParams.model = choice.APIName;

            // Refuse an empty wire name here rather than sending it (#3532 defect 4). An empty
            // `model` comes back as a 404 with an empty error message, which reads as "that model
            // doesn't exist" and sends you to the provider's model list, where it plainly does.
            if (!chatParams.model?.trim()) {
                return {
                    success: false,
                    error: `Model '${model.Name}' has no API name on its '${choice.DriverClass}' vendor row, so there is `
                        + 'nothing to send as the model name. Set AIModelVendor.APIName (or the model\'s APIName).',
                    modelName: model.Name,
                    executionTimeMs: Date.now() - startTime
                };
            }
            
            if (responseFormat) {
                // Cast to valid response format type
                chatParams.responseFormat = responseFormat as 'Any' | 'Text' | 'Markdown' | 'JSON' | 'ModelSpecific';
            }

            if (effortLevel?.trim()) {
                chatParams.effortLevel = effortLevel.trim();
            }
            
            // Execute the chat completion
            const reservation = userPayload.isSystemUser === true ? undefined : await PromptUsagePolicy.Reserve({
                Kind: 'SimplePrompt', User: currentUser, Provider: provider, ModelID: model.ID, VendorID: choice.VendorID,
                InputBytes: Buffer.byteLength(JSON.stringify(chatMessages)), MaxTokens: chatParams.maxOutputTokens,
            });
            const usage = new DirectUsage(reservation, model.ID, choice.VendorID);
            let result: Awaited<ReturnType<BaseLLM['ChatCompletion']>>;
            try {
                result = await llm.ChatCompletion(chatParams);
                if (result.success || result.data?.usage) usage.Record(result.data?.usage);
            } finally {
                await usage.Finish();
            }
            
            const executionTime = Date.now() - startTime;
            LogStatus(`=== SIMPLE PROMPT COMPLETED (${executionTime}ms) ===`);
            
            // Format and return the result
            return this.formatSimpleResult(result, model, executionTime);
            
        } catch (error) {
            const executionTime = Date.now() - startTime;
            const safeMessage = IsClientSafeRefusal(error) && error instanceof Error ? error.message : 'Simple prompt execution failed.';
            LogError('Simple prompt execution failed:', undefined, error);
            return {
                success: false,
                error: safeMessage,
                modelName: 'Unknown',
                executionTimeMs: executionTime
            };
        }
    }
    
    /**
     * System user query for executing simple prompts with elevated privileges
     */
    @RequireSystemUser()
    @Query(() => SimplePromptResult)
    async ExecuteSimplePromptSystemUser(
        @Arg('systemPrompt') systemPrompt: string,
        @Ctx() { userPayload, providers }: PromptContext,
        @Arg('messages', { nullable: true }) messages?: string,
        @Arg('preferredModels', () => [String], { nullable: true }) preferredModels?: string[],
        @Arg('modelPower', { nullable: true }) modelPower?: string,
        @Arg('responseFormat', { nullable: true }) responseFormat?: string,
        @Arg('effortLevel', { nullable: true }) effortLevel?: string
    ): Promise<SimplePromptResult> {
        // Reuse the same logic as the regular mutation
        return this.ExecuteSimplePrompt(systemPrompt, { userPayload, providers }, messages, preferredModels, modelPower, responseFormat, effortLevel);
    }
    
    /**
     * Generate embeddings for text using local embedding models.
     * Designed for interactive components that need fast similarity calculations.
     */
    @Mutation(() => EmbedTextResult)
    async EmbedText(
        @Arg('textToEmbed', () => [String]) textToEmbed: string[],
        @Arg('modelSize') modelSize: string,
        @Ctx() { userPayload, providers }: PromptContext,
        @Arg('inputType', { nullable: true, description: "'query' for search text, 'document' (default) for text that is stored and compared" }) inputType?: string
    ): Promise<EmbedTextResult> {
        AssertNotImpersonationSession(userPayload, 'EmbedText');
        // Check API key scope authorization for embedding generation
        await this.CheckAPIKeyScopeAuthorization('embedding:generate', '*', userPayload);

        try {
            LogStatus(`=== GENERATING EMBEDDINGS for ${textToEmbed.length} text(s) ===`);
            
            // Get current user
            const currentUser = this.GetUserFromPayload(userPayload);
            const provider = GetReadWriteProvider(providers);
            if (!currentUser?.ID?.trim() || !provider) {
                return {
                    embeddings: [],
                    modelName: 'Unknown',
                    vectorDimensions: 0,
                    error: 'Unable to determine current user'
                };
            }
            
            if (textToEmbed.length > LimitsConfigResolver.Resolve().Limits.ResourceGuards.MaxVectorBatchSize) {
                return { embeddings: [], modelName: 'Unknown', vectorDimensions: 0, error: 'Embedding batch limit exceeded.' };
            }
            // Ensure AI Engine is configured
            await AIEngine.Instance.Config(false, currentUser, provider);
            
            const role = inputType === 'query' || inputType === 'document' ? inputType : undefined;
            if (inputType != null && !role) {
                return { embeddings: [], modelName: 'Unknown', vectorDimensions: 0, error: `inputType must be 'query' or 'document'` };
            }

            // Select embedding model by size
            const model = this.selectEmbeddingModelBySize(modelSize);
            
            LogStatus(`Using embedding model: ${model.Name}`);
            
            const embeddings = await this.embedBatch(textToEmbed, model, role, currentUser, provider, userPayload.isSystemUser === true);

            // Get vector dimensions from first successful embedding
            const vectorDimensions = embeddings.find(e => e.length > 0)?.length || 0;
            
            LogStatus(`=== EMBEDDINGS GENERATED: ${embeddings.length} vectors of ${vectorDimensions} dimensions ===`);
            
            return {
                embeddings,
                modelName: model.Name,
                vectorDimensions,
                error: undefined
            };
            
        } catch (error) {
            const safeMessage = IsClientSafeRefusal(error) && error instanceof Error ? error.message : 'Embedding generation failed.';
            LogError('Embedding generation failed:', undefined, error);
            return {
                embeddings: [],
                modelName: 'Unknown',
                vectorDimensions: 0,
                error: safeMessage
            };
        }
    }
    
    private async embedBatch(texts: string[], model: MJAIModelEntityExtended, inputType: 'query' | 'document' | undefined,
        user: UserInfo, provider: DatabaseProviderBase, skipUsageReservation = false): Promise<number[][]> {
        const units = texts.filter(text => text?.trim()).length;
        if (!units) return texts.map(() => []);
        const vendors = (model.ModelVendors ?? []).filter(v => v.DriverClass === model.DriverClass && v.APIName === model.APIName);
        const vendor = vendors.find(v => AIEngine.Instance.IsInferenceProvider(v)) ?? vendors[0];
        const reservation = skipUsageReservation ? undefined : await PromptUsagePolicy.Reserve({
            Kind: 'Embedding', User: user, Provider: provider, ModelID: model.ID, VendorID: vendor?.VendorID, Units: units,
        });
        const usage = new DirectUsage(reservation, model.ID, vendor?.VendorID);
        const embeddings: number[][] = [];
        try {
            for (const text of texts) {
                const result = text?.trim() ? await AIEngine.Instance.EmbedText(model, text, undefined, { inputType }) : null;
                if (result?.vector?.length || result?.ModelUsage) usage.Record(result.ModelUsage);
                embeddings.push(result?.vector ?? []);
            }
            return embeddings;
        } finally {
            await usage.Finish();
        }
    }

    /**
     * System user query for generating embeddings with elevated privileges
     */
    @RequireSystemUser()
    @Query(() => EmbedTextResult)
    async EmbedTextSystemUser(
        @Arg('textToEmbed', () => [String]) textToEmbed: string[],
        @Arg('modelSize') modelSize: string,
        @Ctx() { userPayload, providers }: PromptContext,
        @Arg('inputType', { nullable: true, description: "'query' for search text, 'document' (default) for text that is stored and compared" }) inputType?: string
    ): Promise<EmbedTextResult> {
        // Reuse the same logic as the regular mutation
        return this.EmbedText(textToEmbed, modelSize, { userPayload, providers }, inputType);
    }
}