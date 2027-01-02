import { ChildPromptsDepthFirst, ClassifyLLMTrustTier, ConfiguredPIIPolicy, PIIEgressError, PIIEgressInterceptor } from './PIIEgressInterceptor.js';
import { GetPIIAudit } from './PIIPromptMessages.js';
import { randomUUID } from 'node:crypto';
import { BaseLLM, ChatParams, ChatResult, ChatMessageRole, ChatMessage, ChatMessageContentBlock, ErrorAnalyzer, AIErrorInfo, ResolveFileInputStrategy, AIPromptConfiguration, EncodeToolTurnsAsText, AIModelConfiguration, CredentialScopeAllows, ResolveEffectiveModelConfiguration, CHAT_FINISH_REASON_MALFORMED_TOOL_CALL, CHAT_FINISH_REASON_UNEXPECTED_TOOL_CALL, MayContainJSONPayload, RunWithAuthorizedPrivacyDriver, type AICredentialScope } from '@memberjunction/ai';
import {
  BaseModelRunner,
  type ExecutionBound,
  type ModelVendorCandidate,
  type FailoverConfiguration,
  type FailoverAttempt,
} from './BaseModelRunner';
import { GetToolCallingDecision, GetToolCallingMode, NativeToolCallingDecision, RecordToolCallingDecision, RecordToolCallingMode, RecoveredToolCallingDecision, ResolveNativeToolCalling, ResolveToolChoiceForRequest } from './nativeToolCallingGate';
import { AIModelRunner } from './AIModelRunner';
import { RecordSentPrefixFingerprint, ReplayedReasoningPrefixFingerprint, WithoutReplayedReasoning } from './replayedReasoningPrefix';
import { ValidationAttempt, AIPromptRunResult, AIModelSelectionInfo, PickPromptExecutionScope, type StrippedMediaAttachment } from '@memberjunction/ai-core-plus';
import { LogError, LogStatus, IsVerboseLoggingEnabled, Metadata, UserInfo, TelemetryManager, type IMetadataProvider } from '@memberjunction/core';
import { CleanJSON, RepairJSONEscaping, MJGlobal, JSONValidator, ValidationResult, ValidationErrorInfo, ValidationErrorType, UUIDsEqual, NormalizeUUID } from '@memberjunction/global';
import { MJAIConfigurationEntity, MJAIVendorEntity, MJTemplateEntityExtended, type MJTemplateContentEntity } from '@memberjunction/core-entities';
import { MJAIModelEntityExtended, MJAIPromptEntityExtended, MJAIPromptRunEntityExtended } from "@memberjunction/ai-core-plus";
import { TemplateEngineServer, type ReferencedVariablesResult } from '@memberjunction/templates';
import { TemplateEngineBase, TemplateRenderResult, type TemplateRenderOptions } from '@memberjunction/templates-base-types';
import { ExecutionPlanner } from './ExecutionPlanner';
import { AIPromptTimeoutError } from './AIPromptTimeoutError';
import { BuildNoModelFoundMessage, NOT_EVALUATED_REASON } from './no-model-found-message';
import { ContainsPlaceholderPhrase, ParseManifestEntryMime, TrimSpacesAndTabs } from './linearTextScan';
import { ResultSelectionConfig, type ExecutionTask, type IParallelExecutionCoordinator } from './ParallelExecution';
import { AIEngine, AIPrivacyViolationError, CreateRegisteredLLMInstance, type CandidatePrivacyEvaluation } from '@memberjunction/aiengine';
import { AIEngineBase } from '@memberjunction/ai-engine-base';
import { SystemPlaceholderManager } from '@memberjunction/ai-core-plus';
import {
    TemplateMessageRole,
    ChildPromptParam,
    AIPromptParams,
    ResolvePromptRunUserID,
    type StoredParallelExecutionInfo,
    type TemplateDataCaptureMode,
    AI_EXPERIMENT_UNSUPPORTED_OVERRIDE_ERROR_CODE,
    AIExperimentContextManager,
    AIExperimentInterceptorRegistry,
    DetermineExperimentOriginExclusion,
    GetUnsupportedExperimentOverrides,
    SanitizeExperimentErrorCode,
    type AIExperimentContext,
    type AIExperimentExecutionOutcome,
    type AIExperimentExposureResult,
    type AIExperimentOriginExclusionReason,
    type AIExperimentRoutingDecision,
    type IAIExperimentInterceptor,
} from '@memberjunction/ai-core-plus';
import {
  BuildCaptureFailedPromptRunMessages,
  BuildStoredPromptRunMessages,
  ReadServerTemplateDataCaptureDefault,
  ResolveTemplateDataCaptureMode,
} from './PromptRunDataCapture';
// json5 is a CJS module: under this package's ESM output its import namespace has no
// `parse` — only the default export does. `import * as JSON5` made JSON5.parse
// undefined at runtime ("JSON5.parse is not a function"), silently disabling the
// local JSON-repair tier and forcing every malformed payload onto the AI-repair path.
import JSON5 from 'json5';
import { ExtractLeadingJSONValue } from './jsonRecovery';
import {
  ApplySecondaryTemplateParamDefaults,
  BuildSecondaryTemplatePolicyEntity,
  EnsureSecondaryTemplateNunjucksReady,
  IsSecondaryProviderRelativeToEngine,
  LoadAndExpandSecondaryProviderTemplate,
  type ExpandedSecondaryProviderTemplate,
} from './SecondaryProviderTemplateHelper';

const BASE64_BYTES_PER_GROUP = 3; // 3 raw bytes decoded from every 4 base64 characters
const BASE64_CHARS_PER_GROUP = 4; // 4 base64 characters encode every 3 raw bytes
const OMITTED_MEDIA_PREFIX = '[omitted media payload:';
const MIN_RAW_BASE64_CHARS = 4; // Shortest valid standard base64 group is 4 characters (1-3 raw bytes)

const EXPLICIT_PROVIDER_URI_SCHEMES: readonly string[] = [
  'http://',
  'https://',
  'gs://',
  's3://',
  'file://',
  'gemini://',
  'openai://',
];

/**
 * True when `value` is an explicit remote/provider URI (`http://`, `https://`, `gs://`, `s3://`,
 * `file://`, `gemini://`, `openai://`) or provider file handle (`files/`, `file-`, `file_`).
 * Never treats a bare leading `/` as a file reference because raw JPEG base64 starts with `/9j/` (Finding 167).
 */
function isProviderFileReference(value: string): boolean {
  const lower = value.toLowerCase();
  if (EXPLICIT_PROVIDER_URI_SCHEMES.some((scheme) => lower.startsWith(scheme))) {
    return true;
  }
  return (
    lower.startsWith('files/') ||
    lower.startsWith('file-') ||
    lower.startsWith('file_')
  );
}

/** Linear-time check for raw standard base64 content (no regex backtracking). */
function isRawBase64Payload(value: string): boolean {
  let nonWhitespaceChars = 0;
  let seenPadding = false;
  let paddingCount = 0;
  for (let i = 0; i < value.length; i++) {
    const code = value.charCodeAt(i);
    if (code === 32 || code === 10 || code === 13 || code === 9) {
      continue;
    }
    if (code === 61) { // '='
      seenPadding = true;
      paddingCount++;
      if (paddingCount > 2) {
        return false;
      }
      nonWhitespaceChars++;
      continue;
    }
    if (seenPadding) {
      return false;
    }
    const isBase64Char =
      (code >= 65 && code <= 90) || // A-Z
      (code >= 97 && code <= 122) || // a-z
      (code >= 48 && code <= 57) || // 0-9
      code === 43 || // '+'
      code === 47; // '/'
    if (!isBase64Char) {
      return false;
    }
    nonWhitespaceChars++;
  }
  return nonWhitespaceChars >= MIN_RAW_BASE64_CHARS && nonWhitespaceChars % BASE64_CHARS_PER_GROUP === 0;
}

/** Estimates decoded byte length from a base64 payload without decoding it into memory. */
function estimateBase64PayloadBytes(base64Body: string): number {
  let nonWhitespaceChars = 0;
  let trailingPadding = 0;
  for (let i = 0; i < base64Body.length; i++) {
    const code = base64Body.charCodeAt(i);
    if (code === 32 || code === 10 || code === 13 || code === 9) {
      continue;
    }
    nonWhitespaceChars++;
    if (code === 61) {
      trailingPadding++;
    } else {
      trailingPadding = 0;
    }
  }
  const pad = Math.min(2, trailingPadding);
  return Math.max(0, Math.floor((nonWhitespaceChars * BASE64_BYTES_PER_GROUP) / BASE64_CHARS_PER_GROUP) - pad);
}

/**
 * Snapshot of an LLM driver's native file/media capabilities resolved via `BaseLLM.GetFileCapabilities()`.
 */
export interface DriverFileCapabilitiesSnapshot {
  readonly DriverResolved: boolean;
  readonly SupportsFiles: boolean;
  readonly SupportedMimeTypes: readonly string[];
  readonly MaxFileSize: number;
  readonly MaxFilesPerRequest: number;
  readonly HasFileAPI: boolean;
}

/**
 * Best-guess MIME family for a ChatMessage content block type when the block
 * doesn't carry its own mimeType. Used by stripUnsupportedMediaBlocks to
 * compare against the driver's GetFileCapabilities() list.
 */
function mimeFromBlockType(type: string): string {
    switch (type) {
        case 'image_url': return 'image/*';
        case 'audio_url': return 'audio/*';
        case 'video_url': return 'video/*';
        case 'file_url': return 'application/octet-stream';
        default: return 'application/octet-stream';
    }
}

// Both were exported from this module before they moved to BaseModelRunner; keep that import path working.
export type { ExecutionBound, FailoverConfiguration } from './BaseModelRunner';

/**
 * Advanced AI Prompt execution engine with comprehensive template support, hierarchical template composition,
 * sophisticated model selection, parallelization, output validation, and execution tracking.
 *
 * ## Core Features
 * - **Template-based prompt generation** using MJ Templates system
 * - **Hierarchical template composition** with depth-first rendering and parallel template processing
 * - **Advanced model selection** strategies (Default, Specific, ByPower)
 * - **Parallel execution** with multiple models and execution groups
 * - **Structured output validation** and type conversion with retry logic
 * - **Comprehensive execution tracking** with agent run linking
 * - **Configuration-driven behavior** with caching and performance optimization
 * - **Real-time progress updates** and streaming response support
 * 
 * ## Hierarchical Template Composition
 * When `childPrompts` array is provided in {@link AIPromptParams}:
 * 1. Renders child prompt templates in depth-first manner (children before parents)
 * 2. At each level, renders sibling templates in parallel for optimal performance
 * 3. Recursively handles grandchild templates (unlimited nesting depth)
 * 4. Substitutes rendered child templates into corresponding placeholders in parent template
 * 5. Executes the final composed prompt as a single operation
 * 
 * This enables complex prompt composition patterns where templates can be built from reusable
 * sub-templates, creating sophisticated prompts through hierarchical template inheritance.
 * 
 * ## Agent Integration
 * - Supports agent decision-making workflows with structured JSON responses
 * - Enables hierarchical template patterns in AI agents
 * 
 * @example Basic Usage
 * ```typescript
 * const runner = new AIPromptRunner();
 * const params = new AIPromptParams();
 * params.prompt = aiPrompt;
 * params.data = { key: 'value' };
 * const result = await runner.ExecutePrompt(params);
 * ```
 * 
 * @example Hierarchical Template Composition
 * ```typescript
 * const params = new AIPromptParams();
 * params.prompt = parentPrompt;
 * params.childPrompts = [
 *   new ChildPromptParam(analysisPrompt, 'analysis'),
 *   new ChildPromptParam(summaryPrompt, 'summary'),
 *   new ChildPromptParam(complexChild, 'complex') // This can have its own child templates
 * ];
 * params.data = { userInput: 'complex data to process' };
 * const result = await runner.ExecutePrompt(params);
 * // Child templates render first, then parent template uses {{ analysis }}, {{ summary }}, {{ complex }}
 * // Final composed prompt is executed once
 * ```
 */
/**
 * Bundles the full output of selectModel so it can be threaded through
 * ExecutePrompt → executeSinglePrompt / executePromptInParallel without
 * discarding vendor-resolution data that would need to be re-derived.
 */
export interface ModelSelectionResult {
  model: MJAIModelEntityExtended | null;
  vendorDriverClass?: string;
  vendorApiName?: string;
  vendorSupportsEffortLevel?: boolean;
  modelEffortLevel?: number;
  /** The selected candidate's AIPromptModel `PromptConfiguration`, for the native tool-calling gate. */
  promptModelConfiguration?: AIPromptConfiguration | null;
  selectionInfo?: AIModelSelectionInfo;
  allCandidates: ModelVendorCandidate[];
  /**
   * Per-candidate credential-availability already computed by
   * {@link AIPromptRunner.selectModelWithAPIKeyTracked} during selection, keyed by
   * `driverClass:modelID:vendorId` (the same key {@link AIPromptRunner.executeModelWithFailover}
   * uses for its own cache). Lets failover REUSE selection's credential probes instead of
   * recomputing `HasCredentialsAvailable` for the prefix it already walked.
   *
   * Because selection short-circuits once the highest-priority credentialed candidate is found
   * (see the DECISION note in {@link AIPromptRunner.selectModelWithAPIKeyTracked}), this map
   * only contains the candidates UP TO AND INCLUDING the selected one. The not-evaluated tail is
   * intentionally absent so failover still probes it lazily — only if it ever has to walk down
   * there during an actual failover.
   */
  credentialAvailability?: Map<string, boolean>;
}

/**
 * Resolved scalar inference parameters (prompt defaults with per-request overrides applied).
 * Produced once by {@link AIPromptRunner.resolveScalarInferenceParams} and applied to BOTH the
 * outgoing {@link ChatParams} and the persisted AIPromptRun record so the two never drift.
 * Stop sequences and assistant prefill are handled separately because their shapes differ
 * between the two targets (comma-delimited/array vs. raw string).
 */
interface ResolvedScalarInferenceParams {
  temperature?: number;
  topP?: number;
  topK?: number;
  minP?: number;
  frequencyPenalty?: number;
  presencePenalty?: number;
  seed?: number;
  includeLogProbs?: boolean;
  topLogProbs?: number;
}

/** A restricted runner declined a template before the engine could evaluate it. */
export class AIPromptTemplateBlockedError extends Error {}

export class AIPromptRunner extends BaseModelRunner {
  /** The render options a prompt asks for: the prompt caller as the render user, and a raw render when `templateAutoescape` is false. */
  public static RenderOptions(params: AIPromptParams): TemplateRenderOptions {
    return params.templateAutoescape === false
      ? { autoescape: false, ContextUser: params.contextUser }
      : { ContextUser: params.contextUser };
  }

  /**
   * The model type this runner requires. Returns 'LLM' for AIPromptRunner.
   */
  public override get RequiredModelType(): string {
    return 'LLM';
  }

  /** Keeps this runner's uncategorized errors logged under `AIPromptRunner`, as before the base class existed. */
  protected override get DefaultLogCategory(): string {
    return 'AIPromptRunner';
  }

  private _templateEngine: TemplateEngineServer;
  /**
   * Per request: renders its template again with other template data (see `rerenderForNativeDecision`).
   * Shared across runner instances, because the parallel coordinator runs each task on its own
   * runner with a copy of the params (see {@link ShareNativeRerender}).
   */
  private static readonly _nativeRerenderers = new WeakMap<AIPromptParams, (data: Record<string, unknown>) => Promise<string>>();
  /** Tracks prompt runs whose input messages and output results must be redacted in `MJ: AI Prompt Runs` (Finding 772). */
  // Blind samples never get an audit payload. PII-protected runs may receive only a scrubbed snapshot.
  private static readonly piiRunLogs = new WeakSet<MJAIPromptRunEntityExtended>();
  private static readonly _redactedRunLogs = new WeakSet<MJAIPromptRunEntityExtended>();
  protected static readonly REDACTED_BLIND_LOG_MARKER = '[redacted: blind calibration sample]';

  protected override isPromptRunRedacted(promptRun: MJAIPromptRunEntityExtended): boolean {
    return AIPromptRunner._redactedRunLogs.has(promptRun);
  }
  /** Per result: the prompt run's `Messages`, when the attempt sent a prompt rendered again for its own path. */
  private static readonly _rerenderedMessages = new WeakMap<ChatResult, string>();
  /** Per result: media attachments stripped because the executed driver did not support their MIME type. */
  private static readonly _strippedMediaAttachments = new WeakMap<ChatResult, ReadonlyArray<StrippedMediaAttachment>>();
  private _executionPlanner: ExecutionPlanner;
  private _parallelCoordinator?: IParallelExecutionCoordinator;
  private _jsonValidator: JSONValidator;
  private _modelRunner: AIModelRunner;

  /**
   * Process-wide cache of parsed `OutputExample` JSON, keyed by the raw example string.
   * A prompt's OutputExample is a static string reused across every run and every validation
   * retry, so re-parsing it each time is pure waste. Keyed by content (not prompt ID) so two
   * prompts sharing an identical example share one parsed entry and an edited example never
   * serves a stale parse. Stores `{ parsed }` on success or `{ error }` on failure so we cache
   * the failure too rather than re-throwing-and-reparsing bad JSON every attempt.
   */
  private static readonly _outputExampleCache = new Map<string, { parsed?: unknown; error?: string }>();

  /**
   * Marker used in `AIModelSelectionInfo.modelsConsidered[].unavailableReason` for candidates
   * that were intentionally NOT credential-checked because a higher-priority candidate had
   * already been selected. See the DECISION note in {@link selectModelWithAPIKeyTracked}.
   */
  private static readonly NOT_EVALUATED_REASON = NOT_EVALUATED_REASON;

  /** Server default capture mode, read from mj.config once per process. */
  private static serverTemplateDataCaptureDefault: TemplateDataCaptureMode | undefined;

  constructor() {
    super();
    this._metadata =
      (this._provider as unknown as Metadata) ??
      (typeof Metadata === 'function' ? new Metadata() : ({} as Metadata)); // global-provider-ok: the same no-provider fallback as `provider ?? new Metadata()`; the typeof guard keeps core mocks without Metadata working
    this._templateEngine = TemplateEngineServer.Instance;
    this._executionPlanner = new ExecutionPlanner();
    this._jsonValidator = new JSONValidator();
    this._modelRunner = new AIModelRunner();
  }

  /** ClassFactory key the parallel coordinator self-registers under (see {@link ParallelCoordinator}). */
  private static readonly PARALLEL_COORDINATOR_KEY = 'ParallelExecutionCoordinator';

  /**
   * Lazily resolves the parallel execution coordinator.
   *
   * The coordinator is a SUBCLASS of AIPromptRunner — it inherits {@link executeModel} and the rest
   * of the battle-tested execution path so there is a single source of truth for credential / driver
   * / ChatParams / streaming resolution. That subclass relationship means the base cannot statically
   * `new` it without a hard circular import, so we resolve it through the ClassFactory instead (the
   * coordinator self-registers via `@RegisterClass(AIPromptRunner, PARALLEL_COORDINATOR_KEY)`).
   * Created once per runner and reused; the runner's Provider override is propagated. Throws a clear
   * error if the coordinator class was never loaded/registered — otherwise ClassFactory would silently
   * fall back to a plain AIPromptRunner that lacks the parallel methods.
   */
  protected get ParallelCoordinator(): IParallelExecutionCoordinator {
    if (!this._parallelCoordinator) {
      const instance = MJGlobal.Instance.ClassFactory.CreateInstance<IParallelExecutionCoordinator>(
        AIPromptRunner,
        AIPromptRunner.PARALLEL_COORDINATOR_KEY,
      );
      if (!instance || typeof instance.executeTasksInParallel !== 'function') {
        throw new Error(
          `ParallelExecutionCoordinator is not registered with the ClassFactory. Ensure ` +
          `'@memberjunction/ai-prompts' is fully loaded (it is exported from the package index and ` +
          `picked up by the class-registration manifest).`,
        );
      }
      this._parallelCoordinator = instance;
    }
    this._parallelCoordinator.Provider = this._provider;
    return this._parallelCoordinator;
  }

  /**
   * Access the underlying AIModelRunner for embedding and other non-LLM model calls.
   * Use this when you need tracked embedding execution with AIPromptRun record creation.
   */
  public get ModelRunner(): AIModelRunner {
    return this._modelRunner;
  }


  /**
   * Executes an AI prompt with full support for templates, model selection, and validation.
   *
   * @param params Parameters for prompt execution
   * @returns Promise<AIPromptRunResult<T>> The execution result with tracking information
   * 
   * @example
   * ```typescript
   * // Execute with specific result type
   * interface AnalysisResult {
   *   sentiment: string;
   *   score: number;
   *   keywords: string[];
   * }
   * 
   * const result = await promptRunner.ExecutePrompt<AnalysisResult>({
   *   prompt: sentimentPrompt,
   *   data: { text: "Customer feedback text" }
   * });
   * 
   * if (result.success && result.result) {
   *   // result.result is typed as AnalysisResult
   *   console.log(`Sentiment: ${result.result.sentiment}, Score: ${result.result.score}`);
   * }
   * ```
   */
  public async ExecutePrompt<T = unknown>(params: AIPromptParams): Promise<AIPromptRunResult<T>> {
    const startTime = new Date();

    // AIEngineBase is registered as deferred — its initial load runs in the background
    // after server boot. Make sure the cached metadata (Models, Vendors, ModelVendors,
    // ConfigurationParams, etc.) is loaded before downstream resolution / planning runs.
    // Idempotent: zero cost after first load thanks to BaseEngine._loadingSubject dedup.
    await AIEngineBase.Instance.EnsureLoaded();

    // Check for cancellation at the start
    if (params.cancellationToken?.aborted) {
      const result: AIPromptRunResult<T> = {
        success: false,
        status: 'Cancelled',
        cancelled: true,
        cancellationReason: 'user_requested',
        errorMessage: 'Prompt execution was cancelled before starting',
        executionTimeMS: 0,
        chatResult: { success: false, errorMessage: 'Prompt execution was cancelled before starting' } as ChatResult,
        tokensUsed: 0,
        combinedTokensUsed: 0
      };
      return result;
    }

    const interceptor = AIExperimentInterceptorRegistry.Instance.Interceptor;
    if (!interceptor || !params.prompt?.ID) {
      return await this.executePromptCore<T>(params, startTime);
    }

    const hasExplicitCallerOverride =
      Boolean(params.override?.modelId?.trim()) ||
      Boolean(params.override?.vendorId?.trim()) ||
      Boolean(params.configurationId?.trim()) ||
      params.effortLevel !== undefined ||
      params.additionalParameters?.maxOutputTokens !== undefined;
    const exclusion = DetermineExperimentOriginExclusion({
      HasActiveExperimentContext: AIExperimentContextManager.Instance.IsInsideExperimentContext(),
      TestRunId: params.TestRunID,
      AgentId: params.agentId,
      ParentPromptRunId: params.parentPromptRunId,
      PromptRunType: params.RunType,
      HasExplicitCallerOverride: hasExplicitCallerOverride,
    });
    if (exclusion !== null) {
      if (!AIExperimentContextManager.Instance.IsInsideExperimentContext()) {
        const excludedContext: AIExperimentContext = {
          EntryPoint: 'AIPromptRunner',
          RootRunId: randomUUID(),
          TargetType: 'Prompt',
          TargetId: params.prompt.ID,
          Enrolled: false,
          OriginExcludedReason: exclusion,
          UserId: params.contextUser?.ID ?? params.UserID,
        };
        return await AIExperimentContextManager.Instance.RunInContext(
          excludedContext,
          () => this.executePromptCore<T>(params, startTime),
        );
      }
      return await this.executePromptCore<T>(params, startTime);
    }

    return await this.executePromptWithExperimentInterceptor<T>(params, startTime, interceptor);
  }

  /**
   * Resolves the metadata provider passed to the experiment interceptor, honoring explicit
   * per-request `params.provider`, then runner `this._provider`, then the global fallback.
   */
  private resolveExperimentProvider(params: AIPromptParams): IMetadataProvider | undefined {
    return params.provider ?? this._provider ?? (typeof Metadata === 'function' ? Metadata.Provider : undefined); // global-provider-ok: explicit fallback when both params.provider and this._provider are unset
  }

  /**
   * Resolves an optional root AI canary experiment for prompt execution, validates challenger
   * overrides, confirms exposure (honoring mid-flight kill switches), propagates
   * {@link AIExperimentContext}, and records completion telemetry without ever throwing.
   */
  private async executePromptWithExperimentInterceptor<T>(
    params: AIPromptParams,
    startTime: Date,
    interceptor: IAIExperimentInterceptor,
  ): Promise<AIPromptRunResult<T>> {
    const provider = this.resolveExperimentProvider(params);
    const invocationId = randomUUID();
    const rootRunId = randomUUID();
    const decision = await this.safeResolveExperiment(interceptor, {
      EntryPoint: 'AIPromptRunner',
      TargetType: 'Prompt',
      TargetId: params.prompt.ID,
      RootRunId: rootRunId,
      InvocationId: invocationId,
      ContextUser: params.contextUser,
      Provider: provider,
    });

    const outcome = await this.preparePromptExperimentExecution(
      params,
      provider,
      interceptor,
      decision,
      invocationId,
    );

    const context: AIExperimentContext = {
      EntryPoint: 'AIPromptRunner',
      RootRunId: rootRunId,
      TargetType: 'Prompt',
      TargetId: params.prompt.ID,
      SplitTestId: decision?.SplitTestId,
      SplitTestAssignmentId: decision?.SplitTestAssignmentId,
      SplitTestVariantId: decision?.SplitTestVariantId,
      ObservationId: decision?.ObservationId,
      InvocationId: decision?.InvocationId ?? invocationId,
      IsControl: outcome.IsControl,
      Enrolled: outcome.Enrolled,
      OriginExcludedReason: outcome.OriginExcludedReason,
      UserId: params.contextUser?.ID ?? params.UserID,
    };

    return await AIExperimentContextManager.Instance.RunInContext(context, async () => {
      const result = await this.executePromptCore<T>(outcome.EffectiveParams, startTime);
      if (outcome.Enrolled && decision?.SplitTestId && decision.ObservationId) {
        // Wait for the fire-and-forget prompt-run INSERT to settle before referencing PromptRunID
        // (hard FK to AIPromptRun). If it did not save, omit PromptRunId and record 'Unresolved'
        // to satisfy CK_SplitTestRunObservation_CompletedHasRun.
        if (result.promptRun) {
          await this._promptRunQueue.Settled(result.promptRun);
        }
        const promptRunSaved = Boolean(result.promptRun?.IsSaved);
        const execOutcome: AIExperimentExecutionOutcome = result.cancelled
          ? 'Cancelled'
          : result.success
            ? (promptRunSaved ? 'Completed' : 'Unresolved')
            : 'Failed';
        await this.safeCompleteExperimentObservation(interceptor, {
          SplitTestId: decision.SplitTestId,
          ObservationId: decision.ObservationId,
          InvocationId: decision.InvocationId ?? invocationId,
          Outcome: execOutcome,
          ContextUser: params.contextUser,
          Provider: provider,
          PromptRunId: promptRunSaved ? result.promptRun?.ID : undefined,
          DurationMS: result.executionTimeMS ?? Math.max(0, Date.now() - startTime.getTime()),
          CostUSD: typeof result.cost === 'number' ? result.cost : undefined,
          ResolvedModelId: result.modelInfo?.modelId ?? outcome.EffectiveParams.override?.modelId,
          ResolvedVendorId: result.modelInfo?.vendorId ?? outcome.EffectiveParams.override?.vendorId,
          ErrorCode: result.success ? undefined : SanitizeExperimentErrorCode(result.errorMessage),
        });
      }
      return result;
    });
  }

  private async preparePromptExperimentExecution(
    params: AIPromptParams,
    provider: IMetadataProvider | undefined,
    interceptor: IAIExperimentInterceptor,
    decision: AIExperimentRoutingDecision | null,
    invocationId: string,
  ): Promise<{
    EffectiveParams: AIPromptParams;
    Enrolled: boolean;
    IsControl: boolean | undefined;
    OriginExcludedReason: AIExperimentOriginExclusionReason | undefined;
  }> {
    if (!decision?.Enrolled || !decision.SplitTestId || !decision.ObservationId) {
      return {
        EffectiveParams: params,
        Enrolled: false,
        IsControl: decision?.IsControl,
        OriginExcludedReason: decision?.OriginExcludedReason,
      };
    }

    const unsupported = decision.IsControl
      ? []
      : GetUnsupportedExperimentOverrides('AIPromptRunner', decision.Override);
    if (unsupported.length > 0) {
      LogError(
        `AIPromptRunner: refusing challenger enrollment for split test ${decision.SplitTestId} due to unsupported override field(s): ${unsupported.join(', ')}`,
      );
      await this.safeCompleteExperimentObservation(interceptor, {
        SplitTestId: decision.SplitTestId,
        ObservationId: decision.ObservationId,
        InvocationId: decision.InvocationId ?? invocationId,
        Outcome: 'Cancelled',
        ContextUser: params.contextUser,
        Provider: provider,
        ErrorCode: AI_EXPERIMENT_UNSUPPORTED_OVERRIDE_ERROR_CODE,
      });
      return {
        EffectiveParams: params,
        Enrolled: false,
        IsControl: true,
        OriginExcludedReason: 'NoActiveExperiment',
      };
    }

    const isChallenger = decision.IsControl !== true;
    if (decision.SplitTestAssignmentId && decision.SplitTestVariantId) {
      const exposure = await this.safeConfirmExperimentExposure(interceptor, {
        SplitTestId: decision.SplitTestId,
        SplitTestAssignmentId: decision.SplitTestAssignmentId,
        SplitTestVariantId: decision.SplitTestVariantId,
        ObservationId: decision.ObservationId,
        InvocationId: decision.InvocationId ?? invocationId,
        IsControl: !isChallenger,
        ContextUser: params.contextUser,
        Provider: provider,
      });
      if (exposure?.KillSwitchTriggered) {
        return {
          EffectiveParams: params,
          Enrolled: false,
          IsControl: true,
          OriginExcludedReason: 'KillSwitchActive',
        };
      }
      if (isChallenger && exposure?.Confirmed !== true) {
        return {
          EffectiveParams: params,
          Enrolled: false,
          IsControl: true,
          OriginExcludedReason: 'InterceptorUnavailable',
        };
      }
    } else if (isChallenger) {
      return {
        EffectiveParams: params,
        Enrolled: false,
        IsControl: true,
        OriginExcludedReason: 'InterceptorUnavailable',
      };
    }

    return {
      EffectiveParams: this.applyExperimentOverrideToPromptParams(params, decision),
      Enrolled: true,
      IsControl: decision.IsControl,
      OriginExcludedReason: decision.OriginExcludedReason,
    };
  }

  private applyExperimentOverrideToPromptParams(
    params: AIPromptParams,
    decision: AIExperimentRoutingDecision | null,
  ): AIPromptParams {
    if (!decision?.Enrolled || !decision.Override) {
      return params;
    }
    const ov = decision.Override;
    const nextOverride = ov.ModelId || ov.VendorId
      ? {
          ...(params.override ?? {}),
          ...(ov.ModelId ? { modelId: ov.ModelId } : {}),
          ...(ov.VendorId ? { vendorId: ov.VendorId } : {}),
        }
      : params.override;
    const nextAdditionalParameters = ov.MaxTokens !== undefined
      ? { ...(params.additionalParameters ?? {}), maxOutputTokens: ov.MaxTokens }
      : params.additionalParameters;
    return {
      ...params,
      override: nextOverride,
      configurationId: ov.ConfigurationId ?? params.configurationId,
      effortLevel: ov.EffortLevel !== undefined ? ov.EffortLevel : params.effortLevel,
      additionalParameters: nextAdditionalParameters,
    };
  }

