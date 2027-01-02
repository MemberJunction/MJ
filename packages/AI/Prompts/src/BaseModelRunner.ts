/**
 * @fileoverview Abstract base runner for MemberJunction AI model executions.
 *
 * Encapsulates modality-agnostic machinery:
 * - Candidate building and selection
 * - Credential resolution and failover
 * - Execution bounds and timeout management
 * - AIPromptRun entity lifecycle tracking and persistence
 * - Retry and failover helpers
 *
 * @module @memberjunction/ai-prompts
 * @author MemberJunction.com
 */

import {
  BaseEntitySaveQueue,
  LogErrorEx,
  LogStatus,
  LogStatusEx,
  IsVerboseLoggingEnabled,
  Metadata,
  IMetadataProvider
} from '@memberjunction/core';
import {
  MJGlobal,
  UUIDsEqual,
  NormalizeUUID,
  SafeJSONParse
} from '@memberjunction/global';
import {
  MJAIPromptModelEntity,
  MJAIModelVendorEntity
} from '@memberjunction/core-entities';
import {
  MJAIModelEntityExtended,
  MJAIPromptEntityExtended,
  MJAIPromptRunEntityExtended,
  AIPromptParams,
  AIModelSelectionInfo,
  ResolvePromptRunUserID,
  GetPromptRunLogEntityObject
} from '@memberjunction/ai-core-plus';
import {
  BaseLLM,
  BaseResult,
  ChatResult,
  OpenAICompatibleProviderSettings,
  ErrorAnalyzer,
  AIErrorInfo,
  GetAIAPIKey,
  FormatCredentialValuesForAIDriver,
  CredentialScopeAllows,
  AIPromptConfiguration,
  ModelUsage,
  CreateCancellationError,
  IsCancellationErrorInfo,
  GetActiveAIPrivacyScope,
  RunWithAIPrivacyScope,
  RunWithAuthorizedPrivacyDriver
} from '@memberjunction/ai';
import {
  AIEngine,
  AIPrivacyViolationError,
  type CandidatePrivacyEvaluation,
  type EffectivePrivacyRequirement,
  type PrivacyCredentialSource
} from '@memberjunction/aiengine';
import { AIEngineBase, type ResolvedVendorPreferenceConfig } from '@memberjunction/ai-engine-base';
import { CredentialEngine } from '@memberjunction/credentials';
import { AIPromptTimeoutError } from './AIPromptTimeoutError';
import { ChildPromptsDepthFirst } from './PIIEgressInterceptor.js';
import {
  ResolvePlatformAICredential,
  ResolvePlatformAICredentialDetailed,
  PeekPlatformAICredentialIdentity,
  FindVendorDefaultCredential,
  type ResolvedPlatformAICredential
} from './PlatformCredentialResolver';

/** Identity-preserving credential resolution result returned by {@link BaseModelRunner.ResolveCredentialForExecutionDetailed}. */
export interface ResolvedAICredential {
  Value: string;
  CredentialID: string | null;
  CredentialName?: string;
  Source: PrivacyCredentialSource;
}

/** Non-decrypting credential identity peek used during Check #1 candidate selection. */
export interface PeekedAICredentialIdentity {
  CredentialID: string | null;
  Source: PrivacyCredentialSource;
}

/** Audit columns recorded on `MJ: AI Prompt Runs` for credential and privacy governance. */
export interface PrivacyRunAuditFields {
  CredentialID: string | null;
  PrivacyRequirementID: string | null;
  VendorAgreementTermID: string | null;
  DeveloperAgreementTermID: string | null;
  PrivacyEvaluationJSON: string | null;
}

/** What some drivers put in a failed result's `exception`: the SDK error, wrapped with more context. */
interface DriverExceptionWrapper {
    exception?: Error;
}

/**
 * The composed bound applied to a single model call: the caller's cancellation token (if any) merged
 * with the prompt's configured `AIPrompt.TimeoutMS` (if any).
 *
 * Produced by `AIPromptRunner.createExecutionBound` and consumed by the bounded ChatCompletion race.
 * `Dispose()` MUST be called when the call settles so the timeout timer and abort listener are
 * released.
 */
export interface ExecutionBound {
    /** Merged abort signal; `undefined` when there is neither a caller token nor a prompt timeout. */
    Signal?: AbortSignal;
    /** The prompt-configured timeout in ms, when one applies. */
    TimeoutMS?: number;
    /** True once the TIMEOUT (not the caller's token) fired — used to build the right error. */
    TimedOut: () => boolean;
    /** Releases the timer and the caller-token listener. Safe to call multiple times. */
    Dispose: () => void;
}

/**
 * Static capability flags read from a registered {@link BaseLLM} driver class without instantiating it.
 */
export interface DriverCapabilities {
  /** Whether this driver requires an API key / platform credential to be considered available. */
  RequiresAPIKey: boolean;
  /** Whether this driver must be explicitly opted into before model selection considers it. */
  RequiresExplicitVendorOptIn: boolean;
}

/**
 * Represents a model-vendor pair candidate for execution
 */
export interface ModelVendorCandidate {
  model: MJAIModelEntityExtended;
  vendorId?: string;
  vendorName?: string;
  driverClass: string;
  apiName?: string;
  supportsEffortLevel?: boolean;
  effortLevel?: number;
  /**
   * The `PromptConfiguration` bag of the `AIPromptModel` row this candidate came from, when it came
   * from one. Threaded like `effortLevel` rather than looked up later, because a candidate sourced
   * from power-rank or model-type has NO prompt-model row and must contribute no override.
   */
  promptModelConfiguration?: AIPromptConfiguration | null;
  isPreferredVendor: boolean;
  /**
   * True when this candidate's vendor is the one its `AIPromptModel` row names. Selection runs it in
   * place of the first credentialed candidate of the same model; see `PromptModelVendorIndex`.
   */
  isPromptModelVendor?: boolean;
  priority: number; // Higher is better
  source: 'explicit' | 'prompt-model' | 'model-type' | 'power-rank' | 'power-match-fallback';
}

/**
 * A single candidate entry returned by {@link BaseModelRunner.PreviewModelSelection},
 * reporting the model, vendor, driver class, and whether credentials are available.
 */
export interface ModelSelectionPreviewItem {
  /** ID of the candidate AI model */
  ModelID: string;
  /** Display name of the candidate AI model */
  ModelName: string;
  /** Display name of the inference provider vendor, when available */
  VendorName?: string;
  /** Driver class used to invoke the model-vendor pair */
  DriverClass: string;
  /** Effective provider/model API name used to invoke the model-vendor pair */
  APIName?: string;
  /** Whether platform or environment credentials are available for this candidate */
  HasCredentials: boolean;
}

/**
 * Configuration for failover behavior when primary model fails.
 *
 * Exported because it is the return type of `AIPromptRunner.getFailoverConfiguration`, a
 * `protected` method documented as an override point — a subclass cannot name its own return type
 * otherwise, which made the documented extension point unusable from outside this package.
 */
export interface FailoverConfiguration {
  strategy: 'SameModelDifferentVendor' | 'NextBestModel' | 'PowerRank' | 'None';
  maxAttempts: number;
  delaySeconds: number;
  modelStrategy?: 'PreferSameModel' | 'PreferDifferentModel' | 'RequireSameModel';
  errorScope?: 'All' | 'NetworkOnly' | 'RateLimitOnly' | 'ServiceErrorOnly';
}

/**
 * Tracks information about a failover attempt
 */
export interface FailoverAttempt {
  attemptNumber: number;
  modelId: string;
  vendorId?: string;
  error: Error;
  errorType: string;
  duration: number;
  timestamp: Date;
  /** Origin of the candidate that was attempted, when known (e.g. `'prompt-model'`, `'power-match-fallback'`). */
  source?: ModelVendorCandidate['source'];
}

/**
 * Serialized JSON shape stored in `MJ: AI Prompt Runs.ModelSelection`.
 */
interface SerializedModelSelection {
  configurationId?: string;
  configurationName?: string;
  modelsConsidered?: Array<{
    modelId: string;
    modelName: string;
    vendorId?: string;
    vendorName: string;
    driverClass?: string;
    priority: number;
    available: boolean;
    unavailableReason?: string;
  }>;
  modelSelected?: string;
  vendorSelected?: string;
  selectionReason?: string;
  fallbackUsed?: boolean;
  unlistedFallbackUsed?: boolean;
  failoverSource?: ModelVendorCandidate['source'];
  failoverModelSelected?: string;
  failoverVendorSelected?: string;
  selectionStrategy?: string;
}

/**
 * The `MJ: AI Prompt Runs` columns that {@link BaseModelRunner.ApplyUsageToRunRecord} writes, with
 * the row's `ID` for its log line. Narrower than the entity, so the helper states exactly what it
 * touches. Exported because it names a protected method's parameter, which a subclass outside this
 * package must be able to write.
 */
export type PromptRunUsageFields = Pick<
  MJAIPromptRunEntityExtended,
  'ID' | 'TokensPrompt' | 'TokensCompletion' | 'TokensUsed' | 'TokensThinking' | 'UsageTypeID' | 'InputUnitsUsed' | 'OutputUnitsUsed' | 'Cost' | 'CostCurrency'
>;


/**
 * Shared machinery for runners that invoke a model and record the call as an `MJ: AI Prompt Runs`
 * row: candidate model/vendor selection, credential resolution, execution bounds (timeout and
 * cancellation), failover helpers, and the prompt-run save queue.
 *
 * `AIPromptRunner`, the chat runner, is built on it. Subclasses declare the model type they run
 * through {@link BaseModelRunner.RequiredModelType}.
 */
export abstract class BaseModelRunner {
  /**
   * The model type this runner requires, as the **name** of an `MJ: AI Model Types` row: `'LLM'` for
   * `AIPromptRunner`, `'Embeddings'` (`AIEngine.Instance.EmbeddingModelTypeName`) for an embeddings
   * runner.
   *
   * The contract:
   * - It is a name, not an ID, so a subclass can declare it without a metadata lookup. The base
   *   resolves it to the type's ID through `AIEngine.Instance.ModelTypes` ({@link RequiredModelTypeID}:
   *   a case-insensitive, trimmed name match) and compares each model's `AIModelTypeID` with that ID
   *   using `UUIDsEqual`, on every candidate-selection path. Names are never compared with each other,
   *   and a name that matches no model type is an error.
   * - It is a hard floor. `AIPrompt.AIModelTypeID` may equal it. Model types are flat, so a prompt type
   *   that differs would widen or contradict the floor, and the runner refuses the prompt with an error
   *   naming both the prompt's configured type and the runner's required type.
   * - `AIPrompt.AIModelTypeID = NULL` means "whatever the runner requires" (not "any model").
   *   This closes a footgun where prompts with an unset column drew models of every type.
   * - Bound models (`AIPromptModel`) of a different type are skipped during candidate building
   *   with a `LogStatus` warning, but do not fail the prompt unless no valid candidates remain.
   * - Model overrides of a different type return no candidate (an override cannot violate the
   *   runner's hard floor).
   */
  public abstract get RequiredModelType(): string;

  protected _provider: IMetadataProvider | null = null;
  protected _metadata: Metadata;

  /**
   * Optional metadata provider override. Callers should set
   * `instance.Provider = providerToUse` before invoking run methods
   * in multi-provider contexts. Falls back to the global default provider when unset.
   */
  public get Provider(): IMetadataProvider {
    return this._provider ?? (this._metadata as unknown as IMetadataProvider);
  }
  public set Provider(value: IMetadataProvider | null) {
    this._provider = value;
  }

  /**
   * Resolves the single authoritative metadata provider override for a request:
   * explicit per-call `params.provider` first, then the runner-level `this._provider`
   * set via `runner.Provider = providerB` (Astra R13-H3). Returns `undefined` when
   * neither is explicitly specified so single-DB callers retain default behavior.
   */
  protected resolveEffectiveProvider(
    params?: { readonly provider?: IMetadataProvider | null },
  ): IMetadataProvider | undefined {
    return params?.provider ?? this._provider ?? undefined;
  }

  /**
   * Performs robust validation of an API key
   * @returns true if the API key is valid (not null, undefined, or empty/whitespace)
   */
  private isValidAPIKey(apiKey: string | undefined | null): boolean {
    if (apiKey === undefined || apiKey === null) {
      return false;
    }
    
    // Check if it's just whitespace
    const trimmed = apiKey.trim();
    return trimmed.length > 0;
  }

  /**
   * Internal logging helper that wraps LogStatusEx with verbose control
   * @param message The message to log
   * @param verboseOnly Whether this is a verbose-only message
   * @param params Optional prompt parameters for custom verbose check
   */
  protected logStatus(message: string, verboseOnly: boolean = false, params?: AIPromptParams): void {
    if (verboseOnly) {
      LogStatusEx({
        message,
        verboseOnly: true,
        isVerboseEnabled: () => params?.verbose === true || IsVerboseLoggingEnabled()
      });
    } else {
      LogStatus(message);
    }
  }

  /**
   * The category {@link logError} records when the caller passes none. Override it so a runner's
   * uncategorized errors are attributed to that runner rather than to the base.
   */
  protected get DefaultLogCategory(): string {
    return 'BaseModelRunner';
  }

  /**
   * Helper method for enhanced error logging with metadata
   */
  protected logError(error: Error | string, options?: {
    category?: string;
    metadata?: Record<string, any>;
    prompt?: MJAIPromptEntityExtended;
    model?: MJAIModelEntityExtended;
    severity?: 'warning' | 'error' | 'critical';
    maxErrorLength?: number;
  }): void {
    let errorMessage = error instanceof Error ? error.message : error;
    const errorObj = error instanceof Error ? error : undefined;

    // Truncate extremely long error messages (like Groq's failed_generation JSON dumps)
    // Only truncate if maxErrorLength is explicitly set
    if (options?.maxErrorLength !== undefined && errorMessage.length > options.maxErrorLength) {
      errorMessage = errorMessage.substring(0, options.maxErrorLength) + '... [truncated]';
    }

    const metadata: Record<string, any> = {
      ...options?.metadata
    };

    // Add prompt information if available
    if (options?.prompt) {
      metadata.promptId = options.prompt.ID;
      metadata.promptName = options.prompt.Name;
    }

    // Add model information if available
    if (options?.model) {
      metadata.modelId = options.model.ID;
      metadata.modelName = options.model.Name;
    }

    LogErrorEx({
      message: errorMessage,
      error: errorObj,
      category: options?.category || this.DefaultLogCategory,
      severity: options?.severity || 'error',
      metadata: Object.keys(metadata).length > 0 ? metadata : undefined
    });
  }

  /**
   * Checks if a model vendor is configured as an inference provider.
   * Delegates to the memoized {@link AIEngine.IsInferenceProvider} helper so the
   * "Inference Provider" vendor-type lookup happens once per engine load rather than on
   * every candidate in every selection pass.
   * @param modelVendor The model vendor to check
   * @returns true if the vendor is an inference provider
   */
  protected IsInferenceProvider(modelVendor: MJAIModelVendorEntity): boolean {
    return AIEngine.Instance.IsInferenceProvider(modelVendor);
  }

  /**
   * The Active model-vendor rows of a model on one vendor, Inference Provider rows first: the rows a
   * `ModelVendor` credential binding can target. A vendor that both develops and serves a model has two
   * rows for the pair, a Model Developer row and an Inference Provider row, and the engine holds them in
   * no set order (the database returns them in key order), so taking the first match could read the
   * Model Developer row and miss a binding on the row that serves the model.
   */
  private activeModelVendorRows(modelId: string, vendorId: string): MJAIModelVendorEntity[] {
    const rows = (AIEngine.Instance.ModelVendorsByModelID.get(NormalizeUUID(modelId)) ?? [])
      .filter(mv => UUIDsEqual(mv.VendorID, vendorId) && mv.Status === 'Active');
    return [...rows.filter(mv => this.IsInferenceProvider(mv)), ...rows.filter(mv => !this.IsInferenceProvider(mv))];
  }

  /**
   * Fire-and-forget AIPromptRun persistence. Prompt-run logging never blocks the execution path on a
   * DB round-trip; the shared {@link BaseEntitySaveQueue} sequences saves for the SAME entity (the
   * initial 'Running' INSERT always completes before the finalize UPDATE, and the finalize mutation
   * runs INSIDE the post-INSERT task so a slow INSERT can never clobber the finalized row). Failures
   * stay in this runner's structured log stream via the queue's `onError` hook.
   */
  /** Failover fields waiting to be re-applied after a prompt run's INSERT lands; see {@link recordFailoverFields}. */
  private readonly _pendingFailoverFields = new WeakMap<MJAIPromptRunEntityExtended, (run: MJAIPromptRunEntityExtended) => void>();

  /**
   * Tracks `MJAIPromptRunEntityExtended` instances created on this runner by normalized UUID while
   * their initial INSERT is in flight so a child prompt run (`params.parentPromptRunId`) can chain
   * its INSERT via `_promptRunQueue.InsertAfter(childRun, parentRun)` (`FK_AIPromptRun_ParentID`).
   * Each entry removes itself deterministically as soon as `_promptRunQueue.Settled(promptRun)` resolves.
   */
  private readonly _trackedPromptRunsById = new Map<string, MJAIPromptRunEntityExtended>();

  protected _promptRunQueue = new BaseEntitySaveQueue({
    onError: (message) => this.logError(message, { category: 'PromptRunSave' }),
    saveReturnMode: 'datestamps_only',
  });

  /**
   * Resolves credentials for AI model execution using a hierarchical resolution system.
   *
   * Resolution priority (highest to lowest):
   * 1. Per-request override: params.credentialId
   * 2. Prompt-Model specific: AIPromptModel.CredentialID
   * 3. Model-Vendor specific: AIModelVendor.CredentialID
   * 4. Vendor default: AIVendor.CredentialID
   * 5. Legacy: params.apiKeys[] array, then params.APIKeyResolver
   * 6. Legacy: AI_VENDOR_API_KEY__<DRIVER> environment variables
   *
   * IMPORTANT: When ANY credential ID is found (priorities 1-4), the system uses
   * the Credentials path and ignores legacy methods (priorities 5-6).
   *
   * Each tier is consulted only if {@link CredentialScopeAllows} the run's
   * {@link AIPromptParams.CredentialScope} to use its source. Under `'RuntimeOnly'` that leaves
   * priority 1 and the `apiKeys` entry for this driver class; bindings, the vendor default and the
   * environment are skipped.
   *
   * @param driverClass - The driver class name (e.g., 'OpenAILLM')
   * @param promptId - The prompt ID for looking up AIPromptModel credentials
   * @param modelId - The model ID for looking up AIPromptModel and AIModelVendor credentials
   * @param vendorId - The vendor ID for looking up AIModelVendor and AIVendor credentials
   * @param params - The prompt execution parameters containing contextUser and optional credentialId
   * @returns The API key/configuration string to pass to the LLM constructor
   */
  /**
   * Resolves credentials using the hierarchical resolution system while preserving the
   * `CredentialID`, `CredentialName`, and `Source` tier for AI privacy evaluation and run auditing.
   */
  protected async ResolveCredentialForExecutionDetailed(
    driverClass: string,
    promptId: string | undefined,
    modelId: string | undefined,
    vendorId: string | undefined,
    params: AIPromptParams
  ): Promise<ResolvedAICredential> {
    // Respect subclasses and unit-test spies that override ResolveCredentialForExecution directly.
    if (this.ResolveCredentialForExecution !== BaseModelRunner.prototype.ResolveCredentialForExecution) {
      const value = await this.ResolveCredentialForExecution(driverClass, promptId, modelId, vendorId, params);
      const caps = this.GetDriverCapabilities(driverClass);
      return {
        Value: value,
        CredentialID: params.credentialId ?? null,
        Source: params.credentialId
          ? 'PerRequest'
          : value
            ? 'RuntimeKey'
            : (!caps.RequiresAPIKey ? 'Keyless' : 'Environment'),
      };
    }

    return this.resolveCredentialForExecutionDetailedCore(driverClass, promptId, modelId, vendorId, params);
  }

  private async resolveCredentialForExecutionDetailedCore(
    driverClass: string,
    promptId: string | undefined,
    modelId: string | undefined,
    vendorId: string | undefined,
    params: AIPromptParams
  ): Promise<ResolvedAICredential> {
    const verbose = params.verbose === true || IsVerboseLoggingEnabled();

    // Priority 1: Per-request override - no failover, explicit choice
    if (params.credentialId) {
      const value = await this.resolveCredentialById(params.credentialId, 'per-request override', params, verbose);
      const cred = CredentialEngine.Instance.getCredentialById?.(params.credentialId);
      return {
        Value: value,
        CredentialID: params.credentialId,
        CredentialName: cred?.Name,
        Source: 'PerRequest',
      };
    }

    // Priorities 2-5: Platform MJ Credentials
    if (CredentialScopeAllows(params.CredentialScope, 'PlatformCredential')) {
      const platformCredential = await this.resolvePlatformCredentialDetailed(promptId, modelId, vendorId, params, verbose);
      if (platformCredential) {
        return {
          Value: platformCredential.Value,
          CredentialID: platformCredential.CredentialID,
          CredentialName: platformCredential.CredentialName,
          Source: platformCredential.Source,
        };
      }
    }

    if (verbose) {
      this.logStatus(`   Using legacy API key resolution for driver ${driverClass}`, true, params);
    }

    // Priorities 6 & 7: Legacy apiKeys array (with optional credentialId), APIKeyResolver, or environment
    const legacy = this.resolveLegacyAPIKeyDetailed(driverClass, params, verbose, modelId, vendorId);
    if (legacy.CredentialID && legacy.Value) {
      await this.verifyRuntimeKeyCredentialClaim(legacy.Value, legacy.CredentialID, params);
    }
    return legacy;
  }

  /**
   * Verifies that a caller-supplied `apiKeys[i].credentialId` genuinely corresponds to the supplied
   * raw `apiKey` value in `MJ: Credentials` before trusting that credential's vendor agreement.
   */
  private async verifyRuntimeKeyCredentialClaim(
    rawApiKey: string,
    claimedCredentialId: string,
    params: AIPromptParams
  ): Promise<void> {
    try {
      await CredentialEngine.Instance.Config(false, params.contextUser);
      const cred = CredentialEngine.Instance.getCredentialById?.(claimedCredentialId);
      if (!cred || !cred.IsActive) {
        throw new AIPrivacyViolationError(
          null,
          [],
          `Claimed AIAPIKey.credentialId '${claimedCredentialId}' was not found or is inactive`
        );
      }
      const resolved = await CredentialEngine.Instance.getCredential(cred.Name, {
        contextUser: params.contextUser,
        subsystem: 'AIPrivacyVerification',
      });
      const formatted = resolved?.values ? FormatCredentialValuesForAIDriver(resolved.values) : '';
      const matched =
        formatted === rawApiKey ||
        Object.values(resolved?.values ?? {}).some((v) => typeof v === 'string' && v === rawApiKey);
      if (!matched) {
        throw new AIPrivacyViolationError(
          null,
          [],
          `Supplied AIAPIKey value does not match stored MJ Credential '${cred.Name}' (${claimedCredentialId}); refusing unverified credential identity`
        );
      }
    } catch (err) {
      if (err instanceof AIPrivacyViolationError) {
        throw err;
      }
      throw new AIPrivacyViolationError(
        null,
        [],
        `Unable to verify AIAPIKey.credentialId '${claimedCredentialId}': ${err instanceof Error ? err.message : String(err)}`
      );
    }
  }

