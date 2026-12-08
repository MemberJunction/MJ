import { Command, Flags } from '@oclif/core';
import { readFileSync, writeFileSync, existsSync, mkdirSync } from 'node:fs';
import type { z } from 'zod';
import { dirname, join, resolve } from 'node:path';
import { GetOptionalConfig, type PublicPageEntrySchema } from '../../config.js';
import { SENTINEL_FILE_NAME } from '../../lib/dev-workspace/write.js';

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

/** True for a page entry, false for an error page entry. */
export function IsPublicPage(entry: OpenAppPublicPageEntry): entry is OpenAppPublicPage {
    return entry.Role !== 'error' && !!entry.Slug;
}

const OPEN_APP_BOOTSTRAP_BEGIN = '// ===== BEGIN Open App client bootstrap (managed by `mj app` / `mj codegen manifest`) =====';
const OPEN_APP_BOOTSTRAP_END = '// ===== END Open App client bootstrap =====';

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

/**
 * The path of the host's `src/main.ts` when it does not call `StartExplorer()`, or null.
 * Such a host has start-up code from before public pages and does not serve them.
 */
export function FindOutdatedHostMain(appDir: string): string | null {
    const mainPath = join(appDir, 'src', 'main.ts');
    const content = ReadFileIfExists(mainPath);
    return content !== null && !/\bStartExplorer\s*\(/.test(content) ? mainPath : null;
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
function isCompletePublicPage(entry: Partial<OpenAppPublicPageEntry>): entry is OpenAppPublicPageEntry {
    const hasIdentity = entry.Role === 'error' ? typeof entry.Scope === 'string' : !!entry.Slug;
    return !!entry.AppName && hasIdentity && !!entry.PackageName && !!entry.ExportName;
}

/** The pages and error pages from mj.config `publicPages` that carry every required field. */
export function ReadConfiguredPublicPages(): OpenAppPublicPageEntry[] {
    return (GetOptionalConfig()?.publicPages ?? []).filter(isCompletePublicPage);
}

/** Package names per side, from mj.config `dynamicPackages` — the shape the manifest generator takes. */
export interface ConfiguredOpenAppPackageRoles {
    Server: string[];
    Client: string[];
}

/**
 * The Open App package roles mj.config records for installed apps (`dynamicPackages.server` /
 * `.client`). The manifest walk never follows a server package's dependency on a client-only
 * package (a server that depends on its client bundle only to locate an asset), and these are the
 * roles that cover published installs, whose packages ship no `mj-app.json`.
 */
export function ReadConfiguredOpenAppPackageRoles(
    dynamicPackages: { server?: Array<{ PackageName?: string }>; client?: Array<{ PackageName?: string }> } | undefined,
): ConfiguredOpenAppPackageRoles {
    const names = (entries: Array<{ PackageName?: string }> | undefined): string[] =>
        (entries ?? []).map((e) => e.PackageName).filter((n): n is string => typeof n === 'string' && n.length > 0);
    return { Server: names(dynamicPackages?.server), Client: names(dynamicPackages?.client) };
}

/** A `!<path>` entry in a `pnpm-workspace.yaml` `packages:` list, quoted or bare. */
const WORKSPACE_NEGATION = /^\s*-\s*(['"]?)!(.+?)\1\s*$/;

/**
 * The `mj dev workspace` parent that drops `appDir` from its packages, or null.
 *
 * `mj dev workspace --drop MJ=packages/MJAPI,packages/MJExplorer` removes the MJ monorepo's own app
 * shells when a host repo's shells replace them: the parent's `pnpm-workspace.yaml` gains a
 * `!MJ/packages/MJAPI` negation and the shell is never installed. MJ's root `postbuild` still runs
 * `mj codegen manifest` for those shells, and with nothing installed beneath them there is no
 * dependency tree to scan, so the generator refuses (correctly: it never writes a partial lazy
 * config) and the whole workspace build fails. A dropped shell has no manifest to generate; the host
 * that replaces it generates its own.
 *
 * Only a parent carrying the dev-workspace sentinel (`.mj-dev-workspace.json`) counts, so an
 * ordinary pnpm workspace that happens to exclude a directory is left alone.
 */
export function FindDroppingDevWorkspace(appDir: string): string | null {
    const app = resolve(appDir);
    for (let dir = dirname(app); dir !== dirname(dir); dir = dirname(dir)) {
        const yaml = ReadFileIfExists(join(dir, 'pnpm-workspace.yaml'));
        if (yaml === null || !existsSync(join(dir, SENTINEL_FILE_NAME))) {
            continue;
        }
        const relative = app.slice(dir.length + 1).split('\\').join('/');
        const dropped = yaml.split('\n').some((line) => {
            const match = WORKSPACE_NEGATION.exec(line);
            return match !== null && match[2].replace(/\/+$/, '') === relative;
        });
        return dropped ? dir : null;
    }
    return null;
}

/** @deprecated Use {@link ApplyOpenAppClientBootstrapBlock}. */
export function applyOpenAppClientBootstrapBlock(content: string, clientEntries: OpenAppClientEntry[]): string {
    return ApplyOpenAppClientBootstrapBlock(content, clientEntries);
}

export default class CodeGenManifest extends Command {
    static description = `Generate a class registration manifest to prevent tree-shaking.

MemberJunction uses @RegisterClass decorators with a dynamic class factory.
Modern bundlers (ESBuild, Vite) cannot detect dynamic instantiation and will
tree-shake these classes out of production builds. This command scans the
dependency tree for all @RegisterClass-decorated classes and emits a manifest
file with static imports that the bundler cannot eliminate.

Typically used as a prebuild/prestart script for MJAPI and MJExplorer. For
MJ distribution users, pre-built manifests ship inside @memberjunction/server-bootstrap
and @memberjunction/ng-bootstrap -- use --exclude-packages @memberjunction to
generate a supplemental manifest covering only your own application classes.`;

    static examples = [
        {
            command: '<%= config.bin %> <%= command.id %>',
            description: 'Generate manifest with default output path',
        },
        {
            command: '<%= config.bin %> <%= command.id %> --appDir ./packages/MJAPI --output ./packages/MJAPI/src/generated/class-registrations-manifest.ts',
            description: 'Generate manifest for a specific application directory',
        },
        {
            command: '<%= config.bin %> <%= command.id %> --exclude-packages @memberjunction',
            description: 'Exclude MJ packages (use pre-built bootstrap manifests instead)',
        },
        {
            command: '<%= config.bin %> <%= command.id %> --exclude-packages @memberjunction --no-sync-deps',
            description: 'Exclude MJ packages and skip dependency reconciliation',
        },
        {
            command: '<%= config.bin %> <%= command.id %> --filter BaseEngine --filter BaseAction --verbose',
            description: 'Only include specific base classes with detailed progress',
        },
        {
            command: '<%= config.bin %> <%= command.id %> --scan-dist',
            description: 'Include dist/ scanning for npm-published packages without src/',
        },
    ];

    static flags = {
        output: Flags.string({
            char: 'o',
            description: 'Output file path for the generated manifest. The file will contain named imports and a CLASS_REGISTRATIONS array.',
            default: './src/generated/class-registrations-manifest.ts',
        }),
        appDir: Flags.string({
            char: 'a',
            description: 'Root directory of the application whose package.json dependency tree will be scanned. Defaults to the current working directory.',
        }),
        filter: Flags.string({
            char: 'f',
            description: 'Only include classes extending this base class. Can be repeated (e.g., --filter BaseEngine --filter BaseAction).',
            multiple: true,
        }),
        'exclude-packages': Flags.string({
            char: 'e',
            description: 'Skip packages whose name starts with this prefix. Useful for excluding @memberjunction packages when using pre-built bootstrap manifests. Can be repeated.',
            multiple: true,
        }),
        'no-sync-deps': Flags.boolean({
            description: 'Skip automatic dependency reconciliation. By default, the manifest generator adds any manifest-imported packages that are missing from package.json dependencies. Use this flag when generating supplemental manifests with --exclude-packages, where excluded packages are already covered by a pre-built bootstrap manifest.',
            default: false,
        }),
        quiet: Flags.boolean({
            char: 'q',
            description: 'Suppress all output except errors.',
            default: false,
        }),
        verbose: Flags.boolean({
            char: 'v',
            description: 'Show detailed progress including per-package scanning info and skipped classes.',
            default: false,
        }),
        'scan-dist': Flags.boolean({
            description: 'Scan compiled JavaScript files in dist/ directories for packages without src/. ' +
                'Use this when your dependency tree includes npm-published packages that contain @RegisterClass decorators. ' +
                'Without this flag, only TypeScript source in src/ is scanned.',
            default: false,
        }),
        'lazy-config': Flags.string({
            description: 'Output path for a generated lazy-loading feature config file. ' +
                'Maps @RegisterClass keys from excluded packages to dynamic import() loaders based on package.json subpath exports. ' +
                'Only packages with subpath exports in their package.json are included. Requires --exclude-packages.',
        }),
        strict: Flags.boolean({
            description: 'Treat coverage audit gaps as fatal errors. A gap is a @RegisterClass class in an excluded package ' +
                'that is not reachable from any lazy chunk subpath export. Use in CI to catch tree-shaking issues before merge.',
            default: false,
        }),
        'open-app-client-bootstrap': Flags.boolean({
            description: 'After generating the manifest, append a managed block of side-effect imports — one per ' +
                'Open App client package recorded in mj.config `dynamicPackages.client` — so installed apps\' client ' +
                'classes register when the client bundle loads. Also writes public-pages.generated.ts beside the manifest, ' +
                'from mj.config `publicPages` (the pages installed Open Apps serve before sign-in). Used by MJExplorer\'s prebuild; requires --output.',
            default: false,
        }),
    };

    async run(): Promise<void> {
        const { generateClassRegistrationsManifest } = await import('@memberjunction/codegen-lib');

        const { flags } = await this.parse(CodeGenManifest);

        const droppingWorkspace = FindDroppingDevWorkspace(flags.appDir || process.cwd());
        if (droppingWorkspace !== null) {
            if (!flags.quiet) {
                this.log(`[class-manifest] Skipped: ${resolve(flags.appDir || process.cwd())} is dropped from the dev workspace at ` +
                    `${droppingWorkspace} (a host app shell replaces it), so it is not installed and has no manifest to generate.`);
            }
            return;
        }

        const excludePackages = flags['exclude-packages'];
        const syncDependencies = !flags['no-sync-deps'];
        const scanDist = flags['scan-dist'];
        const lazyConfig = flags['lazy-config'];
        const result = await generateClassRegistrationsManifest({
            outputPath: flags.output,
            appDir: flags.appDir || process.cwd(),
            verbose: flags.verbose,
            filterBaseClasses: flags.filter && flags.filter.length > 0 ? flags.filter : undefined,
            excludePackages: excludePackages && excludePackages.length > 0 ? excludePackages : undefined,
            syncDependencies,
            scanDist,
            lazyConfigPath: lazyConfig,
            strict: flags.strict,
            OpenAppPackageRoles: ReadConfiguredOpenAppPackageRoles(GetOptionalConfig()?.dynamicPackages),
        });

        if (!result.success) {
            this.error(`Manifest generation failed:\n${result.errors.map(e => `  - ${e}`).join('\n')}`);
        }

        if (!flags.quiet) {
            if (result.ManifestChanged) {
                this.log(`[class-manifest] Updated: ${result.classes.length} classes from ${result.packages.length} packages (${result.totalDepsWalked} deps walked)`);
            } else {
                this.log(`[class-manifest] No changes detected (${result.classes.length} classes, ${result.packages.length} packages)`);
            }

            const addedCount = Object.keys(result.AddedDependencies).length;
            if (addedCount > 0) {
                this.log(`[class-manifest] Added ${addedCount} missing ${addedCount === 1 ? 'dependency' : 'dependencies'} to package.json — run \`npm install\` at repo root`);
            }

            if (lazyConfig) {
                if (result.LazyConfigChanged) {
                    this.log(`[class-manifest] Lazy config updated: ${lazyConfig}`);
                } else {
                    this.log(`[class-manifest] Lazy config unchanged`);
                }
            }
        }

        if (flags['open-app-client-bootstrap']) {
            if (!flags.output) {
                this.error('--open-app-client-bootstrap requires --output (the manifest file to append the client bootstrap block to).');
            }
            this.appendOpenAppClientBootstrap(flags.output, flags.quiet);
            this.writePublicPages(flags.output, flags.appDir || process.cwd(), flags.quiet);
        }
    }

    /**
     * Writes the public pages file beside the class manifest, from mj.config `publicPages`.
     * Warns when the host's `main.ts` cannot serve the pages.
     */
    private writePublicPages(manifestPath: string, appDir: string, quiet: boolean): void {
        const entries = ReadConfiguredPublicPages();
        const changed = WritePublicPagesFile(PublicPagesFilePath(resolve(process.cwd(), manifestPath)), entries);
        if (!quiet) {
            this.log(`[class-manifest] Public pages: ${entries.length} ${entries.length === 1 ? 'entry' : 'entries'} ${changed ? 'written' : 'unchanged'}`);
        }
        const outdatedMain = entries.length > 0 ? FindOutdatedHostMain(resolve(process.cwd(), appDir)) : null;
        if (outdatedMain) {
            this.warn(`${outdatedMain} does not call StartExplorer(), so this host does not serve its ${entries.length} public page ${entries.length === 1 ? 'entry' : 'entries'}. ` +
                `Replace it with the main.ts of this MemberJunction release.`);
        }
    }

    /**
     * Appends (or refreshes) a managed block of side-effect imports to the generated
     * manifest — one `import '<pkg>';` per enabled Open App client package recorded in
     * mj.config `dynamicPackages.client` (disabled packages are emitted as comments).
     *
     * This is what keeps the Open App client-load mechanism inside distributed npm
     * packages (this CLI + the manifest MJExplorer already imports) instead of a
     * hand-written MJExplorer file — so MJExplorer stays paper-thin. The block is
     * delimited and rebuilt on every run, so it stays in sync as apps are installed,
     * removed, enabled, or disabled (each of which edits `dynamicPackages.client`).
     */
    private appendOpenAppClientBootstrap(outputPath: string, quiet: boolean): void {
        const filePath = resolve(process.cwd(), outputPath);
        if (!existsSync(filePath)) {
            return; // manifest generation produced no file (e.g. --no-sync-deps fallback); nothing to append to
        }

        const clientEntries = (GetOptionalConfig()?.dynamicPackages?.client ?? []) as OpenAppClientEntry[];
        const content = ApplyOpenAppClientBootstrapBlock(readFileSync(filePath, 'utf-8'), clientEntries);

        writeFileSync(filePath, content, 'utf-8');
        if (!quiet) {
            this.log(`[class-manifest] Open App client bootstrap: ${clientEntries.length} client ${clientEntries.length === 1 ? 'package' : 'packages'} wired`);
        }
    }
}
