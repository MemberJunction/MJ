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
import { existsSync, readFileSync } from 'node:fs';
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

function sha256Hex(content) {
    return crypto.createHash('sha256').update(content).digest('hex');
}

/**
 * R3-H1: Mirror `publish.yml`'s `steps.pm` lockfile detection so npm-era lines (e.g. `lts/5`)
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

    // A-M5: Reject any manifest parse error instead of silently omitting packages from checkpoint!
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

    // R2-H7: Deliberately omit `mode` from the committed checkpoint so Wave #1 never leaks
    // `lts-cyber-fast-track` onto a public branch before npm `latest` is live.
    const checkpoint = {
        schemaVersion: 1,
        runId,
        line,
        releaseSha,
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
}) {
    const policy = visibilityPolicyPath ? loadVisibilityPolicy(visibilityPolicyPath) : { ...DEFAULT_VISIBILITY_POLICY };
    const { pm, lockfile } = detectPackageManager(repoRoot, { dryRun });
    let releaseSha = pinnedSha;
    const actionsExecuted = [];
    let draftPrUrl = cutReceipt?.draftPr?.url ?? null;

    // A-H1: If this is a post-embargo resume after private publication of targetVersion,
    // NEVER re-bump or invoke `changeset version`! Preserve the original release identity
    // and build/load a read-only reconciliation checkpoint so execution proceeds directly to publish-reconcile.
    if (cutReceipt?.postPublishDirectReconcile) {
        const existingRepoCkptPath = join(repoRoot, 'pre-publish-checkpoint.json');
        let postPubCkpt;
        let importedPrivateCheckpoint = false;
        if (existsSync(existingRepoCkptPath)) {
            let parsed;
            try {
                parsed = JSON.parse(readFileSync(existingRepoCkptPath, 'utf8'));
            } catch (err) {
                throw new Error(`cannot import private pre-publish-checkpoint.json — malformed JSON: ${err.message}`);
            }
            // A-H4: ALWAYS verify hash, line, AND targetVersion on any existing repo checkpoint —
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
                repoRoot,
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
        // Preserve verified hash verbatim when saving!
        const saved = receiptStore ? receiptStore.saveCheckpoint(postPubCkpt) : postPubCkpt;
        return {
            status: 'passed',
            ok: true,
            dryRun,
            postPublishDirectReconcile: true,
            importedPrivateCheckpoint,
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
        // R2-H4: Require clean tree and verify we are on the exact prep branch (or containing pinnedSha under embargo)
        const preStatus = execFileSync('git', ['status', '--porcelain'], { cwd: repoRoot, encoding: 'utf8' }).trim();
        if (preStatus.length > 0) {
            throw new Error('working tree is dirty before prep-version-and-checkpoint — refusing to run version bump');
        }
        const currentBranch = execFileSync('git', ['rev-parse', '--abbrev-ref', 'HEAD'], {
            cwd: repoRoot,
            encoding: 'utf8',
        }).trim();
        if (target.embargoPrivateAdvisoryMode) {
            try {
                execFileSync('git', ['merge-base', '--is-ancestor', pinnedSha, 'HEAD'], {
                    cwd: repoRoot,
                    stdio: 'ignore',
                });
            } catch {
                throw new Error(`embargo prep requires HEAD to contain pinnedSha ${pinnedSha.slice(0, 12)}`);
            }
        } else {
            if (currentBranch !== target.prepBranch) {
                throw new Error(
                    `prep-version-and-checkpoint must run on prep branch "${target.prepBranch}", but HEAD is on "${currentBranch}". Checkout "${target.prepBranch}" before resuming.`
                );
            }
            // A-M4: Verify prep branch descends from the approved pinnedSha!
            try {
                execFileSync('git', ['merge-base', '--is-ancestor', pinnedSha, 'HEAD'], {
                    cwd: repoRoot,
                    stdio: 'ignore',
                });
            } catch {
                throw new Error(
                    `prep branch "${target.prepBranch}" does not contain approved pinnedSha ${pinnedSha.slice(0, 12)} — refusing to bump unrelated commit`
                );
            }
        }

        // A-H2: On a clean runner, bootstrap local workspace dependencies (including @changesets/cli)
        // from the existing lockfile BEFORE invoking `run version`!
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

        // Commit the version bump + lockfile refresh on the prep branch BEFORE computing releaseSha (H4)
        // R2-H5: Do NOT include [skip ci] so GitHub runs pull_request checks on the prep PR!
        const dirty = execFileSync('git', ['status', '--porcelain'], { cwd: repoRoot, encoding: 'utf8' }).trim();
        if (dirty.length > 0) {
            execFileSync('git', ['add', '-A'], { cwd: repoRoot, stdio: 'inherit' });
            execFileSync('git', ['commit', '-m', `chore(release): version bump and lockfile for v${target.targetVersion}`], {
                cwd: repoRoot,
                stdio: 'inherit',
            });
            actionsExecuted.push(`git commit (v${target.targetVersion} bump + lockfile)`);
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
        repoRoot,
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

    // In live mode, also write the checkpoint to repo root, commit WITHOUT [skip ci] (R2-H5),
    // push to the prep branch (R2-H4), and open any deferred LTS Draft PR (R2-H11).
    // A-M3: NEVER mutate/re-hash signedCheckpoint after committing it — keep the repo-root copy,
    // receipt-store copy, and step-receipt hash 100% identical, storing prepCheckpointCommitSha
    // ONLY on the step receipt!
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
}