  protected async ResolveCredentialForExecution(
    driverClass: string,
    promptId: string | undefined,
    modelId: string | undefined,
    vendorId: string | undefined,
    params: AIPromptParams
  ): Promise<string> {
    const detailed = await this.resolveCredentialForExecutionDetailedCore(driverClass, promptId, modelId, vendorId, params);
    return detailed.Value;
  }

  /**
   * Non-decrypting pre-flight twin of {@link ResolveCredentialForExecutionDetailed}.
   * Used during Check #1 candidate selection so privacy evaluation knows which credential
   * (and therefore which linked `AIVendorAgreement`) a candidate would spend without decrypting keys.
   */
  protected PeekCredentialIdentityForCandidate(
    driverClass: string,
    promptId: string | undefined,
    modelId: string | undefined,
    vendorId: string | undefined,
    params?: AIPromptParams
  ): PeekedAICredentialIdentity {
    if (params?.credentialId) {
      return { CredentialID: params.credentialId, Source: 'PerRequest' };
    }

    if (CredentialScopeAllows(params?.CredentialScope, 'PlatformCredential')) {
      const promptModel = promptId && modelId
        ? this.getPromptModelsForPromptId(promptId).find(pm => UUIDsEqual(pm.ModelID, modelId))
        : undefined;
      const peeked = PeekPlatformAICredentialIdentity({
        PromptModelID: promptModel?.ID,
        ModelVendorIDs: modelId && vendorId ? this.activeModelVendorRows(modelId, vendorId).map(mv => mv.ID) : [],
        VendorID: vendorId,
      });
      if (peeked) {
        return { CredentialID: peeked.CredentialID, Source: peeked.Source };
      }
    }

    if (driverClass === 'OpenAICompatibleLLM') {
      const config = this.ResolveOpenAICompatibleConfig(modelId, vendorId);
      const envSuffix = config?.APIKeyEnvSuffix?.trim();
      const explicitSuffixMatch = envSuffix
        ? params?.apiKeys?.find(k => k.driverClass?.toUpperCase() === envSuffix.toUpperCase())
        : undefined;
      if (explicitSuffixMatch) {
        return { CredentialID: explicitSuffixMatch.credentialId ?? null, Source: 'RuntimeKey' };
      }
      const explicitDriverMatch = params?.apiKeys?.find(k => k.driverClass?.toUpperCase() === driverClass.toUpperCase());
      if (explicitDriverMatch) {
        return { CredentialID: explicitDriverMatch.credentialId ?? null, Source: 'RuntimeKey' };
      }
      if (params?.APIKeyResolver && ((envSuffix && params.APIKeyResolver(envSuffix)) || params.APIKeyResolver(driverClass))) {
        return { CredentialID: null, Source: 'RuntimeKey' };
      }
      return { CredentialID: null, Source: envSuffix ? 'Environment' : 'Keyless' };
    }

    const explicitMatch = params?.apiKeys?.find(k => k.driverClass?.toUpperCase() === driverClass.toUpperCase());
    if (explicitMatch) {
      return { CredentialID: explicitMatch.credentialId ?? null, Source: 'RuntimeKey' };
    }
    if (params?.APIKeyResolver?.(driverClass)) {
      return { CredentialID: null, Source: 'RuntimeKey' };
    }
    const caps = this.GetDriverCapabilities(driverClass);
    if (!caps.RequiresAPIKey) {
      return { CredentialID: null, Source: 'Keyless' };
    }
    return { CredentialID: null, Source: 'Environment' };
  }

  /**
   * Resolves the monotonic effective `AIPrivacyRequirement` for this run across every tier:
   * Instance default ⊔ AIConfiguration chain ⊔ BaseAgent chain ⊔ Agent ⊔ Inherited/ALS Scope ⊔ Child Prompts ⊔ Prompt ⊔ Run.
   * Returns `null` when no privacy requirement is set anywhere (zero-overhead fast path).
   */
  protected ResolveEffectivePrivacyRequirementForRun(
    prompt?: MJAIPromptEntityExtended | null,
    params?: AIPromptParams
  ): EffectivePrivacyRequirement | null {
    const evaluator = AIEngine.Instance?.PrivacyEvaluator;
    if (!evaluator) {
      return null;
    }
    const activeScope = GetActiveAIPrivacyScope();
    const inheritedIds: string[] = [
      ...(activeScope?.RequirementIDs ?? []),
      ...(params?.InheritedPrivacyRequirementIDs ?? []),
    ];
    const childPrompts = params?.childPrompts ? [...ChildPromptsDepthFirst(params.childPrompts)] : [];

    return evaluator.ResolveEffectiveRequirement({
      ConfigurationId: params?.configurationId ?? activeScope?.ConfigurationId ?? null,
      AgentId: params?.agentId ?? null,
      Agent: params?.agent ?? null,
      InheritedRequirementIds: inheritedIds,
      ChildPrompts: childPrompts,
      Prompt: prompt ?? params?.prompt ?? null,
      RunPrivacyRequirementId: params?.PrivacyRequirementID ?? null,
    });
  }

  /**
   * Evaluates one candidate model-vendor against `requirement` using either the real resolved
   * credential identity (Check #2) or a non-decrypting pre-flight peek (Check #1).
   */
  protected EvaluateCandidatePrivacy(
    candidate: Pick<ModelVendorCandidate, 'model' | 'vendorId' | 'vendorName' | 'driverClass'>,
    promptId: string | undefined,
    params: AIPromptParams | undefined,
    requirement: EffectivePrivacyRequirement,
    credentialOverride?: PeekedAICredentialIdentity,
    hasVendorAddOnFeatures?: boolean
  ): CandidatePrivacyEvaluation {
    const credIdentity =
      credentialOverride ??
      this.PeekCredentialIdentityForCandidate(candidate.driverClass, promptId, candidate.model.ID, candidate.vendorId, params);

    const inferenceRows = candidate.vendorId
      ? this.activeModelVendorRows(candidate.model.ID, candidate.vendorId).filter(mv => this.IsInferenceProvider(mv))
      : [];
    const inferenceRow =
      (candidate.driverClass ? inferenceRows.find(mv => mv.DriverClass === candidate.driverClass) : undefined) ??
      inferenceRows[0];

    return AIEngine.Instance.PrivacyEvaluator.EvaluateCandidate(
      {
        ModelID: candidate.model.ID,
        ModelName: candidate.model.Name,
        VendorID: candidate.vendorId ?? inferenceRow?.VendorID ?? null,
        VendorName: candidate.vendorName,
        ModelVendorID: inferenceRow?.ID ?? null,
        ModelVendor: inferenceRow ?? null,
        DriverClass: candidate.driverClass,
        CredentialID: credIdentity.CredentialID,
        CredentialSource: credIdentity.Source,
        HasVendorAddOnFeatures: hasVendorAddOnFeatures,
      },
      requirement
    );
  }

  /**
   * Detects whether the prompt request enables provider-hosted add-on features (e.g., web search
   * grounding, file search, code interpreter) whose data retention may differ from base model terms.
   */
  protected DetectVendorAddOnFeatures(params?: AIPromptParams): boolean {
    const addl = params?.additionalParameters as Record<string, unknown> | undefined;
    if (!addl || typeof addl !== 'object') {
      return false;
    }
    if (addl['enableWebSearch'] === true || addl['webSearch'] === true || addl['web_search'] === true) {
      return true;
    }
    if (addl['enableCodeInterpreter'] === true || addl['code_interpreter'] === true || addl['enableFileSearch'] === true || addl['file_search'] === true) {
      return true;
    }
    if (addl['hasVendorAddOnFeatures'] === true) {
      return true;
    }
    return false;
  }

  /**
   * Check #2 (immediately before driver instantiation): validates the exact `(Model, Vendor, Real CredentialID)`
   * tuple against the effective privacy requirement, throws {@link AIPrivacyViolationError} on refusal,
   * and records `CredentialID` + privacy audit basis for persistence on `MJ: AI Prompt Runs`.
   */
  protected VerifyPreCallPrivacyAndStampRun(
    params: AIPromptParams,
    prompt: MJAIPromptEntityExtended,
    model: MJAIModelEntityExtended,
    vendorId: string | null | undefined,
    driverClass: string,
    resolvedCred: ResolvedAICredential,
    hasVendorAddOnFeatures?: boolean
  ): {
    requirement: EffectivePrivacyRequirement | null;
    evaluation: CandidatePrivacyEvaluation | null;
  } {
    const effectiveRequirement = this.ResolveEffectivePrivacyRequirementForRun(prompt, params);
    const hasAddOns = hasVendorAddOnFeatures ?? this.DetectVendorAddOnFeatures(params);

    if (!effectiveRequirement) {
      // Always overwrite previous run/failover candidate state so a failover from a credentialed
      // candidate to an unbound/keyless candidate never leaks the earlier CredentialID onto the run.
      this.recordRunPrivacyAuditFields(params, {
        CredentialID: resolvedCred.CredentialID ?? null,
        PrivacyRequirementID: null,
        VendorAgreementTermID: null,
        DeveloperAgreementTermID: null,
        PrivacyEvaluationJSON: null,
      });
      return { requirement: null, evaluation: null };
    }

    const evaluation = this.EvaluateCandidatePrivacy(
      { model, vendorId: vendorId ?? undefined, driverClass },
      prompt.ID,
      params,
      effectiveRequirement,
      { CredentialID: resolvedCred.CredentialID, Source: resolvedCred.Source },
      hasAddOns
    );

    if (evaluation.ResolvedTerms.StalenessWarnings.length > 0) {
      for (const warn of evaluation.ResolvedTerms.StalenessWarnings) {
        this.logStatus(`   ⚠️ [AI Privacy] ${warn}`, true, params);
      }
    }

    const snapshot = AIEngine.Instance.PrivacyEvaluator.BuildAuditSnapshot(effectiveRequirement, evaluation);
    this.recordRunPrivacyAuditFields(params, {
      CredentialID: resolvedCred.CredentialID,
      PrivacyRequirementID: effectiveRequirement.PrimaryRequirementID,
      VendorAgreementTermID: evaluation.ResolvedTerms.VendorTerm?.ID ?? null,
      DeveloperAgreementTermID: evaluation.ResolvedTerms.DeveloperTermsApplied[0]?.ID ?? null,
      PrivacyEvaluationJSON: JSON.stringify(snapshot),
    });

    if (!evaluation.Allowed) {
      throw new AIPrivacyViolationError(effectiveRequirement, [evaluation], 'pre-call verification');
    }

    return { requirement: effectiveRequirement, evaluation };
  }

  private readonly _lastRunPrivacyAudit = new WeakMap<AIPromptParams, PrivacyRunAuditFields>();
  private readonly _paramsToPromptRun = new WeakMap<AIPromptParams, MJAIPromptRunEntityExtended>();
  private readonly _pendingPrivacyFields = new WeakMap<MJAIPromptRunEntityExtended, PrivacyRunAuditFields>();

  /**
   * Associates a child or custom-created `MJAIPromptRunEntityExtended` (e.g., from
   * `ParallelExecutionCoordinator`) with its per-task `AIPromptParams` so Check #2 privacy
   * evaluation automatically stamps all 5 audit columns onto that run record.
   */
  protected AttachPromptRunForPrivacyAudit(params: AIPromptParams, promptRun: MJAIPromptRunEntityExtended): void {
    this._paramsToPromptRun.set(params, promptRun);
    const existing = this._lastRunPrivacyAudit.get(params);
    if (existing) {
      this._pendingPrivacyFields.set(promptRun, existing);
      this.applyPrivacyAuditFieldsToRun(promptRun, existing);
    }
  }

  private recordRunPrivacyAuditFields(params: AIPromptParams, audit: PrivacyRunAuditFields): void {
    this._lastRunPrivacyAudit.set(params, audit);
    const promptRun = this._paramsToPromptRun.get(params);
    if (promptRun) {
      this._pendingPrivacyFields.set(promptRun, audit);
      this.applyPrivacyAuditFieldsToRun(promptRun, audit);
    }
  }

  private applyPrivacyAuditFieldsToRun(promptRun: MJAIPromptRunEntityExtended, audit: PrivacyRunAuditFields): void {
    if (audit.CredentialID !== undefined) {
      promptRun.CredentialID = audit.CredentialID;
    }
    if (audit.PrivacyRequirementID !== undefined) {
      promptRun.PrivacyRequirementID = audit.PrivacyRequirementID;
    }
    if (audit.VendorAgreementTermID !== undefined) {
      promptRun.VendorAgreementTermID = audit.VendorAgreementTermID;
    }
    if (audit.DeveloperAgreementTermID !== undefined) {
      promptRun.DeveloperAgreementTermID = audit.DeveloperAgreementTermID;
    }
    if (audit.PrivacyEvaluationJSON !== undefined) {
      promptRun.PrivacyEvaluationJSON = audit.PrivacyEvaluationJSON;
    }
  }

  /**
   * Resolves the effective `LLM.OpenAICompatible` provider config for a (model, vendor) pair from
   * the catalog cascade (`Type < Model < Vendor.Configuration.ModelDefaults < ModelVendor`).
   * Returns `undefined` when absent or when the engine mock omits `GetEffectiveModelConfiguration`.
   */
  protected ResolveOpenAICompatibleConfig(
    modelId: string | undefined,
    vendorId: string | undefined
  ): OpenAICompatibleProviderSettings | undefined {
    if (!modelId) {
      return undefined;
    }
    const inferenceRow = vendorId
      ? this.activeModelVendorRows(modelId, vendorId).find(mv => this.IsInferenceProvider(mv))
      : undefined;
    const effective = AIEngine.Instance.GetEffectiveModelConfiguration?.(modelId, inferenceRow?.ID);
    return effective?.LLM?.OpenAICompatible ?? undefined;
  }

  /**
   * The legacy tier of credential resolution: the explicit {@link AIPromptParams.apiKeys} entry for
   * the driver class, then {@link AIPromptParams.APIKeyResolver}, then the environment key when the
   * run's {@link AIPromptParams.CredentialScope} allows it. Explicit keys win over the resolver; the
   * resolver's answer is a runtime credential, so it applies under `'RuntimeOnly'` as well.
   *
   * For `OpenAICompatibleLLM`, the environment lookup keys off the vendor's `APIKeyEnvSuffix`
   * (e.g. `'SubQ'` -> `AI_VENDOR_API_KEY__SUBQ`) and fails closed when absent — never colliding on
   * a shared `AI_VENDOR_API_KEY__OPENAICOMPATIBLELLM` or leaking `AI_VENDOR_API_KEY__OPENAILLM`.
   */
  private resolveLegacyAPIKeyDetailed(
    driverClass: string,
    params: AIPromptParams | undefined,
    verbose: boolean | undefined,
    modelId?: string,
    vendorId?: string
  ): ResolvedAICredential {
    if (driverClass === 'OpenAICompatibleLLM') {
      const config = this.ResolveOpenAICompatibleConfig(modelId, vendorId);
      const envSuffix = config?.APIKeyEnvSuffix?.trim();
      const explicitSuffixMatch = envSuffix
        ? params?.apiKeys?.find(k => k.driverClass?.toUpperCase() === envSuffix.toUpperCase())
        : undefined;
      if (explicitSuffixMatch) {
        return { Value: explicitSuffixMatch.apiKey, CredentialID: explicitSuffixMatch.credentialId ?? null, Source: 'RuntimeKey' };
      }
      const explicitDriverMatch = params?.apiKeys?.find(k => k.driverClass?.toUpperCase() === driverClass.toUpperCase());
      if (explicitDriverMatch) {
        return { Value: explicitDriverMatch.apiKey, CredentialID: explicitDriverMatch.credentialId ?? null, Source: 'RuntimeKey' };
      }
      if (params?.APIKeyResolver) {
        const resolved = (envSuffix ? params.APIKeyResolver(envSuffix) : undefined)
          ?? params.APIKeyResolver(driverClass);
        if (resolved) {
          if (verbose) {
            this.logStatus(`   Using the run's API key resolver for driver class: ${envSuffix ?? driverClass}`, true, params);
          }
          return { Value: resolved, CredentialID: null, Source: 'RuntimeKey' };
        }
      }
      if (!envSuffix) {
        return { Value: undefined as unknown as string, CredentialID: null, Source: 'Keyless' };
      }
      const envVal = GetAIAPIKey(envSuffix, params?.apiKeys, verbose, params?.CredentialScope);
      return { Value: envVal, CredentialID: null, Source: envVal ? 'Environment' : 'Keyless' };
    }

    const explicitMatch = params?.apiKeys?.find(k => k.driverClass?.toUpperCase() === driverClass.toUpperCase());
    if (explicitMatch) {
      return { Value: explicitMatch.apiKey, CredentialID: explicitMatch.credentialId ?? null, Source: 'RuntimeKey' };
    }
    if (params?.APIKeyResolver) {
      const resolved = params.APIKeyResolver(driverClass);
      if (resolved) {
        if (verbose) {
          this.logStatus(`   Using the run's API key resolver for driver class: ${driverClass}`, true, params);
        }
        return { Value: resolved, CredentialID: null, Source: 'RuntimeKey' };
      }
    }
    const envVal = GetAIAPIKey(driverClass, params?.apiKeys, verbose, params?.CredentialScope);
    const caps = this.GetDriverCapabilities(driverClass);
    return {
      Value: envVal,
      CredentialID: null,
      Source: envVal ? 'Environment' : (!caps.RequiresAPIKey ? 'Keyless' : 'Environment'),
    };
  }

  private resolveLegacyAPIKey(
    driverClass: string,
    params: AIPromptParams | undefined,
    verbose: boolean | undefined,
    modelId?: string,
    vendorId?: string
  ): string | undefined {
    return this.resolveLegacyAPIKeyDetailed(driverClass, params, verbose, modelId, vendorId).Value;
  }

  /**
   * Priorities 2-5 of {@link ResolveCredentialForExecutionDetailed}: the platform's MJ Credentials —
   * `AICredentialBinding`s on the prompt-model, the model-vendor and the vendor, then the vendor's
   * default credential. Preserves `CredentialID` and `Source`.
   */
  private async resolvePlatformCredentialDetailed(
    promptId: string | undefined,
    modelId: string | undefined,
    vendorId: string | undefined,
    params: AIPromptParams,
    verbose: boolean
  ): Promise<ResolvedPlatformAICredential | undefined> {
    const promptModel = promptId && modelId
      ? this.getPromptModelsForPromptId(promptId).find(pm => UUIDsEqual(pm.ModelID, modelId))
      : undefined;
    return ResolvePlatformAICredentialDetailed({
      PromptModelID: promptModel?.ID,
      ModelVendorIDs: modelId && vendorId ? this.activeModelVendorRows(modelId, vendorId).map(mv => mv.ID) : [],
      VendorID: vendorId,
      ContextUser: params.contextUser,
      Subsystem: 'AIPromptRunner',
      Verbose: verbose,
      Logger: {
        Status: (message) => this.logStatus(message, true, params),
        Failure: (error, metadata) => this.logError(error, {
          category: 'CredentialResolution',
          severity: 'warning',
          metadata,
          maxErrorLength: params.maxErrorLength
        })
      }
    });
  }

  private async resolvePlatformCredential(
    promptId: string | undefined,
    modelId: string | undefined,
    vendorId: string | undefined,
    params: AIPromptParams,
    verbose: boolean
  ): Promise<string | undefined> {
    const detailed = await this.resolvePlatformCredentialDetailed(promptId, modelId, vendorId, params, verbose);
    return detailed?.Value;
  }

  /**
   * Resolves a credential by its explicit ID (used for per-request override).
   * This does not support failover since it's an explicit choice.
   */
  private async resolveCredentialById(
    credentialId: string,
    source: string,
    params: AIPromptParams,
    verbose: boolean
  ): Promise<string> {
    await CredentialEngine.Instance.Config(false, params.contextUser);

    const credential = CredentialEngine.Instance.getCredentialById(credentialId);
    if (!credential) {
      throw new Error(`Credential with ID ${credentialId} not found`);
    }

    const resolved = await CredentialEngine.Instance.getCredential(credential.Name, {
      credentialId,
      contextUser: params.contextUser,
      subsystem: 'AIPromptRunner'
    });

    const formatted = FormatCredentialValuesForAIDriver(resolved.values);
    if (!formatted) {
      throw new Error(`Credential "${credential.Name}" (${credentialId}) resolved with empty values`);
    }

    if (verbose) {
      this.logStatus(`   🔐 Using credential from ${source}: "${credential.Name}"`, true, params);
    }

    return formatted;
  }

  /** Sub-integer priority decrement per vendor rank slot so ranked vendors stay strictly inside a single model's integer priority band. */
  private static readonly VENDOR_RANK_SUB_PRIORITY_STEP = 1e-4;
  /** Offset below the lowest Specific candidate priority so fallback models stay strictly below Specific models even with the +1000 preferredVendorId boost. */
  private static readonly POWER_MATCH_FALLBACK_PRIORITY_OFFSET = 1100;

  /**
   * Reads static capability flags from the registered {@link BaseLLM} subclass for `driverClass`
   * without instantiating it. Defaults to `{ RequiresAPIKey: true, RequiresExplicitVendorOptIn: false }`
   * for unregistered or non-LLM drivers.
   */
  protected GetDriverCapabilities(driverClass: string): DriverCapabilities {
    const registration = MJGlobal.Instance.ClassFactory?.GetRegistration?.(BaseLLM, driverClass);
    const subClass = registration?.SubClass as
      | { RequiresAPIKey?: boolean; RequiresExplicitVendorOptIn?: boolean }
      | undefined;
    return {
      RequiresAPIKey: subClass?.RequiresAPIKey !== false,
      RequiresExplicitVendorOptIn: subClass?.RequiresExplicitVendorOptIn === true,
    };
  }

  /**
   * Returns true when `MJ_ENABLE_CLI_HARNESS_LLMS` environment opt-in is enabled (`'1'` or `'true'`).
   */
  protected IsCliHarnessEnvOptInEnabled(): boolean {
    const flag = process.env.MJ_ENABLE_CLI_HARNESS_LLMS;
    return flag === '1' || flag?.toLowerCase() === 'true';
  }

