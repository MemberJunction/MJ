import { LogError, LogStatusEx } from "@memberjunction/core";
import { GraphQLDataProvider } from "./graphQLDataProvider";
import { gql } from "graphql-request";
import { ExecuteAgentParams, ExecuteAgentResult, MJAIAgentRunEntityExtended } from "@memberjunction/ai-core-plus";
import type { DecisionAnswer, DecisionQuestion, EmbeddingInputType } from "@memberjunction/ai";
import { SafeJSONParse, CleanAndParseJSON, UUIDsEqual } from "@memberjunction/global";
import { FireAndForgetHelper, StallDecision } from "./fireAndForgetHelper";

/** Mutable holder for the most recent run id observed on the PubSub stream. */
interface RunIdRef { id?: string; }

/**
 * Client for executing AI operations through GraphQL.
 * This class provides an easy way to execute AI prompts and agents from a client application.
 * 
 * The GraphQLAIClient follows the same naming convention as other GraphQL clients
 * in the MemberJunction ecosystem, such as GraphQLActionClient and GraphQLSystemUserClient.
 * 
 * @example
 * ```typescript
 * // Create the client
 * const aiClient = new GraphQLAIClient(graphQLProvider);
 * 
 * // Run an AI prompt
 * const promptResult = await aiClient.RunAIPrompt({
 *   promptId: "prompt-id",
 *   data: { context: "user data" },
 *   temperature: 0.7
 * });
 * 
 * // Run an AI agent
 * const agentResult = await aiClient.RunAIAgent({
 *   agentId: "agent-id",
 *   messages: [{ role: "user", content: "Hello" }],
 *   sessionId: "session-123"
 * });
 * ```
 */
export class GraphQLAIClient {
    /**
     * The GraphQLDataProvider instance used to execute GraphQL requests
     * @private
     */
    private _dataProvider: GraphQLDataProvider;

    /**
     * Creates a new GraphQLAIClient instance.
     * @param dataProvider The GraphQL data provider to use for queries
     */
    constructor(dataProvider: GraphQLDataProvider) {
        this._dataProvider = dataProvider;
    }

    /**
     * Run an AI prompt with the specified parameters.
     * 
     * This method invokes an AI prompt on the server through GraphQL and returns the result.
     * Parameters are automatically serialized as needed, and results are parsed for consumption.
     * 
     * @param params The parameters for running the AI prompt
     * @returns A Promise that resolves to a RunAIPromptResult object
     * 
     * @example
     * ```typescript
     * const result = await aiClient.RunAIPrompt({
     *   promptId: "prompt-id",
     *   data: { key: "value" },
     *   temperature: 0.7,
     *   topP: 0.9
     * });
     * 
     * if (result.success) {
     *   console.log('Output:', result.output);
     *   console.log('Parsed Result:', result.parsedResult);
     * } else {
     *   console.error('Error:', result.error);
     * }
     * ```
     */
    public async RunAIPrompt(params: RunAIPromptParams): Promise<RunAIPromptResult> {
        try {
            // Build the mutation with all possible parameters
            const mutation = gql`
                mutation RunAIPrompt(
                    $promptId: String!,
                    $data: String,
                    $overrideModelId: String,
                    $overrideVendorId: String,
                    $configurationId: String,
                    $skipValidation: Boolean,
                    $templateData: String,
                    $responseFormat: String,
                    $temperature: Float,
                    $topP: Float,
                    $topK: Int,
                    $minP: Float,
                    $frequencyPenalty: Float,
                    $presencePenalty: Float,
                    $seed: Int,
                    $stopSequences: [String!],
                    $includeLogProbs: Boolean,
                    $topLogProbs: Int,
                    $messages: String,
                    $rerunFromPromptRunID: String,
                    $systemPromptOverride: String
                ) {
                    RunAIPrompt(
                        promptId: $promptId,
                        data: $data,
                        overrideModelId: $overrideModelId,
                        overrideVendorId: $overrideVendorId,
                        configurationId: $configurationId,
                        skipValidation: $skipValidation,
                        templateData: $templateData,
                        responseFormat: $responseFormat,
                        temperature: $temperature,
                        topP: $topP,
                        topK: $topK,
                        minP: $minP,
                        frequencyPenalty: $frequencyPenalty,
                        presencePenalty: $presencePenalty,
                        seed: $seed,
                        stopSequences: $stopSequences,
                        includeLogProbs: $includeLogProbs,
                        topLogProbs: $topLogProbs,
                        messages: $messages,
                        rerunFromPromptRunID: $rerunFromPromptRunID,
                        systemPromptOverride: $systemPromptOverride
                    ) {
                        success
                        output
                        parsedResult
                        error
                        executionTimeMs
                        tokensUsed
                        promptRunId
                        rawResult
                        validationResult
                        chatResult
                    }
                }
            `;

            // Prepare variables, serializing complex objects to JSON strings
            const variables = this.preparePromptVariables(params);

            // Execute the mutation
            const result = await this._dataProvider.ExecuteGQL(mutation, variables);

            // Process and return the result
            return this.processPromptResult(result);
        } catch (e) {
            return this.handlePromptError(e);
        }
    }

    /**
     * Prepares variables for the AI prompt mutation
     * @param params The prompt parameters
     * @returns The prepared variables for GraphQL
     * @private
     */
    private preparePromptVariables(params: RunAIPromptParams): Record<string, any> {
        const variables: Record<string, any> = {
            promptId: params.promptId
        };

        // Serialize complex objects to JSON strings
        if (params.data !== undefined) {
            variables.data = typeof params.data === 'object' ? JSON.stringify(params.data) : params.data;
        }
        if (params.templateData !== undefined) {
            variables.templateData = typeof params.templateData === 'object' ? JSON.stringify(params.templateData) : params.templateData;
        }
        if (params.messages !== undefined) {
            variables.messages = JSON.stringify(params.messages);
        }

        // Add optional scalar parameters
        if (params.overrideModelId !== undefined) variables.overrideModelId = params.overrideModelId;
        if (params.overrideVendorId !== undefined) variables.overrideVendorId = params.overrideVendorId;
        if (params.configurationId !== undefined) variables.configurationId = params.configurationId;
        if (params.skipValidation !== undefined) variables.skipValidation = params.skipValidation;
        if (params.responseFormat !== undefined) variables.responseFormat = params.responseFormat;
        if (params.temperature !== undefined) variables.temperature = params.temperature;
        if (params.topP !== undefined) variables.topP = params.topP;
        if (params.topK !== undefined) variables.topK = params.topK;
        if (params.minP !== undefined) variables.minP = params.minP;
        if (params.frequencyPenalty !== undefined) variables.frequencyPenalty = params.frequencyPenalty;
        if (params.presencePenalty !== undefined) variables.presencePenalty = params.presencePenalty;
        if (params.seed !== undefined) variables.seed = params.seed;
        if (params.stopSequences !== undefined) variables.stopSequences = params.stopSequences;
        if (params.includeLogProbs !== undefined) variables.includeLogProbs = params.includeLogProbs;
        if (params.topLogProbs !== undefined) variables.topLogProbs = params.topLogProbs;
        if (params.rerunFromPromptRunID !== undefined) variables.rerunFromPromptRunID = params.rerunFromPromptRunID;
        if (params.systemPromptOverride !== undefined) variables.systemPromptOverride = params.systemPromptOverride;

        return variables;
    }

    /**
     * Processes the result from the AI prompt mutation
     * @param result The raw GraphQL result
     * @returns The processed RunAIPromptResult
     * @private
     */
    private processPromptResult(result: any): RunAIPromptResult {
        if (!result?.RunAIPrompt) {
            throw new Error("Invalid response from server");
        }

        const promptResult = result.RunAIPrompt;

        // Parse JSON results if they exist
        let parsedResult: any;
        let validationResult: any;
        let chatResult: any;

        try {
            if (promptResult.parsedResult) {
                parsedResult = CleanAndParseJSON(promptResult.parsedResult);
            }
        } catch (e) {
            // Keep as string if parsing fails
            parsedResult = promptResult.parsedResult;
        }

        try {
            if (promptResult.validationResult) {
                validationResult = JSON.parse(promptResult.validationResult);
            }
        } catch (e) {
            validationResult = promptResult.validationResult;
        }

        try {
            if (promptResult.chatResult) {
                chatResult = JSON.parse(promptResult.chatResult);
            }
        } catch (e) {
            chatResult = promptResult.chatResult;
        }

        return {
            success: promptResult.success,
            output: promptResult.output,
            parsedResult,
            error: promptResult.error,
            executionTimeMs: promptResult.executionTimeMs,
            tokensUsed: promptResult.tokensUsed,
            promptRunId: promptResult.promptRunId,
            rawResult: promptResult.rawResult,
            validationResult,
            chatResult
        };
    }

    /**
     * Handles errors in the AI prompt execution
     * @param e The error
     * @returns An error result
     * @private
     */
    private handlePromptError(e: unknown): RunAIPromptResult {
        const error = e as Error;
        LogError(`Error running AI prompt: ${error}`);
        return {
            success: false,
            error: error.message || 'Unknown error occurred'
        };
    }

    /**
     * Run a typed decision (Likelihood, Choice, Score) on the server in one round trip.
     *
     * This calls the `RunDecision` mutation, the fast path for browser features with a tight latency
     * budget such as routing a message or checking for a duplicate: it carries none of the
     * `Run Decision` action's execution overhead. The questions and the state are serialized for the
     * wire and the answers parsed back.
     *
     * The method never throws. A failure on the server or in transport is `Success: false` with an
     * `ErrorMessage` and empty `Answers`.
     *
     * @param params The questions, the state, and optionally the prompt and a timeout
     * @returns A Promise that resolves to the answers by question key, or the reason there are none
     *
     * @example
     * ```typescript
     * const result = await aiClient.RunDecision({
     *   State: { message: "Show me last quarter's renewals" },
     *   Questions: {
     *     route: {
     *       Kind: 'Choice',
     *       Instructions: 'Which agent should answer this message?',
     *       Options: [
     *         { Value: 'sage', Description: 'General questions about the product' },
     *         { Value: 'analyst', Description: 'Questions about data and reports' }
     *       ]
     *     }
     *   },
     *   TimeoutMS: 250
     * });
     *
     * const route = result.Answers.route;
     * if (result.Success && route?.Kind === 'Choice') {
     *   console.log(`Route to ${route.Value} (confidence ${route.Confidence})`);
     * }
     * ```
     */
    public async RunDecision(params: RunDecisionParams): Promise<RunDecisionResult> {
        try {
            const mutation = gql`
                mutation RunDecision(
                    $state: String!,
                    $questions: String!,
                    $promptId: String,
                    $promptName: String,
                    $timeoutMS: Int
                ) {
                    RunDecision(
                        state: $state,
                        questions: $questions,
                        promptId: $promptId,
                        promptName: $promptName,
                        timeoutMS: $timeoutMS
                    ) {
                        success
                        errorMessage
                        answersJSON
                        promptRunId
                        modelName
                        resolvedModel
                        executionTimeMs
                    }
                }
            `;

            const variables = this.prepareDecisionVariables(params);
            const result: RunDecisionResponse | null | undefined = await this._dataProvider.ExecuteGQL(mutation, variables);
            return this.processDecisionResult(result);
        } catch (e) {
            return this.handleDecisionError(e);
        }
    }

