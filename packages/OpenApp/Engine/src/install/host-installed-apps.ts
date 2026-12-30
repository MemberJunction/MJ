/**
 * Database-free discovery of Open Apps already installed in a host repository.
 *
 * Inspects the host's own files — `mj.config.cjs` (`dynamicPackages.server`,
 * `dynamicPackages.client`, and `publicPages`) for installed app names and their
 * package names, plus workspace `package.json` files (with `pnpm-workspace.yaml`
 * catalog and `node_modules` fallbacks) for installed package versions.
 */
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import semver from 'semver';
import type { WorkspaceTarget } from './package-manager.js';
import { ResolveClientPackagePath, ResolveServerPackagePath } from './workspace-paths.js';

const CONFIG_FILE_NAME = 'mj.config.cjs';

/** An Open App discovered from the host's config and package manifests. */
export interface HostInstalledApp {
    /** App name recorded in mj.config.cjs. */
    Name: string;
    /** Installed semver version resolved from host package pins, or empty string when unknown. */
    Version: string;
    /** Active if at least one config entry for the app is enabled; otherwise Disabled. */
    Status: 'Active' | 'Disabled';
    /** npm package names associated with this app in mj.config.cjs. */
    PackageNames: string[];
}

/** Layout options for discovering installed apps from a host repository. */
export interface HostInstalledAppDiscoveryOptions {
    /** Absolute path to the host monorepo root. */
    RepoRoot: string;
    /** Path to server workspace relative to RepoRoot. */
    ServerPackagePath?: string;
    /** Path to client workspace relative to RepoRoot. */
    ClientPackagePath?: string;
    /** Additional workspace targets configured on the host. */
    AdditionalTargets?: WorkspaceTarget[];
}

interface ConfigAppAccumulator {
    PackageNames: Set<string>;
    HasEnabledEntry: boolean;
}

interface PnpmWorkspaceInfo {
    PackageGlobs: string[];
    DefaultCatalog: Map<string, string>;
    NamedCatalogs: Map<string, Map<string, string>>;
}

/**
 * Discovers Open Apps already configured in the host repository without opening a database.
 *
 * Reads `dynamicPackages.server`, `dynamicPackages.client`, and `publicPages` from every
 * non-delegating `mj.config.cjs` in the host, then resolves each app's installed version from
 * the target workspaces that the app installer writes to (server, client, and `AdditionalTargets`),
 * falling back to other workspace manifests and the root `package.json` only when no target
 * workspace has a pin (with `pnpm-workspace.yaml` catalogs and `node_modules` fallbacks for
 * protocol specs such as `catalog:` and `workspace:*`).
 */
export function DiscoverHostInstalledApps(options: HostInstalledAppDiscoveryOptions): HostInstalledApp[] {
    const apps = CollectAppsFromConfigs(options.RepoRoot, options.ServerPackagePath);
    if (apps.size === 0) {
        return [];
    }

    const pnpmInfo = ReadPnpmWorkspaceInfo(options.RepoRoot);
    const targetWorkspaceDirs = CollectTargetWorkspaceDirs(options);
    const targetDirSet = new Set(targetWorkspaceDirs);
    const allWorkspaceDirs = CollectWorkspaceDirs(options, targetWorkspaceDirs, pnpmInfo.PackageGlobs);
    const fallbackWorkspaceDirs = allWorkspaceDirs.filter((dir) => !targetDirSet.has(dir));

    const targetPinSpecsByPackage = CollectPackagePinSpecs(targetWorkspaceDirs, false);
    const fallbackPinSpecsByPackage = CollectPackagePinSpecs(fallbackWorkspaceDirs, true, options.RepoRoot);
    const localWorkspaceVersions = CollectLocalWorkspacePackageVersions(allWorkspaceDirs);

    const results: HostInstalledApp[] = [];
    for (const [appName, info] of apps) {
        const packageNames = [...info.PackageNames];
        const version =
            ResolveAppVersion(
                packageNames,
                targetPinSpecsByPackage,
                options.RepoRoot,
                allWorkspaceDirs,
                pnpmInfo,
                localWorkspaceVersions,
            ) ??
            ResolveAppVersion(
                packageNames,
                fallbackPinSpecsByPackage,
                options.RepoRoot,
                allWorkspaceDirs,
                pnpmInfo,
                localWorkspaceVersions,
            );
        results.push({
            Name: appName,
            Version: version ?? '',
            Status: info.HasEnabledEntry ? 'Active' : 'Disabled',
            PackageNames: packageNames,
        });
    }
    return results;
}

