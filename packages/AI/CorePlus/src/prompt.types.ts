/**
 * @fileoverview Type definitions for AI prompt execution results.
 *
 * This module contains type definitions for prompt execution results that are
 * shared between AI packages to avoid circular dependencies.
 *
 * @module @memberjunction/ai
 * @author MemberJunction.com
 * @since 2.50.0
 */

import type { PIIEntityType, PIIPolicyProfile, PIIStage2FailureMode, PIIStage2Mode, PIIVendorTrustTier } from '@memberjunction/pii-protection';
import { type MJAIAgentEntity, MJAIPromptRunEntity, MJAIConfigurationEntity, MJAIVendorEntity } from '@memberjunction/core-entities';
import { ChatResult, ChatMessage, AIAPIKey, ChatTool, ChatToolChoice } from '@memberjunction/ai';
import { UserInfo, IMetadataProvider } from '@memberjunction/core';
import { MJAIPromptEntityExtended } from './MJAIPromptEntityExtended.js';
import { MJAIModelEntityExtended } from './MJAIModelEntityExtended.js';
import { AIModelRunParams, type AIModelRunResult } from './model-run.types.js';
import type { TemplateDataCaptureMode } from './prompt-run-messages.types.js';

/** Outbound protection for prompt messages. Omission inherits the configured redaction mode. */
export type AIPromptPIIPolicyMode = 'Off' | 'Redact' | 'Pseudonymize' | 'BlockOnDetect';

export interface AIPromptPIIPolicyConfig {
  Mode?: AIPromptPIIPolicyMode;
  RedactionModeID?: string | null;
  Profile?: PIIPolicyProfile;
  EntityTypes?: readonly PIIEntityType[];
  ScoreThreshold?: number;
  EnableStage2?: PIIStage2Mode;
  Stage2FailureMode?: PIIStage2FailureMode;
  AllowList?: readonly string[];
  BypassForTrustTiers?: readonly PIIVendorTrustTier[];
  /** Explicit deployment attestation. BAA coverage is never inferred from a model name. */
  VendorTrustTier?: PIIVendorTrustTier;
  ConversationID?: string;
  VaultID?: string;
  /** Opt the vault owner into restoring external Action arguments. Framework control tools already restore for the owner. */
  RehydrateToolArguments?: boolean;
  UnknownTokenBehavior?: 'KeepLiteral' | 'Redact';
}

/**
 * Modality types for multi-modal outputs
 */
export type MediaModality = 'Image' | 'Audio' | 'Video';

/**
 * A file artifact that may be attached natively to a prompt when the
 * resolved LLM driver supports the MIME type.
 */
export interface NativeFileInput {
  /** Display name of the artifact (used in logging) */
  Name: string;
  /** MIME type (e.g. 'application/pdf', 'image/png') */
  MimeType: string;
  /** Base64-encoded file content (or data-URL) */
  Base64Content: string;
  /** File size in bytes — used by the resolver for limit checks */
  SizeBytes: number;
  /**
   * Pre-extracted text content for fallback when the driver doesn't support
   * native file input. Populated eagerly by ArtifactToolManager so the
   * Prompts package doesn't need binary parsing dependencies (pdfjs, etc.).
   * When present and the driver rejects the file, this text is injected
   * as a plain text block in the user message instead.
   */
  TextContent?: string;
}

/**
 * Represents a media item generated during prompt execution.
 * This is stored in AIPromptRunMedia for complete audit trail.
 */
export interface PromptRunMediaReference {
    /** ID of the AIPromptRunMedia record */
    id: string;
    /** The modality type */
    modality: MediaModality;
    /** MIME type of the media (e.g., 'image/png', 'audio/mp3') */
    mimeType: string;
    /** Original filename if available */
    fileName?: string;
    /** File size in bytes */
    fileSizeBytes?: number;
    /** Width in pixels (for images/video) */
    width?: number;
    /** Height in pixels (for images/video) */
    height?: number;
    /** Duration in seconds (for audio/video) */
    durationSeconds?: number;
    /** Base64 encoded data (for inline storage) */
    inlineData?: string;
    /** URL if available (some providers return URLs) */
    url?: string;
    /** Base64 encoded thumbnail */
    thumbnailBase64?: string;
    /** Provider-specific metadata (seed, revisedPrompt, etc.) */
    metadata?: Record<string, unknown>;
    /** Display order when multiple media are generated */
    displayOrder: number;
}


/**
 * Execution status enumeration for better type safety
 * Values match the database CHECK constraint in AIPromptRun.Status
 */
export type ExecutionStatus = 'Pending' | 'Running' | 'Completed' | 'Failed' | 'Cancelled';

/**
 * Cancellation reason enumeration
 */
export type CancellationReason = 'user_requested' | 'timeout' | 'error' | 'resource_limit';

/**
 * Model information type for consistent usage across results
 */
export interface ModelInfo {
  modelId: string;
  modelName: string;
  vendorId?: string;
  vendorName?: string;
  powerRank?: number;
  modelType?: string;
}

/**
 * Judge metadata type for consistent usage
 */
export interface JudgeMetadata {
  judgePromptId: string;
  judgeExecutionTimeMS: number;
  judgeTokensUsed?: number;
  judgeCancelled?: boolean;
  judgeErrorMessage?: string;
}

/**
 * Extended validation result with detailed information about validation attempts
 */
