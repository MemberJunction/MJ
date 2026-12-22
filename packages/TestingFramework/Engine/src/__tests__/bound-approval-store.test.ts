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
        const saved = await store.SaveProposalWithApproval(makeDraftProposal(), {
            CreatedByUserId: 'user-creator',
            TtlMs: 60_000,
            NowMs: nowMs,
            AllowedApproverUserIds: ['user-reviewer'],
        });

        expect(saved.Status).toBe('Pending');
        expect(saved.ApprovalRequest?.Status).toBe('Pending');
        expect(saved.ApprovalRequest?.BindingToken).toBe(`[approval-binding:${saved.PayloadDigestSha256}]`);

        // Unapproved claim fails closed
        const unapprovedClaim = await store.AtomicClaim({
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
        const review = await store.Review({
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
        );
        const winners = results.filter((r) => r.Success);
        const replays = results.filter((r) => !r.Success && r.ErrorCode === 'ALREADY_CLAIMED');
        expect(winners.length).toBe(1);
        expect(replays.length).toBe(4);
    });

    it('fails closed on tampered payload, wrong scope, wrong user, self-approval, and expiry', async () => {
        const store = new InMemoryBoundApprovalStore();
        const nowMs = Date.parse('2026-12-22T12:00:00.000Z');
        const saved = await store.SaveProposalWithApproval(makeDraftProposal(), {
            CreatedByUserId: 'user-creator',
            TtlMs: 10_000,
            NowMs: nowMs,
            AllowedApproverUserIds: ['user-reviewer'],
        });

        expect(
            (
                await store.Review({
                    ProposalId: saved.Id,
                    ReviewerUserId: 'user-creator',
                    Decision: 'Approve',
                    BlockSelfApproval: true,
                    NowMs: nowMs + 100,
                })
            ).Success
        ).toBe(false);

        expect(
            (
                await store.Review({
                    ProposalId: saved.Id,
                    ReviewerUserId: 'user-reviewer',
                    Decision: 'Approve',
                    NowMs: nowMs + 100,
                })
            ).Success
        ).toBe(true);

        // Wrong user
        const wrongUser = await store.AtomicClaim({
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
        const wrongScope = await store.AtomicClaim({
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
        const tampered = await store.AtomicClaim({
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
        const expired = await store.AtomicClaim({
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

    it('PR-2: enforces terminal Rejected/Expired state transition table and allows deliberate revoke of Approved', async () => {
        const store = new InMemoryBoundApprovalStore();
        const nowMs = Date.parse('2026-12-22T12:00:00.000Z');
        const rejectedDraft = makeDraftProposal();
        rejectedDraft.Id = 'prop-reject-1';
        const saved = await store.SaveProposalWithApproval(rejectedDraft, {
            CreatedByUserId: 'user-creator',
            TtlMs: 60_000,
            NowMs: nowMs,
            AllowedApproverUserIds: ['user-reviewer'],
        });

        // Reject is allowed from Pending
        const rejectRes = await store.Review({
            ProposalId: saved.Id,
            ReviewerUserId: 'user-reviewer',
            Decision: 'Reject',
            Notes: 'Unsafe draft',
            NowMs: nowMs + 100,
        });
        expect(rejectRes.Success).toBe(true);
        expect(rejectRes.Proposal?.Status).toBe('Rejected');

        // Re-approving a Rejected proposal MUST fail
        const reApprove = await store.Review({
            ProposalId: saved.Id,
            ReviewerUserId: 'user-reviewer',
            Decision: 'Approve',
            NowMs: nowMs + 200,
        });
        expect(reApprove.Success).toBe(false);

        // Claiming a Rejected proposal MUST fail
        const claimRejected = await store.AtomicClaim({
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
            NowMs: nowMs + 300,
        });
        expect(claimRejected.Success).toBe(false);
        expect(claimRejected.ErrorCode).toBe('NOT_APPROVED');

        // Deliberate revoke (Approved -> Reject) is allowed and prevents subsequent claim
        const revokeDraft = makeDraftProposal();
        revokeDraft.Id = 'prop-revoke-1';
        const savedRevoke = await store.SaveProposalWithApproval(revokeDraft, {
            CreatedByUserId: 'user-creator',
            TtlMs: 60_000,
            NowMs: nowMs,
            AllowedApproverUserIds: ['user-reviewer'],
        });
        expect(
            (await store.Review({ ProposalId: savedRevoke.Id, ReviewerUserId: 'user-reviewer', Decision: 'Approve', NowMs: nowMs + 100 })).Success
        ).toBe(true);
        expect(
            (await store.Review({ ProposalId: savedRevoke.Id, ReviewerUserId: 'user-reviewer', Decision: 'Reject', NowMs: nowMs + 200 })).Success
        ).toBe(true);
        const claimRevoked = await store.AtomicClaim({
            ApprovalRequestId: savedRevoke.ApprovalRequest!.Id,
            PresentedProposal: {
                Kind: savedRevoke.Kind,
                TargetScope: savedRevoke.TargetScope,
                Payload: savedRevoke.Payload,
                SourceAttribution: savedRevoke.SourceAttribution,
                VerifiedClean: true,
            },
            PresentedScope: savedRevoke.TargetScope,
            ClaimingUserId: 'user-reviewer',
            NowMs: nowMs + 300,
        });
        expect(claimRevoked.Success).toBe(false);
    });

    it('PR-5 & PR-6: refuses duplicate proposal overwrite, treats empty allowlist as deny-all, and persists BlockSelfApproval', async () => {
        const store = new InMemoryBoundApprovalStore();
        const nowMs = Date.parse('2026-12-22T12:00:00.000Z');
        const draft = makeDraftProposal();
        draft.Id = 'prop-immutable-1';
        await store.SaveProposalWithApproval(draft, {
            CreatedByUserId: 'user-creator',
            TtlMs: 60_000,
            NowMs: nowMs,
            AllowedApproverUserIds: null,
        });

        // PR-5: overwriting an existing proposal Id must throw
        await expect(
            store.SaveProposalWithApproval(
                { ...draft, Payload: { ...draft.Payload, AfterJson: '{"name":"replaced"}' } },
                { CreatedByUserId: 'user-creator', TtlMs: 60_000, NowMs: nowMs + 100 }
            )
        ).rejects.toThrow(/already exists/i);

        // PR-6a: omitting BlockSelfApproval on Review still blocks self-approval because it is stored at creation
        const selfReview = await store.Review({
            ProposalId: draft.Id,
            ReviewerUserId: 'user-creator',
            Decision: 'Approve',
            NowMs: nowMs + 100,
        });
        expect(selfReview.Success).toBe(false);
        expect(selfReview.Message).toMatch(/self-approval/i);

        // PR-6b: empty AllowedApproverUserIds array denies everyone (fails closed)
        const emptyListDraft = makeDraftProposal();
        emptyListDraft.Id = 'prop-empty-allowlist';
        const savedEmpty = await store.SaveProposalWithApproval(emptyListDraft, {
            CreatedByUserId: 'user-creator',
            TtlMs: 60_000,
            NowMs: nowMs,
            AllowedApproverUserIds: [],
        });
        const deniedReview = await store.Review({
            ProposalId: savedEmpty.Id,
            ReviewerUserId: 'user-unrelated',
            Decision: 'Approve',
            NowMs: nowMs + 100,
        });
        expect(deniedReview.Success).toBe(false);
        expect(deniedReview.Message).toMatch(/not authorized/i);
    });

    it('PR-3: blocks the proposal creator from claiming after another user approves when BlockSelfApproval is true', async () => {
        const store = new InMemoryBoundApprovalStore();
        const nowMs = Date.parse('2026-12-22T12:00:00.000Z');
        const draft = makeDraftProposal();
        draft.Id = 'prop-self-claim-1';
        const saved = await store.SaveProposalWithApproval(draft, {
            CreatedByUserId: 'user-creator',
            TtlMs: 60_000,
            NowMs: nowMs,
            AllowedApproverUserIds: null,
            BlockSelfApproval: true,
        });

        const approved = await store.Review({
            ProposalId: saved.Id,
            ReviewerUserId: 'user-reviewer',
            Decision: 'Approve',
            NowMs: nowMs + 100,
        });
        expect(approved.Success).toBe(true);

        const creatorClaim = await store.AtomicClaim({
            ApprovalRequestId: saved.ApprovalRequest!.Id,
            PresentedProposal: {
                Kind: saved.Kind,
                TargetScope: saved.TargetScope,
                Payload: saved.Payload,
                SourceAttribution: saved.SourceAttribution,
                VerifiedClean: true,
            },
            PresentedScope: saved.TargetScope,
            ClaimingUserId: 'user-creator',
            NowMs: nowMs + 200,
        });
        expect(creatorClaim.Success).toBe(false);
        expect(creatorClaim.ErrorCode).toBe('SELF_APPROVAL_BLOCKED');

        // Upper-case UUID form must also be blocked
        const creatorUpperClaim = await store.AtomicClaim({
            ApprovalRequestId: saved.ApprovalRequest!.Id,
            PresentedProposal: {
                Kind: saved.Kind,
                TargetScope: saved.TargetScope,
                Payload: saved.Payload,
                SourceAttribution: saved.SourceAttribution,
                VerifiedClean: true,
            },
            PresentedScope: saved.TargetScope,
            ClaimingUserId: 'USER-CREATOR',
            NowMs: nowMs + 200,
        });
        expect(creatorUpperClaim.Success).toBe(false);
        expect(creatorUpperClaim.ErrorCode).toBe('SELF_APPROVAL_BLOCKED');

        // Authorized non-creator claim still succeeds
        const reviewerClaim = await store.AtomicClaim({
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
            NowMs: nowMs + 300,
        });
        expect(reviewerClaim.Success).toBe(true);
    });
});
