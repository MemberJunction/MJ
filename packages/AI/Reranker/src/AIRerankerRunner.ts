/**
 * @fileoverview Runner for reranking: model selection, credentials, failover, and an
 * `MJ: AI Prompt Runs` row for every call.
 *
 * @module @memberjunction/ai-reranker
 */

import { MJGlobal, NormalizeUUID, UUIDsEqual } from '@memberjunction/global';
import { AIEngine, AIPrivacyViolationError } from '@memberjunction/aiengine';
import { BaseReranker, BaseResult, BuildCancellationErrorInfo, ErrorAnalyzer, RunWithAuthorizedPrivacyDriver } from '@memberjunction/ai';
import type { AIErrorType, ModelUsage, RerankParams, RerankResponse } from '@memberjunction/ai';
import { AIModelSelectionInfo, AIPromptParams } from '@memberjunction/ai-core-plus';
import type {
    MJAIModelEntityExtended,
    MJAIPromptEntityExtended,
    MJAIPromptRunEntityExtended,
} from '@memberjunction/ai-core-plus';
import { BaseModelRunner } from '@memberjunction/ai-prompts';
import type { ExecutionBound, FailoverAttempt, ModelVendorCandidate } from '@memberjunction/ai-prompts';
import { IsPromptBackedReranker } from './prompt-backed-rerankers';
import type { AIRerankParams, AIRerankRunResult } from './rerank-runner.types';
import { BasePromptBackedReranker } from './BasePromptBackedReranker';
// The prompt-backed drivers this package ships. The runner builds drivers by class name through the
// ClassFactory, so it loads them for their @RegisterClass registrations.
import './LLMReranker';
import './DecisionReranker';

/** The driver class of the seeded LLM reranker model, which has no model-vendor row to name it. */
const LLM_RERANKER_DRIVER = 'LLMReranker';

/** The prompt whose bindings choose the reranker when the caller names none. */
const DEFAULT_RERANK_PROMPT_NAME = 'Default Rerank';

/**
 * The seeded LLM reranker model. It has no model-vendor row and so no driver class of its own;
 * `RerankerService.GetReranker` recognises it by this name.
 */
const LEGACY_LLM_RERANKER_MODEL_NAME = 'LLM Reranker';

/** One candidate's rerank call, as the base failover loop sees it. */
class RerankAttempt extends BaseResult {
    /** The driver's response, when the driver returned one. */
    public Response?: RerankResponse;

    /** Whether the caller cancelled the call, which the run row records as cancelled rather than failed. */
    public Cancelled = false;
}

/** The outcome of a rerank, and the candidate that produced it after any failover. */
interface RerankRun {
    Attempt: RerankAttempt;
    AnsweredBy: ModelVendorCandidate;
}

/** The candidate selected for a rerank, with the credential probes made while selecting it. */
interface RerankSelection {
    Candidate: ModelVendorCandidate;
    CredentialAvailability: Map<string, boolean>;
}

/** A validated request: the caller's parameters, its prompt, and the prompt parameters the base reads. */
interface RerankRequest {
    Params: AIRerankParams;
    Prompt: MJAIPromptEntityExtended;
    PromptParams: AIPromptParams;
}

/** What the ClassFactory hands back for a driver class. */
interface DriverResolution {
    Resolved: boolean;
    Instance: BaseReranker | null;
}

/**
 * Runs reranking on `Reranker`-type models. It does for a rerank what `AIDecisionRunner` does for a
 * decision: selects a model from the rerank prompt's bindings (or the model the caller pins),
 * resolves credentials, fails over, and writes an `MJ: AI Prompt Runs` row.
 *
 * The configuration carrier is an `MJ: AI Prompts` row, `Default Rerank` unless the caller names
 * another. It makes no chat call: the runner reads only its model bindings and failover settings.
 * Drivers are built through the ClassFactory with the same two branches as
 * `RerankerService.GetReranker`: the prompt-backed `LLMReranker` and `DecisionReranker`, and native
 * drivers such as `CohereReranker`.
 *
 * Each driver call is bounded by the caller's `TimeoutMS` and `CancellationToken`, composed as for a
 * chat call, and the driver is handed the bound's signal so an abort tears its request down. A call
 * that times out fails over; a call the caller cancelled does not, and its run row is recorded as
 * `Cancelled`.
 */