export interface ValidationAttempt {
  /** Attempt number (1-based) */
  attemptNumber: number;
  /** Whether this attempt passed validation */
  success: boolean;
  /** Error message if validation failed */
  errorMessage?: string;
  /** Detailed validation errors */
  validationErrors?: any[];
  /** Raw output that was validated */
  rawOutput: string;
  /** Parsed output if successful */
  parsedOutput?: unknown;
  /** Timestamp of this validation attempt */
  timestamp: Date;
}

/**
 * Media attachment stripped by `AIPromptRunner` because the selected LLM driver
 * did not declare support for its MIME type.
 */
export interface StrippedMediaAttachment {
  /** Attachment file name (or `'(unnamed file)'` when unset). */
  FileName: string;
  /** MIME type of the stripped media block (e.g. `'image/png'`, `'video/mp4'`). */
  MimeType: string;
  /** Name of the active model whose driver rejected the media attachment. */
  ModelName: string;
}

/**
 * Result of an AI prompt execution with generic type for the result
 */
export interface AIPromptRunResult<T = unknown> extends AIModelRunResult {

  /**
   * The raw result from the AI model
   */
  rawResult?: string;

  /**
   * The parsed/validated result based on OutputType
   */
  result?: T;

  /**
   * The ChatResult object containing the full response from the AI model, many
   * of the properties of this object are included in the result object
   */
  chatResult: ChatResult;

  /**
   * For hierarchical prompts: Combined prompt tokens including all child prompts.
   * This provides a rollup of all prompt tokens used in the entire execution tree.
   */
  combinedPromptTokens?: number;

  /**
   * For hierarchical prompts: Combined completion tokens including all child prompts.
   * This provides a rollup of all completion tokens generated in the entire execution tree.
   */
  combinedCompletionTokens?: number;

  /**
   * For hierarchical prompts: Combined total tokens (combinedPromptTokens + combinedCompletionTokens).
   * Note: This is a computed value - when creating objects, you don't need to set this.
   * @deprecated Use combinedPromptTokens and combinedCompletionTokens separately for clarity
   */
  combinedTokensUsed?: number;

  /**
   * For hierarchical prompts: Combined cost including all child prompts.
   * This provides a rollup of all costs in the entire execution tree.
   * The currency should match the costCurrency field.
   */
  combinedCost?: number;

  /**
   * Validation result if output validation was performed
   */
  validationResult?: any;

  /**
   * Detailed information about all validation attempts made
   */
  validationAttempts?: ValidationAttempt[];

  /**
   * Additional results from parallel execution, ranked by judge
   * Index 0 = second best, Index 1 = third best, etc.
   * (The best result is the main result object itself)
   */
  additionalResults?: AIPromptRunResult<T>[];

  /**
   * Ranking assigned by judge (1 = best, 2 = second best, etc.)
   */
  ranking?: number;

  /**
   * Judge's rationale for this ranking
   */
  judgeRationale?: string;

  /**
   * Metadata about the judging process (only present on the main result)
   */
  judgeMetadata?: JudgeMetadata;

  /**
   * Whether streaming was used for this execution
   */
  wasStreamed?: boolean;

  /**
   * Cache information if caching was involved
   */
  cacheInfo?: {
    cacheHit: boolean;
    cacheKey?: string;
    cacheSource?: string;
  };

  /**
   * Media generated during this prompt execution.
   * Contains references to AIPromptRunMedia records with full metadata.
   * This provides complete audit trail of all generated media.
   * @since 3.1.0
   */
  media?: PromptRunMediaReference[];

  /**
   * Non-empty list of media attachments that `AIPromptRunner` stripped into text placeholders
   * because the selected LLM driver did not support their MIME type (omitted when none were stripped).
   */
  StrippedMediaAttachments?: ReadonlyArray<StrippedMediaAttachment>;
}

/**
 * Extracts the usable text of a string-typed prompt run: the parsed `result` when it is a
 * non-empty string, otherwise the trimmed `rawResult` (empty string when neither exists).
 * Lives beside {@link AIPromptRunResult} so every caller shares one extraction rule instead
 * of re-implementing the `result`-vs-`rawResult` fallback.
 */
export function ExtractPromptResultText(result: AIPromptRunResult<string>): string {
  return (typeof result.result === 'string' && result.result.trim().length > 0)
    ? result.result.trim()
    : (result.rawResult || '').trim();
}

/**
 * Model selection information for debugging and analysis
 */
export class AIModelSelectionInfo {
  /** The configuration entity that was used, if any */
  aiConfiguration?: MJAIConfigurationEntity;  // case-violation-ok-legacy-back-compat: an accessor cannot be optional, so a stub would turn this into a required member
  /** All models that were considered for selection */
  ModelsConsidered: Array<{
    /** The model entity */
    model: MJAIModelEntityExtended;
    /** The vendor entity, if a specific vendor was considered */
    vendor?: MJAIVendorEntity;
    /**
     * The provider implementation this combination would run through (e.g. `OpenRouterLLM`).
     * Optional because it is telemetry, not identity — a long candidate list is often a single
     * driver class repeated, which is the difference between "the chain is misconfigured" and
     * "one provider has no key".
     */
    driverClass?: string;
    /** Priority of this model/vendor combination */
    priority: number;
    /** Whether this model/vendor had an available API key */
    available: boolean;
    /** Reason why this model/vendor wasn't available */
    unavailableReason?: string;
  }>;

