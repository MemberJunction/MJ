import { BaseSingleton } from "@memberjunction/global";
import { UserInfo } from "./securityInfo";
import { IMetadataProvider } from "./interfaces";
import { Metadata } from "./metadata";
import { LocalCacheManager } from "./localCacheManager";
import type { LocalCacheManagerConfig } from "./localCacheManager";
import { LogStatus, LogStatusEx } from "./logging";

/**
 * Options for the @RegisterForStartup decorator
 */
// case-violation-ok-legacy-back-compat: Legacy exported type contract (>14d) — renaming breaks consumers
export interface RegisterForStartupOptions {
    /**
     * Loading priority. Lower numbers load first.
     * Classes with same priority load in parallel.
     * Default: 100
     */
    priority?: number;

    /**
     * What happens if HandleStartup() fails.
     * - 'fatal': Stop startup, throw error, process should terminate
     * - 'error': Log error, continue loading other classes (default)
     * - 'warn': Log warning, continue (for optional functionality)
     * - 'silent': Swallow error completely
     */
    severity?: 'fatal' | 'error' | 'warn' | 'silent';

    /**
     * Human-readable description for logging/debugging
     */
    description?: string;

    /**
     * When true, the engine's HandleStartup() is fired during startup but NOT awaited.
     * The shell/app boot sequence proceeds without waiting for the engine to finish loading.
     *
     * Use for engines that aren't required for first paint (e.g., admin-only or
     * feature-specific engines like AIEngineBase, IntegrationEngineBase).
     *
     * **Consumer contract:** code that reads engine state MUST call
     * `await Engine.Instance.EnsureLoaded()` (or `Config(false)`) first. BaseEngine
     * load is idempotent — a concurrent caller waits for the in-flight load promise
     * rather than re-loading, so the cost is just one microtask when the load is
     * already done or already running.
     *
     * Failures during deferred startup are logged according to `severity` but never
     * propagate up — they cannot abort the app boot since boot has already completed.
     * Default: false.
     */
    deferred?: boolean;

    /**
     * Optional delay in milliseconds before executing the deferred HandleStartup() method.
     * Only applies when deferred is true.
     * If specified, the startup manager will wait this amount of time using a timer (setTimeout)
     * before initiating the loading sequence for the deferred startup class.
     */
    deferredDelay?: number;
}

/**
 * Interface for any singleton class that needs initialization at application startup.
 * Implementing classes must follow the singleton pattern with a static Instance property.
 * Named "Sink" to indicate it receives/handles startup events.
 */
export interface IStartupSink {
    /**
     * Called during application bootstrap to initialize the singleton.
     * @param contextUser - The authenticated user context (required for server-side, optional for client-side)
     * @param provider - Optional metadata provider to use for initialization
     */
    HandleStartup(contextUser?: UserInfo, provider?: IMetadataProvider): Promise<void>;
}

/**
 * @deprecated Use IStartupSink instead
 */
export type IStartupClass = IStartupSink;

/**
 * Registration information for a startup class
 */
// case-violation-ok-legacy-back-compat: Legacy exported type contract (>14d) — renaming breaks consumers
export interface StartupRegistration {
    /**
     * The constructor function of the registered class
     */
    constructor: new (...args: unknown[]) => IStartupSink;

    /**
     * Function to get the singleton instance of the class
     */
    getInstance: () => IStartupSink;

    /**
     * Options provided to the decorator
     */
    options: RegisterForStartupOptions;

    /**
     * When the class was successfully loaded (undefined if not yet loaded)
     */
    loadedAt?: Date;

    /**
     * How long the HandleStartup() call took in milliseconds
     */
    loadDurationMs?: number;
}

/**
 * Result of loading a single startup class
 */
// case-violation-ok-legacy-back-compat: Legacy exported type contract (>14d) — renaming breaks consumers
export interface LoadResult {
    /**
     * Name of the class that was loaded
     */
    className: string;

    /**
     * Whether the load was successful
     */
    success: boolean;

    /**
     * Error that occurred during loading (if any)
     */
    error?: Error;

    /**
     * Severity level from the registration options
     */
    severity?: RegisterForStartupOptions['severity'];

    /**
     * How long the load took in milliseconds
     */
    durationMs: number;
}

/**
 * Result of the LoadAllStartupClasses operation
 */
