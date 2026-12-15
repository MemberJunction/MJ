/**
 * @module @memberjunction/server-extensions-core
 * @description Pure collect / normalize / merge for Open App server-extension metadata.
 *
 * Open App server packages declare the extensions they need mounted. The host
 * `mj.config.cjs` `serverExtensions[]` remains the override layer (and the place
 * host-only extensions such as Slack/Teams live). Discovery of the Open App
 * declarations happens in `@memberjunction/server-bootstrap` because
 * `dynamicPackages` is stripped from MJServer's Zod-parsed `configInfo`.
 */

import { TrimTrailingSlashes } from '@memberjunction/global';
import { ServerExtensionConfig } from './types.js';

/** Named export Open App server packages use to publish their extension configs. */
export const MJ_SERVER_EXTENSIONS_EXPORT = 'MJ_SERVER_EXTENSIONS';

/** `package.json` path Open App server packages use for static introspection. */
export const MJ_SERVER_EXTENSIONS_PACKAGE_JSON_PATH = 'memberjunction.serverExtensions';

// case-violation-ok-legacy-back-compat: Legacy exported type contract (>14d) — renaming breaks consumers
export interface NormalizeServerExtensionOptions {
    /** Label used in skip messages (package name, file path, etc.). */
    source?: string;
    /** Called once per skipped/invalid entry. Tests pass a spy; production logs. */
    onInvalid?: (message: string) => void;
}

function cloneConfig(config: ServerExtensionConfig): ServerExtensionConfig {
    return {
        Enabled: config.Enabled,
        DriverClass: config.DriverClass,
        RootPath: config.RootPath,
        Phase: config.Phase,
        ...(config.OwnsCORS !== undefined ? { OwnsCORS: config.OwnsCORS } : {}),
        Settings: { ...(config.Settings ?? {}) },
    };
}

function invalid(options: NormalizeServerExtensionOptions | undefined, message: string): void {
    options?.onInvalid?.(message);
}

/**
 * Coerce unknown JSON / module-export data into `ServerExtensionConfig[]`.
 * Invalid entries are skipped (not thrown) so one bad Open App declaration
 * cannot take down server boot.
 */
export function NormalizeServerExtensionConfigs(
    raw: unknown,
    options?: NormalizeServerExtensionOptions
): ServerExtensionConfig[] {
    const source = options?.source ? ` (${options.source})` : '';
    if (raw == null) {
        return [];
    }
    if (!Array.isArray(raw)) {
        invalid(options, `serverExtensions must be an array${source}`);
        return [];
    }

    const result: ServerExtensionConfig[] = [];
    for (let i = 0; i < raw.length; i++) {
        const entry = raw[i];
        if (entry == null || typeof entry !== 'object' || Array.isArray(entry)) {
            invalid(options, `serverExtensions[${i}] is not an object${source}`);
            continue;
        }
        const rec = entry as Record<string, unknown>;
        const driverClass = typeof rec.DriverClass === 'string' ? rec.DriverClass.trim() : '';
        if (!driverClass) {
            invalid(options, `serverExtensions[${i}] missing DriverClass${source}`);
            continue;
        }
        const rootPath = typeof rec.RootPath === 'string' ? rec.RootPath.trim() : '';
        if (!rootPath) {
            invalid(options, `serverExtensions[${i}] ('${driverClass}') missing RootPath${source}`);
            continue;
        }
        const rootError = ValidateServerExtensionRootPath(rootPath);
        if (rootError) {
            invalid(options, `serverExtensions[${i}] ('${driverClass}') ${rootError}${source}`);
            continue;
        }
        let enabled = true;
        if (rec.Enabled !== undefined) {
            if (typeof rec.Enabled !== 'boolean') {
                invalid(options, `serverExtensions[${i}] ('${driverClass}') Enabled must be a boolean${source}`);
                continue;
            }
            enabled = rec.Enabled;
        }
        let phase: ServerExtensionConfig['Phase'] = undefined;
        if (rec.Phase !== undefined) {
            if (rec.Phase === 'pre-auth' || rec.Phase === 'post-auth') {
                phase = rec.Phase;
            } else {
                invalid(options, `serverExtensions[${i}] ('${driverClass}') Phase must be 'pre-auth' or 'post-auth'${source}`);
            }
        }
        let ownsCORS: boolean | undefined = undefined;
        if (rec.OwnsCORS !== undefined) {
            if (typeof rec.OwnsCORS === 'boolean') {
                ownsCORS = rec.OwnsCORS;
            } else {
                // Fail toward MJServer's global CORS: a malformed flag must not strip CORS handling.
                invalid(options, `serverExtensions[${i}] ('${driverClass}') OwnsCORS must be a boolean; ignoring it${source}`);
            }
        }
        const settings =
            rec.Settings != null && typeof rec.Settings === 'object' && !Array.isArray(rec.Settings)
                ? { ...(rec.Settings as Record<string, unknown>) }
                : {};
        if (rec.Settings != null && (typeof rec.Settings !== 'object' || Array.isArray(rec.Settings))) {
            invalid(options, `serverExtensions[${i}] ('${driverClass}') Settings is not an object; using {}${source}`);
        }
        result.push({
            Enabled: enabled,
            DriverClass: driverClass,
            RootPath: rootPath,
            Phase: phase,
            ...(ownsCORS !== undefined ? { OwnsCORS: ownsCORS } : {}),
            Settings: settings,
        });
    }
    return result;
}

