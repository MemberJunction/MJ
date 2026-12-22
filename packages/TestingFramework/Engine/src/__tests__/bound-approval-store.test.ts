import { describe, expect, it } from 'vitest';
import type { EvalProposal } from '@memberjunction/testing-engine-base';
import {
    ComputeProposalDigestSha256,
    InMemoryBoundApprovalStore,
} from '../eval-architect/bound-approval-store';

function makeDraftProposal(): EvalProposal {
    const scope = {
        SuiteId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
        TestId: null,
        RubricId: null,
        TargetCohort: 'HeldOut' as const,
    };
    const payload = {
        BeforeJson: '// none',
        AfterJson: JSON.stringify({ name: 'EUR rounding guard', isGate: true }),
        ProposedFields: { name: 'EUR rounding guard', isGate: true },
        Tags: ['eval-architect', 'regression'],
        IsGate: true,
    };
    const sourceAttribution = { Origin: 'EvalArchitect' as const, SourceRunId: 'run-42' };

    return {
        Id: 'prop-1',
        SchemaVersion: 1,
        Kind: 'NewTestCase',
        Title: 'EUR rounding guard',
        Summary: 'Prevents half-even rounding drift',
        Rationale: 'Detected in failing run',
        Severity: 'High',
        Status: 'Approved', // Store MUST downgrade to Pending!
        CreatedAt: '2026-12-22T12:00:00.000Z',
        CreatedByUserId: 'user-creator',
        TargetScope: scope,
        SourceAttribution: sourceAttribution,
        Evidence: [
            {
                Origin: 'EvalArchitect',
                SourceKind: 'FailingRun',
                SourceId: 'run-42',
                SourceDigestSha256: '0'.repeat(64),
                Summary: 'Rounding mismatch',
                Timestamp: '2026-12-22T12:00:00.000Z',
            },
        ],
        Payload: payload,
        PayloadDigestSha256: ComputeProposalDigestSha256({
            Kind: 'NewTestCase',
            TargetScope: scope,
            Payload: payload,
            SourceAttribution: sourceAttribution,
            VerifiedClean: true,
        }),
        RedactionProof: {
            ProfileId: 'mj-pii-strict-v2',
            RedactedCount: 0,
            VerifiedClean: true,
            RedactedPaths: [],
        },
        HeldOutSafety: {
            CohortAccessChecked: true,
            HeldOutReadBlocked: true,
            OverfitRiskDetected: false,
            Reasons: [],
            CheckedCohortCounts: { Active: 2, HeldOut: 1, Calibration: 1, Unassigned: 0 },
        },
    };
}

