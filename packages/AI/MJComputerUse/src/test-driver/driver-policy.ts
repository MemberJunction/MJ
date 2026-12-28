/**
 * The decisions `ComputerUseTestDriver` makes, as pure functions.
 *
 * Nothing here does I/O or touches the engine. The driver gathers the signals and
 * executes the outcome; this module only decides — which is what makes every
 * policy below unit-testable without standing up a driver, a browser, or a model.
 */
import type { JudgeCriterionInput, OracleResult } from '@memberjunction/testing-engine';
import { ReadJudgeCriteriaList } from '@memberjunction/testing-engine';
import type { ComputerUseStatus, ComputerUseFailureReason, BrowserDiagnosticEvent, ReplayHealPolicy, ComputerUseTrace, ReplayTier } from '@memberjunction/computer-use';
import type { LogprobHealProvider, MJRunComputerUseParams } from '../types/mj-params.js';
import { ComputerUseTestConfig } from './types';

// ─── Replay-script policy ──────────────────────────────────

/**
 * Whether the run perceives by element grounding. On unless a test opts out: a
 * coordinate click records a target with no selector and no role/name to heal
 * from, so grounding is the precondition for the replay tier existing at all.
 */
export function UsesElementGrounding(config: ComputerUseTestConfig): boolean {
    return config.elementGrounding ?? true;
}

/** @deprecated Use {@link UsesElementGrounding}. */
export function usesElementGrounding(config: ComputerUseTestConfig): boolean {
    return UsesElementGrounding(config);
}

/**
 * How far a diverged replay step may be repaired. `'llm'` unless a test says
 * otherwise, which is the behaviour a script gets while it is still earning
 * trust. `'off'` makes the recorded step a contract — pair it with
 * `AllowLLMFallback: false` for a run with no model in it at all.
 */
export function ResolveReplayHeal(config: ComputerUseTestConfig): ReplayHealPolicy {
    return config.replayHeal ?? 'llm';
}

/** @deprecated Use {@link ResolveReplayHeal}. */
export function resolveReplayHeal(config: ComputerUseTestConfig): ReplayHealPolicy {
    return ResolveReplayHeal(config);
}

/**
 * Whether a green, recordable LLM run may store its replay script. On unless a
 * test opts out — the opt-out is for a test still being authored, or one whose
 * trajectory should not become the baseline later runs replay.
 */
export function RecordsReplayScript(config: ComputerUseTestConfig): boolean {
    return config.recordReplayScript ?? true;
}

/** @deprecated Use {@link RecordsReplayScript}. */
export function recordsReplayScript(config: ComputerUseTestConfig): boolean {
    return RecordsReplayScript(config);
}

/** True when a step of the script types a password variable, so the script contains a login. */
function scriptLogsIn(trace: ComputerUseTrace): boolean {
    return trace.Steps.some(s => s.Action.Method === 'type' && /^%\w*password\w*%$/i.test(s.Action.Text ?? ''));
}

/**
 * Picks the browser session strategy for a test. A strategy set on the test wins.
 * A script that contains a login starts in a context with no saved session
 * ('new-clean'), because its login steps need the logged-out page. All other
 * tests use the default ('new').
 */
export function ResolveBrowserSession(config: ComputerUseTestConfig, trace: ComputerUseTrace | null | undefined): string {
    if (config.browserSession) {
        return config.browserSession;
    }
    return trace && scriptLogsIn(trace) ? 'new-clean' : 'new';
}

/** Run-level replay settings. A set value wins over the setting of each test. */
export interface ReplayRunOverrides {
    AllowLLMFallback?: boolean;
    ReplayHeal?: ReplayHealPolicy;
    RecordReplayScript?: boolean;
    /** The tier every test of the run uses, as `forceTier` does for one test. */
    ForceTier?: ReplayTier;
}

const REPLAY_HEAL_POLICIES: readonly ReplayHealPolicy[] = ['llm', 'deterministic', 'off'];
const REPLAY_TIERS: readonly ReplayTier[] = ['replay', 'replay-with-heal', 'llm'];

function readBooleanSwitch(raw: string | undefined): boolean | undefined {
    const value = raw?.trim().toLowerCase();
    if (value === 'true' || value === '1') {
        return true;
    }
    if (value === 'false' || value === '0') {
        return false;
    }
    return undefined;
}

/**
 * Reads the run-level replay settings from environment variables:
 * `CU_REPLAY_ALLOW_LLM_FALLBACK`, `CU_REPLAY_HEAL`, `CU_RECORD_REPLAY_SCRIPT` and `CU_FORCE_TIER`.
 * A variable that is not set, or holds an unknown value, gives no override.
 */
export function ReadReplayRunOverrides(env: Record<string, string | undefined>): ReplayRunOverrides {
    const overrides: ReplayRunOverrides = {};
    const fallback = readBooleanSwitch(env.CU_REPLAY_ALLOW_LLM_FALLBACK);
    if (fallback !== undefined) {
        overrides.AllowLLMFallback = fallback;
    }
    const heal = REPLAY_HEAL_POLICIES.find(p => p === env.CU_REPLAY_HEAL?.trim().toLowerCase());
    if (heal) {
        overrides.ReplayHeal = heal;
    }
    const record = readBooleanSwitch(env.CU_RECORD_REPLAY_SCRIPT);
    if (record !== undefined) {
        overrides.RecordReplayScript = record;
    }
    const tier = REPLAY_TIERS.find(t => t === env.CU_FORCE_TIER?.trim().toLowerCase());
    if (tier) {
        overrides.ForceTier = tier;
    }
    return overrides;
}

