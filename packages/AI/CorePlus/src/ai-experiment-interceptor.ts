/**
 * @fileoverview Browser-safe live AI canary experiment interceptor contract, context carrier,
 * and singleton registries shared by `@memberjunction/ai-agents`, `@memberjunction/ai-prompts`,
 * and `@memberjunction/server`.
 *
 * Node.js hosts (`@memberjunction/server`) install an `AsyncLocalStorage`-backed
 * {@link IAIExperimentContextTracker} onto {@link AIExperimentContextManager.Instance} so
 * concurrent requests maintain strict async context isolation without pulling `node:async_hooks`
 * into browser bundles.
 *
 * This module is 100% model-agnostic — it contains zero hardcoded model names or vendor IDs.
 *
 * @module @memberjunction/ai-core-plus
 */

import { ErrorAnalyzer, type AIErrorType } from '@memberjunction/ai';
import type { IMetadataProvider, UserInfo } from '@memberjunction/core';
import type {
    MJSplitTestAssignmentEntity,
    MJSplitTestEntity,
    MJSplitTestRunObservationEntity,
} from '@memberjunction/core-entities';
import { BaseSingleton } from '@memberjunction/global';
import type { AIPromptParams } from './prompt.types';

/** Authorized `ServerOperationScopeManager` keys matching B/S-1 entity metadata. */
export const AI_EXPERIMENT_RECORD_OBSERVATION_OP = 'AIExperimentInterceptor.RecordObservation' as const;
export const AI_EXPERIMENT_CONFIRM_EXPOSURE_OP = 'AIExperimentInterceptor.ConfirmExposure' as const;
export const AI_EXPERIMENT_COMPLETE_OBSERVATION_OP = 'AIExperimentInterceptor.CompleteObservation' as const;

/** Error code recorded on observations rejected because a challenger override cannot be honored by the entry point. */
export const AI_EXPERIMENT_UNSUPPORTED_OVERRIDE_ERROR_CODE = 'UNSUPPORTED_OVERRIDE' as const;

/** Result returned by {@link IAIExperimentInterceptor.ConfirmExposure}. */
export interface AIExperimentExposureResult {
    readonly Confirmed: boolean;
    readonly KillSwitchTriggered?: boolean;
}

/** Root entry point recorded on `SplitTestRunObservation.Configuration.routing.entryPoint`. */
export type AIExperimentEntryPoint = 'AgentRunner' | 'AIPromptRunner';

/** Target kind for live AI canary experiments (`'Prompt' | 'Agent'`). */
export type AIExperimentTargetType = 'Prompt' | 'Agent';

/** Reason a root or nested AI execution was excluded from canary enrollment. */
export type AIExperimentOriginExclusionReason =
    | 'NestedExperimentContext'
    | 'SubAgentExecution'
    | 'ChildPromptExecution'
    | 'ParallelChildOrSelector'
    | 'TestRunExecution'
    | 'SharedConversationExcluded'
    | 'NoActiveExperiment'
    | 'KillSwitchActive'
    | 'ExplicitCallerOverride'
    | 'InterceptorUnavailable';

/** Terminal outcome passed to {@link IAIExperimentInterceptor.CompleteObservation}. */
export type AIExperimentExecutionOutcome = 'Completed' | 'Failed' | 'Cancelled' | 'Unresolved';

/**
 * Active per-execution canary context propagated across async child calls so nested prompts
 * and sub-agents never double-enroll as independent root experiment observations.
 */
export interface AIExperimentContext {
    readonly EntryPoint: AIExperimentEntryPoint;
    readonly RootRunId: string;
    readonly ParentRunId?: string;
    readonly TargetType: AIExperimentTargetType;
    readonly TargetId: string;
    readonly SplitTestId?: string;
    readonly SplitTestAssignmentId?: string;
    readonly SplitTestVariantId?: string;
    readonly ObservationId?: string;
    readonly InvocationId?: string;
    readonly IsControl?: boolean;
    readonly Enrolled: boolean;
    readonly OriginExcludedReason?: AIExperimentOriginExclusionReason;
    readonly ConversationId?: string;
    readonly UserId?: string;
}

/**
 * Pluggable async context tracker backing {@link AIExperimentContextManager}.
 * Browser bundles use {@link StackAIExperimentContextTracker}; `@memberjunction/server`
 * installs an `AsyncLocalStorage`-backed implementation at module load.
 */
