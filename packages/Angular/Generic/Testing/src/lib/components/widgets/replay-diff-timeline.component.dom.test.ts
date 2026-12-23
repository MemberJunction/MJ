import { describe, expect, it, vi, beforeEach } from 'vitest';
import { TestBed } from '@angular/core/testing';
import { UserInfoEngine } from '@memberjunction/core-entities';
import {
  TestingForkDecisionOperation,
  type DecisionForkResult,
  type RunTape,
} from '@memberjunction/testing-engine-base';
import {
  REPLAY_DIFF_TIMELINE_PREFS_KEY,
  ReplayDiffTimelineComponent,
} from './replay-diff-timeline.component';

function makeTape(): RunTape {
  return {
    SchemaVersion: 1,
    SourceEntity: 'MJ: AI Agent Runs',
    SourceRunId: '11111111-1111-4111-8111-111111111111',
    SourceDigestSha256: 'sha256:' + 'a'.repeat(64),
    RedactionProfileId: 'mj-pii-strict-v2',
    Redaction: {
      ProfileId: 'mj-pii-strict-v2',
      Hits: {
        Emails: 0,
        Ssns: 0,
        Tokens: 0,
        ApiKeys: 0,
        Phones: 0,
        CreditCards: 0,
        SecretFields: 0,
        Custom: 0,
        Total: 0,
      },
      VerifiedClean: true,
      FlsRedactedFields: [],
      RedactedPaths: [],
    },
    Fidelity: 'RecordedReplay',
    TotalDurationMS: 300,
    TotalCostUSD: 0.01,
    TotalTokensUsed: 150,
    ModelId: 'model-a',
    VendorId: null,
    AgentId: 'agent-1',
    PromptId: null,
    Status: 'Completed',
    Success: true,
    InputSummary: { prompt: 'run check' },
    OutputSummary: { ok: true },
    Steps: [
      {
        StepNumber: 1,
        SourceStepId: 's1',
        StepType: 'Prompt',
        StepName: 'Classify Intent',
        Status: 'Completed',
        Success: true,
        DurationMS: 100,
        TargetId: null,
        TargetLogId: null,
        Input: { text: 'hi' },
        Output: { intent: 'refund' },
        PayloadAtStart: null,
        PayloadAtEnd: null,
        ErrorMessage: null,
        ToolCallingMode: null,
        NativeToolCallCount: null,
        Fidelity: 'RecordedReplay',
        StepDigestSha256: 'sha256:' + '1'.repeat(64),
        Diverged: false,
      },
      {
        StepNumber: 2,
        SourceStepId: 's2',
        StepType: 'Actions',
        StepName: 'RefundCustomerOrder',
        Status: 'Completed',
        Success: true,
        DurationMS: 200,
        TargetId: null,
        TargetLogId: null,
        Input: { orderId: '42' },
        Output: { refunded: true },
        PayloadAtStart: null,
        PayloadAtEnd: null,
        ErrorMessage: null,
        ToolCallingMode: null,
        NativeToolCallCount: null,
        Fidelity: 'RecordedReplay',
        StepDigestSha256: 'sha256:' + '2'.repeat(64),
        Diverged: false,
      },
    ],
    ArtifactKind: 'Tape',
    Metadata: {},
  };
}

function makeForkResult(): DecisionForkResult {
  const base = makeTape();
  return {
    Success: true,
    ForkedFromStep: 1,
    SwappedOverrides: { modelId: 'model-b' },
    BaseTape: base,
    ForkedTape: { ...base, Fidelity: 'DecisionFork', ModelId: 'model-b' },
    DiffEvents: [
      {
        StepNumber: 1,
        StepName: 'Classify Intent',
        EventKind: 'overridden',
        ChangedFields: ['Output'],
        OriginalStatus: 'Completed',
        ForkedStatus: 'Completed',
        OriginalOutput: { intent: 'refund' },
        ForkedOutput: { forkSimulated: true, appliedOverrides: { modelId: 'model-b' } },
        AppliedOverrides: { modelId: 'model-b' },
        BlockedReason: null,
      },
      {
        StepNumber: 2,
        StepName: 'RefundCustomerOrder',
        EventKind: 'blocked_side_effect',
        ChangedFields: ['Output', 'Success', 'ErrorMessage'],
        OriginalStatus: 'Completed',
        ForkedStatus: 'Completed',
        OriginalOutput: { refunded: true },
        ForkedOutput: { blocked: true },
        AppliedOverrides: { modelId: 'model-b' },
        BlockedReason: "Blocked mutating action 'RefundCustomerOrder' during read-only decision fork.",
      },
    ],
    StepOutcomes: [],
    StepDiffs: [],
    BlockedSteps: [2],
    BlockedMutatingActionsCount: 1,
    LiveMutatingActionsInvoked: 0,
    ExternalSideEffectsCount: 0,
  };
}

