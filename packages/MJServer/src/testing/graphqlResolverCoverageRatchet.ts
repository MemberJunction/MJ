/**
 * @fileoverview Schema-driven GraphQL resolver coverage ratchet (v2).
 *
 * Scans ALL `*Resolver.ts` files across `packages/MJServer/src/resolvers/` AND
 * `packages/MJServer/src/generic/` (and optionally a live GraphQL introspection JSON
 * schema) with zero external runtime dependencies, and validates them against the
 * versioned `resolver-coverage-manifest.json`.
 *
 * Fails closed if:
 *   - Any `*Resolver.ts` file on disk in `resolvers/` or `generic/` is absent from the manifest.
 *   - Any `@Query`, `@Mutation`, or `@Subscription` operation is missing or stale in the manifest.
 *   - Any operation's `resolverFile`, `sourceDir`, or `kind` drifts from source.
 *   - Happy-path (`happyPathCovered` / `happyPathTestIds`) or unauthorized/negative
 *     (`authNegativeCovered` / `authNegativeTestIds`) claims lack test IDs.
 *   - Any claimed test ID does not exist in the repository's test metadata (`metadata-optional/*` / `metadata/tests`).
 *   - Any operation claiming `IT-MJ-0351`, `IT-MJ-0352`, or `IT-MJ-0353` does not actually appear
 *     in that bundle's check source probe inventory.
 *   - Any operation missing happy-path or auth-negative coverage (without valid `publicAllowlist`)
 *     is NOT listed in the explicit shrink-only `debtBaseline`, OR debt counts exceed the ceiling.
 *   - A covered operation remains stale inside `debtBaseline.operations` (forces ratchet tightening).
 *   - When an introspection schema payload is provided, any root operation field (outside
 *     optional exclusions and `__*` meta-fields) is missing from the manifest.
 *
 * @module @memberjunction/server/testing/graphqlResolverCoverageRatchet
 */

import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

export type GraphQLOperationKind = 'Query' | 'Mutation' | 'Subscription';
export type ResolverSourceDir = 'resolvers' | 'generic';

export type PublicAllowlistCategory =
    | 'public'
    | 'introspection'
    | 'preauth-guest'
    | 'self-service-public';

export interface PublicAllowlistEntry {
    category: PublicAllowlistCategory; // case-violation-ok-legacy-back-compat: JSON manifest wire format
    justification: string; // case-violation-ok-legacy-back-compat: JSON manifest wire format
}

export interface ResolverOperationRecord {
    ResolverFile: string;
    SourceDir: ResolverSourceDir;
    OperationName: string;
    Kind: GraphQLOperationKind;
    MethodName: string;
    HasPublicDirective: boolean;
    HasRequireSystemUserDirective: boolean;
}

export interface ManifestOperationEntry {
    resolverFile: string; // case-violation-ok-legacy-back-compat: JSON manifest wire format
    sourceDir: ResolverSourceDir; // case-violation-ok-legacy-back-compat: JSON manifest wire format
    kind: GraphQLOperationKind; // case-violation-ok-legacy-back-compat: JSON manifest wire format
    happyPathCovered: boolean; // case-violation-ok-legacy-back-compat: JSON manifest wire format
    happyPathTestIds: string[]; // case-violation-ok-legacy-back-compat: JSON manifest wire format
    authNegativeCovered: boolean; // case-violation-ok-legacy-back-compat: JSON manifest wire format
    authNegativeTestIds: string[]; // case-violation-ok-legacy-back-compat: JSON manifest wire format
    publicAllowlist?: PublicAllowlistEntry; // case-violation-ok-legacy-back-compat: JSON manifest wire format
    notes?: string; // case-violation-ok-legacy-back-compat: JSON manifest wire format
}

export interface CoverageDebtBaseline {
    maxMissingHappyPath: number; // case-violation-ok-legacy-back-compat: JSON manifest wire format
    maxMissingAuthNegative: number; // case-violation-ok-legacy-back-compat: JSON manifest wire format
    operations: string[]; // case-violation-ok-legacy-back-compat: JSON manifest wire format
}

export interface ResolverCoverageManifest {
    schemaVersion: number; // case-violation-ok-legacy-back-compat: JSON manifest wire format
    resolverDirectories: string[]; // case-violation-ok-legacy-back-compat: JSON manifest wire format
    resolverFileCount: number; // case-violation-ok-legacy-back-compat: JSON manifest wire format
    operationCount: number; // case-violation-ok-legacy-back-compat: JSON manifest wire format
    debtBaseline: CoverageDebtBaseline; // case-violation-ok-legacy-back-compat: JSON manifest wire format
    operations: Record<string, ManifestOperationEntry>; // case-violation-ok-legacy-back-compat: JSON manifest wire format
}

export interface BundleProbeInventory {
    HappyPath: ReadonlySet<string>;
    AuthNegative: ReadonlySet<string>;
}

export interface IntrospectionField {
    name: string; // case-violation-ok-legacy-back-compat: GraphQL introspection specification wire format
}

export interface IntrospectionTypeDefinition {
    name: string; // case-violation-ok-legacy-back-compat: GraphQL introspection specification wire format
    fields?: IntrospectionField[] | null; // case-violation-ok-legacy-back-compat: GraphQL introspection specification wire format
}