export class AIRerankerRunner extends BaseModelRunner {
    /** Reranks run only on `Reranker`-type models. */
    public override get RequiredModelType(): string {
        return 'Reranker';
    }

    protected override get DefaultLogCategory(): string {
        return 'AIRerankerRunner';
    }

    /**
     * Whether a driver needs its own API key. A prompt-backed driver (`LLMReranker`, `DecisionReranker`)
     * does not: it runs an MJ prompt whose models resolve their own credentials.
     */
    protected DriverRequiresCredentials(driverClass: string): boolean {
        return !IsPromptBackedReranker(driverClass);
    }

    /** Treats a driver that needs no credentials as always available. */
    protected override HasCredentialsAvailable(
        driverClass: string,
        promptId: string | undefined,
        modelId: string | undefined,
        vendorId: string | undefined,
        params?: AIPromptParams
    ): boolean {
        if (!this.DriverRequiresCredentials(driverClass)) {
            return true;
        }
        return super.HasCredentialsAvailable(driverClass, promptId, modelId, vendorId, params);
    }

    /**
     * Makes a prompt-backed driver's prompt runs (`LLMReranker`'s chat run, `DecisionReranker`'s
     * decision runs) children of this rerank's run. A child's INSERT names this run as its `ParentID`,
     * so this run's queued INSERT must land first. When that INSERT failed (the seeded `LLM Reranker`
     * model has no model-vendor row, so its run fails validation on `VendorID`), there is no row to
     * point at: a child would then fail its foreign key and go unrecorded too, so the driver's runs
     * are left unlinked instead.
     */
    private async linkChildRun(driver: BaseReranker, promptRun: MJAIPromptRunEntityExtended): Promise<void> {
        await this.WaitForPendingPromptRunSaves();
        if (driver instanceof BasePromptBackedReranker && promptRun.IsSaved) {
            driver.ParentPromptRunID = promptRun.ID;
        }
    }

    /**
     * Whether a driver makes its model calls through prompt runs of its own, which this runner makes
     * children of the rerank's run. The prompt-backed drivers do (`LLMReranker` runs a chat prompt,
     * `DecisionReranker` asks a decision prompt), so their tokens and cost are those child runs', not
     * the rerank run's own.
     */
    private driverRunsChildPrompt(driverClass: string): boolean {
        return IsPromptBackedReranker(driverClass);
    }

    /**
     * Reranks `params.documents` against `params.query`. Never throws: every failure is a result with
     * `Success: false` and an `ErrorMessage`. An exception after the run row exists finalizes the row
     * as failed.
     */
    public async RunRerank(params: AIRerankParams): Promise<AIRerankRunResult> {
        const startTime = new Date();
        let promptRun: MJAIPromptRunEntityExtended | undefined;
        let selected: ModelVendorCandidate | undefined;
        try {
            const request = this.buildRequest(params);
            if (typeof request === 'string') {
                return this.failedRunResult(request, startTime);
            }
            const candidates = this.buildCandidates(request);
            if (typeof candidates === 'string') {
                return this.failedRunResult(candidates, startTime);
            }
            const selection = this.selectCandidate(request, candidates);
            if (typeof selection === 'string') {
                return this.failedRunResult(selection, startTime);
            }
            selected = selection.Candidate;
            const selectionInfo = this.buildSelectionInfo(request.Prompt, candidates, selection);
            promptRun = await this.CreateRunRecord(request.Prompt, selected.model, request.PromptParams, startTime, selected.vendorId, selectionInfo, run => {
                run.Messages = this.describeRequest(params);
            });
            const run = await this.runRerank(request, candidates, selection, promptRun);
            const endTime = new Date();
            const executionTimeMS = endTime.getTime() - startTime.getTime();
            await this.finalizeRerankRun(promptRun, run, endTime, executionTimeMS);
            return this.buildRunResult(run, promptRun, executionTimeMS);
        } catch (err: unknown) {
            const message = err instanceof Error ? err.message : String(err);
            if (promptRun) {
                await this.finalizeFailedRun(promptRun, message, startTime);
            }
            return this.failedRunResult(message, startTime, promptRun, selected);
        }
    }