  /** @deprecated Use {@link ModelsConsidered}. */
  get modelsConsidered(): Array<{
    /** The model entity */
    model: MJAIModelEntityExtended;
    /** The vendor entity, if a specific vendor was considered */
    vendor?: MJAIVendorEntity;
    /** See {@link ModelsConsidered}. */
    driverClass?: string;
    /** Priority of this model/vendor combination */
    priority: number;
    /** Whether this model/vendor had an available API key */
    available: boolean;
    /** Reason why this model/vendor wasn't available */
    unavailableReason?: string;
  }> {
    return this.ModelsConsidered;
  }
  /** @deprecated Use {@link ModelsConsidered}. */
  set modelsConsidered(value: Array<{
    /** The model entity */
    model: MJAIModelEntityExtended;
    /** The vendor entity, if a specific vendor was considered */
    vendor?: MJAIVendorEntity;
    /** See {@link ModelsConsidered}. */
    driverClass?: string;
    /** Priority of this model/vendor combination */
    priority: number;
    /** Whether this model/vendor had an available API key */
    available: boolean;
    /** Reason why this model/vendor wasn't available */
    unavailableReason?: string;
  }>) {
    this.ModelsConsidered = value;
  }
  /** The model entity that was selected */
  ModelSelected: MJAIModelEntityExtended;

  /** @deprecated Use {@link ModelSelected}. */
  get modelSelected(): MJAIModelEntityExtended {
    return this.ModelSelected;
  }
  /** @deprecated Use {@link ModelSelected}. */
  set modelSelected(value: MJAIModelEntityExtended) {
    this.ModelSelected = value;
  }
  /** The vendor entity that was selected, if applicable */
  vendorSelected?: MJAIVendorEntity;  // case-violation-ok-legacy-back-compat: an accessor cannot be optional, so a stub would turn this into a required member
  /** Reason for the selection */
  SelectionReason: string;

  /** @deprecated Use {@link SelectionReason}. */
  get selectionReason(): string {
    return this.SelectionReason;
  }
  /** @deprecated Use {@link SelectionReason}. */
  set selectionReason(value: string) {
    this.SelectionReason = value;
  }
  /** Whether a fallback model was used */
  FallbackUsed: boolean;

  /** @deprecated Use {@link FallbackUsed}. */
  get fallbackUsed(): boolean {
    return this.FallbackUsed;
  }
  /** @deprecated Use {@link FallbackUsed}. */
  set fallbackUsed(value: boolean) {
    this.FallbackUsed = value;
  }
  /** The selection strategy that was used */
  selectionStrategy?: 'Default' | 'Specific' | 'ByPower';  // case-violation-ok-legacy-back-compat: an accessor cannot be optional, so a stub would turn this into a required member

  /**
   * Gets all model/vendor combinations that have available API keys.
   * These are the valid candidates that can be used for execution or retry.
   * @returns Array of models considered that are available (have API keys)
   */
  ExtractValidCandidates() {
    return this.ModelsConsidered.filter(m => m.available);
  }

  /** @deprecated Use {@link ExtractValidCandidates}. */
  extractValidCandidates() {
    return this.ExtractValidCandidates();
  }
}  

/**
 * Parameters for executing an AI prompt
 */
export class AIPromptParams extends AIModelRunParams {
  /** Overrides the prompt, agent and configuration policy, in that order. */
  piiPolicy?: AIPromptPIIPolicyMode | AIPromptPIIPolicyConfig;  // case-violation-ok-legacy-back-compat: existing AIPromptParams call sites use camelCase
  /** Carry the invoking agent's effective policy even for non-catalog agents. */
  agent?: Partial<Pick<MJAIAgentEntity, 'RedactionModeID' | 'PrivacyRequirementID'>>;  // case-violation-ok-legacy-back-compat: matches ExecuteAgentParams.agent
  conversationId?: string;  // case-violation-ok-legacy-back-compat: matches ExecuteAgentParams.conversationId

  /**
   * The AI prompt to execute.
   * Note: Get prompts from AIEngine.Instance.Prompts after calling AIEngine.Config()
   */
  prompt: MJAIPromptEntityExtended;  // case-violation-ok-legacy-back-compat: object literals are assigned to this class, so an accessor stub changes what they must supply

  /**
   * Data context for template rendering and prompt execution
   */
  data?: Record<string, unknown>;  // case-violation-ok-legacy-back-compat: an accessor cannot be optional, so a stub would turn this into a required member

  /**
   * Whether to skip validation of the prompt output
   */
  skipValidation?: boolean;  // case-violation-ok-legacy-back-compat: an accessor cannot be optional, so a stub would turn this into a required member

  /**
   * Optional execution-level validation behavior override ('Warn' | 'Strict' | 'None').
   * When provided, overrides the prompt entity's ValidationBehavior for this run without
   * mutating the shared prompt entity.
   */
  validationBehavior?: MJAIPromptEntityExtended['ValidationBehavior'];  // case-violation-ok-legacy-back-compat: an accessor cannot be optional, so a stub would turn this into a required member

  /**
   * Optional custom template data that augments the main data context
   */
  templateData?: Record<string, unknown>;  // case-violation-ok-legacy-back-compat: an accessor cannot be optional, so a stub would turn this into a required member

  /**
   * Which template inputs (`data`, `templateData`) this run stores in `AIPromptRun.Messages`.
   * Overrides the `TemplateDataCapture` of the run's prompts (child prompts, then the main prompt)
   * and the server default (`aiPromptRuns.templateDataCapture` in mj.config.cjs, otherwise `'None'`).
   */
  TemplateDataCapture?: TemplateDataCaptureMode;

