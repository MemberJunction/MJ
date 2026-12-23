#!/usr/bin/env node
/**
 * Schema-driven GraphQL resolver coverage ratchet CLI.
 *
 * Pure Node ESM with zero external dependencies. Mirrors the scanner and evaluation
 * rules in `packages/MJServer/src/testing/graphqlResolverCoverageRatchet.ts` so CI can
 * run this gate directly without compiling the workspace first.
 *
 * Usage:
 *   node .github/scripts/check-graphql-resolver-coverage.mjs \
 *     [--root <dir>] \
 *     [--resolvers <path>] \
 *     [--manifest <path>] \
 *     [--schema <introspection.json>] \
 *     [--exclude-schema-pattern <regex>] \
 *     [--json]
 */

import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const DEFAULT_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
export const DEFAULT_RESOLVERS_REL = 'packages/MJServer/src/resolvers';
export const DEFAULT_MANIFEST_REL = 'packages/MJServer/src/testing/resolver-coverage-manifest.json';

const VALID_KINDS = new Set(['Query', 'Mutation', 'Subscription']);
const VALID_ALLOWLIST_CATEGORIES = new Set([
    'public',
    'introspection',
    'preauth-guest',
    'self-service-public',
]);
const SUPPORTED_MANIFEST_VERSION = 1;
const MIN_ALLOWLIST_JUSTIFICATION_LENGTH = 12;