    /**
     * Prepares the variables for the decision mutation: the questions as JSON, and the state as-is
     * when it is text or as JSON when it is an object.
     */
    private prepareDecisionVariables(params: RunDecisionParams): RunDecisionVariables {
        const variables: RunDecisionVariables = {
            state: typeof params.State === 'string' ? params.State : JSON.stringify(params.State),
            questions: JSON.stringify(params.Questions)
        };
        if (params.PromptID !== undefined) variables.promptId = params.PromptID;
        if (params.PromptName !== undefined) variables.promptName = params.PromptName;
        if (params.TimeoutMS !== undefined) variables.timeoutMS = params.TimeoutMS;
        return variables;
    }

    /**
     * Maps the decision mutation's result. The answers are returned only on success, so a caller
     * never acts on partial ones; answers that cannot be read turn the result into a failure.
     */
    private processDecisionResult(result: RunDecisionResponse | null | undefined): RunDecisionResult {
        const decision = result?.RunDecision;
        if (!decision) {
            throw new Error('Invalid response from server');
        }
        const details = {
            PromptRunID: decision.promptRunId ?? undefined,
            ModelName: decision.modelName ?? undefined,
            ResolvedModel: decision.resolvedModel ?? undefined,
            ExecutionTimeMs: decision.executionTimeMs ?? undefined
        };
        if (!decision.success) {
            return { ...details, Success: false, ErrorMessage: decision.errorMessage || 'Decision execution failed', Answers: {} };
        }
        const answers = this.parseDecisionAnswers(decision.answersJSON);
        if (typeof answers === 'string') {
            return { ...details, Success: false, ErrorMessage: answers, Answers: {} };
        }
        return { ...details, Success: true, Answers: answers };
    }

