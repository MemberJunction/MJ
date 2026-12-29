import { describe, expect, it, vi, beforeEach } from 'vitest';
import { TestBed } from '@angular/core/testing';
import { UserInfoEngine } from '@memberjunction/core-entities';
import {
  TestingApplyProposalOperation,
  TestingPreviewPromotionOperation,
  type PromotionApplyResult,
  type PromotionPreviewResult,
} from '@memberjunction/testing-engine-base';
import {
  TEST_PROMOTION_DIALOG_PREFS_KEY,
  TestPromotionDialogComponent,
} from './test-promotion-dialog.component';

function makePreview(overrides?: Partial<PromotionPreviewResult>): PromotionPreviewResult {
  const verifiedClean = overrides?.RedactionSummary?.VerifiedClean ?? true;
  return {
    Valid: true,
    Issues: [],
    Draft: {
      Name: 'Canary Loss Regression (11111111)',
      Description: 'Promoted from canary losing run',
      Status: 'Pending',
      TypeName: 'Recorded Replay',
      Tags: ['promoted', 'canaryloss'],
      InputDefinition: { prompt: 'hello __EMAIL_1__' },
      ExpectedOutcomes: { expectedSuccess: false },
      Configuration: {
        schemaVersion: 1,
        replay: {
          mode: 'RecordedReplay',
          sourceEntity: 'MJ: AI Agent Runs',
          sourceRunId: '11111111-1111-4111-8111-111111111111',
          sourceDigestSha256: 'sha256:' + 'a'.repeat(64),
          redactionProfileId: 'mj-pii-strict-v2',
        },
      },
      SourceAttribution: {
        origin: 'CanaryLoss',
        sourceRunId: '11111111-1111-4111-8111-111111111111',
      },
      TargetSuiteId: null,
      Cohort: null,
      Weight: 1,
      IsGate: false,
      IsAdvisory: false,
      IdempotencyKey: 'sha256:' + 'b'.repeat(64),
      SourceDigestSha256: 'sha256:' + 'a'.repeat(64),
      Redaction: {
        ProfileId: 'mj-pii-strict-v2',
        Hits: {
          Emails: 2,
          Ssns: 0,
          Tokens: 1,
          ApiKeys: 0,
          Phones: 0,
          CreditCards: 0,
          SecretFields: 0,
          Custom: 0,
          Total: 3,
        },
        VerifiedClean: verifiedClean,
        FlsRedactedFields: ['TaxID'],
        RedactedPaths: ['steps[0].input.email'],
      },
    },
    IsDuplicate: false,
    ExistingTestId: null,
    ExistingSuiteTestId: null,
    RedactionSummary: {
      ProfileId: 'mj-pii-strict-v2',
      Hits: {
        Emails: 2,
        Ssns: 0,
        Tokens: 1,
        ApiKeys: 0,
        Phones: 0,
        CreditCards: 0,
        SecretFields: 0,
        Custom: 0,
        Total: 3,
      },
      VerifiedClean: verifiedClean,
      FlsRedactedFields: ['TaxID'],
      RedactedPaths: ['steps[0].input.email'],
    },
    WritesPerformed: 0,
    ...overrides,
  };
}