  private async safeResolveExperiment(
    interceptor: IAIExperimentInterceptor,
    request: Parameters<IAIExperimentInterceptor['ResolveAndReserve']>[0],
  ): Promise<AIExperimentRoutingDecision | null> {
    try {
      return await interceptor.ResolveAndReserve(request);
    } catch (err) {
      LogError(`AIPromptRunner: AI experiment ResolveAndReserve failed (continuing un-enrolled): ${err instanceof Error ? err.message : String(err)}`, undefined, err);
      return null;
    }
  }

  private async safeConfirmExperimentExposure(
    interceptor: IAIExperimentInterceptor,
    event: Parameters<IAIExperimentInterceptor['ConfirmExposure']>[0],
  ): Promise<AIExperimentExposureResult | null> {
    try {
      const result = await interceptor.ConfirmExposure(event);
      return result ? result : null;
    } catch (err) {
      LogError(`AIPromptRunner: AI experiment ConfirmExposure failed (continuing execution): ${err instanceof Error ? err.message : String(err)}`, undefined, err);
      return null;
    }
  }

  private async safeCompleteExperimentObservation(
    interceptor: IAIExperimentInterceptor,
    event: Parameters<IAIExperimentInterceptor['CompleteObservation']>[0],
  ): Promise<void> {
    try {
      await interceptor.CompleteObservation(event);
    } catch (err) {
      LogError(`AIPromptRunner: AI experiment CompleteObservation failed (continuing execution): ${err instanceof Error ? err.message : String(err)}`, undefined, err);
    }
  }

  private async executePromptCore<T = unknown>(params: AIPromptParams, startTime: Date): Promise<AIPromptRunResult<T>> {
    let promptRun: MJAIPromptRunEntityExtended | null = null;
    const trackPromptRun = (run: MJAIPromptRunEntityExtended): void => {
      promptRun = run;
    };
    let telemetryEventId: string | null = null;

    try {
      // Use the prompt entity directly from params
      const prompt = params.prompt;
      if (!prompt) {
        throw new Error(`Prompt entity is required`);
      }

      if (prompt.Status !== 'Active') {
        throw new Error(`Prompt ${prompt.Name} is not active (Status: ${prompt.Status})`);
      }

      telemetryEventId = TelemetryManager.Instance.StartEvent('AI', `ExecutePrompt:${prompt.Name}`, {
        promptID: prompt.ID,
        promptName: prompt.Name,
        modelID: params.override?.modelId,
        operationType: 'chat',
      });

      let renderedPromptText: string = '';

      // For hierarchical prompts, we need to create the parent prompt run first to get its ID
      let parentPromptRun: MJAIPromptRunEntityExtended | undefined;
      let childTemplateRenderingResult: { renderedTemplates: Record<string, string> } | undefined;
      let selection: ModelSelectionResult | undefined;

      // Handle different prompt execution modes
      if (params.childPrompts && params.childPrompts.length > 0) {
        // Hierarchical template composition mode - render child templates first, then compose

        // Determine which prompt to use for model selection
        let modelSelectionPrompt = prompt;
        if (params.modelSelectionPrompt) {
          modelSelectionPrompt = params.modelSelectionPrompt;
        }

        // Select model using the appropriate prompt — capture the FULL result
        selection = await this.selectModel(modelSelectionPrompt, params.override?.modelId, params.contextUser, params.configurationId, params.override?.vendorId, params);
        if (!selection.model) {
          throw new Error(this.buildNoModelFoundMessage(modelSelectionPrompt.Name, selection.selectionInfo, params.CredentialScope));
        }

        // Tell the template which path this run is actually taking, BEFORE it renders. The loop
        // template drops its action catalog and the `'Actions'` step type under native mode
        // (plan §8.4), and that is only safe if the flag is the gate's real answer rather than the
        // caller's intent — a prompt that suppressed its catalog while the model received no tools
        // would leave the agent unable to act at all.
        // Failover re-resolves the gate per attempt; an attempt whose decision differs from this one
        // renders the template again for its own path (see `rerenderForNativeDecision`).
        //
        // This must resolve from the SAME inputs the request-time call uses (see
        // `applyNativeToolCalling`), or the template can render for the opposite path: the vendor
        // actually selected — not merely the caller's override, which is usually absent — and the
        // selected candidate's AIPromptModel bag. Resolving without those skips the two layers the
        // capability is normally declared on and silently inverts the decision.
        const nativeDecision = params.tools?.length
          ? this.ResolveNativeToolCallingDecision(
              prompt, params, selection.model,
              selection.selectionInfo?.vendorSelected?.ID ?? params.override?.vendorId ?? null,
              selection.promptModelConfiguration)
          : null;
        await this.finalizeTemplateData(params, nativeDecision);

        // Check if we have a system prompt override (check != null so an explicit empty string override never falls back to global templates, Astra R12-H7)
        if (params.systemPromptOverride != null) {
          // Use the override instead of rendering child templates and parent template
          renderedPromptText = params.systemPromptOverride;
          this.logStatus(`   Using system prompt override for prompt "${prompt.Name}" (bypassing hierarchical template rendering)`, true, params);
        } else {
          // Render all child prompt templates recursively (or reuse pre-rendered templates)
          childTemplateRenderingResult = params.PreRenderedChildTemplates
            ? { renderedTemplates: params.PreRenderedChildTemplates }
            : await this.renderChildPromptTemplates(params.childPrompts, params, params.cancellationToken);
          // Render the parent prompt with child templates embedded
          renderedPromptText = await this.renderPromptWithChildTemplates(prompt, params, childTemplateRenderingResult.renderedTemplates);
          // Child templates read the native flags too, so a re-render renders them again — unless the
          // caller supplied them already rendered, in which case they are all there is.
          const preRendered = params.PreRenderedChildTemplates;
          this.registerNativeRerender(params, async (data) => {
            const rerenderParams = this.withPromptData(params, data);
            const children = preRendered
              ?? (await this.renderChildPromptTemplates(params.childPrompts, rerenderParams, params.cancellationToken)).renderedTemplates;
            return this.renderPromptWithChildTemplates(prompt, rerenderParams, children);
          });
        }

        // Create parent prompt run for the final composed prompt execution
        parentPromptRun = await this.createPromptRun(prompt, selection.model, params, renderedPromptText, startTime, params.override?.vendorId, selection.selectionInfo);
        trackPromptRun(parentPromptRun);
      } else if (prompt.TemplateID && (!params.conversationMessages || params.templateMessageRole !== 'none')) {
        // Check if we have a system prompt override (check != null so explicit empty string override never falls back to global templates, Astra R12-H7)
        if (params.systemPromptOverride != null) {
          // Use the override instead of rendering the template
          renderedPromptText = params.systemPromptOverride;
          this.logStatus(`   Using system prompt override for prompt "${prompt.Name}" (bypassing template rendering)`, true, params);
        } else if (this.isSecondaryTemplateProvider(this.resolveEffectiveProvider(params))) {
          const effectiveProvider = this.resolveEffectiveProvider(params)!;
          // Astra R12-H6/H7 / R13-H3 / Opus R12-H3: Load and render templates strictly from the executing
          // secondary provider while preserving system placeholders, autoescape, and native rerenders.
          const loaded = await LoadAndExpandSecondaryProviderTemplate(
            effectiveProvider,
            params.contextUser,
            prompt.TemplateID,
            prompt.Name,
          );
          const renderedPrompt = await this.renderSecondaryExpandedTemplate(loaded, prompt.Name, params);
          if (!renderedPrompt.Success) {
            throw new Error(`Failed to render template for prompt ${prompt.Name}: ${renderedPrompt.Message}`);
          }
          renderedPromptText = renderedPrompt.Output;
          this.registerNativeRerender(params, async (data) => {
            const rerendered = await this.renderSecondaryExpandedTemplate(
              loaded,
              prompt.Name,
              this.withPromptData(params, data),
            );
            if (!rerendered.Success) {
              throw new Error(`Failed to re-render template for prompt ${prompt.Name}: ${rerendered.Message}`);
            }
            return rerendered.Output;
          });
        } else {
          // Regular template rendering mode
          // Initialize template engine
          await this._templateEngine.Config(false, params.contextUser);

          // Load the template for the prompt
          const template = await this.loadTemplate(prompt.TemplateID, params.contextUser);
          if (!template) {
            throw new Error(`Template with ID ${prompt.TemplateID} not found for prompt ${prompt.Name}`);
          }

          // Render the template with full params context
          const renderedPrompt = await this.renderPromptTemplate(template, params);
          if (!renderedPrompt.Success) {
            throw new Error(`Failed to render template for prompt ${prompt.Name}: ${renderedPrompt.Message}`);
          }

          renderedPromptText = renderedPrompt.Output;
          this.registerNativeRerender(params, async (data) => {
            const rerendered = await this.renderPromptTemplate(template, this.withPromptData(params, data));
            if (!rerendered.Success) {
              throw new Error(`Failed to re-render template for prompt ${prompt.Name}: ${rerendered.Message}`);
            }
            return rerendered.Output;
          });
        }
      }

      // Check for cancellation after template rendering
      if (params.cancellationToken?.aborted) {
        throw new Error('Prompt execution was cancelled during template rendering');
      }

      // If no model was selected yet (non-hierarchical case), select one now — capture the FULL result
      if (!selection?.model) {
        let modelSelectionPrompt = prompt;
        if (params.modelSelectionPrompt) {
          modelSelectionPrompt = params.modelSelectionPrompt;
          this.logStatus(`🎯 Using prompt "${modelSelectionPrompt.Name}" for model selection instead of main prompt`, true, params);
        }

        selection = await this.selectModel(modelSelectionPrompt, params.override?.modelId, params.contextUser, params.configurationId, params.override?.vendorId, params);
        if (!selection.model) {
          throw new Error(this.buildNoModelFoundMessage(modelSelectionPrompt.Name, selection.selectionInfo, params.CredentialScope));
        }
      }

      // Check if we need parallel execution based on ParallelizationMode
      const shouldUseParallelExecution = prompt.ParallelizationMode && prompt.ParallelizationMode !== 'None';

      let result: AIPromptRunResult<T>;
      if (shouldUseParallelExecution) {
        // Use parallel execution path — pass full selection through
        result = await this.executePromptInParallel<T>(prompt, renderedPromptText, params, startTime, parentPromptRun, selection, trackPromptRun);
      } else {
        // Use traditional single execution path — pass full selection through
        result = await this.executeSinglePrompt<T>(prompt, renderedPromptText, params, startTime, parentPromptRun, selection, trackPromptRun);
      }

      // Note: With template composition, we only execute once so no rollup calculations needed
      // The final composed prompt is executed as a single operation

      if (telemetryEventId) {
        const inputTokens = result.promptRun?.TokensPrompt ?? result.chatResult?.data?.usage?.promptTokens ?? 0;
        const outputTokens = result.promptRun?.TokensCompletion ?? result.chatResult?.data?.usage?.completionTokens ?? 0;
        TelemetryManager.Instance.EndEvent(telemetryEventId, {
          inputTokens,
          outputTokens,
          modelID: selection?.model?.ID,
          modelName: selection?.model?.Name,
          success: result.success,
          errorMessage: result.errorMessage,
        });
      }

      // Model selection info is now included in the result from both execution methods
      return result;
    } catch (error) {
      if (telemetryEventId) {
        TelemetryManager.Instance.EndEvent(telemetryEventId, {
          success: false,
          errorMessage: error instanceof Error ? error.message : String(error),
        });
      }
      if (this.isCancellation(error, params)) {
        this.logStatus(`⏹️ Prompt "${params.prompt?.Name}" was cancelled: ${error.message}`, false, params);
      } else {
        this.logError(error, {
          prompt: params.prompt,
          metadata: {
            executionPhase: 'main-execution',
            hasChildPrompts: !!params.childPrompts?.length
          },
          maxErrorLength: params.maxErrorLength
        });
      }

      const endTime = new Date();
      const executionTimeMS = endTime.getTime() - startTime.getTime();
      const errorMessage = error instanceof Error ? error.message : String(error);
      const isCancelled = this.isCancellation(error, params);

      // Finalize the prompt run on the save queue if one was created before the failure
      if (promptRun) {
        const isRedactedLog = AIPromptRunner._redactedRunLogs.has(promptRun);
        await this.FinalizeRunRecord(promptRun, false, endTime, executionTimeMS, (run) => {
          run.Result = isRedactedLog ? AIPromptRunner.REDACTED_BLIND_LOG_MARKER : `ERROR: ${errorMessage}`;
          if (isCancelled) {
            run.Status = 'Cancelled';
            run.Cancelled = true;
            run.CancellationReason = 'user_requested';
          } else {
            run.Status = 'Failed';
            run.ErrorMessage = isRedactedLog ? AIPromptRunner.REDACTED_BLIND_LOG_MARKER : errorMessage;
            run.ErrorDetails = isRedactedLog ? AIPromptRunner.REDACTED_BLIND_LOG_MARKER : errorMessage;
          }
        });
      }

      // Classify the error so downstream consumers (e.g., isFatalPromptError) can
      // detect fatal conditions like missing credentials without relying on string matching
      const errorInfo = ErrorAnalyzer.analyzeError(error, 'AIPromptRunner');

      const errorResult: AIPromptRunResult<T> = {
        success: false,
        ...(isCancelled ? { status: 'Cancelled' as const, cancelled: true, cancellationReason: 'user_requested' as const } : {}),
        errorMessage,
        promptRun,
        executionTimeMS,
        // Preserve the original exception on the ChatResult so typed failures (e.g.
        // AIPromptTimeoutError from an exceeded AIPrompt.TimeoutMS) survive to the caller
        // instead of being flattened into a string.
        chatResult: { success: false, errorMessage, errorInfo, exception: error } as ChatResult,
        tokensUsed: 0,
        combinedTokensUsed: 0
      };
      return errorResult;
    }
  }

  /**
   * Executes a single prompt (non-parallel) using traditional model selection.
   *
   * @param prompt - The AI prompt to execute
   * @param renderedPromptText - The rendered prompt text
   * @param params - Original execution parameters
   * @param startTime - Execution start time
   * @returns Promise<AIPromptRunResult<T>> - The execution result
   */
  private async executeSinglePrompt<T = unknown>(
    prompt: MJAIPromptEntityExtended,
    renderedPromptText: string,
    params: AIPromptParams,
    startTime: Date,
    existingPromptRun?: MJAIPromptRunEntityExtended,
    existingSelection?: ModelSelectionResult,
    onPromptRunTracked?: (run: MJAIPromptRunEntityExtended) => void
  ): Promise<AIPromptRunResult<T>> {
    // Check for cancellation before model selection
    if (params.cancellationToken?.aborted) {
      throw new Error('Prompt execution was cancelled before model selection');
    }

    // Use existing selection if provided (hierarchical case) or select now
    let selectedModel = existingSelection?.model ?? undefined;
    let modelSelectionInfo = existingSelection?.selectionInfo;
    let vendorDriverClass = existingSelection?.vendorDriverClass;
    let vendorApiName = existingSelection?.vendorApiName;
    let vendorSupportsEffortLevel = existingSelection?.vendorSupportsEffortLevel;
    let modelEffortLevel = existingSelection?.modelEffortLevel;
    let promptModelConfiguration = existingSelection?.promptModelConfiguration;
    let allCandidates: ModelVendorCandidate[] = existingSelection?.allCandidates ?? [];
    // Credential probes already done during selection — reused by failover so it doesn't
    // recompute HasCredentialsAvailable for the prefix it walks before the selected candidate.
    let credentialAvailability = existingSelection?.credentialAvailability;

    if (!selectedModel) {
      // Determine which prompt to use for model selection
      let modelSelectionPrompt = prompt;
      if (params.modelSelectionPrompt) {
        modelSelectionPrompt = params.modelSelectionPrompt;
        this.logStatus(`   Using prompt "${modelSelectionPrompt.Name}" for model selection instead of main prompt`, true, params);
      }

      const modelResult = await this.selectModel(modelSelectionPrompt, params.override?.modelId, params.contextUser, params.configurationId, params.override?.vendorId, params);
      selectedModel = modelResult.model;
      vendorDriverClass = modelResult.vendorDriverClass;
      vendorApiName = modelResult.vendorApiName;
      vendorSupportsEffortLevel = modelResult.vendorSupportsEffortLevel;
      modelEffortLevel = modelResult.modelEffortLevel;
      promptModelConfiguration = modelResult.promptModelConfiguration;
      modelSelectionInfo = modelResult.selectionInfo;
      allCandidates = modelResult.allCandidates || [];
      credentialAvailability = modelResult.credentialAvailability;
      if (!selectedModel) {
        throw new Error(this.buildNoModelFoundMessage(modelSelectionPrompt.Name, modelSelectionInfo, params.CredentialScope));
      }
    }

    // Check for cancellation after model selection
    if (params.cancellationToken?.aborted) {
      throw new Error('Prompt execution was cancelled after model selection');
    }

    // Use existing prompt run if provided (hierarchical case) or create new one
    const promptRun = existingPromptRun || await this.createPromptRun(prompt, selectedModel, params, renderedPromptText, startTime, params.override?.vendorId, modelSelectionInfo, params.RunType);
    onPromptRunTracked?.(promptRun);

    // Check for cancellation before model execution
    if (params.cancellationToken?.aborted) {
      throw new Error('Prompt execution was cancelled before model execution');
    }

    // Execute with retry logic for validation failures
    const { modelResult, parsedResult, validationAttempts, cumulativeTokens } = await this.executeWithValidationRetries(
      selectedModel,
      renderedPromptText,
      prompt,
      params,
      promptRun,
      allCandidates,
      vendorDriverClass,
      vendorApiName,
      vendorSupportsEffortLevel,
      modelEffortLevel, // Pass model-specific effort level
      credentialAvailability, // Reuse credential probes from selection
      promptModelConfiguration
    );

    // Calculate execution metrics
    const endTime = new Date();
    const executionTimeMS = endTime.getTime() - startTime.getTime();

    // Update the prompt run with results including validation attempts and cumulative tokens
    await this.updatePromptRun(promptRun, prompt, modelResult, parsedResult, endTime, executionTimeMS, validationAttempts, cumulativeTokens);

    const chatResult = modelResult as ChatResult;
    const usage = chatResult.data?.usage;
    
    // CRITICAL: Populate errorMessage field when execution fails
    // This ensures errors are properly propagated to BaseAgent and visible in AgentRunStep logs
    let errorMessage: string | undefined;
    if (!chatResult.success) {
      // Model execution failed
      errorMessage = chatResult.errorMessage;
    } else if (parsedResult.validationResult?.Success === false) {
      // Validation failed (Warn or Strict mode)
      errorMessage = `Validation failed: ${parsedResult.validationResult.Errors?.map(e => e.Message).join('; ')}`;
    }

    const cancelled = !chatResult.success && this.IsCallerCancellation(chatResult.errorInfo);
    const strippedMediaAttachments = AIPromptRunner._strippedMediaAttachments.get(chatResult);

    return {
      success: chatResult.success,
      ...(cancelled ? { status: 'Cancelled' as const, cancelled: true, cancellationReason: 'user_requested' as const } : {}),
      rawResult: chatResult.data?.choices?.[0]?.message?.content,
      result: !chatResult.success
        ? (undefined as T)
        : (parsedResult?.result ? parsedResult.result as T : parsedResult as T),
      errorMessage, // Include error message for proper error propagation
      chatResult,
      promptRun,
      executionTimeMS,
      // Use cumulative tokens if retries occurred, otherwise use single attempt tokens
      promptTokens: cumulativeTokens.promptTokens || usage?.promptTokens,
      completionTokens: cumulativeTokens.completionTokens || usage?.completionTokens,
      tokensUsed: (cumulativeTokens.promptTokens + cumulativeTokens.completionTokens) || ((usage?.promptTokens || 0) + (usage?.completionTokens || 0)),
      cost: cumulativeTokens.totalCost || usage?.cost,
      costCurrency: usage?.costCurrency,
      validationResult: parsedResult.validationResult,
      validationAttempts,
      combinedTokensUsed: (cumulativeTokens.promptTokens + cumulativeTokens.completionTokens) || ((usage?.promptTokens || 0) + (usage?.completionTokens || 0)),
      // modelInfo: the parallel path populates this; we were silently skipping
      // it here, so callers (e.g., the Runtime-action bridge) saw `undefined`
      // and surfaced `modelUsed: null` on every single-model prompt run.
      modelInfo: selectedModel
        ? {
            modelId: selectedModel.ID,
            modelName: selectedModel.Name,
            vendorId: modelSelectionInfo?.vendorSelected?.ID,
            vendorName: selectedModel.Vendor
          }
        : undefined,
      modelSelectionInfo, // Include model selection info if available
      ...(strippedMediaAttachments && strippedMediaAttachments.length > 0 ? { StrippedMediaAttachments: strippedMediaAttachments } : {}),
    };
  }

  /**
   * Executes a prompt using parallel execution with multiple models/tasks.
   *
   * @param prompt - The AI prompt to execute
   * @param renderedPromptText - The rendered prompt text
   * @param params - Original execution parameters
   * @param startTime - Execution start time
   * @returns Promise<AIPromptRunResult<T>> - The aggregated execution result
   */
  private async executePromptInParallel<T = unknown>(
    prompt: MJAIPromptEntityExtended,
    renderedPromptText: string,
    params: AIPromptParams,
    startTime: Date,
    existingPromptRun?: MJAIPromptRunEntityExtended,
    existingSelection?: ModelSelectionResult,
    onPromptRunTracked?: (run: MJAIPromptRunEntityExtended) => void
  ): Promise<AIPromptRunResult<T>> {
    // Check for cancellation before starting parallel execution
    if (params.cancellationToken?.aborted) {
      throw new Error('Parallel execution was cancelled before starting');
    }

    // Load AI Engine to get models and prompt models
    await AIEngine.Instance.Config(false, params.contextUser);

    // Finding 949: strongly type executionTasks so field-name drift is caught at compile time.
    let executionTasks: ExecutionTask[];

    // If a model is already selected (from hierarchical template composition),
    // create a single task with that model instead of using the planner
    if (existingSelection?.model) {
      // Create a single execution task with the pre-selected model
      executionTasks = [{
        taskId: 'pre-selected',
        prompt,
        model: existingSelection.model,
        executionGroup: 0,
        priority: 1,
        vendorId: existingSelection.selectionInfo?.vendorSelected?.ID ?? params.override?.vendorId,
        vendorDriverClass: existingSelection.vendorDriverClass,
        vendorApiName: existingSelection.vendorApiName,
        conversationMessages: params.conversationMessages || [],
        renderedPrompt: renderedPromptText,
        templateMessageRole: params.templateMessageRole || 'system',
        contextUser: params.contextUser
      }];
      this.logStatus(`   Using pre-selected model "${existingSelection.model.Name}" for parallel execution`, true, params);
    } else {
      // Normal parallel execution path - let the planner decide
      // Determine which prompt to use for model selection
      let modelSelectionPrompt = prompt;
      if (params.modelSelectionPrompt) {
        modelSelectionPrompt = params.modelSelectionPrompt;
        this.logStatus(`   Using prompt "${modelSelectionPrompt.Name}" for model selection in parallel execution`, true, params);
      }

      // Apply this runner's model-type floor to everything the planner may choose from: a prompt
      // typed differently fails here, and neither the model pool nor the prompt's bindings can admit
      // a model of another type (the planner's own filters treat an empty AIModelTypeID as "any").
      this.AssertPromptMatchesRequiredType(prompt);
      if (modelSelectionPrompt !== prompt) {
        this.AssertPromptMatchesRequiredType(modelSelectionPrompt);
      }
      const requiredTypeId = this.RequiredModelTypeID();
      const typedModels = AIEngine.Instance.Models.filter(m => UUIDsEqual(m.AIModelTypeID, requiredTypeId));

      // Get prompt-specific model associations using the model selection prompt
      const promptModels = this.getPromptModelsForPromptId(modelSelectionPrompt.ID).filter(
        (pm) =>
          (pm.Status === 'Active' || pm.Status === 'Preview') &&
          (!params.configurationId || !pm.ConfigurationID || UUIDsEqual(pm.ConfigurationID, params.configurationId)) &&
          UUIDsEqual(AIEngine.Instance.ModelsByID.get(NormalizeUUID(pm.ModelID))?.AIModelTypeID, requiredTypeId),
      );

      // Create execution plan using the modelSelectionPrompt for model configurations
      const effectiveParallelPrivacyReq = this.ResolveEffectivePrivacyRequirementForRun(modelSelectionPrompt, params);
      executionTasks = this._executionPlanner.createExecutionPlan(
        modelSelectionPrompt,
        promptModels,
        typedModels,
        renderedPromptText,
        params.contextUser,
        params.configurationId,
        params.conversationMessages,
        params.templateMessageRole || 'system',
        effectiveParallelPrivacyReq,
        params
      );
    }

    if (executionTasks.length === 0) {
      throw new Error(`No execution tasks created for parallel execution of prompt ${prompt.Name}`);
    }

    const parallelUserId = ResolvePromptRunUserID({ UserID: params.UserID, ContextUser: params.contextUser }) ?? undefined;
    for (const task of executionTasks) {
      task.AgentID = params.agentId;
      task.UserID = parallelUserId;
    }

    // Check for cancellation before executing tasks
    if (params.cancellationToken?.aborted) {
      throw new Error('Parallel execution was cancelled before task execution');
    }

    // 1. Create (or reuse existingPromptRun) the consolidated parent BEFORE parallel tasks run (§5.1).
    // Use the first task's model for the initial ModelID; after selection, set ModelID/VendorID to the selected arm's.
    const initialModel = existingSelection?.model || executionTasks[0].model;
    const consolidatedPromptRun = existingPromptRun || await this.createPromptRun(
      prompt,
      initialModel,
      params,
      renderedPromptText,
      startTime,
      params.override?.vendorId,
      existingSelection?.selectionInfo,
      'ParallelParent',
    );
    onPromptRunTracked?.(consolidatedPromptRun);
    consolidatedPromptRun.RunType = 'ParallelParent';
    consolidatedPromptRun.WasSelectedResult = false;

    // Await parent INSERT settlement so child runs never violate FK_AIPromptRun_ParentID
    await this._promptRunQueue.Settled(consolidatedPromptRun);
    const parentPromptRunIdForChildren = consolidatedPromptRun.IsSaved === false ? undefined : consolidatedPromptRun.ID;

    // Execute tasks in parallel - pass settled parentPromptRunId when persisted
    const parallelResult = await this.ParallelCoordinator.executeTasksInParallel(
      params,
      executionTasks,
      undefined,
      parentPromptRunIdForChildren,
      params.cancellationToken,
    );

    if (!parallelResult.success) {
      throw new Error(`Parallel execution failed: ${parallelResult.errors.join(', ')}`);
    }

    // Select best result if multiple successful results
    const successfulResults = parallelResult.taskResults.filter((r) => r.success);
    if (successfulResults.length === 0) {
      throw new Error(`No successful results from parallel execution`);
    }

    let selectedResult = successfulResults[0]; // Default to first

    // Use result selector if configured - pass settled parentPromptRunId and contextUser
    if (successfulResults.length > 1 && prompt.ResultSelectorPromptID) {
      const selectionConfig: ResultSelectionConfig = {
        method: 'PromptSelector',
        selectorPromptId: prompt.ResultSelectorPromptID,
      };

      const aiSelectedResult = await this.ParallelCoordinator.selectBestResult(
        successfulResults,
        selectionConfig,
        parentPromptRunIdForChildren,
        params.cancellationToken,
        params.contextUser,
        this.nestedPromptScope(params),
      );
      if (aiSelectedResult) {
        selectedResult = aiSelectedResult;
      }
    }

    // Update parent with selected arm's model and vendor (also re-applied inside applyConsolidatedFields
    // so an in-flight INSERT reload on consolidatedPromptRun can never revert them).
    const selectedModelId = selectedResult.task.model.ID;
    const selectedVendorId = selectedResult.task.vendorId ?? selectedResult.task.promptModel?.VendorID;
    consolidatedPromptRun.ModelID = selectedModelId;
    if (selectedVendorId) {
      consolidatedPromptRun.VendorID = selectedVendorId;
    }

    // Ensure selectedResult child is marked WasSelectedResult = true via the fire-and-forget prompt run queue
    if (selectedResult.promptRun) {
      const selectedRun = selectedResult.promptRun;
      selectedRun.WasSelectedResult = true;
      this._promptRunQueue.Update(selectedRun, () => {
        selectedRun.WasSelectedResult = true;
      });
    }

    // Calculate total tokens and costs from all parallel executions
    let totalPromptTokens = 0;
    let totalCompletionTokens = 0;
    let totalCacheReadTokens = 0;
    let totalCacheWriteTokens = 0;
    let totalThinkingTokens = 0;
    let hasThinkingTokens = false;
    let totalCost = 0;
    let hasCost = false;

    for (const result of successfulResults) {
      const usage = result.modelResult?.data?.usage;
      if (usage) {
        totalPromptTokens += usage.promptTokens || 0;
        totalCompletionTokens += usage.completionTokens || 0;
        // Sum cache tokens across every attempt — each was a real provider call, so the billed
        // cache usage is the sum, not the selected result's alone (which feeds the non-rollup field).
        totalCacheReadTokens += usage.cacheReadTokens || 0;
        totalCacheWriteTokens += usage.cacheWriteTokens || 0;
        if (typeof usage.thinkingTokens === 'number') {
          totalThinkingTokens += usage.thinkingTokens;
          hasThinkingTokens = true;
        }
        if (usage.cost !== undefined) {
          totalCost += usage.cost;
          hasCost = true;
        }
      }
    }

    // Update with parallel execution metadata (applied immediately in memory and re-applied inside the
    // queued Update callback so an in-flight INSERT reload can never clobber the consolidated fields).
    const endTime = new Date();
    const storedMessagesJSON = this.buildStoredMessagesJSON(prompt, params, params.conversationMessages || [], {
      parallelizationMode: prompt.ParallelizationMode,
      totalTasks: executionTasks.length,
      successfulTasks: parallelResult.successCount,
      failedTasks: parallelResult.failureCount,
      selectedTaskId: selectedResult.task.taskId,
      executionGroups: Array.from(parallelResult.groupResults.keys()),
    });
    const selectedToolCallingMode = GetToolCallingMode(selectedResult.modelResult) ?? null;
    const selectedResultUsage = selectedResult.modelResult?.data?.usage;
    const consolidatedStatus: MJAIPromptRunEntityExtended['Status'] =
      parallelResult.successCount > 0 ? 'Completed' : 'Failed';

    const isConsolidatedRedacted =
      params.OmitResultAndMessagesInRunLog === true || AIPromptRunner._redactedRunLogs.has(consolidatedPromptRun);

    const audit = AIPromptRunner.piiRunLogs.has(consolidatedPromptRun) ? GetPIIAudit(selectedResult.modelResult) : undefined;
    const applyConsolidatedFields = (): void => {
      consolidatedPromptRun.ModelID = selectedModelId;
      if (selectedVendorId) {
        consolidatedPromptRun.VendorID = selectedVendorId;
      }
      consolidatedPromptRun.CompletedAt = endTime;
      consolidatedPromptRun.ExecutionTimeMS = parallelResult.totalExecutionTimeMS;
      // Finding 802: preserve blind-sample redaction on parallel parent consolidated runs.
      consolidatedPromptRun.Result = isConsolidatedRedacted
        ? audit?.Result ?? AIPromptRunner.REDACTED_BLIND_LOG_MARKER
        : (selectedResult.rawResult || '');
      consolidatedPromptRun.TokensUsed = parallelResult.totalTokensUsed;

      // Layer 4 instrumentation, same as the single-model path. This path reaches the same
      // `executeModel` and therefore declares tools, so leaving the column NULL here would tell the
      // agent loop a NativeImplicit turn was not implicit — every control-flow call would then be
      // rejected as an undeclared tool and the loop would retry on tools it declared itself.
      consolidatedPromptRun.ToolCallingMode = selectedToolCallingMode;

      // Extract token and cost info from selected result
      if (selectedResultUsage) {
        consolidatedPromptRun.TokensPrompt = selectedResultUsage.promptTokens;
        consolidatedPromptRun.TokensCompletion = selectedResultUsage.completionTokens;
        // Persist the selected result's cache token counts so (a) they are recorded and (b) any
        // downstream cost recompute (MJAIPromptRunEntityServer, when no provider cost is present)
        // prices the full input including cached tokens rather than dropping them.
        consolidatedPromptRun.TokensCacheRead = selectedResultUsage.cacheReadTokens ?? 0;
        consolidatedPromptRun.TokensCacheWrite = selectedResultUsage.cacheWriteTokens ?? 0;
        consolidatedPromptRun.TokensThinking = selectedResultUsage.thinkingTokens ?? null;
        // NOTE (§5.1): On the parent, do NOT assign Cost from the selected arm. Leave Cost = null.
        // TotalCost is maintained by server-side TriggerParentCostRollup.
        if (selectedResultUsage.costCurrency !== undefined) {
          consolidatedPromptRun.CostCurrency = selectedResultUsage.costCurrency;
        }
      }

      // Store the parallel execution summary in the Messages field (redacted for blind samples, Finding 802).
      consolidatedPromptRun.Messages = isConsolidatedRedacted
        ? audit?.Messages ?? JSON.stringify([{ role: 'system', content: AIPromptRunner.REDACTED_BLIND_LOG_MARKER }])
        : storedMessagesJSON;

      // For parallel execution, set rollup fields to match totals
      consolidatedPromptRun.TokensPromptRollup = totalPromptTokens;
      consolidatedPromptRun.TokensCompletionRollup = totalCompletionTokens;
      consolidatedPromptRun.TokensUsedRollup = totalPromptTokens + totalCompletionTokens;
      consolidatedPromptRun.TokensCacheReadRollup = totalCacheReadTokens;
      consolidatedPromptRun.TokensCacheWriteRollup = totalCacheWriteTokens;
      consolidatedPromptRun.TokensThinkingRollup = hasThinkingTokens ? totalThinkingTokens : null;
      if (hasCost) {
        consolidatedPromptRun.DescendantCost = totalCost;
        consolidatedPromptRun.TotalCost = totalCost;
      }

      // Set Status and WasSelectedResult for parallel execution
      consolidatedPromptRun.Status = consolidatedStatus;
      consolidatedPromptRun.WasSelectedResult = false; // WasSelectedResult stays on the selected child, not the parent
    };

    applyConsolidatedFields();
    this._promptRunQueue.Update(consolidatedPromptRun, () => applyConsolidatedFields());

    // Create additional results from all other successful results (excluding the best one)
    const additionalResults: AIPromptRunResult<T>[] = [];

    // Sort successful results by ranking (if available) or keep original order
    const sortedResults = successfulResults.sort((a, b) => {
      if (a.ranking && b.ranking) {
        return a.ranking - b.ranking;
      }
      return 0;
    });

    for (const result of sortedResults) {
      if (result.task.taskId !== selectedResult.task.taskId) {
        // Parse and validate this result
        const { result: parsedResultData, validationResult } = await this.parseAndValidateResultEnhanced(result.modelResult!, prompt, params.skipValidation, params.cleanValidationSyntax, consolidatedPromptRun, params);
        const parsedResult = { result: parsedResultData, validationResult };

        const resultUsage = result.modelResult?.data?.usage;
        const armStripped = result.modelResult ? AIPromptRunner._strippedMediaAttachments.get(result.modelResult) : undefined;
        additionalResults.push({
          success: result.success,
          rawResult: result.rawResult,
          result: parsedResult.result as T,
          chatResult: result.modelResult!,
          executionTimeMS: result.executionTimeMS,
          promptTokens: resultUsage?.promptTokens,
          completionTokens: resultUsage?.completionTokens,
          tokensUsed: (resultUsage?.promptTokens || 0) + (resultUsage?.completionTokens || 0),
          cost: resultUsage?.cost,
          costCurrency: resultUsage?.costCurrency,
          validationResult: parsedResult.validationResult,
          ranking: result.ranking,
          judgeRationale: result.judgeRationale,
          modelInfo: {
            modelId: result.task.model.ID,
            modelName: result.task.model.Name,
            vendorId: undefined, // VendorID not directly available on AIModel
            vendorName: result.task.model.Vendor,
          },
          combinedTokensUsed: (resultUsage?.promptTokens || 0) + (resultUsage?.completionTokens || 0),
          ...(armStripped && armStripped.length > 0 ? { StrippedMediaAttachments: armStripped } : {}),
        });
      }
    }

    // Parse and validate the selected result
    const { result: selectedResultData, validationResult: selectedValidationResult } = await this.parseAndValidateResultEnhanced(selectedResult.modelResult!, prompt, params.skipValidation, params.cleanValidationSyntax, consolidatedPromptRun, params);
    const selectedParsedResult = { result: selectedResultData, validationResult: selectedValidationResult };
    const selectedUsage = selectedResult.modelResult?.data?.usage;
    const selectedStripped = selectedResult.modelResult ? AIPromptRunner._strippedMediaAttachments.get(selectedResult.modelResult) : undefined;

    return {
      success: true,
      rawResult: selectedResult.rawResult,
      result: selectedParsedResult.result as T,
      chatResult: selectedResult.modelResult!,
      promptRun: consolidatedPromptRun,
      executionTimeMS: parallelResult.totalExecutionTimeMS,
      promptTokens: selectedUsage?.promptTokens,
      completionTokens: selectedUsage?.completionTokens,
      tokensUsed: (selectedUsage?.promptTokens || 0) + (selectedUsage?.completionTokens || 0),
      cost: selectedUsage?.cost,
      costCurrency: selectedUsage?.costCurrency,
      // Combined totals for parallel execution
      combinedPromptTokens: totalPromptTokens,
      combinedCompletionTokens: totalCompletionTokens,
      combinedTokensUsed: totalPromptTokens + totalCompletionTokens,
      combinedCost: hasCost ? totalCost : undefined,
      validationResult: selectedParsedResult.validationResult,
      additionalResults: additionalResults.length > 0 ? additionalResults : undefined,
      ranking: selectedResult.ranking || 1,
      judgeRationale: selectedResult.judgeRationale,
      modelInfo: {
        modelId: selectedResult.task.model.ID,
        modelName: selectedResult.task.model.Name,
        vendorId: existingSelection?.selectionInfo?.vendorSelected?.ID, // VendorID not directly available on AIModel
        vendorName: selectedResult.task.model.Vendor,
      },
      judgeMetadata: selectedResult.judgeMetadata,
      modelSelectionInfo: existingSelection?.selectionInfo, // Include model selection info if provided
      ...(selectedStripped && selectedStripped.length > 0 ? { StrippedMediaAttachments: selectedStripped } : {}),
    };
  }

