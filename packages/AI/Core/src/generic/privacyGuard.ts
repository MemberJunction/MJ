/**
 * @fileoverview L0 browser-safe `AsyncLocalStorage` privacy scope and `BaseModel` invocation guard.
 *
 * Lives in `@memberjunction/ai` (zero MJ entity/engine dependencies) so both `BaseModel` subclasses
 * and higher-level orchestrators (`AIEngine`, `BaseModelRunner`, `BaseAgent`, `RealtimeClientSessionService`,
 * `HarnessAgentBase`, `OpenAISipBridge`) share a single monotonic async privacy boundary without circular
 * dependencies.
 *
 * Security invariants:
 * 1. **Instance-wide enforcement (P0-1):** When `AIEngineBase` registers a default-requirements provider
 *    (covering `AI.DefaultPrivacyRequirementID` and the `IsDefault` `AIConfiguration`), EVERY direct
 *    `BaseModel` instantiation or invocation enforces those defaults even when no explicit
 *    `RunWithAIPrivacyScope` frame was opened.
 * 2. **Monotonic scopes:** Nested `RunWithAIPrivacyScope` calls can only TIGHTEN (union) requirement IDs —
 *    never drop or weaken an outer or instance-default requirement.
 * 3. **Time-bounded driver stamps (P0-3 / P2-4):** Driver authorizations live in an internal
 *    `WeakMap<object, DriverPrivacyStamp>` (never a `Symbol.for` property on the driver), expire
 *    automatically (`ExpiresAtMs`), and NEVER accept an empty/undefined wildcard to bypass active
 *    requirements. (As an in-process TypeScript boundary, trusted runtime code shares the process;
 *    application callers should route through `BaseModelRunner` or `AIEngine.CreateGovernedAIDriver`.)
 * 4. **Multi-copy safe (P2-11):** Runtime singleton state is shared across module copies via a
 *    single global registry slot while keeping the stamp `WeakMap` unexposed from driver instances.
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
    /** Internal authorized requirement IDs permitted during an active governed driver construction frame. */
    readonly AuthorizedConstructionRequirementIDs?: ReadonlyArray<string>;
    /** Internal expiry timestamp (ms) for a driver constructed inside an authorized frame. */
    readonly AuthorizedConstructionExpiresAtMs?: number;
}

/** Request payload for L0 direct-endpoint privacy evaluation (e.g., SIP bridges or low-level adapters). */
export interface DirectEndpointPrivacyRequest {
    ModelID?: string;
    VendorID?: string;
    ModelVendorID?: string;
    DriverClass?: string;
    AgentId?: string | null;
    CredentialID?: string | null;
    CredentialSource?: string;
    HasVendorAddOnFeatures?: boolean;
    Subsystem: string;
}

type PrivacyViolationFactory = (message: string, scope: AIPrivacyScopeFrame, driverClass: string, operation: string) => Error;
type DefaultRequirementsProvider = () => ReadonlyArray<string>;
type DirectEndpointPrivacyEvaluator = (request: DirectEndpointPrivacyRequest) => Promise<void>;

interface DriverPrivacyStamp {
    RequirementIDs: ReadonlySet<string>;
    ExpiresAtMs: number;
}

/**
 * Default TTL (5 minutes = 300,000 ms) for verified driver stamps so long-lived cached drivers
 * automatically re-verify against current agreements and effective-dated terms.
 */
export const DEFAULT_VERIFIED_DRIVER_TTL_MS = 300_000;

interface GlobalPrivacyGuardState {
    AlsInstance: AsyncLocalStorageLike<AIPrivacyScopeFrame> | null | undefined;
    ViolationFactory: PrivacyViolationFactory | null;
    DefaultRequirementsProvider: DefaultRequirementsProvider | null;
    DirectEndpointEvaluator: DirectEndpointPrivacyEvaluator | null;
    VerifiedStamps: WeakMap<object, DriverPrivacyStamp>;
}

const GLOBAL_PRIVACY_GUARD_KEY = '__mj_ai_privacy_guard_state_v1__';

