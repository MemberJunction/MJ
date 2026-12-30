/**
 * Canonical per-repository release contract (`mj-release.json` or `mj-app.json` `"release"` block).
 *
 * Works uniformly for Core MJ, MemberJunction BizApps, and any external third-party Open App
 * without any organization-specific hardcoding.
 */
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { z } from 'zod';

/** Standalone release contract filename at a repository root. */
export const RELEASE_CONTRACT_FILE_NAME = 'mj-release.json';

/** Supported release contract schema version literal. */
export const RELEASE_CONTRACT_SCHEMA_VERSION = '1.0' as const;

/** Minimum allowed line threshold when splitting generated Metadata_Sync SQL files. */
export const MIN_SPLIT_MAX_LINES = 100; // Prevents degenerate micro-splits while allowing compact test fixtures

/** Maximum SQL schema identifier length (PostgreSQL NAMEDATALEN - 1 for cross-dialect portability). */
export const MAX_SQL_SCHEMA_LENGTH = 63; // PostgreSQL NAMEDATALEN (64) minus null terminator

/** Supported repository archetypes. */
export const RELEASE_REPO_TYPES = ['core', 'open-app', 'tool'] as const;

/** Supported publishing strategies. */
export const RELEASE_PUBLISH_STRATEGIES = ['changesets-npm', 'open-app-bundle', 'none'] as const;

/** Supported Edge HITL approval modes. */
export const RELEASE_EDGE_HITL_MODES = ['github-issue', 'pr-approval'] as const;

/** Supported automated backport proposal categories. */
export const RELEASE_BACKPORT_CATEGORIES = ['security', 'data-loss', 'critical-regression'] as const;

/** Canonical lowercase repository/app slug regex matching estate-certify AppSlug. */
export const RELEASE_REPO_SLUG_REGEX = /^[a-z][a-z0-9-]{1,126}[a-z0-9]$/;

/** Cross-dialect SQL schema identifier regex (2-63 chars). */
export const RELEASE_SQL_SCHEMA_REGEX = /^_{0,2}[a-zA-Z][a-zA-Z0-9_]{0,60}[a-zA-Z0-9]$/;

/** Git tag glob pattern regex used by `git describe --match` (forbids leading `-`, whitespace, control chars). */
export const RELEASE_GIT_TAG_PATTERN_REGEX = /^[^-\s\u0000-\u001f\u007f][^\s\u0000-\u001f\u007f]{0,127}$/;

const NO_EDGE_WHITESPACE_REGEX = /^\S(?:[^\r\n]*\S)?$/;

/**
 * Verifies that a contract path is strictly relative to the repository root and cannot escape it.
 * Rejects empty strings, leading/trailing whitespace, newlines, null bytes, leading slashes, Windows
 * drive prefixes, and `..` segments.
 */
export function IsSafeRelativeContractPath(value: string): boolean {
    if (value.length === 0 || !NO_EDGE_WHITESPACE_REGEX.test(value) || value.includes('\0')) {
        return false;
    }
    if (path.isAbsolute(value) || value.startsWith('/') || value.startsWith('\\')) {
        return false;
    }
    if (/^[a-zA-Z]:/.test(value)) {
        return false;
    }
    const segments = value.split(/[/\\]+/);
    return !segments.includes('..');
}

const safeRelativePathSchema = z
    .string()
    .min(1, 'Path must be a non-empty relative path')
    .refine(IsSafeRelativeContractPath, 'Path must be relative to the repository root without leading/trailing whitespace, newlines, or ".." traversal');

const nonEmptyStringSchema = z
    .string()
    .min(1, 'Value must be a non-empty string')
    .regex(NO_EDGE_WHITESPACE_REGEX, 'Value must not have leading/trailing whitespace or newlines');

const gitTagPatternSchema = z
    .string()
    .min(1, 'tagPattern must be a non-empty git tag glob pattern')
    .max(128, 'tagPattern must be at most 128 characters')
    .regex(RELEASE_GIT_TAG_PATTERN_REGEX, 'tagPattern must not start with "-" or contain whitespace/control characters');

const repoSlugSchema = z
    .string()
    .min(3, 'Slug must be at least 3 characters')
    .max(128, 'Slug must be at most 128 characters')
    .regex(RELEASE_REPO_SLUG_REGEX, 'Slug must be 3-128 lowercase alphanumeric/hyphen characters');