type PromptModelOverrides = Pick<MJRunComputerUseParams,
    'ControllerPromptModelOverride' | 'JudgePromptModelOverride' | 'HealPromptModelOverride' |
    'ControllerGeneration' | 'JudgeGeneration'>;

function readEffortLevel(raw?: string): number | string | undefined {
    const value = raw?.trim();
    if (!value) {
        return undefined;
    }
    const numeric = Number(value);
    return Number.isFinite(numeric) ? numeric : value.toLowerCase();
}

/** Read per-run stored prompt overrides. Empty Compose defaults leave the test configuration intact. */
export function ReadPromptModelOverrides(env: Record<string, string | undefined>): PromptModelOverrides {
    const overrides: PromptModelOverrides = {};
    const vendor = env.CU_MODEL_VENDOR?.trim();
    const hint = vendor ? { Vendor: vendor } : {};
    const controller = env.CU_CONTROLLER_MODEL?.trim();
    const judge = env.CU_JUDGE_MODEL?.trim();
    const heal = env.CU_HEAL_MODEL?.trim();
    if (controller) {
        overrides.ControllerPromptModelOverride = { Model: controller, ...hint };
    }
    if (judge) {
        overrides.JudgePromptModelOverride = { Model: judge, ...hint };
    }
    if (heal) {
        overrides.HealPromptModelOverride = { Model: heal, ...hint };
    }
    const controllerEffort = readEffortLevel(env.CU_CONTROLLER_EFFORT_LEVEL);
    const judgeEffort = readEffortLevel(env.CU_JUDGE_EFFORT_LEVEL);
    if (controllerEffort !== undefined) {
        overrides.ControllerGeneration = { effortLevel: controllerEffort };
    }
    if (judgeEffort !== undefined) {
        overrides.JudgeGeneration = { effortLevel: judgeEffort };
    }
    return overrides;
}

// ─── Grounding, logprob self-heal & veto safety policy ───

/** Effective grounding & safety settings resolved from defaults ← suite/test config ← `MJ_COMPUTER_USE_*` env vars. */
export interface ResolvedGroundingPolicy {
    /** Enable deterministic grounding enhancements (synonyms, row proximity, task-ranked serialization). Default: `true`. */
    DeterministicGrounding: boolean;
    /** Enable opt-in single-token logprob + shuffled-list self-heal. Default: `false`. */
    LogprobHealEnabled: boolean;
    /** Model identifier or configured MJ `AI Model` name. */
    Model?: string;
    /** Optional HTTP endpoint URL (e.g. `http://127.0.0.1:8080/v1` or `http://127.0.0.1:11434`). */
    Endpoint?: string;
    /** True when {@link Endpoint} originated from trusted operator env vars (not test JSON config). */
    EndpointFromEnv?: boolean;
    /** Optional explicit provider hint (`'llamacpp' | 'ollama' | 'openai' | 'mj-model'`). */
    Provider?: LogprobHealProvider;
    /** Optional calibrated softmax probability threshold in `(0, 1]`. */
    MinConfidence?: number;
    /** Optional top-1 vs top-2 margin threshold in `[0, 1]`. */
    MinMargin?: number;
    /** Whether to run the deterministic shuffled-list consistency pass (default `true`). */
    VerifyOrderInvariance?: boolean;
    /** Enable opt-in `VetoOnlySafetyGate` before browser actions execute. Default: `false`. */
    VetoOnlySafetyEnabled: boolean;
    /** Optional `log P(yes) - log P(no)` threshold for local safety model vetoes. */
    VetoLogOddsThreshold?: number;
    /** When true, `VetoOnlySafetyGate` vetoes actions if the configured safety LLM call errors or times out. Default: `false`. */
    VetoFailClosedOnLLMError?: boolean;
}

const LOGPROB_HEAL_PROVIDERS: readonly LogprobHealProvider[] = ['llamacpp', 'ollama', 'openai', 'mj-model'];

/** Minimum accepted log-odds threshold (`log P(yes) - log P(no)`) — beyond -50 nats is numerically saturated (~10^-22). */
export const MIN_VETO_LOG_ODDS_THRESHOLD = -50; // Extreme safety-veto floor in nats

/** Maximum accepted log-odds threshold (`log P(yes) - log P(no)`) — beyond +50 nats is numerically saturated. */
export const MAX_VETO_LOG_ODDS_THRESHOLD = 50; // Extreme permissive ceiling in nats

function readFiniteNumber(raw: string | undefined, min: number, max: number, exclusiveMin: boolean = false): number | undefined {
    const trimmed = raw?.trim();
    if (!trimmed) {
        return undefined;
    }
    const parsed = Number(trimmed);
    if (!Number.isFinite(parsed)) {
        return undefined;
    }
    if (exclusiveMin ? parsed <= min : parsed < min) {
        return undefined;
    }
    if (parsed > max) {
        return undefined;
    }
    return parsed;
}

