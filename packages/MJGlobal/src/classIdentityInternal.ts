import { GetGlobalObjectStore } from './util';

interface MangleProbeEntry {
    ctor: { readonly name?: string };
    expectedName: string;
}

interface ClassIdentityGlobalState {
    mangleProbes: MangleProbeEntry[];
    stampVersion: number;
    ctorIdentityTokens: WeakMap<object, string>;
    nextCtorIdentityId: number;
}

const GLOBAL_STATE_KEY = '___MJ_CLASS_IDENTITY_STATE__';
const CTOR_IDENTITY_PREFIX = '__mj_ctor_id__:';

/** Fallback store used only when no global object store is available. */
let fallbackState: ClassIdentityGlobalState | null = null;

function createState(): ClassIdentityGlobalState {
    return {
        mangleProbes: [],
        stampVersion: 0,
        ctorIdentityTokens: new WeakMap<object, string>(),
        nextCtorIdentityId: 0,
    };
}

/**
 * Returns the process-wide class-identity state stored on `GetGlobalObjectStore()`,
 * ensuring multiple physical copies of `@memberjunction/global` share one stamp version
 * counter, one set of minification probes, and one collision-free constructor token table.
 */
function getSharedState(): ClassIdentityGlobalState {
    const g = GetGlobalObjectStore();
    if (g) {
        const existing = g[GLOBAL_STATE_KEY] as ClassIdentityGlobalState | undefined;
        if (existing && existing.ctorIdentityTokens instanceof WeakMap && Array.isArray(existing.mangleProbes)) {
            return existing;
        }
        const created = createState();
        g[GLOBAL_STATE_KEY] = created;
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
 * Registers a class constructor as a minification probe (internal to `@memberjunction/global`).
 */
export function RegisterMangleProbe(ctor: unknown, expectedName: string): void {
    if (typeof ctor !== 'function' || !expectedName) {
        return;
    }
    const state = getSharedState();
    for (let i = 0; i < state.mangleProbes.length; i++) {
        if (state.mangleProbes[i].ctor === ctor) {
            return;
        }
    }
    state.mangleProbes.push({ ctor: ctor as { readonly name?: string }, expectedName });
}

/**
 * Checks whether any registered probe constructor has had its `.name` mangled by a minifier.
 */
export function AreMangleProbesMangled(): boolean {
    const probes = getSharedState().mangleProbes;
    for (let i = 0; i < probes.length; i++) {
        const probeName = probes[i].ctor.name;
        const rawName = typeof probeName === 'string' ? probeName : '';
        if (normalizeLoweringName(rawName) !== probes[i].expectedName) {
            return true;
        }
    }
    return false;
}

/**
 * Returns the shared monotonic counter bumped whenever `StampClassName` assigns or changes a stamp.
 */
export function GetClassNameStampVersion(): number {
    return getSharedState().stampVersion;
}

/**
 * Increments the shared stamp version counter when a constructor's stamp actually changes.
 */
export function BumpClassNameStampVersion(): void {
    getSharedState().stampVersion += 1;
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
