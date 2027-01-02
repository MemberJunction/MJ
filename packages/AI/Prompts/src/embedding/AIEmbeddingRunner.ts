import { MJGlobal, UUIDsEqual, NormalizeUUID } from '@memberjunction/global';
import { BaseEntitySaveQueue, Metadata } from '@memberjunction/core';
import { AIEngine, AIPrivacyViolationError } from '@memberjunction/aiengine';
import {
  AIErrorInfo,
  BaseEmbeddings,
  ChatMessageContent,
  EmbedTextsResult,
  BaseResult,
  ErrorAnalyzer,
  ModelUsage,
  RunWithAuthorizedPrivacyDriver,
} from '@memberjunction/ai';
import {
  MJAIPromptEntityExtended,
  MJAIPromptRunEntityExtended,
  AIModelSelectionInfo,
  AIPromptParams,
  ModelInfo,
} from '@memberjunction/ai-core-plus';
import {
  BaseModelRunner,
  DriverCapabilities,
  ModelVendorCandidate,
  FailoverConfiguration,
} from '../BaseModelRunner';
import { AIPromptTimeoutError } from '../AIPromptTimeoutError';
import {
  EmbeddingRunParams,
  EmbeddingRunResult,
} from './embedding-runner.types';

class EmbeddingInternalResult extends BaseResult {
  public EmbedResult?: EmbedTextsResult;
  public Vectors?: number[][];
  public TokensUsed?: number;
  public Cost?: number;
  /** Whether the caller cancelled the call, which the run row records as cancelled rather than failed. */
  public Cancelled = false;

  constructor(success: boolean, startTime?: Date, endTime?: Date) {
    const start = startTime ?? new Date();
    const end = endTime ?? new Date();
    super(success, start, end);
  }
}

interface EmbeddingSelection {
  Candidate: ModelVendorCandidate;
  CredentialAvailability: Map<string, boolean>;
}

interface FailoverExecutionResult {
  result: EmbeddingInternalResult;
  answeredBy: ModelVendorCandidate;
}

/** The prompt a call runs under. */
interface ResolvedEmbeddingPrompt {
  Prompt: MJAIPromptEntityExtended;
  /**
   * False when no Embedding prompt exists and the call runs under an unsaved stand-in. No run row
   * is written then, because a run row's `PromptID` must reference a saved prompt.
   */
  IsSaved: boolean;
}

/** Everything a call needs once its prompt, candidates and selected candidate are known. */
interface EmbeddingPlan {
  Prompt: ResolvedEmbeddingPrompt;
  Candidates: ModelVendorCandidate[];
  PromptParams: AIPromptParams;
  Selection: EmbeddingSelection;
}

/** What exists so far in one call, so a failure at any point can finalize it. */
interface EmbeddingCallState {
  StartTime: Date;
  PromptRun: MJAIPromptRunEntityExtended | null;
  Candidate?: ModelVendorCandidate;
}

/**
 * Executes text embedding calls on `Embeddings`-type models with candidate selection,
 * credential resolution, failover, and `MJ: AI Prompt Runs` observability tracking.
 */
export class AIEmbeddingRunner extends BaseModelRunner {
  /**
   * Whether each driver class needs an API key, keyed by driver class. The answer is a property of
   * the class, so it can't change during a process, and finding it out means constructing the
   * driver. It is worked out once per process instead of on every call.
   */
  private static readonly keyRequirementByDriver = new Map<string, boolean>();

  constructor() {
    super();
    // With no Provider set, BaseModelRunner.Provider falls back to this: the global default.
    this._metadata = new Metadata(); // global-provider-ok: the fallback only; a caller's Provider (params or setter) always wins
  }

  public override get RequiredModelType(): string {
    return 'Embeddings';
  }

  protected override get DefaultLogCategory(): string {
    return 'AIEmbeddingRunner';
  }

  /**
   * Exposes the shared entity save queue so callers can monitor pending prompt run saves.
   */
  public get PromptRunQueue(): BaseEntitySaveQueue {
    return this._promptRunQueue;
  }

  /**
   * Awaits all in-flight prompt-run saves queued by this runner.
   */
  public override async WaitForPendingPromptRunSaves(): Promise<void> {
    await this._promptRunQueue.Flush();
  }

  /**
   * Embeds `params.Texts` and records the call as an `MJ: AI Prompt Runs` row.
   *
   * Which model answers:
   * - With `params.ModelID`, the only candidates are that model's vendors, so every vector comes
   *   from that model.
   * - Without it, the candidates come from the prompt. A prompt with `SelectionStrategy = 'Specific'`
   *   and `RequireSpecificModels` off (both shipped Embedding prompts) also lists every other active
   *   Embeddings model as a lower-priority fallback. So **an unpinned call may answer from any
   *   Embeddings model**: the first one with credentials, or the one failover moves to.
   *   `result.ModelID` names the model that answered.
   * - Failover follows the prompt's `FailoverStrategy`. `SameModelDifferentVendor` (the entity
   *   default) stays on the selected model and only tries its other vendors. `None` tries only the
   *   selected candidate. `NextBestModel` and `PowerRank` may move to another model.
   *
   * **Callers that compare the vectors with stored vectors** (a vector index, persisted tag vectors,
   * a cache) **must pass `ModelID`**. Vectors from different models are not comparable, even when
   * their dimensions match.
   *
   * Never throws: every failure returns an EmbeddingRunResult with `Success: false`.
   */
  public async RunEmbedding(params: EmbeddingRunParams): Promise<EmbeddingRunResult> {
    const call: EmbeddingCallState = { StartTime: new Date(), PromptRun: null };
    const invalid = this.validateParams(params);
    if (invalid) {
      return this.failedResult(invalid, call.StartTime);
    }
    try {
      return await this.runEmbedding(params, call);
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : String(err);
      return this.failCall(message, call, call.Candidate);
    }
  }

