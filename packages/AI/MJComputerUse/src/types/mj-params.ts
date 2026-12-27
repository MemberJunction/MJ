/**
 * MJ-specific parameter extensions for Computer Use engine.
 *
 * MJRunComputerUseParams extends the base RunComputerUseParams with
 * MJ-aware fields: prompt entity references, action references,
 * context user, and agent run linkage.
 *
 * MJDomainAuthBinding extends DomainAuthBinding with optional
 * MJCredentialEntity support — when Credential is provided, the
 * MJComputerUseEngine resolves it to a concrete AuthMethod
 * automatically based on the credential type.
 */

import { UserInfo } from '@memberjunction/core';
import { MJCredentialEntity } from '@memberjunction/core-entities';
import type { AICredentialScope } from '@memberjunction/ai';

import {
    RunComputerUseParams,
    DomainAuthBinding,
} from '@memberjunction/computer-use';
import type { LogprobElementSelectorOptions } from '@memberjunction/computer-use';

// ─── Logprob Heal / Local Safety Target ──────────────────────
/** Supported provider hints for resolving a logprob self-heal or local safety LLM. */
export type LogprobHealProvider = 'llamacpp' | 'ollama' | 'openai' | 'mj-model';

/**
 * Declarative target resolved by {@link MJComputerUseEngine} into a concrete
 * `BaseLLM` + model identifier for single-token logprob replay self-healing
 * and/or local `VetoOnlySafetyGate` log-odds scoring.
 */
export interface LogprobHealTarget {
    /** Model identifier (e.g. `'gemma-4-E2B-it-Q4_K_M'`, `'gemma4:e2b'`) or configured MJ `AI Models` Name. */
    Model?: string;
    /** Optional HTTP endpoint URL (e.g. `'http://127.0.0.1:8080/v1'` for `llama-server`, `'http://127.0.0.1:11434'` for Ollama). */
    Endpoint?: string;
    /** True when {@link Endpoint} came from trusted operator process env vars (rather than test JSON config). */
    EndpointFromEnv?: boolean;
    /** Optional provider override; auto-inferred from {@link Endpoint}, {@link Model}, and `AIEngine` when omitted. */
    Provider?: LogprobHealProvider;
    /** Optional explicit API key override for authenticated endpoints. */
    ApiKey?: string;
    /** Optional calibrated softmax probability, margin, and order-invariance settings. */
    Options?: LogprobElementSelectorOptions;
}

/** Select an active model by name or API name and optionally a vendor by name, ignoring case. */
export interface PromptModelOverride {
    Model: string;
    Vendor?: string;
}

// Generation keys match the existing serialized test configuration and prompt runner settings.
export interface PromptGeneration {
    temperature?: number; // case-violation-ok-legacy-back-compat: stored generation.temperature
    effortLevel?: number | string; // case-violation-ok-legacy-back-compat: stored generation.effortLevel
}

// ─── Prompt Entity Reference ──────────────────────────────────────
/**
 * Lightweight reference to an MJ AI Prompt entity.
 * At least one of PromptId or PromptName must be provided.
 *
 * Resolution happens inside MJComputerUseEngine.Run() — the engine
 * loads the full AIPromptEntityExtended from this ref, then uses it
 * for AIPromptRunner execution. This matches the ActionRef pattern
 * and keeps params serializable.
 */
export class PromptEntityRef {
    /** Prompt primary key. Takes precedence over PromptName if both set. */
    public PromptId?: string;
    /** Prompt name for lookup. Used if PromptId is not set. */
    public PromptName?: string;
}

// ─── Action Reference ─────────────────────────────────────────
/**
 * Identifies an MJ Action to expose as a tool to the controller LLM.
 * At least one of ActionId or ActionName must be provided.
 */
export class ActionRef {
    /** Action primary key. Takes precedence over ActionName if both set. */
    public ActionId?: string;
    /** Action name for lookup. Used if ActionId is not set. */
    public ActionName?: string;
}

// ─── MJ Run Params ────────────────────────────────────────────
/**
 * MJ-aware extension of RunComputerUseParams.
 *
 * Adds:
 * - Prompt entity references for controller and judge (resolved by engine, routed through AIPromptRunner)
 * - MJ Action references that get auto-wrapped as tools
 * - Context user for entity operations and audit logging
 * - Agent run ID for linking to the parent agent execution
 */
export class MJRunComputerUseParams extends RunComputerUseParams {
    /**
     * Reference to an MJ AI Prompt entity for the controller LLM.
     * When set, MJComputerUseEngine resolves this to a full AIPromptEntityExtended
     * and routes ExecuteControllerPrompt() through AIPromptRunner. This gives us:
     * - Template rendering (Nunjucks)
     * - Prompt run logging
     * - Model failover
     * - Token and cost tracking
     */
    public ControllerPromptRef?: PromptEntityRef;

    /**
     * Reference to an MJ AI Prompt entity for the judge LLM.
     * Same resolution and benefits as ControllerPromptRef.
     */
    public JudgePromptRef?: PromptEntityRef;

    /**
     * MJ Actions to expose as tools to the controller LLM.
     * Each action is auto-wrapped into a ComputerUseTool with:
     * - Schema derived from ActionParam metadata
     * - Handler that routes to ActionEngineBase.RunAction()
     */
    public Actions?: ActionRef[];

    /**
     * User context for all MJ entity operations.
     * Required on the server side for:
     * - Row-level security
     * - Permission checks
     * - Audit logging
     */
    public ContextUser?: UserInfo;