// case-violation-ok-legacy-back-compat: Legacy exported type contract (>14d) — renaming breaks consumers
export interface LoadAllResult {
    /**
     * Whether all required classes loaded successfully (no fatal errors)
     */
    success: boolean;

    /**
     * Results for each individual class load
     */
    results: LoadResult[];

    /**
     * Total time for all loading operations
     */
    totalDurationMs: number;

    /**
     * The fatal error that stopped loading (if any)
     */
    fatalError?: Error;
}

// ============================================================================
// STARTUP MODE
// ============================================================================

/**
 * Governs whether registered startup engines pre-warm during Startup().
 * - 'full': today's behavior — sync engines awaited in priority groups, then
 *   deferred engines fired. The right choice for long-running servers (MJAPI).
 * - 'task': no registered engines execute (sync or deferred); every engine
 *   lazy-loads on first touch via its own Config()/EnsureLoaded() call. The
 *   right choice for short-lived CLI/script processes (MJCLI, mj-sync, CodeGen).
 *
 * LocalCacheManager initialization runs in BOTH modes — it is provider
 * infrastructure, not an engine pre-warm.
 */
export type StartupMode = 'full' | 'task';

/**
 * Options for StartupManager.Startup(). All fields optional; omitted ⇒ 'full'
 * mode with no filter, i.e. pre-change behavior.
 */
// case-violation-ok-legacy-back-compat: Published exported type contract — renaming breaks external consumers
export interface StartupOptions {
    /**
     * Which startup profile to run. Defaults to 'full'.
     * Resolve via ResolveStartupMode() so the env-var/config precedence chain
     * behaves identically across entry points.
     */
    mode?: StartupMode;

    /**
     * Internal seam for future profiles/per-engine knobs: when provided (and
     * mode is 'full'), only registrations passing the predicate execute.
     * Not surfaced in user-facing configuration.
     */
    engineFilter?: (reg: StartupRegistration) => boolean;

    /**
     * Settings for `LocalCacheManager`. Applied whether or not startup is the first to initialize
     * it — a database provider initializes the manager from inside its own `Config()`, so these
     * settings usually arrive second and are merged on top (see `LocalCacheManager.Initialize`).
     */
    cacheManagerConfig?: Partial<LocalCacheManagerConfig>;

    /**
     * On a shared cache, servers starting at the same time load their engines one after another
     * so only the first reads the database; the others find the cache warm (plan: cold-start
     * herd). This is how long one server may hold the turn, in milliseconds, and how long the
     * others wait for it. 0 turns the coordination off. Default: 30000.
     */
    warmupLeaseMs?: number;

    /**
     * When `true`, any `deferred` `@RegisterForStartup` registrations execute immediately
     * (ignoring `deferredDelay`) and are awaited before `Startup()` resolves. Useful for
     * deterministic test harnesses where delayed background timers firing mid-suite would
     * pollute instrumented caches or run-counters. Default: `false`.
     */
    awaitDeferred?: boolean;
}

/** Name of the lease that orders engine warm-up across servers sharing a cache. */
export const STARTUP_WARMUP_LEASE = 'startup-warmup';
const DEFAULT_WARMUP_LEASE_MS = 30000;

/**
 * Where the resolved startup mode came from, highest precedence first:
 * MJ_STARTUP_MODE env var > programmatic option > config file > caller default.
 */
export type StartupModeSource = 'env' | 'option' | 'config' | 'default';

/**
 * Result of ResolveStartupMode() — the effective mode plus which precedence
 * level supplied it (for boot logging / diagnostics).
 */
// case-violation-ok-legacy-back-compat: Legacy exported type contract (>14d) — renaming breaks consumers
export interface ResolvedStartupMode {
    mode: StartupMode;
    source: StartupModeSource;
}

const STARTUP_MODES: readonly StartupMode[] = ['full', 'task'];

/**
 * Environment variable for per-invocation startup-mode override,
 * e.g. `MJ_STARTUP_MODE=full npx mj sync push`.
 */
export const STARTUP_MODE_ENV_VAR = 'MJ_STARTUP_MODE';

/**
 * Parses a candidate mode string; returns undefined for missing/invalid values.
 */
function parseStartupMode(value: string | undefined | null): StartupMode | undefined {
    if (!value) {
        return undefined;
    }
    const normalized = value.trim().toLowerCase();
    return STARTUP_MODES.find(m => m === normalized);
}

/**
 * Reads MJ_STARTUP_MODE, guarding for browser contexts where `process` does not exist.
 */
