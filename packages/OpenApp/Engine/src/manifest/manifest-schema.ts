/**
 * Zod schema for the mj-app.json manifest file.
 *
 * An Open App **is** its manifest. The `mj-app.json` manifest is the single source of
 * truth for what an app is: it can stand entirely alone (a manifest-only app is valid),
 * it is what MJ persists (`MJ: Open Apps.ManifestJSON`), and it is what every lifecycle
 * operation re-reads. Every *capability* block — `schema`, `migrations`, `metadata`,
 * `packages`, `dependencies`, `code`, `configuration`, `hooks` — is **optional and
 * additive**; the manifest assumes nothing about which blocks are present. An app's
 * "form" is simply which blocks it declares (manifest-only, metadata-extending,
 * schema-backed, packages-only, or any combination). Only the identity fields (name,
 * version, publisher, repository, mjVersionRange, …) are required — they describe the
 * app, not its form.
 *
 * Validates all fields defined in the MJ Open App specification.
 * Used by the CLI to parse and validate app manifests before installation.
 */
import { z } from 'zod';
import { ResolvePackagePlatform } from './package-platform.js';

// ── Identity ──────────────────────────────────────────────

/** Semver regex supporting pre-release and build metadata */
const semverRegex = /^\d+\.\d+\.\d+(-[a-zA-Z0-9]+(\.[a-zA-Z0-9]+)*)?(\+[a-zA-Z0-9]+(\.[a-zA-Z0-9]+)*)?$/;

/** App name: lowercase alphanumeric + hyphens, 3-64 chars */
const appNameRegex = /^[a-z][a-z0-9-]{1,62}[a-z0-9]$/;

/** SQL schema name: alphanumeric + underscores, 3-128 chars (SQL Server is case-insensitive) */
const schemaNameRegex = /^_{0,2}[a-zA-Z][a-zA-Z0-9_]{1,126}[a-zA-Z0-9]$/;

/** Hex color: #RRGGBB */
const hexColorRegex = /^#[0-9a-fA-F]{6}$/;

/** GitHub repository URL */
const githubRepoRegex = /^https:\/\/github\.com\/.+\/.+$/;

/**
 * Where a dependency is installed from: a GitHub repository URL, or a `file:` locator for a folder
 * in the consumer repository, relative to its root (e.g. `file:openapps/settings`). The engine
 * accepts a `file:` dependency only from an app that is itself installed from a local folder.
 */
const dependencyRepositoryRegex = /^(https:\/\/github\.com\/.+\/.+|file:.+)$/;
const dependencyRepositoryMessage = 'Dependency repository must be a GitHub URL or a file: locator';

/** Tag: lowercase alphanumeric + hyphens, max 50 chars */
const tagRegex = /^[a-z0-9-]{1,50}$/;

/**
 * npm package name (optionally scoped), per npm's own naming rules — lowercase URL-safe
 * characters only, no quotes/spaces/shell metacharacters. Defence in depth for the config
 * writer (which additionally JSON.stringify-escapes every value it injects into
 * mj.config.cjs): the config writer is not the only consumer of these values, so hostile
 * names are rejected at manifest validation, before any engine code touches them.
 */
const npmPackageNameRegex = /^(?:@[a-z0-9-~][a-z0-9-._~]*\/)?[a-z0-9-~][a-z0-9-._~]*$/;

/** A single JavaScript identifier — the only valid shape for a named export to call at startup. */
const jsIdentifierRegex = /^[A-Za-z_$][A-Za-z0-9_$]*$/;

// ── Publisher ─────────────────────────────────────────────

const publisherSchema = z.object({
    name: z.string().min(1).max(200),
    email: z.string().email().optional(),
    url: z.string().url().optional(),
});

// ── Package Entries ───────────────────────────────────────

/** Valid roles for npm packages within an app */
const packageRoleSchema = z.enum([
    'bootstrap', 'actions', 'engine', 'provider', 'module', 'components', 'library'
]);

/**
 * Where the package may RUN. Absent, it is derived from `role` — see
 * {@link ResolvePackagePlatform} in ./package-platform.ts, which is the canonical rule.
 */
const packagePlatformSchema = z.enum(['node', 'browser', 'both']);

