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

  it('renders pending proposals sorted by severity and emits proposal ID on OpenProposal via keyboard-focusable button', () => {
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

    const openedIds: string[] = [];
    const selectedObjects: string[] = [];
    comp.OpenProposal.subscribe((id) => openedIds.push(id));
    comp.ProposalSelected.subscribe((p) => {
      if (p) selectedObjects.push(p.Id);
    });
    const openBtn = fixture.nativeElement.querySelector('button.eaq-row-open-btn') as HTMLButtonElement;
    expect(openBtn).not.toBeNull();
    expect(openBtn.type).toBe('button');
    openBtn.click();
    fixture.detectChanges();
    expect(openedIds).toEqual(['crit-1']);
    expect(selectedObjects).toEqual(['crit-1']);
  });

  it('PR-9: excludes rows hidden by active filters or search from SelectedEligibleIds and ApproveBatch', () => {
    TestBed.configureTestingModule({ imports: [EvalArchitectQueueWidgetComponent] });
    const fixture = TestBed.createComponent(EvalArchitectQueueWidgetComponent);
    const comp = fixture.componentInstance;
    comp.NowMs = NOW_MS;

    const alpha = makeProposal('alpha-1', { Title: 'Alpha rounding fix', Severity: 'High' });
    const beta = makeProposal('beta-1', { Title: 'Beta VAT regression', Severity: 'Critical' });
    comp.Proposals = [alpha, beta];
    fixture.detectChanges();

    comp.ToggleChecked(alpha);
    comp.ToggleChecked(beta);
    expect(comp.SelectedEligibleIds.sort()).toEqual(['alpha-1', 'beta-1']);

    // Filter out alpha via search query — only beta stays visible and eligible
    comp.SetSearchQuery('VAT');
    fixture.detectChanges();

    const batches: string[][] = [];
    comp.ApproveBatch.subscribe((ids) => batches.push(ids));
    expect(comp.SelectedEligibleIds).toEqual(['beta-1']);
    comp.TriggerApproveBatch();
    expect(batches).toEqual([['beta-1']]);
  });

  it('PR-10: supports declarative SuiteId and Categories inputs matching PARITY_AUDIT contract', () => {
    TestBed.configureTestingModule({ imports: [EvalArchitectQueueWidgetComponent] });
    const fixture = TestBed.createComponent(EvalArchitectQueueWidgetComponent);
    const comp = fixture.componentInstance;
    comp.NowMs = NOW_MS;
    comp.Proposals = [
      makeProposal('p-s1-sql', {
        TargetScope: { SuiteId: '11111111-1111-4111-8111-111111111111', TestId: null, RubricId: null, TargetCohort: 'Active' },
        Evidence: [
          {
            Origin: 'EvalArchitect',
            SourceKind: 'MjdiagBundle',
            SourceId: 'b1:f1',
            SourceDigestSha256: 'a'.repeat(64),
            Summary: 'Slow SQL',
            Timestamp: '2026-12-22T11:00:00.000Z',
            FindingCategory: 'slow_sql',
          },
        ],
      }),
      makeProposal('p-s1-other', {
        TargetScope: { SuiteId: '11111111-1111-4111-8111-111111111111', TestId: null, RubricId: null, TargetCohort: 'Active' },
      }),
      makeProposal('p-s2-sql', {
        TargetScope: { SuiteId: '22222222-2222-4222-8222-222222222222', TestId: null, RubricId: null, TargetCohort: 'Active' },
        Evidence: [
          {
            Origin: 'EvalArchitect',
            SourceKind: 'MjdiagBundle',
            SourceId: 'b2:f2',
            SourceDigestSha256: 'b'.repeat(64),
            Summary: 'Slow SQL',
            Timestamp: '2026-12-22T11:00:00.000Z',
            FindingCategory: 'slow_sql',
          },
        ],
      }),
    ];
    comp.SuiteId = '11111111-1111-4111-8111-111111111111'.toUpperCase();
    comp.Categories = ['slow_sql'];
    fixture.detectChanges();

    expect(comp.FilteredProposals.map((p) => p.Id)).toEqual(['p-s1-sql']);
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