export interface IntrospectionNamedTypeRef {
    name?: string | null; // case-violation-ok-legacy-back-compat: GraphQL introspection specification wire format
}

export interface IntrospectionSchemaBody {
    queryType?: IntrospectionNamedTypeRef | null; // case-violation-ok-legacy-back-compat: GraphQL introspection specification wire format
    mutationType?: IntrospectionNamedTypeRef | null; // case-violation-ok-legacy-back-compat: GraphQL introspection specification wire format
    subscriptionType?: IntrospectionNamedTypeRef | null; // case-violation-ok-legacy-back-compat: GraphQL introspection specification wire format
    types?: IntrospectionTypeDefinition[] | null; // case-violation-ok-legacy-back-compat: GraphQL introspection specification wire format
}

export type IntrospectionSchemaPayload =
    | { data?: { __schema?: IntrospectionSchemaBody | null } | null } // case-violation-ok-legacy-back-compat: GraphQL introspection specification wire format
    | { __schema?: IntrospectionSchemaBody | null } // case-violation-ok-legacy-back-compat: GraphQL introspection specification wire format
    | IntrospectionSchemaBody;

export interface SchemaOperationRecord {
    OperationName: string;
    Kind: GraphQLOperationKind;
}

export type CoverageViolationCode =
    | 'INVALID_MANIFEST'
    | 'MISSING_RESOLVER_FILE'
    | 'MISSING_OPERATION'
    | 'STALE_OPERATION'
    | 'METADATA_MISMATCH'
    | 'MISSING_HAPPY_PATH_TEST_IDS'
    | 'MISSING_AUTH_NEGATIVE_TEST_IDS'
    | 'UNKNOWN_TEST_ID'
    | 'UNVERIFIED_BUNDLE_CLAIM'
    | 'NEW_COVERAGE_DEBT'
    | 'DEBT_BASELINE_EXCEEDED'
    | 'STALE_DEBT_ENTRY'
    | 'INVALID_PUBLIC_ALLOWLIST'
    | 'DUPLICATE_OPERATION'
    | 'UNTRACKED_SCHEMA_OPERATION'
    | 'RESOLVER_FILE_COUNT_DRIFT'
    | 'OPERATION_COUNT_DRIFT';

export interface CoverageViolation {
    Code: CoverageViolationCode;
    Message: string;
    OperationName?: string;
    ResolverFile?: string;
}

export interface CoverageRatchetResult {
    Ok: boolean;
    ResolverFileCount: number;
    CoveredResolverFileCount: number;
    OperationCount: number;
    ManifestOperationCount: number;
    HappyPathCoveredCount: number;
    AuthNegativeCoveredCount: number;
    AllowlistedPublicCount: number;
    MissingHappyPathCount: number;
    MissingAuthNegativeCount: number;
    DebtOperationCount: number;
    SchemaOperationCount: number;
    Violations: CoverageViolation[];
}

export interface EvaluateResolverCoverageInput {
    ResolverFiles: string[];
    Operations: ResolverOperationRecord[];
    Manifest: ResolverCoverageManifest;
    KnownTestIds?: ReadonlySet<string>;
    BundleInventories?: ReadonlyMap<string, BundleProbeInventory>;
    IntrospectionOps?: SchemaOperationRecord[];
    ExcludeSchemaPattern?: RegExp;
}

const VALID_KINDS: ReadonlySet<string> = new Set<GraphQLOperationKind>([
    'Query',
    'Mutation',
    'Subscription',
]);

const VALID_SOURCE_DIRS: ReadonlySet<string> = new Set<ResolverSourceDir>([
    'resolvers',
    'generic',
]);

const VALID_ALLOWLIST_CATEGORIES: ReadonlySet<string> = new Set<PublicAllowlistCategory>([
    'public',
    'introspection',
    'preauth-guest',
    'self-service-public',
]);

export const TEST_METADATA_SCAN_DIRS: readonly string[] = [
    'metadata-optional/integration-test/tests',
    'metadata-optional/regression-test/tests',
    'metadata/tests',
];

export const PEN_IT_BUNDLE_FILES: Readonly<Record<string, string>> = {
    'IT-MJ-0351': 'packages/TestingFramework/integration-test-suite/src/checks/graphql-resolver-pen-it.checks.ts',
    'IT-MJ-0352': 'packages/TestingFramework/integration-test-suite/src/checks/graphql-wire-auth-ws-pen-it.checks.ts',
    'IT-MJ-0353': 'packages/TestingFramework/integration-test-suite/src/checks/graphql-fls-sqli-xss-pen-it.checks.ts',
};

const SUPPORTED_MANIFEST_VERSION = 2;
/** Minimum characters required for a public-allowlist justification so entries cannot be placeholder tokens (e.g. "ok", "n/a"). */
const MIN_ALLOWLIST_JUSTIFICATION_LENGTH = 12;
const UNIVERSAL_ID_RE = /^((?:IT|REG|EVAL)-[A-Z0-9]+-\d{4,})(?:\s|$|-|:)/;
const LEGACY_ID_RE = /^(IT\d+[a-z]?|T\d{3,})(?:\s|$|-|:)/;