const packageEntrySchema = z.object({
    name: z.string().max(214).regex(npmPackageNameRegex, 'Package name must be a valid npm package name (lowercase, URL-safe characters, optional @scope/)'),
    role: packageRoleSchema,
    startupExport: z.string().regex(jsIdentifierRegex, 'startupExport must be a single JavaScript identifier').optional(),
    platform: packagePlatformSchema.optional(),
}).refine(
    (pkg) => pkg.role !== 'bootstrap' || (pkg.startupExport != null && pkg.startupExport.length > 0),
    { message: 'startupExport is required for packages with the "bootstrap" role', path: ['startupExport'] }
);

const packagesSchema = z.object({
    registry: z.string().url().optional(),
    /**
     * npm package prefix for this app (e.g., '@bluecypress/bcsaas-').
     * When set, `mj app install --version` and `mj app upgrade --version` will
     * bump ALL dependencies matching this prefix across the workspace, not just
     * the packages declared in server/client/shared.
     */
    prefix: z.string().min(1).optional(),
    server: z.array(packageEntrySchema).optional(),
    client: z.array(packageEntrySchema).optional(),
    shared: z.array(packageEntrySchema).optional(),
})
    // A package whose EFFECTIVE platform contradicts the array it sits in is a self-contradictory
    // manifest — whether that platform was declared explicitly or is only the role-implied default
    // (e.g. role:'actions' with no `platform` resolves to 'node'). Testing `pkg.platform` alone
    // would only catch the explicit case and let the role-implied one through: a `client[]` entry
    // with role:'actions' and no `platform` is Node-only just as surely as one that writes
    // `platform: "node"`, so we resolve through `ResolvePackagePlatform` (the canonical rule) to
    // catch both. Routing would silently drop the package from the only tier that asked for it —
    // the class of silent-wrong-config failure that produces a green install and a broken host.
    .superRefine((packages, ctx) => {
        for (const [array, forbidden] of [['client', 'node'], ['server', 'browser']] as const) {
            for (const [index, pkg] of (packages[array] ?? []).entries()) {
                if (ResolvePackagePlatform(pkg) !== forbidden) {
                    continue;
                }
                const message = pkg.platform
                    ? `"${pkg.name}" is declared in packages.${array} but sets platform "${forbidden}". Move it to packages.${forbidden === 'node' ? 'server' : 'client'}, or declare platform "both".`
                    : `"${pkg.name}" sits in packages.${array} but role "${pkg.role}" makes it ${forbidden === 'node' ? 'Node-only' : 'browser-only'} — declare platform "${forbidden === 'node' ? 'browser' : 'node'}" or "both", or move it to packages.${forbidden === 'node' ? 'server' : 'client'}.`;
                ctx.addIssue({
                    code: z.ZodIssueCode.custom,
                    path: [array, index, 'platform'],
                    message,
                });
            }
        }
    });

// ── Database Schema ───────────────────────────────────────

const dbSchemaSchema = z.object({
    name: z.string().regex(schemaNameRegex, 'Schema name must be alphanumeric + underscores, 3-128 chars. May start with up to two underscores.'),
    createIfNotExists: z.boolean().optional().default(true),
    /** npm package that exports the generated entity subclasses for this schema.
     *  Used by CodeGen to resolve per-schema imports. If omitted, the install
     *  engine auto-detects it from packages.shared (first library-role package
     *  whose name contains "entities"). */
    entityPackage: z.string().max(214).regex(npmPackageNameRegex, 'entityPackage must be a valid npm package name (lowercase, URL-safe characters, optional @scope/)').optional(),
});

// ── Migrations ────────────────────────────────────────────

const migrationsSchema = z.object({
    directory: z.string().optional().default('migrations'),
    engine: z.enum(['flyway', 'skyway']).optional().default('skyway'),
    /**
     * OPTIONAL teardown directory of one-shot `.sql` scripts run on `mj app remove` to retire the
     * rows this app's seed migrations wrote into the SHARED core schema (which dropping the app's
     * own schema cannot reach — e.g. an integration connector's Integration/IO/IOF/Action rows in
     * __mj). The scripts are the inverse DELETEs, generated from the same metadata as the seed
     * migration by the publisher's build. Platform-aware like `directory`: on PostgreSQL the engine
     * reads `<teardownDirectory>-pg/`. `${mjSchema}` in a script resolves to the core schema.
     * Omit for apps whose teardown is fully covered by dropping their own schema.
     */
    teardownDirectory: z.string().optional(),
});

