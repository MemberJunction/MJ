/**
 * D55: an item marked Approved with no fingerprint on record is treated as approved, and the server
 * records its fingerprint the first time it evaluates it. A mismatched fingerprint is still `Stale`;
 * only a missing one is covered, and a row from which field-level security left the key out fails closed.
 */
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { MJGlobal } from '@memberjunction/global';
import {
    ApprovalStateOf,
    ComputeComponentFingerprintAsync,
    ComputeDashboardFingerprintAsync,
    ComputeQueryFingerprintAsync,
    ComputeUserViewFingerprintAsync,
    IsApprovedFingerprintMissing,
    IsFingerprintRecordedAfterApproval,
    MarkFingerprintRecordedAfterApproval,
    StoredFingerprintHash,
} from '../custom/approvals';
import {
    BaseCanonFingerprintRecorder,
    CanonFingerprintRecording,
    ComponentCanonMemberAdapter,
    DashboardCanonMemberAdapter,
    LoadCoreCanonMemberAdapters,
    QueryCanonMemberAdapter,
    UserViewCanonMemberAdapter,
    type BaseCanonMemberAdapter,
    type CanonFingerprintRecordRequest,
    type CanonMemberEvaluationContext,
} from '../graph';
import type { FakeRow } from './graph/graphTestFixtures';

const NO_QUERY_ROWS: CanonMemberEvaluationContext = { QueryRows: { Parameters: [], SQLs: [] } };

interface FingerprintedKindCase {
    Kind: string;
    Adapter: BaseCanonMemberAdapter;
    Row: FakeRow;
    Fingerprint: () => Promise<string>;
    Ctx?: CanonMemberEvaluationContext;
}

const QUERY_SQL = "SELECT COUNT(*) FROM vwInvoices WHERE Status = 'Open'";
const COMPONENT_SPEC = JSON.stringify({ name: 'RevenueCard', version: '1.0.0' });
const VIEW_WHERE = "Status = 'Open'";
const DASHBOARD_UI = JSON.stringify({ layout: 'grid', widgets: ['kpi-ar'] });

function kindCases(): FingerprintedKindCase[] {
    return [
        {
            Kind: 'MJ: Queries',
            Adapter: new QueryCanonMemberAdapter(),
            Row: {
                ID: '11111111-1111-4111-8111-111111111501',
                Name: 'AR Aging',
                Status: 'Approved',
                ApprovedAt: '2026-11-01T12:00:00.000Z',
                ApprovedByUserID: 'u-approver',
                SQL: QUERY_SQL,
                UsesTemplate: false,
                ExternalDataSourceID: null,
            },
            Fingerprint: () => ComputeQueryFingerprintAsync({ SQL: QUERY_SQL, UsesTemplate: false, ExternalDataSourceID: null }, { Parameters: [], SQLs: [] }),
            Ctx: NO_QUERY_ROWS,
        },
        {
            Kind: 'MJ: Components',
            Adapter: new ComponentCanonMemberAdapter(),
            Row: {
                Name: 'RevenueCard',
                Title: 'Revenue Card',
                Status: 'Published',
                ApprovalStatus: 'Approved',
                ApprovedAt: '2026-11-01T12:00:00.000Z',
                ApprovedByUserID: 'u-approver',
                Specification: COMPONENT_SPEC,
                Version: '1.0.0',
            },
            Fingerprint: () => ComputeComponentFingerprintAsync({ Specification: COMPONENT_SPEC, Version: '1.0.0' }),
        },
        {
            Kind: 'MJ: User Views',
            Adapter: new UserViewCanonMemberAdapter(),
            Row: {
                Name: 'Open Invoices',
                ApprovalStatus: 'Approved',
                ApprovedAt: '2026-11-01T12:00:00.000Z',
                ApprovedByUserID: 'u-approver',
                EntityID: '22222222-2222-4222-8222-222222222299',
                WhereClause: VIEW_WHERE,
                CustomWhereClause: false,
                SmartFilterWhereClause: null,
                Properties: null,
                DisplayState: null,
            },
            Fingerprint: () =>
                ComputeUserViewFingerprintAsync({
                    EntityID: '22222222-2222-4222-8222-222222222299',
                    WhereClause: VIEW_WHERE,
                    CustomWhereClause: false,
                    SmartFilterWhereClause: null,
                    Properties: null,
                }),
        },
        {
            Kind: 'MJ: Dashboards',
            Adapter: new DashboardCanonMemberAdapter(),
            Row: {
                Name: 'Finance Overview',
                ApprovalStatus: 'Approved',
                ApprovedAt: '2026-11-01T12:00:00.000Z',
                ApprovedByUserID: 'u-approver',
                Type: 'Config',
                UIConfigDetails: DASHBOARD_UI,
                Code: null,
                DriverClass: null,
            },
            Fingerprint: () => ComputeDashboardFingerprintAsync({ Type: 'Config', UIConfigDetails: DASHBOARD_UI, Code: null, DriverClass: null }),
        },
    ];
}