    /** Finalizes a run row as failed, so an exception after it was created never leaves it 'Running'. */
    private async finalizeFailedRun(promptRun: MJAIPromptRunEntityExtended, message: string, startTime: Date): Promise<void> {
        const endTime = new Date();
        await this.FinalizeRunRecord(promptRun, false, endTime, endTime.getTime() - startTime.getTime(), run => {
            run.ErrorMessage = message;
        });
    }

    /** Validates the request and resolves its prompt, or returns the reason it cannot run. */
    private buildRequest(params: AIRerankParams): RerankRequest | string {
        const invalid = this.validateParams(params);
        if (invalid) {
            return invalid;
        }
        const prompt = this.resolvePrompt(params.PromptID);
        if (typeof prompt === 'string') {
            return prompt;
        }
        const promptParams = new AIPromptParams();
        promptParams.prompt = prompt;
        promptParams.contextUser = params.ContextUser;
        promptParams.parentPromptRunId = params.ParentRunID;
        promptParams.provider = this._provider ?? undefined;
        promptParams.timeoutMS = params.TimeoutMS;
        promptParams.cancellationToken = params.CancellationToken;
        return { Params: params, Prompt: prompt, PromptParams: promptParams };
    }

    /** Returns an error message when the request cannot run, otherwise undefined. */
    private validateParams(params: AIRerankParams): string | undefined {
        if (!params?.ContextUser) {
            return 'A context user is required (params.ContextUser)';
        }
        if (!params.query || params.query.trim().length === 0) {
            return 'A query is required (params.query)';
        }
        if (!params.documents || params.documents.length === 0) {
            return 'At least one document is required (params.documents)';
        }
        return params.CancellationToken?.aborted ? 'The Reranker call was cancelled before it started' : undefined;
    }

    /** The caller's rerank prompt, or `Default Rerank`; otherwise the reason it was not found. */
    private resolvePrompt(promptId: string | undefined): MJAIPromptEntityExtended | string {
        if (promptId) {
            return AIEngine.Instance.Prompts.find(p => UUIDsEqual(p.ID, promptId)) ?? `Rerank prompt ${promptId} was not found`;
        }
        return this.findPromptByName(DEFAULT_RERANK_PROMPT_NAME) ?? `The '${DEFAULT_RERANK_PROMPT_NAME}' prompt was not found`;
    }

    /** A prompt by name, compared trimmed and case-insensitively. */
    private findPromptByName(name: string | null | undefined): MJAIPromptEntityExtended | undefined {
        const target = name?.trim().toLowerCase();
        return target ? AIEngine.Instance.Prompts.find(p => p.Name?.trim().toLowerCase() === target) : undefined;
    }

    /**
     * Builds the candidates, or returns the reason there are none. The base throws here when the
     * prompt is bound to another model type, or when the pinned model is of another type.
     */
    private buildCandidates(request: RerankRequest): ModelVendorCandidate[] | string {
        try {
            const built = this.BuildModelVendorCandidates(request.Prompt, request.Params.ModelID);
            const candidates = built.length > 0 ? built : this.legacyLLMRerankerCandidates(request.Params.ModelID);
            return candidates.length > 0 ? candidates : `No Reranker model candidates found for prompt '${request.Prompt.Name}'`;
        } catch (err: unknown) {
            return err instanceof Error ? err.message : String(err);
        }
    }

    /**
     * The candidate for the seeded `LLM Reranker` model when the caller pins it. That model has no
     * model-vendor row, so the base builds no candidate for it; `RerankerService.GetReranker`
     * recognises it by name, and so does this.
     */
    private legacyLLMRerankerCandidates(modelId: string | undefined): ModelVendorCandidate[] {
        const model = modelId ? AIEngine.Instance.ModelsByID.get(NormalizeUUID(modelId)) : undefined;
        if (!model || !model.IsActive || !this.isLegacyLLMReranker(model)) {
            return [];
        }
        return [{
            model,
            driverClass: LLM_RERANKER_DRIVER,
            apiName: model.APIName ?? undefined,
            isPreferredVendor: false,
            priority: 0,
            source: 'explicit',
        }];
    }

    /** Whether a model is the seeded LLM reranker, which has no active model-vendor row. */
    private isLegacyLLMReranker(model: MJAIModelEntityExtended): boolean {
        const hasActiveVendor = (model.ModelVendors ?? []).some(mv => mv.Status === 'Active');
        return !hasActiveVendor && model.Name === LEGACY_LLM_RERANKER_MODEL_NAME;
    }