// ── Metadata ──────────────────────────────────────────────

const metadataSchema = z.object({
    /**
     * Dev-time-only pointer to the directory whose metadata is the source of truth for the
     * app's seed migrations. The install engine NEVER reads this at install — seeding happens
     * exclusively through the app's Skyway `migrations/` (generated from this directory via
     * `mj sync push` at build time). Kept purely as documentation of where the metadata lives.
     */
    directory: z.string().optional().default('metadata'),
});

// ── Code Visibility ───────────────────────────────────────

const codeSchema = z.object({
    visibility: z.enum(['public', 'private']).optional().default('private'),
    sourceDirectory: z.string().optional(),
});

// ── Configuration Schema ──────────────────────────────────

const configurationSchema = z.object({
    schema: z.record(z.string(), z.unknown()).optional(),
});

// ── Hooks ─────────────────────────────────────────────────

const hooksSchema = z.object({
    // Shell-command hooks (run via execSync in the consumer repo root, no DB/context).
    postInstall: z.string().optional(),
    postUpgrade: z.string().optional(),
    preRemove: z.string().optional(),
    // In-process JS hook MODULE SPECIFIERS, resolved from the consumer's node_modules
    // (i.e. one of the app's own installed packages — NOT a repo-relative path, because
    // the engine only downloads the manifest + migration .sql files, never the app's
    // source/scripts). The orchestrator imports the module and awaits its default export,
    // passing the live OrchestratorContext + interactive prompt callbacks. This enables
    // interactive, DB-aware setup/teardown (e.g. a guided config wizard) with no execSync
    // timeout and no need to self-bootstrap a DB connection.
    postInstallModule: z.string().optional(),
    postUpgradeModule: z.string().optional(),
    preRemoveModule: z.string().optional(),
});

// ── Template User ─────────────────────────────────────────

/**
 * A template user the app ships (`User.IsTemplate`, seeded by the app's migrations): a configured
 * account (pinned apps, views, dashboards, conversations) meant to be copied. After install the
 * engine offers to create the installer's own user as a copy of it, and to make it the template for
 * everyone who signs in later (`userHandling.newUserTemplate` in mj.config.cjs).
 */
const templateUserSchema = z.object({
    /** Email of the template user the app's migrations create. */
    email: z.string().email(),
    /** What a copy gets, shown when the engine offers it (e.g. "the demo dashboards and conversations"). */
    description: z.string().max(300).optional(),
    /** MJ: Users clone preset to copy with. Default `template`. */
    preset: z.string().optional(),
    /** Make it the template for later sign-ins: ask (`offer`, default), do it unasked (`always`), or don't (`never`). */
    newUsers: z.enum(['offer', 'always', 'never']).optional(),
});

// ── Public Pages ──────────────────────────────────────────

/** Public page slug: lowercase alphanumeric words joined by single hyphens. */
export const PUBLIC_PAGE_SLUG_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

/** Slugs a visitor could take for a sign-in or account address of the host. No app may use them. */
export const RESERVED_PUBLIC_PAGE_SLUGS: readonly string[] = ['login', 'signin', 'sign-in', 'auth', 'sso', 'oauth', 'account', 'admin', 'password', 'reset'];

/** Error page scope: a folder under `/p/` (slug words joined by `/`), or empty for all of `/p/`. */
const PUBLIC_ERROR_PAGE_SCOPE_PATTERN = /^(?:[a-z0-9]+(?:-[a-z0-9]+)*(?:\/[a-z0-9]+(?:-[a-z0-9]+)*)*)?$/;

const publicPagePackageSchema = z.string().max(214).regex(npmPackageNameRegex, 'package must be a valid npm package name (lowercase, URL-safe characters, optional @scope/)');
const publicPageExportSchema = z.string().regex(jsIdentifierRegex, 'export must be a single JavaScript identifier');

/**
 * A page the app serves before sign-in, at `/p/<slug>` in the host.
 * `package` must be a browser-capable package the app declares in `packages.client` or `packages.shared`.
 */
