#!/usr/bin/env node
/**
 * Schema-driven GraphQL resolver coverage ratchet CLI (v2).
 *
 * Pure Node ESM with zero external dependencies. Mirrors the scanner and evaluation
 * rules in `packages/MJServer/src/testing/graphqlResolverCoverageRatchet.ts` so CI can
 * run this gate directly without compiling the workspace first.
 *
 * Scans BOTH `packages/MJServer/src/resolvers` AND `packages/MJServer/src/generic`,
 * verifies every claimed test ID exists in test metadata, verifies every claim against
 * `IT-MJ-0351..0353` actually appears in that bundle's probe inventory, tracks happy-path
 * and auth-negative coverage separately, and enforces a shrink-only debt baseline.
 */

import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const DEFAULT_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
export const DEFAULT_RESOLVERS_REL = 'packages/MJServer/src/resolvers';
export const DEFAULT_GENERIC_REL = 'packages/MJServer/src/generic';
export const DEFAULT_MANIFEST_REL = 'packages/MJServer/src/testing/resolver-coverage-manifest.json';

export const TEST_METADATA_SCAN_DIRS = [
    'metadata-optional/integration-test/tests',
    'metadata-optional/regression-test/tests',
    'metadata/tests',
];

export const PEN_IT_BUNDLE_FILES = {
    'IT-MJ-0351': 'packages/TestingFramework/integration-test-suite/src/checks/graphql-resolver-pen-it.checks.ts',
    'IT-MJ-0352': 'packages/TestingFramework/integration-test-suite/src/checks/graphql-wire-auth-ws-pen-it.checks.ts',
    'IT-MJ-0353': 'packages/TestingFramework/integration-test-suite/src/checks/graphql-fls-sqli-xss-pen-it.checks.ts',
};

const VALID_KINDS = new Set(['Query', 'Mutation', 'Subscription']);
const VALID_SOURCE_DIRS = new Set(['resolvers', 'generic']);
const VALID_ALLOWLIST_CATEGORIES = new Set([
    'public',
    'introspection',
    'preauth-guest',
    'self-service-public',
]);
const SUPPORTED_MANIFEST_VERSION = 2;
const MIN_ALLOWLIST_JUSTIFICATION_LENGTH = 12;
const UNIVERSAL_ID_RE = /^((?:IT|REG|EVAL)-[A-Z0-9]+-\d{4,})(?:\s|$|-|:)/;
const LEGACY_ID_RE = /^(IT\d+[a-z]?|T\d{3,})(?:\s|$|-|:)/;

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

export function scanResolverSource(resolverFile, source, sourceDir = 'resolvers') {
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
                    sourceDir,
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

export function scanResolversDirectory(resolversDir, sourceDir = 'resolvers') {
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
        operations.push(...scanResolverSource(file, source, sourceDir));
    }
    return { resolverFiles, operations };
}

export function scanAllMJServerResolvers(rootDir) {
    const dirs = [
        { dir: join(rootDir, DEFAULT_RESOLVERS_REL), sourceDir: 'resolvers' },
        { dir: join(rootDir, DEFAULT_GENERIC_REL), sourceDir: 'generic' },
    ];
    const resolverFiles = [];
    const operations = [];
    for (const entry of dirs) {
        if (!existsSync(entry.dir)) continue;
        const scanned = scanResolversDirectory(entry.dir, entry.sourceDir);
        for (const f of scanned.resolverFiles) {
            resolverFiles.push(`${entry.sourceDir}/${f}`);
        }
        operations.push(...scanned.operations);
    }
    return { resolverFiles: resolverFiles.sort(), operations };
}

