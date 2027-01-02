import { IndexByUUID, MJGlobal, RegisterClass, UUIDsEqual } from '@memberjunction/global';
import { LogError, LogStatus, RunView, UserInfo } from '@memberjunction/core';
import { AgentRunLifecycleOutcome, AssertAgentPrivacyCompliance, BaseAgent } from '@memberjunction/ai-agents';
import { TemplateEngineServer } from '@memberjunction/templates';
import { CredentialEngine } from '@memberjunction/credentials';
import {
    AIPromptParams,
    AIPromptRunResult,
    BaseAgentNextStep,
    ChildPromptParam,
    ExecuteAgentParams,
    GetPromptRunLogEntityObject,
    MJAIAgentRunStepEntityExtended,
    MJAIPromptRunEntityExtended,
    ResolvePromptRunUserID,
} from '@memberjunction/ai-core-plus';
import { ChatResult, ModelUsage } from '@memberjunction/ai';
import {
    MJAIAgentTypeEntity,
    MJAIAgentHarnessEntity,
    MJAIAgentCredentialEntity,
    MJCredentialEntity,
} from '@memberjunction/core-entities';
import { BaseHarnessAdapter } from './adapters/BaseHarnessAdapter.js';
import {
    ApplyGitHubEnvironmentConventions,
    ExtractHarnessCredentialSecret,
    GetLocalCliLoginCommand,
    IsHarnessApiKeyEnvVar,
    NormalizeAntigravityEnvironment,
    ResolveDriverVendorFallbackEnvironment,
    ResolveEffectiveHarnessAuthMode,
    ScrubHarnessSecrets,
    StripHarnessApiKeyEnvironment,
} from './HarnessCredentialResolver.js';
import {
    DriverClassToHarnessPoolVendor,
    HarnessAccountLease,
    HarnessAccountPoolOptions,
    HarnessAccountPoolService,
} from './HarnessAccountPoolService.js';
import { ClassifyHarnessQuotaError } from './HarnessQuotaClassifier.js';
import { ISandboxProvider, SandboxConfig, SandboxCheckpointResult, SandboxHandle, SandboxWorkspaceOptions, WorkspaceKey } from './sandbox/ISandboxProvider.js';
import { LocalDirectorySandboxProvider } from './sandbox/LocalDirectorySandboxProvider.js';
import { DockerSandboxProvider } from './sandbox/DockerSandboxProvider.js';
import { CloudSandboxProvider } from './sandbox/CloudSandboxProvider.js';
import { SubstrateSandboxProvider } from './sandbox/SubstrateSandboxProvider.js';
import { SUBSTRATE_SECRET_PLACEHOLDER } from './substrate/SubstrateControlClient.js';
import {
    CloudSandboxOptions,
    SubstrateSandboxOptions,
    HarnessAccountPoolExecutionOptions,
    HarnessActivityHeartbeatCallback,
    HarnessActivityHeartbeatInfo,
    HarnessAuthMode,
    HarnessPoolVendor,
    HarnessRunConfig,
    HarnessSessionConfig,
    HarnessTurnEvent,
    HarnessTurnLimits,
    HarnessTurnResult,
    HarnessWorkspaceScope,
    HarnessNetworkPolicy,
    HarnessPosture,
    HarnessPermissionPolicy,
    HarnessSandboxProviderType,
} from './types.js';

/**
 * Conventional environment variable each harness reads its own credential from.
 *
 * Only used by the zero-config vendor-key fallback. Explicit rather than derived because writing a
 * key into the wrong variable name fails silently from MJ's side — the harness simply reports an
 * auth error much later, with nothing pointing back at the mapping.
 */
const HARNESS_CREDENTIAL_ENV_VARS: Record<string, string> = {
    ClaudeCodeCliAdapter: 'ANTHROPIC_API_KEY',
    ClaudeCodeCloudAdapter: 'ANTHROPIC_API_KEY',
    CodexAdapter: 'OPENAI_API_KEY',
    CodexCloudAdapter: 'OPENAI_API_KEY',
    GeminiCliAdapter: 'GEMINI_API_KEY',
    AntigravityCliAdapter: 'GEMINI_API_KEY',
    AntigravityCloudAdapter: 'GEMINI_API_KEY',
};

/**
 * Restated at the end of every turn input.
 *
 * Not redundant with the system prompt: a harness runs a full agentic loop inside its turn, so by
 * the time it finishes working, the instruction it saw at the start is many internal steps behind
 * it. Restating costs a few tokens; the alternative is a malformed-response retry, which costs a
 * whole turn.
 */
const TURN_END_CONTRACT = [
    '---',
    'END OF TURN REQUIREMENT (this overrides any inclination to reply conversationally):',
    'Respond with ONLY a single raw JSON object matching the response format you were given.',
    'No prose, no markdown fences, no narration before or after. If the work is complete, say so',
    'INSIDE the JSON. If you cannot proceed, say that inside the JSON too.',
].join('\n');

/** Reasoning effort level passed to harnesses that support `--effort` (e.g. Antigravity CLI). */
export type HarnessReasoningEffort = 'low' | 'medium' | 'high';

interface EffortConfigurableHarnessAdapter {
    SetEffort(effort: HarnessReasoningEffort): void;
}

function isEffortConfigurableAdapter(
    adapter: BaseHarnessAdapter,
): adapter is BaseHarnessAdapter & EffortConfigurableHarnessAdapter {
    const candidate = adapter as Partial<EffortConfigurableHarnessAdapter>;
    return typeof candidate.SetEffort === 'function';
}

function normalizeHarnessEffort(value: string | number | null | undefined): HarnessReasoningEffort | undefined {
    if (value == null) {
        return undefined;
    }
    if (typeof value === 'number') {
        if (!Number.isFinite(value) || value <= 0) {
            return undefined;
        }
        if (value <= 33) return 'low';
        if (value <= 66) return 'medium';
        return 'high';
    }
    const normalized = value.trim().toLowerCase();
    if (!normalized) {
        return undefined;
    }
    if (normalized === 'low' || normalized === 'medium' || normalized === 'high') {
        return normalized;
    }
    if (normalized === 'xhigh' || normalized === 'max') {
        return 'high';
    }
    const numeric = Number(normalized);
    if (Number.isFinite(numeric)) {
        return normalizeHarnessEffort(numeric);
    }
    return undefined;
}

function toPersistedEffortNumber(value: string | number | null | undefined): number | undefined {
    if (value == null) {
        return undefined;
    }
    const rawNum = typeof value === 'number' ? value : Number(String(value).trim());
    if (typeof value !== 'boolean' && String(value).trim() !== '' && Number.isFinite(rawNum)) {
        return rawNum >= 1 && rawNum <= 100 ? Math.round(rawNum) : undefined;
    }
    const tier = normalizeHarnessEffort(value);
    if (tier === 'low') return 25;
    if (tier === 'medium') return 50;
    if (tier === 'high') return 100;
    return undefined;
}

/** Shape of the harness block inside `AIAgent.TypeConfiguration`. */
export interface HarnessAgentConfig {
    harnessName?: string;
    model?: string;
    effort?: HarnessReasoningEffort;
    authMode?: HarnessAuthMode;
    sandbox?: {
        provider?: HarnessSandboxProviderType;
        image?: string;
        workspaceScope?: HarnessWorkspaceScope;
        networkPolicy?: HarnessNetworkPolicy;
        allowedHosts?: string[];
        cloud?: CloudSandboxOptions;
        substrate?: SubstrateSandboxOptions;
        workspace?: SandboxWorkspaceOptions;
        concurrency?: SandboxConfig['Concurrency'];
    };
    mcpServerUrl?: string;
    mcpCredential?: string;
    posture?: HarnessPosture;
    permissions?: { allowedTools?: string[]; disallowedTools?: string[] };
    limits?: HarnessTurnLimits;
    accountPool?: HarnessAccountPoolExecutionOptions;
    cloudSandboxDefaults?: Record<string, unknown>;
    cloudHarnessTargets?: unknown[];
}

const KNOWN_HARNESS_CONFIG_KEYS: ReadonlySet<string> = new Set([
    'harnessName',
    'model',
    'effort',
    'authMode',
    'sandbox',
    'mcpServerUrl',
    'mcpCredential',
    'posture',
    'permissions',
    'limits',
    'accountPool',
    'cloudSandboxDefaults',
    'cloudHarnessTargets',
]);

/** Default maximum automatic cross-account failovers permitted within a single harness run. */
export const DEFAULT_MAX_ACCOUNT_SWITCHES_PER_RUN = 3;

/** Structured continuity details prepended when a run switches CLI accounts mid-run after quota exhaustion. */
export interface CrossAccountHandoffContext {
    previousSlotId: string;
    previousSlotLabel?: string;
    nextSlotId: string;
    nextSlotLabel?: string;
    reason: string;
    originalObjective: string;
    turnsCompleted: number;
    recentAssistantSummary: string;
}

/**
 * Formats the concise `[Cross-Account Continuity Handoff]` preamble prepended to the retry prompt
 * after a mid-run quota failover so the newly leased CLI account resumes cleanly without a vendor
 * `--resume` / `--conversation` session ID.
 */
export function BuildCrossAccountContinuityHandoff(context: CrossAccountHandoffContext): string {
    const prevDisplay = context.previousSlotLabel
        ? `${context.previousSlotLabel} (${context.previousSlotId})`
        : context.previousSlotId;
    const nextDisplay = context.nextSlotLabel
        ? `${context.nextSlotLabel} (${context.nextSlotId})`
        : context.nextSlotId;
    const objective = context.originalObjective.trim() || '(see conversation below)';
    const progress =
        context.recentAssistantSummary.trim() ||
        'No assistant text was recorded before the account switch.';

    return [
        '[Cross-Account Continuity Handoff]',
        `Account switch: ${prevDisplay} -> ${nextDisplay} (reason: ${context.reason}).`,
        'Previous vendor CLI session ID was intentionally cleared because sessions are account-scoped.',
        `Original objective: ${objective}`,
        `Turns completed before failover: ${context.turnsCompleted}`,
        `Recent assistant progress summary: ${progress}`,
        'IMPORTANT: Before making further changes, inspect `git status` and `git diff` in the shared working tree so you continue from already-completed edits without duplicating or undoing work.',
        '[/Cross-Account Continuity Handoff]',
    ].join('\n');
}

/**
 * Executes an MJ agent whose reasoning substrate is an external harness.
 *
 * ## The single seam
 *
 * `BaseAgent` already runs an iterate → decide → execute-steps → iterate loop where the "decide"
 * input is a prompt execution. This class overrides exactly one method — {@link executePrompt} — and
 * substitutes a harness turn for that prompt call. Everything else is untouched `BaseAgent`: the
 * loop, next-step validation, action and sub-agent execution, payload merging under ACLs, guardrail
 * checks between iterations, and run-step recording.
 *
 * That is worth stating precisely because it is the whole architectural bet. `executePrompt` is a
 * five-line protected method with a single call site, so substituting it changes what produces a
 * decision without changing anything about how decisions are validated or enforced.
 *
 * ## Accounting is not optional
 *
 * A harness turn must produce a real `AIPromptRun` row. Run totals are DERIVED — `calculateTokenStats`
 * sums `AIAgentRunStep.PromptRun` rollups — so a turn that records no prompt run contributes nothing,
 * and the run reports zero tokens and zero cost forever. Combined with the cost guardrail, that means
 * a runaway harness would never be interrupted: the ceiling would have nothing to compare against.
 *
 * `AIPromptRun.PromptID`, `.ModelID` and `.VendorID` are all NOT NULL, and every one is resolved to a
 * REAL catalog row rather than a placeholder — see {@link resolveAccountingIds}.
 */
/** Key inside `AIAgentRun.Data` JSON holding the latest confirmed Substrate sandbox checkpoint. */
export const SUBSTRATE_CHECKPOINT_RUN_DATA_KEY = '__substrateCheckpoint';
/** Separate run-data key for step-boundary checkpoints so completed runs never pollute feedback-resume lineage. */
export const SUBSTRATE_STEP_CHECKPOINT_RUN_DATA_KEY = '__substrateStepCheckpoint';

/** Key inside `AIAgentRun.Data` JSON recording a failed hibernation checkpoint transition. */
export const SUBSTRATE_CHECKPOINT_ERROR_RUN_DATA_KEY = '__substrateCheckpointError';

/** Persisted checkpoint reference attached to a resumable `AIAgentRun.Data` payload. */
export type SubstrateCheckpointReference = SandboxCheckpointResult;

/** Attaches a hibernation checkpoint error detail onto `AIAgentRun.Data` JSON for diagnostics. */
export function AttachSubstrateCheckpointErrorToRunData(
    existingDataJson: string | null | undefined,
    errorMessage: string,
): string {
    let base: Record<string, unknown> = {};
    if (existingDataJson) {
        try {
            const parsed = JSON.parse(existingDataJson) as unknown;
            if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
                base = { ...(parsed as Record<string, unknown>) };
            }
        } catch {
            // Replace malformed JSON cleanly.
        }
    }
    base[SUBSTRATE_CHECKPOINT_ERROR_RUN_DATA_KEY] = {
        Error: errorMessage,
        RecordedAt: new Date().toISOString(),
    };
    return JSON.stringify(base);
}

/** Attaches a confirmed {@link SubstrateCheckpointReference} onto `AIAgentRun.Data` JSON. */
export function AttachSubstrateCheckpointToRunData(
    existingDataJson: string | null | undefined,
    checkpoint: SubstrateCheckpointReference,
): string {
    let parsed: Record<string, unknown> = {};
    if (typeof existingDataJson === 'string' && existingDataJson.trim().length > 0) {
        try {
            const candidate = JSON.parse(existingDataJson) as unknown;
            if (candidate && typeof candidate === 'object' && !Array.isArray(candidate)) {
                parsed = { ...(candidate as Record<string, unknown>) };
            }
        } catch {
            // Preserve valid JSON output even if prior Data was non-JSON.
        }
    }
    parsed[SUBSTRATE_CHECKPOINT_RUN_DATA_KEY] = checkpoint;
    return JSON.stringify(parsed);
}

/** Extracts a persisted {@link SubstrateCheckpointReference} from `AIAgentRun.Data` JSON, if present. */
/** Removes `__substrateCheckpoint` from `AIAgentRun.Data` JSON once consumed by a waking continuation run. */
export function RemoveSubstrateCheckpointFromRunData(
    existingDataJson: string | null | undefined,
): string | null {
    if (!existingDataJson) {
        return existingDataJson ?? null;
    }
    try {
        const parsed = JSON.parse(existingDataJson) as unknown;
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
            return existingDataJson;
        }
        const record = { ...(parsed as Record<string, unknown>) };
        if (!(SUBSTRATE_CHECKPOINT_RUN_DATA_KEY in record)) {
            return existingDataJson;
        }
        delete record[SUBSTRATE_CHECKPOINT_RUN_DATA_KEY];
        return JSON.stringify(record);
    } catch {
        return existingDataJson;
    }
}

