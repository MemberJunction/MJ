/**
 * Step 4 (Step 5 in sequence): Automated Isolated Worktree Back-Merge Rehearsal.
 *
 * Fixes H6 & H7:
 *   - Skips cleanly on `lts/*` lines (`applicable: false`), because LTS lines never back-merge
 *     into `next`.
 *   - Defaults target to `origin/next` (falling back to `next` if no `origin` remote).
 *   - Never silently passes a no-op merge (`sourceSha` already an ancestor of `targetSha`!):
 *       * In live mode: FAILS CLOSED if `sourceSha` has no unmerged commits beyond `targetSha`.
 *       * In `--dry-run` mode without a distinct prep commit: synthesizes a temporary version-bump
 *         commit inside the disposable worktree so `git merge --no-commit --no-ff` genuinely
 *         exercises the merge + conflict resolver path, and records `rehearsalMode: 'simulated-bump'`.
 *
 * Pure Node.js stdlib.
 */

import { execFileSync } from 'node:child_process';
import { closeSync, ftruncateSync, mkdtempSync, openSync, readFileSync, rmSync, writeFileSync, writeSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
    LOCKFILE,
    analyzeManifestConflict,
    analyzeMetadataJsonConflict,
    classifyMergeConflicts,
} from '../../../ci/back-merge.mjs';

function git(cwd, args, allowFailure = false) {
    try {
        const stdout = execFileSync('git', args, {
            cwd,
            encoding: 'utf8',
            stdio: ['ignore', 'pipe', 'pipe'],
            maxBuffer: 32 * 1024 * 1024,
            env: {
                ...process.env,
                GIT_AUTHOR_NAME: 'Release Rehearsal',
                GIT_AUTHOR_EMAIL: 'release-rehearsal@memberjunction.org',
                GIT_COMMITTER_NAME: 'Release Rehearsal',
                GIT_COMMITTER_EMAIL: 'release-rehearsal@memberjunction.org',
            },
        });
        return { ok: true, stdout, stderr: '' };
    } catch (err) {
        if (allowFailure) {
            return {
                ok: false,
                stdout: err.stdout?.toString?.('utf8') ?? '',
                stderr: err.stderr?.toString?.('utf8') ?? err.message,
                status: err.status ?? 1,
            };
        }
        throw err;
    }
}

function readIndexStage(cwd, stage, filePath) {
    const res = git(cwd, ['show', `:${stage}:${filePath}`], true);
    return res.ok ? res.stdout : null;
}

function resolveDefaultNextTarget(repoRoot) {
    for (const candidate of ['origin/next', 'next', 'HEAD']) {
        if (git(repoRoot, ['rev-parse', '--verify', '--quiet', `${candidate}^{commit}`], true).ok) {
            return candidate;
        }
    }
    return 'HEAD';
}