describe('D55: approved with no fingerprint on record', () => {
    beforeEach(() => {
        LoadCoreCanonMemberAdapters();
    });

    for (const c of kindCases()) {
        describe(c.Kind, () => {
            it('evaluates Approved with no fingerprint, and flags it for the server to record', async () => {
                const evaluation = await c.Adapter.Evaluate({ ...c.Row, ApprovedFingerprint: null }, c.Ctx);
                expect(evaluation.State).toBe('Approved');
                expect(evaluation.FingerprintNotRecorded).toBe(true);
                expect(evaluation.ApprovedByUserID).toBe('u-approver');
                expect((await c.Adapter.Evaluate({ ...c.Row, ApprovedFingerprint: '   ' }, c.Ctx)).State).toBe('Approved');
            });

            it('stays Stale with a mismatched fingerprint, recorded at approval or after it', async () => {
                const mismatched = await c.Adapter.Evaluate({ ...c.Row, ApprovedFingerprint: 'not-the-current-fingerprint' }, c.Ctx);
                expect(mismatched.State).toBe('Stale');
                expect(mismatched.FingerprintNotRecorded).toBeUndefined();
                const markedMismatch = await c.Adapter.Evaluate(
                    { ...c.Row, ApprovedFingerprint: MarkFingerprintRecordedAfterApproval('not-the-current-fingerprint') },
                    c.Ctx,
                );
                expect(markedMismatch.State).toBe('Stale');
            });

            it('fails closed (Stale) when field-level security left the ApprovedFingerprint key out of the row', async () => {
                const evaluation = await c.Adapter.Evaluate({ ...c.Row }, c.Ctx);
                expect(evaluation.State).toBe('Stale');
                expect(evaluation.FingerprintNotRecorded).toBeUndefined();
            });

            it('is Approved once the server has recorded the fingerprint, and Stale after an edit', async () => {
                const recorded = MarkFingerprintRecordedAfterApproval(await c.Fingerprint());
                const evaluation = await c.Adapter.Evaluate({ ...c.Row, ApprovedFingerprint: recorded }, c.Ctx);
                expect(evaluation.State).toBe('Approved');
                expect(evaluation.FingerprintNotRecorded).toBeUndefined();
            });
        });
    }

    it('an edit after the server recorded the fingerprint makes a query Stale', async () => {
        const [queryCase] = kindCases();
        const recorded = MarkFingerprintRecordedAfterApproval(await queryCase.Fingerprint());
        const edited = await queryCase.Adapter.Evaluate({ ...queryCase.Row, ApprovedFingerprint: recorded, SQL: 'SELECT 1' }, queryCase.Ctx);
        expect(edited.State).toBe('Stale');
    });
});

describe('D55 fingerprint marker helpers', () => {
    it('marks, detects and strips a fingerprint recorded after the approval', () => {
        const marked = MarkFingerprintRecordedAfterApproval('abc123');
        expect(IsFingerprintRecordedAfterApproval(marked)).toBe(true);
        expect(IsFingerprintRecordedAfterApproval('abc123')).toBe(false);
        expect(StoredFingerprintHash(marked)).toBe('abc123');
        expect(StoredFingerprintHash('abc123')).toBe('abc123');
        expect(StoredFingerprintHash(null)).toBeNull();
        expect(IsApprovedFingerprintMissing(null)).toBe(true);
        expect(IsApprovedFingerprintMissing('')).toBe(true);
        expect(IsApprovedFingerprintMissing(marked)).toBe(false);
    });

    it('ApprovalStateOf compares a recorded-after fingerprint by its hash, and leaves a missing one Stale', () => {
        expect(ApprovalStateOf({ Status: 'Approved', ApprovedFingerprint: MarkFingerprintRecordedAfterApproval('abc') }, 'abc')).toBe('Current');
        expect(ApprovalStateOf({ Status: 'Approved', ApprovedFingerprint: MarkFingerprintRecordedAfterApproval('abc') }, 'xyz')).toBe('Stale');
        expect(ApprovalStateOf({ Status: 'Approved', ApprovedFingerprint: null }, 'abc')).toBe('Stale');
        expect(ApprovalStateOf({ Status: 'Pending', ApprovedFingerprint: 'abc' }, 'abc')).toBe('NotApproved');
    });
});