export function AttachSubstrateStepCheckpointToRunData(
    existingDataJson: string | null | undefined,
    checkpoint: SubstrateCheckpointReference,
): string {
    let base: Record<string, unknown> = {};
    if (typeof existingDataJson === 'string' && existingDataJson.trim().length > 0) {
        try {
            const parsed = JSON.parse(existingDataJson);
            if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
                base = parsed as Record<string, unknown>;
            }
        } catch {
            // Replace malformed JSON with structured object containing the step checkpoint.
        }
    }
    return JSON.stringify({
        ...base,
        [SUBSTRATE_STEP_CHECKPOINT_RUN_DATA_KEY]: checkpoint,
    });
}

export function ExtractSubstrateCheckpointFromRunData(
    dataJson: string | null | undefined,
): SubstrateCheckpointReference | null {
    if (typeof dataJson !== 'string' || dataJson.trim().length === 0) {
        return null;
    }
    try {
        const parsed = JSON.parse(dataJson) as Record<string, unknown>;
        const raw = parsed?.[SUBSTRATE_CHECKPOINT_RUN_DATA_KEY];
        if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
            return null;
        }
        const rec = raw as Record<string, unknown>;
        if (
            typeof rec.Atespace === 'string' &&
            typeof rec.ActorName === 'string' &&
            typeof rec.TagName === 'string' &&
            typeof rec.Revision === 'number' &&
            Number.isFinite(rec.Revision) &&
            typeof rec.CreatedAt === 'string'
        ) {
            const out: SubstrateCheckpointReference = {
                Atespace: rec.Atespace,
                ActorName: rec.ActorName,
                TagName: rec.TagName,
                Revision: rec.Revision,
                CreatedAt: rec.CreatedAt,
            };
            if (typeof rec.Generation === 'number' && Number.isFinite(rec.Generation)) {
                out.Generation = rec.Generation;
            }
            if (typeof rec.OriginalEphemeral === 'boolean') {
                out.OriginalEphemeral = rec.OriginalEphemeral;
            }
            if (rec.OriginalScope === 'run' || rec.OriginalScope === 'agent' || rec.OriginalScope === 'agent-user') {
                out.OriginalScope = rec.OriginalScope;
            }
            if (typeof rec.ActorUid === 'string') {
                out.ActorUid = rec.ActorUid;
            }
            if (typeof rec.ActorVersion === 'number' && Number.isFinite(rec.ActorVersion) && Number.isInteger(rec.ActorVersion)) {
                out.ActorVersion = rec.ActorVersion;
            } else if (typeof rec.ActorVersion === 'string' && /^-?\d+$/.test(rec.ActorVersion.trim())) {
                out.ActorVersion = rec.ActorVersion.trim();
            }
            if (typeof rec.IsFork === 'boolean') {
                out.IsFork = rec.IsFork;
            }
            if (typeof rec.SourceTagAtespace === 'string') {
                out.SourceTagAtespace = rec.SourceTagAtespace;
            }
            if (typeof rec.SourceTagName === 'string') {
                out.SourceTagName = rec.SourceTagName;
            }
            if (typeof rec.ForkTagRefId === 'string') {
                out.ForkTagRefId = rec.ForkTagRefId;
            }
            return out;
        }
    } catch {
        return null;
    }
    return null;
}

@RegisterClass(BaseAgent, 'HarnessAgentType')

export class HarnessAgentBase extends BaseAgent {
    protected adapter: BaseHarnessAdapter | null = null;
    protected sandboxProvider: ISandboxProvider | null = null;
    protected sandboxHandle: SandboxHandle | null = null;
    protected lastSandboxCheckpointError: string | null = null;
    private pendingSupersededTagReclaim: (() => Promise<void>) | null = null;

    /** Latest sandbox hibernation/step checkpoint error encountered during this run, if any. */
    public get LastSandboxCheckpointError(): string | null {
        return this.lastSandboxCheckpointError;
    }
    protected harnessRow: MJAIAgentHarnessEntity | null = null;
    protected sessionEnvironment: Record<string, string> = {};
    protected baseSessionEnvironment: Record<string, string> = {};
    protected effectiveAuthMode: 'cli-login' | 'api-key' = 'api-key';
    protected configuredModel: string | undefined = undefined;
    protected configuredEffort: HarnessReasoningEffort | undefined = undefined;
    protected persistedEffortLevel: number | undefined = undefined;
    protected turnIndex = 0;
    protected activityHeartbeatCallback: HarnessActivityHeartbeatCallback | undefined = undefined;
    protected accountPoolOptionsOverride: HarnessAccountPoolExecutionOptions | undefined = undefined;
    protected activeAccountLease: HarnessAccountLease | null = null;
    protected activePoolVendor: HarnessPoolVendor | null = null;
    protected activePoolServiceOptions: HarnessAccountPoolOptions | undefined = undefined;
    protected triedAccountSlotIds: Set<string> = new Set();
    protected accountSwitchesThisRun = 0;
    protected lastSessionStartBaseConfig: Omit<HarnessSessionConfig, 'Environment' | 'ResumeSessionId'> | null = null;
    protected lastPermissionPolicy: HarnessPermissionPolicy | undefined = undefined;
    protected lastSystemPrompt: string | undefined = undefined;
    protected originalRunObjective: string | undefined = undefined;
    protected recentAssistantProgress: string[] = [];

    /**
     * Registers an optional callback invoked periodically while a harness turn emits live
     * activity, allowing callers to renew external run leases without polling.
     */
    public SetActivityHeartbeatCallback(callback: HarnessActivityHeartbeatCallback | undefined): void {
        this.activityHeartbeatCallback = callback;
    }

    /**
     * Configures per-run multi-account CLI subscription pool options (strategy, pinned slot,
     * max failover switches, or pool directory override).
     */
    public SetAccountPoolOptions(options: HarnessAccountPoolExecutionOptions | undefined): void {
        this.accountPoolOptionsOverride = options;
    }

    /** Returns the currently leased CLI subscription account slot, or `null` when pooling is inactive. */
    public get ActiveAccountLease(): HarnessAccountLease | null {
        return this.activeAccountLease;
    }

    /**
     * Substitutes a harness turn for the prompt call a Loop agent would make.
     *
     * The returned {@link AIPromptRunResult} is shaped exactly as `AIPromptRunner` would shape one,
     * because everything downstream — `DetermineNextStep`, the malformed-response retry machinery,
     * step recording — reads it without knowing or caring that a harness produced it.
     */
    protected override async executePrompt(promptParams: AIPromptParams): Promise<AIPromptRunResult> {
        const startTime = new Date();
        try {
            const config = this.readHarnessConfig();
            if (this.turnIndex === 0 || !this.adapter) {
                await this.startHarnessSession(promptParams);
            }
            this.turnIndex++;

            if (!this.originalRunObjective) {
                this.originalRunObjective = extractOriginalObjective(promptParams);
            }

            const isFirstTurn = this.turnIndex === 1;
            const poolOpts = this.resolveAccountPoolOptions(config);
            const poolServiceOpts = this.buildPoolServiceOptions(poolOpts);
            const maxSwitches = resolveMaxAccountSwitches(poolOpts?.maxAccountSwitchesPerRun);

            let input = await this.buildTurnInput(promptParams, isFirstTurn);
            let turn: HarnessTurnResult;

            while (true) {
                const baseHeartbeat = this.buildCombinedActivityHeartbeat(poolOpts, poolServiceOpts);
                const turnWaitId = `harness-turn:${this.turnIndex}`;
                this.suspendLivenessWatchdog(turnWaitId, 'harness-turn');
                try {
                    turn = await this.runTurn(input, {
                        limits: config.limits,
                        onActivityHeartbeat: async (info) => {
                            this.recordLivenessProgress('llm-stream-chunk', `harness-turn:${this.turnIndex}`);
                            await baseHeartbeat?.(info);
                        },
                        accountPool: poolOpts,
                    });
                } finally {
                    this.resumeLivenessWatchdog(turnWaitId);
                }

                const quotaCheck = turn.ErrorMessage ? ClassifyHarnessQuotaError(turn.ErrorMessage) : null;
                if (
                    quotaCheck?.isQuotaError &&
                    this.activeAccountLease &&
                    this.activePoolVendor &&
                    this.accountSwitchesThisRun < maxSwitches
                ) {
                    const switched = await this.tryFailoverToNextAccountSlot(
                        quotaCheck.reason,
                        quotaCheck.cooldownUntilIso,
                        promptParams,
                        config,
                        poolOpts,
                        poolServiceOpts,
                    );
                    if (switched) {
                        const rebuiltInput = await this.buildTurnInput(promptParams, true);
                        const handoff = BuildCrossAccountContinuityHandoff({
                            previousSlotId: switched.previousLease.slotId,
                            previousSlotLabel: switched.previousLease.slot.label,
                            nextSlotId: switched.nextLease.slotId,
                            nextSlotLabel: switched.nextLease.slot.label,
                            reason: quotaCheck.reason,
                            originalObjective: this.originalRunObjective ?? '',
                            turnsCompleted: Math.max(0, this.turnIndex - 1),
                            recentAssistantSummary: this.buildRecentAssistantSummary(),
                        });
                        input = `${handoff}\n\n${rebuiltInput}`;
                        continue;
                    }
                }
                break;
            }

            if (!turn.ErrorMessage && turn.RawText.trim()) {
                this.recordAssistantProgress(turn.RawText);
            }

            const promptRun = await this.recordPromptRun(promptParams, turn, startTime, input);
            this.persistExternalSessionId(turn.SessionId);
            if (turn.TimedOut || turn.Stalled) {
                await this.EndHarnessSession('failure');
            }

            return this.buildPromptResult(turn, promptRun, startTime);
        } catch (e) {
            const message = describeError(e);
            LogError(`Harness turn failed: ${message}`);
            return this.buildPromptResult(
                { RawText: '', InputTokens: 0, OutputTokens: 0, ErrorMessage: message },
                undefined,
                startTime,
            );
        }
    }

    /** Provisions the sandbox, resolves credentials, leases a CLI pool slot if applicable, and launches the session. */
    private async startHarnessSession(promptParams: AIPromptParams): Promise<void> {
        const contextUser = promptParams.contextUser;
        const config = this.readHarnessConfig();
        const harness = await this.loadHarnessRow(config.harnessName, contextUser);
        this.harnessRow = harness;

        const networkPolicy = config.sandbox?.networkPolicy ?? 'mcp-only';
        if (config.sandbox?.provider === 'docker' && networkPolicy === 'none' && isOutboundNetworkRequiredDriver(harness.DriverClass)) {
            throw new Error(
                `Harness '${harness.Name}' (${harness.DriverClass}) requires outbound API/network access and cannot run ` +
                    `with sandbox.provider='docker' and networkPolicy='none'.`,
            );
        }

        const resolvedWorkspacePath = this.resolveWorkspacePathFromConfig(config, promptParams);
        const key: WorkspaceKey = {
            Scope: config.sandbox?.workspaceScope ?? 'agent-user',
            AgentId: this._agentRunAgentId(),
            UserId: contextUser?.ID,
            RunId: this._agentRunId(),
        };
        const persistedCheckpoint = ExtractSubstrateCheckpointFromRunData(this.AgentRun?.Data);

        let provisionedInThisCall = false;
        let provider = this.sandboxProvider;
        let handle = this.sandboxHandle;
        if (!provider || !handle) {
            provider = this.createSandboxProvider(config);
            this.sandboxProvider = provider;
            try {
                handle = await provider.Provision(key, {
                    provider: config.sandbox?.provider,
                    NetworkPolicy: networkPolicy,
                    Image: config.sandbox?.image,
                    cloud: config.sandbox?.cloud,
                    substrate: config.sandbox?.substrate,
                    Concurrency: config.sandbox?.concurrency,
                    ResumeCheckpoint: persistedCheckpoint ?? undefined,
                    SourceSnapshotTag: persistedCheckpoint?.TagName,
                    workspace: config.sandbox?.workspace,
                    resolvedWorkspacePath,
                    resolvedAdditionalDirectories: config.sandbox?.workspace?.additionalDirectories,
                    AbortSignal: promptParams.cancellationToken,
                });
                this.sandboxHandle = handle;
                provisionedInThisCall = true;
            } catch (provisionErr) {
                this.sandboxProvider = null;
                this.sandboxHandle = null;
                this.adapter = null;
                throw provisionErr;
            }
        }

        try {
            // Consume inherited checkpoint once so normal completion does not leave a stale tag.
            if (provisionedInThisCall && persistedCheckpoint && this.AgentRun) {
                this.AgentRun.Data = RemoveSubstrateCheckpointFromRunData(this.AgentRun.Data);
            }

            const baseEnvironment = await this.resolveGrantedEnvironment(contextUser, config);
            this.baseSessionEnvironment = { ...baseEnvironment };

            const poolOpts = this.resolveAccountPoolOptions(config);
            const poolServiceOpts = this.buildPoolServiceOptions(poolOpts);
            this.activePoolServiceOptions = poolServiceOpts;
            const vendor = DriverClassToHarnessPoolVendor(harness.DriverClass);
            const effectiveEnvironment = await this.acquireInitialAccountLeaseIfApplicable(
                vendor,
                baseEnvironment,
                poolOpts,
                poolServiceOpts,
            );
            this.sessionEnvironment = effectiveEnvironment;

            const nextAdapter = this.resolveAdapter(harness);
            this.adapter = nextAdapter;
            const policy = this.resolvePermissionPolicy(config);
            this.lastPermissionPolicy = policy;
            nextAdapter.ApplyPermissionPolicy(policy);
            this.warnOnUnenforceablePolicy(harness.Name, policy);

            const resumeSessionId = await this.findResumableSession(harness, key.Scope, contextUser);
            const mcpBinding = this.resolveMcpSessionEndpoint(config);
            const resolvedModel =
                config.model?.trim() ||
                harness.DefaultModel?.trim() ||
                undefined;
            const resolvedEffort =
                normalizeHarnessEffort(config.effort) ??
                normalizeHarnessEffort(promptParams.effortLevel) ??
                normalizeHarnessEffort(promptParams.prompt?.EffortLevel);
            this.configuredModel = resolvedModel;
            this.configuredEffort = resolvedEffort;
            this.persistedEffortLevel =
                toPersistedEffortNumber(config.effort) ??
                toPersistedEffortNumber(promptParams.effortLevel) ??
                toPersistedEffortNumber(promptParams.prompt?.EffortLevel);

            if (resolvedEffort && isEffortConfigurableAdapter(nextAdapter)) {
                nextAdapter.SetEffort(resolvedEffort);
            }

            const baseStartConfig: Omit<HarnessSessionConfig, 'Environment' | 'ResumeSessionId'> = {
                PermissionPolicy: policy,
                Executor: handle.Executor,
                WorkspacePath: handle.WorkspacePath,
                AdditionalDirectories:
                    handle.AdditionalDirectories ?? config.sandbox?.workspace?.additionalDirectories,
                AuthMode: this.effectiveAuthMode,
                McpServerUrl: mcpBinding.mcpServerUrl,
                McpCredential: mcpBinding.mcpCredential,
                Model: resolvedModel,
                CancellationToken: promptParams.cancellationToken,
                CloudOptions: config.sandbox?.cloud,
                SandboxMetadata: handle.Metadata,
            };
            this.lastSessionStartBaseConfig = baseStartConfig;

            await nextAdapter.StartSession({
                ...baseStartConfig,
                ResumeSessionId: resumeSessionId,
                Environment: effectiveEnvironment,
            });
        } catch (err) {
            if (this.activeAccountLease) {
                this.triedAccountSlotIds.delete(this.activeAccountLease.slotId);
            }
            this.releaseActiveAccountLease();
            this.adapter = null;
            this.lastSessionStartBaseConfig = null;
            this.sessionEnvironment = {};
            this.baseSessionEnvironment = {};
            this.activePoolVendor = null;
            this.activePoolServiceOptions = undefined;
            // A sandbox resumed from a checkpoint stays attached: a retry reuses it, or finalizeRun finalizes it.
            if (provisionedInThisCall && !persistedCheckpoint) {
                this.sandboxHandle = null;
                this.sandboxProvider = null;
                try {
                    await provider.Finalize(handle, 'failure');
                } catch (finalizeErr) {
                    LogError(`Failed finalizing sandbox after startup error: ${describeError(finalizeErr)}`);
                    if (provider.ReleaseLease) {
                        await provider.ReleaseLease(handle);
                    }
                }
            }
            throw err;
        }

        const authModeLabel =
            this.effectiveAuthMode === 'cli-login' ? 'cli-login (subscription)' : 'api-key';
        const slotSummary = this.activeAccountLease
            ? ` accountSlot=${this.activeAccountLease.slotId} (${this.activeAccountLease.strategyUsed})`
            : '';
        LogStatus(
            `Harness session started for '${harness.Name}' (${harness.DriverClass}) ` +
                `authMode=${authModeLabel}${slotSummary}` +
                `${this.configuredModel ? ` model=${this.configuredModel}` : ''}` +
                `${this.configuredEffort ? ` effort=${this.configuredEffort}` : ''}`,
        );
    }