const publicPageSchema = z.object({
    slug: z.string().max(64).regex(PUBLIC_PAGE_SLUG_PATTERN, 'slug must be lowercase letters and digits, words joined by single hyphens'),
    role: z.literal('page').optional(),
    package: publicPagePackageSchema,
    export: publicPageExportSchema,
    /** The page title, and the title of its link preview. */
    title: z.string().max(120).optional(),
    /** The text of the page's link preview and search result. */
    description: z.string().max(300).optional(),
    /** True when the page also answers the addresses under its slug (`/p/<slug>/...`). */
    subPaths: z.boolean().optional(),
});

/**
 * A page the host shows for a wrong address in a folder under `/p/`. The host uses the error page
 * of the requested folder, then of each parent folder, then of the root (`scope: ""`).
 */
const publicErrorPageSchema = z.object({
    role: z.literal('error'),
    scope: z.string().max(200).regex(PUBLIC_ERROR_PAGE_SCOPE_PATTERN, 'scope must be a folder under /p/ (lowercase words joined by "/"), or empty for the root'),
    package: publicPagePackageSchema,
    export: publicPageExportSchema,
});

const publicPageEntrySchema = z.union([publicPageSchema, publicErrorPageSchema]);

// ── App Dependencies ──────────────────────────────────────

/**
 * App dependencies — accepted in TWO authoring forms, normalized to the same internal record
 * (app name -> semver range string | { version, repository, subpath? }):
 *   (1) object/record keyed by app name (canonical), or
 *   (2) an array of { name, repository, versionRange, subpath? } entries (the form several
 *       published apps ship, e.g. bizapps-tasks / bizapps-issues). The array is transformed to
 *       the record so downstream resolution sees a single shape.
 */
export const ManifestDependenciesSchema = z.union([
    z.array(z.object({
        name: z.string().regex(appNameRegex, 'Dependency app name must match app name format'),
        repository: z.string().regex(dependencyRepositoryRegex, dependencyRepositoryMessage),
        versionRange: z.string().min(1),
        /** In-repo subpath to the dependency app, for dependencies that live in a multi-app repo. */
        subpath: z.string().optional(),
    })).transform((arr) =>
        Object.fromEntries(arr.map((d) => [
            d.name,
            { version: d.versionRange, repository: d.repository, ...(d.subpath ? { subpath: d.subpath } : {}) },
        ]))
    ),
    z.record(
        z.string().regex(appNameRegex, 'Dependency app name must match app name format'),
        z.union([
            z.string().min(1),
            z.object({
                version: z.string().min(1),
                repository: z.string().regex(dependencyRepositoryRegex, dependencyRepositoryMessage),
                /** In-repo subpath to the dependency app, for dependencies that live in a multi-app repo. */
                subpath: z.string().optional(),
            })
        ])
    ),
]);

// ── Full Manifest ─────────────────────────────────────────

/**
 * Complete Zod schema for the mj-app.json manifest.
 * All validation rules match the MJ Open App specification.
 */
export const MjAppManifestSchema = z.object({
    // Identity
    $schema: z.string().optional(),
    manifestVersion: z.literal(1),
    name: z.string().regex(appNameRegex, 'App name must be 3-64 chars, lowercase alphanumeric + hyphens'),
    displayName: z.string().min(1).max(200),
    description: z.string().min(10).max(500),
    version: z.string().regex(semverRegex, 'Version must be valid semver'),
    license: z.string().optional(),
    icon: z.string().optional(),
    color: z.string().regex(hexColorRegex, 'Color must be a hex color (#RRGGBB)').optional(),

    // Publisher
    publisher: publisherSchema,

    // Repository
    repository: z.string().regex(githubRepoRegex, 'Repository must be a GitHub URL'),

    // MJ Compatibility
    mjVersionRange: z.string().min(1),

    // Database Schema
    schema: dbSchemaSchema.optional(),

    // Migrations
    migrations: migrationsSchema.optional(),

    // Metadata — dev-time only. Points at the source-of-truth directory used to generate the
    // app's seed migrations; the install engine never processes it directly.
    metadata: metadataSchema.optional(),

    // NPM Packages — optional, like every other capability block. An app that extends MJ
    // purely via metadata or schema (or is manifest-only) declares no packages at all.
    packages: packagesSchema.optional(),

    // App Dependencies
    dependencies: ManifestDependenciesSchema.optional(),

    // Code Visibility
    code: codeSchema.optional(),

    // Configuration Schema
    configuration: configurationSchema.optional(),

    // Lifecycle Hooks
    hooks: hooksSchema.optional(),

    // Template user the app ships, offered to the installer after install
    templateUser: templateUserSchema.optional(),

    // Pages served before sign-in
    publicPages: z.array(publicPageEntrySchema).optional(),

    // Release contract (validated leniently at install time so future release schema versions never block `mj app install`;
    // release tooling and CI validate this block strictly via ResolveRepoReleaseContract / MjReleaseContractSchema)
    release: z.record(z.string(), z.unknown()).optional(),

    // Discovery (MJ Central)
    categories: z.array(z.string()).max(5).optional(),
    tags: z.array(z.string().regex(tagRegex, 'Tags must be lowercase alphanumeric + hyphens, max 50 chars')).max(20).optional(),
}).superRefine(ValidatePublicPages);