const sqlSchemaNameSchema = z
    .string()
    .min(2, 'schema must be at least 2 characters')
    .max(MAX_SQL_SCHEMA_LENGTH, `schema must be at most ${MAX_SQL_SCHEMA_LENGTH} characters (PostgreSQL portability limit)`)
    .regex(RELEASE_SQL_SCHEMA_REGEX, 'schema must be a valid SQL schema identifier (2-63 chars)');

function hasUniqueStrings(values: readonly string[]): boolean {
    return new Set(values).size === values.length;
}

const uniqueStringArraySchema = z
    .array(nonEmptyStringSchema)
    .refine(hasUniqueStrings, 'Array items must be unique');

const uniqueSlugArraySchema = z
    .array(repoSlugSchema)
    .refine(hasUniqueStrings, 'topoDependencies must be unique');

const uniqueRelativePathArraySchema = z
    .array(safeRelativePathSchema)
    .refine(hasUniqueStrings, 'Directory paths must be unique');

/** Zod schema for `metadataSync` block in a release contract. */
export const MjReleaseMetadataSyncSchema = z
    .object({
        enabled: z.boolean(),
        includedDirs: uniqueRelativePathArraySchema,
        excludedOptionalDirs: uniqueRelativePathArraySchema.optional(),
        holdbackUnreleasedGlob: safeRelativePathSchema.optional(),
        tagPattern: gitTagPatternSchema.optional(),
        migrationsDir: safeRelativePathSchema,
        pgMigrationsDir: safeRelativePathSchema.optional(),
        pgConvert: z.boolean().optional(),
        splitMaxLines: z
            .number()
            .int('splitMaxLines must be an integer')
            .min(MIN_SPLIT_MAX_LINES, `splitMaxLines must be at least ${MIN_SPLIT_MAX_LINES}`)
            .optional(),
        verifyCodeGenNoDrift: z.boolean().optional(),
        versionSource: safeRelativePathSchema.optional(),
    })
    .strict()
    .superRefine((val, ctx) => {
        if (val.enabled && val.includedDirs.length === 0) {
            ctx.addIssue({
                code: z.ZodIssueCode.custom,
                path: ['includedDirs'],
                message: 'includedDirs must contain at least one directory when metadataSync.enabled is true',
            });
        }
    });

/** Zod schema for `certification.testSuites` block. */
export const MjReleaseTestSuitesSchema = z
    .object({
        deterministic: nonEmptyStringSchema.optional(),
        liveModel: nonEmptyStringSchema.optional(),
        uiRegression: nonEmptyStringSchema.optional(),
        mjBench: z.boolean().optional(),
    })
    .strict();

/** Zod schema for `certification` block in a release contract. */
export const MjReleaseCertificationSchema = z
    .object({
        enabled: z.boolean(),
        worldManifestPath: safeRelativePathSchema.nullable().optional(),
        testSuites: MjReleaseTestSuitesSchema.optional(),
        estateCertifyConfig: safeRelativePathSchema.optional(),
    })
    .strict();

/** Zod schema for `publish.hitlPolicy` block. */
export const MjReleaseHitlPolicySchema = z
    .object({
        edge: z.enum(RELEASE_EDGE_HITL_MODES),
        lts: z.literal('github-issue'),
    })
    .strict();

/** Zod schema for `publish` block in a release contract (`dryRunOnly` defaults to `true`). */
export const MjReleasePublishSchema = z
    .object({
        strategy: z.enum(RELEASE_PUBLISH_STRATEGIES),
        dryRunOnly: z.boolean().default(true),
        credentialRef: nonEmptyStringSchema.optional(),
        hitlPolicy: MjReleaseHitlPolicySchema,
    })
    .strict();

/** Zod schema for `backport` block in a release contract. */
export const MjReleaseBackportSchema = z
    .object({
        enabled: z.boolean(),
        ltsBranches: uniqueStringArraySchema,
        labels: uniqueStringArraySchema.optional(),
        autoProposeCategories: z
            .array(z.enum(RELEASE_BACKPORT_CATEGORIES))
            .refine(hasUniqueStrings, 'autoProposeCategories must be unique')
            .optional(),
    })
    .strict();