  private async runEmbedding(params: EmbeddingRunParams, call: EmbeddingCallState): Promise<EmbeddingRunResult> {
    await AIEngine.Instance.Config(false, params.ContextUser);

    const plan = await this.planEmbedding(params);
    if (typeof plan === 'string') {
      return this.failedResult(plan, call.StartTime);
    }
    call.Candidate = plan.Selection.Candidate;
    call.PromptRun = await this.startRunRecord(plan, params, call.StartTime);

    const { result, answeredBy } = await this.executeEmbeddingWithFailover(
      plan.Prompt.Prompt,
      plan.PromptParams,
      plan.Candidates,
      plan.Selection,
      params,
      call.PromptRun
    );
    if (!result.success) {
      return this.failCall(result.errorMessage ?? 'Embedding execution failed', call, answeredBy, result.Cancelled, result.errorInfo);
    }
    const endTime = new Date();
    const executionTimeMS = endTime.getTime() - call.StartTime.getTime();
    if (call.PromptRun) {
      await this.finalizeSuccessRun(call.PromptRun, result, endTime, executionTimeMS);
    }
    return this.successResult(result, answeredBy, call.PromptRun, executionTimeMS);
  }

  /** Resolves the prompt, builds the candidates and selects the first one with credentials. Returns an error message on failure. */
  private async planEmbedding(params: EmbeddingRunParams): Promise<EmbeddingPlan | string> {
    const prompt = await this.resolvePrompt(params);
    if (typeof prompt === 'string') {
      return prompt;
    }
    const candidates = this.buildCandidates(prompt.Prompt, params);
    if (typeof candidates === 'string') {
      return candidates;
    }
    const promptParams = this.createPromptParams(prompt.Prompt, params);
    const selection = this.selectCandidate(prompt.Prompt, candidates, promptParams);
    if (typeof selection === 'string') {
      return selection;
    }
    return { Prompt: prompt, Candidates: candidates, PromptParams: promptParams, Selection: selection };
  }

  /** Writes the run row, unless the caller opted out or the prompt is the unsaved stand-in. */
  private async startRunRecord(
    plan: EmbeddingPlan,
    params: EmbeddingRunParams,
    startTime: Date
  ): Promise<MJAIPromptRunEntityExtended | null> {
    if (params.SkipRunRecord || !plan.Prompt.IsSaved) {
      return null;
    }
    const selectionInfo = this.buildSelectionInfo(plan.Prompt.Prompt, plan.Candidates, plan.Selection);
    return this.createEmbeddingRunRecord(
      plan.Prompt.Prompt,
      plan.Selection.Candidate,
      plan.PromptParams,
      params,
      startTime,
      selectionInfo
    );
  }

  /** Finalizes the run row (when there is one) as failed, or as cancelled, and returns the failure. */
  private async failCall(
    errorMessage: string,
    call: EmbeddingCallState,
    candidate?: ModelVendorCandidate,
    cancelled = false,
    errorInfo?: AIErrorInfo
  ): Promise<EmbeddingRunResult> {
    if (call.PromptRun) {
      const endTime = new Date();
      await this.finalizeFailedRun(call.PromptRun, errorMessage, endTime, endTime.getTime() - call.StartTime.getTime(), cancelled);
    }
    return this.failedResult(errorMessage, call.StartTime, call.PromptRun, candidate, errorInfo);
  }

  private validateParams(params: EmbeddingRunParams): string | undefined {
    const hasTexts = Array.isArray(params?.Texts) && params.Texts.length > 0;
    const hasContents = Array.isArray(params?.Contents) && params.Contents.length > 0;
    if (!hasTexts && !hasContents) {
      return 'No texts or content provided for embedding';
    }
    if (hasTexts && hasContents) {
      return 'Provide either Texts or Contents for embedding, not both';
    }
    if (hasContents) {
      const hasEmptyEntry = (params.Contents ?? []).some((entry) =>
        typeof entry === 'string'
          ? entry.trim().length === 0
          : !Array.isArray(entry) || entry.length === 0
      );
      if (hasEmptyEntry) {
        return 'Contents contains an empty entry';
      }
    }
    if (!params?.ContextUser) {
      return 'ContextUser is required';
    }
    if (params.CancellationToken?.aborted) {
      return `The ${this.RequiredModelType} call was cancelled before it started`;
    }
    return undefined;
  }

