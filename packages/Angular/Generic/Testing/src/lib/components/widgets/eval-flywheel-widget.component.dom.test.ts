import { beforeEach, describe, expect, it, vi } from 'vitest';
import { TestBed } from '@angular/core/testing';
import { UserInfoEngine } from '@memberjunction/core-entities';
import {
  EVAL_FLYWHEEL_PREFS_KEY,
  EvalFlywheelWidgetComponent,
  type EvalFlywheelMetrics,
  type EvalFlywheelStageKey,
} from './eval-flywheel-widget.component';

function makeMetrics(overrides: Partial<EvalFlywheelMetrics> = {}): EvalFlywheelMetrics {
  return {
    TotalRuns: 1420,
    FailedRuns: 64,
    PiiVerifiedClean: true,
    DiagnosticBundles: 2,
    PendingProposals: 3,
    TestCount: 38,
    PassRatePct: 91.2,
    TrialsCount: 5,
    EnabledModelCount: 4,
    BenchmarkEligible: true,
    OpenConflicts: 2,
    JudgeKappa: 0.78,
    CanaryName: 'agent-canary-v2',
    CanaryStatus: 'Running',
    CanaryProbBeatsPct: 94.3,
    CanarySrmTriggered: false,
    LosingRunCount: 1,
    ...overrides,
  };
}