    /** Parses the answers the server sent, or returns why they cannot be used. */
    private parseDecisionAnswers(answersJSON: string | null | undefined): Record<string, DecisionAnswer> | string {
        if (!answersJSON) {
            return 'The server returned no answers';
        }
        let parsed: unknown;
        try {
            parsed = JSON.parse(answersJSON);
        } catch (e) {
            return `The server returned answers that are not valid JSON: ${e instanceof Error ? e.message : String(e)}`;
        }
        if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
            return 'The server returned answers that are not an object';
        }
        const answers: Record<string, DecisionAnswer> = {};
        for (const [key, answer] of Object.entries(parsed)) {
            if (!this.isDecisionAnswer(answer)) {
                return `The server returned an answer for '${key}' that is not a Likelihood, Choice or Score answer`;
            }
            answers[key] = answer;
        }
        return answers;
    }

    /** Whether a parsed value has the shape of a Likelihood, Choice or Score answer. */
    private isDecisionAnswer(value: unknown): value is DecisionAnswer {
        if (typeof value !== 'object' || value === null) {
            return false;
        }
        const answer = value as Record<string, unknown>;
        switch (answer.Kind) {
            case 'Likelihood':
                return typeof answer.Probability === 'number';
            case 'Choice':
                return typeof answer.Value === 'string' && typeof answer.Confidence === 'number';
            case 'Score':
                return typeof answer.Value === 'number' && typeof answer.Confidence === 'number';
            default:
                return false;
        }
    }

    /** Maps a transport or parsing error to a failed decision result. */
    private handleDecisionError(e: unknown): RunDecisionResult {
        const message = e instanceof Error ? e.message : String(e);
        LogError(`Error running decision: ${message}`);
        return {
            Success: false,
            ErrorMessage: message || 'Unknown error occurred',
            Answers: {}
        };
    }

    /**
     * Run an AI agent with the specified parameters.
     *
     * This method invokes an AI agent on the server through GraphQL and returns the result.
     * The agent can maintain conversation context across multiple interactions.
     *
     * If a progress callback is provided in params.onProgress, this method will subscribe
     * to real-time progress updates from the GraphQL server and forward them to the callback.
     *
     * @param params The parameters for running the AI agent
     * @returns A Promise that resolves to a RunAIAgentResult object
     *
     * @example
     * ```typescript
     * const result = await aiClient.RunAIAgent({
     *   agentId: "agent-id",
     *   messages: [
     *     { role: "user", content: "What's the weather like?" }
     *   ],
     *   sessionId: "session-123",
     *   data: { location: "New York" },
     *   onProgress: (progress) => {
     *     console.log(`Progress: ${progress.message} (${progress.percentage}%)`);
     *   }
     * });
     *
     * if (result.success) {
     *   console.log('Response:', result.payload);
     *   console.log('Execution time:', result.executionTimeMs, 'ms');
     * } else {
     *   console.error('Error:', result.errorMessage);
     * }
     * ```
     */
    public async RunAIAgent(
        params: ExecuteAgentParams,
        sourceArtifactId?: string,
        sourceArtifactVersionId?: string
    ): Promise<ExecuteAgentResult> {
        let requestAcknowledged = false;
        try {
            const mutation = this.buildRunAIAgentMutation();
            const variables = this.prepareAgentVariables(params, sourceArtifactId, sourceArtifactVersionId);
            // Enable fire-and-forget to avoid Azure proxy timeouts
            variables.fireAndForget = true;

            const runIdRef: RunIdRef = {};
            return await FireAndForgetHelper.Execute<ExecuteAgentResult>({
                dataProvider: this._dataProvider,
                mutation,
                variables,
                mutationFieldName: 'RunAIAgent',
                operationLabel: 'RunAIAgent',
                validateAck: (ack) => {
                    const ok = ack?.success === true;
                    if (ok) {
                        requestAcknowledged = true;
                    }
                    return ok;
                },
                isCompletionEvent: (parsed) => this.isAgentCompletionEvent(parsed),
                extractResult: (parsed) => this.extractAgentResult(parsed),
                // Headless clients (no PushStatusUpdates channel) run synchronously; the resolver
                // returns the full result inline in the mutation ack rather than over PubSub.
                extractSyncResult: (ack) => this.extractAgentResultFromAck(ack),
                onMessage: (parsed) => {
                    this.captureAgentRunId(parsed, runIdRef);
                    if (params.onProgress) this.forwardAgentProgress(parsed, params.onProgress);
                },
                isRelevantMessage: (parsed) => this.isMessageForAgentRun(parsed, runIdRef),
                onStall: () => this.reconcileAgentRun(runIdRef.id ? `ID='${runIdRef.id}'` : undefined),
                createErrorResult: (msg) => this.createAgentErrorResult(msg, requestAcknowledged),
            });
        } catch (e) {
            return this.handleAgentError(e, requestAcknowledged);
        }
    }

    /**
     * Build the RunAIAgent mutation document including fireAndForget parameter.
     */
    private buildRunAIAgentMutation(): string {
        return gql`
            mutation RunAIAgent(
                $agentId: String!,
                $messages: String!,
                $sessionId: String!,
                $data: String,
                $payload: String,
                $templateData: String,
                $lastRunId: String,
                $autoPopulateLastRunPayload: Boolean,
                $configurationId: String,
                $conversationDetailId: String,
                $createArtifacts: Boolean,
                $createNotification: Boolean,
                $sourceArtifactId: String,
                $sourceArtifactVersionId: String,
                $fireAndForget: Boolean,
                $planMode: Boolean,
                $requestedSkillIDs: [String!],
                $taskGraphDebug: String
            ) {
                RunAIAgent(
                    agentId: $agentId,
                    messages: $messages,
                    sessionId: $sessionId,
                    data: $data,
                    payload: $payload,
                    templateData: $templateData,
                    lastRunId: $lastRunId,
                    autoPopulateLastRunPayload: $autoPopulateLastRunPayload,
                    configurationId: $configurationId,
                    conversationDetailId: $conversationDetailId,
                    createArtifacts: $createArtifacts,
                    createNotification: $createNotification,
                    sourceArtifactId: $sourceArtifactId,
                    sourceArtifactVersionId: $sourceArtifactVersionId,
                    fireAndForget: $fireAndForget,
                    planMode: $planMode,
                    requestedSkillIDs: $requestedSkillIDs,
                    taskGraphDebug: $taskGraphDebug
                ) {
                    success
                    errorMessage
                    executionTimeMs
                    result
                }
            }
        `;
    }

    /**
     * Prepares variables for the AI agent mutation
     * @param params The agent parameters
     * @param sourceArtifactId Optional source artifact ID for versioning
     * @param sourceArtifactVersionId Optional source artifact version ID for versioning
     * @returns The prepared variables for GraphQL
     * @private
     */
    private prepareAgentVariables(
        params: ExecuteAgentParams,
        sourceArtifactId?: string,
        sourceArtifactVersionId?: string
    ): Record<string, any> {
        // Server-only params: RunAIAgent has no input for them, so sending the run without them would run it with the
        // caller's full reach (an Audience) or silently untrusted. Refuse rather than drop them.
        if (params.Audience !== undefined || params.TrustReservedRunData === true) {
            throw new Error('ExecuteAgentParams.Audience and TrustReservedRunData are server-only; they cannot be sent over GraphQL. Run the agent on the server (AgentRunner) to bound it by an audience.');
        }
        const variables: Record<string, any> = {
            agentId: params.agent.ID,
            messages: JSON.stringify(params.conversationMessages),
            sessionId: this._dataProvider.sessionId
        };

        // Serialize optional complex objects to JSON strings
        if (params.data !== undefined) {
            variables.data = typeof params.data === 'object' ? JSON.stringify(params.data) : params.data;
        } 
        if (params.payload !== undefined) {
            variables.payload = typeof params.payload === 'object' ? JSON.stringify(params.payload) : params.payload;
        }

        // Add optional scalar parameters
        if (params.lastRunId !== undefined) variables.lastRunId = params.lastRunId;
        if (params.autoPopulateLastRunPayload !== undefined) variables.autoPopulateLastRunPayload = params.autoPopulateLastRunPayload;
        if (params.configurationId !== undefined) variables.configurationId = params.configurationId;
        if (params.conversationDetailId !== undefined) {
            variables.conversationDetailId = params.conversationDetailId;
            // When conversationDetailId is provided, enable server-side artifact and notification creation
            // This is a GraphQL resolver-level concern, not agent execution concern
            variables.createArtifacts = true;
            variables.createNotification = true;
        }
        // Add source artifact tracking for versioning (GraphQL resolver-level concern)
        if (sourceArtifactId !== undefined) variables.sourceArtifactId = sourceArtifactId;
        if (sourceArtifactVersionId !== undefined) variables.sourceArtifactVersionId = sourceArtifactVersionId;
        // Per-request Plan Mode + user-requested skills (symmetric with the conversation-detail path).
        if (params.planMode !== undefined) variables.planMode = params.planMode;
        if (params.requestedSkillIDs !== undefined) variables.requestedSkillIDs = params.requestedSkillIDs;
        if (params.taskGraphDebug !== undefined) {
            variables.taskGraphDebug = JSON.stringify(params.taskGraphDebug);
        }

        return variables;
    }

    /**
     * Processes the result from the AI agent mutation
     * @param result The raw GraphQL result
     * @returns The processed RunAIAgentResult
     * @private
     */
    private processAgentResult(result: string): ExecuteAgentResult {
        return SafeJSONParse(result) as ExecuteAgentResult;        
    }

    /**
     * Handles errors in the AI agent execution
     * @param e The error
     * @returns An error result
     * @private
     */
    private handleAgentError(e: unknown, requestAcknowledged = false): ExecuteAgentResult {
        const error = e as Error;
        const errorMessage = error?.message || String(e);
        LogError(`Error running AI agent: ${errorMessage}`);

        // CORS/network errors from Azure proxy timeouts appear as "Failed to fetch".
        // That string also fires when the initial mutation never leaves the browser —
        // only rewrite it to "may still be running" when the server already ACKed.
        const isFetchError = errorMessage.includes('Failed to fetch') || errorMessage.includes('NetworkError');
        const isTimeoutError = errorMessage.includes('timed out') || errorMessage.includes('timeout');

        let userMessage: string;
        if (isFetchError && requestAcknowledged) {
            userMessage = 'Lost connection to the server. The agent may still be running. Please refresh to check the latest status.';
        } else if (isFetchError) {
            userMessage = 'Could not reach the server. The request may not have started. Please try again.';
        } else if (isTimeoutError) {
            userMessage = errorMessage; // Already has a helpful message from the completion timeout
        } else {
            userMessage = errorMessage;
        }

        return {
            success: false,
            agentRun: undefined,
            errorMessage: userMessage,
            requestAcknowledged,
        } as ExecuteAgentResult;
    }

    /**
     * Run an AI agent using an existing conversation detail ID.
     * This is an optimized method that loads conversation history server-side,
     * avoiding the need to send large attachment data from client to server.
     *
     * Use this method when:
     * - The user's message has already been saved as a ConversationDetail
     * - The conversation may have attachments (images, documents, etc.)
     * - You want optimal performance by loading history on the server
     *
     * @param params The parameters for running the AI agent from conversation detail
     * @returns A Promise that resolves to an ExecuteAgentResult object
     *
     * @example
     * ```typescript
     * const result = await aiClient.RunAIAgentFromConversationDetail({
     *   userMessageId: "user-message-id-123",
     *   onAccepted: (reply) => console.log(`Reply row ${reply.ConversationDetailId}`),
     *   agentId: "agent-id",
     *   maxHistoryMessages: 20,
     *   createArtifacts: true,
     *   onProgress: (progress) => {
     *     console.log(`Progress: ${progress.message}`);
     *   }
     * });
     * ```
     */
    public async RunAIAgentFromConversationDetail(
        params: RunAIAgentFromConversationDetailParams
    ): Promise<ExecuteAgentResult> {
        let requestAcknowledged = false;
        // The reply row is the server's: the acknowledgement names it, and from then on it keys this run's
        // completion, relevance and reconciliation. Messages that beat the ack are held until it arrives.
        let replyId = '';
        try {
            const mutation = this.buildConversationDetailMutation(params.agentHistoryFrom != null, params.replyBranchId != null);
            const variables = this.prepareConversationDetailVariables(params);

            return await FireAndForgetHelper.Execute<ExecuteAgentResult>({
                dataProvider: this._dataProvider,
                mutation,
                variables,
                mutationFieldName: 'RunAIAgentFromConversationDetail',
                operationLabel: 'RunAIAgentFromConversationDetail',
                deferMessagesUntilAck: true,
                validateAck: (ack) => {
                    const reply = ack?.success === true ? this.readReplyAcknowledgement(ack) : null;
                    if (reply) {
                        requestAcknowledged = true;
                        replyId = reply.ConversationDetailId;
                        params.onAccepted?.(reply);
                    }
                    return reply != null;
                },
                isCompletionEvent: (parsed) =>
                    this.isConversationDetailCompletionEvent(parsed, replyId),
                extractResult: (parsed) => this.extractAgentResult(parsed),
                // Headless clients (no PushStatusUpdates channel) run synchronously; the resolver
                // returns the full result inline in the mutation ack rather than over PubSub.
                extractSyncResult: (ack) => this.extractAgentResultFromAck(ack),
                // Only this run's progress: every message names its reply row now, and the session is shared by
                // every run in flight. A message naming none still counts (fail open), as before.
                onMessage: params.onProgress
                    ? (parsed) => {
                        if (this.isMessageForConversationDetail(parsed, replyId)) {
                            this.forwardConversationDetailProgress(parsed, params.onProgress!);
                        }
                    }
                    : undefined,
                // Reconcile by the caller-known ConversationDetailID rather than a run id scraped off
                // the shared session stream: that key is operation-specific, so concurrent
                // conversation-detail runs on one session can never cross-resolve to each other.
                isRelevantMessage: (parsed) =>
                    this.isMessageForConversationDetail(parsed, replyId),
                onStall: () => this.reconcileAgentRun(replyId ? `ConversationDetailID='${replyId}'` : undefined),
                createErrorResult: (msg) => this.createAgentErrorResult(msg, requestAcknowledged),
            });
        } catch (e) {
            return this.handleAgentError(e, requestAcknowledged);
        }
    }

    /**
     * Build the RunAIAgentFromConversationDetail mutation document.
     *
     * @param includeAgentHistoryFrom Whether to declare and pass `agentHistoryFrom`. It is left out
     * of the document unless the caller set it: GraphQL validates every argument a document names,
     * so a server that predates the argument would reject the whole mutation even with the
     * variable unset.
     * @param includeReplyBranchId Whether to declare and pass `replyBranchId`, omitted when unset for
     * the same reason.
     */
    private buildConversationDetailMutation(includeAgentHistoryFrom: boolean, includeReplyBranchId = false): string {
        const historyFromVariable = includeAgentHistoryFrom ? ',\n                $agentHistoryFrom: String' : '';
        const historyFromArgument = includeAgentHistoryFrom ? ',\n                    agentHistoryFrom: $agentHistoryFrom' : '';
        const replyBranchVariable = includeReplyBranchId ? ',\n                $replyBranchId: String' : '';
        const replyBranchArgument = includeReplyBranchId ? ',\n                    replyBranchId: $replyBranchId' : '';
        return gql`
            mutation RunAIAgentFromConversationDetail(
                $userMessageId: String!,
                $agentId: String!,
                $sessionId: String!,
                $maxHistoryMessages: Int,
                $data: String,
                $payload: String,
                $lastRunId: String,
                $autoPopulateLastRunPayload: Boolean,
                $configurationId: String,
                $planMode: Boolean,
                $requestedSkillIDs: [String!],
                $createArtifacts: Boolean,
                $createNotification: Boolean,
                $sourceArtifactId: String,
                $sourceArtifactVersionId: String,
                $replyParentId: String,
                $announcedByAgentId: String,
                $fireAndForget: Boolean${historyFromVariable}${replyBranchVariable}
            ) {
                RunAIAgentFromConversationDetail(
                    userMessageId: $userMessageId,
                    agentId: $agentId,
                    sessionId: $sessionId,
                    maxHistoryMessages: $maxHistoryMessages,
                    data: $data,
                    payload: $payload,
                    lastRunId: $lastRunId,
                    autoPopulateLastRunPayload: $autoPopulateLastRunPayload,
                    configurationId: $configurationId,
                    planMode: $planMode,
                    requestedSkillIDs: $requestedSkillIDs,
                    createArtifacts: $createArtifacts,
                    createNotification: $createNotification,
                    sourceArtifactId: $sourceArtifactId,
                    sourceArtifactVersionId: $sourceArtifactVersionId,
                    replyParentId: $replyParentId,
                    announcedByAgentId: $announcedByAgentId,
                    fireAndForget: $fireAndForget${historyFromArgument}${replyBranchArgument}
                ) {
                    success
                    errorMessage
                    executionTimeMs
                    result
                }
            }
        `;
    }

    /**
     * Prepare variables for RunAIAgentFromConversationDetail mutation.
     */
    private prepareConversationDetailVariables(
        params: RunAIAgentFromConversationDetailParams
    ): Record<string, unknown> {
        const variables: Record<string, unknown> = {
            userMessageId: params.userMessageId,
            agentId: params.agentId,
            sessionId: this._dataProvider.sessionId,
            fireAndForget: true
        };

        if (params.maxHistoryMessages !== undefined) variables.maxHistoryMessages = params.maxHistoryMessages;
        if (params.data !== undefined) {
            variables.data = typeof params.data === 'object' ? JSON.stringify(params.data) : params.data;
        }
        if (params.payload !== undefined) {
            variables.payload = typeof params.payload === 'object' ? JSON.stringify(params.payload) : params.payload;
        }
        if (params.lastRunId !== undefined) variables.lastRunId = params.lastRunId;
        if (params.autoPopulateLastRunPayload !== undefined) variables.autoPopulateLastRunPayload = params.autoPopulateLastRunPayload;
        if (params.configurationId !== undefined) variables.configurationId = params.configurationId;
        if (params.planMode !== undefined) variables.planMode = params.planMode;
        if (params.requestedSkillIDs !== undefined) variables.requestedSkillIDs = params.requestedSkillIDs;
        if (params.createArtifacts !== undefined) variables.createArtifacts = params.createArtifacts;
        if (params.createNotification !== undefined) variables.createNotification = params.createNotification;
        if (params.sourceArtifactId !== undefined) variables.sourceArtifactId = params.sourceArtifactId;
        if (params.sourceArtifactVersionId !== undefined) variables.sourceArtifactVersionId = params.sourceArtifactVersionId;
        if (params.agentHistoryFrom != null) variables.agentHistoryFrom = params.agentHistoryFrom.toISOString();
        if (params.replyParentId) variables.replyParentId = params.replyParentId;
        if (params.announcedByAgentId) variables.announcedByAgentId = params.announcedByAgentId;
        if (params.replyBranchId) variables.replyBranchId = params.replyBranchId;

        return variables;
    }

    /**
     * The reply row a fire-and-forget acknowledgement names (`result` is
     * `{ accepted, conversationDetailId, createdAt }`), or null when it names none.
     */
    private readReplyAcknowledgement(ack: Record<string, unknown>): AgentReplyAcknowledgement | null {
        const raw = typeof ack.result === 'string'
            ? SafeJSONParse<{ conversationDetailId?: unknown; createdAt?: unknown; announcementDetailId?: unknown }>(ack.result)
            : null;
        const id = raw?.conversationDetailId;
        if (typeof id !== 'string' || id.length === 0) {
            return null;
        }
        const createdAt = typeof raw?.createdAt === 'string' || typeof raw?.createdAt === 'number' ? new Date(raw.createdAt) : new Date();
        const announcementId = raw?.announcementDetailId;
        return {
            ConversationDetailId: id,
            CreatedAt: Number.isNaN(createdAt.getTime()) ? new Date() : createdAt,
            ...(typeof announcementId === 'string' && announcementId.length > 0 ? { AnnouncementDetailId: announcementId } : {})
        };
    }

    // ===== Agent Event Matching =====

    /**
     * Check if a PubSub message is the completion event for an agent execution.
     * Used by RunAIAgent which doesn't have a conversationDetailId to correlate on.
     */
    private isAgentCompletionEvent(parsed: Record<string, unknown>): boolean {
        const data = parsed.data as Record<string, unknown> | undefined;
        return parsed.resolver === 'RunAIAgentResolver' &&
            parsed.type === 'StreamingContent' &&
            data?.type === 'complete';
    }

    /**
     * Check if a PubSub message is the completion event for a specific conversation detail.
     * Used by RunAIAgentFromConversationDetail which correlates by conversationDetailId.
     */
    private isConversationDetailCompletionEvent(
        parsed: Record<string, unknown>,
        conversationDetailId: string
    ): boolean {
        const data = parsed.data as Record<string, unknown> | undefined;
        return parsed.resolver === 'RunAIAgentResolver' &&
            parsed.type === 'StreamingContent' &&
            data?.type === 'complete' &&
            typeof data.conversationDetailId === 'string' &&
            UUIDsEqual(data.conversationDetailId, conversationDetailId);
    }

    /**
     * Does this PubSub message belong to the operation watching `conversationDetailId`?
     *
     * FAILS OPEN by design (see `FireAndForgetConfig.isRelevantMessage`): a message carrying no
     * operation identifier at all — a server-wide notice, a shape we do not recognise — counts as
     * activity, preserving the pre-#4222 behaviour. Only a message that positively identifies a
     * DIFFERENT conversation detail or a different agent run is ignored.
     */
    private isMessageForConversationDetail(
        parsed: Record<string, unknown>,
        conversationDetailId: string
    ): boolean {
        const data = parsed.data as Record<string, unknown> | undefined;
        if (!data) {
            return true;
        }
        const detailId = data.conversationDetailId as string | undefined;
        if (detailId) {
            return UUIDsEqual(detailId, conversationDetailId);
        }
        // Liveness pulses carry a runId but no conversationDetailId, so they cannot be attributed
        // to a specific conversation detail from the payload alone. Fail open — treating a
        // heartbeat as someone else's traffic would let a healthy long run time out.
        return true;
    }

    /**
     * Does this PubSub message belong to the agent run tracked by `ref`?
     *
     * Before any run id has been observed the operation has no identity to compare against, so
     * everything counts (fail open). Once known, a message naming a different run is ignored.
     */
    private isMessageForAgentRun(parsed: Record<string, unknown>, ref: RunIdRef): boolean {
        if (!ref.id) {
            return true;
        }
        const data = parsed.data as Record<string, unknown> | undefined;
        if (!data) {
            return true;
        }
        const messageRunId = (data.agentRunId ?? data.runId) as string | undefined;
        if (!messageRunId || messageRunId === 'unknown') {
            return true;
        }
        return UUIDsEqual(messageRunId, ref.id);
    }

    // ===== Agent Run Reconciliation (idle-stall recovery) =====

    /**
     * Capture the agent run id from any PubSub message so the reconciliation hook has a
     * handle even before progress flows. Used only by the plain RunAIAgent path, which
     * has no conversationDetailId to reconcile on (the conversation-detail path reconciles
     * by ConversationDetailID instead). Heartbeats carry `data.runId`;
     * progress/streaming/completion carry `data.agentRunId`. Ignores the 'unknown'
     * placeholder used by background error events.
     */
    private captureAgentRunId(parsed: Record<string, unknown>, ref: RunIdRef): void {
        const data = parsed.data as Record<string, unknown> | undefined;
        const id = (data?.agentRunId ?? data?.runId) as string | undefined;
        if (id && id !== 'unknown') {
            ref.id = id;
        }
    }

    /**
     * Reconcile against the persisted AI Agent Run when the client idle timer expires.
     * `filter` selects the run: the plain path passes `ID='<captured run id>'`; the
     * conversation-detail path passes `ConversationDetailID='<id>'` (a stable,
     * operation-specific key). 'Running' means execution is genuinely in progress (keep
     * waiting); any other status means executeAIAgent already returned, so we resolve
     * from the record — recovering a completion event lost to a socket blip.
     *
     * The recovered result rehydrates `payload` from the run's persisted FinalPayload
     * (`Result` on older rows) so a programmatic caller still receives the agent's output.
     * The interactive `responseForm` / actionable + automatic commands are intentionally NOT
     * reconstructed here: they live on the response ConversationDetail and the
     * conversation UI renders them from that record, independent of this return value.
     */
    private async reconcileAgentRun(filter: string | undefined): Promise<StallDecision<ExecuteAgentResult>> {
        if (!filter) {
            return 'continue'; // no handle yet — bounded by maxStallReconciles
        }

        const view = await this._dataProvider.RunView<MJAIAgentRunEntityExtended>({
            EntityName: 'MJ: AI Agent Runs',
            ExtraFilter: filter,
            OrderBy: '__mj_CreatedAt DESC', // newest run wins if a conversation detail was retried
            MaxRows: 1,
            SkipTotalRowCount: true,
            ResultType: 'entity_object',
            BypassCache: true, // true DB state — server wrote this via a different provider
        });

        const run = view.Success ? view.Results?.[0] : undefined;
        if (!run) {
            return 'continue'; // run not created yet / transient read miss — bounded by maxStallReconciles
        }

        if (run.Status === 'Running') {
            return 'continue';
        }

        const success = run.Status === 'Completed' || run.Status === 'Paused' || run.Status === 'AwaitingFeedback';
        // A run that did not succeed (e.g. Cancelled) can carry a partial payload saved during the run.
        const payloadJson = run.FinalPayload ?? run.Result;
        return {
            resolve: {
                success,
                agentRun: run,
                payload: payloadJson ? SafeJSONParse(payloadJson) ?? undefined : undefined,
                errorMessage: run.ErrorMessage ?? undefined,
            } as ExecuteAgentResult,
        };
    }

    // ===== Agent Result Extraction =====

    /**
     * Extract an ExecuteAgentResult from a completion PubSub message.
     * The server publishes the full result JSON in the completion event data.
     */
    private extractAgentResult(parsed: Record<string, unknown>): ExecuteAgentResult {
        const data = parsed.data as Record<string, unknown>;
        const resultJson = data.result as string | undefined;
        if (resultJson) {
            const parsedResult = SafeJSONParse(resultJson) as ExecuteAgentResult | null;
            if (parsedResult) {
                if (!parsedResult.errorMessage && typeof data.errorMessage === 'string') {
                    parsedResult.errorMessage = data.errorMessage;
                }
                return parsedResult;
            }
        }
        // Fallback: construct a minimal result from the event data. Only stamp an
        // errorMessage when the event is not a success — a successful completion
        // with no payload is still success, not a failure.
        const success = Boolean(data.success);
        const fromEvent = (typeof data.errorMessage === 'string' && data.errorMessage)
            ? data.errorMessage
            : undefined;
        return {
            success,
            agentRun: undefined,
            errorMessage: fromEvent ?? (success ? undefined : 'Agent execution ended without a result payload'),
        } as ExecuteAgentResult;
    }

    /**
     * Extract an ExecuteAgentResult from a SYNCHRONOUS mutation ack.
     *
     * Used on the headless-client path: when the data provider has no PushStatusUpdates
     * channel, FireAndForgetHelper runs the mutation with `fireAndForget: false`, so the
     * resolver awaits the run and returns the full sanitized result inline in the mutation's
     * own return payload (`{ success, errorMessage, executionTimeMs, result }`). The `result`
     * field is the same JSON the completion event carries, so the parsed shape — including
     * `agentRun` (with its ID and settled Status) — matches the PubSub-completion path.
     */
    private extractAgentResultFromAck(ack: Record<string, unknown>): ExecuteAgentResult {
        const resultJson = ack.result as string | undefined;
        if (resultJson) {
            const parsed = SafeJSONParse(resultJson) as ExecuteAgentResult | null;
            if (parsed) {
                return parsed;
            }
        }
        // Fallback: the ack carried no parseable result payload — surface success + any error message.
        return {
            success: ack.success as boolean,
            agentRun: undefined,
            errorMessage: ack.errorMessage as string | undefined,
        } as ExecuteAgentResult;
    }

    // ===== Agent Progress Forwarding =====

    /**
     * Forward agent execution progress from PubSub to the AgentExecutionProgressCallback.
     * Maps server-side `currentStep` to the callback's expected `step` field.
     */
    private forwardAgentProgress(
        parsed: Record<string, unknown>,
        onProgress: NonNullable<ExecuteAgentParams['onProgress']>
    ): void {
        if (parsed.resolver !== 'RunAIAgentResolver' ||
            parsed.type !== 'ExecutionProgress' ||
            parsed.status !== 'ok') {
            return;
        }

        const data = parsed.data as Record<string, unknown> | undefined;
        const progress = data?.progress as Record<string, unknown> | undefined;
        if (!progress) return;

        onProgress({
            step: (progress.currentStep as string) as 'initialization',
            percentage: progress.percentage as number | undefined,
            message: progress.message as string,
            metadata: progress as Record<string, unknown>,
        });
    }

    /**
     * Forward agent execution progress from PubSub to the conversation detail progress callback.
     * Passes `currentStep` directly since the callback interface already uses that field name.
     */
    private forwardConversationDetailProgress(
        parsed: Record<string, unknown>,
        onProgress: NonNullable<RunAIAgentFromConversationDetailParams['onProgress']>
    ): void {
        if (parsed.resolver !== 'RunAIAgentResolver' ||
            parsed.type !== 'ExecutionProgress' ||
            parsed.status !== 'ok') {
            return;
        }

        const data = parsed.data as Record<string, unknown> | undefined;
        const progress = data?.progress as Record<string, unknown> | undefined;
        if (!progress) return;

        onProgress({
            currentStep: progress.currentStep as string,
            percentage: progress.percentage as number | undefined,
            message: progress.message as string,
            metadata: {
                ...progress,
                agentRun: data?.agentRun,
                agentRunId: data?.agentRunId,
            } as Record<string, unknown>,
        });
    }

    // ===== Agent Error Result =====

    /**
     * Create an error ExecuteAgentResult for fire-and-forget failures.
     */
    private createAgentErrorResult(errorMessage: string, requestAcknowledged = false): ExecuteAgentResult {
        return {
            success: false,
            agentRun: undefined,
            errorMessage,
            requestAcknowledged,
        } as ExecuteAgentResult;
    }

    /**
     * Execute a simple prompt without requiring a stored AI Prompt entity.
     * This method is designed for interactive components that need quick AI responses.
     * 
     * @param params The parameters for the simple prompt execution
     * @returns A Promise that resolves to a SimplePromptResult object
     * 
     * @example
     * ```typescript
     * const result = await aiClient.ExecuteSimplePrompt({
     *   systemPrompt: "You are a helpful assistant",
     *   messages: [
     *     { message: "What's the weather?", role: "user" }
     *   ],
     *   modelPower: "medium"
     * });
     * 
     * if (result.success) {
     *   console.log('Response:', result.result);
     *   if (result.resultObject) {
     *     console.log('Parsed JSON:', JSON.parse(result.resultObject));
     *   }
     * }
     * ```
     */
    public async ExecuteSimplePrompt(params: ExecuteSimplePromptParams): Promise<SimplePromptResult> {
        try {
            const mutation = gql`
                mutation ExecuteSimplePrompt(
                    $systemPrompt: String!,
                    $messages: String,
                    $preferredModels: [String!],
                    $modelPower: String,
                    $responseFormat: String
                ) {
                    ExecuteSimplePrompt(
                        systemPrompt: $systemPrompt,
                        messages: $messages,
                        preferredModels: $preferredModels,
                        modelPower: $modelPower,
                        responseFormat: $responseFormat
                    ) {
                        success
                        result
                        resultObject
                        modelName
                        error
                        executionTimeMs
                    }
                }
            `;

            // Prepare variables
            const variables: Record<string, any> = {
                systemPrompt: params.systemPrompt
            };

            // Convert messages array to JSON string if provided
            if (params.messages && params.messages.length > 0) {
                variables.messages = JSON.stringify(params.messages);
            }

            if (params.preferredModels) {
                variables.preferredModels = params.preferredModels;
            }

            if (params.modelPower) {
                variables.modelPower = params.modelPower;
            }

            if (params.responseFormat) {
                variables.responseFormat = params.responseFormat;
            }

            // Execute the mutation
            const result = await this._dataProvider.ExecuteGQL(mutation, variables);

            if (!result?.ExecuteSimplePrompt) {
                throw new Error("Invalid response from server");
            }

            const promptResult = result.ExecuteSimplePrompt;

            // Parse resultObject if it exists
            let resultObject: any;
            if (promptResult.resultObject) {
                try {
                    resultObject = JSON.parse(promptResult.resultObject);
                } catch (e) {
                    resultObject = promptResult.resultObject;
                }
            }

            return {
                success: promptResult.success,
                result: promptResult.result,
                resultObject,
                modelName: promptResult.modelName,
                error: promptResult.error,
                executionTimeMs: promptResult.executionTimeMs
            };

        } catch (e) {
            const error = e as Error;
            LogError(`Error executing simple prompt: ${error}`);
            return {
                success: false,
                modelName: 'Unknown',
                error: error.message || 'Unknown error occurred'
            };
        }
    }

    /**
     * Generate embeddings for text using local embedding models.
     * This method is designed for interactive components that need fast similarity calculations.
     * 
     * @param params The parameters for embedding generation
     * @returns A Promise that resolves to an EmbedTextResult object
     * 
     * @example
     * ```typescript
     * const result = await aiClient.EmbedText({
     *   textToEmbed: ["Hello world", "How are you?"],
     *   modelSize: "small"
     * });
     * 
     * console.log('Embeddings:', result.embeddings);
     * console.log('Model used:', result.modelName);
     * console.log('Dimensions:', result.vectorDimensions);
     * ```
     */
    public async EmbedText(params: EmbedTextParams): Promise<EmbedTextResult> {
        try {
            // inputType is only sent when set, so a server that predates the argument still answers
            const withInputType = params.inputType != null;
            const mutation = gql`
                mutation EmbedText(
                    $textToEmbed: [String!]!,
                    $modelSize: String!${withInputType ? ', $inputType: String' : ''}
                ) {
                    EmbedText(
                        textToEmbed: $textToEmbed,
                        modelSize: $modelSize${withInputType ? ', inputType: $inputType' : ''}
                    ) {
                        embeddings
                        modelName
                        vectorDimensions
                        error
                    }
                }
            `;

            // Prepare variables - handle both single string and array
            const textArray = Array.isArray(params.textToEmbed) 
                ? params.textToEmbed 
                : [params.textToEmbed];

            const variables = {
                textToEmbed: textArray,
                modelSize: params.modelSize,
                ...(withInputType ? { inputType: params.inputType } : {})
            };

            // Execute the mutation
            const result = await this._dataProvider.ExecuteGQL(mutation, variables);

            if (!result?.EmbedText) {
                throw new Error("Invalid response from server");
            }

            const embedResult = result.EmbedText;

            // Return single embedding or array based on input
            const returnEmbeddings = Array.isArray(params.textToEmbed)
                ? embedResult.embeddings
                : embedResult.embeddings[0];

            return {
                embeddings: returnEmbeddings,
                modelName: embedResult.modelName,
                vectorDimensions: embedResult.vectorDimensions,
                error: embedResult.error
            };

        } catch (e) {
            const error = e as Error;
            LogError(`Error generating embeddings: ${error}`);
            return {
                embeddings: Array.isArray(params.textToEmbed) ? [] : [],
                modelName: 'Unknown',
                vectorDimensions: 0,
                error: error.message || 'Unknown error occurred'
            };
        }
    }

    /**
     * Trigger the autotagging pipeline (fire-and-forget).
     * Returns a PipelineRunID that can be used to subscribe to PipelineProgress.
     */
    public async RunAutotagPipeline(options?: {
        contentSourceIDs?: string[];
        forceReprocess?: boolean;
        pipelineRunID?: string;
    }): Promise<AutotagPipelineResult> {
        try {
            const includeRunID = Boolean(options?.pipelineRunID);
            const runIDVar = includeRunID ? ', $pipelineRunID: String' : '';
            const runIDArg = includeRunID ? ', pipelineRunID: $pipelineRunID' : '';
            const mutation = gql`
                mutation RunAutotagPipeline($contentSourceIDs: [String!], $forceReprocess: Boolean${runIDVar}) {
                    RunAutotagPipeline(contentSourceIDs: $contentSourceIDs, forceReprocess: $forceReprocess${runIDArg}) {
                        Success
                        Status
                        ErrorMessage
                        PipelineRunID
                    }
                }
            `;

            const variables: Record<string, unknown> = {};
            if (options?.contentSourceIDs?.length) {
                variables['contentSourceIDs'] = options.contentSourceIDs;
            }
            if (options?.forceReprocess) {
                variables['forceReprocess'] = true;
            }
            if (options?.pipelineRunID) {
                variables['pipelineRunID'] = options.pipelineRunID;
            }

            const result = await this._dataProvider.ExecuteGQL(mutation, variables);

            if (!result?.RunAutotagPipeline) {
                throw new Error('Invalid response from server');
            }

            return result.RunAutotagPipeline as AutotagPipelineResult;
        } catch (error: unknown) {
            const e = error as Error;
            LogError('GraphQLAIClient.RunAutotagPipeline failed', undefined, e);
            return {
                Success: false,
                Status: 'Error',
                ErrorMessage: e.message || 'Unknown error'
            };
        }
    }

    /**
     * Pause a running classification pipeline.
     * Sets CancellationRequested on the process run so the engine pauses after the current batch.
     */
    public async PauseClassificationPipeline(processRunID: string): Promise<AutotagPipelineResult> {
        try {
            const mutation = gql`
                mutation PauseClassificationPipeline($processRunID: String!) {
                    PauseClassificationPipeline(processRunID: $processRunID) {
                        Success
                        Status
                        ErrorMessage
                        PipelineRunID
                    }
                }
            `;

            const result = await this._dataProvider.ExecuteGQL(mutation, { processRunID });
            if (!result?.PauseClassificationPipeline) {
                throw new Error('Invalid response from server');
            }
            return result.PauseClassificationPipeline as AutotagPipelineResult;
        } catch (error: unknown) {
            const e = error as Error;
            LogError('GraphQLAIClient.PauseClassificationPipeline failed', undefined, e);
            return { Success: false, Status: 'Error', ErrorMessage: e.message || 'Unknown error' };
        }
    }

    /**
     * Resume a paused classification pipeline from its last completed offset.
     */
    public async ResumeClassificationPipeline(processRunID: string): Promise<AutotagPipelineResult> {
        try {
            const mutation = gql`
                mutation ResumeClassificationPipeline($processRunID: String!) {
                    ResumeClassificationPipeline(processRunID: $processRunID) {
                        Success
                        Status
                        ErrorMessage
                        PipelineRunID
                    }
                }
            `;

            const result = await this._dataProvider.ExecuteGQL(mutation, { processRunID });
            if (!result?.ResumeClassificationPipeline) {
                throw new Error('Invalid response from server');
            }
            return result.ResumeClassificationPipeline as AutotagPipelineResult;
        } catch (error: unknown) {
            const e = error as Error;
            LogError('GraphQLAIClient.ResumeClassificationPipeline failed', undefined, e);
            return { Success: false, Status: 'Error', ErrorMessage: e.message || 'Unknown error' };
        }
    }

    // ========================================================================
    // Tag Governance — Suggestion Inbox + Tag Health
    // ========================================================================

    /**
     * Approve a pending tag suggestion. The server-side TagGovernanceEngine
     * either creates a new tag (when strategy is 'create-new') or merges into
     * an existing tag (when strategy is 'merge-into-existing'), then re-points
     * any existing free-text ContentItemTag rows whose Tag matches ProposedName.
     */
    public async PromoteTagSuggestion(params: {
        suggestionID: string;
        strategy: 'create-new' | 'merge-into-existing';
        targetTagID?: string;
    }): Promise<PromoteSuggestionResult> {
        try {
            const mutation = gql`
                mutation PromoteTagSuggestion($suggestionID: String!, $strategy: String!, $targetTagID: String) {
                    PromoteTagSuggestion(suggestionID: $suggestionID, strategy: $strategy, targetTagID: $targetTagID) {
                        Success
                        ResolvedTagID
                        ResolvedTagName
                        ErrorMessage
                    }
                }
            `;
            const variables: Record<string, unknown> = {
                suggestionID: params.suggestionID,
                strategy: params.strategy,
            };
            if (params.targetTagID) variables['targetTagID'] = params.targetTagID;
            const result = await this._dataProvider.ExecuteGQL(mutation, variables);
            if (!result?.PromoteTagSuggestion) throw new Error('Invalid response from server');
            return result.PromoteTagSuggestion as PromoteSuggestionResult;
        } catch (error: unknown) {
            const e = error as Error;
            LogError('GraphQLAIClient.PromoteTagSuggestion failed', undefined, e);
            return { Success: false, ErrorMessage: e.message || 'Unknown error' };
        }
    }

    /** Reject a pending tag suggestion with optional reviewer notes. */
    public async RejectTagSuggestion(params: { suggestionID: string; reviewerNotes?: string }): Promise<RejectSuggestionResult> {
        try {
            const mutation = gql`
                mutation RejectTagSuggestion($suggestionID: String!, $reviewerNotes: String) {
                    RejectTagSuggestion(suggestionID: $suggestionID, reviewerNotes: $reviewerNotes) {
                        Success
                        ErrorMessage
                    }
                }
            `;
            const variables: Record<string, unknown> = { suggestionID: params.suggestionID };
            if (params.reviewerNotes) variables['reviewerNotes'] = params.reviewerNotes;
            const result = await this._dataProvider.ExecuteGQL(mutation, variables);
            if (!result?.RejectTagSuggestion) throw new Error('Invalid response from server');
            return result.RejectTagSuggestion as RejectSuggestionResult;
        } catch (error: unknown) {
            const e = error as Error;
            LogError('GraphQLAIClient.RejectTagSuggestion failed', undefined, e);
            return { Success: false, ErrorMessage: e.message || 'Unknown error' };
        }
    }

    /**
     * Merge one or more source tags into a surviving tag via TagGovernanceEngine.MergeTags.
     * Re-points ContentItemTag and TaggedItem rows, re-parents direct child tags,
     * carries synonyms, marks source tags Status = 'Merged', and writes audit logs.
     */
    public async MergeTags(params: {
        sourceTagIDs: string[];
        survivingTagID: string;
    }): Promise<MergeTagsResult> {
        try {
            const mutation = gql`
                mutation MergeTags($sourceTagIDs: [String!]!, $survivingTagID: String!) {
                    MergeTags(sourceTagIDs: $sourceTagIDs, survivingTagID: $survivingTagID) {
                        Success
                        ItemsMoved
                        TaggedItemsMoved
                        ErrorMessage
                    }
                }
            `;
            const variables: Record<string, unknown> = {
                sourceTagIDs: params.sourceTagIDs,
                survivingTagID: params.survivingTagID,
            };
            const result = await this._dataProvider.ExecuteGQL(mutation, variables);
            if (!result?.MergeTags) throw new Error('Invalid response from server');
            return result.MergeTags as MergeTagsResult;
        } catch (error: unknown) {
            const e = error as Error;
            LogError('GraphQLAIClient.MergeTags failed', undefined, e);
            return { Success: false, ItemsMoved: 0, TaggedItemsMoved: 0, ErrorMessage: e.message || 'Unknown error' };
        }
    }

    /**
     * Rebuild persisted tag embeddings for tags whose EmbeddingModelID doesn't
     * match the configured embedding model. Run after a global model change.
     */
    public async RebuildTagEmbeddings(): Promise<RebuildTagEmbeddingsResult> {
        try {
            const mutation = gql`
                mutation RebuildTagEmbeddings {
                    RebuildTagEmbeddings {
                        Success
                        Refreshed
                        Total
                        ErrorMessage
                    }
                }
            `;
            const result = await this._dataProvider.ExecuteGQL(mutation, {});
            if (!result?.RebuildTagEmbeddings) throw new Error('Invalid response from server');
            return result.RebuildTagEmbeddings as RebuildTagEmbeddingsResult;
        } catch (error: unknown) {
            const e = error as Error;
            LogError('GraphQLAIClient.RebuildTagEmbeddings failed', undefined, e);
            return { Success: false, Refreshed: 0, Total: 0, ErrorMessage: e.message || 'Unknown error' };
        }
    }

    /**
     * Run the Tag Health emitters (merge / low-usage / wide-node) on demand.
     * All threshold parameters fall back to DEFAULT_TAG_HEALTH_THRESHOLDS server-side.
     */
    public async RunTagHealth(params?: {
        minCoOccurrence?: number;
        minNameSimilarity?: number;
        minEmbeddingSimilarity?: number;
        maxUsage?: number;
        maxImplicitChildren?: number;
    }): Promise<RunTagHealthResult> {
        try {
            const mutation = gql`
                mutation RunTagHealth(
                    $minCoOccurrence: Int,
                    $minNameSimilarity: Float,
                    $minEmbeddingSimilarity: Float,
                    $maxUsage: Int,
                    $maxImplicitChildren: Int
                ) {
                    RunTagHealth(
                        minCoOccurrence: $minCoOccurrence,
                        minNameSimilarity: $minNameSimilarity,
                        minEmbeddingSimilarity: $minEmbeddingSimilarity,
                        maxUsage: $maxUsage,
                        maxImplicitChildren: $maxImplicitChildren
                    ) {
                        Success
                        MergeCount
                        LowUsageCount
                        WideNodeCount
                        DurationMs
                        ErrorMessage
                    }
                }
            `;
            const variables: Record<string, unknown> = {};
            if (params?.minCoOccurrence != null) variables['minCoOccurrence'] = params.minCoOccurrence;
            if (params?.minNameSimilarity != null) variables['minNameSimilarity'] = params.minNameSimilarity;
            if (params?.minEmbeddingSimilarity != null) variables['minEmbeddingSimilarity'] = params.minEmbeddingSimilarity;
            if (params?.maxUsage != null) variables['maxUsage'] = params.maxUsage;
            if (params?.maxImplicitChildren != null) variables['maxImplicitChildren'] = params.maxImplicitChildren;
            const result = await this._dataProvider.ExecuteGQL(mutation, variables);
            if (!result?.RunTagHealth) throw new Error('Invalid response from server');
            return result.RunTagHealth as RunTagHealthResult;
        } catch (error: unknown) {
            const e = error as Error;
            LogError('GraphQLAIClient.RunTagHealth failed', undefined, e);
            return {
                Success: false,
                MergeCount: 0,
                LowUsageCount: 0,
                WideNodeCount: 0,
                DurationMs: 0,
                ErrorMessage: e.message || 'Unknown error'
            };
        }
    }

    /**
     * Trigger vectorization for an entity document.
     * Calls the server-side EntityVectorSyncer to embed and upsert entity records.
     */
    public async VectorizeEntity(params: VectorizeEntityParams): Promise<VectorizeEntityResult> {
        try {
            const mutation = gql`
                mutation VectorizeEntity(
                    $entityDocumentID: String!,
                    $entityID: String!,
                    $batchSize: Float
                ) {
                    VectorizeEntity(
                        entityDocumentID: $entityDocumentID,
                        entityID: $entityID,
                        batchSize: $batchSize
                    ) {
                        Success
                        Status
                        ErrorMessage
                        PipelineRunID
                    }
                }
            `;

            const variables: Record<string, unknown> = {
                entityDocumentID: params.entityDocumentID,
                entityID: params.entityID
            };
            if (params.batchSize !== undefined) {
                variables['batchSize'] = params.batchSize;
            }

            const result = await this._dataProvider.ExecuteGQL(mutation, variables);

            if (!result?.VectorizeEntity) {
                throw new Error('Invalid response from server');
            }

            return result.VectorizeEntity as VectorizeEntityResult;
        } catch (error: unknown) {
            const e = error as Error;
            LogError('GraphQLAIClient.VectorizeEntity failed', undefined, e);
            return {
                Success: false,
                Status: 'Error',
                ErrorMessage: e.message || 'Unknown error'
            };
        }
    }

    /**
     * Fetch vectors with metadata from Pinecone for a given entity document.
     * Returns the vector IDs, embedding values, and metadata stored in the vector index.
     *
     * @param params The parameters for fetching entity vectors
     * @returns A Promise that resolves to a FetchEntityVectorsResult
     */
    public async FetchEntityVectors(params: FetchEntityVectorsParams): Promise<FetchEntityVectorsResult> {
        try {
            const query = gql`
                query FetchEntityVectors(
                    $entityDocumentID: String!,
                    $maxRecords: Int,
                    $filter: String
                ) {
                    FetchEntityVectors(
                        entityDocumentID: $entityDocumentID,
                        maxRecords: $maxRecords,
                        filter: $filter
                    ) {
                        Success
                        TotalCount
                        ElapsedMs
                        ErrorMessage
                        Results {
                            ID
                            Values
                            Metadata
                        }
                    }
                }
            `;

            const variables: Record<string, unknown> = {
                entityDocumentID: params.entityDocumentID,
            };
            if (params.maxRecords !== undefined) {
                variables['maxRecords'] = params.maxRecords;
            }
            if (params.filter !== undefined) {
                variables['filter'] = params.filter;
            }

            const result = await this._dataProvider.ExecuteGQL(query, variables);

            if (!result?.FetchEntityVectors) {
                throw new Error('Invalid response from server');
            }

            return result.FetchEntityVectors as FetchEntityVectorsResult;
        } catch (error: unknown) {
            const e = error as Error;
            LogError('GraphQLAIClient.FetchEntityVectors failed', undefined, e);
            return {
                Success: false,
                Results: [],
                TotalCount: 0,
                ElapsedMs: 0,
                ErrorMessage: e.message || 'Unknown error',
            };
        }
    }

    /**
     * Check the values a person is entering for a new record against the entity's existing records,
     * and get back the ones to flag as possible duplicates.
     *
     * This calls the `CheckDuplicateEntry` mutation. The server finds vector candidates for the
     * values, keeps those the current user can read, and asks a typed decision about them. It only
     * flags: nothing is saved, merged or blocked. An entity whose documents do not turn the check on
     * answers `NotConfigured`; a caller who may not run the check answers `NotAuthorized`.
     *
     * The method never throws. A failure on the server or in transport is `Status: 'Failed'` with an
     * `ErrorMessage` and no candidates. It sets no timeout of its own: a caller with a latency budget
     * abandons the promise when the budget runs out. The server bounds each check with its own
     * budget, a little above the form's, so it stops working on an abandoned check soon after.
     *
     * @param params The entity and the values entered so far
     * @returns The flagged candidates, most probable first, or why there are none
     *
     * @example
     * ```typescript
     * const result = await aiClient.CheckDuplicateEntry({
     *   EntityName: 'Accounts',
     *   Values: { Name: 'Acme', City: 'Boston' }
     * });
     * if (result.Status === 'Checked') {
     *   result.Candidates.forEach(c => console.log(`${c.DisplayName} (${c.Probability})`));
     * }
     * ```
     */
    public async CheckDuplicateEntry(params: DuplicateEntryCheckParams): Promise<DuplicateEntryCheckResult> {
        try {
            const mutation = gql`
                mutation CheckDuplicateEntry(
                    $entityName: String!,
                    $valuesJSON: String!
                ) {
                    CheckDuplicateEntry(
                        entityName: $entityName,
                        valuesJSON: $valuesJSON
                    ) {
                        Status
                        ErrorMessage
                        ElapsedMs
                        Candidates {
                            RecordID
                            DisplayName
                            VectorScore
                            Probability
                        }
                    }
                }
            `;

            const variables = { entityName: params.EntityName, valuesJSON: JSON.stringify(params.Values) };
            const result: DuplicateEntryCheckResponse | null | undefined = await this._dataProvider.ExecuteGQL(mutation, variables);
            return this.processDuplicateEntryCheckResult(result);
        } catch (e) {
            return this.handleDuplicateEntryCheckError(e);
        }
    }

    /**
     * Maps the entry-check mutation's result. A status the client does not know is a failure, so a
     * caller never acts on a result it cannot read.
     */
    private processDuplicateEntryCheckResult(result: DuplicateEntryCheckResponse | null | undefined): DuplicateEntryCheckResult {
        const check = result?.CheckDuplicateEntry;
        if (!check) {
            throw new Error('Invalid response from server');
        }
        const elapsed = check.ElapsedMs ?? undefined;
        if (!this.isDuplicateEntryCheckStatus(check.Status)) {
            return { Status: 'Failed', ErrorMessage: `The server returned an unknown status '${check.Status}'`, Candidates: [], ElapsedMs: elapsed };
        }
        const mapped: DuplicateEntryCheckResult = {
            Status: check.Status,
            Candidates: (check.Candidates ?? []).map(c => ({
                RecordID: c.RecordID,
                DisplayName: c.DisplayName,
                VectorScore: c.VectorScore,
                Probability: c.Probability ?? null,
            })),
            ElapsedMs: elapsed,
        };
        if (check.ErrorMessage) {
            mapped.ErrorMessage = check.ErrorMessage;
        }
        return mapped;
    }

    private isDuplicateEntryCheckStatus(status: string): status is DuplicateEntryCheckStatus {
        return status === 'Checked' || status === 'NotConfigured' || status === 'NotAuthorized' || status === 'Failed';
    }

    /** Maps a transport or parsing error to a failed entry-check result. */
    private handleDuplicateEntryCheckError(e: unknown): DuplicateEntryCheckResult {
        const message = e instanceof Error ? e.message : String(e);
        LogError(`Error checking for a duplicate entry: ${message}`);
        return { Status: 'Failed', ErrorMessage: message || 'Unknown error occurred', Candidates: [] };
    }
}

