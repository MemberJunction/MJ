/**
 * Step 3 (Step 4 in sequence): Prep-Branch Version Bump & Immutable Pre-Publish Checkpoint.
 *
 * Fixes H4:
 *   - In live mode, commits the version bump + lockfile refresh on the prep branch FIRST,
 *     verifies EVERY publishable package now carries `targetVersion` (failing closed on any
 *     mismatch!), writes `pre-publish-checkpoint.json` both in the receipt store AND at repo
 *     root, and commits it so `releaseSha = git rev-parse HEAD` matches the exact published tree!
 *
 * Pure Node.js stdlib.
 */

import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import {
    DEFAULT_VISIBILITY_POLICY,
    VISIBILITY_TIERS,
    loadVisibilityPolicy,
    resolvePackageVisibility,
} from './visibility-policy.mjs';
import { computeCanonicalHash, writeJsonAtomic } from './receipts.mjs';
import { buildDraftPrBody, ensureDraftReleasePr } from './cut-and-draft-pr.mjs';
import { discoverWorkspacePackageManifests } from '../../../.github/scripts/validate-npm-packages.mjs';
import { computeReleaseTreeHash } from '../../../.github/scripts/verify-pre-publish-checkpoint.mjs';
import { classifyDbImpact, readMigrationAtRef } from '../../../ci/append-release-line.mjs';

function sha256Hex(content) {
    return crypto.createHash('sha256').update(content).digest('hex');
}