/**
 * Reads run-level grounding, logprob self-heal, and veto-only safety overrides from environment variables:
 * - `MJ_COMPUTER_USE_DETERMINISTIC_GROUNDING` (`1`/`true`/`0`/`false`)
 * - `MJ_COMPUTER_USE_LOGPROB_HEAL` (`1`/`true`/`0`/`false`)
 * - `MJ_COMPUTER_USE_LOGPROB_MODEL` (model ID or MJ `AI Model` name)
 * - `MJ_COMPUTER_USE_LOGPROB_ENDPOINT` (`http(s)://...` endpoint URL)
 * - `MJ_COMPUTER_USE_LOGPROB_PROVIDER` (`llamacpp` | `ollama` | `openai` | `mj-model`)
 * - `MJ_COMPUTER_USE_LOGPROB_MIN_CONFIDENCE` (`(0, 1]`)
 * - `MJ_COMPUTER_USE_LOGPROB_MIN_MARGIN` (`[0, 1]`)
 * - `MJ_COMPUTER_USE_LOGPROB_VERIFY_ORDER` (`1`/`true`/`0`/`false`)
 * - `MJ_COMPUTER_USE_VETO_SAFETY` (`1`/`true`/`0`/`false`)
 * - `MJ_COMPUTER_USE_VETO_THRESHOLD` (finite log-odds threshold)
 * - `MJ_COMPUTER_USE_VETO_FAIL_CLOSED` (`1`/`true`/`0`/`false`)
 *
 * Invalid or unset scalar values are ignored cleanly without throwing; endpoint allowlist
 * validation is enforced fail-closed by `ResolveLogprobLLM` so a disallowed endpoint never
 * silently falls back to a default cloud provider.
 */
export function ReadGroundingRunOverrides(env: Record<string, string | undefined>): Partial<ResolvedGroundingPolicy> {
    const overrides: Partial<ResolvedGroundingPolicy> = {};

    const deterministic = readBooleanSwitch(env.MJ_COMPUTER_USE_DETERMINISTIC_GROUNDING);
    if (deterministic !== undefined) {
        overrides.DeterministicGrounding = deterministic;
    }

    const logprobHeal = readBooleanSwitch(env.MJ_COMPUTER_USE_LOGPROB_HEAL);
    if (logprobHeal !== undefined) {
        overrides.LogprobHealEnabled = logprobHeal;
    }

    const model = env.MJ_COMPUTER_USE_LOGPROB_MODEL?.trim();
    if (model) {
        overrides.Model = model;
    }

    const endpoint = env.MJ_COMPUTER_USE_LOGPROB_ENDPOINT?.trim();
    if (endpoint) {
        overrides.Endpoint = endpoint;
        overrides.EndpointFromEnv = true;
    }

    const providerRaw = env.MJ_COMPUTER_USE_LOGPROB_PROVIDER?.trim().toLowerCase();
    const provider = LOGPROB_HEAL_PROVIDERS.find(p => p === providerRaw);
    if (provider) {
        overrides.Provider = provider;
    }

    const minConfidence = readFiniteNumber(env.MJ_COMPUTER_USE_LOGPROB_MIN_CONFIDENCE, 0, 1, true);
    if (minConfidence !== undefined) {
        overrides.MinConfidence = minConfidence;
    }

    const minMargin = readFiniteNumber(env.MJ_COMPUTER_USE_LOGPROB_MIN_MARGIN, 0, 1, false);
    if (minMargin !== undefined) {
        overrides.MinMargin = minMargin;
    }

    const verifyOrder = readBooleanSwitch(env.MJ_COMPUTER_USE_LOGPROB_VERIFY_ORDER);
    if (verifyOrder !== undefined) {
        overrides.VerifyOrderInvariance = verifyOrder;
    }

    const vetoSafety = readBooleanSwitch(env.MJ_COMPUTER_USE_VETO_SAFETY);
    if (vetoSafety !== undefined) {
        overrides.VetoOnlySafetyEnabled = vetoSafety;
    }

    const vetoThreshold = readFiniteNumber(
        env.MJ_COMPUTER_USE_VETO_THRESHOLD,
        MIN_VETO_LOG_ODDS_THRESHOLD,
        MAX_VETO_LOG_ODDS_THRESHOLD,
        false
    );
    if (vetoThreshold !== undefined) {
        overrides.VetoLogOddsThreshold = vetoThreshold;
    }

    const vetoFailClosed = readBooleanSwitch(env.MJ_COMPUTER_USE_VETO_FAIL_CLOSED);
    if (vetoFailClosed !== undefined) {
        overrides.VetoFailClosedOnLLMError = vetoFailClosed;
    }

    return overrides;
}

function readConfigBoolean(val: unknown): boolean | undefined {
    return typeof val === 'boolean' ? val : undefined;
}

function readConfigString(val: unknown): string | undefined {
    if (typeof val !== 'string') {
        return undefined;
    }
    const trimmed = val.trim();
    return trimmed || undefined;
}

function readConfigNumber(val: unknown, min: number, max: number, exclusiveMin: boolean = false): number | undefined {
    if (typeof val !== 'number' || !Number.isFinite(val)) {
        return undefined;
    }
    if (exclusiveMin ? val <= min : val < min) {
        return undefined;
    }
    if (val > max) {
        return undefined;
    }
    return val;
}

function isPlainRecord(val: unknown): val is Record<string, unknown> {
    return Boolean(val) && typeof val === 'object' && !Array.isArray(val);
}