/** Canonical Zod schema for a standalone `mj-release.json` contract. */
export const MjReleaseContractSchema = z
    .object({
        $schema: nonEmptyStringSchema.optional(),
        schemaVersion: z.literal(RELEASE_CONTRACT_SCHEMA_VERSION),
        repoType: z.enum(RELEASE_REPO_TYPES),
        appName: repoSlugSchema.optional(),
        schema: sqlSchemaNameSchema.optional(),
        topoDependencies: uniqueSlugArraySchema,
        metadataSync: MjReleaseMetadataSyncSchema,
        certification: MjReleaseCertificationSchema,
        publish: MjReleasePublishSchema,
        backport: MjReleaseBackportSchema,
        runbookPath: safeRelativePathSchema.optional(),
    })
    .strict()
    .superRefine((val, ctx) => {
        if (val.repoType === 'open-app' && val.metadataSync.enabled) {
            if (!val.schema) {
                ctx.addIssue({
                    code: z.ZodIssueCode.custom,
                    path: ['schema'],
                    message: 'schema is required when repoType is "open-app" and metadataSync.enabled is true',
                });
            } else if (val.schema.toLowerCase() === '__mj') {
                ctx.addIssue({
                    code: z.ZodIssueCode.custom,
                    path: ['schema'],
                    message: 'Open App schema must not be "__mj" (reserved for Core MJ)',
                });
            }
        }
    });

/**
 * Zod schema for the optional `"release"` block embedded inside `mj-app.json`.
 * Allows `repoType` (defaults to `"open-app"`), `appName`, `schema`, and `topoDependencies`
 * (defaults to `[]`) to be inherited from the enclosing `mj-app.json` manifest when omitted.
 */
export const MjReleaseContractEmbeddedSchema = z
    .object({
        $schema: nonEmptyStringSchema.optional(),
        schemaVersion: z.literal(RELEASE_CONTRACT_SCHEMA_VERSION),
        repoType: z.enum(RELEASE_REPO_TYPES).default('open-app'),
        appName: repoSlugSchema.optional(),
        schema: sqlSchemaNameSchema.optional(),
        topoDependencies: uniqueSlugArraySchema.optional(),
        metadataSync: MjReleaseMetadataSyncSchema,
        certification: MjReleaseCertificationSchema,
        publish: MjReleasePublishSchema,
        backport: MjReleaseBackportSchema,
        runbookPath: safeRelativePathSchema.optional(),
    })
    .strict();

/** Validated per-repository release contract. */
export type MjReleaseContract = z.infer<typeof MjReleaseContractSchema>;

/** Embedded `"release"` block inside `mj-app.json`. */
export type MjReleaseContractEmbedded = z.infer<typeof MjReleaseContractEmbeddedSchema>;

/** Repository archetype union derived from the release contract schema. */
export type MjReleaseRepoType = MjReleaseContract['repoType'];

/** Publish strategy union derived from the release contract schema. */
export type MjReleasePublishStrategy = MjReleaseContract['publish']['strategy'];

/** Metadata sync section of a release contract. */
export type MjReleaseMetadataSyncConfig = MjReleaseContract['metadataSync'];

/** Certification section of a release contract. */
export type MjReleaseCertificationConfig = MjReleaseContract['certification'];

/** Publish section of a release contract. */
export type MjReleasePublishConfig = MjReleaseContract['publish'];

/** Backport section of a release contract. */
export type MjReleaseBackportConfig = MjReleaseContract['backport'];

/** Origin file from which a release contract was resolved. */
export type ReleaseContractSourceKind = 'mj-release.json' | 'mj-app.json';

/** Structured validation outcome returned by release contract loaders and validators. */
export interface ReleaseContractValidationResult {
    /** Whether parsing and schema validation succeeded. */
    Success: boolean;
    /** Normalized, validated release contract when `Success` is true. */
    Contract?: MjReleaseContract;
    /** Actionable validation error lines when `Success` is false. */
    Errors?: string[];
    /** Absolute path to the file that supplied the contract (when loaded from disk). */
    SourcePath?: string;
    /** Whether the contract came from standalone `mj-release.json` or embedded `mj-app.json`. */
    SourceKind?: ReleaseContractSourceKind;
}

/** Validates an unknown parsed object against {@link MjReleaseContractSchema}. */
export function ValidateReleaseContractObject(obj: unknown): ReleaseContractValidationResult {
    const parsed = MjReleaseContractSchema.safeParse(obj);
    if (parsed.success) {
        return { Success: true, Contract: parsed.data };
    }
    return { Success: false, Errors: formatZodIssues(parsed.error) };
}