/** Resolves all `mj.config.cjs` paths a host may load (server workspace + repo root). */
function ResolveConfigPaths(repoRoot: string, serverPackagePath?: string): string[] {
    const paths: string[] = [];
    const effectiveServerPath = ResolveServerPackagePath(repoRoot, serverPackagePath);
    const serverConfig = resolve(repoRoot, effectiveServerPath, CONFIG_FILE_NAME);
    if (existsSync(serverConfig)) {
        paths.push(serverConfig);
    }
    const rootConfig = resolve(repoRoot, CONFIG_FILE_NAME);
    if (existsSync(rootConfig) && !paths.includes(rootConfig)) {
        paths.push(rootConfig);
    }
    return paths;
}

/** True when a config merely re-exports another config (`module.exports = require(...)`). */
function IsDelegatingConfig(content: string): boolean {
    return /module\.exports\s*=\s*require\s*\(/.test(BlankComments(content));
}

/** Collects app names, their package names, and enabled state from host `mj.config.cjs` files. */
function CollectAppsFromConfigs(repoRoot: string, serverPackagePath?: string): Map<string, ConfigAppAccumulator> {
    const apps = new Map<string, ConfigAppAccumulator>();
    for (const configPath of ResolveConfigPaths(repoRoot, serverPackagePath)) {
        let content: string;
        try {
            content = readFileSync(configPath, 'utf-8');
        } catch {
            continue;
        }
        if (IsDelegatingConfig(content)) {
            continue;
        }
        const blanked = BlankComments(content);
        const regions = [
            LocateDynamicArray(content, blanked, 'server'),
            LocateDynamicArray(content, blanked, 'client'),
            LocatePublicPagesArray(content, blanked),
        ];
        for (const region of regions) {
            if (!region) continue;
            const body = blanked.slice(region.OpenBracketPos, region.ClosePos);
            for (const block of body.match(/\{[^{}]*\}/g) ?? []) {
                const appName = ReadEntryValue(block, 'AppName');
                const packageName = ReadEntryValue(block, 'PackageName');
                if (!appName) continue;
                let entry = apps.get(appName);
                if (!entry) {
                    entry = { PackageNames: new Set<string>(), HasEnabledEntry: false };
                    apps.set(appName, entry);
                }
                if (packageName) {
                    entry.PackageNames.add(packageName);
                }
                const enabledMatch = block.match(/(?:['"]Enabled['"]|\bEnabled)\s*:\s*(true|false)/);
                if (!enabledMatch || enabledMatch[1] === 'true') {
                    entry.HasEnabledEntry = true;
                }
            }
        }
    }
    return apps;
}

/** Reads a quoted string value for `key` inside a single config entry block. */
function ReadEntryValue(block: string, key: string): string | undefined {
    return block.match(new RegExp(`(?:['"]${key}['"]|\\b${key})\\s*:\\s*['"]([^'"]*)['"]`))?.[1];
}

/** Locates `dynamicPackages.<arrayName>: [...]` outside comments. */
function LocateDynamicArray(
    content: string,
    blanked: string,
    arrayName: 'server' | 'client',
): { OpenBracketPos: number; ClosePos: number } | null {
    const dynMatch = blanked.match(/dynamicPackages\s*:\s*\{/);
    if (!dynMatch || dynMatch.index === undefined) return null;
    const sectionOpen = dynMatch.index + dynMatch[0].length - 1;
    const sectionClose = FindMatchingBracket(content, sectionOpen);
    if (sectionClose === -1) return null;
    const sectionBody = blanked.slice(sectionOpen, sectionClose);
    const arrayRel = sectionBody.match(new RegExp(`\\b${arrayName}\\s*:\\s*\\[`));
    if (!arrayRel || arrayRel.index === undefined) return null;
    const openBracketPos = sectionOpen + arrayRel.index + arrayRel[0].length - 1;
    const closePos = FindMatchingBracket(content, openBracketPos);
    return closePos === -1 ? null : { OpenBracketPos: openBracketPos, ClosePos: closePos };
}

/** Locates top-level `publicPages: [...]` outside comments. */
function LocatePublicPagesArray(
    content: string,
    blanked: string,
): { OpenBracketPos: number; ClosePos: number } | null {
    const match = blanked.match(/\bpublicPages\s*:\s*\[/);
    if (!match || match.index === undefined) return null;
    const openBracketPos = match.index + match[0].length - 1;
    const closePos = FindMatchingBracket(content, openBracketPos);
    return closePos === -1 ? null : { OpenBracketPos: openBracketPos, ClosePos: closePos };
}

/** Finds the matching closing `]` or `}` while skipping string literals and comments. */
function FindMatchingBracket(content: string, openPos: number): number {
    const openChar = content[openPos];
    const closeChar = openChar === '[' ? ']' : '}';
    let depth = 1;
    let pos = openPos + 1;
    let inString: string | null = null;
    let inLineComment = false;
    let inBlockComment = false;

    while (pos < content.length && depth > 0) {
        const ch = content[pos];
        if (inLineComment) {
            if (ch === '\n') inLineComment = false;
            pos++;
            continue;
        }
        if (inBlockComment) {
            if (ch === '*' && content[pos + 1] === '/') {
                inBlockComment = false;
                pos += 2;
                continue;
            }
            pos++;
            continue;
        }
        if (inString) {
            if (ch === '\\') {
                pos += 2;
                continue;
            }
            if (ch === inString) inString = null;
            pos++;
            continue;
        }
        if (ch === '/' && content[pos + 1] === '/') {
            inLineComment = true;
            pos += 2;
            continue;
        }
        if (ch === '/' && content[pos + 1] === '*') {
            inBlockComment = true;
            pos += 2;
            continue;
        }
        if (ch === '"' || ch === "'" || ch === '`') {
            inString = ch;
            pos++;
            continue;
        }
        if (ch === openChar) depth++;
        else if (ch === closeChar) depth--;
        pos++;
    }

    return depth === 0 ? pos - 1 : -1;
}

/** Replaces every comment character (preserving newlines and string offsets) with `#`. */
function BlankComments(content: string): string {
    const out = content.split('');
    const mask = (i: number): void => {
        if (i < out.length && out[i] !== '\n' && out[i] !== '\r') out[i] = '#';
    };
    let pos = 0;
    let inString: string | null = null;
    let inLineComment = false;
    let inBlockComment = false;

    while (pos < content.length) {
        const ch = content[pos];
        if (inLineComment) {
            if (ch === '\n') inLineComment = false;
            else mask(pos);
            pos++;
            continue;
        }
        if (inBlockComment) {
            if (ch === '*' && content[pos + 1] === '/') {
                mask(pos);
                mask(pos + 1);
                inBlockComment = false;
                pos += 2;
                continue;
            }
            mask(pos);
            pos++;
            continue;
        }
        if (inString) {
            if (ch === '\\') {
                pos += 2;
                continue;
            }
            if (ch === inString) inString = null;
            pos++;
            continue;
        }
        if (ch === '/' && content[pos + 1] === '/') {
            mask(pos);
            mask(pos + 1);
            inLineComment = true;
            pos += 2;
            continue;
        }
        if (ch === '/' && content[pos + 1] === '*') {
            mask(pos);
            mask(pos + 1);
            inBlockComment = true;
            pos += 2;
            continue;
        }
        if (ch === '"' || ch === "'" || ch === '`') {
            inString = ch;
        }
        pos++;
    }
    return out.join('');
}

/** Reads `packages:`, `catalog:`, and `catalogs:` sections from `pnpm-workspace.yaml` when present. */
function ReadPnpmWorkspaceInfo(repoRoot: string): PnpmWorkspaceInfo {
    const info: PnpmWorkspaceInfo = {
        PackageGlobs: [],
        DefaultCatalog: new Map<string, string>(),
        NamedCatalogs: new Map<string, Map<string, string>>(),
    };
    const wsPath = resolve(repoRoot, 'pnpm-workspace.yaml');
    if (!existsSync(wsPath)) {
        return info;
    }
    let content: string;
    try {
        content = readFileSync(wsPath, 'utf-8');
    } catch {
        return info;
    }

    let section: 'none' | 'packages' | 'catalog' | 'catalogs' = 'none';
    let currentCatalogName: string | undefined;
    let currentCatalogIndent = -1;

    for (const rawLine of content.split(/\r?\n/)) {
        const trimmed = rawLine.trim();
        if (!trimmed || trimmed.startsWith('#')) continue;

        const indent = rawLine.length - rawLine.trimStart().length;
        if (indent === 0) {
            currentCatalogName = undefined;
            currentCatalogIndent = -1;
            if (/^packages\s*:/.test(trimmed)) section = 'packages';
            else if (/^catalog\s*:/.test(trimmed)) section = 'catalog';
            else if (/^catalogs\s*:/.test(trimmed)) section = 'catalogs';
            else section = 'none';
            continue;
        }

        if (section === 'packages') {
            const itemMatch = trimmed.match(/^-\s*(['"]?)([^'"#]+?)\1\s*(?:#.*)?$/);
            if (itemMatch && !itemMatch[2].startsWith('!')) {
                info.PackageGlobs.push(itemMatch[2].trim());
            }
            continue;
        }

        if (section === 'catalog') {
            const kv = ParseYamlKeyValue(trimmed);
            if (kv) {
                info.DefaultCatalog.set(kv.Key, kv.Value);
            }
            continue;
        }

        if (section === 'catalogs') {
            if (currentCatalogIndent === -1 || indent <= currentCatalogIndent) {
                const nameMatch = trimmed.match(/^(['"]?)([^'":\s]+)\1\s*:\s*(?:#.*)?$/);
                if (nameMatch) {
                    currentCatalogName = nameMatch[2];
                    currentCatalogIndent = indent;
                    if (!info.NamedCatalogs.has(currentCatalogName)) {
                        info.NamedCatalogs.set(currentCatalogName, new Map<string, string>());
                    }
                    continue;
                }
            }
            if (currentCatalogName) {
                const kv = ParseYamlKeyValue(trimmed);
                if (kv) {
                    info.NamedCatalogs.get(currentCatalogName)!.set(kv.Key, kv.Value);
                }
            }
        }
    }

    return info;
}

/** Parses a simple YAML `key: value` line, stripping surrounding quotes and trailing comments. */
function ParseYamlKeyValue(trimmedLine: string): { Key: string; Value: string } | undefined {
    const match = trimmedLine.match(/^(['"]?)([^'":]+?)\1\s*:\s*(.+)$/);
    if (!match) return undefined;
    const key = match[2].trim();
    const rawVal = match[3].trim();
    const quotedVal = rawVal.match(/^(['"])(.*?)\1(?:\s*#.*)?$/);
    const value = quotedVal ? quotedVal[2].trim() : rawVal.replace(/\s+#.*$/, '').trim();
    if (!key || !value) return undefined;
    return { Key: key, Value: value };
}

/** Collects the workspaces that Open App installs/upgrades write to (server, client, and AdditionalTargets). */
function CollectTargetWorkspaceDirs(options: HostInstalledAppDiscoveryOptions): string[] {
    const dirs = new Set<string>();
    const addDir = (dir: string): void => {
        if (existsSync(join(dir, 'package.json'))) {
            dirs.add(dir);
        }
    };

    const serverPath = ResolveServerPackagePath(options.RepoRoot, options.ServerPackagePath);
    const clientPath = ResolveClientPackagePath(options.RepoRoot, options.ClientPackagePath);
    addDir(resolve(options.RepoRoot, serverPath));
    addDir(resolve(options.RepoRoot, clientPath));
    for (const target of options.AdditionalTargets ?? []) {
        addDir(resolve(options.RepoRoot, target.Path));
    }

    return [...dirs];
}

/** Collects all workspace directories (target workspaces + globs from `package.json` and `pnpm-workspace.yaml`). */
function CollectWorkspaceDirs(
    options: HostInstalledAppDiscoveryOptions,
    targetWorkspaceDirs: string[],
    pnpmGlobs: string[],
): string[] {
    const dirs = new Set<string>(targetWorkspaceDirs);
    const addDir = (dir: string): void => {
        if (existsSync(join(dir, 'package.json'))) {
            dirs.add(dir);
        }
    };

    const globs = new Set<string>(pnpmGlobs);
    const rootPkgPath = resolve(options.RepoRoot, 'package.json');
    if (existsSync(rootPkgPath)) {
        try {
            const rootPkg = JSON.parse(readFileSync(rootPkgPath, 'utf-8')) as {
                workspaces?: string[] | { packages?: string[] };
            };
            const wsList = Array.isArray(rootPkg.workspaces)
                ? rootPkg.workspaces
                : rootPkg.workspaces?.packages ?? [];
            for (const glob of wsList) {
                if (typeof glob === 'string' && !glob.startsWith('!')) {
                    globs.add(glob);
                }
            }
        } catch {
            // ignore unreadable root package.json
        }
    }

    for (const glob of globs) {
        ExpandSimpleWorkspaceGlob(options.RepoRoot, glob, addDir);
    }

    return [...dirs];
}

/** Expands single- or multi-segment workspace globs (e.g. `packages/*`). */
function ExpandSimpleWorkspaceGlob(repoRoot: string, glob: string, onDir: (dir: string) => void): void {
    const normalized = glob.replace(/\/+$/, '');
    if (!normalized) return;
    if (!normalized.includes('*')) {
        onDir(resolve(repoRoot, normalized));
        return;
    }

    const segments = normalized.split('/');
    const walk = (currentDir: string, index: number): void => {
        if (index >= segments.length) {
            onDir(currentDir);
            return;
        }
        const seg = segments[index];
        if (seg === '**') {
            walk(currentDir, index + 1);
            for (const child of ReadSubdirectories(currentDir)) {
                walk(child, index);
            }
            return;
        }
        if (seg.includes('*')) {
            const regex = new RegExp(`^${seg.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*')}$`);
            for (const child of ReadSubdirectories(currentDir)) {
                const name = child.slice(currentDir.length + 1);
                if (regex.test(name)) {
                    walk(child, index + 1);
                }
            }
            return;
        }
        const next = join(currentDir, seg);
        if (existsSync(next)) {
            walk(next, index + 1);
        }
    };
    walk(resolve(repoRoot), 0);
}

function ReadSubdirectories(dir: string): string[] {
    try {
        return readdirSync(dir, { withFileTypes: true })
            .filter((entry) => entry.isDirectory() && entry.name !== 'node_modules' && entry.name !== 'dist' && !entry.name.startsWith('.'))
            .map((entry) => join(dir, entry.name));
    } catch {
        return [];
    }
}

/** Collects dependency version specs per npm package name across the given workspace `package.json` files. */
function CollectPackagePinSpecs(
    workspaceDirs: string[],
    includeRootPackageJson: boolean,
    repoRoot?: string,
): Map<string, string[]> {
    const specs = new Map<string, string[]>();
    const addSpec = (pkgName: string, spec: string): void => {
        let list = specs.get(pkgName);
        if (!list) {
            list = [];
            specs.set(pkgName, list);
        }
        if (!list.includes(spec)) {
            list.push(spec);
        }
    };

    const pkgJsonPaths = [...workspaceDirs.map((dir) => join(dir, 'package.json'))];
    if (includeRootPackageJson && repoRoot) {
        const rootPkg = resolve(repoRoot, 'package.json');
        if (existsSync(rootPkg) && !pkgJsonPaths.includes(rootPkg)) {
            pkgJsonPaths.push(rootPkg);
        }
    }

    for (const pkgPath of pkgJsonPaths) {
        try {
            const parsed = JSON.parse(readFileSync(pkgPath, 'utf-8')) as {
                dependencies?: Record<string, string>;
                devDependencies?: Record<string, string>;
            };
            for (const section of [parsed.dependencies, parsed.devDependencies]) {
                if (!section) continue;
                for (const [name, versionSpec] of Object.entries(section)) {
                    if (typeof versionSpec === 'string') {
                        addSpec(name, versionSpec);
                    }
                }
            }
        } catch {
            // skip unreadable or malformed package.json
        }
    }

    return specs;
}

/** Maps local workspace member package names to their declared `version` field. */
function CollectLocalWorkspacePackageVersions(workspaceDirs: string[]): Map<string, string> {
    const versions = new Map<string, string>();
    for (const dir of workspaceDirs) {
        try {
            const parsed = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf-8')) as {
                name?: unknown;
                version?: unknown;
            };
            if (typeof parsed.name === 'string' && typeof parsed.version === 'string') {
                const valid = semver.valid(parsed.version);
                if (valid) {
                    versions.set(parsed.name, valid);
                }
            }
        } catch {
            // ignore
        }
    }
    return versions;
}

/** Resolves an app's installed semver version from its declared package pins. */
function ResolveAppVersion(
    packageNames: string[],
    pinSpecsByPackage: Map<string, string[]>,
    repoRoot: string,
    workspaceDirs: string[],
    pnpmInfo: PnpmWorkspaceInfo,
    localWorkspaceVersions: Map<string, string>,
): string | undefined {
    const resolvedVersions: string[] = [];

    for (const pkgName of packageNames) {
        const specs = pinSpecsByPackage.get(pkgName) ?? [];
        for (const spec of specs) {
            const version = ResolveVersionSpec(spec, pkgName, repoRoot, workspaceDirs, pnpmInfo, localWorkspaceVersions);
            if (version) {
                resolvedVersions.push(version);
            }
        }
    }

    if (resolvedVersions.length === 0) {
        return undefined;
    }

    // Use the lowest resolved version when multiple pins exist so compatibility checks never
    // overstate the installed version.
    resolvedVersions.sort((a, b) => semver.compare(a, b));
    return resolvedVersions[0];
}

/** Resolves a single `package.json` dependency spec to a concrete semver version, or undefined. */
function ResolveVersionSpec(
    rawSpec: string,
    pkgName: string,
    repoRoot: string,
    workspaceDirs: string[],
    pnpmInfo: PnpmWorkspaceInfo,
    localWorkspaceVersions: Map<string, string>,
): string | undefined {
    const spec = rawSpec.trim();
    if (!spec) return undefined;

    if (spec.startsWith('catalog:')) {
        const catalogName = spec.slice('catalog:'.length).trim();
        const catalog = catalogName ? pnpmInfo.NamedCatalogs.get(catalogName) : pnpmInfo.DefaultCatalog;
        const catalogSpec = catalog?.get(pkgName);
        if (catalogSpec && !catalogSpec.startsWith('catalog:')) {
            return ResolveVersionSpec(catalogSpec, pkgName, repoRoot, workspaceDirs, pnpmInfo, localWorkspaceVersions);
        }
        return ReadNodeModulesPackageVersion(pkgName, repoRoot, workspaceDirs);
    }

    if (spec.startsWith('workspace:')) {
        const suffix = spec.slice('workspace:'.length).trim();
        const parsedSuffix = ParseDirectSemverOrRange(suffix);
        if (parsedSuffix) {
            return parsedSuffix;
        }
        return localWorkspaceVersions.get(pkgName) ?? ReadNodeModulesPackageVersion(pkgName, repoRoot, workspaceDirs);
    }

    const direct = ParseDirectSemverOrRange(spec);
    if (direct) {
        return direct;
    }

    return ReadNodeModulesPackageVersion(pkgName, repoRoot, workspaceDirs);
}

/** Parses an exact semver pin (`1.0.0`) or concrete semver range (`^1.0.0`, `~1.2.3`) to its base version. */
function ParseDirectSemverOrRange(spec: string): string | undefined {
    const exact = semver.valid(spec);
    if (exact) {
        return exact;
    }
    // Reject unconstrained wildcards like '*' or 'latest' (minVersion('*') would return '0.0.0').
    if (!/\d/.test(spec) || !semver.validRange(spec)) {
        return undefined;
    }
    return semver.minVersion(spec)?.version;
}

/** Reads `version` from `node_modules/<pkgName>/package.json` in the workspace targets or repo root. */
function ReadNodeModulesPackageVersion(pkgName: string, repoRoot: string, workspaceDirs: string[]): string | undefined {
    const roots = [...workspaceDirs, resolve(repoRoot)];
    for (const root of roots) {
        const pkgJsonPath = join(root, 'node_modules', ...pkgName.split('/'), 'package.json');
        if (!existsSync(pkgJsonPath)) continue;
        try {
            const parsed = JSON.parse(readFileSync(pkgJsonPath, 'utf-8')) as { version?: unknown };
            if (typeof parsed.version === 'string') {
                const valid = semver.valid(parsed.version);
                if (valid) return valid;
            }
        } catch {
            // continue searching
        }
    }
    return undefined;
}
