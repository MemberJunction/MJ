/**
 * Manages the Open App client bootstrap block inside MJExplorer's
 * `class-registrations-manifest.ts` and the sibling `public-pages.generated.ts` file.
 *
 * Shared between `mj codegen manifest --open-app-client-bootstrap` and `mj app enable`
 * (which refreshes the managed block from the freshly updated `mj.config.cjs` so
 * re-enabling a disabled app restores its client imports without needing a full
 * manifest rebuild, #5517).
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import { cosmiconfigSync } from 'cosmiconfig';
import type { z } from 'zod';
import type { PublicPageEntrySchema } from '../config.js';

/** A client dynamic-package entry as read from mj.config `dynamicPackages.client`. */
export interface OpenAppClientEntry {
    PackageName: string;
    Enabled?: boolean;
}

/** A public page or error page entry as read from mj.config `publicPages`. */
export type OpenAppPublicPageEntry = z.input<typeof PublicPageEntrySchema>;

/** A page entry: it has a slug and is served at `/p/<Slug>`. */
export type OpenAppPublicPage = OpenAppPublicPageEntry & { Slug: string; Role?: undefined };

/** File name of the host's public pages list, written beside the class manifest. */
const PUBLIC_PAGES_FILE_NAME = 'public-pages.generated.ts';

/** Relative path of Explorer's generated class-registrations manifest within its workspace. */
const EXPLORER_MANIFEST_REL_PATH = join('src', 'app', 'generated', 'class-registrations-manifest.ts');

/** Candidate client (MJExplorer) workspace directories when `openApps.clientPackagePath` is unset. */
const CLIENT_WORKSPACE_CANDIDATES = ['packages/MJExplorer', 'apps/MJExplorer'] as const;

const OPEN_APP_BOOTSTRAP_BEGIN = '// ===== BEGIN Open App client bootstrap (managed by `mj app` / `mj codegen manifest`) =====';
const OPEN_APP_BOOTSTRAP_END = '// ===== END Open App client bootstrap =====';

/** Outcome of {@link RefreshOpenAppClientBootstrap}. */
export interface ClientBootstrapRefreshResult {
    ManifestUpdated: boolean;
    PublicPagesUpdated: boolean;
    ManifestPath?: string;
    ClientPackageCount: number;
    Warning?: string;
}

interface RawDynamicConfig {
    dynamicPackages?: {
        client?: unknown;
    };
    publicPages?: unknown;
}

/** True for a page entry, false for an error page entry. */
export function IsPublicPage(entry: OpenAppPublicPageEntry): entry is OpenAppPublicPage {
    return entry.Role !== 'error' && !!entry.Slug;
}

function escapeRegex(s: string): string {
    return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * Pure transform: given the current manifest file content and the set of Open App
 * client packages, returns the content with the managed bootstrap block refreshed.
 *
 * - Strips any prior managed block first, so the result is idempotent (re-running with
 *   the same entries is a no-op; changed entries fully replace the block).
 * - Enabled entries become a REFERENCED namespace import (`import * as _n from '<pkg>'`)
 *   collected into an exported `unknown[]` that is anchored by an observable side effect
 *   (a `globalThis` assignment). Disabled entries become a comment so a re-enable
 *   restores the import without losing the record.
 * - Zero entries => the block is removed entirely (no stale imports left behind).
 *
 * Why namespace imports and not a bare `import '<pkg>';`: a bare side-effect import
 * is legally dropped by production bundlers (esbuild/Angular) when the imported
 * package declares `"sideEffects": false` in its package.json — which some open-app
 * `-ng` packages do (e.g. `@mj-biz-apps/committees-ng`). When that happens the
 * package's module-scope `@RegisterClass(...)` calls never run, so its view/resource
 * components (e.g. `MemberHomeComponent`) are absent from the build. A namespace
 * import that is actually referenced forces the bundler to evaluate the module.
 * The `globalThis` assignment guarantees the reference (and thus the whole block)
 * survives even aggressive dead-code elimination, independent of how the host app
 * consumes the manifest.
 *
 * On the choice of anchor: this is NOT the same mechanism `CLASS_REGISTRATIONS` uses.
 * That array is anchored by being spread into `combinedClasses` in the host's
 * `app.module.ts` — a real consumer reference, no `globalThis` involved. The
 * `globalThis` assignment here is a deliberate variant whose tradeoff is that it
 * anchors the block without requiring an `app.module.ts` edit per installed app,
 * at the cost of a module-scope global write. Stated as a tradeoff, not a precedent.
 *
 * Note this is defense-in-depth, not the durable fix. A package that self-registers
 * classes at module scope and still declares `"sideEffects": false` is making a false
 * declaration; MJ's own such packages set `"sideEffects": true` (e.g.
 * `@memberjunction/ng-core-entity-forms`), and the Open App scaffold should do the
 * same for generated `-ng` packages. This block exists because third-party apps we
 * do not control will get it wrong anyway.
 *
 * Exported for unit testing of the idempotency / disabled / cleared cases.
 */