  /**
   * Loads a template entity by ID
   */
  private async loadTemplate(templateId: string, _contextUser?: UserInfo): Promise<MJTemplateEntityExtended | null> {
    try {
      // Use the template engine to find the template
      const template = typeof this._templateEngine.FindTemplateByID === 'function'
        ? this._templateEngine.FindTemplateByID(templateId)
        : this._templateEngine.Templates.find((t: MJTemplateEntityExtended) => UUIDsEqual(t.ID, templateId));
      return template || null;
    } catch (error) {
      if (error instanceof AIPrivacyViolationError) {
        throw error;
      }
      this.logError(error, {
        category: 'TemplateLoading',
        metadata: {
          templateId,
          phase: 'lookup'
        }
      });
      return null;
    }
  }


  /**
   * If a nunjucks render error message contains `[Line N, Column M]`,
   * return that line of the template source (1-based) with a caret pointer
   * for the column. Returns null when we can't parse the location, the
   * template text is missing, or the line is out of range. Surfaces the
   * actual offending source in child-template failure messages so the
   * server log + prompt run + agent step record point at the exact spot
   * instead of just "render failed".
   */
  private extractTemplateSourceExcerpt(
    templateText: string | null | undefined,
    nunjucksError: string | null | undefined,
  ): string | null {
    if (!templateText || !nunjucksError) return null;
    const match = /\[Line (\d+),\s*Column (\d+)\]/.exec(nunjucksError);
    if (!match) return null;
    const lineNum = parseInt(match[1], 10);
    const colNum = parseInt(match[2], 10);
    if (!Number.isFinite(lineNum) || !Number.isFinite(colNum)) return null;
    const lines = templateText.split('\n');
    if (lineNum < 1 || lineNum > lines.length) return null;
    const line = lines[lineNum - 1];
    // Trim very long lines to keep log noise reasonable.
    const trimmed = line.length > 240 ? line.slice(0, 240) + '…' : line;
    const caret = ' '.repeat(Math.max(0, colNum - 1)) + '^';
    return `L${lineNum}:${colNum} ${trimmed}\n        ${caret}`;
  }


  /**
   * Renders child prompt templates in a depth-first manner, composing them into a final template.
   *
   * @param childPrompts - Array of child prompts to render templates for
   * @param params - Original execution parameters for context
   * @param cancellationToken - Cancellation token for aborting rendering
   * @returns Promise with rendered templates map
   */
  /**
   * Render a set of child prompt templates WITHOUT executing anything, returning the rendered text
   * keyed by each child's parent placeholder — exactly what the hierarchical execution path embeds
   * into the parent template.
   *
   * Exposed for callers that need a child's rendered text before the run: the loop agent uses it to
   * relocate a volatile specialization into the trailing runtime-state message (see
   * `ResolveSpecializationPlacement` in `@memberjunction/ai-agents`) while the system prompt renders a
   * stub in its place. Rendering is deterministic for the same inputs, so a subsequent execution of
   * the same params reproduces the same text.
   *
   * @param childPrompts The child prompt params, as they would be passed in `AIPromptParams.childPrompts`.
   * @param params The parent params (context user, data, template data) the children render against.
   * @param cancellationToken Optional abort signal.
   */
  public async RenderChildPromptTemplates(
    childPrompts: ChildPromptParam[],
    params: AIPromptParams,
    cancellationToken?: AbortSignal
  ): Promise<{ renderedTemplates: Record<string, string> }> {
    return this.renderChildPromptTemplates(childPrompts, params, cancellationToken);
  }

  private async renderChildPromptTemplates(
    childPrompts: ChildPromptParam[],
    params: AIPromptParams,
    cancellationToken?: AbortSignal
  ): Promise<{
    renderedTemplates: Record<string, string>;
  }> {
    if (!childPrompts || childPrompts.length === 0) {
      return {
        renderedTemplates: {}
      };
    }

    // Check for cancellation
    if (cancellationToken?.aborted) {
      throw new Error('Child prompt execution was cancelled');
    }

    //this.logStatus(`🔄 Rendering ${childPrompts.length} child prompt templates in parallel`, true, params);

    // Astra R14-H4: Resolve parent's effective execution provider ONCE so omitting childPrompt.provider
    // inherits the parent's explicit secondary provider instead of falling back to runner.Provider.
    const parentEffectiveProvider = this.resolveEffectiveProvider(params);
    const parentIsSecondary = this.isSecondaryTemplateProvider(parentEffectiveProvider);

    // Render all child prompt templates in parallel at this level
    const childRenderingPromises = childPrompts.map(async (childParam) => {
      try {
        // Check for cancellation before each child rendering
        if (cancellationToken?.aborted) {
          throw new Error('Child prompt template rendering was cancelled');
        }

        const explicitChildProvider = childParam.childPrompt.provider;
        if (parentIsSecondary && explicitChildProvider && parentEffectiveProvider) {
          const sameProvider =
            explicitChildProvider === parentEffectiveProvider ||
            Boolean(
              explicitChildProvider.InstanceConnectionString?.trim() &&
              parentEffectiveProvider.InstanceConnectionString?.trim() &&
              explicitChildProvider.InstanceConnectionString.trim() === parentEffectiveProvider.InstanceConnectionString.trim(),
            );
          if (!sameProvider) {
            throw new Error(
              `Conflicting explicit provider on child prompt "${childParam.childPrompt.prompt?.Name ?? childParam.parentPlaceholder}" refused under secondary-provider isolation.`,
            );
          }
        }
        const effectiveChildProvider = explicitChildProvider ?? parentEffectiveProvider;
        const childPropagatedParams: AIPromptParams =
          effectiveChildProvider && params.provider !== effectiveChildProvider
            ? Object.assign(Object.create(Object.getPrototypeOf(params) as object), params, { provider: effectiveChildProvider })
            : params;

        // First, recursively render any grandchild prompt templates
        let childData = { ...childParam.childPrompt.data };
        if (childParam.childPrompt.childPrompts && childParam.childPrompt.childPrompts.length > 0) {
          const grandchildResults = await this.renderChildPromptTemplates(
            childParam.childPrompt.childPrompts,
            childPropagatedParams,
            cancellationToken
          );
          
          // Merge grandchild rendered templates into the child's data context
          childData = { ...childData, ...grandchildResults.renderedTemplates };
        }

        // Render the child prompt template with merged data
        //this.logStatus(`  🔹 Rendering child prompt template: ${childParam.childPrompt.prompt.Name} -> ${childParam.parentPlaceholder}`, true, params);
        
        const childPrompt = childParam.childPrompt.prompt;
        let renderedChildTemplate = '';
        
        if (childPrompt.TemplateID) {
          // Merge child data with original params context
          const mergedChildData = {
            ...params.data,           // Original context
            ...childData,             // Child-specific data with grandchildren
            ...childParam.childPrompt.templateData  // Child template data
          };

          if (this.isSecondaryTemplateProvider(effectiveChildProvider)) {
            const loadedChild = await LoadAndExpandSecondaryProviderTemplate(
              effectiveChildProvider!,
              params.contextUser,
              childPrompt.TemplateID,
              childPrompt.Name,
            );
            const childRenderResult = await this.renderSecondaryExpandedTemplate(
              loadedChild,
              childPrompt.Name,
              {
                ...childPropagatedParams,
                prompt: childPrompt,
                data: mergedChildData,
                templateData: childParam.childPrompt.templateData,
              },
            );
            if (!childRenderResult.Success) {
              const sourceExcerpt = this.extractTemplateSourceExcerpt(
                loadedChild.ExpandedText,
                childRenderResult.Message,
              );
              throw new Error(
                `Failed to render child template for prompt "${childPrompt.Name}" ` +
                `(placeholder="${childParam.parentPlaceholder}"): ${childRenderResult.Message}` +
                (sourceExcerpt ? `\n  near: ${sourceExcerpt}` : ''),
              );
            }
            renderedChildTemplate = childRenderResult.Output;
          } else {
            // Initialize template engine if not already done
            await this._templateEngine.Config(false, params.contextUser);

            // Load the template for the child prompt
            const template = await this.loadTemplate(childPrompt.TemplateID, params.contextUser);
            if (!template) {
              throw new Error(`Template with ID ${childPrompt.TemplateID} not found for child prompt ${childPrompt.Name}`);
            }

            // Render the child template
            const childRenderResult = await this.renderPromptTemplate(template, {
              ...params, // spread original params
              prompt: childPrompt, // THEN, override the prompt for child so we get child related OUTPUT_EXAMPLE and anything else along those lines
              data: mergedChildData,
              templateData: childParam.childPrompt.templateData
            });

            if (!childRenderResult.Success) {
              // Surface as much diagnostic detail as we have. The nunjucks
              // error string usually carries `[Line X, Column Y]` already;
              // we add the template name, content ID, and the surrounding
              // line of template source so the server log doubles as a
              // "what line in which template" pointer instead of just
              // "render failed".
              const tplContent = template.GetHighestPriorityContent();
              const sourceExcerpt = this.extractTemplateSourceExcerpt(
                  tplContent?.TemplateText,
                  childRenderResult.Message,
              );
              const dataKeys = Object.keys(mergedChildData).join(', ');
              const detail =
                  `child="${childPrompt.Name}" ` +
                  `placeholder="${childParam.parentPlaceholder}" ` +
                  `templateId=${childPrompt.TemplateID} ` +
                  `contentId=${tplContent?.ID ?? 'n/a'} ` +
                  `dataKeys=[${dataKeys}]` +
                  (sourceExcerpt ? `\n  near: ${sourceExcerpt}` : '');
              console.error(`[ChildTemplateRender] FAILED — ${childRenderResult.Message}`);
              console.error(`[ChildTemplateRender] Context: ${detail}`);
              throw new Error(
                  `Failed to render child template for prompt "${childPrompt.Name}" ` +
                  `(placeholder="${childParam.parentPlaceholder}"): ${childRenderResult.Message}` +
                  (sourceExcerpt ? `\n  near: ${sourceExcerpt}` : ''),
              );
            }

            renderedChildTemplate = childRenderResult.Output;
          }
        } else {
          // If no template, use empty string (child might be using conversation messages)
          renderedChildTemplate = '';
        }

        // Return the placeholder name and rendered template
        return {
          placeholder: childParam.parentPlaceholder,
          renderedTemplate: renderedChildTemplate,
          success: true,
          errorMessage: undefined as string | undefined,
        };

      } catch (error) {
        // Preserve the policy refusal across nested child renders without logging template details.
        if (error instanceof AIPromptTemplateBlockedError) throw error;
        this.logError(error, {
          category: 'ChildTemplateRendering',
          metadata: {
            placeholder: childParam.parentPlaceholder,
            childPromptName: childParam.childPrompt.prompt.Name,
            childPromptId: childParam.childPrompt.prompt.ID,
          },
          maxErrorLength: params.maxErrorLength
        });

        // Return error result but allow other children to continue. The
        // underlying error message is preserved on `errorMessage` so the
        // aggregator below can throw a *useful* error instead of just a
        // placeholder-name list.
        const errMsg = error instanceof Error ? error.message : String(error);
        return {
          placeholder: childParam.parentPlaceholder,
          renderedTemplate: `ERROR: ${errMsg}`,
          success: false,
          errorMessage: errMsg,
        };
      }
    });

    // Wait for all child template rendering to complete
    const childResults = await Promise.all(childRenderingPromises);

    // Check if any critical errors occurred
    const failedChildren = childResults.filter(r => !r.success);
    if (failedChildren.length > 0) {
      // Compose a single error message that includes the underlying
      // error from each failed child. Previously this threw just a list
      // of placeholder names ("agentSpecificPrompt") — opaque. Now the
      // thrown error carries the nunjucks message (with [Line X, Column Y])
      // and prompt names, so it propagates into `promptRun.Result` /
      // `promptRun.ErrorDetails` and the agent step's error surface.
      const childErrorDetails = failedChildren
        .map(fc => `  - ${fc.placeholder}: ${fc.errorMessage ?? 'unknown error'}`)
        .join('\n');

      this.logError(`${failedChildren.length} out of ${childResults.length} child prompt templates failed to render`, {
        category: 'ChildTemplateFailures',
        severity: 'critical',
        metadata: {
          failedCount: failedChildren.length,
          totalCount: childResults.length,
          failedPlaceholders: failedChildren.map(fc => fc.placeholder),
          failures: failedChildren.map(fc => ({
            placeholder: fc.placeholder,
            error: fc.errorMessage,
          })),
        },
        maxErrorLength: params.maxErrorLength
      });

      throw new Error(
        `Failed to render ${failedChildren.length} child prompt template(s):\n${childErrorDetails}`,
      );
    }

    // Build rendered templates map
    const renderedTemplatesMap: Record<string, string> = {};
    
    for (const childResult of childResults) {
      renderedTemplatesMap[childResult.placeholder] = childResult.renderedTemplate;
    }

    //this.logStatus(`✅ Completed rendering of ${childResults.length} child prompt templates`, true, params);
    
    return {
      renderedTemplates: renderedTemplatesMap
    };
  }

  /**
   * Renders a prompt template with child prompt templates merged into the data context.
   * 
   * @param prompt - The AI prompt to render
   * @param params - Original execution parameters
   * @param childTemplates - Map of placeholder names to rendered child prompt templates
   * @returns Promise<string> - The rendered prompt text with child templates embedded
   */
  private async renderPromptWithChildTemplates(
    prompt: MJAIPromptEntityExtended,
    params: AIPromptParams,
    childTemplates: Record<string, string>
  ): Promise<string> {
    if (!prompt.TemplateID) {
      // If no template, return empty string (will be handled by conversation messages)
      return '';
    }

    try {
      const effectiveProvider = this.resolveEffectiveProvider(params);
      if (this.isSecondaryTemplateProvider(effectiveProvider)) {
        const loaded = await LoadAndExpandSecondaryProviderTemplate(
          effectiveProvider!,
          params.contextUser,
          prompt.TemplateID,
          prompt.Name,
        );
        this.logStatus(`   🔧 ${prompt.Name} [Rendering Secondary-Provider Prompt Template]`, true, params);
        const renderedPrompt = await this.renderSecondaryExpandedTemplate(
          loaded,
          prompt.Name,
          params,
          childTemplates,
        );
        if (!renderedPrompt.Success) {
          throw new Error(`Failed to render template for prompt ${prompt.Name}: ${renderedPrompt.Message}`);
        }
        return renderedPrompt.Output;
      }

      // Initialize template engine
      await this._templateEngine.Config(false, params.contextUser);

      // Load the template for the prompt
      const template = await this.loadTemplate(prompt.TemplateID, params.contextUser);
      if (!template) {
        throw new Error(`Template with ID ${prompt.TemplateID} not found for prompt ${prompt.Name}`);
      }

      // Resolve system placeholders with full prompt context
      const systemPlaceholders = await SystemPlaceholderManager.resolveAllPlaceholders(params);

      // Merge all data sources with proper priority order
      const mergedData = {
        ...systemPlaceholders,    // System placeholders (lowest priority)
        ...params.data,           // Original data context
        ...childTemplates,        // Child prompt templates with placeholder names as keys
        ...params.templateData    // Additional template data (highest priority)
      };

      this.logStatus(`   🔧 ${prompt.Name} [Rendering Prompt Template]`, true, params);

      // Log placeholder replacement for debugging
      for (const [placeholder, template] of Object.entries(childTemplates)) {
        const truncatedTemplate = template.length > 100 ? template.substring(0, 100) + '...' : template;
        //this.logStatus(`  📝 ${placeholder} -> ${truncatedTemplate}`, true, params);
      }

      // Render the template with the full params context
      // We already have system placeholders resolved, so we'll render directly.
      const renderedPrompt = await this._templateEngine.RenderTemplate(
        template,
        this.contentForRender(template),
        mergedData,
        undefined,
        undefined,
        AIPromptRunner.RenderOptions(params)
      );
      
      if (!renderedPrompt.Success) {
        throw new Error(`Failed to render template for prompt ${prompt.Name}: ${renderedPrompt.Message}`);
      }

      return renderedPrompt.Output;

    } catch (error) {
      if (error instanceof AIPromptTemplateBlockedError) throw error;
      this.logError(error, {
        category: 'PromptWithChildTemplatesRendering',
        prompt: prompt,
        metadata: {
          childPromptCount: params.childPrompts?.length || 0,
          templateId: prompt.TemplateID
        },
        maxErrorLength: params.maxErrorLength
      });
      throw error;
    }
  }

  /**
   * Selects the appropriate AI model based on prompt configuration and parameters.
   * Uses the unified BuildModelVendorCandidates method to create an ordered list of candidates,
   * then selects the first one with an available API key.
   */
  protected async selectModel(
    prompt: MJAIPromptEntityExtended,
    explicitModelId?: string,
    contextUser?: UserInfo,
    configurationId?: string,
    vendorId?: string,
    params?: AIPromptParams
  ): Promise<ModelSelectionResult> {
    // Declare variables outside try block for catch block access
    let configurationName: string | undefined;
    let configuration: MJAIConfigurationEntity | undefined;
    
    try {
      // Load AI Engine to access cached models and prompt models
      await AIEngine.Instance.Config(false, contextUser);

      // Determine selection strategy
      let selectionStrategy: 'Default' | 'Specific' | 'ByPower' = 'Default';
      if (explicitModelId) {
        selectionStrategy = 'Specific';
      } else if (prompt.SelectionStrategy === 'Specific') {
        selectionStrategy = 'Specific';
      } else if (prompt.SelectionStrategy === 'ByPower' || prompt.MinPowerRank != null) {
        selectionStrategy = 'ByPower';
      }

      // Get configuration info if provided
      if (configurationId) {
        configuration = AIEngine.Instance.ConfigurationsByID.get(NormalizeUUID(configurationId));
        configurationName = configuration?.Name;
      }

      // Build unified list of model-vendor candidates
      const candidates = this.BuildModelVendorCandidates(
        prompt,
        explicitModelId,
        configurationId,
        vendorId,
        params?.verbose
      );

      // Track all models considered for selection info
      const modelsConsidered: Array<{
        model: MJAIModelEntityExtended;
        vendor?: MJAIVendorEntity;
        /** The provider implementation, e.g. `OpenRouterLLM`. See SummarizeDriverClasses. */
        driverClass?: string;
        priority: number;
        available: boolean;
        unavailableReason?: string;
      }> = [];

      if (candidates.length === 0) {
        this.logError(`No suitable model candidates found for prompt ${prompt.Name}`, {
          category: 'ModelSelection',
          prompt: prompt,
          severity: 'critical',
          maxErrorLength: params?.maxErrorLength
        });
        return {
          model: null,
          vendorDriverClass: undefined,
          vendorApiName: undefined,
          vendorSupportsEffortLevel: undefined,
          allCandidates: [],
          selectionInfo: this.createSelectionInfo({
            aiConfiguration: configuration,
            modelsConsidered: [],
            modelSelected: undefined as any, // Type requirement, but null model means no selection
            selectionReason: 'No suitable model candidates found',
            fallbackUsed: false,
            selectionStrategy
          })
        };
      }

      // this.logStatus(`🔍 Found ${candidates.length} model-vendor candidates for prompt ${prompt.Name}`, true, params);

      // if (candidates.length <= 5) {
      //   candidates.forEach((c, i) => {
      //     this.logStatus(`   ${i + 1}. ${c.model.Name} via ${c.vendorName || 'default'} (${c.driverClass}) - Priority: ${c.priority}${c.isPreferredVendor ? ' [PREFERRED]' : ''}`, true, params);
      //   });
      // }

      // Select the first candidate with available credentials and track all attempts
      const { selected, consideredModels, credentialAvailability } = await this.selectModelWithAPIKeyTracked(candidates, prompt.ID, params, prompt);

      // Merge considered models into our tracking
      modelsConsidered.push(...consideredModels);

      if (!selected) {
        // No models with API keys found
        return {
          model: null,
          vendorDriverClass: undefined,
          vendorApiName: undefined,
          vendorSupportsEffortLevel: undefined,
          modelEffortLevel: undefined,
          allCandidates: candidates,
          credentialAvailability,
          selectionInfo: this.createSelectionInfo({
            aiConfiguration: configuration,
            modelsConsidered,
            modelSelected: undefined as any, // Type requirement, but null model means no selection
            selectionReason: 'No API keys found for any model-vendor combination',
            fallbackUsed: false,
            selectionStrategy
          })
        };
      }


      // Determine selection reason
      let selectionReason = `Selected ${selected.model.Name} via ${selected.vendorName || 'default vendor'}`;
      if (selected.source === 'explicit') {
        selectionReason = `Explicitly requested model ${selected.model.Name}`;
      } else if (selected.source === 'prompt-model') {
        selectionReason = `Selected from prompt-specific models (priority: ${selected.priority})`;
      } else if (selected.source === 'model-type') {
        selectionReason = `Selected based on model type filtering`;
      } else if (selected.source === 'power-rank') {
        selectionReason = `Selected by power rank (${selected.model.PowerRank || 0})`;
      } else if (selected.source === 'power-match-fallback') {
        selectionReason = `Fallback: selected ${selected.model.Name} (PowerRank ${selected.model.PowerRank || 0}) as closest match to configured models' power level`;
      }

      if (selected.isPreferredVendor) {
        selectionReason += ' using preferred vendor';
      }

      // Check if fallback was used (not the first candidate)
      // A fallback: the top-ranked candidate had no credentials (not the row vendor serving the model it picked).
      const fallbackUsed = credentialAvailability.get(this.CandidateKey(candidates[0])) === false;

      // Get selected vendor entity
      let selectedVendor: MJAIVendorEntity | undefined;
      if (selected.vendorId) {
        selectedVendor = AIEngine.Instance.VendorsByID.get(NormalizeUUID(selected.vendorId));
      }

      return {
        model: selected.model,
        vendorDriverClass: selected.driverClass,
        vendorApiName: selected.apiName,
        vendorSupportsEffortLevel: selected.supportsEffortLevel,
        modelEffortLevel: selected.effortLevel, // Pass through model-specific effort level
        promptModelConfiguration: selected.promptModelConfiguration,
        allCandidates: candidates,
        credentialAvailability,
        selectionInfo: this.createSelectionInfo({
          aiConfiguration: configuration,
          modelsConsidered,
          modelSelected: selected.model,
          vendorSelected: selectedVendor,
          selectionReason,
          fallbackUsed,
          selectionStrategy
        })
      };
    } catch (error) {
      if (error instanceof AIPrivacyViolationError) {
        throw error;
      }
      this.logError(error, {
        category: 'ModelSelection',
        prompt: prompt,
        maxErrorLength: params?.maxErrorLength
      });
      return {
        model: null,
        vendorDriverClass: undefined,
        vendorApiName: undefined,
        vendorSupportsEffortLevel: undefined,
        modelEffortLevel: undefined,
        allCandidates: [],
        selectionInfo: this.createSelectionInfo({
          aiConfiguration: configuration,
          modelsConsidered: [],
          modelSelected: undefined as any, // Type requirement, but null model means no selection
          selectionReason: `Error during model selection: ${error.message}`,
          fallbackUsed: false,
          selectionStrategy: 'Default'
        })
      };
    }
  }

  /**
   * Creates a properly typed AIModelSelectionInfo instance.
   * TypeScript requires instantiating the class to get the getValidCandidates() method.
   */
  private createSelectionInfo(data: {
    aiConfiguration?: MJAIConfigurationEntity;
    modelsConsidered: Array<{
      model: MJAIModelEntityExtended;
      vendor?: MJAIVendorEntity;
      /** The provider implementation, e.g. `OpenRouterLLM`. See SummarizeDriverClasses. */
      driverClass?: string;
      priority: number;
      available: boolean;
      unavailableReason?: string;
    }>;
    modelSelected: MJAIModelEntityExtended;
    vendorSelected?: MJAIVendorEntity;
    selectionReason: string;
    fallbackUsed: boolean;
    selectionStrategy?: 'Default' | 'Specific' | 'ByPower';
  }): AIModelSelectionInfo {
    const info = new AIModelSelectionInfo();
    Object.assign(info, data);
    return info;
  }