    /**
     * Acquires an account pool lease when running in `cli-login` mode on a pooled CLI vendor and
     * merges `lease.envOverrides` into the spawn environment while preserving API-key stripping.
     */
    private async acquireInitialAccountLeaseIfApplicable(
        vendor: HarnessPoolVendor | null,
        baseEnvironment: Record<string, string>,
        poolOpts: HarnessAccountPoolExecutionOptions | undefined,
        poolServiceOpts: HarnessAccountPoolOptions | undefined,
    ): Promise<Record<string, string>> {
        if (this.effectiveAuthMode !== 'cli-login' || !vendor || poolOpts?.enabled === false) {
            return { ...baseEnvironment };
        }

        const poolService = HarnessAccountPoolService.Instance;
        const lease = await poolService.AcquireSlotLeaseAsync(
            {
                vendor,
                strategy: poolOpts?.strategy,
                slotId: poolOpts?.slotId,
                ownerLabel: this.buildLeaseOwnerLabel(),
                ttlMs: poolOpts?.leaseTtlMs,
                excludeSlotIds: [...this.triedAccountSlotIds],
            },
            poolServiceOpts,
        );

        if (!lease) {
            if (poolOpts?.slotId) {
                throw new Error(
                    `Requested CLI account slot '${poolOpts.slotId}' for vendor '${vendor}' is unavailable ` +
                        `(missing, disabled, unauthenticated, or in cooldown).`,
                );
            }
            const vendorSlots = poolService.ListSlots({ vendor }, poolServiceOpts);
            const authenticatedEnabled = vendorSlots.filter((s) => s.enabled && s.authenticated);
            if (authenticatedEnabled.length > 0 && authenticatedEnabled.every((s) => s.inCooldown)) {
                const soonest = authenticatedEnabled
                    .map((s) => s.cooldownUntilIso)
                    .filter((v): v is string => typeof v === 'string')
                    .sort()[0];
                throw new Error(
                    `All ${authenticatedEnabled.length} CLI subscription account slot(s) for '${vendor}' ` +
                        `are currently in quota cooldown${soonest ? ` (earliest reset: ${soonest})` : ''}.`,
                );
            }
            return { ...baseEnvironment };
        }

        this.activeAccountLease = lease;
        this.activePoolVendor = vendor;
        this.triedAccountSlotIds.add(lease.slotId);

        const mergedEnv: Record<string, string> = {
            ...baseEnvironment,
            ...lease.envOverrides,
        };
        StripHarnessApiKeyEnvironment(mergedEnv);
        return mergedEnv;
    }

    /**
     * Marks the exhausted account slot in cooldown, releases its lease, acquires the next healthy
     * slot for the same vendor, clears `ExternalSessionID`, and restarts the adapter session cleanly.
     */
    protected async tryFailoverToNextAccountSlot(
        reason: string,
        cooldownUntilIso: string | undefined,
        _promptParams: AIPromptParams,
        config: HarnessAgentConfig,
        poolOpts: HarnessAccountPoolExecutionOptions | undefined,
        poolServiceOpts: HarnessAccountPoolOptions | undefined,
    ): Promise<{ previousLease: HarnessAccountLease; nextLease: HarnessAccountLease } | null> {
        const previousLease = this.activeAccountLease;
        const vendor = this.activePoolVendor;
        if (!previousLease || !vendor) {
            return null;
        }

        const poolService = HarnessAccountPoolService.Instance;
        await poolService.MarkSlotCooldownAsync(previousLease.slotId, reason, cooldownUntilIso, poolServiceOpts);
        poolService.ReleaseSlotLease(previousLease.leaseId, poolServiceOpts);
        this.activeAccountLease = null;

        const nextLease = await poolService.AcquireSlotLeaseAsync(
            {
                vendor,
                strategy: poolOpts?.strategy,
                ownerLabel: this.buildLeaseOwnerLabel(),
                ttlMs: poolOpts?.leaseTtlMs,
                excludeSlotIds: [...this.triedAccountSlotIds],
            },
            poolServiceOpts,
        );

        if (!nextLease) {
            LogStatus(
                `CLI account slot '${previousLease.slotId}' (${vendor}) entered cooldown (${reason}); ` +
                    `no additional healthy slots are available for failover.`,
            );
            return null;
        }

        this.accountSwitchesThisRun++;
        this.activeAccountLease = nextLease;
        this.triedAccountSlotIds.add(nextLease.slotId);

        // CRITICAL: Vendor CLI --resume / --conversation IDs are bound to the previous account's
        // config dir / server session and must be cleared before starting on the new account.
        this.clearExternalSessionId();

        try {
            await this.restartAdapterForAccountSwitch(nextLease, config);
        } catch (err) {
            this.releaseActiveAccountLease();
            this.triedAccountSlotIds.delete(nextLease.slotId);
            this.accountSwitchesThisRun = Math.max(0, this.accountSwitchesThisRun - 1);
            // The next session is new, so its first turn carries the system prompt.
            this.turnIndex = 0;
            throw err;
        }

        LogStatus(
            `Cross-account failover (${this.accountSwitchesThisRun}): switched '${vendor}' ` +
                `from '${previousLease.slotId}' -> '${nextLease.slotId}' after quota/rate-limit error (${reason}).`,
        );

        return { previousLease, nextLease };
    }

    /**
     * Tears down the previous account's adapter session and starts a clean session on the newly
     * leased account slot with `ResumeSessionId: undefined` and stripped API keys.
     */
    protected async restartAdapterForAccountSwitch(
        nextLease: HarnessAccountLease,
        _config: HarnessAgentConfig,
    ): Promise<void> {
        const previousAdapter = this.adapter;
        this.adapter = null;
        try {
            await previousAdapter?.EndSession();
        } catch (err) {
            LogError(`Failed ending adapter session prior to account failover: ${describeError(err)}`);
        }

        const nextEnv: Record<string, string> = {
            ...this.baseSessionEnvironment,
            ...nextLease.envOverrides,
        };
        StripHarnessApiKeyEnvironment(nextEnv);
        this.sessionEnvironment = nextEnv;

        let nextAdapter: BaseHarnessAdapter | null = previousAdapter;
        if (!nextAdapter && this.harnessRow) {
            nextAdapter = this.resolveAdapter(this.harnessRow);
        } else if (this.harnessRow) {
            try {
                nextAdapter = this.resolveAdapter(this.harnessRow);
            } catch {
                // Keep existing adapter instance when directly injected in tests
            }
        }

        if (!nextAdapter) {
            return;
        }

        if (this.lastPermissionPolicy) {
            nextAdapter.ApplyPermissionPolicy(this.lastPermissionPolicy);
        }
        if (this.configuredEffort && isEffortConfigurableAdapter(nextAdapter)) {
            nextAdapter.SetEffort(this.configuredEffort);
        }
        if (this.lastSystemPrompt) {
            nextAdapter.SetSystemPrompt(this.lastSystemPrompt);
        }

        const baseConfig = this.lastSessionStartBaseConfig;
        if (baseConfig) {
            await nextAdapter.StartSession({
                ...baseConfig,
                ResumeSessionId: undefined,
                Environment: nextEnv,
            });
        }
        this.adapter = nextAdapter;
    }

    private buildCombinedActivityHeartbeat(
        poolOpts: HarnessAccountPoolExecutionOptions | undefined,
        poolServiceOpts: HarnessAccountPoolOptions | undefined,
    ): HarnessActivityHeartbeatCallback | undefined {
        const callerHeartbeat = this.resolveActivityHeartbeatCallback();
        if (!this.activeAccountLease && !callerHeartbeat) {
            return undefined;
        }
        return async (info: HarnessActivityHeartbeatInfo): Promise<void> => {
            if (this.activeAccountLease) {
                HarnessAccountPoolService.Instance.RenewSlotLease(
                    this.activeAccountLease.leaseId,
                    poolOpts?.leaseTtlMs,
                    poolServiceOpts,
                );
            }
            if (callerHeartbeat) {
                await callerHeartbeat(info);
            }
        };
    }

    private resolveAccountPoolOptions(
        config?: HarnessAgentConfig,
    ): HarnessAccountPoolExecutionOptions | undefined {
        const ctxCandidate = this._executeAgentParams()?.context?.accountPool;
        const fromContext =
            ctxCandidate && typeof ctxCandidate === 'object' && !Array.isArray(ctxCandidate)
                ? (ctxCandidate as HarnessAccountPoolExecutionOptions)
                : undefined;
        const fromConfig = config?.accountPool;
        const fromSetter = this.accountPoolOptionsOverride;
        if (!fromConfig && !fromContext && !fromSetter) {
            return undefined;
        }
        return {
            ...(fromConfig ?? {}),
            ...(fromContext ?? {}),
            ...(fromSetter ?? {}),
        };
    }

    private buildPoolServiceOptions(
        poolOpts: HarnessAccountPoolExecutionOptions | undefined,
    ): HarnessAccountPoolOptions | undefined {
        if (!poolOpts?.poolDir) {
            return undefined;
        }
        return { poolDir: poolOpts.poolDir };
    }

    private buildLeaseOwnerLabel(): string {
        const agentName = this.AgentRun?.Agent?.trim();
        const runId = this._agentRunId();
        return agentName ? `${agentName}:${runId}` : `harness-run:${runId}`;
    }

    private releaseActiveAccountLease(): void {
        const lease = this.activeAccountLease;
        if (!lease) {
            return;
        }
        this.activeAccountLease = null;
        try {
            HarnessAccountPoolService.Instance.ReleaseSlotLease(
                lease.leaseId,
                this.activePoolServiceOptions,
            );
        } catch (err) {
            LogError(`Failed releasing CLI account lease '${lease.leaseId}': ${describeError(err)}`);
        }
    }

    private recordAssistantProgress(text: string): void {
        const cleaned = text.replace(/\s+/g, ' ').trim();
        if (!cleaned) {
            return;
        }
        const clipped = cleaned.length > 320 ? `${cleaned.slice(0, 317)}...` : cleaned;
        this.recentAssistantProgress.push(clipped);
        while (this.recentAssistantProgress.length > 5) {
            this.recentAssistantProgress.shift();
        }
    }

    private buildRecentAssistantSummary(): string {
        if (this.recentAssistantProgress.length === 0) {
            return '';
        }
        const joined = this.recentAssistantProgress.join(' | ');
        return joined.length > 900 ? `...${joined.slice(joined.length - 897)}` : joined;
    }

    protected clearExternalSessionId(): void {
        if (this.AgentRun) {
            this.AgentRun.ExternalSessionID = null;
        }
    }

    /**
     * Resolves what the agent may do inside its sandbox.
     *
     * Defaults to `strict` when unset — the safe direction. An agent that has never been given a
     * posture should be unable to mutate anything, rather than inheriting whatever the harness does
     * by default, which for a coding agent is a great deal.
     */
    private resolvePermissionPolicy(config: HarnessAgentConfig): HarnessPermissionPolicy {
        return {
            Posture: config.posture ?? 'strict',
            AllowedTools: config.permissions?.allowedTools,
            DisallowedTools: config.permissions?.disallowedTools,
        };
    }

