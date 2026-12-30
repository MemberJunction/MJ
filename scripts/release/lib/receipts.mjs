/**
 * Deterministic Resumable JSON Receipt Store.
 *
 * Enforces strict resume invariants (H5):
 *   - SHA-256 canonical integrity check on run-state, step receipts, and checkpoint
 *   - Refuses to resume across dryRun <-> live boundaries (dry-run receipts can NEVER satisfy
 *     a live run, and `--dry-run --resume <live-id>` can NEVER overwrite a live receipt!)
 *   - Refuses to resume with mismatched mode, line, or explicitly supplied `--pinned-sha`
 *
 * Pure Node.js stdlib.
 */

import crypto from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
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
    // R2-H7: Never embed release mode (e.g. `lts-cyber-fast-track`) in run IDs so public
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
            loaded.resumeCount = (loaded.resumeCount ?? 0) + 1;
            loaded.lastResumedAt = new Date().toISOString();
            this.saveState(loaded);
            return loaded;
        }

        mkdirSync(this.stepsDir, { recursive: true });
        const initial = {
            schemaVersion: 1,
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

    saveState(stateObj) {
        stateObj.updatedAt = new Date().toISOString();
        stateObj.receiptHash = computeCanonicalHash(stateObj, 'receiptHash');
        writeJsonAtomic(this.statePath, stateObj);
        return stateObj;
    }

    saveStepReceipt(stateObj, stepName, stepResult) {
        // A-M5: Spread stepResult FIRST, then stamp authoritative binding fields AFTER so stepResult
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
        this.saveState(stateObj);
        return record;
    }

    loadStepReceipt(stepName, runState = null) {
        const p = join(this.stepsDir, `${stepName}.json`);
        if (!existsSync(p)) {
            // A-M5: If runState indexes this step as recorded, a missing file MUST fail closed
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
        // A-M5: Require exact, PRESENT binding fields matching runState index, runId, dryRun, and pinnedSha!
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
        const signed = { ...checkpoint };
        signed.checkpointHash = computeCanonicalHash(signed, 'checkpointHash');
        writeJsonAtomic(this.checkpointPath, signed);
        return signed;
    }

    loadCheckpoint(runState = null, prepReceipt = null) {
        if (!existsSync(this.checkpointPath)) return null;
        const parsed = JSON.parse(readFileSync(this.checkpointPath, 'utf8'));
        const expected = computeCanonicalHash(parsed, 'checkpointHash');
        if (parsed.checkpointHash !== expected) {
            throw new Error('pre-publish-checkpoint.json failed SHA-256 integrity verification');
        }
        // A-H4: Bind checkpoint strictly to the originating run, line, target version, and indexed prep receipt!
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
            }
        }
        return parsed;
    }
}
