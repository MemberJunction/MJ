import { GetGlobalObjectStore } from './util';

interface MangleProbeEntry {
    ctor: { readonly name?: string };
    expectedName: string;
    lastCheckedName: string | undefined;
    lastResult: boolean;
}

interface ClassIdentityGlobalState {
    stampVersion: number;
    ctorIdentityTokens: WeakMap<object, string>;
    indexedCtors: WeakSet<object>;
    nextCtorIdentityId: number;
}

const GLOBAL_STATE_KEY = '___MJ_CLASS_IDENTITY_STATE__';
const CTOR_IDENTITY_PREFIX = '__mj_ctor_id__:';

/**
 * Minification probes registered by THIS physical copy of `@memberjunction/global`.
 *
 * Kept module-local rather than on `GetGlobalObjectStore()` so that a later-loaded minified
 * copy of `@memberjunction/global` (for example, an embedded widget bundle) never flips
 * `AreClassNamesMangled()` from `false` to `true` for an already-running unminified host copy,
 * which would otherwise cause the host's `BaseSingleton` lookups to switch key spaces mid-process
 * and orphan `MJGlobal.Instance`, its `ClassFactory` registrations, and existing singletons.
 */
const localMangleProbes: MangleProbeEntry[] = [];
/** Latched `true` if any private non-mutable probe was already mangled at module load time. */
let staticProbeMangled = false;

/** Fallback store used only when no global object store is available. */
let fallbackState: ClassIdentityGlobalState | null = null;
/** Cached reference to the active shared state object for zero-overhead hot-path reads. */
let cachedSharedState: ClassIdentityGlobalState | null = null;

function createState(): ClassIdentityGlobalState {
    return {
        stampVersion: 0,
        ctorIdentityTokens: new WeakMap<object, string>(),
        indexedCtors: new WeakSet<object>(),
        nextCtorIdentityId: 0,
    };
}

/**
 * Returns the process-wide class-identity state stored on `GetGlobalObjectStore()`,
 * ensuring multiple physical copies of `@memberjunction/global` share one stamp version
 * counter, one indexed-constructor tracking set, and one collision-free constructor token table.
 */
function getSharedState(): ClassIdentityGlobalState {
    if (cachedSharedState !== null) {
        return cachedSharedState;
    }
    const g = GetGlobalObjectStore();
    if (g) {
        const existing = g[GLOBAL_STATE_KEY] as ClassIdentityGlobalState | undefined;
        if (
            existing &&
            existing.ctorIdentityTokens instanceof WeakMap &&
            typeof existing.stampVersion === 'number' &&
            typeof existing.nextCtorIdentityId === 'number'
        ) {
            if (!(existing.indexedCtors instanceof WeakSet)) {
                existing.indexedCtors = new WeakSet<object>();
            }
            cachedSharedState = existing;
            return existing;
        }
        const created = createState();
        g[GLOBAL_STATE_KEY] = created;
        cachedSharedState = created;
        return created;
    }
    if (!fallbackState) {
        fallbackState = createState();
    }
    return fallbackState;
}

/**
 * Strips bundler class-expression lowering noise (leading underscores such as `_ClassFactory`
 * and trailing numeric collision suffixes such as `ClassFactory2`) that unminified esbuild /
 * Angular dev builds emit when a class references its own static members.
 */
function normalizeLoweringName(name: string): string {
    return name.replace(/^_+/, '').replace(/\d+$/, '');
}

/**
 * Evaluates a private, non-exported probe class once at module load time and latches the result.
 * Because external code cannot mutate a module-private class's `.name`, checking it once avoids
 * paying a function `.name` property read on every hot-path lookup.
 */
export function RegisterStaticMangleProbe(ctor: unknown, expectedName: string): void {
    if (typeof ctor !== 'function' || !expectedName) {
        return;
    }
    const probeName = (ctor as { readonly name?: string }).name;
    const rawName = typeof probeName === 'string' ? probeName : '';
    if (rawName !== expectedName && normalizeLoweringName(rawName) !== expectedName) {
        staticProbeMangled = true;
    }
}