    /**
     * Says out loud when a configured policy will not actually be enforced.
     *
     * Two distinct gaps, previously conflated behind one `PermissionHooks` check — which is why four
     * adapters could ignore a policy entirely while the runtime warned about something else:
     *
     * 1. **`PermissionPolicy: false`** — the adapter never translated the policy into harness flags.
     *    The posture and allow/deny lists are inert; the harness runs on its own defaults. This is
     *    the serious one, because the agent's metadata reads as though something is gated.
     * 2. **`PermissionHooks: false` under `strict`** — the policy applies, but there is no channel to
     *    route an approval through, so anything requiring one is denied rather than escalated.
     *
     * Warn, don't fail. Refusing the run would take every adapter without a verified flag vocabulary
     * offline, and an unenforced policy on a properly-provisioned sandbox is still contained by the
     * sandbox. What is not acceptable is the operator not knowing which situation they are in.
     */
    private warnOnUnenforceablePolicy(harnessName: string, policy: HarnessPermissionPolicy): void {
        const capabilities = this.adapter?.Capabilities;
        const policyWasConfigured =
            policy.Posture !== 'strict' ||
            (policy.AllowedTools?.length ?? 0) > 0 ||
            (policy.DisallowedTools?.length ?? 0) > 0;

        if (!capabilities?.PermissionPolicy) {
            LogError(
                `Harness '${harnessName}': its adapter does not apply MJ permission policies ` +
                    `(CapabilitySettings.PermissionPolicy is not true), so the ` +
                    `'${policy.Posture}' posture and any allow/deny lists are NOT enforced. The ` +
                    `harness runs on its own defaults — rely on the sandbox provider for containment.` +
                    (policyWasConfigured ? ' A policy IS configured on this agent and is being ignored.' : ''),
            );
            return;
        }

        if (policy.Posture === 'strict' && !capabilities.PermissionHooks) {
            LogStatus(
                `Harness '${harnessName}' is set to STRICT posture but its adapter reports no ` +
                    `permission hooks. The harness's own prompts have nowhere to go headlessly, so ` +
                    `mutating tool calls will simply be denied rather than routed for approval.`,
            );
        }
    }

    /**
     * Finds a prior harness session this run can continue, if the adapter can use one.
     *
     * ## Why this is worth doing
     *
     * Without it, every message in a conversation opens a COLD session and MJ replays the whole
     * history into it. Measured on two consecutive messages in one conversation: the second cost
     * $0.0448 against the first's $0.0155 — nearly 3x, spent entirely on re-reading context the
     * harness had already been told once.
     *
     * ## Three gates, each guarding a different way this goes wrong
     *
     * 1. `SessionResume` capability — a harness that cannot resume must keep replaying. Offering a
     *    session id to an adapter that ignores it is harmless; ASSUMING it resumed is not, which is
     *    why the outcome is reported back rather than inferred.
     * 2. Workspace scope must be durable. Harnesses key their session store by working directory, so
     *    a `run`-scoped workspace is a new directory every time and the session would never be
     *    found. Gating here keeps the failure at "no resume" rather than a silent miss.
     * 3. Same conversation. That is the continuity boundary users already understand — a time-based
     *    cache would expire while someone is at lunch and, worse, leak stale context into an
     *    unrelated new conversation.
     */
    private async findResumableSession(
        harness: MJAIAgentHarnessEntity,
        scope: HarnessWorkspaceScope,
        contextUser?: UserInfo,
    ): Promise<string | undefined> {
        if (!this.adapter?.Capabilities?.SessionResume) {
            return undefined;
        }
        // When AgentWake resumes an existing run with ExternalSessionID already populated on _agentRun,
        // prefer that exact session ID directly before querying conversation history.
        const currentRunSessionId = this._agentRunExternalSessionId();
        if (currentRunSessionId) {
            LogStatus(`Resuming in-flight harness session ${currentRunSessionId} for '${harness.Name}'.`);
            return currentRunSessionId;
        }
        // Local CLI harnesses key their session store by directory path, so 'run' scope cannot resume;
        // cloud harnesses store sessions remotely by ID and can resume regardless of workspace scope.
        if (scope === 'run' && !this.adapter.Capabilities.SupportsCloudExecution) {
            return undefined;
        }
        const conversationId = this._agentRunConversationId();
        if (!conversationId) {
            return undefined;
        }
        try {
            const rv = new RunView();
            const result = await rv.RunView<{ ExternalSessionID: string }>(
                {
                    EntityName: 'MJ: AI Agent Runs',
                    Fields: ['ExternalSessionID'],
                    ExtraFilter:
                        `AgentID='${this._agentRunAgentId()}' AND ConversationID='${conversationId}' ` +
                        `AND ExternalSessionID IS NOT NULL`,
                    OrderBy: '__mj_CreatedAt DESC',
                    MaxRows: 1,
                    SkipTotalRowCount: true,
                    ResultType: 'simple',
                },
                contextUser,
            );
            if (!result.Success) {
                LogError(`Failed to look up a resumable harness session: ${result.ErrorMessage}`);
                return undefined;
            }
            const sessionId = result.Results?.[0]?.ExternalSessionID;
            if (sessionId) {
                LogStatus(`Resuming harness session ${sessionId} for '${harness.Name}'.`);
            }
            return sessionId;
        } catch (e) {
            LogError(`Failed to look up a resumable harness session: ${describeError(e)}`);
            return undefined;
        }
    }

    /**
     * Accumulates one turn's event stream into a single result, enforcing optional wall-clock
     * bounds, rolling inactivity watchdogs, repeated tool-call loop detection, and live activity
     * heartbeat callbacks.
     */
    protected async runTurn(
        input: string,
        configOrMaxWallClock?: number | HarnessRunConfig,
    ): Promise<HarnessTurnResult> {
        const adapter = this.adapter!;
        const turn: HarnessTurnResult = { RawText: '', InputTokens: 0, OutputTokens: 0 };

        const runConfig: HarnessRunConfig =
            typeof configOrMaxWallClock === 'number'
                ? { limits: { maxWallClockSeconds: configOrMaxWallClock } }
                : (configOrMaxWallClock ?? {});
        const limits = runConfig.limits;
        const maxWallClockSeconds = limits?.maxWallClockSeconds;
        const maxIdleSeconds = limits?.maxIdleSeconds;
        const maxConsecutiveIdenticalToolCalls = limits?.maxConsecutiveIdenticalToolCalls;
        const heartbeatIntervalMs = resolveHeartbeatIntervalMs(limits?.heartbeatIntervalSeconds);
        const onActivityHeartbeat = runConfig.onActivityHeartbeat ?? this.resolveActivityHeartbeatCallback();

        let aborted = false;
        let timedOut = false;
        let stalled = false;
        let stallReason: string | undefined;
        let lastEventType: string | undefined;
        let wallClockHandle: ReturnType<typeof setTimeout> | undefined;
        let idleHandle: ReturnType<typeof setTimeout> | undefined;
        let endSessionPromise: Promise<void> | undefined;
        let resolveAbort: ((signal: TurnAbortSignal) => void) | null = null;
        const abortPromise = new Promise<TurnAbortSignal>((resolve) => {
            resolveAbort = resolve;
        });

        const clearTimers = (): void => {
            if (wallClockHandle !== undefined) {
                clearTimeout(wallClockHandle);
                wallClockHandle = undefined;
            }
            if (idleHandle !== undefined) {
                clearTimeout(idleHandle);
                idleHandle = undefined;
            }
        };

        const triggerAbort = (reasonLabel: string): void => {
            if (aborted) {
                return;
            }
            aborted = true;
            clearTimers();
            endSessionPromise = adapter.EndSession().catch((err) => {
                LogError(`Failed terminating ${reasonLabel} harness session: ${describeError(err)}`);
            });
            if (resolveAbort) {
                const resolve = resolveAbort;
                resolveAbort = null;
                resolve(ABORT_SENTINEL);
            }
        };

        if (
            typeof maxWallClockSeconds === 'number' &&
            Number.isFinite(maxWallClockSeconds) &&
            maxWallClockSeconds > 0
        ) {
            wallClockHandle = setTimeout(() => {
                if (aborted) {
                    return;
                }
                timedOut = true;
                triggerAbort('timed-out');
            }, maxWallClockSeconds * 1000);
        }

        const hasIdleLimit =
            typeof maxIdleSeconds === 'number' &&
            Number.isFinite(maxIdleSeconds) &&
            maxIdleSeconds > 0;

        const resetIdleTimer = (): void => {
            if (idleHandle !== undefined) {
                clearTimeout(idleHandle);
                idleHandle = undefined;
            }
            if (aborted || !hasIdleLimit) {
                return;
            }
            idleHandle = setTimeout(() => {
                if (aborted) {
                    return;
                }
                stalled = true;
                stallReason = buildIdleStallReason(
                    maxIdleSeconds,
                    lastEventType,
                    adapter.RecentOutputLines,
                );
                triggerAbort('stalled');
            }, maxIdleSeconds * 1000);
        };

        resetIdleTimer();

        const hasToolLoopLimit =
            typeof maxConsecutiveIdenticalToolCalls === 'number' &&
            Number.isFinite(maxConsecutiveIdenticalToolCalls) &&
            maxConsecutiveIdenticalToolCalls >= 1;
        let lastToolSignature: string | null = null;
        let consecutiveToolCount = 0;

        const turnStartMs = Date.now();
        let lastHeartbeatCallbackAt = 0;

        const iterator = adapter.RunTurn(input)[Symbol.asyncIterator]();
        let iteratorCompleted = false;

        try {
            while (!aborted) {
                const nextPromise = iterator.next();
                const nextResult = await Promise.race([nextPromise, abortPromise]);
                if (isAbortSentinel(nextResult)) {
                    void nextPromise.catch(() => undefined);
                    break;
                }
                if (nextResult.done) {
                    iteratorCompleted = true;
                    break;
                }
                if (aborted) {
                    break;
                }

                const event = nextResult.value;
                lastEventType = event.Type;
                const isTerminal = event.Type === 'turn-complete' || event.Type === 'session-error';

                if (isTerminal) {
                    if (idleHandle !== undefined) {
                        clearTimeout(idleHandle);
                        idleHandle = undefined;
                    }
                } else {
                    resetIdleTimer();
                    if (onActivityHeartbeat) {
                        const now = Date.now();
                        if (
                            lastHeartbeatCallbackAt === 0 ||
                            now - lastHeartbeatCallbackAt >= heartbeatIntervalMs
                        ) {
                            lastHeartbeatCallbackAt = now;
                            invokeActivityHeartbeat(onActivityHeartbeat, {
                                ElapsedMs: Math.max(0, now - turnStartMs),
                                LastEventType: event.Type,
                            });
                        }
                    }
                }

                switch (event.Type) {
                    case 'tool-use-start': {
                        if (hasToolLoopLimit) {
                            const signature = buildToolCallSignature(event.ToolName, event.ArgumentsJson);
                            if (signature === lastToolSignature) {
                                consecutiveToolCount++;
                            } else {
                                lastToolSignature = signature;
                                consecutiveToolCount = 1;
                            }
                            if (consecutiveToolCount >= maxConsecutiveIdenticalToolCalls) {
                                stalled = true;
                                stallReason = buildToolLoopStallReason(
                                    event.ToolName,
                                    consecutiveToolCount,
                                    maxConsecutiveIdenticalToolCalls,
                                    adapter.RecentOutputLines,
                                );
                                triggerAbort('stalled');
                            }
                        }
                        break;
                    }
                    case 'usage':
                        // Summed rather than replaced: a harness may report usage more than once per
                        // turn, and undercounting here silently weakens the cost guardrail.
                        turn.InputTokens += event.InputTokens;
                        turn.OutputTokens += event.OutputTokens;
                        if (event.ThinkingTokens !== undefined) {
                            turn.ThinkingTokens = (turn.ThinkingTokens ?? 0) + event.ThinkingTokens;
                        }
                        turn.CostUsd = (turn.CostUsd ?? 0) + (event.CostUsd ?? 0);
                        break;
                    case 'turn-complete':
                        turn.RawText = event.RawText;
                        turn.CloudExecutionState = event.CloudExecutionState;
                        turn.AsyncWakePending = event.AsyncWakePending;
                        turn.ArtifactUrls = event.ArtifactUrls;
                        turn.PullRequestUrl = event.PullRequestUrl;
                        break;
                    case 'assistant-text':
                        if (event.Text.trim()) {
                            this.recordAssistantProgress(event.Text);
                        }
                        break;
                    case 'session-error':
                        turn.ErrorMessage = event.Error;
                        turn.CloudExecutionState = event.CloudExecutionState;
                        break;
                    default:
                        // thinking-delta, tool-result, sandbox-activity, and
                        // liveness-heartbeat are live-view / liveness signals only. They reset the
                        // idle watchdog above and are deliberately NOT persisted as run steps.
                        break;
                }
            }
        } finally {
            clearTimers();
            if (!iteratorCompleted && typeof iterator.return === 'function') {
                void Promise.resolve(iterator.return()).catch(() => undefined);
            }
            if (endSessionPromise) {
                await endSessionPromise;
            }
        }

        if (timedOut) {
            const timeoutMsg = `Harness turn exceeded configured limits.maxWallClockSeconds (${maxWallClockSeconds}s).`;
            turn.ErrorMessage = turn.ErrorMessage ? `${timeoutMsg} (${turn.ErrorMessage})` : timeoutMsg;
            turn.TimedOut = true;
        } else if (stalled && stallReason) {
            turn.Stalled = true;
            turn.StallReason = ScrubHarnessSecrets(stallReason, this.sessionEnvironment);
            turn.ErrorMessage = turn.ErrorMessage ? `${stallReason} (${turn.ErrorMessage})` : stallReason;
        }

        turn.RawText = ScrubHarnessSecrets(turn.RawText, this.sessionEnvironment);
        if (turn.ErrorMessage) {
            turn.ErrorMessage = ScrubHarnessSecrets(turn.ErrorMessage, this.sessionEnvironment);
        }
        turn.SessionId = adapter.SessionId;
        turn.ReportedModel = adapter.ReportedModel;
        return turn;
    }

    /** Resolves an optional activity heartbeat hook from instance configuration or execution context. */
    private resolveActivityHeartbeatCallback(): HarnessActivityHeartbeatCallback | undefined {
        if (this.activityHeartbeatCallback) {
            return this.activityHeartbeatCallback;
        }
        const ctxCandidate = this._executeAgentParams()?.context?.onActivityHeartbeat;
        if (typeof ctxCandidate === 'function') {
            return ctxCandidate as HarnessActivityHeartbeatCallback;
        }
        return undefined;
    }