  /**
   * Checks if credentials are available for a given model-vendor combination.
   * This is a pre-flight check used during model selection to determine which
   * candidates have valid authentication configured.
   *
   * Checks the credential hierarchy:
   * 1. Per-request override: params.credentialId
   * 2. PromptModel bindings: AICredentialBinding WHERE BindingType='PromptModel'
   * 3. ModelVendor bindings: AICredentialBinding WHERE BindingType='ModelVendor'
   * 4. Vendor bindings: AICredentialBinding WHERE BindingType='Vendor'
   * 5. Type-based default: Credential.IsDefault=1 matching AIVendor.CredentialTypeID
   * 6. Legacy: params.apiKeys[] array, then params.APIKeyResolver
   * 7. Legacy: AI_VENDOR_API_KEY__<DRIVER> environment variables
   *
   * Each tier counts only if {@link CredentialScopeAllows} the run's scope to use its source: under
   * `'RuntimeOnly'` only 1 and 6 count, so a candidate the caller has no key for is unavailable —
   * which is what keeps failover on the caller's keys.
   *
   * @param driverClass - The driver class name (e.g., 'OpenAILLM')
   * @param promptId - The prompt ID for looking up AIPromptModel bindings
   * @param modelId - The model ID for looking up AIPromptModel and AIModelVendor bindings
   * @param vendorId - The vendor ID for looking up AIModelVendor and AIVendor bindings
   * @param params - The prompt execution parameters
   * @returns true if credentials are available, false otherwise
   */
  protected HasCredentialsAvailable(
    driverClass: string,
    promptId: string | undefined,
    modelId: string | undefined,
    vendorId: string | undefined,
    params?: AIPromptParams
  ): boolean {
    // Keyless local/CLI drivers rely on host environment logins/binaries and must never be
    // considered available when the run's credential scope disallows Environment credentials.
    const caps = this.GetDriverCapabilities(driverClass);
    if (!caps.RequiresAPIKey && !CredentialScopeAllows(params?.CredentialScope, 'Environment')) {
      return false;
    }

    // Priority 1: Per-request override
    if (params?.credentialId) {
      // Assume valid if credential ID is provided - will be validated at execution time
      return true;
    }

    // Priorities 2-5: the platform's MJ Credentials, when the scope allows them
    if (CredentialScopeAllows(params?.CredentialScope, 'PlatformCredential') && this.hasPlatformCredential(promptId, modelId, vendorId)) {
      return true;
    }

    // Priority 6 & 7: Legacy methods - check if API key is available (the environment only if the scope allows)
    const apiKey = this.resolveLegacyAPIKey(driverClass, params, params?.verbose, modelId, vendorId);
    if (this.isValidAPIKey(apiKey)) {
      return true;
    }

    // Keyless local/CLI drivers (RequiresAPIKey === false) do not need an API key when Environment scope is allowed.
    if (!caps.RequiresAPIKey) {
      return true;
    }

    return false;
  }

  /** Priorities 2-5 of {@link HasCredentialsAvailable}: whether a platform MJ Credential applies. */
  private hasPlatformCredential(promptId: string | undefined, modelId: string | undefined, vendorId: string | undefined): boolean {
    // Priority 2: PromptModel bindings
    if (promptId && modelId) {
      const promptModel = this.getPromptModelsForPromptId(promptId).find(
        pm => UUIDsEqual(pm.ModelID, modelId)
      );
      if (promptModel && AIEngine.Instance.HasCredentialBindings('PromptModel', promptModel.ID)) {
        return true;
      }
    }

    // Priority 3: ModelVendor bindings
    if (modelId && vendorId) {
      if (this.activeModelVendorRows(modelId, vendorId).some(mv => AIEngine.Instance.HasCredentialBindings('ModelVendor', mv.ID))) {
        return true;
      }
    }

    // Priority 4: Vendor bindings
    if (vendorId) {
      if (AIEngine.Instance.HasCredentialBindings('Vendor', vendorId)) {
        return true;
      }
    }

    // Priority 5: Type-based default credential
    return !!vendorId && FindVendorDefaultCredential(vendorId) !== null;
  }

  /**
   * Resolves the runner's {@link RequiredModelType} name against `AIEngine.Instance.ModelTypes`
   * (case-insensitive, trimmed) and returns its UUID. Callers compare models' `AIModelTypeID` with it
   * using `UUIDsEqual`.
   * Throws a descriptive error if the model type is not found in the engine metadata.
   */
  protected RequiredModelTypeID(): string {
    const requiredType = this.RequiredModelType?.trim().toLowerCase();
    if (!requiredType) {
      throw new Error(`Runner requires a model type, but RequiredModelType is empty`);
    }
    const match = AIEngine.Instance.ModelTypes.find(
      mt => mt.Name?.trim().toLowerCase() === requiredType
    );
    if (!match) {
      throw new Error(
        `Required model type "${this.RequiredModelType}" was not found in AIEngine.Instance.ModelTypes`
      );
    }
    return match.ID;
  }

  /** The name of a model type for messages, or its ID when the engine doesn't know it. */
  private modelTypeName(modelTypeId: string): string {
    return AIEngine.Instance.ModelTypesByID.get(NormalizeUUID(modelTypeId))?.Name ?? modelTypeId;
  }

  /**
   * Asserts that the prompt's configured model type matches the runner's required model type.
   * If `prompt.AIModelTypeID` is null or undefined, does not throw (the runner's required type applies).
   * If `prompt.AIModelTypeID` is set and does not match {@link RequiredModelTypeID}, throws a descriptive
   * error naming the prompt, the prompt's configured type (resolved to name if possible), and the runner's
   * required type.
   */
  protected AssertPromptMatchesRequiredType(prompt: MJAIPromptEntityExtended): void {
    if (!prompt.AIModelTypeID) {
      return;
    }
    const requiredTypeId = this.RequiredModelTypeID();
    if (!UUIDsEqual(prompt.AIModelTypeID, requiredTypeId)) {
      const promptTypeName = this.modelTypeName(prompt.AIModelTypeID);
      throw new Error(
        `Prompt "${prompt.Name}" requires model type "${promptTypeName}" (${prompt.AIModelTypeID}), but this runner requires "${this.RequiredModelType}" (${requiredTypeId})`
      );
    }
  }

  /**
   * Builds a unified, ordered list of model-vendor candidates based on all selection criteria.
   * Uses a 3-phase approach to properly handle SelectionStrategy='Specific' with AIPromptModel priorities.
   * 
   * Phase 1: Handle explicit model ID (highest priority)
   * Phase 2: Check if SelectionStrategy='Specific' with AIPromptModel entries - use ONLY those with AIPromptModel priorities
   * Phase 3: Use general selection strategy (fallback) - blended priorities from legacy behavior
   * 
   * @param prompt - The AI prompt with selection criteria
   * @param explicitModelId - Explicitly specified model ID (highest priority)
   * @param configurationId - Configuration ID for filtering
   * @param preferredVendorId - Preferred vendor ID
   * @returns Ordered array of model-vendor candidates (highest priority first)
   */
  protected BuildModelVendorCandidates(
    prompt: MJAIPromptEntityExtended,
    explicitModelId?: string,
    configurationId?: string,
    preferredVendorId?: string,
    verbose?: boolean
  ): ModelVendorCandidate[] {
    this.AssertPromptMatchesRequiredType(prompt);

    // PHASE 1: Handle explicit model ID (highest priority)
    if (explicitModelId) {
      return this.buildCandidatesForExplicitModel(explicitModelId, prompt, preferredVendorId, configurationId);
    }

    // PHASE 2: SelectionStrategy='Specific' - Use explicit AIPromptModel configuration
    if (prompt.SelectionStrategy === 'Specific') {
      return this.buildCandidatesForSpecificStrategy(prompt, configurationId, verbose, preferredVendorId);
    }

    // PHASE 3: Build candidates with configuration-aware fallback hierarchy
    // (SelectionStrategy='Default' or 'ByPower')
    return this.buildCandidatesForGeneralSelection(prompt, configurationId, preferredVendorId, verbose);
  }

  /**
   * Previews the ordered model-vendor candidate list for `prompt` (optionally scoped to
   * `configurationId`) and checks whether credentials are available for each candidate.
   * Performs no model call and records no prompt run.
   *
   * @param prompt - The AI prompt whose model selection should be previewed
   * @param configurationId - Optional AI configuration ID for preset-scoped candidate ordering
   * @returns Ordered array of candidate preview items with credential availability flags
   */
  public PreviewModelSelection(
    prompt: MJAIPromptEntityExtended,
    configurationId?: string,
    params?: AIPromptParams
  ): ModelSelectionPreviewItem[] {
    const candidates = this.BuildModelVendorCandidates(prompt, undefined, configurationId);
    return candidates.map(candidate => ({
      ModelID: candidate.model.ID,
      ModelName: candidate.model.Name,
      ...(candidate.vendorName != null ? { VendorName: candidate.vendorName } : {}),
      DriverClass: candidate.driverClass,
      ...(candidate.apiName != null ? { APIName: candidate.apiName } : {}),
      HasCredentials: this.HasCredentialsAvailable(
        candidate.driverClass,
        prompt.ID,
        candidate.model.ID,
        candidate.vendorId,
        params
      ),
    }));
  }

  /**
   * PHASE 1: Build candidates for explicitly specified model ID.
   * Returns candidates for the single model if it's active. Throws if the model is of a different type
   * than the runner requires: the caller asked for that model by ID, so running a different one instead
   * would be wrong, and an empty result would surface only a generic "no candidates" message.
   */
  private buildCandidatesForExplicitModel(
    explicitModelId: string,
    prompt: MJAIPromptEntityExtended,
    preferredVendorId?: string,
    configurationId?: string
  ): ModelVendorCandidate[] {
    const model = AIEngine.Instance.ModelsByID.get(NormalizeUUID(explicitModelId));
    if (!model || !model.IsActive) {
      return [];
    }

    // Check model type compatibility against runner's required model type
    const requiredTypeId = this.RequiredModelTypeID();
    if (!UUIDsEqual(model.AIModelTypeID, requiredTypeId)) {
      throw new Error(
        `Model override "${model.Name}" is type "${this.modelTypeName(model.AIModelTypeID)}", but this runner requires "${this.RequiredModelType}"`
      );
    }

    const vendorPreference = this.resolveVendorPreferenceConfig(configurationId);
    const candidates = this.createCandidatesForModel(model, 20000, 'explicit', preferredVendorId, undefined, vendorPreference);
    candidates.sort((a, b) => b.priority - a.priority);
    return candidates;
  }

  /** Priority base for configuration-declared primary models (e.g. `MJBench.PrimaryModels`). */
  private static readonly CONFIG_PRIMARY_MODEL_PRIORITY_BASE = 5000; // Matches addPromptSpecificCandidates tier, exceeding +1000 vendor boost

  /** Priority base for configuration-declared fallback models (e.g. `MJBench.FallbackModels`). */
  private static readonly CONFIG_FALLBACK_MODEL_PRIORITY_BASE = 3000; // Strictly below primary (5000) and above universal fallback (1000)

  /** Priority base for universal (null-config) fallback rows beneath configuration-declared models. */
  private static readonly UNIVERSAL_FALLBACK_PRIORITY_BASE = 1000; // Matches addConfigurationFallbackCandidates universal tier

  /**
   * PHASE 2: Build candidates for 'Specific' selection strategy.
   * Uses AIPromptModel configuration with clean ranking:
   * 1. Config-matching models first (by priority DESC)
   * 2. Configuration-declared preferred models (when no config-scoped prompt models exist)
   * 3. Universal (null config) models (by priority DESC)
   */
  private buildCandidatesForSpecificStrategy(
    prompt: MJAIPromptEntityExtended,
    configurationId?: string,
    verbose?: boolean,
    preferredVendorId?: string
  ): ModelVendorCandidate[] {
    const vendorPreference = this.resolveVendorPreferenceConfig(configurationId);

    // Get all active AIPromptModel records for this prompt
    const allPromptModels = this.getPromptModelsForPromptId(prompt.ID).filter(
      pm => pm.Status === 'Active' || pm.Status === 'Preview'
    );

    // Filter by configuration matching rules
    const promptModels = this.filterPromptModelsByConfiguration(allPromptModels, configurationId);

    // Sort: config-specific before universal, then by priority DESC within each group
    const sortedPromptModels = this.sortPromptModelsForSpecificStrategy(promptModels, configurationId);

    // When no prompt-model row explicitly targets this configuration (or its inheritance chain),
    // honor configuration-level preferred model params (e.g. MJBench.PrimaryModels / PreferredModelNames
    // and MJBench.FallbackModels) ahead of universal bindings.
    const candidates: ModelVendorCandidate[] = [];
    const preferredModelResult = this.tryBuildConfiguredPreferredCandidates(
      prompt,
      allPromptModels,
      configurationId,
      vendorPreference,
      preferredVendorId
    );
    if (preferredModelResult) {
      candidates.push(...preferredModelResult.candidates);
      const remainingUniversal = sortedPromptModels.filter(
        pm => !preferredModelResult.usedModelIds.has(NormalizeUUID(pm.ModelID))
      );
      if (remainingUniversal.length > 0) {
        this.appendPromptModelTierCandidates(
          candidates,
          remainingUniversal,
          BaseModelRunner.UNIVERSAL_FALLBACK_PRIORITY_BASE,
          preferredVendorId,
          prompt,
          vendorPreference
        );
      }
      candidates.sort((a, b) => b.priority - a.priority);
      if (verbose) {
        LogStatus(
          `Using configured preferred models (${preferredModelResult.usedModelIds.size} model(s)) ` +
          `for prompt "${prompt.Name}" under configuration "${configurationId}"`
        );
      }
    } else {
      // Build candidates maintaining order
      candidates.push(...this.buildCandidatesFromPromptModels(sortedPromptModels, prompt, vendorPreference, preferredVendorId));
    }

    // If RequireSpecificModels is true (or no candidates at all), enforce strict behavior
    if (candidates.length === 0 && prompt.RequireSpecificModels) {
      const configInfo = configurationId ? ` with configuration "${configurationId}"` : '';
      throw new Error(
        `SelectionStrategy is 'Specific' but no valid AIPromptModel candidates found for prompt "${prompt.Name}"${configInfo}. ` +
        `Please configure AIPromptModel records for this prompt.`
      );
    }

    // When RequireSpecificModels is false, append power-matched fallback candidates
    // so that if none of the specific models have valid credentials, the system
    // gracefully falls back to other available models at a similar power level.
    if (!prompt.RequireSpecificModels) {
      this.appendPowerMatchedFallbackCandidates(candidates, prompt, sortedPromptModels, verbose, vendorPreference, preferredVendorId);
    }

    if (candidates.length === 0) {
      const configInfo = configurationId ? ` with configuration "${configurationId}"` : '';
      throw new Error(
        `SelectionStrategy is 'Specific' but no valid AIPromptModel candidates found for prompt "${prompt.Name}"${configInfo}. ` +
        `Please configure AIPromptModel records for this prompt.`
      );
    }

    if (verbose && !preferredModelResult) {
      LogStatus(`Using SelectionStrategy='Specific' with ${sortedPromptModels.length} AIPromptModel entries, generated ${candidates.length} candidates`);
    }

    return preferredModelResult ? this.deduplicateCandidates(candidates) : candidates;
  }

  /**
   * Appends fallback candidates from the global model pool, sorted by proximity to the
   * average power rank of the originally configured models. This ensures that when
   * specific models lack credentials, the fallback uses models of similar capability
   * rather than defaulting to the most or least powerful available model.
   *
   * Fallback candidates are given lower priority than any specific candidate so
   * configured models are always preferred when their credentials are available.
   */
  private appendPowerMatchedFallbackCandidates(
    candidates: ModelVendorCandidate[],
    prompt: MJAIPromptEntityExtended,
    configuredPromptModels: MJAIPromptModelEntity[],
    verbose?: boolean,
    vendorPreference: ResolvedVendorPreferenceConfig | null = null,
    preferredVendorId?: string
  ): void {
    // Compute target power rank from the configured models
    const targetPowerRank = this.computeTargetPowerRank(configuredPromptModels);

    const requiredTypeId = this.RequiredModelTypeID();

    // Get all active models matching the runner's required model type, excluding already-present models
    const existingModelIds = new Set(candidates.map(c => c.model.ID));
    const fallbackPool = AIEngine.Instance.Models.filter(
      m => m.IsActive &&
           !existingModelIds.has(m.ID) &&
           UUIDsEqual(m.AIModelTypeID, requiredTypeId)
    );

    if (fallbackPool.length === 0) return;

    // Sort by proximity to the target power rank
    const sorted = this.sortByPowerProximity(fallbackPool, targetPowerRank);

    // Assign priorities below the lowest specific candidate (exceeding the +1000 preferredVendorId boost)
    const lowestSpecificPriority = candidates.length > 0
      ? Math.min(...candidates.map(c => c.priority))
      : 1000;
    const fallbackBasePriority = lowestSpecificPriority - BaseModelRunner.POWER_MATCH_FALLBACK_PRIORITY_OFFSET;

    sorted.forEach((model, index) => {
      const modelCandidates = this.createCandidatesForModel(
        model,
        fallbackBasePriority - index * 10,
        'power-match-fallback',
        preferredVendorId,
        undefined,
        vendorPreference
      );
      candidates.push(...modelCandidates);
    });

    if (verbose && sorted.length > 0) {
      LogStatus(
        `Appended ${sorted.length} power-matched fallback models (target PowerRank: ${targetPowerRank}) ` +
        `for prompt "${prompt.Name}" since RequireSpecificModels is false`
      );
    }
  }

  /**
   * Computes the target power rank from configured AIPromptModel records.
   * Uses the weighted average (by priority) of the configured models' power ranks,
   * so higher-priority models have more influence on the target.
   * Falls back to simple average if priorities are all zero.
   */
  private computeTargetPowerRank(promptModels: MJAIPromptModelEntity[]): number {
    if (promptModels.length === 0) return 0;

    const modelsWithPower = promptModels
      .map(pm => {
        const model = AIEngine.Instance.ModelsByID.get(NormalizeUUID(pm.ModelID));
        return { powerRank: model?.PowerRank ?? 0, priority: pm.Priority || 1 };
      });

    const totalWeight = modelsWithPower.reduce((sum, m) => sum + m.priority, 0);
    if (totalWeight === 0) {
      // All priorities are 0, use simple average
      return Math.round(modelsWithPower.reduce((sum, m) => sum + m.powerRank, 0) / modelsWithPower.length);
    }

    const weightedSum = modelsWithPower.reduce((sum, m) => sum + m.powerRank * m.priority, 0);
    return Math.round(weightedSum / totalWeight);
  }

  /**
   * Sorts models by proximity to a target power rank (closest first).
   * When two models are equidistant, the higher-powered one is preferred.
   */
  private sortByPowerProximity(
    models: MJAIModelEntityExtended[],
    targetPowerRank: number
  ): MJAIModelEntityExtended[] {
    return [...models].sort((a, b) => {
      const distA = Math.abs((a.PowerRank ?? 0) - targetPowerRank);
      const distB = Math.abs((b.PowerRank ?? 0) - targetPowerRank);
      if (distA !== distB) return distA - distB; // Closer to target first
      return (b.PowerRank ?? 0) - (a.PowerRank ?? 0); // Tie-break: higher power first
    });
  }

  /**
   * PHASE 3: Build candidates for general selection strategies ('Default' or 'ByPower').
   * Uses configuration-aware fallback hierarchy with legacy blended priority calculation.
   */
  private buildCandidatesForGeneralSelection(
    prompt: MJAIPromptEntityExtended,
    configurationId?: string,
    preferredVendorId?: string,
    verbose?: boolean
  ): ModelVendorCandidate[] {
    const vendorPreference = this.resolveVendorPreferenceConfig(configurationId);
    const preferredVendorName = preferredVendorId ?
      AIEngine.Instance.VendorsByID.get(NormalizeUUID(preferredVendorId))?.Name : undefined;

    // Get prompt models for configuration
    const promptModels = this.getPromptModelsForConfiguration(prompt, configurationId);

    const candidates: ModelVendorCandidate[] = [];
    const allActivePromptModels = this.getPromptModelsForPromptId(prompt.ID).filter(
      pm => pm.Status === 'Active' || pm.Status === 'Preview'
    );
    const hasBindings = this.hasAnyPromptModelBindings(prompt);
    const canApplyConfiguredPreferred = promptModels.length > 0 || !hasBindings;
    const preferredModelResult = canApplyConfiguredPreferred
      ? this.tryBuildConfiguredPreferredCandidates(
          prompt,
          allActivePromptModels,
          configurationId,
          vendorPreference,
          preferredVendorId
        )
      : null;

    if (preferredModelResult) {
      candidates.push(...preferredModelResult.candidates);
      if (promptModels.length > 0) {
        const remainingUniversal = promptModels.filter(
          pm => !preferredModelResult.usedModelIds.has(NormalizeUUID(pm.ModelID))
        );
        if (remainingUniversal.length > 0) {
          this.appendPromptModelTierCandidates(
            candidates,
            remainingUniversal,
            BaseModelRunner.UNIVERSAL_FALLBACK_PRIORITY_BASE,
            preferredVendorId,
            prompt,
            vendorPreference
          );
        }
      } else {
        this.addStrategyBasedCandidates(candidates, prompt, preferredVendorId, preferredVendorName, vendorPreference);
      }
    } else if (promptModels.length > 0) {
      // Use prompt-specific models with blended priorities
      this.addPromptSpecificCandidates(candidates, promptModels, preferredVendorId, prompt, vendorPreference);

      // Add configuration fallback candidates if needed (excluding rows already added above)
      if (configurationId) {
        this.addConfigurationFallbackCandidates(
          candidates,
          prompt,
          configurationId,
          preferredVendorId,
          verbose,
          vendorPreference,
          new Set(promptModels)
        );
      }
    } else if (hasBindings) {
      // Bindings exist for this prompt but none are Active/Preview (e.g. deliberately deactivated) —
      // do NOT silently fall back to the global model pool, which would mask an intentional
      // "no model available for this prompt" state. Leave candidates empty so the caller surfaces
      // a "no suitable model found" failure instead of succeeding against an unrelated model.
    } else {
      // No prompt-specific bindings were ever configured, use the general selection strategy
      this.addStrategyBasedCandidates(candidates, prompt, preferredVendorId, preferredVendorName, vendorPreference);
    }

    // Sort all candidates by priority (highest first)
    candidates.sort((a, b) => b.priority - a.priority);

    if (vendorPreference?.OverridePinnedVendors || preferredModelResult) {
      return this.deduplicateCandidates(candidates);
    }

    return candidates;
  }

  /**
   * Helper: Filter prompt models by configuration matching rules.
   * Supports configuration inheritance - includes models from the entire inheritance chain.
   */
  private filterPromptModelsByConfiguration(
    allPromptModels: MJAIPromptModelEntity[],
    configurationId?: string
  ): MJAIPromptModelEntity[] {
    if (configurationId) {
      // Get the configuration inheritance chain
      const chain = AIEngine.Instance.GetConfigurationChain(configurationId);
      const chainIds = new Set(chain.map(c => NormalizeUUID(c.ID)));

      // Include models matching any config in the chain, plus null-config (universal fallback)
      return allPromptModels.filter(
        pm => (pm.ConfigurationID && chainIds.has(NormalizeUUID(pm.ConfigurationID))) ||
              !pm.ConfigurationID
      );
    } else {
      // No config specified - only include null-config models
      return allPromptModels.filter(pm => !pm.ConfigurationID);
    }
  }

  /**
   * Helper: Sort prompt models for 'Specific' strategy.
   * Respects configuration inheritance chain - child configs first, then parents, then null-config.
   * Within each config level, sorts by priority DESC.
   */
  private sortPromptModelsForSpecificStrategy(
    promptModels: MJAIPromptModelEntity[],
    configurationId?: string
  ): MJAIPromptModelEntity[] {
    if (!configurationId) {
      // No config specified - just sort by priority
      return promptModels.sort((a, b) => (b.Priority || 0) - (a.Priority || 0));
    }

    // Get the configuration inheritance chain and create case-insensitive UUID position map
    const chain = AIEngine.Instance.GetConfigurationChain(configurationId);
    const chainOrder = new Map(chain.map((c, index) => [NormalizeUUID(c.ID), index]));

    return promptModels.sort((a, b) => {
      // Primary: Chain position (lower index = higher priority, null config = last)
      const aChainPos = a.ConfigurationID ? (chainOrder.get(NormalizeUUID(a.ConfigurationID)) ?? 999) : 1000;
      const bChainPos = b.ConfigurationID ? (chainOrder.get(NormalizeUUID(b.ConfigurationID)) ?? 999) : 1000;

      if (aChainPos !== bChainPos) {
        return aChainPos - bChainPos; // Lower chain position first (child before parent)
      }

      // Secondary: Higher priority first within same config level
      return (b.Priority || 0) - (a.Priority || 0);
    });
  }

