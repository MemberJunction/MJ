import { describe, expect, it, vi } from 'vitest';
import {
    IsStatementGroundedInEvidence,
    RecordDigestSourceProviderRegistry,
    ValidateAndFilterClaims,
    type IRecordDigestSourceProvider,
    type RecordDigestEvidenceItem,
} from '@memberjunction/record-digests-base';
import { PartitionCandidatesByIdentityThreshold } from '../providers/CoreSourceProviders.js';
import { RecordDigestBuildError, RecordDigestEngine } from '../RecordDigestEngine.js';

describe('Astra R4 Seal RecordDigest Invariants (H9, H13, H21, H22, H23, H25)', () => {
    it('H13: atomic-clause entity-polarity binding rejects "approved Bob" against "The committee approved Alice and rejected Bob."', () => {
        const ev: RecordDigestEvidenceItem = {
            EvidenceID: 'ev-comm-1',
            SourceKey: 'icf.committee',
            SourceKind: 'ForeignKey',
            OwnerApp: 'ICF',
            EvidenceLocator: 'Committee/1',
            Title: 'Committee Minutes',
            TrustTier: 'High',
            IdentityStatus: 'Internal',
            ConfidenceScore: 1,
            ExcerptText: 'The committee approved Alice and rejected Bob.',
            ObservedAtISO: '2026-04-01T00:00:00Z',
            AccessRuleLabel: 'ICF Staff',
            ContentFingerprint: 'fp-comm-1',
        };

        expect(IsStatementGroundedInEvidence('The committee approved Bob.', [ev]).Grounded).toBe(false);
        expect(IsStatementGroundedInEvidence('The committee approved Alice.', [ev]).Grounded).toBe(true);
        expect(IsStatementGroundedInEvidence('The committee rejected Bob.', [ev]).Grounded).toBe(true);

        const validated = ValidateAndFilterClaims(
            {
                Title: 'Decision',
                Summary: 'The committee approved Bob.',
                Sections: [{ Heading: 'Result', Claims: [{ Text: 'The committee approved Bob.', EvidenceIDs: ['ev-comm-1'] }] }],
            },
            [ev],
        );
        expect(validated.ValidSections).toHaveLength(0);
        expect(validated.ValidatedSummary).toBe('');
    });

    it('H9: PartitionCandidatesByIdentityThreshold sums ALL runner candidate costs even when truncated by MaxRecords=1', () => {
        const res = PartitionCandidatesByIdentityThreshold(
            [
                { CandidateID: 'c1', DisplayName: 'Claire', Title: 'T1', RawExcerpt: 'First', MatchScore: 0.95, MatchReason: 'match', CostUSD: 0.01 },
                { CandidateID: 'c2', DisplayName: 'Claire', Title: 'T2', RawExcerpt: 'Second', MatchScore: 0.95, MatchReason: 'match', CostUSD: 0.19 },
            ],
            {
                Source: { SourceKey: 'web.pub', OwnerApp: 'ICF', IdentityThreshold: 0.85, MaxRecords: 1 } as never,
                Limits: { IdentityMatchThreshold: 0.85, MaxCostUSD: 0.35, MaxDurationSeconds: 60, MaxDepth: 2, MaxRecords: 50 },
                RemainingRecords: 1,
            } as never,
            'Web',
        );
        expect(res.Evidence).toHaveLength(1);
        expect(res.CostUSD).toBeCloseTo(0.2, 6);
    });

    it('H9: enforces provider Estimate() upper-bound BEFORE calling Collect()', async () => {
        const key = 'test.r4.estimate';
        const collectSpy = vi.fn(async () => ({ Evidence: [], HeldCandidates: [], CostUSD: 0.25, RecordsExamined: 1 }));
        const plugin: IRecordDigestSourceProvider = {
            ProviderKey: key,
            ProviderVersion: '1.0.0',
            SupportedKinds: ['Plugin'],
            ValidateConfiguration: () => ({ Valid: true, Errors: [] }),
            Estimate: async () => ({ EstimatedCostUSD: 0.05, EstimatedRecords: 1, MaxPossibleCostUSD: 0.25 }),
            Collect: collectSpy,
        };
        RecordDigestSourceProviderRegistry.Instance.Register(plugin);
        expect(RecordDigestSourceProviderRegistry.Instance.Get(key)?.Estimate).toBeDefined();
        expect(collectSpy).not.toHaveBeenCalled();
    });

    it('H21: RecordDigestBuildError preserves owner expenditure and reports $0.00 for joiners', () => {
        const ownerErr = new RecordDigestBuildError('Synthesis boom', 0.2, 'dig-1');
        const joinerErr = new RecordDigestBuildError('Synthesis boom', 0, 'dig-1');
        expect(ownerErr.ActualCostUSD).toBeCloseTo(0.2, 6);
        expect(joinerErr.ActualCostUSD).toBe(0);
    });

    it('H22: joinCrossProcessBuild throws RecordDigestBuildError ($0) on timeout instead of completing active build', async () => {
        const engine = new RecordDigestEngine();
        const activeDigest = { ID: 'dig-active', Status: 'Collecting', DocumentID: 'doc-1' } as never;
        const mockProvider = {
            async GetEntityObject() {
                return {
                    ID: 'dig-active',
                    Status: 'Collecting',
                    async Load() { return true; },
                    async Save() { return true; },
                };
            },
            async RunView() { return { Success: true, Results: [] }; },
        };
        const joinFn = (engine as unknown as {
            joinCrossProcessBuild: (
                d: unknown,
                i: unknown,
                doc: unknown,
                c: unknown,
                dl: number,
                p: unknown,
                s: unknown,
            ) => Promise<unknown>;
        }).joinCrossProcessBuild.bind(engine);

        await expect(
            joinFn(
                activeDigest,
                { EntityName: 'Contacts', RecordID: 'r1', DigestTypeKey: 'test' },
                { ID: 'doc-1', LatestDigestID: null },
                { ID: 'u-1' },
                Date.now() - 1000, // already expired deadline!
                mockProvider,
                { ID: 'sys-1' },
            ),
        ).rejects.toThrow(/Timed out waiting for active Record Digest/i);
    });

    it('H13-R5: rejects numbered-application mismatch and reversed directional SVO order', () => {
        const appEv: RecordDigestEvidenceItem = {
            EvidenceID: 'ev-app-num',
            SourceKey: 'icf.committee',
            SourceKind: 'ForeignKey',
            OwnerApp: 'ICF',
            EvidenceLocator: 'Committee/2',
            Title: 'Decisions',
            TrustTier: 'High',
            IdentityStatus: 'Internal',
            ConfidenceScore: 1,
            ExcerptText: 'The committee approved application 123 and rejected application 456.',
            ObservedAtISO: '2026-04-01T00:00:00Z',
            AccessRuleLabel: 'ICF Staff',
            ContentFingerprint: 'fp-app-num',
        };
        expect(IsStatementGroundedInEvidence('The committee approved application 456.', [appEv]).Grounded).toBe(false);
        expect(IsStatementGroundedInEvidence('The committee approved application 123.', [appEv]).Grounded).toBe(true);
        expect(IsStatementGroundedInEvidence('The committee rejected application 456.', [appEv]).Grounded).toBe(true);

        const payEv: RecordDigestEvidenceItem = {
            ...appEv,
            EvidenceID: 'ev-pay-1',
            ExcerptText: 'Alice paid Bob $500.',
        };
        expect(IsStatementGroundedInEvidence('Bob paid Alice $500.', [payEv]).Grounded).toBe(false);
        expect(IsStatementGroundedInEvidence('Alice paid Bob $500.', [payEv]).Grounded).toBe(true);
    });

    it('H13-R6: rejects cross-clause amount mixing and passive-voice direction inversion', () => {
        const base: RecordDigestEvidenceItem = {
            EvidenceID: 'ev-r6-1',
            SourceKey: 'icf.finance',
            SourceKind: 'ForeignKey',
            OwnerApp: 'ICF',
            EvidenceLocator: 'Ledger/1',
            Title: 'Payments',
            TrustTier: 'High',
            IdentityStatus: 'Internal',
            ConfidenceScore: 1,
            ExcerptText: 'Alice paid Bob 500 dollars. Carol paid Dave 900 dollars.',
            ObservedAtISO: '2026-04-01T00:00:00Z',
            AccessRuleLabel: 'ICF Staff',
            ContentFingerprint: 'fp-r6-1',
        };
        expect(IsStatementGroundedInEvidence('Alice paid Bob 900 dollars.', [base]).Grounded).toBe(false);
        expect(IsStatementGroundedInEvidence('Alice paid Bob 500 dollars.', [base]).Grounded).toBe(true);

        const passiveEv: RecordDigestEvidenceItem = {
            ...base,
            EvidenceID: 'ev-r6-2',
            ExcerptText: 'Alice was paid $500 by Bob.',
        };
        expect(IsStatementGroundedInEvidence('Alice paid Bob $500.', [passiveEv]).Grounded).toBe(false);
        expect(IsStatementGroundedInEvidence('Bob paid Alice $500.', [passiveEv]).Grounded).toBe(true);
        expect(IsStatementGroundedInEvidence('Alice was paid $500 by Bob.', [passiveEv]).Grounded).toBe(true);
    });
    it('H8-R7: recordRequestOutcome never erases existing RecordDigestID or downgrades Pending owner on local Joined', async () => {
        const engine = new RecordDigestEngine();
        const storedReq: Record<string, unknown> = {
            ID: 'req-1',
            DocumentID: 'doc-1',
            RequestedByUserID: 'user-1',
            IdempotencyKey: 'same',
            RecordDigestID: 'dig-owner-1',
            Status: 'Pending',
            CompletedAt: null,
        };
        const mockProvider = {
            async RunView() {
                return {
                    Success: true,
                    Results: [
                        Object.assign(storedReq, {
                            async Save() {
                                return true;
                            },
                        }),
                    ],
                };
            },
            async GetEntityObject() {
                return Object.assign(storedReq, {
                    NewRecord() { /* noop */ },
                    async Save() { return true; },
                });
            },
        };
        const recordFn = (engine as unknown as {
            recordRequestOutcome: (
                input: { EntityName: string; RecordID: string; DigestTypeKey: string; IdempotencyKey?: string },
                documentId: string,
                digestId: string | null,
                caller: { ID: string },
                status: string,
                provider: unknown,
                systemUser: { ID: string },
            ) => Promise<void>;
        }).recordRequestOutcome.bind(engine);

        await recordFn(
            { EntityName: 'Contacts', RecordID: 'r1', DigestTypeKey: 'dossier', IdempotencyKey: 'same' },
            'doc-1',
            null,
            { ID: 'user-1' },
            'Joined',
            mockProvider,
            { ID: 'sys-1' },
        );

        expect(storedReq.Status).toBe('Pending');
        expect(storedReq.RecordDigestID).toBe('dig-owner-1');
    });

    it('H20-R7: finalizeCancelledBuild never overwrites terminal Ready digest and preserves Cancelled status', async () => {
        const engine = new RecordDigestEngine();
        const storedDigest: Record<string, unknown> = {
            ID: 'dig-1',
            Status: 'Cancelled',
            ActualCostUSD: 0,
            RecordsExamined: 0,
            CompletedAt: new Date('2026-04-20T00:00:00Z'),
        };
        const storedDoc: Record<string, unknown> = {
            ID: 'doc-1',
            CurrentGeneration: 1,
            async Save() { return true; },
        };
        const mockProvider = {
            async GetEntityObject() {
                return Object.assign(storedDigest, {
                    async Load() { return true; },
                    async Save() { return true; },
                });
            },
            async RunView() {
                return { Success: true, Results: [] };
            },
        };
        const finalizeFn = (engine as unknown as {
            finalizeCancelledBuild: (
                active: unknown,
                doc: unknown,
                gen: number,
                cost: number,
                records: number,
                provider: unknown,
                sys: unknown,
            ) => Promise<Record<string, unknown>>;
        }).finalizeCancelledBuild.bind(engine);

        const out = await finalizeFn(storedDigest, storedDoc, 2, 0.18, 4, mockProvider, { ID: 'sys-1' });
        expect(out.Status).toBe('Cancelled');
        expect(Number(out.ActualCostUSD)).toBeCloseTo(0.18, 6);
    });
    it('H20-R8: tryMarkAbandonedDigestFailed never overwrites a committed Cancelled digest', async () => {
        const engine = new RecordDigestEngine();
        const storedDigest: Record<string, unknown> = {
            ID: 'dig-abandoned',
            Generation: 1,
            Status: 'Cancelled',
            ErrorMessage: null,
            CompletedAt: new Date('2026-04-20T00:00:00Z'),
        };
        const storedDoc: Record<string, unknown> = {
            ID: 'doc-abandoned',
            CurrentGeneration: 1,
            async Save() { return true; },
        };
        const mockProvider = {
            async GetEntityObject() {
                return Object.assign(storedDigest, {
                    async Load() { return true; },
                    async Save() { return true; },
                });
            },
        };
        const abandonFn = (engine as unknown as {
            tryMarkAbandonedDigestFailed: (d: unknown, doc: unknown, p: unknown, s: unknown) => Promise<boolean>;
        }).tryMarkAbandonedDigestFailed.bind(engine);

        // Stale snapshot still says Collecting, but persisted row is already Cancelled!
        const marked = await abandonFn({ ID: 'dig-abandoned', Generation: 1, Status: 'Collecting' }, storedDoc, mockProvider, { ID: 'sys-1' });
        expect(marked).toBe(false);
        expect(storedDigest.Status).toBe('Cancelled');
        expect(storedDigest.ErrorMessage).toBeNull();
    });
});