    /** Selects the candidate to run (see SelectCandidate), or returns an error listing every candidate. */
    private selectCandidate(request: RerankRequest, candidates: ModelVendorCandidate[]): RerankSelection | string {
        const { Candidate: selected, CredentialAvailability: credentialAvailability } = this.SelectCandidateWithPrivacy(
            candidates,
            request.Prompt,
            request.PromptParams,
            c => this.HasCredentialsAvailable(c.driverClass, request.Prompt.ID, c.model.ID, c.vendorId, request.PromptParams),
            true
        );
        if (!selected) {
            const summary = candidates
                .map(c => `[Model: ${c.model.Name}, Vendor: ${c.vendorName ?? 'default'}, Driver: ${c.driverClass}]`)
                .join(', ');
            return `No Reranker model has credentials available for prompt '${request.Prompt.Name}'. Candidates: ${summary}`;
        }
        return { Candidate: selected, CredentialAvailability: credentialAvailability };
    }

    /**
     * Runs the selected candidate alone when failover is off, otherwise the base failover loop. Tracks
     * the candidate that produced the result, so the caller reports the model that actually answered.
     */
    private async runRerank(
        request: RerankRequest,
        candidates: ModelVendorCandidate[],
        selection: RerankSelection,
        promptRun: MJAIPromptRunEntityExtended
    ): Promise<RerankRun> {
        let answeredBy = selection.Candidate;
        const attempt = (candidate: ModelVendorCandidate): Promise<RerankAttempt> => {
            answeredBy = candidate;
            return this.executeOnCandidate(candidate, request, promptRun);
        };
        const failoverConfig = this.getFailoverConfiguration(request.Prompt);
        const result = failoverConfig.strategy === 'None'
            ? await attempt(selection.Candidate)
            : await this.ExecuteWithFailover<RerankAttempt>(
                request.Prompt,
                request.PromptParams,
                candidates,
                failoverConfig,
                attempt,
                (err, attempts) => this.createFailoverErrorResult(err, attempts),
                promptRun,
                selection.CredentialAvailability
            );
        return { Attempt: result, AnsweredBy: answeredBy };
    }

    /**
     * Reranks on one candidate: resolves its key when it needs one, builds its driver, and calls it. A
     * caller that cancelled while an earlier candidate ran gets no further calls.
     */
    private async executeOnCandidate(
        candidate: ModelVendorCandidate,
        request: RerankRequest,
        promptRun: MJAIPromptRunEntityExtended
    ): Promise<RerankAttempt> {
        if (request.PromptParams.cancellationToken?.aborted) {
            return this.cancelledAttempt();
        }
        let apiKey = '';
        let requirementIds: ReadonlyArray<string> | undefined;
        try {
            const verified = await this.ResolveAndVerifyDriverCredential(
                candidate,
                request.Prompt,
                request.PromptParams,
                this.DriverRequiresCredentials(candidate.driverClass)
            );
            apiKey = verified.apiKey;
            requirementIds = verified.requirementIds;
        } catch (err: unknown) {
            if (err instanceof AIPrivacyViolationError) {
                throw err;
            }
            return this.failedAttempt(err instanceof Error ? err.message : String(err), 'Authentication');
        }
        const driver = RunWithAuthorizedPrivacyDriver(requirementIds, () => this.createDriver(candidate, apiKey, request.Params));
        if (typeof driver === 'string') {
            return this.failedAttempt(driver, 'ModelError');
        }
        if (this.driverRunsChildPrompt(candidate.driverClass)) {
            await this.linkChildRun(driver, promptRun);
        }
        return this.callDriver(driver, candidate, request);
    }