  /**
   * Builds a composite deduplication key for a candidate: `(normalizedModelId, normalizedVendorId, driverClass)`.
   */
  private candidateDedupeKey(candidate: ModelVendorCandidate): string {
    return `${NormalizeUUID(candidate.model.ID)}|${NormalizeUUID(candidate.vendorId ?? '')}|${candidate.driverClass}`;
  }

  /**
   * Deduplicates candidates by `(modelId, vendorId, driverClass)` while preserving the first
   * (highest-priority) occurrence of each tuple.
   */
  private deduplicateCandidates(candidates: ModelVendorCandidate[]): ModelVendorCandidate[] {
    const seen = new Set<string>();
    const deduped: ModelVendorCandidate[] = [];
    for (const candidate of candidates) {
      const key = this.candidateDedupeKey(candidate);
      if (!seen.has(key)) {
        seen.add(key);
        deduped.push(candidate);
      }
    }
    return deduped;
  }

  /**
   * Groups `AIPromptModel` rows by normalized `ModelID`, preserving each row's input priority order.
   */
  private groupPromptModelsByModel(promptModels: ReadonlyArray<MJAIPromptModelEntity>): Map<string, MJAIPromptModelEntity[]> {
    const grouped = new Map<string, MJAIPromptModelEntity[]>();
    for (const pm of promptModels) {
      const modelKey = NormalizeUUID(pm.ModelID);
      const list = grouped.get(modelKey);
      if (list) {
        list.push(pm);
      } else {
        grouped.set(modelKey, [pm]);
      }
    }
    return grouped;
  }

  /**
   * Selects the best `AIPromptModel` row for `vendorId` from a priority-ordered list of rows for one model:
   * prefers a row whose `VendorID` matches `vendorId`, then a vendorless row (`!pm.VendorID`),
   * then the highest-priority row (`rowsForModel[0]`).
   */
  private resolvePromptModelForVendor(
    rowsForModel: ReadonlyArray<MJAIPromptModelEntity>,
    vendorId: string | undefined
  ): MJAIPromptModelEntity | undefined {
    if (rowsForModel.length === 0) {
      return undefined;
    }
    if (vendorId) {
      const vendorMatch = rowsForModel.find(pm => pm.VendorID && UUIDsEqual(pm.VendorID, vendorId));
      if (vendorMatch) {
        return vendorMatch;
      }
    }
    const vendorless = rowsForModel.find(pm => !pm.VendorID);
    return vendorless ?? rowsForModel[0];
  }

  /** Extracts all non-empty pinned `VendorID` values from a model's `AIPromptModel` rows. */
  private extractPinnedVendorIds(rowsForModel: ReadonlyArray<MJAIPromptModelEntity>): string[] {
    const ids: string[] = [];
    for (const pm of rowsForModel) {
      if (pm.VendorID) {
        ids.push(pm.VendorID);
      }
    }
    return ids;
  }

  /**
   * Helper: Build candidates from sorted AIPromptModel records.
   * Expands VendorID=null (or pinned rows when `OverridePinnedVendors=true`) across ranked vendors.
   */
  private buildCandidatesFromPromptModels(
    promptModels: MJAIPromptModelEntity[],
    prompt?: MJAIPromptEntityExtended,
    vendorPreference: ResolvedVendorPreferenceConfig | null = null,
    preferredVendorId?: string
  ): ModelVendorCandidate[] {
    const candidates: ModelVendorCandidate[] = [];
    const requiredTypeId = this.RequiredModelTypeID();
    const overridePinned = vendorPreference?.OverridePinnedVendors === true;
    const rowsByModel = overridePinned ? this.groupPromptModelsByModel(promptModels) : null;
    const expandedModels = new Set<string>();

    for (let i = 0; i < promptModels.length; i++) {
      const pm = promptModels[i];
      // Compute priority as inverse of array position so highest-priority (first) gets the largest number
      const computedPriority = promptModels.length - i;
      const modelKey = NormalizeUUID(pm.ModelID);
      if (overridePinned && expandedModels.has(modelKey)) {
        continue;
      }

      const model = AIEngine.Instance.ModelsByID.get(modelKey);
      if (!model || !model.IsActive) continue;

      if (!UUIDsEqual(model.AIModelTypeID, requiredTypeId)) {
        const modelTypeName = this.modelTypeName(model.AIModelTypeID);
        LogStatus(
          `Skipping model "${model.Name}" for prompt "${prompt?.Name ?? pm.PromptID}": model type "${modelTypeName}" does not match runner required type "${this.RequiredModelType}"`
        );
        continue;
      }

      if (pm.VendorID && !overridePinned) {
        // Specific vendor specified - create single candidate (still subject to Strict mode)
        const candidate = this.createCandidateForSpecificVendor(
          model,
          pm,
          computedPriority,
          vendorPreference,
          preferredVendorId
        );
        if (candidate) {
          candidates.push(candidate);
        }
      } else {
        // No vendor specified, or OverridePinnedVendors is active - expand across ranked vendors
        if (overridePinned) {
          expandedModels.add(modelKey);
        }
        const rowsForModel = rowsByModel?.get(modelKey) ?? [pm];
        const vendorCandidates = this.createCandidatesForAllVendors(
          model,
          computedPriority,
          vendorPreference,
          pm,
          preferredVendorId,
          rowsForModel
        );
        candidates.push(...vendorCandidates);
      }
    }

    return overridePinned ? this.deduplicateCandidates(candidates) : candidates;
  }

  /**
   * Helper: Create candidate for specific vendor from AIPromptModel.
   */
  private createCandidateForSpecificVendor(
    model: MJAIModelEntityExtended,
    promptModel: MJAIPromptModelEntity,
    computedPriority: number = 0,
    vendorPreference: ResolvedVendorPreferenceConfig | null = null,
    preferredVendorId?: string
  ): ModelVendorCandidate | null {
    // Use the model's precomputed ModelVendors (grouped at engine load) instead of scanning
    // the global ModelVendors array — model.ID === promptModel.ModelID here.
    const modelVendor = model.ModelVendors.find(
      mv => UUIDsEqual(mv.VendorID, promptModel.VendorID) &&
            mv.Status === 'Active' &&
            this.IsInferenceProvider(mv)
    );

    if (!modelVendor) return null;

    const isExplicitPreferred = !!preferredVendorId && UUIDsEqual(modelVendor.VendorID, preferredVendorId);
    if (vendorPreference?.VendorPreferenceMode === 'Strict') {
      const rankMap = this.buildVendorPreferenceRankMap(vendorPreference);
      if (!isExplicitPreferred && this.lookupVendorPreferenceRank(modelVendor, rankMap) < 0) {
        return null;
      }
    }

    return {
      model,
      vendorId: modelVendor.VendorID,
      vendorName: modelVendor.Vendor,
      driverClass: modelVendor.DriverClass || model.DriverClass,
      apiName: modelVendor.APIName || model.APIName,
      supportsEffortLevel: modelVendor.SupportsEffortLevel ?? model.SupportsEffortLevel ?? false,
      effortLevel: promptModel.EffortLevel ?? undefined, // Model-specific effort level override
      promptModelConfiguration: promptModel.PromptConfigurationObject,
      isPreferredVendor: isExplicitPreferred,
      priority: computedPriority,
      source: 'prompt-model'
    };
  }

  /**
   * Helper: Create candidates for all active inference vendors of a model, ranked by
   * AI Configuration vendor preferences (when active) or AIModelVendor.Priority DESC.
   */
  private createCandidatesForAllVendors(
    model: MJAIModelEntityExtended,
    computedPriority: number = 0,
    vendorPreference: ResolvedVendorPreferenceConfig | null = null,
    promptModel?: MJAIPromptModelEntity,
    preferredVendorId?: string,
    rowsForModel?: ReadonlyArray<MJAIPromptModelEntity>
  ): ModelVendorCandidate[] {
    const effectiveRows = rowsForModel && rowsForModel.length > 0
      ? rowsForModel
      : (promptModel ? [promptModel] : []);
    const activeInferenceVendors = model.ModelVendors.filter(
      mv => mv.Status === 'Active' && this.IsInferenceProvider(mv)
    );
    const rankedVendors = this.rankAndFilterModelVendors(
      model,
      activeInferenceVendors,
      vendorPreference,
      preferredVendorId,
      this.extractPinnedVendorIds(effectiveRows)
    );

    const candidates: ModelVendorCandidate[] = rankedVendors.map((entry, idx) => {
      const matchedRow = this.resolvePromptModelForVendor(effectiveRows, entry.vendor.VendorID);
      return {
        model,
        vendorId: entry.vendor.VendorID,
        vendorName: entry.vendor.Vendor,
        driverClass: entry.vendor.DriverClass || model.DriverClass,
        apiName: entry.vendor.APIName || model.APIName,
        supportsEffortLevel: entry.vendor.SupportsEffortLevel ?? model.SupportsEffortLevel ?? false,
        ...(matchedRow ? {
          effortLevel: matchedRow.EffortLevel ?? undefined,
          promptModelConfiguration: matchedRow.PromptConfigurationObject,
        } : {}),
        isPreferredVendor: entry.isExplicitPreferred,
        priority: vendorPreference
          ? computedPriority + this.computeVendorRankSubPriority(idx)
          : computedPriority,
        source: 'prompt-model'
      };
    });

    // If no active inference vendors exist on the model, use model defaults (never bypassing Strict mode)
    if (candidates.length === 0 && activeInferenceVendors.length === 0 && model.DriverClass &&
        vendorPreference?.VendorPreferenceMode !== 'Strict' &&
        this.isDriverAllowedWithoutVendor(model.DriverClass)) {
      const fallbackRow = this.resolvePromptModelForVendor(effectiveRows, undefined);
      candidates.push({
        model,
        driverClass: model.DriverClass,
        apiName: model.APIName,
        supportsEffortLevel: model.SupportsEffortLevel ?? false,
        ...(fallbackRow ? {
          effortLevel: fallbackRow.EffortLevel ?? undefined,
          promptModelConfiguration: fallbackRow.PromptConfigurationObject,
        } : {}),
        isPreferredVendor: false,
        priority: computedPriority,
        source: 'prompt-model'
      });
    }

    return candidates;
  }

  /**
   * Returns all AIPromptModel rows for a prompt via AIEngine's O(1) PromptModelsByPromptID index.
   */
  protected getPromptModelsForPromptId(promptId: string): MJAIPromptModelEntity[] {
    return AIEngine.Instance.PromptModelsByPromptID.get(NormalizeUUID(promptId)) ?? [];
  }

  /**
   * Helper: true if this prompt has any AIPromptModel bindings at all, regardless of Status or
   * ConfigurationID. Distinguishes "no bindings were ever configured" (general selection strategy
   * should apply) from "bindings exist but are all Inactive" (no model should be selected).
   */
  private hasAnyPromptModelBindings(prompt: MJAIPromptEntityExtended): boolean {
    return this.getPromptModelsForPromptId(prompt.ID).length > 0;
  }

  /**
   * Helper: Get prompt models for configuration with inheritance chain fallback.
   * Walks the configuration inheritance chain looking for prompt models.
   * Returns models from the first config in the chain that has any, or falls back to null-config.
   */
  private getPromptModelsForConfiguration(
    prompt: MJAIPromptEntityExtended,
    configurationId?: string
  ): MJAIPromptModelEntity[] {
    const forPrompt = this.getPromptModelsForPromptId(prompt.ID);
    if (configurationId) {
      // Get the configuration inheritance chain (child -> parent -> grandparent -> ...)
      const chain = AIEngine.Instance.GetConfigurationChain(configurationId);

      // Walk the chain looking for prompt models
      for (const config of chain) {
        const promptModels = forPrompt.filter(
          pm => (pm.Status === 'Active' || pm.Status === 'Preview') &&
                UUIDsEqual(pm.ConfigurationID, config.ID)
        );

        if (promptModels.length > 0) {
          return promptModels;
        }
      }

      // No match in chain, fall back to NULL config models
      LogStatus(`No models found in configuration chain for "${configurationId}", falling back to default models`);
    }

    // Return null-config (universal) models
    return forPrompt.filter(
      pm => (pm.Status === 'Active' || pm.Status === 'Preview') &&
            !pm.ConfigurationID
    );
  }

  /**
   * Appends candidates for one prompt-model tier (direct config, parent config, or universal fallback).
   * When `vendorPreference` is active, sorts by `Priority DESC` and assigns strictly decreasing integer
   * `basePriority` bands per distinct model so vendor sub-priorities never cross model boundaries.
   * When `OverridePinnedVendors` is enabled, expands each distinct model once using all its rows for per-vendor config.
   */
  private appendPromptModelTierCandidates(
    candidates: ModelVendorCandidate[],
    promptModels: MJAIPromptModelEntity[],
    tierBasePriority: number,
    preferredVendorId: string | undefined,
    prompt: MJAIPromptEntityExtended | undefined,
    vendorPreference: ResolvedVendorPreferenceConfig | null
  ): void {
    const requiredTypeId = this.RequiredModelTypeID();
    const ordered = vendorPreference
      ? [...promptModels].sort((a, b) => (b.Priority || 0) - (a.Priority || 0))
      : promptModels;
    const overridePinned = vendorPreference?.OverridePinnedVendors === true;
    const rowsByModel = overridePinned ? this.groupPromptModelsByModel(ordered) : null;
    const modelIndexByKey = new Map<string, number>();
    const expandedModels = new Set<string>();

    for (const pm of ordered) {
      const modelKey = NormalizeUUID(pm.ModelID);
      if (overridePinned && expandedModels.has(modelKey)) {
        continue;
      }

      const model = AIEngine.Instance.ModelsByID.get(modelKey);
      if (!model || !model.IsActive) {
        continue;
      }
      if (!UUIDsEqual(model.AIModelTypeID, requiredTypeId)) {
        const modelTypeName = this.modelTypeName(model.AIModelTypeID);
        LogStatus(
          `Skipping model "${model.Name}" for prompt "${prompt?.Name ?? pm.PromptID}": model type "${modelTypeName}" does not match runner required type "${this.RequiredModelType}"`
        );
        continue;
      }

      let modelIndex = modelIndexByKey.get(modelKey);
      if (modelIndex === undefined) {
        modelIndex = modelIndexByKey.size;
        modelIndexByKey.set(modelKey, modelIndex);
      }

      if (overridePinned) {
        expandedModels.add(modelKey);
      }
      const basePriority = vendorPreference ? tierBasePriority - modelIndex : tierBasePriority;
      const rowsForModel = rowsByModel?.get(modelKey);
      const modelCandidates = this.createCandidatesForModel(
        model,
        basePriority,
        'prompt-model',
        preferredVendorId,
        pm,
        vendorPreference,
        rowsForModel
      );
      candidates.push(...modelCandidates);
    }
  }

  /**
   * Helper: Add prompt-specific candidates with blended priorities (or distinct integer model bands when vendorPreference is active).
   */
  private addPromptSpecificCandidates(
    candidates: ModelVendorCandidate[],
    promptModels: MJAIPromptModelEntity[],
    preferredVendorId?: string,
    prompt?: MJAIPromptEntityExtended,
    vendorPreference: ResolvedVendorPreferenceConfig | null = null
  ): void {
    this.appendPromptModelTierCandidates(candidates, promptModels, 5000, preferredVendorId, prompt, vendorPreference);
  }

  /**
   * Helper: Add configuration fallback candidates from the inheritance chain.
   * Adds models from parent configs (with decreasing priority) and null-config models as final fallback.
   */
  private addConfigurationFallbackCandidates(
    candidates: ModelVendorCandidate[],
    prompt: MJAIPromptEntityExtended,
    configurationId: string,
    preferredVendorId?: string,
    verbose?: boolean,
    vendorPreference: ResolvedVendorPreferenceConfig | null = null,
    handledPromptModels?: ReadonlySet<MJAIPromptModelEntity>
  ): void {
    const chain = AIEngine.Instance.GetConfigurationChain(configurationId);
    const forPrompt = this.getPromptModelsForPromptId(prompt.ID);

    // Add models from parent configs (skip index 0 which is the direct config, already handled)
    for (let i = 1; i < chain.length; i++) {
      const parentConfig = chain[i];
      const parentModels = forPrompt.filter(
        pm => (pm.Status === 'Active' || pm.Status === 'Preview') &&
              UUIDsEqual(pm.ConfigurationID, parentConfig.ID) &&
              !handledPromptModels?.has(pm)
      );

      if (parentModels.length > 0 && verbose) {
        LogStatus(`Adding ${parentModels.length} models from parent config "${parentConfig.Name}" as fallback`);
      }

      // Decrease base priority for each level up the chain (2500, 2000, 1500, etc.)
      this.appendPromptModelTierCandidates(
        candidates,
        parentModels,
        3000 - (i * 500),
        preferredVendorId,
        prompt,
        vendorPreference
      );
    }

    // Finally add NULL config models (universal fallback) with lowest priority
    const nullConfigModels = forPrompt.filter(
      pm => (pm.Status === 'Active' || pm.Status === 'Preview') &&
            !pm.ConfigurationID &&
            !handledPromptModels?.has(pm)
    );

    if (nullConfigModels.length > 0 && verbose) {
      LogStatus(`Adding ${nullConfigModels.length} NULL configuration models as universal fallback`);
    }

    this.appendPromptModelTierCandidates(
      candidates,
      nullConfigModels,
      1000, // Lowest priority tier
      preferredVendorId,
      prompt,
      vendorPreference
    );
  }

  /**
   * Helper: Add strategy-based candidates when no prompt models exist.
   */
  private addStrategyBasedCandidates(
    candidates: ModelVendorCandidate[],
    prompt: MJAIPromptEntityExtended,
    preferredVendorId?: string,
    preferredVendorName?: string,
    vendorPreference: ResolvedVendorPreferenceConfig | null = null
  ): void {
    let modelPool = this.getModelPoolForStrategy(prompt, preferredVendorName);
    modelPool = this.sortModelPoolByStrategy(modelPool, prompt);

    // Create candidates for each model in the pool
    modelPool.forEach((model, index) => {
      const basePriority = 1000 - index * 10; // Decrease priority by position
      const source = prompt.SelectionStrategy === 'ByPower' ? 'power-rank' : 'model-type';
      candidates.push(...this.createCandidatesForModel(model, basePriority, source, preferredVendorId, undefined, vendorPreference));
    });
  }

  /**
   * Helper: Get model pool filtered for strategy.
   */
  private getModelPoolForStrategy(
    prompt: MJAIPromptEntityExtended,
    preferredVendorName?: string
  ): MJAIModelEntityExtended[] {
    const requiredTypeId = this.RequiredModelTypeID();
    return AIEngine.Instance.Models.filter(
      m => m.IsActive &&
           UUIDsEqual(m.AIModelTypeID, requiredTypeId) &&
           (!preferredVendorName ||
            m.ModelVendors.some(mv =>
              mv.Status === 'Active' &&
              mv.Vendor === preferredVendorName &&
              this.IsInferenceProvider(mv)
            ))
    );
  }

  /**
   * Helper: Sort model pool by selection strategy.
   */
  private sortModelPoolByStrategy(
    modelPool: MJAIModelEntityExtended[],
    prompt: MJAIPromptEntityExtended
  ): MJAIModelEntityExtended[] {
    if (prompt.SelectionStrategy === 'ByPower') {
      return this.sortByPowerPreference(modelPool, prompt.PowerPreference);
    } else {
      // Default strategy
      const minPowerRank = prompt.MinPowerRank || 0;
      return modelPool
        .filter(m => m.PowerRank >= minPowerRank)
        .sort((a, b) => b.PowerRank - a.PowerRank);
    }
  }

  /**
   * Helper: Sort models by power preference.
   */
  private sortByPowerPreference(
    modelPool: MJAIModelEntityExtended[],
    powerPreference?: 'Highest' | 'Lowest' | 'Balanced'
  ): MJAIModelEntityExtended[] {
    const pool = [...modelPool];

    switch (powerPreference) {
      case 'Highest':
        return pool.sort((a, b) => b.PowerRank - a.PowerRank);
      case 'Lowest':
        return pool.sort((a, b) => a.PowerRank - b.PowerRank);
      case 'Balanced':
        const avgPower = pool.reduce((sum, m) => sum + m.PowerRank, 0) / pool.length;
        return pool.sort((a, b) =>
          Math.abs(a.PowerRank - avgPower) - Math.abs(b.PowerRank - avgPower)
        );
      default:
        return pool.sort((a, b) => b.PowerRank - a.PowerRank);
    }
  }

  /**
   * Resolves the effective AI Configuration vendor preference config when `configurationId` is provided.
   * Uses optional chaining so minimal test mocks of `AIEngine.Instance` without the method remain safe.
   */
  private resolveVendorPreferenceConfig(configurationId?: string): ResolvedVendorPreferenceConfig | null {
    if (!configurationId) {
      return null;
    }
    return AIEngine.Instance.GetVendorPreferenceConfig?.(configurationId) ?? null;
  }

  /**
   * Checks whether any active/preview `AIPromptModel` binding explicitly targets a configuration
   * in `configurationId`'s inheritance chain.
   */
  private hasConfigScopedPromptModels(
    promptModels: ReadonlyArray<MJAIPromptModelEntity>,
    configurationId: string
  ): boolean {
    const chain = AIEngine.Instance.GetConfigurationChain?.(configurationId) ?? [];
    if (chain.length === 0) {
      return promptModels.some(pm => Boolean(pm.ConfigurationID && UUIDsEqual(pm.ConfigurationID, configurationId)));
    }
    const chainIds = new Set(chain.map(c => NormalizeUUID(c.ID)));
    return promptModels.some(pm => Boolean(pm.ConfigurationID && chainIds.has(NormalizeUUID(pm.ConfigurationID))));
  }

  /**
   * Parses a string-array AI configuration parameter value (supporting either JSON string
   * or pre-parsed array shapes).
   */
  private parseStringArrayConfigParam(rawValue: unknown): string[] {
    let candidate: unknown = rawValue;
    if (typeof rawValue === 'string') {
      const trimmed = rawValue.trim();
      if (!trimmed) return [];
      candidate = SafeJSONParse<unknown>(trimmed);
    }
    if (!Array.isArray(candidate)) return [];
    const seen = new Set<string>();
    const out: string[] = [];
    for (const item of candidate) {
      if (typeof item !== 'string') continue;
      const trimmed = item.trim();
      if (!trimmed) continue;
      const key = trimmed.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      out.push(trimmed);
    }
    return out;
  }