function workspaceGlobToRegExp(glob) {
    const normalized = glob.replace(/\\/g, '/').replace(/^\.\//, '').replace(/\/+$/, '');
    let rx = '^';
    for (let i = 0; i < normalized.length; i++) {
        const ch = normalized[i];
        if (ch === '/' && normalized.slice(i) === '/**') {
            rx += '(?:/.*)?';
            i += 2;
        } else if (ch === '*' && normalized[i + 1] === '*') {
            if (normalized[i + 2] === '/') {
                rx += '(?:.+/)?';
                i += 2;
            } else {
                rx += '.*';
                i += 1;
            }
        } else if (ch === '*') {
            rx += '[^/]*';
        } else if (ch === '?') {
            rx += '[^/]';
        } else if ('\\.^$+()[]{}|'.includes(ch)) {
            rx += '\\' + ch;
        } else {
            rx += ch;
        }
    }
    rx += '$';
    return new RegExp(rx);
}

export function loadDeclaredWorkspaceGlobs(repoRoot) {
    const pnpmWsPath = join(repoRoot, 'pnpm-workspace.yaml');
    if (existsSync(pnpmWsPath)) {
        try {
            const lines = readFileSync(pnpmWsPath, 'utf8').split(/\r?\n/);
            const globs = [];
            let inPackages = false;
            for (const rawLine of lines) {
                const trimmed = rawLine.trim();
                if (!trimmed || trimmed.startsWith('#')) continue;
                if (!inPackages) {
                    if (/^packages\s*:\s*(?:#.*)?$/.test(rawLine)) {
                        inPackages = true;
                    }
                    continue;
                }
                if (!/^\s/.test(rawLine) && !rawLine.startsWith('-')) {
                    break;
                }
                const itemMatch = /^\s*-\s+(.+?)\s*$/.exec(rawLine);
                if (!itemMatch) continue;
                let value = itemMatch[1];
                const quoted = /^(?:'([^']*)'|"([^"]*)")(?:\s+#.*)?$/.exec(value);
                if (quoted) {
                    value = quoted[1] ?? quoted[2];
                } else {
                    value = value.replace(/\s+#.*$/, '').trim();
                }
                if (value) globs.push(value);
            }
            if (globs.length > 0) return globs;
        } catch {
            // Fall through to root package.json workspaces
        }
    }
    const rootPkgPath = join(repoRoot, 'package.json');
    if (existsSync(rootPkgPath)) {
        try {
            const rootPkg = JSON.parse(readFileSync(rootPkgPath, 'utf8'));
            const ws = Array.isArray(rootPkg?.workspaces)
                ? rootPkg.workspaces
                : Array.isArray(rootPkg?.workspaces?.packages)
                  ? rootPkg.workspaces.packages
                  : [];
            const globs = ws.filter((g) => typeof g === 'string' && g.trim().length > 0);
            if (globs.length > 0) return globs;
        } catch {
            // Ignore malformed root package.json
        }
    }
    return null;
}

export function matchesWorkspaceGlobs(relDir, globs) {
    const normalized = relDir.replace(/\\/g, '/').replace(/^\.\//, '').replace(/\/+$/, '');
    let included = false;
    for (const rawGlob of globs) {
        const isNegated = rawGlob.startsWith('!');
        const pattern = isNegated ? rawGlob.slice(1) : rawGlob;
        if (!pattern) continue;
        if (workspaceGlobToRegExp(pattern).test(normalized)) {
            included = !isNegated;
        }
    }
    return included;
}

export function collectAllowedReleaseStagingPaths(repoRoot) {
    const allowedExactPaths = new Set(['package.json', 'CHANGELOG.md', 'pnpm-lock.yaml', 'package-lock.json', '.changeset/pre.json']);
    const declaredGlobs = loadDeclaredWorkspaceGlobs(repoRoot);
    const discoveredWs = discoverWorkspacePackageManifests(repoRoot);
    for (const entry of discoveredWs) {
        const relPkg = relative(repoRoot, entry.filePath).replace(/\\/g, '/');
        if (declaredGlobs) {
            if (!relPkg.endsWith('/package.json')) continue;
            const relDir = relPkg.slice(0, -'/package.json'.length);
            if (!matchesWorkspaceGlobs(relDir, declaredGlobs)) continue;
        } else if (/(?:^|\/)(?:__tests__|__fixtures__|fixtures|tests?|docs)\//i.test(relPkg)) {
            continue;
        }
        allowedExactPaths.add(relPkg);
        const dir = relPkg.slice(0, -'package.json'.length);
        allowedExactPaths.add(`${dir}CHANGELOG.md`);
    }
    return allowedExactPaths;
}

/**
 * Mirror `publish.yml`'s `steps.pm` lockfile detection so npm-era lines (e.g. `lts/5`)
 * run `npm run version` + `npm install` instead of hard-coding `pnpm` and leaving a stale
 * `package-lock.json`.
 */
export function detectPackageManager(repoRoot, { dryRun = false } = {}) {
    if (existsSync(join(repoRoot, 'pnpm-lock.yaml'))) {
        return { pm: 'pnpm', lockfile: 'pnpm-lock.yaml' };
    }
    if (existsSync(join(repoRoot, 'package-lock.json'))) {
        return { pm: 'npm', lockfile: 'package-lock.json' };
    }
    if (dryRun) {
        return { pm: 'pnpm', lockfile: 'pnpm-lock.yaml' };
    }
    throw new Error(`No pnpm-lock.yaml or package-lock.json found in ${repoRoot}`);
}

export function buildPrePublishCheckpoint({
    repoRoot,
    runId,
    mode,
    line,
    releaseSha,
    targetVersion,
    distTag,
    scope = '@memberjunction/',
    policy = DEFAULT_VISIBILITY_POLICY,
    manifests = null,
    verifyExactVersion = false,
    packageManager = null,
    lockfile = null,
}) {
    const discovered = manifests ?? discoverWorkspacePackageManifests(repoRoot);
    const packages = [];
    const versionMismatches = [];

    // Reject any manifest parse error instead of silently omitting packages from checkpoint!
    const parseErrors = discovered.filter((e) => e.parseError);
    if (parseErrors.length > 0) {
        throw new Error(
            `cannot build checkpoint — ${parseErrors.length} package.json parse error(s): ` +
                parseErrors.slice(0, 3).map((e) => `${e.filePath}: ${e.parseError}`).join('; ')
        );
    }

    for (const entry of discovered) {
        if (!entry.pkgJson || typeof entry.pkgJson.name !== 'string') continue;
        const name = entry.pkgJson.name;
        if (!name.startsWith(scope)) continue;
        const vis = resolvePackageVisibility({ name, pkgJson: entry.pkgJson, policy });
        if (vis.tier === VISIBILITY_TIERS.WORKSPACE_PRIVATE) continue;

        const currentVersion = typeof entry.pkgJson.version === 'string' ? entry.pkgJson.version : '0.0.0';
        if (verifyExactVersion && currentVersion !== targetVersion) {
            versionMismatches.push(`${name}@${currentVersion} (expected ${targetVersion})`);
        }

        let rawContent;
        try {
            rawContent = readFileSync(entry.filePath, 'utf8');
        } catch {
            rawContent = JSON.stringify(entry.pkgJson);
        }

        const relPath = entry.filePath.startsWith(repoRoot)
            ? relative(repoRoot, entry.filePath).replace(/\\/g, '/')
            : entry.filePath;

        packages.push({
            name,
            currentVersion,
            targetVersion,
            visibilityTier: vis.tier,
            targetDistTag: distTag,
            relativePath: relPath,
            manifestSha256: sha256Hex(rawContent),
        });
    }

    if (packages.length === 0) {
        throw new Error(`cannot build checkpoint — 0 publishable packages discovered under scope "${scope}" in ${repoRoot}`);
    }
    if (verifyExactVersion && versionMismatches.length > 0) {
        throw new Error(
            `version bump verification failed — ${versionMismatches.length} package(s) did not move to ${targetVersion}: ` +
                versionMismatches.slice(0, 5).join(', ')
        );
    }

    packages.sort((a, b) => a.name.localeCompare(b.name));

    const inventorySha256 = sha256Hex(
        JSON.stringify(packages.map((p) => `${p.name}@${p.targetVersion}:${p.visibilityTier}:${p.manifestSha256}`))
    );

    let releaseTreeSha = null;
    let dbImpact = 'none';
    if (repoRoot && releaseSha) {
        try {
            releaseTreeSha = computeReleaseTreeHash(repoRoot, releaseSha);
        } catch {
            releaseTreeSha = null;
        }
        try {
            const prevTag = execFileSync('git', ['describe', '--tags', '--abbrev=0', '--match', 'v*', `${releaseSha}^`], {
                cwd: repoRoot,
                encoding: 'utf8',
                stdio: ['ignore', 'pipe', 'pipe'],
            }).trim();
            if (prevTag) {
                const addedMigrations = execFileSync(
                    'git',
                    ['diff', '--name-only', '--diff-filter=AM', `${prevTag}..${releaseSha}`, '--', ':(glob)migrations/**/*.sql'],
                    { cwd: repoRoot, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }
                )
                    .split(/\r?\n/)
                    .filter(Boolean);
                if (addedMigrations.length > 0) {
                    dbImpact = classifyDbImpact(addedMigrations, (f) => readMigrationAtRef(releaseSha, f, (cmd, a, o) => execFileSync(cmd, a, { ...o, cwd: repoRoot }))).dbImpact;
                }
            }
        } catch {
            dbImpact = 'none';
        }
    }

    // Deliberately omit `mode` from the committed checkpoint so Wave #1 never leaks
    // security-release metadata onto a public branch before npm `latest` is live.
    const checkpoint = {
        schemaVersion: 1,
        runId,
        line,
        releaseSha,
        ...(releaseTreeSha ? { releaseTreeSha } : {}),
        dbImpact,
        targetVersion,
        tagName: `v${targetVersion}`,
        distTag,
        ...(packageManager ? { packageManager } : {}),
        ...(lockfile ? { lockfile } : {}),
        createdAt: new Date().toISOString(),
        packageCount: packages.length,
        inventorySha256,
        packages,
    };
    checkpoint.checkpointHash = computeCanonicalHash(checkpoint, 'checkpointHash');
    return checkpoint;
}

export async function runPrepVersionAndCheckpoint({
    repoRoot,
    runId,
    mode,
    line,
    target,
    pinnedSha,
    dryRun,
    receiptStore,
    visibilityPolicyPath = null,
    cutReceipt = null,
    preflightPassed = false,
    approvedPrepSha = null,
    recordedPrepReceipt = null,
    onCheckpointCommitted = null,
}) {
    const policy = visibilityPolicyPath ? loadVisibilityPolicy(visibilityPolicyPath) : { ...DEFAULT_VISIBILITY_POLICY };
    let releaseSha = approvedPrepSha || pinnedSha;
    let dryRunInspectRoot = repoRoot;
    let tempDryRunWorktree = null;
    try {
        if (dryRun && releaseSha) {
            let headShaNow = null;
            try {
                headShaNow = execFileSync('git', ['rev-parse', 'HEAD'], {
                    cwd: repoRoot,
                    encoding: 'utf8',
                    stdio: ['ignore', 'pipe', 'pipe'],
                }).trim();
            } catch {
                headShaNow = null;
            }
            if (headShaNow && headShaNow !== releaseSha) {
                tempDryRunWorktree = mkdtempSync(join(tmpdir(), 'mj-ckpt-wt-'));
                execFileSync('git', ['worktree', 'add', '--detach', tempDryRunWorktree, releaseSha], {
                    cwd: repoRoot,
                    stdio: ['ignore', 'pipe', 'pipe'],
                });
                dryRunInspectRoot = tempDryRunWorktree;
            }
        }
        const { pm, lockfile } = detectPackageManager(dryRunInspectRoot, { dryRun });
    const actionsExecuted = [];
    let draftPrUrl = cutReceipt?.draftPr?.url ?? null;

    // If this is a post-embargo resume after private publication of targetVersion,
    // NEVER re-bump or invoke `changeset version`! Preserve the original release identity
    // and build/load a read-only reconciliation checkpoint so execution proceeds directly to publish-reconcile.
    if (cutReceipt?.postPublishDirectReconcile) {
        const existingRepoCkptPath = join(dryRunInspectRoot, 'pre-publish-checkpoint.json');
        let postPubCkpt;
        let importedPrivateCheckpoint = false;
        if (existsSync(existingRepoCkptPath)) {
            let parsed;
            try {
                parsed = JSON.parse(readFileSync(existingRepoCkptPath, 'utf8'));
            } catch (err) {
                throw new Error(`cannot import private pre-publish-checkpoint.json — malformed JSON: ${err.message}`);
            }
            // ALWAYS verify hash, line, AND targetVersion on any existing repo checkpoint —
            // NEVER silently bypass validation and replace a corrupted or incompatible checkpoint!
            if (!parsed || typeof parsed !== 'object' || typeof parsed.checkpointHash !== 'string' || !parsed.checkpointHash) {
                throw new Error('cannot import private pre-publish-checkpoint.json — missing checkpointHash');
            }
            const verifiedHash = computeCanonicalHash(parsed, 'checkpointHash');
            if (verifiedHash !== parsed.checkpointHash) {
                throw new Error(
                    `cannot import private pre-publish-checkpoint.json — SHA-256 integrity check failed (expected ${verifiedHash}, found ${parsed.checkpointHash})`
                );
            }
            if (parsed.line !== line) {
                throw new Error(`cannot import private pre-publish-checkpoint.json — line "${parsed.line}" does not match "${line}"`);
            }
            if (parsed.targetVersion !== target.targetVersion) {
                throw new Error(
                    `cannot import private pre-publish-checkpoint.json — targetVersion "${parsed.targetVersion}" does not match expected "${target.targetVersion}"`
                );
            }
            postPubCkpt = parsed;
            importedPrivateCheckpoint = true;
        }
        if (!postPubCkpt) {
            postPubCkpt = buildPrePublishCheckpoint({
                repoRoot: dryRunInspectRoot,
                runId,
                mode,
                line,
                releaseSha: pinnedSha,
                targetVersion: target.targetVersion,
                distTag: target.distTag,
                policy,
                verifyExactVersion: false,
                packageManager: pm,
                lockfile,
            });
        }
        if (approvedPrepSha && postPubCkpt.releaseSha && approvedPrepSha !== postPubCkpt.releaseSha) {
            throw new Error(
                `post-embargo checkpoint releaseSha (${postPubCkpt.releaseSha.slice(0, 12)}) does not match approvedPrepSha (${approvedPrepSha.slice(0, 12)}) — refusing to relabel already-published private release content with a different approval`
            );
        }
        // Preserve verified hash verbatim when saving and bind receipt approval to actual private releaseSha!
        const saved = receiptStore ? receiptStore.saveCheckpoint(postPubCkpt) : postPubCkpt;
        return {
            status: 'passed',
            ok: true,
            dryRun,
            postPublishDirectReconcile: true,
            importedPrivateCheckpoint,
            approvedPrepSha: saved.releaseSha ?? pinnedSha,
            releaseSha: saved.releaseSha,
            prepCheckpointCommitSha: null,
            draftPrUrl: null,
            packageManager: pm,
            lockfile,
            targetVersion: target.targetVersion,
            distTag: target.distTag,
            packageCount: saved.packageCount,
            inventorySha256: saved.inventorySha256,
            checkpointHash: saved.checkpointHash,
            checkpointPath: receiptStore ? receiptStore.checkpointPath : null,
            actionsExecuted: ['skipped version bump (post-embargo release already published privately; entering publish-reconcile)'],
            summary: `Post-embargo release v${target.targetVersion} already published privately — skipped re-versioning and bound checkpoint directly for reconciliation`,
        };
    }

    if (!dryRun) {
        // Require a clean working tree and verify HEAD matches the exact approved source commit
        // before executing any package manager install or version script.
        const preStatus = execFileSync('git', ['status', '--porcelain'], { cwd: repoRoot, encoding: 'utf8' }).trim();
        if (preStatus.length > 0) {
            throw new Error('working tree is dirty before prep-version-and-checkpoint — refusing to run version bump');
        }
        const currentBranch = execFileSync('git', ['rev-parse', '--abbrev-ref', 'HEAD'], {
            cwd: repoRoot,
            encoding: 'utf8',
        }).trim();
        const headSha = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: repoRoot, encoding: 'utf8' }).trim();
        const expectedApprovedSha = approvedPrepSha || pinnedSha;
        if (approvedPrepSha && approvedPrepSha !== pinnedSha) {
            try {
                execFileSync('git', ['merge-base', '--is-ancestor', pinnedSha, approvedPrepSha], {
                    cwd: repoRoot,
                    stdio: 'ignore',
                });
            } catch {
                throw new Error(
                    `approvedPrepSha ${approvedPrepSha.slice(0, 12)} does not descend from original pinnedSha ${pinnedSha.slice(0, 12)}`
                );
            }
        }

        if (!target.embargoPrivateAdvisoryMode && currentBranch !== target.prepBranch) {
            throw new Error(
                `prep-version-and-checkpoint must run on prep branch "${target.prepBranch}", but HEAD is on "${currentBranch}". Checkout "${target.prepBranch}" before resuming.`
            );
        }

        // Check if this run already produced and committed a valid checkpoint on HEAD (e.g., resuming
        // after a transient push/PR failure): only accept a post-bump commit when verified against
        // this run's own recorded checkpoint/receipt — never run install/version on unapproved source!
        const existingRepoCkptPath = join(repoRoot, 'pre-publish-checkpoint.json');
        let verifiedResumedCheckpoint = null;
        const hasAuthoritativeRecord = Boolean(
            recordedPrepReceipt &&
            typeof recordedPrepReceipt.checkpointHash === 'string' &&
            recordedPrepReceipt.checkpointHash.length > 0 &&
            (typeof recordedPrepReceipt.prepCheckpointCommitSha === 'string' && recordedPrepReceipt.prepCheckpointCommitSha.length > 0 ||
                typeof recordedPrepReceipt.releaseSha === 'string' && recordedPrepReceipt.releaseSha.length > 0)
        );
        if (hasAuthoritativeRecord && existsSync(existingRepoCkptPath)) {
            let parsed = null;
            try {
                parsed = JSON.parse(readFileSync(existingRepoCkptPath, 'utf8'));
            } catch {
                parsed = null;
            }
            const recordedCommitMatchesHead = recordedPrepReceipt.prepCheckpointCommitSha
                ? headSha === recordedPrepReceipt.prepCheckpointCommitSha
                : headSha === recordedPrepReceipt.releaseSha;
            if (
                parsed &&
                parsed.runId === runId &&
                parsed.targetVersion === target.targetVersion &&
                parsed.checkpointHash === computeCanonicalHash(parsed, 'checkpointHash') &&
                parsed.checkpointHash === recordedPrepReceipt.checkpointHash &&
                recordedCommitMatchesHead &&
                (!recordedPrepReceipt.releaseSha || parsed.releaseSha === recordedPrepReceipt.releaseSha)
            ) {
                let treeMatches = false;
                try {
                    execFileSync('git', ['merge-base', '--is-ancestor', parsed.releaseSha, headSha], { cwd: repoRoot, stdio: 'ignore' });
                    execFileSync('git', ['diff', '--quiet', parsed.releaseSha, headSha, '--', '.', ':!pre-publish-checkpoint.json'], { cwd: repoRoot, stdio: 'ignore' });
                    treeMatches = true;
                } catch {
                    treeMatches = false;
                }
                if (treeMatches) {
                    verifiedResumedCheckpoint = parsed;
                }
            }
        }

        if (verifiedResumedCheckpoint) {
            const signedCheckpoint = receiptStore ? receiptStore.saveCheckpoint(verifiedResumedCheckpoint) : verifiedResumedCheckpoint;
            if (!target.embargoPrivateAdvisoryMode) {
                execFileSync('git', ['push', '-u', 'origin', target.prepBranch], { cwd: repoRoot, stdio: 'inherit' });
                actionsExecuted.push(`git push -u origin ${target.prepBranch} (resumed)`);
                if (cutReceipt?.prDeferredUntilBump || !draftPrUrl) {
                    const prTitle = `chore(release): ${target.tagName} (${target.line} -> ${target.baseBranch})`;
                    const prBody = buildDraftPrBody({ target, pinnedSha, runId, preflightPassed });
                    draftPrUrl = ensureDraftReleasePr({
                        repoRoot,
                        baseBranch: target.baseBranch,
                        prepBranch: target.prepBranch,
                        prTitle,
                        prBody,
                    });
                    actionsExecuted.push(`ensured Draft PR ${draftPrUrl}`);
                }
            }
            return {
                status: 'passed',
                ok: true,
                dryRun: false,
                resumedFromExistingCheckpoint: true,
                approvedPrepSha: expectedApprovedSha,
                releaseSha: signedCheckpoint.releaseSha,
                prepCheckpointCommitSha: headSha,
                draftPrUrl,
                targetVersion: target.targetVersion,
                distTag: target.distTag,
                packageCount: signedCheckpoint.packageCount,
                inventorySha256: signedCheckpoint.inventorySha256,
                checkpointHash: signedCheckpoint.checkpointHash,
                checkpointPath: receiptStore ? receiptStore.checkpointPath : null,
                actionsExecuted,
                summary:
                    `Resumed verified pre-publish checkpoint for v${target.targetVersion} ` +
                    `(sha=${signedCheckpoint.releaseSha.slice(0, 10)}, skipped re-bump)`,
            };
        }

        // Strict pre-bump guard: HEAD MUST equal the exact approved commit before invoking npm/pnpm.
        if (headSha !== expectedApprovedSha) {
            throw new Error(
                `prep branch "${currentBranch}" HEAD (${headSha.slice(0, 12)}) does not match approved SHA ${expectedApprovedSha.slice(0, 12)} — refusing to execute install/version scripts on unapproved source`
            );
        }

        // Bootstrap local workspace dependencies (including @changesets/cli) from the existing lockfile
        // BEFORE invoking `run version`, then refresh and verify the lockfile.
        if (pm === 'pnpm') {
            execFileSync('pnpm', ['install', '--frozen-lockfile'], { cwd: repoRoot, stdio: 'inherit' });
            actionsExecuted.push('pnpm install --frozen-lockfile (bootstrap)');
            execFileSync('pnpm', ['run', 'version'], { cwd: repoRoot, stdio: 'inherit' });
            actionsExecuted.push('pnpm run version');
            execFileSync('pnpm', ['install', '--no-frozen-lockfile'], { cwd: repoRoot, stdio: 'inherit' });
            actionsExecuted.push('pnpm install --no-frozen-lockfile');
            execFileSync('pnpm', ['install', '--frozen-lockfile'], { cwd: repoRoot, stdio: 'inherit' });
            actionsExecuted.push('pnpm install --frozen-lockfile');
        } else {
            execFileSync('npm', ['ci'], { cwd: repoRoot, stdio: 'inherit' });
            actionsExecuted.push('npm ci (bootstrap)');
            execFileSync('npm', ['run', 'version'], { cwd: repoRoot, stdio: 'inherit' });
            actionsExecuted.push('npm run version');
            execFileSync('npm', ['install'], { cwd: repoRoot, stdio: 'inherit' });
            actionsExecuted.push('npm install');
        }

        // Stage ONLY explicit workspace release-bump artifacts (root/workspace package.json & CHANGELOG.md,
        // root lockfile, and .changeset/ entries) — never `git add -A`, unrestricted `git add -u`,
        // test-fixture manifests, or unrelated docs/CHANGELOG.md files.
        // Do NOT include [skip ci] so pull_request checks run on the prep PR.
        const allowedExactPaths = collectAllowedReleaseStagingPaths(repoRoot);
        const statusRaw = execFileSync('git', ['status', '--porcelain', '-z'], { cwd: repoRoot, encoding: 'utf8' });
        const candidatePaths = [];
        for (const entry of statusRaw.split('\0')) {
            if (!entry || entry.length < 4) continue;
            const relPath = entry.slice(3);
            if (allowedExactPaths.has(relPath) || /^\.changeset\/[^/]+\.md$/.test(relPath)) {
                candidatePaths.push(relPath);
            }
        }
        if (candidatePaths.length > 0) {
            execFileSync('git', ['add', '--', ...candidatePaths], { cwd: repoRoot, stdio: 'inherit' });
            const staged = execFileSync('git', ['diff', '--cached', '--name-only'], { cwd: repoRoot, encoding: 'utf8' }).trim();
            if (staged.length > 0) {
                execFileSync('git', ['commit', '-m', `chore(release): version bump and lockfile for v${target.targetVersion}`], {
                    cwd: repoRoot,
                    stdio: 'inherit',
                });
                actionsExecuted.push(`git commit (v${target.targetVersion} bump + lockfile)`);
            }
        }
        releaseSha = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: repoRoot, encoding: 'utf8' }).trim();
    } else if (pm === 'pnpm') {
        actionsExecuted.push(
            '[dry-run] pnpm run version (projected)',
            '[dry-run] pnpm install --no-frozen-lockfile && pnpm install --frozen-lockfile (projected)'
        );
    } else {
        actionsExecuted.push(
            '[dry-run] npm run version (projected)',
            '[dry-run] npm install (refresh package-lock.json, projected)'
        );
    }

    const checkpoint = buildPrePublishCheckpoint({
        repoRoot: dryRunInspectRoot,
        runId,
        mode,
        line,
        releaseSha,
        packageManager: pm,
        lockfile,
        targetVersion: target.targetVersion,
        distTag: target.distTag,
        policy,
        verifyExactVersion: !dryRun,
    });

    const signedCheckpoint = receiptStore ? receiptStore.saveCheckpoint(checkpoint) : checkpoint;

    // In live mode, also write the checkpoint to repo root, commit without [skip ci],
    // push to the prep branch, and open any deferred LTS Draft PR.
    // Never mutate or re-hash signedCheckpoint after committing it — keep the repo-root copy,
    // receipt-store copy, and step-receipt hash identical, storing prepCheckpointCommitSha
    // only on the step receipt.
    let prepCheckpointCommitSha = null;
    if (!dryRun) {
        const repoCheckpointPath = join(repoRoot, 'pre-publish-checkpoint.json');
        writeJsonAtomic(repoCheckpointPath, signedCheckpoint);
        execFileSync('git', ['add', 'pre-publish-checkpoint.json'], { cwd: repoRoot, stdio: 'inherit' });
        execFileSync('git', ['commit', '-m', `chore(release): freeze pre-publish-checkpoint.json for v${target.targetVersion}`], {
            cwd: repoRoot,
            stdio: 'inherit',
        });
        prepCheckpointCommitSha = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: repoRoot, encoding: 'utf8' }).trim();
        actionsExecuted.push('committed pre-publish-checkpoint.json');
        if (typeof onCheckpointCommitted === 'function') {
            onCheckpointCommitted({
                releaseSha: signedCheckpoint.releaseSha,
                prepCheckpointCommitSha,
                checkpointHash: signedCheckpoint.checkpointHash,
            });
        }

        if (!target.embargoPrivateAdvisoryMode) {
            execFileSync('git', ['push', '-u', 'origin', target.prepBranch], { cwd: repoRoot, stdio: 'inherit' });
            actionsExecuted.push(`git push -u origin ${target.prepBranch}`);

            if (cutReceipt?.prDeferredUntilBump || !draftPrUrl) {
                const prTitle = `chore(release): ${target.tagName} (${target.line} -> ${target.baseBranch})`;
                const prBody = buildDraftPrBody({ target, pinnedSha, runId, preflightPassed });
                draftPrUrl = ensureDraftReleasePr({
                    repoRoot,
                    baseBranch: target.baseBranch,
                    prepBranch: target.prepBranch,
                    prTitle,
                    prBody,
                });
                actionsExecuted.push(`ensured Draft PR ${draftPrUrl}`);
            }
        }
    }

    return {
        status: 'passed',
        ok: true,
        dryRun,
        approvedPrepSha: approvedPrepSha || pinnedSha,
        releaseSha: signedCheckpoint.releaseSha,
        prepCheckpointCommitSha,
        draftPrUrl,
        targetVersion: target.targetVersion,
        distTag: target.distTag,
        packageCount: signedCheckpoint.packageCount,
        inventorySha256: signedCheckpoint.inventorySha256,
        checkpointHash: signedCheckpoint.checkpointHash,
        checkpointPath: receiptStore ? receiptStore.checkpointPath : null,
        actionsExecuted,
        summary:
            `${dryRun ? '[dry-run] ' : ''}Built immutable pre-publish checkpoint for v${target.targetVersion} ` +
            `(${signedCheckpoint.packageCount} publishable packages, sha=${signedCheckpoint.releaseSha.slice(0, 10)}, inventory=${signedCheckpoint.inventorySha256.slice(0, 12)})`,
    };
    } finally {
        if (tempDryRunWorktree) {
            try {
                execFileSync('git', ['worktree', 'remove', '--force', tempDryRunWorktree], { cwd: repoRoot, stdio: 'ignore' });
            } catch {
                // Best-effort cleanup
            }
            rmSync(tempDryRunWorktree, { recursive: true, force: true });
        }
    }
}
