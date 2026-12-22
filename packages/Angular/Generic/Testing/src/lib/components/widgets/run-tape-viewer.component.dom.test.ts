import { describe, expect, it, vi, beforeEach } from 'vitest';
import { TestBed } from '@angular/core/testing';
import { UserInfoEngine } from '@memberjunction/core-entities';
import type { RunTape } from '@memberjunction/testing-engine-base';
import {
  RUN_TAPE_VIEWER_PREFS_KEY,
  RunTapeViewerComponent,
} from './run-tape-viewer.component';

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
});
