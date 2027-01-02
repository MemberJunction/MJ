/**
 * @fileoverview L0 browser-safe `AsyncLocalStorage` privacy scope and `BaseModel` invocation guard.
 *
 * Lives in `@memberjunction/ai` (zero MJ entity/engine dependencies) so both `BaseModel` subclasses
 * and higher-level orchestrators (`AIEngine`, `BaseModelRunner`, `BaseAgent`, `RealtimeClientSessionService`,
 * `HarnessAgentBase`) can share a single monotonic async privacy boundary without circular dependencies.
 *
 * When code executes inside {@link RunWithAIPrivacyScope} with one or more active privacy requirement IDs:
 * 1. Nested scopes can only TIGHTEN (union) requirement IDs — never drop or weaken an outer scope.
 * 2. Every `BaseModel` instantiation or invocation checks {@link AssertBaseModelPrivacyGuard}.
 *    Drivers created/verified through `BaseModelRunner` or `AIEngine.CreateGovernedAIDriver` are
 *    stamped via {@link RunWithAuthorizedPrivacyDriver} / {@link MarkDriverPrivacyVerified} for the
 *    exact active requirement set. Any rogue unguarded `new OpenAILLM(key)` or cached driver invoked
 *    inside a stricter privacy scope fails closed immediately.
 *
 * @module @memberjunction/ai
 */

interface AsyncLocalStorageLike<T> {
    getStore(): T | undefined;
    run<R>(store: T, callback: () => R): R;
}

interface NodeAsyncHooksModule {
    AsyncLocalStorage: new <T>() => AsyncLocalStorageLike<T>;
}

/**
 * Active async privacy context propagated across prompts, agents, sub-agents, tools, and direct calls.
 */
export interface AIPrivacyScopeFrame {
    /** Normalized, deduplicated union of all active `AIPrivacyRequirement.ID` values in scope. */
    readonly RequirementIDs: ReadonlyArray<string>;
    /** Optional `AIConfiguration.ID` carried by the active scope. */
    readonly ConfigurationId?: string;
    /** Human-readable display name of the active effective privacy requirement (for error diagnostics). */
    readonly DisplayName?: string;
    /** Internal flag set ONLY while an authorized gateway is instantiating a pre-verified driver. */
    readonly AuthorizingDriver?: boolean;
}

const DRIVER_VERIFIED_REQUIREMENTS_SYMBOL = Symbol.for('mj.ai.privacy.verifiedRequirements');

interface PrivacyStampedDriver {
    [DRIVER_VERIFIED_REQUIREMENTS_SYMBOL]?: ReadonlySet<string>;
}

type PrivacyViolationFactory = (message: string, scope: AIPrivacyScopeFrame, driverClass: string, operation: string) => Error;

let _violationFactory: PrivacyViolationFactory | null = null;
let _alsInstance: AsyncLocalStorageLike<AIPrivacyScopeFrame> | null | undefined = undefined;

function getAsyncLocalStorage(): AsyncLocalStorageLike<AIPrivacyScopeFrame> | null {
    if (_alsInstance !== undefined) {
        return _alsInstance;
    }
    try {
        const proc = (globalThis as { process?: { getBuiltinModule?: (id: string) => unknown } }).process;
        const asyncHooks = proc?.getBuiltinModule?.('node:async_hooks') as NodeAsyncHooksModule | undefined;
        if (asyncHooks && typeof asyncHooks.AsyncLocalStorage === 'function') {
            _alsInstance = new asyncHooks.AsyncLocalStorage<AIPrivacyScopeFrame>();
            return _alsInstance;
        }
    } catch {
        // Non-Node environment (browser)
    }
    _alsInstance = null;
    return null;
}

function normalizeId(id: string): string {
    return id.trim().toLowerCase();
}

function mergeRequirementIDs(
    outer: ReadonlyArray<string> | undefined,
    inner: ReadonlyArray<string> | undefined
): ReadonlyArray<string> {
    const merged: string[] = [];
    const seen = new Set<string>();
    for (const list of [outer, inner]) {
        if (!list) continue;
        for (const raw of list) {
            if (!raw || raw.trim().length === 0) continue;
            const norm = normalizeId(raw);
            if (!seen.has(norm)) {
                seen.add(norm);
                merged.push(raw.trim());
            }
        }
    }
    return merged;
}

/**
 * Registers a custom error factory (e.g., `AIPrivacyViolationError` from `@memberjunction/ai-engine-base`)
 * used by the L0 backstop when an unguarded driver is constructed or invoked inside an active privacy scope.
 */
export function RegisterAIPrivacyViolationFactory(factory: PrivacyViolationFactory | null): void {
    _violationFactory = factory;
}

/**
 * Returns the active {@link AIPrivacyScopeFrame} for the current async execution context, or `undefined`
 * when no privacy scope is active.
 */
export function GetActiveAIPrivacyScope(): AIPrivacyScopeFrame | undefined {
    return getAsyncLocalStorage()?.getStore();
}