/** Parses JSON text and validates it against {@link MjReleaseContractSchema}. */
export function ParseAndValidateReleaseContract(jsonString: string): ReleaseContractValidationResult {
    let parsed: unknown;
    try {
        parsed = JSON.parse(jsonString);
    } catch (error: unknown) {
        const message = error instanceof Error ? error.message : String(error);
        return { Success: false, Errors: [`Invalid JSON: ${message}`] };
    }
    return ValidateReleaseContractObject(parsed);
}

/** Reads and validates a standalone `mj-release.json` file from disk. */
export function LoadReleaseContractFromFile(filePath: string): ReleaseContractValidationResult {
    const absolutePath = path.resolve(filePath);
    if (!existsSync(absolutePath)) {
        return { Success: false, SourcePath: absolutePath, Errors: [`Release contract file not found: ${absolutePath}`] };
    }
    let raw: string;
    try {
        raw = readFileSync(absolutePath, 'utf8');
    } catch (error: unknown) {
        const message = error instanceof Error ? error.message : String(error);
        return { Success: false, SourcePath: absolutePath, Errors: [`Could not read ${absolutePath}: ${message}`] };
    }
    const result = ParseAndValidateReleaseContract(raw);
    return { ...result, SourcePath: absolutePath, SourceKind: 'mj-release.json' };
}

/**
 * Resolves and validates a repository's release contract from `repoDir`.
 *
 * Resolution order:
 * 1. Standalone `mj-release.json` at `repoDir` (if present). Must be self-contained and valid
 *    against `schemas/mj-release.schema.json` on its own; when a sibling `mj-app.json` exists,
 *    `appName` and `schema` are cross-checked for exact consistency.
 * 2. Embedded `"release"` block inside `mj-app.json` at `repoDir`, inheriting `appName`, `schema`,
 *    `repoType: "open-app"`, and `topoDependencies: []` when omitted, and enforcing identity
 *    consistency.
 */
export function ResolveRepoReleaseContract(repoDir: string): ReleaseContractValidationResult {
    const resolvedDir = path.resolve(repoDir);
    const standalonePath = path.join(resolvedDir, RELEASE_CONTRACT_FILE_NAME);
    const appManifestPath = path.join(resolvedDir, 'mj-app.json');

    if (existsSync(standalonePath)) {
        return loadStandaloneWithManifestCrossCheck(standalonePath, appManifestPath);
    }
    if (existsSync(appManifestPath)) {
        return loadEmbeddedFromAppManifest(appManifestPath);
    }
    return {
        Success: false,
        Errors: [`Neither ${RELEASE_CONTRACT_FILE_NAME} nor mj-app.json was found in ${resolvedDir}`],
    };
}

function loadStandaloneWithManifestCrossCheck(
    standalonePath: string,
    appManifestPath: string,
): ReleaseContractValidationResult {
    const rawRead = readJsonObjectStrict(standalonePath);
    if (!rawRead.Ok || !rawRead.Value) {
        return {
            Success: false,
            SourcePath: standalonePath,
            SourceKind: 'mj-release.json',
            Errors: [rawRead.Error ?? `Could not parse ${standalonePath}`],
        };
    }

    // Standalone mj-release.json must be self-contained and valid against schemas/mj-release.schema.json.
    const validated = ValidateReleaseContractObject(rawRead.Value);
    if (!validated.Success || !validated.Contract) {
        return { ...validated, SourcePath: standalonePath, SourceKind: 'mj-release.json' };
    }

    if (existsSync(appManifestPath)) {
        const siblingRead = readJsonObjectStrict(appManifestPath);
        if (siblingRead.Ok && siblingRead.Value) {
            const consistencyErrors = checkIdentityConsistency(validated.Contract, siblingRead.Value, 'mj-release.json');
            if (consistencyErrors.length > 0) {
                return { Success: false, SourcePath: standalonePath, SourceKind: 'mj-release.json', Errors: consistencyErrors };
            }
        }
    }
    return { ...validated, SourcePath: standalonePath, SourceKind: 'mj-release.json' };
}