  private createPromptParams(prompt: MJAIPromptEntityExtended, params: EmbeddingRunParams): AIPromptParams {
    const promptParams = new AIPromptParams();
    promptParams.prompt = prompt;
    promptParams.contextUser = params.ContextUser;
    promptParams.parentPromptRunId = params.ParentRunID;
    promptParams.provider = params.Provider ?? this._provider ?? undefined;
    promptParams.timeoutMS = params.TimeoutMS;
    promptParams.cancellationToken = params.CancellationToken;
    return promptParams;
  }

  /**
   * The prompt the call runs under: `params.PromptID` when given, else the active prompt named
   * `params.PromptName`, else the default Embedding prompt (see {@link findEmbeddingPrompt}), else an
   * unsaved stand-in (see {@link createStandInPrompt}).
   */
  private async resolvePrompt(params: EmbeddingRunParams): Promise<ResolvedEmbeddingPrompt | string> {
    if (params.PromptID) {
      const named = AIEngine.Instance.Prompts.find(p => UUIDsEqual(p.ID, params.PromptID));
      return named ? { Prompt: named, IsSaved: true } : `Prompt '${params.PromptID}' was not found`;
    }
    const named = params.PromptName
      ? AIEngine.Instance.Prompts.find(p => p.Status === 'Active' && p.Name === params.PromptName)
      : undefined;
    if (named) {
      return { Prompt: named, IsSaved: true };
    }
    const configured = this.findEmbeddingPrompt();
    if (configured) {
      return { Prompt: configured, IsSaved: true };
    }
    return { Prompt: await this.createStandInPrompt(params), IsSaved: false };
  }

  /**
   * The default prompt for an embedding call that names none: `Content Embedding` when it is
   * active, else the first active Embedding prompt by name. Ordered by name so the choice does not
   * depend on the order the engine loaded prompts in.
   */
  private findEmbeddingPrompt(): MJAIPromptEntityExtended | undefined {
    const requiredTypeId = this.tryRequiredModelTypeID();
    const candidates = AIEngine.Instance.Prompts
      .filter(p => p.Status === 'Active' && (
        p.Type?.toLowerCase() === 'embedding' ||
        (requiredTypeId !== undefined && UUIDsEqual(p.AIModelTypeID, requiredTypeId))
      ))
      .sort((a, b) => (a.Name ?? '').localeCompare(b.Name ?? ''));
    return candidates.find(p => p.Name === AIEmbeddingRunner.DefaultEmbeddingPromptName) ?? candidates[0];
  }

  /** The prompt an embedding call that names none runs under, when it exists. */
  public static readonly DefaultEmbeddingPromptName = 'Content Embedding';

  /** The Embeddings model type's ID, or undefined when the catalog doesn't have that type yet. */
  private tryRequiredModelTypeID(): string | undefined {
    try {
      return this.RequiredModelTypeID();
    } catch {
      return undefined;
    }
  }

  /**
   * An unsaved `MJ: AI Prompts` entity for installs with no active Embedding prompt. Candidate
   * building, failover and retries all read their settings from a prompt, so the call runs under
   * this one, which carries the entity's default settings. A pinned call (the usual case: vector
   * sync, dupe detection, vector search) still runs on the pinned model only. The stand-in is never
   * saved, and no run row is written for it.
   */
  private async createStandInPrompt(params: EmbeddingRunParams): Promise<MJAIPromptEntityExtended> {
    const provider = params.Provider ?? this._provider ?? Metadata.Provider;
    const prompt = await provider.GetEntityObject<MJAIPromptEntityExtended>('MJ: AI Prompts', params.ContextUser);
    prompt.Name = 'Embedding (no Embedding prompt configured)';
    prompt.FailoverStrategy = 'SameModelDifferentVendor';
    return prompt;
  }

  private buildCandidates(
    prompt: MJAIPromptEntityExtended,
    params: EmbeddingRunParams
  ): ModelVendorCandidate[] | string {
    try {
      const candidates = this.BuildModelVendorCandidates(
        prompt,
        params.ModelID,
        undefined,
        undefined,
        false
      );
      return candidates.length > 0
        ? candidates
        : `No Embeddings model candidates found for prompt '${prompt.Name}'`;
    } catch (err: unknown) {
      return err instanceof Error ? err.message : String(err);
    }
  }

  private selectCandidate(
    prompt: MJAIPromptEntityExtended,
    candidates: ModelVendorCandidate[],
    promptParams: AIPromptParams
  ): EmbeddingSelection | string {
    const { Candidate: selected, CredentialAvailability: credentialAvailability } = this.SelectCandidateWithPrivacy(
      candidates,
      prompt,
      promptParams,
      c => this.HasCredentialsAvailable(c.driverClass, prompt.ID, c.model.ID, c.vendorId, promptParams),
      true
    );
    if (!selected) {
      const summary = candidates
        .map(c => `[Model: ${c.model.Name}, Vendor: ${c.vendorName ?? 'default'}, Driver: ${c.driverClass}]`)
        .join(', ');
      return `No Embeddings model has credentials available for prompt '${prompt.Name}'. Candidates: ${summary}`;
    }
    return { Candidate: selected, CredentialAvailability: credentialAvailability };
  }

