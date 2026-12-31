// Comprehensive unit & integration tests for scripts/release/* and Phase 0 validators.
// Run with: node --test "scripts/release/__tests__/*.test.mjs" (zero external dependencies)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { defaultReceiptDir, parseReleaseTrainArgs } from '../lib/args.mjs';
import {
    VISIBILITY_TIERS,
    evaluateSeedVisibilityGuard,
    loadVisibilityPolicy,
    resolvePackageVisibility,
} from '../lib/visibility-policy.mjs';
import { checkMixedChangesets, parseChangesetFrontmatter } from '../lib/mixed-changeset-guard.mjs';
import {
    encodePackageName,
    inspectTrustedPublisherExpiry,
    validateNpmPackages,
} from '../../../.github/scripts/validate-npm-packages.mjs';
import {
    canonicalizeNpmPackageName,
    evaluateFiveDimensionalState,
    extractSlsaProvenanceCommit,
    parsePublishLog,
    probeRegistryQuorum,
    runPublishReconcile,
} from '../lib/publish-reconcile.mjs';
import {
    buildEstateMatrixPlan,
    satisfiesPeerRange,
    sortSelectivePublishOrder,
} from '../lib/estate-matrix-plan.mjs';
import {
    buildCyberFastTrackPlan,
    resolveLtsBranchForLineKey,
} from '../lib/cyber-fast-track.mjs';
import {
    BUSL_6X_STANDING_LINE,
    collectReleaseNotesContext,
    renderReleaseNotesAndComms,
} from '../lib/release-notes.mjs';
import { ReceiptStore, computeCanonicalHash, generateRunId } from '../lib/receipts.mjs';
import { buildPrePublishCheckpoint, collectAllowedReleaseStagingPaths, loadDeclaredWorkspaceGlobs, runPrepVersionAndCheckpoint } from '../lib/prep-version-checkpoint.mjs';
import { computeReleaseTarget } from '../lib/cut-and-draft-pr.mjs';
import { checkMetadataSyncAndPgParity, scanAiModelMetadata } from '../lib/preflight.mjs';
import { verifyPrePublishCheckpoint } from '../../../.github/scripts/verify-pre-publish-checkpoint.mjs';
import { runPreflight } from '../lib/preflight.mjs';
import { executeReleaseTrain } from '../release-train.mjs';
import { checkReleaseNotesShape } from '../../../.github/scripts/check-release-notes-shape.mjs';

const THIS_DIR = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(THIS_DIR, '..', '..', '..');

function withTempDir(fn) {
    const dir = mkdtempSync(join(tmpdir(), 'mj-release-test-'));
    try {
        return fn(dir);
    } finally {
        rmSync(dir, { recursive: true, force: true });
    }
}

async function withTempDirAsync(fn) {
    const dir = mkdtempSync(join(tmpdir(), 'mj-release-test-'));
    try {
        return await fn(dir);
    } finally {
        rmSync(dir, { recursive: true, force: true });
    }
}

function initTempGitRepo(dir) {
    const git = (args) =>
        execFileSync('git', args, {
            cwd: dir,
            encoding: 'utf8',
            stdio: ['ignore', 'pipe', 'pipe'],
            env: {
                ...process.env,
                GIT_AUTHOR_NAME: 'Test Bot',
                GIT_AUTHOR_EMAIL: 'test@example.com',
                GIT_COMMITTER_NAME: 'Test Bot',
                GIT_COMMITTER_EMAIL: 'test@example.com',
            },
        }).trim();
    git(['init', '-b', 'next']);
    git(['config', 'user.name', 'Test Bot']);
    git(['config', 'user.email', 'test@example.com']);
    return git;
}

function seedFixtureRepo(dir, { pkgCount = 6, withRestrictedPkg = false } = {}) {
    const git = initTempGitRepo(dir);
    mkdirSync(join(dir, '.changeset'), { recursive: true });
    mkdirSync(join(dir, 'packages', 'MJServer'), { recursive: true });
    mkdirSync(join(dir, 'metadata', 'inbox-channel-types'), { recursive: true });
    mkdirSync(join(dir, 'metadata', 'ai-models'), { recursive: true });

    writeFileSync(
        join(dir, '.changeset', 'config.json'),
        JSON.stringify({ fixed: [['@memberjunction/*']], ignore: ['mj_*'], access: 'public' }, null, 2)
    );
    writeFileSync(
        join(dir, '.changeset', 'pre.json'),
        JSON.stringify(
            {
                mode: 'pre',
                tag: 'edge',
                initialVersions: { '@memberjunction/core': '6.2.0' },
                changesets: ['old-consumed-1', 'old-consumed-2'],
            },
            null,
            2
        )
    );
    writeFileSync(
        join(dir, '.changeset', 'old-consumed-1.md'),
        '---\n"@memberjunction/core": patch\n---\n\nOld consumed entry that must NOT appear in new notes\n'
    );
    writeFileSync(
        join(dir, '.changeset', 'new-feature-a.md'),
        '---\n"@memberjunction/core": minor\n---\n\nAdd deterministic release train preflight and receipt engine\n'
    );
    writeFileSync(
        join(dir, '.changeset', 'new-fix-b.md'),
        '---\n"@memberjunction/core": patch\n---\n\nFix streaming ledger parser for 10 MiB metadata migrations\n'
    );

    writeFileSync(
        join(dir, 'release-lines.json'),
        JSON.stringify(
            {
                edge: { newest: '6.3.0-edge.8', releases: { '6.3.0-edge.8': { dbImpact: 'schema' } } },
                lines: {
                    '5.51': { status: 'maintenance', certifiedBuild: '5.51.0', newest: '5.51.11', releases: {} },
                    '6.1': { status: 'maintenance', certifiedBuild: '6.1.4', newest: '6.1.14', releases: {} },
                    '6.2': { status: 'certified', certifiedBuild: '6.2.2', newest: '6.2.8', releases: {} },
                },
            },
            null,
            2
        )
    );

    writeFileSync(
        join(dir, 'packages', 'MJServer', 'package.json'),
        JSON.stringify({ name: '@memberjunction/server', version: '6.3.0-edge.8' }, null, 2)
    );

    for (let i = 1; i < pkgCount; i++) {
        const pDir = join(dir, 'packages', `Pkg${i}`);
        mkdirSync(pDir, { recursive: true });
        writeFileSync(
            join(pDir, 'package.json'),
            JSON.stringify({ name: `@memberjunction/pkg-${i}`, version: '6.3.0-edge.8' }, null, 2)
        );
    }

    if (withRestrictedPkg) {
        const rDir = join(dir, 'packages', 'RestrictedPkg');
        mkdirSync(rDir, { recursive: true });
        writeFileSync(
            join(rDir, 'package.json'),
            JSON.stringify({ name: '@private-scope/internal-pkg', version: '1.0.0' }, null, 2)
        );
    }

    writeFileSync(
        join(dir, 'metadata', 'ai-models', '.models.json'),
        JSON.stringify(
            [
                {
                    fields: { Name: 'Model Alpha', APIName: 'model-alpha' },
                    primaryKey: { ID: '00000000-0000-0000-0000-000000000001' },
                },
            ],
            null,
            2
        )
    );

    writeFileSync(
        join(dir, 'metadata', 'inbox-channel-types', '.inbox-channel-types.json'),
        JSON.stringify(
            [
                {
                    fields: {
                        Name: 'OutlookGraph',
                        DisplayName: 'Outlook',
                        CapabilitiesJSON: { Shape: 'Mail', SupportsThreads: true },
                    },
                    primaryKey: { ID: '2DBE890C-D677-4B0A-932A-80651EA6A669' },
                    sync: { lastModified: '2026-12-28T10:00:00.000Z', checksum: 'base-cs' },
                },
            ],
            null,
            2
        ) + '\n'
    );

    git(['add', '.']);
    git(['commit', '-m', 'chore: initial fixture']);
    git(['tag', '-f', 'v6.3.0-edge.8']);
    return git;
}

// --- 1. CLI Args ---

test('parseReleaseTrainArgs parses valid weekly-edge and cyber-fast-track flags and rejects invalid inputs', () => {
    const ok = parseReleaseTrainArgs([
        '--mode', 'weekly-edge',
        '--line', 'next',
        '--dry-run',
        '--simulate-partial-publish', '200/421',
        '--receipt-dir', '/tmp/r',
    ]);
    assert.equal(ok.mode, 'weekly-edge');
    assert.equal(ok.line, 'next');
    assert.equal(ok.dryRun, true);
    assert.equal(ok.simulatePartialPublish, '200/421');

    assert.throws(() => parseReleaseTrainArgs(['--mode', 'bogus', '--line', 'next']), /--mode is required/);
    assert.throws(() => parseReleaseTrainArgs(['--mode', 'weekly-edge', '--line', 'bad/branch']), /--line is required/);
    assert.throws(
        () => parseReleaseTrainArgs(['--mode', 'weekly-edge', '--line', 'next', '--simulate-partial-publish', '200/421']),
        /only permitted with --dry-run/
    );
    assert.throws(
        () => parseReleaseTrainArgs(['--mode', 'weekly-edge', '--line', 'next', '--resume', '../escape']),
        /--resume run-id/
    );
});

// --- 2. 4-Tier Package Visibility Policy & seed-new-npm-package.sh ---

test('4-tier visibility policy classifies all 4 tiers and hard-refuses public/provenance on restricted & private packages', () => {
    const policy = {
        defaultTier: VISIBILITY_TIERS.PUBLIC_PUBLIC,
        repositoryVisibility: 'public',
        allowedPublicScopes: ['@memberjunction/'],
        restrictedScopes: ['@restricted-org/'],
        restrictedPackages: ['@memberjunction/internal-only'],
        packageOverrides: {},
    };

    // Tier 1: public-public
    const pub = evaluateSeedVisibilityGuard({
        name: '@memberjunction/core',
        requestedAccess: 'public',
        requestedProvenance: true,
        policy,
    });
    assert.equal(pub.allowed, true);
    assert.equal(pub.resolution.tier, VISIBILITY_TIERS.PUBLIC_PUBLIC);

    // Tier 2: public-private (private repo -> public access ok, provenance FORBIDDEN)
    const privRepo = evaluateSeedVisibilityGuard({
        name: '@memberjunction/core',
        requestedAccess: 'public',
        requestedProvenance: true,
        policy: { ...policy, repositoryVisibility: 'private' },
    });
    assert.equal(privRepo.allowed, false);
    assert.equal(privRepo.resolution.tier, VISIBILITY_TIERS.PUBLIC_PRIVATE);
    assert.match(privRepo.violations[0], /--provenance is forbidden/);

    // Tier 3: restricted (explicit restricted scope, restricted package, publishConfig.access=restricted, or unlisted scope)
    for (const [name, pkgJson] of [
        ['@restricted-org/app', null],
        ['@memberjunction/internal-only', null],
        ['@memberjunction/secret-mod', { publishConfig: { access: 'restricted' } }],
        ['@unlisted-scope/pkg', null],
    ]) {
        const res = evaluateSeedVisibilityGuard({
            name,
            requestedAccess: 'public',
            requestedProvenance: true,
            pkgJson,
            policy,
        });
        assert.equal(res.allowed, false, `${name} must be refused`);
        assert.equal(res.resolution.tier, VISIBILITY_TIERS.RESTRICTED);
        assert.ok(res.violations.some((v) => v.includes('--access public is forbidden')));
        assert.ok(res.violations.some((v) => v.includes('--provenance is forbidden')));
        assert.equal(res.safeCommand, 'npm publish --access restricted --tag seed');
    }

    // Tier 4: workspace-private ("private": true)
    const wsPriv = evaluateSeedVisibilityGuard({
        name: '@memberjunction/internal-harness',
        requestedAccess: 'restricted',
        requestedProvenance: false,
        pkgJson: { private: true },
        policy,
    });
    assert.equal(wsPriv.allowed, false);
    assert.equal(wsPriv.resolution.tier, VISIBILITY_TIERS.WORKSPACE_PRIVATE);
    assert.equal(wsPriv.safeCommand, null);
});

test('seed-new-npm-package.sh --dry-run enforces 4-tier visibility guard on CLI', () => {
    const script = join(REPO_ROOT, '.github', 'scripts', 'seed-new-npm-package.sh');
    const okOut = execFileSync(script, ['--dry-run', '@memberjunction/core'], {
        cwd: REPO_ROOT,
        encoding: 'utf8',
    });
    assert.match(okOut, /cleared for public OIDC seed/);

    assert.throws(
        () =>
            execFileSync(script, ['--dry-run', '--tier', 'restricted', '@memberjunction/core'], {
                cwd: REPO_ROOT,
                encoding: 'utf8',
                stdio: ['ignore', 'pipe', 'pipe'],
            }),
        (err) => {
            assert.match(String(err.stderr), /--access public is forbidden/);
            return true;
        }
    );
});

// --- 3. Parallel validate-npm-packages.mjs & 2-Day Expiry Warning ---

test('validateNpmPackages checks packages in parallel, flags missing in --strict, and emits 2-day unseeded expiry warnings', async () => {
    const manifests = [
        ...Array.from({ length: 40 }, (_, i) => ({
            filePath: `/repo/packages/p${i}/package.json`,
            pkgJson: { name: `@memberjunction/pkg-${i}`, version: '6.3.0-edge.8' },
        })),
        {
            filePath: '/repo/packages/unseeded/package.json',
            pkgJson: { name: '@memberjunction/pkg-unseeded', version: '6.3.0-edge.8' },
        },
        {
            filePath: '/repo/packages/missing/package.json',
            pkgJson: { name: '@memberjunction/pkg-missing', version: '6.3.0-edge.8' },
        },
        {
            filePath: '/repo/packages/private/package.json',
            pkgJson: { name: '@memberjunction/pkg-private', private: true },
        },
    ];

    const nowMs = Date.parse('2026-12-30T18:00:00.000Z');
    let maxInFlight = 0;
    let inFlight = 0;

    const mockFetch = async (url) => {
        inFlight++;
        if (inFlight > maxInFlight) maxInFlight = inFlight;
        await new Promise((r) => setTimeout(r, 5));
        inFlight--;

        if (url.includes('pkg-missing')) {
            return { status: 404, ok: false };
        }
        if (url.includes('pkg-unseeded')) {
            return {
                status: 200,
                ok: true,
                json: async () => ({
                    versions: { '0.0.0-placeholder': {} },
                    'dist-tags': {},
                    time: { created: '2026-12-29T18:00:00.000Z' },
                }),
            };
        }
        return {
            status: 200,
            ok: true,
            json: async () => ({
                versions: { '6.3.0-edge.8': {} },
                'dist-tags': { edge: '6.3.0-edge.8' },
                time: { created: '2025-01-01T00:00:00.000Z' },
            }),
        };
    };

    const strictRes = await validateNpmPackages({
        repoRoot: '/repo',
        strict: true,
        concurrency: 20,
        manifests,
        fetchFn: mockFetch,
        nowMs,
        sleepFn: async () => {},
    });

    assert.equal(strictRes.ok, false, '--strict must fail when a package is missing');
    assert.ok(maxInFlight > 1, `expected parallel requests (maxInFlight=${maxInFlight})`);
    assert.equal(strictRes.privateSkippedCount, 1);
    assert.equal(strictRes.missing.length, 1);
    assert.equal(strictRes.missing[0].name, '@memberjunction/pkg-missing');
    assert.equal(strictRes.expiryWarnings.length, 1);
    assert.equal(strictRes.expiryWarnings[0].name, '@memberjunction/pkg-unseeded');
    assert.match(strictRes.expiryWarnings[0].reason, /2 days/);

    // Advisory mode exits ok even with missing package
    const advRes = await validateNpmPackages({
        repoRoot: '/repo',
        strict: false,
        concurrency: 20,
        manifests,
        fetchFn: mockFetch,
        nowMs,
        sleepFn: async () => {},
    });
    assert.equal(advRes.ok, true);
    assert.equal(advRes.missing.length, 1);

    // Direct expiry helper sanity check
    const safeExpiry = inspectTrustedPublisherExpiry({
        versions: { '6.3.0-edge.8': {} },
        'dist-tags': { edge: '6.3.0-edge.8' },
    });
    assert.equal(safeExpiry.warning, false);
});

// --- 4. #8482 Mixed-Changeset & Patch-Only LTS Line Guard ---

test('mixed-changeset-guard catches #8482 ignored+publishable mix, stray minor on LTS, major, and duplicates', () => {
    withTempDir((dir) => {
        mkdirSync(join(dir, '.changeset'), { recursive: true });
        writeFileSync(
            join(dir, '.changeset', 'config.json'),
            JSON.stringify({ ignore: ['mj_*'], fixed: [['@memberjunction/*']] })
        );
        // Mixed ignored + publishable (#8482)
        writeFileSync(
            join(dir, '.changeset', 'mixed-8482.md'),
            '---\n"@memberjunction/core": patch\n"mj_explorer": patch\n---\n\nMixed changeset\n'
        );
        // Stray minor on LTS line
        writeFileSync(
            join(dir, '.changeset', 'minor-on-lts.md'),
            '---\n"@memberjunction/core": minor\n---\n\nFeature bump\n'
        );
        // Unapproved major
        writeFileSync(
            join(dir, '.changeset', 'major-bump.md'),
            '---\n"@memberjunction/core": major\n---\n\nBreaking\n'
        );

        const resLts = checkMixedChangesets({ repoRoot: dir, line: 'lts/6.2' });
        assert.equal(resLts.ok, false);
        const codes = new Set(resLts.violations.map((v) => v.code));
        assert.ok(codes.has('MIXED_IGNORED_AND_PUBLISHABLE'), 'must catch #8482');
        assert.ok(codes.has('STRAY_MINOR_ON_PATCH_LINE'), 'must catch minor on lts/6.2');
        assert.ok(codes.has('UNAPPROVED_MAJOR_BUMP'), 'must catch unapproved major');

        // On next, minor is allowed when alone and valid
        const cleanDir = join(dir, 'clean');
        mkdirSync(join(cleanDir, '.changeset'), { recursive: true });
        writeFileSync(join(cleanDir, '.changeset', 'config.json'), JSON.stringify({ ignore: ['mj_*'] }));
        writeFileSync(
            join(cleanDir, '.changeset', 'ok.md'),
            '---\n"@memberjunction/core": minor\n---\n\nValid minor on next\n'
        );
        assert.equal(checkMixedChangesets({ repoRoot: cleanDir, line: 'next' }).ok, true);
        assert.equal(checkMixedChangesets({ repoRoot: cleanDir, line: 'lts/6.2' }).ok, false);
    });
});

// --- 5. 5-Dimensional Publish Reconciliation & 200/421 Partial-Publish Recovery ---