  /**
   * Resolves `MJBench.PrimaryModels` (or `PreferredModelNames`) and `MJBench.FallbackModels`
   * by walking the configuration inheritance chain (nearest ancestor wins per key).
   */
  private resolveConfiguredPreferredModels(
    configurationId: string
  ): { primaryModels: string[]; fallbackModels: string[] } | null {
    const getChain = AIEngine.Instance.GetConfigurationChain;
    const getParam = AIEngine.Instance.GetConfigurationParam;
    if (typeof getParam !== 'function') {
      return null;
    }
    const chain = typeof getChain === 'function' ? getChain.call(AIEngine.Instance, configurationId) : [];
    const configIds = chain.length > 0 ? chain.map(c => c.ID) : [configurationId];

    let primaryModels: string[] | null = null;
    let fallbackModels: string[] | null = null;

    for (const cfgId of configIds) {
      if (primaryModels === null) {
        const primaryParam =
          getParam.call(AIEngine.Instance, cfgId, 'MJBench.PrimaryModels') ??
          getParam.call(AIEngine.Instance, cfgId, 'PreferredModelNames');
        if (primaryParam?.Value != null) {
          primaryModels = this.parseStringArrayConfigParam(primaryParam.Value);
        }
      }
      if (fallbackModels === null) {
        const fallbackParam = getParam.call(AIEngine.Instance, cfgId, 'MJBench.FallbackModels');
        if (fallbackParam?.Value != null) {
          fallbackModels = this.parseStringArrayConfigParam(fallbackParam.Value);
        }
      }
      if (primaryModels !== null && fallbackModels !== null) {
        break;
      }
    }

    const resolvedPrimary = primaryModels ?? [];
    const resolvedFallback = fallbackModels ?? [];
    if (resolvedPrimary.length === 0 && resolvedFallback.length === 0) {
      return null;
    }
    return { primaryModels: resolvedPrimary, fallbackModels: resolvedFallback };
  }

  /**
   * Builds ranked candidates from configuration-declared preferred models when NO prompt-specific
   * `MJ: AI Prompt Models` row exists for `configurationId` (or its inheritance chain).
   */
  private tryBuildConfiguredPreferredCandidates(
    prompt: MJAIPromptEntityExtended,
    allActivePromptModels: ReadonlyArray<MJAIPromptModelEntity>,
    configurationId: string | undefined,
    vendorPreference: ResolvedVendorPreferenceConfig | null,
    preferredVendorId?: string
  ): { candidates: ModelVendorCandidate[]; usedModelIds: Set<string> } | null {
    if (!configurationId) {
      return null;
    }
    if (this.hasConfigScopedPromptModels(allActivePromptModels, configurationId)) {
      return null;
    }
    const preferred = this.resolveConfiguredPreferredModels(configurationId);
    if (!preferred) {
      return null;
    }

    const requiredTypeId = this.RequiredModelTypeID();
    const modelsByNameOrApi = new Map<string, MJAIModelEntityExtended>();
    for (const model of AIEngine.Instance.Models) {
      if (!model.IsActive || !UUIDsEqual(model.AIModelTypeID, requiredTypeId)) {
        continue;
      }
      const nameKey = (model.Name ?? '').trim().toLowerCase();
      if (nameKey && !modelsByNameOrApi.has(nameKey)) {
        modelsByNameOrApi.set(nameKey, model);
      }
      const apiKey = (model.APIName ?? '').trim().toLowerCase();
      if (apiKey && !modelsByNameOrApi.has(apiKey)) {
        modelsByNameOrApi.set(apiKey, model);
      }
    }

    const usedModelIds = new Set<string>();
    const candidates: ModelVendorCandidate[] = [];

    const appendTier = (modelNames: readonly string[], basePriority: number): void => {
      let tierIdx = 0;
      for (const requestedName of modelNames) {
        const model = modelsByNameOrApi.get(requestedName.toLowerCase());
        if (!model) {
          continue;
        }
        const modelKey = NormalizeUUID(model.ID);
        if (usedModelIds.has(modelKey)) {
          continue;
        }
        usedModelIds.add(modelKey);
        const modelCandidates = this.createCandidatesForModel(
          model,
          basePriority - tierIdx,
          'prompt-model',
          preferredVendorId,
          undefined,
          vendorPreference
        );
        candidates.push(...modelCandidates);
        tierIdx += 1;
      }
    };

    appendTier(preferred.primaryModels, BaseModelRunner.CONFIG_PRIMARY_MODEL_PRIORITY_BASE);
    appendTier(preferred.fallbackModels, BaseModelRunner.CONFIG_FALLBACK_MODEL_PRIORITY_BASE);

    if (candidates.length === 0) {
      LogStatus(
        `Configured preferred models for configuration "${configurationId}" did not match any active ` +
        `"${this.RequiredModelType}" models for prompt "${prompt.Name}"; falling back to default bindings.`
      );
      return null;
    }

    return { candidates, usedModelIds };
  }

  /**
   * Builds a normalized O(1) rank lookup map from `VendorPreferenceOrder` entries (both names and UUIDs).
   */
  private buildVendorPreferenceRankMap(vendorPreference: ResolvedVendorPreferenceConfig | null): Map<string, number> {
    const rankMap = new Map<string, number>();
    if (!vendorPreference) {
      return rankMap;
    }
    for (let idx = 0; idx < vendorPreference.VendorPreferenceOrder.length; idx++) {
      const entry = vendorPreference.VendorPreferenceOrder[idx];
      const lowerName = entry.trim().toLowerCase();
      if (lowerName && !rankMap.has(lowerName)) {
        rankMap.set(lowerName, idx);
      }
      const normalizedUuid = NormalizeUUID(entry);
      if (normalizedUuid && !rankMap.has(normalizedUuid)) {
        rankMap.set(normalizedUuid, idx);
      }
    }
    return rankMap;
  }

  /**
   * Looks up a model-vendor row's rank index in `rankMap` by VendorID, `vendor.Vendor`, or `VendorsByID`.
   * Returns `-1` when the vendor is not present in `VendorPreferenceOrder`.
   */
  private lookupVendorPreferenceRank(vendor: MJAIModelVendorEntity, rankMap: Map<string, number>): number {
    if (rankMap.size === 0) {
      return -1;
    }
    let bestRank = -1;
    const consider = (candidateRank: number | undefined): void => {
      if (candidateRank !== undefined && (bestRank === -1 || candidateRank < bestRank)) {
        bestRank = candidateRank;
      }
    };
    if (vendor.VendorID) {
      consider(rankMap.get(NormalizeUUID(vendor.VendorID)));
      const lookupName = AIEngine.Instance.VendorsByID.get(NormalizeUUID(vendor.VendorID))?.Name;
      if (lookupName) {
        consider(rankMap.get(lookupName.trim().toLowerCase()));
      }
    }
    if (vendor.Vendor) {
      consider(rankMap.get(vendor.Vendor.trim().toLowerCase()));
    }
    return bestRank;
  }

  /**
   * Enforces the explicit opt-in safety gate for drivers with `RequiresExplicitVendorOptIn === true`.
   */
  private isVendorAllowedByOptInGate(
    driverClass: string,
    vendor: MJAIModelVendorEntity,
    rank: number,
    isExplicitPreferred: boolean,
    pinnedVendorIds?: ReadonlyArray<string>
  ): boolean {
    const caps = this.GetDriverCapabilities(driverClass);
    if (!caps.RequiresExplicitVendorOptIn) {
      return true;
    }
    if (rank >= 0 || isExplicitPreferred) {
      return true;
    }
    if (pinnedVendorIds && pinnedVendorIds.some(id => UUIDsEqual(vendor.VendorID, id))) {
      return true;
    }
    return this.IsCliHarnessEnvOptInEnabled();
  }

  /**
   * Opt-in gate check for vendorless model default drivers.
   */
  private isDriverAllowedWithoutVendor(driverClass: string): boolean {
    const caps = this.GetDriverCapabilities(driverClass);
    return !caps.RequiresExplicitVendorOptIn || this.IsCliHarnessEnvOptInEnabled();
  }

  /**
   * Computes a strictly descending sub-integer priority offset within `(0, 1)` for a vendor's ranked slot.
   */
  private computeVendorRankSubPriority(rankedIndex: number): number {
    return Math.max(
      BaseModelRunner.VENDOR_RANK_SUB_PRIORITY_STEP,
      1 - (rankedIndex + 1) * BaseModelRunner.VENDOR_RANK_SUB_PRIORITY_STEP
    );
  }

  /**
   * Filters active inference vendors by the explicit opt-in safety gate and `VendorPreferenceMode`,
   * then ranks them: explicit `preferredVendorId` first, then `VendorPreferenceOrder` rank ASC,
   * then remaining unranked vendors by `AIModelVendor.Priority` DESC.
   */
  private rankAndFilterModelVendors(
    model: MJAIModelEntityExtended,
    vendors: MJAIModelVendorEntity[],
    vendorPreference: ResolvedVendorPreferenceConfig | null,
    preferredVendorId?: string,
    pinnedVendorIds?: ReadonlyArray<string>
  ): Array<{ vendor: MJAIModelVendorEntity; rank: number; isExplicitPreferred: boolean }> {
    const rankMap = this.buildVendorPreferenceRankMap(vendorPreference);
    const strictMode = vendorPreference?.VendorPreferenceMode === 'Strict';

    const annotated = vendors
      .map(vendor => {
        const isExplicitPreferred = !!preferredVendorId && UUIDsEqual(vendor.VendorID, preferredVendorId);
        const rank = this.lookupVendorPreferenceRank(vendor, rankMap);
        return { vendor, rank, isExplicitPreferred };
      })
      .filter(entry => {
        const driverClass = entry.vendor.DriverClass || model.DriverClass;
        if (!this.isVendorAllowedByOptInGate(driverClass, entry.vendor, entry.rank, entry.isExplicitPreferred, pinnedVendorIds)) {
          return false;
        }
        if (strictMode && !entry.isExplicitPreferred && entry.rank < 0) {
          return false;
        }
        return true;
      });

    annotated.sort((a, b) => {
      if (a.isExplicitPreferred !== b.isExplicitPreferred) {
        return a.isExplicitPreferred ? -1 : 1;
      }
      if (vendorPreference) {
        const aRanked = a.rank >= 0;
        const bRanked = b.rank >= 0;
        if (aRanked !== bRanked) {
          return aRanked ? -1 : 1;
        }
        if (aRanked && bRanked && a.rank !== b.rank) {
          return a.rank - b.rank;
        }
      }
      return (b.vendor.Priority || 0) - (a.vendor.Priority || 0);
    });

    return annotated;
  }

  /**
   * Helper: Create candidates for a model with AIModelVendor priorities (or ranked AI Configuration
   * vendor preferences when active). `preferredVendorId` is the caller's runtime vendor override and
   * is boosted above its own model's other vendors. A prompt-model row's `VendorID` changes no
   * priority unless `OverridePinnedVendors` is enabled: normally that vendor's candidate is flagged
   * `isPromptModelVendor`, and selection runs it in place of the first credentialed candidate of its
   * model (see {@link PromptModelVendorIndex}), so the row picks the vendor but never which model
   * runs. When `OverridePinnedVendors` is true, `isPromptModelVendor` is cleared and the row's
   * effort level and configuration apply across all ranked vendor candidates for that model.
   */
  private createCandidatesForModel(
    model: MJAIModelEntityExtended,
    basePriority: number,
    source: ModelVendorCandidate['source'],
    preferredVendorId?: string,
    promptModel?: MJAIPromptModelEntity,
    vendorPreference: ResolvedVendorPreferenceConfig | null = null,
    rowsForModel?: ReadonlyArray<MJAIPromptModelEntity>
  ): ModelVendorCandidate[] {
    const modelCandidates: ModelVendorCandidate[] = [];
    const overridePinned = vendorPreference?.OverridePinnedVendors === true;
    const effectiveRows = rowsForModel && rowsForModel.length > 0
      ? rowsForModel
      : (promptModel ? [promptModel] : []);
    const rowFields = (vendorId?: string) => {
      if (overridePinned) {
        const matchedRow = this.resolvePromptModelForVendor(effectiveRows, vendorId);
        return {
          effortLevel: matchedRow?.EffortLevel ?? undefined,
          promptModelConfiguration: matchedRow?.PromptConfigurationObject,
          isPromptModelVendor: false
        };
      }
      const isRowVendor = !!promptModel?.VendorID && UUIDsEqual(vendorId, promptModel.VendorID);
      const applies = !!promptModel && (!promptModel.VendorID || isRowVendor);
      return {
        effortLevel: applies ? promptModel?.EffortLevel ?? undefined : undefined,
        promptModelConfiguration: applies ? promptModel?.PromptConfigurationObject : undefined,
        isPromptModelVendor: isRowVendor
      };
    };

    // Get all active inference providers for this model, then apply opt-in gate + vendor ranking
    const activeInferenceVendors = model.ModelVendors.filter(
      mv => mv.Status === 'Active' && this.IsInferenceProvider(mv)
    );
    const rankedVendors = this.rankAndFilterModelVendors(
      model,
      activeInferenceVendors,
      vendorPreference,
      preferredVendorId,
      this.extractPinnedVendorIds(effectiveRows)
    );

    rankedVendors.forEach((entry, idx) => {
      const vendor = entry.vendor;
      const priority = entry.isExplicitPreferred
        ? basePriority + 1000
        : vendorPreference
          ? basePriority + this.computeVendorRankSubPriority(idx)
          : basePriority + (vendor.Priority || 0);
      modelCandidates.push({
        model,
        vendorId: vendor.VendorID,
        vendorName: vendor.Vendor,
        driverClass: vendor.DriverClass || model.DriverClass,
        apiName: vendor.APIName || model.APIName,
        supportsEffortLevel: vendor.SupportsEffortLevel ?? model.SupportsEffortLevel ?? false,
        isPreferredVendor: entry.isExplicitPreferred,
        priority,
        source,
        ...rowFields(vendor.VendorID)
      });
    });

    // If no active inference vendors exist on the model, add model with its default driver (never bypassing Strict mode)
    if (modelCandidates.length === 0 && activeInferenceVendors.length === 0 && model.DriverClass &&
        vendorPreference?.VendorPreferenceMode !== 'Strict' &&
        this.isDriverAllowedWithoutVendor(model.DriverClass)) {
      modelCandidates.push({
        model,
        driverClass: model.DriverClass,
        apiName: model.APIName,
        supportsEffortLevel: model.SupportsEffortLevel ?? false,
        isPreferredVendor: false,
        priority: basePriority,
        source,
        ...rowFields(undefined)
      });
    }

    // Apply prompt model priority when vendorPreference is inactive (legacy blended approach).
    // When vendorPreference is active, models are already sorted by Priority DESC and assigned
    // disjoint integer basePriority bands so vendor sub-priorities never overlap across models.
    if (promptModel && !vendorPreference) {
      modelCandidates.forEach(c => c.priority += promptModel.Priority * 10);
    }

    return modelCandidates;
  }

  /**
   * Where a candidate list runs the prompt-model row's vendor in place of `candidates[index]`.
   *
   * Call it when `candidates[index]` is the first credentialed candidate a walk reaches. If that
   * candidate is neither the caller's runtime override nor a row vendor, and a later candidate of the
   * same model is its prompt-model row's vendor with credentials, returns that candidate's index;
   * otherwise -1. The caller moves it into `index`. So the ranked order still decides which model
   * runs, credentials included, and the row only decides which of that model's vendors serves it.
   */
  protected PromptModelVendorIndex(
    candidates: ModelVendorCandidate[],
    index: number,
    hasCredentials: (candidate: ModelVendorCandidate) => boolean
  ): number {
    const current = candidates[index];
    if (!current || current.isPreferredVendor || current.isPromptModelVendor) {
      return -1;
    }
    for (let j = index + 1; j < candidates.length; j++) {
      const candidate = candidates[j];
      if (candidate.isPromptModelVendor && UUIDsEqual(candidate.model.ID, current.model.ID) && hasCredentials(candidate)) {
        return j;
      }
    }
    return -1;
  }

  /** The key credential probes are cached under: driver, model and vendor. */
  protected CandidateKey(candidate: ModelVendorCandidate): string {
    return `${candidate.driverClass}:${candidate.model.ID}:${candidate.vendorId || 'default'}`;
  }

  /**
   * Picks the candidate a run uses: the first with credentials, or that model's prompt-model-row vendor
   * when it has credentials too (see {@link PromptModelVendorIndex}). Every runner selects here, so the
   * vendor is the same whether or not failover runs. Probing stops at the pick unless `probeAll` asks
   * for every candidate (a selection report). Returns the probes made, keyed by {@link CandidateKey},
   * for failover to reuse.
   *
   * Failover walks the same rule, so a model with two prompt-model rows naming two vendors has two
   * row-vendor candidates and the whole call budget can land on that one model: better for a vendor
   * outage, worse for a model-level failure (retired APIName, refusal, bad ModelConfiguration). Calls
   * that span several driver classes also skip the last-resort cross-provider attempt.
   */
  protected SelectCandidate(
    candidates: ModelVendorCandidate[],
    hasCredentials: (candidate: ModelVendorCandidate) => boolean,
    probeAll = false
  ): { Candidate: ModelVendorCandidate | null; CredentialAvailability: Map<string, boolean> } {
    const availability = new Map<string, boolean>();
    const probe = (candidate: ModelVendorCandidate): boolean => {
      const key = this.CandidateKey(candidate);
      let available = availability.get(key);
      if (available === undefined) {
        available = hasCredentials(candidate);
        availability.set(key, available);
      }
      return available;
    };
    const first = candidates.findIndex(probe);
    const rowVendor = first < 0 ? -1 : this.PromptModelVendorIndex(candidates, first, probe);
    if (probeAll) {
      candidates.forEach(probe);
    }
    return {
      Candidate: first < 0 ? null : candidates[rowVendor >= 0 ? rowVendor : first],
      CredentialAvailability: availability
    };
  }

  /**
   * Privacy-aware twin of {@link SelectCandidate} for all sibling `BaseModelRunner` subclasses
   * (Embeddings, Image, Decision, Reranker, STT, TTS, Video). Applies Check #1 privacy filtering
   * when an effective privacy requirement is active, throwing {@link AIPrivacyViolationError}
   * immediately when all credentialed candidates fail privacy.
   */
  protected SelectCandidateWithPrivacy(
    candidates: ModelVendorCandidate[],
    prompt: MJAIPromptEntityExtended,
    params: AIPromptParams,
    hasCredentials: (candidate: ModelVendorCandidate) => boolean,
    probeAll = false
  ): { Candidate: ModelVendorCandidate | null; CredentialAvailability: Map<string, boolean> } {
    const effectiveReq = this.ResolveEffectivePrivacyRequirementForRun(prompt, params);
    if (!effectiveReq) {
      return this.SelectCandidate(candidates, hasCredentials, probeAll);
    }
    const hasAddOns = this.DetectVendorAddOnFeatures(params);
    const rawCredentialAvailability = new Map<string, boolean>();
    const rejected: CandidatePrivacyEvaluation[] = [];

    const { Candidate } = this.SelectCandidate(
      candidates,
      (c) => {
        const key = this.CandidateKey(c);
        const hasCred = hasCredentials(c);
        rawCredentialAvailability.set(key, hasCred);
        if (!hasCred) return false;
        const evalResult = this.EvaluateCandidatePrivacy(c, prompt.ID, params, effectiveReq, undefined, hasAddOns);
        if (!evalResult.Allowed) {
          rejected.push(evalResult);
          return false;
        }
        return true;
      },
      probeAll
    );

    if (!Candidate && rejected.length > 0) {
      throw new AIPrivacyViolationError(effectiveReq, rejected, `model selection for "${prompt.Name}"`);
    }

    return { Candidate, CredentialAvailability: rawCredentialAvailability };
  }

  /**
   * Combined credential resolution + Check #2 pre-call privacy verification helper for sibling
   * `BaseModelRunner` subclasses. Resolves the real `CredentialID` (or records keyless when the
   * driver needs no API key), verifies privacy, stamps `AIPromptRun` audit columns, and returns
   * the API key plus authorized requirement IDs for `RunWithAuthorizedPrivacyDriver`.
   */
  protected async ResolveAndVerifyDriverCredential(
    candidate: ModelVendorCandidate,
    prompt: MJAIPromptEntityExtended,
    params: AIPromptParams,
    requiresCredentials = true
  ): Promise<{ apiKey: string; requirementIds?: ReadonlyArray<string> }> {
    const resolved: ResolvedAICredential = requiresCredentials
      ? await this.ResolveCredentialForExecutionDetailed(
          candidate.driverClass,
          prompt.ID,
          candidate.model.ID,
          candidate.vendorId,
          params
        )
      : { Value: '', CredentialID: null, Source: 'Keyless' };

    const { requirement } = this.VerifyPreCallPrivacyAndStampRun(
      params,
      prompt,
      candidate.model,
      candidate.vendorId,
      candidate.driverClass,
      resolved
    );
    return {
      apiKey: resolved.Value ?? '',
      requirementIds: requirement?.SourceRequirements.map((r) => r.ID),
    };
  }

  /**
   * Awaits all in-flight `MJAIPromptRunEntityExtended` INSERT and UPDATE operations queued on this
   * runner's internal {@link BaseEntitySaveQueue} (`_promptRunQueue`).
   *
   * Normal intra-step prompt execution is non-blocking (fire-and-forget); callers that own the outer
   * lifecycle (such as `BaseAgent` at run completion, failure, cancellation, or compaction) call
   * `FlushPendingSaves()` to guarantee every `AIPromptRun` row is durably settled before returning.
   */
  public async FlushPendingSaves(): Promise<void> {
    await this._promptRunQueue.Flush();
  }

  /**
   * Awaits all in-flight prompt-run saves queued by this runner instance. The normal execution path
   * does NOT call this — prompt-run persistence is intentionally fire-and-forget. Exposed for tests
   * and for callers that need the AIPromptRun rows durably written before proceeding.
   */
  public async WaitForPendingPromptRunSaves(): Promise<void> {
    await this.FlushPendingSaves();
  }

  /** Number of prompt runs currently held for parent/child INSERT chaining. Exposed for diagnostics and tests. */
  public get TrackedPromptRunCount(): number {
    return this._trackedPromptRunsById.size;
  }