/**
 * Runs `fn` inside a monotonic privacy scope. Requirement IDs are ALWAYS unioned with any outer
 * active scope so nested code can tighten a privacy requirement but never drop or weaken it.
 */
export function RunWithAIPrivacyScope<T>(
    scope: {
        RequirementIDs?: ReadonlyArray<string>;
        ConfigurationId?: string;
        DisplayName?: string;
    },
    fn: () => T
): T {
    const als = getAsyncLocalStorage();
    if (!als) {
        return fn();
    }
    const outer = als.getStore();
    const mergedIds = mergeRequirementIDs(outer?.RequirementIDs, scope.RequirementIDs);
    const nextFrame: AIPrivacyScopeFrame = {
        RequirementIDs: mergedIds,
        ConfigurationId: scope.ConfigurationId ?? outer?.ConfigurationId,
        DisplayName: scope.DisplayName ?? outer?.DisplayName,
        AuthorizingDriver: false,
    };
    return als.run(nextFrame, fn);
}

/**
 * Marks a `BaseModel` driver instance as privacy-verified for the supplied requirement IDs (plus any
 * requirement IDs in the currently active scope). If the same driver instance is later reused under
 * an even stricter privacy scope containing a new requirement ID, verification will fail closed.
 */
export function MarkDriverPrivacyVerified(
    driver: object | null | undefined,
    requirementIds?: ReadonlyArray<string>
): void {
    if (!driver || typeof driver !== 'object') {
        return;
    }
    const stamped = driver as PrivacyStampedDriver;
    const active = GetActiveAIPrivacyScope();
    const combined = mergeRequirementIDs(active?.RequirementIDs, requirementIds);
    const existing = stamped[DRIVER_VERIFIED_REQUIREMENTS_SYMBOL];
    const nextSet = new Set<string>(existing ? [...existing] : []);
    for (const id of combined) {
        nextSet.add(normalizeId(id));
    }
    stamped[DRIVER_VERIFIED_REQUIREMENTS_SYMBOL] = nextSet;
}

/**
 * Executes a driver factory inside an authorized construction frame and stamps the returned driver
 * with all active privacy requirement IDs. Only trusted privacy gateways (`BaseModelRunner`,
 * `AIEngine.CreateGovernedAIDriver`) should call this — and ONLY after privacy evaluation succeeds.
 */
export function RunWithAuthorizedPrivacyDriver<T>(
    requirementIds: ReadonlyArray<string> | undefined,
    factory: () => T
): T {
    const als = getAsyncLocalStorage();
    const active = als?.getStore();
    if (!als || !active) {
        const instance = factory();
        if (instance && typeof instance === 'object' && requirementIds && requirementIds.length > 0) {
            MarkDriverPrivacyVerified(instance, requirementIds);
        }
        return instance;
    }
    const mergedIds = mergeRequirementIDs(active.RequirementIDs, requirementIds);
    const authFrame: AIPrivacyScopeFrame = {
        ...active,
        RequirementIDs: mergedIds,
        AuthorizingDriver: true,
    };
    const instance = als.run(authFrame, factory);
    if (instance && typeof instance === 'object') {
        MarkDriverPrivacyVerified(instance, mergedIds);
    }
    return instance;
}

/**
 * L0 fail-closed backstop called by `BaseModel` on construction and prior to outbound model calls.
 * When an active `AsyncLocalStorage` privacy scope carries one or more requirement IDs and the driver
 * was NOT verified through a governed privacy gateway for every requirement in scope, throws immediately.
 */
export function AssertBaseModelPrivacyGuard(driver: object, operation: string): void {
    const active = GetActiveAIPrivacyScope();
    if (!active || active.RequirementIDs.length === 0) {
        return;
    }
    if (active.AuthorizingDriver && operation === 'constructor') {
        // Being constructed inside RunWithAuthorizedPrivacyDriver right now; stamp immediately
        MarkDriverPrivacyVerified(driver, active.RequirementIDs);
        return;
    }
    const stamped = (driver as PrivacyStampedDriver)[DRIVER_VERIFIED_REQUIREMENTS_SYMBOL];
    if (stamped && active.RequirementIDs.every((id) => stamped.has(normalizeId(id)))) {
        return;
    }
    const driverClass = (driver as { constructor?: { name?: string } })?.constructor?.name || 'BaseModel';
    const label = active.DisplayName || active.RequirementIDs.join(', ');
    const message =
        `AI privacy guard blocked unverified direct invocation of ${driverClass}.${operation} ` +
        `inside active privacy scope "${label}". Route model instantiation through BaseModelRunner ` +
        `or AIEngine.CreateGovernedAIDriver() so vendor agreement terms are verified before invocation.`;
    if (_violationFactory) {
        throw _violationFactory(message, active, driverClass, operation);
    }
    const err = new Error(message);
    err.name = 'AIPrivacyViolationError';
    throw err;
}