    /**
     * Builds the candidate's driver through the ClassFactory, with the same two branches as
     * `RerankerService.GetReranker`. A prompt-backed driver (`LLMReranker`, `DecisionReranker`) takes
     * no key, the model's `APIName`, the ID of the prompt it runs and the context user; every other
     * driver takes its key and API name. Returns an error message when the driver cannot be built.
     */
    private createDriver(candidate: ModelVendorCandidate, apiKey: string, params: AIRerankParams): BaseReranker | string {
        const factory = MJGlobal.Instance.ClassFactory;
        let resolution: DriverResolution;
        if (IsPromptBackedReranker(candidate.driverClass)) {
            const chatPromptID = params.ChatPromptID ?? this.findPromptByName(candidate.apiName)?.ID;
            if (!chatPromptID) {
                return `${candidate.driverClass}'s chat prompt '${candidate.apiName ?? ''}' was not found`;
            }
            resolution = factory.TryCreateInstance<BaseReranker>(
                BaseReranker, candidate.driverClass, '', candidate.model.APIName ?? '', chatPromptID, params.ContextUser
            );
        } else {
            resolution = factory.TryCreateInstance<BaseReranker>(
                BaseReranker, candidate.driverClass, apiKey, candidate.apiName ?? candidate.model.APIName ?? ''
            );
        }
        if (!resolution.Resolved || !resolution.Instance) {
            return `No reranker driver is registered for driver class '${candidate.driverClass}'`;
        }
        return resolution.Instance;
    }

    /**
     * Calls the driver with the rerank fields alone, within the call's bound: the caller's timeout and
     * cancellation token, composed as for a chat call. The driver is handed the bound's signal, so an
     * abort tears its request down. A call the caller cancelled is never failed over; one that timed
     * out reads as a network error, so it fails over.
     */
    private async callDriver(driver: BaseReranker, candidate: ModelVendorCandidate, request: RerankRequest): Promise<RerankAttempt> {
        const startTime = new Date();
        const bound = this.createExecutionBound(request.Prompt, request.PromptParams, request.PromptParams.cancellationToken);
        try {
            const response = await this.RaceWithinBound(driver.Rerank(this.driverParams(request.Params, bound, candidate)), bound, request.Prompt);
            if (!response.success) {
                return this.failedResponseAttempt(response, candidate, bound);
            }
            const succeeded = new RerankAttempt(true, startTime, new Date());
            succeeded.Response = response;
            return succeeded;
        } catch (err: unknown) {
            if (this.callerCancelled(bound)) {
                return this.cancelledAttempt();
            }
            const error = err instanceof Error ? err : new Error(String(err));
            return this.failedAttempt(error.message, this.errorTypeOf(error, candidate));
        } finally {
            bound.Dispose();
        }
    }

    /**
     * The driver's own params: the rerank fields, the bound's signal as its cancellation token, and the
     * candidate's model-vendor `MaxInputTokens` as the per-document token limit.
     */
    private driverParams(params: AIRerankParams, bound: ExecutionBound, candidate: ModelVendorCandidate): RerankParams {
        const modelVendor = candidate.model.ModelVendors?.find(mv => UUIDsEqual(mv.VendorID, candidate.vendorId));
        return {
            query: params.query,
            documents: params.documents,
            topK: params.topK,
            options: params.options,
            CancellationToken: bound.Signal,
            MaxTokensPerDocument: modelVendor?.MaxInputTokens ?? undefined,
        };
    }

    /**
     * Converts a failed driver response. A response the caller's cancellation ended, by the bound or
     * by the driver's own classification, is recorded as cancelled and never failed over. Any other
     * failure, a timeout included, may fail over.
     */
    private failedResponseAttempt(response: RerankResponse, candidate: ModelVendorCandidate, bound: ExecutionBound): RerankAttempt {
        if (this.callerCancelled(bound) || this.IsCallerCancellation(response.errorInfo)) {
            return this.cancelledAttempt(response);
        }
        const message = response.errorMessage || 'Reranking failed';
        const errorType = bound.TimedOut() ? 'NetworkError' : this.errorTypeOf(new Error(message), candidate);
        return this.failedAttempt(message, errorType, response);
    }

    /** Whether the bound's signal was aborted by the caller rather than by its timeout. */
    private callerCancelled(bound: ExecutionBound): boolean {
        return bound.Signal?.aborted === true && !bound.TimedOut();
    }

    /**
     * A call the caller cancelled. It is not eligible for failover, so the failover loop returns it as
     * it is, and the run row records it as cancelled.
     */
    private cancelledAttempt(response?: RerankResponse): RerankAttempt {
        const now = new Date();
        const cancelled = new RerankAttempt(false, now, now);
        cancelled.errorMessage = 'The Reranker call was cancelled';
        cancelled.errorInfo = BuildCancellationErrorInfo({ provider: 'AIRerankerRunner' });
        cancelled.Response = response;
        cancelled.Cancelled = true;
        return cancelled;
    }