export function ApplyOpenAppClientBootstrapBlock(content: string, clientEntries: OpenAppClientEntry[]): string {
    const blockPattern = new RegExp(
        `\\n*${escapeRegex(OPEN_APP_BOOTSTRAP_BEGIN)}[\\s\\S]*?${escapeRegex(OPEN_APP_BOOTSTRAP_END)}\\n*`,
        'g'
    );
    let result = content.replace(blockPattern, '\n').replace(/\n+$/, '\n');

    if (clientEntries.length > 0) {
        const lines: string[] = [];
        const refs: string[] = [];
        for (const e of clientEntries) {
            if (e.Enabled === false) {
                lines.push(`// '${e.PackageName}' disabled by \`mj app disable\``);
                continue;
            }
            // The alias index is `refs.length` — the position the alias is about to occupy
            // in OPEN_APP_CLIENT_MODULES — so the declared name and the array contents share
            // a single counter by construction. Numbering off the ENTRY index instead would
            // leave the two able to drift: any future change that skipped a ref push (or
            // pushed one for a commented-out entry) would emit an array element naming a
            // variable that was never declared, which is a build break in the host app.
            const alias = `__openAppClient${refs.length}`;
            lines.push(`import * as ${alias} from '${e.PackageName}';`);
            refs.push(alias);
        }
        // Anchor: the exported array references every namespace, and the globalThis
        // assignment is an observable side effect the bundler must preserve — which
        // keeps the array, the namespace imports, and their @RegisterClass side effects.
        //
        // `unknown[]` rather than `any[]`: the elements are module namespace objects that
        // exist only to be referenced. Nothing reads them, so there is no member access to
        // type — `unknown` states that precisely and needs no eslint escape hatch.
        lines.push('');
        lines.push(`export const OPEN_APP_CLIENT_MODULES: unknown[] = [${refs.join(', ')}];`);
        // Bracket access, not dot: `globalThis` is cast to `Record<string, unknown>`, so this
        // property comes from an index signature. Consumers compile this generated file under
        // their own tsconfig, and MJExplorer sets `noPropertyAccessFromIndexSignature: true`,
        // which rejects dot access here (TS4111) and fails its build with zero JS emitted.
        lines.push("(globalThis as Record<string, unknown>)['__mjOpenAppClientModules'] = OPEN_APP_CLIENT_MODULES;");
        result = `${result.replace(/\n+$/, '')}\n\n${OPEN_APP_BOOTSTRAP_BEGIN}\n${lines.join('\n')}\n${OPEN_APP_BOOTSTRAP_END}\n`;
    }
    return result;
}