  /**
   * Optional conversation messages for multi-turn conversations
   * When provided, these messages will be combined with the rendered template
   * for direct conversation-style prompting
   */
  conversationMessages?: ChatMessage[];  // case-violation-ok-legacy-back-compat: an accessor cannot be optional, so a stub would turn this into a required member

  /**
   * Determines how the rendered template should be used in conversation messages
   * 'system' - Add rendered template as system message (default)
   * 'user' - Add rendered template as user message
   * 'none' - Don't add rendered template to conversation
   */
  templateMessageRole?: TemplateMessageRole;  // case-violation-ok-legacy-back-compat: an accessor cannot be optional, so a stub would turn this into a required member

  /**
   * Child prompt templates already rendered by the caller, so `AIPromptRunner.ExecutePrompt` embeds
   * them instead of rendering `childPrompts` a second time.
   *
   * - **Key**: the parent template's placeholder name — the `parentPlaceholder` of the matching
   *   `ChildPromptParam` in `childPrompts`, e.g. `'agentSpecificPrompt'`.
   * - **Value**: that child prompt's fully rendered text, exactly as `RenderChildPromptTemplates`
   *   returns it in `renderedTemplates`.
   *
   * Set by the loop agent when it relocates a volatile specialization into the trailing runtime-state
   * message: it must render the child once to build that message, and this hands the same text to the
   * parent render. Absent (the normal case), the runner renders `childPrompts` itself.
   */
  PreRenderedChildTemplates?: Record<string, string>;

  /**
   * Called by the prompt runner once this attempt's template data is final — the native tool-calling
   * flags (`_NATIVE_TOOL_CALLING`, `_NATIVE_CONTROL_FLOW`) set from the gate's decision — and before
   * the prompt renders. A caller that rendered something from `data` ahead of the runner renders it
   * again here, so it reads the same flags as the system prompt: the loop agent's relocated
   * specialization, which it pre-rendered into `PreRenderedChildTemplates` and the trailing message
   * before a model was selected. The runner awaits it and reads `PreRenderedChildTemplates` after.
   * A failover attempt whose decision differs re-renders only the system prompt (see the runner's
   * `rerenderForNativeDecision`), not what this callback rendered.
   */
  OnTemplateDataFinalized?: (params: AIPromptParams) => Promise<void>;

  /**
   * The system-prompt-and-tools fingerprint of the previous request in this conversation, from
   * `GetSentPrefixFingerprint`. Set by a caller that replays reasoning to a provider which binds it
   * to an unchanged prefix. When this request's system prompt or tools differ, the runner sends
   * it without any replayed reasoning, which that provider would otherwise reject.
   */
  ReplayedReasoningPrefix?: string;

  /**
   * Optional callback for receiving execution progress updates
   * Provides real-time information about the execution progress
   */
  onProgress?: ExecutionProgressCallback;  // case-violation-ok-legacy-back-compat: an accessor cannot be optional, so a stub would turn this into a required member

  /**
   * Optional callback for receiving streaming content updates
   * Called when AI models support streaming responses
   */
  onStreaming?: ExecutionStreamingCallback;  // case-violation-ok-legacy-back-compat: an accessor cannot be optional, so a stub would turn this into a required member

  /**
   * Optional ID of a previous prompt run to indicate this is a rerun.
   * When provided, the new AIPromptRun record will have its RerunFromPromptRunID
   * field set to this value, establishing a link between the original and rerun executions.
   */
  rerunFromPromptRunID?: string;  // case-violation-ok-legacy-back-compat: an accessor cannot be optional, so a stub would turn this into a required member

  /**
   * Optional system prompt override that bypasses template rendering.
   * When provided, this exact system prompt will be used instead of rendering
   * the prompt's template. This is useful for re-running prompts with the exact
   * system prompt from a previous run.
   */
  systemPromptOverride?: string;  // case-violation-ok-legacy-back-compat: an accessor cannot be optional, so a stub would turn this into a required member


  /**
   * Optional array of child prompts to execute before this prompt.
   * 
   * When provided, the AIPromptRunner will:
   * 1. Execute all child prompts in a depth-first manner
   * 2. At each level, execute sibling prompts in parallel for performance
   * 3. Collect all child prompt results
   * 4. Replace the corresponding placeholders in the parent template with child results
   * 5. Execute the parent prompt with all child results embedded
   * 
   * This enables hierarchical prompt architectures where:
   * - Child prompts can contain their own nested child prompts (unlimited depth)
   * - Each child result is embedded at a specific placeholder in the parent template
   * - Parallel execution optimizes performance at each level
   * - Complex multi-step reasoning can be decomposed into manageable units
   * 
   * Each child prompt can specify its own execution parameters including models, validation, etc.
   * 
   * @example
   * ```typescript
   * const params = new AIPromptParams();
   * params.prompt = parentPrompt;
   * params.childPrompts = [
   *   new ChildPromptParam(childPrompt1, 'analysis'),
   *   new ChildPromptParam(childPrompt2, 'summary')
   * ];
   * // Parent template can use {{ analysis }} and {{ summary }} placeholders
   * ```
   */
  childPrompts?: ChildPromptParam[];  // case-violation-ok-legacy-back-compat: an accessor cannot be optional, so a stub would turn this into a required member

  /**
   * Internal: Parent prompt run ID for hierarchical execution tracking.
   * This is automatically set by the system when executing child prompts.
   * @internal
   */
  parentPromptRunId?: string;  // case-violation-ok-legacy-back-compat: an accessor cannot be optional, so a stub would turn this into a required member