  /**
   * Enhanced version of selectModelWithAPIKey that tracks all considered models
   * for model selection reporting. Uses the hierarchical credential resolution
   * system to check for available credentials.
   *
   * @param candidates - Ordered array of model-vendor candidates
   * @param promptId - The prompt ID for credential resolution
   * @param params - Optional prompt parameters for verbose logging and credential override
   * @returns Object containing selected candidate and all considered models
   */
  private async selectModelWithAPIKeyTracked(
    candidates: ModelVendorCandidate[],
    promptId: string,
    params?: AIPromptParams,
    prompt?: MJAIPromptEntityExtended
  ): Promise<{
    selected: ModelVendorCandidate | null;
    consideredModels: Array<{
      model: MJAIModelEntityExtended;
      vendor?: MJAIVendorEntity;
      /** The provider implementation, e.g. `OpenRouterLLM`. See SummarizeDriverClasses. */
      driverClass?: string;
      priority: number;
      available: boolean;
      unavailableReason?: string;
    }>;
    /**
     * The credential-availability cache built while probing candidates, keyed by
     * `driverClass:modelId:vendorId`. Returned so callers (failover) can reuse these probes
     * rather than recomputing them. Contains only the candidates actually evaluated — the
     * short-circuited tail is absent (see the DECISION note below).
     */
    credentialAvailability: Map<string, boolean>;
  }> {
    const forceFullEval = params?.forceFullModelEvaluation === true;
    const effectivePrivacyReq = this.ResolveEffectivePrivacyRequirementForRun(prompt ?? params?.prompt, params);
    const hasVendorAddOnFeatures = this.DetectVendorAddOnFeatures(params);
    const privacyEvaluations = new Map<string, CandidatePrivacyEvaluation>();
    const rawCredentialAvailability = new Map<string, boolean>();

    const { Candidate: selectedCandidate, CredentialAvailability: selectionProbeMap } = this.SelectCandidate(
      candidates,
      c => {
        const key = this.CandidateKey(c);
        const hasCreds = this.HasCredentialsAvailable(c.driverClass, promptId, c.model.ID, c.vendorId, params);
        rawCredentialAvailability.set(key, hasCreds);
        if (!hasCreds) {
          return false;
        }
        if (effectivePrivacyReq) {
          const evalResult = this.EvaluateCandidatePrivacy(c, promptId, params, effectivePrivacyReq, undefined, hasVendorAddOnFeatures);
          privacyEvaluations.set(key, evalResult);
          return evalResult.Allowed;
        }
        return true;
      },
      forceFullEval
    );

    const consideredModels = candidates.map(candidate => {
      const key = this.CandidateKey(candidate);
      const available = selectionProbeMap.get(key);
      const privacyEval = privacyEvaluations.get(key);
      let unavailableReason: string | undefined;
      if (available === undefined) {
        unavailableReason = AIPromptRunner.NOT_EVALUATED_REASON;
      } else if (!available) {
        if (privacyEval && !privacyEval.Allowed && effectivePrivacyReq) {
          const detail = privacyEval.Failures.map(f => `${f.Field} (required ${f.Required}, actual ${f.Actual})`).join('; ');
          unavailableReason = `Refused by privacy requirement "${effectivePrivacyReq.DisplayName}": ${detail}`;
        } else {
          unavailableReason = `No credentials configured for driver ${candidate.driverClass}`;
        }
      }
      return {
        model: candidate.model,
        vendor: candidate.vendorId ? AIEngine.Instance.VendorsByID.get(NormalizeUUID(candidate.vendorId)) : undefined,
        driverClass: candidate.driverClass,
        priority: candidate.priority,
        available: available === true,
        unavailableReason
      };
    });

    // Fail closed immediately if a privacy requirement is active and rejected all credentialed candidates!
    if (!selectedCandidate && effectivePrivacyReq) {
      const rejected = [...privacyEvaluations.values()].filter(e => !e.Allowed);
      if (rejected.length > 0) {
        throw new AIPrivacyViolationError(effectivePrivacyReq, rejected, 'model selection');
      }
    }

    // Preserve raw credential availability for failover (failover runs Check #2 privacy independently)
    const credentialCache = effectivePrivacyReq ? rawCredentialAvailability : selectionProbeMap;

    if (selectedCandidate) {
      const validCount = consideredModels.filter(m => m.available).length;
      this.logStatus(`   Selected model ${selectedCandidate.model.Name} with ${selectedCandidate.vendorName || 'default'} vendor (driver: ${selectedCandidate.driverClass})`, true);
      if (selectedCandidate.isPreferredVendor) {
        this.logStatus(`   Using preferred vendor${selectedCandidate.vendorId ? ` (${selectedCandidate.vendorName})` : ''}`, true, params);
      }
      this.logStatus(`   Found ${validCount} valid candidate(s) out of ${candidates.length} total`, true, params);
    } else {
      // Log what we tried
      const triedSummary = candidates.slice(0, 5).map(c =>
        `${c.model.Name}/${c.vendorName || 'default'}(${c.driverClass})`
      ).join(', ');

      this.logError(`No credentials found for any model-vendor combination. Tried: ${triedSummary}${candidates.length > 5 ? `... (${candidates.length} total)` : ''}`, {
        category: 'CredentialValidation',
        severity: 'critical',
        metadata: {
          candidatesChecked: candidates.length,
          modelsChecked: consideredModels.length
        },
        maxErrorLength: params?.maxErrorLength
      });
    }

    return { selected: selectedCandidate, consideredModels, credentialAvailability: credentialCache };
  }

  /**
   * Builds a descriptive error message when no model could be selected for a prompt.
   *
   * The body lives in `no-model-found-message.ts` so it can be tested directly — as a private
   * method its only coverage was a re-implementation of it in the test file, which asserted
   * against its own copy rather than this code.
   */
  private buildNoModelFoundMessage(promptName: string, selectionInfo?: AIModelSelectionInfo, credentialScope?: AICredentialScope): string {
    const platformAllowed = CredentialScopeAllows(credentialScope, 'Environment') || CredentialScopeAllows(credentialScope, 'PlatformCredential');
    return BuildNoModelFoundMessage(
      promptName,
      selectionInfo,
      credentialScope ? { Name: credentialScope, PlatformAllowed: platformAllowed } : undefined
    );
  }

  /** Subclasses may reject a template, including its selected content, before evaluation. */
  protected CanRenderTemplate(_template: MJTemplateEntityExtended, _content: MJTemplateContentEntity): boolean {
    return true;
  }

  /** Select and check the same row after all asynchronous data resolution, immediately before rendering. */
  private contentForRender(template: MJTemplateEntityExtended): MJTemplateContentEntity {
    const content = template.GetHighestPriorityContent();
    if (!content) throw new Error(`No content found for template ${template.Name}`);
    if (!this.CanRenderTemplate(template, content)) throw new AIPromptTemplateBlockedError('Template blocked by the prompt runner.');
    return content;
  }

  private isSecondaryTemplateProvider(provider?: IMetadataProvider | null): boolean {
    const effectiveProvider = provider ?? this._provider;
    if (!effectiveProvider) {
      return false;
    }
    // Opus R13-H1: compare against TemplateEngineBase.Instance (which owns ProviderToUse), not TemplateEngineServer.
    return (
      IsSecondaryProviderRelativeToEngine(TemplateEngineBase.Instance, effectiveProvider) ||
      IsSecondaryProviderRelativeToEngine(AIEngine.Instance, effectiveProvider)
    );
  }

  private async renderSecondaryExpandedTemplate(
    loaded: ExpandedSecondaryProviderTemplate,
    promptName: string,
    params: AIPromptParams,
    childTemplates?: Record<string, string>,
  ): Promise<TemplateRenderResult> {
    // Astra R14-M2 / R15-M5: Enforce the exact same CanRenderTemplate authorization hook as primary rendering,
    // supplying a complete template policy object carrying Content + Params arrays.
    if (
      !this.CanRenderTemplate(
        BuildSecondaryTemplatePolicyEntity(loaded),
        loaded.ContentRecord as unknown as MJTemplateContentEntity,
      )
    ) {
      throw new AIPromptTemplateBlockedError('Template blocked by the prompt runner.');
    }
    const systemPlaceholders = await SystemPlaceholderManager.resolveAllPlaceholders(params);
    const rawData: Record<string, unknown> = {
      ...systemPlaceholders,
      ...(params.data as Record<string, unknown> | undefined),
      ...(childTemplates ?? {}),
      ...(params.templateData as Record<string, unknown> | undefined),
    };
    const mergedData = ApplySecondaryTemplateParamDefaults(loaded.Params, loaded.ContentRecord.ID, rawData);
    EnsureSecondaryTemplateNunjucksReady(this._templateEngine);
    const renderResult = await this._templateEngine.RenderTemplateSimple(
      loaded.ExpandedText,
      mergedData,
      AIPromptRunner.RenderOptions(params),
    );
    if (!renderResult.Success) {
      return renderResult;
    }
    if (typeof renderResult.Output !== 'string') {
      return {
        Success: false,
        Output: '',
        Message: `Secondary-provider template rendering for prompt '${promptName}' produced non-string output.`,
      };
    }
    return renderResult;
  }

  /**
   * Renders the prompt template with provided data
   */
  private async renderPromptTemplate(
    template: MJTemplateEntityExtended,
    params: AIPromptParams
  ): Promise<TemplateRenderResult> {
    try {
      // Resolve system placeholders with full params context
      const systemPlaceholders = await SystemPlaceholderManager.resolveAllPlaceholders(params);

      // Merge data contexts with system placeholders having lowest priority
      const mergedData = { 
        ...systemPlaceholders,     // System placeholders first (lowest priority)
        ...params.data,            // User data overrides system placeholders
        ...params.templateData     // Template data has highest priority
      };

      //LogStatus(`🔧 Rendering template '${template.Name}' with ${Object.keys(systemPlaceholders).length} system placeholders`);

      // Render the template with validation **downgraded to warnings**.
      // The previous default (SkipValidation=false) hard-failed on any
      // declared-required template param that wasn't supplied — including
      // the surprising case where a system placeholder like `_OUTPUT_EXAMPLE`
      // resolves to `''` for prompts that don't define an OutputExample
      // (ValidateTemplateInput treats trim-empty strings as "not provided").
      // That made "render failure" the dominant failure mode for any prompt
      // that referenced a system placeholder it didn't populate, which is
      // an authoring trap rather than a real correctness issue.
      //
      // With SkipValidation=true + SuppressWarnings=false, missing required
      // params produce a server-side warning log but rendering proceeds —
      // nunjucks itself substitutes empty for undefined data, which is
      // almost always what the author meant. If real param validation is
      // needed (e.g., catching typos at template-author time), it should
      // live in the authoring tools, not in the runtime render path.
      return await this._templateEngine.RenderTemplate(template, this.contentForRender(template), mergedData, true, false, AIPromptRunner.RenderOptions(params));
    } catch (error) {
      if (error instanceof AIPromptTemplateBlockedError) throw error;
      this.logError(error, {
        category: 'TemplateRendering',
        metadata: {
          templateId: template.ID,
          templateName: template.Name,
          hasChildPrompts: !!params.childPrompts?.length
        },
        maxErrorLength: params.maxErrorLength
      });
      throw error;
    }
  }

  /**
   * Executes the AI model with failover support
   * 
   * @remarks
   * This method wraps the core executeModel functionality with intelligent failover
   * capabilities. It will attempt to execute with different models/vendors according
   * to the configured failover strategy when errors occur.
   * 
   * Candidates come from model selection (`allCandidates`), already filtered to the prompt's
   * model type by ID. When failover applies, the loop itself is
   * {@link BaseModelRunner.ExecuteWithFailover}: this method supplies the chat call on each candidate
   * (`executeModel` with that candidate's model, vendor, driver, effort level and prompt-model
   * configuration) and the final error result (`createFailoverErrorResult`). The base records
   * failover success or failure on the prompt run.
   */
  protected async executeModelWithFailover(
    model: MJAIModelEntityExtended,
    renderedPrompt: string,
    prompt: MJAIPromptEntityExtended,
    params: AIPromptParams,
    vendorId: string | null,
    conversationMessages?: ChatMessage[],
    templateMessageRole: TemplateMessageRole = 'system',
    cancellationToken?: AbortSignal,
    allCandidates?: ModelVendorCandidate[],
    promptRun?: MJAIPromptRunEntityExtended,
    vendorDriverClass?: string,
    vendorApiName?: string,
    vendorSupportsEffortLevel?: boolean,
    modelEffortLevel?: number,
    credentialAvailability?: Map<string, boolean>,
    promptModelConfiguration?: AIPromptConfiguration | null
  ): Promise<ChatResult> {
    // Get failover configuration (used for errorScope filtering)
    const failoverConfig = this.getFailoverConfiguration(prompt);

    // If no candidates provided or failover disabled, execute normally with first model. A returned
    // result carries its own tool-calling decision; a thrown error carries the one executeModel
    // tagged it with.
    if (!allCandidates || allCandidates.length === 0 || failoverConfig.strategy === 'None') {
      return this.executeModel(
        model, renderedPrompt, prompt, params, vendorId,
        conversationMessages, templateMessageRole, cancellationToken,
        vendorDriverClass, vendorApiName, vendorSupportsEffortLevel, modelEffortLevel,
        promptModelConfiguration
      );
    }

    // The tool-calling decision of the latest attempt. The error result built after the last
    // candidate fails is a new object, so without this it would record no ToolCallingMode.
    let lastDecision: NativeToolCallingDecision | undefined;
    return this.ExecuteWithFailover(
      prompt,
      params,
      allCandidates,
      failoverConfig,
      async (candidate) => {
        lastDecision = undefined;
        try {
          const result = await this.executeModel(
            candidate.model,
            renderedPrompt,
            prompt,
            params,
            candidate.vendorId || null,
            conversationMessages,
            templateMessageRole,
            cancellationToken,
            candidate.driverClass,
            candidate.apiName,
            candidate.supportsEffortLevel,
            candidate.effortLevel,
            candidate.promptModelConfiguration
          );
          lastDecision = GetToolCallingDecision(result);
          return result;
        } catch (error) {
          lastDecision = error instanceof Error ? GetToolCallingDecision(error) : undefined;
          throw error;
        }
      },
      (lastError, failoverAttempts) => {
        const errorResult = this.createFailoverErrorResult(lastError, failoverAttempts);
        if (lastDecision) {
          RecordToolCallingDecision(errorResult, lastDecision);
        }
        return errorResult;
      },
      promptRun,
      credentialAvailability
    );
  }

  /**
   * Creates an error result for failed failover attempts
   */
  private createFailoverErrorResult(lastError: Error | null, failoverAttempts: FailoverAttempt[]): ChatResult {
    const startTime = new Date();
    const endTime = new Date();

    // Check if this is a ContextLengthExceeded error - if so, mark as Fatal
    const hasContextLengthError = failoverAttempts.some(a =>
      a.errorType === 'ContextLengthExceeded' ||
      ErrorAnalyzer.analyzeError(a.error).errorType === 'ContextLengthExceeded'
    );

    // If ContextLengthExceeded and all failover attempts failed, this is fatal
    let errorInfo: AIErrorInfo | undefined;
    if (lastError) {
      errorInfo = ErrorAnalyzer.analyzeError(lastError);
      // Override severity to Fatal if context length exceeded and no larger models exist
      if (hasContextLengthError && errorInfo.errorType === 'ContextLengthExceeded') {
        errorInfo.severity = 'Fatal';
      }
    }

    return {
      success: false,
      startTime: startTime,
      endTime: endTime,
      errorMessage: lastError?.message || 'Unknown error',
      exception: lastError,
      errorInfo: errorInfo,
      statusText: this.IsCallerCancellation(errorInfo) ? 'Cancelled' : `Failover failed after ${failoverAttempts.length} attempts`,
      timeElapsed: endTime.getTime() - startTime.getTime(),
      data: null
    };
  }

  /**
   * Executes the AI model with the rendered prompt.
   *
   * `protected` so the parallel coordinator subclass reuses this exact code path — credential
   * resolution, driver selection, ChatParams construction, prefill, media handling, and streaming
   * all live here ONCE. Do not duplicate this logic elsewhere.
   */
  /**
   * Resolves the native tool-calling gate for THIS (model, vendor) and, when it opens, copies the
   * caller's ephemeral tool surface onto the outgoing request.
   *
   * Called per model call rather than once per run: failover can move the run to a different
   * (model, vendor) whose capability differs, and a decision made before failover would be wrong.
   *
   * @param chatParams The request being assembled (mutated in place)
   * @param prompt The prompt being run — supplies the prompt-layer configuration bag
   * @param params The caller's params — supplies the tool declarations, if any
   * @param model The selected model
   * @param vendorId The selected vendor (`MJ: AI Vendors` ID), or null
   * @param promptModelConfiguration The selected candidate's `AIPromptModel` bag, when it came from one
   */
  /**
   * Resolves the native tool-calling gate WITHOUT touching a request.
   *
   * Split out because the answer is needed twice and must be the same both times: once before the
   * template renders — the loop template drops its action catalog and the `'Actions'` step type
   * when native mode is on (plan §8.4), and it can only do that truthfully if it knows the real
   * decision rather than the caller's intent — and once when the request is assembled.
   *
   * Never throws: the gate is an opt-in enhancement and must not be able to fail a run that would
   * otherwise succeed, so any configuration problem resolves to the path that has always worked.
   */
  public ResolveNativeToolCallingDecision(
    prompt: MJAIPromptEntityExtended,
    params: AIPromptParams,
    model: MJAIModelEntityExtended,
    vendorId: string | null,
    promptModelConfiguration?: AIPromptConfiguration | null
  ): NativeToolCallingDecision {
    try {
      return ResolveNativeToolCalling({
        catalogConfiguration: this.catalogConfigurationFor(model, vendorId),
        promptConfiguration: this.ResolveEffectivePromptConfiguration(prompt, params),
        promptModelConfiguration,
        // Action tools and control-flow tools are counted separately: under the hybrid the control
        // tools are stripped, so on their own they must not open the gate (spec §5).
        toolsProvided: (params.tools ?? []).some((t) => !(params.controlFlowToolNames ?? []).includes(t.name)),
        controlToolsProvided: (params.tools ?? []).some((t) => (params.controlFlowToolNames ?? []).includes(t.name))
      });
    } catch (error) {
      console.warn(
        `AIPromptRunner: could not resolve the native tool-calling gate for prompt "${prompt.Name}" ` +
        `on model "${model.Name}" — defaulting to the envelope path.`,
        error
      );
      return { useNativeTools: false, mode: 'Envelope', controlFlow: 'envelope', toolResults: false };
    }
  }


  /**
   * The prompt layer of the native tool-calling cascade, with a hierarchical run's child prompt
   * merged over its parent.
   *
   * An agent runs its agent type's system prompt as `prompt` and its own prompt as the first
   * child, so the parent's bag alone describes the agent TYPE, not the agent. Native tool calling
   * is a property of the agent's own prompt, so the child's bag sits between the parent and the
   * selected `AIPromptModel` row: parent → child → row. The merge is per key, so an explicit value
   * in the child (including `false`) overrides the parent, and an absent key inherits.
   *
   * @param prompt The prompt being run (the parent on a hierarchical run)
   * @param params The caller's params — supplies the child prompts, if any
   * @returns The merged prompt configuration, or null when neither layer sets one
   */
  protected ResolveEffectivePromptConfiguration(
    prompt: MJAIPromptEntityExtended,
    params: AIPromptParams
  ): AIPromptConfiguration | null {
    const childPrompt = params.childPrompts?.[0]?.childPrompt?.prompt;
    return ResolveEffectiveModelConfiguration(
      prompt.PromptConfigurationObject ?? null,
      childPrompt?.PromptConfigurationObject ?? null
    );
  }

  /**
   * Returns the template data with `_NATIVE_TOOL_CALLING` and `_NATIVE_CONTROL_FLOW` set.
   *
   * With a decision, both carry the gate's real answer. Without one (a run that declares no tools),
   * they are set to the envelope path's values unless the caller already supplied them. The Loop
   * system prompt reads both unconditionally, so template parameter extraction marks them required,
   * and a run that left them unset failed to render.
   *
   * @param data The caller's template data, if any
   * @param decision The resolved native tool-calling decision, or null when no tools were declared
   */
  protected ApplyNativeTemplateFlags(
    data: Record<string, unknown> | undefined,
    decision: NativeToolCallingDecision | null
  ): Record<string, unknown> {
    const current = data ?? {};
    if (decision) {
      return {
        ...current,
        _NATIVE_TOOL_CALLING: decision.useNativeTools,
        // The template renders the implicit-mode section only when this is the gate's REAL answer.
        _NATIVE_CONTROL_FLOW: decision.controlFlow
      };
    }
    return {
      ...current,
      _NATIVE_TOOL_CALLING: current._NATIVE_TOOL_CALLING ?? false,
      _NATIVE_CONTROL_FLOW: current._NATIVE_CONTROL_FLOW ?? 'envelope'
    };
  }

  /**
   * Sets the native tool-calling flags from this attempt's decision, then lets the caller re-render
   * anything it rendered from the data before a model was selected ({@link AIPromptParams.OnTemplateDataFinalized}).
   */
  private async finalizeTemplateData(params: AIPromptParams, nativeDecision: NativeToolCallingDecision | null): Promise<void> {
    params.data = this.ApplyNativeTemplateFlags(params.data, nativeDecision);
    if (params.OnTemplateDataFinalized) {
      await params.OnTemplateDataFinalized(params);
    }
  }

  /**
   * Remembers how to render this request's template again with different template data, so a
   * failover attempt whose native decision differs from the one the template was rendered for can
   * get a prompt that matches what it actually sends (see {@link rerenderForNativeDecision}).
   */
  private registerNativeRerender(params: AIPromptParams, render: (data: Record<string, unknown>) => Promise<string>): void {
    AIPromptRunner._nativeRerenderers.set(params, render);
  }

  /** Lets a copy of the params re-render the template the original registered — for the parallel path's per-task copies. */
  protected ShareNativeRerender(original: AIPromptParams, copy: AIPromptParams): void {
    const render = AIPromptRunner._nativeRerenderers.get(original);
    if (render) {
      AIPromptRunner._nativeRerenderers.set(copy, render);
    }
  }

  /** A copy of the params with other template data — the original is shared with parallel attempts and must not change. */
  private withPromptData(params: AIPromptParams, data: Record<string, unknown>): AIPromptParams {
    return Object.assign(Object.create(Object.getPrototypeOf(params)) as AIPromptParams, params, { data });
  }

  /**
   * The prompt text for this attempt's native decision.
   *
   * The template's native wording is set once, from the first candidate's decision. Failover
   * re-resolves the decision per attempt, so an attempt can land on a model on another path —
   * envelope after native, or hybrid after implicit — and would otherwise be taught a protocol it
   * is not being asked to use. When the decision differs from the one the template was rendered
   * for, the template is rendered again for this attempt; otherwise the text is returned as is.
   */
  private async rerenderForNativeDecision(renderedPrompt: string, chatParams: ChatParams, params: AIPromptParams, model: MJAIModelEntityExtended): Promise<string> {
    const decision = GetToolCallingDecision(chatParams);
    // A prompt rendered without the native flags (no agent-type system prompt) has no native
    // wording to correct, whatever the decision.
    if (!decision || params.data?._NATIVE_TOOL_CALLING === undefined) {
      return renderedPrompt;
    }
    const renderedNative = params.data?._NATIVE_TOOL_CALLING === true;
    const renderedFlow = params.data?._NATIVE_CONTROL_FLOW ?? 'envelope';
    if (renderedNative === decision.useNativeTools && (!decision.useNativeTools || renderedFlow === decision.controlFlow)) {
      return renderedPrompt;
    }
    this.logStatus(`   Re-rendering the prompt for ${model.Name}: its tool-calling path (${decision.mode}) differs from the one the prompt was rendered for`, true, params);
    return this.rerenderOrKeep(renderedPrompt, params, this.ApplyNativeTemplateFlags(params.data, decision));
  }

  /**
   * The template rendered again with `data`, or `renderedPrompt` unchanged when the request
   * registered no renderer or the render fails. A failed re-render is the template's problem, not
   * the model's: the attempt goes ahead with the text it already had, and the error is logged.
   */
  private async rerenderOrKeep(renderedPrompt: string, params: AIPromptParams, data: Record<string, unknown>): Promise<string> {
    const render = AIPromptRunner._nativeRerenderers.get(params);
    if (!render) {
      return renderedPrompt;
    }
    try {
      return await render(data);
    } catch (error) {
      LogError(`AIPromptRunner: re-rendering the prompt failed; sending the prompt as first rendered`, null, error);
      return renderedPrompt;
    }
  }

  /**
   * Swaps the rendered prompt inside an already-built message array, keeping anything appended to
   * it (the prefill fallback instruction). Returns the messages unchanged when the prompt is not found.
   */
  private replaceRenderedPrompt(messages: ChatMessage[], from: string, to: string): ChatMessage[] {
    const at = messages.findIndex((m) => typeof m.content === 'string' && m.content.startsWith(from));
    if (at < 0 || from === to) {
      return messages;
    }
    const copy = [...messages];
    copy[at] = { ...copy[at], content: to + (copy[at].content as string).slice(from.length) };
    return copy;
  }

  /** The prompt run's `Messages` for a result whose attempt sent a re-rendered prompt, or undefined. */
  protected RerenderedMessagesFor(result: ChatResult): string | undefined {
    return AIPromptRunner._rerenderedMessages.get(result);
  }

  /** Records, for the prompt run, the messages an attempt sent when its prompt was rendered again. */
  private recordRerenderedMessages(result: ChatResult, prompt: MJAIPromptEntityExtended, params: AIPromptParams, model: MJAIModelEntityExtended, vendorId: string | null, renderedPrompt: string): void {
    const json = this.storedMessagesJSON(prompt, params, model, renderedPrompt, vendorId ?? undefined);
    if (json) {
      AIPromptRunner._rerenderedMessages.set(result, json);
    }
  }

  /** @deprecated Use {@link ResolveNativeToolCallingDecision}. */
  public resolveNativeToolCallingDecision(
    prompt: MJAIPromptEntityExtended,
    params: AIPromptParams,
    model: MJAIModelEntityExtended,
    vendorId: string | null,
    promptModelConfiguration?: AIPromptConfiguration | null
  ): NativeToolCallingDecision {
    return this.ResolveNativeToolCallingDecision(prompt, params, model, vendorId, promptModelConfiguration);
  }

  /**
   * The merged catalog configuration for the selected model on the selected vendor.
   *
   * Must resolve the INFERENCE PROVIDER row, not the Model Developer row: most models carry two
   * AIModelVendor rows for the same VendorID, and ModelVendors has no guaranteed order. Picking the
   * developer row merges an empty config layer and silently drops any per-serving-path LLM.* knob
   * (notably the SupportsNativeToolCalling kill switch).
   */
  private catalogConfigurationFor(model: MJAIModelEntityExtended, vendorId: string | null): AIModelConfiguration | null {
    return AIEngine.Instance.GetEffectiveModelConfiguration(
      model.ID,
      vendorId
        ? model.ModelVendors?.find(mv => UUIDsEqual(mv.VendorID, vendorId)
            && mv.Status === 'Active' && this.IsInferenceProvider(mv))?.ID
        : undefined
    );
  }

  private applyNativeToolCalling(
    chatParams: ChatParams,
    prompt: MJAIPromptEntityExtended,
    params: AIPromptParams,
    model: MJAIModelEntityExtended,
    vendorId: string | null,
    promptModelConfiguration?: AIPromptConfiguration | null
  ): void {
    const decision: NativeToolCallingDecision =
      this.ResolveNativeToolCallingDecision(prompt, params, model, vendorId, promptModelConfiguration);

    if (decision.warning) {
      console.warn(
        `AIPromptRunner: ${decision.warning} (prompt "${prompt.Name}", model "${model.Name}"` +
        `${vendorId ? `, vendor ${vendorId}` : ''})`
      );
    }

    if (decision.useNativeTools) {
      const control = new Set(params.controlFlowToolNames ?? []);
      // Under the hybrid the control tools are stripped: that model's control flow is the envelope,
      // and offering it ask_user or a sub-agent tool would be a protocol it was never told about.
      chatParams.tools = decision.controlFlow === 'implicit'
        ? params.tools
        : params.tools?.filter((t) => !control.has(t.name));
      const catalogConfiguration = this.catalogConfigurationFor(model, vendorId);
      chatParams.toolChoice = ResolveToolChoiceForRequest(params.toolChoice, chatParams.tools, catalogConfiguration);
      chatParams.parallelToolCalls = params.parallelToolCalls;
      if (catalogConfiguration?.LLM?.ChatCompletionsToolsRequireNoReasoning === true) {
        chatParams.toolsRequireNoReasoning = true;
      }
      // Under NativeImplicit control flow, the model answers directly in natural-language prose or
      // invokes native tools rather than returning a JSON envelope. Clear any JSON responseFormat
      // (including one inherited from modelSelectionPrompt) so providers do not force JSON output
      // or reject combining tools with JSON mode.
      if (decision.controlFlow === 'implicit' && chatParams.responseFormat === 'JSON') {
        chatParams.responseFormat = undefined;
      }
    }

    // Recorded even on the envelope path, so a run is always attributable to a path. The whole
    // decision travels so the agent loop can read `toolResults` off the result later.
    RecordToolCallingDecision(chatParams, decision);
  }

  /**
   * Whether an error ended a prompt run because the caller cancelled it: the caller's token is aborted,
   * or the error is classified as a cancellation.
   */
  private isCancellation(error: Error, params: AIPromptParams): boolean {
    return params.cancellationToken?.aborted === true || this.IsCallerCancellation(ErrorAnalyzer.analyzeError(error));
  }

  /**
   * Whether a failed result failed for a TOOLS-specific reason, and so is worth one retry with the
   * declarations stripped.
   *
   * Deliberately narrow. A rate limit, a context-length error or a network failure has nothing to do
   * with tools, and retrying those here would burn the fallback and mask the real cause from the
   * existing retry/failover logic — which already handles them properly.
   *
   * @param result The result of a native-mode call
   * @returns true when the failure looks tool-related
   */
  private isToolSpecificFailure(result: ChatResult): boolean {
    if (result.success) {
      return false;
    }
    // A cancellation is the caller's decision, never a tool problem.
    if (this.IsCallerCancellation(result.errorInfo)) {
      return false;
    }
    return this.isToolEligibleError(result.errorInfo)
      && this.isToolSpecificFailureText(`${result.errorMessage ?? ''} ${result.statusText ?? ''}`);
  }

  /**
   * Whether the provider's error could be a rejected tools payload.
   *
   * A 400 or 422 is a request error whatever the classifier made of its text: the classifier reads
   * keywords such as "balance" or "timeout" before the status, and a schema rejection quoting a
   * `Get_Account_Balance` tool or a `TimeoutMS` property would otherwise pass as a credit or network
   * failure. Without one of those statuses, only the classifications that are never about the
   * tools payload — a rate limit, an authentication failure, a cancellation, a context-length
   * error — are ruled out. An error with no classification is judged by its text alone.
   */
  private isToolEligibleError(errorInfo: AIErrorInfo | undefined): boolean {
    if (!errorInfo) {
      return true;
    }
    if (errorInfo.httpStatusCode === 400 || errorInfo.httpStatusCode === 422) {
      return true;
    }
    return !AIPromptRunner.TOOL_INELIGIBLE_ERROR_TYPES.includes(errorInfo.errorType);
  }

  private nestedPromptScope(params: AIPromptParams) {
    const scope = PickPromptExecutionScope(params);
    const effectiveProvider = this.resolveEffectiveProvider(params);
    const scoped = effectiveProvider && !scope.provider ? { ...scope, provider: effectiveProvider } : scope;
    const policy = ConfiguredPIIPolicy(params);
    return policy ? { ...scoped, piiPolicy: policy } : scoped;
  }