/** Result from RunAutotagPipeline */
export interface AutotagPipelineResult {
    Success: boolean;
    Status?: string;
    ErrorMessage?: string;
    PipelineRunID?: string;
}

/** Result from PromoteTagSuggestion. */
export interface PromoteSuggestionResult {
    Success: boolean;
    ResolvedTagID?: string;
    ResolvedTagName?: string;
    ErrorMessage?: string;
}

/** Result from RejectTagSuggestion. */
export interface RejectSuggestionResult {
    Success: boolean;
    ErrorMessage?: string;
}

/** Result from MergeTags. */
export interface MergeTagsResult {
    Success: boolean;
    ItemsMoved: number;
    TaggedItemsMoved: number;
    ErrorMessage?: string;
}

/** Result from RebuildTagEmbeddings. */
export interface RebuildTagEmbeddingsResult {
    Success: boolean;
    Refreshed: number;
    Total: number;
    ErrorMessage?: string;
}

/** Result from RunTagHealth. */
export interface RunTagHealthResult {
    Success: boolean;
    MergeCount: number;
    LowUsageCount: number;
    WideNodeCount: number;
    DurationMs: number;
    ErrorMessage?: string;
}

/** Parameters for VectorizeEntity */
// case-violation-ok-legacy-back-compat: Legacy exported type contract (>14d) — renaming breaks consumers
export interface VectorizeEntityParams {
    entityDocumentID: string;
    entityID: string;
    batchSize?: number;
}