function readStartupModeEnvVar(): string | undefined {
    if (typeof process === 'undefined' || !process.env) {
        return undefined;
    }
    return process.env[STARTUP_MODE_ENV_VAR];
}

/**
 * Single source of truth for startup-mode precedence, shared by every entry
 * point (MJAPI, MJCLI, mj-sync, CodeGen). Highest wins:
 *
 * 1. MJ_STARTUP_MODE env var (per-invocation override)
 * 2. `option` — programmatic option passed by the entry point
 * 3. `configValue` — the process's loaded config (e.g. mj.config.cjs `startup.mode`)
 * 4. `defaultMode` — the entry point's default ('full' when omitted)
 *
 * Invalid env/config values warn and fall through to the next level — an env
 * typo must never crash a process. The resolved mode + source is logged
 * (non-verbose when an env/config override won, so a server silently switched
 * to task mode by a shared mj.config.cjs is visible at boot).
 */
export function ResolveStartupMode(args?: {
    option?: StartupMode;
    configValue?: string;
    defaultMode?: StartupMode;
}): ResolvedStartupMode {
    const envRaw = readStartupModeEnvVar();
    const envMode = parseStartupMode(envRaw);
    if (envRaw && !envMode) {
        console.warn(`[StartupManager] Ignoring invalid ${STARTUP_MODE_ENV_VAR}='${envRaw}' (expected one of: ${STARTUP_MODES.join(', ')})`);
    }
    if (envMode) {
        return logResolvedStartupMode({ mode: envMode, source: 'env' });
    }

    if (args?.option) {
        return logResolvedStartupMode({ mode: args.option, source: 'option' });
    }

    const configMode = parseStartupMode(args?.configValue);
    if (args?.configValue && !configMode) {
        console.warn(`[StartupManager] Ignoring invalid startup.mode='${args.configValue}' from config (expected one of: ${STARTUP_MODES.join(', ')})`);
    }
    if (configMode) {
        return logResolvedStartupMode({ mode: configMode, source: 'config' });
    }

    return logResolvedStartupMode({ mode: args?.defaultMode ?? 'full', source: 'default' });
}

/**
 * Logs the resolution outcome. Env/config wins are overrides of the entry
 * point's intent and log non-verbose; option/default are the normal path and
 * stay verbose-only.
 */
function logResolvedStartupMode(resolved: ResolvedStartupMode): ResolvedStartupMode {
    const verboseOnly = resolved.source === 'option' || resolved.source === 'default';
    LogStatusEx({ message: `[StartupManager] Startup mode resolved: '${resolved.mode}' (source: ${resolved.source})`, verboseOnly });
    return resolved;
}

// Type for the class constructor that can be decorated.
// The decorator never calls `new` — it only accesses the static `Instance` property.
// Using Function + Instance instead of `new()` to accept both public and protected
// constructors (e.g. BaseSingleton-derived classes with protected constructors).
type StartupClassConstructor = Function & {
    Instance: IStartupSink;
    name: string;
};

/**
 * Internal function that performs the actual registration
 */
function registerStartupClass<T extends StartupClassConstructor>(
    constructor: T,
    options: RegisterForStartupOptions
): T {
    // Register with StartupManager
    StartupManager.Instance.Register({
        constructor: constructor as unknown as new (...args: unknown[]) => IStartupSink,
        getInstance: () => {
            // Access the Instance property at runtime when actually needed
            const ctor = constructor as unknown as { Instance: IStartupSink };
            if (!('Instance' in ctor)) {
                throw new Error(
                    `@RegisterForStartup requires singleton pattern. ${constructor.name} must have a static 'Instance' property.`
                );
            }
            return ctor.Instance;
        },
        options: options
    });

    return constructor;
}