  /** Include a native assistant prefill in the same detection batch as the message history. */
  private async protectChatParams(chat: ChatParams, interceptor: PIIEgressInterceptor): Promise<ChatResult | null> {
    if (interceptor.SkipOutboundScrubbing) return null;
    const messages = chat.messages.slice();
    if (chat.assistantPrefill) messages.push({ role: 'assistant', content: chat.assistantPrefill });
    const output = await interceptor.ScrubOutboundChatMessages(messages);
    if (output.Blocked) return PIIEgressInterceptor.Failure(output);
    if (chat.assistantPrefill) {
      const prefill = output.Messages.pop()?.content;
      if (typeof prefill !== 'string') throw new PIIEgressError();
      chat.assistantPrefill = prefill;
    }
    chat.messages = output.Messages;
    return null;
  }

  /**
   * Retries a native call once on today's exact path, with the tool declarations stripped.
   *
   * The retry reuses the SAME execution bound rather than opening a fresh one, so the two attempts
   * share one timeout budget. That is deliberate: the bound exists to cap how long a single model
   * call may take from the caller's point of view, and a fallback is still that one call. It does
   * mean a native attempt that burned most of the budget leaves the retry little — but the
   * alternative, silently doubling the caller's timeout, is worse.
   *
   * @param reason What the provider said, for the warning — a misconfiguration should be visible
   */
  private async retryWithToolsStripped(
    llm: BaseLLM,
    chatParams: ChatParams,
    executionBound: ExecutionBound,
    model: MJAIModelEntityExtended,
    vendorId: string | null,
    prompt: MJAIPromptEntityExtended,
    reason: string,
    params: AIPromptParams,
    renderedPrompt: string,
    firstRenderedPrompt: string,
    interceptor?: PIIEgressInterceptor | null,
    originalMessages?: ChatMessage[],
    flushStreamingBuffer?: () => void
  ): Promise<ChatResult> {
    console.warn(
      `AIPromptRunner: native tool calling failed on ${model.Name}${vendorId ? ` (vendor ${vendorId})` : ''} ` +
      `for prompt "${prompt.Name}" — retrying once on the envelope path with tools stripped. ` +
      `Provider error: ${reason}`
    );
    chatParams.tools = undefined;
    chatParams.toolChoice = undefined;
    chatParams.parallelToolCalls = undefined;
    // Restore the envelope responseFormat if NativeImplicit cleared it when tools were attached.
    const fallbackResponseFormat = this.resolveEffectiveResponseFormat(
      prompt.ResponseFormat,
      params.additionalParameters,
      params.modelSelectionPrompt?.ResponseFormat,
    );
    if (fallbackResponseFormat) {
      chatParams.responseFormat = fallbackResponseFormat as typeof prompt.ResponseFormat;
    }
    // A history that already holds native turns — the assistant's call turn, the tool-result turn —
    // is refused once the declarations are gone (Gemini also polices their order), so the retry
    // would fail for a second, different reason and the loop would burn its remaining attempts on
    // the same request. Show the retry what the envelope path has always
    // shown: the calls' prose, and each result as an "[Action Result]" user message.
    chatParams.messages = EncodeToolTurnsAsText(originalMessages ?? chatParams.messages);
    // The prompt was rendered for native tools — no action catalog, "call the tool" wording. With
    // the tools gone, render it for the envelope, so the model can still act.
    const envelopePrompt = await this.rerenderOrKeep(renderedPrompt, params,
      { ...(params.data ?? {}), _NATIVE_TOOL_CALLING: false, _NATIVE_CONTROL_FLOW: 'envelope' });
    chatParams.messages = this.replaceRenderedPrompt(chatParams.messages, renderedPrompt, envelopePrompt);
    if (interceptor) {
      const failure = await this.protectChatParams(chatParams, interceptor);
      if (failure) return failure;
    }
    const sentPrefix = this.guardReplayedReasoningPrefix(chatParams, params, model);
    // The request is now the fallback, so a throw from it is recorded as one.
    RecordToolCallingMode(chatParams, 'NativeFallback');
    const fallbackResult = await this.runChatCompletionBounded(llm, chatParams, executionBound).finally(flushStreamingBuffer);
    RecordToolCallingMode(fallbackResult, 'NativeFallback');
    RecordSentPrefixFingerprint(fallbackResult, sentPrefix);
    // The prompt run holds the first-rendered prompt; record what this retry sent whenever it differs.
    if (interceptor) return interceptor.Complete(fallbackResult);
    if (envelopePrompt !== firstRenderedPrompt) {
      this.recordRerenderedMessages(fallbackResult, prompt, params, model, vendorId, envelopePrompt);
    }
    return fallbackResult;
  }

  /**
   * Sends a request without replayed reasoning when its system prompt or tools differ from the
   * previous request's (`params.ReplayedReasoningPrefix`): a provider that binds reasoning to an
   * unchanged prefix rejects it then — a skill that activated mid-run, a failover re-render.
   *
   * @returns This request's fingerprint, recorded on its result for the caller's next request
   */
  private guardReplayedReasoningPrefix(chatParams: ChatParams, params: AIPromptParams, model: MJAIModelEntityExtended): string {
    const fingerprint = ReplayedReasoningPrefixFingerprint(chatParams);
    const previous = params.ReplayedReasoningPrefix;
    if (previous !== undefined && previous !== fingerprint && chatParams.messages.some((m) => m.reasoning)) {
      this.logStatus(`   The system prompt or tools changed since the previous request to ${model.Name}; sending it without replayed reasoning`, true, params);
      chatParams.messages = WithoutReplayedReasoning(chatParams.messages);
    }
    return fingerprint;
  }

  /** Scans provider prose for a tools marker. Shared by the thrown-error and failed-result paths. */
  private isToolSpecificFailureText(text: string): boolean {
    const lowered = text.toLowerCase();
    return AIPromptRunner.TOOL_FAILURE_MARKERS.some(marker => lowered.includes(marker));
  }

  protected async executeModel(
    model: MJAIModelEntityExtended,
    renderedPrompt: string,
    prompt: MJAIPromptEntityExtended,
    params: AIPromptParams,
    vendorId: string | null,
    conversationMessages?: ChatMessage[],
    templateMessageRole: TemplateMessageRole = 'system',
    cancellationToken?: AbortSignal,
    vendorDriverClass?: string,
    vendorApiName?: string,
    vendorSupportsEffortLevel?: boolean,
    modelEffortLevel?: number,
    promptModelConfiguration?: AIPromptConfiguration | null
  ): Promise<ChatResult> {
    // define these variables here to ensure they're available in the catch block
    let driverClass: string;
    let apiName: string | undefined;
    let llm: BaseLLM;
    let chatParams: ChatParams | undefined;

    // Compose the caller's cancellation token (if any) with the resolved model-call timeout (if any)
    // into a SINGLE signal that bounds this model call. Both bounds always apply — whichever fires
    // first aborts the call. This is the ONE place the timeout is enforced, so the single-model path
    // and the parallel path (which delegates here) can never diverge.
    const executionBound = this.createExecutionBound(prompt, params, cancellationToken);

    try {
      // Get verbose flag for logging
      const verbose = params.verbose === true || IsVerboseLoggingEnabled();

      // Determine if effort level is supported
      let supportsEffortLevel: boolean = false;

      // Get vendor-specific configuration
      // Use passed vendor info if available, otherwise fall back to vendor lookup
      if (vendorDriverClass && vendorApiName) {
        // Vendor info was provided by the caller (from model selection)
        driverClass = vendorDriverClass;
        apiName = vendorApiName;
        // Use provided vendorSupportsEffortLevel, or default to false
        supportsEffortLevel = vendorSupportsEffortLevel ?? false;
      } else {
        // Fallback to model defaults or vendor lookup
        driverClass = model.DriverClass;
        apiName = model.APIName;
        // Start with model's SupportsEffortLevel setting
        supportsEffortLevel = model.SupportsEffortLevel ?? false;

        if (vendorId) {
          // Find the AIModelVendor record for this specific vendor - must be an inference provider
          const modelVendor = model.ModelVendors.find(
            (mv) => UUIDsEqual(mv.VendorID, vendorId) && mv.Status === 'Active' && this.IsInferenceProvider(mv)
          );

          if (modelVendor) {
            driverClass = modelVendor.DriverClass || driverClass;
            apiName = modelVendor.APIName || apiName;
            // Use modelVendor's SupportsEffortLevel if available
            supportsEffortLevel = modelVendor.SupportsEffortLevel ?? supportsEffortLevel;
          } else {
            // Log warning if vendor was specified but not found or not an inference provider
            this.logStatus(`⚠️ Vendor ${vendorId} not found or is not an inference provider for model ${model.Name}, using model defaults`, true, params);
          }
        }
      }

      // Resolve credentials using hierarchical resolution (preserving CredentialID & Source for privacy audit)
      const resolvedCredential = await this.ResolveCredentialForExecutionDetailed(
        driverClass,
        prompt.ID,
        model.ID,
        vendorId ?? undefined,
        params
      );
      const apiKey = resolvedCredential.Value;

      // Check #2: Verify privacy compliance with the REAL resolved CredentialID immediately before driver creation
      const { requirement: verifiedPrivacyReq, evaluation: verifiedPrivacyEval } = this.VerifyPreCallPrivacyAndStampRun(
        params,
        prompt,
        model,
        vendorId,
        driverClass,
        resolvedCredential
      );

      const driverCapabilities = this.GetDriverCapabilities(driverClass);

      // No key under a scope that rules out the environment must not reach a driver: the OpenAI and
      // Anthropic SDKs read OPENAI_API_KEY / ANTHROPIC_API_KEY themselves when handed none. Selection
      // and failover already skip unkeyed candidates; parallel tasks are planned without the scope.
      // Keyless local/CLI drivers (RequiresAPIKey === false) rely on host environment logins/binaries
      // and are always blocked when Environment scope is disallowed, even if a runtime/platform key exists.
      if ((!driverCapabilities.RequiresAPIKey || !apiKey?.trim()) && !CredentialScopeAllows(params.CredentialScope, 'Environment')) {
        throw new Error(
          `No credentials found for driver class '${driverClass}': the credential scope is ${params.CredentialScope}, ` +
          `and ${!driverCapabilities.RequiresAPIKey ? 'keyless host-environment drivers require Environment credential scope' : 'this run carries no API key for it'}.`
        );
      }

      // Create LLM instance with vendor-specific driver class (stamped for L0 privacy guard with term expiry)
      const effectiveApiKey = !driverCapabilities.RequiresAPIKey ? (apiKey ?? '') : apiKey;
      const openAICompatibleConfig = this.ResolveOpenAICompatibleConfig(model.ID, vendorId ?? undefined);
      const privacyExpiryMs = verifiedPrivacyEval
        ? AIEngine.Instance?.PrivacyEvaluator?.ComputeTermsExpiryMs?.(verifiedPrivacyEval.ResolvedTerms)
        : undefined;
      llm = RunWithAuthorizedPrivacyDriver(
        verifiedPrivacyReq?.SourceRequirements.map((r) => r.ID),
        () => CreateRegisteredLLMInstance(driverClass, effectiveApiKey, openAICompatibleConfig),
        privacyExpiryMs
      );

      // Prepare chat parameters
      chatParams = new ChatParams();
      if (!apiName) {
        throw new Error(`No API name found for model ${model.Name}. Please ensure the model or its vendor configuration includes an APIName.`);
      }
      chatParams.model = apiName;
      // Hand the driver the COMPOSED signal (caller token ∪ prompt timeout), not the raw caller
      // token, so any driver that learns to honor ChatParams.cancellationToken aborts the HTTP
      // request on timeout too — not just on caller cancellation.
      chatParams.cancellationToken = executionBound.Signal;

      // Apply scalar inference params (prompt defaults overridden by additionalParameters) via the
      // shared resolver so ChatParams and the persisted AIPromptRun never drift.
      const resolvedParams = this.resolveScalarInferenceParams(prompt, params.additionalParameters);
      if (resolvedParams.temperature !== undefined) chatParams.temperature = resolvedParams.temperature;
      if (resolvedParams.topP !== undefined) chatParams.topP = resolvedParams.topP;
      if (resolvedParams.topK !== undefined) chatParams.topK = resolvedParams.topK;
      if (resolvedParams.minP !== undefined) chatParams.minP = resolvedParams.minP;
      if (resolvedParams.frequencyPenalty !== undefined) chatParams.frequencyPenalty = resolvedParams.frequencyPenalty;
      if (resolvedParams.presencePenalty !== undefined) chatParams.presencePenalty = resolvedParams.presencePenalty;
      if (resolvedParams.seed !== undefined) chatParams.seed = resolvedParams.seed;
      if (resolvedParams.includeLogProbs !== undefined) chatParams.includeLogProbs = resolvedParams.includeLogProbs;
      if (resolvedParams.topLogProbs !== undefined) chatParams.topLogProbs = resolvedParams.topLogProbs;
      const requestedMaxOutputTokens = params.additionalParameters?.maxOutputTokens;
      if (
        typeof requestedMaxOutputTokens === 'number' &&
        Number.isFinite(requestedMaxOutputTokens) &&
        requestedMaxOutputTokens > 0
      ) {
        chatParams.maxOutputTokens = Math.round(requestedMaxOutputTokens);
      }

      // Stop sequences are handled separately: the prompt value is comma-delimited and gated by
      // driver support; additionalParameters supplies a ready-made array that overrides it.
      if (prompt.StopSequences && this.shouldApplyStopSequences(prompt, model, vendorId, llm)) {
        chatParams.stopSequences = prompt.StopSequences.split(',').map((s: string) => TrimSpacesAndTabs(s)).filter((s: string) => s.length > 0);
      }
      if (params.additionalParameters?.stopSequences !== undefined) {
        chatParams.stopSequences = params.additionalParameters.stopSequences;
      }

      // Apply effortLevel with precedence hierarchy
      // 1. params.effortLevel (runtime override - highest priority)
      // 2. modelEffortLevel (model-specific override from AIPromptModel - second priority)
      // 3. Agent DefaultPromptEffortLevel (passed via params.effortLevel by BaseAgent - third priority)
      // 4. prompt.EffortLevel (prompt default - fourth priority)
      // 5. No effort level (provider default - lowest priority)
      const hasEffortLevel = (params.effortLevel !== undefined && params.effortLevel !== null) ||
                             (modelEffortLevel !== undefined && modelEffortLevel !== null) ||
                             (prompt.EffortLevel !== undefined && prompt.EffortLevel !== null);

      if (hasEffortLevel) {
        if (supportsEffortLevel) {
          // Vendor/model supports effort level, apply it with precedence
          if (params.effortLevel !== undefined && params.effortLevel !== null) {
            chatParams.effortLevel = params.effortLevel.toString();
          } else if (modelEffortLevel !== undefined && modelEffortLevel !== null) {
            chatParams.effortLevel = modelEffortLevel.toString();
          } else if (prompt.EffortLevel !== undefined && prompt.EffortLevel !== null) {
            chatParams.effortLevel = prompt.EffortLevel.toString();
          }
        } else {
          // Vendor/model does not support effort level, log warning
          const effortValue = params.effortLevel ?? modelEffortLevel ?? prompt.EffortLevel;
          console.log(`⚠️ Effort Level ${effortValue} specified but will be ignored - model ${model.Name} does not support effort levels`);
        }
      }
      // If none are set, effortLevel remains undefined and providers use their defaults

      // Apply response format. Precedence:
      // 1. Scope-level override (additionalParameters.responseFormat from ScopedPromptConfig)
      // 2. Executing prompt's ResponseFormat (when set to a concrete value other than 'Any')
      // 3. modelSelectionPrompt's ResponseFormat (when BaseAgent executes a shared system prompt
      //    like "Loop Agent Type: System Prompt" with ResponseFormat='Any' and ModelSelectionMode='Agent')
      // An explicit 'Any' override stays silent so providers use their own default.
      const effectiveResponseFormat = this.resolveEffectiveResponseFormat(
        prompt.ResponseFormat,
        params.additionalParameters,
        params.modelSelectionPrompt?.ResponseFormat,
      );
      if (effectiveResponseFormat) {
        chatParams.responseFormat = effectiveResponseFormat as typeof prompt.ResponseFormat;

        const effectiveModelSpecificFormat = this.resolveModelSpecificResponseFormat(prompt, params.modelSelectionPrompt);
        if (effectiveModelSpecificFormat !== undefined) {
          chatParams.modelSpecificResponseFormat = effectiveModelSpecificFormat;
        }
      } else {
        // if response format is not set or set to Any across all layers, stay silent
        chatParams.responseFormat = undefined;
      }

      // Native tool calling (Layer 3). This is the ONLY place metadata decides whether tools go out.
      // Resolved HERE rather than once per run because failover may land on a different
      // (model, vendor) that does not support tools.
      this.applyNativeToolCalling(chatParams, prompt, params, model, vendorId, promptModelConfiguration);
      const firstRenderedPrompt = renderedPrompt;
      renderedPrompt = await this.rerenderForNativeDecision(renderedPrompt, chatParams, params, model);

      // Build message array with rendered prompt and conversation messages
      chatParams.messages = this.buildMessageArray(renderedPrompt, conversationMessages, templateMessageRole);

      // Declarations and tool turns must travel TOGETHER. The gate above is re-resolved per
      // failover attempt, so an attempt can legitimately come back envelope on a history that
      // earlier turns filled with assistant `toolCalls` and `tool` turns — a candidate whose vendor
      // row lacks the capability, or a catalog change mid-run. Sending those with no `tools` array
      // is rejected outright by Anthropic and OpenAI (Gemini also polices their order), which would
      // make failover — the mechanism meant to rescue a failing run — fail for a second, unrelated
      // reason. Degrade the turns to text, exactly as the tools-stripped retry does.
      if (!chatParams.tools?.length) {
        chatParams.messages = EncodeToolTurnsAsText(chatParams.messages);
      }

      // Resolve native file inputs: check each file against the driver's capabilities
      // and inject qualifying files as content blocks in the last user message.
      this.injectNativeFileInputs(params, llm, chatParams, verbose);

      // Strip media content blocks (image_url / audio_url / video_url / file_url)
      // that the selected driver doesn't support — the conversation builder
      // doesn't know which model the prompt will pick, so unsupported blocks
      // are turned into visible text markers so the agent knows the file is
      // attached but can't process it with the current model. See
      // plans/artifact-attachment-unification.md §4 (modality enforcement).
      const strippedMediaAttachments = this.stripUnsupportedMediaBlocks(llm, chatParams, model, verbose, params) ?? [];
      const recordStrippedMedia = (res: ChatResult): ChatResult => {
        if (strippedMediaAttachments.length > 0) {
          AIPromptRunner._strippedMediaAttachments.set(res, strippedMediaAttachments);
        }
        return res;
      };

      // Apply assistant prefill (native or fallback) based on prompt config and provider support
      this.applyAssistantPrefill(chatParams, prompt, model, vendorId, llm);

      const policy = ConfiguredPIIPolicy(params, prompt);
      const interceptor = policy ? await PIIEgressInterceptor.Create(
        params, prompt, ClassifyLLMTrustTier(driverClass,
          vendorId ? AIEngine.Instance.VendorsByID?.get(NormalizeUUID(vendorId))?.Name : undefined,
          openAICompatibleConfig?.BaseURL ?? model.Name, policy.VendorTrustTier)
      ) : null;
      // Keep the unmodified template solely for matching the envelope replacement on a native retry.
      const originalMessages = interceptor && chatParams.tools?.length ? chatParams.messages : undefined;
      if (interceptor) {
        const failure = await this.protectChatParams(chatParams, interceptor);
        if (failure) return failure;
      }

      // Streaming: wire the prompt-level onStreaming callback into the LLM call. This is the SINGLE
      // place streaming is configured for prompt execution, so the single-model path and the parallel
      // path (which bridges its per-task callbacks into params.onStreaming) stream through identical
      // code — no second streaming implementation that can drift.
      // Coalesce rapid token chunks within a 35ms window (~28 fps) to avoid flooding WebSocket/PubSub
      // while emitting the first chunk immediately and flushing synchronously on completion.
      let flushStreamingBuffer: (() => void) | undefined;
      if (params.onStreaming) {
        const onStreaming = params.onStreaming;
        let rehydrator: ReturnType<PIIEgressInterceptor['CreateStreamingRehydrator']>;
        const coalesceIntervalMs = 35;
        let bufferedContent = '';
        let lastEmitMs = 0;
        let flushTimer: ReturnType<typeof setTimeout> | null = null;

        const clearTimer = (): void => {
          if (flushTimer !== null) {
            clearTimeout(flushTimer);
            flushTimer = null;
          }
        };

        const emitNow = (content: string, isComplete: boolean): void => {
          clearTimer();
          lastEmitMs = Date.now();
          onStreaming({ content, isComplete, modelName: model.Name });
        };

        flushStreamingBuffer = (): void => {
          clearTimer();
          if (rehydrator?.HoldbackLength) bufferedContent += rehydrator.Flush();
          rehydrator = undefined;
          if (bufferedContent.length > 0) {
            const pending = bufferedContent;
            bufferedContent = '';
            lastEmitMs = Date.now();
            onStreaming({ content: pending, isComplete: false, modelName: model.Name });
          }
        };

        chatParams.streaming = true;
        chatParams.streamingCallbacks = {
          OnContent: (chunk: string, isComplete: boolean) => {
            // A native retry can reload a newer conversation vault after a concurrent tool turn.
            rehydrator ??= interceptor?.CreateStreamingRehydrator();
            if (rehydrator) {
              chunk = rehydrator.Push(chunk) + (isComplete ? rehydrator.Flush() : '');
              if (!chunk && !isComplete) return;
            }
            if (isComplete) {
              const combined = bufferedContent + chunk;
              bufferedContent = '';
              emitNow(combined, true);
              return;
            }
            const now = Date.now();
            if (lastEmitMs === 0 || now - lastEmitMs >= coalesceIntervalMs) {
              const combined = bufferedContent + chunk;
              bufferedContent = '';
              emitNow(combined, false);
              return;
            }
            bufferedContent += chunk;
            if (flushTimer === null) {
              const delay = Math.max(1, coalesceIntervalMs - (now - lastEmitMs));
              flushTimer = setTimeout(() => {
                flushTimer = null;
                if (bufferedContent.length > 0) {
                  const pending = bufferedContent;
                  bufferedContent = '';
                  lastEmitMs = Date.now();
                  onStreaming({ content: pending, isComplete: false, modelName: model.Name });
                }
              }, delay);
            }
          },
        };
      }

      const sentPrefix = this.guardReplayedReasoningPrefix(chatParams, params, model);

      // Execute the model bounded by the composed abort signal (caller cancellation + prompt TimeoutMS)
      //
      // Layer 4 fallback, part one: some providers REJECT a tools payload instead of returning a
      // failed result. The OpenAI SDK raises a 400 as an exception, so the returned-result check
      // below never sees it and a native run that should degrade hard-fails instead. Observed on
      // gpt-5.6-luna: `400 Function tools with reasoning_effort are not supported
      // for gpt-5.6-luna in /v1/chat/completions`. Both shapes get the same one-shot retry.
      let chatResult: ChatResult;
      try {
        try {
          chatResult = await this.runChatCompletionBounded(llm, chatParams, executionBound);
        } finally {
          flushStreamingBuffer?.();
        }
      } catch (error) {
        const thrownText = error instanceof Error ? error.message : String(error ?? '');
        if (!chatParams.tools?.length
          || !this.isToolEligibleError(ErrorAnalyzer.analyzeError(error, driverClass))
          || !this.isToolSpecificFailureText(thrownText)) {
          throw error;
        }
        return recordStrippedMedia(await this.retryWithToolsStripped(
          llm, chatParams, executionBound, model, vendorId, prompt,
          error instanceof Error ? error.message : String(error), params, renderedPrompt, firstRenderedPrompt,
          interceptor, originalMessages, flushStreamingBuffer));
      }
      // Carry the gate's WHOLE decision from the request onto the result, which is what flows back up
      // to the prompt run (mode) and to the agent loop (`toolResults` — the loop answers native
      // calls as tool turns only when the result says so). Copying the mode alone resets `toolResults`
      // to false on the fresh result object, which leaves native tool results inert.
      // A fallback below overwrites the mode with 'NativeFallback'; a tool call the driver read back
      // out of a provider rejection records 'NativeRecovered' (#5847).
      const gatedDecision = GetToolCallingDecision(chatParams);
      if (gatedDecision) {
        RecordToolCallingDecision(chatResult, RecoveredToolCallingDecision(gatedDecision, chatResult));
      }

      // Layer 4 fallback, part two: a native-mode call that came back as a failed result for a
      // TOOLS-specific reason retries the same way. Non-tool failures fall through to the existing
      // retry/failover machinery untouched.
      if (chatParams.tools?.length && this.isToolSpecificFailure(chatResult)) {
        return recordStrippedMedia(await this.retryWithToolsStripped(
          llm, chatParams, executionBound, model, vendorId, prompt,
          chatResult.errorMessage || chatResult.statusText || 'unspecified', params, renderedPrompt, firstRenderedPrompt,
          interceptor, originalMessages, flushStreamingBuffer));
      }

      if (!interceptor && renderedPrompt !== firstRenderedPrompt) {
        this.recordRerenderedMessages(chatResult, prompt, params, model, vendorId, renderedPrompt);
      }
      // An empty completion (zero visible text, zero tool calls, and not a rejected tool call) is a
      // failed LLM completion rather than a soft schema mismatch. Marking it failed here lets
      // ExecuteWithFailover immediately try the next candidate before falling back to retries.
      if (chatResult.success && this.isEmptyModelOutput(chatResult)) {
        const emptyError = new Error('No output received from model');
        chatResult.success = false;
        chatResult.statusText = 'No output received';
        chatResult.errorMessage = emptyError.message;
        chatResult.exception = emptyError;
        chatResult.errorInfo = ErrorAnalyzer.analyzeError(emptyError, driverClass);
      }
      RecordSentPrefixFingerprint(chatResult, sentPrefix);
      if (interceptor) await interceptor.Complete(chatResult);
      return recordStrippedMedia(chatResult);
    } catch (error) {
      if (error instanceof PIIEgressError) return PIIEgressInterceptor.Failure();
      // The failover loop builds its own error result from what was thrown; tagging the error with
      // the gate's decision is what lets that result record which tool-calling path this call took.
      const thrownDecision = GetToolCallingDecision(chatParams);
      if (thrownDecision && error instanceof Error) {
        RecordToolCallingDecision(error, thrownDecision);
      }
      const errorInfo = ErrorAnalyzer.analyzeError(error, driverClass)
      // A caller cancellation is not a model failure. Whoever handles it logs it once, at info level.
      if (this.IsCallerCancellation(errorInfo)) {
        throw error;
      }
      this.logError(error, {
        category: 'ModelExecution',
        model: model,
        metadata: {
          vendorId,
          errorInfo
        },
        maxErrorLength: params.maxErrorLength
      });
      throw error;
    } finally {
      // Always release the timeout timer + abort listener, whether the call succeeded, failed,
      // timed out, or was cancelled. Without this a long-lived process would accumulate timers.
      executionBound.Dispose();
    }
  }


  /**
   * Runs the model call, racing it against the composed execution bound so a hung provider surfaces
   * as a rejected promise the caller's failover/retry logic can act on.
   *
   * A timeout rejects with a typed {@link AIPromptTimeoutError} (classified by ErrorAnalyzer as a
   * retriable NetworkError); a caller cancellation rejects with a `'Chat completion was cancelled'`
   * error classified as a cancellation (see {@link BaseModelRunner.BuildCancellationError}), so
   * failover stops instead of trying the next candidate.
   *
   * NOTE: `Promise.race` ignores the losing `ChatCompletion()` promise's eventual result, but the
   * underlying request IS torn down — the composed signal is on `ChatParams.cancellationToken`, and
   * all 19 drivers now forward it to their SDK/HTTP layer, so aborting the signal (which is exactly
   * what makes the model call lose the race on a timeout or cancellation) aborts the socket rather
   * than leaving it open until the provider closes it.
   */
  private async runChatCompletionBounded(llm: BaseLLM, chatParams: ChatParams, bound: ExecutionBound): Promise<ChatResult> {
    const signal = bound.Signal;
    if (!signal) {
      // Neither a caller token nor a prompt timeout — execute unbounded (legacy behavior).
      return await llm.ChatCompletion(chatParams);
    }

    let fail: (() => void) | undefined;
    const aborted = new Promise<never>((_, reject) => {
      fail = () => reject(this.buildAbortError(signal, bound));
      if (signal.aborted) {
        fail();
      } else {
        signal.addEventListener('abort', fail, { once: true });
      }
    });
    try {
      return await Promise.race([llm.ChatCompletion(chatParams), aborted]);
    } finally {
      // With no prompt timeout the signal is the caller's own token, which outlives this call: a
      // listener left on it would pile up across every prompt the caller runs.
      if (fail) {
        signal.removeEventListener('abort', fail);
      }
    }
  }

  /**
   * Builds the rejection error for an aborted model call — a typed {@link AIPromptTimeoutError} when
   * the prompt's TimeoutMS fired, otherwise a caller cancellation that is not eligible for failover.
   */
  private buildAbortError(signal: AbortSignal, bound: ExecutionBound): Error {
    if (bound.TimedOut()) {
      const reason = signal.reason;
      return reason instanceof AIPromptTimeoutError ? reason : new Error('Chat completion timed out');
    }
    return this.BuildCancellationError();
  }