export interface IAIExperimentContextTracker {
    readonly IsAsyncSafe: boolean;
    RunInContext<T>(context: AIExperimentContext, fn: () => T): T;
    GetContext(): AIExperimentContext | undefined;
}

/**
 * Checks whether a value is a thenable so the browser-safe stack tracker can pop frames
 * accurately after promise settlement.
 */
function isPromiseLike<T>(
    value: T,
): value is T & PromiseLike<string | number | boolean | object | null | undefined> {
    return (
        value !== null &&
        value !== undefined &&
        (typeof value === 'object' || typeof value === 'function') &&
        'then' in (value as object) &&
        typeof (value as { then?: () => void }).then === 'function'
    );
}

/**
 * Browser-safe default synchronous/single-chain stack tracker used when Node's
 * `AsyncLocalStorage` tracker has not been installed.
 */
export class StackAIExperimentContextTracker implements IAIExperimentContextTracker {
    public readonly IsAsyncSafe = false;
    private readonly stack: AIExperimentContext[] = [];

    public RunInContext<T>(context: AIExperimentContext, fn: () => T): T {
        this.stack.push(context);
        let asyncPending = false;
        try {
            const output = fn();
            if (isPromiseLike(output)) {
                asyncPending = true;
                const pop = (): void => {
                    const idx = this.stack.lastIndexOf(context);
                    if (idx >= 0) {
                        this.stack.splice(idx, 1);
                    }
                };
                return output.then(
                    (resolved) => {
                        pop();
                        return resolved;
                    },
                    (err: Error) => {
                        pop();
                        throw err;
                    },
                ) as T;
            }
            return output;
        } finally {
            if (!asyncPending) {
                const idx = this.stack.lastIndexOf(context);
                if (idx >= 0) {
                    this.stack.splice(idx, 1);
                }
            }
        }
    }

    public GetContext(): AIExperimentContext | undefined {
        return this.stack.length > 0 ? this.stack[this.stack.length - 1] : undefined;
    }
}

/**
 * Process-wide singleton managing active {@link AIExperimentContext} propagation.
 * Uses `BaseSingleton` so module duplication across bundlers never splits state.
 */
export class AIExperimentContextManager extends BaseSingleton<AIExperimentContextManager> {
    private tracker: IAIExperimentContextTracker = new StackAIExperimentContextTracker();

    protected constructor() {
        super();
    }

    public static get Instance(): AIExperimentContextManager {
        return super.getInstance<AIExperimentContextManager>();
    }

    public SetTracker(tracker: IAIExperimentContextTracker): void {
        this.tracker = tracker;
    }

    public GetTracker(): IAIExperimentContextTracker {
        return this.tracker;
    }

    public RunInContext<T>(context: AIExperimentContext, fn: () => T): T {
        return this.tracker.RunInContext(context, fn);
    }

    public GetContext(): AIExperimentContext | undefined {
        return this.tracker.GetContext();
    }

    public IsInsideExperimentContext(): boolean {
        return this.tracker.GetContext() !== undefined;
    }
}

/** Variant runtime overrides applied to an enrolled AI execution. Zero hardcoded models. */
export interface AIExperimentVariantOverride {
    readonly ModelId?: string;
    readonly VendorId?: string;
    readonly ConfigurationId?: string;
    readonly PromptVersionHash?: string;
    readonly EffortLevel?: number;
    readonly MaxTokens?: number;
    readonly PolicyOverrides?: Readonly<Record<string, string | number | boolean>>;
}

/** Request payload passed from root `AgentRunner` / `AIPromptRunner` entry points. */
export interface AIExperimentRoutingRequest {
    readonly EntryPoint: AIExperimentEntryPoint;
    readonly TargetType: AIExperimentTargetType;
    readonly TargetId: string;
    readonly RootRunId: string;
    readonly ParentRunId?: string;
    readonly InvocationId: string;
    readonly ContextUser?: UserInfo;
    readonly Provider?: IMetadataProvider;
    readonly ConversationId?: string;
    readonly IsSharedConversation?: boolean;
    readonly CompanyId?: string;
}