  /**
   * Optional run type override for prompt execution tracking (e.g., 'ResultSelector', 'ParallelChild', 'Single').
   */
  RunType?: 'ParallelChild' | 'ParallelParent' | 'ResultSelector' | 'Single';

  /**
   * Optional execution order within a parallel execution group or sequence.
   */
  ExecutionOrder?: number;

  /**
   * Additional model-specific parameters that will be passed through to the underlying model.
   * For chat/LLM models, this can include parameters like temperature, topP, topK, etc.
   * The AIPromptRunner will pass these through when building model-specific parameters.
   */
  additionalParameters?: Record<string, any>;  // case-violation-ok-legacy-back-compat: an accessor cannot be optional, so a stub would turn this into a required member

  /**
   * When false, the prompt's template renders without HTML escaping: its output is plain text for a model, not HTML.
   * Unset keeps the template engine's default (escaped), as every caller got before this member existed. Feature
   * Pipeline drivers set it to false.
   */
  templateAutoescape?: boolean;  // case-violation-ok-legacy-back-compat: new member of shipped camelCase AIPromptParams keeps its casing

  /**
   * Optional prompt to use for model selection instead of the main prompt.
   * When executing hierarchical prompts, this allows using a child prompt's model
   * selection configuration instead of the parent prompt's configuration.
   * If not specified, the main prompt's model selection will be used.
   */
  modelSelectionPrompt?: MJAIPromptEntityExtended;  // case-violation-ok-legacy-back-compat: an accessor cannot be optional, so a stub would turn this into a required member

  /**
   * Optional runtime override for prompt execution.
   * When specified, these values take precedence over any model selection
   * configuration in the prompt or modelSelectionPrompt.
   * Currently supports model and vendor overrides, but can be extended for future needs.
   * 
   * Model selection precedence (highest to lowest):
   * 1. override (this parameter) - Runtime override, highest priority
   * 2. modelSelectionPrompt - If specified, uses this prompt's model configuration
   * 3. Main prompt's model configuration - Based on:
   *    - AIPromptModels associations (if SelectionStrategy is 'Specific')
   *    - AIModelTypeID filtering (if specified)
   *    - SelectionStrategy ('Default', 'Specific', or 'ByPower')
   *    - PowerPreference and MinPowerRank settings
   * 
   * For agents, the modelSelectionPrompt is determined by the agent's ModelSelectionMode:
   * - "Agent": Uses the agent's specific prompt for model selection
   * - "Agent Type": Uses the agent type's system prompt for model selection
   * 
   * @example
   * ```typescript
   * // Override model at runtime
   * const params = new AIPromptParams();
   * params.prompt = myPrompt;
   * params.override = {
   *   modelId: 'specific-model-id',
   *   vendorId: 'specific-vendor-id'
   * };
   * ```
   */
  override?: {  // case-violation-ok-legacy-back-compat: an accessor cannot be optional, so a stub would turn this into a required member
    modelId?: string;
    vendorId?: string;
  };

  /**
   * Whether to clean validation syntax from the AI result.
   * When true, the AIPromptRunner will automatically remove validation syntax
   * (like ?, *, :type, :[N+], :!empty) from JSON keys in the AI's response.
   * 
   * Note: For JSON outputs with an OutputExample defined, validation syntax
   * is ALWAYS cleaned automatically before validation, regardless of this setting.
   * This parameter is only needed for edge cases where you want cleaning
   * without an OutputExample.
   * 
   * Default: false
   * 
   * @example
   * ```typescript
   * // If AI returns: { "name?": "John", "items:[2+]": ["a", "b"] }
   * // With cleanValidationSyntax: true OR with OutputExample defined
   * // Result becomes: { "name": "John", "items": ["a", "b"] }
   * ```
   */
  cleanValidationSyntax?: boolean;  // case-violation-ok-legacy-back-compat: an accessor cannot be optional, so a stub would turn this into a required member

  /**
   * Forces the model-selection step to evaluate credential availability for EVERY candidate
   * model-vendor combination, even after a usable candidate has already been found.
   *
   * By default (false) the runner short-circuits: it stops probing candidates as soon as the
   * highest-priority candidate with valid credentials is identified, and records the remaining
   * candidates as "not-evaluated" in the `ModelSelection` telemetry. This avoids unnecessary
   * credential/env-var lookups on every prompt run for fleets with many configured models.
   *
   * Set this to true when you need a complete availability report for ALL candidates (e.g. an
   * admin "which of my models are actually configured?" diagnostic), at the cost of probing
   * credentials for every candidate.
   *
   * Default: false
   */
  forceFullModelEvaluation?: boolean;  // case-violation-ok-legacy-back-compat: an accessor cannot be optional, so a stub would turn this into a required member

  /**
   * Tool declarations to offer the model via its NATIVE tool-calling API, rather than describing
   * them as prose in the prompt.
   *
   * The runner never invents tools — it only forwards what a caller supplies here (the agent
   * framework, or any direct caller). Supplying tools is necessary but not sufficient:
   * they reach the provider only when the gate resolves true, which additionally requires the
   * selected (model, vendor) to declare `LLM.SupportsNativeToolCalling` and the prompt cascade to
   * ask for native mode via `LLM.UseNativeToolCalling` (or the model's
   * `LLM.DefaultToNativeToolCalling`). With no tools supplied, native mode is a no-op and the run
   * proceeds exactly as it does today.
   *
   * Because the gate is re-resolved per failover attempt, the same tools may be declared on one
   * attempt and withheld on the next if failover lands on a model that does not support them.
   */
  tools?: ChatTool[];  // case-violation-ok-legacy-back-compat: an accessor cannot be optional, so a stub would turn this into a required member

