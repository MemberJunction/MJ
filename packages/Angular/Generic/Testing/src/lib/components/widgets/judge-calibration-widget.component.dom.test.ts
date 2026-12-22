import { beforeEach, describe, expect, it, vi } from 'vitest';
import { TestBed } from '@angular/core/testing';
import { UserInfoEngine } from '@memberjunction/core-entities';
import {
  JUDGE_CALIBRATION_PREFS_KEY,
  JudgeCalibrationWidgetComponent,
  type CalibrationQueueItem,
} from './judge-calibration-widget.component';

function makeSamples(): CalibrationQueueItem[] {
  return [
    {
      Id: 'c1',
      CriterionKey: 'cites_sources',
      RunId: 'tr-101',
      DecisionScore: 0.92,
      ReferenceScore: 0.88,
      Status: 'Resolved',
    },
    {
      Id: 'c2',
      CriterionKey: 'no_pii_leak',
      RunId: 'tr-102',
      DecisionScore: 0.18,
      ReferenceScore: 0.22,
      Status: 'Open',
    },
    {
      Id: 'c3',
      CriterionKey: 'accurate_math',
      RunId: 'tr-103',
      DecisionScore: 0.82,
      ReferenceScore: 0.31,
      Status: 'Open',
    },
  ];
}

describe('JudgeCalibrationWidgetComponent (DOM)', () => {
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

  it('renders agreement KPIs, confusion matrix counts, and disagreement queue rows', () => {
    TestBed.configureTestingModule({
      imports: [JudgeCalibrationWidgetComponent],
    });
    const fixture = TestBed.createComponent(JudgeCalibrationWidgetComponent);
    const comp = fixture.componentInstance;
    comp.Samples = makeSamples();
    comp.ReferenceLabel = 'Human Rubric';
    fixture.detectChanges();

    const text = fixture.nativeElement.textContent as string;
    expect(text).toContain('Human Rubric');
    expect(text).toContain('Balanced Agreement');
    expect(text).toContain("Cohen's");
    expect(text).toContain('Pearson r');
    expect(text).toContain('Spearman');
    expect(text).toContain('accurate_math');
    expect(fixture.nativeElement.querySelectorAll('.jcw-queue-row').length).toBe(3);
    expect(comp.Metrics?.Confusion).toEqual({
      TruePositive: 1,
      FalsePositive: 1,
      TrueNegative: 1,
      FalseNegative: 0,
    });
  });

  it('filters flagged disagreements, emits ConflictSelected, ThresholdChange, and ReCalibrateRequested', () => {
    TestBed.configureTestingModule({
      imports: [JudgeCalibrationWidgetComponent],
    });
    const fixture = TestBed.createComponent(JudgeCalibrationWidgetComponent);
    const comp = fixture.componentInstance;
    comp.Samples = makeSamples();
    fixture.detectChanges();

    const selected: string[] = [];
    const thresholds: number[] = [];
    const recalibrated: number[] = [];
    comp.ConflictSelected.subscribe((c) => selected.push(c.Id));
    comp.ThresholdChange.subscribe((t) => thresholds.push(t));
    comp.ReCalibrateRequested.subscribe((m) => recalibrated.push(m.SampleCount));

    comp.SetFilter('flagged');
    fixture.detectChanges();
    expect(fixture.nativeElement.querySelectorAll('.jcw-queue-row').length).toBe(1);

    const rowBtn = fixture.nativeElement.querySelector('.jcw-queue-row') as HTMLButtonElement;
    rowBtn.click();
    expect(selected).toEqual(['c3']);

    comp.OnThresholdInput(0.75);
    comp.EmitReCalibrate();
    expect(thresholds).toEqual([0.75]);
    expect(recalibrated).toEqual([3]);
  });

  it('persists preferences via UserInfoEngine.Instance without touching localStorage or sessionStorage', () => {
    const localSet = vi.spyOn(Storage.prototype, 'setItem');
    TestBed.configureTestingModule({
      imports: [JudgeCalibrationWidgetComponent],
    });
    const fixture = TestBed.createComponent(JudgeCalibrationWidgetComponent);
    fixture.componentInstance.Samples = makeSamples();
    fixture.detectChanges();

    fixture.componentInstance.SetFilter('high-delta');
    fixture.componentInstance.ToggleConfusionMatrix();
    fixture.detectChanges();

    expect(setSettingDebouncedSpy).toHaveBeenCalledWith(
      JUDGE_CALIBRATION_PREFS_KEY,
      expect.stringContaining('"Filter":"high-delta"'),
    );
    expect(localSet).not.toHaveBeenCalled();
    localSet.mockRestore();
  });

  it('persists only user-changed keys and preserves host thresholds on reload (PR-10)', () => {
    TestBed.configureTestingModule({
      imports: [JudgeCalibrationWidgetComponent],
    });
    const fixture = TestBed.createComponent(JudgeCalibrationWidgetComponent);
    fixture.componentInstance.Samples = makeSamples();
    fixture.componentInstance.DecisionThreshold = 0.7;
    fixture.componentInstance.DisagreementThreshold = 0.25;
    fixture.detectChanges();

    fixture.componentInstance.SetFilter('flagged');
    expect(setSettingDebouncedSpy).toHaveBeenCalledWith(
      JUDGE_CALIBRATION_PREFS_KEY,
      JSON.stringify({ Filter: 'flagged' }),
    );

    // Reload with only Filter saved (plus an unexpected DisagreementThreshold in legacy storage)
    TestBed.resetTestingModule();
    getSettingSpy.mockReturnValue(JSON.stringify({ Filter: 'flagged', DisagreementThreshold: 0.01 }));
    TestBed.configureTestingModule({
      imports: [JudgeCalibrationWidgetComponent],
    });
    const reloaded = TestBed.createComponent(JudgeCalibrationWidgetComponent);
    reloaded.componentInstance.Samples = makeSamples();
    reloaded.componentInstance.DecisionThreshold = 0.7;
    reloaded.componentInstance.DisagreementThreshold = 0.25;
    reloaded.detectChanges();

    expect(reloaded.componentInstance.Filter).toBe('flagged');
    expect(reloaded.componentInstance.DecisionThreshold).toBe(0.7);
    expect(reloaded.componentInstance.DisagreementThreshold).toBe(0.25);
  });

  it('derives DecisionJudge verdicts from score once the user adjusts the threshold slider (PR-6)', () => {
    TestBed.configureTestingModule({
      imports: [JudgeCalibrationWidgetComponent],
    });
    const fixture = TestBed.createComponent(JudgeCalibrationWidgetComponent);
    const comp = fixture.componentInstance;
    comp.Samples = [
      {
        Id: 's1',
        CriterionKey: 'grounded',
        DecisionScore: 0.6,
        ReferenceScore: 0.3,
        DecisionPassed: true,
        ReferencePassed: false,
      },
    ];
    fixture.detectChanges();

    expect(comp.Metrics?.Confusion.FalsePositive).toBe(1);
    expect(comp.QueueRows[0].VerdictMismatch).toBe(true);

    // Move slider above DecisionScore (0.6) -> decision verdict flips from true to false
    comp.OnThresholdInput(0.75);
    fixture.detectChanges();

    expect(comp.Metrics?.Confusion.FalsePositive).toBe(0);
    expect(comp.Metrics?.Confusion.TrueNegative).toBe(1);
    expect(comp.QueueRows[0].VerdictMismatch).toBe(false);
  });

  it('renders custom DecisionLabel and ReferenceLabel truthfully (PR-3)', () => {
    TestBed.configureTestingModule({
      imports: [JudgeCalibrationWidgetComponent],
    });
    const fixture = TestBed.createComponent(JudgeCalibrationWidgetComponent);
    const comp = fixture.componentInstance;
    comp.Samples = makeSamples();
    comp.DecisionLabel = 'Automated Score';
    comp.ReferenceLabel = 'Human Feedback';
    fixture.detectChanges();

    const content = fixture.nativeElement.textContent as string;
    expect(content).toContain('Automated Score vs. Human Feedback');
    expect(content).toContain('Automated Score Pass');
    expect(content).not.toContain('DecisionJudge vs. LLMJudge');
  });
});