  /**
   * Resolves capability flags for a `BaseEmbeddings` driver class without instantiating it,
   * so probing never triggers `BaseModel` constructor side effects or active L0 privacy guards.
   * Supports both static `RequiresAPIKey = false` declarations and instance getter overrides
   * on `BaseEmbeddings` subclasses (e.g. `LocalEmbedding`, `OllamaEmbedding`).
   */
  protected override GetDriverCapabilities(driverClass: string): DriverCapabilities {
    const baseCaps = super.GetDriverCapabilities(driverClass);
    if (!baseCaps.RequiresAPIKey) {
      return baseCaps;
    }
    return {
      RequiresAPIKey: this.driverRequiresAPIKey(driverClass),
      RequiresExplicitVendorOptIn: baseCaps.RequiresExplicitVendorOptIn,
    };
  }

  /**
   * A candidate whose driver needs no API key ({@link BaseEmbeddings.RequiresAPIKey} is `false`,
   * e.g. `LocalEmbedding`) counts as credentialed with no key, binding or credential configured
   * when Environment credential scope is allowed. Handled via {@link GetDriverCapabilities}.
   */
  protected override HasCredentialsAvailable(
    driverClass: string,
    promptId: string | undefined,
    modelId: string | undefined,
    vendorId: string | undefined,
    params?: AIPromptParams
  ): boolean {
    return super.HasCredentialsAvailable(driverClass, promptId, modelId, vendorId, params);
  }

  private driverRequiresAPIKey(driverClass: string): boolean {
    let requires = AIEmbeddingRunner.keyRequirementByDriver.get(driverClass);
    if (requires === undefined) {
      requires = this.probeDriverRequiresAPIKey(driverClass);
      AIEmbeddingRunner.keyRequirementByDriver.set(driverClass, requires);
    }
    return requires;
  }

  /**
   * Inspects the registered `BaseEmbeddings` subclass for `RequiresAPIKey` without invoking its
   * constructor (checking static `RequiresAPIKey` first, then prototype getter/value descriptors).
   * An unregistered driver or one whose getter cannot be evaluated without construction is treated
   * as requiring an API key.
   */
  private probeDriverRequiresAPIKey(driverClass: string): boolean {
    const registration = MJGlobal.Instance.ClassFactory?.GetRegistration?.(BaseEmbeddings, driverClass);
    const subClass = registration?.SubClass as
      | ((abstract new (...args: never[]) => BaseEmbeddings) & { RequiresAPIKey?: boolean })
      | undefined;
    if (!subClass) {
      return true;
    }
    if (subClass.RequiresAPIKey === false) {
      return false;
    }
    let proto: object | null = subClass.prototype as object | null;
    while (proto && proto !== Object.prototype) {
      const descriptor = Object.getOwnPropertyDescriptor(proto, 'RequiresAPIKey');
      if (descriptor) {
        if (typeof descriptor.get === 'function') {
          try {
            return Boolean(descriptor.get.call(Object.create(subClass.prototype as object)));
          } catch {
            return true;
          }
        }
        if ('value' in descriptor) {
          return descriptor.value !== false;
        }
      }
      proto = Object.getPrototypeOf(proto) as object | null;
    }
    return true;
  }

  /** Creates the driver through the ClassFactory. Returns null when no subclass is registered for the key. */
  private createDriver(driverClass: string, apiKey: string): BaseEmbeddings | null {
    const driver = MJGlobal.Instance.ClassFactory.CreateInstance<BaseEmbeddings>(BaseEmbeddings, driverClass, apiKey);
    return driver && driver.constructor !== BaseEmbeddings ? driver : null;
  }