test('evaluateFiveDimensionalState handles 200/421 partial publish roll-forward without re-versioning & enforces hard stops', () => {
    const packages = Array.from({ length: 421 }, (_, i) => ({
        name: `@memberjunction/pkg-${String(i).padStart(3, '0')}`,
        targetVersion: '6.3.0-edge.9',
        targetDistTag: 'edge',
    }));
    const checkpoint = {
        targetVersion: '6.3.0-edge.9',
        tagName: 'v6.3.0-edge.9',
        distTag: 'edge',
        releaseSha: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
        packages,
    };

    // Simulate 200/421 published
    const partialRead = {};
    for (let i = 0; i < 421; i++) {
        partialRead[packages[i].name] = {
            exists: i < 200,
            distTags: i < 200 ? { edge: '6.3.0-edge.9', latest: '6.2.8' } : { latest: '6.2.8' },
        };
    }

    const partial = evaluateFiveDimensionalState({
        checkpoint,
        executionState: 'FAILED_MID_UPLOAD',
        registryReads: [partialRead, partialRead],
        publishLogText: 'npm error code ENEEDAUTH\n+ @memberjunction/pkg-000@6.3.0-edge.9\n',
        gitState: { tagExists: false, tagSha: null, ghReleaseExists: false },
        postReleaseState: { backMergeLanded: false, ledgerRecorded: false, notesPrExists: false },
        expectedLatestVersion: '6.2.8',
    });

    assert.equal(partial.ok, true);
    assert.equal(partial.dimensions.artifacts, 'PARTIAL');
    assert.equal(partial.counts.verifiedPublished, 200);
    assert.equal(partial.counts.remainingUnpublished, 221);
    assert.equal(partial.reVersionPermitted, false, 'MUST NEVER re-version on partial publish');
    assert.equal(partial.rePublishPermitted, true);
    assert.equal(partial.recommendedAction, 'ROLL_FORWARD_REMAINING_PACKAGES');
    assert.equal(partial.skipPackages.length, 200);
    assert.equal(partial.remainingPackages.length, 221);
    assert.equal(partial.hadEneedauth, true);

    // Hard stop: TAG_SHA_CONFLICT
    const badTag = evaluateFiveDimensionalState({
        checkpoint,
        executionState: 'COMPLETED',
        registryReads: [partialRead, partialRead],
        gitState: { tagExists: true, tagSha: 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb', ghReleaseExists: true },
    });
    assert.equal(badTag.ok, false);
    assert.equal(badTag.recommendedAction, 'HARD_STOP_ESCALATE');
    assert.equal(badTag.dimensions.git, 'TAG_SHA_CONFLICT');

    // Hard stop: LATEST_CORRUPTED (edge publish moved latest!)
    const corruptedRead = {
        ...partialRead,
        '@memberjunction/pkg-000': {
            exists: true,
            distTags: { edge: '6.3.0-edge.9', latest: '6.3.0-edge.9' },
        },
    };
    const badLatest = evaluateFiveDimensionalState({
        checkpoint,
        executionState: 'COMPLETED',
        registryReads: [corruptedRead, corruptedRead],
        expectedLatestVersion: '6.2.8',
    });
    assert.equal(badLatest.ok, false);
    assert.equal(badLatest.dimensions.channels, 'LATEST_CORRUPTED');
    assert.equal(badLatest.recommendedAction, 'HARD_STOP_ESCALATE');

    // Parse publish log check
    const logParsed = parsePublishLog('New tag:  @memberjunction/core@6.3.0-edge.9\nnpm error code ENEEDAUTH\n');
    assert.equal(logParsed.hadEneedauth, true);
    assert.ok(logParsed.publishedSpecs.has('@memberjunction/core@6.3.0-edge.9'));
});

// --- 6. Parallel 27-Repo Estate Matrix Planner ---

test('buildEstateMatrixPlan classifies 27 repos into pass-through, selective-republish (topological), pinned, and template', () => {
    assert.equal(satisfiesPeerRange('6.3.0-edge.9', '>=6.3.0-edge.4 <6.4.0'), true);
    assert.equal(satisfiesPeerRange('6.3.0-edge.9', '>=6.2.0 <6.3.0'), false);
    assert.equal(satisfiesPeerRange('6.2.9', '^6.2.0'), true);

    const manifest = {
        source: 'test-27-repo-estate',
        repositories: [
            { name: 'open-app-template', repository: 'MemberJunction/open-app-template', publishEligible: false, targetLine: '6.3', mjPeerRange: '>=6.3.0-edge.4 <6.4.0' },
            // 21 clean pass-through consumers
            ...Array.from({ length: 21 }, (_, i) => ({
                name: `app-clean-${i + 1}`,
                repository: `MemberJunction/app-clean-${i + 1}`,
                layer: (i % 4) + 1,
                targetLine: '6.3',
                mjPeerRange: '>=6.3.0-edge.4 <6.4.0',
                pendingChangesets: 0,
            })),
            // 3 dirty repos needing selective topological republish (B depends on A, C depends on B)
            { name: 'app-dirty-a', repository: 'MemberJunction/app-dirty-a', layer: 1, targetLine: '6.3', mjPeerRange: '>=6.3.0-edge.4 <6.4.0', pendingChangesets: 1, dependsOn: [] },
            { name: 'app-dirty-b', repository: 'MemberJunction/app-dirty-b', layer: 2, targetLine: '6.3', mjPeerRange: '>=6.3.0-edge.4 <6.4.0', pendingChangesets: 2, dependsOn: ['app-dirty-a'] },
            { name: 'app-dirty-c', repository: 'MemberJunction/app-dirty-c', layer: 3, targetLine: '6.3', mjPeerRange: '>=6.3.0-edge.4 <6.4.0', requiresCompatFix: true, dependsOn: ['app-dirty-b'] },
            // 2 repos pinned to 6.2
            { name: 'app-pinned-62-a', repository: 'MemberJunction/app-pinned-62-a', layer: 2, targetLine: '6.2', mjPeerRange: '>=6.2.0 <6.3.0', pendingChangesets: 0 },
            { name: 'app-pinned-62-b', repository: 'MemberJunction/app-pinned-62-b', layer: 3, targetLine: '6.2', mjPeerRange: '>=6.2.0 <6.3.0', pendingChangesets: 0 },
        ],
    };

    const plan = buildEstateMatrixPlan({
        repoRoot: REPO_ROOT,
        targetVersion: '6.3.0-edge.9',
        distTag: 'edge',
        mode: 'weekly-edge',
        estateManifestObj: manifest,
    });

    assert.equal(plan.ok, true);
    assert.equal(plan.counts.totalRepos, 27);
    assert.equal(plan.counts.passThroughConsumers, 21);
    assert.equal(plan.counts.selectiveRepublish, 3);
    assert.equal(plan.counts.pinnedOtherLine, 2);
    assert.equal(plan.counts.templateConsumers, 1);
    assert.equal(plan.counts.parallelMatrixJobs, 25); // all except 2 pinned-other-line
    assert.deepEqual(plan.selectivePublishWaves, [
        { wave: 1, repos: ['app-dirty-a'] },
        { wave: 2, repos: ['app-dirty-b'] },
        { wave: 3, repos: ['app-dirty-c'] },
    ]);
    assert.equal(plan.clearanceScope, 'NOT_CERTIFIED');

    // Cycle detection fails closed
    assert.throws(
        () =>
            sortSelectivePublishOrder([
                { name: 'x', dependsOn: ['y'] },
                { name: 'y', dependsOn: ['x'] },
            ]),
        /circular dependency/
    );
});

// --- 7. LTS-First Cyber Fast-Track Ordering ---

test('buildCyberFastTrackPlan enforces LTS-First sequence (lts/6.2 -> lts/6.1 -> lts/5 -> next), fails closed out-of-order, and refuses new packages', () => {
    assert.equal(resolveLtsBranchForLineKey('5.51'), 'lts/5');
    assert.equal(resolveLtsBranchForLineKey('6.2'), 'lts/6.2');
    assert.equal(resolveLtsBranchForLineKey('6.1'), 'lts/6.1');

    // Isolated fixture release-lines.json (never depends on live repo release state)
    withTempDir((fixtureDir) => {
        writeFileSync(
            join(fixtureDir, 'release-lines.json'),
            JSON.stringify({
                edge: { newest: '6.3.0-edge.8', releases: {} },
                lines: {
                    '5.51': { status: 'maintenance', certifiedBuild: '5.51.0', newest: '5.51.11', releases: {} },
                    '6.1': { status: 'maintenance', certifiedBuild: '6.1.4', newest: '6.1.14', releases: {} },
                    '6.2': { status: 'certified', certifiedBuild: '6.2.2', newest: '6.2.8', releases: {} },
                },
            })
        );

        const plan = buildCyberFastTrackPlan({
            repoRoot: fixtureDir,
            mode: 'lts-cyber-fast-track',
            requestedLine: 'lts/6.2',
            newPackagesCount: 0,
        });
        assert.equal(plan.ok, true);
        assert.deepEqual(plan.enforcedSequence, ['lts/6.2', 'lts/6.1', 'lts/5', 'next']);
        assert.equal(plan.orderedWaves[0].phase, 'PRODUCTION_LATEST_FIRST');
        assert.equal(plan.orderedWaves[0].distTag, 'latest');
        assert.equal(plan.orderedWaves[0].secondaryDistTag, 'lts-6.2');
        assert.equal(plan.orderedWaves[3].phase, 'EDGE_PATCH_LAST');

        // Refuses new npm packages in cyber fast-track mode
        const refused = buildCyberFastTrackPlan({
            repoRoot: fixtureDir,
            mode: 'lts-cyber-fast-track',
            requestedLine: 'lts/6.2',
            newPackagesCount: 2,
        });
        assert.equal(refused.ok, false);
        assert.match(refused.errors[0], /0 interactive 2FA prompts/);

        // Wave #2 MUST FAIL CLOSED unless Wave #1 production latest is verified live!
        const wave2Blocked = buildCyberFastTrackPlan({
            repoRoot: fixtureDir,
            mode: 'lts-cyber-fast-track',
            requestedLine: 'lts/6.1',
            newPackagesCount: 0,
        });
        assert.equal(wave2Blocked.ok, false);
        assert.match(wave2Blocked.errors[0], /LTS-First ordering violation/);

        // Once verifiedPriorWaves=true (or observedNpmLatest advanced past 6.2.8), Wave #2 passes!
        const wave2Cleared = buildCyberFastTrackPlan({
            repoRoot: fixtureDir,
            mode: 'lts-cyber-fast-track',
            requestedLine: 'lts/6.1',
            newPackagesCount: 0,
            observedNpmLatest: '6.2.9',
        });
        assert.equal(wave2Cleared.ok, true);
        assert.equal(wave2Cleared.requestedWaveOrder, 2);
    });
});

// --- 8. Release Notes Extraction (pre.json delta) + Shape Gate Compliance ---

test('collectReleaseNotesContext reads pre.json delta with 0 truncation and produces shape-valid releases/vX.md', () => {
    withTempDir((dir) => {
        seedFixtureRepo(dir);
        const ctx = collectReleaseNotesContext({ repoRoot: dir, prevTag: 'v6.3.0-edge.8', targetRef: 'HEAD', includePendingChangesets: true });
        assert.equal(ctx.preMode, true);
        assert.equal(ctx.selectedChangesetCount, 2, 'must exclude already-consumed old-consumed-1');
        assert.ok(!ctx.changesets.some((c) => c.id === 'old-consumed-1'));

        const rendered = renderReleaseNotesAndComms({
            version: '6.3.0-edge.9',
            mode: 'weekly-edge',
            line: 'next',
            context: ctx,
        });
        assert.equal(rendered.targetFilePath, 'releases/v6.3.0-edge.9.md');
        assert.ok(rendered.markdown.includes(BUSL_6X_STANDING_LINE), '6.x release notes must include BUSL standing line');
        assert.match(rendered.releaseChatSummary, /v6\.3\.0-edge\.9/);
        assert.match(rendered.devGroupSummary, /Changesets Included:\*\* 2/);

        // Validate against MJ's OWN official release notes shape gate!
        const shapeProblems = checkReleaseNotesShape(rendered.markdown);
        assert.deepEqual(shapeProblems, [], `generated notes must satisfy check-release-notes-shape.mjs: ${JSON.stringify(shapeProblems)}`);
    });
});

// --- 9. Receipt Integrity & End-to-End Dry Run + Partial-Publish --resume ---

test('ReceiptStore detects tampering and refuses mismatched mode/line on --resume', () => {
    withTempDir((dir) => {
        const store = new ReceiptStore(dir, 'run-integrity-1');
        const state = store.initOrLoad({
            mode: 'weekly-edge',
            line: 'next',
            pinnedSha: 'abc123',
            dryRun: true,
            resume: false,
        });
        assert.equal(state.receiptHash, computeCanonicalHash(state, 'receiptHash'));

        // Refuses mismatched line on resume
        assert.throws(
            () => store.initOrLoad({ mode: 'weekly-edge', line: 'lts/6.2', pinnedSha: 'abc123', dryRun: true, resume: true }),
            /receipt was created for/
        );

        // Tamper with receipt on disk -> fails closed
        const tampered = JSON.parse(readFileSync(store.statePath, 'utf8'));
        tampered.line = 'lts/5';
        writeFileSync(store.statePath, JSON.stringify(tampered, null, 2));
        assert.throws(
            () => store.initOrLoad({ mode: 'weekly-edge', line: 'lts/5', pinnedSha: 'abc123', dryRun: true, resume: true }),
            /receipt integrity check failed/
        );
    });
});

test('executeReleaseTrain runs full 8-step weekly-edge dry run AND 200/421 partial-publish --resume recovery end-to-end', async () => {
    await withTempDirAsync(async (dir) => {
        seedFixtureRepo(dir, { pkgCount: 10 });
        const receiptDir = join(dir, 'receipts');

        // Pass 1: simulate partial publish stall at 5/10 (equivalent ratio to 200/421)
        const args1 = parseReleaseTrainArgs([
            '--mode', 'weekly-edge',
            '--line', 'next',
            '--dry-run',
            '--simulate-partial-publish', '5/10',
            '--receipt-dir', receiptDir,
            '--repo-root', dir,
            '--json',
        ]);
        const res1 = await executeReleaseTrain(args1, { skipRegistryNetwork: true, logger: () => {} });
        assert.equal(res1.ok, true);
        assert.equal(res1.state, 'RECONCILING');
        assert.equal(res1.haltedForReconcile, true);
        assert.equal(res1.steps['publish-reconcile'].status, 'reconciling');

        // Pass 2: --resume skips steps 1-4 and rolls forward ONLY the remaining 5 packages without re-versioning!
        const args2 = parseReleaseTrainArgs([
            '--mode', 'weekly-edge',
            '--line', 'next',
            '--dry-run',
            '--resume', res1.runId,
            '--receipt-dir', receiptDir,
            '--repo-root', dir,
            '--json',
        ]);
        const res2 = await executeReleaseTrain(args2, { skipRegistryNetwork: true, logger: () => {} });
        assert.equal(res2.ok, true);
        assert.equal(res2.state, 'VERIFIED');
        assert.equal(res2.haltedForReconcile, false);

        const store = new ReceiptStore(receiptDir, res1.runId);
        const pubReceipt = store.loadStepReceipt('publish-reconcile');
        assert.equal(pubReceipt.resumedFromPartial, true);
        assert.equal(pubReceipt.rollForwardSummary.skippedAlreadyPublishedCount, 5);
        assert.equal(pubReceipt.rollForwardSummary.resumedAndPublishedCount, 5);
        assert.equal(pubReceipt.rollForwardSummary.reVersioned, false);
        assert.equal(pubReceipt.reconciliation.dimensions.artifacts, 'COMPLETE');
    });
});

test('executeReleaseTrain fails closed in preflight when a restricted package is configured under public scope', async () => {
    await withTempDirAsync(async (dir) => {
        seedFixtureRepo(dir, { pkgCount: 4, withRestrictedPkg: true });
        const receiptDir = join(dir, 'receipts');
        const args = parseReleaseTrainArgs([
            '--mode', 'weekly-edge',
            '--line', 'next',
            '--dry-run',
            '--receipt-dir', receiptDir,
            '--repo-root', dir,
            '--json',
        ]);
        const res = await executeReleaseTrain(args, { skipRegistryNetwork: true, logger: () => {} });
        assert.equal(res.ok, false);
        assert.equal(res.state, 'FAILED');
        assert.equal(res.failedStep, 'preflight');
    });
});

test('--tier public-public cannot loosen restricted packages and requireManifest fails closed', () => {
    const restrictedOverride = evaluateSeedVisibilityGuard({
        name: '@memberjunction/secret-pkg',
        requestedAccess: 'public',
        requestedProvenance: true,
        pkgJson: { publishConfig: { access: 'restricted' } },
        explicitTier: 'public-public',
    });
    assert.equal(restrictedOverride.allowed, false, 'explicitTier must NEVER loosen restricted package');
    assert.equal(restrictedOverride.resolution.tier, VISIBILITY_TIERS.RESTRICTED);

    const missingManifest = evaluateSeedVisibilityGuard({
        name: '@memberjunction/nonexistent-pkg',
        requestedAccess: 'public',
        requestedProvenance: true,
        pkgJson: null,
        requireManifest: true,
    });
    assert.equal(missingManifest.allowed, false, 'missing manifest must fail closed');
    assert.equal(missingManifest.resolution.tier, VISIBILITY_TIERS.RESTRICTED);
});

test('empty registryReads fails closed as READ_ERROR; CDN lag disagreement holds in RECONCILING; absent dist-tag lags', () => {
    const checkpoint = {
        targetVersion: '6.3.0-edge.9',
        tagName: 'v6.3.0-edge.9',
        distTag: 'edge',
        releaseSha: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
        packages: [{ name: '@memberjunction/core', targetVersion: '6.3.0-edge.9', targetDistTag: 'edge' }],
    };

    // empty registryReads -> READ_ERROR + HARD_STOP
    const noReads = evaluateFiveDimensionalState({ checkpoint, registryReads: [] });
    assert.equal(noReads.ok, false);
    assert.equal(noReads.dimensions.artifacts, 'READ_ERROR');
    assert.equal(noReads.recommendedAction, 'HARD_STOP_ESCALATE');

    // registry reads say missing, publish.log says published -> HOLD_IN_RECONCILING (CDN lag!)
    const lag = evaluateFiveDimensionalState({
        checkpoint,
        registryReads: [
            { '@memberjunction/core': { exists: false, distTags: {} } },
            { '@memberjunction/core': { exists: false, distTags: {} } },
        ],
        publishLogText: '+ @memberjunction/core@6.3.0-edge.9\n',
    });
    assert.equal(lag.cdnLagDetected, true);
    assert.equal(lag.recommendedAction, 'HOLD_IN_RECONCILING');
    assert.equal(lag.nextRunState, 'RECONCILING');

    // version exists, but target dist-tag is ABSENT -> PARTIAL_TAG_LAG (not CONVERGED!)
    const missingTag = evaluateFiveDimensionalState({
        checkpoint,
        registryReads: [
            { '@memberjunction/core': { exists: true, distTags: {} } },
            { '@memberjunction/core': { exists: true, distTags: {} } },
        ],
    });
    assert.equal(missingTag.dimensions.channels, 'PARTIAL_TAG_LAG');
    assert.equal(missingTag.recommendedAction, 'CATCH_UP_DIST_TAGS_ONLY');
});

test('ReceiptStore refuses --resume across dryRun <-> live boundaries and mismatched --pinned-sha', () => {
    withTempDir((dir) => {
        const store = new ReceiptStore(dir, 'run-h5-1');
        store.initOrLoad({ mode: 'weekly-edge', line: 'next', pinnedSha: 'sha-aaa', dryRun: true, resume: false });

        assert.throws(
            () => store.initOrLoad({ mode: 'weekly-edge', line: 'next', pinnedSha: 'sha-aaa', dryRun: false, resume: true }),
            /dryRun mismatch/
        );
        assert.throws(
            () => store.initOrLoad({ mode: 'weekly-edge', line: 'next', pinnedSha: 'sha-bbb', dryRun: true, resume: true }),
            /differs from stored pinnedSha/
        );
    });
});

test('single-step run never marks VERIFIED; cyber Wave #1 enforces private advisory embargo (no public PR)', async () => {
    await withTempDirAsync(async (dir) => {
        seedFixtureRepo(dir, { pkgCount: 4 });
        // Switch fixture to patch-only changeset for LTS line
        rmSync(join(dir, '.changeset', 'new-feature-a.md'));
        const receiptDir = join(dir, 'receipts');

        const singleStepArgs = parseReleaseTrainArgs([
            '--mode', 'lts-cyber-fast-track',
            '--line', 'lts/6.2',
            '--dry-run',
            '--offline',
            '--step', 'cut-and-draft-pr',
            '--receipt-dir', receiptDir,
            '--repo-root', dir,
            '--json',
        ]);
        const res = await executeReleaseTrain(singleStepArgs, { logger: () => {} });
        assert.equal(res.ok, true);
        assert.notEqual(res.state, 'VERIFIED', 'single-step run must NOT report VERIFIED');

        const store = new ReceiptStore(receiptDir, res.runId);
        const cutReceipt = store.loadStepReceipt('cut-and-draft-pr');
        assert.equal(cutReceipt.embargoPrivateAdvisoryMode, true, 'Wave #1 owning latest MUST enforce private advisory embargo');
        assert.equal(cutReceipt.draftPr, null, 'must NOT plan a public PR during embargo');
    });
});

test('evaluateFiveDimensionalState accepts ancestor tag SHA and detects hijacked latest without expectedLatestVersion', () => {
    const checkpoint = {
        runId: 'train-next-20261230T000000Z-abc123',
        line: 'next',
        releaseSha: 'aaa111',
        targetVersion: '6.3.0-edge.9',
        tagName: 'v6.3.0-edge.9',
        distTag: 'edge',
        packages: [
            { name: '@memberjunction/core', targetVersion: '6.3.0-edge.9', targetDistTag: 'edge' },
        ],
    };
    const fullRead = {
        '@memberjunction/core': { exists: true, distTags: { edge: '6.3.0-edge.9', latest: '6.2.8' } },
    };

    // Tag SHA is a descendant merge commit of releaseSha -> TAG_MATCHES_SHA & COMPLETE_NO_ACTION!
    const okAncestry = evaluateFiveDimensionalState({
        checkpoint,
        executionState: 'COMPLETED',
        registryReads: [fullRead, fullRead],
        gitState: { tagExists: true, tagSha: 'bbb222', tagContainsReleaseSha: true, ghReleaseExists: true },
        postReleaseState: { backMergeLanded: true, ledgerRecorded: true, notesPrExists: true },
    });
    assert.equal(okAncestry.dimensions.git, 'TAG_MATCHES_SHA');
    assert.equal(okAncestry.recommendedAction, 'COMPLETE_NO_ACTION');

    // Non-ancestor tag SHA still hard-stops as TAG_SHA_CONFLICT
    const badAncestry = evaluateFiveDimensionalState({
        checkpoint,
        executionState: 'COMPLETED',
        registryReads: [fullRead, fullRead],
        gitState: { tagExists: true, tagSha: 'ccc333', tagContainsReleaseSha: false, ghReleaseExists: true },
        postReleaseState: { backMergeLanded: true, ledgerRecorded: true, notesPrExists: true },
    });
    assert.equal(badAncestry.dimensions.git, 'TAG_SHA_CONFLICT');
    assert.equal(badAncestry.recommendedAction, 'HARD_STOP_ESCALATE');

    // Hijacked latest detected WITHOUT passing expectedLatestVersion!
    const hijackedRead = {
        '@memberjunction/core': { exists: true, distTags: { edge: '6.3.0-edge.9', latest: '6.3.0-edge.9' } },
    };
    const hijacked = evaluateFiveDimensionalState({
        checkpoint,
        executionState: 'FAILED_MID_UPLOAD',
        registryReads: [hijackedRead, hijackedRead],
        gitState: { tagExists: false, tagSha: null, ghReleaseExists: false },
        postReleaseState: { backMergeLanded: false, ledgerRecorded: false, notesPrExists: false },
    });
    assert.equal(hijacked.dimensions.channels, 'LATEST_CORRUPTED');
    assert.equal(hijacked.recommendedAction, 'HARD_STOP_ESCALATE');
});

test('neutral runId/checkpoint, deferred PR on 0-commit LTS tip, and --step cut-and-draft-pr cannot bypass LTS-First gate', async () => {
    await withTempDirAsync(async (repo) => {
        seedFixtureRepo(repo, { pkgCount: 2 });

        // runId & checkpoint never contain mode/cyber
        const neutralRunId = generateRunId('lts-cyber-fast-track', 'lts/6.2');
        assert.match(neutralRunId, /^train-lts-6\.2-/);
        assert.ok(!neutralRunId.includes('cyber'));

        const ckpt = buildPrePublishCheckpoint({
            repoRoot: repo,
            runId: neutralRunId,
            mode: 'lts-cyber-fast-track',
            line: 'lts/6.2',
            releaseSha: 'abc1234',
            targetVersion: '6.2.9',
            distTag: 'latest',
        });
        assert.equal(Object.prototype.hasOwnProperty.call(ckpt, 'mode'), false);

        // Invoking --step cut-and-draft-pr on Wave #2 (lts/6.1) without verifiedPriorWaves MUST fail closed!
        const receiptDir = join(repo, 'receipts-m1');
        const blocked = await executeReleaseTrain(
            {
                mode: 'lts-cyber-fast-track',
                line: 'lts/6.1',
                pinnedSha: null,
                dryRun: true,
                offline: true,
                resume: null,
                receiptDir,
                repoRoot: repo,
                onlyStep: 'cut-and-draft-pr',
                simulatePartialPublish: null,
                estateManifest: null,
                visibilityPolicy: null,
                publishLogPath: null,
                verifiedPriorWaves: false,
                json: true,
            },
            { skipRegistryNetwork: true }
        );
        assert.equal(blocked.ok, false);
        assert.equal(blocked.failedStep, 'cut-and-draft-pr');
        assert.match(blocked.steps['cut-and-draft-pr'].summary, /LTS-First gate refused/);

        // On an LTS branch where pinnedSha equals baseBranch tip (0 commits ahead), Draft PR defers until bump!
        execFileSync('git', ['branch', 'lts/6.1'], { cwd: repo, stdio: 'ignore' });
        const receiptDirLts = join(repo, 'receipts-h11');
        const ltsCut = await executeReleaseTrain(
            {
                mode: 'lts-cyber-fast-track',
                line: 'lts/6.1',
                pinnedSha: null,
                dryRun: true,
                offline: true,
                resume: null,
                receiptDir: receiptDirLts,
                repoRoot: repo,
                onlyStep: 'cut-and-draft-pr',
                simulatePartialPublish: null,
                estateManifest: null,
                visibilityPolicy: null,
                publishLogPath: null,
                verifiedPriorWaves: true,
                json: true,
            },
            { skipRegistryNetwork: true }
        );
        assert.equal(ltsCut.ok, true);
        const cutReceipt = JSON.parse(readFileSync(join(ltsCut.receiptDir, 'steps', 'cut-and-draft-pr.json'), 'utf8'));
        assert.equal(cutReceipt.prDeferredUntilBump, true);
        assert.equal(cutReceipt.draftPr.deferredUntilBump, true);
    });
});

test('dry-run preflight calls registry when not offline, and live preflight fails when HEAD != pinnedSha', async () => {
    await withTempDirAsync(async (repo) => {
        const git = seedFixtureRepo(repo, { pkgCount: 2 });

        // With skipRegistryNetwork: false, dry-run MUST invoke fetchFn (never silently skip to offline!)
        let fetchCalls = 0;
        const dryRes = await runPreflight({
            repoRoot: repo,
            mode: 'weekly-edge',
            line: 'next',
            pinnedSha: null,
            dryRun: true,
            skipRegistryNetwork: false,
            fetchFn: async () => {
                fetchCalls++;
                return { status: 200, ok: true, json: async () => ({ 'dist-tags': { latest: '6.2.8' }, time: { created: '2025-01-01T00:00:00.000Z' } }) };
            },
        });
        assert.equal(dryRes.ok, true);
        assert.ok(fetchCalls >= 2, `expected >=2 registry fetches, got ${fetchCalls}`);

        // Live preflight MUST fail when HEAD differs from pinnedSha!
        const firstSha = git(['rev-parse', 'HEAD']);
        writeFileSync(join(repo, 'README.md'), 'second commit\n');
        git(['add', 'README.md']);
        git(['commit', '-m', 'second commit']);

        const prevToken = process.env.GH_TOKEN;
        process.env.GH_TOKEN = 'test-token-for-unit-check';
        try {
            const liveMismatch = await runPreflight({
                repoRoot: repo,
                mode: 'weekly-edge',
                line: 'next',
                pinnedSha: firstSha,
                dryRun: false,
                skipRegistryNetwork: true,
            });
            assert.equal(liveMismatch.ok, false);
            assert.equal(liveMismatch.checks.gitHygiene.headMatchesPin, false);
            assert.ok(liveMismatch.errors.some((e) => /does not match pinned commit/.test(e)));
        } finally {
            if (prevToken === undefined) delete process.env.GH_TOKEN;
            else process.env.GH_TOKEN = prevToken;
        }
    });
});

test('loadCanonicalReleaseLines prefers next ledger over stale lts/* snapshot', async () => {
    await withTempDirAsync(async (repo) => {
        const git = seedFixtureRepo(repo, { pkgCount: 2 });
        git(['checkout', '-b', 'lts/6.2']);
        writeFileSync(join(repo, 'release-lines.json'), JSON.stringify({ edge: { newest: null, releases: {} }, lines: {} }, null, 2));
        git(['add', 'release-lines.json']);
        git(['commit', '-m', 'stale lts/6.2 ledger snapshot']);

        const plan = buildCyberFastTrackPlan({
            repoRoot: repo,
            mode: 'lts-cyber-fast-track',
            requestedLine: 'lts/6.2',
        });
        assert.equal(plan.ok, true);
        assert.equal(plan.orderedWaves[0].branch, 'lts/6.2');
        assert.equal(plan.orderedWaves[0].status, 'certified');
        assert.equal(plan.orderedWaves[0].currentNewest, '6.2.8');
    });
});

test('npm-era lockfile detection, notes do not block step 6, strictOriginNext fails closed, neutral chat summary', async () => {
    const { detectPackageManager } = await import('../lib/prep-version-checkpoint.mjs');
    const { loadCanonicalReleaseLinesWithMeta } = await import('../lib/release-lines-loader.mjs');

    await withTempDirAsync(async (repo) => {
        const git = seedFixtureRepo(repo, { pkgCount: 2 });

        // npm-era tree (package-lock.json only) detects npm; pnpm-lock.yaml detects pnpm
        writeFileSync(join(repo, 'package-lock.json'), '{"name":"test","lockfileVersion":3}\n');
        assert.deepEqual(detectPackageManager(repo), { pm: 'npm', lockfile: 'package-lock.json' });
        writeFileSync(join(repo, 'pnpm-lock.yaml'), 'lockfileVersion: 9.0\n');
        assert.deepEqual(detectPackageManager(repo), { pm: 'pnpm', lockfile: 'pnpm-lock.yaml' });

        // strictOriginNext fails closed on lts/* when origin/next ref does not exist!
        git(['checkout', '-b', 'lts/6.2']);
        assert.throws(
            () => loadCanonicalReleaseLinesWithMeta(repo, { strictOriginNext: true }),
            /cannot read canonical origin\/next:release-lines\.json/
        );

        // missing release notes does NOT block COMPLETE_NO_ACTION in publish-reconcile (Step 8 runs after Step 6!)
        const ckpt = {
            runId: 'train-next-20261230T000000Z-abc123',
            line: 'next',
            releaseSha: 'aaa111',
            targetVersion: '6.3.0-edge.9',
            tagName: 'v6.3.0-edge.9',
            distTag: 'edge',
            packages: [{ name: '@memberjunction/core', targetVersion: '6.3.0-edge.9', targetDistTag: 'edge' }],
        };
        const fullRead = { '@memberjunction/core': { exists: true, distTags: { edge: '6.3.0-edge.9', latest: '6.2.8' } } };
        const rec = evaluateFiveDimensionalState({
            checkpoint: ckpt,
            executionState: 'COMPLETED',
            registryReads: [fullRead, fullRead],
            gitState: { tagExists: true, tagSha: 'bbb222', tagContainsReleaseSha: true, ghReleaseExists: true },
            postReleaseState: { backMergeLanded: true, ledgerRecorded: true, notesPrExists: false },
        });
        assert.equal(rec.recommendedAction, 'COMPLETE_NO_ACTION');
        assert.equal(rec.nextRunState, 'VERIFIED');

        // releaseChatSummary omits mode string (never prints lts-cyber-fast-track)
        const rendered = renderReleaseNotesAndComms({
            version: '6.2.9',
            mode: 'lts-cyber-fast-track',
            line: 'lts/6.2',
            context: { prevTag: 'v6.2.8', targetRef: 'HEAD', preMode: false, changesets: [], commits: [] },
        });
        assert.ok(!rendered.releaseChatSummary.includes('cyber'));
    });
});

test('missing CLI option values reject next flag (--publish-log --dry-run) and trailing --step', () => {
    assert.throws(
        () => parseReleaseTrainArgs(['--mode', 'weekly-edge', '--line', 'next', '--publish-log', '--dry-run']),
        /requires a value/
    );
    assert.throws(
        () => parseReleaseTrainArgs(['--mode', 'weekly-edge', '--line', 'next', '--dry-run', '--step']),
        /requires a value/
    );
});

test('first Edge release after candidate cut targets X.(Y+1).0-edge.0 instead of closed X.Y stream', async () => {
    const { computeReleaseTarget } = await import('../lib/cut-and-draft-pr.mjs');
    await withTempDirAsync(async (repo) => {
        const git = seedFixtureRepo(repo, { pkgCount: 2 });
        // Simulate state right after `candidate-cut.mjs reenter` for 6.2.0:
        // MJServer is at 6.2.0, pre.json is freshly re-entered (changesets: []),
        // opening minor changeset exists, and release-lines.json still has edge.newest = 6.2.0-edge.8.
        writeFileSync(
            join(repo, 'packages', 'MJServer', 'package.json'),
            JSON.stringify({ name: '@memberjunction/server', version: '6.2.0' }, null, 2)
        );
        writeFileSync(
            join(repo, '.changeset', 'pre.json'),
            JSON.stringify({ mode: 'pre', tag: 'edge', initialVersions: { '@memberjunction/core': '6.2.0' }, changesets: [] }, null, 2)
        );
        writeFileSync(
            join(repo, 'release-lines.json'),
            JSON.stringify({ edge: { newest: '6.2.0-edge.8', releases: {} }, lines: { '6.2': { status: 'candidate', newest: '6.2.0', releases: {} } } }, null, 2)
        );
        git(['add', '.']);
        git(['commit', '-m', 'post-cut reenter 6.3 stream']);

        const target = computeReleaseTarget({ repoRoot: repo, mode: 'weekly-edge', line: 'next' });
        assert.equal(target.targetVersion, '6.3.0-edge.0');
        assert.equal(target.prepBranch, 'release/v6.3-edge0-prep');
    });
});

test('terminal-only rePublish, live recovery dispatch, integrity/gitHead check, 2-read dist-tag quorum, and superseded tags', async () => {
    const { runPublishReconcile } = await import('../lib/publish-reconcile.mjs');
    const ckpt = {
        runId: 'train-next-20261230T000000Z-abc123',
        line: 'next',
        releaseSha: 'aaa111',
        targetVersion: '6.3.0-edge.9',
        tagName: 'v6.3.0-edge.9',
        distTag: 'edge',
        packages: [
            { name: '@memberjunction/core', targetVersion: '6.3.0-edge.9', targetDistTag: 'edge' },
            { name: '@memberjunction/global', targetVersion: '6.3.0-edge.9', targetDistTag: 'edge' },
        ],
    };

    // executionState UNKNOWN refuses rePublishPermitted on partial publish!
    const partialMap = {
        '@memberjunction/core': { exists: true, distTags: { edge: '6.3.0-edge.9' }, integrity: 'sha512-aaa', gitHead: 'aaa111' },
        '@memberjunction/global': { exists: false, distTags: {} },
    };
    const unknownExec = evaluateFiveDimensionalState({
        checkpoint: ckpt,
        executionState: 'UNKNOWN',
        registryReads: [partialMap, partialMap],
    });
    assert.equal(unknownExec.rePublishPermitted, false);
    assert.equal(unknownExec.recommendedAction, 'HOLD_IN_RECONCILING');

    // One read map omits a package -> READ_ERROR (never silently passes on 1 read!)
    const missingFromRead2 = { '@memberjunction/core': partialMap['@memberjunction/core'] };
    const incomplete = evaluateFiveDimensionalState({
        checkpoint: ckpt,
        executionState: 'COMPLETED',
        registryReads: [partialMap, missingFromRead2],
    });
    assert.equal(incomplete.dimensions.artifacts, 'READ_ERROR');
    assert.equal(incomplete.ok, false);

    // Disagreeing dist-tags between read1 and read2 -> HOLD_IN_RECONCILING
    const fullA = {
        '@memberjunction/core': { exists: true, distTags: { edge: '6.3.0-edge.8' }, integrity: 'sha512-aaa', gitHead: 'aaa111' },
        '@memberjunction/global': { exists: true, distTags: { edge: '6.3.0-edge.9' }, integrity: 'sha512-bbb', gitHead: 'aaa111' },
    };
    const fullB = {
        '@memberjunction/core': { exists: true, distTags: { edge: '6.3.0-edge.9' }, integrity: 'sha512-aaa', gitHead: 'aaa111' },
        '@memberjunction/global': { exists: true, distTags: { edge: '6.3.0-edge.9' }, integrity: 'sha512-bbb', gitHead: 'aaa111' },
    };
    const tagDisagree = evaluateFiveDimensionalState({
        checkpoint: ckpt,
        executionState: 'COMPLETED',
        registryReads: [fullA, fullB],
    });
    assert.equal(tagDisagree.cdnLagDetected, true);
    assert.equal(tagDisagree.recommendedAction, 'HOLD_IN_RECONCILING');

    // Newer version already owns dist-tag -> SUPERSEDED (never recommends CATCH_UP_DIST_TAGS_ONLY!)
    const supersededMap = {
        '@memberjunction/core': { exists: true, distTags: { edge: '6.3.0-edge.10' }, integrity: 'sha512-aaa', gitHead: 'aaa111' },
        '@memberjunction/global': { exists: true, distTags: { edge: '6.3.0-edge.10' }, integrity: 'sha512-bbb', gitHead: 'aaa111' },
    };
    const superseded = evaluateFiveDimensionalState({
        checkpoint: ckpt,
        executionState: 'COMPLETED',
        registryReads: [supersededMap, supersededMap],
        gitState: { tagExists: true, tagSha: 'aaa111', tagContainsReleaseSha: true, ghReleaseExists: true },
        postReleaseState: { backMergeLanded: true, ledgerRecorded: true, notesPrExists: true },
    });
    assert.equal(superseded.dimensions.channels, 'SUPERSEDED');
    assert.equal(superseded.recommendedAction, 'COMPLETE_NO_ACTION');

    // Mismatched gitHead provenance triggers INTEGRITY_MISMATCH hard stop!
    const badProv = {
        '@memberjunction/core': { exists: true, distTags: { edge: '6.3.0-edge.9' }, integrity: 'sha512-aaa', gitHead: 'deadbeef' },
        '@memberjunction/global': { exists: true, distTags: { edge: '6.3.0-edge.9' }, integrity: 'sha512-bbb', gitHead: 'aaa111' },
    };
    const badIntegrity = evaluateFiveDimensionalState({
        checkpoint: ckpt,
        executionState: 'COMPLETED',
        registryReads: [badProv, badProv],
    });
    assert.equal(badIntegrity.dimensions.artifacts, 'INTEGRITY_MISMATCH');
    assert.equal(badIntegrity.recommendedAction, 'HARD_STOP_ESCALATE');

    // Live --resume dispatches recovery on terminal FAILED_MID_UPLOAD and re-probes!
    await withTempDirAsync(async (repo) => {
        const git = seedFixtureRepo(repo, { pkgCount: 2 });
        git(['update-ref', 'refs/remotes/origin/next', 'HEAD']);
        let dispatched = 0;
        let probeCalls = 0;
        const ltsCkpt = { ...ckpt, line: 'lts/6.2', distTag: 'latest' };
        const res = await runPublishReconcile({
            repoRoot: repo,
            checkpoint: ltsCkpt,
            dryRun: false,
            resuming: true,
            skipRemoteFetch: true,
            executionProbeFn: async () => (dispatched === 0 ? 'FAILED_MID_UPLOAD' : 'COMPLETED'),
            registryProbeFn: async () => {
                probeCalls++;
                return dispatched === 0 ? [partialMap, partialMap] : [fullB, fullB];
            },
            dispatchRecoveryPublishFn: async () => {
                dispatched++;
                return { dispatched: true, reVersioned: false };
            },
        });
        assert.equal(dispatched, 1);
        assert.equal(probeCalls, 2);
        assert.equal(res.recoveryDispatch.dispatched, true);
        assert.equal(res.reconciliation.counts.verifiedPublished, 2);
    });
});

test('workspace-private mismatch, manifest parse errors, explicit targetLine precedence, and exact git-ref release notes', async () => {
    // Consumer pinned to 6.1 with broad ^6.1.0 MUST stay pinned-other-line on 6.2.9!
    const plan = buildEstateMatrixPlan({
        repoRoot: REPO_ROOT,
        targetVersion: '6.2.9',
        distTag: 'latest',
        estateManifestObj: {
            repositories: [
                {
                    name: 'pinned-61-app',
                    repository: 'example/pinned-61-app',
                    targetLine: '6.1',
                    mjPeerRange: '^6.1.0',
                    pendingChangesets: 2,
                },
            ],
        },
    });
    assert.equal(plan.counts.pinnedOtherLine, 1);
    assert.equal(plan.counts.selectiveRepublish, 0);

    // Policy workspace-private without "private": true AND malformed JSON both fail preflight!
    await withTempDirAsync(async (repo) => {
        seedFixtureRepo(repo, { pkgCount: 2 });
        const brokenDir = join(repo, 'packages', 'BrokenJson');
        mkdirSync(brokenDir, { recursive: true });
        writeFileSync(join(brokenDir, 'package.json'), '{ invalid json');

        const res = await runPreflight({
            repoRoot: repo,
            mode: 'weekly-edge',
            line: 'next',
            pinnedSha: null,
            dryRun: true,
            skipRegistryNetwork: true,
        });
        assert.equal(res.ok, false);
        assert.ok(res.errors.some((e) => e.includes('MANIFEST_PARSE_ERROR')));
    });

    // Without includePendingChangesets, unconsumed working-tree .changeset/*.md are excluded!
    await withTempDirAsync(async (repo) => {
        seedFixtureRepo(repo, { pkgCount: 2 });
        const strictCtx = collectReleaseNotesContext({ repoRoot: repo, targetRef: 'HEAD', includePendingChangesets: false });
        // Only the 2 IDs in pre.json (old-consumed-1, old-consumed-2 — of which old-consumed-1 has a .md)
        assert.equal(strictCtx.changesets.some((c) => c.id === 'new-feature-a'), false);
    });
});

test('embargo obligation persists across ledger flip, post-embargo resume skips re-versioning, and unindexed step receipts fail closed', async () => {
    const { runCutAndDraftPr } = await import('../lib/cut-and-draft-pr.mjs');
    const { runPrepVersionAndCheckpoint } = await import('../lib/prep-version-checkpoint.mjs');
    await withTempDirAsync(async (repo) => {
        const git = seedFixtureRepo(repo, { pkgCount: 2 });
        writeFileSync(join(repo, 'pnpm-lock.yaml'), 'lockfileVersion: 9.0\n');
        git(['add', 'pnpm-lock.yaml']);
        git(['commit', '-m', 'add lockfile']);
        git(['update-ref', 'refs/remotes/origin/next', 'HEAD']);
        const sha = git(['rev-parse', 'HEAD']);

        // Initial Wave #1 embargo on lts/6.2 (certified) -> PRIVATE_PUBLICATION_HANDOFF
        const cut1 = await runCutAndDraftPr({
            repoRoot: repo,
            mode: 'lts-cyber-fast-track',
            line: 'lts/6.2',
            pinnedSha: sha,
            runId: 'train-lts-6.2-test',
            dryRun: false,
            preflightPassed: true,
        });
        assert.equal(cut1.status, 'reconciling');
        assert.equal(cut1.handoffAction, 'PRIVATE_PUBLICATION_HANDOFF');
        assert.equal(cut1.target.targetVersion, '6.2.9');

        // Flip ledger so lts/6.2 is now maintenance (and newest advanced to 6.2.9!)
        writeFileSync(
            join(repo, 'release-lines.json'),
            JSON.stringify({ edge: { newest: '6.3.0-edge.8', releases: {} }, lines: { '6.2': { status: 'maintenance', newest: '6.2.9', releases: {} } } }, null, 2)
        );
        git(['add', 'release-lines.json']);
        git(['commit', '-m', 'flip ledger after private publish']);
        git(['update-ref', 'refs/remotes/origin/next', 'HEAD']);

        // Resuming WITHOUT --verified-embargo-published MUST STILL halt!
        const cutStillBlocked = await runCutAndDraftPr({
            repoRoot: repo,
            mode: 'lts-cyber-fast-track',
            line: 'lts/6.2',
            pinnedSha: sha,
            runId: 'train-lts-6.2-test',
            dryRun: false,
            preflightPassed: true,
            persistedTarget: cut1.target,
            persistedEmbargoObligation: true,
        });
        assert.equal(cutStillBlocked.status, 'reconciling');
        assert.equal(cutStillBlocked.target.targetVersion, '6.2.9');

        // Resuming WITH --verified-embargo-published preserves 6.2.9 (NOT 6.2.10) and skips re-versioning!
        const cutCleared = await runCutAndDraftPr({
            repoRoot: repo,
            mode: 'lts-cyber-fast-track',
            line: 'lts/6.2',
            pinnedSha: sha,
            runId: 'train-lts-6.2-test',
            dryRun: false,
            preflightPassed: true,
            verifiedEmbargoPublished: true,
            persistedTarget: cut1.target,
            persistedEmbargoObligation: true,
        });
        assert.equal(cutCleared.status, 'passed');
        assert.equal(cutCleared.postPublishDirectReconcile, true);
        assert.equal(cutCleared.target.targetVersion, '6.2.9');

        const store = new ReceiptStore(join(repo, 'receipts'), 'train-lts-6.2-test');
        const state = store.initOrLoad({ mode: 'lts-cyber-fast-track', line: 'lts/6.2', pinnedSha: sha, dryRun: false, resume: false });
        const prepPost = await runPrepVersionAndCheckpoint({
            repoRoot: repo,
            runId: state.runId,
            mode: 'lts-cyber-fast-track',
            line: 'lts/6.2',
            target: cutCleared.target,
            pinnedSha: sha,
            dryRun: false,
            receiptStore: store,
            cutReceipt: cutCleared,
        });
        assert.equal(prepPost.postPublishDirectReconcile, true);
        assert.equal(prepPost.targetVersion, '6.2.9');

        // Unindexed step receipt file planted in steps/ directory MUST be rejected when runState is passed!
        const forged = { step: 'preflight', runId: 'other-run', dryRun: true, pinnedSha: sha, status: 'passed' };
        forged.receiptHash = computeCanonicalHash(forged, 'receiptHash');
        writeFileSync(join(store.stepsDir, 'preflight.json'), JSON.stringify(forged, null, 2));
        assert.throws(() => store.loadStepReceipt('preflight', state), /not bound to current run index/);
    });
});

test('strict checkpoint verifier, provenance requirement, superseded-unpublished stop, workspace-private mismatch TDZ, quorum & unpinned consumer', async () => {
    const { verifyPrePublishCheckpoint } = await import('../../../.github/scripts/verify-pre-publish-checkpoint.mjs');

    // Malformed JSON and tampered checkpointHash fail closed in verifyPrePublishCheckpoint!
    await withTempDirAsync(async (repo) => {
        const git = seedFixtureRepo(repo, { pkgCount: 2 });
        writeFileSync(join(repo, 'pre-publish-checkpoint.json'), '{ malformed json');
        assert.throws(() => verifyPrePublishCheckpoint({ repoRoot: repo }), /malformed JSON/);

        const sha = git(['rev-parse', 'HEAD']);
        const badHashCkpt = {
            schemaVersion: 1,
            runId: 'train-next-test',
            line: 'next',
            releaseSha: sha,
            targetVersion: '6.3.0-edge.8',
            tagName: 'v6.3.0-edge.8',
            distTag: 'edge',
            checkpointHash: '0000000000000000000000000000000000000000000000000000000000000000',
        };
        writeFileSync(join(repo, 'pre-publish-checkpoint.json'), JSON.stringify(badHashCkpt));
        assert.throws(() => verifyPrePublishCheckpoint({ repoRoot: repo }), /SHA-256 integrity verification/);

        // validateNpmPackages policy workspace-private without "private": true returns visibilityErrors cleanly (no TDZ!)
        const res = await validateNpmPackages({
            repoRoot: repo,
            strict: true,
            policy: {
                allowedPublicScopes: ['@memberjunction/'],
                restrictedScopes: [],
                restrictedPackages: [],
                packageOverrides: { '@memberjunction/server': 'workspace-private' },
            },
            fetchFn: async () => ({ status: 200, ok: true, json: async () => ({ time: { created: '2025-01-01T00:00:00.000Z' } }) }),
        });
        assert.equal(res.ok, false);
        assert.ok(res.visibilityErrors.some((e) => e.error.includes('POLICY_MANIFEST_MISMATCH')));
    });

    const ckpt = {
        runId: 'train-next-test',
        line: 'next',
        releaseSha: 'aaa111',
        targetVersion: '6.3.0-edge.9',
        tagName: 'v6.3.0-edge.9',
        distTag: 'edge',
        packages: [{ name: '@memberjunction/core', targetVersion: '6.3.0-edge.9', targetDistTag: 'edge' }],
    };

    // Live requireIntegrityEvidence rejects missing gitHead/attestations/expectedIntegrity!
    const noProv = { '@memberjunction/core': { exists: true, distTags: { edge: '6.3.0-edge.9' }, integrity: 'sha512-x' } };
    const h7 = evaluateFiveDimensionalState({
        checkpoint: ckpt,
        executionState: 'COMPLETED',
        registryReads: [noProv, noProv],
        requireIntegrityEvidence: true,
    });
    assert.equal(h7.dimensions.artifacts, 'INTEGRITY_MISMATCH');

    // Missing target version behind newer dist-tag hard-stops (NEVER rePublishPermitted!)
    const behindNewer = { '@memberjunction/core': { exists: false, distTags: { edge: '6.3.0-edge.10' } } };
    const h9 = evaluateFiveDimensionalState({
        checkpoint: ckpt,
        executionState: 'FAILED_MID_UPLOAD',
        registryReads: [behindNewer, behindNewer],
    });
    assert.equal(h9.rePublishPermitted, false);
    assert.equal(h9.recommendedAction, 'HARD_STOP_ESCALATE');

    // Single read rejected as READ_ERROR; contradictory `latest` across 2 reads holds in RECONCILING!
    const singleRead = evaluateFiveDimensionalState({
        checkpoint: ckpt,
        executionState: 'COMPLETED',
        registryReads: [noProv],
    });
    assert.equal(singleRead.dimensions.artifacts, 'READ_ERROR');
    const latestA = { '@memberjunction/core': { exists: true, distTags: { edge: '6.3.0-edge.9', latest: '6.2.8' }, integrity: 'sha512-x', gitHead: 'aaa111' } };
    const latestB = { '@memberjunction/core': { exists: true, distTags: { edge: '6.3.0-edge.9', latest: '6.2.9' }, integrity: 'sha512-x', gitHead: 'aaa111' } };
    const m2 = evaluateFiveDimensionalState({
        checkpoint: ckpt,
        executionState: 'COMPLETED',
        registryReads: [latestA, latestB],
    });
    assert.equal(m2.cdnLagDetected, true);
    assert.equal(m2.recommendedAction, 'HOLD_IN_RECONCILING');

    // SUPERSEDED still enforces missing git tag & bookkeeping (does NOT jump to COMPLETE_NO_ACTION!)
    const sup = { '@memberjunction/core': { exists: true, distTags: { edge: '6.3.0-edge.10', latest: '6.2.8' }, integrity: 'sha512-x', gitHead: 'aaa111' } };
    const m3 = evaluateFiveDimensionalState({
        checkpoint: ckpt,
        executionState: 'COMPLETED',
        registryReads: [sup, sup],
        gitState: { tagExists: false, tagSha: null, ghReleaseExists: false },
        postReleaseState: { backMergeLanded: false, ledgerRecorded: false, notesPrExists: false },
    });
    assert.equal(m3.dimensions.channels, 'SUPERSEDED');
    assert.equal(m3.recommendedAction, 'FINISH_GIT_TAG_AND_GH_RELEASE_ONLY');

    // Unpinned incompatible consumer with pending changesets classifies as selective-republish (NOT pinned-other-line!)
    const m6Plan = buildEstateMatrixPlan({
        repoRoot: REPO_ROOT,
        targetVersion: '6.2.9',
        distTag: 'latest',
        estateManifestObj: {
            repositories: [
                { name: 'unpinned-incompat', repository: 'example/unpinned-incompat', mjPeerRange: '^5.0.0', pendingChangesets: 1 },
            ],
        },
    });
    assert.equal(m6Plan.counts.selectiveRepublish, 1);
    assert.equal(m6Plan.counts.pinnedOtherLine, 0);
});

test('embargo persisted at ordering, foreign/tampered checkpoint rejected, unverified attestation rejected, missing indexed receipt throws, live Step 8 refuses pre-bump SHA', async () => {
    const { runPrepVersionAndCheckpoint } = await import('../lib/prep-version-checkpoint.mjs');
    await withTempDirAsync(async (repo) => {
        const git = seedFixtureRepo(repo, { pkgCount: 2 });
        writeFileSync(join(repo, 'pnpm-lock.yaml'), 'lockfileVersion: 9.0\n');
        git(['add', 'pnpm-lock.yaml']);
        git(['commit', '-m', 'lockfile']);
        git(['update-ref', 'refs/remotes/origin/next', 'HEAD']);
        const sha = git(['rev-parse', 'HEAD']);

        // Ordering step persists embargoObligation BEFORE cut step ever runs!
        const rDir = join(repo, 'receipts-c1');
        const orderRun = await executeReleaseTrain(
            {
                mode: 'lts-cyber-fast-track',
                line: 'lts/6.2',
                pinnedSha: sha,
                dryRun: true,
                offline: true,
                resume: null,
                receiptDir: rDir,
                repoRoot: repo,
                onlyStep: 'cyber-fast-track-order',
                simulatePartialPublish: null,
                estateManifest: null,
                visibilityPolicy: null,
                publishLogPath: null,
                verifiedPriorWaves: false,
                json: true,
            },
            { skipRegistryNetwork: true }
        );
        assert.equal(orderRun.ok, true);
        const savedState = JSON.parse(readFileSync(orderRun.statePath, 'utf8'));
        assert.equal(savedState.embargoObligation?.required, true);
        assert.equal(savedState.target?.targetVersion, '6.2.9');

        // Foreign checkpoint (from another run targeting 6.2.10) rejected by loadCheckpoint(runState, prepReceipt)!
        const store = new ReceiptStore(join(repo, 'receipts-h4'), 'train-lts-6.2-orig');
        const st = store.initOrLoad({ mode: 'lts-cyber-fast-track', line: 'lts/6.2', pinnedSha: sha, dryRun: false, resume: false });
        st.target = { targetVersion: '6.2.9' };
        store.saveState(st);
        const foreignCkpt = {
            schemaVersion: 1,
            runId: 'train-lts-6.2-foreign',
            line: 'lts/6.2',
            releaseSha: sha,
            targetVersion: '6.2.10',
            tagName: 'v6.2.10',
            distTag: 'latest',
            packages: [],
        };
        store.saveCheckpoint(foreignCkpt);
        assert.throws(() => store.loadCheckpoint(st, { checkpointHash: foreignCkpt.checkpointHash, releaseSha: sha }), /does not match run target/);

        // Tampered private checkpoint fails closed on import!
        writeFileSync(
            join(repo, 'pre-publish-checkpoint.json'),
            JSON.stringify({ runId: 'priv', line: 'lts/6.2', targetVersion: '6.2.9', releaseSha: sha, checkpointHash: 'bad' })
        );
        await assert.rejects(
            () =>
                runPrepVersionAndCheckpoint({
                    repoRoot: repo,
                    runId: st.runId,
                    mode: 'lts-cyber-fast-track',
                    line: 'lts/6.2',
                    target: { targetVersion: '6.2.9', distTag: 'latest', embargoPrivateAdvisoryMode: true },
                    pinnedSha: sha,
                    dryRun: false,
                    receiptStore: store,
                    cutReceipt: { postPublishDirectReconcile: true },
                }),
            /SHA-256 integrity check failed/
        );
        rmSync(join(repo, 'pre-publish-checkpoint.json'));

        // Missing indexed receipt file MUST throw (never return null and re-execute!)
        store.saveStepReceipt(st, 'preflight', { status: 'passed', ok: true, summary: 'ok' });
        rmSync(join(store.stepsDir, 'preflight.json'));
        assert.throws(() => store.loadStepReceipt('preflight', st), /indexed step receipt "preflight" is missing/);

        // Unverified hasAttestations alone does NOT satisfy requireIntegrityEvidence!
        const ckpt = {
            runId: st.runId,
            line: 'next',
            releaseSha: sha,
            targetVersion: '6.3.0-edge.9',
            tagName: 'v6.3.0-edge.9',
            distTag: 'edge',
            packages: [{ name: '@memberjunction/core', targetVersion: '6.3.0-edge.9', targetDistTag: 'edge' }],
        };
        const unverifiedAttest = {
            '@memberjunction/core': { exists: true, distTags: { edge: '6.3.0-edge.9' }, integrity: 'sha512-x', hasAttestations: true },
        };
        const h7 = evaluateFiveDimensionalState({
            checkpoint: ckpt,
            executionState: 'COMPLETED',
            registryReads: [unverifiedAttest, unverifiedAttest],
            requireIntegrityEvidence: true,
        });
        assert.equal(h7.dimensions.artifacts, 'INTEGRITY_MISMATCH');

        // Standalone live Step 8 without verified tag or checkpoint fails closed!
        const rNotes = await executeReleaseTrain({
            mode: 'weekly-edge',
            line: 'next',
            pinnedSha: sha,
            dryRun: false,
            offline: false,
            resume: null,
            receiptDir: join(repo, 'receipts-m7'),
            repoRoot: repo,
            onlyStep: 'release-notes-and-comms',
            simulatePartialPublish: null,
            estateManifest: null,
            visibilityPolicy: null,
            publishLogPath: null,
            verifiedPriorWaves: false,
            json: true,
        });
        assert.equal(rNotes.ok, false);
        assert.match(rNotes.steps['release-notes-and-comms'].summary, /requires either git tag|validated checkpoint/);
    });
});

test('consecutive recovery dispatch replaces token A with token B and persists active run B with rePublishPermitted=false', async () => {
    const { runPublishReconcile } = await import('../lib/publish-reconcile.mjs');
    await withTempDirAsync(async (repo) => {
        const git = seedFixtureRepo(repo, { pkgCount: 2 });
        git(['update-ref', 'refs/remotes/origin/next', 'HEAD']);
        const sha = git(['rev-parse', 'HEAD']);

        const ckpt = {
            runId: 'train-lts-6.2-consec',
            line: 'lts/6.2',
            releaseSha: sha,
            targetVersion: '6.2.9',
            tagName: 'v6.2.9',
            distTag: 'latest',
            checkpointHash: 'a'.repeat(64),
            packages: [
                { name: '@memberjunction/core', targetVersion: '6.2.9', targetDistTag: 'latest' },
                { name: '@memberjunction/global', targetVersion: '6.2.9', targetDistTag: 'latest' },
            ],
        };
        const partial = {
            '@memberjunction/core': { exists: true, distTags: { latest: '6.2.9' }, integrity: 'sha512-x', gitHead: sha },
            '@memberjunction/global': { exists: false, distTags: {} },
        };

        const seenTokens = [];
        const res = await runPublishReconcile({
            repoRoot: repo,
            checkpoint: ckpt,
            dryRun: false,
            resuming: true,
            skipRemoteFetch: true,
            pendingRecoveryCorrelation: {
                pendingCorrelation: true,
                recoveryDispatchId: 'rec-aaa111',
                dispatchedAtMs: 1000,
                ignoreRunIds: [40],
            },
            executionProbeFn: async (_c, ctx) => {
                seenTokens.push(ctx.expectedRecoveryDispatchId);
                if (ctx.expectedRecoveryDispatchId === 'rec-aaa111') {
                    return { executionState: 'FAILED_MID_UPLOAD', runId: 41, strictlyCorrelated: true };
                }
                if (ctx.expectedRecoveryDispatchId === 'rec-bbb222') {
                    return { executionState: 'ACTIVE', runId: 42, strictlyCorrelated: true };
                }
                return { executionState: 'UNKNOWN', runId: null, strictlyCorrelated: false };
            },
            registryProbeFn: async () => [partial, partial],
            dispatchRecoveryPublishFn: async () => ({
                dispatched: true,
                recoveryDispatchId: 'rec-bbb222',
                dispatchedRunId: 42,
                dispatchedAtMs: 2000,
            }),
        });

        assert.deepEqual(seenTokens, ['rec-aaa111', 'rec-bbb222']);
        assert.equal(res.activePublishRunId, 42);
        assert.equal(res.reconciliation.dimensions.execution, 'ACTIVE');
        assert.equal(res.reconciliation.rePublishPermitted, false);
        assert.equal(res.executionProbe.strictlyCorrelated, true);
    });
});

test('CodeQL security hardening: canonicalizeNpmPackageName, full encodePackageName, and private defaultReceiptDir', () => {
    assert.equal(canonicalizeNpmPackageName('@memberjunction/core'), '@memberjunction/core');
    assert.equal(canonicalizeNpmPackageName('mj-cli'), 'mj-cli');
    for (const bad of [
        '',
        '@memberjunction/core/../../etc/passwd',
        '@memberjunction/core?token=leak',
        '@memberjunction/core#frag',
        '../secret',
        '@MemberJunction/Core',
        'a'.repeat(215),
    ]) {
        assert.throws(() => canonicalizeNpmPackageName(bad), /npm package name/i);
    }

    assert.equal(encodePackageName('@memberjunction/core'), '%40memberjunction%2Fcore');
    assert.equal(encodePackageName('a/b/c'), 'a%2Fb%2Fc');

    const prevOverride = process.env.MJ_RELEASE_RECEIPT_DIR;
    const prevRunner = process.env.RUNNER_TEMP;
    try {
        delete process.env.MJ_RELEASE_RECEIPT_DIR;
        delete process.env.RUNNER_TEMP;
        const dir = defaultReceiptDir();
        assert.ok(!dir.startsWith(tmpdir()), `defaultReceiptDir must not reside in shared os.tmpdir(): ${dir}`);
        assert.ok(dir.endsWith('mj-release-receipts'));
    } finally {
        if (prevOverride !== undefined) process.env.MJ_RELEASE_RECEIPT_DIR = prevOverride;
        if (prevRunner !== undefined) process.env.RUNNER_TEMP = prevRunner;
    }
});

test('prep-version-and-checkpoint refuses to invoke npm/pnpm when prep HEAD advances with unapproved source changes', async () => {
    await withTempDirAsync(async (dir) => {
        const git = (args) => execFileSync('git', args, { cwd: dir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
        git(['init', '-b', 'prep']);
        git(['config', 'user.name', 'Test']);
        git(['config', 'user.email', 'test@example.com']);
        mkdirSync(join(dir, 'packages', 'MJServer'), { recursive: true });
        writeFileSync(join(dir, 'package-lock.json'), '{}\n');
        writeFileSync(join(dir, 'packages', 'MJServer', 'package.json'), JSON.stringify({ name: '@memberjunction/server', version: '6.3.0-edge.8' }, null, 2) + '\n');
        writeFileSync(join(dir, 'source.js'), 'export const v = 1;\n');
        git(['add', '.']);
        git(['commit', '-m', 'approved commit A']);
        const shaA = git(['rev-parse', 'HEAD']);

        // Advance prep branch with unapproved source change (commit B)
        writeFileSync(join(dir, 'source.js'), 'export const v = 2; // unapproved\n');
        git(['add', 'source.js']);
        git(['commit', '-m', 'unapproved commit B']);

        // Put a stub `npm` outside the git repo so working tree stays clean
        const binDir = mkdtempSync(join(tmpdir(), 'mj-stub-npm-'));
        const markerFile = join(binDir, 'npm-was-invoked');
        const stubNpm = join(binDir, 'npm');
        writeFileSync(stubNpm, `#!/bin/sh\necho "$@" > "${markerFile}"\nexit 42\n`, { mode: 0o755 });
        const prevPath = process.env.PATH;
        process.env.PATH = `${binDir}:${prevPath}`;
        try {
            await assert.rejects(
                () =>
                    runPrepVersionAndCheckpoint({
                        repoRoot: dir,
                        runId: 'run-unapproved-test',
                        mode: 'weekly-edge',
                        line: 'next',
                        target: {
                            line: 'next',
                            baseBranch: 'main',
                            prepBranch: 'prep',
                            targetVersion: '6.3.0-edge.9',
                            tagName: 'v6.3.0-edge.9',
                            distTag: 'edge',
                            embargoPrivateAdvisoryMode: false,
                        },
                        pinnedSha: shaA,
                        dryRun: false,
                        receiptStore: null,
                    }),
                /does not match approved SHA/i
            );
            assert.equal(
                (() => {
                    try { readFileSync(markerFile); return true; } catch { return false; }
                })(),
                false,
                'npm must NEVER be invoked when HEAD differs from approved pinnedSha'
            );
        } finally {
            process.env.PATH = prevPath;
            rmSync(binDir, { recursive: true, force: true });
        }
    });
});

test('publish-reconcile tag check returns TAG_SHA_CONFLICT on drifted source, and TAG_MATCHES_SHA on clean merge or version.generated.ts', async () => {
    await withTempDirAsync(async (dir) => {
        const git = (args) => execFileSync('git', args, { cwd: dir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
        git(['init', '-b', 'main']);
        git(['config', 'user.name', 'Test']);
        git(['config', 'user.email', 'test@example.com']);
        mkdirSync(join(dir, 'packages', 'GraphQLDataProvider', 'src'), { recursive: true });
        writeFileSync(join(dir, 'source.js'), 'export const ok = true;\n');
        writeFileSync(join(dir, 'packages', 'GraphQLDataProvider', 'src', 'version.generated.ts'), 'export const VERSION = "6.3.0-edge.8";\n');
        writeFileSync(join(dir, 'release-lines.json'), JSON.stringify({ edge: { releases: { '6.3.0-edge.9': {} } }, lines: {} }, null, 2) + '\n');
        git(['add', '.']);
        git(['commit', '-m', 'checkpoint commit A']);
        const shaA = git(['rev-parse', 'HEAD']);

        // Stub `gh release view` outside the git repo so working tree stays clean
        const binDir = mkdtempSync(join(tmpdir(), 'mj-stub-gh-'));
        writeFileSync(join(binDir, 'gh'), '#!/bin/sh\nexit 0\n', { mode: 0o755 });

        const ckpt = {
            schemaVersion: 1,
            runId: 'run-tag-check',
            line: 'next',
            releaseSha: shaA,
            targetVersion: '6.3.0-edge.9',
            tagName: 'v6.3.0-edge.9',
            distTag: 'edge',
            packages: [{ name: '@memberjunction/core', targetVersion: '6.3.0-edge.9', targetDistTag: 'edge' }],
        };
        const fullRead = { '@memberjunction/core': { exists: true, distTags: { edge: '6.3.0-edge.9', latest: '6.2.8' } } };

        const prevPath = process.env.PATH;
        process.env.PATH = `${binDir}:${prevPath}`;
        try {
            // Case 1: Tag on commit B with changed source.js -> TAG_SHA_CONFLICT
            writeFileSync(join(dir, 'source.js'), 'export const ok = false; // tampered\n');
            git(['add', 'source.js']);
            git(['commit', '-m', 'drifted commit B']);
            const shaB = git(['rev-parse', 'HEAD']);
            git(['tag', 'v6.3.0-edge.9', shaB]);
            git(['update-ref', 'refs/remotes/origin/next', shaB]);

            const badRes = await runPublishReconcile({
                repoRoot: dir,
                checkpoint: ckpt,
                dryRun: false,
                skipRemoteFetch: true,
                executionProbeFn: () => 'COMPLETED',
                registryProbeFn: () => [fullRead, fullRead],
            });
            assert.equal(badRes.reconciliation.dimensions.git, 'TAG_SHA_CONFLICT');
            assert.equal(badRes.reconciliation.recommendedAction, 'HARD_STOP_ESCALATE');

            // Case 2: Tag on post-release commit changing ONLY packages/GraphQLDataProvider/src/version.generated.ts -> TAG_MATCHES_SHA
            git(['reset', '--hard', shaA]);
            git(['tag', '-d', 'v6.3.0-edge.9']);
            writeFileSync(join(dir, 'packages', 'GraphQLDataProvider', 'src', 'version.generated.ts'), 'export const VERSION = "6.3.0-edge.9";\n');
            git(['add', 'packages/GraphQLDataProvider/src/version.generated.ts']);
            git(['commit', '-m', 'chore: post-release generated files']);
            const shaGen = git(['rev-parse', 'HEAD']);
            git(['tag', 'v6.3.0-edge.9', shaGen]);
            git(['update-ref', 'refs/remotes/origin/next', shaGen]);

            const genRes = await runPublishReconcile({
                repoRoot: dir,
                checkpoint: ckpt,
                dryRun: false,
                skipRemoteFetch: true,
                executionProbeFn: () => 'COMPLETED',
                registryProbeFn: () => [fullRead, fullRead],
            });
            assert.equal(genRes.reconciliation.dimensions.git, 'TAG_MATCHES_SHA');

            // Case 3: Valid empty merge commit (identical tree) -> TAG_MATCHES_SHA
            git(['reset', '--hard', shaA]);
            git(['tag', '-d', 'v6.3.0-edge.9']);
            git(['commit', '--allow-empty', '-m', 'Merge release PR']);
            const shaMerge = git(['rev-parse', 'HEAD']);
            git(['tag', 'v6.3.0-edge.9', shaMerge]);
            git(['update-ref', 'refs/remotes/origin/next', shaMerge]);

            const mergeRes = await runPublishReconcile({
                repoRoot: dir,
                checkpoint: ckpt,
                dryRun: false,
                skipRemoteFetch: true,
                executionProbeFn: () => 'COMPLETED',
                registryProbeFn: () => [fullRead, fullRead],
            });
            assert.equal(mergeRes.reconciliation.dimensions.git, 'TAG_MATCHES_SHA');
        } finally {
            process.env.PATH = prevPath;
            rmSync(binDir, { recursive: true, force: true });
        }
    });
});

test('probeRegistryQuorum resolves pnpm 6.x npm SLSA v1 attestation gitCommit when gitHead is absent and retries transient 429', async () => {
    const releaseSha = '04f0f96ca7ea6fb037dd8a6b8ed2c06f0952aaa8';
    const tarballBytes = Buffer.from('deterministic-tarball-payload');
    const cryptoMod = await import('node:crypto');
    const sha512Buf = cryptoMod.createHash('sha512').update(tarballBytes).digest();
    const sri = `sha512-${sha512Buf.toString('base64')}`;
    const sha512Hex = sha512Buf.toString('hex');

    const slsaPayload = {
        subject: [{ name: 'pkg:npm/%40memberjunction/core@6.3.0-edge.8', digest: { sha512: sha512Hex } }],
        predicate: {
            buildDefinition: {
                resolvedDependencies: [{ uri: 'git+https://github.com/MemberJunction/MJ@refs/heads/main', digest: { gitCommit: releaseSha } }],
            },
        },
    };
    const attBundle = {
        attestations: [
            {
                predicateType: 'https://slsa.dev/provenance/v1',
                bundle: { dsseEnvelope: { payload: Buffer.from(JSON.stringify(slsaPayload)).toString('base64') } },
            },
        ],
    };

    const parsed = extractSlsaProvenanceCommit(attBundle, sri);
    assert.equal(parsed.gitCommit, releaseSha);
    assert.equal(parsed.subjectIntegrityMatched, true);

    // Mismatched integrity must be rejected
    const badParsed = extractSlsaProvenanceCommit(attBundle, 'sha512-AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA==');
    assert.equal(badParsed.gitCommit, null);
    assert.equal(badParsed.subjectIntegrityMatched, false);

    // Full probeRegistryQuorum with NO gitHead + transient 429 on first attempt -> retries and proves COMPLETE!
    let packumentHits = 0;
    const mockFetch = async (url) => {
        if (url.includes('/-/npm/v1/attestations/')) {
            return { ok: true, status: 200, json: async () => attBundle };
        }
        packumentHits++;
        if (packumentHits === 1) {
            return { ok: false, status: 429, json: async () => ({}) };
        }
        return {
            ok: true,
            status: 200,
            json: async () => ({
                'dist-tags': { edge: '6.3.0-edge.8', latest: '6.2.8' },
                versions: {
                    '6.3.0-edge.8': {
                        // Deliberately NO gitHead (real pnpm publish shape!)
                        dist: {
                            integrity: sri,
                            attestations: { url: 'https://registry.npmjs.org/-/npm/v1/attestations/@memberjunction%2fcore@6.3.0-edge.8' },
                        },
                    },
                },
            }),
        };
    };

    const ckpt = {
        releaseSha,
        targetVersion: '6.3.0-edge.8',
        tagName: 'v6.3.0-edge.8',
        distTag: 'edge',
        packages: [{ name: '@memberjunction/core', targetVersion: '6.3.0-edge.8', targetDistTag: 'edge' }],
    };

    const [r1, r2] = await probeRegistryQuorum(ckpt, {
        fetchFn: mockFetch,
        delayBetweenReadsMs: 0,
        sleepFn: async () => {},
    });
    assert.ok(packumentHits >= 3, 'should have retried transient 429 and completed 2 quorum reads');
    assert.equal(r1['@memberjunction/core'].provenanceSource, 'slsa-attestation');
    assert.equal(r1['@memberjunction/core'].gitHead, releaseSha);
    assert.equal(r1['@memberjunction/core'].gitHeadMatchesCheckpoint, true);

    const evalRes = evaluateFiveDimensionalState({
        checkpoint: ckpt,
        executionState: 'COMPLETED',
        registryReads: [r1, r2],
        gitState: { tagExists: true, tagContainsReleaseSha: true, ghReleaseExists: true },
        postReleaseState: { backMergeLanded: true, ledgerRecorded: true, notesPrExists: true },
        requireIntegrityEvidence: true,
    });
    assert.equal(evalRes.dimensions.artifacts, 'COMPLETE');
    assert.equal(evalRes.recommendedAction, 'COMPLETE_NO_ACTION');
});

test('preflight detects missing Metadata_Sync and missing PG migration counterparts, and warns on pre-existing duplicate AI models', async () => {
    await withTempDirAsync(async (dir) => {
        const git = (args) => execFileSync('git', args, { cwd: dir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
        git(['init', '-b', 'next']);
        git(['config', 'user.name', 'Test']);
        git(['config', 'user.email', 'test@example.com']);
        mkdirSync(join(dir, 'migrations', 'v6'), { recursive: true });
        mkdirSync(join(dir, 'migrations-pg', 'v6'), { recursive: true });
        mkdirSync(join(dir, 'metadata', 'ai-models'), { recursive: true });
        mkdirSync(join(dir, 'metadata', 'entities'), { recursive: true });

        writeFileSync(join(dir, 'migrations', 'v6', 'V202610010000__v6.3.x__Metadata_Sync.sql'), '-- sync\n');
        writeFileSync(join(dir, 'migrations-pg', 'v6', 'V202610010000__v6.3.x__Metadata_Sync.pg.sql'), '-- sync pg\n');
        writeFileSync(join(dir, 'metadata', 'entities', '.entities.json'), '[]\n');
        // Pre-existing duplicate AI model on prior release tag
        writeFileSync(join(dir, 'metadata', 'ai-models', 'a.json'), JSON.stringify([{ fields: { Name: 'Nano Banana 2.1' } }]));
        writeFileSync(join(dir, 'metadata', 'ai-models', 'b.json'), JSON.stringify([{ fields: { Name: 'Nano Banana 2.1' } }]));
        git(['add', '.']);
        git(['commit', '-m', 'v6.2.8 base']);
        git(['tag', 'v6.2.8']);

        // Clean immediately after Metadata_Sync, and pre-existing AI model duplicate is a warning (not error)
        const cleanParity = checkMetadataSyncAndPgParity(dir, { line: 'next' });
        assert.equal(cleanParity.ok, true);
        const aiPreexisting = scanAiModelMetadata(dir);
        assert.equal(aiPreexisting.ok, true);
        assert.ok(aiPreexisting.warnings.some((w) => w.code === 'PREEXISTING_DUPLICATE_AI_MODEL_NAME'));

        // Modify metadata/ and add a v6 SQL migration without PG counterpart + introduce a NEW duplicate AI model
        writeFileSync(join(dir, 'metadata', 'entities', '.entities.json'), '[{"fields":{"Name":"New"}}]\n');
        writeFileSync(join(dir, 'migrations', 'v6', 'V202612300001__v6.3.x__Missing_PG.sql'), '-- tsql only\n');
        writeFileSync(join(dir, 'metadata', 'ai-models', 'c.json'), JSON.stringify([{ fields: { Name: 'Brand New Dup' } }]));
        writeFileSync(join(dir, 'metadata', 'ai-models', 'd.json'), JSON.stringify([{ fields: { Name: 'Brand New Dup' } }]));
        git(['add', '.']);
        git(['commit', '-m', 'post-sync metadata and missing pg']);

        const dirtyParity = checkMetadataSyncAndPgParity(dir, { line: 'next' });
        assert.equal(dirtyParity.ok, false);
        assert.equal(dirtyParity.metadataSyncRequired, true);
        assert.equal(dirtyParity.missingPgMigrations.length, 1);

        const aiNewDup = scanAiModelMetadata(dir);
        assert.equal(aiNewDup.ok, false);
        assert.ok(aiNewDup.issues.some((i) => i.code === 'DUPLICATE_AI_MODEL_NAME' && i.message.includes('Brand New Dup')));
    });
});

test('verify-pre-publish-checkpoint supports squash/rebase merges via releaseTreeSha and rejects drifted squash trees', async () => {
    await withTempDirAsync(async (dir) => {
        const git = (args) => execFileSync('git', args, { cwd: dir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
        git(['init', '-b', 'main']);
        git(['config', 'user.name', 'Test']);
        git(['config', 'user.email', 'test@example.com']);
        mkdirSync(join(dir, 'packages', 'MJServer'), { recursive: true });
        writeFileSync(join(dir, 'packages', 'MJServer', 'package.json'), JSON.stringify({ name: '@memberjunction/server', version: '6.3.0-edge.8' }, null, 2) + '\n');
        git(['add', '.']);
        git(['commit', '-m', 'base main']);

        // Prep branch bumps to edge.9 and builds checkpoint with releaseTreeSha
        git(['checkout', '-b', 'prep']);
        writeFileSync(join(dir, 'packages', 'MJServer', 'package.json'), JSON.stringify({ name: '@memberjunction/server', version: '6.3.0-edge.9' }, null, 2) + '\n');
        writeFileSync(join(dir, 'feature.js'), 'export const x = 1;\n');
        git(['add', '.']);
        git(['commit', '-m', 'bump edge.9']);
        const releaseSha = git(['rev-parse', 'HEAD']);

        const ckpt = buildPrePublishCheckpoint({
            repoRoot: dir,
            runId: 'run-squash-test',
            mode: 'weekly-edge',
            line: 'next',
            releaseSha,
            targetVersion: '6.3.0-edge.9',
            distTag: 'edge',
            verifyExactVersion: true,
        });
        assert.ok(typeof ckpt.releaseTreeSha === 'string' && ckpt.releaseTreeSha.length === 64);
        writeFileSync(join(dir, 'pre-publish-checkpoint.json'), JSON.stringify(ckpt, null, 2) + '\n');
        git(['add', 'pre-publish-checkpoint.json']);
        git(['commit', '-m', 'freeze checkpoint']);

        // Squash-merge prep into main (releaseSha is NOT an ancestor of HEAD!)
        git(['checkout', 'main']);
        git(['merge', '--squash', 'prep']);
        git(['commit', '-m', 'squash merge release PR']);

        const okSquash = verifyPrePublishCheckpoint({ repoRoot: dir });
        assert.equal(okSquash.checkpointVerified, true);
        assert.equal(okSquash.verificationMode, 'tree-hash-squash-or-rebase');

        // Mutating a source file on squash-merged main must fail closed
        writeFileSync(join(dir, 'feature.js'), 'export const x = 999;\n');
        git(['add', 'feature.js']);
        git(['commit', '-m', 'drifted source after squash']);
        assert.throws(() => verifyPrePublishCheckpoint({ repoRoot: dir }), /tree hash mismatch/i);
    });
});

test('mixed-changeset-guard handles inline YAML comments, --files scoping, and --allow-major; lts/5 excludes EOL lines; seed script allows pre-merge + relative policy', async () => {
    const parsed = parseChangesetFrontmatter('---\n"@memberjunction/core": patch # inline note\n---\n\nBody\n');
    assert.equal(parsed.parseErrors.length, 0);
    assert.equal(parsed.entries.length, 1);
    assert.equal(parsed.entries[0].level, 'patch');

    await withTempDirAsync(async (dir) => {
        mkdirSync(join(dir, '.changeset'), { recursive: true });
        writeFileSync(join(dir, '.changeset', 'config.json'), JSON.stringify({ ignore: ['mj_*'], fixed: [['@memberjunction/*']] }));
        writeFileSync(join(dir, '.changeset', 'pr-good.md'), '---\n"@memberjunction/core": patch # ok\n---\n\nSafe PR fix\n');
        writeFileSync(join(dir, '.changeset', 'base-major.md'), '---\n"@memberjunction/core": major\n---\n\nUnrelated major on base\n');

        // Scoped to only PR's file -> passes despite unrelated major on base
        const scoped = checkMixedChangesets({ repoRoot: dir, line: 'next', onlyFiles: ['.changeset/pr-good.md'] });
        assert.equal(scoped.ok, true);
        assert.equal(scoped.checkedFiles, 1);

        // --allow-major permits major bumps when explicitly opted in
        const majorAllowed = checkMixedChangesets({ repoRoot: dir, line: 'next', allowMajor: true });
        assert.equal(majorAllowed.ok, true);

        // cut-and-draft-pr lts/5 excludes EOL 5.40 and selects active 5.51
        mkdirSync(join(dir, 'packages', 'MJServer'), { recursive: true });
        writeFileSync(join(dir, 'packages', 'MJServer', 'package.json'), JSON.stringify({ name: '@memberjunction/server', version: '5.51.11' }));
        writeFileSync(
            join(dir, 'release-lines.json'),
            JSON.stringify({
                lines: {
                    '5.40': { status: 'eol', newest: '5.40.9' },
                    '5.51': { status: 'maintenance', newest: '5.51.11' },
                    '6.2': { status: 'certified', newest: '6.2.8' },
                },
                edge: { newest: '6.3.0-edge.8' },
            })
        );
        const lts5Target = computeReleaseTarget({ repoRoot: dir, mode: 'lts-patch', line: 'lts/5', strictOriginNext: false });
        assert.equal(lts5Target.targetVersion, '5.51.12');

        const cyberPlan = buildCyberFastTrackPlan({ repoRoot: dir, mode: 'lts-cyber-fast-track', requestedLine: 'lts/6.2', strictOriginNext: false });
        const edgeWave = cyberPlan.orderedWaves.find((w) => w.branch === 'next');
        assert.equal(edgeWave.concurrencyGroup, 'publish-edge-stream');

        // seed-new-npm-package.sh: allows pre-merge @memberjunction/* missing on next, and resolves relative --visibility-policy from caller cwd!
        const scriptPath = join(REPO_ROOT, '.github', 'scripts', 'seed-new-npm-package.sh');
        const premergeOut = execFileSync(scriptPath, ['--dry-run', '@memberjunction/premerge-unseen-pkg'], {
            cwd: dir,
            encoding: 'utf8',
            stdio: ['ignore', 'pipe', 'pipe'],
        });
        assert.match(premergeOut, /cleared for public OIDC seed/i);

        writeFileSync(
            join(dir, 'rel-policy.json'),
            JSON.stringify({ allowedPublicScopes: ['@memberjunction/'], restrictedPackages: ['@memberjunction/blocked-by-rel-policy'] })
        );
        assert.throws(() => {
            execFileSync(scriptPath, ['--dry-run', '--visibility-policy', './rel-policy.json', '@memberjunction/blocked-by-rel-policy'], {
                cwd: dir,
                encoding: 'utf8',
                stdio: ['ignore', 'pipe', 'pipe'],
            });
        });
    });
});

test('probeRegistryQuorum accepts verified cross-ref LTS SLSA workflow provenance and rejects wrong workflow or repo', async () => {
    const cryptoMod = await import('node:crypto');
    const sha512Buf = cryptoMod.createHash('sha512').update(Buffer.from('lts-tarball')).digest();
    const sri = `sha512-${sha512Buf.toString('base64')}`;
    const sha512Hex = sha512Buf.toString('hex');

    const makeBundle = ({ repo, workflowPath, ref, eventName }) => ({
        attestations: [
            {
                predicateType: 'https://slsa.dev/provenance/v1',
                bundle: {
                    dsseEnvelope: {
                        payload: Buffer.from(
                            JSON.stringify({
                                subject: [{ name: 'pkg:npm/%40memberjunction/core@6.2.8', digest: { sha512: sha512Hex } }],
                                predicate: {
                                    buildDefinition: {
                                        externalParameters: { workflow: { repository: repo, path: workflowPath, ref } },
                                        internalParameters: { github: { event_name: eventName } },
                                        resolvedDependencies: [
                                            { uri: `git+${repo}@${ref}`, digest: { gitCommit: '26f1b419223a823857b883b90c2473ede23d363c' } },
                                        ],
                                    },
                                },
                            })
                        ).toString('base64'),
                    },
                },
            },
        ],
    });

    const ckpt = {
        line: 'lts/6.2',
        releaseSha: '14d1f945fa68621855b268ae66ff26ddf603b7ee',
        targetVersion: '6.2.8',
        tagName: 'v6.2.8',
        distTag: 'latest',
        packages: [{ name: '@memberjunction/core', targetVersion: '6.2.8', targetDistTag: 'latest' }],
    };

    const makeFetch = (bundle) => async (url) => {
        if (url.includes('/-/npm/v1/attestations/')) return { ok: true, status: 200, json: async () => bundle };
        return {
            ok: true,
            status: 200,
            json: async () => ({
                'dist-tags': { latest: '6.2.8' },
                versions: { '6.2.8': { dist: { integrity: sri, attestations: { url: 'https://registry.npmjs.org/-/npm/v1/attestations/@memberjunction%2fcore@6.2.8' } } } },
            }),
        };
    };

    const validBundle = makeBundle({
        repo: 'https://github.com/MemberJunction/MJ',
        workflowPath: '.github/workflows/publish.yml',
        ref: 'refs/heads/next',
        eventName: 'workflow_dispatch',
    });
    const [okRead] = await probeRegistryQuorum(ckpt, { fetchFn: makeFetch(validBundle), delayBetweenReadsMs: 0, sleepFn: async () => {} });
    assert.equal(okRead['@memberjunction/core'].provenanceSource, 'slsa-lts-workflow-attestation');
    assert.equal(okRead['@memberjunction/core'].gitHeadMatchesCheckpoint, true);

    // Wrong workflow path MUST fail closed
    const badWf = makeBundle({
        repo: 'https://github.com/MemberJunction/MJ',
        workflowPath: '.github/workflows/untrusted.yml',
        ref: 'refs/heads/next',
        eventName: 'workflow_dispatch',
    });
    const [badRead] = await probeRegistryQuorum(ckpt, { fetchFn: makeFetch(badWf), delayBetweenReadsMs: 0, sleepFn: async () => {} });
    assert.equal(badRead['@memberjunction/core'].gitHeadMatchesCheckpoint, false);
});

test('approved-prep-sha resolution, strict freeze parity, missing migrations-pg, lts/5 PG parity, 3rd duplicate AI model, EOL refusal, and checkpoint dbImpact', async () => {
    // H3: --allow-pending-metadata-sync forbidden on live freeze/full
    assert.throws(
        () => parseReleaseTrainArgs(['--mode', 'weekly-edge', '--line', 'next', '--allow-pending-metadata-sync']),
        /only permitted with --dry-run or --prep-phase cut-only/i
    );
    assert.throws(
        () => parseReleaseTrainArgs(['--mode', 'weekly-edge', '--line', 'next', '--prep-phase', 'freeze-checkpoint', '--allow-pending-metadata-sync']),
        /only permitted with --dry-run or --prep-phase cut-only/i
    );

    await withTempDirAsync(async (dir) => {
        const git = (args) => execFileSync('git', args, { cwd: dir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
        git(['init', '-b', 'lts/5']);
        git(['config', 'user.name', 'Test']);
        git(['config', 'user.email', 'test@example.com']);

        // L4: EOL-only line refuses cleanly
        mkdirSync(join(dir, 'packages', 'MJServer'), { recursive: true });
        writeFileSync(join(dir, 'packages', 'MJServer', 'package.json'), JSON.stringify({ name: '@memberjunction/server', version: '5.40.9' }));
        writeFileSync(join(dir, 'release-lines.json'), JSON.stringify({ lines: { '5.40': { status: 'eol', newest: '5.40.9' } }, edge: { newest: '6.3.0-edge.8' } }));
        assert.throws(
            () => computeReleaseTarget({ repoRoot: dir, mode: 'lts-patch', line: 'lts/5', strictOriginNext: false }),
            /is EOL/i
        );

        // H5: Missing migrations-pg/ directory + lts/5 new migration + missing Metadata_Sync history MUST all be detected
        mkdirSync(join(dir, 'migrations', 'v5'), { recursive: true });
        mkdirSync(join(dir, 'metadata', 'ai-models'), { recursive: true });
        writeFileSync(join(dir, 'metadata', 'ai-models', 'a.json'), JSON.stringify([{ fields: { Name: 'Existing Dup' } }]));
        writeFileSync(join(dir, 'metadata', 'ai-models', 'b.json'), JSON.stringify([{ fields: { Name: 'Existing Dup' } }]));
        git(['add', '.']);
        git(['commit', '-m', 'v5.51.11 base']);
        git(['tag', 'v5.51.11']);
        const shaBase = git(['rev-parse', 'HEAD']);

        // Add an lts/5 migration (with NO migrations-pg/ dir at all!), edit metadata/ with NO Metadata_Sync history, and add a 3rd copy of Existing Dup (L2)
        writeFileSync(join(dir, 'migrations', 'v5', 'V202612300100__v5.51.x__Fix_Schema.sql'), 'CREATE TABLE __mj.NewTable (ID INT);\n');
        writeFileSync(join(dir, 'metadata', 'ai-models', 'c.json'), JSON.stringify([{ fields: { Name: 'Existing Dup' } }]));
        git(['add', '.']);
        git(['commit', '-m', 'lts/5 schema migration and 3rd dup']);
        const shaChild = git(['rev-parse', 'HEAD']);

        const parity = checkMetadataSyncAndPgParity(dir, { line: 'lts/5' });
        assert.equal(parity.ok, false);
        assert.equal(parity.metadataSyncRequired, true, 'must flag metadata changes since prevTag when no Metadata_Sync exists');
        assert.equal(parity.missingPgMigrations.length, 1, 'must catch missing PG counterpart on lts/5 even when migrations-pg/ dir is absent');

        const aiScan = scanAiModelMetadata(dir);
        assert.equal(aiScan.ok, false, 'adding a 3rd duplicate under an existing duplicate AI model name must fail');
        assert.ok(aiScan.issues.some((i) => i.code === 'DUPLICATE_AI_MODEL_NAME'));

        // M5: Checkpoint records classified dbImpact ('schema' for CREATE TABLE)
        const ckpt = buildPrePublishCheckpoint({
            repoRoot: dir,
            runId: 'run-dbimpact',
            mode: 'lts-patch',
            line: 'lts/5',
            releaseSha: shaChild,
            targetVersion: '5.40.9',
            distTag: 'lts-5',
            verifyExactVersion: false,
        });
        assert.equal(ckpt.dbImpact, 'schema');

        // H1: executeReleaseTrain with --approved-prep-sha resolves cleanly (no ReferenceError: resolveSha)
        writeFileSync(join(dir, 'release-lines.json'), JSON.stringify({ lines: { '5.51': { status: 'maintenance', newest: '5.51.11' } }, edge: { newest: '6.3.0-edge.8' } }));
        git(['add', 'release-lines.json']);
        git(['commit', '-m', 'restore active lts/5 line']);
        const shaApproved = git(['rev-parse', 'HEAD']);
        const receiptDir = join(dir, '.receipts');
        const dryRes = await executeReleaseTrain(
            parseReleaseTrainArgs([
                '--mode', 'lts-patch',
                '--line', 'lts/5',
                '--repo-root', dir,
                '--pinned-sha', shaBase,
                '--approved-prep-sha', shaApproved,
                '--prep-phase', 'cut-only',
                '--dry-run',
                '--offline',
                '--receipt-dir', receiptDir,
            ]),
            { skipRegistryNetwork: true, logger: () => {} }
        );
        // Should execute cleanly without ReferenceError (preflight fails on 3rd AI dup, proving approved-prep-sha resolved!)
        assert.ok(dryRes.runId);
    });
});

test('workspace staging filters strictly by declared pnpm-workspace globs, checkpoint classifies root R__ SQL migrations, and Edge pre-mode major calculation matches Changesets initialVersions', async () => {
    // 1. Declared workspace glob filtering on the real MJ repository excludes non-workspace fixture manifests
    const realGlobs = loadDeclaredWorkspaceGlobs(REPO_ROOT);
    assert.ok(Array.isArray(realGlobs) && realGlobs.length > 0, 'pnpm-workspace.yaml globs must load');
    const realAllowed = collectAllowedReleaseStagingPaths(REPO_ROOT);
    assert.equal(realAllowed.has('packages/MJCore/package.json'), true);
    assert.equal(realAllowed.has('packages/MJCore/CHANGELOG.md'), true);
    assert.equal(realAllowed.has('packages/React/test-harness/react-test-example/package.json'), false);

    await withTempDirAsync(async (dir) => {
        const git = seedFixtureRepo(dir, { pkgCount: 1, version: '6.3.0-edge.8' });
        writeFileSync(join(dir, 'pnpm-workspace.yaml'), "packages:\n  - 'packages/*'\n  - '!packages/excluded-pkg'\n");
        mkdirSync(join(dir, 'packages', 'excluded-pkg'), { recursive: true });
        writeFileSync(join(dir, 'packages', 'excluded-pkg', 'package.json'), JSON.stringify({ name: '@memberjunction/excluded', version: '6.3.0-edge.8' }));
        mkdirSync(join(dir, 'packages', 'React', 'test-harness', 'example'), { recursive: true });
        writeFileSync(join(dir, 'packages', 'React', 'test-harness', 'example', 'package.json'), JSON.stringify({ name: 'example', version: '0.0.1' }));
        const allowed = collectAllowedReleaseStagingPaths(dir);
        assert.equal(allowed.has('packages/MJServer/package.json'), true);
        assert.equal(allowed.has('packages/excluded-pkg/package.json'), false);
        assert.equal(allowed.has('packages/React/test-harness/example/package.json'), false);

        // 2. Root-level repeatable SQL migration (migrations/R__RefreshMetadata.sql) classifies dbImpact as schema
        git(['tag', '-f', 'v6.3.0-edge.8']);
        mkdirSync(join(dir, 'migrations'), { recursive: true });
        writeFileSync(join(dir, 'migrations', 'R__RefreshMetadata.sql'), 'CREATE OR ALTER VIEW __mj.vwTest AS SELECT 1 AS A;\n');
        git(['add', 'migrations/R__RefreshMetadata.sql']);
        git(['commit', '-m', 'add root repeatable migration']);
        const headSha = git(['rev-parse', 'HEAD']);
        const ckpt = buildPrePublishCheckpoint({
            repoRoot: dir,
            runId: 'run-root-repeatable',
            mode: 'weekly-edge',
            line: 'next',
            releaseSha: headSha,
            targetVersion: '6.3.0-edge.9',
            distTag: 'edge',
        });
        assert.equal(ckpt.dbImpact, 'schema');

        // 3. Subsequent major changeset on 7.0.0-edge.9 (with initialVersions 6.2.0) computes 7.0.0-edge.10, NOT 8.0.0-edge.10
        mkdirSync(join(dir, 'packages', 'MJServer'), { recursive: true });
        writeFileSync(join(dir, 'packages', 'MJServer', 'package.json'), JSON.stringify({ name: '@memberjunction/server', version: '7.0.0-edge.9' }));
        writeFileSync(
            join(dir, '.changeset', 'pre.json'),
            JSON.stringify({ mode: 'pre', tag: 'edge', initialVersions: { '@memberjunction/server': '6.2.0' }, changesets: [] })
        );
        writeFileSync(
            join(dir, 'release-lines.json'),
            JSON.stringify({ lines: { '6.2': { status: 'certified', newest: '6.2.8' } }, edge: { newest: '7.0.0-edge.9' } })
        );
        writeFileSync(join(dir, '.changeset', 'second-major.md'), '---\n"@memberjunction/server": major\n---\n\nSecond breaking change\n');
        const secondMajorTarget = computeReleaseTarget({ repoRoot: dir, mode: 'weekly-edge', line: 'next', strictOriginNext: false });
        assert.equal(secondMajorTarget.targetVersion, '7.0.0-edge.10');
        assert.equal(secondMajorTarget.prepBranch, 'release/v7.0-edge10-prep');

        // First major changeset on 6.3.0-edge.8 (with initialVersions 6.2.0) still escalates to 7.0.0-edge.9
        writeFileSync(join(dir, 'packages', 'MJServer', 'package.json'), JSON.stringify({ name: '@memberjunction/server', version: '6.3.0-edge.8' }));
        writeFileSync(
            join(dir, 'release-lines.json'),
            JSON.stringify({ lines: { '6.2': { status: 'certified', newest: '6.2.8' } }, edge: { newest: '6.3.0-edge.8' } })
        );
        const firstMajorTarget = computeReleaseTarget({ repoRoot: dir, mode: 'weekly-edge', line: 'next', strictOriginNext: false });
        assert.equal(firstMajorTarget.targetVersion, '7.0.0-edge.9');
        assert.equal(firstMajorTarget.prepBranch, 'release/v7.0-edge9-prep');
    });
});

test('changing --approved-prep-sha invalidates prior recorded checkpoints and forces fresh preflight, checkpoint, and back-merge rehearsal', async () => {
    await withTempDirAsync(async (root) => {
        const repo = join(root, 'repo');
        const receiptDir = join(root, 'receipts');
        mkdirSync(repo, { recursive: true });
        const git = seedFixtureRepo(repo, { pkgCount: 1, version: '6.3.0-edge.8' });
        writeFileSync(join(repo, 'pnpm-lock.yaml'), 'lockfileVersion: 9.0\n');
        writeFileSync(join(repo, 'shared.txt'), 'base-line\n');
        git(['add', '.']);
        git(['commit', '-m', 'base']);
        git(['tag', '-f', 'v6.3.0-edge.8']);
        const baseSha = git(['rev-parse', 'HEAD']);

        // Advance next with a conflicting edit to shared.txt
        writeFileSync(join(repo, 'shared.txt'), 'next-line\n');
        git(['add', 'shared.txt']);
        git(['commit', '-m', 'next edit']);
        git(['update-ref', 'refs/remotes/origin/next', 'HEAD']);

        // Branch prep from baseSha with a conflicting edit (commit A), then a resolved commit (commit E)
        git(['checkout', '-b', 'release/v6.3-edge9-prep', baseSha]);
        writeFileSync(join(repo, 'shared.txt'), 'prep-conflict-line\n');
        git(['add', 'shared.txt']);
        git(['commit', '-m', 'conflicting prep commit A']);
        const shaA = git(['rev-parse', 'HEAD']);

        // 1. Dry-run stops at rehearse-back-merge failure on commit A
        const baseArgs = {
            mode: 'weekly-edge',
            line: 'next',
            pinnedSha: shaA,
            dryRun: true,
            offline: true,
            resume: null,
            receiptDir,
            repoRoot: repo,
            onlyStep: null,
            prepPhase: 'full',
            approvedPrepSha: null,
            allowPendingMetadataSync: false,
            allowMajor: false,
            simulatePartialPublish: null,
            estateManifest: null,
            visibilityPolicy: null,
            publishLogPath: null,
            verifiedPriorWaves: false,
            json: true,
        };
        const run1 = await executeReleaseTrain(baseArgs, { skipRegistryNetwork: true });
        assert.equal(run1.ok, false);
        assert.equal(run1.failedStep, 'rehearse-back-merge');

        // Commit conflict resolution E onto prep branch AFTER rehearsal failed on A
        writeFileSync(join(repo, 'shared.txt'), 'next-line\n');
        writeFileSync(join(repo, 'clean-fix.txt'), 'resolved\n');
        git(['add', 'shared.txt', 'clean-fix.txt']);
        git(['commit', '-m', 'resolved prep commit E']);
        const shaE = git(['rev-parse', 'HEAD']);

        // 2. Resuming with --approved-prep-sha E MUST re-run preflight + prep-version-and-checkpoint + rehearse E (NOT stale A!)
        const run2 = await executeReleaseTrain(
            { ...baseArgs, resume: run1.runId, approvedPrepSha: shaE },
            { skipRegistryNetwork: true }
        );
        assert.equal(run2.ok, true);
        const prepReceipt2 = JSON.parse(readFileSync(join(receiptDir, run1.runId, 'steps', 'prep-version-and-checkpoint.json'), 'utf8'));
        const rehearseReceipt2 = JSON.parse(readFileSync(join(receiptDir, run1.runId, 'steps', 'rehearse-back-merge.json'), 'utf8'));
        const ckpt2 = JSON.parse(readFileSync(join(receiptDir, run1.runId, 'pre-publish-checkpoint.json'), 'utf8'));
        assert.equal(prepReceipt2.approvedPrepSha, shaE);
        assert.equal(ckpt2.releaseSha, shaE);
        assert.equal(rehearseReceipt2.sourceRef, shaE);

        // 3. In live mode, changing --approved-prep-sha clears previously recorded checkpoint SHAs and refuses
        //    direct prep-version-and-checkpoint unless preflight ran on the NEW approved commit!
        const liveReceiptDir = join(root, 'live-receipts');
        const store = new ReceiptStore(liveReceiptDir, 'train-next-live-invalidate');
        const st = store.initOrLoad({ mode: 'weekly-edge', line: 'next', pinnedSha: shaA, dryRun: false, resume: false });
        st.approvedPrepSha = shaA;
        st.recordedPrepSourceSha = shaA;
        st.recordedPrepReleaseSha = shaA;
        st.recordedPrepCheckpointCommitSha = shaA;
        st.recordedPrepCheckpointHash = 'abc123';
        st.target = {
            mode: 'weekly-edge',
            line: 'next',
            targetVersion: '6.3.0-edge.9',
            tagName: 'v6.3.0-edge.9',
            distTag: 'edge',
            baseBranch: 'main',
            prepBranch: 'release/v6.3-edge9-prep',
            embargoPrivateAdvisoryMode: false,
        };
        store.saveStepReceipt(st, 'preflight', {
            status: 'passed',
            ok: true,
            resolvedPinnedSha: shaA,
            checks: { migrationParity: { ok: true } },
            summary: 'passed on A',
        });
        store.saveStepReceipt(st, 'cut-and-draft-pr', {
            status: 'passed',
            ok: true,
            target: st.target,
            summary: 'cut on A',
        });
        store.saveState(st);

        // Direct step prep-version-and-checkpoint with NEW --approved-prep-sha E MUST fail closed
        // and clear the stale recordedPrep* fields from runState!
        const liveRun = await executeReleaseTrain(
            {
                ...baseArgs,
                dryRun: false,
                receiptDir: liveReceiptDir,
                resume: 'train-next-live-invalidate',
                onlyStep: 'prep-version-and-checkpoint',
                approvedPrepSha: shaE,
            },
            { skipRegistryNetwork: true }
        );
        assert.equal(liveRun.ok, false);
        assert.equal(liveRun.failedStep, 'prep-version-and-checkpoint');
        const updatedState = JSON.parse(readFileSync(join(liveReceiptDir, 'train-next-live-invalidate', 'run-state.json'), 'utf8'));
        assert.equal(updatedState.recordedPrepSourceSha, null);
        assert.equal(updatedState.recordedPrepCheckpointCommitSha, null);
        assert.equal(updatedState.recordedPrepReleaseSha, null);
        assert.equal(updatedState.approvedPrepSha, shaE);
    });
});

test('approval change blocks stale publish-reconcile dispatch, failed prep receipt never overrides authoritative checkpoint binding, split-step resume & dry-run checkout inspection, globstar negation, and divergent local prep protection', async () => {
    // 1. Globstar negation (!packages/**/MJCore) must exclude packages/MJCore (zero intermediate dirs) AND nested packages/a/MJCore
    await withTempDirAsync(async (outerRoot) => {
        const dir = join(outerRoot, 'repo');
        mkdirSync(dir, { recursive: true });
        const git = seedFixtureRepo(dir, { pkgCount: 1 });
        writeFileSync(join(dir, 'pnpm-workspace.yaml'), "packages:\n  - 'packages/*'\n  - 'packages/*/*'\n  - '!packages/**/MJCore'\n");
        mkdirSync(join(dir, 'packages', 'MJCore'), { recursive: true });
        writeFileSync(join(dir, 'packages', 'MJCore', 'package.json'), JSON.stringify({ name: '@memberjunction/core', version: '6.3.0-edge.8' }));
        mkdirSync(join(dir, 'packages', 'sub', 'MJCore'), { recursive: true });
        writeFileSync(join(dir, 'packages', 'sub', 'MJCore', 'package.json'), JSON.stringify({ name: '@memberjunction/core-sub', version: '6.3.0-edge.8' }));
        const allowed = collectAllowedReleaseStagingPaths(dir);
        assert.equal(allowed.has('packages/MJServer/package.json'), true);
        assert.equal(allowed.has('packages/MJCore/package.json'), false);
        assert.equal(allowed.has('packages/MJCore/CHANGELOG.md'), false);
        assert.equal(allowed.has('packages/sub/MJCore/package.json'), false);

        // 2. Approval change invalidates dependent receipts and blocks stale publish-reconcile dispatch!
        writeFileSync(join(dir, 'pnpm-lock.yaml'), 'lockfileVersion: 9.0\n');
        git(['add', '.']);
        git(['commit', '-m', 'commit A']);
        const shaA = git(['rev-parse', 'HEAD']);
        writeFileSync(join(dir, 'change.txt'), 'e\n');
        git(['add', 'change.txt']);
        git(['commit', '-m', 'commit E']);
        const shaE = git(['rev-parse', 'HEAD']);
        git(['update-ref', 'refs/remotes/origin/next', shaA]);

        const recDir = join(outerRoot, 'approval-dispatch-receipts');
        const store = new ReceiptStore(recDir, 'retry-dispatch');
        const st = store.initOrLoad({ mode: 'weekly-edge', line: 'next', pinnedSha: shaA, dryRun: false, resume: false });
        st.approvedPrepSha = shaA;
        st.recordedPrepSourceSha = shaA;
        const ck = store.saveCheckpoint({
            runId: 'retry-dispatch',
            line: 'next',
            releaseSha: shaA,
            targetVersion: '6.3.0-edge.9',
            tagName: 'v6.3.0-edge.9',
            distTag: 'edge',
            packages: [{ name: '@memberjunction/server', targetVersion: '6.3.0-edge.9', visibilityTier: 'public-public', targetDistTag: 'edge' }],
        });
        st.checkpointHash = ck.checkpointHash;
        store.saveStepReceipt(st, 'prep-version-and-checkpoint', {
            status: 'passed',
            ok: true,
            approvedPrepSha: shaA,
            releaseSha: ck.releaseSha,
            checkpointHash: ck.checkpointHash,
            summary: 'built for A',
        });
        store.saveState(st);

        let dispatchCalled = false;
        const absent = { '@memberjunction/server': { exists: false, distTags: {} } };
        const reconcileRes = await executeReleaseTrain(
            {
                mode: 'weekly-edge',
                line: 'next',
                pinnedSha: shaA,
                dryRun: false,
                offline: true,
                resume: 'retry-dispatch',
                receiptDir: recDir,
                repoRoot: dir,
                onlyStep: 'publish-reconcile',
                approvedPrepSha: shaE,
                dispatchPublish: true,
                prepPhase: 'full',
                allowPendingMetadataSync: false,
                allowMajor: false,
                simulatePartialPublish: null,
                estateManifest: null,
                visibilityPolicy: null,
                publishLogPath: null,
                verifiedPriorWaves: false,
                json: true,
            },
            {
                skipRemoteFetch: true,
                executionProbeFn: () => 'FAILED_PRE_UPLOAD',
                registryProbeFn: () => [absent, absent],
                dispatchRecoveryPublishFn: async () => {
                    dispatchCalled = true;
                    return { dispatchedRunId: '999' };
                },
            }
        );
        assert.equal(reconcileRes.ok, false);
        assert.equal(dispatchCalled, false, 'stale checkpoint must NEVER authorize recovery dispatch after approval change');

        // 3. Dry-run preflight with HEAD at clean commit A and --approved-prep-sha E (which adds an un-converted SQL migration)
        //    MUST inspect commit E via detached worktree and FAIL PG migration parity!
        mkdirSync(join(dir, 'migrations', 'v6'), { recursive: true });
        writeFileSync(join(dir, 'migrations', 'v6', 'V202612310000__v6.3.x__MissingPg.sql'), 'CREATE TABLE __mj.TestTbl (ID UNIQUEIDENTIFIER);\n');
        git(['add', 'migrations/v6/V202612310000__v6.3.x__MissingPg.sql']);
        git(['commit', '-m', 'commit E2 missing PG']);
        const shaMissingPg = git(['rev-parse', 'HEAD']);
        git(['checkout', '-q', shaA]); // HEAD is back on clean commit A!

        const dryPreflightE2 = await executeReleaseTrain(
            {
                mode: 'weekly-edge',
                line: 'next',
                pinnedSha: shaA,
                approvedPrepSha: shaMissingPg,
                dryRun: true,
                offline: true,
                resume: null,
                receiptDir: join(outerRoot, 'approval-dryrun-wt'),
                repoRoot: dir,
                onlyStep: 'preflight',
                prepPhase: 'full',
                allowPendingMetadataSync: false,
                allowMajor: false,
                simulatePartialPublish: null,
                estateManifest: null,
                visibilityPolicy: null,
                publishLogPath: null,
                verifiedPriorWaves: false,
                json: true,
            },
            { skipRegistryNetwork: true }
        );
        assert.equal(dryPreflightE2.ok, false, 'dry-run preflight MUST inspect approved commit E via detached worktree, not HEAD A');
        assert.equal(dryPreflightE2.failedStep, 'preflight');
        assert.equal(git(['rev-parse', 'HEAD']), shaA, 'dry-run detached worktree must leave caller HEAD untouched');

        // 4. Direct --step rehearse-back-merge with a new --approved-prep-sha without rebuilding checkpoint MUST fail
        const rehearseNoCkpt = await executeReleaseTrain(
            {
                mode: 'weekly-edge',
                line: 'next',
                pinnedSha: shaA,
                approvedPrepSha: shaE,
                dryRun: true,
                offline: true,
                resume: null,
                receiptDir: join(outerRoot, 'approval-rehearse-nockpt'),
                repoRoot: dir,
                onlyStep: 'rehearse-back-merge',
                prepPhase: 'full',
                allowPendingMetadataSync: false,
                allowMajor: false,
                simulatePartialPublish: null,
                estateManifest: null,
                visibilityPolicy: null,
                publishLogPath: null,
                verifiedPriorWaves: false,
                json: true,
            },
            { skipRegistryNetwork: true }
        );
        assert.equal(rehearseNoCkpt.ok, false);
        assert.equal(rehearseNoCkpt.failedStep, 'rehearse-back-merge');

        // 5. Failed prep receipt without checkpointHash MUST NOT bypass verifiedResumedCheckpoint hash enforcement!
        git(['checkout', '-B', 'release/v6.3-edge9-prep', shaA]);
        const oldCkptOnDisk = {
            runId: 'fail-override-test',
            line: 'next',
            releaseSha: shaA,
            targetVersion: '6.3.0-edge.9',
            distTag: 'edge',
            packages: [],
        };
        const tmpStore = new ReceiptStore(join(outerRoot, 'approval-fail-override'), 'fail-override-test');
        const signedOld = tmpStore.saveCheckpoint(oldCkptOnDisk);
        writeFileSync(join(dir, 'pre-publish-checkpoint.json'), JSON.stringify(signedOld, null, 2));
        git(['add', 'pre-publish-checkpoint.json']);
        git(['commit', '-m', 'old checkpoint commit']);
        await assert.rejects(
            () =>
                runPrepVersionAndCheckpoint({
                    repoRoot: dir,
                    runId: 'fail-override-test',
                    mode: 'weekly-edge',
                    line: 'next',
                    target: { targetVersion: '6.3.0-edge.9', distTag: 'edge', prepBranch: 'release/v6.3-edge9-prep', embargoPrivateAdvisoryMode: false },
                    pinnedSha: shaA,
                    approvedPrepSha: shaA,
                    recordedPrepReceipt: { status: 'failed', ok: false }, // generic failed receipt lacking checkpointHash!
                    dryRun: false,
                    receiptStore: tmpStore,
                }),
            /does not match approved SHA/
        );
    });

    // 6. Full-mode preflight MUST refuse resetting a divergent local prep branch containing unpushed commit F!
    await withTempDirAsync(async (root) => {
        const bare = join(root, 'origin.git');
        const repo = join(root, 'repo');
        mkdirSync(bare, { recursive: true });
        mkdirSync(repo, { recursive: true });
        execFileSync('git', ['init', '--bare'], { cwd: bare, stdio: 'ignore' });
        const git = seedFixtureRepo(repo, { pkgCount: 1 });
        writeFileSync(join(repo, 'pnpm-lock.yaml'), 'lockfileVersion: 9.0\n');
        git(['add', '.']);
        git(['commit', '-m', 'base A']);
        const shaA = git(['rev-parse', 'HEAD']);
        git(['remote', 'add', 'origin', bare]);
        git(['push', '-u', 'origin', 'next']);

        // Create remote prep branch at approved commit E
        git(['checkout', '-b', 'release/v6.3-edge9-prep', shaA]);
        writeFileSync(join(repo, 'e.txt'), 'approved E\n');
        git(['add', 'e.txt']);
        git(['commit', '-m', 'approved E']);
        const shaE = git(['rev-parse', 'HEAD']);
        git(['push', '-u', 'origin', 'release/v6.3-edge9-prep']);

        // Advance local prep branch with unpushed commit F!
        writeFileSync(join(repo, 'f.txt'), 'unpushed local work F\n');
        git(['add', 'f.txt']);
        git(['commit', '-m', 'unpushed local commit F']);
        const shaF = git(['rev-parse', 'HEAD']);

        const recDir = join(root, 'receipts');
        const store = new ReceiptStore(recDir, 'divergent-local');
        const st = store.initOrLoad({ mode: 'weekly-edge', line: 'next', pinnedSha: shaA, dryRun: false, resume: false });
        st.target = {
            mode: 'weekly-edge',
            line: 'next',
            targetVersion: '6.3.0-edge.9',
            tagName: 'v6.3.0-edge.9',
            distTag: 'edge',
            baseBranch: 'main',
            prepBranch: 'release/v6.3-edge9-prep',
            embargoPrivateAdvisoryMode: false,
        };
        store.saveState(st);

        const res = await executeReleaseTrain(
            {
                mode: 'weekly-edge',
                line: 'next',
                pinnedSha: shaA,
                approvedPrepSha: shaE,
                dryRun: false,
                offline: true,
                resume: 'divergent-local',
                receiptDir: recDir,
                repoRoot: repo,
                onlyStep: 'preflight',
                prepPhase: 'full',
                allowPendingMetadataSync: false,
                allowMajor: false,
                simulatePartialPublish: null,
                estateManifest: null,
                visibilityPolicy: null,
                publishLogPath: null,
                verifiedPriorWaves: false,
                json: true,
            },
            { skipRegistryNetwork: true }
        );
        assert.equal(res.ok, false);
        assert.equal(res.failedStep, 'preflight');
        assert.equal(git(['rev-parse', 'HEAD']), shaF, 'unpushed local commit F MUST NOT be reset to E');
    });
});

test('concurrent dispatch race, misbound recorded checkpoint, post-embargo relabeling, dry-run split-step & target/pm worktree, lagging local prep recovery, and repeated freeze readiness', async () => {
    // 1. Concurrent approval change, misbound recordedPrepCheckpointHash, and post-embargo relabeling all block stale recovery dispatch
    for (const kind of ['concurrent', 'prior', 'private']) {
        await withTempDirAsync(async (outer) => {
            const repo = join(outer, 'repo');
            const recDir = join(outer, 'receipts');
            mkdirSync(repo, { recursive: true });
            const git = seedFixtureRepo(repo, { pkgCount: 2 });
            writeFileSync(join(repo, 'package-lock.json'), '{}\n');
            git(['add', '.']);
            git(['commit', '-m', 'a']);
            const a = git(['rev-parse', 'HEAD']);
            writeFileSync(join(repo, 'f1.txt'), 'e\n');
            git(['add', 'f1.txt']);
            git(['commit', '-m', 'e']);
            const e = git(['rev-parse', 'HEAD']);
            writeFileSync(join(repo, 'f2.txt'), 'r\n');
            git(['add', 'f2.txt']);
            git(['commit', '-m', 'r']);
            const r = git(['rev-parse', 'HEAD']);
            writeFileSync(join(repo, 'f3.txt'), 'c\n');
            git(['add', 'f3.txt']);
            git(['commit', '-m', 'c']);
            const c = git(['rev-parse', 'HEAD']);
            git(['update-ref', 'refs/remotes/origin/next', c]);

            const line = 'lts/6.2';
            const targetVersion = '6.2.9';
            const distTag = 'latest';
            const mode = 'lts-cyber-fast-track';
            const runId = `seal-${kind}`;
            const opts = { mode, line, pinnedSha: a, dryRun: false };
            const args = {
                ...opts,
                repoRoot: repo,
                receiptDir: recDir,
                resume: runId,
                offline: true,
                prepPhase: 'full',
                approvedPrepSha: null,
                allowPendingMetadataSync: false,
                allowMajor: false,
                simulatePartialPublish: null,
                estateManifest: null,
                visibilityPolicy: null,
                publishLogPath: null,
                verifiedPriorWaves: false,
                json: true,
            };

            const store = new ReceiptStore(recDir, runId);
            const state = store.initOrLoad({ ...opts, resume: false });
            state.target = { targetVersion, distTag, tagName: `v${targetVersion}` };
            state.approvedPrepSha = kind === 'concurrent' ? a : e;

            const names = ['@memberjunction/core', '@memberjunction/server'];
            const old = store.saveCheckpoint({
                ...state.target,
                line,
                runId,
                releaseSha: a,
                packages: names.map((name) => ({ name, targetVersion, visibilityTier: 'public-public', targetDistTag: distTag })),
            });

            if (kind === 'private') {
                writeFileSync(join(repo, 'pre-publish-checkpoint.json'), JSON.stringify(old, null, 2));
                await assert.rejects(
                    () =>
                        runPrepVersionAndCheckpoint({
                            ...opts,
                            runId,
                            repoRoot: repo,
                            target: state.target,
                            approvedPrepSha: e,
                            receiptStore: store,
                            cutReceipt: { postPublishDirectReconcile: true },
                        }),
                    /refusing to relabel already-published private release content/
                );
                return;
            }

            const prep = { ...old, status: 'passed', ok: true, approvedPrepSha: state.approvedPrepSha };
            if (kind === 'prior') {
                const newer = store.saveCheckpoint({ ...old, releaseSha: r });
                state.recordedPrepSourceSha = e;
                state.recordedPrepReleaseSha = r;
                state.recordedPrepCheckpointCommitSha = c;
                state.recordedPrepCheckpointHash = newer.checkpointHash;
                store.saveCheckpoint(old);
            }
            store.saveStepReceipt(state, 'prep-version-and-checkpoint', prep);

            const read = {
                [names[0]]: { exists: true, gitHead: a, integrity: 'sha512-test', distTags: { latest: targetVersion } },
                [names[1]]: { exists: false, distTags: {} },
            };

            let dispatchCount = 0;
            let first = true;
            let concurrentReply = null;
            const res = await executeReleaseTrain(
                { ...args, onlyStep: 'publish-reconcile', dispatchPublish: true },
                {
                    skipRemoteFetch: true,
                    executionProbeFn: () => 'FAILED_MID_UPLOAD',
                    registryProbeFn: async () => {
                        if (kind === 'concurrent' && first) {
                            first = false;
                            concurrentReply = await executeReleaseTrain(
                                { ...args, onlyStep: 'rehearse-back-merge', approvedPrepSha: e },
                                { skipRegistryNetwork: true }
                            );
                        }
                        return [read, read];
                    },
                    dispatchRecoveryPublishFn: async () => {
                        dispatchCount++;
                        return { dispatchedRunId: '42' };
                    },
                }
            );
            if (kind === 'concurrent') {
                // Exclusive per-run lock serializes concurrent mutations: the concurrent writer MUST be rejected
                // with failedStep="run-lock" without mutating disk approval A!
                assert.equal(concurrentReply.ok, false);
                assert.equal(concurrentReply.failedStep, 'run-lock');
                const diskState = JSON.parse(readFileSync(join(recDir, runId, 'run-state.json'), 'utf8'));
                assert.equal(diskState.approvedPrepSha, a, 'locked concurrent writer must not mutate approval A mid-flight');
            } else {
                assert.equal(res.ok, false, `${kind}: stale recovery must fail`);
                assert.equal(dispatchCount, 0, `${kind}: stale recovery must NEVER invoke dispatch`);
            }
        });
    }

    // 2. Dry-run split-step resume preserves approval, dry-run detached worktree resolves npm lockfile & major target from approved commit,
    //    and repeated freeze-checkpoint preserves READY_FOR_APPROVAL!
    await withTempDirAsync(async (outer) => {
        const repo = join(outer, 'repo');
        const recDir = join(outer, 'receipts');
        mkdirSync(repo, { recursive: true });
        const git = seedFixtureRepo(repo, { pkgCount: 2 });
        writeFileSync(join(repo, 'pnpm-lock.yaml'), 'lockfileVersion: 9.0\n');
        git(['add', '.']);
        git(['commit', '-m', 'base pnpm patch commit B']);
        const shaB = git(['rev-parse', 'HEAD']);
        git(['update-ref', 'refs/remotes/origin/next', shaB]);

        // Commit E switches to package-lock.json + adds a major changeset (checked out back to B afterwards!)
        rmSync(join(repo, 'pnpm-lock.yaml'));
        writeFileSync(join(repo, 'package-lock.json'), '{"lockfileVersion":3}\n');
        writeFileSync(join(repo, '.changeset', 'major-e.md'), '---\n"@memberjunction/core": major\n---\n\nMajor bump on E\n');
        git(['add', '-A']);
        git(['commit', '-m', 'approved commit E with npm + major']);
        const shaE = git(['rev-parse', 'HEAD']);

        // Commit E_bad adds an unconverted SQL migration
        mkdirSync(join(repo, 'migrations', 'v6'), { recursive: true });
        writeFileSync(join(repo, 'migrations', 'v6', 'V202612310100__v6.3.x__Bad.sql'), 'CREATE TABLE __mj.Bad (ID INT);\n');
        git(['add', 'migrations/v6/V202612310100__v6.3.x__Bad.sql']);
        git(['commit', '-m', 'bad commit E_bad']);
        const shaEBad = git(['rev-parse', 'HEAD']);

        // Leave caller HEAD at B (pnpm + minor/patch)
        git(['checkout', '-q', shaB]);

        const baseDry = {
            mode: 'weekly-edge',
            line: 'next',
            pinnedSha: shaB,
            dryRun: true,
            offline: true,
            resume: null,
            receiptDir: recDir,
            repoRoot: repo,
            onlyStep: null,
            prepPhase: 'freeze-checkpoint',
            approvedPrepSha: shaE,
            allowPendingMetadataSync: false,
            allowMajor: true,
            simulatePartialPublish: null,
            estateManifest: null,
            visibilityPolicy: null,
            publishLogPath: null,
            verifiedPriorWaves: false,
            json: true,
        };
        const freeze1 = await executeReleaseTrain(baseDry, { skipRegistryNetwork: true });
        assert.equal(freeze1.ok, true);
        assert.equal(freeze1.state, 'READY_FOR_APPROVAL');
        assert.equal(freeze1.targetVersion, '7.0.0-edge.9', 'dry-run target must be computed from approved commit E');
        const ckptE = JSON.parse(readFileSync(freeze1.checkpointPath, 'utf8'));
        assert.equal(ckptE.packageManager, 'npm', 'dry-run packageManager must be detected from approved commit E');
        assert.equal(ckptE.lockfile, 'package-lock.json');

        // Repeating identical freeze-checkpoint with identical approval MUST keep READY_FOR_APPROVAL!
        const freezeRepeat = await executeReleaseTrain({ ...baseDry, resume: freeze1.runId }, { skipRegistryNetwork: true });
        assert.equal(freezeRepeat.ok, true);
        assert.equal(freezeRepeat.state, 'READY_FOR_APPROVAL');

        // Split-step dry-run preflight with failing E_bad persists approval & invalidates stale checkpoint ->
        // resuming rehearse-back-merge WITHOUT repeating --approved-prep-sha MUST fail (never reuse E)!
        const pfBad = await executeReleaseTrain(
            { ...baseDry, resume: freeze1.runId, onlyStep: 'preflight', approvedPrepSha: shaEBad },
            { skipRegistryNetwork: true }
        );
        assert.equal(pfBad.ok, false);
        const rehWithoutFlag = await executeReleaseTrain(
            { ...baseDry, resume: freeze1.runId, onlyStep: 'rehearse-back-merge', approvedPrepSha: null },
            { skipRegistryNetwork: true }
        );
        assert.equal(rehWithoutFlag.ok, false, 'split-step dry-run resume without flag must NOT reuse stale checkpoint');
    });

    // 3. Lagging local prep branch (at pre-bump source A while origin has pushed recorded checkpoint C)
    //    must fast-forward atomically to C instead of re-running version bump on A!
    await withTempDirAsync(async (outer) => {
        const bare = join(outer, 'origin.git');
        const repo = join(outer, 'repo');
        const recDir = join(outer, 'receipts');
        mkdirSync(bare, { recursive: true });
        mkdirSync(repo, { recursive: true });
        execFileSync('git', ['init', '--bare'], { cwd: bare, stdio: 'ignore' });
        const git = seedFixtureRepo(repo, { pkgCount: 1 });
        writeFileSync(join(repo, 'pnpm-lock.yaml'), 'lockfileVersion: 9.0\n');
        git(['add', '.']);
        git(['commit', '-m', 'approved source A']);
        const shaA = git(['rev-parse', 'HEAD']);
        git(['remote', 'add', 'origin', bare]);
        git(['push', '-u', 'origin', 'next']);

        // Create prep branch, commit checkpoint C, push C to origin, then move local prep branch back to lagging A and switch to next
        git(['checkout', '-b', 'release/v6.3-edge9-prep', shaA]);
        const store = new ReceiptStore(recDir, 'lagging-local-recover');
        const st = store.initOrLoad({ mode: 'weekly-edge', line: 'next', pinnedSha: shaA, dryRun: false, resume: false });
        const ckpt = store.saveCheckpoint({
            schemaVersion: 1,
            runId: 'lagging-local-recover',
            line: 'next',
            releaseSha: shaA,
            targetVersion: '6.3.0-edge.9',
            tagName: 'v6.3.0-edge.9',
            distTag: 'edge',
            packageCount: 1,
            inventorySha256: 'deadbeef',
            packages: [{ name: '@memberjunction/server', targetVersion: '6.3.0-edge.9', visibilityTier: 'public-public', targetDistTag: 'edge' }],
        });
        writeFileSync(join(repo, 'pre-publish-checkpoint.json'), JSON.stringify(ckpt, null, 2));
        git(['add', 'pre-publish-checkpoint.json']);
        git(['commit', '-m', 'checkpoint commit C']);
        const shaC = git(['rev-parse', 'HEAD']);
        git(['push', '-u', 'origin', 'release/v6.3-edge9-prep']);

        // Reset local prep branch to lagging A and switch to next
        git(['checkout', '-q', 'next']);
        git(['branch', '-f', 'release/v6.3-edge9-prep', shaA]);

        st.approvedPrepSha = shaA;
        st.recordedPrepSourceSha = shaA;
        st.recordedPrepReleaseSha = shaA;
        st.recordedPrepCheckpointCommitSha = shaC;
        st.recordedPrepCheckpointHash = ckpt.checkpointHash;
        st.target = {
            mode: 'weekly-edge',
            line: 'next',
            targetVersion: '6.3.0-edge.9',
            tagName: 'v6.3.0-edge.9',
            distTag: 'edge',
            baseBranch: 'main',
            prepBranch: 'release/v6.3-edge9-prep',
            embargoPrivateAdvisoryMode: false,
        };
        store.saveStepReceipt(st, 'cut-and-draft-pr', { status: 'passed', ok: true, target: st.target, draftPr: { url: 'https://github.com/MemberJunction/MJ/pull/1' }, summary: 'cut' });
        store.saveStepReceipt(st, 'preflight', { status: 'passed', ok: true, resolvedPinnedSha: shaC, checks: { migrationParity: { ok: true } }, summary: 'pf' });

        const res = await executeReleaseTrain(
            {
                mode: 'weekly-edge',
                line: 'next',
                pinnedSha: shaA,
                approvedPrepSha: shaA,
                dryRun: false,
                offline: true,
                resume: 'lagging-local-recover',
                receiptDir: recDir,
                repoRoot: repo,
                onlyStep: 'prep-version-and-checkpoint',
                prepPhase: 'freeze-checkpoint',
                allowPendingMetadataSync: false,
                allowMajor: false,
                simulatePartialPublish: null,
                estateManifest: null,
                visibilityPolicy: null,
                publishLogPath: null,
                verifiedPriorWaves: false,
                json: true,
            },
            { skipRegistryNetwork: true }
        );
        assert.equal(res.ok, true, 'lagging local prep branch must fast-forward to recorded remote checkpoint C without re-versioning');
        assert.equal(git(['rev-parse', 'HEAD']), shaC);
        const prepRec = JSON.parse(readFileSync(join(recDir, 'lagging-local-recover', 'steps', 'prep-version-and-checkpoint.json'), 'utf8'));
        assert.equal(prepRec.resumedFromExistingCheckpoint, true);
        assert.equal(prepRec.checkpointHash, ckpt.checkpointHash);
    });
});

test('legacy inconsistent private receipt rejected, two-stage cut-only to freeze upgrades target, estate-matrix invalidated on target change, and failed preflight never promotes to READY_FOR_APPROVAL', async () => {
    await withTempDirAsync(async (outer) => {
        const repo = join(outer, 'repo');
        const recDir = join(outer, 'receipts');
        mkdirSync(repo, { recursive: true });
        const git = seedFixtureRepo(repo, { pkgCount: 2 });
        writeFileSync(join(repo, 'pnpm-lock.yaml'), 'lockfileVersion: 9.0\n');
        git(['add', '.']);
        git(['commit', '-m', 'base A']);
        const shaA = git(['rev-parse', 'HEAD']);
        git(['update-ref', 'refs/remotes/origin/next', shaA]);

        writeFileSync(join(repo, '.changeset', 'maj.md'), '---\n"@memberjunction/core": major\n---\n\nMajor change on E\n');
        git(['add', '.changeset/maj.md']);
        git(['commit', '-m', 'major commit E']);
        const shaE = git(['rev-parse', 'HEAD']);
        git(['checkout', '-q', shaA]);

        // 1. Legacy inconsistent private receipt (approvedPrepSha E, checkpoint releaseSha A) MUST be rejected before dispatch!
        const legacyStore = new ReceiptStore(recDir, 'legacy-priv');
        const ls = legacyStore.initOrLoad({ mode: 'lts-cyber-fast-track', line: 'lts/6.2', pinnedSha: shaA, dryRun: false, resume: false });
        ls.approvedPrepSha = shaE;
        ls.target = { targetVersion: '6.2.9', tagName: 'v6.2.9', distTag: 'latest' };
        const ck = legacyStore.saveCheckpoint({
            ...ls.target,
            line: 'lts/6.2',
            runId: 'legacy-priv',
            releaseSha: shaA,
            packages: [{ name: '@memberjunction/core', targetVersion: '6.2.9', visibilityTier: 'public-public', targetDistTag: 'latest' }],
        });
        legacyStore.saveStepReceipt(ls, 'prep-version-and-checkpoint', {
            status: 'passed',
            ok: true,
            approvedPrepSha: shaE,
            releaseSha: shaA,
            checkpointHash: ck.checkpointHash,
            importedPrivateCheckpoint: true,
            postPublishDirectReconcile: true,
        });
        let legacyDispatched = false;
        const missing = { '@memberjunction/core': { exists: false, distTags: {} } };
        const legacyRes = await executeReleaseTrain(
            {
                mode: 'lts-cyber-fast-track',
                line: 'lts/6.2',
                pinnedSha: shaA,
                dryRun: false,
                offline: true,
                resume: 'legacy-priv',
                receiptDir: recDir,
                repoRoot: repo,
                onlyStep: 'publish-reconcile',
                dispatchPublish: true,
                prepPhase: 'full',
                approvedPrepSha: null,
                allowPendingMetadataSync: false,
                allowMajor: false,
                simulatePartialPublish: null,
                estateManifest: null,
                visibilityPolicy: null,
                publishLogPath: null,
                verifiedPriorWaves: false,
                json: true,
            },
            {
                skipRemoteFetch: true,
                executionProbeFn: () => 'FAILED_PRE_UPLOAD',
                registryProbeFn: () => [missing, missing],
                dispatchRecoveryPublishFn: async () => {
                    legacyDispatched = true;
                    return { dispatchedRunId: '42' };
                },
            }
        );
        assert.equal(legacyRes.ok, false);
        assert.equal(legacyDispatched, false);

        // 2. Two-stage cut-only on A (6.3.0-edge.9) -> resume freeze-checkpoint approving E (major) MUST upgrade target to 7.0.0-edge.9!
        const twoStageBase = {
            mode: 'weekly-edge',
            line: 'next',
            pinnedSha: shaA,
            dryRun: true,
            offline: true,
            resume: null,
            receiptDir: recDir,
            repoRoot: repo,
            onlyStep: null,
            prepPhase: 'cut-only',
            approvedPrepSha: null,
            allowPendingMetadataSync: false,
            allowMajor: true,
            simulatePartialPublish: null,
            estateManifest: null,
            visibilityPolicy: null,
            publishLogPath: null,
            verifiedPriorWaves: false,
            json: true,
        };
        const cutStage = await executeReleaseTrain(twoStageBase, { skipRegistryNetwork: true });
        assert.equal(cutStage.ok, true);
        assert.equal(cutStage.targetVersion, '6.3.0-edge.9');

        const freezeStage = await executeReleaseTrain(
            { ...twoStageBase, resume: cutStage.runId, prepPhase: 'freeze-checkpoint', approvedPrepSha: shaE },
            { skipRegistryNetwork: true }
        );
        assert.equal(freezeStage.ok, true);
        assert.equal(freezeStage.state, 'READY_FOR_APPROVAL');
        assert.equal(freezeStage.targetVersion, '7.0.0-edge.9');

        // 3. Repeating freeze without --allow-major fails preflight; skipping --step rehearse-back-merge afterwards MUST stay FAILED (never READY_FOR_APPROVAL)!
        const failPf = await executeReleaseTrain(
            { ...twoStageBase, resume: cutStage.runId, prepPhase: 'freeze-checkpoint', approvedPrepSha: shaE, allowMajor: false },
            { skipRegistryNetwork: true }
        );
        assert.equal(failPf.ok, false);
        assert.equal(failPf.state, 'FAILED');

        const skipRehAfterFailPf = await executeReleaseTrain(
            { ...twoStageBase, resume: cutStage.runId, onlyStep: 'rehearse-back-merge', approvedPrepSha: shaE, allowMajor: false },
            { skipRegistryNetwork: true }
        );
        assert.equal(skipRehAfterFailPf.state, 'FAILED', 'skipping rehearsal when preflight is failed must NEVER promote to READY_FOR_APPROVAL');

        // 4. Full dry-run at A (6.3.0-edge.9) -> resume with E (7.0.0-edge.9) MUST invalidate & rebuild estate-matrix-plan for 7.0.0-edge.9!
        const fullA = await executeReleaseTrain(
            { ...twoStageBase, prepPhase: 'full', approvedPrepSha: null, allowMajor: true },
            { skipRegistryNetwork: true }
        );
        assert.equal(fullA.ok, true);
        assert.equal(fullA.targetVersion, '6.3.0-edge.9');
        const fullE = await executeReleaseTrain(
            { ...twoStageBase, resume: fullA.runId, prepPhase: 'full', approvedPrepSha: shaE, allowMajor: true },
            { skipRegistryNetwork: true }
        );
        assert.equal(fullE.ok, true);
        assert.equal(fullE.targetVersion, '7.0.0-edge.9');
        const matrixRec = JSON.parse(readFileSync(join(recDir, fullA.runId, 'steps', 'estate-matrix-plan.json'), 'utf8'));
        assert.equal(matrixRec.targetVersion, '7.0.0-edge.9', 'estate-matrix-plan must be rebuilt for new target version 7.0.0-edge.9');

        // 5. Skipping preflight during an unresolved partial publish (RECONCILING) MUST preserve RECONCILING (never READY_FOR_APPROVAL)!
        const partial = await executeReleaseTrain(
            { ...twoStageBase, prepPhase: 'full', approvedPrepSha: null, simulatePartialPublish: '1/2' },
            { skipRegistryNetwork: true }
        );
        assert.equal(partial.state, 'RECONCILING');
        const skipPfWhileReconciling = await executeReleaseTrain(
            { ...twoStageBase, resume: partial.runId, onlyStep: 'preflight', approvedPrepSha: null },
            { skipRegistryNetwork: true }
        );
        assert.equal(skipPfWhileReconciling.state, 'RECONCILING', 'skipping preflight during RECONCILING must preserve RECONCILING');
    });
});