function readConfigProvider(val: unknown): LogprobHealProvider | undefined {
    if (typeof val !== 'string') {
        return undefined;
    }
    const lower = val.trim().toLowerCase();
    const matched = LOGPROB_HEAL_PROVIDERS.find(p => p === lower);
    if (matched) {
        return matched;
    }
    // Preserve non-empty unrecognized provider strings so ResolveLogprobLLM rejects them
    // explicitly instead of silently falling back to provider inference (M11).
    return lower ? (val.trim() as LogprobHealProvider) : undefined;
}

/**
 * Resolve effective grounding, logprob self-heal, and veto-only safety settings for a test run.
 * Precedence: `MJ_COMPUTER_USE_*` env vars > `config.grounding` > defaults
 * (`DeterministicGrounding: true`, `LogprobHealEnabled: false`, `VetoOnlySafetyEnabled: false`).
 */
export function ResolveGroundingPolicy(
    config: ComputerUseTestConfig,
    env: Record<string, string | undefined> = process.env
): ResolvedGroundingPolicy {
    const cfg = isPlainRecord(config.grounding) ? config.grounding : undefined;
    const overrides = ReadGroundingRunOverrides(env);
    const configEndpoint = readConfigString(cfg?.endpoint);
    const endpoint = overrides.Endpoint ?? configEndpoint;

    return {
        DeterministicGrounding: overrides.DeterministicGrounding ?? readConfigBoolean(cfg?.deterministicGrounding) ?? true,
        LogprobHealEnabled: overrides.LogprobHealEnabled ?? readConfigBoolean(cfg?.logprobHeal) ?? false,
        Model: overrides.Model ?? readConfigString(cfg?.model),
        Endpoint: endpoint,
        EndpointFromEnv: overrides.Endpoint !== undefined ? true : false,
        Provider: overrides.Provider ?? readConfigProvider(cfg?.provider),
        MinConfidence: overrides.MinConfidence ?? readConfigNumber(cfg?.minConfidence, 0, 1, true),
        MinMargin: overrides.MinMargin ?? readConfigNumber(cfg?.minMargin, 0, 1, false),
        VerifyOrderInvariance: overrides.VerifyOrderInvariance ?? readConfigBoolean(cfg?.verifyOrderInvariance),
        VetoOnlySafetyEnabled: overrides.VetoOnlySafetyEnabled ?? readConfigBoolean(cfg?.vetoOnlySafety) ?? false,
        VetoLogOddsThreshold: overrides.VetoLogOddsThreshold ?? readConfigNumber(cfg?.vetoLogOddsThreshold, MIN_VETO_LOG_ODDS_THRESHOLD, MAX_VETO_LOG_ODDS_THRESHOLD, false),
        VetoFailClosedOnLLMError: overrides.VetoFailClosedOnLLMError ?? readConfigBoolean(cfg?.vetoFailClosed),
    };
}

// ─── Oracle gating ─────────────────────────────────────────

/**
 * Oracle types that are advisory by default. `step-count` is one because the
 * engine already caps steps at the same limit, so gating on it is a tautology.
 */
const DEFAULT_ADVISORY_TYPES = new Set<string>(['step-count']);

/**
 * The inline criteria verdict is advisory unless the test opts in with
 * `gateInlineVerdicts: true`.
 */
export function InlineVerdictIsAdvisory(config: ComputerUseTestConfig): boolean {
    return config.gateInlineVerdicts !== true;
}

/** An explicit per-oracle `advisory` value wins; otherwise the type's default applies. */
export function IsOracleAdvisory(type: string, explicitAdvisory?: boolean): boolean {
    return explicitAdvisory ?? DEFAULT_ADVISORY_TYPES.has(type);
}

/** @deprecated Use {@link IsOracleAdvisory}. */
export function isOracleAdvisory(type: string, explicitAdvisory?: boolean): boolean {
    return IsOracleAdvisory(type, explicitAdvisory);
}

/**
 * The gating subset of oracle results — the ones that decide Passed/Failed.
 * Advisory results are still reported and scored, just not gating, so an
 * efficiency signal can inform the score without failing a successful run.
 */
export function PartitionGatingOracles(results: OracleResult[]): OracleResult[] {
    return results.filter(r => r.advisory !== true);
}

/** @deprecated Use {@link PartitionGatingOracles}. */
export function partitionGatingOracles(results: OracleResult[]): OracleResult[] {
    return PartitionGatingOracles(results);
}

// ─── Failure-artifact retention ────────────────────────────

/**
 * Forensic-trace retention. Tracing costs ~5–15% per run, hence the `off` default.
 * - `off`               — never trace.
 * - `retain-on-failure` — trace every run; keep the artifact only on failure.
 * - `on`                — trace every run; always keep it.
 */
export type ArtifactRetentionPolicy = 'off' | 'retain-on-failure' | 'on';

/** Both keeping policies must trace during the run — you cannot retain what you never captured. */
export function ShouldCaptureArtifact(policy: ArtifactRetentionPolicy): boolean {
    return policy !== 'off';
}

/** @deprecated Use {@link ShouldCaptureArtifact}. */
export function shouldCaptureArtifact(policy: ArtifactRetentionPolicy): boolean {
    return ShouldCaptureArtifact(policy);
}