function isPlainObject(value) {
    return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function isNonEmptyString(value) {
    return typeof value === 'string' && value.trim().length > 0;
}

function isRegexStartChar(prevNonSpace) {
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

function stripCommentsPreservingOffsets(source) {
    const out = new Array(source.length);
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

function findMatchingParen(source, openIndex) {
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

function extractCustomOperationName(rawArgs, maskedArgs) {
    const keyMatch = /[{,]\s*name\s*:\s*(['"])/.exec(maskedArgs);
    if (!keyMatch) return null;
    const quote = keyMatch[1];
    const startIdx = keyMatch.index + keyMatch[0].length;
    const endIdx = rawArgs.indexOf(quote, startIdx);
    if (endIdx === -1) return null;
    const value = rawArgs.slice(startIdx, endIdx).trim();
    return value.length > 0 ? value : null;
}

function isDirectiveDecoratorName(name) {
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
 * Extracts all `@Query`, `@Mutation`, and `@Subscription` operations from a resolver source file.
 */
export function scanResolverSource(resolverFile, source) {
    const masked = stripCommentsPreservingOffsets(source);
    const operations = [];
    const decoratorRe = /@([A-Za-z_][A-Za-z0-9_]*)\s*\(/g;

    const decorators = [];
    let match;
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
        const group = [dec];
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

        const opDecorator = group.find((d) => VALID_KINDS.has(d.name));
        if (opDecorator) {
            const afterGroup = masked.slice(group[group.length - 1].end);
            const methodMatch = /^\s*(?:public\s+|private\s+|protected\s+|static\s+|override\s+|async\s+)*([A-Za-z_][A-Za-z0-9_]*)\s*(?:<[^>]*>)?\s*\(/.exec(afterGroup);
            const methodName = methodMatch ? methodMatch[1] : '';
            if (methodName) {
                const customName = extractCustomOperationName(opDecorator.rawArgs, opDecorator.maskedArgs);
                operations.push({
                    resolverFile,
                    operationName: customName ?? methodName,
                    kind: opDecorator.name,
                    methodName,
                    hasPublicDirective: group.some((d) => d.name === 'Public'),
                    hasRequireSystemUserDirective: group.some((d) => d.name === 'RequireSystemUser'),
                });
            }
        }

        i = j;
    }

    return operations;
}

/**
 * Scans all `*Resolver.ts` files directly inside `resolversDir` in sorted order.
 */
export function scanResolversDirectory(resolversDir) {
    if (!existsSync(resolversDir)) {
        throw new Error(`Resolvers directory does not exist: ${resolversDir}`);
    }
    const resolverFiles = readdirSync(resolversDir, { withFileTypes: true })
        .filter((entry) => entry.isFile() && entry.name.endsWith('Resolver.ts'))
        .map((entry) => entry.name)
        .sort();

    const operations = [];
    for (const file of resolverFiles) {
        const source = readFileSync(join(resolversDir, file), 'utf8');
        operations.push(...scanResolverSource(file, source));
    }
    return { resolverFiles, operations };
}

/**
 * Extracts root Query/Mutation/Subscription fields from GraphQL introspection JSON.
 */
export function extractOperationsFromIntrospection(payload) {
    let schema;
    if (isPlainObject(payload) && isPlainObject(payload.data)) {
        schema = payload.data.__schema;
    } else if (isPlainObject(payload) && '__schema' in payload) {
        schema = payload.__schema;
    } else {
        schema = payload;
    }

    if (!isPlainObject(schema) || !Array.isArray(schema.types)) {
        throw new Error('Invalid GraphQL introspection payload: missing __schema.types array');
    }

    const typeMap = new Map();
    for (const typeDef of schema.types) {
        if (isPlainObject(typeDef) && isNonEmptyString(typeDef.name)) {
            typeMap.set(typeDef.name, typeDef);
        }
    }

    const roots = [
        { kind: 'Query', typeName: schema.queryType?.name },
        { kind: 'Mutation', typeName: schema.mutationType?.name },
        { kind: 'Subscription', typeName: schema.subscriptionType?.name },
    ];

    const out = [];
    for (const root of roots) {
        if (!root.typeName) continue;
        const rootType = typeMap.get(root.typeName);
        if (!rootType || !Array.isArray(rootType.fields)) continue;
        for (const field of rootType.fields) {
            if (!isPlainObject(field) || !isNonEmptyString(field.name) || field.name.startsWith('__')) continue;
            out.push({ operationName: field.name, kind: root.kind });
        }
    }
    return out;
}

/**
 * Evaluates resolver source operations (and optional introspection JSON operations)
 * against the coverage manifest, failing closed on any gap or drift.
 */
export function evaluateResolverCoverage({
    resolverFiles,
    operations,
    manifest,
    introspectionOps = undefined,
    excludeSchemaPattern = undefined,
}) {
    const violations = [];

    if (!isPlainObject(manifest) || !isPlainObject(manifest.operations)) {
        violations.push({ code: 'INVALID_MANIFEST', message: 'Manifest must be an object with an "operations" map.' });
        return {
            ok: false,
            resolverFileCount: resolverFiles.length,
            coveredResolverFileCount: 0,
            operationCount: operations.length,
            manifestOperationCount: 0,
            allowlistedPublicCount: 0,
            schemaOperationCount: introspectionOps?.length ?? 0,
            violations,
        };
    }

    if (manifest.schemaVersion !== SUPPORTED_MANIFEST_VERSION) {
        violations.push({
            code: 'INVALID_MANIFEST',
            message: `Manifest schemaVersion must be ${SUPPORTED_MANIFEST_VERSION}, got ${String(manifest.schemaVersion)}.`,
        });
    }

    const discoveredByKey = new Map();
    for (const op of operations) {
        const key = `${op.kind}:${op.operationName}`;
        if (discoveredByKey.has(key)) {
            const existing = discoveredByKey.get(key);
            violations.push({
                code: 'DUPLICATE_OPERATION',
                operationName: op.operationName,
                resolverFile: op.resolverFile,
                message: `Duplicate ${op.kind} operation "${op.operationName}" found in ${existing.resolverFile} and ${op.resolverFile}.`,
            });
            continue;
        }
        discoveredByKey.set(key, op);
    }

    const manifestEntries = Object.entries(manifest.operations);
    const manifestByKey = new Map();
    const coveredFiles = new Set();
    let allowlistedPublicCount = 0;

    for (const [opName, entry] of manifestEntries) {
        if (!isPlainObject(entry)) {
            violations.push({
                code: 'INVALID_MANIFEST',
                operationName: opName,
                message: `Manifest entry for "${opName}" must be an object.`,
            });
            continue;
        }
        if (!VALID_KINDS.has(entry.kind)) {
            violations.push({
                code: 'INVALID_MANIFEST',
                operationName: opName,
                resolverFile: entry.resolverFile,
                message: `Manifest entry "${opName}" has invalid kind "${String(entry.kind)}".`,
            });
            continue;
        }
        manifestByKey.set(`${entry.kind}:${opName}`, entry);
        if (isNonEmptyString(entry.resolverFile)) {
            coveredFiles.add(entry.resolverFile);
        }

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
                    code: 'INVALID_PUBLIC_ALLOWLIST',
                    operationName: opName,
                    resolverFile: entry.resolverFile,
                    message: `Operation "${opName}" has an invalid publicAllowlist (requires valid category and justification >= ${MIN_ALLOWLIST_JUSTIFICATION_LENGTH} chars).`,
                });
            } else {
                hasValidAllowlist = true;
                allowlistedPublicCount++;
            }
        }

        if (!Array.isArray(entry.itTestIds) || entry.itTestIds.filter(isNonEmptyString).length === 0) {
            violations.push({
                code: 'MISSING_TEST_IDS',
                operationName: opName,
                resolverFile: entry.resolverFile,
                message: `Operation "${opName}" (${entry.resolverFile}) must list at least one test ID in itTestIds.`,
            });
        }

        if (entry.authNegativeCovered !== true && !hasValidAllowlist) {
            violations.push({
                code: 'MISSING_AUTH_NEGATIVE',
                operationName: opName,
                resolverFile: entry.resolverFile,
                message: `Operation "${opName}" (${entry.resolverFile}) must set authNegativeCovered: true or provide a justified publicAllowlist.`,
            });
        }
    }

    for (const file of resolverFiles) {
        if (!coveredFiles.has(file)) {
            violations.push({
                code: 'MISSING_RESOLVER_FILE',
                resolverFile: file,
                message: `Resolver file "${file}" is not accounted for in the coverage manifest.`,
            });
        }
    }

    for (const op of operations) {
        const key = `${op.kind}:${op.operationName}`;
        const entry = manifestByKey.get(key);
        if (!entry) {
            violations.push({
                code: 'MISSING_OPERATION',
                operationName: op.operationName,
                resolverFile: op.resolverFile,
                message: `Undocumented ${op.kind} operation "${op.operationName}" in ${op.resolverFile} is missing from the coverage manifest.`,
            });
            continue;
        }
        if (entry.resolverFile !== op.resolverFile || entry.kind !== op.kind) {
            violations.push({
                code: 'METADATA_MISMATCH',
                operationName: op.operationName,
                resolverFile: op.resolverFile,
                message: `Operation "${op.operationName}" metadata mismatch: source has (${op.resolverFile}, ${op.kind}), manifest has (${entry.resolverFile}, ${entry.kind}).`,
            });
        }
    }

    for (const [opName, entry] of manifestEntries) {
        const key = `${entry.kind}:${opName}`;
        if (!discoveredByKey.has(key)) {
            violations.push({
                code: 'STALE_OPERATION',
                operationName: opName,
                resolverFile: entry.resolverFile,
                message: `Stale manifest entry "${opName}" (${entry.kind} in ${entry.resolverFile}) was not found in resolver sources.`,
            });
        }
    }

    if (manifest.resolverFileCount !== resolverFiles.length) {
        violations.push({
            code: 'RESOLVER_FILE_COUNT_DRIFT',
            message: `Manifest resolverFileCount (${manifest.resolverFileCount}) does not match scanned resolver file count (${resolverFiles.length}).`,
        });
    }
    if (manifest.operationCount !== operations.length) {
        violations.push({
            code: 'OPERATION_COUNT_DRIFT',
            message: `Manifest operationCount (${manifest.operationCount}) does not match scanned operation count (${operations.length}).`,
        });
    }

    let checkedSchemaOps = 0;
    if (introspectionOps) {
        for (const schemaOp of introspectionOps) {
            if (excludeSchemaPattern && excludeSchemaPattern.test(schemaOp.operationName)) {
                continue;
            }
            checkedSchemaOps++;
            const key = `${schemaOp.kind}:${schemaOp.operationName}`;
            if (!manifestByKey.has(key)) {
                violations.push({
                    code: 'UNTRACKED_SCHEMA_OPERATION',
                    operationName: schemaOp.operationName,
                    message: `Introspection schema exposes ${schemaOp.kind} "${schemaOp.operationName}" with no entry in the resolver coverage manifest.`,
                });
            }
        }
    }

    const coveredResolverFileCount = resolverFiles.filter((f) => coveredFiles.has(f)).length;
    return {
        ok: violations.length === 0,
        resolverFileCount: resolverFiles.length,
        coveredResolverFileCount,
        operationCount: operations.length,
        manifestOperationCount: manifestEntries.length,
        allowlistedPublicCount,
        schemaOperationCount: checkedSchemaOps,
        violations,
    };
}

export function checkResolverCoverage({
    rootDir = DEFAULT_ROOT,
    resolversPath = undefined,
    manifestPath = undefined,
    schemaPath = undefined,
    excludeSchemaPattern = undefined,
} = {}) {
    const resolvedResolversDir = resolversPath ? resolve(resolversPath) : join(rootDir, DEFAULT_RESOLVERS_REL);
    const resolvedManifestPath = manifestPath ? resolve(manifestPath) : join(rootDir, DEFAULT_MANIFEST_REL);

    const { resolverFiles, operations } = scanResolversDirectory(resolvedResolversDir);
    const manifest = JSON.parse(readFileSync(resolvedManifestPath, 'utf8'));
    const introspectionOps = schemaPath
        ? extractOperationsFromIntrospection(JSON.parse(readFileSync(resolve(schemaPath), 'utf8')))
        : undefined;
    const excludeRegex = excludeSchemaPattern ? new RegExp(excludeSchemaPattern) : undefined;

    return evaluateResolverCoverage({
        resolverFiles,
        operations,
        manifest,
        introspectionOps,
        excludeSchemaPattern: excludeRegex,
    });
}

function parseArgs(argv) {
    let rootDir = DEFAULT_ROOT;
    let resolversPath = undefined;
    let manifestPath = undefined;
    let schemaPath = undefined;
    let excludeSchemaPattern = undefined;
    let json = false;

    for (let i = 0; i < argv.length; i++) {
        const arg = argv[i];
        if (arg === '--root' && argv[i + 1]) {
            rootDir = resolve(argv[++i]);
        } else if (arg === '--resolvers' && argv[i + 1]) {
            resolversPath = resolve(argv[++i]);
        } else if (arg === '--manifest' && argv[i + 1]) {
            manifestPath = resolve(argv[++i]);
        } else if (arg === '--schema' && argv[i + 1]) {
            schemaPath = resolve(argv[++i]);
        } else if (arg === '--exclude-schema-pattern' && argv[i + 1]) {
            excludeSchemaPattern = argv[++i];
        } else if (arg === '--json') {
            json = true;
        } else {
            throw new Error(`Unknown or incomplete argument: ${arg}`);
        }
    }

    return { rootDir, resolversPath, manifestPath, schemaPath, excludeSchemaPattern, json };
}

function main() {
    let opts;
    try {
        opts = parseArgs(process.argv.slice(2));
    } catch (err) {
        console.error(err instanceof Error ? err.message : String(err));
        process.exit(2);
    }

    let result;
    try {
        result = checkResolverCoverage(opts);
    } catch (err) {
        console.error(`check:resolver-coverage failed: ${err instanceof Error ? err.message : String(err)}`);
        process.exit(1);
    }

    if (opts.json) {
        console.log(JSON.stringify(result, null, 2));
    } else if (result.ok) {
        const schemaSuffix = result.schemaOperationCount > 0
            ? `, ${result.schemaOperationCount} introspection schema operation(s) verified`
            : '';
        console.log(
            `check:resolver-coverage passed: ${result.coveredResolverFileCount}/${result.resolverFileCount} resolver file(s), ${result.operationCount} operation(s) tracked (${result.allowlistedPublicCount} public-allowlisted)${schemaSuffix}.`
        );
    } else {
        console.error(`check:resolver-coverage failed (${result.violations.length} violation${result.violations.length === 1 ? '' : 's'}):`);
        for (const v of result.violations) {
            console.error(`  - [${v.code}] ${v.message}`);
        }
    }

    if (!result.ok) {
        process.exit(1);
    }
}

const isEntryPoint = process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href;
if (isEntryPoint) {
    main();
}
