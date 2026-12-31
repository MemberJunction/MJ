/**
 * Deterministic Resumable JSON Receipt Store.
 *
 * Enforces strict resume invariants:
 *   - SHA-256 canonical integrity check on run-state, step receipts, and checkpoint
 *   - Refuses to resume across dryRun <-> live boundaries (dry-run receipts can NEVER satisfy
 *     a live run, and `--dry-run --resume <live-id>` can NEVER overwrite a live receipt!)
 *   - Refuses to resume with mismatched mode, line, or explicitly supplied `--pinned-sha`
 *
 * Pure Node.js stdlib.
 */

import crypto from 'node:crypto';
import { closeSync, existsSync, mkdirSync, openSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

export const RUN_STATES = Object.freeze({
    PREPARING: 'PREPARING',
    WAITING_SEED: 'WAITING_SEED',
    CERTIFYING: 'CERTIFYING',
    READY_FOR_APPROVAL: 'READY_FOR_APPROVAL',
    PUBLISHING: 'PUBLISHING',
    RECONCILING: 'RECONCILING',
    PUBLISHED: 'PUBLISHED',
    VERIFIED: 'VERIFIED',
    FAILED: 'FAILED',
});

function sortedReplacer(_key, value) {
    if (value && typeof value === 'object' && !Array.isArray(value)) {
        const sorted = {};
        for (const k of Object.keys(value).sort()) {
            sorted[k] = value[k];
        }
        return sorted;
    }
    return value;
}

export function computeCanonicalHash(obj, hashField = 'receiptHash') {
    const copy = structuredClone(obj);
    delete copy[hashField];
    const canonical = JSON.stringify(copy, sortedReplacer);
    return crypto.createHash('sha256').update(canonical).digest('hex');
}

export function writeJsonAtomic(filePath, data) {
    const dir = dirname(filePath);
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    const nonce = crypto.randomBytes(8).toString('hex');
    const tmp = join(dir, `.tmp-${process.pid}-${nonce}.json`);
    try {
        writeFileSync(tmp, `${JSON.stringify(data, null, 2)}\n`, { encoding: 'utf8', mode: 0o600, flag: 'wx' });
        renameSync(tmp, filePath);
    } catch (err) {
        try { unlinkSync(tmp); } catch { /* ignore */ }
        throw err;
    }
}

export function generateRunId(_mode, line) {
    // Never embed release mode (e.g. `lts-cyber-fast-track`) in run IDs so public
    // artifacts, checkpoints, and post-embargo PR bodies never leak security-release metadata.
    const ts = new Date().toISOString().replace(/[-:]/g, '').replace(/\.\d+Z$/, 'Z');
    const safeLine = line.replace(/[^A-Za-z0-9._-]+/g, '-');
    const suffix = crypto.randomBytes(3).toString('hex');
    return `train-${safeLine}-${ts}-${suffix}`;
}

export class ReceiptStore {
    constructor(receiptRootDir, runId) {
        this.receiptRootDir = receiptRootDir;
        this.runId = runId;
        this.runDir = join(receiptRootDir, runId);
        this.stepsDir = join(this.runDir, 'steps');
        this.statePath = join(this.runDir, 'run-state.json');
        this.checkpointPath = join(this.runDir, 'pre-publish-checkpoint.json');
        this.runLockPath = join(this.runDir, '.run.lock');
        this.stateLockPath = join(this.runDir, '.state.lock');
        this._runLockToken = null;
        this._expectedRevision = null;
    }

    _acquireExclusiveLockFile(lockPath, label) {
        mkdirSync(this.runDir, { recursive: true, mode: 0o700 });
        const token = `${process.pid}-${Date.now()}-${crypto.randomBytes(8).toString('hex')}`;
        const payload = JSON.stringify({ pid: process.pid, token, acquiredAt: new Date().toISOString() }) + '\n';
        for (let attempt = 0; attempt < 2; attempt++) {
            try {
                const fd = openSync(lockPath, 'wx', 0o600);
                try {
                    writeFileSync(fd, payload, 'utf8');
                } finally {
                    closeSync(fd);
                }
                return token;
            } catch (err) {
                if (err?.code !== 'EEXIST') throw err;
                // Only reap a lock owned by a dead DIFFERENT process (ESRCH), serialized behind an
                // atomic O_CREAT|O_EXCL reclaim guard so two concurrent reapers can NEVER unlink a
                // freshly-acquired live lock!
                let reaped = false;
                const reapGuardPath = `${lockPath}.reap`;
                let reapGuardAcquired = false;
                try {
                    const reapFd = openSync(reapGuardPath, 'wx', 0o600);
                    closeSync(reapFd);
                    reapGuardAcquired = true;
                    const existing = JSON.parse(readFileSync(lockPath, 'utf8'));
                    if (typeof existing?.pid === 'number' && existing.pid > 0 && existing.pid !== process.pid) {
                        try {
                            process.kill(existing.pid, 0);
                        } catch (killErr) {
                            if (killErr?.code === 'ESRCH') {
                                unlinkSync(lockPath);
                                // Immediately claim the fresh lock while STILL holding reapGuardPath
                                const claimFd = openSync(lockPath, 'wx', 0o600);
                                try {
                                    writeFileSync(claimFd, payload, 'utf8');
                                } finally {
                                    closeSync(claimFd);
                                }
                                return token;
                            }
                        }
                    }
                } catch {
                    // Either another process holds reapGuardPath or lock file is live/unreadable — fail closed!
                    reaped = false;
                } finally {
                    if (reapGuardAcquired) {
                        try { unlinkSync(reapGuardPath); } catch { /* ignore */ }
                    }
                }
                if (!reaped) {
                    const lockErr = new Error(
                        `Run "${this.runId}" is locked by another active ${label} (${lockPath}) — concurrent mutations are serialized per runId`
                    );
                    lockErr.code = 'CONCURRENT_RUN_LOCKED';
                    throw lockErr;
                }
            }
        }
        const lockErr = new Error(`Failed to acquire exclusive ${label} lock for run "${this.runId}"`);
        lockErr.code = 'CONCURRENT_RUN_LOCKED';
        throw lockErr;
    }

    _releaseExclusiveLockFile(lockPath, token) {
        if (!token) return;
        try {
            const existing = JSON.parse(readFileSync(lockPath, 'utf8'));
            if (existing?.token === token) {
                unlinkSync(lockPath);
            }
        } catch {
            // Best-effort release
        }
    }

    acquireRunLock() {
        if (this._runLockToken) return this._runLockToken;
        this._runLockToken = this._acquireExclusiveLockFile(this.runLockPath, 'release-train execution');
        return this._runLockToken;
    }

    releaseRunLock() {
        const tok = this._runLockToken;
        this._runLockToken = null;
        this._releaseExclusiveLockFile(this.runLockPath, tok);
    }

    withStateLock(fn) {
        const tok = this._acquireExclusiveLockFile(this.stateLockPath, 'receipt state mutation');
        try {
            return fn();
        } finally {
            this._releaseExclusiveLockFile(this.stateLockPath, tok);
        }
    }

    initOrLoad({ mode, line, pinnedSha, dryRun, resume }) {
        if (resume) {
            if (!existsSync(this.statePath)) {
                throw new Error(`cannot resume run "${this.runId}": receipt not found at ${this.statePath}`);
            }
            const loaded = JSON.parse(readFileSync(this.statePath, 'utf8'));
            const expectedHash = computeCanonicalHash(loaded, 'receiptHash');
            if (loaded.receiptHash !== expectedHash) {
                throw new Error(
                    `cannot resume run "${this.runId}": receipt integrity check failed ` +
                        `(expected ${expectedHash}, found ${loaded.receiptHash})`
                );
            }
            if (typeof loaded.runId !== 'string' || loaded.runId.length === 0 || loaded.runId !== this.runId) {
                throw new Error(
                    `cannot resume run "${this.runId}": receipt runId ("${loaded.runId}") is missing or does not match requested runId`
                );
            }
            if (loaded.mode !== mode || loaded.line !== line) {
                throw new Error(
                    `cannot resume run "${this.runId}": receipt was created for mode="${loaded.mode}" line="${loaded.line}", ` +
                        `not mode="${mode}" line="${line}"`
                );
            }
            if (Boolean(loaded.dryRun) !== Boolean(dryRun)) {
                throw new Error(
                    `cannot resume run "${this.runId}": dryRun mismatch (receipt dryRun=${Boolean(loaded.dryRun)}, ` +
                        `requested dryRun=${Boolean(dryRun)}). Dry-run receipts can never satisfy live runs, and dry-run cannot overwrite live runs.`
                );
            }
            if (pinnedSha && loaded.pinnedSha && pinnedSha !== loaded.pinnedSha) {
                throw new Error(
                    `cannot resume run "${this.runId}": supplied --pinned-sha (${pinnedSha}) differs from stored pinnedSha (${loaded.pinnedSha})`
                );
            }
            this._expectedRevision = typeof loaded.stateRevision === 'number' ? loaded.stateRevision : 0;
            loaded.resumeCount = (loaded.resumeCount ?? 0) + 1;
            loaded.lastResumedAt = new Date().toISOString();
            this.saveState(loaded);
            return loaded;
        }

        mkdirSync(this.stepsDir, { recursive: true });
        this._expectedRevision = null;
        const initial = {
            schemaVersion: 1,
            stateRevision: 0,
            runId: this.runId,
            mode,
            line,
            pinnedSha,
            dryRun: Boolean(dryRun),
            state: RUN_STATES.PREPARING,
            createdAt: new Date().toISOString(),
            updatedAt: new Date().toISOString(),
            resumeCount: 0,
            steps: {},
        };
        this.saveState(initial);
        return initial;
    }

    assertCurrentState({ expectedApprovedSha = null, requirePassedPrepHash = null } = {}) {
        if (!existsSync(this.statePath)) {
            const err = new Error(`Concurrent state loss detected for run "${this.runId}": ${this.statePath} disappeared`);
            err.code = 'CONCURRENT_STATE_MUTATION';
            throw err;
        }
        const disk = JSON.parse(readFileSync(this.statePath, 'utf8'));
        const diskRev = typeof disk.stateRevision === 'number' ? disk.stateRevision : 0;
        if (this._expectedRevision !== null && diskRev !== this._expectedRevision) {
            const err = new Error(
                `Concurrent state mutation detected for run "${this.runId}" (expected revision ${this._expectedRevision}, disk has ${diskRev}) — aborting stale operation`
            );
            err.code = 'CONCURRENT_STATE_MUTATION';
            throw err;
        }
        if (expectedApprovedSha !== null) {
            const diskApproved = disk.approvedPrepSha ?? disk.pinnedSha ?? null;
            if (diskApproved !== expectedApprovedSha) {
                const err = new Error(
                    `Concurrent approval change detected for run "${this.runId}" (expected ${expectedApprovedSha.slice(0, 12)}, disk has ${(diskApproved ?? 'none').slice(0, 12)}) — aborting stale operation`
                );
                err.code = 'CONCURRENT_STATE_MUTATION';
                throw err;
            }
        }
        if (requirePassedPrepHash !== null) {
            const prepEntry = disk.steps?.['prep-version-and-checkpoint'];
            if (!prepEntry || prepEntry.status !== 'passed') {
                const err = new Error(
                    `Concurrent invalidation detected for run "${this.runId}": prep-version-and-checkpoint is no longer passed on disk — aborting stale operation`
                );
                err.code = 'CONCURRENT_STATE_MUTATION';
                throw err;
            }
            if (disk.recordedPrepCheckpointHash && disk.recordedPrepCheckpointHash !== requirePassedPrepHash) {
                const err = new Error(
                    `Concurrent checkpoint replacement detected for run "${this.runId}" — aborting stale operation`
                );
                err.code = 'CONCURRENT_STATE_MUTATION';
                throw err;
            }
        }
        return disk;
    }

    _saveStateUnlocked(stateObj) {
        if (this._expectedRevision !== null && existsSync(this.statePath)) {
            this.assertCurrentState();
        }
        const prevRev = typeof stateObj.stateRevision === 'number' ? stateObj.stateRevision : (this._expectedRevision ?? 0);
        stateObj.stateRevision = prevRev + 1;
        stateObj.updatedAt = new Date().toISOString();
        stateObj.receiptHash = computeCanonicalHash(stateObj, 'receiptHash');
        writeJsonAtomic(this.statePath, stateObj);
        this._expectedRevision = stateObj.stateRevision;
        return stateObj;
    }

    saveState(stateObj) {
        return this.withStateLock(() => this._saveStateUnlocked(stateObj));
    }

    saveStepReceipt(stateObj, stepName, stepResult) {
        return this.withStateLock(() => {
            if (this._expectedRevision !== null && existsSync(this.statePath)) {
                this.assertCurrentState();
            }
            // Spread stepResult FIRST, then stamp authoritative binding fields AFTER so stepResult
            // can NEVER overwrite step, runId, dryRun, or pinnedSha!
            const record = {
                ...stepResult,
                step: stepName,
                runId: stateObj.runId,
                dryRun: Boolean(stateObj.dryRun),
                pinnedSha: stateObj.pinnedSha,
                recordedAt: new Date().toISOString(),
            };
            record.receiptHash = computeCanonicalHash(record, 'receiptHash');
            writeJsonAtomic(join(this.stepsDir, `${stepName}.json`), record);

            stateObj.steps[stepName] = {
                status: record.status,
                recordedAt: record.recordedAt,
                summary: record.summary ?? '',
                receiptPath: join('steps', `${stepName}.json`),
                receiptHash: record.receiptHash,
            };
            this._saveStateUnlocked(stateObj);
            return record;
        });
    }

    loadStepReceipt(stepName, runState = null) {
        const p = join(this.stepsDir, `${stepName}.json`);
        if (!existsSync(p)) {
            // If runState indexes this step as recorded, a missing file MUST fail closed
            // (never silently return null and trigger repeat execution of a previously passed step!).
            if (runState?.steps?.[stepName]) {
                throw new Error(`indexed step receipt "${stepName}" is missing at ${p} — refusing to re-execute recorded step`);
            }
            return null;
        }
        const parsed = JSON.parse(readFileSync(p, 'utf8'));
        const expected = computeCanonicalHash(parsed, 'receiptHash');
        if (parsed.receiptHash !== expected) {
            throw new Error(`step receipt "${stepName}" failed SHA-256 integrity verification`);
        }
        // Require exact, PRESENT binding fields matching runState index, runId, dryRun, and pinnedSha!
        if (runState) {
            const indexed = runState.steps?.[stepName];
            if (!indexed || indexed.receiptHash !== parsed.receiptHash) {
                throw new Error(`step receipt "${stepName}" is not bound to current run index (hash mismatch or unindexed file)`);
            }
            if (
                typeof runState.runId !== 'string' ||
                runState.runId.length === 0 ||
                typeof parsed.runId !== 'string' ||
                parsed.runId.length === 0 ||
                parsed.runId !== runState.runId
            ) {
                throw new Error(`step receipt "${stepName}" runId ("${parsed.runId}") does not match current run "${runState.runId}"`);
            }
            if (typeof parsed.dryRun !== 'boolean' || parsed.dryRun !== Boolean(runState.dryRun)) {
                throw new Error(`step receipt "${stepName}" dryRun ("${parsed.dryRun}") does not match run dryRun=${Boolean(runState.dryRun)}`);
            }
            if (typeof parsed.pinnedSha !== 'string' || parsed.pinnedSha.length === 0 || parsed.pinnedSha !== runState.pinnedSha) {
                throw new Error(`step receipt "${stepName}" pinnedSha ("${parsed.pinnedSha}") does not match run pinnedSha "${runState.pinnedSha}"`);
            }
        }
        return parsed;
    }

    saveCheckpoint(checkpoint) {
        return this.withStateLock(() => {
            const signed = { ...checkpoint };
            signed.checkpointHash = computeCanonicalHash(signed, 'checkpointHash');
            writeJsonAtomic(this.checkpointPath, signed);
            return signed;
        });
    }

    loadCheckpoint(runState = null, prepReceipt = null) {
        if (!existsSync(this.checkpointPath)) return null;
        const parsed = JSON.parse(readFileSync(this.checkpointPath, 'utf8'));
        const expected = computeCanonicalHash(parsed, 'checkpointHash');
        if (parsed.checkpointHash !== expected) {
            throw new Error('pre-publish-checkpoint.json failed SHA-256 integrity verification');
        }
        // Bind checkpoint strictly to the originating run, line, target version, and indexed prep receipt!
        if (runState) {
            if (parsed.line !== runState.line) {
                throw new Error(`checkpoint line ("${parsed.line}") does not match run line ("${runState.line}")`);
            }
            if (runState.target?.targetVersion && parsed.targetVersion !== runState.target.targetVersion) {
                throw new Error(
                    `checkpoint targetVersion ("${parsed.targetVersion}") does not match run target ("${runState.target.targetVersion}")`
                );
            }
            const allowImportedPrivate = Boolean(prepReceipt?.importedPrivateCheckpoint);
            if (!allowImportedPrivate && parsed.runId !== runState.runId) {
                throw new Error(`checkpoint runId ("${parsed.runId}") does not match current run ("${runState.runId}")`);
            }
            if (runState.recordedPrepCheckpointHash) {
                if (parsed.checkpointHash !== runState.recordedPrepCheckpointHash) {
                    throw new Error(
                        `checkpoint hash (${parsed.checkpointHash}) does not match authoritative recordedPrepCheckpointHash (${runState.recordedPrepCheckpointHash})`
                    );
                }
                if (prepReceipt?.checkpointHash && prepReceipt.checkpointHash !== runState.recordedPrepCheckpointHash) {
                    throw new Error(
                        `indexed prep receipt hash (${prepReceipt.checkpointHash}) does not match authoritative recordedPrepCheckpointHash (${runState.recordedPrepCheckpointHash})`
                    );
                }
            }
            if (runState.recordedPrepReleaseSha) {
                if (parsed.releaseSha !== runState.recordedPrepReleaseSha) {
                    throw new Error(
                        `checkpoint releaseSha (${parsed.releaseSha}) does not match authoritative recordedPrepReleaseSha (${runState.recordedPrepReleaseSha})`
                    );
                }
                if (prepReceipt?.releaseSha && prepReceipt.releaseSha !== runState.recordedPrepReleaseSha) {
                    throw new Error(
                        `indexed prep receipt releaseSha (${prepReceipt.releaseSha}) does not match authoritative recordedPrepReleaseSha (${runState.recordedPrepReleaseSha})`
                    );
                }
            }
            if (prepReceipt) {
                if (prepReceipt.checkpointHash && parsed.checkpointHash !== prepReceipt.checkpointHash) {
                    throw new Error(
                        `checkpoint hash (${parsed.checkpointHash}) does not match indexed prep receipt (${prepReceipt.checkpointHash})`
                    );
                }
                if (prepReceipt.releaseSha && parsed.releaseSha !== prepReceipt.releaseSha) {
                    throw new Error(
                        `checkpoint releaseSha (${parsed.releaseSha}) does not match indexed prep receipt (${prepReceipt.releaseSha})`
                    );
                }
                if (prepReceipt.postPublishDirectReconcile || prepReceipt.importedPrivateCheckpoint) {
                    if (prepReceipt.approvedPrepSha && parsed.releaseSha && prepReceipt.approvedPrepSha !== parsed.releaseSha) {
                        throw new Error(
                            `post-embargo prep receipt approval (${prepReceipt.approvedPrepSha.slice(0, 12)}) does not match checkpoint releaseSha (${parsed.releaseSha.slice(0, 12)}) — refusing inconsistent private receipt`
                        );
                    }
                    const effectiveRunApproval = runState.approvedPrepSha ?? runState.pinnedSha ?? null;
                    if (effectiveRunApproval && parsed.releaseSha && effectiveRunApproval !== parsed.releaseSha) {
                        throw new Error(
                            `run approval (${effectiveRunApproval.slice(0, 12)}) does not match post-embargo checkpoint releaseSha (${parsed.releaseSha.slice(0, 12)}) — refusing inconsistent private receipt`
                        );
                    }
                }
            }
        }
        return parsed;
    }
}