/** Whether to keep a captured artifact. An unkept one is deleted rather than emitted. */
export function ShouldRetainArtifact(policy: ArtifactRetentionPolicy, passed: boolean): boolean {
    if (policy === 'on') {
        return true;
    }
    if (policy === 'retain-on-failure') {
        return !passed;
    }
    return false;
}

/** @deprecated Use {@link ShouldRetainArtifact}. */
export function shouldRetainArtifact(policy: ArtifactRetentionPolicy, passed: boolean): boolean {
    return ShouldRetainArtifact(policy, passed);
}

// ─── Signal divergence ─────────────────────────────────────

/**
 * The three independent "did the goal succeed?" signals for a run.
 *
 * They are kept separate rather than merged into one status because their
 * *divergence* is the measurement: the field's replication trouble (browser-use
 * 89%→60% on re-run, 20–50% self-report inflation) shows up as agreement drift
 * long before it shows up as a pass-rate change. A prompt change that inflates
 * judge↔self-report agreement is a regression even when pass rates improve.
 */
export interface DivergenceSignals {
    /** The controller believed it was done (asked for judgement, no further actions). */
    SelfReportDone: boolean;
    /** The judge's final verdict was Done. */
    JudgeDone: boolean;
    /** Every gating oracle passed. */
    OraclesPassed: boolean;
}

/** The signals plus their pairwise agreement — stamped on the run's `actualOutput`. */
export interface DivergenceReport extends DivergenceSignals {
    SelfVsJudgeAgree: boolean;
    JudgeVsOracleAgree: boolean;
    SelfVsOracleAgree: boolean;
    /** All three agree — the healthy case. */
    Unanimous: boolean;
}

export function ComputeDivergence(s: DivergenceSignals): DivergenceReport {
    const selfVsJudgeAgree = s.SelfReportDone === s.JudgeDone;
    const judgeVsOracleAgree = s.JudgeDone === s.OraclesPassed;
    const selfVsOracleAgree = s.SelfReportDone === s.OraclesPassed;
    return {
        ...s,
        SelfVsJudgeAgree: selfVsJudgeAgree,
        JudgeVsOracleAgree: judgeVsOracleAgree,
        SelfVsOracleAgree: selfVsOracleAgree,
        Unanimous: selfVsJudgeAgree && judgeVsOracleAgree,
    };
}

/** @deprecated Use {@link ComputeDivergence}. */
export function computeDivergence(s: DivergenceSignals): DivergenceReport {
    return ComputeDivergence(s);
}

// ─── Console log filtering ─────────────────────────────────

/**
 * How much per-step chatter reaches the console. Two rules keep this honest:
 * filtering is console-only — every message still reaches the test-run log record
 * at its true level — and suppression is an explicit deny-list, so an
 * unrecognized message is always shown and a novel error can never be filtered
 * out silently.
 *
 * A 155-test run emitted a 4.5MB console log in which the signal was buried;
 * 1.7MB of it was the raw model response, logged once per step.
 */
export type ConsoleLogLevel = 'quiet' | 'normal' | 'verbose';

const LEVELS: ConsoleLogLevel[] = ['quiet', 'normal', 'verbose'];
export const DEFAULT_CONSOLE_LOG_LEVEL: ConsoleLogLevel = 'normal';

/** Resolve `CU_LOG_LEVEL`. A bad value must never make a run noisier or crash it. */
export function ResolveConsoleLogLevel(raw: string | undefined): ConsoleLogLevel {
    const v = (raw ?? '').trim().toLowerCase();
    return (LEVELS as string[]).includes(v) ? (v as ConsoleLogLevel) : DEFAULT_CONSOLE_LOG_LEVEL;
}

/** @deprecated Use {@link ResolveConsoleLogLevel}. */
export function resolveConsoleLogLevel(raw: string | undefined): ConsoleLogLevel {
    return ResolveConsoleLogLevel(raw);
}