/**
 * Decorator to mark a singleton class for automatic loading at application startup.
 * Similar naming convention to @RegisterClass for consistency.
 *
 * The decorated class must:
 * 1. Implement IStartupSink interface
 * 2. Have a static 'Instance' property (singleton pattern)
 *
 * This decorator also prevents tree-shaking by creating a runtime reference
 * to the class during module initialization.
 *
 * Can be used with or without parentheses:
 * - `@RegisterForStartup` - uses default options
 * - `@RegisterForStartup()` - uses default options
 * - `@RegisterForStartup({ priority: 10 })` - uses custom options
 *
 * @example
 * ```typescript
 * // With options
 * @RegisterForStartup({ priority: 10, severity: 'fatal', description: 'Encryption services' })
 * class EncryptionEngine extends BaseEngine<EncryptionEngine> implements IStartupSink {
 *   public async HandleStartup(contextUser?: UserInfo, provider?: IMetadataProvider): Promise<void> {
 *     await this.Config(false, contextUser, provider);
 *   }
 * }
 *
 * // Without options (uses defaults)
 * @RegisterForStartup
 * class SimpleEngine extends BaseEngine<SimpleEngine> implements IStartupSink {
 *   public async HandleStartup(contextUser?: UserInfo, provider?: IMetadataProvider): Promise<void> {
 *     await this.Config(false, contextUser, provider);
 *   }
 * }
 * ```
 */
export function RegisterForStartup<T extends StartupClassConstructor>(constructor: T): T;
export function RegisterForStartup(options?: RegisterForStartupOptions): <T extends StartupClassConstructor>(constructor: T) => T;
export function RegisterForStartup<T extends StartupClassConstructor>(
    constructorOrOptions?: T | RegisterForStartupOptions
): T | ((constructor: T) => T) {
    // Check if called directly on a class (without parentheses)
    // In that case, the first argument is the constructor function
    if (typeof constructorOrOptions === 'function') {
        // Direct decorator usage: @RegisterForStartup
        return registerStartupClass(constructorOrOptions, {});
    }

    // Called with options (or empty parentheses): @RegisterForStartup() or @RegisterForStartup({ ... })
    // The typeof check above guarantees this is not a constructor at this point
    const options = (constructorOrOptions || {}) as RegisterForStartupOptions;
    return function(constructor: T): T {
        return registerStartupClass(constructor, options);
    };
}

// ============================================================================
// STARTUP MANAGER - Handles all startup loading infrastructure
// ============================================================================

interface PendingDeferredEngine {
    reg: StartupRegistration;
    contextUser?: UserInfo;
    provider?: IMetadataProvider;
    timer?: ReturnType<typeof setTimeout>;
    promise?: Promise<LoadResult>;
}

/**
 * Manages registration and loading of startup classes.
 * This is a singleton that handles the @RegisterForStartup decorator pattern.
 *
 * Uses BaseSingleton to guarantee a single instance across the entire process,
 * even if bundlers duplicate this module across multiple execution paths.
 */
export class StartupManager extends BaseSingleton<StartupManager> {
    private _registrations: StartupRegistration[] = [];
    private _loadCompleted: boolean = false;
    private _loadPromise: Promise<LoadAllResult> | null = null;
    private _lastResult: LoadAllResult | null = null;
    private _deferredTasks: PendingDeferredEngine[] = [];

    /**
     * Use StartupManager.Instance to get the singleton instance.
     */
    public constructor() {
        super();
    }

    /**
     * Returns the singleton instance of StartupManager
     */
    public static get Instance(): StartupManager {
        return StartupManager.getInstance<StartupManager>();
    }

    /**
     * Register a class for startup loading. Called by @RegisterForStartup decorator.
     */
    public Register(registration: Omit<StartupRegistration, 'loadedAt' | 'loadDurationMs'>): void {
        this._registrations.push(registration as StartupRegistration);
    }

    /**
     * Get all registered startup classes, sorted by priority (lower numbers first).
     */
    public GetRegistrations(): StartupRegistration[] {
        return [...this._registrations].sort((a, b) => {
            const priorityA = this.resolvePriority(a.options);
            const priorityB = this.resolvePriority(b.options);
            return priorityA - priorityB;
        });
    }

    /**
     * Check if startup loading has been completed
     */
    public get LoadCompleted(): boolean {
        return this._loadCompleted;
    }

    /**
     * The most recent completed {@link LoadAllResult} from {@link Startup}, if any.
     */
    public get LastResult(): LoadAllResult | null {
        return this._lastResult;
    }