    /**
     * Writes the `AIPromptRun` that carries this turn's usage.
     *
     * Returns undefined only when the row could not be created, which is logged loudly rather than
     * swallowed: without it the run's cost and token totals stay at zero and its guardrails go blind.
     */
    protected async recordPromptRun(
        promptParams: AIPromptParams,
        turn: HarnessTurnResult,
        startTime: Date,
        input: string,
    ): Promise<MJAIPromptRunEntityExtended | undefined> {
        try {
            const ids = await this.resolveAccountingIds(promptParams);
            if (!ids) {
                LogError(
                    'Harness turn could not resolve a Prompt/Model/Vendor for accounting; this run will ' +
                        'under-report tokens and cost, and its cost guardrail will not fire. Set ' +
                        'AIAgentHarness.AIModelID and AIVendorID.',
                );
                return undefined;
            }

            // Written as the system user so the INSERT can read its row back under RLS (MJ#7634).
            const run = await GetPromptRunLogEntityObject(this.ProviderToUse, promptParams.contextUser);
            run.NewRecord();
            run.PromptID = ids.PromptID;
            const reportedId = await this.resolveReportedModelId(turn.ReportedModel, promptParams);
            const configuredId =
                !reportedId && this.configuredModel && this.configuredModel !== turn.ReportedModel
                    ? await this.resolveReportedModelId(this.configuredModel, promptParams)
                    : null;
            run.ModelID = promptParams.override?.modelId ?? reportedId ?? configuredId ?? ids.ModelID;
            run.VendorID = promptParams.override?.vendorId ?? ids.VendorID;
            if (this.persistedEffortLevel !== undefined) {
                run.EffortLevel = this.persistedEffortLevel;
            }
            run.AgentID = this._agentRunAgentId();
            run.UserID = ResolvePromptRunUserID({
                UserID: promptParams.UserID,
                AgentRun: this.AgentRun,
                ContextUser: promptParams.contextUser,
            });
            run.RunAt = startTime;
            run.CompletedAt = new Date();
            run.Success = !turn.ErrorMessage;
            run.Status = turn.ErrorMessage ? 'Failed' : 'Completed';
            // Messages/Result are what the run-detail UI renders. AIPromptRunner populates them as
            // a matter of course; synthesizing this row by hand reproduced the ACCOUNTING fields and
            // dropped the OBSERVABILITY ones, so every harness prompt step showed blank input and
            // output while its token and cost numbers were correct.
            // JSON, not a raw string. AIPromptRun.Messages is documented as "the input messages sent
            // to the model, typically in JSON format" and the run-detail UI parses it as such — a raw
            // string parses to nothing, which is why the response rendered and the input did not.
            run.Messages = JSON.stringify([{ role: 'user', content: input }]);
            run.Result = turn.RawText;
            run.TokensPrompt = turn.InputTokens;
            run.TokensCompletion = turn.OutputTokens;
            run.TokensUsed = turn.InputTokens + turn.OutputTokens;
            // Recorded separately without altering TokensCompletion, TokensUsed, or TotalCost.
            // Adapters normalize ThinkingTokens as a subset of OutputTokens:
            // ClaudeCodeCloudAdapter and CodexCloudAdapter report thinking/reasoning inside
            // output_tokens, and AntigravityCliAdapter/AntigravityCloudAdapter fold Gemini
            // thoughts_token_count into OutputTokens when candidates_token_count is present
            // (without altering CostUsd).
            run.TokensThinking = turn.ThinkingTokens ?? null;
            // The ROLLUP columns are what BaseAgent.calculateTokenStats actually sums — the non-rollup
            // ones are ignored by it entirely. Setting only TokensUsed left every harness run
            // reporting zero tokens while its cost was correct, which is a confusing half-truth: it
            // looks like a free run rather than an unaccounted one. A harness turn has no nested
            // child prompt runs, so the rollup equals the turn's own usage.
            run.TokensPromptRollup = turn.InputTokens;
            run.TokensCompletionRollup = turn.OutputTokens;
            run.TokensUsedRollup = turn.InputTokens + turn.OutputTokens;
            run.TokensThinkingRollup = turn.ThinkingTokens ?? null;
            if (turn.CostUsd !== undefined) {
                run.TotalCost = turn.CostUsd;
            }
            if (turn.ErrorMessage) {
                run.ErrorMessage = turn.ErrorMessage;
            }

            if (!(await run.Save())) {
                LogError(`Failed to save harness AIPromptRun: ${run.LatestResult?.CompleteMessage ?? 'unknown error'}`);
                return undefined;
            }
            return run;
        } catch (e) {
            LogError(`Failed to record harness AIPromptRun: ${describeError(e)}`);
            return undefined;
        }
    }

    /**
     * Resolves the three NOT NULL foreign keys on `AIPromptRun` to REAL catalog rows.
     *
     * None of these is a placeholder, which is the point — inventing catalog rows to satisfy a
     * constraint would pollute the model and vendor catalogs with fictions that then show up in
     * every cost report:
     *
     *   · PromptID — the agent type's system prompt. The harness turn really was produced by that
     *     template; it is the same one the Loop type renders.
     *   · VendorID — `AIAgentHarness.AIVendorID`. Claude Code really does call Anthropic.
     *   · ModelID  — `AIAgentHarness.AIModelID`. Ideally this would be the model the harness
     *     REPORTED for the turn, resolved by name; that refinement belongs here once adapters
     *     surface it, and falls back to the declared model meanwhile.
     */
    private async resolveAccountingIds(
        promptParams: AIPromptParams,
    ): Promise<{ PromptID: string; ModelID: string; VendorID: string } | null> {
        const promptId = promptParams.prompt?.ID;
        const modelId = this.harnessRow?.AIModelID;
        const vendorId = this.harnessRow?.AIVendorID;
        if (!promptId || !modelId || !vendorId) {
            return null;
        }
        return { PromptID: promptId, ModelID: modelId, VendorID: vendorId };
    }