export async function runRehearseBackMerge({
    repoRoot,
    sourceRef,
    targetRef = null,
    line = 'next',
    dryRun = false,
    targetVersion = null,
}) {
    // LTS lines never back-merge into `next`
    if (typeof line === 'string' && line.startsWith('lts/')) {
        return {
            status: 'passed',
            ok: true,
            applicable: false,
            line,
            sourceRef,
            totalConflicts: 0,
            lockfileConflicted: false,
            autoResolvedManifests: [],
            autoResolvedMetadata: [],
            unresolvableConflicts: [],
            summary: `Back-merge rehearsal not applicable for LTS line "${line}" (LTS branches do not back-merge into next)`,
        };
    }

    const effectiveTargetRef = targetRef ?? resolveDefaultNextTarget(repoRoot);
    const tempParent = mkdtempSync(join(tmpdir(), 'mj-backmerge-rehearsal-'));
    const worktreeDir = join(tempParent, 'wt');
    const simWorktreeDir = join(tempParent, 'sim-prep');

    let targetSha;
    let sourceSha;
    let rehearsalMode = 'real-branch';

    try {
        targetSha = git(repoRoot, ['rev-parse', '--verify', `${effectiveTargetRef}^{commit}`]).stdout.trim();
        sourceSha = git(repoRoot, ['rev-parse', '--verify', `${sourceRef}^{commit}`]).stdout.trim();

        // Detect degenerate no-op merge (`sourceSha` already an ancestor of `targetSha`)
        const alreadyAncestor = git(repoRoot, ['merge-base', '--is-ancestor', sourceSha, targetSha], true).ok;
        if (alreadyAncestor) {
            if (!dryRun) {
                return {
                    status: 'failed',
                    ok: false,
                    applicable: true,
                    rehearsalMode: 'rejected-noop',
                    sourceRef,
                    sourceSha,
                    targetRef: effectiveTargetRef,
                    targetSha,
                    totalConflicts: 0,
                    lockfileConflicted: false,
                    autoResolvedManifests: [],
                    autoResolvedMetadata: [],
                    unresolvableConflicts: [
                        {
                            path: '<rehearsal>',
                            reason: `source ${sourceSha.slice(0, 10)} is already contained in ${effectiveTargetRef} (${targetSha.slice(0, 10)}) — nothing to rehearse`,
                        },
                    ],
                    summary:
                        `Back-merge rehearsal refused no-op merge: ${sourceRef} (${sourceSha.slice(0, 10)}) is already an ancestor of ${effectiveTargetRef} (${targetSha.slice(0, 10)})`,
                };
            }

            // In --dry-run, synthesize a temporary simulated version-bump commit in a disposable worktree
            // so git genuinely executes a 3-way merge rather than returning "Already up to date"!
            rehearsalMode = 'simulated-bump';
            git(repoRoot, ['worktree', 'add', '--detach', simWorktreeDir, sourceSha]);
            const serverPkgPath = join(simWorktreeDir, 'packages', 'MJServer', 'package.json');
            let fd = null;
            try {
                fd = openSync(serverPkgPath, 'r+');
                const pkg = JSON.parse(readFileSync(fd, 'utf8'));
                pkg.version = targetVersion ?? `${pkg.version}-rehearsal`;
                const updated = `${JSON.stringify(pkg, null, 2)}\n`;
                ftruncateSync(fd, 0);
                writeSync(fd, updated, 0, 'utf8');
                closeSync(fd);
                fd = null;
                git(simWorktreeDir, ['add', 'packages/MJServer/package.json']);
            } catch (err) {
                if (fd !== null) {
                    try { closeSync(fd); } catch { /* ignore */ }
                }
                if (err?.code !== 'ENOENT') {
                    throw err;
                }
                writeFileSync(join(simWorktreeDir, '.rehearsal-bump-marker'), `${targetVersion ?? 'dry-run'}\n`, { encoding: 'utf8', mode: 0o600 });
                git(simWorktreeDir, ['add', '.rehearsal-bump-marker']);
            }
            git(simWorktreeDir, ['commit', '-m', `chore(rehearsal): simulated bump to ${targetVersion ?? 'next'}`]);
            sourceSha = git(simWorktreeDir, ['rev-parse', 'HEAD']).stdout.trim();
        }

        // Create isolated detached worktree at targetSha
        git(repoRoot, ['worktree', 'add', '--detach', worktreeDir, targetSha]);

        const mergeRes = git(worktreeDir, ['merge', '--no-commit', '--no-ff', sourceSha], true);

        if (mergeRes.ok) {
            git(worktreeDir, ['merge', '--abort'], true);
            return {
                status: 'passed',
                ok: true,
                applicable: true,
                rehearsalMode,
                sourceRef,
                sourceSha,
                targetRef: effectiveTargetRef,
                targetSha,
                totalConflicts: 0,
                lockfileConflicted: false,
                autoResolvedManifests: [],
                autoResolvedMetadata: [],
                unresolvableConflicts: [],
                summary: `Back-merge rehearsal [${rehearsalMode}] (${sourceSha.slice(0, 10)} -> ${effectiveTargetRef}@${targetSha.slice(0, 10)}) succeeded cleanly with 0 conflicts`,
            };
        }

        const unmergedOut = git(worktreeDir, ['diff', '--name-only', '--diff-filter=U'], true).stdout.trim();
        const conflicted = unmergedOut ? unmergedOut.split('\n').map((s) => s.trim()).filter(Boolean) : [];

        if (conflicted.length === 0) {
            git(worktreeDir, ['merge', '--abort'], true);
            return {
                status: 'failed',
                ok: false,
                applicable: true,
                rehearsalMode,
                sourceRef,
                sourceSha,
                targetRef: effectiveTargetRef,
                targetSha,
                totalConflicts: 0,
                lockfileConflicted: false,
                autoResolvedManifests: [],
                autoResolvedMetadata: [],
                unresolvableConflicts: [{ path: '<merge>', reason: mergeRes.stderr.trim() || 'merge failed without conflicted paths' }],
                summary: `Back-merge rehearsal failed unexpectedly: ${mergeRes.stderr.trim()}`,
            };
        }

        const { unresolvable, manifests, metadataFiles, lockfileConflicted } = classifyMergeConflicts(conflicted);
        const autoResolvedManifests = [];
        const autoResolvedMetadata = [];
        const unresolvableDetails = unresolvable.map((p) => ({
            path: p,
            reason: 'not a lockfile, version-only package.json, or metadata JSON record file',
        }));

        const readDiskFile = (fullPath) => {
            try {
                return readFileSync(fullPath, 'utf8');
            } catch {
                return null;
            }
        };

        for (const filePath of manifests) {
            const base = readIndexStage(worktreeDir, 1, filePath);
            const ours = readIndexStage(worktreeDir, 2, filePath);
            const theirs = readIndexStage(worktreeDir, 3, filePath);
            if (base === null || ours === null || theirs === null) {
                unresolvableDetails.push({ path: filePath, reason: 'a merge side is missing (added or deleted)' });
                continue;
            }
            const verdict = analyzeManifestConflict({ base, ours, theirs });
            if (verdict.resolvable) {
                writeFileSync(join(worktreeDir, filePath), verdict.content, { encoding: 'utf8', mode: 0o600 });
                autoResolvedManifests.push({ path: filePath, releaseVersion: verdict.releaseVersion });
            } else {
                unresolvableDetails.push({ path: filePath, reason: verdict.reason });
            }
        }

        for (const filePath of metadataFiles) {
            const base = readIndexStage(worktreeDir, 1, filePath);
            const ours = readIndexStage(worktreeDir, 2, filePath);
            const theirs = readIndexStage(worktreeDir, 3, filePath);
            if (base === null || ours === null || theirs === null) {
                unresolvableDetails.push({ path: filePath, reason: 'a merge side is missing (added or deleted)' });
                continue;
            }
            const verdict = analyzeMetadataJsonConflict({
                base,
                ours,
                theirs,
                filePath: join(worktreeDir, filePath),
                readDiskFile,
            });
            if (verdict.resolvable) {
                writeFileSync(join(worktreeDir, filePath), verdict.content, { encoding: 'utf8', mode: 0o600 });
                autoResolvedMetadata.push({ path: filePath, recordsMerged: verdict.recordsMerged });
            } else {
                unresolvableDetails.push({ path: filePath, reason: verdict.reason });
            }
        }

        if (lockfileConflicted) {
            git(worktreeDir, ['checkout', '--ours', '--', LOCKFILE], true);
        }

        git(worktreeDir, ['merge', '--abort'], true);

        const ok = unresolvableDetails.length === 0;
        return {
            status: ok ? 'passed' : 'failed',
            ok,
            applicable: true,
            rehearsalMode,
            sourceRef,
            sourceSha,
            targetRef: effectiveTargetRef,
            targetSha,
            totalConflicts: conflicted.length,
            lockfileConflicted,
            autoResolvedManifests,
            autoResolvedMetadata,
            unresolvableConflicts: unresolvableDetails,
            summary: ok
                ? `Back-merge rehearsal [${rehearsalMode}] resolved all ${conflicted.length} conflict(s) cleanly ` +
                  `(manifests=${autoResolvedManifests.length}, metadata=${autoResolvedMetadata.length}, lockfile=${lockfileConflicted}) -> 0 unresolvable`
                : `Back-merge rehearsal found ${unresolvableDetails.length} unresolvable conflict(s): ` +
                  unresolvableDetails.map((u) => `${u.path} (${u.reason})`).join('; '),
        };
    } finally {
        git(repoRoot, ['worktree', 'remove', '--force', worktreeDir], true);
        git(repoRoot, ['worktree', 'remove', '--force', simWorktreeDir], true);
        git(repoRoot, ['worktree', 'prune'], true);
        try {
            rmSync(tempParent, { recursive: true, force: true });
        } catch {
            /* ignore cleanup race */
        }
    }
}