/** Result from VectorizeEntity */
export interface VectorizeEntityResult {
    Success: boolean;
    Status?: string;
    ErrorMessage?: string;
    PipelineRunID?: string;
    RecordsProcessed?: number;
}

/** Parameters for FetchEntityVectors */
export interface FetchEntityVectorsParams {
    /** The ID of the EntityDocument whose vectors to fetch */
    entityDocumentID: string;  // case-violation-ok-legacy-back-compat: the type is named in an exported signature, so consumers build object literals against it; an interface has no runtime carrier for a stub
    /** Maximum number of vectors to return (default 1000) */
    maxRecords?: number;  // case-violation-ok-legacy-back-compat: the type is named in an exported signature, so consumers build object literals against it; an interface has no runtime carrier for a stub
    /** Optional additional filter string */
    filter?: string;  // case-violation-ok-legacy-back-compat: the type is named in an exported signature, so consumers build object literals against it; an interface has no runtime carrier for a stub
}

/** A single vector record with its embedding and metadata */
export interface EntityVectorItemResult {
    /** The vector ID in the index */
    ID: string;
    /** The embedding vector values */
    Values: number[];
    /** JSON-serialized metadata stored with the vector */
    Metadata: string;
}

/** Result from FetchEntityVectors */
export interface FetchEntityVectorsResult {
    Success: boolean;
    Results: EntityVectorItemResult[];
    TotalCount: number;
    ElapsedMs: number;
    ErrorMessage?: string;
}