    /**
     * Resolves the model the harness REPORTED using to an MJ catalog row.
     *
     * Recording the model we assumed rather than the one that ran is not a cosmetic problem: a
     * harness picks its own model unless told otherwise, and Opus and Sonnet are not the same price,
     * so the run's cost is attributed to the wrong model. Observed live — the harness ran
     * `claude-opus-4-6` while the run recorded Claude Sonnet 5, purely because that was the harness
     * row's declared anchor.
     *
     * Returns null when the reported name matches nothing, letting the caller fall back to the
     * declared anchor. A miss is expected for a model newer than the catalog and must not fail the
     * run — an approximate attribution still beats no AIPromptRun at all.
     */
    private async resolveReportedModelId(
        reportedModel: string | undefined,
        promptParams: AIPromptParams,
    ): Promise<string | null> {
        if (!reportedModel) {
            return null;
        }
        try {
            // APIName lives on AIModelVendor, NOT AIModel — the first version of this queried
            // AIModel.APIName, which does not exist. RunView returns Success:false for an invalid
            // column rather than throwing, so the resolver failed SILENTLY on every turn and quietly
            // fell back to the declared anchor. That is the failure shape this codebase keeps
            // producing: a wrong answer that looks like a right one.
            //
            // Vendors report dated variants (`claude-sonnet-4-5-20250929`) where the catalog holds
            // the base name (`claude-sonnet-4-5`), so an exact match is tried first and a prefix
            // match second.
            const escaped = reportedModel.replace(/'/g, "''");
            const base = escaped.replace(/-\d{8}$/, '');
            const rv = new RunView();
            const result = await rv.RunView<{ ModelID: string }>(
                {
                    EntityName: 'MJ: AI Model Vendors',
                    Fields: ['ModelID'],
                    ExtraFilter: `APIName='${escaped}' OR APIName='${base}'`,
                    ResultType: 'simple',
                },
                promptParams.contextUser,
            );
            if (!result.Success) {
                LogError(`Reported-model lookup failed for '${reportedModel}': ${result.ErrorMessage}`);
                return null;
            }
            const modelId = result.Results?.[0]?.ModelID ?? null;
            if (!modelId) {
                LogStatus(
                    `Harness reported model '${reportedModel}', which is not in the catalog — ` +
                        `attributing this turn to the harness row's declared model instead.`,
                );
            }
            return modelId;
        } catch (e) {
            LogError(`Failed to resolve reported harness model '${reportedModel}': ${describeError(e)}`);
            return null;
        }
    }

    /**
     * Records the harness session on the run.
     *
     * AIAgentRun.ExternalSessionID exists precisely so an MJ run can be correlated with the vendor's
     * own session logs when diagnosing in-sandbox behaviour — the one place MJ's audit trail
     * deliberately stops. It was added, documented, and then never populated, so answering "did this
     * run resume its session?" meant reading the vendor's files off disk instead of the run record.
     */
    protected persistExternalSessionId(sessionId: string | undefined): void {
        const run = (this as unknown as { _agentRun?: { ExternalSessionID?: string | null } })._agentRun;
        if (run && sessionId && run.ExternalSessionID !== sessionId) {
            run.ExternalSessionID = sessionId;
        }
    }

    /**
     * Builds the environment injected into the sandbox.
     *
     * ## Secrets travel as process environment, never as prompt text
     *
     * Everything resolved here is handed to the sandbox executor and becomes the harness PROCESS's
     * environment. None of it is rendered into the turn prompt, so a credential never enters the
     * model's context and cannot be echoed back, logged as conversation, or persisted to a run step.
     * It lives exactly as long as the process does.
     *
     * ## Resolution order — credentials first, env as the documented fallback
     *
     * Mirrors how MJ's AI layer already resolves vendor keys, because operators should not have to
     * learn a second scheme:
     *
     *   1. `MJ: AI Agent Credentials` grants for this agent, read from `MJ: Credentials`. The
     *      governed path — auditable, revocable, per-agent.
     *   2. The server's own `process.env[EnvVariableName]`. If a harness needs ANTHROPIC_API_KEY and
     *      no credential row grants one, the MJAPI process's own value is used.
     *   3. When the agent has no grants at all, the harness vendor's key under the existing
     *      `AI_VENDOR_API_KEY__<DRIVER>` convention — the zero-config path.
     *
     * Preferring credentials matters: env vars are process-wide, so falling back means an agent gets
     * whatever the server holds rather than only what it was granted. That is the pragmatic path for
     * dev and single-tenant installs, and the reason multi-tenant deployments should grant
     * explicitly. The distinction is logged, not silent.
     */
    protected async resolveGrantedEnvironment(
        contextUser?: UserInfo,
        config?: HarnessAgentConfig,
    ): Promise<Record<string, string>> {
        const environment: Record<string, string> = {};
        const isSubstrateSandbox = config?.sandbox?.provider === 'substrate';
        let hasExplicitApiKeyGrant = false;
        const activeLlmCredentialIds: string[] = [];
        try {
            const rv = new RunView();
            const grants = await rv.RunView<MJAIAgentCredentialEntity>(
                {
                    EntityName: 'MJ: AI Agent Credentials',
                    ExtraFilter: `AgentID='${this._agentRunAgentId()}' AND Status='Active'`,
                    OrderBy: 'Priority ASC',
                    ResultType: 'entity_object',
                },
                contextUser,
            );
            if (!grants.Success) {
                LogError(`Failed to load harness credential grants: ${grants.ErrorMessage}`);
            }

            const rows = grants.Success ? (grants.Results ?? []) : [];
            for (const grant of rows) {
                if (!grant.EnvVariableName) {
                    // No variable name means the adapter decides how to surface it; nothing to
                    // inject generically.
                    continue;
                }
                if (isSubstrateSandbox) {
                    // Zero-credential sandbox mode: never load plaintext secret bytes into the
                    // Substrate Actor environment. Place a non-secret placeholder that
                    // atenet-egress replaces on the wire via MJSubstrateCredentialProvider.
                    environment[grant.EnvVariableName] = SUBSTRATE_SECRET_PLACEHOLDER;
                    if (IsHarnessApiKeyEnvVar(grant.EnvVariableName)) {
                        hasExplicitApiKeyGrant = true;
                        if (grant.CredentialID) {
                            activeLlmCredentialIds.push(grant.CredentialID);
                        }
                    }
                    continue;
                }
                const credOutcome = await this.loadCredentialValueWithStatus(
                    grant.CredentialID,
                    contextUser,
                    grant.EnvVariableName,
                );
                if (credOutcome.status === 'resolved') {
                    environment[grant.EnvVariableName] = credOutcome.value;
                    if (IsHarnessApiKeyEnvVar(grant.EnvVariableName)) {
                        hasExplicitApiKeyGrant = true;
                        if (grant.CredentialID) {
                            activeLlmCredentialIds.push(grant.CredentialID);
                        }
                    }
                    continue;
                }
                if (credOutcome.status === 'rejected') {
                    // Fail closed: an inactive or expired credential grant MUST NOT silently fall
                    // back to MJAPI's server environment variable of the same name.
                    LogStatus(
                        `Harness credential '${grant.EnvVariableName}' (${grant.CredentialID}) was rejected ` +
                            `(${credOutcome.reason}); skipping without falling back to the server environment.`,
                    );
                    continue;
                }
                const fromEnv = process.env[grant.EnvVariableName];
                if (fromEnv) {
                    LogStatus(
                        `Harness credential '${grant.EnvVariableName}' not resolvable from MJ: Credentials; ` +
                            'falling back to the server environment.',
                    );
                    environment[grant.EnvVariableName] = fromEnv;
                    if (IsHarnessApiKeyEnvVar(grant.EnvVariableName)) {
                        hasExplicitApiKeyGrant = true;
                    }
                }
            }
        } catch (e) {
            LogError(`Failed to load harness credential grants: ${describeError(e)}`);
        }

        const driverClass = this.harnessRow?.DriverClass ?? '';
        const authResolution = ResolveEffectiveHarnessAuthMode(driverClass, {
            configuredAuthMode: config?.authMode,
            harnessConfigurationJson: this.harnessRow?.CapabilitySettings,
            hasExplicitApiKeyGrant,
            env: process.env,
        });

        let hasLocalOrPoolLogin = authResolution.hasLocalLogin;
        let resolvedAuthIndicator = authResolution.indicatorPath;
        let effectiveMode: 'cli-login' | 'api-key' = authResolution.effectiveMode;

        const poolOpts = this.resolveAccountPoolOptions(config);
        const poolVendor = DriverClassToHarnessPoolVendor(driverClass);
        if (
            authResolution.isLocalCliDriver &&
            !hasLocalOrPoolLogin &&
            poolVendor !== null &&
            poolOpts?.enabled !== false
        ) {
            const poolServiceOpts = this.buildPoolServiceOptions(poolOpts);
            const poolSlots = HarnessAccountPoolService.Instance.ListSlots(
                { vendor: poolVendor },
                poolServiceOpts,
            );
            const authenticatedSlot = poolSlots.find((s) => s.enabled && s.authenticated);
            if (authenticatedSlot) {
                hasLocalOrPoolLogin = true;
                resolvedAuthIndicator = authenticatedSlot.authIndicatorPath ?? `pool:${authenticatedSlot.slotId}`;
                if (
                    authResolution.requestedMode === 'cli-login' ||
                    (authResolution.requestedMode === 'auto' &&
                        !hasExplicitApiKeyGrant &&
                        process.env.MJ_HARNESS_PREFER_CLI_LOGIN !== '0')
                ) {
                    effectiveMode = 'cli-login';
                }
            }
        }

        if (
            authResolution.requestedMode === 'cli-login' &&
            authResolution.isLocalCliDriver &&
            !hasLocalOrPoolLogin
        ) {
            const loginCommand = GetLocalCliLoginCommand(driverClass);
            throw new Error(
                `Harness '${this.harnessRow?.Name ?? driverClass}' (${driverClass}) is configured with ` +
                    `authMode='cli-login', but no local CLI login session was detected. ` +
                    `Sign in with \`${loginCommand}\` to use your subscription plan, or switch ` +
                    `authMode to 'api-key' (in AIAgent.TypeConfiguration, AIAgentHarness.CapabilitySettings, ` +
                    `or MJ_HARNESS_AUTH_MODE=api-key).`,
            );
        }

        this.effectiveAuthMode = effectiveMode;

        // Enforce AI vendor agreement privacy compliance BEFORE provisioning sandbox / launching harness.
        // In cli-login mode, mark CredentialSource as 'ConsumerSubscription' so consumer subscriptions
        // fail closed instead of inheriting commercial Standard API terms (P1-12). In api-key mode,
        // evaluate EVERY active LLM credential grant so no non-compliant grant can slip through.
        if (this.harnessRow?.AIModelID || this.harnessRow?.AIVendorID || driverClass) {
            if (effectiveMode === 'cli-login') {
                await AssertAgentPrivacyCompliance({
                    ModelID: this.harnessRow?.AIModelID ?? undefined,
                    VendorID: this.harnessRow?.AIVendorID ?? undefined,
                    DriverClass: driverClass,
                    CredentialID: null,
                    CredentialSource: 'ConsumerSubscription',
                    AgentId: this._agentRunAgentId() || null,
                    Subsystem: `HarnessAgentBase.${driverClass || 'Harness'}`,
                    ContextUser: contextUser,
                });
            } else {
                const credsToVerify: Array<string | null> = activeLlmCredentialIds.length > 0 ? activeLlmCredentialIds : [null];
                for (const credId of credsToVerify) {
                    await AssertAgentPrivacyCompliance({
                        ModelID: this.harnessRow?.AIModelID ?? undefined,
                        VendorID: this.harnessRow?.AIVendorID ?? undefined,
                        DriverClass: driverClass,
                        CredentialID: credId,
                        CredentialSource: credId ? 'AgentCredential' : 'Environment',
                        AgentId: this._agentRunAgentId() || null,
                        Subsystem: `HarnessAgentBase.${driverClass || 'Harness'}`,
                        ContextUser: contextUser,
                    });
                }
            }
        }

        if (effectiveMode === 'cli-login') {
            StripHarnessApiKeyEnvironment(environment);
            LogStatus(
                `Harness '${this.harnessRow?.Name ?? driverClass}' (${driverClass}) resolved authMode=cli-login ` +
                    `(subscription; indicator=${resolvedAuthIndicator ?? 'detected'}); ` +
                    `skipping API-key fallback and stripping provider API-key env vars.`,
            );
        } else if (Object.keys(environment).length === 0 && !isSubstrateSandbox) {
            this.applyVendorKeyFallback(environment);
        } else if (
            driverClass === 'AntigravityCliAdapter' ||
            driverClass === 'AntigravityCloudAdapter'
        ) {
            NormalizeAntigravityEnvironment(environment);
        }

        try {
            const rv = new RunView();
            // If no explicit GitHub credential grant resolved, check if the calling user has an active
            // personal 3LO GitHub credential (UserOAuth3LO:GitHub:<userId>) scoped strictly to them.
            let isUserDelegatedGitHub = false;
            if (!environment.GH_TOKEN && !environment.GITHUB_TOKEN && contextUser?.ID) {
                const delegatedToken = await this.resolveUserDelegatedGitHubToken(contextUser);
                if (delegatedToken) {
                    environment.GH_TOKEN = isSubstrateSandbox
                        ? SUBSTRATE_SECRET_PLACEHOLDER
                        : delegatedToken;
                    isUserDelegatedGitHub = true;
                }
            }

            ApplyGitHubEnvironmentConventions(
                environment,
                this.AgentRun?.Agent ?? undefined,
                contextUser
                    ? {
                          IsUserDelegated: isUserDelegatedGitHub,
                          UserName: contextUser.Name,
                          UserEmail: contextUser.Email,
                      }
                    : undefined,
            );
        } catch (e) {
            LogError(`Failed to resolve harness GitHub environment: ${describeError(e)}`);
        }
        return environment;
    }

    /**
     * Resolves the calling user's own 3LO GitHub token (`UserOAuth3LO:GitHub:<userId>`) through
     * `CredentialEngine`, which reads credentials as the server and returns a delegated token only
     * to the user who owns it.
     */
    private async resolveUserDelegatedGitHubToken(contextUser: UserInfo): Promise<string | null> {
        try {
            const engine = CredentialEngine.Instance;
            await engine.Config(false, contextUser);
            const resolved = await engine.GetUserDelegatedCredential('GitHub', contextUser);
            if (!resolved?.credential) {
                return null;
            }
            return await this.usableCredentialSecret(resolved.credential, contextUser, 'GH_TOKEN');
        } catch (e) {
            LogError(`Failed to resolve the delegated GitHub token: ${describeError(e)}`);
            return null;
        }
    }

    /**
     * Zero-config path: use the harness vendor's key from the environment when the agent has no
     * explicit grants.
     *
     * Uses the same `AI_VENDOR_API_KEY__<DRIVER>` convention the AI layer already uses, so a
     * developer who has MJ talking to Anthropic already has Claude Code working without seeding a
     * credential row.
     */
    private applyVendorKeyFallback(environment: Record<string, string>): void {
        const harness = this.harnessRow;
        if (!harness?.DriverClass) {
            return;
        }
        const matchedSourceKey = ResolveDriverVendorFallbackEnvironment(
            harness.DriverClass,
            environment,
        );
        if (matchedSourceKey) {
            LogStatus(
                `Harness '${harness.Name}' using vendor key fallback from ${matchedSourceKey}.`,
            );
            return;
        }
        const target = HARNESS_CREDENTIAL_ENV_VARS[harness.DriverClass];
        if (!target) {
            LogStatus(
                `Harness '${harness.Name}' has no credential grants and no known env-var convention for ` +
                    `driver '${harness.DriverClass}'. Grant one via MJ: AI Agent Credentials.`,
            );
        }
    }

    /**
     * Reads a granted credential through `CredentialEngine`, which reads credentials as the server,
     * logs the access, and refuses a user-delegated credential that belongs to another user.
     * Callers pass only credential IDs from the agent's active grants.
     */
    private async loadCredentialValueWithStatus(
        credentialId: string,
        contextUser?: UserInfo,
        envVariableName?: string,
    ): Promise<
        | { status: 'resolved'; value: string }
        | { status: 'rejected'; reason: 'inactive' | 'expired' }
        | { status: 'missing' }
    > {
        try {
            const engine = CredentialEngine.Instance;
            await engine.Config(false, contextUser);
            const resolved = await engine.GetCredential(credentialId, {
                credentialId,
                contextUser,
                subsystem: 'AgentHarness',
            });
            if (!resolved.credential) {
                return { status: 'missing' };
            }
            return await this.usableCredentialSecretWithStatus(
                resolved.credential,
                contextUser,
                envVariableName,
            );
        } catch (e) {
            LogError(`Failed to load credential ${credentialId}: ${describeError(e)}`);
            return { status: 'missing' };
        }
    }

    /**
     * Evaluates whether a credential is active and unexpired, returning a tagged outcome so
     * callers can fail closed on inactive or expired grants instead of falling back to `process.env`.
     */
    private async usableCredentialSecretWithStatus(
        credential: MJCredentialEntity,
        contextUser: UserInfo | undefined,
        envVariableName: string | undefined,
    ): Promise<
        | { status: 'resolved'; value: string }
        | { status: 'rejected'; reason: 'inactive' | 'expired' }
        | { status: 'missing' }
    > {
        if (credential.IsActive === false) {
            LogStatus(`Harness credential ${credential.ID} is inactive; skipping.`);
            return { status: 'rejected', reason: 'inactive' };
        }
        if (credential.ExpiresAt && new Date(credential.ExpiresAt).getTime() <= Date.now()) {
            LogStatus(`Harness credential ${credential.ID} has expired; skipping.`);
            return { status: 'rejected', reason: 'expired' };
        }
        const secret = await ExtractHarnessCredentialSecret(credential.Values, {
            EnvVariableName: envVariableName,
            ContextUserId: contextUser?.ID,
        });
        return secret ? { status: 'resolved', value: secret } : { status: 'missing' };
    }

    /**
     * Returns the secret of an active, unexpired credential: a scalar from JSON `Values`, or a
     * short-lived GitHub App installation token when the credential is a `GitHub App`. Not cached
     * beyond the session.
     */
    private async usableCredentialSecret(
        credential: MJCredentialEntity,
        contextUser: UserInfo | undefined,
        envVariableName: string | undefined,
    ): Promise<string | null> {
        const outcome = await this.usableCredentialSecretWithStatus(
            credential,
            contextUser,
            envVariableName,
        );
        return outcome.status === 'resolved' ? outcome.value : null;
    }

    /** Loads the harness registry row this agent selected by name. */
    protected async loadHarnessRow(harnessName: string | undefined, contextUser?: UserInfo): Promise<MJAIAgentHarnessEntity> {
        if (!harnessName) {
            throw new Error(
                "Agent is of type 'Harness' but its TypeConfiguration does not name a harness. " +
                    'Set { "harnessName": "..." } matching a row in MJ: AI Agent Harnesses.',
            );
        }

        const rv = new RunView();
        const result = await rv.RunView<MJAIAgentHarnessEntity>(
            {
                EntityName: 'MJ: AI Agent Harnesses',
                ExtraFilter: `Name='${harnessName.replace(/'/g, "''")}' AND Status='Active'`,
                ResultType: 'entity_object',
            },
            contextUser,
        );
        if (!result.Success) {
            throw new Error(`Failed to load harness '${harnessName}': ${result.ErrorMessage}`);
        }
        const row = result.Results?.[0];
        if (!row) {
            throw new Error(`No Active harness named '${harnessName}' in MJ: AI Agent Harnesses.`);
        }
        return row;
    }

    /** Resolves the adapter class named by the harness row. */
    protected resolveAdapter(harness: MJAIAgentHarnessEntity): BaseHarnessAdapter {
        const instance = MJGlobal.Instance.ClassFactory.CreateInstance<BaseHarnessAdapter>(
            BaseHarnessAdapter,
            harness.DriverClass,
        );
        if (!instance) {
            throw new Error(
                `Harness '${harness.Name}' names DriverClass '${harness.DriverClass}', which is not registered. ` +
                    'Ensure the adapter package is loaded (see LoadAgentHarnessAdapters).',
            );
        }
        if (harness.ExecutablePath && 'SetExecutable' in instance) {
            (instance as unknown as { SetExecutable(p: string): void }).SetExecutable(harness.ExecutablePath);
        }
        return instance;
    }

    /** Chooses a sandbox provider from the agent's configuration. Fails loudly on unknown providers. */
    protected createSandboxProvider(config: HarnessAgentConfig): ISandboxProvider {
        const provider = config.sandbox?.provider;
        switch (provider) {
            case 'cloud':
                return new CloudSandboxProvider(config.sandbox?.cloud);
            case 'docker':
                return new DockerSandboxProvider({ defaultImage: config.sandbox?.image });
            case 'substrate':
                return new SubstrateSandboxProvider({ defaults: config.sandbox?.substrate });
            case 'local':
            case undefined:
                return new LocalDirectorySandboxProvider();
            default:
                throw new Error(
                    `Unknown sandbox.provider '${String(provider)}'. Supported providers: 'local', 'docker', 'cloud', 'substrate'.`,
                );
        }
    }

    /**
     * Resolves the MCP endpoint URL and credential handed to `StartSession`.
     *
     * When `sandbox.provider === 'cloud'` (or the adapter executes in a remote cloud), an external
     * reachability URL (`sandbox.cloud.mcpExternalServerUrl` or a non-loopback `mcpServerUrl`) is
     * required. A localhost ephemeral binding cannot be reached from a remote vendor cloud without a
     * tunnel, so it is omitted cleanly with a status log rather than failing or passing a dead URL.
     */
    private resolveMcpSessionEndpoint(
        config: HarnessAgentConfig,
    ): { mcpServerUrl?: string; mcpCredential?: string } {
        if (!this.adapter?.Capabilities?.McpClient) {
            return {};
        }

        const isCloudRemote =
            config.sandbox?.provider === 'cloud' ||
            this.adapter.Capabilities.SupportsCloudExecution === true;

        const externalTunnelUrl = config.sandbox?.cloud?.mcpExternalServerUrl?.trim();
        if (externalTunnelUrl) {
            return {
                mcpServerUrl: externalTunnelUrl,
                mcpCredential: config.mcpCredential,
            };
        }

        const configuredUrl = config.mcpServerUrl?.trim();
        if (!configuredUrl) {
            return {};
        }

        if (isCloudRemote && isLoopbackMcpUrl(configuredUrl)) {
            LogStatus(
                `Harness MCP endpoint '${configuredUrl}' is a localhost loopback binding and ` +
                    `sandbox.cloud.mcpExternalServerUrl is not set; skipping MCP binding for remote cloud session.`,
            );
            return {};
        }

        return {
            mcpServerUrl: configuredUrl,
            mcpCredential: config.mcpCredential,
        };
    }

    /** Reads and parses the harness block from the agent's TypeConfiguration. */
    protected readHarnessConfig(): HarnessAgentConfig {
        const raw = this._agentTypeConfiguration();
        if (!raw) {
            return {};
        }
        try {
            const parsed = JSON.parse(raw) as HarnessAgentConfig & Record<string, unknown>;
            if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
                const unknownKeys = Object.keys(parsed).filter((k) => !KNOWN_HARNESS_CONFIG_KEYS.has(k));
                if (unknownKeys.length > 0) {
                    LogError(
                        `AIAgent.TypeConfiguration contains unrecognized top-level key(s) [${unknownKeys.join(', ')}]; they are ignored.`,
                    );
                }
            }
            return parsed;
        } catch (e) {
            LogError(`AIAgent.TypeConfiguration is not valid JSON: ${describeError(e)}`);
            return {};
        }
    }

    /** Resolves an attached workspace directory path from payload/data/context or explicit config. */
    private resolveWorkspacePathFromConfig(config: HarnessAgentConfig, promptParams: AIPromptParams): string | undefined {
        const ws = config.sandbox?.workspace;
        if (!ws || ws.mode !== 'attach') {
            return undefined;
        }
        if (ws.pathFromPayload?.trim()) {
            const execParams = this._executeAgentParams();
            const candidates: unknown[] = [promptParams.data, execParams?.payload, execParams?.data, execParams?.context];
            for (const root of candidates) {
                const resolved = readDottedStringPath(root, ws.pathFromPayload.trim());
                if (resolved) {
                    return resolved;
                }
            }
        }
        return ws.path?.trim() || undefined;
    }