  /**
   * Walks every message in chatParams and rewrites media content blocks
   * (image_url / audio_url / video_url / file_url) into visible text markers
   * when the selected driver doesn't support that MIME modality. Keeps text
   * blocks intact. The replacement message tells the agent the file exists
   * and the model can't view it — much better UX than silent failure (model
   * receives image_url, ignores it, and the agent asks the user to "upload
   * the image" the user already uploaded).
   *
   * No-op when the driver's GetFileCapabilities() returns non-null AND the
   * block's MIME matches the supported list. The driver baseclass returns
   * null by default; only providers that declare vision/file support override
   * it (currently Anthropic, OpenAI and Gemini; drivers built on the OpenAI
   * driver inherit its list). For everyone else, every media block falls back
   * to text — exactly what you want when running a text-only model.
   *
   * A changed message is replaced by a new object in chatParams.messages; the
   * caller's message objects stay as they were.
   */
  /**
   * Resolves a registered `BaseLLM` driver class via `MJGlobal.Instance.ClassFactory` and inspects
   * its `GetFileCapabilities()` declaration without making any network call. Fails closed when the
   * driver class cannot be resolved or returns `null`.
   */
  public static InspectDriverFileCapabilities(driverClass: string): DriverFileCapabilitiesSnapshot {
    const empty: DriverFileCapabilitiesSnapshot = {
      DriverResolved: false,
      SupportsFiles: false,
      SupportedMimeTypes: [],
      MaxFileSize: 0,
      MaxFilesPerRequest: 0,
      HasFileAPI: false,
    };
    const key = typeof driverClass === 'string' ? driverClass.trim() : '';
    if (!key) {
      return empty;
    }
    try {
      const reg = MJGlobal.Instance.ClassFactory.GetRegistration(BaseLLM, key);
      if (!reg || !reg.SubClass) {
        return empty;
      }
      const proto = reg.SubClass.prototype as Partial<BaseLLM> | undefined;
      if (!proto || typeof proto.GetFileCapabilities !== 'function') {
        return empty;
      }
      // Fast, side-effect-free path: drivers that do not override BaseLLM.GetFileCapabilities
      // always return null; avoid invoking constructors (e.g. LMStudioLLM opens a background
      // WebSocket in its constructor).
      if (proto.GetFileCapabilities === BaseLLM.prototype.GetFileCapabilities) {
        return {
          ...empty,
          DriverResolved: true,
        };
      }
      // Finding 183: When a subclass (e.g. VertexLLM extends GeminiLLM, OpenRouterLLM extends OpenAILLM)
      // inherits GetFileCapabilities() from a registered superclass without overriding it, probe that
      // declaring superclass instead of running the subclass constructor (VertexLLM parses JSON
      // credentials in its constructor and throws on a dummy probe string).
      let probeKey = key;
      let declaringProto: object | null = proto;
      while (declaringProto && !Object.prototype.hasOwnProperty.call(declaringProto, 'GetFileCapabilities')) {
        declaringProto = Object.getPrototypeOf(declaringProto) as object | null;
      }
      if (declaringProto && declaringProto !== proto) {
        const declaringCtor = (declaringProto as { constructor?: unknown }).constructor;
        if (declaringCtor) {
          const allRegs = MJGlobal.Instance.ClassFactory.GetAllRegistrations(BaseLLM);
          const ownerReg = allRegs.find(
            (r) => r.SubClass === declaringCtor && typeof r.Key === 'string' && r.Key.trim().length > 0,
          );
          if (ownerReg?.Key) {
            probeKey = ownerReg.Key;
          }
        }
      }
      // Finding 195: prefer a static `GetFileCapabilities()` descriptor when present so probing avoids
      // constructing a driver with a dummy key; fall back to `TryCreateInstance` for existing BaseLLM drivers.
      const declaringCtorObj = (declaringProto as { constructor?: { GetFileCapabilities?: () => ReturnType<BaseLLM['GetFileCapabilities']> } } | null)?.constructor;
      let caps: ReturnType<BaseLLM['GetFileCapabilities']> = null;
      if (typeof declaringCtorObj?.GetFileCapabilities === 'function') {
        caps = declaringCtorObj.GetFileCapabilities();
      } else {
        const resolved = MJGlobal.Instance.ClassFactory.TryCreateInstance<BaseLLM>(BaseLLM, probeKey, 'capability-probe');
        if (!resolved.Resolved || !resolved.Instance || typeof resolved.Instance.GetFileCapabilities !== 'function') {
          return empty;
        }
        caps = resolved.Instance.GetFileCapabilities();
      }
      if (!caps) {
        return {
          ...empty,
          DriverResolved: true,
        };
      }
      return {
        DriverResolved: true,
        SupportsFiles: true,
        SupportedMimeTypes: [...caps.SupportedMimeTypes],
        MaxFileSize: caps.MaxFileSize,
        MaxFilesPerRequest: caps.MaxFilesPerRequest,
        HasFileAPI: caps.HasFileAPI,
      };
    } catch (error) {
      LogError(`AIPromptRunner.InspectDriverFileCapabilities failed while probing driver "${key}"`, null, error);
      return empty;
    }
  }

  /**
   * Returns true when `supportedMimeTypes` contains an exact or wildcard match (`image/*`) for `mimeType`.
   */
  public static DriverCapabilitiesSupportMime(supportedMimeTypes: readonly string[], mimeType: string): boolean {
    const lower = mimeType.trim().toLowerCase().split(';')[0].trim();
    if (!lower) {
      return false;
    }
    return supportedMimeTypes.some((pattern) => {
      const p = pattern.trim().toLowerCase();
      if (p.endsWith('/*')) return lower.startsWith(p.slice(0, -1));
      if (lower.endsWith('/*')) return p.startsWith(lower.slice(0, -1));
      return lower === p;
    });
  }

  /**
   * Returns a shallow copy of `messages` with inline media payloads (`data:...` URLs or raw base64
   * in `image_url`/`audio_url`/`video_url`/`file_url` blocks) redacted to a compact placeholder
   * (`[omitted media payload: <mimeType>, <byteLength> bytes]`) for `AIPromptRun.Messages`
   * persistence without mutating the caller's messages or the bytes sent to the LLM (Findings 138, 151).
   * Preserves URL and provider file references (`http://`, `https://`, `gs://`, `s3://`, `files/...`,
   * `file-...`, `file_...`) intact in the audit log.
   */
  public static RedactMediaPayloadsInMessages(messages: readonly ChatMessage[]): ChatMessage[] {
    return messages.map((msg): ChatMessage => {
      if (!Array.isArray(msg.content)) {
        return msg;
      }
      let changed = false;
      const sanitizedBlocks = msg.content.map((block): ChatMessageContentBlock => {
        if (
          block.type !== 'image_url' &&
          block.type !== 'audio_url' &&
          block.type !== 'video_url' &&
          block.type !== 'file_url'
        ) {
          return block;
        }
        const raw = typeof block.content === 'string' ? block.content.trim() : '';
        if (
          raw.length === 0 ||
          raw.startsWith(OMITTED_MEDIA_PREFIX) ||
          isProviderFileReference(raw)
        ) {
          return block;
        }
        const isDataUrl = raw.toLowerCase().startsWith('data:');
        if (!isDataUrl && !isRawBase64Payload(raw)) {
          return block;
        }
        let mimeType = block.mimeType ?? mimeFromBlockType(block.type);
        let byteLength: number;
        if (isDataUrl) {
          const commaIdx = raw.indexOf(',');
          const header = commaIdx > 5 ? raw.slice(5, commaIdx) : '';
          const payload = commaIdx >= 0 ? raw.slice(commaIdx + 1) : '';
          const headerMime = header.split(';')[0].trim();
          if (headerMime.length > 0) {
            mimeType = headerMime;
          }
          const isBase64DataUrl = header.toLowerCase().includes(';base64');
          byteLength =
            typeof block.fileSize === 'number' && Number.isFinite(block.fileSize) && block.fileSize >= 0
              ? block.fileSize
              : isBase64DataUrl
                ? estimateBase64PayloadBytes(payload)
                : Buffer.byteLength(payload, 'utf8');
        } else {
          byteLength =
            typeof block.fileSize === 'number' && Number.isFinite(block.fileSize) && block.fileSize >= 0
              ? block.fileSize
              : estimateBase64PayloadBytes(raw);
        }
        changed = true;
        return {
          ...block,
          content: `[omitted media payload: ${mimeType}, ${byteLength} bytes]`,
        };
      });
      return changed ? { ...msg, content: sanitizedBlocks } : msg;
    });
  }

  private stripUnsupportedMediaBlocks(
    llm: BaseLLM,
    chatParams: ChatParams,
    model: { Name?: string } | null | undefined,
    verbose: boolean,
    params: AIPromptParams,
  ): StrippedMediaAttachment[] {
    const caps = llm.GetFileCapabilities();
    const modelName = model?.Name ?? '<unknown model>';
    const strippedEntries: StrippedMediaAttachment[] = [];
    let manifestAnnotatedCount = 0;

    chatParams.messages = chatParams.messages.map((msg): ChatMessage => {
      // Path 1: replace unsupported media content BLOCKS in array-content messages.
      if (Array.isArray(msg.content)) {
        const blocks = msg.content;
        const content = blocks.map((block) => {
          const blockType = (block as { type?: string }).type;
          if (blockType !== 'image_url' && blockType !== 'audio_url' && blockType !== 'video_url' && blockType !== 'file_url') {
            return block;
          }
          const blockMime = (block as { mimeType?: string }).mimeType ?? mimeFromBlockType(blockType);
          if (this.driverSupportsModality(caps, blockMime)) {
            return block;
          }
          const fileName = (block as { fileName?: string }).fileName ?? '(unnamed file)';
          strippedEntries.push({
            FileName: fileName,
            MimeType: blockMime,
            ModelName: modelName,
          });
          return {
            type: 'text' as const,
            content:
              `[Attachment "${fileName}" (${blockMime}) was provided, but the active model "${modelName}" does not support this modality. ` +
              `Tell the user the active model cannot process ${blockMime.split('/')[0]} content rather than guessing what the file contains.]`,
          };
        });
        return content.some((b, i) => b !== blocks[i]) ? { ...msg, content } : msg;
      }

      // Path 2: artifacts that went through the tool-dispatch path appear in
      // the artifact manifest section of the rendered system prompt. The model
      // gets the manifest as text and decides whether to call get_full — and
      // for a non-vision model receiving an image manifest entry, get_full
      // returns base64 it can't interpret, so it pattern-matches few-shot
      // examples and pretends. Annotate the manifest inline so the model
      // knows it can't actually view the artifact.
      if (typeof msg.content === 'string' && msg.role === ChatMessageRole.system) {
        const annotated = this.annotateManifestForUnsupportedMedia(msg.content, caps, modelName);
        if (annotated !== msg.content) {
          manifestAnnotatedCount++;
          return { ...msg, content: annotated };
        }
      }
      return msg;
    });

    const totalAnnotated = strippedEntries.length + manifestAnnotatedCount;
    if (totalAnnotated > 0) {
      this.logStatus(
        `[ModalityCheck] Annotated ${totalAnnotated} unsupported media artifact reference(s) for model "${modelName}". Driver capabilities: ${caps ? caps.SupportedMimeTypes.join(', ') : 'none (driver declares no file support)'}.`,
        verbose,
        params,
      );
    }
    return strippedEntries;
  }

  /**
   * Walks the rendered system-prompt text for the `## Available Artifacts`
   * section emitted by ArtifactToolManager.ToManifestString(). For each
   * artifact entry whose MIME hint indicates a media type the driver cannot
   * process, appends a one-line warning so the model doesn't pretend to view
   * an artifact it can only see as base64.
   */
  private annotateManifestForUnsupportedMedia(
    systemText: string,
    caps: import('@memberjunction/ai').FileCapabilities | null,
    modelName: string,
  ): string {
    if (!systemText.includes('## Available Artifacts')) return systemText;

    const lines = systemText.split('\n');
    const result: string[] = [];
    let inManifest = false;
    let mutated = false;

    for (const line of lines) {
      if (line.startsWith('## Available Artifacts')) {
        inManifest = true;
        result.push(line);
        continue;
      }
      if (inManifest && /^## /.test(line)) {
        inManifest = false;
      }
      result.push(line);

      if (!inManifest) continue;
      // `**A** — name [mime]`; parsed linearly (CodeQL js/polynomial-redos flagged the regex form).
      const entryMime = ParseManifestEntryMime(line);
      if (entryMime === null) continue;
      const mime = entryMime.toLowerCase();
      const modality = mime.split('/')[0];
      if (modality !== 'image' && modality !== 'audio' && modality !== 'video') continue;
      if (this.driverSupportsModality(caps, mime)) continue;

      result.push(
        `    > ⚠ The active model "${modelName}" cannot process ${modality} content (${mime}). ` +
          `Calling get_full returns base64 you cannot interpret visually — tell the user the model does not support ${modality} input rather than guessing what this file contains.`,
      );
      mutated = true;
    }

    return mutated ? result.join('\n') : systemText;
  }

  /**
   * Returns true when the driver explicitly declares support for this MIME
   * (exact or subtype-wildcard match). Returns false when capabilities are
   * null (driver supports no files) or the MIME isn't on the supported list.
   */
  private driverSupportsModality(caps: import('@memberjunction/ai').FileCapabilities | null, mimeType: string): boolean {
    if (!caps) return false;
    return AIPromptRunner.DriverCapabilitiesSupportMime(caps.SupportedMimeTypes, mimeType);
  }

  /**
   * Checks each nativeFileInput against the resolved driver's FileCapabilities
   * and injects qualifying files as content blocks in the last user message.
   */
  private injectNativeFileInputs(params: AIPromptParams, llm: BaseLLM, chatParams: ChatParams, verbose: boolean): void {
    if (!params.nativeFileInputs?.length) return;

    const caps = llm.GetFileCapabilities();
    let nativeCount = 0;
    const fileBlocks: { type: 'file_url'; content: string; mimeType: string; fileName?: string }[] = [];
    const textFallbackBlocks: { type: 'text'; content: string }[] = [];

    for (const file of params.nativeFileInputs) {
      const strategy = ResolveFileInputStrategy(file.MimeType, file.SizeBytes, caps, null, nativeCount);
      if (strategy.UseNativeFileInput) {
        const dataUrl = file.Base64Content.startsWith('data:')
          ? file.Base64Content
          : 'data:' + file.MimeType + ';base64,' + file.Base64Content;
        fileBlocks.push({ type: 'file_url', content: dataUrl, mimeType: file.MimeType, fileName: file.Name });
        nativeCount++;
        this.logStatus('[NativeFileInput] Attaching \'' + file.Name + '\' (' + file.MimeType + ') natively to prompt', verbose, params);
      } else if (file.TextContent) {
        // Driver doesn't support this file type natively — fall back to
        // injecting pre-extracted text so the LLM can still see the content.
        textFallbackBlocks.push({
          type: 'text',
          content: `--- File: ${file.Name} (${file.MimeType}) ---\n${file.TextContent}\n--- End of file ---`,
        });
        this.logStatus('[NativeFileInput] Text fallback for \'' + file.Name + '\' (' + file.MimeType + '): ' + strategy.Reason, verbose, params);
      } else {
        this.logStatus('[NativeFileInput] Skipping \'' + file.Name + '\': ' + strategy.Reason + ' (no text fallback available)', verbose, params);
      }
    }

    if (fileBlocks.length === 0 && textFallbackBlocks.length === 0) return;

    // Find the last user message and put the file blocks ahead of its content, keeping any blocks it already has.
    // A block the message already carries is not added again, so injecting the same files twice adds them once.
    for (let i = chatParams.messages.length - 1; i >= 0; i--) {
      const msg = chatParams.messages[i];
      if (msg.role === 'user') {
        const existing: ChatMessageContentBlock[] = typeof msg.content === 'string'
          ? [{ type: 'text', content: msg.content }]
          : [...msg.content];
        const isNew = (block: ChatMessageContentBlock) => !existing.some((e) => e.type === block.type && e.content === block.content);
        msg.content = [...fileBlocks.filter(isNew), ...textFallbackBlocks.filter(isNew), ...existing];
        break;
      }
    }
  }

  private buildMessageArray(renderedPrompt: string, conversationMessages?: ChatMessage[], templateMessageRole: TemplateMessageRole = 'system'): ChatMessage[] {
    const messages: ChatMessage[] = [];

    // Add rendered template as system or user message if not 'none'
    if (renderedPrompt && templateMessageRole !== 'none') {
      messages.push({
        role: templateMessageRole === 'system' ? ChatMessageRole.system : ChatMessageRole.user,
        content: renderedPrompt,
      });
    }

    // Add conversation messages if provided
    if (conversationMessages && conversationMessages.length > 0) {
      messages.push(...conversationMessages);
    }

    // If no conversation messages and no rendered prompt as user message,
    // add a default user message to ensure we have at least one user message
    if ((!conversationMessages || conversationMessages.length === 0) && templateMessageRole !== 'user' && renderedPrompt) {
      // If we only have a system message, we need a user message too
      if (templateMessageRole === 'system') {
        messages.push({
          role: ChatMessageRole.user,
          content: 'Please proceed with the above instructions.',
        });
      }
    } else if ((!conversationMessages || conversationMessages.length === 0) && !renderedPrompt) {
      // Fallback: if no conversation and no rendered prompt, add a basic user message
      messages.push({
        role: ChatMessageRole.user,
        content: 'Hello',
      });
    }

    return messages;
  }

  /** Classified error types a rejected tools payload never arrives as. */
  private static readonly TOOL_INELIGIBLE_ERROR_TYPES: readonly AIErrorInfo['errorType'][] = ['RateLimit', 'Authentication', 'NoCredentials', 'Cancelled', 'ContextLengthExceeded'];

  /**
   * Substrings that mark a provider failure as TOOLS-specific, so the native call is worth one
   * envelope retry (see {@link AIPromptRunner.isToolSpecificFailure}). Drawn from how the
   * tool-capable providers word a rejected `tools` payload, an unusable tool call, or a turn whose output
   * they discarded for a tool-related reason.
   *
   * Substring matching over provider prose is inherently approximate. It is deliberately biased
   * toward MISSING a tool failure rather than catching an unrelated one: a missed match just means
   * the existing retry/failover logic handles the error as it does today, whereas a false positive
   * would silently strip tools from a run that should have kept them. So the markers name the
   * request's tool fields and the providers' own phrasing — never the bare words "tools" or
   * "tool call", which appear in errors that have nothing to do with the tools payload — and only
   * an error classified as a request error is matched at all (see `isToolEligibleError`).
   */
  private static readonly TOOL_FAILURE_MARKERS: readonly string[] = [
    'tool_use',
    'tool use',
    'tool_call',
    'tool call validation',
    'invalid tool call',
    'tool calling',
    'tools is not supported',
    'tools param',
    'param: tools',
    'tool_choice',
    'tool choice',
    'tools:',
    '"tools"',
    '`tools`',
    "'tools'",
    'argument supplied: tools',
    'tools.',
    'tools[',
    'function tools',
    'support tools',
    'tools are not supported',
    'function_call',
    'function call',
    'function_declaration',
    'functiondeclarations',
    'malformed_function_call',
    'input_schema',
    'parametersjsonschema'
  ];

  /**
   * Resolves whether the current model/vendor supports native assistant prefill.
   *
   * Resolution order:
   *   1. Start with llm.SupportsPrefill (code-level default from BaseLLM subclass)
   *   2. AIModel.SupportsPrefill overrides if non-null
   *   3. AIModelVendor.SupportsPrefill overrides if non-null
   *
   * AIModelType.SupportsPrefill is NOT used because it is NOT NULL DEFAULT 0,
   * so there is no way to distinguish "explicitly disabled" from "never configured."
   * The code-level default (llm.SupportsPrefill) serves as the type-level default instead.
   *
   * - `null` at AIModel/AIModelVendor means "inherit" (defer to code default)
   * - `true` means "force enable" (overrides code default)
   * - `false` means "force disable" (overrides code default, even if the driver says yes)
   */
  /**
   * Resolves the effective response format for a run. Precedence:
   *   1. `additionalParameters.responseFormat` (ScopedPromptConfig override; explicit `'Any'` stays silent)
   *   2. `promptResponseFormat` (when concrete, i.e. not `'Any'` / absent)
   *   3. `modelSelectionPromptResponseFormat` (inherits an agent's own prompt format — e.g. `'JSON'` —
   *      when `BaseAgent` executes a shared agent-type system prompt whose `ResponseFormat` is `'Any'`)
   */
  private resolveEffectiveResponseFormat(
    promptResponseFormat: string | null | undefined,
    additionalParameters: Record<string, unknown> | undefined,
    modelSelectionPromptResponseFormat?: string | null,
  ): string | undefined {
    const override = additionalParameters?.responseFormat as string | undefined;
    if (override !== undefined) {
      return override !== 'Any' ? override : undefined;
    }
    if (promptResponseFormat && promptResponseFormat !== 'Any') {
      return promptResponseFormat;
    }
    if (modelSelectionPromptResponseFormat && modelSelectionPromptResponseFormat !== 'Any') {
      return modelSelectionPromptResponseFormat;
    }
    return undefined;
  }

  /**
   * Parses `ModelSpecificResponseFormat` from the executing prompt, falling back to
   * `modelSelectionPrompt.ModelSpecificResponseFormat` when the main prompt leaves it unset.
   * Called only when `effectiveResponseFormat` is active (e.g. `JSON` or `ModelSpecific` on the
   * executing prompt or via a scoped override). This preserves provider-specific parameters
   * (such as Gemini `thinkingConfig`) authored on an agent's own prompt when `BaseAgent` executes
   * a shared system prompt with `ModelSelectionMode === 'Agent'`. Note: for providers that read
   * `modelSpecificResponseFormat` as a `response_format` schema under `ModelSpecific` (e.g. Azure,
   * Groq, Fireworks), the selection prompt's value also applies when the executing prompt omits it.
   */
  private resolveModelSpecificResponseFormat(
    prompt: MJAIPromptEntityExtended,
    modelSelectionPrompt?: MJAIPromptEntityExtended
  ): unknown {
    const rawFormat = prompt.ModelSpecificResponseFormat || modelSelectionPrompt?.ModelSpecificResponseFormat;
    if (!rawFormat) {
      return undefined;
    }
    try {
      return JSON.parse(rawFormat);
    } catch (e) {
      const sourceName = prompt.ModelSpecificResponseFormat ? prompt.Name : (modelSelectionPrompt?.Name ?? prompt.Name);
      console.warn(`AIPromptRunner: failed to parse ModelSpecificResponseFormat on prompt ${sourceName}; ignoring`, e);
      return undefined;
    }
  }

  /**
   * Decides whether a prompt's StopSequences should be sent to the model.
   *
   * StopSequences are commonly paired with AssistantPrefill to fence JSON output:
   * prefill the assistant turn with "```json" and stop on the closing "\n```".
   * That pairing is ONLY safe when native prefill is applied — prefill guarantees the
   * response BEGINS at the fence, so the only "\n```" in the output is the closing one.
   *
   * Without native prefill, a model that adds any preamble before the fence
   * (e.g. Gemini emitting `Here is the JSON requested:\n```json\n{...}`) manufactures a
   * "\n```" at the OPENING fence, so the stop fires immediately and truncates the response
   * to just the preamble (an empty/invalid result). To avoid that, when a prompt uses
   * AssistantPrefill but the resolved model/vendor does NOT support native prefill, we skip
   * the stop sequences entirely and let the full response through — downstream JSON
   * extraction strips the fence/preamble.
   *
   * Prompts that declare StopSequences WITHOUT AssistantPrefill are treated as independent
   * (not part of the prefill/fence optimization) and are always applied.
   */
  private shouldApplyStopSequences(
    prompt: MJAIPromptEntityExtended,
    model: MJAIModelEntityExtended,
    vendorId: string | null,
    llm: BaseLLM
  ): boolean {
    // Not part of the prefill/fence optimization → always honor.
    if (!prompt.AssistantPrefill) {
      return true;
    }
    // Prefill-paired → only safe to apply when native prefill is actually supported.
    return this.resolveSupportsPrefill(model, vendorId, llm);
  }

  private resolveSupportsPrefill(
    model: MJAIModelEntityExtended,
    vendorId: string | null,
    llm: BaseLLM
  ): boolean {
    // Start with the code-level default from the BaseLLM subclass
    let supportsPrefill = llm.SupportsPrefill;

    // Model-level override (null = inherit from code default)
    if (model.SupportsPrefill != null) {
      supportsPrefill = model.SupportsPrefill;
    }

    // Vendor-level override (null = inherit)
    if (vendorId) {
      const modelVendor = model.ModelVendors.find(
        mv => UUIDsEqual(mv.VendorID, vendorId) && mv.Status === 'Active'
      );
      if (modelVendor?.SupportsPrefill != null) {
        supportsPrefill = modelVendor.SupportsPrefill;
      }
    }

    return supportsPrefill;
  }


  /**
   * Applies assistant prefill to ChatParams based on prompt configuration and provider support.
   * Handles the full prefill resolution logic including fallback to system instructions.
   */
  private applyAssistantPrefill(
    chatParams: ChatParams,
    prompt: MJAIPromptEntityExtended,
    model: MJAIModelEntityExtended,
    vendorId: string | null,
    llm: BaseLLM
  ): void {
    const prefillText = prompt.AssistantPrefill;
    if (!prefillText) {
      return; // No prefill configured on this prompt
    }

    const supportsPrefill = this.resolveSupportsPrefill(model, vendorId, llm);

    if (supportsPrefill) {
      // Provider supports native prefill — use it directly
      chatParams.assistantPrefill = prefillText;
      return;
    }

    // Provider does NOT support native prefill — check fallback mode
    const fallbackMode = prompt.PrefillFallbackMode;

    if (fallbackMode === 'SystemInstruction') {
      // Inject a system instruction telling the model to start with the prefill text.
      // Append to the existing system message rather than adding a new one,
      // since some providers only support a single system message entry.
      const fallbackTemplate = this.resolvePrefillFallbackText(model, vendorId);
      // Function replacement — prefill text routinely contains `$` (LaTeX `$$`,
      // currency, JSON). See issue #3171.
      const fallbackInstruction = fallbackTemplate.replace(/\{\{prefill\}\}/g, () => prefillText);

      const existingSystemMsg = chatParams.messages.find(m => m.role === ChatMessageRole.system);
      if (existingSystemMsg && typeof existingSystemMsg.content === 'string') {
        existingSystemMsg.content += '\n\n' + fallbackInstruction;
      } else {
        // No existing system message — add one
        chatParams.messages.unshift({
          role: ChatMessageRole.system,
          content: fallbackInstruction
        });
      }
    }
    // 'Ignore' and 'None' — silently skip, no action needed
  }

  /**
   * Default fallback instruction text used when no PrefillFallbackText is configured
   * at any level of the AIModelType → AIModel → AIModelVendor cascade.
   */
  private static readonly DEFAULT_PREFILL_FALLBACK = '# **CRITICAL**\nYour response must start with exactly: {{prefill}}\nDo not add quotes, markdown formatting, or any other characters before it.';

  /**
   * Resolves the prefill fallback instruction text using the cascade:
   * AIModelType → AIModel → AIModelVendor (most specific non-null wins).
   * Falls back to DEFAULT_PREFILL_FALLBACK if none are configured.
   */
  private resolvePrefillFallbackText(
    model: MJAIModelEntityExtended,
    vendorId: string | null
  ): string {
    // Start with model type default
    const modelType = AIEngine.Instance.ModelTypesByID.get(NormalizeUUID(model.AIModelTypeID));
    let fallbackText: string | null = modelType?.PrefillFallbackText ?? null;

    // Model-level override
    if (model.PrefillFallbackText != null) {
      fallbackText = model.PrefillFallbackText;
    }

    // Vendor-level override
    if (vendorId) {
      const modelVendor = model.ModelVendors.find(
        mv => UUIDsEqual(mv.VendorID, vendorId) && mv.Status === 'Active'
      );
      if (modelVendor?.PrefillFallbackText != null) {
        fallbackText = modelVendor.PrefillFallbackText;
      }
    }

    return fallbackText ?? AIPromptRunner.DEFAULT_PREFILL_FALLBACK;
  }

  /**
   * Executes the model with retry logic for validation failures
   */
  private async executeWithValidationRetries(
    selectedModel: MJAIModelEntityExtended,
    renderedPromptText: string,
    prompt: MJAIPromptEntityExtended,
    params: AIPromptParams,
    promptRun: MJAIPromptRunEntityExtended,
    allCandidates: ModelVendorCandidate[],
    vendorDriverClass?: string,
    vendorApiName?: string,
    vendorSupportsEffortLevel?: boolean,
    modelEffortLevel?: number,
    credentialAvailability?: Map<string, boolean>,
    promptModelConfiguration?: AIPromptConfiguration | null
  ): Promise<{
    modelResult: ChatResult;
    parsedResult: { result: unknown; validationResult?: ValidationResult };
    validationAttempts: ValidationAttempt[];
    cumulativeTokens: {
      promptTokens: number;
      completionTokens: number;
      totalCost: number;
      thinkingTokens: number | null;
    };
  }> {
    const validationAttempts: ValidationAttempt[] = [];
    const maxRetries = Math.max(0, prompt.MaxRetries || 0);
    let lastError: Error | null = null;
    
    // Track cumulative token usage across all attempts
    let cumulativePromptTokens = 0;
    let cumulativeCompletionTokens = 0;
    let cumulativeCost = 0;
    // Null-preserving sum: stays null while all attempts leave thinkingTokens unreported.
    let cumulativeThinkingTokens: number | null = null;

    for (let attempt = 0; attempt <= maxRetries; attempt++) {
      try {
        // Check for cancellation before each attempt
        if (params.cancellationToken?.aborted) {
          throw new Error('Execution was cancelled during validation retries');
        }

        if (attempt > 0) {
          LogStatus(`   🔄 Retrying execution due to validation failure, attempt ${attempt + 1}/${maxRetries + 1}`);
          await this.ApplyRetryDelay(prompt, attempt);
        }

        // Execute the AI model with failover support
        const modelResult = await this.executeModelWithFailover(
          selectedModel,
          renderedPromptText,
          prompt,
          params,
          promptRun.VendorID,
          params.conversationMessages,
          params.templateMessageRole || 'system',
          params.cancellationToken,
          allCandidates, // Pass the candidates from initial selection
          promptRun,
          vendorDriverClass,
          vendorApiName,
          vendorSupportsEffortLevel,
          modelEffortLevel,
          credentialAvailability, // Reuse credential probes from selection
          promptModelConfiguration
        );

        // Check for fatal errors - don't attempt validation/retry on these
        // Fatal errors (like ContextLengthExceeded when all models exhausted) cannot be resolved by retrying
        if (!modelResult.success && modelResult.errorInfo?.severity === 'Fatal') {
          // Record the fatal error attempt
          const validationAttempt: ValidationAttempt = {
            attemptNumber: attempt + 1,
            success: false,
            errorMessage: modelResult.errorMessage || 'Fatal error occurred',
            rawOutput: '',
            timestamp: new Date(),
          };
          validationAttempts.push(validationAttempt);

          // Return immediately - no point in validation or retries for fatal errors
          return {
            modelResult,
            parsedResult: {
              result: null,
              validationResult: undefined
            },
            validationAttempts,
            cumulativeTokens: {
              promptTokens: cumulativePromptTokens,
              completionTokens: cumulativeCompletionTokens,
              totalCost: cumulativeCost,
              thinkingTokens: cumulativeThinkingTokens,
            },
          };
        }

        // Accumulate token usage from this attempt
        if (modelResult.data?.usage) {
          cumulativePromptTokens += modelResult.data.usage.promptTokens || 0;
          cumulativeCompletionTokens += modelResult.data.usage.completionTokens || 0;
          cumulativeCost += modelResult.data.usage.cost || 0;
          const attemptThinking = modelResult.data.usage.thinkingTokens;
          if (typeof attemptThinking === 'number' && Number.isFinite(attemptThinking)) {
            cumulativeThinkingTokens = (cumulativeThinkingTokens ?? 0) + attemptThinking;
          }
        }

        // Empty model output (zero visible text and zero tool calls) is a failed LLM completion,
        // not a soft schema warning. Retry across ALL validation modes (including Warn and None)
        // up to maxRetries instead of returning an empty/invalid payload on attempt 1.
        if (this.isEmptyOutputFailure(modelResult)) {
          const emptyMessage = modelResult.errorMessage || 'No output received from model';
          const emptyValidationError = new ValidationErrorInfo('general', emptyMessage, undefined, ValidationErrorType.Failure);
          validationAttempts.push({
            attemptNumber: attempt + 1,
            success: false,
            errorMessage: emptyMessage,
            validationErrors: [emptyValidationError],
            rawOutput: '',
            timestamp: new Date(),
          });

          if (attempt < maxRetries) {
            lastError = new Error(emptyMessage);
            LogStatus(`   ⚠️ Empty model output on attempt ${attempt + 1}, will retry (failed completion)`);
            continue;
          }

          LogStatus(`   ⚠️ Empty model output on attempt ${attempt + 1}, stopping retries (max retries exceeded)`);
          modelResult.success = false;
          if (!modelResult.errorMessage) {
            modelResult.errorMessage = emptyMessage;
          }
          const emptyValidationResult = new ValidationResult();
          emptyValidationResult.Success = false;
          emptyValidationResult.Errors = [emptyValidationError];
          return {
            modelResult,
            parsedResult: { result: undefined, validationResult: emptyValidationResult },
            validationAttempts,
            cumulativeTokens: {
              promptTokens: cumulativePromptTokens,
              completionTokens: cumulativeCompletionTokens,
              totalCost: cumulativeCost,
              thinkingTokens: cumulativeThinkingTokens,
            },
          };
        }

        // Parse and validate the result
        const { result, validationResult, validationErrors } = await this.parseAndValidateResultEnhanced(
          modelResult,
          prompt,
          params.skipValidation,
          params.cleanValidationSyntax,
          promptRun,
          params,
        );

        // Record this validation attempt
        const validationAttempt: ValidationAttempt = {
          attemptNumber: attempt + 1,
          success: validationResult?.Success || false,
          errorMessage: validationErrors?.length ? validationErrors.map(e => e.Message).join('; ') : undefined,
          validationErrors,
          rawOutput: modelResult.data?.choices?.[0]?.message?.content || '',
          parsedOutput: result,
          timestamp: new Date(),
        };
        validationAttempts.push(validationAttempt);

        if (validationResult?.Success !== false) {
          // Validation succeeded, return the result
          return {
            modelResult,
            parsedResult: { result, validationResult },
            validationAttempts,
            cumulativeTokens: {
              promptTokens: cumulativePromptTokens,
              completionTokens: cumulativeCompletionTokens,
              totalCost: cumulativeCost,
              thinkingTokens: cumulativeThinkingTokens,
            },
          };
        }

        // Validation failed, check if we should retry
        // BUG FIX: Only retry in Strict mode, not in Warn or None modes
        const effectiveValidationBehavior = params?.validationBehavior || prompt.ValidationBehavior;
        // A turn that called tools is answered by its calls; only its narration failed. Retrying
        // would ask again and throw the calls away, so the turn is kept as it is.
        const calledTools = (modelResult.data?.choices?.[0]?.message?.toolCalls?.length ?? 0) > 0;
        if (effectiveValidationBehavior === 'Strict' && attempt < maxRetries && !calledTools) {
          lastError = new Error(`Validation failed: ${validationErrors?.map(e => e.Message).join('; ')}`);
          LogStatus(`   ⚠️ Validation failed on attempt ${attempt + 1}, will retry (Strict mode)`);
          continue; // Retry
        } else {
          // Either not strict mode or no more retries, return what we have
          const reason = effectiveValidationBehavior !== 'Strict'
            ? `${effectiveValidationBehavior || 'None'} mode - continuing with invalid output (no retry)`
            : calledTools ? 'the turn called tools — its calls are kept' : 'max retries exceeded';
          LogStatus(`   ⚠️ Validation failed on attempt ${attempt + 1}, stopping retries (${reason})`);
          return {
            modelResult,
            parsedResult: { result, validationResult },
            validationAttempts,
            cumulativeTokens: {
              promptTokens: cumulativePromptTokens,
              completionTokens: cumulativeCompletionTokens,
              totalCost: cumulativeCost,
              thinkingTokens: cumulativeThinkingTokens,
            },
          };
        }
      } catch (error) {
        // A cancellation ends the retries; the caller logs it and records the run as cancelled.
        if (this.isCancellation(error, params)) {
          throw error;
        }
        lastError = error;
        this.logError(error, {
          category: 'ExecutionRetry',
          severity: attempt < maxRetries ? 'warning' : 'error',
          metadata: {
            attempt: attempt + 1,
            maxRetries: maxRetries + 1,
            modelName: selectedModel.Name
          },
          maxErrorLength: params.maxErrorLength
        });

        // Record failed attempt
        const validationAttempt: ValidationAttempt = {
          attemptNumber: attempt + 1,
          success: false,
          errorMessage: error.message,
          rawOutput: '',
          timestamp: new Date(),
        };
        validationAttempts.push(validationAttempt);

        if (attempt === maxRetries) {
          throw error; // Last attempt, propagate error
        }
      }
    }

    // Should not reach here, but just in case
    throw lastError || new Error('Execution failed after all retry attempts');
  }