describe('EvalFlywheelWidgetComponent (DOM)', () => {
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

  it('renders the 5 closed-loop stage pills and emits StageSelected on click', () => {
    TestBed.configureTestingModule({
      imports: [EvalFlywheelWidgetComponent],
    });
    const fixture = TestBed.createComponent(EvalFlywheelWidgetComponent);
    const comp = fixture.componentInstance;
    comp.Metrics = makeMetrics();
    const selected: EvalFlywheelStageKey[] = [];
    comp.StageSelected.subscribe((key) => selected.push(key));
    fixture.detectChanges();

    const pills = fixture.nativeElement.querySelectorAll('.fw-pill');
    expect(pills.length).toBe(5);
    expect(fixture.nativeElement.textContent).toContain('Prod Runs');
    expect(fixture.nativeElement.textContent).toContain('Eval Architect');
    expect(fixture.nativeElement.textContent).toContain('Offline Matrix');
    expect(fixture.nativeElement.textContent).toContain('Judges & Calibration');
    expect(fixture.nativeElement.textContent).toContain('Live Canary');

    const calibrateBtn = fixture.nativeElement.querySelector('[data-stage-key="calibrate"]') as HTMLButtonElement;
    calibrateBtn.click();
    fixture.detectChanges();
    expect(selected).toEqual(['calibrate']);
    expect(comp.ActiveStage).toBe('calibrate');
  });

  it('expands Executive Topology, computes Loop Integrity, and persists via UserInfoEngine', () => {
    TestBed.configureTestingModule({
      imports: [EvalFlywheelWidgetComponent],
    });
    const fixture = TestBed.createComponent(EvalFlywheelWidgetComponent);
    const comp = fixture.componentInstance;
    comp.Metrics = makeMetrics({ CanarySrmTriggered: true, CanarySrmPValue: 0.012 });
    fixture.detectChanges();

    expect(fixture.nativeElement.querySelector('[data-testid="eval-flywheel-topology"]')).toBeNull();
    // 3 warn stages (synthesize, calibrate, deploy SRM) -> 100 - 3*12 = 64%
    expect(comp.ComputedIntegrity).toBe(64);

    const toggle = fixture.nativeElement.querySelector('.fw-toggle-btn') as HTMLButtonElement;
    toggle.click();
    fixture.detectChanges();

    const topology = fixture.nativeElement.querySelector('[data-testid="eval-flywheel-topology"]');
    expect(topology).not.toBeNull();
    expect(topology.textContent).toContain('Pipeline Summary:');
    expect(topology.textContent).not.toContain('Loop Integrity:');
    expect(fixture.nativeElement.textContent).not.toContain('Executive Loop View');
    expect(topology.textContent).toContain('SRM');
    expect(fixture.nativeElement.querySelectorAll('.fw-node').length).toBe(5);
    expect(setSettingDebouncedSpy).toHaveBeenCalledWith(
      EVAL_FLYWHEEL_PREFS_KEY,
      JSON.stringify({ TopologyExpanded: true })
    );
  });

  it('restores TopologyExpanded from UserInfoEngine and honors Mode="topology"', () => {
    getSettingSpy.mockReturnValue(JSON.stringify({ TopologyExpanded: true }));
    TestBed.configureTestingModule({
      imports: [EvalFlywheelWidgetComponent],
    });
    const fixture = TestBed.createComponent(EvalFlywheelWidgetComponent);
    fixture.componentInstance.Metrics = makeMetrics();
    fixture.detectChanges();

    expect(fixture.nativeElement.querySelector('[data-testid="eval-flywheel-topology"]')).not.toBeNull();
  });

  it('handles Paused canary as error tone and reduces integrity accordingly', () => {
    TestBed.configureTestingModule({
      imports: [EvalFlywheelWidgetComponent],
    });
    const fixture = TestBed.createComponent(EvalFlywheelWidgetComponent);
    const comp = fixture.componentInstance;
    comp.Mode = 'topology';
    comp.Metrics = makeMetrics({ PendingProposals: 0, OpenConflicts: 0, CanaryStatus: 'Paused' });
    fixture.detectChanges();

    expect(comp.ComputedIntegrity).toBe(75);
    expect(fixture.nativeElement.textContent).toContain('PAUSED 100% A');
  });

  it('reports KILLED 100% A when CanaryStatus is Killed to match CanaryHealthWidget', () => {
    TestBed.configureTestingModule({
      imports: [EvalFlywheelWidgetComponent],
    });
    const fixture = TestBed.createComponent(EvalFlywheelWidgetComponent);
    const comp = fixture.componentInstance;
    comp.Mode = 'topology';
    comp.Metrics = makeMetrics({ PendingProposals: 0, OpenConflicts: 0, CanaryStatus: 'Killed' });
    fixture.detectChanges();

    const content = fixture.nativeElement.textContent as string;
    expect(comp.ComputedIntegrity).toBe(75);
    expect(content).toContain('KILLED 100% A');
    expect(content).not.toContain('PAUSED 100% A');
  });

  it('does not claim healthy, PII Clean, or Eligible when data is absent (PR-6)', () => {
    TestBed.configureTestingModule({
      imports: [EvalFlywheelWidgetComponent],
    });
    const fixture = TestBed.createComponent(EvalFlywheelWidgetComponent);
    const comp = fixture.componentInstance;
    comp.Mode = 'topology';
    comp.Metrics = {
      TotalRuns: 0,
      FailedRuns: 0,
      PendingProposals: null,
      OpenConflicts: null,
      CanaryStatus: null,
    };
    fixture.detectChanges();

    const text = fixture.nativeElement.textContent as string;
    expect(comp.ComputedIntegrity).toBeNull();
    expect(text).toContain('No live canary configured');
    expect(text).not.toContain('Live canary routing is healthy');
    expect(text).toContain('Unverified');
    expect(text).not.toContain('PII Clean');
    expect(text).toContain('Unknown');
    expect(text).not.toContain('Eligible');
    expect(text).toContain('Unavailable');
    expect(text).not.toContain('Loop Integrity:');
  });

  it('does not override host-supplied TopologyExpanded with persisted widget preference (PR-10)', () => {
    getSettingSpy.mockReturnValue(JSON.stringify({ TopologyExpanded: true }));
    TestBed.configureTestingModule({
      imports: [EvalFlywheelWidgetComponent],
    });
    const fixture = TestBed.createComponent(EvalFlywheelWidgetComponent);
    const comp = fixture.componentInstance;
    comp.TopologyExpanded = false;
    comp.Metrics = makeMetrics();
    fixture.detectChanges();

    expect(comp.TopologyExpanded).toBe(false);
    expect(fixture.nativeElement.querySelector('[data-testid="eval-flywheel-topology"]')).toBeNull();
  });

  it('reports No Data instead of Aligned when CalibrationSampleCount is 0 and hides proxy trials count (PR-3, PR-10)', () => {
    TestBed.configureTestingModule({
      imports: [EvalFlywheelWidgetComponent],
    });
    const fixture = TestBed.createComponent(EvalFlywheelWidgetComponent);
    const comp = fixture.componentInstance;
    comp.Mode = 'topology';
    comp.Metrics = {
      TotalRuns: 10,
      FailedRuns: 1,
      OpenConflicts: 0,
      CalibrationSampleCount: 0,
      TrialsCount: null,
      EnabledModelCount: null,
    };
    fixture.detectChanges();

    const content = fixture.nativeElement.textContent as string;
    expect(content).toContain('No samples');
    expect(content).toContain('No Data');
    expect(content).not.toContain('Aligned');
    expect(content).not.toContain('trials: 1');
  });
  it('omits unconfigured stages when HideUnconfiguredStages is true', () => {
    TestBed.configureTestingModule({
      imports: [EvalFlywheelWidgetComponent],
    });
    const fixture = TestBed.createComponent(EvalFlywheelWidgetComponent);
    const comp = fixture.componentInstance;
    comp.HideUnconfiguredStages = true;
    comp.Metrics = {
      TotalRuns: 10,
      FailedRuns: 1,
      PendingProposals: null,
      OpenConflicts: 0,
      CalibrationSampleCount: 5,
      CanaryStatus: null,
    };
    fixture.detectChanges();

    const keys = comp.ResolvedStages.map((st) => st.Key);
    expect(keys).not.toContain('synthesize');
    expect(keys).not.toContain('deploy');
    expect(fixture.nativeElement.textContent).not.toContain('Unavailable');
    expect(fixture.nativeElement.textContent).toContain('Pipeline Details');
  });
});