    /**
     * The type of error a failure suggests. `BaseReranker` reports a failure only as a message, so the
     * message is classified; a vendor-level type then drops that vendor's other candidates.
     */
    private errorTypeOf(error: Error, candidate: ModelVendorCandidate): AIErrorType {
        return ErrorAnalyzer.AnalyzeError(error, candidate.vendorName).errorType;
    }

    /**
     * A failed call that allows failover to the next candidate. The severity must not be 'Fatal': the
     * failover loop stops on any Fatal error before it reads `canFailover`.
     */
    private failedAttempt(message: string, errorType: AIErrorType, response?: RerankResponse): RerankAttempt {
        const now = new Date();
        const failed = new RerankAttempt(false, now, now);
        failed.errorMessage = message;
        failed.errorInfo = { errorType, severity: 'Retriable', canFailover: true };
        failed.Response = response;
        return failed;
    }

    /**
     * The result returned when every failover candidate has failed, or when the caller cancelled and
     * the failover loop stopped, which the run row records as cancelled.
     */
    private createFailoverErrorResult(lastError: Error | null, failoverAttempts: FailoverAttempt[]): RerankAttempt {
        if (lastError && this.IsCallerCancellation(ErrorAnalyzer.AnalyzeError(lastError))) {
            return this.cancelledAttempt();
        }
        const now = new Date();
        const result = new RerankAttempt(false, now, now);
        result.errorMessage = lastError?.message || `Failover failed after ${failoverAttempts.length} attempts`;
        result.exception = lastError;
        if (lastError) {
            result.errorInfo = ErrorAnalyzer.AnalyzeError(lastError);
        }
        return result;
    }

    /**
     * Finalizes the run row with the ranked document IDs and scores in `Result`, and the cost the
     * driver reports in its response's `Usage`. It records no tokens of its own: the drivers that
     * report tokens are the prompt-backed ones, whose tokens are their child runs' and are recorded
     * on those runs. They go into this run's token rollups instead, as its descendants'. A driver
     * that reports no cost leaves the cost empty rather than guessed.
     */
    private async finalizeRerankRun(
        promptRun: MJAIPromptRunEntityExtended,
        rerankRun: RerankRun,
        endTime: Date,
        executionTimeMS: number
    ): Promise<void> {
        const attempt = rerankRun.Attempt;
        const usage = attempt.Response?.Usage;
        const costIsDescendant = this.driverRunsChildPrompt(rerankRun.AnsweredBy.driverClass);
        await this.FinalizeRunRecord(promptRun, attempt.success, endTime, executionTimeMS, run => {
            run.Result = JSON.stringify(this.rankedScores(attempt.Response));
            if (usage) {
                this.applyCost(run, usage, costIsDescendant);
            }
            if (!attempt.success && attempt.errorMessage) {
                run.ErrorMessage = attempt.errorMessage;
            }
            if (attempt.Cancelled) {
                run.Status = 'Cancelled';
                run.Cancelled = true;
                run.CancellationReason = 'user_requested';
            }
        });
        if (usage && costIsDescendant) {
            this.recordDescendantTokens(promptRun, usage);
        }
    }

    /**
     * Adds a prompt-backed driver's tokens to the run's token rollups, which count a run and its
     * descendants, so an agent run whose step links this run counts the child runs' tokens.
     * `FinalizeRunRecord` sets each rollup to the run's own tokens, so this is a second queued update
     * that lands after it.
     */
    private recordDescendantTokens(promptRun: MJAIPromptRunEntityExtended, usage: ModelUsage): void {
        if (usage.promptTokens + usage.completionTokens <= 0) {
            return;
        }
        this._promptRunQueue.Update(promptRun, () => {
            promptRun.TokensPromptRollup = (promptRun.TokensPrompt ?? 0) + usage.promptTokens;
            promptRun.TokensCompletionRollup = (promptRun.TokensCompletion ?? 0) + usage.completionTokens;
            promptRun.TokensUsedRollup = (promptRun.TokensUsed ?? 0) + usage.promptTokens + usage.completionTokens;
            // Null-preserving rollup: stays null when neither this run nor child usage reported thinking tokens.
            if (typeof usage.thinkingTokens === 'number' && Number.isFinite(usage.thinkingTokens)) {
                promptRun.TokensThinkingRollup = (promptRun.TokensThinking ?? 0) + usage.thinkingTokens;
            }
        });
    }