    /**
     * Handles all startup activities including initializing the local cache manager and then
     * loading all registered startup classes in priority order.
     * 
     * Classes with the same priority are loaded in parallel.
     *
     * This method is idempotent - multiple callers will receive the same promise
     * and startup classes are only loaded once unless forceRefresh is true.
     * This prevents race conditions when multiple components await startup completion.
     *
     * @param forceRefresh - If true, reload all startup classes even if already loaded
     * @param contextUser - The authenticated user context
     * @param provider - Optional metadata provider
     * @param options - Startup mode/filter options; omitted ⇒ 'full' mode (pre-change behavior).
     *   A process booted in 'task' mode can later opt up with
     *   `Startup(true, user, provider, { mode: 'full' })` — forceRefresh bypasses the cached result.
     * @returns Results of all load operations
     */
    public async Startup(
        forceRefresh: boolean = false,
        contextUser?: UserInfo,
        provider?: IMetadataProvider,
        options?: StartupOptions
    ): Promise<LoadAllResult> {
        // If already completed and not forcing refresh, return cached result
        if (this._loadCompleted && !forceRefresh && this._lastResult) {
            return this._lastResult;
        }

        // If currently loading (and not forcing refresh), return the existing promise
        // This allows multiple callers to await the same loading operation
        if (this._loadPromise && !forceRefresh) {
            return this._loadPromise;
        }

        // If forcing refresh, reset state
        if (forceRefresh) {
            this._loadCompleted = false;
            this._loadPromise = null;
            this._lastResult = null;
        }

        // Start loading and store the promise so other callers can await it
        this._loadPromise = this.executeLoad(contextUser, provider, options);

        try {
            this._lastResult = await this._loadPromise;
            return this._lastResult;
        } finally {
            // Clear the promise reference after completion (result is cached in _lastResult)
            this._loadPromise = null;
        }
    }

    /**
     * Internal method that performs the actual startup loading work.
     */
    private async executeLoad(contextUser?: UserInfo, provider?: IMetadataProvider, options?: StartupOptions): Promise<LoadAllResult> {
        // first, init the LocalCacheManager and await its completion — this is
        // provider infrastructure and runs in BOTH startup modes
        // Get the storage provider from the metadata provider (uses IndexedDB)
        const cacheStart = Date.now();
        const storageProvider = (provider ?? Metadata.Provider).LocalStorageProvider;
        await LocalCacheManager.Instance.Initialize(storageProvider, options?.cacheManagerConfig);
        LogStatusEx({ message: `LocalCacheManager initialized in ${Date.now() - cacheStart}ms`, verboseOnly: true });



        const startTime = Date.now();
        const allRegistrations = this.GetRegistrations();

        const mode: StartupMode = options?.mode ?? 'full';
        if (mode === 'task') {
            return this.completeTaskModeLoad(allRegistrations, startTime);
        }

        const activeRegistrations = options?.engineFilter
            ? allRegistrations.filter(options.engineFilter)
            : allRegistrations;

        // Split into synchronous (awaited, gates startup completion) and deferred
        // (fired but not awaited; consumers must call Engine.Instance.EnsureLoaded()
        // before reading state). Deferred engines start AFTER sync engines complete
        // so they don't compete with the shell-render-critical batch for the same
        // GraphQL coalesce window.
        const syncRegistrations = activeRegistrations.filter(r => !r.options.deferred);
        const deferredRegistrations = activeRegistrations.filter(r => r.options.deferred);

        const groups = this.groupByPriority(syncRegistrations);
        const warmupLeaseMs = options?.warmupLeaseMs ?? DEFAULT_WARMUP_LEASE_MS;
        const warmup = await this.takeWarmupTurn(warmupLeaseMs, syncRegistrations.length);
        let loaded: { results: LoadResult[]; fatal?: LoadResult };
        // The lease's TTL doubles as the maximum another server waits for it, so a holder that
        // takes longer than the TTL to load its engines has already let the others through — the
        // herd re-forms against a cold database, which is what the lease exists to prevent. Renew
        // it while the load runs.
        const renewal = warmup ? this.startWarmupRenewal(warmupLeaseMs) : null;
        try {
            loaded = await this.loadSyncGroups(groups, contextUser, provider);
        } finally {
            if (renewal) {
                clearInterval(renewal);
            }
            if (warmup) {
                await LocalCacheManager.Instance.ReleaseSharedLease(STARTUP_WARMUP_LEASE);
            }
        }
        const results = loaded.results;
        if (loaded.fatal) {
            return {
                success: false,
                results,
                totalDurationMs: Date.now() - startTime,
                fatalError: loaded.fatal.error
            };
        }

        // Fire deferred engines AFTER sync completes. In production (`awaitDeferred` false/omitted),
        // they run fire-and-forget so boot returns promptly and consumers reach them via
        // `.EnsureLoaded()`. Test harnesses pass `awaitDeferred: true` so delayed timers never
        // fire mid-suite and write unrelated entries to instrumented caches, and so awaited
        // deferred failures are folded directly into LoadAllResult.
        let totalMs = Date.now() - startTime;
        if (deferredRegistrations.length > 0) {
            const deferredPromise = this.kickOffDeferredEngines(
                deferredRegistrations,
                contextUser,
                provider,
                Boolean(options?.awaitDeferred)
            );
            if (options?.awaitDeferred) {
                const deferredResults = await deferredPromise;
                results.push(...deferredResults);
                totalMs = Date.now() - startTime;
                const deferredFatal = deferredResults.find(r => !r.success && r.severity === 'fatal');
                if (deferredFatal) {
                    return {
                        success: false,
                        results,
                        totalDurationMs: totalMs,
                        fatalError: deferredFatal.error
                    };
                }
            }
        }

        this._loadCompleted = true;

        // Log per-engine timing summary so slow engines are visible
        const sorted = [...results].sort((a, b) => b.durationMs - a.durationMs);
        const lines = sorted.map(r =>
            `  ${r.success ? '✅' : '❌'} ${r.className}: ${r.durationMs}ms`
        );
        LogStatusEx({ message: `[StartupManager] All engines loaded in ${totalMs}ms:\n${lines.join('\n')}`, verboseOnly: true });

        return {
            success: results.every(r => r.success || r.severity !== 'fatal'),
            results,
            totalDurationMs: totalMs
        };
    }