function getGlobalState(): GlobalPrivacyGuardState {
    const g = globalThis as unknown as Record<string, unknown>;
    let state = g[GLOBAL_PRIVACY_GUARD_KEY] as GlobalPrivacyGuardState | undefined;
    if (!state) {
        state = {
            AlsInstance: undefined,
            ViolationFactory: null,
            DefaultRequirementsProvider: null,
            DirectEndpointEvaluator: null,
            VerifiedStamps: new WeakMap<object, DriverPrivacyStamp>(),
        };
        Object.defineProperty(g, GLOBAL_PRIVACY_GUARD_KEY, {
            value: state,
            writable: false,
            enumerable: false,
            configurable: false,
        });
    }
    return state;
}

function getAsyncLocalStorage(): AsyncLocalStorageLike<AIPrivacyScopeFrame> | null {
    const state = getGlobalState();
    if (state.AlsInstance !== undefined) {
        return state.AlsInstance;
    }
    try {
        const proc = (globalThis as { process?: { getBuiltinModule?: (id: string) => unknown } }).process;
        const asyncHooks = proc?.getBuiltinModule?.('node:async_hooks') as NodeAsyncHooksModule | undefined;
        if (asyncHooks && typeof asyncHooks.AsyncLocalStorage === 'function') {
            state.AlsInstance = new asyncHooks.AsyncLocalStorage<AIPrivacyScopeFrame>();
            return state.AlsInstance;
        }
    } catch {
        // Non-Node environment (browser)
    }
    state.AlsInstance = null;
    return null;
}

function normalizeId(id: string): string {
    return id.trim().toLowerCase();
}