    /**
     * The text handed to the harness for this turn.
     *
     * ## Turn 1 carries the RENDERED system prompt — this is not optional
     *
     * The agent-type system prompt template holds the turn-end contract AND, critically, the
     * `_OUTPUT_EXAMPLE` placeholder that shows the harness the exact JSON envelope shape. In the
     * normal Loop path `AIPromptRunner` renders that template; a harness turn bypasses
     * AIPromptRunner, so without rendering it here the harness never sees the schema at all.
     *
     * The failure that caused is worth recording, because it did not look like a missing prompt.
     * The harness emitted well-formed JSON and simply GUESSED the vocabulary — `nextStep.type` came
     * back as `complete`, then `respond`, then `undefined`, none of which are Loop step names. Five
     * turns were burned while BaseAgent's retry feedback taught it the contract one rejection at a
     * time, turning a one-turn question into a two-minute run. A model inventing plausible values
     * for a schema it was never shown reads as a sloppy model; it is actually a missing prompt.
     *
     * Later turns send only the conversation: the harness has the contract from turn 1 and, where
     * `SessionResume` is true, still has it in session context.
     */
    protected async buildTurnInput(promptParams: AIPromptParams, isFirstTurn: boolean): Promise<string> {
        // When the adapter genuinely resumed, the harness already holds the conversation — send only
        // the newest message, exactly as a user typing the next line would. Replaying history on top
        // of a resumed session hands it everything twice. Keyed off DidResumeSession (what happened)
        // rather than the capability flag (what is possible): a pruned session makes those disagree.
        const resumed = isFirstTurn && this.adapter?.DidResumeSession === true;
        const allMessages = promptParams.conversationMessages ?? [];
        const conversation = (resumed ? allMessages.slice(-1) : allMessages)
            .map((m) => {
                const content = typeof m.content === 'string' ? m.content : JSON.stringify(m.content ?? '');
                return `[${m.role}]\n${content}`;
            })
            .join('\n\n');

        const contract = this.buildTurnEndContract(promptParams);
        if (isFirstTurn) {
            // Route MJ's system prompt to the harness's SYSTEM channel where the adapter supports it.
            // Sent as user text it competes with the harness's own system prompt and loses. The
            // contract stays in the turn input as well, so adapters without a system channel are
            // unaffected.
            const systemPrompt = await this.renderSystemPrompt(promptParams);
            if (systemPrompt.trim()) {
                const combined = `${systemPrompt}\n\n${contract}`;
                this.lastSystemPrompt = combined;
                this.adapter?.SetSystemPrompt(combined);
            }
        }
        return [conversation, contract].filter((p) => p.trim().length > 0).join('\n\n');
    }

    /**
     * The turn-end contract, carrying the ACTUAL envelope schema.
     *
     * Deliberately does not depend on template rendering succeeding. The schema reaches the harness
     * from `AIPrompt.OutputExample` directly, because the first attempt at this relied on the
     * agent-type template rendering `_OUTPUT_EXAMPLE` — and when that silently fell back to raw
     * template text, the harness received the literal string `{{ _OUTPUT_EXAMPLE }}` and was no
     * better off than before. It then invented step names (`complete`, `result`, `undefined`) across
     * five wasted turns.
     *
     * The step vocabulary is listed explicitly too. A harness that knows the SHAPE but guesses the
     * VALUES still fails validation, and that is precisely the failure mode observed: well-formed
     * JSON, invented `nextStep.type`.
     */
    private buildTurnEndContract(promptParams: AIPromptParams): string {
        const example = promptParams.prompt?.OutputExample?.trim();
        const lines = [
            '---',
            'END OF TURN REQUIREMENT (this overrides any inclination to reply conversationally):',
            'Respond with ONLY a single raw JSON object. No prose, no markdown fences, no narration',
            'before or after.',
            '',
            'To FINISH and return a final answer:',
            '  {"taskComplete": true, "message": "<your answer>", "reasoning": "<why you are done>"}',
            '',
            'To CONTINUE, set taskComplete false and supply nextStep. The field is nextStep.TYPE',
            '(not "step"), and it must be exactly one of:',
            '  Actions | Sub-Agent | Chat | Retry | ClientTools | ForEach | While | Pipeline | Skill | Plan',
            'There is no "Success" or "complete" type — completion is taskComplete: true, above.',
        ];
        if (example) {
            lines.push('', 'Full response shape:', example);
        }
        return lines.join('\n');
    }

    /**
     * Renders each child prompt's template and collects non-empty outputs keyed by parentPlaceholder.
     *
     * Missing templates or render failures log a warning via LogError without throwing, so a failed
     * child prompt does not abort parent prompt rendering.
     */
    protected async renderChildPrompts(
        childPrompts: ChildPromptParam[],
        fallbackContextUser?: UserInfo,
    ): Promise<Record<string, string>> {
        const renderedMap: Record<string, string> = {};
        const templatesById = IndexByUUID(TemplateEngineServer.Instance.Templates ?? [], (t) => t.ID);
        for (const childParam of childPrompts) {
            if (!childParam) {
                continue;
            }
            const placeholder = childParam.parentPlaceholder;
            if (!placeholder) {
                continue;
            }
            const childParams = childParam.childPrompt;
            const childPrompt = childParams?.prompt;
            if (!childPrompt) {
                LogError(`Child prompt is missing for placeholder '${placeholder}'`);
                continue;
            }
            if (!childPrompt.TemplateID) {
                LogError(
                    `Child prompt '${childPrompt.Name ?? 'unnamed'}' has no TemplateID for placeholder '${placeholder}'`,
                );
                continue;
            }
            try {
                const childTemplate = templatesById.Get(childPrompt.TemplateID);
                const childContent = childTemplate?.GetHighestPriorityContent();
                if (childTemplate && childContent) {
                    const nestedChildren =
                        childParams.childPrompts && childParams.childPrompts.length > 0
                            ? await this.renderChildPrompts(
                                  childParams.childPrompts,
                                  childParams.contextUser ?? fallbackContextUser,
                              )
                            : {};
                    const childData = {
                        ...(childParams.data ?? {}),
                        ...(childParams.templateData ?? {}),
                        ...nestedChildren,
                    };
                    const childRendered = await TemplateEngineServer.Instance.RenderTemplate(
                        childTemplate,
                        childContent,
                        childData,
                        true,
                        true,
                        { ContextUser: childParams.contextUser ?? fallbackContextUser },
                    );
                    if (childRendered.Success && childRendered.Output?.trim()) {
                        renderedMap[placeholder] = childRendered.Output;
                    } else {
                        LogError(
                            `Failed to render child prompt template for '${childPrompt.Name ?? 'unnamed'}' ` +
                                `(placeholder '${placeholder}'): ${childRendered.Message ?? 'no output'}`,
                        );
                    }
                } else {
                    LogError(
                        `Child prompt template not found for TemplateID '${childPrompt.TemplateID}' ` +
                            `(prompt '${childPrompt.Name ?? 'unnamed'}', placeholder '${placeholder}').`,
                    );
                }
            } catch (e) {
                LogError(
                    `Failed to render child prompt template for '${childPrompt.Name ?? 'unnamed'}' ` +
                        `(placeholder '${placeholder}'): ${describeError(e)}`,
                );
            }
        }
        return renderedMap;
    }

    /**
     * Renders the agent type's system prompt through the same template engine AIPromptRunner uses,
     * so the harness receives exactly what a Loop model would — including the output example.
     *
     * Falls back to the raw template text if rendering fails. A partially-substituted prompt still
     * carries the envelope shape and lets the run proceed; throwing here would fail a run over a
     * template warning, which is the worse trade.
     */
    protected async renderSystemPrompt(promptParams: AIPromptParams): Promise<string> {
        const prompt = promptParams.prompt;
        if (!prompt) {
            return '';
        }
        try {
            await TemplateEngineServer.Instance.Config(false, promptParams.contextUser);

            const renderedChildPrompts: Record<string, string> = {
                ...(promptParams.PreRenderedChildTemplates ?? {}),
            };
            if (promptParams.childPrompts && promptParams.childPrompts.length > 0) {
                const childOutputs = await this.renderChildPrompts(promptParams.childPrompts, promptParams.contextUser);
                Object.assign(renderedChildPrompts, childOutputs);
            }

            // Look the template up by ID, not name. TemplateEngineBase.FindTemplate takes a NAME —
            // passing prompt.TemplateID matched nothing on every call, so every render fell through
            // to the fallback and the harness never received the agent's own instructions. It failed
            // quietly because a fallback existed, which is exactly what made it survive two rounds of
            // fixing this same symptom.
            const template = TemplateEngineServer.Instance.Templates?.find((t) => UUIDsEqual(t.ID, prompt.TemplateID));
            const content = template?.GetHighestPriorityContent();
            if (template && content) {
                const rendered = await TemplateEngineServer.Instance.RenderTemplate(
                    template,
                    content,
                    { ...(promptParams.data ?? {}), ...(promptParams.templateData ?? {}), ...renderedChildPrompts },
                    true,
                    true,
                    { ContextUser: promptParams.contextUser },
                );
                if (rendered.Success && rendered.Output?.trim()) {
                    return rendered.Output;
                }
                LogError(`Harness system prompt render returned no output: ${rendered.Message ?? 'unknown'}`);
            } else {
                LogError(
                    `Harness system prompt template not found for TemplateID '${prompt.TemplateID}' ` +
                        `(prompt '${prompt.Name}').`,
                );
            }
        } catch (e) {
            LogError(`Harness system prompt render failed, falling back to raw template: ${describeError(e)}`);
        }
        // Returning the RAW template would hand the harness literal `{{ placeholder }}` strings,
        // which is worse than sending nothing: it looks like a prompt, reads as noise, and the
        // turn-end contract below is then the only thing carrying real information. Return empty
        // and let the explicit contract do the work.
        LogError(
            'Harness system prompt could not be rendered; proceeding with the explicit turn-end ' +
                'contract only. The harness will not see agent-specific instructions this run.',
        );
        return '';
    }

    /** Shapes a harness turn as the prompt result the rest of BaseAgent expects. */
    private buildPromptResult(
        turn: HarnessTurnResult,
        promptRun: MJAIPromptRunEntityExtended | undefined,
        startTime: Date,
    ): AIPromptRunResult {
        const endTime = new Date();
        const chatResult = new ChatResult(!turn.ErrorMessage, startTime, endTime);
        const usage = new ModelUsage(turn.InputTokens, turn.OutputTokens);
        if (typeof turn.ThinkingTokens === 'number' && Number.isFinite(turn.ThinkingTokens)) {
            usage.thinkingTokens = turn.ThinkingTokens;
        }
        chatResult.data = {
            choices: [
                {
                    message: { role: 'assistant', content: turn.RawText },
                    finish_reason: turn.ErrorMessage ? 'error' : 'stop',
                    index: 0,
                },
            ],
            usage,
        };
        chatResult.statusText = turn.ErrorMessage ?? 'OK';
        if (turn.ErrorMessage) {
            chatResult.errorMessage = turn.ErrorMessage;
        }

        return {
            success: !turn.ErrorMessage,
            // `result` is what LoopAgentType.parseJSONResponse reads — the harness's turn-end
            // envelope goes in exactly where a model's response would.
            result: turn.RawText,
            rawResult: turn.RawText,
            chatResult,
            errorMessage: turn.ErrorMessage,
            promptRun,
        };
    }

    /**
     * Terminates immediately when a harness turn hits its wall-clock cap, idle watchdog, or
     * repeated tool-call loop threshold instead of letting `BaseAgent` burn retries against an
     * ended session, allowing the parent orchestrator to inspect committed progress and re-slice
     * work cleanly.
     */
    protected override async determineNextStep<P>(
        params: ExecuteAgentParams,
        agentType: MJAIAgentTypeEntity,
        promptResult: AIPromptRunResult,
        currentPayload: P,
    ): Promise<BaseAgentNextStep<P>> {
        const nextStep = await super.determineNextStep(params, agentType, promptResult, currentPayload);
        if (
            promptResult &&
            !promptResult.success &&
            (promptResult.errorMessage?.includes('limits.maxWallClockSeconds') ||
                promptResult.errorMessage?.includes('limits.maxIdleSeconds') ||
                promptResult.errorMessage?.includes('limits.maxConsecutiveIdenticalToolCalls'))
        ) {
            return {
                ...nextStep,
                step: 'Failed',
                terminate: true,
                errorMessage: promptResult.errorMessage,
            };
        }
        return nextStep;
    }

    /**
     * Captures a step-boundary checkpoint ONLY AFTER `ProcessNextStep` validation, Plan Mode, and
     * execution guardrails accept the step (never when validation/guardrails rewrite to `Retry` or `Failed`).
     */
    protected override async processNextStep<P>(
        nextStep: BaseAgentNextStep<P>,
        params: ExecuteAgentParams,
        agentType: MJAIAgentTypeEntity,
        promptResult: AIPromptRunResult,
        currentPayload: P,
        currentStep: MJAIAgentRunStepEntityExtended,
    ): Promise<BaseAgentNextStep<P>> {
        const processed = await super.processNextStep(
            nextStep,
            params,
            agentType,
            promptResult,
            currentPayload,
            currentStep,
        );
        if (
            promptResult?.success &&
            Boolean(promptResult.promptRun?.Success) &&
            processed.step !== 'Failed' &&
            processed.step !== 'Retry'
        ) {
            await this.checkpointStepIfConfigured();
        }
        return processed;
    }

    /**
     * Wires {@link EndHarnessSession} into `BaseAgent.Execute()`'s per-run teardown. `Execute()`
     * calls this exactly once per call, from its top-level `finally` block, regardless of outcome —
     * without it, `startHarnessSession()`'s provisioned sandbox (a live Docker container or a
     * workspace directory) is never finalized and leaks for the life of the host process.
     */
    protected override async finalizeRun(outcome: AgentRunLifecycleOutcome): Promise<void> {
        await this.EndHarnessSession(outcome);
    }

    /** Reclaims any deferred superseded hibernation tag ONLY after terminal AwaitingFeedback save succeeds. */
    protected override async onPausePersistenceConfirmed(): Promise<void> {
        const reclaim = this.pendingSupersededTagReclaim;
        this.pendingSupersededTagReclaim = null;
        if (reclaim) {
            await reclaim();
        }
    }