describe('ReplayDiffTimelineComponent (DOM)', () => {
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

  it('renders safety badge, timeline rows, and blocked side-effect detail panel', () => {
    const fixture = TestBed.createComponent(ReplayDiffTimelineComponent);
    const comp = fixture.componentInstance;
    comp.BaseTape = makeTape();
    comp.ForkResult = makeForkResult();
    fixture.detectChanges();

    const el = fixture.nativeElement as HTMLElement;
    expect(el.querySelector('[data-testid="safety-badge"]')?.textContent).toContain('0 side effects');
    expect(el.querySelector('[data-testid="safety-badge"]')?.textContent).toContain('1 blocked');
    expect(el.querySelector('[data-testid="diff-step-1"]')).not.toBeNull();
    expect(el.querySelector('[data-testid="diff-step-2"]')).not.toBeNull();

    (el.querySelector('[data-testid="diff-step-2"]') as HTMLButtonElement).click();
    fixture.detectChanges();
    expect(el.querySelector('[data-testid="blocked-reason-alert"]')?.textContent).toContain('RefundCustomerOrder');
  });

  it('invokes Testing.ForkDecision when RunFork is triggered and emits ForkCompleted', async () => {
    const forkResult = makeForkResult();
    const execSpy = vi.spyOn(TestingForkDecisionOperation.prototype, 'Execute').mockResolvedValue({
      Success: true,
      Output: forkResult,
    });

    const fixture = TestBed.createComponent(ReplayDiffTimelineComponent);
    const comp = fixture.componentInstance;
    const completedSpy = vi.fn();
    comp.ForkCompleted.subscribe(completedSpy);
    comp.BaseTape = makeTape();
    comp.ForkedFromStep = 1;
    comp.ModelOverride = 'model-b';
    fixture.detectChanges();

    await comp.RunFork();
    expect(execSpy).toHaveBeenCalledTimes(1);
    expect(completedSpy).toHaveBeenCalledWith(forkResult);
  });

  it('persists ShowUnchanged and EventFilter preferences via UserInfoEngine.Instance', () => {
    const fixture = TestBed.createComponent(ReplayDiffTimelineComponent);
    const comp = fixture.componentInstance;
    comp.ForkResult = makeForkResult();
    fixture.detectChanges();

    comp.OnEventFilterChange('blocked_side_effect');
    fixture.detectChanges();

    expect(comp.VisibleDiffEvents).toHaveLength(1);
    expect(comp.VisibleDiffEvents[0].StepNumber).toBe(2);
    expect(setSettingDebouncedSpy).toHaveBeenCalledWith(
      REPLAY_DIFF_TIMELINE_PREFS_KEY,
      expect.stringContaining('"EventFilter":"blocked_side_effect"'),
    );
  });

  it('surfaces Not evaluated label and banner when fork ran without an evaluator (PR-9)', () => {
    const simulated = makeForkResult();
    simulated.ForkedTape = { ...simulated.ForkedTape, Metadata: { simulatedOnly: true } };
    simulated.DiffEvents = [
      {
        ...simulated.DiffEvents[0],
        EventKind: 'not_evaluated',
        ExecutionMode: 'SimulatedOverride',
        ChangedFields: [],
        ForkedOutput: { intent: 'refund' },
      },
      simulated.DiffEvents[1],
    ];

    const fixture = TestBed.createComponent(ReplayDiffTimelineComponent);
    fixture.componentInstance.ForkResult = simulated;
    fixture.detectChanges();

    const el = fixture.nativeElement as HTMLElement;
    expect(el.querySelector('[data-testid="simulated-only-alert"]')?.textContent).toContain('Not evaluated');
    expect(el.querySelector('[data-testid="diff-step-1"]')?.textContent).toContain('Not evaluated');
  });

  it('clears previous fork state and discards in-flight fork responses when source inputs change (PR-5)', async () => {
    let resolveFork!: (val: { Success: boolean; Output: DecisionForkResult }) => void;
    const forkPromise = new Promise<{ Success: boolean; Output: DecisionForkResult }>((r) => {
      resolveFork = r;
    });
    vi.spyOn(TestingForkDecisionOperation.prototype, 'Execute').mockReturnValueOnce(forkPromise);

    const fixture = TestBed.createComponent(ReplayDiffTimelineComponent);
    const comp = fixture.componentInstance;
    const completedSpy = vi.fn();
    comp.ForkCompleted.subscribe(completedSpy);
    comp.SourceEntity = 'MJ: AI Agent Runs';
    comp.SourceRunId = '11111111-1111-4111-8111-111111111111';
    comp.BaseTape = makeTape();
    comp.ForkResult = makeForkResult();
    fixture.detectChanges();

    expect(comp.SelectedStepNumber).toBe(1);
    comp.ForkedFromStep = 2;
    comp.ModelOverride = 'model-b';
    const runPromise = comp.RunFork();
    expect(comp.IsForking).toBe(true);

    // Switch source to another run while fork is in flight.
    comp.SourceRunId = '99999999-9999-4999-8999-999999999999';
    fixture.detectChanges();

    expect(comp.ForkResult).toBeNull();
    expect(comp.SelectedStepNumber).toBeNull();
    expect(comp.ErrorMessage).toBeNull();
    expect(comp.ForkedFromStep).toBe(1);
    expect(comp.IsForking).toBe(false);

    // Late resolution for the old run must be discarded.
    resolveFork({ Success: true, Output: makeForkResult() });
    await runPromise;
    expect(comp.ForkResult).toBeNull();
    expect(completedSpy).not.toHaveBeenCalled();
  });
});