  /**
   * Creates the `MJ: AI Prompt Runs` record for one model call, fills the fields every runner shares,
   * lets the subclass add its own request fields, then queues the INSERT (fire-and-forget).
   *
   * For prompt-based runners: the record is always tied to an `AIPrompt` and its `AIPromptParams`.
   *
   * @param applyRequestFields Sets the runner's own request columns. It runs once, after the shared
   *   fields are set and before the INSERT is queued, so everything it sets is on the inserted row.
   *   **It must be synchronous.** An `async` callback type-checks against this signature, but any
   *   field it sets after its first `await` races the INSERT and can miss the row.
   */
  protected async CreateRunRecord(
    prompt: MJAIPromptEntityExtended,
    model: MJAIModelEntityExtended,
    params: AIPromptParams,
    startTime: Date,
    vendorId?: string,
    modelSelectionInfo?: AIModelSelectionInfo,
    applyRequestFields?: (promptRun: MJAIPromptRunEntityExtended) => void
  ): Promise<MJAIPromptRunEntityExtended> {
    const provider: IMetadataProvider = this.resolveEffectiveProvider(params) ?? Metadata.Provider;
    // Written as the system user so the INSERT can read its row back under RLS (MJ#7634);
    // UserID below still records who ran the prompt.
    const promptRun = await GetPromptRunLogEntityObject(provider, params.contextUser);
    try {
      promptRun.NewRecord();
      this._paramsToPromptRun.set(params, promptRun);
      const initialPrivacyAudit = this._lastRunPrivacyAudit.get(params);
      if (initialPrivacyAudit) {
        this.applyPrivacyAuditFieldsToRun(promptRun, initialPrivacyAudit);
      }

      promptRun.PromptID = prompt.ID;
      promptRun.ModelID = model.ID;
      // Attribute the run to the agent that caused it, when there is one. PromptID alone cannot do
      // this: agents share agent-type-level prompts, so a parent and its sub-agent produce runs of
      // the SAME prompt. See AIPromptParams.agentId for why this was previously always null.
      if (params.agentId) {
        promptRun.AgentID = params.agentId;
      }
      // The user is recorded on the run itself: for a direct (non-agent) run it is the only record
      // of who caused it. The agent run a prompt run belongs to is NOT stored here — the agent layer
      // owns that link (AIAgentRunStep.TargetLogID).
      promptRun.UserID = ResolvePromptRunUserID({ UserID: params.UserID, ContextUser: params.contextUser });
      if (params.ExecutionOrder !== undefined) {
        promptRun.ExecutionOrder = params.ExecutionOrder;
      }
      if (params.RunType) {
        promptRun.RunType = params.RunType;
      }

      // Set initial status and tracking fields
      promptRun.Status = 'Running';
      promptRun.Cancelled = false;
      promptRun.CacheHit = false;
      promptRun.WasSelectedResult = false;
      
      // Set model selection tracking fields
      if (modelSelectionInfo) {
        // Convert the rich entity objects to simple IDs/names for database storage
        const dbSelectionInfo = {
          configurationId: modelSelectionInfo.aiConfiguration?.ID,
          configurationName: modelSelectionInfo.aiConfiguration?.Name,
          modelsConsidered: modelSelectionInfo.modelsConsidered.map(mc => ({
            modelId: mc.model.ID,
            modelName: mc.model.Name,
            vendorId: mc.vendor?.ID,
            vendorName: mc.vendor?.Name || 'default',
            driverClass: mc.driverClass,
            priority: mc.priority,
            available: mc.available,
            unavailableReason: mc.unavailableReason
          })),
          modelSelected: modelSelectionInfo.modelSelected?.ID,
          vendorSelected: modelSelectionInfo.vendorSelected?.ID,
          selectionReason: modelSelectionInfo.selectionReason,
          fallbackUsed: modelSelectionInfo.fallbackUsed,
          selectionStrategy: modelSelectionInfo.selectionStrategy
        };
        
        promptRun.ModelSelection = JSON.stringify(dbSelectionInfo);
        promptRun.SelectionStrategy = modelSelectionInfo.selectionStrategy || 'Default';
        
        // Set ModelPowerRank if available
        if (model.PowerRank != null) {
          promptRun.ModelPowerRank = model.PowerRank;
        }
      }
      
      // Set original model tracking for failover
      promptRun.OriginalModelID = model.ID;
      promptRun.OriginalRequestStartTime = startTime;

      // Initialize failover tracking fields
      promptRun.FailoverAttempts = 0;
      promptRun.FailoverErrors = null;
      promptRun.FailoverDurations = null;
      promptRun.TotalFailoverDuration = 0;
      
      // Check if model has pre-selected vendor info from selectModel
      const modelWithVendor = model as MJAIModelEntityExtended & { 
        _selectedVendorId?: string;
      };
      
      if (modelSelectionInfo) {
        promptRun.VendorID = modelSelectionInfo.vendorSelected?.ID || vendorId || modelWithVendor._selectedVendorId;
      } 
      else if (vendorId) {
        // Explicit vendor ID provided
        promptRun.VendorID = vendorId;
      } else if (modelWithVendor._selectedVendorId) {
        // Use vendor selected during model selection (with API key verification)
        promptRun.VendorID = modelWithVendor._selectedVendorId;
      } else {
        // Fallback: grab the highest priority AI Model Vendor record for this model (inference providers only)
        const modelVendors = model.ModelVendors
          .filter((mv) => mv.Status === 'Active' && this.IsInferenceProvider(mv))
          .sort((a, b) => b.Priority - a.Priority);
        
        if (modelVendors.length > 0) {
          promptRun.VendorID = modelVendors[0].VendorID;
        }
      }
      promptRun.ConfigurationID = params.configurationId;
      promptRun.RunAt = startTime;

      // Set ParentID for hierarchical prompt execution tracking
      if (params.parentPromptRunId) {
        promptRun.ParentID = params.parentPromptRunId;
      }

      // Set RerunFromPromptRunID if this is a rerun
      if (params.rerunFromPromptRunID) {
        promptRun.RerunFromPromptRunID = params.rerunFromPromptRunID;
      }

      applyRequestFields?.(promptRun);

      const trackedKey = promptRun.ID ? NormalizeUUID(promptRun.ID) : null;
      if (trackedKey) {
        this._trackedPromptRunsById.set(trackedKey, promptRun);
      }

      // Persist the initial 'Running' record fire-and-forget. The ID was already assigned by
      // NewRecord() above, so callers (and the onPromptRunCreated callback) have it immediately —
      // we don't block the model call on the INSERT. The finalize UPDATE chains after this INSERT
      // via the instance-keyed save queue, so ordering is guaranteed.
      // When `parentPromptRunId` references a parent run on this runner whose INSERT has not yet
      // completed (`!parentRun.IsSaved`), chain via `InsertAfter(promptRun, parentRun)` so the
      // parent INSERT always lands before the child INSERT (`FK_AIPromptRun_ParentID`).
      const parentRun = params.parentPromptRunId
        ? this._trackedPromptRunsById.get(NormalizeUUID(params.parentPromptRunId))
        : undefined;
      if (parentRun && !parentRun.IsSaved) {
        this._promptRunQueue.InsertAfter(promptRun, parentRun);
      } else {
        this._promptRunQueue.Insert(promptRun);
      }
      if (trackedKey) {
        // Deterministically remove the run from the parent-chaining map as soon as its INSERT settles
        // (succeeded or failed), so long-lived runners never accumulate entries and concurrent in-flight
        // parent runs are never evicted under an arbitrary count cap.
        void this._promptRunQueue.Settled(promptRun).finally(() => {
          if (this._trackedPromptRunsById.get(trackedKey) === promptRun) {
            this._trackedPromptRunsById.delete(trackedKey);
          }
        });
      }

      // Invoke callback if provided. The ID is available without awaiting the save (client-generated
      // by NewRecord()), so agent-run/step linking that depends on it works immediately.
      if (params.onPromptRunCreated) {
        try {
          await params.onPromptRunCreated(promptRun.ID);
        } catch (callbackError) {
          LogStatus(`Error in onPromptRunCreated callback: ${callbackError.message}`);
          // Don't fail the execution if callback fails
        }
      }
      
      return promptRun;
    } catch (error) {
      const msg = `Error creating prompt run record: ${error.message} - ${promptRun?.LatestResult?.CompleteMessage} - ${promptRun?.LatestResult?.Errors[0]?.Message}`;
      this.logError(msg, {
        category: 'PromptRunSave',
        metadata: {
          promptRunId: promptRun.ID,
          saveError: promptRun.LatestResult?.CompleteMessage
        },
        maxErrorLength: params.maxErrorLength
      });
      throw new Error(msg);
    }
  }

  /**
   * Updates prompt run with successful failover tracking data
   */
  protected updatePromptRunWithFailoverSuccess(
    promptRun: MJAIPromptRunEntityExtended,
    failoverAttempts: FailoverAttempt[],
    currentModel: MJAIModelEntityExtended,
    currentVendorId: string | null,
    currentSource?: ModelVendorCandidate['source']
  ): void {
    if (currentSource === 'power-match-fallback') {
      this.logStatus(
        `   ⚠️ Failover succeeded using unlisted power-match fallback model "${currentModel.Name}" (ID: ${currentModel.ID}${currentVendorId ? `, vendor: ${currentVendorId}` : ''})`,
        false
      );
    }
    this.recordFailoverFields(promptRun, run => {
      this.applyFailoverAttempts(run, failoverAttempts);
      // Update ModelID if we ended up using a different model
      if (!UUIDsEqual(currentModel.ID, run.OriginalModelID)) {
        run.ModelID = currentModel.ID;
      }
      if (currentVendorId && !UUIDsEqual(currentVendorId, run.VendorID)) {
        run.VendorID = currentVendorId;
      }
      if (currentSource === 'power-match-fallback') {
        this.markUnlistedFallbackInModelSelection(run, currentModel, currentVendorId);
      }
    });
  }

  /**
   * Records in `ModelSelection` that failover routed the run to an unlisted `power-match-fallback` model/vendor.
   */
  private markUnlistedFallbackInModelSelection(
    promptRun: MJAIPromptRunEntityExtended,
    currentModel: MJAIModelEntityExtended,
    currentVendorId: string | null
  ): void {
    let parsed: SerializedModelSelection = {};
    if (typeof promptRun.ModelSelection === 'string' && promptRun.ModelSelection.trim().length > 0) {
      try {
        const value: SerializedModelSelection = JSON.parse(promptRun.ModelSelection);
        if (value && typeof value === 'object') {
          parsed = value;
        }
      } catch {
        parsed = {};
      }
    }
    parsed.fallbackUsed = true;
    parsed.unlistedFallbackUsed = true;
    parsed.failoverSource = 'power-match-fallback';
    parsed.failoverModelSelected = currentModel.ID;
    if (currentVendorId) {
      parsed.failoverVendorSelected = currentVendorId;
    }
    promptRun.ModelSelection = JSON.stringify(parsed);
  }

  /**
   * Updates prompt run with failover failure tracking data
   */
  private updatePromptRunWithFailoverFailure(
    promptRun: MJAIPromptRunEntityExtended,
    failoverAttempts: FailoverAttempt[]
  ): void {
    this.recordFailoverFields(promptRun, run => this.applyFailoverAttempts(run, failoverAttempts));
  }

  /**
   * Hook overridden by subclasses (e.g., {@link AIPromptRunner}) when a prompt run's log fields
   * must be redacted for D41 blind calibration samples (Finding 876).
   */
  protected isPromptRunRedacted(_promptRun: MJAIPromptRunEntityExtended): boolean {
    return false;
  }

  /** Replacement marker written to redacted run-log error fields when {@link isPromptRunRedacted} is true. */
  protected get redactedRunLogMarker(): string {
    return '[redacted: blind calibration sample]';
  }

  /** Writes the failover attempts onto a prompt run: their count, errors and durations. */
  private applyFailoverAttempts(promptRun: MJAIPromptRunEntityExtended, failoverAttempts: FailoverAttempt[]): void {
    const redacted = this.isPromptRunRedacted(promptRun);
    promptRun.FailoverAttempts = failoverAttempts.length;
    promptRun.FailoverErrors = JSON.stringify(failoverAttempts.map(a => ({
      model: a.modelId,
      vendor: a.vendorId,
      error: redacted ? this.redactedRunLogMarker : a.error.message,
      errorType: a.errorType,
      ...(a.source === 'power-match-fallback' ? { source: a.source, unlistedModel: true } : {})
    })));
    promptRun.FailoverDurations = JSON.stringify(failoverAttempts.map(a => a.duration));
    promptRun.TotalFailoverDuration = failoverAttempts.reduce((sum, a) => sum + a.duration, 0);
  }

  /**
   * Sets a prompt run's failover fields now, and again in {@link FinalizeRunRecord}'s queued update.
   * The run's 'Running' INSERT is queued without being awaited, and when it lands the entity reloads
   * from what was inserted — undoing any field set while it was in flight. Writing the fields inside
   * the finalize task, which runs after that reload, is what makes them persist.
   */
  private recordFailoverFields(promptRun: MJAIPromptRunEntityExtended, apply: (run: MJAIPromptRunEntityExtended) => void): void {
    apply(promptRun);
    this._pendingFailoverFields.set(promptRun, apply);
  }

  /**
   * Runs one model call across the failover candidates, in priority order: skips candidates with no
   * credentials, lets processFailoverError decide retry / next candidate / stop, and records failover
   * success or failure on the prompt run. The model call itself and the final error result are
   * supplied by the subclass, so the loop works for any result type that extends BaseResult.
   *
   * For prompt-based runners: it takes the `AIPrompt` and `AIPromptParams` the call is for, and
   * candidates that carry prompt-model fields (effort level, the `AIPromptModel` configuration).
   *
   * @param executeOnCandidate Makes the call on one candidate. It must use the candidate's own model,
   *   vendor, driver and prompt-model fields, not those of the first candidate.
   * @param createErrorResult Builds the result returned when every candidate has failed.
   */
  protected async ExecuteWithFailover<TResult extends BaseResult>(
    prompt: MJAIPromptEntityExtended,
    params: AIPromptParams,
    allCandidates: ModelVendorCandidate[],
    failoverConfig: FailoverConfiguration,
    executeOnCandidate: (candidate: ModelVendorCandidate) => Promise<TResult>,
    createErrorResult: (lastError: Error | null, failoverAttempts: FailoverAttempt[]) => TResult,
    promptRun?: MJAIPromptRunEntityExtended,
    credentialAvailability?: Map<string, boolean>
  ): Promise<TResult> {
    // Track failover attempts
    const failoverAttempts: FailoverAttempt[] = [];
    let lastError: Error | null = null;
    const effectivePrivacyReq = this.ResolveEffectivePrivacyRequirementForRun(prompt, params);
    const hasVendorAddOnFeatures = this.DetectVendorAddOnFeatures(params);
    const rejectedPrivacyCandidates: CandidatePrivacyEvaluation[] = [];

    // Cache credential availability per driver:model:vendor for the duration of this failover
    // scan so we don't repeat env-var / binding lookups while walking the candidate list.
    //
    // PERF: seed it with the probes model SELECTION already performed (same key format). Selection
    // walks the priority list until it finds the first credentialed candidate, so this map holds
    // the prefix it rejected (known false) PLUS the selected candidate (known true) — which is
    // exactly the segment failover re-walks on the happy path. Reusing those results means the
    // common case (and any caller looping failover) does ZERO redundant HasCredentialsAvailable
    // calls. The not-evaluated tail is intentionally absent, so failover still lazily probes it
    // only if a real failure forces it to walk down there.
    const failoverCredentialCache = credentialAvailability
      ? new Map<string, boolean>(credentialAvailability)
      : new Map<string, boolean>();
    const candidateHasCredentials = (c: ModelVendorCandidate): boolean => {
      const key = this.CandidateKey(c);
      let has = failoverCredentialCache.get(key);
      if (has === undefined) {
        has = this.HasCredentialsAvailable(c.driverClass, prompt.ID, c.model.ID, c.vendorId, params);
        failoverCredentialCache.set(key, has);
      }
      return has;
    };
    let skippedForCredentials = 0;
    // Calls actually issued to a provider during this walk. NOT the loop index: candidates skipped
    // for missing credentials below never reach a provider and must not consume the budget, and a
    // rate-limit retry re-runs the same index and must consume one.
    let attemptedCalls = 0;
    // `FailoverMaxAttempts` (defaulted to 3 by getFailoverConfiguration) bounds how many provider
    // calls one prompt execution may make. Honouring it here is what makes the column live: the
    // walk below is over the FULL priority-ordered candidate list — every active model of the
    // prompt's type crossed with every active inference vendor, which is 317 entries on a stock
    // tenant — and until now nothing consulted the configured cap, so a provider returning 5xx (or
    // stalling, where there is no per-call deadline either) was retried against candidate after
    // candidate. maxAttempts is the TOTAL number of calls including the first, not the number of
    // retries after it.
    // A non-positive value would stop the walk before the FIRST call and fail every prompt on the
    // tenant, so it is treated as "not configured" rather than "no calls allowed". `|| 3` in
    // getFailoverConfiguration already turns 0/null into 3; this covers a negative row.
    const maxAttemptedCalls = failoverConfig.maxAttempts > 0 ? failoverConfig.maxAttempts : 3;

    // Driver classes a provider call was actually ISSUED against. See the LAST RESORT note at
    // the budget check — this set is also what bounds that escape to a single call.
    const attemptedDriverClasses = new Set<string>();
    /** The budget line is logged once, not once per candidate skipped during the scan below. */
    let budgetReported = false;

    // Iterate through all candidates in priority order with instant failover
    for (let i = 0; i < allCandidates.length; i++) {
      const candidate = allCandidates[i];
      const attemptStartTime = Date.now();

      // A caller that has cancelled wants no further model calls — not this candidate, not the next.
      if (params.cancellationToken?.aborted) {
        return this.stopFailoverForCancellation(prompt, this.BuildCancellationError(), failoverAttempts, createErrorResult, promptRun);
      }

      // Skip candidates with no credentials configured. `allCandidates` is intentionally the
      // FULL priority-ordered list (see the DECISION note in selectModelWithAPIKeyTracked),
      // so it can include vendors that have no API key in this environment. Firing a live
      // request at one of those produces a misleading "401 invalid API key" — and because an
      // Authentication error is treated as fatal, it would halt failover before any
      // credentialed candidate is ever reached. Skipping here makes failover land on the
      // first candidate that can actually authenticate (mirroring model selection's own
      // highest-priority-with-credentials rule).
      if (!candidateHasCredentials(candidate)) {
        skippedForCredentials++;
        continue;
      }

      // Check #2 (failover / pre-call privacy gate): verify EVERY candidate before calling it so
      // failover can NEVER silently downgrade to a non-compliant model or vendor!
      if (effectivePrivacyReq) {
        const privacyEval = this.EvaluateCandidatePrivacy(
          candidate,
          prompt.ID,
          params,
          effectivePrivacyReq,
          undefined,
          hasVendorAddOnFeatures
        );
        if (!privacyEval.Allowed) {
          rejectedPrivacyCandidates.push(privacyEval);
          continue;
        }
      }

      // The model is decided; its prompt-model row's vendor serves it when that vendor has credentials.
      // Move it into this slot (on a copy) and re-run the index, so the displaced candidate follows it.
      const rowVendorIndex = this.PromptModelVendorIndex(allCandidates, i, candidateHasCredentials);
      if (rowVendorIndex > i) {
        allCandidates = [...allCandidates];
        allCandidates.splice(i, 0, ...allCandidates.splice(rowVendorIndex, 1));
        i--;
        continue;
      }

      // Budget check AFTER the credential skip and BEFORE the call, so a keyless tail costs
      // nothing and the cap counts only calls a provider actually saw. Stopping here leaves
      // `lastError` holding the most recent real failure, which is what the caller needs to see —
      // reporting "budget exhausted" instead would hide why the candidates failed.
      if (attemptedCalls >= maxAttemptedCalls) {
        if (!budgetReported) {
          budgetReported = true;
          LogStatusEx({
            message:
              `⛔ Failover budget reached for prompt "${prompt.Name}": ${attemptedCalls} of a ` +
              `configured ${maxAttemptedCalls} attempt(s) used across ${allCandidates.length} ` +
              `candidate(s). No further candidate is called from here, except the single ` +
              `last-resort attempt on a different provider described below. Raise the prompt's ` +
              `FailoverMaxAttempts to allow a deeper walk.`,
            category: 'AI',
            additionalArgs: [{
              promptId: prompt.ID,
              attemptedCalls,
              maxAttemptedCalls,
              candidateCount: allCandidates.length,
              skippedForCredentials,
              driverClassesAttempted: [...attemptedDriverClasses]
            }]
          });
        }

        // LAST RESORT — one call beyond the budget, and only to a DIFFERENT driver class.
        //
        // The budget bounds how much a prompt may SPEND. It does not say the spend must all go to
        // one provider, and by default it does: three attempts down a priority-ordered list are
        // usually three vendors of the SAME driver class, so one provider having a bad minute
        // consumes the whole budget and the prompt fails without anyone else being asked.
        //
        // That is the common case rather than an edge one. A tenant on platform credits has a
        // single metered provider in front of everything, so its candidate list really does read
        // "101 candidates over 1 driver class" — and all three attempts are the same upstream
        // having the same bad minute.
        //
        // So when every call so far went to ONE driver class, keep walking without spending —
        // same-class candidates are skipped, not called — until the first credentialed candidate
        // on a different class, and allow exactly that one.
        //
        // ONE is bounded by the set itself, with no separate flag: the extra call adds its own
        // class, so `size === 1` is false at every later candidate and the walk stops there. The
        // ceiling is maxAttempts + 1 and never more, and the scan issues no requests of its own.
        // `lastError` semantics are untouched: the extra call either succeeds like any other
        // candidate or records its failure like any other.
        const soleDriverClass =
          attemptedDriverClasses.size === 1 ? [...attemptedDriverClasses][0] : null;
        if (soleDriverClass === null) {
          break;
        }
        if (candidate.driverClass === soleDriverClass) {
          continue;
        }

        LogStatusEx({
          message:
            `↪️ Failover budget for prompt "${prompt.Name}" was spent entirely on ` +
            `${soleDriverClass}. Trying ONE more candidate on a different provider ` +
            `(${candidate.driverClass}) before giving up.`,
          category: 'AI',
          additionalArgs: [{
            promptId: prompt.ID,
            exhaustedDriverClass: soleDriverClass,
            lastResortDriverClass: candidate.driverClass,
            attemptedCalls,
            maxAttemptedCalls
          }]
        });
      }
      const hadDriverClassBeforeAttempt = attemptedDriverClasses.has(candidate.driverClass);
      attemptedCalls++;
      attemptedDriverClasses.add(candidate.driverClass);

      try {
        this.logCandidateAttempt(prompt, candidate, i, allCandidates.length, failoverAttempts.length, skippedForCredentials);

        // Execute the model with this candidate inside an active L0 privacy scope when required
        const result = effectivePrivacyReq
          ? await RunWithAIPrivacyScope(
              {
                RequirementIDs: effectivePrivacyReq.SourceRequirements.map((r) => r.ID),
                ConfigurationId: params.configurationId,
                DisplayName: effectivePrivacyReq.DisplayName,
              },
              () => executeOnCandidate(candidate)
            )
          : await executeOnCandidate(candidate);

        // A failure caused by the caller cancelling is the caller's decision, not the model's, so it
        // is neither failed over nor reported as a model failure. A result that already says it is
        // not eligible for failover (a driver's or a runner's own cancelled result) is returned as it
        // is; one that would fail over is replaced by a cancellation.
        if (!result.success && (params.cancellationToken?.aborted || this.IsCallerCancellation(result.errorInfo))) {
          if (result.errorInfo?.canFailover !== true) {
            this.logFailoverCancellation(prompt, failoverAttempts, promptRun);
            return result;
          }
          return this.stopFailoverForCancellation(prompt, this.BuildCancellationError(), failoverAttempts, createErrorResult, promptRun);
        }

        // CRITICAL FIX: Check if result failed but is retriable (network errors, rate limits, etc.)
        // Provider drivers (GeminiLLM, OpenAILLM, etc.) catch errors internally and return ChatResult{success: false}
        // instead of throwing, so we must check result.success here.
        if (!result.success && result.errorInfo?.canFailover) {
          lastError = this.failedResultError(result);

          // Local CLI preflight unavailability (missing binary / unauthenticated) made no remote LLM
          // call, so refund the remote call budget while still recording the attempt and filtering out the vendor.
          if (this.isLocalCliPreflightUnavailability(result.errorInfo)) {
            attemptedCalls = Math.max(0, attemptedCalls - 1);
            if (!hadDriverClassBeforeAttempt) {
              attemptedDriverClasses.delete(candidate.driverClass);
            }
          }

          // Use shared failover error handling logic
          const decision = await this.processFailoverError(
            lastError,
            result.errorInfo,
            candidate,
            attemptStartTime,
            i,
            allCandidates,
            failoverAttempts,
            prompt,
            failoverConfig
          );

          // Update candidates list (may have been filtered)
          allCandidates = decision.updatedCandidates;

          if (decision.shouldRetry) {
            i--; // Retry same model/vendor
            continue;
          }

          if (decision.shouldContinue) {
            i = decision.nextIndex - 1; // The loop's i++ lands on the next surviving candidate
            continue;
          }

          // Otherwise break (fatal error or last candidate)
          break;
        }

        // A failure that is not eligible for failover (structural error, or none diagnosed) is
        // returned as-is — but never silently: callers often see only an empty result. It is still
        // an attempt on this candidate, so it is counted like a thrown or eligible failure.
        if (!result.success) {
          this.logError(
            `Model call failed and is not eligible for failover (${result.errorInfo?.errorType ?? 'undiagnosed'}): ${result.errorMessage ?? 'no error message'}`,
            { prompt, model: candidate.model, metadata: { vendorId: candidate.vendorId, driverClass: candidate.driverClass } }
          );
          this.recordFailoverAttempt(
            this.failedResultError(result),
            result.errorInfo?.errorType ?? 'Unknown',
            candidate,
            attemptStartTime,
            i,
            failoverAttempts
          );
        }

        // Record the attempts on the prompt run. Only a successful result moves the run's
        // ModelID / VendorID to this candidate: a failed one did not answer the prompt.
        if (failoverAttempts.length > 0 && promptRun) {
          if (result.success) {
            this.updatePromptRunWithFailoverSuccess(promptRun, failoverAttempts, candidate.model, candidate.vendorId || null, candidate.source);
          } else {
            this.updatePromptRunWithFailoverFailure(promptRun, failoverAttempts);
          }
        }

        return result;

      } catch (error) {
        // Privacy refusal during Check #2 (e.g. real resolved CredentialID linked to stricter/worse terms):
        // record the rejected candidate and keep walking remaining candidates so a later compliant
        // failover candidate can still succeed, or fail closed with the complete rejection report.
        if (error instanceof AIPrivacyViolationError) {
          rejectedPrivacyCandidates.push(...error.RejectedCandidates);
          continue;
        }

        lastError = this.asModelError(error as Error | ChatResult);

        // Analyze error to get error info
        const errorInfo = ErrorAnalyzer.analyzeError(lastError);

        if (params.cancellationToken?.aborted || this.IsCallerCancellation(errorInfo)) {
          const cancellation = this.IsCallerCancellation(errorInfo) ? lastError : this.BuildCancellationError();
          return this.stopFailoverForCancellation(prompt, cancellation, failoverAttempts, createErrorResult, promptRun);
        }

        // Local CLI preflight unavailability made no remote LLM call, so refund the remote call budget.
        if (this.isLocalCliPreflightUnavailability(errorInfo)) {
          attemptedCalls = Math.max(0, attemptedCalls - 1);
          if (!hadDriverClassBeforeAttempt) {
            attemptedDriverClasses.delete(candidate.driverClass);
          }
        }

        // Use shared failover error handling logic
        const decision = await this.processFailoverError(
          lastError,
          errorInfo,
          candidate,
          attemptStartTime,
          i,
          allCandidates,
          failoverAttempts,
          prompt,
          failoverConfig
        );

        // Update candidates list (may have been filtered)
        allCandidates = decision.updatedCandidates;

        if (decision.shouldRetry) {
          i--; // Retry same model/vendor
          continue;
        }

        if (decision.shouldContinue) {
          i = decision.nextIndex - 1; // The loop's i++ lands on the next surviving candidate
          continue;
        }

        // Otherwise break (fatal error or last candidate)
        break;
      }
    }

    // All candidates failed or were refused by privacy policy
    if (promptRun && failoverAttempts.length > 0) {
      this.updatePromptRunWithFailoverFailure(promptRun, failoverAttempts);
    }

    if (effectivePrivacyReq && rejectedPrivacyCandidates.length > 0) {
      const privacyErr = new AIPrivacyViolationError(
        effectivePrivacyReq,
        rejectedPrivacyCandidates,
        failoverAttempts.length > 0
          ? 'failover candidates did not satisfy privacy requirement (no silent downgrade)'
          : 'no candidate satisfied privacy requirement'
      );
      if (promptRun) {
        promptRun.Success = false;
        promptRun.Status = 'Failed';
        promptRun.ErrorMessage = privacyErr.message;
      }
      throw privacyErr;
    }

    // If every candidate was skipped for missing credentials we never attempted a call and
    // have no underlying error to report — surface an actionable message instead of null.
    if (!lastError && failoverAttempts.length === 0 && skippedForCredentials > 0) {
      lastError = new Error(
        `No API credentials configured for any of the ${skippedForCredentials} candidate model-vendor combination(s) for prompt "${prompt.Name}".`
      );
    }

    return createErrorResult(lastError, failoverAttempts);
  }