export function loadKnownTestIds(rootDir) {
    const ids = new Set();
    const walk = (dir) => {
        if (!existsSync(dir)) return;
        for (const entry of readdirSync(dir, { withFileTypes: true })) {
            const full = join(dir, entry.name);
            if (entry.isDirectory()) {
                walk(full);
            } else if (entry.isFile() && entry.name.endsWith('.json') && entry.name !== '.mj-sync.json') {
                try {
                    const parsed = JSON.parse(readFileSync(full, 'utf8'));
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
        walk(join(rootDir, relDir));
    }
    return ids;
}

export function extractBundleProbeInventory(source) {
    const authNegative = new Set();
    const happyPath = new Set();

    const opFieldRe = /OperationField:\s*'([A-Za-z_][A-Za-z0-9_]*)'/g;
    let m;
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

    return { happyPath, authNegative };
}

export function loadPenItBundleInventories(rootDir) {
    const out = new Map();
    for (const [testId, relPath] of Object.entries(PEN_IT_BUNDLE_FILES)) {
        const full = join(rootDir, relPath);
        if (existsSync(full)) {
            out.set(testId, extractBundleProbeInventory(readFileSync(full, 'utf8')));
        }
    }
    return out;
}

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

export function evaluateResolverCoverage({
    resolverFiles,
    operations,
    manifest,
    knownTestIds = undefined,
    bundleInventories = undefined,
    introspectionOps = undefined,
    excludeSchemaPattern = undefined,
}) {
    const violations = [];

    if (
        !isPlainObject(manifest) ||
        !isPlainObject(manifest.operations) ||
        !isPlainObject(manifest.debtBaseline) ||
        !Array.isArray(manifest.debtBaseline.operations)
    ) {
        violations.push({
            code: 'INVALID_MANIFEST',
            message: 'Manifest must be an object with "operations" map and "debtBaseline" object.',
        });
        return {
            ok: false,
            resolverFileCount: resolverFiles.length,
            coveredResolverFileCount: 0,
            operationCount: operations.length,
            manifestOperationCount: 0,
            happyPathCoveredCount: 0,
            authNegativeCoveredCount: 0,
            allowlistedPublicCount: 0,
            missingHappyPathCount: 0,
            missingAuthNegativeCount: 0,
            debtOperationCount: 0,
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

    const debtSet = new Set(manifest.debtBaseline.operations);
    const manifestEntries = Object.entries(manifest.operations);
    const manifestByKey = new Map();
    const coveredFiles = new Set();

    let happyPathCoveredCount = 0;
    let authNegativeCoveredCount = 0;
    let allowlistedPublicCount = 0;
    let missingHappyPathCount = 0;
    let missingAuthNegativeCount = 0;
    const opsWithDebt = new Set();

    for (const [opName, entry] of manifestEntries) {
        if (!isPlainObject(entry)) {
            violations.push({ code: 'INVALID_MANIFEST', operationName: opName, message: `Manifest entry for "${opName}" must be an object.` });
            continue;
        }
        if (!VALID_KINDS.has(entry.kind)) {
            violations.push({ code: 'INVALID_MANIFEST', operationName: opName, resolverFile: entry.resolverFile, message: `Manifest entry "${opName}" has invalid kind "${String(entry.kind)}".` });
            continue;
        }
        if (!VALID_SOURCE_DIRS.has(entry.sourceDir)) {
            violations.push({ code: 'INVALID_MANIFEST', operationName: opName, resolverFile: entry.resolverFile, message: `Manifest entry "${opName}" has invalid sourceDir "${String(entry.sourceDir)}".` });
            continue;
        }

        manifestByKey.set(`${entry.kind}:${opName}`, entry);
        if (isNonEmptyString(entry.resolverFile)) {
            coveredFiles.add(`${entry.sourceDir}/${entry.resolverFile}`);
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

        const happyIds = Array.isArray(entry.happyPathTestIds) ? entry.happyPathTestIds.filter(isNonEmptyString) : [];
        const authIds = Array.isArray(entry.authNegativeTestIds) ? entry.authNegativeTestIds.filter(isNonEmptyString) : [];

        for (const tid of happyIds) {
            if (knownTestIds && !knownTestIds.has(tid)) {
                violations.push({
                    code: 'UNKNOWN_TEST_ID',
                    operationName: opName,
                    resolverFile: entry.resolverFile,
                    message: `Operation "${opName}" claims unknown happyPath test ID "${tid}" (not found in test metadata).`,
                });
            }
            const inv = bundleInventories?.get(tid);
            if (inv && !inv.happyPath.has(opName)) {
                violations.push({
                    code: 'UNVERIFIED_BUNDLE_CLAIM',
                    operationName: opName,
                    resolverFile: entry.resolverFile,
                    message: `Operation "${opName}" claims happyPath coverage in "${tid}", but does not appear in ${tid}'s happy-path probe inventory.`,
                });
            }
        }

        for (const tid of authIds) {
            if (knownTestIds && !knownTestIds.has(tid)) {
                violations.push({
                    code: 'UNKNOWN_TEST_ID',
                    operationName: opName,
                    resolverFile: entry.resolverFile,
                    message: `Operation "${opName}" claims unknown authNegative test ID "${tid}" (not found in test metadata).`,
                });
            }
            const inv = bundleInventories?.get(tid);
            if (inv && !inv.authNegative.has(opName)) {
                violations.push({
                    code: 'UNVERIFIED_BUNDLE_CLAIM',
                    operationName: opName,
                    resolverFile: entry.resolverFile,
                    message: `Operation "${opName}" claims authNegative coverage in "${tid}", but does not appear in ${tid}'s probe inventory.`,
                });
            }
        }

        if (entry.happyPathCovered === true) {
            if (happyIds.length === 0) {
                violations.push({ code: 'MISSING_HAPPY_PATH_TEST_IDS', operationName: opName, resolverFile: entry.resolverFile, message: `Operation "${opName}" sets happyPathCovered: true with empty happyPathTestIds.` });
            } else {
                happyPathCoveredCount++;
            }
        } else {
            missingHappyPathCount++;
            opsWithDebt.add(opName);
            if (!debtSet.has(opName)) {
                violations.push({ code: 'NEW_COVERAGE_DEBT', operationName: opName, resolverFile: entry.resolverFile, message: `Operation "${opName}" lacks happy-path coverage and is NOT in debtBaseline.operations.` });
            }
        }

        if (entry.authNegativeCovered === true) {
            if (authIds.length === 0) {
                violations.push({ code: 'MISSING_AUTH_NEGATIVE_TEST_IDS', operationName: opName, resolverFile: entry.resolverFile, message: `Operation "${opName}" sets authNegativeCovered: true with empty authNegativeTestIds.` });
            } else {
                authNegativeCoveredCount++;
            }
        } else if (!hasValidAllowlist) {
            missingAuthNegativeCount++;
            opsWithDebt.add(opName);
            if (!debtSet.has(opName)) {
                violations.push({ code: 'NEW_COVERAGE_DEBT', operationName: opName, resolverFile: entry.resolverFile, message: `Operation "${opName}" lacks auth-negative coverage (and has no publicAllowlist) and is NOT in debtBaseline.operations.` });
            }
        }
    }

    for (const debtOp of debtSet) {
        if (!opsWithDebt.has(debtOp)) {
            violations.push({ code: 'STALE_DEBT_ENTRY', operationName: debtOp, message: `Debt baseline entry "${debtOp}" is now covered or removed — shrink debtBaseline.operations.` });
        }
    }

    if (missingHappyPathCount > manifest.debtBaseline.maxMissingHappyPath) {
        violations.push({ code: 'DEBT_BASELINE_EXCEEDED', message: `Missing happy-path coverage (${missingHappyPathCount}) exceeds shrink-only ceiling (${manifest.debtBaseline.maxMissingHappyPath}).` });
    }
    if (missingAuthNegativeCount > manifest.debtBaseline.maxMissingAuthNegative) {
        violations.push({ code: 'DEBT_BASELINE_EXCEEDED', message: `Missing auth-negative coverage (${missingAuthNegativeCount}) exceeds shrink-only ceiling (${manifest.debtBaseline.maxMissingAuthNegative}).` });
    }

    for (const file of resolverFiles) {
        if (!coveredFiles.has(file)) {
            violations.push({ code: 'MISSING_RESOLVER_FILE', resolverFile: file, message: `Resolver file "${file}" is not accounted for in the coverage manifest.` });
        }
    }

    for (const op of operations) {
        const key = `${op.kind}:${op.operationName}`;
        const entry = manifestByKey.get(key);
        if (!entry) {
            violations.push({ code: 'MISSING_OPERATION', operationName: op.operationName, resolverFile: `${op.sourceDir}/${op.resolverFile}`, message: `Undocumented ${op.kind} operation "${op.operationName}" in ${op.sourceDir}/${op.resolverFile} is missing from the coverage manifest.` });
            continue;
        }
        if (entry.resolverFile !== op.resolverFile || entry.sourceDir !== op.sourceDir || entry.kind !== op.kind) {
            violations.push({ code: 'METADATA_MISMATCH', operationName: op.operationName, resolverFile: `${op.sourceDir}/${op.resolverFile}`, message: `Operation "${op.operationName}" metadata mismatch.` });
        }
    }

    for (const [opName, entry] of manifestEntries) {
        const key = `${entry.kind}:${opName}`;
        if (!discoveredByKey.has(key)) {
            violations.push({ code: 'STALE_OPERATION', operationName: opName, resolverFile: `${entry.sourceDir}/${entry.resolverFile}`, message: `Stale manifest entry "${opName}" (${entry.kind} in ${entry.sourceDir}/${entry.resolverFile}) was not found in resolver sources.` });
        }
    }

    if (manifest.resolverFileCount !== resolverFiles.length) {
        violations.push({ code: 'RESOLVER_FILE_COUNT_DRIFT', message: `Manifest resolverFileCount (${manifest.resolverFileCount}) does not match scanned resolver file count (${resolverFiles.length}).` });
    }
    if (manifest.operationCount !== operations.length) {
        violations.push({ code: 'OPERATION_COUNT_DRIFT', message: `Manifest operationCount (${manifest.operationCount}) does not match scanned operation count (${operations.length}).` });
    }

    let checkedSchemaOps = 0;
    if (introspectionOps) {
        for (const schemaOp of introspectionOps) {
            if (excludeSchemaPattern && excludeSchemaPattern.test(schemaOp.operationName)) continue;
            checkedSchemaOps++;
            const key = `${schemaOp.kind}:${schemaOp.operationName}`;
            if (!manifestByKey.has(key)) {
                violations.push({ code: 'UNTRACKED_SCHEMA_OPERATION', operationName: schemaOp.operationName, message: `Introspection schema exposes ${schemaOp.kind} "${schemaOp.operationName}" with no entry in the resolver coverage manifest.` });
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
        happyPathCoveredCount,
        authNegativeCoveredCount,
        allowlistedPublicCount,
        missingHappyPathCount,
        missingAuthNegativeCount,
        debtOperationCount: opsWithDebt.size,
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
    const resolvedManifestPath = manifestPath ? resolve(manifestPath) : join(rootDir, DEFAULT_MANIFEST_REL);
    const { resolverFiles, operations } = resolversPath
        ? (() => {
              const scanned = scanResolversDirectory(resolve(resolversPath), 'resolvers');
              return {
                  resolverFiles: scanned.resolverFiles.map((f) => `resolvers/${f}`),
                  operations: scanned.operations,
              };
          })()
        : scanAllMJServerResolvers(rootDir);

    const manifest = JSON.parse(readFileSync(resolvedManifestPath, 'utf8'));
    const knownTestIds = resolversPath ? undefined : loadKnownTestIds(rootDir);
    const bundleInventories = resolversPath ? undefined : loadPenItBundleInventories(rootDir);
    const introspectionOps = schemaPath
        ? extractOperationsFromIntrospection(JSON.parse(readFileSync(resolve(schemaPath), 'utf8')))
        : undefined;
    const excludeRegex = excludeSchemaPattern ? new RegExp(excludeSchemaPattern) : undefined;

    return evaluateResolverCoverage({
        resolverFiles,
        operations,
        manifest,
        knownTestIds,
        bundleInventories,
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
        if (arg === '--root' && argv[i + 1]) rootDir = resolve(argv[++i]);
        else if (arg === '--resolvers' && argv[i + 1]) resolversPath = resolve(argv[++i]);
        else if (arg === '--manifest' && argv[i + 1]) manifestPath = resolve(argv[++i]);
        else if (arg === '--schema' && argv[i + 1]) schemaPath = resolve(argv[++i]);
        else if (arg === '--exclude-schema-pattern' && argv[i + 1]) excludeSchemaPattern = argv[++i];
        else if (arg === '--json') json = true;
        else throw new Error(`Unknown or incomplete argument: ${arg}`);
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
            `check:resolver-coverage passed: ${result.coveredResolverFileCount}/${result.resolverFileCount} resolver file(s), ` +
            `${result.operationCount} operation(s) tracked ` +
            `(happyPath: ${result.happyPathCoveredCount} covered / ${result.missingHappyPathCount} debt; ` +
            `authNegative: ${result.authNegativeCoveredCount} covered / ${result.allowlistedPublicCount} public-allowlisted / ${result.missingAuthNegativeCount} debt)` +
            `${schemaSuffix}.`
        );
    } else {
        console.error(`check:resolver-coverage failed (${result.violations.length} violation${result.violations.length === 1 ? '' : 's'}):`);
        for (const v of result.violations) {
            console.error(`  - [${v.code}] ${v.message}`);
        }
    }

    if (!result.ok) process.exit(1);
}

const isEntryPoint = process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href;
if (isEntryPoint) main();
