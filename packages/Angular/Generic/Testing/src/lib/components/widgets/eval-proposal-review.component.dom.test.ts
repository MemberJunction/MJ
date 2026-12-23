import { beforeEach, describe, expect, it, vi } from 'vitest';
import { TestBed } from '@angular/core/testing';
import { UserInfoEngine } from '@memberjunction/core-entities';
import type {
  EvalProposal,
  EvalProposalReviewActionEvent,
} from '@memberjunction/testing-engine-base';
import {
  EVAL_PROPOSAL_REVIEW_PREFS_KEY,
  EvalProposalReviewComponent,
} from './eval-proposal-review.component';

const NOW_MS = Date.parse('2026-12-22T12:00:00.000Z');
const DIGEST = 'a'.repeat(64);

function makeProposal(overrides?: Partial<EvalProposal>): EvalProposal {
  return {
    Id: 'prop-101',
    SchemaVersion: 1,
    Kind: 'NewTestCase',
    Title: 'Renewal Tier Escalation Guard',
    Summary: 'Adds regression coverage for expired contract escalation.',
    Rationale: 'Observed in failing run ar-88412.',
    Severity: 'High',
    Status: 'Pending',
    CreatedAt: '2026-12-22T11:00:00.000Z',
    CreatedByUserId: 'creator-1',
    TargetScope: {
      SuiteId: 'suite-1',
      TestId: null,
      RubricId: null,
      TargetCohort: 'HeldOut',
    },
    SourceAttribution: {
      Origin: 'EvalArchitect',
      SourceRunId: 'ar-88412',
      ApprovalRequestId: 'apr-101',
    },
    Evidence: [
      {
        Origin: 'EvalArchitect',
        SourceKind: 'FailingRun',
        SourceId: 'ar-88412',
        SourceDigestSha256: 'b'.repeat(64),
        Summary: 'Wrong tool selected on expired contract.',
        Timestamp: '2026-12-22T11:00:00.000Z',
      },
    ],
    Payload: {
      BeforeJson: '// baseline: missing coverage',
      AfterJson: '{"name":"Renewal Tier Escalation Guard","isGate":true}',
      ProposedFields: { name: 'Renewal Tier Escalation Guard', isGate: true },
      Tags: ['eval-architect', 'regression'],
      IsGate: true,
    },
    PayloadDigestSha256: DIGEST,
    RedactionProof: {
      ProfileId: 'mj-pii-strict-v2',
      RedactedCount: 3,
      VerifiedClean: true,
      RedactedPaths: ['input.email'],
    },
    HeldOutSafety: {
      CohortAccessChecked: true,
      HeldOutReadBlocked: true,
      OverfitRiskDetected: false,
      Reasons: [],
      CheckedCohortCounts: { Active: 12, HeldOut: 4, Calibration: 2, Unassigned: 0 },
    },
    ApprovalRequest: {
      Id: 'apr-101',
      ProposalId: 'prop-101',
      ProposalDigestSha256: DIGEST,
      TargetSuiteId: 'suite-1',
      TargetTestId: null,
      TargetScopeKey: 'suite:suite-1|test:none|rubric:none|cohort:HeldOut',
      CreatedByUserId: 'creator-1',
      ApprovedByUserId: null,
      AllowedApproverUserIds: null,
      CreatedAt: '2026-12-22T11:00:00.000Z',
      ExpiresAt: '2026-12-29T11:00:00.000Z',
      Status: 'Pending',
      ClaimedAt: null,
      ClaimedByUserId: null,
      ClaimNonce: null,
      BindingToken: `[approval-binding:${DIGEST}]`,
    },
    ...overrides,
  };
}

