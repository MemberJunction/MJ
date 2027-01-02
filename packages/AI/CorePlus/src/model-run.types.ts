import type { UserInfo } from '@memberjunction/core';
import type { AIAPIKey, AIAPIKeyResolver, AICredentialScope } from '@memberjunction/ai';
import type { MJAIPromptRunEntity } from '@memberjunction/core-entities';
import type { ExecutionStatus, CancellationReason, ModelInfo, AIModelSelectionInfo } from './prompt.types';

/**
 * Base result of an AI model execution across all modalities.
 * Contains common execution status, tracking, token usage, cost, and model metadata.
 */
export interface AIModelRunResult {
  /**
   * Whether the execution was successful
   */
  success: boolean;

  /**
   * Current execution status
   */
  status?: ExecutionStatus;

  /**
   * Whether the execution was cancelled
   */
  cancelled?: boolean;

  /**
   * Reason for cancellation if applicable
   */
  cancellationReason?: CancellationReason;

  /**
   * Error message if execution failed
   */
  errorMessage?: string;

  /**
   * The AIPromptRun entity that was created for tracking
   */
  promptRun?: MJAIPromptRunEntity;

  /**
   * Total execution time in milliseconds
   */
  executionTimeMS?: number;

  /**
   * Number of tokens used in the prompt/input.
   * This follows the ModelUsage convention from @memberjunction/ai
   */
  promptTokens?: number;

  /**
   * Number of tokens generated in the completion/output.
   * This follows the ModelUsage convention from @memberjunction/ai
   */
  completionTokens?: number;

  /**
   * Total tokens used (promptTokens + completionTokens).
   * Note: This is a computed value - when creating objects, you don't need to set this.
   * @deprecated Use promptTokens and completionTokens separately for clarity
   */
  tokensUsed?: number;

  /**
   * Cost of this execution if provided by the AI provider.
   * The currency is specified in the costCurrency field.
   */
  cost?: number;

  /**
   * ISO 4217 currency code for the cost field.
   * Examples: 'USD', 'EUR', 'GBP', 'JPY', etc.
   */
  costCurrency?: string;

  /**
   * Model information for this result
   */
  modelInfo?: ModelInfo;

  /**
   * Model selection information for debugging and analysis
   */
  modelSelectionInfo?: AIModelSelectionInfo;
}

/**
 * Base parameters for executing an AI model across all modalities.
 * Holds context, cancellation, timeout, configuration, and credentials.
 */
export class AIModelRunParams {
  /**
   * User context for authentication and permissions
   */
  contextUser?: UserInfo;  // case-violation-ok-legacy-back-compat: an accessor cannot be optional, so a stub would turn this into a required member

  /**
   * Optional configuration ID for environment-specific behavior
   */
  configurationId?: string;  // case-violation-ok-legacy-back-compat: an accessor cannot be optional, so a stub would turn this into a required member

  /**
   * Optional cancellation token to abort the prompt execution
   * When this signal is aborted, the execution will be cancelled and any
   * running operations will be terminated as gracefully as possible
   */
  cancellationToken?: AbortSignal;  // case-violation-ok-legacy-back-compat: an accessor cannot be optional, so a stub would turn this into a required member

  /**
   * Optional wall-clock bound, in milliseconds, applied to EACH model call this prompt makes
   * (per failover candidate / per validation retry / per parallel task — mirroring the parallel
   * coordinator's existing `taskTimeoutMS` semantics).
   *
   * When set, AIPromptRunner composes this with `cancellationToken` (if any) into a single abort
   * signal: BOTH bounds apply and whichever fires first aborts the call. Exceeding the timeout
   * rejects with a typed `AIPromptTimeoutError` (classified as a retriable NetworkError), so it
   * flows into the normal failover/retry machinery instead of hanging forever.
   *
   * Precedence: this value, then the prompt's own `AIPrompt.TimeoutMS`, then the runner's
   * `DefaultPromptTimeoutMS`. The first one set wins; passing `0` opts this call out of any bound.
   * When none is set, the model call is bounded ONLY by `cancellationToken` — i.e. unbounded if no
   * token is supplied.
   */
  timeoutMS?: number;  // case-violation-ok-legacy-back-compat: an accessor cannot be optional, so a stub would turn this into a required member

  /**
   * Optional API keys to use for this prompt execution.
   * When provided, these keys will override the global API keys for the specified driver classes.
   * This allows for runtime API key configuration without modifying environment variables
   * or global settings.
   * 
   * @example
   * ```typescript
   * const params = new AIPromptParams();
   * params.prompt = myPrompt;
   * params.apiKeys = [
   *   { driverClass: 'OpenAILLM', apiKey: 'sk-...' },
   *   { driverClass: 'AnthropicLLM', apiKey: 'sk-ant-...' }
   * ];
   * ```
   */
  apiKeys?: AIAPIKey[];  // case-violation-ok-legacy-back-compat: an accessor cannot be optional, so a stub would turn this into a required member

  /**
   * Resolves the key for ONE driver class when {@link apiKeys} has none for it — the seam for a
   * caller that was handed a run's key-resolution capability rather than the run's key list (an
   * action inside an agent run gets `RunActionParams.RuntimeAPIKeyResolver`, never the keys).
   *
   * Consulted in the legacy tier only, after {@link apiKeys} and before the environment keys:
   * MJ Credentials (a per-request `credentialId`, then bindings and the vendor default, as the
   * {@link CredentialScope} allows) still come first, and an explicit `apiKeys` entry for the driver
   * class wins over the resolver. Its answer counts as a runtime credential, so it applies under a
   * `'RuntimeOnly'` scope; `undefined` falls through to the environment key when the scope allows it.
   * Internal prompts started on a run's behalf inherit it with the rest of the execution scope.
   */
  APIKeyResolver?: AIAPIKeyResolver;

  /**
   * Which credentials this execution may spend. Omitted means `'Any'`: the run's own credentials,
   * then the platform's (credential bindings, the vendor's default credential, environment keys).
   *
   * `'RuntimeOnly'` restricts it to what the caller supplied — {@link apiKeys}, or a prompt's
   * per-request `credentialId`. A model-vendor candidate whose driver class the run carries no key
   * for is unavailable, so selection and failover stay on the caller's own keys and a run they do not
   * cover fails with a "no valid API credentials" error instead of running on the platform's account.
   */
  CredentialScope?: AICredentialScope;

  /**
   * Optional `MJ: AI Privacy Requirements.ID` demanded by this individual run.
   * Monotonic tighten-only: composes via field-wise strictness lattice join with any
   * instance, `AIConfiguration`, `AIAgent`, or `AIPrompt` privacy requirements and can
   * never loosen or bypass them.
   */
  PrivacyRequirementID?: string;

  /**
   * Internal monotonic list of `MJ: AI Privacy Requirements.ID` values inherited from enclosing
   * agent, parent-agent, or prompt execution scopes. Tightens only; never loosens.
   */
  InheritedPrivacyRequirementIDs?: string[];

  /**
   * Whether to enable verbose logging during prompt execution.
   * When true, detailed information about model selection, API key checking,
   * and execution steps will be logged.
   * Can also be controlled via MJ_AI_VERBOSE environment variable.
   */
  verbose?: boolean;  // case-violation-ok-legacy-back-compat: an accessor cannot be optional, so a stub would turn this into a required member
}
