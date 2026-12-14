/**
 * D55: the server records the fingerprint of an item that is Approved with none on record, through the
 * entity's server class, inside the recording operation only. It never invents or changes the approver
 * or the approval time, never trusts a value passed in, and leaves an item approved since alone.
 */
import { describe, it, expect, vi } from 'vitest';
import { ServerOperationScopeManager, type BaseEntity, type EntitySaveOptions, type RunViewParams } from '@memberjunction/core';
import { CANON_RECORD_APPROVED_FINGERPRINT_OPERATION, MarkFingerprintRecordedAfterApproval } from '@memberjunction/core-entities';
import { RecordedFingerprintWriteOptions, RecordMissingApprovedFingerprintAsync, type ApprovalColumns } from '../custom/approvalStamp';

const SYSTEM_USER = { ID: 'aaaaaaaa-0000-4000-8000-000000000055' };
const APPROVED_AT = new Date('2026-09-01T10:00:00.000Z');

interface StoredRow {
    ApprovalStatus: string;
    ApprovedByUserID: string | null;
    ApprovedAt: Date | null;
    ApprovedFingerprint: string | null;
}

function record(opts: { stored: StoredRow; dirty?: boolean; isSaved?: boolean }) {
    const views: RunViewParams[] = [];
    const rec = {
        ApprovedByUserID: opts.stored.ApprovedByUserID,
        ApprovedAt: opts.stored.ApprovedAt,
        ApprovedFingerprint: opts.stored.ApprovedFingerprint,
        IsSaved: opts.isSaved ?? true,
        Dirty: opts.dirty ?? false,
        ContextCurrentUser: SYSTEM_USER,
        EntityInfo: { Name: 'MJ: Dashboards' },
        PrimaryKey: { ToWhereClause: () => "ID='d-55'", ToString: () => 'ID=d-55' },
        RunViewProviderToUse: {
            RunView: vi.fn(async (params: RunViewParams) => {
                views.push(params);
                return { Success: true, Results: [opts.stored], ErrorMessage: '' };
            }),
        },
    };
    return { rec: rec as unknown as BaseEntity & ApprovalColumns, views };
}

function inRecordingScope<T>(fn: () => Promise<T>, entityName = 'MJ: Dashboards'): Promise<T> {
    return ServerOperationScopeManager.Instance.RunWithAuthority(
        { operationKey: CANON_RECORD_APPROVED_FINGERPRINT_OPERATION, source: 'ServerEngine', allowedEntities: [entityName], userId: SYSTEM_USER.ID },
        fn,
    );
}

const approvedWithoutFingerprint: StoredRow = { ApprovalStatus: 'Approved', ApprovedByUserID: 'original-approver', ApprovedAt: APPROVED_AT, ApprovedFingerprint: null };