/**
 * Parameters for {@link GraphQLAIClient.CheckDuplicateEntry}
 */
export interface DuplicateEntryCheckParams {
    /**
     * The entity the new record belongs to
     */
    EntityName: string;

    /**
     * The values entered so far, by field name (sent as JSON). The server ignores fields the entity
     * does not have.
     */
    Values: Record<string, unknown>;
}

/**
 * How an entry-time duplicate check ended.
 * - `Checked`: the check ran; `Candidates` holds the flagged records, and may be empty.
 * - `NotConfigured`: the entity's documents do not turn the check on. Nothing else ran.
 * - `NotAuthorized`: the caller may not run the check (an API key without the scopes, or a user who
 *   cannot read the entity). Nothing else ran; `ErrorMessage` says why.
 * - `Failed`: the check could not finish; `ErrorMessage` says why, and nothing is flagged.
 */
export type DuplicateEntryCheckStatus = 'Checked' | 'NotConfigured' | 'NotAuthorized' | 'Failed';

/**
 * An existing record flagged as a possible duplicate of the values being entered
 */
export interface DuplicateEntryCandidate {
    /**
     * The candidate's primary key as a compact URL segment. `CompositeKey.FromURLSegment` reads it back.
     */
    RecordID: string;

    /**
     * The candidate's name, or its key when the current user may not read a name
     */
    DisplayName: string;