  /**
   * How the model may use {@link AIPromptParams.tools}. Ignored when no tools are declared or when
   * the gate resolves false. Omit to accept the provider's default (`'auto'`).
   */
  toolChoice?: ChatToolChoice;  // case-violation-ok-legacy-back-compat: an accessor cannot be optional, so a stub would turn this into a required member

  /**
   * Whether the model may emit several tool calls in one turn. Omit to accept the provider's
   * default. Not every provider can express this — Gemini has no equivalent and ignores it.
   */
  parallelToolCalls?: boolean;  // case-violation-ok-legacy-back-compat: an accessor cannot be optional, so a stub would turn this into a required member

  /**
   * Names within {@link AIPromptParams.tools} that are CONTROL-FLOW tools — sub-agent dispatch
   * (`delegate_to_*`), `payload_change_request`, `ask_user` — rather than Actions. The agent declares
   * them without knowing which model will answer; the runner keeps them only when the selected
   * model's `LLM.NativeControlFlow` resolves to `'implicit'` and strips them otherwise, so an N1
   * hybrid model never sees them. Names not present in `tools` are ignored.
   */
  controlFlowToolNames?: readonly string[];  // case-violation-ok-legacy-back-compat: an accessor cannot be optional, so a stub would turn this into a required member


  /**
   * NOTE: Only applies when prompt.OutputType is 'object'
   * 
   * If this parameter is set to true, the runner will attempt to repair JSON parsing errors with a two
   * step process, after a normal attempt to parse the JSON as-is where an error occurs:
   * 1. We will use the JSON5 library to attempt to parse the JSON as-is. This is a fast
   *    and deterministic method to parse JSON that handles some common invalid strict JSON issues such as
   *    - Trailing commas
   *    - Unquoted keys
   *    - Single quotes around strings
   *    - Unescaped control characters
   *    - Comments    
   * 2. If Step 1 fails, we will use a small LLM using a prompt called 'Repair JSON' within the `MJ: System` category
   *    This prompt will attempt to fix the JSON with a small LLM that knows how to emit proper JSON
   */
  attemptJSONRepair?: boolean;  // case-violation-ok-legacy-back-compat: an accessor cannot be optional, so a stub would turn this into a required member

  /**
   * Optional callback fired immediately after the PromptRun record is created and saved.
   * Provides the PromptRun ID for immediate tracking/monitoring purposes.
   * 
   * This callback is useful for:
   * - Linking the PromptRun to parent records (e.g., AIAgentRunStep.TargetLogID)
   * - Real-time monitoring and tracking
   * - Early logging and debugging
   * 
   * The callback is invoked after the PromptRun is successfully saved but before
   * the actual AI model execution begins. If the callback throws an error, it will
   * be logged but won't fail the prompt execution.
   * 
   * @param promptRunId - The ID of the newly created AIPromptRun record
   * 
   * @example
   * ```typescript
   * const params = new AIPromptParams();
   * params.onPromptRunCreated = async (promptRunId) => {
   *   console.log(`Prompt run started: ${promptRunId}`);
   *   // Update parent records, send monitoring events, etc.
   * };
   * ```
   */
  onPromptRunCreated?: (promptRunId: string) => void | Promise<void>;  // case-violation-ok-legacy-back-compat: an accessor cannot be optional, so a stub would turn this into a required member

  /**
   * Optional effort level override for this prompt execution (1-100).
   *
   * Higher values request more thorough reasoning and analysis from AI models.
   * Each provider maps the 1-100 scale to their specific effort parameters:
   * - OpenAI: Maps to reasoning_effort (1-33=low, 34-66=medium, 67-100=high)
   * - Anthropic: Maps to thinking mode with token budgets
   * - Groq: Maps to reasoning_effort parameter (experimental)
   * - Gemini: Controls reasoning mode intensity
   *
   * Precedence hierarchy (highest to lowest priority):
   * 1. This effortLevel parameter (runtime override)
   * 2. Agent's DefaultPromptEffortLevel (if executed via agent)
   * 3. Prompt's EffortLevel property (prompt default)
   * 4. No effort level (provider default behavior)
   *
   * A **provider-named** level may be given instead of a number, for the levels that have no place
   * on the 1-100 scale — OpenAI's `'xhigh'` sits above its top band and `'none'` below its bottom
   * one. A named level is passed to the driver verbatim and is the driver's to accept or reject;
   * it is deliberately NOT mapped onto the numeric scale, because that scale's bands are a
   * cross-provider convention and stretching them would change what an existing `85` means.
   * Note a named level is not persisted to `AIPromptRun.EffortLevel`, which is numeric (1-100).
   *
   * @example
   * ```typescript
   * const params = new AIPromptParams();
   * params.prompt = myPrompt;
   * params.effortLevel = 85; // High effort for thorough analysis
   * params.effortLevel = 'xhigh'; // above the numeric scale — OpenAI reasoning models only
   *
   * const result = await AIPromptRunner.RunPrompt(params);
   * ```
   */
  effortLevel?: number | string;  // case-violation-ok-legacy-back-compat: an accessor cannot be optional, so a stub would turn this into a required member