describe('TestPromotionDialogComponent (DOM)', () => {
  const getSettingSpy = vi.fn<() => string | undefined>(() => undefined);
  const setSettingDebouncedSpy = vi.fn();

  beforeEach(() => {
    vi.restoreAllMocks();
    getSettingSpy.mockReset().mockReturnValue(undefined);
    setSettingDebouncedSpy.mockReset();
    vi.spyOn(UserInfoEngine, 'Instance', 'get').mockReturnValue({
      GetSetting: getSettingSpy,
      SetSettingDebounced: setSettingDebouncedSpy,
    } as unknown as UserInfoEngine);
  });

  it('renders PII scrub badge, suite/cohort selectors, and enables Confirm when valid', async () => {
    const fixture = TestBed.createComponent(TestPromotionDialogComponent);
    const comp = fixture.componentInstance;
    comp.Origin = 'CanaryLoss';
    comp.Suites = [{ ID: '22222222-2222-4222-8222-222222222222', Name: 'Core Regression' }];
    comp.InitialPreview = makePreview();
    fixture.detectChanges();

    const el = fixture.nativeElement as HTMLElement;
    expect(el.querySelector('[data-testid="pii-scrub-badge"]')?.textContent).toContain('PII Verified Clean (3 redacted)');
    expect((el.querySelector('[data-testid="confirm-promote-btn"]') as HTMLButtonElement).disabled).toBe(false);

    comp.SelectedSuiteId = '22222222-2222-4222-8222-222222222222';
    comp.OnCohortChange('HeldOut');
    fixture.detectChanges();

    expect(el.querySelector('[data-testid="cohort-select"]')).not.toBeNull();
    expect(setSettingDebouncedSpy).toHaveBeenCalledWith(
      TEST_PROMOTION_DIALOG_PREFS_KEY,
      expect.stringContaining('"DefaultCohort":"HeldOut"'),
    );
  });

  it('disables Confirm button when PII verification fails', () => {
    const fixture = TestBed.createComponent(TestPromotionDialogComponent);
    const comp = fixture.componentInstance;
    comp.InitialPreview = makePreview({
      Valid: false,
      RedactionSummary: {
        ProfileId: 'mj-pii-strict-v2',
        Hits: {
          Emails: 0,
          Ssns: 1,
          Tokens: 0,
          ApiKeys: 0,
          Phones: 0,
          CreditCards: 0,
          SecretFields: 0,
          Custom: 0,
          Total: 1,
        },
        VerifiedClean: false,
        FlsRedactedFields: [],
        RedactedPaths: [],
      },
      Issues: [{ Code: 'PII_VERIFICATION_FAILED', Field: 'Redaction.VerifiedClean', Severity: 'error', Message: 'Failed' }],
    });
    fixture.detectChanges();

    const el = fixture.nativeElement as HTMLElement;
    expect(el.querySelector('[data-testid="pii-scrub-badge"]')?.textContent).toContain('PII Check Failed');
    expect((el.querySelector('[data-testid="confirm-promote-btn"]') as HTMLButtonElement).disabled).toBe(true);
    expect(el.querySelector('[data-testid="validation-issues"]')?.textContent).toContain('PII_VERIFICATION_FAILED');
  });

  it('binds LoadPreview to Testing.PreviewPromotion and ConfirmPromotion to Testing.ApplyProposal', async () => {
    const preview = makePreview();
    const applyOutput: PromotionApplyResult = {
      Applied: true,
      TestId: '33333333-3333-4333-8333-333333333333',
      SuiteTestId: null,
      IsDuplicate: false,
      IdempotencyKey: 'sha256:' + 'b'.repeat(64),
      Status: 'Pending',
      Cohort: null,
      SourceDigestSha256: 'sha256:' + 'a'.repeat(64),
      AuditMetadata: null,
      Issues: [],
    };
    const previewSpy = vi.spyOn(TestingPreviewPromotionOperation.prototype, 'Execute').mockResolvedValue({
      Success: true,
      Output: preview,
    });
    const applySpy = vi.spyOn(TestingApplyProposalOperation.prototype, 'Execute').mockResolvedValue({
      Success: true,
      Output: applyOutput,
    });

    const fixture = TestBed.createComponent(TestPromotionDialogComponent);
    const comp = fixture.componentInstance;
    const promotedSpy = vi.fn();
    const cancelledSpy = vi.fn();
    comp.Promoted.subscribe(promotedSpy);
    comp.Cancelled.subscribe(cancelledSpy);
    comp.SourceEntity = 'MJ: AI Agent Runs';
    comp.SourceRunId = '11111111-1111-4111-8111-111111111111';
    fixture.detectChanges();

    await fixture.whenStable();
    expect(previewSpy).toHaveBeenCalledTimes(1);

    await comp.ConfirmPromotion();
    expect(applySpy).toHaveBeenCalledTimes(1);
    expect(promotedSpy).toHaveBeenCalledWith(applyOutput);

    comp.Cancel();
    expect(cancelledSpy).toHaveBeenCalledTimes(1);
  });

  it('renders duplicate warning banner when IsDuplicate is true', () => {
    const fixture = TestBed.createComponent(TestPromotionDialogComponent);
    fixture.componentInstance.InitialPreview = makePreview({
      IsDuplicate: true,
      ExistingTestId: '44444444-4444-4444-8444-444444444444',
    });
    fixture.detectChanges();

    const alert = fixture.nativeElement.querySelector('[data-testid="duplicate-alert"]') as HTMLElement | null;
    expect(alert?.textContent).toContain('44444444-4444-4444-8444-444444444444');
  });

  it('preserves saved DefaultIsGate preference when preview has no TargetSuiteId (PR-10)', async () => {
    getSettingSpy.mockReturnValue(JSON.stringify({
      DefaultCohort: 'HeldOut',
      DefaultStatus: 'Active',
      DefaultIsGate: true,
      DefaultWeight: 2,
    }));
    vi.spyOn(TestingPreviewPromotionOperation.prototype, 'Execute').mockResolvedValue({
      Success: true,
      Output: makePreview(),
    });

    const fixture = TestBed.createComponent(TestPromotionDialogComponent);
    const comp = fixture.componentInstance;
    comp.SourceEntity = 'MJ: AI Agent Runs';
    comp.SourceRunId = '11111111-1111-4111-8111-111111111111';
    fixture.detectChanges();
    await fixture.whenStable();

    expect(comp.SelectedIsGate).toBe(true);
    expect(comp.SelectedCohort).toBe('HeldOut');
    expect(comp.SelectedWeight).toBe(2);
  });

  it('resets and reloads preview when SourceRunId changes (PR-10)', async () => {
    const previewSpy = vi.spyOn(TestingPreviewPromotionOperation.prototype, 'Execute').mockResolvedValue({
      Success: true,
      Output: makePreview(),
    });

    const fixture = TestBed.createComponent(TestPromotionDialogComponent);
    const comp = fixture.componentInstance;
    comp.SourceEntity = 'MJ: AI Agent Runs';
    comp.SourceRunId = '11111111-1111-4111-8111-111111111111';
    fixture.detectChanges();
    await fixture.whenStable();
    expect(previewSpy).toHaveBeenCalledTimes(1);

    comp.SourceRunId = '99999999-9999-4999-8999-999999999999';
    expect(comp.Preview).toBeNull();
    await Promise.resolve();
    await fixture.whenStable();
    expect(previewSpy).toHaveBeenCalledTimes(2);
  });

  it('places Confirm Promote button to the left of Cancel button (PR-11)', () => {
    const fixture = TestBed.createComponent(TestPromotionDialogComponent);
    fixture.detectChanges();

    const footerButtons = Array.from(
      fixture.nativeElement.querySelectorAll('.tpd-footer button') as NodeListOf<HTMLButtonElement>,
    );
    expect(footerButtons).toHaveLength(2);
    expect(footerButtons[0].getAttribute('data-testid')).toBe('confirm-promote-btn');
    expect(footerButtons[1].getAttribute('data-testid')).toBe('cancel-btn');
  });

  it('ignores out-of-order stale preview responses and finally resets (PR-4)', async () => {
    let resolveFirst!: (val: { Success: boolean; Output: PromotionPreviewResult }) => void;
    let resolveSecond!: (val: { Success: boolean; Output: PromotionPreviewResult }) => void;
    const firstPromise = new Promise<{ Success: boolean; Output: PromotionPreviewResult }>((r) => {
      resolveFirst = r;
    });
    const secondPromise = new Promise<{ Success: boolean; Output: PromotionPreviewResult }>((r) => {
      resolveSecond = r;
    });

    const previewSpy = vi
      .spyOn(TestingPreviewPromotionOperation.prototype, 'Execute')
      .mockReturnValueOnce(firstPromise)
      .mockReturnValueOnce(secondPromise);

    const fixture = TestBed.createComponent(TestPromotionDialogComponent);
    const comp = fixture.componentInstance;
    comp.SourceEntity = 'MJ: AI Agent Runs';
    comp.SourceRunId = '11111111-1111-4111-8111-111111111111';
    fixture.detectChanges();
    expect(previewSpy).toHaveBeenCalledTimes(1);
    expect(comp.IsLoadingPreview).toBe(true);

    // Switch source before first request settles.
    comp.SourceRunId = '99999999-9999-4999-8999-999999999999';
    await Promise.resolve();
    expect(previewSpy).toHaveBeenCalledTimes(2);
    expect(comp.IsLoadingPreview).toBe(true);

    const previewA = makePreview();
    previewA.Draft!.Name = 'Run A (STALE)';
    const previewB = makePreview();
    previewB.Draft!.Name = 'Run B (CURRENT)';

    // First (stale) settles BEFORE second: must NOT clear IsLoadingPreview or overwrite preview.
    resolveFirst({ Success: true, Output: previewA });
    await Promise.resolve();
    await Promise.resolve();
    expect(comp.IsLoadingPreview).toBe(true);
    expect(comp.Preview).toBeNull();
    expect(comp.DraftName).toBe('');

    // Now second settles: UI adopts Run B and clears loading state.
    resolveSecond({ Success: true, Output: previewB });
    await fixture.whenStable();
    fixture.detectChanges();
    expect(comp.IsLoadingPreview).toBe(false);
    expect(comp.DraftName).toBe('Run B (CURRENT)');
  });
});