/** Quotes a value as a single-quoted TypeScript string literal. */
function quoteTs(value: string): string {
    const escaped = value
        .replace(/\\/g, '\\\\')
        .replace(/'/g, "\\'")
        .replace(/\r/g, '\\r')
        .replace(/\n/g, '\\n');
    return `'${escaped}'`;
}

/** Property access for a named export: `m.Name`, or `m['...']` when it is not an identifier. */
function exportAccess(exportName: string): string {
    return /^[A-Za-z_$][A-Za-z0-9_$]*$/.test(exportName) ? `m.${exportName}` : `m[${quoteTs(exportName)}]`;
}

/** One array line for a page or an error page: a lazy-loaded element, or a comment when disabled. */
function publicPageLine(entry: OpenAppPublicPageEntry): string {
    const isPage = IsPublicPage(entry);
    if (entry.Enabled === false) {
        const name = isPage ? quoteTs(entry.Slug) : `error page ${quoteTs(entry.Scope ?? '')}`;
        return `    // ${name} from ${quoteTs(entry.AppName)} disabled by \`mj app disable\``;
    }
    const identity = isPage
        ? `Slug: ${quoteTs(entry.Slug)}, AppName: ${quoteTs(entry.AppName)}, ${entry.SubPaths ? 'SubPaths: true, ' : ''}`
        : `Role: 'error', Scope: ${quoteTs(entry.Scope ?? '')}, AppName: ${quoteTs(entry.AppName)}, `;
    return `    { ${identity}Load: () => import(${quoteTs(entry.PackageName)}).then((m) => ${exportAccess(entry.ExportName)}) },`;
}

/**
 * Builds the TypeScript source of the host's public pages file from mj.config `publicPages`.
 * Each enabled page or error page becomes a `PUBLIC_PAGES` element that lazy-loads its component;
 * each disabled one becomes a comment line. The file imports nothing, so it compiles in any host.
 */
export function BuildPublicPagesFile(entries: OpenAppPublicPageEntry[]): string {
    const header = [
        '/**',
        ' * Public pages from installed Open Apps.',
        ' * Written by `mj codegen manifest --open-app-client-bootstrap`. Do not edit.',
        ' */',
    ];
    if (entries.length === 0) {
        return [...header, 'export const PUBLIC_PAGES = [] as const;', ''].join('\n');
    }
    return [
        ...header,
        'export const PUBLIC_PAGES = [',
        ...entries.map(publicPageLine),
        '] as const;',
        '',
    ].join('\n');
}

/** The path of the host's public pages file: beside the class manifest at `manifestPath`. */
export function PublicPagesFilePath(manifestPath: string): string {
    return join(dirname(manifestPath), PUBLIC_PAGES_FILE_NAME);
}

/** Reads a text file, or returns null when there is no file at `filePath`. */
export function ReadFileIfExists(filePath: string): string | null {
    try {
        return readFileSync(filePath, 'utf-8');
    } catch (error) {
        if (error instanceof Error && 'code' in error && error.code === 'ENOENT') {
            return null;
        }
        throw error;
    }
}

/**
 * Writes the public pages file at `filePath`, creating its folder when missing.
 * Leaves the file untouched when its content is already current.
 *
 * @returns true when the file was written
 */
export function WritePublicPagesFile(filePath: string, entries: OpenAppPublicPageEntry[]): boolean {
    const content = BuildPublicPagesFile(entries);
    if (ReadFileIfExists(filePath) === content) {
        return false;
    }
    mkdirSync(dirname(filePath), { recursive: true });
    writeFileSync(filePath, content, 'utf-8');
    return true;
}

/** True when a config entry carries every field a page, or an error page, needs. */
export function IsCompletePublicPage(entry: Partial<OpenAppPublicPageEntry>): entry is OpenAppPublicPageEntry {
    const hasIdentity = entry.Role === 'error' ? typeof entry.Scope === 'string' : !!entry.Slug;
    return !!entry.AppName && hasIdentity && !!entry.PackageName && !!entry.ExportName;
}

function isOpenAppClientEntry(entry: unknown): entry is OpenAppClientEntry {
    if (entry === null || typeof entry !== 'object') {
        return false;
    }
    const candidate = entry as { PackageName?: unknown; Enabled?: unknown };
    return (
        typeof candidate.PackageName === 'string' &&
        candidate.PackageName.length > 0 &&
        (candidate.Enabled === undefined || typeof candidate.Enabled === 'boolean')
    );
}

function isPartialPublicPageEntry(entry: unknown): entry is Partial<OpenAppPublicPageEntry> {
    return entry !== null && typeof entry === 'object';
}

/**
 * Resolves the existing MJExplorer `class-registrations-manifest.ts` path for a host repo,
 * or returns `null` when no generated manifest exists (e.g. an API-only host).
 */
export function ResolveClientManifestPath(repoRoot: string, clientPackagePath?: string): string | null {
    const candidates = clientPackagePath ? [clientPackagePath] : CLIENT_WORKSPACE_CANDIDATES;
    for (const candidate of candidates) {
        const manifestPath = resolve(repoRoot, candidate, EXPLORER_MANIFEST_REL_PATH);
        if (existsSync(manifestPath)) {
            return manifestPath;
        }
    }
    return null;
}

/**
 * Reads `dynamicPackages.client` and `publicPages` directly from disk, bypassing both
 * cosmiconfig and Node's `require.cache` so updates just written by `EnableApp` are seen
 * immediately in the same process.
 */
function readFreshDynamicConfig(repoRoot: string): { ClientEntries: OpenAppClientEntry[]; PublicPages: OpenAppPublicPageEntry[] } | null {
    const req = createRequire(import.meta.url);
    const directCjsPath = join(repoRoot, 'mj.config.cjs');
    let rawConfig: RawDynamicConfig;

    if (existsSync(directCjsPath)) {
        const resolved = req.resolve(directCjsPath);
        delete req.cache[resolved];
        rawConfig = req(resolved) as RawDynamicConfig;
    } else {
        const explorer = cosmiconfigSync('mj', { searchStrategy: 'project', cache: false });
        const searchResult = explorer.search(repoRoot);
        if (!searchResult || searchResult.isEmpty) {
            return null;
        }
        if (/\.c?js$/i.test(searchResult.filepath)) {
            const resolved = req.resolve(searchResult.filepath);
            delete req.cache[resolved];
            rawConfig = req(resolved) as RawDynamicConfig;
        } else {
            rawConfig = searchResult.config as RawDynamicConfig;
        }
    }

    const rawClients = Array.isArray(rawConfig?.dynamicPackages?.client) ? rawConfig.dynamicPackages.client : [];
    const rawPages = Array.isArray(rawConfig?.publicPages) ? rawConfig.publicPages : [];
    return {
        ClientEntries: rawClients.filter(isOpenAppClientEntry),
        PublicPages: rawPages.filter(isPartialPublicPageEntry).filter(IsCompletePublicPage),
    };
}

/**
 * Refreshes only the managed Open App client bootstrap block in MJExplorer's
 * `class-registrations-manifest.ts` (and its sibling `public-pages.generated.ts`)
 * from the freshly written `mj.config.cjs`.
 *
 * Updating only the managed block preserves whatever `--exclude-packages` flags
 * MJExplorer's prebuild used when generating the rest of the manifest, while ensuring
 * `mj app enable` immediately restores the app's client imports (#5517).
 */
export function RefreshOpenAppClientBootstrap(repoRoot: string, clientPackagePath?: string): ClientBootstrapRefreshResult {
    const manifestPath = ResolveClientManifestPath(repoRoot, clientPackagePath);
    if (!manifestPath) {
        return { ManifestUpdated: false, PublicPagesUpdated: false, ClientPackageCount: 0 };
    }

    let config: ReturnType<typeof readFreshDynamicConfig>;
    try {
        config = readFreshDynamicConfig(repoRoot);
    } catch (error) {
        const detail = error instanceof Error ? error.message : String(error);
        return {
            ManifestUpdated: false,
            PublicPagesUpdated: false,
            ManifestPath: manifestPath,
            ClientPackageCount: 0,
            Warning: `Could not reload mj.config.cjs to refresh ${manifestPath}: ${detail}. Run 'mj codegen manifest --open-app-client-bootstrap' manually.`,
        };
    }

    if (!config) {
        return { ManifestUpdated: false, PublicPagesUpdated: false, ManifestPath: manifestPath, ClientPackageCount: 0 };
    }

    const current = readFileSync(manifestPath, 'utf-8');
    const updated = ApplyOpenAppClientBootstrapBlock(current, config.ClientEntries);
    const manifestUpdated = updated !== current;
    if (manifestUpdated) {
        writeFileSync(manifestPath, updated, 'utf-8');
    }

    const publicPagesPath = PublicPagesFilePath(manifestPath);
    const shouldWritePublicPages = config.PublicPages.length > 0 || existsSync(publicPagesPath);
    const publicPagesUpdated = shouldWritePublicPages ? WritePublicPagesFile(publicPagesPath, config.PublicPages) : false;

    return {
        ManifestUpdated: manifestUpdated,
        PublicPagesUpdated: publicPagesUpdated,
        ManifestPath: manifestPath,
        ClientPackageCount: config.ClientEntries.length,
    };
}