describe('RecordMissingApprovedFingerprintAsync (D55)', () => {
    it('records the fingerprint of the stored definition, marked as recorded after the approval, and keeps the approver and time', async () => {
        const { rec } = record({ stored: approvedWithoutFingerprint });
        const write = vi.fn(async () => true);
        const written = await inRecordingScope(() => RecordMissingApprovedFingerprintAsync(rec, 'ApprovalStatus', async () => 'fp-current', write));
        expect(written).toBe(true);
        expect(write).toHaveBeenCalledTimes(1);
        expect(rec.ApprovedFingerprint).toBe(MarkFingerprintRecordedAfterApproval('fp-current'));
        expect(rec.ApprovedByUserID).toBe('original-approver');
        expect(rec.ApprovedAt).toEqual(APPROVED_AT);
    });

    it('writes nothing outside the recording operation (a client save never reaches it)', async () => {
        const { rec } = record({ stored: approvedWithoutFingerprint });
        const write = vi.fn(async () => true);
        expect(await RecordMissingApprovedFingerprintAsync(rec, 'ApprovalStatus', async () => 'fp-current', write)).toBe(false);
        expect(await inRecordingScope(() => RecordMissingApprovedFingerprintAsync(rec, 'ApprovalStatus', async () => 'fp-current', write), 'MJ: Queries')).toBe(false);
        expect(write).not.toHaveBeenCalled();
        expect(rec.ApprovedFingerprint).toBeNull();
    });

    it('leaves alone an item whose stored fingerprint is already on record, or that is no longer Approved', async () => {
        for (const stored of [
            { ...approvedWithoutFingerprint, ApprovedFingerprint: 'fp-recorded-by-another-evaluation' },
            { ...approvedWithoutFingerprint, ApprovedFingerprint: MarkFingerprintRecordedAfterApproval('fp-earlier') },
            { ...approvedWithoutFingerprint, ApprovalStatus: 'Pending' },
        ]) {
            const { rec } = record({ stored });
            const write = vi.fn(async () => true);
            expect(await inRecordingScope(() => RecordMissingApprovedFingerprintAsync(rec, 'ApprovalStatus', async () => 'fp-current', write))).toBe(false);
            expect(write).not.toHaveBeenCalled();
        }
    });

    it('never records over unsaved edits or on an unsaved record', async () => {
        for (const opts of [{ dirty: true }, { isSaved: false }]) {
            const { rec, views } = record({ stored: approvedWithoutFingerprint, ...opts });
            const write = vi.fn(async () => true);
            expect(await inRecordingScope(() => RecordMissingApprovedFingerprintAsync(rec, 'ApprovalStatus', async () => 'fp-current', write))).toBe(false);
            expect(write).not.toHaveBeenCalled();
            expect(views).toHaveLength(0);
        }
    });

    it('reports a failed write without throwing, so the item stays approved and is tried again', async () => {
        const { rec } = record({ stored: approvedWithoutFingerprint });
        const write = vi.fn(async () => false);
        expect(await inRecordingScope(() => RecordMissingApprovedFingerprintAsync(rec, 'ApprovalStatus', async () => 'fp-current', write))).toBe(false);
        expect(write).toHaveBeenCalledTimes(1);
    });

    describe('Finding 74: the write is conditional on no fingerprint being on record at the moment of the write', () => {
        it('asks the provider for its locked concurrency check against a baseline of "no fingerprint"', () => {
            const options = RecordedFingerprintWriteOptions();
            expect(options.ConcurrencyCheck).toBe('enforce');
            expect(options.ConcurrencyBaseline).toEqual({ ApprovedFingerprint: null });
        });

        /**
         * The stored row, and a write that behaves the way the provider's locked concurrency check does:
         * under the save's row lock, a stored value that differs from the baseline refuses the write.
         */
        function lockedStore(initial: StoredRow) {
            const stored: StoredRow = { ...initial };
            const { rec } = record({ stored });
            const write = vi.fn(async (options: EntitySaveOptions) => {
                const baseline = options.ConcurrencyBaseline ?? {};
                if (options.ConcurrencyCheck === 'enforce' && 'ApprovedFingerprint' in baseline && stored.ApprovedFingerprint !== baseline.ApprovedFingerprint) {
                    return false;
                }
                stored.ApprovedFingerprint = rec.ApprovedFingerprint;
                return true;
            });
            return { stored, rec, write };
        }

        it('an evaluation that read "no fingerprint" never overwrites the pre-edit fingerprint a child edit recorded meanwhile', async () => {
            const { stored, rec, write } = lockedStore(approvedWithoutFingerprint);
            const childRecorded = MarkFingerprintRecordedAfterApproval('fp-pre-edit');
            let release!: () => void;
            const held = new Promise<void>((resolve) => { release = resolve; });
            let computing!: () => void;
            const computeStarted = new Promise<void>((resolve) => { computing = resolve; });
            // The evaluation reads the stored row ("no fingerprint"), then computes, held open.
            const evaluation = inRecordingScope(() =>
                RecordMissingApprovedFingerprintAsync(rec, 'ApprovalStatus', async () => {
                    computing();
                    await held;
                    // By now the child edit below has changed the definition, so this is the EDITED one.
                    return 'fp-edited-definition';
                }, write),
            );
            await computeStarted;
            // Meanwhile a client's child edit records the pre-edit fingerprint, then writes its row.
            stored.ApprovedFingerprint = childRecorded;
            release();
            expect(await evaluation).toBe(false);
            expect(write).toHaveBeenCalledTimes(1);
            expect(stored.ApprovedFingerprint).toBe(childRecorded);
        });

        it('positive control: with nothing recorded meanwhile, the same evaluation writes its fingerprint', async () => {
            const { stored, rec, write } = lockedStore(approvedWithoutFingerprint);
            let release!: () => void;
            const held = new Promise<void>((resolve) => { release = resolve; });
            const evaluation = inRecordingScope(() =>
                RecordMissingApprovedFingerprintAsync(rec, 'ApprovalStatus', async () => {
                    await held;
                    return 'fp-current';
                }, write),
            );
            release();
            expect(await evaluation).toBe(true);
            expect(stored.ApprovedFingerprint).toBe(MarkFingerprintRecordedAfterApproval('fp-current'));
        });
    });
});

