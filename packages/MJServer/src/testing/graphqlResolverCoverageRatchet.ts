/**
 * @fileoverview Schema-driven GraphQL resolver coverage ratchet.
 *
 * Scans all `*Resolver.ts` files under `packages/MJServer/src/resolvers/` (and optionally
 * a live GraphQL introspection JSON schema) with zero external runtime dependencies, and
 * validates them against the versioned `resolver-coverage-manifest.json`.
 *
 * Fails closed if:
 *   - Any `*Resolver.ts` file on disk is absent from the manifest (enforces 81/81 coverage).
 *   - Any `@Query`, `@Mutation`, or `@Subscription` operation is missing from the manifest
 *     or stale in the manifest.
 *   - Any operation's `resolverFile` or `kind` drifts from source.
 *   - Any operation lacks `itTestIds` (happy-path + test linkage).
 *   - Any operation lacks `authNegativeCovered: true` without an explicit, justified
 *     `publicAllowlist` entry (`category` + non-empty `justification`).
 *   - When an introspection schema payload is provided, any root operation field (outside
 *     optional exclusions and `__*` meta-fields) is missing from the manifest.
 *
 * @module @memberjunction/server/testing/graphqlResolverCoverageRatchet
 */

import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

export type GraphQLOperationKind = 'Query' | 'Mutation' | 'Subscription';

export type PublicAllowlistCategory =
    | 'public'
    | 'introspection'
    | 'preauth-guest'
    | 'self-service-public';

export interface PublicAllowlistEntry {
    category: PublicAllowlistCategory; // case-violation-ok-legacy-back-compat: JSON manifest wire format specified in RF-MJ-2
    justification: string; // case-violation-ok-legacy-back-compat: JSON manifest wire format specified in RF-MJ-2
}

export interface ResolverOperationRecord {
    ResolverFile: string;
    OperationName: string;
    Kind: GraphQLOperationKind;
    MethodName: string;
    HasPublicDirective: boolean;
    HasRequireSystemUserDirective: boolean;
}

export interface ManifestOperationEntry {
    resolverFile: string; // case-violation-ok-legacy-back-compat: JSON manifest wire format specified in RF-MJ-2
    kind: GraphQLOperationKind; // case-violation-ok-legacy-back-compat: JSON manifest wire format specified in RF-MJ-2
    itTestIds: string[]; // case-violation-ok-legacy-back-compat: JSON manifest wire format specified in RF-MJ-2
    authNegativeCovered: boolean; // case-violation-ok-legacy-back-compat: JSON manifest wire format specified in RF-MJ-2
    publicAllowlist?: PublicAllowlistEntry; // case-violation-ok-legacy-back-compat: JSON manifest wire format specified in RF-MJ-2
    notes?: string; // case-violation-ok-legacy-back-compat: JSON manifest wire format specified in RF-MJ-2
}

export interface ResolverCoverageManifest {
    schemaVersion: number; // case-violation-ok-legacy-back-compat: JSON manifest wire format specified in RF-MJ-2
    resolverDirectory: string; // case-violation-ok-legacy-back-compat: JSON manifest wire format specified in RF-MJ-2
    resolverFileCount: number; // case-violation-ok-legacy-back-compat: JSON manifest wire format specified in RF-MJ-2
    operationCount: number; // case-violation-ok-legacy-back-compat: JSON manifest wire format specified in RF-MJ-2
    operations: Record<string, ManifestOperationEntry>; // case-violation-ok-legacy-back-compat: JSON manifest wire format specified in RF-MJ-2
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
    | 'MISSING_TEST_IDS'
    | 'MISSING_AUTH_NEGATIVE'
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
    AllowlistedPublicCount: number;
    SchemaOperationCount: number;
    Violations: CoverageViolation[];
}

export interface EvaluateResolverCoverageInput {
    ResolverFiles: string[];
    Operations: ResolverOperationRecord[];
    Manifest: ResolverCoverageManifest;
    IntrospectionOps?: SchemaOperationRecord[];
    ExcludeSchemaPattern?: RegExp;
}

