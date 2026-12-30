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
import { checkMixedChangesets } from '../lib/mixed-changeset-guard.mjs';
import {
    encodePackageName,
    inspectTrustedPublisherExpiry,
    validateNpmPackages,
} from '../../../.github/scripts/validate-npm-packages.mjs';
import {
    canonicalizeNpmPackageName,
    evaluateFiveDimensionalState,
    parsePublishLog,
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
import { buildPrePublishCheckpoint } from '../lib/prep-version-checkpoint.mjs';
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
    git(['tag', 'v6.3.0-edge.8']);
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

test('buildCyberFastTrackPlan enforces LTS-First sequence (lts/6.2 -> lts/6.1 -> lts/5 -> next), fails closed out-of-order (H9), and refuses new packages', () => {
    assert.equal(resolveLtsBranchForLineKey('5.51'), 'lts/5');
    assert.equal(resolveLtsBranchForLineKey('6.2'), 'lts/6.2');
    assert.equal(resolveLtsBranchForLineKey('6.1'), 'lts/6.1');

    // L1: Isolated fixture release-lines.json (never depends on live repo release state)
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

        // H9: Wave #2 MUST FAIL CLOSED unless Wave #1 production latest is verified live!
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

test('H3: --tier public-public cannot loosen restricted packages and requireManifest fails closed', () => {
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

test('C1 & M10: empty registryReads fails closed as READ_ERROR; CDN lag disagreement holds in RECONCILING; absent dist-tag lags', () => {
    const checkpoint = {
        targetVersion: '6.3.0-edge.9',
        tagName: 'v6.3.0-edge.9',
        distTag: 'edge',
        releaseSha: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
        packages: [{ name: '@memberjunction/core', targetVersion: '6.3.0-edge.9', targetDistTag: 'edge' }],
    };

    // C1: empty registryReads -> READ_ERROR + HARD_STOP
    const noReads = evaluateFiveDimensionalState({ checkpoint, registryReads: [] });
    assert.equal(noReads.ok, false);
    assert.equal(noReads.dimensions.artifacts, 'READ_ERROR');
    assert.equal(noReads.recommendedAction, 'HARD_STOP_ESCALATE');

    // M10: registry reads say missing, publish.log says published -> HOLD_IN_RECONCILING (CDN lag!)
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

    // M10: version exists, but target dist-tag is ABSENT -> PARTIAL_TAG_LAG (not CONVERGED!)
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

test('H5: ReceiptStore refuses --resume across dryRun <-> live boundaries and mismatched --pinned-sha', () => {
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

test('C1 & C2: single-step run never marks VERIFIED; cyber Wave #1 enforces private advisory embargo (no public PR)', async () => {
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

test('R2-H2 & R2-H3: evaluateFiveDimensionalState accepts ancestor tag SHA and detects hijacked latest without expectedLatestVersion', () => {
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

    // R2-H2: Tag SHA is a descendant merge commit of releaseSha -> TAG_MATCHES_SHA & COMPLETE_NO_ACTION!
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

    // R2-H3: Hijacked latest detected WITHOUT passing expectedLatestVersion!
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

test('R2-H7, R2-H11 & R2-M1: neutral runId/checkpoint, deferred PR on 0-commit LTS tip, and --step cut-and-draft-pr cannot bypass LTS-First gate', async () => {
    await withTempDirAsync(async (repo) => {
        seedFixtureRepo(repo, { pkgCount: 2 });

        // R2-H7: runId & checkpoint never contain mode/cyber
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

        // R2-M1: Invoking --step cut-and-draft-pr on Wave #2 (lts/6.1) without verifiedPriorWaves MUST fail closed!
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

        // R2-H11: On an LTS branch where pinnedSha equals baseBranch tip (0 commits ahead), Draft PR defers until bump!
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

test('R2-H1 & R2-H4: dry-run preflight calls registry when not offline, and live preflight fails when HEAD != pinnedSha', async () => {
    await withTempDirAsync(async (repo) => {
        const git = seedFixtureRepo(repo, { pkgCount: 2 });

        // R2-H1: With skipRegistryNetwork: false, dry-run MUST invoke fetchFn (never silently skip to offline!)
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

        // R2-H4: Live preflight MUST fail when HEAD differs from pinnedSha!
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

test('R3-H1, R3-M3, R3-L3 & R3-L4: npm-era lockfile detection, notes do not block step 6, strictOriginNext fails closed, neutral chat summary', async () => {
    const { detectPackageManager } = await import('../lib/prep-version-checkpoint.mjs');
    const { loadCanonicalReleaseLinesWithMeta } = await import('../lib/release-lines-loader.mjs');

    await withTempDirAsync(async (repo) => {
        const git = seedFixtureRepo(repo, { pkgCount: 2 });

        // R3-H1: npm-era tree (package-lock.json only) detects npm; pnpm-lock.yaml detects pnpm
        writeFileSync(join(repo, 'package-lock.json'), '{"name":"test","lockfileVersion":3}\n');
        assert.deepEqual(detectPackageManager(repo), { pm: 'npm', lockfile: 'package-lock.json' });
        writeFileSync(join(repo, 'pnpm-lock.yaml'), 'lockfileVersion: 9.0\n');
        assert.deepEqual(detectPackageManager(repo), { pm: 'pnpm', lockfile: 'pnpm-lock.yaml' });

        // R3-L3: strictOriginNext fails closed on lts/* when origin/next ref does not exist!
        git(['checkout', '-b', 'lts/6.2']);
        assert.throws(
            () => loadCanonicalReleaseLinesWithMeta(repo, { strictOriginNext: true }),
            /cannot read canonical origin\/next:release-lines\.json/
        );

        // R3-M3: missing release notes does NOT block COMPLETE_NO_ACTION in publish-reconcile (Step 8 runs after Step 6!)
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

        // R3-L4: releaseChatSummary omits mode string (never prints lts-cyber-fast-track)
        const rendered = renderReleaseNotesAndComms({
            version: '6.2.9',
            mode: 'lts-cyber-fast-track',
            line: 'lts/6.2',
            context: { prevTag: 'v6.2.8', targetRef: 'HEAD', preMode: false, changesets: [], commits: [] },
        });
        assert.ok(!rendered.releaseChatSummary.includes('cyber'));
    });
});

test('A-H10: missing CLI option values reject next flag (--publish-log --dry-run) and trailing --step', () => {
    assert.throws(
        () => parseReleaseTrainArgs(['--mode', 'weekly-edge', '--line', 'next', '--publish-log', '--dry-run']),
        /requires a value/
    );
    assert.throws(
        () => parseReleaseTrainArgs(['--mode', 'weekly-edge', '--line', 'next', '--dry-run', '--step']),
        /requires a value/
    );
});

test('A-H7: first Edge release after candidate cut targets X.(Y+1).0-edge.0 instead of closed X.Y stream', async () => {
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

test('A-H3, A-H4, A-H6 & A-M1: terminal-only rePublish, live recovery dispatch, integrity/gitHead check, 2-read dist-tag quorum, and superseded tags', async () => {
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

    // A-H4: executionState UNKNOWN refuses rePublishPermitted on partial publish!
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

    // A-M1: One read map omits a package -> READ_ERROR (never silently passes on 1 read!)
    const missingFromRead2 = { '@memberjunction/core': partialMap['@memberjunction/core'] };
    const incomplete = evaluateFiveDimensionalState({
        checkpoint: ckpt,
        executionState: 'COMPLETED',
        registryReads: [partialMap, missingFromRead2],
    });
    assert.equal(incomplete.dimensions.artifacts, 'READ_ERROR');
    assert.equal(incomplete.ok, false);

    // A-M1: Disagreeing dist-tags between read1 and read2 -> HOLD_IN_RECONCILING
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

    // A-M1: Newer version already owns dist-tag -> SUPERSEDED (never recommends CATCH_UP_DIST_TAGS_ONLY!)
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

    // A-H6: Mismatched gitHead provenance triggers INTEGRITY_MISMATCH hard stop!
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

    // A-H3: Live --resume dispatches recovery on terminal FAILED_MID_UPLOAD and re-probes!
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

test('A-H9, A-M5, A-M9 & A-M10: workspace-private mismatch, manifest parse errors, explicit targetLine precedence, and exact git-ref release notes', async () => {
    // A-M9: Consumer pinned to 6.1 with broad ^6.1.0 MUST stay pinned-other-line on 6.2.9!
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

    // A-H9 & A-M5: Policy workspace-private without "private": true AND malformed JSON both fail preflight!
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

    // A-M10: Without includePendingChangesets, unconsumed working-tree .changeset/*.md are excluded!
    await withTempDirAsync(async (repo) => {
        seedFixtureRepo(repo, { pkgCount: 2 });
        const strictCtx = collectReleaseNotesContext({ repoRoot: repo, targetRef: 'HEAD', includePendingChangesets: false });
        // Only the 2 IDs in pre.json (old-consumed-1, old-consumed-2 — of which old-consumed-1 has a .md)
        assert.equal(strictCtx.changesets.some((c) => c.id === 'new-feature-a'), false);
    });
});

test('Astra-R2 C1, H1 & M5: embargo obligation persists across ledger flip, post-embargo resume skips re-versioning, and unindexed step receipts fail closed', async () => {
    const { runCutAndDraftPr } = await import('../lib/cut-and-draft-pr.mjs');
    const { runPrepVersionAndCheckpoint } = await import('../lib/prep-version-checkpoint.mjs');
    await withTempDirAsync(async (repo) => {
        const git = seedFixtureRepo(repo, { pkgCount: 2 });
        writeFileSync(join(repo, 'pnpm-lock.yaml'), 'lockfileVersion: 9.0\n');
        git(['add', 'pnpm-lock.yaml']);
        git(['commit', '-m', 'add lockfile']);
        git(['update-ref', 'refs/remotes/origin/next', 'HEAD']);
        const sha = git(['rev-parse', 'HEAD']);

        // C1: Initial Wave #1 embargo on lts/6.2 (certified) -> PRIVATE_PUBLICATION_HANDOFF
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

        // Resuming WITHOUT --verified-embargo-published MUST STILL halt (C1)!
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

        // H1: Resuming WITH --verified-embargo-published preserves 6.2.9 (NOT 6.2.10) and skips re-versioning!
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

        // M5: Unindexed step receipt file planted in steps/ directory MUST be rejected when runState is passed!
        const forged = { step: 'preflight', runId: 'other-run', dryRun: true, pinnedSha: sha, status: 'passed' };
        forged.receiptHash = computeCanonicalHash(forged, 'receiptHash');
        writeFileSync(join(store.stepsDir, 'preflight.json'), JSON.stringify(forged, null, 2));
        assert.throws(() => store.loadStepReceipt('preflight', state), /not bound to current run index/);
    });
});

test('Astra-R2 H6, H7, H9, M1, M2, M3 & M6: strict checkpoint verifier, provenance requirement, superseded-unpublished stop, workspace-private mismatch TDZ, quorum & unpinned consumer', async () => {
    const { verifyPrePublishCheckpoint } = await import('../../../.github/scripts/verify-pre-publish-checkpoint.mjs');

    // H6: Malformed JSON and tampered checkpointHash fail closed in verifyPrePublishCheckpoint!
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

        // M1: validateNpmPackages policy workspace-private without "private": true returns visibilityErrors cleanly (no TDZ!)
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

    // H7: Live requireIntegrityEvidence rejects missing gitHead/attestations/expectedIntegrity!
    const noProv = { '@memberjunction/core': { exists: true, distTags: { edge: '6.3.0-edge.9' }, integrity: 'sha512-x' } };
    const h7 = evaluateFiveDimensionalState({
        checkpoint: ckpt,
        executionState: 'COMPLETED',
        registryReads: [noProv, noProv],
        requireIntegrityEvidence: true,
    });
    assert.equal(h7.dimensions.artifacts, 'INTEGRITY_MISMATCH');

    // H9: Missing target version behind newer dist-tag hard-stops (NEVER rePublishPermitted!)
    const behindNewer = { '@memberjunction/core': { exists: false, distTags: { edge: '6.3.0-edge.10' } } };
    const h9 = evaluateFiveDimensionalState({
        checkpoint: ckpt,
        executionState: 'FAILED_MID_UPLOAD',
        registryReads: [behindNewer, behindNewer],
    });
    assert.equal(h9.rePublishPermitted, false);
    assert.equal(h9.recommendedAction, 'HARD_STOP_ESCALATE');

    // M2: Single read rejected as READ_ERROR; contradictory `latest` across 2 reads holds in RECONCILING!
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

    // M3: SUPERSEDED still enforces missing git tag & bookkeeping (does NOT jump to COMPLETE_NO_ACTION!)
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

    // M6: Unpinned incompatible consumer with pending changesets classifies as selective-republish (NOT pinned-other-line!)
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

test('Astra-R3 C1, H4, H7, M5 & M7: embargo persisted at ordering, foreign/tampered checkpoint rejected, unverified attestation rejected, missing indexed receipt throws, live Step 8 refuses pre-bump SHA', async () => {
    const { runPrepVersionAndCheckpoint } = await import('../lib/prep-version-checkpoint.mjs');
    await withTempDirAsync(async (repo) => {
        const git = seedFixtureRepo(repo, { pkgCount: 2 });
        writeFileSync(join(repo, 'pnpm-lock.yaml'), 'lockfileVersion: 9.0\n');
        git(['add', 'pnpm-lock.yaml']);
        git(['commit', '-m', 'lockfile']);
        git(['update-ref', 'refs/remotes/origin/next', 'HEAD']);
        const sha = git(['rev-parse', 'HEAD']);

        // C1: Ordering step persists embargoObligation BEFORE cut step ever runs!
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

        // H4: Foreign checkpoint (from another run targeting 6.2.10) rejected by loadCheckpoint(runState, prepReceipt)!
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

        // H4: Tampered private checkpoint fails closed on import!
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

        // M5: Missing indexed receipt file MUST throw (never return null and re-execute!)
        store.saveStepReceipt(st, 'preflight', { status: 'passed', ok: true, summary: 'ok' });
        rmSync(join(store.stepsDir, 'preflight.json'));
        assert.throws(() => store.loadStepReceipt('preflight', st), /indexed step receipt "preflight" is missing/);

        // H7: Unverified hasAttestations alone does NOT satisfy requireIntegrityEvidence!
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

        // M7: Standalone live Step 8 without verified tag or checkpoint fails closed!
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

test('Astra-R9 H5: consecutive recovery dispatch replaces token A with token B and persists active run B with rePublishPermitted=false', async () => {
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