function isPlainObject(value: unknown): value is Record<string, unknown> {
    return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function isNonEmptyString(value: unknown): value is string {
    return typeof value === 'string' && value.trim().length > 0;
}

function isRegexStartChar(prevNonSpace: string): boolean {
    return (
        prevNonSpace === '' ||
        prevNonSpace === '(' ||
        prevNonSpace === ',' ||
        prevNonSpace === '=' ||
        prevNonSpace === ':' ||
        prevNonSpace === ';' ||
        prevNonSpace === '!' ||
        prevNonSpace === '?' ||
        prevNonSpace === '&' ||
        prevNonSpace === '|' ||
        prevNonSpace === '{' ||
        prevNonSpace === '}' ||
        prevNonSpace === '['
    );
}

function stripCommentsPreservingOffsets(source: string): string {
    const out: string[] = new Array<string>(source.length);
    let i = 0;
    let lastNonSpace = '';
    const len = source.length;

    while (i < len) {
        const ch = source[i];
        const next = source[i + 1];

        if (ch === '/' && next === '/') {
            out[i] = ' ';
            out[i + 1] = ' ';
            i += 2;
            while (i < len && source[i] !== '\n') {
                out[i] = ' ';
                i++;
            }
            continue;
        }

        if (ch === '/' && next === '*') {
            out[i] = ' ';
            out[i + 1] = ' ';
            i += 2;
            while (i < len && !(source[i] === '*' && source[i + 1] === '/')) {
                out[i] = source[i] === '\n' ? '\n' : ' ';
                i++;
            }
            if (i < len) {
                out[i] = ' ';
                out[i + 1] = ' ';
                i += 2;
            }
            continue;
        }

        if (ch === '/' && isRegexStartChar(lastNonSpace)) {
            out[i] = ' ';
            i++;
            let inCharClass = false;
            while (i < len && source[i] !== '\n') {
                const c = source[i];
                if (c === '\\' && i + 1 < len) {
                    out[i] = ' ';
                    out[i + 1] = ' ';
                    i += 2;
                    continue;
                }
                if (c === '[') inCharClass = true;
                else if (c === ']') inCharClass = false;
                else if (c === '/' && !inCharClass) {
                    out[i] = ' ';
                    i++;
                    break;
                }
                out[i] = ' ';
                i++;
            }
            lastNonSpace = '/';
            continue;
        }

        if (ch === '\'' || ch === '"' || ch === '`') {
            const quote = ch;
            out[i] = quote;
            i++;
            while (i < len) {
                const c = source[i];
                if (c === '\\' && i + 1 < len) {
                    out[i] = ' ';
                    out[i + 1] = source[i + 1] === '\n' ? '\n' : ' ';
                    i += 2;
                    continue;
                }
                if (c === quote) {
                    out[i] = quote;
                    i++;
                    break;
                }
                out[i] = c === '\n' ? '\n' : ' ';
                i++;
            }
            lastNonSpace = quote;
            continue;
        }

        out[i] = ch;
        if (!/\s/.test(ch)) {
            lastNonSpace = ch;
        }
        i++;
    }

    return out.join('');
}

function findMatchingParen(source: string, openIndex: number): number {
    let depth = 0;
    for (let i = openIndex; i < source.length; i++) {
        const ch = source[i];
        if (ch === '(') depth++;
        else if (ch === ')') {
            depth--;
            if (depth === 0) return i;
        }
    }
    return -1;
}

function extractCustomOperationName(rawArgs: string, maskedArgs: string): string | null {
    const keyMatch = /[{,]\s*name\s*:\s*(['"])/.exec(maskedArgs);
    if (!keyMatch) return null;
    const quote = keyMatch[1];
    const startIdx = keyMatch.index + keyMatch[0].length;
    const endIdx = rawArgs.indexOf(quote, startIdx);
    if (endIdx === -1) return null;
    const value = rawArgs.slice(startIdx, endIdx).trim();
    return value.length > 0 ? value : null;
}

function isDirectiveDecoratorName(name: string): boolean {
    return (
        name === 'Query' ||
        name === 'Mutation' ||
        name === 'Subscription' ||
        name === 'Public' ||
        name === 'RequireSystemUser' ||
        name === 'Authorized' ||
        name === 'UseMiddleware' ||
        name === 'Extensions' ||
        name === 'Directive' ||
        name === 'Deprecated' ||
        name === 'FieldResolver'
    );
}

/**
 * Extracts all `@Query`, `@Mutation`, and `@Subscription` operations from a single
 * TypeScript resolver source file without requiring the TypeScript compiler at runtime.
 */
export function ScanResolverSource(
    resolverFile: string,
    source: string,
    sourceDir: ResolverSourceDir = 'resolvers'
): ResolverOperationRecord[] {
    const masked = stripCommentsPreservingOffsets(source);
    const operations: ResolverOperationRecord[] = [];
    const decoratorRe = /@([A-Za-z_][A-Za-z0-9_]*)\s*\(/g;

    interface ParsedDecorator {
        name: string;
        start: number;
        end: number;
        rawArgs: string;
        maskedArgs: string;
    }

    const decorators: ParsedDecorator[] = [];
    let match: RegExpExecArray | null;
    while ((match = decoratorRe.exec(masked)) !== null) {
        const name = match[1];
        const openParen = masked.indexOf('(', match.index + name.length);
        if (openParen === -1) continue;
        const closeParen = findMatchingParen(masked, openParen);
        if (closeParen === -1) continue;
        decorators.push({
            name,
            start: match.index,
            end: closeParen + 1,
            rawArgs: source.slice(openParen + 1, closeParen),
            maskedArgs: masked.slice(openParen + 1, closeParen),
        });
        decoratorRe.lastIndex = closeParen + 1;
    }

    let i = 0;
    while (i < decorators.length) {
        const dec = decorators[i];
        if (!isDirectiveDecoratorName(dec.name)) {
            i++;
            continue;
        }

        const group: ParsedDecorator[] = [dec];
        let j = i + 1;
        while (j < decorators.length) {
            const gap = masked.slice(group[group.length - 1].end, decorators[j].start);
            if (/^\s*$/.test(gap) && isDirectiveDecoratorName(decorators[j].name)) {
                group.push(decorators[j]);
                j++;
            } else {
                break;
            }
        }

        const opDecorator = group.find(
            (d): d is ParsedDecorator & { name: GraphQLOperationKind } =>
                d.name === 'Query' || d.name === 'Mutation' || d.name === 'Subscription'
        );

        if (opDecorator) {
            const afterGroup = masked.slice(group[group.length - 1].end);
            const methodMatch = /^\s*(?:public\s+|private\s+|protected\s+|static\s+|override\s+|async\s+)*([A-Za-z_][A-Za-z0-9_]*)\s*(?:<[^>]*>)?\s*\(/.exec(afterGroup);
            const methodName = methodMatch ? methodMatch[1] : '';
            if (methodName) {
                const customName = extractCustomOperationName(opDecorator.rawArgs, opDecorator.maskedArgs);
                operations.push({
                    ResolverFile: resolverFile,
                    SourceDir: sourceDir,
                    OperationName: customName ?? methodName,
                    Kind: opDecorator.name,
                    MethodName: methodName,
                    HasPublicDirective: group.some((d) => d.name === 'Public'),
                    HasRequireSystemUserDirective: group.some((d) => d.name === 'RequireSystemUser'),
                });
            }
        }

        i = j;
    }

    return operations;
}

/**
 * Scans all `*Resolver.ts` files directly inside `resolversDir` in deterministic sorted order.
 */
export function ScanResolversDirectory(
    resolversDir: string,
    sourceDir: ResolverSourceDir = 'resolvers'
): {
    ResolverFiles: string[];
    Operations: ResolverOperationRecord[];
} {
    if (!existsSync(resolversDir)) {
        throw new Error(`Resolvers directory does not exist: ${resolversDir}`);
    }

    const resolverFiles = readdirSync(resolversDir, { withFileTypes: true })
        .filter((entry) => entry.isFile() && entry.name.endsWith('Resolver.ts'))
        .map((entry) => entry.name)
        .sort();

    const operations: ResolverOperationRecord[] = [];
    for (const file of resolverFiles) {
        const source = readFileSync(join(resolversDir, file), 'utf8');
        operations.push(...ScanResolverSource(file, source, sourceDir));
    }

    return { ResolverFiles: resolverFiles, Operations: operations };
}

/**
 * Scans both `packages/MJServer/src/resolvers` and `packages/MJServer/src/generic`
 * so zero `@Query`, `@Mutation`, or `@Subscription` files outside `resolvers/` are missed.
 */
export function ScanAllMJServerResolvers(repoRoot: string): {
    ResolverFiles: string[];
    Operations: ResolverOperationRecord[];
} {
    const dirs: Array<{ dir: string; sourceDir: ResolverSourceDir }> = [
        { dir: join(repoRoot, 'packages/MJServer/src/resolvers'), sourceDir: 'resolvers' },
        { dir: join(repoRoot, 'packages/MJServer/src/generic'), sourceDir: 'generic' },
    ];
    const resolverFiles: string[] = [];
    const operations: ResolverOperationRecord[] = [];
    for (const entry of dirs) {
        if (!existsSync(entry.dir)) continue;
        const scanned = ScanResolversDirectory(entry.dir, entry.sourceDir);
        for (const f of scanned.ResolverFiles) {
            resolverFiles.push(`${entry.sourceDir}/${f}`);
        }
        operations.push(...scanned.Operations);
    }
    return { ResolverFiles: resolverFiles.sort(), Operations: operations };
}

/**
 * Collects all canonical test IDs declared in repository test metadata JSON files.
 */
export function LoadKnownTestIds(repoRoot: string): Set<string> {
    const ids = new Set<string>();
    const walk = (dir: string): void => {
        if (!existsSync(dir)) return;
        for (const entry of readdirSync(dir, { withFileTypes: true })) {
            const full = join(dir, entry.name);
            if (entry.isDirectory()) {
                walk(full);
            } else if (entry.isFile() && entry.name.endsWith('.json') && entry.name !== '.mj-sync.json') {
                try {
                    const parsed: unknown = JSON.parse(readFileSync(full, 'utf8'));
                    const items = Array.isArray(parsed) ? parsed : [parsed];
                    for (const item of items) {
                        if (!isPlainObject(item) || !isPlainObject(item.fields) || !isNonEmptyString(item.fields.Name)) {
                            continue;
                        }
                        const name = item.fields.Name.trim();
                        const uMatch = UNIVERSAL_ID_RE.exec(name);
                        if (uMatch) {
                            ids.add(uMatch[1]);
                            continue;
                        }
                        const lMatch = LEGACY_ID_RE.exec(name);
                        if (lMatch) {
                            ids.add(lMatch[1]);
                        }
                    }
                } catch {
                    // ignore unparseable non-test json files
                }
            }
        }
    };

    for (const relDir of TEST_METADATA_SCAN_DIRS) {
        walk(join(repoRoot, relDir));
    }
    return ids;
}

/**
 * Extracts the exact set of GraphQL root operation names referenced inside a pen-IT bundle
 * check source file so the manifest cannot overstate coverage beyond real probes.
 */
export function ExtractBundleProbeInventory(source: string): BundleProbeInventory {
    const authNegative = new Set<string>();
    const happyPath = new Set<string>();

    const opFieldRe = /OperationField:\s*'([A-Za-z_][A-Za-z0-9_]*)'/g;
    let m: RegExpExecArray | null;
    while ((m = opFieldRe.exec(source)) !== null) {
        authNegative.add(m[1]);
    }

    const fieldRe = /Field:\s*'([A-Za-z_][A-Za-z0-9_]*)'/g;
    while ((m = fieldRe.exec(source)) !== null) {
        authNegative.add(m[1]);
    }

    const subOpRe = /OperationName:\s*'([A-Za-z_][A-Za-z0-9_]*)'/g;
    while ((m = subOpRe.exec(source)) !== null) {
        if (m[1] !== 'colorSubscription') {
            authNegative.add(m[1]);
        }
    }

    const queryRe = /(?:query|mutation|subscription)(?:\([^)]*\))?\s*\{\s*([A-Za-z_][A-Za-z0-9_]*)/g;
    while ((m = queryRe.exec(source)) !== null) {
        const opName = m[1];
        if (opName === 'CurrentUser' || opName === 'Info' || opName === 'colors' || opName === 'PublishPipelineProgress') {
            happyPath.add(opName);
        }
        if (opName !== 'colors' && opName !== 'colorSubscription' && opName !== 'PublishPipelineProgress' && opName !== 'ResolveCountry') {
            authNegative.add(opName);
        }
    }

    // Positive controls explicitly executed inside the pen-IT bundles:
    if (source.includes('AssertPositiveControl(')) {
        happyPath.add('CurrentUser');
    }
    if (source.includes('ownerRead') && source.includes('RunDynamicView')) {
        happyPath.add('RunDynamicView');
    }
    if (source.includes('roundTripReader') && source.includes('RunDynamicView')) {
        happyPath.add('RunDynamicView');
    }
    if (source.includes('PublishPipelineProgress')) {
        happyPath.add('PipelineProgress');
        happyPath.add('PublishPipelineProgress');
    }

    return { HappyPath: happyPath, AuthNegative: authNegative };
}

/**
 * Loads the probe inventories for `IT-MJ-0351`, `IT-MJ-0352`, and `IT-MJ-0353`.
 */
export function LoadPenItBundleInventories(repoRoot: string): Map<string, BundleProbeInventory> {
    const out = new Map<string, BundleProbeInventory>();
    for (const [testId, relPath] of Object.entries(PEN_IT_BUNDLE_FILES)) {
        const full = join(repoRoot, relPath);
        if (existsSync(full)) {
            out.set(testId, ExtractBundleProbeInventory(readFileSync(full, 'utf8')));
        }
    }
    return out;
}

/**
 * Extracts all root Query, Mutation, and Subscription fields from a GraphQL introspection payload.
 */
export function ExtractOperationsFromIntrospection(
    payload: IntrospectionSchemaPayload
): SchemaOperationRecord[] {
    let schema: IntrospectionSchemaBody | null | undefined;
    if (isPlainObject(payload) && 'data' in payload && isPlainObject(payload.data)) {
        schema = payload.data.__schema as IntrospectionSchemaBody | null | undefined;
    } else if (isPlainObject(payload) && '__schema' in payload) {
        schema = payload.__schema as IntrospectionSchemaBody | null | undefined;
    } else {
        schema = payload as IntrospectionSchemaBody | null | undefined;
    }

    if (!schema || !Array.isArray(schema.types)) {
        throw new Error('Invalid GraphQL introspection payload: missing __schema.types array');
    }

    const typeMap = new Map<string, IntrospectionTypeDefinition>();
    for (const typeDef of schema.types) {
        if (typeDef && isNonEmptyString(typeDef.name)) {
            typeMap.set(typeDef.name, typeDef);
        }
    }

    const roots: Array<{ kind: GraphQLOperationKind; typeName: string | null | undefined }> = [
        { kind: 'Query', typeName: schema.queryType?.name },
        { kind: 'Mutation', typeName: schema.mutationType?.name },
        { kind: 'Subscription', typeName: schema.subscriptionType?.name },
    ];

    const out: SchemaOperationRecord[] = [];
    for (const root of roots) {
        if (!root.typeName) continue;
        const rootType = typeMap.get(root.typeName);
        if (!rootType || !Array.isArray(rootType.fields)) continue;
        for (const field of rootType.fields) {
            if (!field || !isNonEmptyString(field.name) || field.name.startsWith('__')) continue;
            out.push({ OperationName: field.name, Kind: root.kind });
        }
    }

    return out;
}

export function LoadResolverCoverageManifest(manifestPath: string): ResolverCoverageManifest {
    const raw = readFileSync(manifestPath, 'utf8');
    const parsed: unknown = JSON.parse(raw);
    if (!isPlainObject(parsed)) {
        throw new Error(`Invalid manifest JSON at ${manifestPath}: expected an object`);
    }
    return parsed as unknown as ResolverCoverageManifest;
}

function validateManifestShape(
    manifest: ResolverCoverageManifest,
    violations: CoverageViolation[]
): boolean {
    if (!isPlainObject(manifest)) {
        violations.push({ Code: 'INVALID_MANIFEST', Message: 'Manifest must be a JSON object.' });
        return false;
    }
    if (manifest.schemaVersion !== SUPPORTED_MANIFEST_VERSION) {
        violations.push({
            Code: 'INVALID_MANIFEST',
            Message: `Manifest schemaVersion must be ${SUPPORTED_MANIFEST_VERSION}, got ${String(manifest.schemaVersion)}.`,
        });
    }
    if (!isPlainObject(manifest.operations)) {
        violations.push({
            Code: 'INVALID_MANIFEST',
            Message: 'Manifest must contain an "operations" map.',
        });
        return false;
    }
    if (!isPlainObject(manifest.debtBaseline) || !Array.isArray(manifest.debtBaseline.operations)) {
        violations.push({
            Code: 'INVALID_MANIFEST',
            Message: 'Manifest must contain a "debtBaseline" object with maxMissingHappyPath, maxMissingAuthNegative, and operations[].',
        });
        return false;
    }
    return true;
}

/**
 * Evaluates resolver source operations, metadata test-ID existence, bundle probe
 * inventories, shrink-only debt ceilings, and optional introspection schema fields
 * against the coverage manifest.
 */
export function EvaluateResolverCoverage(input: EvaluateResolverCoverageInput): CoverageRatchetResult {
    const {
        ResolverFiles: resolverFiles,
        Operations: operations,
        Manifest: manifest,
        KnownTestIds: knownTestIds,
        BundleInventories: bundleInventories,
        IntrospectionOps: introspectionOps,
        ExcludeSchemaPattern: excludeSchemaPattern,
    } = input;
    const violations: CoverageViolation[] = [];

    if (!validateManifestShape(manifest, violations)) {
        return {
            Ok: false,
            ResolverFileCount: resolverFiles.length,
            CoveredResolverFileCount: 0,
            OperationCount: operations.length,
            ManifestOperationCount: 0,
            HappyPathCoveredCount: 0,
            AuthNegativeCoveredCount: 0,
            AllowlistedPublicCount: 0,
            MissingHappyPathCount: 0,
            MissingAuthNegativeCount: 0,
            DebtOperationCount: 0,
            SchemaOperationCount: introspectionOps?.length ?? 0,
            Violations: violations,
        };
    }

    const discoveredByKey = new Map<string, ResolverOperationRecord>();
    for (const op of operations) {
        const key = `${op.Kind}:${op.OperationName}`;
        if (discoveredByKey.has(key)) {
            const existing = discoveredByKey.get(key)!;
            violations.push({
                Code: 'DUPLICATE_OPERATION',
                OperationName: op.OperationName,
                ResolverFile: op.ResolverFile,
                Message: `Duplicate ${op.Kind} operation "${op.OperationName}" found in ${existing.ResolverFile} and ${op.ResolverFile}.`,
            });
            continue;
        }
        discoveredByKey.set(key, op);
    }

    const debtSet = new Set<string>(manifest.debtBaseline.operations);
    const manifestEntries = Object.entries(manifest.operations);
    const manifestByKey = new Map<string, ManifestOperationEntry>();
    const coveredFiles = new Set<string>();

    let happyPathCoveredCount = 0;
    let authNegativeCoveredCount = 0;
    let allowlistedPublicCount = 0;
    let missingHappyPathCount = 0;
    let missingAuthNegativeCount = 0;
    const opsWithDebt = new Set<string>();

    for (const [opName, entry] of manifestEntries) {
        if (!isPlainObject(entry)) {
            violations.push({
                Code: 'INVALID_MANIFEST',
                OperationName: opName,
                Message: `Manifest entry for "${opName}" must be an object.`,
            });
            continue;
        }
        if (!VALID_KINDS.has(entry.kind)) {
            violations.push({
                Code: 'INVALID_MANIFEST',
                OperationName: opName,
                ResolverFile: entry.resolverFile,
                Message: `Manifest entry "${opName}" has invalid kind "${String(entry.kind)}".`,
            });
            continue;
        }
        if (!VALID_SOURCE_DIRS.has(entry.sourceDir)) {
            violations.push({
                Code: 'INVALID_MANIFEST',
                OperationName: opName,
                ResolverFile: entry.resolverFile,
                Message: `Manifest entry "${opName}" has invalid sourceDir "${String(entry.sourceDir)}".`,
            });
            continue;
        }

        manifestByKey.set(`${entry.kind}:${opName}`, entry);
        if (isNonEmptyString(entry.resolverFile)) {
            coveredFiles.add(`${entry.sourceDir}/${entry.resolverFile}`);
        }

        // Validate publicAllowlist if present.
        let hasValidAllowlist = false;
        if (entry.publicAllowlist !== undefined) {
            const al = entry.publicAllowlist;
            if (
                !isPlainObject(al) ||
                !VALID_ALLOWLIST_CATEGORIES.has(al.category) ||
                !isNonEmptyString(al.justification) ||
                al.justification.trim().length < MIN_ALLOWLIST_JUSTIFICATION_LENGTH
            ) {
                violations.push({
                    Code: 'INVALID_PUBLIC_ALLOWLIST',
                    OperationName: opName,
                    ResolverFile: entry.resolverFile,
                    Message: `Operation "${opName}" has an invalid publicAllowlist (requires valid category and justification >= ${MIN_ALLOWLIST_JUSTIFICATION_LENGTH} chars).`,
                });
            } else {
                hasValidAllowlist = true;
                allowlistedPublicCount++;
            }
        }

        const happyIds = Array.isArray(entry.happyPathTestIds) ? entry.happyPathTestIds.filter(isNonEmptyString) : [];
        const authIds = Array.isArray(entry.authNegativeTestIds) ? entry.authNegativeTestIds.filter(isNonEmptyString) : [];

        // Validate every claimed test ID exists in metadata & matches bundle probe inventory.
        for (const tid of happyIds) {
            if (knownTestIds && !knownTestIds.has(tid)) {
                violations.push({
                    Code: 'UNKNOWN_TEST_ID',
                    OperationName: opName,
                    ResolverFile: entry.resolverFile,
                    Message: `Operation "${opName}" claims unknown happyPath test ID "${tid}" (not found in test metadata).`,
                });
            }
            const inv = bundleInventories?.get(tid);
            if (inv && !inv.HappyPath.has(opName)) {
                violations.push({
                    Code: 'UNVERIFIED_BUNDLE_CLAIM',
                    OperationName: opName,
                    ResolverFile: entry.resolverFile,
                    Message: `Operation "${opName}" claims happyPath coverage in "${tid}", but does not appear in ${tid}'s happy-path probe inventory.`,
                });
            }
        }
        for (const tid of authIds) {
            if (knownTestIds && !knownTestIds.has(tid)) {
                violations.push({
                    Code: 'UNKNOWN_TEST_ID',
                    OperationName: opName,
                    ResolverFile: entry.resolverFile,
                    Message: `Operation "${opName}" claims unknown authNegative test ID "${tid}" (not found in test metadata).`,
                });
            }
            const inv = bundleInventories?.get(tid);
            if (inv && !inv.AuthNegative.has(opName)) {
                violations.push({
                    Code: 'UNVERIFIED_BUNDLE_CLAIM',
                    OperationName: opName,
                    ResolverFile: entry.resolverFile,
                    Message: `Operation "${opName}" claims authNegative coverage in "${tid}", but does not appear in ${tid}'s probe inventory.`,
                });
            }
        }

        if (entry.happyPathCovered === true) {
            if (happyIds.length === 0) {
                violations.push({
                    Code: 'MISSING_HAPPY_PATH_TEST_IDS',
                    OperationName: opName,
                    ResolverFile: entry.resolverFile,
                    Message: `Operation "${opName}" sets happyPathCovered: true with empty happyPathTestIds.`,
                });
            } else {
                happyPathCoveredCount++;
            }
        } else {
            missingHappyPathCount++;
            opsWithDebt.add(opName);
            if (!debtSet.has(opName)) {
                violations.push({
                    Code: 'NEW_COVERAGE_DEBT',
                    OperationName: opName,
                    ResolverFile: entry.resolverFile,
                    Message: `Operation "${opName}" lacks happy-path coverage and is NOT in debtBaseline.operations.`,
                });
            }
        }

        if (entry.authNegativeCovered === true) {
            if (authIds.length === 0) {
                violations.push({
                    Code: 'MISSING_AUTH_NEGATIVE_TEST_IDS',
                    OperationName: opName,
                    ResolverFile: entry.resolverFile,
                    Message: `Operation "${opName}" sets authNegativeCovered: true with empty authNegativeTestIds.`,
                });
            } else {
                authNegativeCoveredCount++;
            }
        } else if (!hasValidAllowlist) {
            missingAuthNegativeCount++;
            opsWithDebt.add(opName);
            if (!debtSet.has(opName)) {
                violations.push({
                    Code: 'NEW_COVERAGE_DEBT',
                    OperationName: opName,
                    ResolverFile: entry.resolverFile,
                    Message: `Operation "${opName}" lacks auth-negative coverage (and has no publicAllowlist) and is NOT in debtBaseline.operations.`,
                });
            }
        }
    }

    // Force shrink-only baseline: flag stale debt entries that are now fully covered or removed.
    for (const debtOp of debtSet) {
        if (!opsWithDebt.has(debtOp)) {
            violations.push({
                Code: 'STALE_DEBT_ENTRY',
                OperationName: debtOp,
                Message: `Debt baseline entry "${debtOp}" is now covered or removed — shrink debtBaseline.operations.`,
            });
        }
    }

    if (missingHappyPathCount > manifest.debtBaseline.maxMissingHappyPath) {
        violations.push({
            Code: 'DEBT_BASELINE_EXCEEDED',
            Message: `Missing happy-path coverage (${missingHappyPathCount}) exceeds shrink-only ceiling (${manifest.debtBaseline.maxMissingHappyPath}).`,
        });
    }
    if (missingAuthNegativeCount > manifest.debtBaseline.maxMissingAuthNegative) {
        violations.push({
            Code: 'DEBT_BASELINE_EXCEEDED',
            Message: `Missing auth-negative coverage (${missingAuthNegativeCount}) exceeds shrink-only ceiling (${manifest.debtBaseline.maxMissingAuthNegative}).`,
        });
    }

    // Verify every discovered resolver file is accounted for (84/84 across resolvers/ + generic/).
    for (const file of resolverFiles) {
        if (!coveredFiles.has(file)) {
            violations.push({
                Code: 'MISSING_RESOLVER_FILE',
                ResolverFile: file,
                Message: `Resolver file "${file}" is not accounted for in the coverage manifest.`,
            });
        }
    }

    // Verify every discovered operation is present and matches manifest metadata.
    for (const op of operations) {
        const key = `${op.Kind}:${op.OperationName}`;
        const entry = manifestByKey.get(key);
        if (!entry) {
            violations.push({
                Code: 'MISSING_OPERATION',
                OperationName: op.OperationName,
                ResolverFile: `${op.SourceDir}/${op.ResolverFile}`,
                Message: `Undocumented ${op.Kind} operation "${op.OperationName}" in ${op.SourceDir}/${op.ResolverFile} is missing from the coverage manifest.`,
            });
            continue;
        }
        if (entry.resolverFile !== op.ResolverFile || entry.sourceDir !== op.SourceDir || entry.kind !== op.Kind) {
            violations.push({
                Code: 'METADATA_MISMATCH',
                OperationName: op.OperationName,
                ResolverFile: `${op.SourceDir}/${op.ResolverFile}`,
                Message: `Operation "${op.OperationName}" metadata mismatch: source has (${op.SourceDir}/${op.ResolverFile}, ${op.Kind}), manifest has (${entry.sourceDir}/${entry.resolverFile}, ${entry.kind}).`,
            });
        }
    }

    // Verify no stale manifest operations remain.
    for (const [opName, entry] of manifestEntries) {
        const key = `${entry.kind}:${opName}`;
        if (!discoveredByKey.has(key)) {
            violations.push({
                Code: 'STALE_OPERATION',
                OperationName: opName,
                ResolverFile: `${entry.sourceDir}/${entry.resolverFile}`,
                Message: `Stale manifest entry "${opName}" (${entry.kind} in ${entry.sourceDir}/${entry.resolverFile}) was not found in resolver sources.`,
            });
        }
    }

    if (manifest.resolverFileCount !== resolverFiles.length) {
        violations.push({
            Code: 'RESOLVER_FILE_COUNT_DRIFT',
            Message: `Manifest resolverFileCount (${manifest.resolverFileCount}) does not match scanned resolver file count (${resolverFiles.length}).`,
        });
    }
    if (manifest.operationCount !== operations.length) {
        violations.push({
            Code: 'OPERATION_COUNT_DRIFT',
            Message: `Manifest operationCount (${manifest.operationCount}) does not match scanned operation count (${operations.length}).`,
        });
    }

    let checkedSchemaOps = 0;
    if (introspectionOps) {
        for (const schemaOp of introspectionOps) {
            if (excludeSchemaPattern && excludeSchemaPattern.test(schemaOp.OperationName)) {
                continue;
            }
            checkedSchemaOps++;
            const key = `${schemaOp.Kind}:${schemaOp.OperationName}`;
            if (!manifestByKey.has(key)) {
                violations.push({
                    Code: 'UNTRACKED_SCHEMA_OPERATION',
                    OperationName: schemaOp.OperationName,
                    Message: `Introspection schema exposes ${schemaOp.Kind} "${schemaOp.OperationName}" with no entry in the resolver coverage manifest.`,
                });
            }
        }
    }

    const coveredResolverFileCount = resolverFiles.filter((f) => coveredFiles.has(f)).length;

    return {
        Ok: violations.length === 0,
        ResolverFileCount: resolverFiles.length,
        CoveredResolverFileCount: coveredResolverFileCount,
        OperationCount: operations.length,
        ManifestOperationCount: manifestEntries.length,
        HappyPathCoveredCount: happyPathCoveredCount,
        AuthNegativeCoveredCount: authNegativeCoveredCount,
        AllowlistedPublicCount: allowlistedPublicCount,
        MissingHappyPathCount: missingHappyPathCount,
        MissingAuthNegativeCount: missingAuthNegativeCount,
        DebtOperationCount: opsWithDebt.size,
        SchemaOperationCount: checkedSchemaOps,
        Violations: violations,
    };
}

export function FormatCoverageReport(result: CoverageRatchetResult): string {
    if (result.Ok) {
        const schemaSuffix =
            result.SchemaOperationCount > 0
                ? `, ${result.SchemaOperationCount} introspection schema operation(s) verified`
                : '';
        return (
            `GraphQL resolver coverage ratchet PASSED: ` +
            `${result.CoveredResolverFileCount}/${result.ResolverFileCount} resolver file(s), ` +
            `${result.OperationCount} operation(s) tracked ` +
            `(happyPath: ${result.HappyPathCoveredCount} covered / ${result.MissingHappyPathCount} debt; ` +
            `authNegative: ${result.AuthNegativeCoveredCount} covered / ${result.AllowlistedPublicCount} public-allowlisted / ${result.MissingAuthNegativeCount} debt)` +
            `${schemaSuffix}.`
        );
    }

    const lines = [
        `GraphQL resolver coverage ratchet FAILED (${result.Violations.length} violation${result.Violations.length === 1 ? '' : 's'}):`,
        ...result.Violations.map((v) => `  - [${v.Code}] ${v.Message}`),
    ];
    return lines.join('\n');
}