  /**
   * Optional maximum length for error messages returned in results.
   *
   * When set, error messages longer than this value will be truncated with "... [truncated]" appended.
   * When undefined (default), error messages are returned in full without truncation.
   *
   * This is useful for handling extremely long error messages (like provider-specific JSON dumps)
   * while still allowing full error details when needed for debugging.
   *
   * Default: undefined (no truncation)
   *
   * @example
   * ```typescript
   * const params = new AIPromptParams();
   * params.prompt = myPrompt;
   * params.maxErrorLength = 500; // Truncate errors longer than 500 characters
   *
   * const result = await AIPromptRunner.RunPrompt(params);
   * // Long errors will be truncated: "Error message text... [truncated]"
   * ```
   */
  maxErrorLength?: number;  // case-violation-ok-legacy-back-compat: an accessor cannot be optional, so a stub would turn this into a required member

  /**
   * Optional credential ID for per-request authentication override.
   *
   * Takes highest priority in the credential resolution hierarchy:
   * 1. **This parameter** (per-request override) - highest priority
   * 2. AIPromptModel.CredentialID (prompt-model specific)
   * 3. AIModelVendor.CredentialID (model-vendor specific)
   * 4. AIVendor.CredentialID (vendor default)
   * 5. Legacy: apiKeys[] parameter, then `APIKeyResolver`
   * 6. Legacy: AI_VENDOR_API_KEY__<DRIVER> environment variables
   *
   * **Important**: When any credential ID is set (priorities 1-4), the system uses
   * the Credentials system exclusively and ignores legacy authentication methods
   * (priorities 5-6). This ensures consistent, audited credential usage.
   *
   * Use this for:
   * - Multi-tenant scenarios where different tenants have different API keys
   * - Testing with specific credentials without modifying database configuration
   * - Runtime credential rotation or override
   *
   * @example
   * ```typescript
   * // Override credential at runtime for a specific tenant
   * const params = new AIPromptParams();
   * params.prompt = myPrompt;
   * params.credentialId = tenantCredentialId;  // Highest priority
   * params.contextUser = currentUser;
   *
   * const result = await AIPromptRunner.RunPrompt(params);
   * ```
   *
   * @see {@link https://docs.memberjunction.org/ai-authentication AI Authentication Guide}
   */
  credentialId?: string;  // case-violation-ok-legacy-back-compat: an accessor cannot be optional, so a stub would turn this into a required member

  /**
   * Optional per-request metadata provider for multi-user server isolation.
   * Set by BaseAgent when invoking prompts so prompt run records are saved
   * via the same isolated provider as the rest of the agent execution.
   * When omitted, falls back to the global Metadata.Provider.
   */
  provider?: IMetadataProvider;  // case-violation-ok-legacy-back-compat: an accessor cannot be optional, so a stub would turn this into a required member

  /**
   * ID of the agent this prompt is being executed on behalf of, persisted to
   * `AIPromptRun.AgentID`. Set by BaseAgent for every prompt it invokes.
   *
   * `AIPromptRun.AgentID` is documented as "If this prompt was run as part of an agent,
   * references the agent", but nothing ever populated it — found during the 6.1 release with
   * 340 prompt-run rows in the release database and zero non-null AgentIDs. Without it there is
   * no way to attribute a prompt run to the agent that caused it: agents share agent-type-level
   * prompts (e.g. "Loop Agent Type: System Prompt"), so PromptID cannot distinguish a parent's
   * inference from its sub-agent's.
   */
  agentId?: string;  // case-violation-ok-legacy-back-compat: an accessor cannot be optional, so a stub would turn this into a required member

  /**
   * Attribution only; never used for behaviour. The user on whose behalf this prompt
   * was executed (`AIPromptRun.UserID`). If omitted, falls back to contextUser?.ID.
   */
  UserID?: string;

  /**
   * Optional ID of the `MJ: Test Runs` record executing this prompt evaluation.
   * When set, live AI canary experiment interceptors exclude this invocation (and any
   * nested child prompts/agents under its context) from production canary enrollment.
   */
  TestRunID?: string;

  /**
   * Optional file artifacts that may be attached as native content blocks
   * when the resolved LLM driver supports the file's MIME type natively.
   *
   * The AIPromptRunner checks each entry against the driver's FileCapabilities
   * after model selection. Files that pass the resolver are injected as
   * content blocks in the last user message; others are left for artifact
   * tool-based exploration.
   */
  nativeFileInputs?: NativeFileInput[];  // case-violation-ok-legacy-back-compat: an accessor cannot be optional, so a stub would turn this into a required member

  /**
   * When `true`, `AIPromptRunner` replaces inline `data:` / raw base64 media payloads in
   * `image_url`, `audio_url`, `video_url`, and `file_url` content blocks with a compact placeholder
   * (`[omitted media payload: <mimeType>, <byteLength> bytes]`) before persisting `AIPromptRun.Messages`,
   * while still delivering real bytes to the LLM and preserving URL / provider file references
   * (`http://`, `https://`, `gs://`, `s3://`, `files/...`). Defaults to `false`.
   */
  OmitMediaPayloadsInRunLog?: boolean;

  /**
   * When `true`, `AIPromptRunner` redacts the persisted `AIPromptRun.Messages`, `Result`,
   * `ValidationAttempts`, and `ErrorMessage` payloads so secret calibration outputs (such as
   * D41 blind-sampled Canon AI reviewer verdicts, Finding 772) are never written in plain text
   * to `MJ: AI Prompt Runs` while still preserving token/cost/latency metrics. Defaults to `false`.
   */
  OmitResultAndMessagesInRunLog?: boolean;
}