    /**
     * Records the driver's cost on the run. When the cost was incurred by child runs (a prompt-backed
     * driver's prompt runs), it is the children's cost, so it is recorded as `DescendantCost` and in
     * `TotalCost`, never as this run's `Cost`: a report summing `Cost` over every run would otherwise
     * count those calls twice. Each child's save rolls its cost up to this run's `DescendantCost`, so
     * the writes agree.
     */
    private applyCost(run: MJAIPromptRunEntityExtended, usage: ModelUsage, costIsDescendant: boolean): void {
        if (usage.cost !== undefined) {
            if (costIsDescendant) {
                run.DescendantCost = usage.cost;
                run.TotalCost = (run.Cost ?? 0) + usage.cost;
            } else {
                run.Cost = usage.cost;
            }
        }
        if (usage.costCurrency !== undefined) {
            run.CostCurrency = usage.costCurrency;
        }
    }

    /** The ranked document IDs and scores, without the document text. */
    private rankedScores(response: RerankResponse | undefined): Array<{ ID: string; Score: number }> {
        return (response?.results ?? []).map(r => ({ ID: r.id, Score: r.relevanceScore }));
    }

    /** The run row's `Messages`: the query, the document count and the agent run, never the documents. */
    private describeRequest(params: AIRerankParams): string {
        return JSON.stringify({
            Query: params.query,
            DocumentCount: params.documents.length,
            AgentRunID: params.AgentRunID,
        });
    }

    /** Builds the caller's result, naming the candidate that answered. */
    private buildRunResult(run: RerankRun, promptRun: MJAIPromptRunEntityExtended, executionTimeMS: number): AIRerankRunResult {
        const attempt = run.Attempt;
        return {
            Success: attempt.success,
            ErrorMessage: attempt.success ? undefined : attempt.errorMessage,
            Response: attempt.Response,
            PromptRunID: promptRun.ID,
            PromptRun: promptRun,
            ModelID: run.AnsweredBy.model.ID,
            ModelName: run.AnsweredBy.model.Name,
            DriverClass: run.AnsweredBy.driverClass,
            ExecutionTimeMS: executionTimeMS,
        };
    }

    /** A failed result for a request that never reached, or never finished, a model call. */
    private failedRunResult(
        errorMessage: string,
        startTime: Date,
        promptRun?: MJAIPromptRunEntityExtended,
        selected?: ModelVendorCandidate
    ): AIRerankRunResult {
        return {
            Success: false,
            ErrorMessage: errorMessage,
            PromptRunID: promptRun?.ID,
            PromptRun: promptRun,
            ModelID: selected?.model.ID,
            ModelName: selected?.model.Name,
            DriverClass: selected?.driverClass,
            ExecutionTimeMS: new Date().getTime() - startTime.getTime(),
        };
    }

    /** Records which candidate was chosen and why, for the run row. */
    private buildSelectionInfo(
        prompt: MJAIPromptEntityExtended,
        candidates: ModelVendorCandidate[],
        selection: RerankSelection
    ): AIModelSelectionInfo {
        const info = new AIModelSelectionInfo();
        const selected = selection.Candidate;
        info.ModelSelected = selected.model;
        info.vendorSelected = selected.vendorId ? AIEngine.Instance.VendorsByID.get(NormalizeUUID(selected.vendorId)) : undefined;
        info.selectionStrategy = prompt.SelectionStrategy || 'Specific';
        info.SelectionReason = 'First candidate with available credentials';
        info.FallbackUsed = false;
        info.ModelsConsidered = candidates.map(c => {
            const available = selection.CredentialAvailability.get(this.CandidateKey(c)) ?? false;
            return {
                model: c.model,
                vendor: c.vendorId ? AIEngine.Instance.VendorsByID.get(NormalizeUUID(c.vendorId)) : undefined,
                priority: c.priority,
                available,
                unavailableReason: available ? undefined : 'No credentials available',
            };
        });
        return info;
    }
}