/** Fires every step of every test and says nothing about progress. Shown only at `verbose`. */
const CHATTER = [
    /^Step \d+\/\d+$/,
    /screenshot captured/i,
    /page settled in/i,
    /settle budget expired/i,
    /element grounding: \d+ interactive elements/i,
    /controller response: \d+ actions/i,
    /^Step \d+ — reasoning:/i,
    /actions \(1000x1000 space\)/i,
    /completed in \d+ms \(settle/i,
    /Executing controller prompt via AIPromptRunner/i,
    /AIPromptRunner response: \d+ chars/i,
    /AIPromptRunner raw response/i,             // 1.7MB of the old log on its own
    /Executing judge prompt via AIPromptRunner/i,
    /skipping judge: visible state unchanged/i,
    /Browser closed/i,
    /judge verdict served from the cross-attempt cache/i,
    // Per-test config echo: constant across the run and already in the report.
    /^MaxSteps: \d+, Headless:/i,
    /^(ControllerModel|JudgeModel|Tools): /i,
    /^Browser launched$/i,
    /^Navigated to start URL/i,
    /^StartUrl: /i,
    /^Run starting — Goal:/i,
];

/** The run's story — tier decisions, checkpoints, verdicts, terminals. Shown even at `quiet`. */
const MILESTONE = [
    /checkpoint/i,
    /judge verdict:/i,
    /^Replay /i,
    /\bTier:/i,
    /diverged|healed/i,
    /goal postconditions/i,
    /time budget|wall-clock|budget exceeded/i,
    /loop trip|loop persisted/i,
    /impossible/i,
    /exhausted all \d+ steps/i,
    /auth detour|identity provider/i,
    /Failure class:/i,
    /Starting Computer Use test|Executing Computer Use:|Computer Use test (completed|failed)/i,
    /browser diagnostics/i,
    /Divergence:/i,
    /timed out|cancelled/i,
    /Not recording|Recorded replay script|Could not save replay script/i,
];

/**
 * `warn`/`error` always pass; `verbose` passes everything; `quiet` passes only
 * milestones; `normal` passes everything except recognized chatter.
 */
export function ShouldLogToConsole(
    level: 'info' | 'warn' | 'error' | 'debug',
    message: string,
    consoleLevel: ConsoleLogLevel
): boolean {
    if (level === 'warn' || level === 'error') {
        return true;
    }
    if (consoleLevel === 'verbose') {
        return true;
    }
    if (level === 'debug') {
        return false;
    }
    const text = message ?? '';
    if (consoleLevel === 'quiet') {
        return MILESTONE.some(re => re.test(text));
    }
    return !CHATTER.some(re => re.test(text));
}

/** @deprecated Use {@link ShouldLogToConsole}. */
export function shouldLogToConsole(
    level: 'info' | 'warn' | 'error' | 'debug',
    message: string,
    consoleLevel: ConsoleLogLevel
): boolean {
    return ShouldLogToConsole(level, message, consoleLevel);
}

/**
 * Short, stable tag for a test — `T045` from "T045 - Query Left-Panel Navigation".
 * Parallel workers interleave output, so without it you cannot tell which test a
 * line belongs to.
 */
export function TestTag(testName: string | undefined): string {
    const name = (testName ?? '').trim();
    const m = name.match(/^(T\d+)\b/);
    if (m) {
        return m[1];
    }
    return name ? name.slice(0, 12).trim() : '?';
}

/** @deprecated Use {@link TestTag}. */
export function testTag(testName: string | undefined): string {
    return TestTag(testName);
}

export function FormatConsoleLine(testName: string | undefined, message: string): string {
    return `[${TestTag(testName)}] ${message}`;
}

/** @deprecated Use {@link FormatConsoleLine}. */
export function formatConsoleLine(testName: string | undefined, message: string): string {
    return FormatConsoleLine(testName, message);
}

// ─── Failure classification ────────────────────────────────

/** The failure taxonomy. Success is `null`, not a member. */
export type ComputerUseFailureClass =
    | 'infra'
    | 'auth-detour'
    | 'app-error'
    | 'loop-detected'
    | 'cancelled'
    | 'impossible'
    | 'timeout-stuck'
    | 'timeout-progressing'
    | 'stuck-page'
    | 'env-stall'
    | 'judge-disagreement'
    | 'assertion'
    | 'unknown';

/** Signals extracted from a finished run, consumed by {@link classifyFailure}. */
export interface FailureSignals {
    status: ComputerUseStatus;  // case-violation-ok-legacy-back-compat: the old name is also read off a value typed `any`, where a rename would compile and silently return undefined
    /** Engine-named failure reason, when set (e.g. 'LoopDetected'). */
    FailureReason?: ComputerUseFailureReason;
    HasCrash: boolean;
    /** A severe, likely-deterministic browser fault — see {@link isSevereBrowserFault}. */
    HasAppError: boolean;
    /** The settle loop gave up on the final step(s) — the page never settled. */
    SettleBudgetExhausted: boolean;
    /** The last few frames were perceptually stable (stuck) rather than changing. */
    TailHashStable: boolean;
    BeaconConfigured: boolean;
    BeaconEverReady: boolean;
    /** At least one gating oracle failed. */
    OraclesFailed: boolean;
}

/** Requests cancelled by navigation — routine in an SPA the agent drives, not app faults. */
const BENIGN_ABORT_RE = /ERR_ABORTED|NS_BINDING_ABORTED|ERR_CANCELL?ED/i;

/**
 * Whether a diagnostic is severe enough for the zero-retry `app-error` class.
 * Console errors don't qualify — a live SPA emits them constantly during normal
 * navigation — and neither do navigation-aborted requests. `crash` is handled
 * upstream as `infra`.
 */
export function IsSevereBrowserFault(d: BrowserDiagnosticEvent): boolean {
    if (d.type === 'pageerror') {
        return true;
    }
    if (d.type === 'requestfailed') {
        return !BENIGN_ABORT_RE.test(d.message ?? '');
    }
    return false;
}

/** @deprecated Use {@link IsSevereBrowserFault}. */
export function isSevereBrowserFault(d: BrowserDiagnosticEvent): boolean {
    return IsSevereBrowserFault(d);
}

/**
 * Classify a finished run, or return `null` when it succeeded. First match wins,
 * so the order below *is* the precedence.
 *
 * The one ordering that was learned the hard way: the engine's explicit terminal
 * verdicts must outrank `hasAppError`, which is only a passive observation that
 * the app logged something. `hasAppError` used to come third and masked those
 * verdicts as `app-error` — and because `app-error` gets zero retries, that turned
 * flaky agent loops and timeouts into hard failures and cratered the pass rate.
 */
export function ClassifyFailure(s: FailureSignals): ComputerUseFailureClass | null {
    if (s.status === 'Completed' && !s.OraclesFailed) {
        return null;
    }
    // A crashed renderer or engine-level error is the authoritative root cause.
    if (s.HasCrash || s.status === 'Error') {
        return 'infra';
    }
    // Likewise an auth detour past the watchdog's cap: its own 401/403s are the
    // symptom, so this must outrank the `app-error` they would register as.
    if (s.FailureReason === 'AuthDetour') {
        return 'auth-detour';
    }
    // An explicit engine verdict, and a retryable one, so it beats incidental app noise.
    if (s.FailureReason === 'LoopDetected') {
        return 'loop-detected';
    }
    if (s.status === 'Cancelled') {
        return 'cancelled';
    }
    if (s.status === 'Impossible') {
        return 'impossible';
    }
    // Split by whether the page was still changing when the budget expired.
    if (s.status === 'TimeBudgetExceeded') {
        return s.TailHashStable ? 'timeout-stuck' : 'timeout-progressing';
    }
    // No more-specific verdict above, and still the likelier root cause than the
    // soft symptom heuristics below.
    if (s.HasAppError) {
        return 'app-error';
    }
    if (s.SettleBudgetExhausted && s.TailHashStable) {
        return 'stuck-page';
    }
    // A declared beacon that never fired, with no app errors: the app never became
    // ready, which is distinct from the agent getting lost.
    if (s.BeaconConfigured && !s.BeaconEverReady) {
        return 'env-stall';
    }
    // The engine terminated the run Failed — e.g. the controller declared completion
    // and the judge kept disagreeing.
    if (s.status === 'Failed') {
        return 'judge-disagreement';
    }
    if (s.OraclesFailed) {
        return 'assertion';
    }
    return 'unknown';
}

/** @deprecated Use {@link ClassifyFailure}. */
export function classifyFailure(s: FailureSignals): ComputerUseFailureClass | null {
    return ClassifyFailure(s);
}

// ─── Suite-level configuration ─────────────────────────────

/**
 * The `TestSuite.Configuration.computerUse` block: any subset of the per-test
 * config, applied suite-wide. It rides the `suiteContext` bag that already
 * carries `applicationContext`, so suite-wide policy — the regression profile is
 * just `{ elementGrounding: true, generation: { temperature: 0 } }` — has a home
 * that isn't "edit every test file".
 */
export type ComputerUseSuiteConfig = Partial<ComputerUseTestConfig>;

/**
 * Read the suite-level block. Undefined when there is no suite, no block, or the
 * block isn't a plain object — a malformed value is ignored rather than thrown,
 * so the run proceeds on per-test config plus baked defaults.
 */
export function ReadSuiteComputerUseConfig(
    suiteContext: { [key: string]: unknown } | undefined
): ComputerUseSuiteConfig | undefined {
    const raw = suiteContext?.computerUse;
    if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
        return raw as ComputerUseSuiteConfig;
    }
    return undefined;
}

