import { beforeEach, describe, expect, it, vi } from 'vitest';
import { TestBed } from '@angular/core/testing';
import { UserInfoEngine } from '@memberjunction/core-entities';
import type { EvalProposal } from '@memberjunction/testing-engine-base';
import {
  EVAL_ARCHITECT_QUEUE_PREFS_KEY,
  EvalArchitectQueueWidgetComponent,
} from './eval-architect-queue-widget.component';

const NOW_MS = Date.parse('2026-12-22T12:00:00.000Z');

function makeProposal(id: string, overrides?: Partial<EvalProposal>): EvalProposal {
  const digest = 'c'.repeat(64);
  return {
    Id: id,
    SchemaVersion: 1,
    Kind: 'NewTestCase',
    Title: `Proposal ${id}`,
    Summary: `Summary for ${id}`,
    Rationale: 'Detected automatically.',
    Severity: 'High',
    Status: 'Pending',
    CreatedAt: '2026-12-22T11:00:00.000Z',
    CreatedByUserId: 'creator-1',
    TargetScope: {
      SuiteId: 'suite-1',
      TestId: null,
      RubricId: null,
      TargetCohort: 'Active',
    },
    SourceAttribution: { Origin: 'EvalArchitect' },
    Evidence: [
      {
        Origin: 'EvalArchitect',
        SourceKind: 'FailingRun',
        SourceId: `run-${id}`,
        SourceDigestSha256: 'd'.repeat(64),
        Summary: 'Failure trace',
        Timestamp: '2026-12-22T11:00:00.000Z',
      },
    ],
    Payload: {
      BeforeJson: '// before',
      AfterJson: '{"name":"ok"}',
      ProposedFields: { name: 'ok' },
      Tags: ['eval-architect'],
    },
    PayloadDigestSha256: digest,
    RedactionProof: {
      ProfileId: 'mj-pii-strict-v2',
      RedactedCount: 1,
      VerifiedClean: true,
      RedactedPaths: [],
    },
    HeldOutSafety: {
      CohortAccessChecked: true,
      HeldOutReadBlocked: true,
      OverfitRiskDetected: false,
      Reasons: [],
      CheckedCohortCounts: { Active: 5, HeldOut: 2, Calibration: 1, Unassigned: 0 },
    },
    ApprovalRequest: {
      Id: `apr-${id}`,
      ProposalId: id,
      ProposalDigestSha256: digest,
      TargetSuiteId: 'suite-1',
      TargetTestId: null,
      TargetScopeKey: 'suite:suite-1|test:none|rubric:none|cohort:Active',
      CreatedByUserId: 'creator-1',
      ApprovedByUserId: null,
      AllowedApproverUserIds: null,
      CreatedAt: '2026-12-22T11:00:00.000Z',
      ExpiresAt: '2026-12-29T11:00:00.000Z',
      Status: 'Pending',
      ClaimedAt: null,
      ClaimedByUserId: null,
      ClaimNonce: null,
      BindingToken: `[approval-binding:${digest}]`,
    },
    ...overrides,
  };
}

describe('EvalArchitectQueueWidgetComponent (DOM)', () => {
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

  it('renders pending proposals sorted by severity and emits OpenProposal on row selection', () => {
    TestBed.configureTestingModule({ imports: [EvalArchitectQueueWidgetComponent] });
    const fixture = TestBed.createComponent(EvalArchitectQueueWidgetComponent);
    const comp = fixture.componentInstance;
    comp.NowMs = NOW_MS;
    comp.Proposals = [
      makeProposal('low-1', { Severity: 'Low' }),
      makeProposal('crit-1', { Severity: 'Critical' }),
      makeProposal('done-1', { Status: 'Claimed' }),
    ];
    fixture.detectChanges();

    expect(comp.PendingCount).toBe(2);
    expect(comp.FilteredProposals.map((p) => p.Id)).toEqual(['crit-1', 'low-1']);

    const opened: string[] = [];
    comp.OpenProposal.subscribe((p) => opened.push(p.Id));
    const firstRow = fixture.nativeElement.querySelector('.eaq-row') as HTMLElement;
    firstRow.click();
    fixture.detectChanges();
    expect(opened).toEqual(['crit-1']);
  });

  it('filters by severity, origin, and search query and persists preferences via UserInfoEngine', () => {
    const localSet = vi.spyOn(Storage.prototype, 'setItem');
    TestBed.configureTestingModule({ imports: [EvalArchitectQueueWidgetComponent] });
    const fixture = TestBed.createComponent(EvalArchitectQueueWidgetComponent);
    const comp = fixture.componentInstance;
    comp.NowMs = NOW_MS;
    comp.Proposals = [
      makeProposal('p-arch', { Severity: 'High', Title: 'Rounding test' }),
      makeProposal('p-canary', {
        Severity: 'Critical',
        Title: 'VAT loss regression',
        Evidence: [
          {
            Origin: 'CanaryLoss',
            SourceKind: 'CanaryLoss',
            SourceId: 'canary-9',
            SourceDigestSha256: 'e'.repeat(64),
            Summary: 'EU VAT mismatch',
            Timestamp: '2026-12-22T11:00:00.000Z',
          },
        ],
      }),
    ];
    fixture.detectChanges();

    comp.SetOriginFilter('CanaryLoss');
    fixture.detectChanges();
    expect(comp.FilteredProposals.map((p) => p.Id)).toEqual(['p-canary']);

    comp.SetSeverityFilter('Critical');
    fixture.detectChanges();
    expect(comp.FilteredProposals.length).toBe(1);
    expect(setSettingDebouncedSpy).toHaveBeenCalledWith(
      EVAL_ARCHITECT_QUEUE_PREFS_KEY,
      expect.stringContaining('"OriginFilter":"CanaryLoss"')
    );
    expect(localSet).not.toHaveBeenCalled();
    localSet.mockRestore();
  });

  it('gates batch approval strictly to safe, clean, unexpired pending proposals', () => {
    TestBed.configureTestingModule({ imports: [EvalArchitectQueueWidgetComponent] });
    const fixture = TestBed.createComponent(EvalArchitectQueueWidgetComponent);
    const comp = fixture.componentInstance;
    comp.NowMs = NOW_MS;

    const safe = makeProposal('safe-1');
    const unsafe = makeProposal('unsafe-1', {
      HeldOutSafety: {
        CohortAccessChecked: true,
        HeldOutReadBlocked: true,
        OverfitRiskDetected: true,
        Reasons: ['Leaked expectation'],
        CheckedCohortCounts: { Active: 5, HeldOut: 2, Calibration: 1, Unassigned: 0 },
      },
    });
    comp.Proposals = [safe, unsafe];
    fixture.detectChanges();

    const batches: string[][] = [];
    comp.ApproveBatch.subscribe((ids) => batches.push(ids));
    comp.ToggleChecked(safe);
    comp.ToggleChecked(unsafe);
    fixture.detectChanges();

    expect(comp.SelectedEligibleIds).toEqual(['safe-1']);
    comp.TriggerApproveBatch();
    expect(batches).toEqual([['safe-1']]);
  });
});