    /**
     * Loads the synchronous engines, priority group by priority group.
     * @returns Every result so far, and the first fatal failure (loading stops there).
     */
    private async loadSyncGroups(groups: StartupRegistration[][], contextUser?: UserInfo, provider?: IMetadataProvider): Promise<{ results: LoadResult[]; fatal?: LoadResult }> {
        const results: LoadResult[] = [];
        for (const group of groups) {
            const groupResults = await Promise.all(group.map(reg => this.loadRegistration(reg, contextUser, provider)));
            results.push(...groupResults);
            const fatal = groupResults.find(r => !r.success && r.severity === 'fatal');
            if (fatal) {
                return { results, fatal };
            }
            this.logLoadFailures(groupResults);
        }
        return { results };
    }

    /** Loads one registered engine and reports how it went. Never throws. */
    private async loadRegistration(reg: StartupRegistration, contextUser?: UserInfo, provider?: IMetadataProvider): Promise<LoadResult> {
        const loadStart = Date.now();
        try {
            const instance = reg.getInstance();
            await instance.HandleStartup(contextUser, provider);
            reg.loadedAt = new Date();
            reg.loadDurationMs = Date.now() - loadStart;
            return { className: reg.constructor.name, success: true, durationMs: reg.loadDurationMs };
        } catch (error) {
            return {
                className: reg.constructor.name,
                success: false,
                error: error as Error,
                severity: reg.options.severity || 'error',
                durationMs: Date.now() - loadStart
            };
        }
    }

    /** Logs non-fatal load failures at their declared severity ('silent' logs nothing). */
    private logLoadFailures(groupResults: LoadResult[]): void {
        for (const result of groupResults) {
            if (result.success) {
                continue;
            }
            if (result.severity === 'error') {
                console.error(`[StartupManager] Error loading ${result.className}:`, result.error);
            } else if (result.severity === 'warn') {
                console.warn(`[StartupManager] Warning loading ${result.className}:`, result.error);
            }
        }
    }

    /**
     * Keeps this server's warm-up turn alive while its engines load, re-claiming the lease every
     * third of its TTL. Without it a slow cold-database load loses the turn mid-flight and every
     * waiting server starts loading too.
     */
    private startWarmupRenewal(leaseMs: number): ReturnType<typeof setInterval> {
        const everyMs = Math.max(1000, Math.floor(leaseMs / 3));
        const timer = setInterval(() => {
            LocalCacheManager.Instance.RenewSharedLease(STARTUP_WARMUP_LEASE, leaseMs).catch(() => undefined);
        }, everyMs);
        if (typeof timer === 'object' && timer !== null && 'unref' in timer) {
            (timer as { unref(): void }).unref();
        }
        return timer;
    }

    /**
     * How many lease TTLs a server waits for another server's warm-up before loading anyway. The
     * holder renews while it loads, so this bounds a warm-up that is slow, not one that died.
     */
    public static WarmupWaitLeaseMultiple: number = 4;

