#!/usr/bin/env node
/**
 * MemberJunction Deterministic Release Train Orchestrator.
 *
 * Pure Node.js ESM (zero external dependencies, zero LLM calls in the deterministic path).
 * Drives the 8-step deterministic release state machine with SHA-256 hash-bound JSON receipts:
 *   1. preflight                   — Tree/branch hygiene, App token check, parallel npm validation
 *                                    (runs real registry GETs even in --dry-run unless --offline!),
 *                                    4-tier Visibility Policy, #8482 mixed-changeset guard, AI models.
 *   2. cyber-fast-track-order      — Enforces strict LTS-First order BEFORE any branch/PR is cut.
 *   3. cut-and-draft-pr            — Cuts prep branch (`--no-track`) & opens Draft PR (or enforces
 *                                    private advisory embargo on production `latest` cyber Wave #1).
 *   4. prep-version-and-checkpoint — Commits prep-branch bump + lockfile and freezes immutable
 *                                    `pre-publish-checkpoint.json` bound to final prep SHA.
 *   5. rehearse-back-merge         — Isolated worktree back-merge rehearsal against `origin/next`
 *                                    (skipped cleanly on LTS lines; fails closed on live no-op).
 *   6. publish-reconcile           — 5D reconciliation with 2-read npm quorum + partial-publish
 *                                    `--resume` roll-forward without re-versioning.
 *   7. estate-matrix-plan          — ONE parallel registry-consumer certification matrix plan.
 *   8. release-notes-and-comms     — `.changeset/pre.json` delta notes + Chat/Dev summaries.
 */

import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { ALL_STEPS, formatUsage, parseReleaseTrainArgs } from './lib/args.mjs';
import { RUN_STATES, ReceiptStore, generateRunId } from './lib/receipts.mjs';
import { runPreflight } from './lib/preflight.mjs';
import { computeReleaseTarget, runCutAndDraftPr } from './lib/cut-and-draft-pr.mjs';
import { runPrepVersionAndCheckpoint } from './lib/prep-version-checkpoint.mjs';
import { runRehearseBackMerge } from './lib/rehearse-back-merge.mjs';
import { isTreeEquivalentDescendant, runPublishReconcile } from './lib/publish-reconcile.mjs';
import { buildEstateMatrixPlan } from './lib/estate-matrix-plan.mjs';
import { buildCyberFastTrackPlan } from './lib/cyber-fast-track.mjs';
import { runReleaseNotesAndComms } from './lib/release-notes.mjs';

function tryRevParse(repoRoot, ref) {
    try {
        return execFileSync('git', ['rev-parse', '--verify', '--quiet', `${ref}^{commit}`], {
            cwd: repoRoot,
            encoding: 'utf8',
            stdio: ['ignore', 'pipe', 'pipe'],
        }).trim();
    } catch {
        return null;
    }
}

/**
 * Resolve default pinned SHA from the requested release line (`origin/<line>`, or
 * `origin/main` when running cyber fast-track on Edge `next`) before falling back to `HEAD`.
 */
function resolveDefaultPinnedSha(repoRoot, { pinnedSha, mode, line }) {
    if (pinnedSha) {
        const resolved = tryRevParse(repoRoot, pinnedSha);
        if (!resolved) throw new Error(`--pinned-sha "${pinnedSha}" does not resolve to a commit in ${repoRoot}`);
        return resolved;
    }
    const preferredRefs =
        mode === 'lts-cyber-fast-track' && line === 'next'
            ? ['origin/main', 'main', 'HEAD']
            : [`origin/${line}`, line, 'HEAD'];
    for (const ref of preferredRefs) {
        const resolved = tryRevParse(repoRoot, ref);
        if (resolved) return resolved;
    }
    throw new Error(`could not resolve any commit for line "${line}" in ${repoRoot}`);
}

