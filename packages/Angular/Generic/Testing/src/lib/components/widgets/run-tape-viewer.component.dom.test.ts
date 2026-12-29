import { describe, expect, it, vi, beforeEach } from 'vitest';
import { TestBed } from '@angular/core/testing';
import type { IMetadataProvider, UserInfo } from '@memberjunction/core';
import { UserInfoEngine } from '@memberjunction/core-entities';
import type { RunTape } from '@memberjunction/testing-engine-base';
import {
  RUN_TAPE_VIEWER_PREFS_KEY,
  RunTapeViewerComponent,
} from './run-tape-viewer.component';
import { TestingInspectEvidenceOperation } from '@memberjunction/testing-engine-base';

function makeTape(): RunTape {
  return {
    SchemaVersion: 1,
    SourceEntity: 'MJ: AI Agent Runs',
    SourceRunId: '11111111-1111-4111-8111-111111111111',
    SourceDigestSha256: 'sha256:abcdef1234567890abcdef1234567890abcdef1234567890abcdef1234567890',
    RedactionProfileId: 'mj-pii-strict-v2',
    Redaction: {
      ProfileId: 'mj-pii-strict-v2',
      Hits: {
        Emails: 2,
        Ssns: 1,
        Tokens: 1,
        ApiKeys: 0,
        Phones: 0,
        CreditCards: 0,
        SecretFields: 0,
        Custom: 0,
        Total: 4,
      },
      VerifiedClean: true,
      FlsRedactedFields: ['TaxID'],
      RedactedPaths: ['steps[1].input.email'],
    },
    Fidelity: 'RecordedReplay',
    TotalDurationMS: 320,
    TotalCostUSD: 0.02,
    TotalTokensUsed: 400,
    ModelId: 'model-1',
    VendorId: 'vendor-1',
    AgentId: 'agent-1',
    PromptId: null,
    Status: 'Completed',
    Success: true,
    InputSummary: { prompt: 'hello __EMAIL_1__' },
    OutputSummary: { status: 'ok' },
    Steps: [
      {
        StepNumber: 1,
        SourceStepId: 'step-1',
        StepType: 'Prompt',
        StepName: 'Parse Request',
        Status: 'Completed',
        Success: true,
        DurationMS: 120,
        TargetId: null,
        TargetLogId: null,
        Input: { email: '__EMAIL_1__' },
        Output: { next: 'billing' },
        PayloadAtStart: null,
        PayloadAtEnd: null,
        ErrorMessage: null,
        ToolCallingMode: 'Native',
        NativeToolCallCount: 1,
        Fidelity: 'RecordedReplay',
        StepDigestSha256: 'sha256:step1digest',
        Diverged: false,
      },
      {
        StepNumber: 2,
        SourceStepId: 'step-2',
        StepType: 'Actions',
        StepName: 'GetAccountBilling',
        Status: 'Completed',
        Success: true,
        DurationMS: 200,
        TargetId: null,
        TargetLogId: null,
        Input: { account: 'acme' },
        Output: { ok: true },
        PayloadAtStart: null,
        PayloadAtEnd: null,
        ErrorMessage: null,
        ToolCallingMode: null,
        NativeToolCallCount: null,
        Fidelity: 'DecisionFork',
        StepDigestSha256: 'sha256:step2digest',
        Diverged: true,
      },
    ],
    ArtifactKind: 'Tape',
    Metadata: {},
  };
}