/**
 * The {@link AIPromptParams} fields that decide who a prompt runs as and which credentials it may
 * spend: the user, the metadata provider, the AI configuration, the runtime keys and key resolver,
 * the per-request credential, the credential scope and the caller's PII and vault scope.
 *
 * A prompt the runner starts on a caller's behalf — AI JSON repair, the parallel result selector —
 * must run under the caller's scope. Each one copying these fields by hand is how JSON repair came to
 * forward `contextUser` and drop the rest, so it ran on the platform's keys inside a customer's run.
 * Copy them with {@link PickPromptExecutionScope} instead.
 */
export type AIPromptExecutionScope = Pick<
  AIPromptParams,
  | 'contextUser'
  | 'provider'
  | 'configurationId'
  | 'apiKeys'
  | 'APIKeyResolver'
  | 'credentialId'
  | 'CredentialScope'
  | 'OmitResultAndMessagesInRunLog'
  | 'piiPolicy'
  | 'PrivacyRequirementID'
  | 'InheritedPrivacyRequirementIDs'
  | 'agentId'
  | 'agent'
  | 'conversationId'
>;

/**
 * Copies the {@link AIPromptExecutionScope} of one prompt's params, for a prompt started on its
 * behalf. Spread it first and set the new prompt's own fields after it.
 *
 * Every field of the scope is listed: `satisfies` makes a field added to the type a compile error
 * here until it is copied, so a new scope field reaches every internal prompt at once.
 */
export function PickPromptExecutionScope(params: AIPromptExecutionScope): AIPromptExecutionScope {
  return {
    contextUser: params.contextUser,
    provider: params.provider,
    configurationId: params.configurationId,
    apiKeys: params.apiKeys,
    APIKeyResolver: params.APIKeyResolver,
    credentialId: params.credentialId,
    CredentialScope: params.CredentialScope,
    OmitResultAndMessagesInRunLog: params.OmitResultAndMessagesInRunLog,
    piiPolicy: params.piiPolicy,
    PrivacyRequirementID: params.PrivacyRequirementID,
    InheritedPrivacyRequirementIDs: params.InheritedPrivacyRequirementIDs,
    agentId: params.agentId,
    agent: params.agent,
    conversationId: params.conversationId,
  } satisfies Record<keyof AIPromptExecutionScope, AIPromptExecutionScope[keyof AIPromptExecutionScope]>;
}

/**
 * Inputs for resolving which user an `AIPromptRun` is attributed to.
 *
 * Only the USER is attributed on the prompt run. Which agent run a prompt run belongs to is owned by
 * the agent layer — `AIAgentRunStep.TargetLogID` — and resolved at query time (see `vwAIUsageFacts`),
 * so the prompt-execution layer carries no reference up into the agent layer.
 */
export interface ResolvePromptRunUserIDInput {
  /** Explicit user override, if provided. */
  UserID?: string | null;
  /** The enclosing agent run, when there is one; its `UserID` is the next fallback. */
  AgentRun?: { UserID?: string | null } | null;
  /** The context user the operation runs as; the last fallback. */
  ContextUser?: { ID?: string | null } | null;
}

/**
 * Resolves `AIPromptRun.UserID`: explicit `UserID` > `AgentRun.UserID` > `ContextUser.ID` > null.
 * An empty string counts as absent at every level.
 */
export function ResolvePromptRunUserID(input?: ResolvePromptRunUserIDInput | null): string | null {
  return input?.UserID || input?.AgentRun?.UserID || input?.ContextUser?.ID || null;
}

/**
 * Callback function type for execution progress updates
 */
export type ExecutionProgressCallback = (progress: {
  /** Current step in the execution process */
  step: 'template_rendering' | 'model_selection' | 'execution' | 'validation' | 'parallel_coordination' | 'result_selection';
  /** Progress percentage (0-100) */
  percentage: number;
  /** Human-readable status message */
  message: string;
  /** Additional metadata about the current step */
  metadata?: Record<string, unknown>;
}) => void;

/**
 * Callback function type for streaming content updates during execution
 */
export type ExecutionStreamingCallback = (chunk: {
  /** The content chunk received */
  content: string;
  /** Whether this is the final chunk */
  isComplete: boolean;
  /** Which task/model is producing this content (for parallel execution) */
  taskId?: string;
  /** Model name producing this content */
  modelName?: string;
}) => void;

/**
 * Template message role type for better type safety
 */
export type TemplateMessageRole = 'system' | 'user' | 'none';

/**
 * Represents a child prompt to be executed and embedded in a parent prompt
 */
export class ChildPromptParam {
  /**
   * The child prompt to execute - a full AIPromptParams that can contain its own child prompts
   */
  childPrompt: AIPromptParams;  // case-violation-ok-legacy-back-compat: object literals are assigned to this class, so an accessor stub changes what they must supply

  /**
   * The placeholder name in the parent template where this child's result will be inserted
   */
  parentPlaceholder: string;  // case-violation-ok-legacy-back-compat: object literals are assigned to this class, so an accessor stub changes what they must supply

  constructor(childPrompt: AIPromptParams, parentPlaceholder: string) {
    this.childPrompt = childPrompt;
    this.parentPlaceholder = parentPlaceholder;
  }
}
 