export async function executeReleaseTrain(args, hooks = {}) {
    const repoRoot = resolve(args.repoRoot);
    const receiptRoot = resolve(repoRoot, args.receiptDir);
    const runId = args.resume ?? generateRunId(args.mode, args.line);
    const store = new ReceiptStore(receiptRoot, runId);
    const log = hooks.logger ?? ((msg) => { if (!args.json) console.log(msg); });

    const requestedExplicitSha = args.pinnedSha ? resolveDefaultPinnedSha(repoRoot, args) : null;
    const initialPinnedSha = args.resume
        ? requestedExplicitSha
        : resolveDefaultPinnedSha(repoRoot, args);

    if (args.resume && !existsSync(store.statePath)) {
        throw new Error(`cannot resume run "${runId}": receipt not found at ${store.statePath}`);
    }
    try {
        store.acquireRunLock();
    } catch (err) {
        if (err?.code === 'CONCURRENT_RUN_LOCKED') {
            const lockedReport = {
                ok: false,
                runId,
                mode: args.mode,
                line: args.line,
                dryRun: args.dryRun,
                resumed: Boolean(args.resume),
                state: RUN_STATES.FAILED,
                haltedForReconcile: false,
                failedStep: 'run-lock',
                error: err.message,
                targetVersion: null,
                receiptDir: store.runDir,
                statePath: store.statePath,
                checkpointPath: null,
                steps: {},
            };
            if (args.json) {
                console.log(JSON.stringify(lockedReport, null, 2));
            } else {
                log(`❌ [run-lock] ${err.message}`);
            }
            return lockedReport;
        }
        throw err;
    }
    try {
    const runState = store.initOrLoad({
        mode: args.mode,
        line: args.line,
        pinnedSha: initialPinnedSha,
        dryRun: args.dryRun,
        resume: Boolean(args.resume),
    });

    const pinnedSha = requestedExplicitSha ?? runState.pinnedSha;
    const stepsToRun = args.onlyStep
        ? [args.onlyStep]
        : args.prepPhase === 'cut-only'
          ? ['preflight', 'cyber-fast-track-order', 'cut-and-draft-pr']
          : args.prepPhase === 'freeze-checkpoint'
            ? ['preflight', 'prep-version-and-checkpoint', 'rehearse-back-merge']
            : ALL_STEPS;
    let approvedPrepSha = null;
    if (args.approvedPrepSha) {
        approvedPrepSha = tryRevParse(repoRoot, args.approvedPrepSha);
        if (!approvedPrepSha) {
            throw new Error(`--approved-prep-sha "${args.approvedPrepSha}" could not be resolved in ${repoRoot} — fetch the prep branch first`);
        }
        try {
            execFileSync('git', ['merge-base', '--is-ancestor', pinnedSha, approvedPrepSha], { cwd: repoRoot, stdio: 'ignore' });
        } catch {
            throw new Error(
                `--approved-prep-sha ${approvedPrepSha.slice(0, 12)} does not descend from pinnedSha ${pinnedSha.slice(0, 12)}`
            );
        }
        const priorPrepAtStart = runState.steps?.['prep-version-and-checkpoint']
            ? store.loadStepReceipt('prep-version-and-checkpoint', runState)
            : null;
        const priorApprovedSha =
            runState.recordedPrepSourceSha ??
            runState.approvedPrepSha ??
            priorPrepAtStart?.approvedPrepSha ??
            priorPrepAtStart?.releaseSha ??
            runState.pinnedSha ??
            null;
        if (priorApprovedSha && priorApprovedSha !== approvedPrepSha) {
            // A newly approved prep commit invalidates any prior recorded checkpoint/source binding
            // AND dependent step receipts (in both live and dry-run runs) so an older checkpoint can
            // never authorize versioning, rehearsal readiness, estate matrix plans, or publish recovery dispatch.
            runState.recordedPrepSourceSha = null;
            runState.recordedPrepReleaseSha = null;
            runState.recordedPrepCheckpointCommitSha = null;
            runState.recordedPrepCheckpointHash = null;
            runState.checkpointHash = null;
            if (args.dryRun) {
                runState.target = null;
            }
            if (runState.steps) {
                const depsToInvalidate = [
                    ...(args.dryRun ? ['cut-and-draft-pr'] : []),
                    'preflight',
                    'prep-version-and-checkpoint',
                    'rehearse-back-merge',
                    'publish-reconcile',
                    'estate-matrix-plan',
                    'release-notes-and-comms',
                ];
                for (const depStep of depsToInvalidate) {
                    delete runState.steps[depStep];
                }
            }
            runState.state = RUN_STATES.PREPARING;
        }
        runState.approvedPrepSha = approvedPrepSha;
        store.saveState(runState);
    }

    const getEffectiveApprovedSha = () => approvedPrepSha ?? runState.approvedPrepSha ?? pinnedSha;
    const hasApprovalOverride = () => Boolean(args.approvedPrepSha || runState.approvedPrepSha);
    const hasMatchingRecordedCheckpoint = () => {
        const curApproved = getEffectiveApprovedSha();
        return Boolean(
            runState.recordedPrepCheckpointCommitSha &&
            runState.recordedPrepCheckpointHash &&
            runState.recordedPrepSourceSha === curApproved
        );
    };

    // In --dry-run, when the approved commit differs from HEAD, inspect a detached worktree at the
    // approved commit so release-target calculation and cut planning see the exact approved tree!
    async function withDryRunApprovedRoot(fn) {
        const desiredSha = getEffectiveApprovedSha();
        if (!args.dryRun || !desiredSha) {
            return await fn(repoRoot);
        }
        const headSha = tryRevParse(repoRoot, 'HEAD');
        if (!headSha || headSha === desiredSha) {
            return await fn(repoRoot);
        }
        let wtDir = null;
        try {
            wtDir = mkdtempSync(join(tmpdir(), 'mj-target-wt-'));
            execFileSync('git', ['worktree', 'add', '--detach', wtDir, desiredSha], {
                cwd: repoRoot,
                stdio: ['ignore', 'pipe', 'pipe'],
            });
            return await fn(wtDir);
        } finally {
            if (wtDir) {
                try {
                    execFileSync('git', ['worktree', 'remove', '--force', wtDir], { cwd: repoRoot, stdio: 'ignore' });
                } catch {
                    // Best-effort cleanup
                }
                rmSync(wtDir, { recursive: true, force: true });
            }
        }
    }

    // Safely checkout or atomically fast-forward the verified prep branch without EVER using
    // `git checkout -B` or resetting divergent local history, and preferring any pushed
    // authoritative recorded checkpoint over a lagging local pre-bump source commit!
    function restoreVerifiedPrepBranch({ prepBranch, sourceShas, preferredShas = new Set(), contextLabel }) {
        const allowedShas = new Set([...sourceShas, ...preferredShas]);
        const curBranch = execFileSync('git', ['rev-parse', '--abbrev-ref', 'HEAD'], {
            cwd: repoRoot,
            encoding: 'utf8',
        }).trim();
        const curHead = execFileSync('git', ['rev-parse', 'HEAD'], {
            cwd: repoRoot,
            encoding: 'utf8',
        }).trim();
        const immediateAcceptShas = preferredShas.size > 0 ? preferredShas : allowedShas;
        if (curBranch === prepBranch && immediateAcceptShas.has(curHead)) {
            return curHead;
        }
        const localPrepShaBeforeFetch = tryRevParse(repoRoot, `refs/heads/${prepBranch}`);
        if (localPrepShaBeforeFetch && immediateAcceptShas.has(localPrepShaBeforeFetch)) {
            execFileSync('git', ['checkout', '-q', prepBranch], {
                cwd: repoRoot,
                stdio: ['ignore', 'pipe', 'inherit'],
            });
            return localPrepShaBeforeFetch;
        }
        let hasOrigin = false;
        try {
            execFileSync('git', ['remote', 'get-url', 'origin'], { cwd: repoRoot, stdio: 'ignore' });
            hasOrigin = true;
        } catch {
            hasOrigin = false;
        }
        if (!hasOrigin) {
            if (curBranch === prepBranch && allowedShas.has(curHead)) return curHead;
            if (localPrepShaBeforeFetch && allowedShas.has(localPrepShaBeforeFetch)) {
                execFileSync('git', ['checkout', '-q', prepBranch], {
                    cwd: repoRoot,
                    stdio: ['ignore', 'pipe', 'inherit'],
                });
                return localPrepShaBeforeFetch;
            }
            const approvedLabel = getEffectiveApprovedSha().slice(0, 12);
            const activeLabel = (localPrepShaBeforeFetch ?? curHead).slice(0, 12);
            throw new Error(
                `prep branch "${prepBranch}" (${activeLabel}) does not match approved SHA ${approvedLabel} and no origin remote is configured — refusing ${contextLabel}`
            );
        }
        execFileSync('git', ['fetch', 'origin', prepBranch], {
            cwd: repoRoot,
            stdio: ['ignore', 'pipe', 'inherit'],
        });
        const remoteSha = execFileSync('git', ['rev-parse', `origin/${prepBranch}`], {
            cwd: repoRoot,
            encoding: 'utf8',
        }).trim();
        if (!allowedShas.has(remoteSha)) {
            const approvedLabel = getEffectiveApprovedSha().slice(0, 12);
            throw new Error(
                `remote prep branch "origin/${prepBranch}" (${remoteSha.slice(0, 12)}) does not match approved SHA ${approvedLabel} or recorded run output — refusing ${contextLabel}`
            );
        }
        if (!localPrepShaBeforeFetch) {
            // Non-destructive branch creation: fails atomically if branch was created concurrently during fetch!
            execFileSync('git', ['checkout', '-q', '-b', prepBranch, `origin/${prepBranch}`], {
                cwd: repoRoot,
                stdio: ['ignore', 'pipe', 'inherit'],
            });
            return remoteSha;
        }
        if (localPrepShaBeforeFetch !== remoteSha) {
            let canFastForward = false;
            try {
                execFileSync('git', ['merge-base', '--is-ancestor', localPrepShaBeforeFetch, remoteSha], {
                    cwd: repoRoot,
                    stdio: 'ignore',
                });
                canFastForward = true;
            } catch {
                canFastForward = false;
            }
            if (!canFastForward) {
                throw new Error(
                    `local prep branch "${prepBranch}" (${localPrepShaBeforeFetch.slice(0, 12)}) diverges from approved remote origin/${prepBranch} (${remoteSha.slice(0, 12)}) — refusing to reset unpushed local branch history`
                );
            }
            // Re-verify active branch & worktree ownership AFTER fetch so a concurrent checkout
            // during fetch can NEVER cause a fast-forward merge on the wrong branch or another worktree!
            const activeBranchAfterFetch = execFileSync('git', ['rev-parse', '--abbrev-ref', 'HEAD'], {
                cwd: repoRoot,
                encoding: 'utf8',
            }).trim();
            if (activeBranchAfterFetch !== curBranch) {
                throw new Error(
                    `concurrent branch checkout detected during fetch (was "${curBranch}", now "${activeBranchAfterFetch}") — aborting prep branch restoration`
                );
            }
            const repoReal = realpathSync(repoRoot);
            const wtListRaw = execFileSync('git', ['worktree', 'list', '--porcelain'], {
                cwd: repoRoot,
                encoding: 'utf8',
            });
            let currentWtPath = null;
            for (const wtLine of wtListRaw.split(/\r?\n/)) {
                if (wtLine.startsWith('worktree ')) {
                    currentWtPath = wtLine.slice('worktree '.length).trim();
                } else if (wtLine.trim() === `branch refs/heads/${prepBranch}` && currentWtPath) {
                    let wtReal = currentWtPath;
                    try { wtReal = realpathSync(currentWtPath); } catch { /* ignore */ }
                    if (wtReal !== repoReal) {
                        throw new Error(
                            `prep branch "${prepBranch}" is currently checked out in another worktree (${currentWtPath}) — refusing to mutate it`
                        );
                    }
                }
            }
            if (activeBranchAfterFetch === prepBranch) {
                const activeHeadAfterFetch = execFileSync('git', ['rev-parse', 'HEAD'], {
                    cwd: repoRoot,
                    encoding: 'utf8',
                }).trim();
                if (activeHeadAfterFetch !== localPrepShaBeforeFetch) {
                    throw new Error(
                        `local prep branch "${prepBranch}" changed concurrently during fetch (${localPrepShaBeforeFetch.slice(0, 12)} -> ${activeHeadAfterFetch.slice(0, 12)}) — aborting restoration`
                    );
                }
                // Detach HEAD before atomic CAS ref update on refs/heads/<prepBranch> ONLY so even a
                // concurrent checkout to another branch can NEVER fast-forward the wrong branch!
                execFileSync('git', ['checkout', '-q', '--detach', localPrepShaBeforeFetch], {
                    cwd: repoRoot,
                    stdio: ['ignore', 'pipe', 'inherit'],
                });
            }
            // Atomic compare-and-swap ref update strictly scoped to refs/heads/<prepBranch>:
            // fails atomically if an unpushed commit landed concurrently and NEVER mutates any other branch!
            execFileSync('git', ['update-ref', `refs/heads/${prepBranch}`, remoteSha, localPrepShaBeforeFetch], {
                cwd: repoRoot,
                stdio: ['ignore', 'pipe', 'inherit'],
            });
            execFileSync('git', ['checkout', '-q', prepBranch], {
                cwd: repoRoot,
                stdio: ['ignore', 'pipe', 'inherit'],
            });
        } else if (curBranch !== prepBranch) {
            execFileSync('git', ['checkout', '-q', prepBranch], {
                cwd: repoRoot,
                stdio: ['ignore', 'pipe', 'inherit'],
            });
        }
        return remoteSha;
    }

    log(`=== MemberJunction Release Train (${runState.runId}) ===`);
    log(`Mode: ${args.mode} | Line: ${args.line} | Pinned SHA: ${pinnedSha.slice(0, 12)} | Dry-Run: ${args.dryRun}${args.resume ? ' | RESUMING' : ''}`);

    let target = runState.target ?? null;
    // Do not blindly trust an unvalidated checkpoint file at startup — validate against runState + prepReceipt
    // and invalidate if a newly supplied or persisted approval supersedes the prior checkpoint source!
    const initialPrepReceipt = runState.steps?.['prep-version-and-checkpoint']
        ? store.loadStepReceipt('prep-version-and-checkpoint', runState)
        : null;
    const initialPrepMatchesRecorded =
        !initialPrepReceipt ||
        ((!runState.recordedPrepCheckpointHash || initialPrepReceipt.checkpointHash === runState.recordedPrepCheckpointHash) &&
            (!runState.recordedPrepReleaseSha || initialPrepReceipt.releaseSha === runState.recordedPrepReleaseSha));
    const isPrivatePrepConsistent = (prepRec) => {
        if (!prepRec) return true;
        if (!prepRec.postPublishDirectReconcile && !prepRec.importedPrivateCheckpoint) return true;
        const eff = getEffectiveApprovedSha();
        return Boolean(
            prepRec.releaseSha &&
            (!prepRec.approvedPrepSha || prepRec.approvedPrepSha === prepRec.releaseSha) &&
            prepRec.releaseSha === eff
        );
    };
    const initialPrepMatchesApproval =
        !hasApprovalOverride() ||
        !initialPrepReceipt ||
        (initialPrepReceipt.status === 'passed' &&
            (initialPrepReceipt.approvedPrepSha ?? initialPrepReceipt.releaseSha) === getEffectiveApprovedSha());
    let checkpoint =
        initialPrepReceipt &&
        initialPrepReceipt.status === 'passed' &&
        initialPrepMatchesApproval &&
        initialPrepMatchesRecorded &&
        isPrivatePrepConsistent(initialPrepReceipt)
            ? store.loadCheckpoint(runState, initialPrepReceipt)
            : null;
    let haltedForReconcile = false;
    let failedStep = null;
    let stateRestoredOnSkip = false;
    let concurrentAbort = false;

    // Helper that binds target + Wave #1 embargoObligation onto runState BEFORE persisting
    // `cyber-fast-track-order` so BOTH standalone and inline ordering update state atomically (zero window!).
    async function recordCyberOrderObligation(cyberResult) {
        if (!cyberResult?.ok || args.mode !== 'lts-cyber-fast-track') return;
        if (!target) {
            target = await withDryRunApprovedRoot((effectiveRoot) =>
                computeReleaseTarget({
                    repoRoot: effectiveRoot,
                    mode: args.mode,
                    line: args.line,
                    strictOriginNext: !args.dryRun,
                })
            );
            runState.target = target;
        }
        if (target.embargoPrivateAdvisoryMode || cyberResult.requestedWaveOrder === 1) {
            runState.embargoObligation = {
                required: true,
                targetVersion: target.targetVersion,
                tagName: target.tagName,
                line: target.line,
                cleared: Boolean(runState.embargoObligation?.cleared),
            };
        }
    }

    // Run real npm registry reads even in --dry-run unless `--offline` or a test hook explicitly opts out
    const skipRegistryNetwork =
        typeof hooks.skipRegistryNetwork === 'boolean' ? hooks.skipRegistryNetwork : Boolean(args.offline);

    for (const stepName of stepsToRun) {
        const priorSummary = runState.steps?.[stepName];
        // Pass runState so loadStepReceipt fails closed on missing indexed file or binding mismatch!
        const priorFull = priorSummary ? store.loadStepReceipt(stepName, runState) : null;

        // Force re-run when entering freeze-checkpoint preflight OR when an explicit/persisted
        // approvedPrepSha supersedes the commit validated by a prior preflight/prep/rehearsal receipt.
        const currentApprovedSha = getEffectiveApprovedSha();
        const approvalActive = hasApprovalOverride();
        let forceRerunStep = false;
        if (stepName === 'preflight') {
            if (args.prepPhase === 'freeze-checkpoint') {
                forceRerunStep = true;
            } else if (approvalActive && priorFull) {
                const preflightMatchesRecorded =
                    hasMatchingRecordedCheckpoint() &&
                    (priorFull.resolvedPinnedSha === runState.recordedPrepCheckpointCommitSha ||
                        priorFull.resolvedPinnedSha === runState.recordedPrepReleaseSha);
                if (priorFull.resolvedPinnedSha !== currentApprovedSha && !preflightMatchesRecorded) {
                    forceRerunStep = true;
                }
            }
        } else if (stepName === 'prep-version-and-checkpoint') {
            if (priorFull) {
                const priorSource = priorFull.approvedPrepSha ?? priorFull.releaseSha;
                const hashMismatch = Boolean(
                    runState.recordedPrepCheckpointHash && priorFull.checkpointHash !== runState.recordedPrepCheckpointHash
                );
                const shaMismatch = Boolean(
                    runState.recordedPrepReleaseSha && priorFull.releaseSha !== runState.recordedPrepReleaseSha
                );
                if (
                    (approvalActive && priorSource !== currentApprovedSha) ||
                    hashMismatch ||
                    shaMismatch ||
                    !isPrivatePrepConsistent(priorFull)
                ) {
                    forceRerunStep = true;
                    checkpoint = null;
                }
            }
        } else if (stepName === 'rehearse-back-merge') {
            if (approvalActive && priorFull) {
                const expectedRehearsalSource = hooks.rehearseSourceRef ?? (checkpoint?.releaseSha ?? currentApprovedSha);
                if (priorFull.sourceRef !== expectedRehearsalSource) {
                    forceRerunStep = true;
                }
            }
        } else if (stepName === 'estate-matrix-plan') {
            if (priorFull) {
                const effectiveMatrixTarget =
                    target ??
                    (await withDryRunApprovedRoot((effectiveRoot) =>
                        computeReleaseTarget({ repoRoot: effectiveRoot, mode: args.mode, line: args.line, strictOriginNext: !args.dryRun })
                    ));
                if (
                    priorFull.targetVersion !== effectiveMatrixTarget.targetVersion ||
                    priorFull.distTag !== effectiveMatrixTarget.distTag
                ) {
                    forceRerunStep = true;
                }
            }
        }
        if (args.resume && !forceRerunStep && priorFull && priorFull.status === 'passed') {
            log(`⏭️  [${stepName}] already passed in run ${runId} — skipping (${priorFull.summary})`);
            if (stepName === 'cut-and-draft-pr' && priorFull.target) target = priorFull.target;
            if (stepName === 'prep-version-and-checkpoint') {
                checkpoint = store.loadCheckpoint(runState, priorFull);
            }
            stateRestoredOnSkip = true;
            continue;
        }

        log(`▶  [${stepName}] starting...`);
        let result;

        try {
            switch (stepName) {
                case 'preflight': {
                    runState.state = RUN_STATES.PREPARING;
                    let effectivePreflightPin = getEffectiveApprovedSha();
                    // In live freeze-checkpoint phase (or when an explicit --approved-prep-sha is supplied),
                    // restore the verified prep branch BEFORE running preflight so Metadata_Sync and PG parity
                    // are validated against the exact approved prep commit.
                    // Route git stdout away from process stdout so `--json` output is never corrupted!
                    if (
                        !args.dryRun &&
                        (args.prepPhase === 'freeze-checkpoint' || hasApprovalOverride()) &&
                        target?.prepBranch &&
                        !target.embargoPrivateAdvisoryMode
                    ) {
                        const matchingRecorded = hasMatchingRecordedCheckpoint();
                        const preferredPreFreeze = new Set(
                            matchingRecorded
                                ? [runState.recordedPrepCheckpointCommitSha || runState.recordedPrepReleaseSha].filter(Boolean)
                                : []
                        );
                        const activeHead = restoreVerifiedPrepBranch({
                            prepBranch: target.prepBranch,
                            sourceShas: new Set([effectivePreflightPin].filter(Boolean)),
                            preferredShas: preferredPreFreeze,
                            contextLabel: 'freeze-checkpoint preflight',
                        });
                        // When recovering on a fresh runner AFTER the checkpoint commit was pushed for this exact
                        // approved commit (e.g., Draft PR creation failed), bind preflight to the recorded checkpoint commit SHA.
                        if (
                            matchingRecorded &&
                            (activeHead === runState.recordedPrepCheckpointCommitSha || activeHead === runState.recordedPrepReleaseSha)
                        ) {
                            effectivePreflightPin = activeHead;
                        }
                    }
                    result = await runPreflight({
                        repoRoot,
                        mode: args.mode,
                        line: args.line,
                        pinnedSha: effectivePreflightPin,
                        dryRun: args.dryRun,
                        visibilityPolicyPath: args.visibilityPolicy,
                        fetchFn: hooks.fetchFn ?? null,
                        skipRegistryNetwork,
                        allowPendingMetadataSync: Boolean(args.allowPendingMetadataSync),
                        prepPhase: args.prepPhase ?? 'full',
                        allowMajor: Boolean(args.allowMajor),
                    });
                    break;
                }

                case 'cyber-fast-track-order': {
                    const preflightReceipt = runState.steps?.preflight ? store.loadStepReceipt('preflight', runState) : null;
                    const missingCount = preflightReceipt?.checks?.npmPackages?.missing?.length ?? 0;
                    result = buildCyberFastTrackPlan({
                        repoRoot,
                        mode: args.mode,
                        requestedLine: args.line,
                        newPackagesCount: missingCount,
                        verifiedPriorWaves: Boolean(args.verifiedPriorWaves),
                        observedNpmLatest: hooks.observedNpmLatest ?? null,
                        strictOriginNext: !args.dryRun,
                    });
                    // Persist target & Wave #1 embargo obligation atomically alongside ordering receipt!
                    await recordCyberOrderObligation(result);
                    break;
                }

                case 'cut-and-draft-pr': {
                    // Live mutating steps REQUIRE an indexed passing preflight receipt bound to this run!
                    const preflightReceipt = runState.steps?.preflight ? store.loadStepReceipt('preflight', runState) : null;
                    if (!args.dryRun) {
                        if (!preflightReceipt || preflightReceipt.status !== 'passed') {
                            throw new Error('live cut-and-draft-pr requires a passing preflight receipt in the same run (run --step preflight first)');
                        }
                        if (preflightReceipt.resolvedPinnedSha && preflightReceipt.resolvedPinnedSha !== pinnedSha) {
                            throw new Error(
                                `preflight receipt pinned SHA (${preflightReceipt.resolvedPinnedSha.slice(0, 12)}) does not match current pinnedSha (${pinnedSha.slice(0, 12)})`
                            );
                        }
                    }
                    // Enforce LTS-First cyber ordering gate even via `--step cut-and-draft-pr`,
                    // UNLESS this run already persisted a verified Wave #1 embargo obligation (so a post-embargo
                    // resume after ownership flips to a newer certified line is NOT falsely rejected!).
                    if (args.mode === 'lts-cyber-fast-track' && !runState.embargoObligation?.required) {
                        const cyberReceipt = runState.steps?.['cyber-fast-track-order']
                            ? store.loadStepReceipt('cyber-fast-track-order', runState)
                            : null;
                        if (!cyberReceipt || cyberReceipt.status !== 'passed') {
                            const missingCount = preflightReceipt?.checks?.npmPackages?.missing?.length ?? 0;
                            const cyberCheck = buildCyberFastTrackPlan({
                                repoRoot,
                                mode: args.mode,
                                requestedLine: args.line,
                                newPackagesCount: missingCount,
                                verifiedPriorWaves: Boolean(args.verifiedPriorWaves),
                                observedNpmLatest: hooks.observedNpmLatest ?? null,
                                strictOriginNext: !args.dryRun,
                            });
                            if (!cyberCheck.ok) {
                                throw new Error(`LTS-First gate refused cut-and-draft-pr: ${cyberCheck.summary}`);
                            }
                            // Bind target & embargoObligation BEFORE saving inline ordering receipt (single atomic write!)
                            await recordCyberOrderObligation(cyberCheck);
                            store.saveStepReceipt(runState, 'cyber-fast-track-order', cyberCheck);
                        }
                    }
                    // Pass persisted target & embargoObligation so resume NEVER loses embargo
                    // protection when ledger ownership changes or re-bumps an already-published release!
                    result = await withDryRunApprovedRoot((effectiveRoot) =>
                        runCutAndDraftPr({
                            repoRoot: effectiveRoot,
                            mode: args.mode,
                            line: args.line,
                            pinnedSha: args.dryRun ? getEffectiveApprovedSha() : pinnedSha,
                            runId,
                            dryRun: args.dryRun,
                            preflightPassed: preflightReceipt?.status === 'passed',
                            verifiedEmbargoPublished: Boolean(args.verifiedEmbargoPublished),
                            persistedTarget: target ?? runState.target ?? null,
                            persistedEmbargoObligation: Boolean(runState.embargoObligation?.required),
                        })
                    );
                    target = result.target;
                    runState.target = target;
                    if (result.embargoPrivateAdvisoryMode) {
                        runState.embargoObligation = {
                            required: true,
                            targetVersion: target.targetVersion,
                            tagName: target.tagName,
                            line: target.line,
                            cleared: Boolean(args.verifiedEmbargoPublished),
                        };
                    }
                    if (result.status === 'reconciling') {
                        runState.state = RUN_STATES.RECONCILING;
                    }
                    break;
                }

                case 'prep-version-and-checkpoint': {
                    // Live prep requires indexed passing preflight AND passing cut receipts!
                    const preflightReceipt = runState.steps?.preflight ? store.loadStepReceipt('preflight', runState) : null;
                    const cutReceipt = runState.steps?.['cut-and-draft-pr']
                        ? store.loadStepReceipt('cut-and-draft-pr', runState)
                        : null;
                    if (!args.dryRun) {
                        if (!preflightReceipt || preflightReceipt.status !== 'passed') {
                            throw new Error('live prep-version-and-checkpoint requires a passing preflight receipt in the same run');
                        }
                        if (!cutReceipt || cutReceipt.status !== 'passed') {
                            throw new Error('live prep-version-and-checkpoint requires a passing cut-and-draft-pr receipt first');
                        }
                        if (preflightReceipt.checks?.migrationParity && preflightReceipt.checks.migrationParity.ok !== true) {
                            throw new Error(
                                'live prep-version-and-checkpoint refused: preflight receipt had pending Metadata_Sync or missing PG migrations (re-run preflight strictly via --prep-phase freeze-checkpoint after completing Metadata_Sync and PG conversion)'
                            );
                        }
                    }
                    if (args.mode === 'lts-cyber-fast-track' && !runState.embargoObligation?.required) {
                        const cyberReceipt = runState.steps?.['cyber-fast-track-order']
                            ? store.loadStepReceipt('cyber-fast-track-order', runState)
                            : null;
                        if (!cyberReceipt || cyberReceipt.status !== 'passed') {
                            const cyberCheck = buildCyberFastTrackPlan({
                                repoRoot,
                                mode: args.mode,
                                requestedLine: args.line,
                                verifiedPriorWaves: Boolean(args.verifiedPriorWaves),
                                observedNpmLatest: hooks.observedNpmLatest ?? null,
                                strictOriginNext: !args.dryRun,
                            });
                            if (!cyberCheck.ok) {
                                throw new Error(`LTS-First gate refused prep-version-and-checkpoint: ${cyberCheck.summary}`);
                            }
                            // Bind target & embargoObligation BEFORE saving inline prep ordering receipt!
                            await recordCyberOrderObligation(cyberCheck);
                            store.saveStepReceipt(runState, 'cyber-fast-track-order', cyberCheck);
                        }
                    }
                    if (!target) {
                        target =
                            cutReceipt?.target ??
                            (await withDryRunApprovedRoot((effectiveRoot) =>
                                computeReleaseTarget({ repoRoot: effectiveRoot, mode: args.mode, line: args.line, strictOriginNext: !args.dryRun })
                            ));
                        runState.target = target;
                    }
                    // Restore the remote prep branch before unfinished live prep, verifying the remote tip
                    // strictly matches either the approved source commit or a recorded checkpoint bound to
                    // this EXACT approved source commit.
                    const effectiveApprovedPrepSha = getEffectiveApprovedSha();
                    const existingPrepReceipt = runState.steps?.['prep-version-and-checkpoint']
                        ? store.loadStepReceipt('prep-version-and-checkpoint', runState)
                        : null;
                    // Only accept a passed prep receipt carrying a complete checkpoint binding for this EXACT approval;
                    // NEVER let a generic failed step receipt override the authoritative recordedPrep* binding!
                    const matchingExistingPrep =
                        existingPrepReceipt &&
                        existingPrepReceipt.status === 'passed' &&
                        typeof existingPrepReceipt.checkpointHash === 'string' &&
                        existingPrepReceipt.checkpointHash.length > 0 &&
                        Boolean(existingPrepReceipt.prepCheckpointCommitSha || existingPrepReceipt.releaseSha) &&
                        existingPrepReceipt.approvedPrepSha === effectiveApprovedPrepSha
                            ? existingPrepReceipt
                            : null;
                    const matchingRecorded = hasMatchingRecordedCheckpoint();
                    const authoritativeRecordedPrep = matchingRecorded
                        ? {
                              approvedPrepSha: runState.recordedPrepSourceSha,
                              prepCheckpointCommitSha: runState.recordedPrepCheckpointCommitSha,
                              releaseSha: runState.recordedPrepReleaseSha,
                              checkpointHash: runState.recordedPrepCheckpointHash,
                          }
                        : matchingExistingPrep;
                    const recordedCheckpointShas = new Set(
                        authoritativeRecordedPrep
                            ? [authoritativeRecordedPrep.prepCheckpointCommitSha, authoritativeRecordedPrep.releaseSha].filter(Boolean)
                            : []
                    );
                    if (!args.dryRun && !cutReceipt?.postPublishDirectReconcile && target?.prepBranch && !target.embargoPrivateAdvisoryMode) {
                        const preferredPrepCommit = new Set(
                            authoritativeRecordedPrep
                                ? [authoritativeRecordedPrep.prepCheckpointCommitSha || authoritativeRecordedPrep.releaseSha].filter(Boolean)
                                : []
                        );
                        restoreVerifiedPrepBranch({
                            prepBranch: target.prepBranch,
                            sourceShas: new Set([effectiveApprovedPrepSha, ...recordedCheckpointShas].filter(Boolean)),
                            preferredShas: preferredPrepCommit,
                            contextLabel: 'restore unapproved commit',
                        });
                    }
                    if (!args.dryRun) {
                        if (cutReceipt?.postPublishDirectReconcile) {
                            if (preflightReceipt.resolvedPinnedSha !== effectiveApprovedPrepSha && preflightReceipt.resolvedPinnedSha !== pinnedSha) {
                                throw new Error(
                                    `preflight receipt pinned SHA (${(preflightReceipt.resolvedPinnedSha ?? 'missing').slice(0, 12)}) does not match approved SHA (${effectiveApprovedPrepSha.slice(0, 12)})`
                                );
                            }
                        } else {
                            const headSha = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: repoRoot, encoding: 'utf8' }).trim();
                            const willResumeRecordedCheckpoint = recordedCheckpointShas.has(headSha);
                            if (willResumeRecordedCheckpoint) {
                                const allowedResumePreflight = new Set([effectiveApprovedPrepSha, headSha]);
                                if (!preflightReceipt.resolvedPinnedSha || !allowedResumePreflight.has(preflightReceipt.resolvedPinnedSha)) {
                                    throw new Error(
                                        `preflight receipt pinned SHA (${(preflightReceipt.resolvedPinnedSha ?? 'missing').slice(0, 12)}) does not match resumed checkpoint SHA (${headSha.slice(0, 12)})`
                                    );
                                }
                            } else if (preflightReceipt.resolvedPinnedSha !== effectiveApprovedPrepSha) {
                                throw new Error(
                                    `preflight receipt pinned SHA (${(preflightReceipt.resolvedPinnedSha ?? 'missing').slice(0, 12)}) does not match approved SHA (${effectiveApprovedPrepSha.slice(0, 12)}) — re-run preflight on the exact approved prep commit before versioning`
                                );
                            }
                        }
                    }
                    runState.state = RUN_STATES.CERTIFYING;
                    result = await runPrepVersionAndCheckpoint({
                        repoRoot,
                        runId,
                        mode: args.mode,
                        line: args.line,
                        target,
                        pinnedSha,
                        approvedPrepSha: effectiveApprovedPrepSha,
                        recordedPrepReceipt: authoritativeRecordedPrep,
                        onCheckpointCommitted: ({ releaseSha: rSha, prepCheckpointCommitSha: cSha, checkpointHash: cHash }) => {
                            runState.recordedPrepSourceSha = effectiveApprovedPrepSha;
                            runState.recordedPrepReleaseSha = rSha;
                            runState.recordedPrepCheckpointCommitSha = cSha;
                            runState.recordedPrepCheckpointHash = cHash;
                            store.saveState(runState);
                        },
                        dryRun: args.dryRun,
                        receiptStore: store,
                        visibilityPolicyPath: args.visibilityPolicy,
                        cutReceipt,
                        preflightPassed: preflightReceipt?.status === 'passed',
                    });
                    checkpoint = store.loadCheckpoint(runState, result);
                    break;
                }

                case 'rehearse-back-merge': {
                    if (!target) {
                        target = await withDryRunApprovedRoot((effectiveRoot) =>
                            computeReleaseTarget({ repoRoot: effectiveRoot, mode: args.mode, line: args.line, strictOriginNext: !args.dryRun })
                        );
                    }
                    const prepReceiptForRehearse = runState.steps?.['prep-version-and-checkpoint']
                        ? store.loadStepReceipt('prep-version-and-checkpoint', runState)
                        : null;
                    const effectiveApproved = getEffectiveApprovedSha();
                    const prepMatchesApproval = Boolean(
                        prepReceiptForRehearse?.status === 'passed' &&
                        checkpoint &&
                        (!hasApprovalOverride() ||
                            (prepReceiptForRehearse.approvedPrepSha ?? prepReceiptForRehearse.releaseSha) === effectiveApproved)
                    );
                    if (!hooks.rehearseSourceRef && hasApprovalOverride() && !prepMatchesApproval) {
                        throw new Error(
                            `rehearse-back-merge requires a passing prep-version-and-checkpoint receipt matching approved SHA ${effectiveApproved.slice(0, 12)} — rebuild the checkpoint before rehearsing`
                        );
                    }
                    const sourceRef = hooks.rehearseSourceRef ?? (checkpoint?.releaseSha ?? effectiveApproved);
                    const targetRef = hooks.rehearseTargetRef ?? null;
                    result = await runRehearseBackMerge({
                        repoRoot,
                        sourceRef,
                        targetRef,
                        line: args.line,
                        dryRun: args.dryRun,
                        targetVersion: target.targetVersion,
                    });
                    const preflightNow = runState.steps?.preflight;
                    if (
                        result.ok &&
                        preflightNow?.status === 'passed' &&
                        (prepMatchesApproval || Boolean(hooks.rehearseSourceRef))
                    ) {
                        runState.state = RUN_STATES.READY_FOR_APPROVAL;
                    }
                    break;
                }

                case 'publish-reconcile': {
                    // Validate checkpoint strictly against runState + indexed prep receipt + effective approval before reconcile/dispatch!
                    const prepReceiptForCkpt = runState.steps?.['prep-version-and-checkpoint']
                        ? store.loadStepReceipt('prep-version-and-checkpoint', runState)
                        : null;
                    if (!prepReceiptForCkpt || prepReceiptForCkpt.status !== 'passed') {
                        throw new Error(
                            'prep-version-and-checkpoint receipt is missing or not passed — refusing to reconcile or dispatch recovery from an unverified checkpoint'
                        );
                    }
                    const effectiveApproved = getEffectiveApprovedSha();
                    const prepSourceApproved = prepReceiptForCkpt.approvedPrepSha ?? runState.recordedPrepSourceSha ?? null;
                    if (hasApprovalOverride() && prepSourceApproved !== effectiveApproved) {
                        throw new Error(
                            `prep-version-and-checkpoint receipt was built for ${(prepSourceApproved ?? 'unknown').slice(0, 12)}, which does not match approved SHA ${effectiveApproved.slice(0, 12)} — re-run preflight and prep-version-and-checkpoint before reconciling or dispatching`
                        );
                    }
                    if (!isPrivatePrepConsistent(prepReceiptForCkpt)) {
                        throw new Error(
                            `post-embargo prep-version-and-checkpoint receipt (${(prepReceiptForCkpt.releaseSha ?? 'unknown').slice(0, 12)}) does not match approved SHA ${effectiveApproved.slice(0, 12)} — refusing inconsistent private receipt`
                        );
                    }
                    checkpoint = store.loadCheckpoint(runState, prepReceiptForCkpt);
                    if (!checkpoint) {
                        throw new Error(
                            'pre-publish-checkpoint.json is missing — run prep-version-and-checkpoint before publish-reconcile (refusing to synthesize a fresh checkpoint at reconcile time)'
                        );
                    }
                    runState.state = RUN_STATES.PUBLISHING;
                    result = await runPublishReconcile({
                        repoRoot,
                        checkpoint,
                        dryRun: args.dryRun,
                        resuming: Boolean(args.resume),
                        priorReceipt: priorFull,
                        simulatePartialPublish: args.simulatePartialPublish,
                        publishLogPath: args.publishLogPath,
                        publishRunId: args.publishRunId ?? null,
                        dispatchPublish: Boolean(args.dispatchPublish),
                        registryProbeFn: hooks.registryProbeFn ?? null,
                        executionProbeFn: hooks.executionProbeFn ?? null,
                        dispatchRecoveryPublishFn: hooks.dispatchRecoveryPublishFn ?? null,
                        beforeDispatchCheck: () => {
                            store.assertCurrentState({
                                expectedApprovedSha: effectiveApproved,
                                requirePassedPrepHash: checkpoint.checkpointHash,
                            });
                        },
                        skipRemoteFetch: Boolean(hooks.skipRemoteFetch),
                        pendingRecoveryCorrelation: runState.pendingRecoveryCorrelation ?? null,
                    });
                    // Persist pending correlation on runState so transient fetch/probe failures
                    // on later resumes NEVER erase correlation metadata; clear ONLY once positively correlated!
                    if (result.executionProbe?.pendingCorrelation) {
                        runState.pendingRecoveryCorrelation = {
                            pendingCorrelation: true,
                            recoveryDispatchId: result.executionProbe.recoveryDispatchId ?? null,
                            dispatchedAtMs: result.executionProbe.dispatchedAtMs ?? null,
                            ignoreRunIds: result.executionProbe.ignoreRunIds ?? [],
                        };
                    } else if (result.activePublishRunId && result.executionProbe?.strictlyCorrelated === true) {
                        runState.pendingRecoveryCorrelation = null;
                    }
                    if (result.status === 'reconciling') {
                        runState.state = RUN_STATES.RECONCILING;
                    } else if (result.ok && result.status === 'passed') {
                        runState.state = RUN_STATES.PUBLISHED;
                    }
                    break;
                }

                case 'estate-matrix-plan':
                    if (!target) {
                        target = await withDryRunApprovedRoot((effectiveRoot) =>
                            computeReleaseTarget({ repoRoot: effectiveRoot, mode: args.mode, line: args.line, strictOriginNext: !args.dryRun })
                        );
                    }
                    result = await withDryRunApprovedRoot((effectiveRoot) =>
                        buildEstateMatrixPlan({
                        repoRoot: effectiveRoot,
                        targetVersion: target.targetVersion,
                        distTag: target.distTag,
                        mode: args.mode,
                        estateManifestPath: args.estateManifest,
                    })
                    );
                    break;

                case 'release-notes-and-comms': {
                    if (!target) {
                        target = await withDryRunApprovedRoot((effectiveRoot) =>
                            computeReleaseTarget({ repoRoot: effectiveRoot, mode: args.mode, line: args.line, strictOriginNext: !args.dryRun })
                        );
                    }
                    // In live mode, REQUIRE locally resolvable release tag and/or validated checkpoint SHA
                    // (and verify tag ancestry against checkpoint when both exist — never draft from missing commit!).
                    const liveTagSha = !args.dryRun ? tryRevParse(repoRoot, `refs/tags/${target.tagName}`) : null;
                    const checkpointCommitSha =
                        !args.dryRun && checkpoint?.releaseSha ? tryRevParse(repoRoot, checkpoint.releaseSha) : null;
                    let notesTargetRef;
                    if (args.dryRun) {
                        notesTargetRef = checkpoint?.releaseSha ?? getEffectiveApprovedSha();
                    } else if (liveTagSha) {
                        if (checkpoint?.releaseSha || checkpoint?.releaseTreeSha) {
                            if (!checkpointCommitSha && !checkpoint?.releaseTreeSha) {
                                throw new Error(
                                    `checkpoint releaseSha "${checkpoint.releaseSha}" does not resolve locally and checkpoint has no releaseTreeSha — fetch refs before drafting live release notes`
                                );
                            }
                            if (!isTreeEquivalentDescendant(repoRoot, checkpointCommitSha, liveTagSha, checkpoint.releaseTreeSha ?? null)) {
                                throw new Error(
                                    `git tag "${target.tagName}" (${liveTagSha.slice(0, 12)}) has drifted source relative to checkpoint ${(checkpointCommitSha ?? checkpoint.releaseSha ?? checkpoint.releaseTreeSha).slice(0, 12)}`
                                );
                            }
                        }
                        notesTargetRef = target.tagName;
                    } else if (checkpoint?.releaseSha) {
                        if (!checkpointCommitSha) {
                            throw new Error(
                                `checkpoint releaseSha "${checkpoint.releaseSha}" is not available locally — fetch the release branch/tag before drafting live release notes`
                            );
                        }
                        notesTargetRef = checkpointCommitSha;
                    } else {
                        throw new Error(
                            `live release-notes-and-comms requires either git tag "${target.tagName}" or a locally resolvable checkpoint releaseSha (refusing to draft published notes from pre-bump pinnedSha ${pinnedSha.slice(0, 12)})`
                        );
                    }
                    const explicitPrevTag = target.prevVersion && tryRevParse(repoRoot, `refs/tags/v${target.prevVersion}`)
                        ? `v${target.prevVersion}`
                        : null;
                    result = await runReleaseNotesAndComms({
                        repoRoot,
                        version: target.targetVersion,
                        mode: args.mode,
                        line: args.line,
                        prevTag: explicitPrevTag,
                        targetRef: notesTargetRef,
                        outputDir: join(store.runDir, 'notes'),
                        includePendingChangesets: Boolean(args.dryRun),
                    });
                    break;
                }

                default:
                    throw new Error(`unhandled step: ${stepName}`);
            }
        } catch (err) {
            if (err?.code === 'CONCURRENT_STATE_MUTATION') {
                concurrentAbort = true;
                failedStep = stepName;
                runState.state = RUN_STATES.FAILED;
                log(`❌ [${stepName}] ABORTED (concurrent state mutation) — ${err.message}`);
                break;
            }
            result = {
                status: 'failed',
                ok: false,
                error: err.message,
                summary: `Step "${stepName}" threw: ${err.message}`,
            };
        }

        try {
            store.saveStepReceipt(runState, stepName, result);
        } catch (err) {
            if (err?.code === 'CONCURRENT_STATE_MUTATION') {
                concurrentAbort = true;
                failedStep = stepName;
                runState.state = RUN_STATES.FAILED;
                log(`❌ [${stepName}] ABORTED (concurrent state mutation on save) — ${err.message}`);
                break;
            }
            throw err;
        }

        if (result.status === 'reconciling') {
            haltedForReconcile = true;
            log(`⏸️  [${stepName}] RECONCILING — ${result.summary}`);
            break;
        }

        if (!result.ok || result.status === 'failed') {
            failedStep = stepName;
            runState.state = RUN_STATES.FAILED;
            store.saveState(runState);
            log(`❌ [${stepName}] FAILED — ${result.summary}`);
            break;
        }

        log(`✅ [${stepName}] ${result.summary}`);
    }

    // Always derive lifecycle state strictly from COMPLETE valid prerequisites — regardless of whether
    // steps were skipped or re-executed — so VERIFIED always requires a valid checkpoint/approval binding,
    // re-running a previously failed preflight immediately restores READY_FOR_APPROVAL when prep & rehearsal
    // are valid, and any failed/reconciling step is never masked!
    if (!concurrentAbort && !failedStep && !haltedForReconcile) {
        const pfEntry = runState.steps?.preflight;
        const prepEntry = runState.steps?.['prep-version-and-checkpoint'];
        const rehEntry = runState.steps?.['rehearse-back-merge'];
        const pubEntry = runState.steps?.['publish-reconcile'];
        const allEightPassed = ALL_STEPS.every((s) => runState.steps?.[s]?.status === 'passed');
        const anyStepFailed = Object.values(runState.steps ?? {}).some((s) => s?.status === 'failed');

        const pfPassed = pfEntry?.status === 'passed';
        const prepRec = prepEntry?.status === 'passed' ? store.loadStepReceipt('prep-version-and-checkpoint', runState) : null;
        const prepValid = Boolean(
            prepRec &&
            checkpoint &&
            (!hasApprovalOverride() || (prepRec.approvedPrepSha ?? prepRec.releaseSha) === getEffectiveApprovedSha()) &&
            isPrivatePrepConsistent(prepRec)
        );
        const rehRec = rehEntry?.status === 'passed' ? store.loadStepReceipt('rehearse-back-merge', runState) : null;
        const rehValid = Boolean(rehRec && prepValid && (!rehRec.sourceRef || rehRec.sourceRef === checkpoint.releaseSha));

        if (anyStepFailed) {
            runState.state = RUN_STATES.FAILED;
        } else if (pubEntry?.status === 'reconciling') {
            runState.state = RUN_STATES.RECONCILING;
        } else if (allEightPassed && pfPassed && prepValid && rehValid) {
            runState.state = RUN_STATES.VERIFIED;
        } else if (pfPassed && prepValid && pubEntry?.status === 'passed') {
            runState.state = RUN_STATES.PUBLISHED;
        } else if (pfPassed && rehValid) {
            runState.state = RUN_STATES.READY_FOR_APPROVAL;
        } else if (pfPassed && prepValid) {
            runState.state = RUN_STATES.CERTIFYING;
        } else if (runState.state !== RUN_STATES.WAITING_SEED) {
            runState.state = RUN_STATES.PREPARING;
        }
        store.saveState(runState);
    }

    const ok = !failedStep;
    const finalReport = {
        ok,
        runId,
        mode: args.mode,
        line: args.line,
        dryRun: args.dryRun,
        resumed: Boolean(args.resume),
        state: runState.state,
        haltedForReconcile,
        failedStep,
        targetVersion: target?.targetVersion ?? null,
        receiptDir: store.runDir,
        statePath: store.statePath,
        checkpointPath: checkpoint ? store.checkpointPath : null,
        steps: runState.steps,
    };

    if (args.json) {
        console.log(JSON.stringify(finalReport, null, 2));
    } else {
        log(`\n=== Final State: ${runState.state} (runId=${runId}) ===`);
        log(`Receipts written to: ${store.runDir}`);
    }

    return finalReport;
    } finally {
        store.releaseRunLock();
    }
}

function isDirectEntrypoint(metaUrl) {
    if (!process.argv[1]) return false;
    try {
        return metaUrl === pathToFileURL(realpathSync(process.argv[1])).href;
    } catch {
        return metaUrl === pathToFileURL(resolve(process.argv[1])).href;
    }
}

const isEntrypoint = isDirectEntrypoint(import.meta.url);
if (isEntrypoint) {
    (async () => {
        try {
            const args = parseReleaseTrainArgs(process.argv.slice(2));
            if (args.help) {
                console.log(formatUsage());
                process.exit(0);
            }
            const report = await executeReleaseTrain(args);
            process.exit(report.ok ? 0 : 1);
        } catch (err) {
            console.error(`❌ release-train: ${err.message}`);
            console.error(formatUsage());
            process.exit(2);
        }
    })();
}