/**
 * Registers an exported class constructor as a minification probe for this module copy
 * (internal to `@memberjunction/global`). Checked dynamically so tests that redefine
 * `BaseSingleton.name` or `ClassFactory.name` via `Object.defineProperty` take effect immediately.
 */
export function RegisterMangleProbe(ctor: unknown, expectedName: string): void {
    if (typeof ctor !== 'function' || !expectedName) {
        return;
    }
    for (let i = 0; i < localMangleProbes.length; i++) {
        if (localMangleProbes[i].ctor === ctor) {
            return;
        }
    }
    localMangleProbes.push({
        ctor: ctor as { readonly name?: string },
        expectedName,
        lastCheckedName: undefined,
        lastResult: false,
    });
}

function isProbeMangled(probe: MangleProbeEntry): boolean {
    const probeName = probe.ctor.name;
    if (probeName === probe.expectedName) {
        return false;
    }
    if (probeName === probe.lastCheckedName) {
        return probe.lastResult;
    }
    const rawName = typeof probeName === 'string' ? probeName : '';
    const isMangled = normalizeLoweringName(rawName) !== probe.expectedName;
    probe.lastCheckedName = probeName;
    probe.lastResult = isMangled;
    return isMangled;
}

/**
 * Checks whether any probe constructor registered by this copy of `@memberjunction/global`
 * has had its `.name` mangled by a minifier.
 *
 * Uses exact string equality on the unmangled fast path and caches normalized results per
 * observed `.name` value so hot-path callers (`ClassFactory.GetRegistration`,
 * `GetClassIdentityKey`) avoid regex allocation while still reacting immediately if a test
 * redefines a probe's `.name` at runtime.
 */
export function AreMangleProbesMangled(): boolean {
    if (staticProbeMangled) {
        return true;
    }
    const len = localMangleProbes.length;
    for (let i = 0; i < len; i++) {
        if (isProbeMangled(localMangleProbes[i])) {
            return true;
        }
    }
    return false;
}

/**
 * Returns the shared monotonic counter bumped whenever a stamp change invalidates indexed
 * `ClassFactory` lookups.
 */
export function GetClassNameStampVersion(): number {
    return getSharedState().stampVersion;
}

/**
 * Increments the shared stamp version counter when a stamp change may invalidate existing
 * `ClassFactory` indexes.
 */
export function BumpClassNameStampVersion(): void {
    getSharedState().stampVersion += 1;
}

/**
 * Records that `ctor` has been indexed or lookup-cached in at least one `ClassFactory`,
 * so a subsequent `StampClassName(ctor, ...)` call knows it must bump the shared stamp version.
 */
export function MarkConstructorIndexed(ctor: unknown): void {
    if (ctor && (typeof ctor === 'function' || typeof ctor === 'object')) {
        getSharedState().indexedCtors.add(ctor);
    }
}

/**
 * Returns `true` when `ctor` has previously been indexed or lookup-cached by any
 * `ClassFactory` in this process.
 */
export function IsConstructorIndexed(ctor: unknown): boolean {
    if (!ctor || (typeof ctor !== 'function' && typeof ctor !== 'object')) {
        return false;
    }
    return getSharedState().indexedCtors.has(ctor);
}

/**
 * Returns a stable, process-wide unique identity token for `ctor` backed by a shared `WeakMap`.
 */
export function GetConstructorIdentityToken(ctor: object): string {
    const state = getSharedState();
    let token = state.ctorIdentityTokens.get(ctor);
    if (!token) {
        state.nextCtorIdentityId += 1;
        token = `${CTOR_IDENTITY_PREFIX}${state.nextCtorIdentityId}`;
        state.ctorIdentityTokens.set(ctor, token);
    }
    return token;
}