/** @deprecated Use {@link NormalizeServerExtensionConfigs}. */
export function normalizeServerExtensionConfigs(
    raw: unknown,
    options?: NormalizeServerExtensionOptions
): ServerExtensionConfig[] {
    return NormalizeServerExtensionConfigs(raw, options);
}

/**
 * Read `MJ_SERVER_EXTENSIONS` from an already-imported Open App server module.
 */
export function ExtractServerExtensionsFromModule(
    mod: Record<string, unknown> | null | undefined,
    options?: NormalizeServerExtensionOptions
): ServerExtensionConfig[] {
    if (!mod || typeof mod !== 'object') {
        return [];
    }
    if (!(MJ_SERVER_EXTENSIONS_EXPORT in mod)) {
        return [];
    }
    return NormalizeServerExtensionConfigs(mod[MJ_SERVER_EXTENSIONS_EXPORT], options);
}

/** @deprecated Use {@link ExtractServerExtensionsFromModule}. */
export function extractServerExtensionsFromModule(
    mod: Record<string, unknown> | null | undefined,
    options?: NormalizeServerExtensionOptions
): ServerExtensionConfig[] {
    return ExtractServerExtensionsFromModule(mod, options);
}

/**
 * Read `memberjunction.serverExtensions` from a parsed `package.json`.
 */
export function ExtractServerExtensionsFromPackageJson(
    pkgJson: unknown,
    options?: NormalizeServerExtensionOptions
): ServerExtensionConfig[] {
    if (pkgJson == null || typeof pkgJson !== 'object' || Array.isArray(pkgJson)) {
        return [];
    }
    const memberjunction = (pkgJson as Record<string, unknown>).memberjunction;
    if (memberjunction == null || typeof memberjunction !== 'object' || Array.isArray(memberjunction)) {
        return [];
    }
    return NormalizeServerExtensionConfigs(
        (memberjunction as Record<string, unknown>).serverExtensions,
        options
    );
}

/** @deprecated Use {@link ExtractServerExtensionsFromPackageJson}. */
export function extractServerExtensionsFromPackageJson(
    pkgJson: unknown,
    options?: NormalizeServerExtensionOptions
): ServerExtensionConfig[] {
    return ExtractServerExtensionsFromPackageJson(pkgJson, options);
}