/** True for an error page entry of `publicPages`. */
export function IsManifestPublicErrorPage(entry: ManifestPublicPageEntry): entry is ManifestPublicErrorPage {
    return entry.role === 'error';
}

/**
 * Rejects duplicate and reserved slugs, duplicate error page scopes, an error page outside the
 * app's own slugs, and entries whose package does not run in the browser.
 */
function ValidatePublicPages(
    manifest: { packages?: z.infer<typeof packagesSchema>; publicPages?: ManifestPublicPageEntry[] },
    ctx: z.RefinementCtx
): void {
    const entries = manifest.publicPages ?? [];
    const browserPackages = new Set(
        [...(manifest.packages?.client ?? []), ...(manifest.packages?.shared ?? [])]
            .filter((pkg) => ResolvePackagePlatform(pkg) !== 'node')
            .map((pkg) => pkg.name)
    );
    const ownSlugs = new Set(entries.flatMap((entry) => (IsManifestPublicErrorPage(entry) ? [] : [entry.slug])));
    const seen = new Set<string>();
    for (const [index, entry] of entries.entries()) {
        const isError = IsManifestPublicErrorPage(entry);
        const label = isError ? `Public error page "${entry.scope}"` : `Public page "${entry.slug}"`;
        const key = isError ? `error:${entry.scope}` : `page:${entry.slug}`;
        const addIssue = (field: string, message: string): void => {
            ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['publicPages', index, field], message });
        };
        if (seen.has(key)) {
            addIssue(isError ? 'scope' : 'slug', isError ? `Duplicate public error page scope "${entry.scope}".` : `Duplicate public page slug "${entry.slug}".`);
        }
        seen.add(key);
        if (!isError && RESERVED_PUBLIC_PAGE_SLUGS.includes(entry.slug)) {
            addIssue('slug', `Public page slug "${entry.slug}" is reserved: a visitor could take it for a sign-in or account address.`);
        }
        if (isError && entry.scope !== '' && !ownSlugs.has(entry.scope.split('/')[0])) {
            addIssue('scope', `Public error page scope "${entry.scope}" must start with a slug this app declares in publicPages, or be empty for the root.`);
        }
        if (!browserPackages.has(entry.package)) {
            addIssue('package', `${label} uses package "${entry.package}", which must be declared in packages.client or packages.shared with a platform that runs in the browser.`);
        }
    }
}

/** @deprecated Use {@link MjAppManifestSchema}. */
export const mjAppManifestSchema = MjAppManifestSchema;

/**
 * TypeScript type inferred from the manifest schema.
 * Use this for strongly-typed manifest handling throughout the engine.
 */
export type MJAppManifest = z.infer<typeof MjAppManifestSchema>;

/**
 * Type for a single package entry within the manifest.
 */
export type ManifestPackageEntry = z.infer<typeof packageEntrySchema>;

/** A page entry of `publicPages` in the manifest. */
export type ManifestPublicPage = z.infer<typeof publicPageSchema>;

/** An error page entry of `publicPages` in the manifest. */
export type ManifestPublicErrorPage = z.infer<typeof publicErrorPageSchema>;

/** Any entry of `publicPages` in the manifest. */
export type ManifestPublicPageEntry = ManifestPublicPage | ManifestPublicErrorPage;

/**
 * Valid package roles.
 */
export type PackageRole = z.infer<typeof packageRoleSchema>;