    /**
     * Waits for this server's turn to warm its engines when other servers share the cache (plan:
     * cold-start herd). The first server loads from the database and fills the shared cache; the
     * ones that start alongside it wait, then load from the warm cache. On a private cache the turn
     * is granted at once. A turn that is not granted within `leaseMs` is taken anyway.
     * @returns True when this server holds the turn and must release it.
     */
    private async takeWarmupTurn(leaseMs: number, engineCount: number): Promise<boolean> {
        if (leaseMs <= 0 || engineCount === 0) {
            return false;
        }
        // The wait is deliberately LONGER than the lease: the lease's TTL is how long a dead holder
        // blocks others, while the wait is how long a live one is given to finish. Tying them
        // together (they were both `leaseMs`) meant every waiter gave up at the moment the holder
        // renewed, so a warm-up slower than one TTL let the whole herd through at once. A holder
        // that releases early is picked up on the next poll, so a longer bound costs nothing in the
        // normal case.
        const maxWaitMs = leaseMs * StartupManager.WarmupWaitLeaseMultiple;
        const turn = await LocalCacheManager.Instance.WaitForSharedLease(STARTUP_WARMUP_LEASE, leaseMs, maxWaitMs);
        if (turn.WaitedMs > 0) {
            LogStatusEx({ message: `[StartupManager] waited ${turn.WaitedMs}ms for another server to warm the shared cache${turn.Acquired ? '' : ' (gave up waiting)'}`, verboseOnly: true });
        }
        return turn.Acquired;
    }

    /**
     * Completes a 'task'-mode startup: no registered engines execute (sync or
     * deferred); each lazy-loads on first touch via its own Config()/EnsureLoaded().
     * Marks startup completed so idempotency semantics match 'full' mode — the
     * result is cached and repeat Startup() calls return it without re-running.
     */
    private completeTaskModeLoad(registrations: StartupRegistration[], startTime: number): LoadAllResult {
        this._loadCompleted = true;

        // One non-verbose line so a slow first AI call is never a debugging mystery
        LogStatus(`MJ startup: task mode — engine pre-warm skipped (${registrations.length} engine(s) deferred to first use)`);
        if (registrations.length > 0) {
            const names = registrations.map(r => r.constructor.name);
            LogStatusEx({ message: `[StartupManager] Task mode skipped engines: [${names.join(', ')}]`, verboseOnly: true });
        }

        return {
            success: true,
            results: [],
            totalDurationMs: Date.now() - startTime
        };
    }

    /**
     * Fires HandleStartup() for each deferred registration in parallel. When `immediate` is
     * true (e.g. `awaitDeferred` option), skips any `deferredDelay` timer and returns all
     * deferred {@link LoadResult} entries so callers can fold failures into {@link LoadAllResult};
     * otherwise schedules `unref`'d timers as fire-and-forget while still tracking every pending
     * timer/promise for {@link FlushDeferredEngines}.
     */
    private kickOffDeferredEngines(
        registrations: StartupRegistration[],
        contextUser?: UserInfo,
        provider?: IMetadataProvider,
        immediate: boolean = false
    ): Promise<LoadResult[]> {
        const names = registrations.map(r => r.constructor.name).join(', ');
        LogStatusEx({ message: `[StartupManager] Kicking off ${registrations.length} deferred engine(s)${immediate ? ' immediately' : ' in background'}: [${names}]`, verboseOnly: true });

        const promises: Promise<LoadResult>[] = [];
        for (const reg of registrations) {
            const entry: PendingDeferredEngine = { reg, contextUser, provider };
            this._deferredTasks.push(entry);
            const delay = immediate ? 0 : (reg.options.deferredDelay || 0);

            if (delay > 0) {
                LogStatusEx({ message: `[StartupManager] Delaying startup of deferred engine ${reg.constructor.name} by ${delay}ms`, verboseOnly: true });
                const timer = setTimeout(() => {
                    entry.timer = undefined;
                    entry.promise = this.runDeferredEngine(entry);
                }, delay);
                // Allow short-lived CLI/script processes to exit cleanly rather than waiting on background warm-up delays
                if (typeof timer === 'object' && timer !== null && 'unref' in timer) {
                    (timer as { unref(): void }).unref();
                }
                entry.timer = timer;
            } else {
                entry.promise = this.runDeferredEngine(entry);
                promises.push(entry.promise);
            }
        }

        return Promise.all(promises);
    }