/**
 * Merge Open App–discovered extension configs with the host `mj.config.cjs` list.
 *
 * - Identity is `DriverClass`.
 * - Later discovered entries replace earlier ones (ClassFactory last-wins).
 * - Host overlay wins `Enabled` and `RootPath` when the host provides them; an `Enabled`
 *   left unset inherits the discovered value, and a host-only entry without one is enabled;
 *   `Settings` is `{ ...discovered, ...host }`.
 * - Host-only DriverClasses append after discovered ones.
 * - A host `Enabled: false` entry is kept so the loader skips that DriverClass
 *   rather than falling back to the discovered one.
 */
export function MergeServerExtensionConfigs(
    discovered: readonly ServerExtensionConfig[] | null | undefined,
    host: readonly ServerExtensionConfig[] | null | undefined
): ServerExtensionConfig[] {
    const byClass = new Map<string, ServerExtensionConfig>();
    const order: string[] = [];

    const remember = (driverClass: string, config: ServerExtensionConfig): void => {
        if (!byClass.has(driverClass)) {
            order.push(driverClass);
        }
        byClass.set(driverClass, config);
    };

    for (const entry of discovered ?? []) {
        const key = entry?.DriverClass?.trim();
        if (!key) {
            continue;
        }
        remember(key, cloneConfig({ ...entry, DriverClass: key }));
    }

    for (const entry of host ?? []) {
        const key = entry?.DriverClass?.trim();
        if (!key) {
            continue;
        }
        const existing = byClass.get(key);
        if (!existing) {
            // A host entry may omit Enabled (the host schema no longer defaults it, so an overlay can
            // inherit a published entry's value); a host-only entry has nothing to inherit — enabled.
            remember(key, cloneConfig({ ...entry, DriverClass: key, Enabled: entry.Enabled ?? true }));
            continue;
        }
        const hostRoot = typeof entry.RootPath === 'string' ? entry.RootPath.trim() : '';
        const ownsCORS = entry.OwnsCORS ?? existing.OwnsCORS;
        remember(key, {
            Enabled: entry.Enabled ?? existing.Enabled ?? true,
            DriverClass: key,
            RootPath: hostRoot || existing.RootPath,
            Phase: entry.Phase ?? existing.Phase,
            ...(ownsCORS !== undefined ? { OwnsCORS: ownsCORS } : {}),
            Settings: { ...(existing.Settings ?? {}), ...(entry.Settings ?? {}) },
        });
    }

    return order.map((key) => byClass.get(key)!);
}

/** @deprecated Use {@link MergeServerExtensionConfigs}. */
export function mergeServerExtensionConfigs(
    discovered: readonly ServerExtensionConfig[] | null | undefined,
    host: readonly ServerExtensionConfig[] | null | undefined
): ServerExtensionConfig[] {
    return MergeServerExtensionConfigs(discovered, host);
}

/** Exact RootPaths that must never be claimed by an extension (they are the whole tree or a core endpoint). */
export const RESERVED_SERVER_EXTENSION_ROOTS: readonly string[] = ['/'];

/**
 * Baseline prefixes of core MJServer routes (always applied, including at discovery).
 * Matching is case-insensitive and bidirectional — see `validateServerExtensionRootPath`.
 * Prefix-with-slash so `/health` rejects `/health/extensions` but not `/healthcare`
 * (sibling `/healthcheck` is supplied via `extraReservedRoots` from `serve()`).
 */
export const RESERVED_SERVER_EXTENSION_ROOT_PREFIXES: readonly string[] = [
    '/graphql',
    '/auth',
    '/oauth',
    '/health',
    '/magic-link',
];

export const MAX_SERVER_EXTENSION_ROOT_PATH_LENGTH = 128;

function normalizeRoot(rootPath: string): string {
    const trimmed = rootPath.trim();
    if (trimmed === '/') {
        return '/';
    }
    return TrimTrailingSlashes(trimmed) || '/';
}