const VALID_KINDS: ReadonlySet<string> = new Set<GraphQLOperationKind>([
    'Query',
    'Mutation',
    'Subscription',
]);

const VALID_ALLOWLIST_CATEGORIES: ReadonlySet<string> = new Set<PublicAllowlistCategory>([
    'public',
    'introspection',
    'preauth-guest',
    'self-service-public',
]);

const SUPPORTED_MANIFEST_VERSION = 1;
/** Minimum characters required for a public-allowlist justification so entries cannot be placeholder tokens (e.g. "ok", "n/a"). */
const MIN_ALLOWLIST_JUSTIFICATION_LENGTH = 12;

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

/**
 * Replaces comments, regex literal bodies, and string literal contents with whitespace
 * (preserving newlines and character offsets).
 */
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
                if (c === '[') {
                    inCharClass = true;
                } else if (c === ']') {
                    inCharClass = false;
                } else if (c === '/' && !inCharClass) {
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
        if (ch === '(') {
            depth++;
        } else if (ch === ')') {
            depth--;
            if (depth === 0) {
                return i;
            }
        }
    }
    return -1;
}

function extractCustomOperationName(rawArgs: string, maskedArgs: string): string | null {
    const keyMatch = /[{,]\s*name\s*:\s*(['"])/.exec(maskedArgs);
    if (!keyMatch) {
        return null;
    }
    const quote = keyMatch[1];
    const startIdx = keyMatch.index + keyMatch[0].length;
    const endIdx = rawArgs.indexOf(quote, startIdx);
    if (endIdx === -1) {
        return null;
    }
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
export function ScanResolverSource(resolverFile: string, source: string): ResolverOperationRecord[] {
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
        if (openParen === -1) {
            continue;
        }
        const closeParen = findMatchingParen(masked, openParen);
        if (closeParen === -1) {
            continue;
        }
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

        // Group contiguous decorators belonging to the same method declaration.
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
export function ScanResolversDirectory(resolversDir: string): {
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
        operations.push(...ScanResolverSource(file, source));
    }

    return { ResolverFiles: resolverFiles, Operations: operations };
}

/**
 * Extracts all root Query, Mutation, and Subscription fields from a GraphQL introspection payload.
 * Accepts `{ data: { __schema } }`, `{ __schema }`, or a raw `__schema` object.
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
        if (!root.typeName) {
            continue;
        }
        const rootType = typeMap.get(root.typeName);
        if (!rootType || !Array.isArray(rootType.fields)) {
            continue;
        }
        for (const field of rootType.fields) {
            if (!field || !isNonEmptyString(field.name) || field.name.startsWith('__')) {
                continue;
            }
            out.push({ OperationName: field.name, Kind: root.kind });
        }
    }

    return out;
}

/**
 * Loads and parses a resolver coverage manifest JSON file.
 */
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
    return true;
}

/**
 * Evaluates resolver source operations (and optional introspection schema fields)
 * against the coverage manifest. Fails closed on every missing, stale, mismatched,
 * untested, or un-allowlisted operation.
 */
export function EvaluateResolverCoverage(input: EvaluateResolverCoverageInput): CoverageRatchetResult {
    const {
        ResolverFiles: resolverFiles,
        Operations: operations,
        Manifest: manifest,
        IntrospectionOps: introspectionOps,
        ExcludeSchemaPattern: excludeSchemaPattern,
    } = input;
    const violations: CoverageViolation[] = [];

    const validShape = validateManifestShape(manifest, violations);
    if (!validShape) {
        return {
            Ok: false,
            ResolverFileCount: resolverFiles.length,
            CoveredResolverFileCount: 0,
            OperationCount: operations.length,
            ManifestOperationCount: 0,
            AllowlistedPublicCount: 0,
            SchemaOperationCount: introspectionOps?.length ?? 0,
            Violations: violations,
        };
    }

    const discoveredByName = new Map<string, ResolverOperationRecord>();
    for (const op of operations) {
        const key = `${op.Kind}:${op.OperationName}`;
        if (discoveredByName.has(key)) {
            const existing = discoveredByName.get(key)!;
            violations.push({
                Code: 'DUPLICATE_OPERATION',
                OperationName: op.OperationName,
                ResolverFile: op.ResolverFile,
                Message: `Duplicate ${op.Kind} operation "${op.OperationName}" found in ${existing.ResolverFile} and ${op.ResolverFile}.`,
            });
            continue;
        }
        discoveredByName.set(key, op);
    }

    const manifestEntries = Object.entries(manifest.operations);
    const manifestByName = new Map<string, ManifestOperationEntry>();
    const coveredFiles = new Set<string>();
    let allowlistedPublicCount = 0;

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
        manifestByName.set(`${entry.kind}:${opName}`, entry);
        if (isNonEmptyString(entry.resolverFile)) {
            coveredFiles.add(entry.resolverFile);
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

        if (!Array.isArray(entry.itTestIds) || entry.itTestIds.filter(isNonEmptyString).length === 0) {
            violations.push({
                Code: 'MISSING_TEST_IDS',
                OperationName: opName,
                ResolverFile: entry.resolverFile,
                Message: `Operation "${opName}" (${entry.resolverFile}) must list at least one test ID in itTestIds.`,
            });
        }

        if (entry.authNegativeCovered !== true && !hasValidAllowlist) {
            violations.push({
                Code: 'MISSING_AUTH_NEGATIVE',
                OperationName: opName,
                ResolverFile: entry.resolverFile,
                Message: `Operation "${opName}" (${entry.resolverFile}) must set authNegativeCovered: true or provide a justified publicAllowlist.`,
            });
        }
    }

    // Verify every discovered resolver file is accounted for (enforces 81/81).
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
        const entry = manifestByName.get(key);
        if (!entry) {
            violations.push({
                Code: 'MISSING_OPERATION',
                OperationName: op.OperationName,
                ResolverFile: op.ResolverFile,
                Message: `Undocumented ${op.Kind} operation "${op.OperationName}" in ${op.ResolverFile} is missing from the coverage manifest.`,
            });
            continue;
        }
        if (entry.resolverFile !== op.ResolverFile || entry.kind !== op.Kind) {
            violations.push({
                Code: 'METADATA_MISMATCH',
                OperationName: op.OperationName,
                ResolverFile: op.ResolverFile,
                Message: `Operation "${op.OperationName}" metadata mismatch: source has (${op.ResolverFile}, ${op.Kind}), manifest has (${entry.resolverFile}, ${entry.kind}).`,
            });
        }
    }

    // Verify no stale manifest operations remain.
    for (const [opName, entry] of manifestEntries) {
        const key = `${entry.kind}:${opName}`;
        if (!discoveredByName.has(key)) {
            violations.push({
                Code: 'STALE_OPERATION',
                OperationName: opName,
                ResolverFile: entry.resolverFile,
                Message: `Stale manifest entry "${opName}" (${entry.kind} in ${entry.resolverFile}) was not found in resolver sources.`,
            });
        }
    }

    // Verify summary counts match reality to prevent silent manifest drift.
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

    // Verify live introspection schema operations when supplied.
    let checkedSchemaOps = 0;
    if (introspectionOps) {
        for (const schemaOp of introspectionOps) {
            if (excludeSchemaPattern && excludeSchemaPattern.test(schemaOp.OperationName)) {
                continue;
            }
            checkedSchemaOps++;
            const key = `${schemaOp.Kind}:${schemaOp.OperationName}`;
            if (!manifestByName.has(key)) {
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
        AllowlistedPublicCount: allowlistedPublicCount,
        SchemaOperationCount: checkedSchemaOps,
        Violations: violations,
    };
}

/**
 * Formats a concise human-readable report for CLI or test diagnostics.
 */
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
            `(${result.AllowlistedPublicCount} public-allowlisted)${schemaSuffix}.`
        );
    }

    const lines = [
        `GraphQL resolver coverage ratchet FAILED (${result.Violations.length} violation${result.Violations.length === 1 ? '' : 's'}):`,
        ...result.Violations.map((v) => `  - [${v.Code}] ${v.Message}`),
    ];
    return lines.join('\n');
}