function mergeRequirementIDs(
    ...lists: Array<ReadonlyArray<string> | undefined | null>
): ReadonlyArray<string> {
    const merged: string[] = [];
    const seen = new Set<string>();
    for (const list of lists) {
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

function getEffectiveActiveRequirementIDs(): {
    activeScope: AIPrivacyScopeFrame | undefined;
    effectiveIds: ReadonlyArray<string>;
} {
    const activeScope = getAsyncLocalStorage()?.getStore();
    const state = getGlobalState();
    let defaultIds: ReadonlyArray<string> | undefined;
    if (state.DefaultRequirementsProvider) {
        try {
            defaultIds = state.DefaultRequirementsProvider();
        } catch (err) {
            // Fail closed: if instance-default privacy requirements cannot be read, never silently
            // return an empty list and allow direct driver calls to proceed unchecked.
            const reason = err instanceof Error ? err.message : String(err);
            const scopeFrame: AIPrivacyScopeFrame = activeScope ?? { RequirementIDs: [] };
            const msg = `AI privacy guard failed closed: unable to read instance-default privacy requirements (${reason}).`;
            if (state.ViolationFactory) {
                throw state.ViolationFactory(msg, scopeFrame, 'BaseModel', 'DefaultRequirementsProvider');
            }
            const failErr = new Error(msg);
            failErr.name = 'AIPrivacyViolationError';
            throw failErr;
        }
    }
    const effectiveIds = mergeRequirementIDs(defaultIds, activeScope?.RequirementIDs);
    return { activeScope, effectiveIds };
}

function computeStampExpiry(expiresAtMs?: number): number {
    const defaultCap = Date.now() + DEFAULT_VERIFIED_DRIVER_TTL_MS;
    if (typeof expiresAtMs === 'number' && Number.isFinite(expiresAtMs) && expiresAtMs > 0) {
        return Math.min(expiresAtMs, defaultCap);
    }
    return defaultCap;
}

/**
 * Registers a custom error factory (e.g., `AIPrivacyViolationError` from `@memberjunction/ai-engine-base`)
 * used by the L0 backstop when an unguarded driver is constructed or invoked inside an active privacy scope.
 */
export function RegisterAIPrivacyViolationFactory(factory: PrivacyViolationFactory | null): void {
    getGlobalState().ViolationFactory = factory;
}

/**
 * Registers the process-wide instance-default privacy requirement provider (supplied by `AIEngineBase`).
 * Ensures `AI.DefaultPrivacyRequirementID` and `IsDefault` `AIConfiguration.DefaultPrivacyRequirementID`
 * are enforced on every direct `BaseModel` driver even when no `RunWithAIPrivacyScope` frame is active.
 */
export function RegisterAIPrivacyDefaultRequirementsProvider(provider: DefaultRequirementsProvider | null): void {
    getGlobalState().DefaultRequirementsProvider = provider;
}

/**
 * Registers the full privacy compliance evaluator (supplied by `AIEngine`) so low-level adapters
 * without a direct `@memberjunction/aiengine` dependency (e.g., SIP bridges) can evaluate real
 * vendor agreement terms and record audit entries before connecting.
 */
export function RegisterAIPrivacyDirectEvaluator(evaluator: DirectEndpointPrivacyEvaluator | null): void {
    getGlobalState().DirectEndpointEvaluator = evaluator;
}

/**
 * Evaluates privacy compliance for a non-`BaseModel` direct endpoint (e.g., `OpenAISipBridge`)
 * using the registered `AIEngine` evaluator. Fails closed if an active privacy requirement exists
 * and no evaluator has been registered yet.
 */
export async function EvaluateDirectEndpointPrivacy(request: DirectEndpointPrivacyRequest): Promise<void> {
    const state = getGlobalState();
    if (state.DirectEndpointEvaluator) {
        await state.DirectEndpointEvaluator(request);
        return;
    }
    const { activeScope, effectiveIds } = getEffectiveActiveRequirementIDs();
    if (effectiveIds.length > 0) {
        const scopeFrame: AIPrivacyScopeFrame = activeScope ?? { RequirementIDs: effectiveIds };
        const label = scopeFrame.DisplayName || effectiveIds.join(', ');
        const msg =
            `AI privacy guard blocked ${request.Subsystem}: active privacy requirement "${label}" ` +
            `cannot be evaluated because AIEngine has not registered its privacy evaluator.`;
        if (state.ViolationFactory) {
            throw state.ViolationFactory(msg, scopeFrame, request.DriverClass || 'DirectEndpoint', request.Subsystem);
        }
        const err = new Error(msg);
        err.name = 'AIPrivacyViolationError';
        throw err;
    }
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
 * active scope and instance-default requirements so nested code can tighten a privacy requirement
 * but never drop or weaken it.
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
    const { activeScope: outer, effectiveIds } = getEffectiveActiveRequirementIDs();
    const mergedIds = mergeRequirementIDs(effectiveIds, scope.RequirementIDs);
    const nextFrame: AIPrivacyScopeFrame = {
        RequirementIDs: mergedIds,
        ConfigurationId: scope.ConfigurationId ?? outer?.ConfigurationId,
        DisplayName: scope.DisplayName ?? outer?.DisplayName,
        AuthorizedConstructionRequirementIDs: undefined,
        AuthorizedConstructionExpiresAtMs: undefined,
    };
    return als.run(nextFrame, fn);
}

/**
 * @internal
 * Marks a `BaseModel` driver instance as privacy-verified ONLY for the explicitly supplied
 * non-empty `verifiedRequirementIds` until `expiresAtMs` (bounded by {@link DEFAULT_VERIFIED_DRIVER_TTL_MS}).
 * Never wildcards active scope requirements: passing `undefined` or `[]` stamps nothing.
 */
export function MarkDriverPrivacyVerified(
    driver: object | null | undefined,
    verifiedRequirementIds: ReadonlyArray<string> | undefined,
    expiresAtMs?: number
): void {
    if (!driver || typeof driver !== 'object' || !verifiedRequirementIds || verifiedRequirementIds.length === 0) {
        return;
    }
    const state = getGlobalState();
    const now = Date.now();
    const existing = state.VerifiedStamps.get(driver);
    const nextSet = new Set<string>(existing && existing.ExpiresAtMs > now ? [...existing.RequirementIDs] : []);
    for (const id of verifiedRequirementIds) {
        if (id && id.trim().length > 0) {
            nextSet.add(normalizeId(id));
        }
    }
    if (nextSet.size === 0) {
        return;
    }
    const nextExpiry = computeStampExpiry(expiresAtMs);
    const effectiveExpiry = existing && existing.ExpiresAtMs > now
        ? Math.min(existing.ExpiresAtMs, nextExpiry)
        : nextExpiry;
    state.VerifiedStamps.set(driver, {
        RequirementIDs: nextSet,
        ExpiresAtMs: effectiveExpiry,
    });
}

/**
 * @internal
 * Executes a driver factory inside an authorized construction frame for the EXACT evaluated
 * `verifiedRequirementIds` and stamps the returned driver with a bounded TTL (`expiresAtMs`).
 *
 * Passing `undefined` or `[]` does NOT authorize construction when any privacy requirement is
 * active in scope or as an instance default — callers MUST evaluate privacy first and pass the
 * verified requirement IDs.
 */
export function RunWithAuthorizedPrivacyDriver<T>(
    verifiedRequirementIds: ReadonlyArray<string> | undefined,
    factory: () => T,
    expiresAtMs?: number
): T {
    const cleanIds = mergeRequirementIDs(verifiedRequirementIds);
    if (cleanIds.length === 0) {
        // Zero-overhead pass-through when no requirement applies; STILL fails closed if a
        // scope or instance-default requirement is active (no wildcard bypass!).
        return factory();
    }

    const als = getAsyncLocalStorage();
    const expiry = computeStampExpiry(expiresAtMs);
    if (!als) {
        const instance = factory();
        if (instance && typeof instance === 'object') {
            MarkDriverPrivacyVerified(instance, cleanIds, expiry);
        }
        return instance;
    }

    const { activeScope, effectiveIds } = getEffectiveActiveRequirementIDs();
    const authFrame: AIPrivacyScopeFrame = {
        RequirementIDs: mergeRequirementIDs(effectiveIds, activeScope?.RequirementIDs),
        ConfigurationId: activeScope?.ConfigurationId,
        DisplayName: activeScope?.DisplayName,
        AuthorizedConstructionRequirementIDs: cleanIds,
        AuthorizedConstructionExpiresAtMs: expiry,
    };
    const instance = als.run(authFrame, factory);
    if (instance && typeof instance === 'object') {
        MarkDriverPrivacyVerified(instance, cleanIds, expiry);
    }
    return instance;
}

/**
 * L0 fail-closed backstop called by `BaseModel` on construction and prior to outbound model calls.
 * Enforces BOTH any active `AsyncLocalStorage` privacy scope AND any registered instance-default
 * privacy requirements (`AI.DefaultPrivacyRequirementID` / `IsDefault` `AIConfiguration`).
 */
export function AssertBaseModelPrivacyGuard(driver: object, operation: string): void {
    const { activeScope, effectiveIds } = getEffectiveActiveRequirementIDs();
    if (effectiveIds.length === 0) {
        return;
    }

    const now = Date.now();

    if (
        operation === 'constructor' &&
        activeScope?.AuthorizedConstructionRequirementIDs &&
        activeScope.AuthorizedConstructionRequirementIDs.length > 0
    ) {
        const authSet = new Set(activeScope.AuthorizedConstructionRequirementIDs.map(normalizeId));
        if (effectiveIds.every((id) => authSet.has(normalizeId(id)))) {
            MarkDriverPrivacyVerified(
                driver,
                activeScope.AuthorizedConstructionRequirementIDs,
                activeScope.AuthorizedConstructionExpiresAtMs
            );
            return;
        }
    }

    const state = getGlobalState();
    const stamp = state.VerifiedStamps.get(driver);
    if (stamp && stamp.ExpiresAtMs > now && effectiveIds.every((id) => stamp.RequirementIDs.has(normalizeId(id)))) {
        return;
    }

    const scopeFrame: AIPrivacyScopeFrame = activeScope
        ? { ...activeScope, RequirementIDs: effectiveIds }
        : { RequirementIDs: effectiveIds };
    const driverClass = (driver as { constructor?: { name?: string } })?.constructor?.name || 'BaseModel';
    const label = scopeFrame.DisplayName || effectiveIds.join(', ');
    const reason = stamp && stamp.ExpiresAtMs <= now ? 'expired privacy authorization for' : 'unverified direct invocation of';
    const message =
        `AI privacy guard blocked ${reason} ${driverClass}.${operation} ` +
        `under active privacy requirement "${label}". Route model instantiation through BaseModelRunner ` +
        `or AIEngine.CreateGovernedAIDriver() so vendor agreement terms are verified before invocation.`;
    if (state.ViolationFactory) {
        throw state.ViolationFactory(message, scopeFrame, driverClass, operation);
    }
    const err = new Error(message);
    err.name = 'AIPrivacyViolationError';
    throw err;
}
