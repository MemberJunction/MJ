/**
 * Build-free shared core for the GraphQL resolver coverage ratchet (v2).
 *
 * Scans ALL `*Resolver.ts` files across `packages/MJServer/src/resolvers/` AND
 * `packages/MJServer/src/generic/` (and optionally a live GraphQL introspection JSON
 * schema) with zero external runtime dependencies and ZERO `dist/` build dependency,
 * and validates them against the versioned `resolver-coverage-manifest.json`.
 */

import { execFileSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

const VALID_KINDS = new Set(['Query', 'Mutation', 'Subscription']);
const VALID_SOURCE_DIRS = new Set(['resolvers', 'generic']);
const VALID_ALLOWLIST_CATEGORIES = new Set([
    'public',
    'introspection',
    'preauth-guest',
    'self-service-public',
]);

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

const SUPPORTED_MANIFEST_VERSION = 2;
/** Minimum characters required for a public-allowlist justification so entries cannot be placeholder tokens (e.g. "ok", "n/a"). */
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

/**
 * Extracts all `@Query`, `@Mutation`, and `@Subscription` operations from a single
 * TypeScript resolver source file without requiring the TypeScript compiler at runtime.
 */
export function ScanResolverSource(resolverFile, source, sourceDir = 'resolvers') {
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

        const opDecorator = group.find(
            (d) => d.name === 'Query' || d.name === 'Mutation' || d.name === 'Subscription'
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

const AUTO_GENERATED_HEADER_RE = /\b(?:auto[- ]?generated|do not edit)\b/i;
const GENERATED_BASE_IMPORT_RE = /from\s+['"]\.\.\/generated\/generated(?:\.js)?['"]/;
const HEADER_INSPECT_LINES = 20;

/**
 * Classifies a resolver source file as `'generated-crud'`, `'generated-base-extension'`,
 * or `'hand-written'` so the coverage report exposes true burn-down leverage.
 */
export function ClassifyResolverFile(sourceDir, source) {
    if (sourceDir === 'generated') {
        return 'generated-crud';
    }
    const header = source.split('\n', HEADER_INSPECT_LINES).join('\n');
    if (AUTO_GENERATED_HEADER_RE.test(header)) {
        return 'generated-crud';
    }
    if (GENERATED_BASE_IMPORT_RE.test(source)) {
        return 'generated-base-extension';
    }
    return 'hand-written';
}

function createEmptyInventory() {
    return {
        GeneratedCrudCount: 0,
        GeneratedBaseExtensionCount: 0,
        HandWrittenCount: 0,
        GeneratedCrudFiles: [],
        GeneratedBaseExtensionFiles: [],
        HandWrittenFiles: [],
    };
}

function addFileToInventory(inventory, category, qualifiedPath) {
    if (category === 'generated-crud') {
        inventory.GeneratedCrudFiles.push(qualifiedPath);
        inventory.GeneratedCrudCount++;
    } else if (category === 'generated-base-extension') {
        inventory.GeneratedBaseExtensionFiles.push(qualifiedPath);
        inventory.GeneratedBaseExtensionCount++;
    } else {
        inventory.HandWrittenFiles.push(qualifiedPath);
        inventory.HandWrittenCount++;
    }
}

/**
 * Scans all `*Resolver.ts` files directly inside `resolversDir` in deterministic sorted order.
 */
export function ScanResolversDirectory(resolversDir, sourceDir = 'resolvers') {
    if (!existsSync(resolversDir)) {
        throw new Error(`Resolvers directory does not exist: ${resolversDir}`);
    }

    const resolverFiles = readdirSync(resolversDir, { withFileTypes: true })
        .filter((entry) => entry.isFile() && entry.name.endsWith('Resolver.ts'))
        .map((entry) => entry.name)
        .sort();

    const operations = [];
    const inventory = createEmptyInventory();
    for (const file of resolverFiles) {
        const source = readFileSync(join(resolversDir, file), 'utf8');
        operations.push(...ScanResolverSource(file, source, sourceDir));
        addFileToInventory(inventory, ClassifyResolverFile(sourceDir, source), `${sourceDir}/${file}`);
    }

    return { ResolverFiles: resolverFiles, Operations: operations, Inventory: inventory };
}

/**
 * Scans both `packages/MJServer/src/resolvers` and `packages/MJServer/src/generic`
 * so zero `@Query`, `@Mutation`, or `@Subscription` files outside `resolvers/` are missed.
 */
export function ScanAllMJServerResolvers(repoRoot) {
    const dirs = [
        { dir: join(repoRoot, DEFAULT_RESOLVERS_REL), sourceDir: 'resolvers' },
        { dir: join(repoRoot, DEFAULT_GENERIC_REL), sourceDir: 'generic' },
    ];
    const resolverFiles = [];
    const operations = [];
    const inventory = createEmptyInventory();
    for (const entry of dirs) {
        if (!existsSync(entry.dir)) continue;
        const scanned = ScanResolversDirectory(entry.dir, entry.sourceDir);
        for (const f of scanned.ResolverFiles) {
            resolverFiles.push(`${entry.sourceDir}/${f}`);
        }
        operations.push(...scanned.Operations);
        for (const f of scanned.Inventory.GeneratedCrudFiles) addFileToInventory(inventory, 'generated-crud', f);
        for (const f of scanned.Inventory.GeneratedBaseExtensionFiles) addFileToInventory(inventory, 'generated-base-extension', f);
        for (const f of scanned.Inventory.HandWrittenFiles) addFileToInventory(inventory, 'hand-written', f);
    }
    inventory.GeneratedCrudFiles.sort();
    inventory.GeneratedBaseExtensionFiles.sort();
    inventory.HandWrittenFiles.sort();
    return { ResolverFiles: resolverFiles.sort(), Operations: operations, Inventory: inventory };
}

/**
 * Collects all canonical test IDs declared in repository test metadata JSON files.
 */
export function LoadKnownTestIds(repoRoot) {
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
        walk(join(repoRoot, relDir));
    }
    return ids;
}

function parseStringArrayLiteral(block, fieldName) {
    const fieldRe = new RegExp(`\\b${fieldName}\\s*:\\s*\\[([\\s\\S]*?)\\]`);
    const match = fieldRe.exec(block);
    if (!match) {
        return [];
    }
    const items = [];
    const strRe = /'([^']+)'|"([^"]+)"/g;
    let m;
    while ((m = strRe.exec(match[1])) !== null) {
        items.push((m[1] ?? m[2]).trim());
    }
    return items;
}

/**
 * Extracts explicit `COVERAGE_MANIFEST_CLAIMS` declarations from a pen-IT bundle source file.
 * Fails loudly instead of falling back to broad substring matching.
 */
export function ExtractBundleProbeInventory(source) {
    const masked = stripCommentsPreservingOffsets(source);
    const declMatch = /export\s+const\s+[A-Z0-9_]*COVERAGE_MANIFEST_CLAIMS\s*=\s*\{/.exec(masked);
    if (!declMatch) {
        throw new Error(
            'Pen-IT bundle is missing an explicit `export const [PREFIX_]COVERAGE_MANIFEST_CLAIMS = { happyPath: [...], authNegative: [...] } as const;` declaration.'
        );
    }
    const openBraceIdx = masked.indexOf('{', declMatch.index);
    let depth = 0;
    let closeBraceIdx = -1;
    for (let i = openBraceIdx; i < masked.length; i++) {
        if (masked[i] === '{') depth++;
        else if (masked[i] === '}') {
            depth--;
            if (depth === 0) {
                closeBraceIdx = i;
                break;
            }
        }
    }
    if (closeBraceIdx === -1) {
        throw new Error('Malformed COVERAGE_MANIFEST_CLAIMS object literal (unbalanced braces).');
    }
    const rawBlock = source.slice(openBraceIdx, closeBraceIdx + 1);
    return {
        HappyPath: new Set(parseStringArrayLiteral(rawBlock, 'happyPath')),
        AuthNegative: new Set(parseStringArrayLiteral(rawBlock, 'authNegative')),
    };
}

/**
 * Compares the current manifest's transitional `debtBaseline` against a base-branch manifest
 * to enforce real shrink-only ceilings, prevent adding newly uncovered operations, and
 * optionally enforce a per-release burn-down quota (`--burn-down-quota` or
 * `burnDownQuotaPerRelease` on the manifest).
 */
export function CompareAgainstBaseManifest(currentManifest, baseManifest, options = {}) {
    const violations = [];
    const curDebt = currentManifest.debtBaseline;
    const baseDebt = baseManifest.debtBaseline;

    if (curDebt.maxMissingHappyPath > baseDebt.maxMissingHappyPath) {
        violations.push({
            Code: 'DEBT_BASELINE_GREW',
            Message: `debtBaseline.maxMissingHappyPath grew from ${baseDebt.maxMissingHappyPath} (base) to ${curDebt.maxMissingHappyPath} (current).`,
        });
    }
    if (curDebt.maxMissingAuthNegative > baseDebt.maxMissingAuthNegative) {
        violations.push({
            Code: 'DEBT_BASELINE_GREW',
            Message: `debtBaseline.maxMissingAuthNegative grew from ${baseDebt.maxMissingAuthNegative} (base) to ${curDebt.maxMissingAuthNegative} (current).`,
        });
    }

    const baseOps = new Set(baseDebt.operations);
    for (const opName of curDebt.operations) {
        if (!baseOps.has(opName)) {
            violations.push({
                Code: 'NEW_COVERAGE_DEBT',
                OperationName: opName,
                Message: `Operation "${opName}" was added to debtBaseline.operations relative to the base branch manifest (debtBaseline is shrink-only).`,
            });
        }
    }

    const quota =
        options.BurnDownQuota !== undefined
            ? options.BurnDownQuota
            : (currentManifest.burnDownQuotaPerRelease ?? baseManifest.burnDownQuotaPerRelease);
    if (quota !== undefined && quota !== null) {
        if (typeof quota !== 'number' || !Number.isInteger(quota) || quota < 0) {
            violations.push({
                Code: 'INVALID_MANIFEST',
                Message: `burnDownQuotaPerRelease must be a non-negative integer, got ${String(quota)}.`,
            });
        } else if (quota > 0) {
            const baseCount = baseDebt.operations.length;
            const currentCount = curDebt.operations.length;
            const requiredShrink = Math.min(quota, baseCount);
            const actualShrink = baseCount - currentCount;
            if (actualShrink < requiredShrink) {
                violations.push({
                    Code: 'BURN_DOWN_QUOTA_NOT_MET',
                    Message: `Burn-down quota not met: debtBaseline.operations shrank by ${actualShrink} (${baseCount} -> ${currentCount}), required >= ${requiredShrink} (quota=${quota}).`,
                });
            }
        }
    }
    return violations;
}

/**
 * Loads the base-branch `resolver-coverage-manifest.json` from git merge-base history.
 *
 * Fail-closed policy (F-5):
 *   - When `explicitBaseRef` is provided, `RESOLVER_COVERAGE_BASE_REF` is set, or running in CI
 *     (`process.env.CI`), failure to resolve the base ref returns `ErrorCode: 'BASE_REF_UNAVAILABLE'`
 *     so callers fail closed instead of silently skipping comparison.
 *   - Comparison is skipped ONLY when the base ref resolves cleanly AND genuinely has no
 *     `resolver-coverage-manifest.json` at that merge-base commit yet.
 *   - If the manifest exists at the merge-base but cannot be read or parsed, returns
 *     `ErrorCode: 'BASE_MANIFEST_INVALID'`.
 */
export function LoadBaseManifestFromGit(repoRoot, explicitBaseRef, options = {}) {
    const configuredRef = explicitBaseRef ?? process.env.RESOLVER_COVERAGE_BASE_REF ?? undefined;
    const isCI = Boolean(process.env.CI && process.env.CI !== 'false' && process.env.CI !== '0');
    const failOnMissingBaseRef =
        options.FailOnMissingBaseRef !== undefined
            ? Boolean(options.FailOnMissingBaseRef)
            : Boolean(configuredRef) || isCI;

    const candidates = configuredRef
        ? [configuredRef]
        : ['origin/next', 'origin/main', 'next', 'main'];

    for (const ref of candidates) {
        let mergeBase;
        try {
            mergeBase = execFileSync('git', ['merge-base', 'HEAD', ref], {
                cwd: repoRoot,
                encoding: 'utf8',
                stdio: ['ignore', 'pipe', 'ignore'],
            }).trim();
        } catch {
            continue;
        }
        if (!mergeBase) {
            continue;
        }

        let listed;
        try {
            listed = execFileSync('git', ['ls-tree', '-r', '--name-only', mergeBase, '--', DEFAULT_MANIFEST_REL], {
                cwd: repoRoot,
                encoding: 'utf8',
                stdio: ['ignore', 'pipe', 'pipe'],
            }).trim();
        } catch (err) {
            const msg = err instanceof Error ? err.message : String(err);
            return {
                BaseManifest: null,
                ResolvedRef: mergeBase,
                ErrorCode: 'BASE_REF_UNAVAILABLE',
                Note: `Failed to inspect ${DEFAULT_MANIFEST_REL} at merge-base ${mergeBase.slice(0, 10)} (${ref}): ${msg}`,
            };
        }

        if (!listed) {
            return {
                BaseManifest: null,
                ResolvedRef: mergeBase,
                Note: `No ${DEFAULT_MANIFEST_REL} found at merge-base ${mergeBase.slice(0, 10)} (${ref}); skipping shrink-only git diff.`,
            };
        }

        let raw;
        try {
            raw = execFileSync('git', ['show', `${mergeBase}:${DEFAULT_MANIFEST_REL}`], {
                cwd: repoRoot,
                encoding: 'utf8',
                stdio: ['ignore', 'pipe', 'pipe'],
            });
        } catch (err) {
            const msg = err instanceof Error ? err.message : String(err);
            return {
                BaseManifest: null,
                ResolvedRef: mergeBase,
                ErrorCode: 'BASE_MANIFEST_INVALID',
                Note: `Failed reading ${DEFAULT_MANIFEST_REL} at merge-base ${mergeBase.slice(0, 10)} (${ref}): ${msg}`,
            };
        }

        try {
            const parsed = JSON.parse(raw);
            if (!isPlainObject(parsed)) {
                return {
                    BaseManifest: null,
                    ResolvedRef: mergeBase,
                    ErrorCode: 'BASE_MANIFEST_INVALID',
                    Note: `Base manifest at ${mergeBase.slice(0, 10)} (${ref}) is not a JSON object.`,
                };
            }
            return {
                BaseManifest: parsed,
                ResolvedRef: mergeBase,
            };
        } catch (err) {
            const msg = err instanceof Error ? err.message : String(err);
            return {
                BaseManifest: null,
                ResolvedRef: mergeBase,
                ErrorCode: 'BASE_MANIFEST_INVALID',
                Note: `Base manifest at ${mergeBase.slice(0, 10)} (${ref}) is not valid JSON: ${msg}`,
            };
        }
    }

    const message = configuredRef
        ? `Unable to resolve git base ref "${configuredRef}" for shrink-only manifest comparison.`
        : `Unable to resolve any git base ref (${candidates.join(', ')}) for shrink-only manifest comparison.`;

    if (failOnMissingBaseRef) {
        return {
            BaseManifest: null,
            ResolvedRef: null,
            ErrorCode: 'BASE_REF_UNAVAILABLE',
            Note: message,
        };
    }

    return {
        BaseManifest: null,
        ResolvedRef: null,
        Note: `${message} (local non-CI run; skipping shrink-only git diff).`,
    };
}

/**
 * Loads the probe inventories for `IT-MJ-0351`, `IT-MJ-0352`, and `IT-MJ-0353`.
 */
export function LoadPenItBundleInventories(repoRoot) {
    const out = new Map();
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
export function ExtractOperationsFromIntrospection(payload) {
    let schema;
    if (isPlainObject(payload) && 'data' in payload && isPlainObject(payload.data)) {
        schema = payload.data.__schema;
    } else if (isPlainObject(payload) && '__schema' in payload) {
        schema = payload.__schema;
    } else {
        schema = payload;
    }

    if (!schema || !Array.isArray(schema.types)) {
        throw new Error('Invalid GraphQL introspection payload: missing __schema.types array');
    }

    const typeMap = new Map();
    for (const typeDef of schema.types) {
        if (typeDef && isNonEmptyString(typeDef.name)) {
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
            if (!field || !isNonEmptyString(field.name) || field.name.startsWith('__')) continue;
            out.push({ OperationName: field.name, Kind: root.kind });
        }
    }

    return out;
}

export function LoadResolverCoverageManifest(manifestPath) {
    const raw = readFileSync(manifestPath, 'utf8');
    const parsed = JSON.parse(raw);
    if (!isPlainObject(parsed)) {
        throw new Error(`Invalid manifest JSON at ${manifestPath}: expected an object`);
    }
    return parsed;
}

function validateManifestShape(manifest, violations) {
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
    if (
        manifest.burnDownQuotaPerRelease !== undefined &&
        (typeof manifest.burnDownQuotaPerRelease !== 'number' ||
            !Number.isInteger(manifest.burnDownQuotaPerRelease) ||
            manifest.burnDownQuotaPerRelease < 0)
    ) {
        violations.push({
            Code: 'INVALID_MANIFEST',
            Message: `Manifest burnDownQuotaPerRelease must be a non-negative integer, got ${String(manifest.burnDownQuotaPerRelease)}.`,
        });
    }
    return true;
}

/**
 * Evaluates resolver source operations, metadata test-ID existence, bundle probe
 * inventories, shrink-only debt ceilings, optional burn-down quota, and optional
 * introspection schema fields against the coverage manifest.
 */
export function EvaluateResolverCoverage(input) {
    const {
        ResolverFiles: resolverFiles,
        Operations: operations,
        Manifest: manifest,
        KnownTestIds: knownTestIds,
        BundleInventories: bundleInventories,
        IntrospectionOps: introspectionOps,
        ExcludeSchemaPattern: excludeSchemaPattern,
        BaseManifest: baseManifest,
        BurnDownQuota: burnDownQuota,
        Inventory: inventory,
    } = input;
    const violations = [];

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
            ...(inventory ? { Inventory: inventory } : {}),
            Violations: violations,
        };
    }

    const discoveredByKey = new Map();
    for (const op of operations) {
        const key = `${op.Kind}:${op.OperationName}`;
        if (discoveredByKey.has(key)) {
            const existing = discoveredByKey.get(key);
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

    for (const file of resolverFiles) {
        if (!coveredFiles.has(file)) {
            violations.push({
                Code: 'MISSING_RESOLVER_FILE',
                ResolverFile: file,
                Message: `Resolver file "${file}" is not accounted for in the coverage manifest.`,
            });
        }
    }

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

    if (baseManifest) {
        violations.push(...CompareAgainstBaseManifest(manifest, baseManifest, { BurnDownQuota: burnDownQuota }));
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
        ...(inventory ? { Inventory: inventory } : {}),
        Violations: violations,
    };
}

export function FormatCoverageReport(result) {
    const inventorySuffix = result.Inventory
        ? ` | inventory: ${result.Inventory.GeneratedCrudCount} generated CRUD, ${result.Inventory.GeneratedBaseExtensionCount} generated-base extension(s), ${result.Inventory.HandWrittenCount} hand-written`
        : '';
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
            `${schemaSuffix}${inventorySuffix}.`
        );
    }

    return [
        `GraphQL resolver coverage ratchet FAILED (${result.Violations.length} violation${result.Violations.length === 1 ? '' : 's'}${inventorySuffix}):`,
        ...result.Violations.map((v) => `  - [${v.Code}] ${v.Message}`),
    ].join('\n');
}

/**
 * End-to-end single-source-of-truth entry point shared by the CI CLI wrapper
 * (`.github/scripts/check-graphql-resolver-coverage.mjs`) and unit tests.
 */
export function CheckResolverCoverage(options = {}) {
    const rootDir = options.RootDir ? resolve(options.RootDir) : process.cwd();
    const resolvedManifestPath = options.ManifestPath ? resolve(options.ManifestPath) : join(rootDir, DEFAULT_MANIFEST_REL);
    const {
        ResolverFiles: resolverFiles,
        Operations: operations,
        Inventory: inventory,
    } = options.ResolversPath
        ? (() => {
              const scanned = ScanResolversDirectory(resolve(options.ResolversPath), 'resolvers');
              return {
                  ResolverFiles: scanned.ResolverFiles.map((f) => `resolvers/${f}`),
                  Operations: scanned.Operations,
                  Inventory: scanned.Inventory,
              };
          })()
        : ScanAllMJServerResolvers(rootDir);

    const manifest = LoadResolverCoverageManifest(resolvedManifestPath);
    const knownTestIds = options.ResolversPath ? undefined : LoadKnownTestIds(rootDir);
    const bundleInventories = options.ResolversPath ? undefined : LoadPenItBundleInventories(rootDir);
    const introspectionOps = options.SchemaPath
        ? ExtractOperationsFromIntrospection(JSON.parse(readFileSync(resolve(options.SchemaPath), 'utf8')))
        : undefined;
    const excludeRegex = options.ExcludeSchemaPattern ? new RegExp(options.ExcludeSchemaPattern) : undefined;

    let baseManifest;
    let baseComparisonNote;
    let baseComparisonRef;
    const extraViolations = [];
    if (options.BaseManifestPath) {
        baseManifest = LoadResolverCoverageManifest(resolve(options.BaseManifestPath));
        baseComparisonRef = resolve(options.BaseManifestPath);
    } else if (!options.ResolversPath && !options.SkipGitBase) {
        const gitBase = LoadBaseManifestFromGit(rootDir, options.BaseRef, {
            FailOnMissingBaseRef: options.FailOnMissingBaseRef,
        });
        baseManifest = gitBase.BaseManifest ?? undefined;
        baseComparisonNote = gitBase.Note;
        baseComparisonRef = gitBase.ResolvedRef;
        if (gitBase.ErrorCode) {
            extraViolations.push({
                Code: gitBase.ErrorCode,
                Message: gitBase.Note ?? `Failed to load base manifest from git (${gitBase.ErrorCode}).`,
            });
        }
    }

    const result = EvaluateResolverCoverage({
        ResolverFiles: resolverFiles,
        Operations: operations,
        Manifest: manifest,
        KnownTestIds: knownTestIds,
        BundleInventories: bundleInventories,
        IntrospectionOps: introspectionOps,
        ExcludeSchemaPattern: excludeRegex,
        BaseManifest: baseManifest,
        BurnDownQuota: options.BurnDownQuota,
        Inventory: inventory,
    });

    const combinedViolations = [...result.Violations, ...extraViolations];
    return {
        ...result,
        Ok: combinedViolations.length === 0,
        Violations: combinedViolations,
        ...(baseComparisonNote ? { BaseComparisonNote: baseComparisonNote } : {}),
        ...(baseComparisonRef !== undefined ? { BaseComparisonRef: baseComparisonRef } : {}),
    };
}
