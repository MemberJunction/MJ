#!/usr/bin/env node
/**
 * Thin CLI wrapper for the GraphQL resolver coverage ratchet.
 *
 * Imports the build-free pure ESM core at `./lib/graphql-resolver-coverage-core.mjs`
 * so the Source guards CI job runs cleanly without building `packages/MJServer/dist/`.
 */

import { dirname, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import {
    CheckResolverCoverage,
    DEFAULT_GENERIC_REL,
    DEFAULT_MANIFEST_REL,
    DEFAULT_RESOLVERS_REL,
    FormatCoverageReport,
} from './lib/graphql-resolver-coverage-core.mjs';

const DEFAULT_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');

export { DEFAULT_GENERIC_REL, DEFAULT_MANIFEST_REL, DEFAULT_RESOLVERS_REL };

/**
 * Compatibility wrapper preserving camelCase option/result keys for existing CLI test imports.
 */
export function checkResolverCoverage({
    rootDir = DEFAULT_ROOT,
    resolversPath = undefined,
    manifestPath = undefined,
    schemaPath = undefined,
    excludeSchemaPattern = undefined,
    baseManifestPath = undefined,
    baseRef = undefined,
    skipGitBase = false,
    burnDownQuota = undefined,
} = {}) {
    const res = CheckResolverCoverage({
        RootDir: rootDir,
        ResolversPath: resolversPath,
        ManifestPath: manifestPath,
        SchemaPath: schemaPath,
        ExcludeSchemaPattern: excludeSchemaPattern,
        BaseManifestPath: baseManifestPath,
        BaseRef: baseRef,
        SkipGitBase: skipGitBase,
        BurnDownQuota: burnDownQuota,
    });
    return {
        ok: res.Ok,
        resolverFileCount: res.ResolverFileCount,
        coveredResolverFileCount: res.CoveredResolverFileCount,
        operationCount: res.OperationCount,
        manifestOperationCount: res.ManifestOperationCount,
        happyPathCoveredCount: res.HappyPathCoveredCount,
        authNegativeCoveredCount: res.AuthNegativeCoveredCount,
        allowlistedPublicCount: res.AllowlistedPublicCount,
        missingHappyPathCount: res.MissingHappyPathCount,
        missingAuthNegativeCount: res.MissingAuthNegativeCount,
        debtOperationCount: res.DebtOperationCount,
        schemaOperationCount: res.SchemaOperationCount,
        ...(res.Inventory
            ? {
                  inventory: {
                      generatedCrudCount: res.Inventory.GeneratedCrudCount,
                      generatedBaseExtensionCount: res.Inventory.GeneratedBaseExtensionCount,
                      handWrittenCount: res.Inventory.HandWrittenCount,
                      generatedCrudFiles: res.Inventory.GeneratedCrudFiles,
                      generatedBaseExtensionFiles: res.Inventory.GeneratedBaseExtensionFiles,
                      handWrittenFiles: res.Inventory.HandWrittenFiles,
                  },
              }
            : {}),
        baseComparisonNote: res.BaseComparisonNote,
        baseComparisonRef: res.BaseComparisonRef,
        violations: res.Violations.map((v) => ({
            code: v.Code,
            message: v.Message,
            ...(v.OperationName !== undefined ? { operationName: v.OperationName } : {}),
            ...(v.ResolverFile !== undefined ? { resolverFile: v.ResolverFile } : {}),
        })),
        rawResult: res,
    };
}

function parseArgs(argv) {
    let rootDir = DEFAULT_ROOT;
    let resolversPath = undefined;
    let manifestPath = undefined;
    let schemaPath = undefined;
    let excludeSchemaPattern = undefined;
    let baseManifestPath = undefined;
    let baseRef = undefined;
    let skipGitBase = false;
    let burnDownQuota = undefined;
    let json = false;

    for (let i = 0; i < argv.length; i++) {
        const arg = argv[i];
        if (arg === '--root' && argv[i + 1]) rootDir = resolve(argv[++i]);
        else if (arg === '--resolvers' && argv[i + 1]) resolversPath = resolve(argv[++i]);
        else if (arg === '--manifest' && argv[i + 1]) manifestPath = resolve(argv[++i]);
        else if (arg === '--schema' && argv[i + 1]) schemaPath = resolve(argv[++i]);
        else if (arg === '--exclude-schema-pattern' && argv[i + 1]) excludeSchemaPattern = argv[++i];
        else if (arg === '--base-manifest' && argv[i + 1]) baseManifestPath = resolve(argv[++i]);
        else if (arg === '--base-ref' && argv[i + 1]) baseRef = argv[++i];
        else if (arg === '--burn-down-quota' && argv[i + 1]) {
            const raw = argv[++i];
            if (!/^\d+$/.test(raw)) {
                throw new Error(`Invalid --burn-down-quota value "${raw}": expected a non-negative integer.`);
            }
            burnDownQuota = Number.parseInt(raw, 10);
        } else if (arg === '--skip-git-base') skipGitBase = true;
        else if (arg === '--json') json = true;
        else throw new Error(`Unknown or incomplete argument: ${arg}`);
    }

    return { rootDir, resolversPath, manifestPath, schemaPath, excludeSchemaPattern, baseManifestPath, baseRef, skipGitBase, burnDownQuota, json };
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
        console.log(JSON.stringify({ ...result, rawResult: undefined }, null, 2));
    } else {
        const report = FormatCoverageReport(result.rawResult);
        if (result.ok) {
            console.log(report);
            if (result.baseComparisonNote) {
                console.log(`  note: ${result.baseComparisonNote}`);
            }
        } else {
            console.error(report);
        }
    }

    if (!result.ok) process.exit(1);
}

const isEntryPoint = process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href;
if (isEntryPoint) main();