/** @deprecated Use {@link ReadSuiteComputerUseConfig}. */
export function readSuiteComputerUseConfig(
    suiteContext: { [key: string]: unknown } | undefined
): ComputerUseSuiteConfig | undefined {
    return ReadSuiteComputerUseConfig(suiteContext);
}

/**
 * Merge a suite block UNDER a per-test config, so a test can always override a
 * suite-wide default. `generation` and `appProfile` deep-merge one level, so a
 * suite-set leaf survives when a test sets a different leaf; anything deeper
 * inside `appProfile` replaces wholesale.
 */
export function MergeComputerUseConfig(
    suite: ComputerUseSuiteConfig,
    perTest: ComputerUseTestConfig
): ComputerUseTestConfig {
    const merged: ComputerUseTestConfig = { ...suite, ...perTest };
    if (suite.generation || perTest.generation) {
        merged.generation = { ...suite.generation, ...perTest.generation };
    }
    if (suite.judgeGeneration || perTest.judgeGeneration) {
        merged.judgeGeneration = { ...suite.judgeGeneration, ...perTest.judgeGeneration };
    }
    if (suite.appProfile || perTest.appProfile) {
        merged.appProfile = { ...suite.appProfile, ...perTest.appProfile };
    }
    if (suite.grounding !== undefined || perTest.grounding !== undefined) {
        if (isPlainRecord(suite.grounding) && isPlainRecord(perTest.grounding)) {
            merged.grounding = { ...suite.grounding, ...perTest.grounding };
        } else if (perTest.grounding !== undefined) {
            merged.grounding = perTest.grounding;
        } else {
            merged.grounding = suite.grounding;
        }
    }
    return merged;
}

/** @deprecated Use {@link MergeComputerUseConfig}. */
export function mergeComputerUseConfig(
    suite: ComputerUseSuiteConfig,
    perTest: ComputerUseTestConfig
): ComputerUseTestConfig {
    return MergeComputerUseConfig(suite, perTest);
}

// ─── Judge criteria ────────────────────────────────────────