    /**
     * The vector similarity score that surfaced the candidate
     */
    VectorScore: number;

    /**
     * The decision's probability that the candidate is the same real-world entity, or null when it
     * gave no answer for it
     */
    Probability: number | null;
}

/**
 * Result from {@link GraphQLAIClient.CheckDuplicateEntry}
 */
export interface DuplicateEntryCheckResult {
    /**
     * How the check ended
     */
    Status: DuplicateEntryCheckStatus;

    /**
     * Why the check failed, when `Status` is `Failed`
     */
    ErrorMessage?: string;

    /**
     * The flagged candidates, most probable first. Empty unless `Status` is `Checked`.
     */
    Candidates: DuplicateEntryCandidate[];

    /**
     * How long the check took on the server, in milliseconds, when the server answered
     */
    ElapsedMs?: number;
}

/** One candidate of the `CheckDuplicateEntry` mutation's result, as the server sends it. */
interface DuplicateEntryCandidateWireResult {
    RecordID: string;
    DisplayName: string;
    VectorScore: number;
    Probability?: number | null;
}

/** The `CheckDuplicateEntry` mutation's result fields as the server sends them: nullable fields arrive as null. */
interface DuplicateEntryCheckWireResult {
    Status: string;
    ErrorMessage?: string | null;
    ElapsedMs?: number | null;
    Candidates?: DuplicateEntryCandidateWireResult[] | null;
}

/** The `CheckDuplicateEntry` mutation's response. */
interface DuplicateEntryCheckResponse {
    CheckDuplicateEntry?: DuplicateEntryCheckWireResult | null;
}

/**
 * Parameters for executing a simple prompt
 */
// case-violation-ok-legacy-back-compat: Legacy exported type contract (>14d) — renaming breaks consumers
export interface ExecuteSimplePromptParams {
    /**
     * The system prompt to set context for the model
     */
    systemPrompt: string;
    
    /**
     * Optional message history
     */
    messages?: Array<{message: string, role: 'user' | 'assistant'}>;
    
    /**
     * Preferred model names to use
     */
    preferredModels?: string[];
    
    /**
     * Power level for model selection
     */
    modelPower?: 'lowest' | 'medium' | 'highest';
    
    /**
     * Response format (e.g., "json")
     */
    responseFormat?: string;
}

/**
 * Result from executing a simple prompt
 */
// case-violation-ok-legacy-back-compat: Legacy exported type contract (>14d) — renaming breaks consumers
export interface SimplePromptResult {
    /**
     * Whether the execution was successful
     */
    success: boolean;
    
    /**
     * The text response from the model
     */
    result?: string;
    
    /**
     * Parsed JSON object if the response contained JSON
     */
    resultObject?: any;
    
    /**
     * Name of the model used
     */
    modelName: string;
    
    /**
     * Error message if execution failed
     */
    error?: string;
    
    /**
     * Execution time in milliseconds
     */
    executionTimeMs?: number;
}

/**
 * Parameters for generating text embeddings
 */
// case-violation-ok-legacy-back-compat: Legacy exported type contract (>14d) — renaming breaks consumers
export interface EmbedTextParams {
    /**
     * Text or array of texts to embed
     */
    textToEmbed: string | string[];
    
    /**
     * Size of the embedding model to use
     */
    modelSize: 'small' | 'medium';

    /**
     * Retrieval role of the texts: `'query'` for search text, `'document'` (the default) for text
     * that is stored and compared
     */
    inputType?: EmbeddingInputType;
}

/**
 * Result from generating text embeddings
 */
// case-violation-ok-legacy-back-compat: Legacy exported type contract (>14d) — renaming breaks consumers
export interface EmbedTextResult {
    /**
     * Single embedding vector or array of vectors
     */
    embeddings: number[] | number[][];
    