    /**
     * Parent agent run ID for linking prompt runs and media to the agent execution.
     * When set, all AIPromptRun records created during the run will have
     * their AgentRunID field set to this value.
     */
    public AgentRunId?: string;

    /**
     * Parent agent-run STEP ID under which to nest a child `Prompt` step per controller/judge prompt
     * this run executes. Requires {@link AgentRunId} to also be set. When both are present, the engine
     * creates a child `MJ: AI Agent Run Steps` row (ParentID = this) for each prompt — grouping the run's
     * many prompt runs under the single parent step the caller created for the goal. Absent this, prompt
     * runs are only linked to the run (via AgentRunId), not nested under a step.
     */
    public AgentRunStepID?: string;

    /**
     * Whether to persist each step's screenshot as an `MJ: AI Prompt Run Medias`
     * row (base64 PNG) during the run. Defaults to `true` (prior
     * behavior) when undefined. Set `false` for high-volume regression runs to
     * stop writing tens of GB of base64 into the SQL Server serving the app
     * under test — a direct contributor to mid-run render degradation.
     * Screenshots remain in the in-memory step history / run result regardless.
     */
    public PersistStepMedia?: boolean;

    /**
     * When `true`, forces `PersistStepMedia = false`, sets `OmitResultAndMessagesInRunLog = true`
     * on every controller, judge, and heal prompt call, and omits raw media from Action outputs (G7/G18).
     */
    public PrivateMode?: boolean;

    /**
     * When `true`, instructs `AIPromptRunner` to redact messages and outputs in `MJ: AI Prompt Runs` (G18).
     */
    public OmitResultAndMessagesInRunLog?: boolean;

    /**
     * When `true`, omits `FinalScreenshot` from Action output parameters (G7).
     */
    public OmitMediaInOutput?: boolean;

    /** Controller temperature and effort level (1–100 or a provider level such as "minimal"). */
    public ControllerGeneration?: PromptGeneration;

    /** Generation settings for the judge, including the replay verdict. */
    public JudgeGeneration?: PromptGeneration;

    /** Override model selection while retaining the stored controller prompt. */
    public ControllerPromptModelOverride?: PromptModelOverride;
    /** Override model selection for the stored judge prompt. */
    public JudgePromptModelOverride?: PromptModelOverride;
    /** Override model selection for the stored replay self-heal prompt. */
    public HealPromptModelOverride?: PromptModelOverride;

    /**
     * Which credentials this run's controller, judge and heal prompts may spend — the calling agent
     * run's `CredentialScope`, forwarded onto each prompt's `AIPromptParams.CredentialScope`. Under
     * `'RuntimeOnly'` only {@link APIKeyResolver}'s answers count, so a vendor the run has no key for
     * is not a candidate. Absent means `'Any'`.
     */
    public CredentialScope?: AICredentialScope;

    /**
     * Declarative target resolved into `LogprobHeal` by {@link MJComputerUseEngine}
     * at `Run()` / `Replay()` time (supports local `llama-server`, Ollama, OpenAI,
     * or any configured MJ `AI Model` name). Ignored if `LogprobHeal` is already set.
     */
    public LogprobHealTarget?: LogprobHealTarget;

    /**
     * Enable the opt-in {@link VetoOnlySafetyGate} for this run.
     * Resolved into `VetoSafetyGate` by {@link MJComputerUseEngine} (reusing any
     * resolved local LLM for yes/no log-odds when configured, or running
     * deterministic risky-dialog + prompt-injection gating alone).
     */
    public VetoSafetyEnabled?: boolean;

    /** Optional `log P(yes) - log P(no)` threshold for `VetoOnlySafetyGate` (default `-1.5`). */
    public VetoLogOddsThreshold?: number;

    /**
     * When `true`, `VetoOnlySafetyGate` vetoes actions if the configured safety LLM call
     * fails or times out instead of degrading to allow. Default: `false`.
     */
    public VetoFailClosedOnLLMError?: boolean;

    /**
     * Optional model target used solely for `VetoOnlySafetyGate` yes/no log-odds when
     * `VetoSafetyEnabled` is true without `LogprobHealTarget`.
     */
    public SafetyModelTarget?: LogprobHealTarget;
}

// ─── MJ Domain Auth Binding ──────────────────────────────────
/**
 * MJ-aware auth binding that can resolve from MJ Credentials.
 *
 * Either Method OR Credential must be provided, not both.
 * When Credential is provided, MJComputerUseEngine resolves the
 * credential's CredentialType and auto-maps to the correct AuthMethod:
 *
 * | CredentialType Name            | Maps to              |
 * |-------------------------------|----------------------|
 * | API Key                       | APIKeyHeaderAuthMethod |
 * | Basic Auth                    | BasicAuthMethod       |
 * | OAuth2 Client Credentials     | OAuthClientCredentialsAuthMethod |
 * | API Key with Endpoint         | BearerTokenAuthMethod |
 *
 * The Credential's encrypted Values field is decrypted server-side
 * automatically by MJ's field-level encryption when the entity loads.
 */
export class MJDomainAuthBinding extends DomainAuthBinding {
    /**
     * Alternative to Method: resolve auth from an MJ MJCredentialEntity.
     * Uses the actual MJCredentialEntity from @memberjunction/core-entities.
     * If Credential is set, Method is ignored.
     */
    public Credential?: MJCredentialEntity;
}