  /**
   * True when a provider returned neither visible text nor native tool calls (and not a
   * provider-rejected tool call that the tool loop is meant to correct).
   */
  private isEmptyModelOutput(modelResult: ChatResult): boolean {
    const choice = modelResult.data?.choices?.[0];
    const message = choice?.message;
    const rawContent = message?.content;
    const hasVisibleText = typeof rawContent === 'string'
      ? rawContent.trim().length > 0
      : Boolean(rawContent);
    const hasToolCalls = (message?.toolCalls?.length ?? 0) > 0;
    const isRejectedToolCall =
      choice?.finish_reason === CHAT_FINISH_REASON_MALFORMED_TOOL_CALL ||
      choice?.finish_reason === CHAT_FINISH_REASON_UNEXPECTED_TOOL_CALL;
    return !hasVisibleText && !hasToolCalls && !isRejectedToolCall;
  }

  /**
   * True when a model call produced an empty-output failure that should be retried regardless
   * of whether the prompt's `ValidationBehavior` is `'Strict'`, `'Warn'`, or `'None'`.
   */
  private isEmptyOutputFailure(modelResult: ChatResult): boolean {
    if (modelResult.success) {
      return this.isEmptyModelOutput(modelResult);
    }
    if (modelResult.errorInfo?.severity === 'Fatal' || this.IsCallerCancellation(modelResult.errorInfo)) {
      return false;
    }
    return /no output received from model/i.test(modelResult.errorMessage ?? '');
  }

  /**
   * Generates a JSON schema from an example object for validation
   */
  private generateSchemaFromExample(example: unknown): object {
    if (typeof example !== 'object' || example === null) {
      return { type: 'object' };
    }

    const schema: any = {
      type: 'object',
      properties: {},
      required: [],
      additionalProperties: true, // Allow additional properties for flexibility with examples
    };

    // Check if this entire object appears to be a placeholder/example
    const isPlaceholderObject = this.isObjectLikelyPlaceholder(example);

    for (const [key, value] of Object.entries(example)) {
      // For placeholder objects, generate very permissive schemas
      if (isPlaceholderObject) {
        // Don't define specific properties for placeholder objects
        // Just indicate it should be an object with any properties
        schema.properties = {};
        schema.required = [];
        break;
      }
      
      // Check if the key ends with '?' to indicate optional property (TypeScript style)
      const isOptional = key.endsWith('?');
      const cleanKey = isOptional ? key.slice(0, -1) : key;
      
      schema.properties[cleanKey] = this.generateSchemaForValue(value);
      
      // Don't make fields required if:
      // 1. They're marked as optional with '?'
      // 2. They look like placeholder/example values
      const isPlaceholder = this.isLikelyPlaceholder(cleanKey, value);
      if (!isOptional && !isPlaceholder) {
        schema.required.push(cleanKey);
      }
    }

    return schema;
  }

  /**
   * Detects if a key/value pair looks like a placeholder or example value
   */
  private isLikelyPlaceholder(key: string, value: unknown): boolean {
    // Check if key contains common placeholder patterns
    const placeholderKeyPatterns = /^(param|example|placeholder|sample|dummy|test)/i;
    if (placeholderKeyPatterns.test(key)) {
      return true;
    }

    // Check if string value contains common placeholder text
    if (typeof value === 'string') {
      // "your … here" / "insert … here" are scanned linearly: as `.*` alternatives in this regex
      // they were polynomial on long OutputExample strings (#4819).
      const placeholderValuePatterns = /(goes here|placeholder|example|sample value|value\d+|UUID)/i;
      if (placeholderValuePatterns.test(value) || ContainsPlaceholderPhrase(value)) {
        return true;
      }
    }

    return false;
  }

  /**
   * Detects if an entire object looks like it contains only placeholder/example data
   */
  private isObjectLikelyPlaceholder(obj: unknown): boolean {
    if (typeof obj !== 'object' || obj === null || Array.isArray(obj)) {
      return false;
    }

    const entries = Object.entries(obj);
    
    // If object has placeholder-like keys (param1, param2, etc)
    const hasPlaceholderKeys = entries.some(([key]) => 
      /^(param\d+|key\d+|value\d+|example\d+|placeholder\d+)$/i.test(key)
    );

    // If all values are simple placeholders
    const allValuesArePlaceholders = entries.every(([key, value]) => 
      this.isLikelyPlaceholder(key, value)
    );

    return hasPlaceholderKeys || allValuesArePlaceholders;
  }

  /**
   * Generates schema for a specific value type
   */
  private generateSchemaForValue(value: unknown): object {
    if (value === null) {
      return { type: 'null' };
    }

    switch (typeof value) {
      case 'string':
        return { type: 'string' };
      case 'number':
        return { type: 'number' };
      case 'boolean':
        return { type: 'boolean' };
      case 'object':
        if (Array.isArray(value)) {
          if (value.length > 0) {
            return {
              type: 'array',
              items: this.generateSchemaForValue(value[0]),
              minItems: 0, // Don't require minimum items for example arrays
            };
          } else {
            return { type: 'array', minItems: 0 };
          }
        } else {
          return this.generateSchemaFromExample(value);
        }
      default:
        return { type: 'string' }; // Fallback
    }
  }