/** Case-folded root for comparison. Express routing is case-insensitive by default. */
function foldRoot(rootPath: string): string {
    return normalizeRoot(rootPath).toLowerCase();
}

/**
 * Returns an error message when `rootPath` is unsafe to mount pre-auth, or `null` when it is usable.
 * Fail closed: invalid paths must not be mounted.
 *
 * Reserved matching is case-insensitive (Express does not set `case sensitive routing`)
 * and bidirectional: claiming a parent of a reserved prefix (`/telephony` vs `/telephony/twilio`)
 * is also a collision because Express prefix-matches the parent.
 *
 * `extraReservedRoots` is the running server's actual core mounts (widget, media, …)
 * so this check cannot drift from `serve()`. Discovery-time normalize uses only the
 * static baseline; `prepareServerExtensionConfigs` passes the extras.
 */
export function ValidateServerExtensionRootPath(
    rootPath: string,
    extraReservedRoots?: readonly string[]
): string | null {
    const raw = rootPath.trim();
    if (!raw) {
        return 'RootPath is empty';
    }
    if (!raw.startsWith('/')) {
        return `RootPath '${raw}' must start with '/'`;
    }
    if (raw.length > MAX_SERVER_EXTENSION_ROOT_PATH_LENGTH) {
        return `RootPath exceeds ${MAX_SERVER_EXTENSION_ROOT_PATH_LENGTH} characters`;
    }
    if (/[*?[\](){}]/.test(raw)) {
        return `RootPath '${raw}' must not contain wildcards or glob characters`;
    }
    const folded = foldRoot(raw);
    if (RESERVED_SERVER_EXTENSION_ROOTS.some((r) => foldRoot(r) === folded)) {
        return `RootPath '${raw}' is reserved`;
    }
    const reservedPrefixes: string[] = [
        ...RESERVED_SERVER_EXTENSION_ROOT_PREFIXES,
        ...(extraReservedRoots ?? []).map((s) => (typeof s === 'string' ? s.trim() : '')).filter((s) => s.startsWith('/')),
    ];
    const seen = new Set<string>();
    for (const prefix of reservedPrefixes) {
        const foldedPrefix = foldRoot(prefix);
        if (seen.has(foldedPrefix)) {
            continue;
        }
        seen.add(foldedPrefix);
        if (ServerExtensionRootsOverlap(raw, prefix)) {
            return `RootPath '${raw}' collides with the reserved prefix '${normalizeRoot(prefix)}'`;
        }
    }
    return null;
}

/** @deprecated Use {@link ValidateServerExtensionRootPath}. */
export function validateServerExtensionRootPath(
    rootPath: string,
    extraReservedRoots?: readonly string[]
): string | null {
    return ValidateServerExtensionRootPath(rootPath, extraReservedRoots);
}

/** True when two roots are equal or one is a nested path of the other (case-insensitive). */
export function ServerExtensionRootsOverlap(a: string, b: string): boolean {
    const na = foldRoot(a);
    const nb = foldRoot(b);
    if (na === nb) {
        return true;
    }
    return na.startsWith(`${nb}/`) || nb.startsWith(`${na}/`);
}

/** @deprecated Use {@link ServerExtensionRootsOverlap}. */
export function serverExtensionRootsOverlap(a: string, b: string): boolean {
    return ServerExtensionRootsOverlap(a, b);
}