describe('EvalProposalReviewComponent (DOM)', () => {
  const getSettingSpy = vi.fn<() => string | undefined>(() => undefined);
  const setSettingDebouncedSpy = vi.fn();

  beforeEach(() => {
    getSettingSpy.mockReset().mockReturnValue(undefined);
    setSettingDebouncedSpy.mockReset();
    Object.defineProperty(UserInfoEngine, 'Instance', {
      configurable: true,
      get: () => ({
        GetSetting: getSettingSpy,
        SetSettingDebounced: setSettingDebouncedSpy,
      }),
    });
  });

  it('renders side-by-side diff, held-out safety badge, PII badge, digest, and expiry status', () => {
    TestBed.configureTestingModule({ imports: [EvalProposalReviewComponent] });
    const fixture = TestBed.createComponent(EvalProposalReviewComponent);
    const comp = fixture.componentInstance;
    comp.NowMs = NOW_MS;
    comp.Proposal = makeProposal();
    fixture.detectChanges();

    const text = fixture.nativeElement.textContent as string;
    expect(text).toContain('Renewal Tier Escalation Guard');
    expect(text).toContain('HeldOut Safe');
    expect(text).toContain('A:12');
    expect(text).toContain('PII Verified Clean');
    expect(text).toContain('3 redacted');
    expect(text).toContain(`sha256:${DIGEST.slice(0, 12)}`);
    expect(text).toContain('// baseline: missing coverage');
    expect(text).toContain('"isGate":true');
    expect(comp.CanApprove).toBe(true);
  });

  it('requires explicit human confirmation before emitting Approve / Reject actions', () => {
    TestBed.configureTestingModule({ imports: [EvalProposalReviewComponent] });
    const fixture = TestBed.createComponent(EvalProposalReviewComponent);
    const comp = fixture.componentInstance;
    comp.NowMs = NOW_MS;
    comp.Proposal = makeProposal();
    fixture.detectChanges();

    const events: EvalProposalReviewActionEvent[] = [];
    comp.ReviewAction.subscribe((e) => events.push(e));

    comp.BeginDecision('Approve');
    fixture.detectChanges();
    expect(events.length).toBe(0);
    expect(fixture.nativeElement.querySelector('.epr-confirm-bar')).not.toBeNull();

    comp.ReviewNotes = 'Looks solid after reviewing trace.';
    comp.ConfirmDecision();
    fixture.detectChanges();

    expect(events.length).toBe(1);
    expect(events[0].Decision).toBe('Approve');
    expect(events[0].Notes).toBe('Looks solid after reviewing trace.');
  });

  it('blocks approval when expired, PII unverified, or HeldOut leakage risk detected', () => {
    TestBed.configureTestingModule({ imports: [EvalProposalReviewComponent] });
    const fixture = TestBed.createComponent(EvalProposalReviewComponent);
    const comp = fixture.componentInstance;
    comp.NowMs = NOW_MS;

    const expired = makeProposal();
    expired.ApprovalRequest!.ExpiresAt = '2026-12-21T00:00:00.000Z';
    comp.Proposal = expired;
    fixture.detectChanges();
    expect(comp.IsExpired).toBe(true);
    expect(comp.CanApprove).toBe(false);

    comp.Proposal = makeProposal({
      HeldOutSafety: {
        CohortAccessChecked: true,
        HeldOutReadBlocked: true,
        OverfitRiskDetected: true,
        Reasons: ['Proposal overlaps with HeldOut test expected outcome content.'],
        CheckedCohortCounts: { Active: 5, HeldOut: 2, Calibration: 1, Unassigned: 0 },
      },
    });
    fixture.detectChanges();
    expect(comp.IsHeldOutSafe).toBe(false);
    expect(comp.CanApprove).toBe(false);
    expect(fixture.nativeElement.querySelector('.epr-alert-error')).not.toBeNull();

    comp.Proposal = makeProposal({
      RedactionProof: {
        ProfileId: 'mj-pii-strict-v2',
        RedactedCount: 1,
        VerifiedClean: false,
        RedactedPaths: ['input.ssn'],
      },
    });
    fixture.detectChanges();
    expect(comp.IsPiiVerifiedClean).toBe(false);
    expect(comp.CanApprove).toBe(false);
  });

  it('persists layout preferences via UserInfoEngine.Instance without touching localStorage', () => {
    const localSet = vi.spyOn(Storage.prototype, 'setItem');
    TestBed.configureTestingModule({ imports: [EvalProposalReviewComponent] });
    const fixture = TestBed.createComponent(EvalProposalReviewComponent);
    const comp = fixture.componentInstance;
    comp.Proposal = makeProposal();
    fixture.detectChanges();

    comp.SetDiffLayout('stacked');
    comp.ToggleWrapLines();
    fixture.detectChanges();

    expect(fixture.nativeElement.querySelector('.epr-diff-stacked')).not.toBeNull();
    expect(setSettingDebouncedSpy).toHaveBeenCalledWith(
      EVAL_PROPOSAL_REVIEW_PREFS_KEY,
      expect.stringContaining('"DiffLayout":"stacked"')
    );
    expect(localSet).not.toHaveBeenCalled();
    localSet.mockRestore();
  });

  it('PR-6: re-checks CanRequestOrReject on ConfirmDecision and clears PendingDecision when ReadOnly is set', () => {
    TestBed.configureTestingModule({ imports: [EvalProposalReviewComponent] });
    const fixture = TestBed.createComponent(EvalProposalReviewComponent);
    const comp = fixture.componentInstance;
    comp.NowMs = NOW_MS;
    comp.Proposal = makeProposal();
    fixture.detectChanges();

    const events: EvalProposalReviewActionEvent[] = [];
    comp.ReviewAction.subscribe((e) => events.push(e));

    // Expire while Reject confirmation bar is open
    comp.BeginDecision('Reject');
    comp.ReviewNotes = 'Reject rationale';
    comp.NowMs = Date.parse('2026-12-30T00:00:00.000Z');
    comp.ConfirmDecision();
    expect(events.length).toBe(0);

    // Expire while RequestChanges confirmation bar is open
    comp.NowMs = NOW_MS;
    comp.BeginDecision('RequestChanges');
    comp.NowMs = Date.parse('2026-12-30T00:00:00.000Z');
    comp.ConfirmDecision();
    expect(events.length).toBe(0);

    // Switching to ReadOnly clears PendingDecision and ReviewNotes
    comp.NowMs = NOW_MS;
    comp.BeginDecision('Reject');
    comp.ReviewNotes = 'Should clear';
    comp.ReadOnly = true;
    expect(comp.PendingDecision).toBeNull();
    expect(comp.ReviewNotes).toBe('');
    comp.ConfirmDecision();
    expect(events.length).toBe(0);
  });

  it('MR-2: displays target test and rubric IDs when present and omits them when null', () => {
    TestBed.configureTestingModule({ imports: [EvalProposalReviewComponent] });
    const fixture = TestBed.createComponent(EvalProposalReviewComponent);
    const comp = fixture.componentInstance;
    comp.NowMs = NOW_MS;

    comp.Proposal = makeProposal();
    fixture.detectChanges();
    const emptyText = fixture.nativeElement.textContent as string;
    expect(emptyText).not.toContain('Test:');
    expect(emptyText).not.toContain('Rubric:');

    comp.Proposal = makeProposal({
      TargetScope: {
        SuiteId: 'suite-1',
        TestId: '11111111-1111-4111-8111-111111111111',
        RubricId: 'rubric-cal-42',
        TargetCohort: 'Calibration',
      },
    });
    fixture.detectChanges();
    const withIdsText = fixture.nativeElement.textContent as string;
    expect(withIdsText).toContain('Test: 11111111-1111-4111-8111-111111111111');
    expect(withIdsText).toContain('Rubric: rubric-cal-42');
  });
});