  /**
   * Enhanced parsing and validation with detailed error reporting and JSON repair capabilities.
   * 
   * @param modelResult - The raw result from the AI model
   * @param prompt - The AI prompt entity containing configuration
   * @param skipValidation - Whether to skip validation
   * @param cleanValidationSyntax - Whether to clean validation syntax from results
   * @param params - Optional prompt parameters containing additional configuration like attemptJSONRepair
   * @returns Parsed result with optional validation results and errors
   */
  /**
   * Whether `text` parses as JSON once CleanJSON has stripped fences and prose around it — the test
   * for "is this an envelope or plain prose?" under implicit control flow. Never throws.
   */
  private parsesAsJSON(text: string): boolean {
    const trimmed = text.trimStart();
    if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
      try {
        JSON.parse(text);
        return true;
      } catch {
        // Fall through to CleanJSON extraction
      }
    }
    // Plain prose (including Markdown links `[text](url)`, checkboxes `- [ ]`, and citations `[1]`)
    // cannot parse as JSON; avoid invoking CleanJSON here so normal replies do not emit noisy
    // "No JSON found in the input." warnings.
    if (!MayContainJSONPayload(trimmed)) {
      return false;
    }
    try {
      JSON.parse(CleanJSON(text) ?? text);
      return true;
    } catch {
      return false;
    }
  }

  private async parseAndValidateResultEnhanced(
    modelResult: ChatResult,
    prompt: MJAIPromptEntityExtended,
    skipValidation: boolean = false,
    cleanValidationSyntax: boolean = false,
    currentPromptRun: MJAIPromptRunEntityExtended,
    params?: AIPromptParams,
  ): Promise<{
    result: unknown;
    validationResult?: ValidationResult;
    validationErrors?: ValidationErrorInfo[];
  }> {
    const validationErrors: ValidationErrorInfo[] = [];
    let rawOutput: string | undefined;
    
    try {
      if (!modelResult.success) {
        throw new Error(`Model execution failed: ${modelResult.errorMessage}`);
      }

      rawOutput = modelResult.data?.choices?.[0]?.message?.content;
      if (!rawOutput) {
        // A native tool call IS the model's answer. Providers return `content: null` on a turn
        // that is nothing but calls, so reading emptiness as "no output" turns the designed
        // native response into a validation failure — a warning on every native turn under
        // `ValidationBehavior: 'Warn'`, and under `'Strict'` a retry that cannot ever succeed,
        // because retrying asks the same question of a model that already answered it correctly.
        //
        // There is also nothing here to parse: `OutputType` describes the shape of TEXT output,
        // and tool-call arguments arrive already structured and already schema-checked by the
        // provider. The callers that care read them off `chatResult` directly — the agent loop
        // via `LoopAgentType`, the eval harness via its own turn extractor.
        if ((modelResult.data?.choices?.[0]?.message?.toolCalls?.length ?? 0) > 0) {
          return { result: null };
        }
        throw new Error('No output received from model');
      }

      // Implicit control flow: "reply in plain text when the task is complete" — prose IS the
      // designed terminal form, so on a prompt whose OutputType is 'object' a reply that is not JSON is
      // the answer, not a malformed envelope. Validating it as JSON marks every such prompt run
      // Failed and spends a "Repair JSON" model call trying to fix prose.
      // A reply that does parse as JSON — an honoured envelope — takes the normal path.
      if (prompt.OutputType === 'object' && GetToolCallingDecision(modelResult)?.controlFlow === 'implicit' && !this.parsesAsJSON(rawOutput)) {
        const accepted = new ValidationResult();
        accepted.Success = true;
        return { result: rawOutput, validationResult: accepted };
      }

      // Parse based on output type
      let parsedResult: unknown = rawOutput;

      try {
        switch (prompt.OutputType) {
          case 'string':
            parsedResult = this.parseStringOutput(rawOutput);
            break;

          case 'number':
            parsedResult = this.parseNumberOutput(rawOutput, skipValidation, validationErrors);
            break;

          case 'boolean':
            parsedResult = this.parseBooleanOutput(rawOutput, skipValidation, validationErrors);
            break;

          case 'date':
            parsedResult = this.parseDateOutput(rawOutput, skipValidation, validationErrors);
            break;

          case 'object':
            parsedResult = await this.parseObjectOutput(
              rawOutput, 
              prompt, 
              skipValidation, 
              cleanValidationSyntax, 
              validationErrors,
              currentPromptRun,
              params
            );
            break;
            
          default:
            parsedResult = rawOutput;
        }
      } catch (parseError) {
        // Type parsing failed
        const validationResult = new ValidationResult();
        validationResult.Success = false;
        const error = new ValidationErrorInfo('parseAndValidateResultEnhanced', `Invalid OutputExample JSON: ${parseError.message}`, rawOutput, ValidationErrorType.Failure);
        validationErrors.push(error);
        validationResult.Errors = validationErrors;
        return { result: rawOutput, validationResult, validationErrors };
      }

      // Perform JSON schema validation for object types
      if (!skipValidation && prompt.OutputExample && prompt.OutputType === 'object' && parsedResult) {
        try {
          const schemaValidationErrors = await this.validateAgainstSchema(parsedResult, prompt.OutputExample, prompt.ID);
          validationErrors.push(...schemaValidationErrors);
        } catch (schemaError) {
          const error = new ValidationErrorInfo('schema', `Schema validation failed: ${schemaError.message}`, undefined, ValidationErrorType.Failure);
          validationErrors.push(error);
        }
      }

      // Create validation result
      const validationResult = new ValidationResult();
      validationResult.Success = validationErrors.length === 0;
      validationResult.Errors = validationErrors;

      return { result: parsedResult, validationResult, validationErrors };

    } catch (error) {
      if (error instanceof AIPrivacyViolationError) {
        throw error;
      }
      this.logError(error, {
        category: 'ResultValidation',
        metadata: {
          rawOutput: rawOutput?.substring(0, 200),
          outputType: prompt.OutputType,
          parseAttempt: true
        },
        maxErrorLength: params?.maxErrorLength
      });

      // Handle validation behavior
      const validationResult = new ValidationResult();
      validationResult.Success = false;
      validationResult.Errors = validationErrors.length > 0 ? validationErrors : [
        new ValidationErrorInfo('general', error.message, undefined, ValidationErrorType.Failure)
      ];

      const effectiveValidationBehavior = params?.validationBehavior || prompt.ValidationBehavior;
      switch (effectiveValidationBehavior) {
        case 'Strict':
          return { result: undefined, validationResult, validationErrors: validationResult.Errors };
        case 'Warn':
          this.logError(error, {
            category: 'ValidationWarning',
            severity: 'warning',
            prompt: prompt,
            metadata: {
              validationPath: error.dataPath,
              validationMessage: error.message
            },
            maxErrorLength: params?.maxErrorLength
          });
          return { result: modelResult.data?.choices?.[0]?.message?.content, validationResult, validationErrors: validationResult.Errors };
        case 'None':
        default:
          // For None, we still return the validation result but mark as successful
          validationResult.Success = true;
          return { result: modelResult.data?.choices?.[0]?.message?.content, validationResult, validationErrors: [] };
      }
    }
  }

  /**
   * Parses a string output value.
   * 
   * @param rawOutput - The raw output from the model
   * @returns The parsed string value
   */
  private parseStringOutput(rawOutput: string): string {
    return rawOutput.toString();
  }

  /**
   * Parses a number output value with validation.
   * 
   * @param rawOutput - The raw output from the model
   * @param skipValidation - Whether to skip validation
   * @param validationErrors - Array to collect validation errors
   * @returns The parsed number value
   * @throws Error if the value cannot be parsed as a number and validation is enabled
   */
  private parseNumberOutput(
    rawOutput: string, 
    skipValidation: boolean, 
    validationErrors: ValidationErrorInfo[]
  ): number {
    const numberResult = parseFloat(rawOutput);
    if (isNaN(numberResult)) {
      if (!skipValidation) {
        const error = new ValidationErrorInfo('output', `Expected number output but got: ${rawOutput}`, rawOutput, ValidationErrorType.Failure);
        validationErrors.push(error);
        throw new Error(error.Message);
      }
      return numberResult; // Will be NaN if skipValidation is true
    }
    return numberResult;
  }

  /**
   * Parses a boolean output value with flexible input handling.
   * 
   * @param rawOutput - The raw output from the model
   * @param skipValidation - Whether to skip validation
   * @param validationErrors - Array to collect validation errors
   * @returns The parsed boolean value
   * @throws Error if the value cannot be parsed as a boolean and validation is enabled
   */
  private parseBooleanOutput(
    rawOutput: string, 
    skipValidation: boolean, 
    validationErrors: ValidationErrorInfo[]
  ): boolean {
    const lowerOutput = rawOutput.toLowerCase().trim();
    if (['true', 'yes', '1'].includes(lowerOutput)) {
      return true;
    } else if (['false', 'no', '0'].includes(lowerOutput)) {
      return false;
    } else if (!skipValidation) {
      const error = new ValidationErrorInfo('output', `Expected boolean output but got: ${rawOutput}`, rawOutput, ValidationErrorType.Failure);
      validationErrors.push(error);
      throw new Error(error.Message);
    }
    return false; // Default to false if skipValidation is true
  }

  /**
   * Parses a date output value with validation.
   * 
   * @param rawOutput - The raw output from the model
   * @param skipValidation - Whether to skip validation
   * @param validationErrors - Array to collect validation errors
   * @returns The parsed Date value
   * @throws Error if the value cannot be parsed as a date and validation is enabled
   */
  private parseDateOutput(
    rawOutput: string, 
    skipValidation: boolean, 
    validationErrors: ValidationErrorInfo[]
  ): Date {
    const dateResult = new Date(rawOutput);
    if (isNaN(dateResult.getTime()) && !skipValidation) {
      const error = new ValidationErrorInfo('output', `Expected date output but got: ${rawOutput}`, rawOutput, ValidationErrorType.Failure);
      validationErrors.push(error);
      throw new Error(error.Message);
    }
    return dateResult;
  }

  /**
   * Parses a reply that starts with `{` or `[` but failed a plain parse. For object output, a
   * complete leading JSON value followed by stray text (#3065) is used and the dropped tail is
   * logged; anything else goes through `CleanJSON` as before, and its parse error reaches the caller.
   */
  private parseWithTrailingFragment(rawOutput: string, prompt: MJAIPromptEntityExtended): unknown {
    if (prompt.OutputType === 'object') {
      const leading = ExtractLeadingJSONValue(rawOutput);
      if (leading) {
        const tail = leading.Tail.trim();
        const shown = tail.length > 200 ? `${tail.slice(0, 200)}…` : tail;
        console.warn(`AIPromptRunner: prompt "${prompt.Name}" returned a complete JSON value followed by ${tail.length} characters of stray text; using the value and dropping: ${shown}`);
        return leading.Value;
      }
    }
    return JSON.parse(CleanJSON(rawOutput));
  }

  /**
   * Parses an object (JSON) output value with optional repair capabilities.
   * 
   * @param rawOutput - The raw output from the model
   * @param prompt - The AI prompt entity containing configuration
   * @param skipValidation - Whether to skip validation
   * @param cleanValidationSyntax - Whether to clean validation syntax
   * @param validationErrors - Array to collect validation errors
   * @param params - Optional prompt parameters containing attemptJSONRepair flag
   * @returns The parsed object value
   * @throws Error if the value cannot be parsed as JSON and validation is enabled
   */
  private async parseObjectOutput(
    rawOutput: string,
    prompt: MJAIPromptEntityExtended,
    skipValidation: boolean,
    cleanValidationSyntax: boolean,
    validationErrors: ValidationErrorInfo[],
    currentPromptRun: MJAIPromptRunEntityExtended,
    params?: AIPromptParams
  ): Promise<unknown> {
    let parsedResult: unknown;
    
    try {
      // Fast path: when rawOutput already begins with '{' or '[', try native JSON.parse
      // directly before running CleanJSON's multi-pass regex extraction.
      const trimmed = rawOutput.trimStart();
      if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
        try {
          parsedResult = JSON.parse(rawOutput);
        } catch {
          parsedResult = this.parseWithTrailingFragment(rawOutput, prompt);
        }
      } else {
        parsedResult = JSON.parse(CleanJSON(rawOutput));
      }
    } catch (jsonError) {
      // If attemptJSONRepair is enabled and we're dealing with object output
      if (params?.attemptJSONRepair && prompt.OutputType === 'object') {
        parsedResult = await this.attemptJSONRepair(rawOutput, jsonError, params, currentPromptRun);
      } else {
        // Original error handling
        if (!skipValidation) {
          const error = new ValidationErrorInfo('output', `Expected JSON object but got invalid JSON: ${rawOutput}`, rawOutput, ValidationErrorType.Failure);
          validationErrors.push(error);
          throw new Error(error.Message);
        }
        return rawOutput; // Return raw output if skipping validation
      }
    }
    
    // Clean validation syntax if needed. An OutputExample alone does not ask for it under
    // ValidationBehavior 'None': that prompt opted out of validation, and cleaning rewrites reply
    // keys such as "Is it urgent?" (#4827). An explicit cleanValidationSyntax still cleans.
    const validationOff = (params?.validationBehavior || prompt.ValidationBehavior) === 'None';
    if (parsedResult && (cleanValidationSyntax || (!skipValidation && !validationOff && prompt.OutputExample))) {
      parsedResult = this._jsonValidator.cleanValidationSyntax<unknown>(parsedResult);
    }
    
    return parsedResult;
  }

  /**
   * Resolves the parse error that actually describes the model's output.
   *
   * The error reaching the repair path comes from `JSON.parse(CleanJSON(rawOutput))`, so it may
   * describe one of CleanJSON's intermediate transforms rather than the response itself. That
   * distinction is not cosmetic: a repair pass needs the failure offset in the *original* bytes,
   * and the AI repair prompt is actively misled by an error describing text it was never shown.
   *
   * Observed in production: an unescaped quote at offset 23011 was reported as
   * `Unexpected token 'm', "mermaid\ns"...` because CleanJSON had extracted a mermaid fence out of
   * a string value before failing. Every downstream consumer — the repair model, the validation
   * record, the logs — inherited that misdiagnosis.
   *
   * @param rawOutput - The model's unmodified output
   * @param originalError - The error caught upstream, used as a fallback
   * @returns The message that best describes what is wrong with `rawOutput`
   */
  private resolveTrueParseError(rawOutput: string, originalError: Error): string {
    try {
      JSON.parse(rawOutput);
    } catch (directError: unknown) {
      return directError instanceof Error ? directError.message : String(directError);
    }
    // rawOutput parses cleanly, so the failure came from a later stage; the caller's error stands.
    return originalError.message;
  }

  /**
   * Attempts to repair malformed JSON using a multi-step process: JSON5, then deterministic
   * lexical repair, then an AI repair prompt.
   *
   * @param rawOutput - The malformed JSON string
   * @param originalError - The original parsing error
   * @param params - Prompt parameters containing contextUser
   * @returns The repaired and parsed JSON object
   * @throws Error if JSON repair fails
   */
  private async attemptJSONRepair(
    rawOutput: string,
    originalError: Error,
    params: AIPromptParams,
    currentPromptRun: MJAIPromptRunEntityExtended
  ): Promise<unknown> {
    // Step 0: First, see if the raw output has any { } [ ] characters at all
    // if not, we KNOW it is not JSON and we should not attempt to repair it
    if (!rawOutput.includes('{') && !rawOutput.includes('[')) {
      this.logError(new Error('Raw output does not contain any JSON-like characters'), {
        category: 'JSONRepairSkipped',
        metadata: {
          originalError: originalError.message,
          rawOutput: rawOutput.substring(0, 500)
        },
        maxErrorLength: params.maxErrorLength
      });
      throw new Error(`JSON repair skipped: raw output does not contain JSON-like characters. Original error: ${originalError.message}`);
    }

    // Step 1: Try JSON5 parsing
    try {
      this.logStatus('   🔧 Attempting JSON repair with JSON5...', true, params);
      // first try to clean JSON in case we have it in a markdown block
      let jsonToParse = rawOutput
      try {
        jsonToParse = CleanJSON(rawOutput);
      }
      catch (cleanError) {
        this.logError(cleanError, {
          category: 'JSONCleaningFailed',
          metadata: {
            originalError: originalError.message,
            rawOutput: rawOutput.substring(0, 500)
          },
          maxErrorLength: params.maxErrorLength
        });
      }
      const json5Result = JSON5.parse(jsonToParse);
      this.logStatus('   ✅ JSON5 successfully parsed the malformed JSON', true, params);
      currentPromptRun._jsonRepairInfo = {
        repaired: true,
        method: 'JSON5',
        originalError: originalError.message,
        rawOutputPrefix: rawOutput.substring(0, 200)
      };
      return json5Result;
    } catch (json5Error) {
      // The error handed to us may describe a CleanJSON transform rather than the model's actual
      // output — CleanJSON rewrites the text through several passes before failing, and the error
      // that escapes describes whatever it was holding at the end. Repairing, and telling a model
      // what to repair, both require the real syntax error against the real bytes.
      const trueError = this.resolveTrueParseError(rawOutput, originalError);

      // Step 2: Deterministic lexical repair. The dominant failure by far is an unescaped quote or
      // raw control character inside a string value — models embed mermaid diagrams, HTML mockups
      // and code samples in markdown fields and miss an escape. JSON5 cannot help (an unescaped
      // quote closes a string in JSON5 too), but the defect is mechanical, so fixing it needs no
      // model call. Runs before the AI stage: it is microseconds against an LLM round-trip on a
      // payload that may be tens of KB, and it cannot invent content the way a model can.
      const lexicalRepair = RepairJSONEscaping(rawOutput);
      if (lexicalRepair.repaired) {
        this.logStatus(
          `   ✅ Lexical repair fixed ${lexicalRepair.repairedOffsets.length} unescaped character(s)`,
          true,
          params
        );
        currentPromptRun._jsonRepairInfo = {
          repaired: true,
          method: 'LexicalEscaping',
          originalError: trueError,
          rawOutputPrefix: rawOutput.substring(0, 200),
          repairedOffsets: lexicalRepair.repairedOffsets
        };
        return lexicalRepair.value;
      }

      // Step 3: Use AI to repair the JSON
      // Opus R12-H2 / Astra R12-H5 / R13-H3: Refuse nested global-engine AI JSON repair on secondary
      // database providers so tenant JSON cannot be dispatched to a primary-DB model/vendor.
      const effectiveProvider = this.resolveEffectiveProvider(params);
      if (IsSecondaryProviderRelativeToEngine(AIEngine.Instance, effectiveProvider)) {
        throw new Error(
          `AI-based JSON repair is disabled on secondary database providers to prevent unisolated global model/vendor dispatch. Original error: ${trueError}`,
        );
      }

      this.logStatus('   🤖 JSON5 and lexical repair failed, attempting AI-based JSON repair...', true, params);

      try {
        // Find the "Repair JSON" prompt in the "MJ: System" category
        const repairPrompt = AIEngine.Instance.Prompts.find(p => p.Name.trim().toLowerCase() === 'repair json' && p.Category.trim().toLowerCase() === 'mj: system');
        if (!repairPrompt) {
          throw new Error('Repair JSON prompt not found in MJ: System category');
        }
        
        // Run the repair prompt
        // The repair runs inside the caller's run, so it runs on the caller's user, configuration and
        // credentials — under RuntimeOnly it must not reach a key the caller's prompt could not.
        const repairResult = await this.ExecutePrompt({
          ...this.nestedPromptScope(params),
          parentPromptRunId: currentPromptRun.ID,
          prompt: repairPrompt,
          data: {
            ERROR_MESSAGE: trueError,
            MALFORMED_JSON: rawOutput
          },
          skipValidation: true, // one shot, fix or no fix: no validation retries on the repair itself.
          // attemptJSONRepair is deliberately NOT set, so a repair can never start a repair of its own.
          // That keeps every run within two levels of an agent step's target, which is as far as
          // vwAIUsageFacts looks for the agent run (pinned by the nesting-depth tests).
          agentId: params.agentId,
          UserID: ResolvePromptRunUserID({ UserID: params.UserID, ContextUser: params.contextUser }) ?? undefined,
        });
        
        if (!repairResult.success || !repairResult.result) {
          throw new Error('AI-based JSON repair failed' + (repairResult.errorMessage ? `: ${repairResult.errorMessage}` : ''));
        }
        // if we get here we have the text result in the reapairResult.result so let's try to parse it
        const repairedJSON = JSON.parse(repairResult.result as string);
        // make sure repairedJSON is not this object: { error: "not_json" } -- if it is that means the LLM said it isn't JSOn
        if (repairedJSON && typeof repairedJSON === 'object' && Object.keys(repairedJSON).length === 1 && repairedJSON.error?.trim().toLowerCase() === 'not_json') {
          throw new Error('AI-based JSON repair returned a non-JSON response indicating it could not repair the JSON');
        }

        // if we get here, we successfully repaired the JSON!!!
        this.logStatus('   ✅ AI successfully repaired the JSON', true, params);
        currentPromptRun._jsonRepairInfo = {
          repaired: true,
          method: 'AIRepair',
          originalError: trueError,
          rawOutputPrefix: rawOutput.substring(0, 200),
          repairPromptRunId: repairResult.promptRun?.ID
        };
        return repairedJSON;
      } catch (aiRepairError) {
        // Both repair attempts failed — always log, this is unexpected LLM behavior
        this.logError(aiRepairError, {
          category: 'JSONRepairFailed',
          metadata: {
            originalError: trueError,
            json5Error: json5Error.message,
            lexicalRepairReason: lexicalRepair.reason,
            aiError: aiRepairError.message,
            rawOutput: rawOutput.substring(0, 500)
          },
          maxErrorLength: params.maxErrorLength
        });
        
        throw new Error(`JSON repair failed after JSON5, lexical and AI attempts: ${trueError}`);
      }
    }
  }


  /**
   * Returns the parsed form of a prompt's `OutputExample` JSON, memoized by content.
   * Parsing happens at most once per distinct example string for the life of the process;
   * parse failures are cached too (so malformed examples aren't re-parsed every attempt).
   */
  private getParsedOutputExample(outputExample: string): { parsed?: unknown; error?: string } {
    const cached = AIPromptRunner._outputExampleCache.get(outputExample);
    if (cached) {
      return cached;
    }
    let entry: { parsed?: unknown; error?: string };
    try {
      entry = { parsed: JSON.parse(outputExample) };
    } catch (parseError) {
      entry = { error: parseError instanceof Error ? parseError.message : String(parseError) };
    }
    AIPromptRunner._outputExampleCache.set(outputExample, entry);
    return entry;
  }

  /**
   * Validates parsed result against JSON schema derived from OutputExample
   */
  private async validateAgainstSchema(
    parsedResult: unknown,
    outputExample: string,
    promptId: string,
  ): Promise<ValidationErrorInfo[]> {
    const validationErrors: ValidationErrorInfo[] = [];

    try {
      // Parse the output example (cached by content — it's a static string reused across runs/retries)
      const { parsed: exampleObject, error: exampleParseError } = this.getParsedOutputExample(outputExample);
      if (exampleParseError) {
        const error = new ValidationErrorInfo('outputExample', `Invalid OutputExample JSON: ${exampleParseError}`, outputExample, ValidationErrorType.Failure);
        validationErrors.push(error);
        return validationErrors;
      }

      // Use the JSONValidator to validate against the example
      const validationResult = this._jsonValidator.validate(parsedResult, exampleObject);
      validationErrors.push(...validationResult.Errors);

      if (validationErrors.length !== 0) {
        LogStatus(`⚠️ Validation found ${validationErrors.length} issues for prompt ${promptId}:`);
        validationErrors.forEach((error, index) => {
          LogStatus(`   ${index + 1}. ${error.Source}: ${error.Message}`);
        });
        LogStatus(`   Note: Validation syntax in OutputExample:`);
        LogStatus(`   - '?' = optional field (e.g., "reasoning?": "...")`);
        LogStatus(`   - '*' = required but any content (e.g., "payload*": {})`);
        LogStatus(`   - ':type' = type validation (e.g., "age:number": 25)`);
        LogStatus(`   - ':[N+]' = array length (e.g., "items:[2+]": [])`);
      }
      
      /* FUTURE IMPLEMENTATION - Keep this commented for reference
      // Get or create cached validator for this prompt using static cache
      let validator = AIPromptRunner._schemaCache.get(promptId);
      
      if (!validator) {
        // Parse the output example
        let exampleObject: unknown;
        try {
          exampleObject = JSON.parse(outputExample);
        } catch (parseError) {
          const error = new ValidationErrorInfo('outputExample', `Invalid OutputExample JSON: ${parseError.message}`, outputExample, ValidationErrorType.Failure);
          validationErrors.push(error);
          return validationErrors;
        }

        // Generate schema from example
        const schema = this.generateSchemaFromExample(exampleObject);
        
        // Compile and cache the validator
        try {
          validator = this._ajv.compile(schema);
          AIPromptRunner._schemaCache.set(promptId, validator);
          const cacheStats = AIPromptRunner.getSchemaCacheStats();
          LogStatus(`📋 Compiled and cached JSON schema for prompt ${promptId} (global cache size: ${cacheStats.size})`);
        } catch (compileError) {
          const error = new ValidationErrorInfo('schema', `Failed to compile schema: ${compileError.message}`, schema, ValidationErrorType.Failure);
          validationErrors.push(error);
          return validationErrors;
        }
      }

      // Validate the result
      const isValid = validator(parsedResult);
      
      if (!isValid && validator.errors) {
        for (const ajvError of validator.errors) {
          const fieldPath = ajvError.instancePath || ajvError.schemaPath || 'root';
          const message = `${ajvError.instancePath || 'root'}: ${ajvError.message}`;
          const error = new ValidationErrorInfo(fieldPath, message, ajvError.data, ValidationErrorType.Failure);
          validationErrors.push(error);
        }
      }

      if (validationErrors.length === 0) {
        //LogStatus(`✅ Schema validation passed for prompt ${promptId}`);
      } else {
        LogStatus(`⚠️ Schema validation found ${validationErrors.length} potential issues for prompt ${promptId}:`);
        validationErrors.forEach((error, index) => {
          LogStatus(`   ${index + 1}. ${error.Source}: ${error.Message}`);
        });
        // Log additional context to help with debugging
        LogStatus(`   Note: The schema was generated from OutputExample. Consider:`);
        LogStatus(`   - Mark optional properties with '?' suffix (e.g., "subAgent?": {...})`)
        LogStatus(`   - Example values like "param1", "value1" are treated as placeholders`);
      }
      */

    } catch (error) {
      const validationError = new ValidationErrorInfo('validation', `Unexpected validation error: ${error.message}`, undefined, ValidationErrorType.Failure);
      validationErrors.push(validationError);
    }

    return validationErrors;
  }

  // ==================== PROMPT RUN LIFECYCLE ====================

  /**
   * Creates an AIPromptRun entity for execution tracking
   */
  private async createPromptRun(
    prompt: MJAIPromptEntityExtended,
    model: MJAIModelEntityExtended,
    params: AIPromptParams,
    systemPromptText: string,
    startTime: Date,
    vendorId?: string,
    modelSelectionInfo?: AIModelSelectionInfo,
    runType?: 'ParallelChild' | 'ParallelParent' | 'ResultSelector' | 'Single'
  ): Promise<MJAIPromptRunEntityExtended> {
    return this.CreateRunRecord(
      prompt,
      model,
      params,
      startTime,
      vendorId,
      modelSelectionInfo,
      (promptRun) => {
        this.applyChatRequestFields(promptRun, prompt, model, params, systemPromptText, startTime, vendorId);
        // An explicit run type (the consolidated parallel parent) wins over params.RunType.
        if (runType) {
          promptRun.RunType = runType;
        }
      }
    );
  }

  /**
   * Sets a prompt-run's chat-specific request fields: messages, prefill, sampling parameters,
   * response format, streaming, effort level, child prompt and the validation/retry columns. Called by
   * {@link BaseModelRunner.CreateRunRecord} just before the INSERT is queued.
   */
  private applyChatRequestFields(
    promptRun: MJAIPromptRunEntityExtended,
    prompt: MJAIPromptEntityExtended,
    model: MJAIModelEntityExtended,
    params: AIPromptParams,
    systemPromptText: string,
    startTime: Date,
    vendorId?: string
  ): void {
    // Set ChildPromptID if this is a hierarchical execution with child prompts
    if (params.childPrompts && params.childPrompts.length > 0) {
      promptRun.ChildPromptID = params.childPrompts[0].childPrompt.prompt.ID;
    }

    promptRun.StreamingEnabled = !!params.onStreaming;

    // Resolve and save the effort level used (same precedence as ChatParams resolution).
    // EffortLevel is a numeric column with a CHECK (1-100), so a provider-named level such as
    // 'xhigh' is deliberately not persisted here — it still reaches the driver via ChatParams.
    if (typeof params.effortLevel === 'number') {
      promptRun.EffortLevel = params.effortLevel;
    } else if (prompt.EffortLevel !== undefined && prompt.EffortLevel !== null) {
      promptRun.EffortLevel = prompt.EffortLevel;
    }
    // If neither is set, EffortLevel remains null (provider default was used)

    // Save the effective response format using the same precedence as executeModel
    const effectiveResponseFormat = this.resolveEffectiveResponseFormat(
      prompt.ResponseFormat,
      params.additionalParameters,
      params.modelSelectionPrompt?.ResponseFormat,
    );
    if (effectiveResponseFormat) {
      promptRun.ResponseFormat = effectiveResponseFormat as typeof prompt.ResponseFormat;
    }

    // Save the actual values that will be used (prompt defaults overridden by additionalParameters).
    // Uses the shared resolver so the persisted record matches what executeModel sends to the model.
    const resolvedParams = this.resolveScalarInferenceParams(prompt, params.additionalParameters);
    if (resolvedParams.temperature !== undefined) promptRun.Temperature = resolvedParams.temperature;
    if (resolvedParams.topP !== undefined) promptRun.TopP = resolvedParams.topP;
    if (resolvedParams.topK !== undefined) promptRun.TopK = resolvedParams.topK;
    if (resolvedParams.minP !== undefined) promptRun.MinP = resolvedParams.minP;
    if (resolvedParams.frequencyPenalty !== undefined) promptRun.FrequencyPenalty = resolvedParams.frequencyPenalty;
    if (resolvedParams.presencePenalty !== undefined) promptRun.PresencePenalty = resolvedParams.presencePenalty;
    if (resolvedParams.seed !== undefined) promptRun.Seed = resolvedParams.seed;
    if (resolvedParams.includeLogProbs !== undefined) promptRun.LogProbs = resolvedParams.includeLogProbs;
    if (resolvedParams.topLogProbs !== undefined) promptRun.TopLogProbs = resolvedParams.topLogProbs;

    // Stop sequences + assistant prefill: stored from the prompt, with the additionalParameters
    // array (JSON-encoded) taking precedence when supplied.
    if (prompt.StopSequences) promptRun.StopSequences = prompt.StopSequences;
    if (prompt.AssistantPrefill) promptRun.AssistantPrefill = prompt.AssistantPrefill;
    if (params.additionalParameters?.stopSequences !== undefined && params.additionalParameters.stopSequences.length > 0) {
      promptRun.StopSequences = JSON.stringify(params.additionalParameters.stopSequences);
    }

    // Store the messages the model received in the Messages field, plus the template inputs
    // (data, templateData) that the run's template-data capture mode allows.
    // Also capture callers that supply conversationMessages directly (e.g. templateMessageRole='none',
    // no rendered system prompt) — otherwise their assembled prompt would never be persisted.
    // Finding 772: when OmitResultAndMessagesInRunLog is set (e.g., D41 blind-sampled Canon review),
    // record this promptRun in _redactedRunLogs and store only a fixed redaction marker in Messages.
    const protectedRun = !!ConfiguredPIIPolicy(params, prompt);
    if (protectedRun && !params.OmitResultAndMessagesInRunLog) AIPromptRunner.piiRunLogs.add(promptRun);
    if (protectedRun || params.OmitResultAndMessagesInRunLog === true) {
      if (protectedRun) {
        promptRun.AssistantPrefill = null;
        promptRun.StopSequences = null;
      }
      AIPromptRunner._redactedRunLogs.add(promptRun);
      promptRun.Messages = JSON.stringify([{ role: 'system', content: AIPromptRunner.REDACTED_BLIND_LOG_MARKER }]);
    } else {
      const storedMessages = this.storedMessagesJSON(prompt, params, model, systemPromptText, vendorId);
      if (storedMessages) {
        promptRun.Messages = storedMessages;
      }
    }

    // Populate new retry tracking columns with initial values
    promptRun.ValidationBehavior = params.validationBehavior || prompt.ValidationBehavior || 'Warn';
    promptRun.RetryStrategy = prompt.RetryStrategy || 'Fixed';
    promptRun.MaxRetriesConfigured = prompt.MaxRetries || 0;
    promptRun.FirstAttemptAt = startTime;
    promptRun.ValidationAttemptCount = 0; // Will be updated during execution
    promptRun.SuccessfulValidationCount = 0;
    promptRun.FinalValidationPassed = false; // Will be updated after execution
  }

  /** The server default template-data capture mode (`aiPromptRuns.templateDataCapture` in mj.config). */
  protected GetServerTemplateDataCaptureDefault(): TemplateDataCaptureMode {
    if (AIPromptRunner.serverTemplateDataCaptureDefault === undefined) {
      AIPromptRunner.serverTemplateDataCaptureDefault = ReadServerTemplateDataCaptureDefault();
    }
    return AIPromptRunner.serverTemplateDataCaptureDefault;
  }

  /**
   * The prompt run's `Messages`: the messages the model received, plus the template inputs (data,
   * templateData) the run's template-data capture mode allows. Undefined when there is nothing to
   * store. Also captures callers that supply conversationMessages directly (templateMessageRole
   * 'none', no rendered system prompt), whose assembled prompt would otherwise never be persisted.
   */
  private storedMessagesJSON(
    prompt: MJAIPromptEntityExtended,
    params: AIPromptParams,
    model: MJAIModelEntityExtended,
    systemPromptText: string,
    vendorId?: string
  ): string | undefined {
    if (!(params.data || params.templateData || systemPromptText || (params.conversationMessages?.length ?? 0) > 0)) {
      return undefined;
    }
    const messages: ChatMessage[] = [];
    if (systemPromptText) {
      // Build the system prompt content, including prefill fallback if applicable
      let systemContent = systemPromptText;
      if (prompt.AssistantPrefill && prompt.PrefillFallbackMode === 'SystemInstruction') {
        const fallbackTemplate = this.resolvePrefillFallbackText(model, vendorId);
        // Function replacement: prefill text is authored content that routinely
        // contains `$` (LaTeX `$$`, currency, JSON fragments), and a string
        // replacement would expand it. See issue #3171.
        const prefill = prompt.AssistantPrefill;
        const fallbackInstruction = fallbackTemplate.replace(/\{\{prefill\}\}/g, () => prefill);
        systemContent += '\n\n' + fallbackInstruction;
      }
      messages.push({
        role: 'system',
        content: systemContent
      });
    }
    // Always include any caller-supplied conversation messages (previously only recorded when a
    // template system prompt was present, which dropped them for the pure-conversationMessages path).
    messages.push(...(params.conversationMessages || []));
    return this.buildStoredMessagesJSON(prompt, params, messages);
  }

  /**
   * Serializes what this run stores in `AIPromptRun.Messages`, applying the template-data capture mode.
   * A capture error never fails the run: it is logged, and the run stores `None` with a fixed note and no template data.
   */
  private buildStoredMessagesJSON(
    prompt: MJAIPromptEntityExtended,
    params: AIPromptParams,
    messages: ChatMessage[],
    parallelExecution?: StoredParallelExecutionInfo,
  ): string {
    const storedMessages =
      params?.OmitMediaPayloadsInRunLog === true
        ? AIPromptRunner.RedactMediaPayloadsInMessages(messages)
        : messages;
    try {
      const mode = ResolveTemplateDataCaptureMode(
        params.TemplateDataCapture,
        this.promptTemplateDataCaptureSettings(prompt, params),
        this.GetServerTemplateDataCaptureDefault(),
      );
      return JSON.stringify(BuildStoredPromptRunMessages({
        Mode: mode,
        Data: params.data,
        TemplateData: params.templateData,
        Messages: storedMessages,
        GetReferencedVariables: () => this.collectReferencedVariables(prompt, params),
        ParallelExecution: parallelExecution,
      }));
    } catch (error) {
      LogError(`Template data capture failed for prompt "${prompt.Name}"; the run stores no template data`, null, error);
      return JSON.stringify(BuildCaptureFailedPromptRunMessages(storedMessages, parallelExecution));
    }
  }

  /**
   * `TemplateDataCapture` of each prompt in the run, most specific first: the child prompts depth first, then the
   * main prompt. For a Loop or Harness agent, the agent's own prompt is a child prompt of the agent-type system prompt.
   */
  private promptTemplateDataCaptureSettings(prompt: MJAIPromptEntityExtended, params: AIPromptParams): Array<MJAIPromptEntityExtended['TemplateDataCapture']> {
    return [...Array.from(ChildPromptsDepthFirst(params.childPrompts), child => child.TemplateDataCapture), prompt.TemplateDataCapture];
  }

  /** Variables read by the prompt's template and by every child prompt template rendered in the same run. */
  private collectReferencedVariables(prompt: MJAIPromptEntityExtended, params: AIPromptParams): ReferencedVariablesResult {
    const names = new Set<string>();
    const problems: string[] = [];
    const addPromptTemplate = (templateId: string | null, promptName: string): void => {
      if (!templateId) return;
      const template = typeof this._templateEngine.FindTemplateByID === 'function'
        ? this._templateEngine.FindTemplateByID(templateId)
        : this._templateEngine.Templates.find((t) => UUIDsEqual(t.ID, templateId));
      const text = template?.GetHighestPriorityContent()?.TemplateText;
      if (!text) {
        problems.push(`the template of prompt "${promptName}" was not found`);
        return;
      }
      const result = this._templateEngine.GetReferencedVariables(text);
      result.Names.forEach((name) => names.add(name));
      if (!result.Complete) problems.push(`prompt "${promptName}": ${result.Reason ?? 'incomplete analysis'}`);
    };
    addPromptTemplate(prompt.TemplateID, prompt.Name);
    for (const child of ChildPromptsDepthFirst(params.childPrompts)) {
      addPromptTemplate(child.TemplateID, child.Name);
    }
    return problems.length === 0 ? { Names: names, Complete: true } : { Names: names, Complete: false, Reason: problems.join('; ') };
  }

  /**
   * Updates the AIPromptRun entity with execution results
   */
  private async updatePromptRun(
    promptRun: MJAIPromptRunEntityExtended,
    prompt: MJAIPromptEntityExtended,
    modelResult: ChatResult,
    parsedResult: { result: unknown; validationResult?: ValidationResult },
    endTime: Date,
    executionTimeMS: number,
    validationAttempts?: ValidationAttempt[],
    cumulativeTokens?: {
      promptTokens: number;
      completionTokens: number;
      totalCost: number;
      thinkingTokens: number | null;
    }
  ): Promise<void> {
    // A chat run succeeds only if the model call succeeded AND its output did not fail validation.
    const success = modelResult.success && (parsedResult.validationResult?.Success !== false);
    return this.FinalizeRunRecord(
      promptRun,
      success,
      endTime,
      executionTimeMS,
      (run) => {
        // Layer 4 instrumentation: attribute this run to the path it actually took. Set inside the
        // finalize callback, like every result field: FinalizeRunRecord re-applies only what it saw
        // change, after an in-flight INSERT's reload has reverted the record — a value set before it
        // is lost on any call that returns faster than the INSERT. Left NULL when no model call
        // happened, which is the honest value.
        run.ToolCallingMode = GetToolCallingMode(modelResult) ?? null;
        // The prompt this attempt actually sent, when it was rendered again for its own path.
        if (!AIPromptRunner._redactedRunLogs.has(run)) {
          const rerenderedMessages = AIPromptRunner._rerenderedMessages.get(modelResult);
          if (rerenderedMessages) {
            run.Messages = rerenderedMessages;
          }
        }
        this.applyChatResultFields(run, prompt, modelResult, parsedResult, endTime, executionTimeMS, validationAttempts, cumulativeTokens);
      }
    );
  }

  /**
   * Populates a prompt-run's chat-specific finalized fields (result, tokens, cost, timing, validation)
   * from the model result. Runs INSIDE the post-INSERT save task — see {@link BaseModelRunner.FinalizeRunRecord},
   * which sets the completion timing, `Success` and `Status` before this runs and the rollups after it,
   * and logs (non-fatal) any error thrown here: the AIPromptRun is observability, not part of the
   * prompt's success contract.
   */
  private applyChatResultFields(
    promptRun: MJAIPromptRunEntityExtended,
    prompt: MJAIPromptEntityExtended,
    modelResult: ChatResult,
    parsedResult: { result: unknown; validationResult?: ValidationResult },
    endTime: Date,
    executionTimeMS: number,
    validationAttempts?: ValidationAttempt[],
    cumulativeTokens?: {
      promptTokens: number;
      completionTokens: number;
      totalCost: number;
      thinkingTokens: number | null;
    }
  ): void {
    // Determine what to save as the result
    let resultToSave: string;
    const rawResult = modelResult.data?.choices?.[0]?.message?.content || '';
    
    if (parsedResult.result === undefined || 
        parsedResult.result === null || 
        (typeof parsedResult.result === 'string' && parsedResult.result.trim().length === 0)) {
      // Use raw result as fallback when parsed result is undefined, null, or empty string
      resultToSave = rawResult;
      
      // Also set error message when we have to fall back to raw result. A turn that answered with tool calls has
      // nothing else to parse: its empty text is the expected result, not a parse failure. Likewise, when the model
      // call itself failed or was cancelled, preserve the model error instead of misreporting it as a parse error.
      const answeredWithToolCalls = (modelResult.data?.choices?.[0]?.message?.toolCalls?.length ?? 0) > 0;
      if (!promptRun.ErrorMessage && !answeredWithToolCalls) {
        if (!modelResult.success) {
          promptRun.ErrorMessage = modelResult.errorMessage || 'Model execution failed';
        } else {
          const validationErrors = parsedResult.validationResult?.Errors;
          if (validationErrors && validationErrors.length > 0) {
            promptRun.ErrorMessage = `JSON parsing/validation failed: ${validationErrors.map(e => e.Message).join('; ')}`;
          } else {
            promptRun.ErrorMessage = 'Failed to parse result into expected format; raw output saved instead';
          }
        }
      }
    } else if (typeof parsedResult.result === 'string') {
      resultToSave = parsedResult.result;
    } else {
      resultToSave = JSON.stringify(parsedResult.result);
    }
    
    const isRedactedLog = AIPromptRunner._redactedRunLogs.has(promptRun);
    const audit = AIPromptRunner.piiRunLogs.has(promptRun) ? GetPIIAudit(modelResult) : undefined;
    if (audit) promptRun.Messages = audit.Messages;
    promptRun.Result = audit?.Result ?? (isRedactedLog ? AIPromptRunner.REDACTED_BLIND_LOG_MARKER : resultToSave);
    if (isRedactedLog && promptRun.ErrorMessage) {
      promptRun.ErrorMessage = AIPromptRunner.REDACTED_BLIND_LOG_MARKER;
    }

    // Extract token usage and cost - use cumulative if retries occurred
    if (cumulativeTokens && validationAttempts && validationAttempts.length > 1) {
      // Multiple attempts occurred, use cumulative totals. cumulativeTokens.promptTokens is the
      // UNCACHED ("net-new") input summed across attempts; cache reads/writes are NOT summed (the
      // re-sent prefix would over-count) and are persisted from the final model result below.
      // TokensUsed must equal TokensPrompt + TokensCompletion (AIPromptRun invariant), so it does
      // NOT include the cache buckets — those live in TokensCacheRead/TokensCacheWrite.
      promptRun.TokensPrompt = cumulativeTokens.promptTokens;
      promptRun.TokensCompletion = cumulativeTokens.completionTokens;
      promptRun.TokensUsed = cumulativeTokens.promptTokens + cumulativeTokens.completionTokens;
      promptRun.Cost = cumulativeTokens.totalCost;
      promptRun.TokensThinking = cumulativeTokens.thinkingTokens;
      
      // Cost currency from the last model result
      if (modelResult.data?.usage?.costCurrency !== undefined) {
        promptRun.CostCurrency = modelResult.data.usage.costCurrency;
      }
    } else if (modelResult.data?.usage) {
      // Single attempt, use standard token tracking
      promptRun.TokensUsed = modelResult.data.usage.totalTokens;
      promptRun.TokensPrompt = modelResult.data.usage.promptTokens;
      promptRun.TokensCompletion = modelResult.data.usage.completionTokens;
      promptRun.TokensThinking = modelResult.data.usage.thinkingTokens ?? null;
      
      // Save cost information if available
      if (modelResult.data.usage.cost !== undefined) {
        promptRun.Cost = modelResult.data.usage.cost;
      }
      if (modelResult.data.usage.costCurrency !== undefined) {
        promptRun.CostCurrency = modelResult.data.usage.costCurrency;
      }
      
      // Save timing information if available
      if (modelResult.data.usage.queueTime !== undefined) {
        promptRun.QueueTime = modelResult.data.usage.queueTime;
      }
      if (modelResult.data.usage.promptTime !== undefined) {
        promptRun.PromptTime = modelResult.data.usage.promptTime;
      }
      if (modelResult.data.usage.completionTime !== undefined) {
        promptRun.CompletionTime = modelResult.data.usage.completionTime;
      }
    }

    // Provider prompt-cache token counts (informational; no cost is derived here). Taken from the
    // final model result in both the single-attempt and retry paths — cache reads are best
    // represented by the final call rather than summed across retries (which would over-count the
    // re-sent prefix). 0 means "no cache activity reported", consistent with ModelUsage defaults.
    if (modelResult.data?.usage) {
      promptRun.TokensCacheRead = modelResult.data.usage.cacheReadTokens ?? 0;
      promptRun.TokensCacheWrite = modelResult.data.usage.cacheWriteTokens ?? 0;
    }

    // Save model-specific response details if available (redacted for blind samples, Finding 802)
    if (modelResult.modelSpecificResponseDetails) {
      promptRun.ModelSpecificResponseDetails = isRedactedLog
        ? JSON.stringify({ redacted: AIPromptRunner.REDACTED_BLIND_LOG_MARKER })
        : JSON.stringify(modelResult.modelSpecificResponseDetails);
    }

    this.applyValidationTrackingFields(
      promptRun,
      prompt,
      modelResult,
      parsedResult,
      endTime,
      executionTimeMS,
      isRedactedLog,
      validationAttempts,
    );
  }

  /**
   * Populates validation-retry, cancellation, and error-detail fields on `promptRun`, enforcing
   * complete blind-sample redaction across every error/validation column (Findings 802 & 832).
   */
  private applyValidationTrackingFields(
    promptRun: MJAIPromptRunEntityExtended,
    prompt: MJAIPromptEntityExtended,
    modelResult: ChatResult,
    parsedResult: { result: unknown; validationResult?: ValidationResult },
    endTime: Date,
    executionTimeMS: number,
    isRedactedLog: boolean,
    validationAttempts?: ValidationAttempt[],
  ): void {
    const marker = AIPromptRunner.REDACTED_BLIND_LOG_MARKER;
    if (validationAttempts && validationAttempts.length > 0) {
      promptRun.ValidationAttemptCount = validationAttempts.length;
      promptRun.SuccessfulValidationCount = validationAttempts.filter(a => a.success).length;
      promptRun.FinalValidationPassed = parsedResult.validationResult?.Success === true;
      promptRun.LastAttemptAt = endTime;

      if (validationAttempts.length > 1) {
        const firstAttemptTime = validationAttempts[0].timestamp;
        const lastAttemptTime = validationAttempts[validationAttempts.length - 1].timestamp;
        promptRun.TotalRetryDurationMS = lastAttemptTime.getTime() - firstAttemptTime.getTime();
      } else {
        promptRun.TotalRetryDurationMS = 0;
      }

      const finalAttempt = validationAttempts[validationAttempts.length - 1];
      if (!finalAttempt.success && finalAttempt.errorMessage) {
        promptRun.FinalValidationError = isRedactedLog ? marker : finalAttempt.errorMessage.substring(0, 500);
        promptRun.ValidationErrorCount = finalAttempt.validationErrors?.length || 0;
      }

      if (validationAttempts.some(a => !a.success)) {
        const errorCounts = new Map<string, number>();
        validationAttempts.forEach(attempt => {
          if (!attempt.success && attempt.errorMessage) {
            const count = errorCounts.get(attempt.errorMessage) || 0;
            errorCounts.set(attempt.errorMessage, count + 1);
          }
        });

        if (errorCounts.size > 0) {
          const [commonError] = [...errorCounts.entries()].sort((a, b) => b[1] - a[1])[0];
          promptRun.CommonValidationError = isRedactedLog ? marker : commonError.substring(0, 255);
        }
      }

      promptRun.ValidationAttempts = JSON.stringify(validationAttempts.map(a => ({
        attemptNumber: a.attemptNumber,
        success: a.success,
        errorMessage: isRedactedLog ? marker : a.errorMessage,
        validationErrorCount: a.validationErrors?.length || 0,
        timestamp: a.timestamp.toISOString(),
        outputLength: a.rawOutput?.length || 0
      })));

      promptRun.ValidationSummary = JSON.stringify({
        totalAttempts: validationAttempts.length,
        successfulAttempts: validationAttempts.filter(a => a.success).length,
        finalSuccess: parsedResult.validationResult?.Success || false,
        validationBehavior: promptRun.ValidationBehavior,
        retryStrategy: promptRun.RetryStrategy,
        maxRetriesConfigured: promptRun.MaxRetriesConfigured,
        actualRetriesUsed: validationAttempts.length - 1,
        totalDurationMS: executionTimeMS,
        retryDurationMS: promptRun.TotalRetryDurationMS || 0,
        outputType: prompt.OutputType || 'unknown',
        hasOutputExample: !!(prompt.OutputExample),
        schemaValidationUsed: !!(prompt.OutputExample && prompt.OutputType === 'object'),
        finalValidationErrors: parsedResult.validationResult?.Errors?.map(e => ({
          source: e.Source,
          message: isRedactedLog ? marker : e.Message,
          type: e.Type,
          value: isRedactedLog ? marker : e.Value
        })) || [],
        validationDecision: this.getValidationDecisionDescription(
          parsedResult.validationResult?.Success || false,
          validationAttempts.length,
          promptRun.ValidationBehavior || 'Warn'
        ),
        jsonRepairInfo: isRedactedLog ? (promptRun._jsonRepairInfo ? { redacted: marker } : null) : (promptRun._jsonRepairInfo || null)
      });
    } else {
      promptRun.ValidationAttemptCount = 1;
      promptRun.SuccessfulValidationCount = parsedResult.validationResult?.Success !== false ? 1 : 0;
      promptRun.FinalValidationPassed = parsedResult.validationResult?.Success !== false;
      promptRun.LastAttemptAt = endTime;
      promptRun.TotalRetryDurationMS = 0;

      if (promptRun._jsonRepairInfo) {
        promptRun.ValidationSummary = JSON.stringify({
          jsonRepairInfo: isRedactedLog ? { redacted: marker } : promptRun._jsonRepairInfo
        });
      }
    }

    if (!modelResult.success && this.IsCallerCancellation(modelResult.errorInfo)) {
      promptRun.Status = 'Cancelled';
      promptRun.Cancelled = true;
      promptRun.CancellationReason = 'user_requested';
    }

    if (!promptRun.Success) {
      if (isRedactedLog) {
        promptRun.ErrorDetails = marker;
      } else if (!modelResult.success && modelResult.errorMessage) {
        promptRun.ErrorDetails = modelResult.errorMessage;
      } else if (parsedResult.validationResult?.Success === false) {
        promptRun.ErrorDetails = `Validation failed: ${parsedResult.validationResult.Errors?.map(e => e.Message).join(', ')}`;
      }
    }
  }

  /**
   * Provides a human-readable description of the validation decision
   */
  private getValidationDecisionDescription(
    finalSuccess: boolean, 
    totalAttempts: number, 
    validationBehavior: string
  ): string {
    if (finalSuccess) {
      return totalAttempts === 1 
        ? 'Validation passed on first attempt'
        : `Validation passed after ${totalAttempts} attempts`;
    } else {
      switch (validationBehavior) {
        case 'Strict':
          return `Validation failed after ${totalAttempts} attempts - execution marked as failed (Strict mode)`;
        case 'Warn':
          return `Validation failed after ${totalAttempts} attempts - warning logged, execution continued (Warn mode)`;
        case 'None':
          return `Validation skipped or ignored (None mode)`;
        default:
          return `Validation failed after ${totalAttempts} attempts - behavior: ${validationBehavior}`;
      }
    }
  }

  /**
   * Resolves the scalar inference parameters for a run: each value is the per-request override
   * from `additionalParameters` when supplied, otherwise the prompt's configured default. This
   * is the single source of truth for parameter precedence so {@link executeModel} (ChatParams)
   * and {@link createPromptRun} (the persisted record) stay in lockstep. Stop sequences and
   * assistant prefill are intentionally excluded — their representations differ per target.
   */
  private resolveScalarInferenceParams(
    prompt: MJAIPromptEntityExtended,
    additionalParameters?: Record<string, unknown>
  ): ResolvedScalarInferenceParams {
    const pick = <T>(override: unknown, promptDefault: T | null | undefined): T | undefined =>
      override !== undefined ? (override as T) : (promptDefault != null ? promptDefault : undefined);
    const ap = additionalParameters;
    return {
      temperature: pick<number>(ap?.temperature, prompt.Temperature),
      topP: pick<number>(ap?.topP, prompt.TopP),
      topK: pick<number>(ap?.topK, prompt.TopK),
      minP: pick<number>(ap?.minP, prompt.MinP),
      frequencyPenalty: pick<number>(ap?.frequencyPenalty, prompt.FrequencyPenalty),
      presencePenalty: pick<number>(ap?.presencePenalty, prompt.PresencePenalty),
      seed: pick<number>(ap?.seed, prompt.Seed),
      includeLogProbs: pick<boolean>(ap?.includeLogProbs, prompt.IncludeLogProbs),
      topLogProbs: pick<number>(ap?.topLogProbs, prompt.TopLogProbs),
    };
  }
}