/**
 * The criterion texts the in-run judge receives, from the test's `judgeValidationCriteria`.
 *
 * Each entry is a string or `{ criterion, weight }`, read with the same rules the judge oracles use,
 * so a list they would reject fails here with their message. The in-run judge decides Done per
 * criterion and takes no weights; the oracles apply them when they score the run. A weight-0
 * criterion counts for nothing in the oracles' score, so it is left out here too: otherwise it
 * could stop the run reaching Done while scoring nothing.
 *
 * @returns The texts of criteria weighted above 0, in order, or `undefined` when the test sets no criteria
 * @throws Error with the oracles' message when an entry is malformed or every weight is 0
 */
export function ResolveRunValidationCriteria(criteria: readonly JudgeCriterionInput[] | undefined): string[] | undefined {
    if (!criteria || criteria.length === 0) {
        return undefined;
    }
    const read = ReadJudgeCriteriaList(criteria);
    if (!read.Success) {
        throw new Error(`ExpectedOutcomes.judgeValidationCriteria: ${read.ErrorMessage}`);
    }
    return read.Value.filter(c => c.Weight > 0).map(c => c.Criterion);
}

// ─── MJAPI healthcheck URL resolution ──────────────────────

/** Tokens that explicitly disable the MJAPI pre-flight health probe (e.g. non-MJ external targets). */
const HEALTHCHECK_DISABLED_VALUES = new Set(['off', 'none', 'disabled', 'false']);

/** Options for {@link ResolveMjapiHealthcheckUrl}. */
export interface ResolveMjapiHealthcheckUrlOptions {
    /** Explicit per-test/suite override (`Configuration.healthcheckUrl`). */
    ConfigHealthcheckUrl?: string;
    /** Merged test variable values (`apiUrl`, etc.). */
    VariableValues?: Record<string, unknown>;
    /** Process environment (injectable for deterministic unit tests). */
    Env?: NodeJS.ProcessEnv;
    /** Whether the current process is running inside a Docker container. */
    InDocker?: boolean;
}

/** Derive `<origin>/healthcheck` from a base/GraphQL URL, or return `null` if unparseable. */
function toHealthcheckUrl(rawUrl: string): string | null {
    const trimmed = rawUrl.trim();
    if (!trimmed) {
        return null;
    }
    try {
        const parsed = new URL(trimmed);
        if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
            return null;
        }
        if (/\/healthcheck\/?$/i.test(parsed.pathname)) {
            return trimmed.replace(/\/+$/, '');
        }
        return `${parsed.origin}/healthcheck`;
    } catch {
        return null;
    }
}

/** Validate that an explicit healthcheck URL uses http or https; return null otherwise. */
function validateExplicitHealthcheckUrl(rawUrl: string): string | null {
    const trimmed = rawUrl.trim();
    if (!trimmed) {
        return null;
    }
    try {
        const parsed = new URL(trimmed);
        if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
            return null;
        }
        return trimmed;
    } catch {
        return null;
    }
}

/**
 * Resolve the MJAPI healthcheck URL used by pre-flight diagnostics.
 *
 * Precedence (first valid non-empty value wins):
 *   1. `ConfigHealthcheckUrl` (`Configuration.healthcheckUrl`)
 *   2. `MJAPI_HEALTHCHECK_URL`
 *   3. `VariableValues.apiUrl` (explicit CLI `--var apiUrl=...` / `MJ_TEST_VAR_apiUrl`, origin + `/healthcheck`)
 *   4. `MJAPI_URL` (origin + `/healthcheck`)
 *   5. `GRAPHQL_URL` (origin + `/healthcheck`)
 *   6. `MJ_TEST_VAR_apiUrl` (origin + `/healthcheck`)
 *   7. Fallback: `http://mjapi:4000/healthcheck` inside Docker, or
 *      `http://localhost:${port}/healthcheck` for local non-Docker runs
 *      (where `port = GRAPHQL_PORT || PORT || 4000`).
 *
 * Returns `null` when explicitly disabled (`'off'` / `'none'` / `'disabled'` / `'false'`).
 */
export function ResolveMjapiHealthcheckUrl(options: ResolveMjapiHealthcheckUrlOptions = {}): string | null {
    const env = options.Env ?? process.env;

    const explicitCandidates: Array<string | undefined> = [
        options.ConfigHealthcheckUrl,
        env.MJAPI_HEALTHCHECK_URL,
    ];
    for (const candidate of explicitCandidates) {
        const trimmed = candidate?.trim();
        if (!trimmed) {
            continue;
        }
        if (HEALTHCHECK_DISABLED_VALUES.has(trimmed.toLowerCase())) {
            return null;
        }
        const validated = validateExplicitHealthcheckUrl(trimmed);
        if (validated) {
            return validated;
        }
    }

    const urlCandidates: Array<string | undefined> = [
        typeof options.VariableValues?.apiUrl === 'string' ? options.VariableValues.apiUrl : undefined,
        env.MJAPI_URL,
        env.GRAPHQL_URL,
        env.MJ_TEST_VAR_apiUrl,
    ];
    for (const candidate of urlCandidates) {
        if (candidate) {
            const derived = toHealthcheckUrl(candidate);
            if (derived) {
                return derived;
            }
        }
    }

    if (options.InDocker) {
        return 'http://mjapi:4000/healthcheck';
    }
    const rawPort = env.GRAPHQL_PORT?.trim() || env.PORT?.trim() || '4000';
    const port = /^\d+$/.test(rawPort) ? rawPort : '4000';
    return `http://localhost:${port}/healthcheck`;
}