  private buildSelectionInfo(
    prompt: MJAIPromptEntityExtended,
    candidates: ModelVendorCandidate[],
    selection: EmbeddingSelection
  ): AIModelSelectionInfo {
    const info = new AIModelSelectionInfo();
    const selected = selection.Candidate;
    info.ModelSelected = selected.model;
    info.vendorSelected = selected.vendorId
      ? AIEngine.Instance.VendorsByID.get(NormalizeUUID(selected.vendorId))
      : undefined;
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

  private async createEmbeddingRunRecord(
    prompt: MJAIPromptEntityExtended,
    selected: ModelVendorCandidate,
    promptParams: AIPromptParams,
    params: EmbeddingRunParams,
    startTime: Date,
    selectionInfo: AIModelSelectionInfo
  ): Promise<MJAIPromptRunEntityExtended | null> {
    try {
      return await this.CreateRunRecord(
        prompt,
        selected.model,
        promptParams,
        startTime,
        selected.vendorId,
        selectionInfo,
        run => {
          if (params.ParentRunID) {
            run.ParentID = params.ParentRunID;
          }
          if (params.Description) {
            const payload = params.Contents && params.Contents.length > 0
              ? {
                  description: params.Description,
                  contentCount: params.Contents.length,
                }
              : {
                  description: params.Description,
                  textCount: params.Texts?.length ?? 0,
                  totalChars: (params.Texts ?? []).reduce((sum, t) => sum + t.length, 0),
                };
            run.Messages = JSON.stringify(payload);
          }
        }
      );
    } catch {
      return null;
    }
  }

  private async executeEmbeddingWithFailover(
    prompt: MJAIPromptEntityExtended,
    promptParams: AIPromptParams,
    candidates: ModelVendorCandidate[],
    selection: EmbeddingSelection,
    params: EmbeddingRunParams,
    promptRun: MJAIPromptRunEntityExtended | null
  ): Promise<FailoverExecutionResult> {
    let answeredBy = selection.Candidate;
    const attempt = async (candidate: ModelVendorCandidate): Promise<EmbeddingInternalResult> => {
      answeredBy = candidate;
      return this.executeOnCandidate(candidate, prompt, promptParams, params);
    };
    const failoverConfig = this.getFailoverConfiguration(prompt);
    const result = await this.ExecuteWithFailover<EmbeddingInternalResult>(
      prompt,
      promptParams,
      this.failoverCandidates(failoverConfig.strategy, candidates, selection.Candidate),
      failoverConfig,
      attempt,
      (lastError: Error | null) => this.allCandidatesFailedResult(lastError),
      promptRun ?? undefined,
      selection.CredentialAvailability
    );
    return { result, answeredBy };
  }

  /**
   * The candidates a call may fail over to, following the prompt's `FailoverStrategy`:
   * - `SameModelDifferentVendor`: only the selected model's vendors. Moving to another model would
   *   return vectors from a different vector space, often with a different dimension.
   * - `None`: only the selected candidate.
   * - `NextBestModel`, `PowerRank`: every candidate, unchanged.
   *
   * `BaseModelRunner.ExecuteWithFailover` walks the list it is given without applying the strategy.
   * The narrowing is done here, not in the base, because the chat runner relies on the base's
   * current behavior.
   */
  private failoverCandidates(
    strategy: FailoverConfiguration['strategy'],
    candidates: ModelVendorCandidate[],
    selected: ModelVendorCandidate
  ): ModelVendorCandidate[] {
    switch (strategy) {
      case 'SameModelDifferentVendor':
        return candidates.filter(c => UUIDsEqual(c.model.ID, selected.model.ID));
      case 'None':
        return [selected];
      default:
        return candidates;
    }
  }

  /**
   * The result returned when every candidate has failed, or when the caller cancelled and the
   * failover loop stopped, which the run row records as cancelled.
   */
  private allCandidatesFailedResult(lastError: Error | null): EmbeddingInternalResult {
    if (lastError && this.IsCallerCancellation(ErrorAnalyzer.AnalyzeError(lastError))) {
      return this.cancelledCall();
    }
    const errRes = new EmbeddingInternalResult(false);
    errRes.errorMessage = lastError?.message ?? 'All embedding candidates failed';
    errRes.errorInfo = lastError && this.isUnsupportedMediaContentError(lastError)
      ? { errorType: 'VendorValidationError', severity: 'Fatal', canFailover: false }
      : { errorType: 'ModelError', severity: 'Retriable', canFailover: false };
    errRes.exception = lastError ?? undefined;
    return errRes;
  }

  /**
   * Makes the call on one candidate: resolves its credential, builds its driver, and calls it. A
   * caller that cancelled while an earlier candidate ran gets no further calls.
   */
  private async executeOnCandidate(
    candidate: ModelVendorCandidate,
    prompt: MJAIPromptEntityExtended,
    promptParams: AIPromptParams,
    params: EmbeddingRunParams
  ): Promise<EmbeddingInternalResult> {
    const startTime = new Date();
    if (promptParams.cancellationToken?.aborted) {
      return this.cancelledCall(startTime);
    }
    let apiKey = '';
    let requirementIds: ReadonlyArray<string> | undefined;
    try {
      const verified = await this.ResolveAndVerifyDriverCredential(candidate, prompt, promptParams, true);
      apiKey = verified.apiKey;
      requirementIds = verified.requirementIds;
    } catch (err: unknown) {
      if (err instanceof AIPrivacyViolationError) {
        throw err;
      }
      const error = err instanceof Error ? err : new Error(String(err));
      const res = new EmbeddingInternalResult(false, startTime, new Date());
      res.errorMessage = error.message;
      res.errorInfo = { errorType: 'Authentication', severity: 'Retriable', canFailover: true };
      res.exception = error;
      return res;
    }

    const embeddingInstance = RunWithAuthorizedPrivacyDriver(requirementIds, () => this.createDriver(candidate.driverClass, apiKey));
    if (!embeddingInstance) {
      const res = new EmbeddingInternalResult(false, startTime, new Date());
      res.errorMessage = `Failed to create BaseEmbeddings driver for '${candidate.driverClass}'`;
      res.errorInfo = { errorType: 'ModelError', severity: 'Retriable', canFailover: true };
      return res;
    }
    return this.callDriver(embeddingInstance, candidate, prompt, promptParams, params, startTime);
  }

  /**
   * Calls the driver within the call's bound: the caller's timeout and cancellation token, composed
   * as for a chat call. The driver is handed the bound's signal, so an abort tears its request down.
   * A timeout fails with the bound's `AIPromptTimeoutError`, which reads as a network error and so
   * fails over; a cancelled call is never failed over.
   */
  private async callDriver(
    driver: BaseEmbeddings,
    candidate: ModelVendorCandidate,
    prompt: MJAIPromptEntityExtended,
    promptParams: AIPromptParams,
    params: EmbeddingRunParams,
    startTime: Date
  ): Promise<EmbeddingInternalResult> {
    const bound = this.createExecutionBound(prompt, promptParams, promptParams.cancellationToken);
    try {
      if (params.Contents && params.Contents.length > 0) {
        return await this.callDriverForContents(driver, candidate, prompt, params, bound, startTime);
      }
      const texts = params.Texts ?? [];
      const prepared = AIEngine.Instance.PrepareEmbeddingInput(candidate.model, texts, params.InputType, candidate.vendorId);
      const embedResult = await this.RaceWithinBound(
        driver.EmbedTexts({
          texts: prepared.texts,
          model: candidate.apiName,
          dimensions: params.Dimensions,
          inputType: params.InputType,
          maxInputTokens: prepared.maxInputTokens,
          CancellationToken: bound.Signal,
        }),
        bound,
        prompt
      );
      return this.callResultFrom(embedResult, candidate, startTime);
    } catch (err: unknown) {
      if (bound.Signal?.aborted && !bound.TimedOut()) {
        return this.cancelledCall(startTime);
      }
      const error = err instanceof Error ? err : new Error(String(err));
      const res = new EmbeddingInternalResult(false, startTime, new Date());
      res.errorMessage = error.message;
      res.errorInfo = this.isUnsupportedMediaContentError(error)
        ? { errorType: 'VendorValidationError', severity: 'Fatal', canFailover: true }
        : ErrorAnalyzer.analyzeError(error);
      res.exception = error;
      return res;
    } finally {
      bound.Dispose();
    }
  }

  /**
   * Whether the driver rejected a media block whose MIME type it cannot embed (thrown by
   * `BaseEmbeddings.ValidateContentSupported`). Classified as `VendorValidationError` / `Fatal` so
   * callers pinned to a text-only model settle cleanly instead of retrying forever.
   */
  private isUnsupportedMediaContentError(error: Error): boolean {
    return /cannot embed content of type/i.test(error.message);
  }

  /**
   * Embeds multimodal `params.Contents` through `driver.EmbedContent` with bounded concurrency,
   * preserving input order, aborting sibling in-flight calls on first failure before failover, and
   * returning a retriable `ModelError` result if any entry returns an empty vector.
   */
  private async callDriverForContents(
    driver: BaseEmbeddings,
    candidate: ModelVendorCandidate,
    prompt: MJAIPromptEntityExtended,
    params: EmbeddingRunParams,
    bound: ReturnType<AIEmbeddingRunner['createExecutionBound']>,
    startTime: Date
  ): Promise<EmbeddingInternalResult> {
    const contents = params.Contents ?? [];
    const vectors: number[][] = new Array(contents.length);
    let totalPromptTokens = 0;
    let totalCompletionTokens = 0;
    let totalCacheReadTokens = 0;
    let totalCacheWriteTokens = 0;
    let totalQueueTime = 0;
    let totalPromptTime = 0;
    let totalCompletionTime = 0;
    let totalCost = 0;
    let costCurrency: string | undefined;
    let nextIndex = 0;
    let failed = false;
    let emptyVectorReturned = false;
    let firstError: unknown = undefined;

    // Per-attempt AbortController chained to `bound.Signal`: when any worker fails or returns an
    // empty vector, aborting this controller cancels sibling in-flight driver requests immediately
    // so they don't keep running alongside a failover candidate.
    const attemptController = new AbortController();
    const relayBoundAbort = (): void => {
      attemptController.abort(bound.Signal?.reason);
    };
    if (bound.Signal) {
      if (bound.Signal.aborted) {
        attemptController.abort(bound.Signal.reason);
      } else {
        bound.Signal.addEventListener('abort', relayBoundAbort, { once: true });
      }
    }

    const buildAttemptAbortError = (): Error => {
      if (bound.Signal?.aborted) {
        return bound.TimedOut()
          ? (bound.Signal.reason instanceof AIPromptTimeoutError
              ? bound.Signal.reason
              : new AIPromptTimeoutError(prompt.Name, bound.TimeoutMS ?? 0))
          : this.BuildCancellationError(`The ${this.RequiredModelType} call was cancelled`);
      }
      return new Error('Embedding attempt aborted');
    };

    const raceWithAttemptAbort = <T>(callPromise: Promise<T>): Promise<T> => {
      if (attemptController.signal.aborted) {
        // Swallow any rejection on the inner promise (e.g. RaceWithinBound rejecting after a
        // synchronous abort inside driver.EmbedContent) so it never becomes an unhandled rejection.
        callPromise.catch(() => undefined);
        return Promise.reject(buildAttemptAbortError());
      }
      return new Promise<T>((resolve, reject) => {
        const onAbort = (): void => {
          reject(buildAttemptAbortError());
        };
        attemptController.signal.addEventListener('abort', onAbort, { once: true });
        callPromise.then(
          (value) => {
            attemptController.signal.removeEventListener('abort', onAbort);
            resolve(value);
          },
          (error: unknown) => {
            attemptController.signal.removeEventListener('abort', onAbort);
            reject(error);
          }
        );
      });
    };

    const worker = async (): Promise<void> => {
      for (let idx = nextIndex++; !failed && idx < contents.length; idx = nextIndex++) {
        if (bound.Signal?.aborted) {
          failed = true;
          const boundErr = buildAttemptAbortError();
          if (firstError === undefined) {
            firstError = boundErr;
          }
          attemptController.abort(boundErr);
          return;
        }
        try {
          const preparedContent = this.prepareMultimodalContent(
            contents[idx],
            candidate,
            params.InputType
          );
          const result = await raceWithAttemptAbort(
            this.RaceWithinBound(
              driver.EmbedContent({
                content: preparedContent,
                model: candidate.apiName,
                dimensions: params.Dimensions,
                inputType: params.InputType,
                CancellationToken: attemptController.signal,
              }),
              bound,
              prompt
            )
          );
          if (failed) {
            return;
          }
          if (!result || !result.vector || result.vector.length === 0) {
            failed = true;
            emptyVectorReturned = true;
            attemptController.abort();
            return;
          }
          vectors[idx] = result.vector;
          if (result.ModelUsage) {
            totalPromptTokens += result.ModelUsage.promptTokens ?? 0;
            totalCompletionTokens += result.ModelUsage.completionTokens ?? 0;
            totalCacheReadTokens += result.ModelUsage.cacheReadTokens ?? 0;
            totalCacheWriteTokens += result.ModelUsage.cacheWriteTokens ?? 0;
            totalQueueTime += result.ModelUsage.queueTime ?? 0;
            totalPromptTime += result.ModelUsage.promptTime ?? 0;
            totalCompletionTime += result.ModelUsage.completionTime ?? 0;
            totalCost += result.ModelUsage.cost ?? 0;
            if (!costCurrency && result.ModelUsage.costCurrency) {
              costCurrency = result.ModelUsage.costCurrency;
            }
          }
        } catch (err: unknown) {
          if (!failed) {
            failed = true;
            firstError = err;
            attemptController.abort();
          }
          return;
        }
      }
    };

    try {
      const concurrency = Math.min(4, contents.length);
      await Promise.all(Array.from({ length: concurrency }, () => worker()));
    } finally {
      bound.Signal?.removeEventListener('abort', relayBoundAbort);
    }

    if (firstError !== undefined) {
      throw firstError;
    }
    if (emptyVectorReturned) {
      return this.callResultFrom(undefined, candidate, startTime);
    }

    const usage = new ModelUsage(totalPromptTokens, totalCompletionTokens);
    usage.cacheReadTokens = totalCacheReadTokens;
    usage.cacheWriteTokens = totalCacheWriteTokens;
    usage.queueTime = totalQueueTime;
    usage.promptTime = totalPromptTime;
    usage.completionTime = totalCompletionTime;
    usage.cost = totalCost;
    if (costCurrency) {
      usage.costCurrency = costCurrency;
    }
    const aggregated: EmbedTextsResult = {
      object: 'list',
      model: candidate.apiName,
      ModelUsage: usage,
      vectors,
    };
    return this.callResultFrom(aggregated, candidate, startTime);
  }

  /** Applies the model's catalog embedding prefix (when configured) to string or leading text blocks. */
  private prepareMultimodalContent(
    content: ChatMessageContent,
    candidate: ModelVendorCandidate,
    inputType: EmbeddingRunParams['InputType']
  ): ChatMessageContent {
    if (typeof content === 'string') {
      return AIEngine.Instance.PrepareEmbeddingInput(candidate.model, [content], inputType, candidate.vendorId).texts[0] ?? content;
    }
    const firstTextIndex = content.findIndex(b => b.type === 'text' && b.content.trim().length > 0);
    if (firstTextIndex < 0) {
      return content;
    }
    const original = content[firstTextIndex].content;
    const prefixed = AIEngine.Instance.PrepareEmbeddingInput(candidate.model, [original], inputType, candidate.vendorId).texts[0] ?? original;
    if (prefixed === original) {
      return content;
    }
    return content.map((block, i) => (i === firstTextIndex ? { ...block, content: prefixed } : block));
  }

  /** Wraps the driver's result for the failover loop; an empty result fails over as a model error. */
  private callResultFrom(
    embedResult: EmbedTextsResult | undefined,
    candidate: ModelVendorCandidate,
    startTime: Date
  ): EmbeddingInternalResult {
    if (!embedResult || !embedResult.vectors || embedResult.vectors.length === 0) {
      const res = new EmbeddingInternalResult(false, startTime, new Date());
      res.errorMessage = `No vectors returned from embedding model '${candidate.model.Name}'`;
      res.errorInfo = { errorType: 'ModelError', severity: 'Retriable', canFailover: true };
      return res;
    }
    const res = new EmbeddingInternalResult(true, startTime, new Date());
    res.EmbedResult = embedResult;
    res.Vectors = embedResult.vectors;
    res.TokensUsed = embedResult.ModelUsage?.totalTokens ?? 0;
    res.Cost = embedResult.ModelUsage?.cost ?? 0;
    return res;
  }

  /**
   * A call the caller cancelled. It is not eligible for failover, so the failover loop returns it as
   * it is, and the run row records it as cancelled.
   */
  private cancelledCall(startTime?: Date): EmbeddingInternalResult {
    const message = `The ${this.RequiredModelType} call was cancelled`;
    const cancelled = new EmbeddingInternalResult(false, startTime, new Date());
    cancelled.errorMessage = message;
    cancelled.errorInfo = this.BuildCancellationError(message).errorInfo;
    cancelled.Cancelled = true;
    return cancelled;
  }

  private async finalizeSuccessRun(
    promptRun: MJAIPromptRunEntityExtended,
    execResult: EmbeddingInternalResult,
    endTime: Date,
    executionTimeMS: number
  ): Promise<void> {
    await this.FinalizeRunRecord(promptRun, true, endTime, executionTimeMS, run => {
      if (execResult.EmbedResult?.ModelUsage) {
        const u = execResult.EmbedResult.ModelUsage;
        run.TokensPrompt = u.promptTokens ?? 0;
        run.TokensCompletion = u.completionTokens ?? 0;
        run.TokensUsed = u.totalTokens ?? 0;
        run.TokensCacheRead = u.cacheReadTokens ?? 0;
        run.TokensCacheWrite = u.cacheWriteTokens ?? 0;
        run.Cost = u.cost ?? 0;
        run.CostCurrency = u.costCurrency ?? 'USD';
        run.QueueTime = u.queueTime ?? 0;
        run.PromptTime = u.promptTime ?? 0;
        run.CompletionTime = u.completionTime ?? 0;
      }
      run.Result = JSON.stringify({
        vectorCount: execResult.Vectors?.length ?? 0,
        dimensions: execResult.Vectors?.[0]?.length ?? 0,
      });
    });
  }

  /** Finalizes the run row as failed, or, for a call the caller cancelled, as cancelled. */
  private async finalizeFailedRun(
    promptRun: MJAIPromptRunEntityExtended,
    errorMessage: string,
    endTime: Date,
    executionTimeMS: number,
    cancelled = false
  ): Promise<void> {
    await this.FinalizeRunRecord(promptRun, false, endTime, executionTimeMS, run => {
      run.ErrorMessage = errorMessage;
      if (cancelled) {
        run.Status = 'Cancelled';
        run.Cancelled = true;
        run.CancellationReason = 'user_requested';
      }
    });
  }

  private successResult(
    execResult: EmbeddingInternalResult,
    answeredBy: ModelVendorCandidate,
    promptRun: MJAIPromptRunEntityExtended | null,
    executionTimeMs: number
  ): EmbeddingRunResult {
    const modelInfo = this.buildModelInfo(answeredBy);
    return {
      Success: true,
      Vectors: execResult.Vectors ?? [],
      PromptRunID: promptRun?.ID ?? null,
      TokensUsed: execResult.TokensUsed ?? 0,
      Cost: execResult.Cost ?? 0,
      ErrorMessage: null,
      ExecutionTimeMs: executionTimeMs,
      ModelID: answeredBy?.model.ID,
      ModelName: answeredBy?.model.Name,
      ModelInfo: modelInfo,
    };
  }

  private failedResult(
    errorMessage: string,
    startTime: Date,
    promptRun?: MJAIPromptRunEntityExtended | null,
    candidate?: ModelVendorCandidate,
    errorInfo?: AIErrorInfo
  ): EmbeddingRunResult {
    const executionTimeMs = new Date().getTime() - startTime.getTime();
    const modelInfo = this.buildModelInfo(candidate);
    return {
      Success: false,
      Vectors: [],
      PromptRunID: promptRun?.ID ?? null,
      TokensUsed: 0,
      Cost: 0,
      ErrorMessage: errorMessage,
      ...(errorInfo ? { ErrorInfo: errorInfo } : {}),
      ExecutionTimeMs: executionTimeMs,
      ModelID: candidate?.model.ID,
      ModelName: candidate?.model.Name,
      ModelInfo: modelInfo,
    };
  }

  private buildModelInfo(candidate?: ModelVendorCandidate): ModelInfo | undefined {
    if (!candidate) {
      return undefined;
    }
    return {
      modelId: candidate.model.ID,
      modelName: candidate.model.Name,
      vendorId: candidate.vendorId,
      vendorName: candidate.vendorName,
      powerRank: candidate.model.PowerRank,
      modelType: this.RequiredModelType,
    };
  }
}