describe('RunTapeViewerComponent (DOM)', () => {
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

  it('renders redacted tape steps, proof banner, and FLS indicator', () => {
    TestBed.configureTestingModule({
      imports: [RunTapeViewerComponent],
    });
    const fixture = TestBed.createComponent(RunTapeViewerComponent);
    fixture.componentInstance.Tape = makeTape();
    fixture.detectChanges();

    const text = fixture.nativeElement.textContent as string;
    expect(text).toContain('Run Tape Evidence');
    expect(text).toContain('mj-pii-strict-v2');
    expect(text).toContain('verifiedClean: true');
    expect(text).toContain('FLS Applied (1 fields masked)');
    expect(fixture.nativeElement.querySelectorAll('.rtv-step-item').length).toBe(2);
  });

  it('emits StepSelected, ForkRequested, and PromoteRequested', () => {
    TestBed.configureTestingModule({
      imports: [RunTapeViewerComponent],
    });
    const fixture = TestBed.createComponent(RunTapeViewerComponent);
    const comp = fixture.componentInstance;
    comp.Tape = makeTape();
    fixture.detectChanges();

    const selected: number[] = [];
    const forks: number[] = [];
    const promotes: number[] = [];
    comp.StepSelected.subscribe((s) => selected.push(s.StepNumber));
    comp.ForkRequested.subscribe((r) => forks.push(r.StepNumber));
    comp.PromoteRequested.subscribe((r) => promotes.push(r.StepNumber));

    const steps = fixture.nativeElement.querySelectorAll('.rtv-step-item') as NodeListOf<HTMLButtonElement>;
    steps[1].click();
    fixture.detectChanges();

    expect(selected).toEqual([2]);
    comp.EmitForkRequest();
    comp.EmitPromoteRequest();
    expect(forks).toEqual([2]);
    expect(promotes).toEqual([2]);
  });

  it('persists preferences via UserInfoEngine.Instance without touching localStorage or sessionStorage', () => {
    const localSet = vi.spyOn(Storage.prototype, 'setItem');
    TestBed.configureTestingModule({
      imports: [RunTapeViewerComponent],
    });
    const fixture = TestBed.createComponent(RunTapeViewerComponent);
    fixture.componentInstance.Tape = makeTape();
    fixture.detectChanges();

    fixture.componentInstance.ToggleProofMode();
    fixture.componentInstance.SetFidelity('DecisionFork');
    fixture.detectChanges();

    expect(setSettingDebouncedSpy).toHaveBeenCalledWith(
      RUN_TAPE_VIEWER_PREFS_KEY,
      expect.stringContaining('"SelectedFidelity":"DecisionFork"'),
    );
    expect(localSet).not.toHaveBeenCalled();
    localSet.mockRestore();
  });

  it('loads saved preferences from UserInfoEngine.Instance on init', () => {
    getSettingSpy.mockReturnValue(
      JSON.stringify({
        ProofMode: false,
        SelectedFidelity: 'InspectOnly',
        SplitPct: 40,
        ViewMode: 'raw',
      }),
    );
    TestBed.configureTestingModule({
      imports: [RunTapeViewerComponent],
    });
    const fixture = TestBed.createComponent(RunTapeViewerComponent);
    fixture.componentInstance.Tape = makeTape();
    fixture.detectChanges();

    expect(fixture.componentInstance.Prefs.ProofMode).toBe(false);
    expect(fixture.componentInstance.Prefs.SelectedFidelity).toBe('InspectOnly');
    expect(fixture.componentInstance.Prefs.SplitPct).toBe(40);
    expect(fixture.componentInstance.Prefs.ViewMode).toBe('raw');
  });

  it('does not fabricate digestVerified, replaySource, phantom diffs, or unconditional 0 Side Effects without a ComparisonTape', () => {
    TestBed.configureTestingModule({
      imports: [RunTapeViewerComponent],
    });
    const fixture = TestBed.createComponent(RunTapeViewerComponent);
    const comp = fixture.componentInstance;
    const tape = makeTape();
    tape.Fidelity = 'SubstrateSandbox';
    comp.Tape = tape;
    fixture.detectChanges();

    const text = fixture.nativeElement.textContent as string;
    expect(text).not.toContain('digestVerified');
    expect(text).not.toContain('replaySource');
    expect(text).not.toContain('0 Side Effects');
    expect(text).toContain('No comparison tape loaded');
    expect(comp.ComparisonLines).toEqual([]);
    expect(comp.BaseLines.every((l) => l.Kind === 'same')).toBe(true);
  });

  it('drives execution guarantee banner from ActiveTape.Fidelity, never from saved Prefs.SelectedFidelity', () => {
    getSettingSpy.mockReturnValue(
      JSON.stringify({
        ProofMode: true,
        SelectedFidelity: 'RecordedReplay',
        SplitPct: 32,
        ViewMode: 'diff',
      }),
    );
    TestBed.configureTestingModule({
      imports: [RunTapeViewerComponent],
    });
    const fixture = TestBed.createComponent(RunTapeViewerComponent);
    const comp = fixture.componentInstance;
    const forkTape = makeTape();
    forkTape.Fidelity = 'SubstrateSandbox';
    comp.Tape = forkTape;
    fixture.detectChanges();

    expect(comp.Prefs.SelectedFidelity).toBe('RecordedReplay');
    expect(comp.FidelityBannerText).toContain('SubstrateSandbox');
    expect(comp.FidelityBannerText).not.toContain('RecordedReplay');
    expect(comp.FidelityAlertVariant).toBe('info');
    expect(fixture.nativeElement.textContent as string).toContain('Tape: SubstrateSandbox');
  });

  it('shows real diffs when ComparisonTape is provided and clears stale state on input changes', async () => {
    TestBed.configureTestingModule({
      imports: [RunTapeViewerComponent],
    });
    const fixture = TestBed.createComponent(RunTapeViewerComponent);
    const comp = fixture.componentInstance;

    const base = makeTape();
    const comparison = makeTape();
    comparison.Steps[0].Output = { next: 'support' };
    comparison.Steps[0].Fidelity = 'DecisionFork';

    comp.Tape = base;
    comp.ComparisonTape = comparison;
    fixture.detectChanges();

    expect(comp.ComparisonLines.some((l) => l.Kind === 'added')).toBe(true);
    expect(fixture.nativeElement.textContent as string).toContain('DecisionFork');
    expect(fixture.nativeElement.textContent as string).not.toContain('0 Side Effects');

    // Switching Tape clears previous FLS state and ErrorMessage
    comp.ErrorMessage = 'previous error';
    comp.Truncated = true;
    const cleanTape = makeTape();
    cleanTape.SourceRunId = '22222222-2222-4222-8222-222222222222';
    cleanTape.Redaction.FlsRedactedFields = [];
    comp.Tape = cleanTape;
    fixture.detectChanges();

    expect(comp.ErrorMessage).toBeNull();
    expect(comp.Truncated).toBe(false);
    expect(comp.FlsRedactedFields).toEqual([]);
    expect(comp.EntityFlsApplied).toBe(false);

    // Clearing Tape to null clears ActiveTape, SelectedStep, and derived buffers
    comp.Tape = null;
    fixture.detectChanges();

    expect(comp.ActiveTape).toBeNull();
    expect(comp.SelectedStep).toBeNull();
    expect(comp.BaseLines).toEqual([]);
    expect(comp.ComparisonLines).toEqual([]);
    expect(comp.RawStepJson).toBe('');

    // Stale in-flight LoadEvidence response must not overwrite a newly supplied Tape input
    let resolvePending!: (val: { Success: boolean; Output: { Tape: RunTape; RedactedFieldNames: string[]; EntityFlsApplied: boolean; Truncated: boolean; TotalStepCount: number } }) => void;
    const execSpy = vi.spyOn(TestingInspectEvidenceOperation.prototype, 'Execute').mockReturnValue(
      new Promise((resolve) => {
        resolvePending = resolve;
      }) as ReturnType<TestingInspectEvidenceOperation['Execute']>,
    );

    comp.SourceEntity = 'MJ: AI Agent Runs';
    comp.SourceRunId = '33333333-3333-4333-8333-333333333333';
    const pendingPromise = comp.LoadEvidence();

    const winningTape = makeTape();
    winningTape.SourceRunId = '44444444-4444-4444-8444-444444444444';
    comp.Tape = winningTape;

    const staleTape = makeTape();
    staleTape.SourceRunId = '55555555-5555-4555-8555-555555555555';
    resolvePending({
      Success: true,
      Output: {
        Tape: staleTape,
        RedactedFieldNames: ['StaleField'],
        EntityFlsApplied: true,
        Truncated: true,
        TotalStepCount: 99,
      },
    });
    await pendingPromise;
    execSpy.mockRestore();

    expect(comp.ActiveTape?.SourceRunId).toBe('44444444-4444-4444-8444-444444444444');
    expect(comp.FlsRedactedFields).not.toContain('StaleField');
    expect(comp.Truncated).toBe(false);
    expect(comp.IsLoading).toBe(false);
  });

  it('surfaces payloadAtStart/payloadAtEnd diffs and comparison-only added steps in the timeline', () => {
    TestBed.configureTestingModule({
      imports: [RunTapeViewerComponent],
    });
    const fixture = TestBed.createComponent(RunTapeViewerComponent);
    const comp = fixture.componentInstance;

    const base = makeTape();
    base.Steps[0].PayloadAtStart = { stage: 'initial' };
    base.Steps[0].PayloadAtEnd = { stage: 'v1' };

    const comparison = makeTape();
    comparison.Steps[0].PayloadAtStart = { stage: 'initial' };
    comparison.Steps[0].PayloadAtEnd = { stage: 'v2-changed' };
    comparison.Steps.push({
      StepNumber: 3,
      SourceStepId: 'step-3',
      StepType: 'Actions',
      StepName: 'Added Escalation',
      Status: 'Completed',
      Success: true,
      DurationMS: 95,
      TargetId: null,
      TargetLogId: null,
      Input: { reason: 'escalation' },
      Output: { ticketId: 'T-42' },
      PayloadAtStart: { stage: 'v2-changed' },
      PayloadAtEnd: { stage: 'escalated' },
      ErrorMessage: null,
      ToolCallingMode: null,
      NativeToolCallCount: null,
      Fidelity: 'DecisionFork',
      StepDigestSha256: 'sha256:step3digest',
      Diverged: true,
    });

    comp.Tape = base;
    comp.ComparisonTape = comparison;
    fixture.detectChanges();

    expect(comp.TimelineEntries.map((e) => [e.StepNumber, e.DiffStatus])).toEqual([
      [1, 'modified'],
      [2, 'same'],
      [3, 'added'],
    ]);
    expect(comp.AddedStepCount).toBe(1);
    expect(comp.ComparisonLines.some((l) => l.Kind === 'added' && l.Text.includes('v2-changed'))).toBe(true);
    expect(comp.BaseLines.some((l) => l.Kind === 'removed' && l.Text.includes('v1'))).toBe(true);
    expect(fixture.nativeElement.querySelectorAll('.rtv-step-item').length).toBe(3);

    const steps = fixture.nativeElement.querySelectorAll('.rtv-step-item') as NodeListOf<HTMLButtonElement>;
    steps[2].click();
    fixture.detectChanges();

    expect(comp.SelectedEntry?.StepNumber).toBe(3);
    expect(comp.ActiveBaseStep).toBeNull();
    expect(comp.ActiveComparisonStep?.StepName).toBe('Added Escalation');
    expect(comp.ComparisonLines.every((l) => l.Kind === 'added')).toBe(true);
    expect(fixture.nativeElement.textContent as string).toContain('Added Escalation');
    expect(fixture.nativeElement.textContent as string).toContain('not present in the base tape');
  });

  it('uses shared <mj-split-pane> instead of a hand-rolled splitter and persists SplitPct via UserInfoEngine', () => {
    TestBed.configureTestingModule({
      imports: [RunTapeViewerComponent],
    });
    const fixture = TestBed.createComponent(RunTapeViewerComponent);
    const comp = fixture.componentInstance;
    comp.Tape = makeTape();
    fixture.detectChanges();

    expect(fixture.nativeElement.querySelector('mj-split-pane')).not.toBeNull();
    expect(fixture.nativeElement.querySelector('.rtv-splitter')).toBeNull();

    comp.OnSplitSizeSaved(45);
    fixture.detectChanges();

    expect(comp.Prefs.SplitPct).toBe(45);
    expect(setSettingDebouncedSpy).toHaveBeenCalledWith(
      RUN_TAPE_VIEWER_PREFS_KEY,
      expect.stringContaining('"SplitPct":45'),
    );
  });

  it('shows a calm informational notice without raw UUID when access is denied or run is not found', async () => {
    const restrictedUuid = '99999999-8888-4777-8666-555555555555';
    const execSpy = vi
      .spyOn(TestingInspectEvidenceOperation.prototype, 'Execute')
      .mockResolvedValue({
        Success: false,
        ErrorMessage: `Access denied for MJ: AI Agent Runs record ${restrictedUuid}`,
      });

    try {
      TestBed.configureTestingModule({
        imports: [RunTapeViewerComponent],
      });
      const fixture = TestBed.createComponent(RunTapeViewerComponent);
      const comp = fixture.componentInstance;
      const currentUser = { ID: 'u-1' } satisfies Pick<UserInfo, 'ID'>;
      const providerStub = { CurrentUser: currentUser as unknown as UserInfo } satisfies Pick<IMetadataProvider, 'CurrentUser'>;
      comp.Provider = providerStub as unknown as IMetadataProvider;
      comp.SourceEntity = 'MJ: AI Agent Runs';
      comp.SourceRunId = restrictedUuid;
      fixture.detectChanges();
      await comp.LoadEvidence();
      fixture.detectChanges();

      expect(comp.ErrorVariant).toBe('info');
      expect(comp.ErrorTitle).toBe('Run tape unavailable');
      expect(comp.ErrorMessage).not.toContain(restrictedUuid);
      expect(comp.ErrorDetail).toContain(restrictedUuid);
      const text = fixture.nativeElement.textContent as string;
      expect(text).toContain('Run tape unavailable');
      expect(text).not.toContain(restrictedUuid);
    } finally {
      execSpy.mockRestore();
    }
  });
});