describe('D55 CanonFingerprintRecording', () => {
    const calls: CanonFingerprintRecordRequest[] = [];
    let behaviour: 'succeed' | 'fail' | 'false' = 'succeed';
    let release: (() => void) | null = null;

    class TestRecorder extends BaseCanonFingerprintRecorder {
        public override async RecordMissingFingerprint(request: CanonFingerprintRecordRequest): Promise<boolean> {
            calls.push(request);
            await new Promise<void>((resolve) => {
                release = resolve;
                setTimeout(resolve, 5);
            });
            if (behaviour === 'fail') {
                throw new Error('write failed');
            }
            if (behaviour === 'false') {
                return false;
            }
            return true;
        }
    }

    beforeEach(() => {
        calls.length = 0;
        behaviour = 'succeed';
        release = null;
        MJGlobal.Instance.ClassFactory.Register(BaseCanonFingerprintRecorder, TestRecorder);
        CanonFingerprintRecording.Instance.Reset();
    });

    const flagged = { State: 'Approved' as const, IsFingerprinted: true, FingerprintNotRecorded: true };
    const queryId = 'AAAAAAAA-0000-4000-8000-000000000551';

    it('starts one write for two evaluations at once, and none once recorded', async () => {
        CanonFingerprintRecording.Instance.RequestIfNeeded(flagged, 'MJ: Queries', queryId);
        CanonFingerprintRecording.Instance.RequestIfNeeded(flagged, 'MJ: Queries', queryId.toLowerCase());
        await CanonFingerprintRecording.Instance.WhenIdle();
        expect(calls).toHaveLength(1);
        expect(calls[0]).toMatchObject({ EntityName: 'MJ: Queries', RecordID: queryId });

        CanonFingerprintRecording.Instance.RequestIfNeeded(flagged, 'MJ: Queries', queryId);
        await CanonFingerprintRecording.Instance.WhenIdle();
        expect(calls).toHaveLength(1);
    });

    it('does nothing for an evaluation that is not flagged', async () => {
        CanonFingerprintRecording.Instance.RequestIfNeeded({ State: 'Approved', IsFingerprinted: true }, 'MJ: Queries', queryId);
        CanonFingerprintRecording.Instance.RequestIfNeeded({ State: 'Stale', IsFingerprinted: true }, 'MJ: Queries', queryId);
        CanonFingerprintRecording.Instance.RequestIfNeeded(null, 'MJ: Queries', queryId);
        await CanonFingerprintRecording.Instance.WhenIdle();
        expect(calls).toHaveLength(0);
    });

    it('a failed write does not throw and is tried again on the next evaluation', async () => {
        const logSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
        try {
            behaviour = 'fail';
            CanonFingerprintRecording.Instance.RequestIfNeeded(flagged, 'MJ: Dashboards', queryId);
            await CanonFingerprintRecording.Instance.WhenIdle();
            expect(calls).toHaveLength(1);

            behaviour = 'succeed';
            CanonFingerprintRecording.Instance.RequestIfNeeded(flagged, 'MJ: Dashboards', queryId);
            await CanonFingerprintRecording.Instance.WhenIdle();
            expect(calls).toHaveLength(2);
            expect(release).not.toBeNull();
        } finally {
            logSpy.mockRestore();
        }
    });

    it('D55/1.1: a write returning false is not marked done and is retried on the next evaluation', async () => {
        behaviour = 'false';
        CanonFingerprintRecording.Instance.RequestIfNeeded(flagged, 'MJ: User Views', queryId);
        await CanonFingerprintRecording.Instance.WhenIdle();
        expect(calls).toHaveLength(1);

        behaviour = 'succeed';
        CanonFingerprintRecording.Instance.RequestIfNeeded(flagged, 'MJ: User Views', queryId);
        await CanonFingerprintRecording.Instance.WhenIdle();
        expect(calls).toHaveLength(2);
    });

    it('D55/1.1: does not cache a missing recorder for the lifetime of the process', async () => {
        const tryCreateSpy = vi
            .spyOn(MJGlobal.Instance.ClassFactory, 'TryCreateInstance')
            .mockReturnValueOnce({ Resolved: false, Instance: undefined } as ReturnType<typeof MJGlobal.Instance.ClassFactory.TryCreateInstance>);
        try {
            CanonFingerprintRecording.Instance.RequestIfNeeded(flagged, 'MJ: Queries', queryId);
            await CanonFingerprintRecording.Instance.WhenIdle();
            expect(calls).toHaveLength(0);

            // Once a recorder becomes available later in the same process, the next call resolves it.
            CanonFingerprintRecording.Instance.RequestIfNeeded(flagged, 'MJ: Queries', queryId);
            await CanonFingerprintRecording.Instance.WhenIdle();
            expect(calls).toHaveLength(1);
        } finally {
            tryCreateSpy.mockRestore();
        }
    });

    it('RecordMissingFingerprintAsync awaits completion, coalesces concurrent requests, and returns write status', async () => {
        const [first, second] = await Promise.all([
            CanonFingerprintRecording.Instance.RecordMissingFingerprintAsync('MJ: Queries', queryId),
            CanonFingerprintRecording.Instance.RecordMissingFingerprintAsync('MJ: Queries', queryId.toLowerCase()),
        ]);
        expect(first).toBe(true);
        expect(second).toBe(true);
        expect(calls).toHaveLength(1);

        // Once recorded, subsequent calls short-circuit to true without re-writing.
        expect(await CanonFingerprintRecording.Instance.RecordMissingFingerprintAsync('MJ: Queries', queryId)).toBe(true);
        expect(calls).toHaveLength(1);
    });
});