  /**
   * Whether a failure was caused by the caller cancelling the request: its classification is
   * `Cancelled`, or the older shape drivers built before that type existed.
   */
  protected IsCallerCancellation(errorInfo: AIErrorInfo | undefined): boolean {
    return IsCancellationErrorInfo(errorInfo);
  }

  /**
   * The error for a model call the caller cancelled. It is classified `Cancelled` — Fatal and not
   * eligible for failover — so ErrorAnalyzer, the failover loop and the validation retries all stop
   * on it rather than treating it as an unknown model error.
   *
   * @param message The message to keep, when a driver already reported the cancellation.
   */
  protected BuildCancellationError(message?: string): Error & { errorInfo: AIErrorInfo } {
    return CreateCancellationError({ message: message || 'Chat completion was cancelled' });
  }

  /**
   * Waits for a model call, or rejects as soon as its bound aborts: with the bound's
   * {@link AIPromptTimeoutError} when the timeout fired, else with a cancellation error. The call the
   * runner stops waiting for is torn down only if its driver was handed the bound's signal.
   *
   * For any runner whose driver call is not already bounded by the driver itself.
   */
  protected async RaceWithinBound<T>(call: Promise<T>, bound: ExecutionBound, prompt: MJAIPromptEntityExtended): Promise<T> {
    const signal = bound.Signal;
    if (!signal) {
      return call;
    }
    let onAbort: (() => void) | undefined;
    const aborted = new Promise<never>((_, reject) => {
      onAbort = () => reject(bound.TimedOut()
        ? (signal.reason instanceof AIPromptTimeoutError ? signal.reason : new AIPromptTimeoutError(prompt.Name, bound.TimeoutMS ?? 0))
        : this.BuildCancellationError(`The ${this.RequiredModelType} call was cancelled`));
      if (signal.aborted) {
        onAbort();
      } else {
        signal.addEventListener('abort', onAbort, { once: true });
      }
    });
    try {
      return await Promise.race([call, aborted]);
    } finally {
      if (onAbort) {
        signal.removeEventListener('abort', onAbort);
      }
    }
  }

  /**
   * Ends the failover loop for a caller cancellation: logs it once, at info level, records any real
   * failures that came before it on the prompt run, and returns the error result without trying
   * another candidate.
   */
  private stopFailoverForCancellation<TResult extends BaseResult>(
    prompt: MJAIPromptEntityExtended,
    cancellation: Error,
    failoverAttempts: FailoverAttempt[],
    createErrorResult: (lastError: Error | null, failoverAttempts: FailoverAttempt[]) => TResult,
    promptRun?: MJAIPromptRunEntityExtended
  ): TResult {
    this.logFailoverCancellation(prompt, failoverAttempts, promptRun);
    return createErrorResult(cancellation, failoverAttempts);
  }

  /**
   * Logs a caller cancellation that ended the failover loop, once and at info level, and records any
   * real failures that came before it on the prompt run.
   */
  private logFailoverCancellation(
    prompt: MJAIPromptEntityExtended,
    failoverAttempts: FailoverAttempt[],
    promptRun?: MJAIPromptRunEntityExtended
  ): void {
    LogStatusEx({
      message: `⏹️ Prompt "${prompt.Name}" was cancelled by the caller — not trying any further model candidates`,
      category: 'AI',
      additionalArgs: [{ promptId: prompt.ID, priorFailures: failoverAttempts.length }]
    });
    if (promptRun && failoverAttempts.length > 0) {
      this.updatePromptRunWithFailoverFailure(promptRun, failoverAttempts);
    }
  }

  /**
   * Logs the candidate the failover loop is about to call. The failover banner is logged only after
   * an attempt has really failed. Candidates skipped for missing credentials make no request, so a
   * first attempt after skips gets a verbose-only note instead. A first attempt with no skips logs
   * nothing.
   */
  private logCandidateAttempt(
    prompt: MJAIPromptEntityExtended,
    candidate: ModelVendorCandidate,
    index: number,
    candidateCount: number,
    priorFailures: number,
    skippedForCredentials: number
  ): void {
    if (priorFailures === 0 && skippedForCredentials === 0) {
      return;
    }
    const vendorName = candidate.vendorName || 'default';
    const position = `${index + 1}/${candidateCount}`;
    const additionalArgs = [{
      promptId: prompt.ID,
      modelId: candidate.model.ID,
      model: candidate.model.Name,
      vendorId: candidate.vendorId,
      vendor: candidate.vendorName,
      candidatePosition: index + 1,
      candidateCount,
      priorFailures,
      skippedForCredentials
    }];
    if (priorFailures > 0) {
      LogStatusEx({
        message: `🔄 Failover after ${priorFailures} failed attempt(s) — trying candidate ${position}: ${candidate.model.Name} via ${vendorName}`,
        category: 'AI',
        additionalArgs
      });
      return;
    }
    LogStatusEx({
      message: `Using candidate ${position}: ${candidate.model.Name} via ${vendorName} — skipped ${skippedForCredentials} higher-priority candidate(s) with no credentials configured`,
      category: 'AI',
      verboseOnly: true,
      additionalArgs
    });
  }

  /**
   * Engine-level default model-call timeout, in milliseconds, applied when neither the caller
   * (`AIPromptParams.timeoutMS`) nor the prompt (`AIPrompt.TimeoutMS`) supplies one. `undefined`
   * (the default) means NO implicit bound — a prompt run with no timeout from any source and no
   * cancellation token stays unbounded.
   *
   * Subclasses (or a host application's runner subclass) can override this to impose a global
   * safety ceiling on every prompt call.
   */
  protected get DefaultPromptTimeoutMS(): number | undefined {
    return undefined;
  }

  /**
   * Resolves the per-model-call timeout, most specific source first:
   *
   * 1. the caller's `AIPromptParams.timeoutMS`
   * 2. the prompt's own `AIPrompt.TimeoutMS` column
   * 3. the runner's {@link DefaultPromptTimeoutMS}
   *
   * The first source that is set wins, even when it is not positive: a caller passing `0` opts this
   * call out of any bound. Non-positive / non-numeric results mean "no timeout".
   *
   * The bound is applied PER MODEL CALL (not per prompt execution), which mirrors the parallel
   * path's existing `taskTimeoutMS` semantics: each failover candidate / validation retry gets a
   * fresh budget rather than sharing one wall-clock window.
   */
  protected getEffectiveTimeoutMS(prompt: Pick<MJAIPromptEntityExtended, 'TimeoutMS'> | null | undefined, params: AIPromptParams): number | undefined {
    const timeoutMS = params.timeoutMS ?? prompt?.TimeoutMS ?? this.DefaultPromptTimeoutMS;
    return typeof timeoutMS === 'number' && timeoutMS > 0 ? timeoutMS : undefined;
  }

  /**
   * Composes the caller-supplied cancellation token with the resolved model-call timeout into a
   * single {@link AbortSignal} that bounds one model call. NEITHER bound is discarded:
   *
   * - caller token only  → the caller's signal is used directly (behavior unchanged)
   * - timeout only       → an internal controller aborts after the timeout elapses
   * - both               → an internal controller relays the caller's abort AND fires on timeout;
   *                        whichever happens first wins
   * - neither            → `Signal` is undefined and the call runs unbounded (legacy behavior)
   *
   * Implemented with an AbortController + relay listener rather than `AbortSignal.any()` so it works
   * on Node 18 (where `AbortSignal.any` does not exist — it landed in Node 20.3).
   */
  protected createExecutionBound(prompt: MJAIPromptEntityExtended, params: AIPromptParams, cancellationToken?: AbortSignal): ExecutionBound {
    const timeoutMS = this.getEffectiveTimeoutMS(prompt, params);
    if (timeoutMS === undefined) {
      // No prompt timeout: use the caller's token as-is (or nothing at all).
      return { Signal: cancellationToken, TimeoutMS: undefined, TimedOut: () => false, Dispose: () => { /* nothing to release */ } };
    }

    const controller = new AbortController();
    let timedOut = false;

    const relayCallerAbort = () => {
      if (!controller.signal.aborted) {
        controller.abort(cancellationToken?.reason ?? 'Chat completion was cancelled');
      }
    };
    if (cancellationToken) {
      if (cancellationToken.aborted) {
        relayCallerAbort();
      } else {
        cancellationToken.addEventListener('abort', relayCallerAbort, { once: true });
      }
    }

    const timer = setTimeout(() => {
      if (!controller.signal.aborted) {
        timedOut = true;
        controller.abort(new AIPromptTimeoutError(prompt.Name, timeoutMS));
      }
    }, timeoutMS);

    return {
      Signal: controller.signal,
      TimeoutMS: timeoutMS,
      TimedOut: () => timedOut,
      Dispose: () => {
        clearTimeout(timer);
        cancellationToken?.removeEventListener('abort', relayCallerAbort);
      },
    };
  }

  /**
   * Applies retry delay based on the prompt's retry strategy
   */
  /**
   * Calculates retry delay for rate limit and other retriable errors.
   * Uses the prompt's RetryStrategy and can respect suggested delays from provider.
   */
  private calculateRetryDelay(
    prompt: MJAIPromptEntityExtended,
    attemptNumber: number,
    suggestedDelaySeconds?: number
  ): number {
    // Use provider's suggested delay if available
    if (suggestedDelaySeconds && suggestedDelaySeconds > 0) {
      return suggestedDelaySeconds * 1000; // Convert to milliseconds
    }

    const baseDelay = prompt.RetryDelayMS || 1000; // Default 1 second
    let delay = baseDelay;

    switch (prompt.RetryStrategy) {
      case 'Fixed':
        delay = baseDelay;
        break;
      case 'Linear':
        delay = baseDelay * attemptNumber;
        break;
      case 'Exponential':
        delay = baseDelay * Math.pow(2, attemptNumber - 1);
        break;
      default:
        delay = baseDelay;
    }

    return delay;
  }

  protected async ApplyRetryDelay(prompt: MJAIPromptEntityExtended, attemptNumber: number, suggestedDelaySeconds?: number): Promise<void> {
    const delay = this.calculateRetryDelay(prompt, attemptNumber, suggestedDelaySeconds);
    const delaySeconds = (delay / 1000).toFixed(1);
    LogStatus(`   Waiting ${delaySeconds}s before retry (strategy: ${prompt.RetryStrategy || 'Fixed'})...`);
    await new Promise(resolve => setTimeout(resolve, delay));
  }

  /**
   * The Error a failover attempt records for a caught value. A streaming call rejects with its failed
   * ChatResult (BaseLLM) rather than an Error, so its `.message` was undefined and every such failure
   * reached the prompt run and the agent run as "Unknown error". Keeps the driver's classification on
   * it, which ErrorAnalyzer then honours. Any other rejected value is classified as itself, with its
   * `errorMessage` read as the message ErrorAnalyzer looks for — so a bare `{ status: 429 }` stays a
   * RateLimit and `{ errorMessage: 'Invalid API key provided' }` stays an Authentication error.
   */
  private asModelError(caught: Error | ChatResult): Error {
    if (caught instanceof Error) {
      return caught;
    }
    const wrapped: Error & { errorInfo?: AIErrorInfo } = new Error(caught?.errorMessage || caught?.statusText || 'Model execution failed');
    wrapped.errorInfo = caught?.errorInfo ?? ErrorAnalyzer.analyzeError({ ...caught, message: caught?.errorMessage });
    return wrapped;
  }

  /**
   * The Error a failover attempt records for a failed result. A driver may put something other than
   * an Error in `exception` (the Anthropic driver wraps the SDK error with the result it was building),
   * and reading `.message` off that gave undefined, so both the run's error and its stored
   * `FailoverErrors` said "Unknown error" instead of what the provider said. An Error is used as it
   * is, and an Error inside such a wrapper is unwrapped; anything else becomes an Error carrying the
   * result's own message, with the result's classification kept on it.
   */
  private failedResultError(result: BaseResult): Error {
    const exception: Error | DriverExceptionWrapper | string | null | undefined = result.exception;
    if (exception instanceof Error) {
      return exception;
    }
    if (exception && typeof exception === 'object' && exception.exception instanceof Error) {
      return exception.exception;
    }
    const wrapped: Error & { errorInfo?: AIErrorInfo } = new Error(result.errorMessage || 'Model execution failed');
    if (result.errorInfo) {
      wrapped.errorInfo = result.errorInfo;
    }
    return wrapped;
  }

  /**
   * Returns true when a failover error represents a local CLI preflight unavailability
   * (`cli_not_installed` or `cli_not_authenticated`) where no remote LLM call was made.
   */
  private isLocalCliPreflightUnavailability(errorInfo: AIErrorInfo | undefined): boolean {
    const code = errorInfo?.providerErrorCode;
    return code === 'cli_not_installed' || code === 'cli_not_authenticated';
  }

  /**
   * Returns true when a failover error applies to the entire vendor and all remaining
   * candidates for that vendor should be excluded from the current failover walk.
   */
  private shouldSkipVendorInFailover(errorInfo: AIErrorInfo): boolean {
    if (errorInfo.errorType === 'Authentication' || errorInfo.errorType === 'VendorValidationError') {
      return true;
    }
    if (errorInfo.context?.skipVendorInFailover === true) {
      return true;
    }
    return errorInfo.canFailover === true &&
      typeof errorInfo.providerErrorCode === 'string' &&
      errorInfo.providerErrorCode.startsWith('cli_');
  }

  /**
   * Returns true when a failover error is a rate-limit (HTTP 429 / `RateLimit`)
   * or quota/credit exhaustion (`NoCredit`, `insufficient_quota`, `quota_exceeded`) error.
   */
  private isRateLimitOrQuotaError(errorInfo: AIErrorInfo): boolean {
    if (
      errorInfo.errorType === 'RateLimit' ||
      errorInfo.errorType === 'NoCredit' ||
      errorInfo.httpStatusCode === 429
    ) {
      return true;
    }
    // Drivers can supply their own errorInfo without going through ErrorAnalyzer.
    const code = errorInfo.providerErrorCode != null ? String(errorInfo.providerErrorCode).toLowerCase() : "";
    return code === 'insufficient_quota' || code === 'quota_exceeded';
  }

  /**
   * On rate-limit (429) or quota errors, removes unlisted `power-match-fallback` candidates so
   * failover stays within the prompt's listed `AIPromptModel` rows. Does not strip fallbacks if
   * the failing candidate is already a `power-match-fallback` (e.g. initial selection fell back
   * because no listed model had credentials).
   */
  private filterUnlistedFallbackCandidates(
    errorInfo: AIErrorInfo,
    currentCandidate: ModelVendorCandidate,
    candidates: ModelVendorCandidate[],
    prompt: MJAIPromptEntityExtended
  ): ModelVendorCandidate[] {
    if (
      !this.isRateLimitOrQuotaError(errorInfo) ||
      currentCandidate.source === 'power-match-fallback'
    ) {
      return candidates;
    }
    const hasFallbackCandidates = candidates.some(c => c.source === 'power-match-fallback');
    const hasListedCandidates = candidates.some(c => c.source === 'prompt-model' || c.source === 'explicit');
    if (!hasFallbackCandidates || !hasListedCandidates) {
      return candidates;
    }

    const filtered = candidates.filter(c => c.source !== 'power-match-fallback');
    const removedCount = candidates.length - filtered.length;
    this.logStatus(
      `   🛡️ ${errorInfo.errorType} error on prompt "${prompt.Name}" — excluding ${removedCount} unlisted power-match fallback candidate${removedCount === 1 ? '' : 's'} so failover stays within listed prompt models`,
      true
    );
    return filtered;
  }

  /**
   * Filters out all candidates from a vendor when a vendor-level error occurs.
   * Vendor-level errors affect all models from that vendor:
   * - Authentication: Invalid API key
   * - VendorValidationError: API schema/validation requirements
   * - CLI harness vendor unavailability/quota (`skipVendorInFailover` / `cli_*`)
   */
  private filterVendorCandidates(
    errorType: string,
    currentVendorId: string | undefined,
    allCandidates: ModelVendorCandidate[],
    forceSkipVendor: boolean = false
  ): ModelVendorCandidate[] {
    if (!forceSkipVendor && errorType !== 'Authentication' && errorType !== 'VendorValidationError') {
      return allCandidates; // No filtering needed for non-vendor-level errors
    }

    const failedVendorId = currentVendorId || 'default';
    const beforeCount = allCandidates.length;

    // Filter out ALL candidates from this vendor
    const filteredCandidates = allCandidates.filter(c =>
      !UUIDsEqual(c.vendorId || 'default', failedVendorId)
    );

    const removedCount = beforeCount - filteredCandidates.length;
    if (removedCount > 0) {
      const vendorName = AIEngine.Instance.VendorsByID.get(NormalizeUUID(failedVendorId))?.Name || failedVendorId;
      const remainingCount = filteredCandidates.length;

      // Log appropriate message based on error type
      let reason: string;
      let icon: string;
      if (errorType === 'Authentication') {
        reason = 'Invalid API key';
        icon = '🔒';
      } else if (errorType === 'VendorValidationError') {
        reason = 'API schema incompatibility';
        icon = '⚠️';
      } else {
        reason = 'Vendor-level error';
        icon = '❌';
      }

      this.logStatus(
        `   ${icon} ${reason} for ${vendorName} - excluding ${removedCount} model${removedCount === 1 ? '' : 's'} from this vendor (${remainingCount} remaining)`,
        true
      );
    }

    return filteredCandidates;
  }

  /**
   * Handles rate limit errors by retrying the same model/vendor with backoff.
   * Returns true if the caller should continue (retry), false if should proceed to failover.
   */
  private async handleRateLimitRetry(
    errorAnalysis: { errorType: string; suggestedRetryDelaySeconds?: number },
    currentModel: MJAIModelEntityExtended,
    currentVendorId: string | undefined,
    failoverAttempts: FailoverAttempt[],
    prompt: MJAIPromptEntityExtended,
    attemptNumber: number,
    maxAttempts: number,
    failoverAttempt: FailoverAttempt
  ): Promise<boolean> {
    const isRateLimit = errorAnalysis.errorType === 'RateLimit';
    if (!isRateLimit) {
      return false; // Not a rate limit error
    }

    // Count how many times we've retried this specific model/vendor for rate limits
    const rateLimitRetryCount = failoverAttempts.filter(a =>
      UUIDsEqual(a.modelId, currentModel.ID) &&
      UUIDsEqual(a.vendorId, currentVendorId) &&
      a.errorType === 'RateLimit'
    ).length;

    // Use MaxRetries from prompt configuration, default to 3 if not set
    const maxRetries = prompt.MaxRetries ?? 3;

    // Retry up to MaxRetries times before giving up and failing over
    const shouldRetry = rateLimitRetryCount <= maxRetries;

    if (shouldRetry) {
      const modelName = currentModel.Name;
      const vendorName = currentVendorId
        ? AIEngine.Instance.VendorsByID.get(NormalizeUUID(currentVendorId))?.Name || 'default'
        : 'default';

      this.logStatus(
        `   ⏳ Rate limit hit - retrying ${modelName} (${vendorName}) with backoff (attempt ${rateLimitRetryCount}/${maxRetries})`,
        true
      );
      this.logFailoverAttempt(prompt.ID, failoverAttempt, true);

      // Apply backoff delay before retry
      if (attemptNumber < maxAttempts) {
        await this.ApplyRetryDelay(prompt, rateLimitRetryCount, errorAnalysis.suggestedRetryDelaySeconds);
      }

      return true; // Signal to continue with same model/vendor
    }

    return false; // Too many retries, proceed to failover
  }