    /** Tears the session and sandbox down (or hibernates with a persisted checkpoint on `awaiting_feedback`). */
    public async EndHarnessSession(outcome: AgentRunLifecycleOutcome): Promise<void> {
        this.lastSandboxCheckpointError = null;
        this.pendingSupersededTagReclaim = null;
        try {
            await this.adapter?.EndSession();
        } catch (e) {
            LogError(`Harness adapter teardown failed: ${describeError(e)}`);
        }
        const provider = this.sandboxProvider;
        const handle = this.sandboxHandle;
        try {
            if (provider && handle) {
                if (outcome === 'awaiting_feedback' && provider.CreateHibernationCheckpoint) {
                    let checkpointPersisted = false;
                    try {
                        const checkpoint = await provider.CreateHibernationCheckpoint(handle);
                        await this.persistSubstrateCheckpoint(checkpoint);
                        checkpointPersisted = true;
                    } catch (checkpointError) {
                        const detail = describeError(checkpointError);
                        this.lastSandboxCheckpointError = detail;
                        LogError(`Harness hibernation checkpoint failed: ${detail}`);
                        await this.recordCheckpointFailureOnRun(detail);
                        // Guarantee workspace lease recovery while preserving any suspended remote actor
                        // for retry/operator recovery instead of stranding the lease.
                        if (provider.ReleaseLease) {
                            await provider.ReleaseLease(handle);
                        } else {
                            await provider.Finalize(handle, 'failure');
                        }
                    }
                    if (checkpointPersisted) {
                        await provider.Finalize(handle, 'awaiting_feedback', {
                            DeferSupersededTagReclamation: true,
                        });
                        if (provider.ReclaimPendingSupersededTag) {
                            this.pendingSupersededTagReclaim = async () => {
                                await provider.ReclaimPendingSupersededTag!(handle);
                            };
                        }
                    }
                } else {
                    await provider.Finalize(handle, outcome);
                }
            }
        } catch (e) {
            const detail = describeError(e);
            LogError(`Harness sandbox finalize failed: ${detail}`);
            if (provider?.ReleaseLease && handle) {
                await provider.ReleaseLease(handle);
            }
        }
        this.releaseActiveAccountLease();
        this.adapter = null;
        this.sandboxHandle = null;
        this.sandboxProvider = null;
        this.harnessRow = null;
        this.sessionEnvironment = {};
        this.baseSessionEnvironment = {};
        this.effectiveAuthMode = 'api-key';
        this.configuredModel = undefined;
        this.configuredEffort = undefined;
        this.persistedEffortLevel = undefined;
        this.turnIndex = 0;
        this.activePoolVendor = null;
        this.activePoolServiceOptions = undefined;
        this.triedAccountSlotIds.clear();
        this.accountSwitchesThisRun = 0;
        this.lastSessionStartBaseConfig = null;
        this.lastPermissionPolicy = undefined;
        this.lastSystemPrompt = undefined;
        this.originalRunObjective = undefined;
        this.recentAssistantProgress = [];
    }

    // ---- narrow accessors over BaseAgent internals -------------------------------------------
    // Kept as small named methods so the coupling to BaseAgent's private state is visible in one
    // place rather than scattered through the class.

    /** Captures and persists a step-boundary checkpoint when `sandbox.substrate.checkpointOnStep` is enabled. */
    protected async checkpointStepIfConfigured(): Promise<string | null> {
        const config = this.readHarnessConfig();
        if (!config.sandbox?.substrate?.checkpointOnStep || !this.sandboxProvider?.CheckpointStep || !this.sandboxHandle) {
            return null;
        }
        const tag = await this.sandboxProvider.CheckpointStep(this.sandboxHandle, `turn-${this.turnIndex}`, {
            ResumeAfterCheckpoint: true,
        });
        const cleanup = this.sandboxHandle.CleanupToken
            ? (JSON.parse(this.sandboxHandle.CleanupToken) as { atespace?: string; actorName?: string })
            : {};
        await this.persistSubstrateStepCheckpoint({
            Atespace: cleanup.atespace ?? config.sandbox.substrate.atespace ?? 'mj-default',
            ActorName: cleanup.actorName ?? this._agentRunId(),
            TagName: tag,
            Revision: this.turnIndex,
            CreatedAt: new Date().toISOString(),
        });
        return tag;
    }

    /** Persists step-boundary recovery metadata under `__substrateStepCheckpoint` (distinct from feedback hibernation). */
    protected async persistSubstrateStepCheckpoint(checkpoint: SubstrateCheckpointReference): Promise<void> {
        if (!this.AgentRun) {
            return;
        }
        this.AgentRun.Data = AttachSubstrateStepCheckpointToRunData(this.AgentRun.Data, checkpoint);
        if (typeof this.AgentRun.Save === 'function') {
            const saved = await this.AgentRun.Save();
            if (!saved) {
                const detail = this.AgentRun.LatestResult?.CompleteMessage || 'AgentRun.Save() returned false';
                throw new Error(`Failed to save AgentRun step checkpoint metadata: ${detail}`);
            }
        }
    }

    /**
     * Persists a confirmed checkpoint reference into `AIAgentRun.Data` so wake restores it.
     * Checks `AgentRun.Save()` return value and throws on failure so callers never mark a pause
     * transition confirmed when durable persistence failed.
     */
    protected async persistSubstrateCheckpoint(checkpoint: SubstrateCheckpointReference): Promise<void> {
        if (!this.AgentRun) {
            return;
        }
        this.AgentRun.Data = AttachSubstrateCheckpointToRunData(this.AgentRun.Data, checkpoint);
        if (typeof this.AgentRun.Save === 'function') {
            const saved = await this.AgentRun.Save();
            if (!saved) {
                const detail = this.AgentRun.LatestResult?.CompleteMessage || 'AgentRun.Save() returned false';
                throw new Error(`Failed to save AgentRun checkpoint metadata: ${detail}`);
            }
        }
    }

    /** Records a failed hibernation checkpoint explicitly on the run row so AwaitingFeedback is never misleading. */
    protected async recordCheckpointFailureOnRun(errorMessage: string): Promise<void> {
        if (!this.AgentRun) {
            return;
        }
        this.AgentRun.Data = AttachSubstrateCheckpointErrorToRunData(this.AgentRun.Data, errorMessage);
        this.AgentRun.Status = 'Failed';
        this.AgentRun.Success = false;
        this.AgentRun.ErrorMessage = this.AgentRun.ErrorMessage
            ? `${this.AgentRun.ErrorMessage}

Sandbox checkpoint failed: ${errorMessage}`
            : `Sandbox checkpoint failed: ${errorMessage}`;
        if (typeof this.AgentRun.Save === 'function') {
            try {
                const saved = await this.AgentRun.Save();
                if (!saved) {
                    const detail = this.AgentRun.LatestResult?.CompleteMessage || 'AgentRun.Save() returned false';
                    this.lastSandboxCheckpointError = `${errorMessage}; additionally failed to persist Failed status: ${detail}`;
                    LogError(`Failed to persist checkpoint failure status on AgentRun: ${detail}`);
                }
            } catch (saveErr) {
                const detail = describeError(saveErr);
                this.lastSandboxCheckpointError = `${errorMessage}; additionally failed to persist Failed status: ${detail}`;
                LogError(`Failed to persist checkpoint failure status on AgentRun: ${detail}`);
            }
        }
    }

    protected _agentRunId(): string {
        return (this as unknown as { _agentRun?: { ID?: string } })._agentRun?.ID ?? 'unknown-run';
    }

    protected _agentRunAgentId(): string {
        return this._executeAgentParams()?.agent?.ID ?? '';
    }

    /**
     * The agent's type-specific configuration.
     *
     * Read from BaseAgent's `_executeParams`, NOT from `_agentConfig`: the latter is an
     * AgentConfiguration (agentType / systemPrompt / childPrompt) and carries no agent entity, so
     * reaching for `.agent` there silently yields undefined and every run fails with "does not name
     * a harness" no matter how it is configured.
     */
    protected _agentRunConversationId(): string | null {
        return (this as unknown as { _agentRun?: { ConversationID?: string | null } })._agentRun?.ConversationID ?? null;
    }

    protected _agentRunExternalSessionId(): string | undefined {
        const current = this.AgentRun?.ExternalSessionID?.trim();
        return current && current.length > 0 ? current : undefined;
    }

    protected _agentTypeConfiguration(): string | null {
        return this._executeAgentParams()?.agent?.TypeConfiguration ?? null;
    }

    private _executeAgentParams():
        | {
              agent?: { ID?: string; TypeConfiguration?: string | null };
              payload?: unknown;
              data?: Record<string, unknown>;
              context?: Record<string, unknown>;
          }
        | undefined {
        return (
            this as unknown as {
                _executeParams?: {
                    agent?: { ID?: string; TypeConfiguration?: string | null };
                    payload?: unknown;
                    data?: Record<string, unknown>;
                    context?: Record<string, unknown>;
                };
            }
        )._executeParams;
    }
}

function readDottedStringPath(root: unknown, dottedPath: string): string | undefined {
    let cursor: unknown = root;
    for (const segment of dottedPath.split('.')) {
        if (cursor === null || typeof cursor !== 'object' || Array.isArray(cursor)) {
            return undefined;
        }
        cursor = (cursor as Record<string, unknown>)[segment];
    }
    return typeof cursor === 'string' && cursor.trim().length > 0 ? cursor.trim() : undefined;
}

function isOutboundNetworkRequiredDriver(driverClass: string | null | undefined): boolean {
    switch (driverClass) {
        case 'ClaudeCodeCliAdapter':
        case 'ClaudeCodeCloudAdapter':
        case 'CodexAdapter':
        case 'CodexCloudAdapter':
        case 'AntigravityCliAdapter':
        case 'AntigravityCloudAdapter':
        case 'GeminiCliAdapter':
        case 'OpenCodeAdapter':
        case 'PiAdapter':
            return true;
        default:
            return false;
    }
}

function describeError(e: unknown): string {
    return e instanceof Error ? e.message : String(e);
}

const DEFAULT_ACTIVITY_HEARTBEAT_INTERVAL_MS = 60_000;
const MAX_STALL_TAIL_CHARS = 1500;

interface TurnAbortSignal {
    readonly kind: 'aborted';
}

const ABORT_SENTINEL: TurnAbortSignal = { kind: 'aborted' };

function isAbortSentinel(
    value: IteratorResult<HarnessTurnEvent> | TurnAbortSignal,
): value is TurnAbortSignal {
    return 'kind' in value && value.kind === 'aborted';
}

function resolveHeartbeatIntervalMs(seconds: number | undefined): number {
    if (typeof seconds === 'number' && Number.isFinite(seconds) && seconds >= 0) {
        return seconds * 1000;
    }
    return DEFAULT_ACTIVITY_HEARTBEAT_INTERVAL_MS;
}

function invokeActivityHeartbeat(
    callback: HarnessActivityHeartbeatCallback,
    info: HarnessActivityHeartbeatInfo,
): void {
    try {
        const result = callback(info);
        if (result && typeof result.then === 'function') {
            void result.catch((err) => {
                LogError(`Harness onActivityHeartbeat callback rejected: ${describeError(err)}`);
            });
        }
    } catch (err) {
        LogError(`Harness onActivityHeartbeat callback threw: ${describeError(err)}`);
    }
}

type CanonicalJsonValue =
    | string
    | number
    | boolean
    | null
    | CanonicalJsonValue[]
    | { [key: string]: CanonicalJsonValue };

function canonicalizeJsonValue(value: CanonicalJsonValue): CanonicalJsonValue {
    if (value === null || typeof value !== 'object') {
        return value;
    }
    if (Array.isArray(value)) {
        return value.map((item) => canonicalizeJsonValue(item));
    }
    const sorted: { [key: string]: CanonicalJsonValue } = {};
    for (const key of Object.keys(value).sort()) {
        sorted[key] = canonicalizeJsonValue(value[key]);
    }
    return sorted;
}

/**
 * Produces a deterministic canonical representation of a tool call's serialized arguments by
 * recursively sorting JSON object keys. Non-JSON strings fall back to their trimmed text.
 */
export function CanonicalizeToolInput(argumentsJson: string | undefined): string {
    if (argumentsJson === undefined) {
        return '';
    }
    const trimmed = argumentsJson.trim();
    if (!trimmed) {
        return '';
    }
    try {
        const parsed = JSON.parse(trimmed) as CanonicalJsonValue;
        return JSON.stringify(canonicalizeJsonValue(parsed));
    } catch {
        return trimmed;
    }
}

function buildToolCallSignature(toolName: string, argumentsJson: string | undefined): string {
    return `${toolName.trim()}\u0000${CanonicalizeToolInput(argumentsJson)}`;
}

function formatRecentOutputTail(recentOutputLines: readonly string[]): string {
    if (recentOutputLines.length === 0) {
        return '';
    }
    const joined = recentOutputLines.join('\n');
    const clipped =
        joined.length > MAX_STALL_TAIL_CHARS
            ? `...${joined.slice(joined.length - MAX_STALL_TAIL_CHARS)}`
            : joined;
    return `\nRecent output tail:\n${clipped}`;
}

function buildIdleStallReason(
    maxIdleSeconds: number,
    lastEventType: string | undefined,
    recentOutputLines: readonly string[],
): string {
    const base =
        `Harness turn stalled: no stream activity for configured limits.maxIdleSeconds (${maxIdleSeconds}s) ` +
        `(last event: ${lastEventType ?? 'none'}).`;
    return `${base}${formatRecentOutputTail(recentOutputLines)}`;
}

function buildToolLoopStallReason(
    toolName: string,
    consecutiveCount: number,
    threshold: number,
    recentOutputLines: readonly string[],
): string {
    const base =
        `Harness turn stalled: repeated identical tool call '${toolName}' ${consecutiveCount} consecutive times ` +
        `(exceeded limits.maxConsecutiveIdenticalToolCalls=${threshold}).`;
    return `${base}${formatRecentOutputTail(recentOutputLines)}`;
}

function isLoopbackMcpUrl(rawUrl: string): boolean {
    try {
        const parsed = new URL(rawUrl);
        const host = parsed.hostname.toLowerCase();
        return (
            host === 'localhost' ||
            host === '127.0.0.1' ||
            host === '0.0.0.0' ||
            host === '::1' ||
            host === '[::1]'
        );
    } catch {
        return false;
    }
}

function resolveMaxAccountSwitches(configured: number | undefined): number {
    if (typeof configured === 'number' && Number.isFinite(configured) && configured >= 0) {
        return Math.floor(configured);
    }
    return DEFAULT_MAX_ACCOUNT_SWITCHES_PER_RUN;
}

function extractOriginalObjective(promptParams: AIPromptParams): string {
    const messages = promptParams.conversationMessages ?? [];
    const firstUser = messages.find((m) => m.role === 'user') ?? messages[0];
    if (!firstUser) {
        return '';
    }
    const raw =
        typeof firstUser.content === 'string'
            ? firstUser.content
            : JSON.stringify(firstUser.content ?? '');
    const normalized = raw.replace(/\s+/g, ' ').trim();
    return normalized.length > 600 ? `${normalized.slice(0, 597)}...` : normalized;
}