/** Decision returned by {@link IAIExperimentInterceptor.ResolveAndReserve}. */
export interface AIExperimentRoutingDecision {
    readonly Matched: boolean;
    readonly Enrolled: boolean;
    readonly SplitTestId?: string;
    readonly SplitTestStatus?: MJSplitTestEntity['Status'];
    readonly SplitTestAssignmentId?: string;
    readonly SplitTestVariantId?: string;
    readonly VariantKey?: string;
    readonly IsControl?: boolean;
    readonly ObservationId?: string;
    readonly InvocationId?: string;
    readonly AssignmentSource?: MJSplitTestAssignmentEntity['AssignmentSource'];
    readonly SamplingDisposition?: MJSplitTestRunObservationEntity['SamplingDisposition'];
    readonly Override?: AIExperimentVariantOverride;
    readonly FallbackApplied?: boolean;
    readonly FallbackReason?: 'KillSwitchFallback' | 'AuthoritativeFallbackBaseline';
    readonly OriginExcludedReason?: AIExperimentOriginExclusionReason;
    readonly ConfigurationHash?: string;
}

/** Payload passed to {@link IAIExperimentInterceptor.ConfirmExposure}. */
export interface AIExperimentExposureEvent {
    readonly SplitTestId: string;
    readonly SplitTestAssignmentId: string;
    readonly SplitTestVariantId: string;
    readonly ObservationId: string;
    readonly InvocationId: string;
    readonly IsControl: boolean;
    readonly ContextUser?: UserInfo;
    readonly Provider?: IMetadataProvider;
    readonly AgentRunId?: string;
    readonly PromptRunId?: string;
    readonly ExposedAt?: Date;
}

/** Payload passed to {@link IAIExperimentInterceptor.CompleteObservation}. */
export interface AIExperimentCompletionEvent {
    readonly SplitTestId: string;
    readonly ObservationId: string;
    readonly InvocationId: string;
    readonly Outcome: AIExperimentExecutionOutcome;
    readonly ContextUser?: UserInfo;
    readonly Provider?: IMetadataProvider;
    readonly AgentRunId?: string;
    readonly PromptRunId?: string;
    readonly DurationMS?: number;
    readonly CostUSD?: number;
    readonly ResolvedModelId?: string;
    readonly ResolvedVendorId?: string;
    readonly ErrorCode?: string;
    readonly CompletedAt?: Date;
}

/**
 * Contract implemented by server-side live AI canary interceptors (`@memberjunction/server`).
 *
 * Implementations MUST:
 * - Perform authoritative `BypassCache: true` kill-switch checks before serving challenger overrides.
 * - Execute all `MJ: Split Test Run Observations` writes strictly inside
 *   `ServerOperationScopeManager.Instance.RunWithAuthority(...)`.
 * - Remain 100% model-agnostic (zero hardcoded model names or vendor IDs).
 * - Never throw exceptions that block or break production AI execution on telemetry failures.
 */
export interface IAIExperimentInterceptor {
    /**
     * Resolves an active AI canary experiment for the target Prompt/Agent, performs an
     * authoritative `BypassCache: true` status/kill-switch check, and reserves an observation row
     * when enrolled.
     */
    ResolveAndReserve(request: AIExperimentRoutingRequest): Promise<AIExperimentRoutingDecision>;

    /**
     * Confirms variant exposure (`ExposedAt`, `Status = 'Exposed'`, primary subject marker)
     * after verifying the experiment has not been killed mid-flight.
     *
     * Returns `{ Confirmed: false, KillSwitchTriggered: true }` when an authoritative kill-switch
     * check suppresses a challenger run so callers MUST drop challenger overrides and avoid
     * overwriting the cancelled observation.
     */
    ConfirmExposure(event: AIExperimentExposureEvent): Promise<AIExperimentExposureResult | void>;

    /**
     * Records terminal execution metrics (`Completed` / `Failed` / `Cancelled` / `Unresolved`)
     * on the reserved observation row.
     */
    CompleteObservation(event: AIExperimentCompletionEvent): Promise<void>;
}

/**
 * Process-wide registry holding the optional active {@link IAIExperimentInterceptor}.
 * When `Interceptor` is `null` (default in browsers and unconfigured hosts),
 * `AgentRunner.RunAgent()` and `AIPromptRunner.ExecutePrompt()` skip canary routing cleanly.
 */
export class AIExperimentInterceptorRegistry extends BaseSingleton<AIExperimentInterceptorRegistry> {
    private interceptor: IAIExperimentInterceptor | null = null;

    protected constructor() {
        super();
    }

    public static get Instance(): AIExperimentInterceptorRegistry {
        return super.getInstance<AIExperimentInterceptorRegistry>();
    }

    public get Interceptor(): IAIExperimentInterceptor | null {
        return this.interceptor;
    }

    public SetInterceptor(interceptor: IAIExperimentInterceptor | null): void {
        this.interceptor = interceptor;
    }