    /**
     * Name of the model used
     */
    modelName: string;
    
    /**
     * Number of dimensions in each vector
     */
    vectorDimensions: number;
    
    /**
     * Error message if generation failed
     */
    error?: string;
}

/**
 * Parameters for running an AI prompt
 */
// case-violation-ok-legacy-back-compat: Legacy exported type contract (>14d) — renaming breaks consumers
export interface RunAIPromptParams {
    /**
     * The ID of the AI prompt to run
     */
    promptId: string;
    
    /**
     * Data context to pass to the prompt (will be JSON serialized)
     */
    data?: Record<string, any>;
    
    /**
     * Override the default model ID
     */
    overrideModelId?: string;
    
    /**
     * Override the default vendor ID
     */
    overrideVendorId?: string;
    
    /**
     * Configuration ID to use
     */
    configurationId?: string;
    
    /**
     * Skip validation of the prompt
     */
    skipValidation?: boolean;
    
    /**
     * Template data for prompt templating (will be JSON serialized)
     */
    templateData?: Record<string, any>;
    
    /**
     * Response format (e.g., "json", "text")
     */
    responseFormat?: string;
    
    /**
     * Temperature parameter for the model (0.0 to 1.0)
     */
    temperature?: number;
    
    /**
     * Top-p sampling parameter
     */
    topP?: number;
    
    /**
     * Top-k sampling parameter
     */
    topK?: number;
    
    /**
     * Min-p sampling parameter
     */
    minP?: number;
    
    /**
     * Frequency penalty parameter
     */
    frequencyPenalty?: number;
    
    /**
     * Presence penalty parameter
     */
    presencePenalty?: number;
    
    /**
     * Random seed for reproducible outputs
     */
    seed?: number;
    
    /**
     * Stop sequences for the model
     */
    stopSequences?: string[];
    
    /**
     * Include log probabilities in the response
     */
    includeLogProbs?: boolean;
    
    /**
     * Number of top log probabilities to include
     */
    topLogProbs?: number;
    
    /**
     * Conversation messages (will be JSON serialized)
     */
    messages?: Array<{ role: string; content: string }>;
    
    /**
     * ID of a previous prompt run to rerun from
     */
    rerunFromPromptRunID?: string;
    
    /**
     * Override the system prompt
     */
    systemPromptOverride?: string;
}

/**
 * Result from running an AI prompt
 */
// case-violation-ok-legacy-back-compat: Legacy exported type contract (>14d) — renaming breaks consumers
export interface RunAIPromptResult {
    /**
     * Whether the prompt execution was successful
     */
    success: boolean;
    
    /**
     * The output from the prompt
     */
    output?: string;
    
    /**
     * Parsed result data (if applicable)
     */
    parsedResult?: any;
    
    /**
     * Error message if the execution failed
     */
    error?: string;
    
    /**
     * Execution time in milliseconds
     */
    executionTimeMs?: number;
    
    /**
     * Number of tokens used
     */
    tokensUsed?: number;
    
    /**
     * ID of the prompt run record
     */
    promptRunId?: string;
    
    /**
     * Raw result from the model
     */
    rawResult?: string;
    
    /**
     * Validation result data
     */
    validationResult?: any;
    
    /**
     * Chat completion result data
     */
    chatResult?: any;
}

/**
 * Parameters for {@link GraphQLAIClient.RunDecision}
 */
export interface RunDecisionParams {
    /**
     * The questions, keyed by a short label for code, answered together in one call.
     * Write the instructions and option descriptions for the model: it never reads the keys.
     */
    Questions: Record<string, DecisionQuestion>;

    /**
     * The state the questions are about: text, or an object (sent as JSON).
     * Keep it to what the questions need.
     */
    State: string | Record<string, unknown>;

    /**
     * The ID of the Decision-typed prompt to run. Takes precedence over `PromptName`.
     */
    PromptID?: string;

    /**
     * The name of the Decision-typed prompt to run, matched case-insensitively.
     * The server uses `Default Decision` when neither this nor `PromptID` is set.
     */
    PromptName?: string;

    /**
     * Bounds each model call on the server, in milliseconds. Unset or not positive, the server uses
     * its default, `RunDecisionResolver.DEFAULT_TIMEOUT_MS`; a value over
     * `RunDecisionResolver.MAX_TIMEOUT_MS` is cut to it. A call is never unbounded.
     */
    TimeoutMS?: number;
}

/**
 * Result from {@link GraphQLAIClient.RunDecision}
 */
export interface RunDecisionResult {
    /**
     * Whether the decision ran and its answers were read
     */
    Success: boolean;

    /**
     * Why the decision failed, when `Success` is false
     */
    ErrorMessage?: string;

    /**
     * The answers by question key. Empty on failure, so a caller never acts on partial answers.
     */
    Answers: Record<string, DecisionAnswer>;

    /**
     * ID of the `MJ: AI Prompt Runs` record the server wrote, when the run got that far
     */
    PromptRunID?: string;

    /**
     * The model that answered, or the one selected when the call failed
     */
    ModelName?: string;

    /**
     * The exact model behind `ModelName`, as its driver reports it: the vendor's dated model for a
     * vendor decision model (`typesafe/jev-1.13-20260917`), the chat model for LLM Decision
     * (`GPT-OSS-120B`). A calibration fitted on one model applies only to that model's answers, so a
     * consumer that calibrates needs both names. Absent when the driver reports none.
     */
    ResolvedModel?: string;

    /**
     * Server-side execution time in milliseconds
     */
    ExecutionTimeMs?: number;
}

/** The `RunDecision` mutation's variables. */
type RunDecisionVariables = {
    state: string;
    questions: string;
    promptId?: string;
    promptName?: string;
    timeoutMS?: number;
};

/** The `RunDecision` mutation's result fields as the server sends them: nullable fields arrive as null. */
interface RunDecisionWireResult {
    success: boolean;
    errorMessage?: string | null;
    answersJSON?: string | null;
    promptRunId?: string | null;
    modelName?: string | null;
    resolvedModel?: string | null;
    executionTimeMs?: number | null;
}

/** The `RunDecision` mutation's response. */
interface RunDecisionResponse {
    RunDecision?: RunDecisionWireResult | null;
}

/**
 * The agent reply row the server created for a run, as the acknowledgement of
 * `RunAIAgentFromConversationDetail` names it.
 */
export interface AgentReplyAcknowledgement {
    /** The reply row's ID. Every progress, streaming and completion message for the run carries it. */
    ConversationDetailId: string;
    /** When the server created the row: where the reply's duration timer starts. */
    CreatedAt: Date;
    /** The announcement line the server posted before the reply, when the run asked for one (`announcedByAgentId`). */
    AnnouncementDetailId?: string;
}

/**
 * Parameters for running an AI agent from an existing conversation detail.
 * This is the optimized method that loads conversation history server-side.
 */
// case-violation-ok-legacy-back-compat: Legacy exported type contract (>14d) — renaming breaks consumers
export interface RunAIAgentFromConversationDetailParams {
    /**
     * The person's message this turn answers, already saved. The server creates the agent's reply row (only the server
     * writes agent replies) and names it in the acknowledgement; see {@link onAccepted}.
     */
    userMessageId: string; // case-violation-ok-legacy-back-compat: mirrors the mutation's `userMessageId` argument, like every other member of this interface

    /**
     * Called once the server accepts the run, before any progress, with the reply row it created: its ID (which keys
     * this run's progress and completion) and its creation time. Not called when a headless provider runs the turn
     * synchronously; the result's `agentRun.ConversationDetailID` names the row then.
     */
    onAccepted?: (reply: AgentReplyAcknowledgement) => void; // case-violation-ok-legacy-back-compat: named like every other member of this interface

    /**
     * The message the reply threads under, when not the user's message (MJ's chat threads a delegate's reply under the
     * manager's). The server checks it is a message of the same conversation the caller can read.
     */
    replyParentId?: string; // case-violation-ok-legacy-back-compat: mirrors the mutation's argument, like every other member of this interface

    /**
     * An active agent whose fixed line "Continuing with **{agent}** for refinement..." the server posts before the
     * reply; the reply then threads under it, and {@link onAccepted} names it as `AnnouncementDetailId`.
     */
    announcedByAgentId?: string; // case-violation-ok-legacy-back-compat: mirrors the mutation's argument, like every other member of this interface

    /**
     * The branch the turn runs on when it forks off an earlier message on another branch (such as Regenerate, which
     * creates a new fork before running the agent while the user's message stays on its original branch). The server
     * verifies the user's message is on this branch's path before reading history or writing the reply on it.
     */
    replyBranchId?: string | null; // case-violation-ok-legacy-back-compat: mirrors the mutation's argument, like every other member of this interface

    /**
     * The ID of the AI agent to run
     */
    agentId: string;

    /**
     * Maximum number of history messages to include (default: 20)
     */
    maxHistoryMessages?: number;

    /**
     * Data context to pass to the agent (will be JSON serialized)
     */
    data?: Record<string, unknown>;

    /**
     * Payload to pass to the agent (will be JSON serialized)
     */
    payload?: Record<string, unknown> | string;

    /**
     * ID of the last agent run for continuity
     */
    lastRunId?: string;

    /**
     * Whether to auto-populate payload from last run
     */
    autoPopulateLastRunPayload?: boolean;

    /**
     * Configuration ID to use
     */
    configurationId?: string;

    /**
     * Whether Plan Mode is requested for this run (requires the agent's SupportsPlanMode capability)
     */
    planMode?: boolean;

    /**
     * Skill IDs the user requested via `/skill-name` mentions. The server intersects these with the
     * agent's accepted skills AND the user's Run permission before any are activated.
     */
    requestedSkillIDs?: string[];

    /**
     * Whether to create artifacts from the agent's payload
     */
    createArtifacts?: boolean;

    /**
     * Whether to create a user notification on completion
     */
    createNotification?: boolean;

    /**
     * Source artifact ID for versioning
     */
    sourceArtifactId?: string;

    /**
     * Source artifact version ID for versioning
     */
    sourceArtifactVersionId?: string;

    /**
     * The first moment of the conversation this run may read. When set, the server loads the
     * agent's history from there and skips its summary of earlier messages.
     *
     * Sent only when set: the argument is left out of the mutation document entirely otherwise,
     * so a server that predates it (and would reject an unknown argument) keeps working.
     */
    agentHistoryFrom?: Date | null; // case-violation-ok-legacy-back-compat: mirrors the mutation's `agentHistoryFrom` argument, like every other member of this interface

    /**
     * Optional callback for progress updates
     */
    onProgress?: (progress: {
        currentStep: string;
        percentage?: number;
        message: string;
        metadata?: Record<string, unknown>;
    }) => void;
}
