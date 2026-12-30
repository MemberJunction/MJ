#!/usr/bin/env node
/**
 * MemberJunction Deterministic Release Train Orchestrator.
 *
 * Pure Node.js ESM (zero external dependencies, zero LLM calls in the deterministic path).
 * Drives the 8-step deterministic release state machine with SHA-256 hash-bound JSON receipts:
 *   1. preflight                   — Tree/branch hygiene, App token check, parallel npm validation
 *                                    (runs real registry GETs even in --dry-run unless --offline!),
 *                                    4-tier Visibility Policy, #8482 mixed-changeset guard, AI models.
 *   2. cyber-fast-track-order      — Enforces strict LTS-First order BEFORE any branch/PR is cut (H9).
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
import { realpathSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { ALL_STEPS, formatUsage, parseReleaseTrainArgs } from './lib/args.mjs';
import { RUN_STATES, ReceiptStore, generateRunId } from './lib/receipts.mjs';
import { runPreflight } from './lib/preflight.mjs';
import { computeReleaseTarget, runCutAndDraftPr } from './lib/cut-and-draft-pr.mjs';
import { runPrepVersionAndCheckpoint } from './lib/prep-version-checkpoint.mjs';
import { runRehearseBackMerge } from './lib/rehearse-back-merge.mjs';
import { runPublishReconcile } from './lib/publish-reconcile.mjs';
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
 * H6: Resolve default pinned SHA from the requested release line (`origin/<line>`, or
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

    const runState = store.initOrLoad({
        mode: args.mode,
        line: args.line,
        pinnedSha: initialPinnedSha,
        dryRun: args.dryRun,
        resume: Boolean(args.resume),
    });

    const pinnedSha = requestedExplicitSha ?? runState.pinnedSha;
    const stepsToRun = args.onlyStep ? [args.onlyStep] : ALL_STEPS;

    log(`=== MemberJunction Release Train (${runState.runId}) ===`);
    log(`Mode: ${args.mode} | Line: ${args.line} | Pinned SHA: ${pinnedSha.slice(0, 12)} | Dry-Run: ${args.dryRun}${args.resume ? ' | RESUMING' : ''}`);

    let target = runState.target ?? null;
    // A-H4: Do not blindly trust an unvalidated checkpoint file at startup — validate against runState + prepReceipt!
    const initialPrepReceipt = runState.steps?.['prep-version-and-checkpoint']
        ? store.loadStepReceipt('prep-version-and-checkpoint', runState)
        : null;
    let checkpoint = initialPrepReceipt ? store.loadCheckpoint(runState, initialPrepReceipt) : null;
    let haltedForReconcile = false;
    let failedStep = null;

    // A-C1: Helper that binds target + Wave #1 embargoObligation onto runState BEFORE persisting
    // `cyber-fast-track-order` so BOTH standalone and inline ordering update state atomically (zero window!).
    function recordCyberOrderObligation(cyberResult) {
        if (!cyberResult?.ok || args.mode !== 'lts-cyber-fast-track') return;
        if (!target) {
            target = computeReleaseTarget({
                repoRoot,
                mode: args.mode,
                line: args.line,
                strictOriginNext: !args.dryRun,
            });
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

    // H8: Run real npm registry reads even in --dry-run unless `--offline` or a test hook explicitly opts out
    const skipRegistryNetwork =
        typeof hooks.skipRegistryNetwork === 'boolean' ? hooks.skipRegistryNetwork : Boolean(args.offline);

    for (const stepName of stepsToRun) {
        const priorSummary = runState.steps?.[stepName];
        // A-M5: Pass runState so loadStepReceipt fails closed on missing indexed file or binding mismatch!
        const priorFull = priorSummary ? store.loadStepReceipt(stepName, runState) : null;

        if (args.resume && priorFull && priorFull.status === 'passed') {
            log(`⏭️  [${stepName}] already passed in run ${runId} — skipping (${priorFull.summary})`);
            if (stepName === 'cut-and-draft-pr' && priorFull.target) target = priorFull.target;
            continue;
        }

        log(`▶  [${stepName}] starting...`);
        let result;

        try {
            switch (stepName) {
                case 'preflight':
                    runState.state = RUN_STATES.PREPARING;
                    result = await runPreflight({
                        repoRoot,
                        mode: args.mode,
                        line: args.line,
                        pinnedSha,
                        dryRun: args.dryRun,
                        visibilityPolicyPath: args.visibilityPolicy,
                        fetchFn: hooks.fetchFn ?? null,
                        skipRegistryNetwork,
                    });
                    break;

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
                    // A-C1: Persist target & Wave #1 embargo obligation atomically alongside ordering receipt!
                    recordCyberOrderObligation(result);
                    break;
                }

                case 'cut-and-draft-pr': {
                    // A-M4 & A-M5: Live mutating steps REQUIRE an indexed passing preflight receipt bound to this run!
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
                    // R2-M1 & A-H1: Enforce LTS-First cyber ordering gate even via `--step cut-and-draft-pr`,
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
                            // A-C1: Bind target & embargoObligation BEFORE saving inline ordering receipt (single atomic write!)
                            recordCyberOrderObligation(cyberCheck);
                            store.saveStepReceipt(runState, 'cyber-fast-track-order', cyberCheck);
                        }
                    }
                    // A-C1 & A-H1: Pass persisted target & embargoObligation so resume NEVER loses embargo
                    // protection when ledger ownership changes or re-bumps an already-published release!
                    result = await runCutAndDraftPr({
                        repoRoot,
                        mode: args.mode,
                        line: args.line,
                        pinnedSha,
                        runId,
                        dryRun: args.dryRun,
                        preflightPassed: preflightReceipt?.status === 'passed',
                        verifiedEmbargoPublished: Boolean(args.verifiedEmbargoPublished),
                        persistedTarget: target ?? runState.target ?? null,
                        persistedEmbargoObligation: Boolean(runState.embargoObligation?.required),
                    });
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
                    // A-M4 & A-M5: Live prep requires indexed passing preflight AND passing cut receipts!
                    const preflightReceipt = runState.steps?.preflight ? store.loadStepReceipt('preflight', runState) : null;
                    const cutReceipt = runState.steps?.['cut-and-draft-pr']
                        ? store.loadStepReceipt('cut-and-draft-pr', runState)
                        : null;
                    if (!args.dryRun) {
                        if (!preflightReceipt || preflightReceipt.status !== 'passed') {
                            throw new Error('live prep-version-and-checkpoint requires a passing preflight receipt in the same run');
                        }
                        if (preflightReceipt.resolvedPinnedSha && preflightReceipt.resolvedPinnedSha !== pinnedSha) {
                            throw new Error(
                                `preflight receipt pinned SHA (${preflightReceipt.resolvedPinnedSha.slice(0, 12)}) does not match current pinnedSha (${pinnedSha.slice(0, 12)})`
                            );
                        }
                        if (!cutReceipt || cutReceipt.status !== 'passed') {
                            throw new Error('live prep-version-and-checkpoint requires a passing cut-and-draft-pr receipt first');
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
                            // A-C1: Bind target & embargoObligation BEFORE saving inline prep ordering receipt!
                            recordCyberOrderObligation(cyberCheck);
                            store.saveStepReceipt(runState, 'cyber-fast-track-order', cyberCheck);
                        }
                    }
                    if (!target) {
                        target = cutReceipt?.target ?? computeReleaseTarget({ repoRoot, mode: args.mode, line: args.line, strictOriginNext: !args.dryRun });
                        runState.target = target;
                    }
                    // A-H3: Restore the remote prep branch right here BEFORE unfinished live prep (handles both
                    // `--resume --step prep-version-and-checkpoint` on a fresh runner AND never blocks post-merge reconcile!).
                    if (!args.dryRun && !cutReceipt?.postPublishDirectReconcile && target?.prepBranch && !target.embargoPrivateAdvisoryMode) {
                        const curBranch = execFileSync('git', ['rev-parse', '--abbrev-ref', 'HEAD'], {
                            cwd: repoRoot,
                            encoding: 'utf8',
                        }).trim();
                        if (curBranch !== target.prepBranch) {
                            execFileSync('git', ['fetch', 'origin', target.prepBranch], { cwd: repoRoot, stdio: 'inherit' });
                            execFileSync('git', ['checkout', '-B', target.prepBranch, `origin/${target.prepBranch}`], {
                                cwd: repoRoot,
                                stdio: 'inherit',
                            });
                            execFileSync('git', ['merge-base', '--is-ancestor', pinnedSha, 'HEAD'], {
                                cwd: repoRoot,
                                stdio: 'ignore',
                            });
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
                    if (!target) target = computeReleaseTarget({ repoRoot, mode: args.mode, line: args.line, strictOriginNext: !args.dryRun });
                    const sourceRef = hooks.rehearseSourceRef ?? (checkpoint?.releaseSha ?? pinnedSha);
                    const targetRef = hooks.rehearseTargetRef ?? null;
                    result = await runRehearseBackMerge({
                        repoRoot,
                        sourceRef,
                        targetRef,
                        line: args.line,
                        dryRun: args.dryRun,
                        targetVersion: target.targetVersion,
                    });
                    if (result.ok) {
                        runState.state = RUN_STATES.READY_FOR_APPROVAL;
                    }
                    break;
                }

                case 'publish-reconcile': {
                    // A-H4: Validate checkpoint strictly against runState + indexed prep receipt before reconcile/dispatch!
                    const prepReceiptForCkpt = runState.steps?.['prep-version-and-checkpoint']
                        ? store.loadStepReceipt('prep-version-and-checkpoint', runState)
                        : null;
                    if (!prepReceiptForCkpt || prepReceiptForCkpt.status !== 'passed') {
                        throw new Error(
                            'prep-version-and-checkpoint receipt is missing or not passed — refusing to reconcile or dispatch recovery from an unverified checkpoint'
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
                        skipRemoteFetch: Boolean(hooks.skipRemoteFetch),
                        pendingRecoveryCorrelation: runState.pendingRecoveryCorrelation ?? null,
                    });
                    // A-H5: Persist pending correlation on runState so transient fetch/probe failures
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
                    if (!target) target = computeReleaseTarget({ repoRoot, mode: args.mode, line: args.line, strictOriginNext: !args.dryRun });
                    result = buildEstateMatrixPlan({
                        repoRoot,
                        targetVersion: target.targetVersion,
                        distTag: target.distTag,
                        mode: args.mode,
                        estateManifestPath: args.estateManifest,
                    });
                    break;

                case 'release-notes-and-comms': {
                    if (!target) target = computeReleaseTarget({ repoRoot, mode: args.mode, line: args.line, strictOriginNext: !args.dryRun });
                    // A-M7: In live mode, REQUIRE locally resolvable release tag and/or validated checkpoint SHA
                    // (and verify tag ancestry against checkpoint when both exist — never draft from missing commit!).
                    const liveTagSha = !args.dryRun ? tryRevParse(repoRoot, `refs/tags/${target.tagName}`) : null;
                    const checkpointCommitSha =
                        !args.dryRun && checkpoint?.releaseSha ? tryRevParse(repoRoot, checkpoint.releaseSha) : null;
                    let notesTargetRef;
                    if (args.dryRun) {
                        notesTargetRef = pinnedSha;
                    } else if (liveTagSha) {
                        if (checkpoint?.releaseSha) {
                            if (!checkpointCommitSha) {
                                throw new Error(
                                    `checkpoint releaseSha "${checkpoint.releaseSha}" does not resolve locally — fetch refs before drafting live release notes`
                                );
                            }
                            try {
                                execFileSync('git', ['merge-base', '--is-ancestor', checkpointCommitSha, liveTagSha], {
                                    cwd: repoRoot,
                                    stdio: 'ignore',
                                });
                            } catch {
                                throw new Error(
                                    `git tag "${target.tagName}" (${liveTagSha.slice(0, 12)}) does not contain checkpoint releaseSha ${checkpointCommitSha.slice(0, 12)}`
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
            result = {
                status: 'failed',
                ok: false,
                error: err.message,
                summary: `Step "${stepName}" threw: ${err.message}`,
            };
        }

        store.saveStepReceipt(runState, stepName, result);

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

    // C1: Set VERIFIED ONLY when ALL 8 steps in ALL_STEPS have passed (never on single-step runs!)
    const allEightPassed = ALL_STEPS.every((s) => runState.steps?.[s]?.status === 'passed');
    if (!failedStep && !haltedForReconcile && allEightPassed) {
        runState.state = RUN_STATES.VERIFIED;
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