describe('InMemoryBoundApprovalStore', () => {
    it('always creates approvals as Pending and allows exactly one atomic claim across concurrent callers', async () => {
        const store = new InMemoryBoundApprovalStore();
        const nowMs = Date.parse('2026-12-22T12:00:00.000Z');
        const saved = store.SaveProposalWithApproval(makeDraftProposal(), {
            CreatedByUserId: 'user-creator',
            TtlMs: 60_000,
            NowMs: nowMs,
            AllowedApproverUserIds: ['user-reviewer'],
        });

        expect(saved.Status).toBe('Pending');
        expect(saved.ApprovalRequest?.Status).toBe('Pending');
        expect(saved.ApprovalRequest?.BindingToken).toBe(`[approval-binding:${saved.PayloadDigestSha256}]`);

        // Unapproved claim fails closed
        const unapprovedClaim = store.AtomicClaim({
            ApprovalRequestId: saved.ApprovalRequest!.Id,
            PresentedProposal: {
                Kind: saved.Kind,
                TargetScope: saved.TargetScope,
                Payload: saved.Payload,
                SourceAttribution: saved.SourceAttribution,
                VerifiedClean: true,
            },
            PresentedScope: saved.TargetScope,
            ClaimingUserId: 'user-reviewer',
            NowMs: nowMs + 1000,
        });
        expect(unapprovedClaim.Success).toBe(false);
        expect(unapprovedClaim.ErrorCode).toBe('NOT_APPROVED');

        // Explicit approval succeeds
        const review = store.Review({
            ProposalId: saved.Id,
            ReviewerUserId: 'user-reviewer',
            Decision: 'Approve',
            BlockSelfApproval: true,
            NowMs: nowMs + 1000,
        });
        expect(review.Success).toBe(true);

        // Concurrent claim race: strictly one wins, rest get ALREADY_CLAIMED
        const results = await Promise.all(
            Array.from({ length: 5 }, () =>
                Promise.resolve().then(() =>
                    store.AtomicClaim({
                        ApprovalRequestId: saved.ApprovalRequest!.Id,
                        PresentedProposal: {
                            Kind: saved.Kind,
                            TargetScope: saved.TargetScope,
                            Payload: saved.Payload,
                            SourceAttribution: saved.SourceAttribution,
                            VerifiedClean: true,
                        },
                        PresentedScope: saved.TargetScope,
                        ClaimingUserId: 'user-reviewer',
                        NowMs: nowMs + 2000,
                    })
                )
            )
        );
        const winners = results.filter((r) => r.Success);
        const replays = results.filter((r) => !r.Success && r.ErrorCode === 'ALREADY_CLAIMED');
        expect(winners.length).toBe(1);
        expect(replays.length).toBe(4);
    });

    it('fails closed on tampered payload, wrong scope, wrong user, self-approval, and expiry', () => {
        const store = new InMemoryBoundApprovalStore();
        const nowMs = Date.parse('2026-12-22T12:00:00.000Z');
        const saved = store.SaveProposalWithApproval(makeDraftProposal(), {
            CreatedByUserId: 'user-creator',
            TtlMs: 10_000,
            NowMs: nowMs,
            AllowedApproverUserIds: ['user-reviewer'],
        });

        expect(
            store.Review({
                ProposalId: saved.Id,
                ReviewerUserId: 'user-creator',
                Decision: 'Approve',
                BlockSelfApproval: true,
                NowMs: nowMs + 100,
            }).Success
        ).toBe(false);

        expect(
            store.Review({
                ProposalId: saved.Id,
                ReviewerUserId: 'user-reviewer',
                Decision: 'Approve',
                NowMs: nowMs + 100,
            }).Success
        ).toBe(true);

        // Wrong user
        const wrongUser = store.AtomicClaim({
            ApprovalRequestId: saved.ApprovalRequest!.Id,
            PresentedProposal: {
                Kind: saved.Kind,
                TargetScope: saved.TargetScope,
                Payload: saved.Payload,
                SourceAttribution: saved.SourceAttribution,
                VerifiedClean: true,
            },
            PresentedScope: saved.TargetScope,
            ClaimingUserId: 'user-intruder',
            NowMs: nowMs + 200,
        });
        expect(wrongUser.ErrorCode).toBe('WRONG_USER');

        // Wrong scope
        const wrongScope = store.AtomicClaim({
            ApprovalRequestId: saved.ApprovalRequest!.Id,
            PresentedProposal: {
                Kind: saved.Kind,
                TargetScope: { ...saved.TargetScope, SuiteId: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb' },
                Payload: saved.Payload,
                SourceAttribution: saved.SourceAttribution,
                VerifiedClean: true,
            },
            PresentedScope: { ...saved.TargetScope, SuiteId: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb' },
            ClaimingUserId: 'user-reviewer',
            NowMs: nowMs + 200,
        });
        expect(wrongScope.ErrorCode).toBe('SCOPE_MISMATCH');

        // Tampered payload
        const tampered = store.AtomicClaim({
            ApprovalRequestId: saved.ApprovalRequest!.Id,
            PresentedProposal: {
                Kind: saved.Kind,
                TargetScope: saved.TargetScope,
                Payload: { ...saved.Payload, AfterJson: '{"name":"TAMPERED"}' },
                SourceAttribution: saved.SourceAttribution,
                VerifiedClean: true,
            },
            PresentedScope: saved.TargetScope,
            ClaimingUserId: 'user-reviewer',
            NowMs: nowMs + 200,
        });
        expect(tampered.ErrorCode).toBe('TAMPERED_PAYLOAD');

        // Expired
        const expired = store.AtomicClaim({
            ApprovalRequestId: saved.ApprovalRequest!.Id,
            PresentedProposal: {
                Kind: saved.Kind,
                TargetScope: saved.TargetScope,
                Payload: saved.Payload,
                SourceAttribution: saved.SourceAttribution,
                VerifiedClean: true,
            },
            PresentedScope: saved.TargetScope,
            ClaimingUserId: 'user-reviewer',
            NowMs: nowMs + 20_000,
        });
        expect(expired.ErrorCode).toBe('EXPIRED');
    });
});