  /**
   * Records one failed call on a candidate as a failover attempt: its error, classification and
   * duration. Every failed call is recorded, whether it threw or returned, and whether or not it
   * was eligible for failover.
   */
  private recordFailoverAttempt(
    error: Error,
    errorType: string,
    candidate: ModelVendorCandidate,
    attemptStartTime: number,
    attemptIndex: number,
    failoverAttempts: FailoverAttempt[]
  ): FailoverAttempt {
    const failoverAttempt: FailoverAttempt = {
      attemptNumber: attemptIndex + 1,
      modelId: candidate.model.ID,
      vendorId: candidate.vendorId,
      error,
      errorType,
      duration: Date.now() - attemptStartTime,
      timestamp: new Date(),
      source: candidate.source
    };
    failoverAttempts.push(failoverAttempt);
    return failoverAttempt;
  }

  /**
   * How many of `before[0..attemptIndex]` are still in `after`. A filter keeps the candidate
   * objects themselves, so this is the index in `after` of the first candidate past the attempt.
   */
  private survivorsThrough(attemptIndex: number, before: ModelVendorCandidate[], after: ModelVendorCandidate[]): number {
    if (after === before) {
      return attemptIndex + 1;
    }
    const kept = new Set(after);
    return before.slice(0, attemptIndex + 1).filter(c => kept.has(c)).length;
  }

  /**
   * Processes a failover error (either from catch block or from failed ChatResult).
   * Handles vendor filtering, rate limit retries, fatal error detection, and failover logic.
   *
   * @returns Decision object indicating whether to retry same model, continue to next candidate, or stop
   */
  private async processFailoverError(
    error: Error,
    errorInfo: AIErrorInfo,
    candidate: ModelVendorCandidate,
    attemptStartTime: number,
    attemptIndex: number,
    allCandidates: ModelVendorCandidate[],
    failoverAttempts: FailoverAttempt[],
    prompt: MJAIPromptEntityExtended,
    failoverConfig: { strategy: string; errorScope?: 'All' | 'NetworkOnly' | 'RateLimitOnly' | 'ServiceErrorOnly'; delaySeconds?: number; maxAttempts: number }
  ): Promise<{
    shouldRetry: boolean;      // Retry same model/vendor (rate limit)
    shouldContinue: boolean;   // Continue to next candidate
    updatedCandidates: ModelVendorCandidate[];
    /** Index in `updatedCandidates` of the next candidate to try. */
    nextIndex: number;
  }> {
    const failoverAttempt = this.recordFailoverAttempt(error, errorInfo.errorType, candidate, attemptStartTime, attemptIndex, failoverAttempts);

    // Rate-limit (429) or quota errors: stay within listed prompt models instead of silently
    // routing to unlisted power-match fallback models/vendors (#6402). Run before vendor filtering
    // so a vendor-scoped quota error still recognizes the failing candidate's list membership.
    const fallbackFilteredCandidates = this.filterUnlistedFallbackCandidates(
      errorInfo,
      candidate,
      allCandidates,
      prompt
    );

    // Vendor-level errors: filter out all candidates from this vendor
    const vendorSkipped = this.shouldSkipVendorInFailover(errorInfo);
    const updatedCandidates = vendorSkipped
      ? this.filterVendorCandidates(
          errorInfo.errorType,
          candidate.vendorId,
          fallbackFilteredCandidates,
          true
        )
      : fallbackFilteredCandidates;

    // The filter can remove candidates at or before the attempt index (this one included), which
    // shifts the survivors left. The next candidate sits after the survivors up to this attempt.
    const nextIndex = this.survivorsThrough(attemptIndex, allCandidates, updatedCandidates);
    const isLastCandidate = nextIndex >= updatedCandidates.length;
    const immediateFailover =
      errorInfo.context?.immediateFailover === true ||
      this.isLocalCliPreflightUnavailability(errorInfo);

    // Fatal errors: stop immediately (unless a driver explicitly marked a failover-eligible error for immediate cascade
    // or it is a local CLI preflight unavailability error)
    if (errorInfo.severity === 'Fatal' && !(errorInfo.canFailover && immediateFailover)) {
      const errorMessage = error?.message || 'Unknown error';
      LogErrorEx(`Stopping failover: Fatal error (${errorInfo.errorType}): ${errorMessage}`);
      this.logFailoverAttempt(prompt.ID, failoverAttempt, false);
      return { shouldRetry: false, shouldContinue: false, updatedCandidates, nextIndex };
    }

    // Check errorScope filter if configured
    if (failoverConfig.errorScope && failoverConfig.errorScope !== 'All') {
      const matchesScope = this.errorMatchesScope(errorInfo.errorType, failoverConfig.errorScope);
      if (!matchesScope) {
        this.logFailoverAttempt(prompt.ID, failoverAttempt, false);
        return { shouldRetry: false, shouldContinue: false, updatedCandidates, nextIndex };
      }
    }

    // Rate limit errors: check if we should retry the same model before failing over,
    // unless the error explicitly requests immediate failover or the vendor was already evicted.
    if (errorInfo.errorType === 'RateLimit' && !immediateFailover && !vendorSkipped) {
      const shouldRetry = await this.handleRateLimitRetry(
        errorInfo,
        candidate.model,
        candidate.vendorId,
        failoverAttempts,
        prompt,
        attemptIndex,
        updatedCandidates.length,
        failoverAttempt
      );
      if (shouldRetry) {
        return { shouldRetry: true, shouldContinue: false, updatedCandidates, nextIndex };
      }
    }

    // If this is the last candidate, we're done
    if (isLastCandidate) {
      this.logFailoverAttempt(prompt.ID, failoverAttempt, false);
      return { shouldRetry: false, shouldContinue: false, updatedCandidates, nextIndex };
    }

    // Log and signal to continue to next candidate
    this.logFailoverAttempt(prompt.ID, failoverAttempt, true);
    return { shouldRetry: false, shouldContinue: true, updatedCandidates, nextIndex };
  }

  /**
   * Standard `MJAIPromptRunEntityExtended` columns that may be populated or updated during
   * {@link FinalizeRunRecord}, failover bookkeeping, or a subclass's `applyResultFields` callback.
   */
  private static readonly FINALIZE_PROMPT_RUN_COLUMNS: ReadonlyArray<string> = [
    'CompletedAt',
    'ExecutionTimeMS',
    'Success',
    'Status',
    'ModelID',
    'VendorID',
    'FailoverAttempts',
    'FailoverErrors',
    'FailoverDurations',
    'TotalFailoverDuration',
    'Result',
    'ErrorMessage',
    'ErrorDetails',
    'Cancelled',
    'CancellationReason',
    'CacheHit',
    'WasSelectedResult',
    'TokensPrompt',
    'TokensCompletion',
    'TokensUsed',
    'TokensCacheRead',
    'TokensCacheWrite',
    'TokensThinking',
    'TokensPromptRollup',
    'TokensCompletionRollup',
    'TokensUsedRollup',
    'TokensCacheReadRollup',
    'TokensCacheWriteRollup',
    'TokensThinkingRollup',
    'Cost',
    'CostCurrency',
    'DescendantCost',
    'TotalCost',
    'QueueTime',
    'PromptTime',
    'CompletionTime',
    'ResponseTimeMS',
    'ModelSpecificResponseDetails',
    'ValidationAttemptCount',
    'SuccessfulValidationCount',
    'FinalValidationPassed',
    'LastAttemptAt',
    'TotalRetryDurationMS',
    'FinalValidationError',
    'ValidationErrorCount',
    'CommonValidationError',
    'ValidationAttempts',
    'ValidationSummary',
    'UsageTypeID',
    'InputUnitsUsed',
    'OutputUnitsUsed',
    'ToolCallingMode',
    'Messages',
    'CredentialID',
    'PrivacyRequirementID',
    'VendorAgreementTermID',
    'DeveloperAgreementTermID',
    'PrivacyEvaluationJSON',
  ];

  private static readonly INTERNAL_MOCK_KEYS: ReadonlySet<string> = new Set([
    'saveCount',
    'savedRows',
    'Persisted',
    'Inserted',
    'LatestResult',
    'saveLog',
    'callIndex',
    'failOn',
    'Fields',
  ]);

  /**
   * Finalizes a prompt-run record in memory **immediately** AND queues a fire-and-forget UPDATE on
   * {@link _promptRunQueue} that re-applies the finalized state after any in-flight `'Running'` INSERT
   * and its `finalizeSave` reload complete.
   *
   * Applying the completion fields synchronously in memory ensures callers that inspect
   * `result.promptRun` right after `ExecutePrompt` (such as `BaseAgent.calculateTokenStats()` reading
   * `TokensPromptRollup`, `TokensCompletionRollup`, `TotalCost`, and `Status`) see the finalized values
   * immediately without blocking on the database round-trip, while re-applying the captured snapshot
   * inside `_promptRunQueue.Update(promptRun, ...)` guarantees an in-flight INSERT reload can never
   * revert the persisted row back to `'Running'`.
   *
   * In order, it sets: the completion timing (`CompletedAt`, `ExecutionTimeMS`); the outcome (`Success`,
   * and `Status` = `'Completed'` or `'Failed'` from it); any pending failover fields; the subclass's
   * result fields (`applyResultFields`, invoked **once**); and finally the token rollups and `TotalCost`.
   *
   * @param success Whether the call succeeded, as the runner judges it (the chat runner also requires
   *   its output to pass validation).
   * @param applyResultFields Sets the runner's own result columns. It can read the timing and outcome
   *   already set, and may refine them (for example `ErrorDetails` or `Status = 'Cancelled'`).
   *   **It must be synchronous.**
   */
  protected async FinalizeRunRecord(
    promptRun: MJAIPromptRunEntityExtended,
    success: boolean,
    endTime: Date,
    executionTimeMS: number,
    applyResultFields: (promptRun: MJAIPromptRunEntityExtended) => void
  ): Promise<void> {
    const runRecord = promptRun as unknown as Record<string, unknown>;
    const candidateKeys = this.collectPromptRunSnapshotKeys(runRecord);
    const beforeValues = new Map<string, unknown>();
    for (const key of candidateKeys) {
      beforeValues.set(key, runRecord[key]);
    }

    const pendingFailover = this._pendingFailoverFields.get(promptRun);
    this._pendingFailoverFields.delete(promptRun);
    const pendingPrivacy = this._pendingPrivacyFields.get(promptRun);
    this._pendingPrivacyFields.delete(promptRun);

    try {
      promptRun.CompletedAt = endTime;
      promptRun.ExecutionTimeMS = executionTimeMS;
      promptRun.Success = success;
      promptRun.Status = success ? 'Completed' : 'Failed';

      pendingFailover?.(promptRun);
      if (pendingPrivacy) {
        this.applyPrivacyAuditFieldsToRun(promptRun, pendingPrivacy);
      }

      applyResultFields(promptRun);

      // With template composition, we only execute once so rollup equals regular fields
      promptRun.TokensPromptRollup = promptRun.TokensPrompt;
      promptRun.TokensCompletionRollup = promptRun.TokensCompletion;
      promptRun.TokensUsedRollup = promptRun.TokensUsed;
      promptRun.TokensCacheReadRollup = promptRun.TokensCacheRead;
      promptRun.TokensCacheWriteRollup = promptRun.TokensCacheWrite;
      promptRun.TokensThinkingRollup = promptRun.TokensThinking;
      // TotalCost is Cost plus DescendantCost. A parallel parent carries no own Cost (its arms do), so
      // its TotalCost is their sum; a run with no Cost of its own (NULL once its INSERT has reloaded
      // it) keeps the TotalCost applyResultFields gave it, rather than being nulled.
      if (promptRun.RunType !== 'ParallelParent' && promptRun.Cost != null) {
        promptRun.TotalCost = promptRun.Cost + (promptRun.DescendantCost ?? 0);
      }
    } catch (error) {
      this.logError(error, {
        category: 'PromptRunUpdate',
        metadata: {
          promptRunId: promptRun.ID
        }
      });
    }

    const afterKeys = this.collectPromptRunSnapshotKeys(runRecord);
    const finalizedEntries: Array<[string, unknown]> = [];
    for (const key of afterKeys) {
      const afterVal = runRecord[key];
      const beforeVal = beforeValues.get(key);
      if (
        !Object.is(afterVal, beforeVal) ||
        key === 'CompletedAt' ||
        key === 'ExecutionTimeMS' ||
        key === 'Success' ||
        key === 'Status'
      ) {
        if (afterVal !== undefined || beforeValues.has(key)) {
          finalizedEntries.push([key, afterVal]);
        }
      }
    }

    // Queue the force-persisted UPDATE chained after the initial INSERT. When `FinalizeRunRecord`
    // mutates fields while the initial INSERT is still in flight, three outcomes can occur on settlement:
    //  1. Server `datestamps_only` (`__mj_preMerged`) snapshot reload or `full` reload reverts
    //     post-snapshot mutations back to the 'Running' row, which re-assignment below re-dirties.
    //  2. Window (a): finalize lands BEFORE `GenerateSaveSQL` reads the fields (e.g. while an async
    //     global `PreSave` hook awaits in `BaseEntity.Save`). The INSERT persists `CompletedAt` and
    //     tokens so `Dirty === false` after settlement, even though `MJAIPromptRunEntityServer.ShouldCalculateCost()`
    //     already returned `false` on INSERT entry when `CompletedAt` was still null.
    //  3. Window (b): finalize lands between `GenerateSaveSQL`'s field read and `capturePreSaveValues()`,
    //     or hits the fallback branch of `BaseEntity.finalizeSave` without `__mj_preMerged`, marking
    //     unwritten fields clean (`OldValue = Value`).
    // Re-applying `pendingFailover` and `finalizedEntries`, and calling the internal undo helper
    // `EntityField.RestoreOldValue(beforeVal)` (otherwise used by transaction rollback; safe here
    // because `TrackRecordChanges` is off on `MJ: AI Prompt Runs`) when a changed field is no longer
    // dirty guarantees the queued UPDATE sees `CompletedAt` dirty and runs cost calculation.
    this._promptRunQueue.Update(promptRun, () => {
      try {
        pendingFailover?.(promptRun);
        for (const [key, value] of finalizedEntries) {
          if (beforeValues.has(key)) {
            const field = promptRun.GetFieldByName(key);
            const beforeVal = beforeValues.get(key);
            if (field && !field.Dirty && !Object.is(value, beforeVal)) {
              field.RestoreOldValue(beforeVal);
            }
          }
          runRecord[key] = value;
        }
        if (promptRun.RunType !== 'ParallelParent' && promptRun.Cost != null) {
          promptRun.TotalCost = promptRun.Cost + (promptRun.DescendantCost ?? 0);
        }
      } catch (error) {
        this.logError(error, {
          category: 'PromptRunUpdate',
          metadata: {
            promptRunId: promptRun.ID
          }
        });
      }
    });
  }

  /**
   * Collects the property names on `promptRun` to snapshot across {@link FinalizeRunRecord}, combining
   * the standard `MJAIPromptRunEntityExtended` finalize columns, any `BaseEntity.Fields` entries, and
   * any own properties set on test doubles (excluding internal test-harness bookkeeping fields).
   */
  private collectPromptRunSnapshotKeys(runRecord: Record<string, unknown>): Set<string> {
    const keys = new Set<string>(BaseModelRunner.FINALIZE_PROMPT_RUN_COLUMNS);
    const fields = runRecord['Fields'];
    if (Array.isArray(fields)) {
      for (const field of fields) {
        const f = field as { Name?: unknown; NotLoaded?: boolean } | null;
        if (f?.NotLoaded) continue;
        const name = f?.Name;
        if (typeof name === 'string' && !BaseModelRunner.INTERNAL_MOCK_KEYS.has(name)) {
          keys.add(name);
        }
      }
    }
    for (const ownKey of Object.keys(runRecord)) {
      if (!BaseModelRunner.INTERNAL_MOCK_KEYS.has(ownKey) && typeof runRecord[ownKey] !== 'function') {
        keys.add(ownKey);
      }
    }
    return keys;
  }

  // ==================== USAGE RECORDING ====================

  /**
   * The usage to record for one call: the driver's when it reports a quantity (tokens, or units in
   * a measure), otherwise the runner's own count, which keeps any cost the driver gave. With neither,
   * the driver's usage (possibly undefined) is returned, and nothing is invented.
   *
   * A runner counts what it can see without the driver: the images returned, or the characters it
   * sent. The driver's figure wins because it is the vendor's own measure.
   *
   * @param reported The usage the driver returned, if any.
   * @param counted The runner's own count as `ModelUsage.ForMedia`, or undefined when it has none.
   */
  protected ResolveUsageToRecord(reported: ModelUsage | undefined, counted: ModelUsage | undefined): ModelUsage | undefined {
    if (this.reportsUsageQuantity(reported) || !counted) {
      return reported;
    }
    if (reported?.cost !== undefined) {
      counted.cost = reported.cost;
      counted.costCurrency = reported.costCurrency;
    }
    return counted;
  }

  /**
   * Records one call's usage on its run row, for runners whose calls are not chat calls: tokens;
   * continuous units (seconds, characters, images) with the `MJ: AI Usage Types` row that names
   * their measure; and a cost only when the driver gave one. With no usage nothing is recorded, so
   * the cost stays empty and the row's save prices it from the model's cost rows, or declines to.
   *
   * Call it from the {@link FinalizeRunRecord} callback.
   */
  protected ApplyUsageToRunRecord(run: PromptRunUsageFields, usage: ModelUsage | undefined): void {
    if (!usage) {
      return;
    }
    const promptTokens = usage.promptTokens ?? 0;
    const completionTokens = usage.completionTokens ?? 0;
    if (promptTokens + completionTokens > 0) {
      run.TokensPrompt = promptTokens;
      run.TokensCompletion = completionTokens;
      run.TokensUsed = promptTokens + completionTokens;
    }
    run.TokensThinking = usage.thinkingTokens ?? null;
    if (usage.unitKind && usage.unitKind !== 'Tokens') {
      this.applyUnitUsage(run, usage);
    }
    if (usage.cost !== undefined) {
      run.Cost = usage.cost;
    }
    if (usage.costCurrency !== undefined) {
      run.CostCurrency = usage.costCurrency;
    }
  }

  /** Whether the usage names any quantity: tokens, or units in a measure other than tokens. */
  private reportsUsageQuantity(usage: ModelUsage | undefined): boolean {
    if (!usage) {
      return false;
    }
    const tokens = (usage.promptTokens ?? 0) + (usage.completionTokens ?? 0);
    const hasMeasure = usage.unitKind !== undefined && usage.unitKind !== 'Tokens';
    const units = hasMeasure ? (usage.inputUnits ?? 0) + (usage.outputUnits ?? 0) : 0;
    return tokens > 0 || units > 0;
  }

  /**
   * Records continuous units with the usage type that names their measure. Units without a
   * resolvable usage type would be read as tokens, so they are skipped with a log line.
   */
  private applyUnitUsage(run: PromptRunUsageFields, usage: ModelUsage): void {
    const kind = usage.unitKind?.toLowerCase();
    const usageType = AIEngineBase.Instance.UsageTypes.find(ut => ut.Name?.trim().toLowerCase() === kind);
    if (!usageType) {
      LogStatus(`${this.DefaultLogCategory}: usage type '${usage.unitKind}' is not loaded; units not recorded on run ${run.ID}`);
      return;
    }
    run.UsageTypeID = usageType.ID;
    run.InputUnitsUsed = usage.inputUnits ?? null;
    run.OutputUnitsUsed = usage.outputUnits ?? null;
  }

  // ==================== CONTEXT LENGTH METHODS ====================

  /**
   * Estimates the number of tokens in a rendered prompt and conversation messages.
   * This is a rough estimation based on character count and typical token ratios.
   * 
   * @param renderedPrompt - The rendered prompt text
   * @param conversationMessages - Optional conversation messages
   * @returns Estimated token count
   */

  // ==================== FAILOVER METHODS ====================

  /**
   * Retrieves failover configuration from the prompt entity.
   *
   * @param prompt - The AI prompt entity containing failover settings
   * @returns FailoverConfiguration object with strategy and settings
   *
   * @remarks
   * This method extracts failover configuration from the prompt entity and provides
   * default values when configuration is not specified. Override this method to
   * implement custom failover configuration logic.
   */
  protected getFailoverConfiguration(prompt: MJAIPromptEntityExtended): FailoverConfiguration {
    return {
      strategy: prompt.FailoverStrategy || 'None',
      maxAttempts: prompt.FailoverMaxAttempts || 3,
      delaySeconds: prompt.FailoverDelaySeconds || 1,
      modelStrategy: prompt.FailoverModelStrategy || 'PreferSameModel',
      errorScope: prompt.FailoverErrorScope || 'All'
    };
  }

  /**
   * Checks if an error type matches the configured error scope
   *
   * @param errorType - The error type from ErrorAnalyzer
   * @param scope - The configured error scope
   * @returns True if the error matches the scope
   */
  private errorMatchesScope(errorType: string, scope: 'All' | 'NetworkOnly' | 'RateLimitOnly' | 'ServiceErrorOnly'): boolean {
    switch (scope) {
      case 'NetworkOnly':
        return errorType === 'NetworkError';
      case 'RateLimitOnly':
        return errorType === 'RateLimit';
      case 'ServiceErrorOnly':
        return errorType === 'ServiceUnavailable' || errorType === 'InternalServerError';
      case 'All':
      default:
        return true;
    }
  }

  /**
   * Logs a failover attempt for tracking and debugging.
   * 
   * @param promptId - The ID of the prompt being executed
   * @param attempt - The failover attempt details
   * @param willRetry - Whether another attempt will be made
   * 
   * @remarks
   * This method logs detailed information about each failover attempt to help with
   * debugging and monitoring. Override this method to implement custom logging or
   * integrate with external monitoring systems.
   */
  protected logFailoverAttempt(
    promptId: string,
    attempt: FailoverAttempt,
    willRetry: boolean
  ): void {
    const message = `Failover attempt ${attempt.attemptNumber} for prompt ${promptId}`;
    const metadata = {
      promptId,
      attemptNumber: attempt.attemptNumber,
      modelId: attempt.modelId,
      vendorId: attempt.vendorId,
      errorType: attempt.errorType,
      duration: attempt.duration,
      willRetry,
      error: attempt.error.message
    };

    if (willRetry) {
      LogStatusEx({
        message: `⚡ ${message}`,
        category: 'AI',
        additionalArgs: [metadata]
      });
    } else {
      LogErrorEx({
        message: message,
        error: attempt.error,
        category: 'AI',
        severity: 'error',
        metadata: metadata
      });
    }
  }
}