    public ClearInterceptor(): void {
        this.interceptor = null;
    }
}

/** Inputs evaluated by {@link DetermineExperimentOriginExclusion}. */
export interface AIExperimentOriginCheckInput {
    readonly HasActiveExperimentContext: boolean;
    readonly TestRunId?: string;
    readonly AgentId?: string;
    readonly ParentPromptRunId?: string;
    readonly PromptRunType?: AIPromptParams['RunType'];
    readonly IsSubAgentExecution?: boolean;
    readonly HasExplicitCallerOverride?: boolean;
}

/**
 * Pure helper deciding whether an invocation is eligible for root canary enrollment.
 * Returns `null` when eligible, or an explicit exclusion reason otherwise.
 */
export function DetermineExperimentOriginExclusion(
    input: AIExperimentOriginCheckInput,
): AIExperimentOriginExclusionReason | null {
    if (input.HasActiveExperimentContext) {
        return 'NestedExperimentContext';
    }
    if (input.TestRunId && input.TestRunId.trim().length > 0) {
        return 'TestRunExecution';
    }
    if (input.IsSubAgentExecution) {
        return 'SubAgentExecution';
    }
    if (input.AgentId && input.AgentId.trim().length > 0) {
        return 'ChildPromptExecution';
    }
    if (input.ParentPromptRunId && input.ParentPromptRunId.trim().length > 0) {
        return 'ChildPromptExecution';
    }
    if (input.PromptRunType === 'ParallelChild' || input.PromptRunType === 'ResultSelector') {
        return 'ParallelChildOrSelector';
    }
    if (input.HasExplicitCallerOverride) {
        return 'ExplicitCallerOverride';
    }
    return null;
}

/**
 * Returns the names of any populated fields on {@link AIExperimentVariantOverride} that the
 * given entry point cannot actually apply at runtime, preventing silently dropped challenger
 * overrides while recording a run as challenger.
 */
export function GetUnsupportedExperimentOverrides(
    entryPoint: AIExperimentEntryPoint,
    override: AIExperimentVariantOverride | undefined,
): string[] {
    if (!override) {
        return [];
    }
    const unsupported: string[] = [];
    if (override.PromptVersionHash !== undefined && override.PromptVersionHash.trim().length > 0) {
        unsupported.push('PromptVersionHash');
    }
    if (override.PolicyOverrides !== undefined && Object.keys(override.PolicyOverrides).length > 0) {
        unsupported.push('PolicyOverrides');
    }
    if (entryPoint === 'AgentRunner' && override.MaxTokens !== undefined) {
        unsupported.push('MaxTokens');
    }
    return unsupported;
}

const STANDARD_ERROR_NAMES = new Set<string>([
    'TypeError',
    'RangeError',
    'ReferenceError',
    'SyntaxError',
    'URIError',
    'EvalError',
    'AggregateError',
    'AbortError',
    'TimeoutError',
]);

const KNOWN_EXPERIMENT_ERROR_CODES = new Set<AIErrorType>([
    'RateLimit',
    'NoCredit',
    'Authentication',
    'NoCredentials',
    'ServiceUnavailable',
    'InternalServerError',
    'NetworkError',
    'InvalidRequest',
    'VendorValidationError',
    'ContextLengthExceeded',
    'ModelError',
    'Cancelled',
]);

/**
 * Maps an error or failure reason to a fixed, non-PII error code safe for
 * `SplitTestRunObservation.ErrorCode` (`NVARCHAR(100)`). Never persists free-text message content.
 */
export function SanitizeExperimentErrorCode(rawError: string | Error | undefined | null): string {
    if (!rawError) {
        return 'EXECUTION_ERROR';
    }
    if (rawError instanceof Error) {
        const analyzed = ErrorAnalyzer.AnalyzeError(rawError);
        if (analyzed.errorType !== 'Unknown' && KNOWN_EXPERIMENT_ERROR_CODES.has(analyzed.errorType)) {
            return analyzed.errorType;
        }
        if (STANDARD_ERROR_NAMES.has(rawError.name)) {
            return rawError.name;
        }
        return 'EXECUTION_ERROR';
    }
    const analyzed = ErrorAnalyzer.AnalyzeError({ message: rawError });
    if (analyzed.errorType !== 'Unknown' && KNOWN_EXPERIMENT_ERROR_CODES.has(analyzed.errorType)) {
        return analyzed.errorType;
    }
    return 'EXECUTION_ERROR';
}