function loadEmbeddedFromAppManifest(appManifestPath: string): ReleaseContractValidationResult {
    const manifestObj = readJsonObjectStrict(appManifestPath);
    if (!manifestObj.Ok || !manifestObj.Value) {
        return {
            Success: false,
            SourcePath: appManifestPath,
            SourceKind: 'mj-app.json',
            Errors: [manifestObj.Error ?? `Could not parse ${appManifestPath}`],
        };
    }
    const rawRelease = manifestObj.Value['release'];
    if (rawRelease === undefined) {
        return {
            Success: false,
            SourcePath: appManifestPath,
            SourceKind: 'mj-app.json',
            Errors: [`${appManifestPath} does not declare a "release" contract block and no ${RELEASE_CONTRACT_FILE_NAME} exists.`],
        };
    }
    if (!isPlainObject(rawRelease)) {
        return {
            Success: false,
            SourcePath: appManifestPath,
            SourceKind: 'mj-app.json',
            Errors: ['release: must be an object'],
        };
    }

    const inherited = buildInheritedContractCandidate(rawRelease, manifestObj.Value);
    const validated = ValidateReleaseContractObject(inherited);
    if (!validated.Success || !validated.Contract) {
        return { ...validated, SourcePath: appManifestPath, SourceKind: 'mj-app.json' };
    }

    const consistencyErrors = checkIdentityConsistency(validated.Contract, manifestObj.Value, 'release');
    if (consistencyErrors.length > 0) {
        return { Success: false, SourcePath: appManifestPath, SourceKind: 'mj-app.json', Errors: consistencyErrors };
    }
    return { ...validated, SourcePath: appManifestPath, SourceKind: 'mj-app.json' };
}

function buildInheritedContractCandidate(
    rawRelease: Record<string, unknown>,
    manifest: Record<string, unknown>,
): Record<string, unknown> {
    const candidate: Record<string, unknown> = { ...rawRelease };
    if (candidate['repoType'] === undefined) {
        candidate['repoType'] = 'open-app';
    }
    if (candidate['appName'] === undefined) {
        const inheritedName = extractManifestAppName(manifest);
        if (inheritedName) {
            candidate['appName'] = inheritedName;
        }
    }
    if (candidate['schema'] === undefined) {
        const inheritedSchema = extractManifestSchemaName(manifest);
        if (inheritedSchema) {
            candidate['schema'] = inheritedSchema;
        }
    }
    if (candidate['topoDependencies'] === undefined) {
        candidate['topoDependencies'] = [];
    }
    return candidate;
}

function checkIdentityConsistency(
    contract: MjReleaseContract,
    manifest: Record<string, unknown>,
    prefix: string,
): string[] {
    const errors: string[] = [];
    const manifestName = extractManifestAppName(manifest);
    if (manifestName && contract.appName && contract.appName !== manifestName) {
        errors.push(`${prefix}.appName ("${contract.appName}") must match mj-app.json name ("${manifestName}")`);
    }
    const manifestSchema = extractManifestSchemaName(manifest);
    if (manifestSchema && contract.schema && contract.schema !== manifestSchema) {
        errors.push(`${prefix}.schema ("${contract.schema}") must match mj-app.json schema.name ("${manifestSchema}")`);
    }
    return errors;
}

function extractManifestAppName(manifest: Record<string, unknown>): string | undefined {
    return typeof manifest['name'] === 'string' && manifest['name'].length > 0 ? manifest['name'] : undefined;
}

function extractManifestSchemaName(manifest: Record<string, unknown>): string | undefined {
    const schemaBlock = manifest['schema'];
    if (isPlainObject(schemaBlock) && typeof schemaBlock['name'] === 'string' && schemaBlock['name'].length > 0) {
        return schemaBlock['name'];
    }
    return undefined;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
    return value !== null && typeof value === 'object' && !Array.isArray(value);
}

interface JsonObjectReadResult {
    Ok: boolean;
    Value?: Record<string, unknown>;
    Error?: string;
}

function readJsonObjectStrict(filePath: string): JsonObjectReadResult {
    try {
        const parsed: unknown = JSON.parse(readFileSync(filePath, 'utf8'));
        if (!isPlainObject(parsed)) {
            return { Ok: false, Error: `Invalid JSON root in ${filePath}: expected an object` };
        }
        return { Ok: true, Value: parsed };
    } catch (error: unknown) {
        const message = error instanceof Error ? error.message : String(error);
        return { Ok: false, Error: `Could not parse ${filePath}: ${message}` };
    }
}

function formatZodIssues(error: z.ZodError): string[] {
    return error.issues.map((issue) => {
        const location = issue.path.join('.');
        return location ? `${location}: ${issue.message}` : issue.message;
    });
}