// case-violation-ok-legacy-back-compat: Legacy exported type contract (>14d) — renaming breaks consumers
export interface PrepareServerExtensionOptions extends NormalizeServerExtensionOptions {
    onOverlap?: (message: string) => void;
    /**
     * Additional reserved roots from the running server (WIDGET_MOUNT_PATH, `/media`, …), relative to
     * MJAPI's base path like every RootPath. Compared case-insensitively and bidirectionally (an extension at
     * `/telephony` collides with a core mount at `/telephony/twilio`).
     */
    extraReservedRoots?: readonly string[];
    /**
     * MJAPI's base path (`MJAPI_BASE_PATH`, e.g. `/api`). Every RootPath is relative to it: the returned
     * configs carry the composed mount path (`/api` + `/telephony/twilio`). Omitted or `/` leaves RootPaths
     * unchanged.
     */
    apiRootPath?: string; // case-violation-ok-legacy-back-compat: matches this options type's existing camelCase members
}

/** Prefixes a validated, normalized RootPath with MJAPI's base path (`''` / `/` leaves it unchanged). */
export function ComposeServerExtensionMountPath(apiRootPath: string | undefined, rootPath: string): string {
    const prefix = TrimTrailingSlashes((apiRootPath ?? '').trim());
    if (prefix && !prefix.startsWith('/')) {
        throw new Error(`MJAPI base path must start with '/', got '${prefix}'`);
    }
    return `${prefix}${rootPath}`;
}

/**
 * Post-merge filter used by `serve()`: drop invalid roots (fail closed) and warn when
 * two *enabled* extensions claim overlapping paths. Disabled entries are kept so the
 * loader can skip them by DriverClass (host `Enabled: false` stays visible).
 */
export function PrepareServerExtensionConfigs(
    configs: readonly ServerExtensionConfig[] | null | undefined,
    options?: PrepareServerExtensionOptions
): ServerExtensionConfig[] {
    const kept: ServerExtensionConfig[] = [];
    for (const entry of configs ?? []) {
        const rootError = ValidateServerExtensionRootPath(entry.RootPath ?? '', options?.extraReservedRoots);
        if (rootError) {
            invalid(options, `Dropping server extension '${entry.DriverClass}': ${rootError}`);
            continue;
        }
        // Validated relative to the base path (as are the reserved roots), then composed: every RootPath
        // shares one prefix, so relative overlap and composed overlap are the same test.
        const mountPath = ComposeServerExtensionMountPath(options?.apiRootPath, normalizeRoot(entry.RootPath));
        kept.push(cloneConfig({ ...entry, RootPath: mountPath }));
    }

    const enabled = kept.filter((c) => c.Enabled);
    for (let i = 0; i < enabled.length; i++) {
        for (let j = i + 1; j < enabled.length; j++) {
            if (ServerExtensionRootsOverlap(enabled[i].RootPath, enabled[j].RootPath)) {
                options?.onOverlap?.(
                    `Enabled server extensions '${enabled[i].DriverClass}' (${enabled[i].RootPath}) and '${enabled[j].DriverClass}' (${enabled[j].RootPath}) have overlapping RootPaths`
                );
            }
        }
    }
    return kept;
}

/** @deprecated Use {@link PrepareServerExtensionConfigs}. */
export function prepareServerExtensionConfigs(
    configs: readonly ServerExtensionConfig[] | null | undefined,
    options?: PrepareServerExtensionOptions
): ServerExtensionConfig[] {
    return PrepareServerExtensionConfigs(configs, options);
}

/**
 * One-line inventory of a server-extension mount. All extension routes are installed
 * BEFORE MJServer's auth middleware — the operator must be able to see that at boot.
 */
export function DescribeServerExtensionMount(config: ServerExtensionConfig): string {
    const state = config.Enabled ? 'enabled' : 'disabled';
    const phase = (config.Phase ?? 'pre-auth').toUpperCase();
    const cors = config.OwnsCORS === true ? ', owns CORS' : '';
    return `${config.DriverClass} at ${config.RootPath} (${state}, ${phase}${cors}; host mj.config.cjs serverExtensions[] can set Enabled: false to suppress)`;
}

/** @deprecated Use {@link DescribeServerExtensionMount}. */
export function describeServerExtensionMount(config: ServerExtensionConfig): string {
    return DescribeServerExtensionMount(config);
}