    /**
     * Executes a single deferred startup sink, recording timing, returning its {@link LoadResult},
     * and logging errors at its configured severity without throwing. Removes the entry from
     * `_deferredTasks` on settle.
     */
    private async runDeferredEngine(entry: PendingDeferredEngine): Promise<LoadResult> {
        const { reg, contextUser, provider } = entry;
        const loadStart = Date.now();
        try {
            await reg.getInstance().HandleStartup(contextUser, provider);
            reg.loadedAt = new Date();
            reg.loadDurationMs = Date.now() - loadStart;
            LogStatusEx({ message: `[StartupManager] ⏱️  Deferred engine loaded: ${reg.constructor.name} (${reg.loadDurationMs}ms)`, verboseOnly: true });
            return {
                className: reg.constructor.name,
                success: true,
                durationMs: reg.loadDurationMs
            };
        } catch (error: unknown) {
            const durationMs = Date.now() - loadStart;
            const severity = reg.options.severity || 'error';
            const normalizedError = error instanceof Error ? error : new Error(String(error));
            if (severity === 'error' || severity === 'fatal') {
                console.error(`[StartupManager] Deferred engine failed: ${reg.constructor.name} (${durationMs}ms)`, normalizedError);
            } else if (severity === 'warn') {
                console.warn(`[StartupManager] Deferred engine warning: ${reg.constructor.name} (${durationMs}ms)`, normalizedError);
            }
            return {
                className: reg.constructor.name,
                success: false,
                error: normalizedError,
                severity,
                durationMs
            };
        } finally {
            const idx = this._deferredTasks.indexOf(entry);
            if (idx >= 0) {
                this._deferredTasks.splice(idx, 1);
            }
        }
    }

    /**
     * Cancels any pending `deferredDelay` timers from an earlier {@link Startup} call, executes
     * those un-started deferred sinks immediately, and awaits every deferred startup sink
     * currently pending or in flight. Safe to call repeatedly — returns `[]` once settled.
     */
    public async FlushDeferredEngines(): Promise<LoadResult[]> {
        if (this._loadPromise) {
            await this._loadPromise;
        }
        if (this._deferredTasks.length === 0) {
            return [];
        }
        const snapshot = [...this._deferredTasks];
        const promises: Promise<LoadResult>[] = [];
        for (const entry of snapshot) {
            if (entry.timer !== undefined) {
                clearTimeout(entry.timer);
                entry.timer = undefined;
            }
            if (!entry.promise) {
                entry.promise = this.runDeferredEngine(entry);
            }
            promises.push(entry.promise);
        }
        return Promise.all(promises);
    }

    /**
     * Resolve the priority from options, defaulting to 100 if not specified.
     */
    private resolvePriority(options: RegisterForStartupOptions): number {
        return options.priority ?? 100;
    }

    /**
     * Group registrations by their priority for parallel loading within priority levels.
     */
    private groupByPriority(registrations: StartupRegistration[]): StartupRegistration[][] {
        const groups = new Map<number, StartupRegistration[]>();

        for (const reg of registrations) {
            const priority = this.resolvePriority(reg.options);
            if (!groups.has(priority)) {
                groups.set(priority, []);
            }
            groups.get(priority)!.push(reg);
        }

        return Array.from(groups.entries())
            .sort((a, b) => a[0] - b[0])
            .map(([_, group]) => group);
    }

    /**
     * Reset startup registrations. Use with caution, primarily for testing.
     */
    public Reset(): void {
        for (const entry of this._deferredTasks) {
            if (entry.timer !== undefined) {
                clearTimeout(entry.timer);
            }
        }
        this._deferredTasks = [];
        this._registrations = [];
        this._loadCompleted = false;
        this._loadPromise = null;
        this._lastResult = null;
    }
}

// ============================================================================
// BACKWARD COMPATIBILITY ALIASES
// ============================================================================

/**
 * @deprecated Use RegisterForStartupOptions instead
 */
export type LoadOnStartupOptions = RegisterForStartupOptions;

/**
 * @deprecated Use IStartupSink instead
 */
export type ILoadOnStartup = IStartupSink;

/**
 * @deprecated Use RegisterForStartup instead
 */
export const LoadOnStartup = RegisterForStartup;
