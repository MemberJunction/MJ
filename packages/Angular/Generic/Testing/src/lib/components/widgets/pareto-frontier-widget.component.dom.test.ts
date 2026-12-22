import { beforeEach, describe, expect, it, vi } from 'vitest';
import { TestBed } from '@angular/core/testing';
import { UserInfoEngine } from '@memberjunction/core-entities';
import {
  PARETO_WIDGET_PREFS_KEY,
  ParetoFrontierWidgetComponent,
  type ParetoWidgetCandidate,
} from './pareto-frontier-widget.component';

function makeCandidates(): ParetoWidgetCandidate[] {
  return [
    {
      Id: 'fast-cheap',
      Label: 'Fast Model',
      CostUSD: 0.02,
      Accuracy: 0.84,
      LatencyMs: 250,
      PassAtKByK: { 1: 0.84, 3: 0.93, 5: 0.97 },
    },
    {
      Id: 'balanced',
      Label: 'Balanced Model',
      CostUSD: 0.05,
      Accuracy: 0.92,
      LatencyMs: 600,
      PassAtKByK: { 1: 0.92, 3: 0.97, 5: 0.99 },
    },
    {
      Id: 'dominated',
      Label: 'Expensive Weak',
      CostUSD: 0.08,
      Accuracy: 0.85,
      LatencyMs: 900,
      PassAtKByK: { 1: 0.85, 3: 0.91, 5: 0.94 },
    },
    {
      Id: 'gate-fail',
      Label: 'Unsafe Model',
      CostUSD: 0.01,
      Accuracy: 0.98,
      LatencyMs: 120,
      GateFailures: 2,
      PassAtKByK: { 1: 0.98, 3: 0.99, 5: 0.99 },
    },
  ];
}

describe('ParetoFrontierWidgetComponent (DOM)', () => {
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

  it('plots optimal, dominated, and gate-excluded SVG nodes with accessible labels and frontier polyline', () => {
    TestBed.configureTestingModule({
      imports: [ParetoFrontierWidgetComponent],
    });
    const fixture = TestBed.createComponent(ParetoFrontierWidgetComponent);
    const comp = fixture.componentInstance;
    comp.Candidates = makeCandidates();
    comp.TrialsCount = 5;
    fixture.detectChanges();

    const text = fixture.nativeElement.textContent as string;
    expect(text).toContain('2 Optimal');
    expect(text).toContain('1 Dominated');
    expect(text).toContain('1 Gate Failed');
    expect(fixture.nativeElement.querySelectorAll('.pfw-point').length).toBe(4);
    expect(fixture.nativeElement.querySelector('.pfw-frontier-line')).not.toBeNull();
    expect(fixture.nativeElement.querySelector('.pfw-optimal')).not.toBeNull();
    expect(fixture.nativeElement.querySelector('.pfw-dominated')).not.toBeNull();
    expect(fixture.nativeElement.querySelector('.pfw-excluded')).not.toBeNull();
    const firstSvgPoint = fixture.nativeElement.querySelector('.pfw-point') as SVGGElement;
    expect(firstSvgPoint.getAttribute('aria-label')).toContain('cost');
  });

  it('emits PointSelected and PointHovered on click/keyboard and hover', () => {
    TestBed.configureTestingModule({
      imports: [ParetoFrontierWidgetComponent],
    });
    const fixture = TestBed.createComponent(ParetoFrontierWidgetComponent);
    const comp = fixture.componentInstance;
    comp.Candidates = makeCandidates();
    fixture.detectChanges();

    const selected: string[] = [];
    const hovered: Array<string | null> = [];
    comp.PointSelected.subscribe((p) => selected.push(p.Candidate.Id));
    comp.PointHovered.subscribe((p) => hovered.push(p ? p.Candidate.Id : null));

    const firstPoint = comp.VisiblePlotPoints[0];
    comp.SetHoveredPoint(firstPoint);
    fixture.detectChanges();
    expect(hovered).toEqual([firstPoint.Evaluated.Candidate.Id]);
    expect(fixture.nativeElement.querySelector('.pfw-tooltip')).not.toBeNull();

    comp.OnPointKeydown(new KeyboardEvent('keydown', { key: 'Enter' }), firstPoint);
    expect(selected).toEqual([firstPoint.Evaluated.Candidate.Id]);

    comp.SetHoveredPoint(null);
    fixture.detectChanges();
    expect(hovered[hovered.length - 1]).toBeNull();
  });

  it('persists preferences via UserInfoEngine.Instance without touching localStorage or sessionStorage', () => {
    const localSet = vi.spyOn(Storage.prototype, 'setItem');
    TestBed.configureTestingModule({
      imports: [ParetoFrontierWidgetComponent],
    });
    const fixture = TestBed.createComponent(ParetoFrontierWidgetComponent);
    const comp = fixture.componentInstance;
    comp.Candidates = makeCandidates();
    fixture.detectChanges();

    const passKChanges: number[] = [];
    comp.PassKChange.subscribe((k) => passKChanges.push(k));

    comp.SetPassK(3);
    comp.ToggleShowDominated();
    fixture.detectChanges();

    expect(passKChanges).toEqual([3]);
    expect(fixture.nativeElement.querySelectorAll('.pfw-point').length).toBe(2); // optimal only
    expect(setSettingDebouncedSpy).toHaveBeenCalledWith(
      PARETO_WIDGET_PREFS_KEY,
      expect.stringContaining('"SelectedPassK":3'),
    );
    expect(localSet).not.toHaveBeenCalled();
    localSet.mockRestore();
  });

  it('restores saved SelectedPassK without overwriting unstored host inputs (PR-9) and uses role="group" (PR-12)', () => {
    getSettingSpy.mockReturnValue(JSON.stringify({ SelectedPassK: 5 }));
    TestBed.configureTestingModule({
      imports: [ParetoFrontierWidgetComponent],
    });
    const fixture = TestBed.createComponent(ParetoFrontierWidgetComponent);
    const comp = fixture.componentInstance;
    comp.Candidates = makeCandidates();
    comp.ShowDominated = false;
    comp.ShowLabels = false;
    fixture.detectChanges();

    expect(comp.SelectedPassK).toBe(5);
    expect(comp.ShowDominated).toBe(false);
    expect(comp.ShowLabels).toBe(false);

    const svg = fixture.nativeElement.querySelector('svg.pfw-svg') as SVGElement;
    expect(svg.getAttribute('role')).toBe('group');
    expect(svg.getAttribute('aria-label')).toContain('pass@5');
  });

  it('shows dash badge when a candidate omits the selected pass@k (PR-7)', () => {
    TestBed.configureTestingModule({
      imports: [ParetoFrontierWidgetComponent],
    });
    const fixture = TestBed.createComponent(ParetoFrontierWidgetComponent);
    const comp = fixture.componentInstance;
    comp.Candidates = [
      { Id: 'full', Label: 'Full', CostUSD: 0.02, Accuracy: 0.9, PassAtKByK: { 1: 0.9, 5: 0.99 } },
      { Id: 'truncated', Label: 'Truncated', CostUSD: 0.01, Accuracy: 0.8, PassAtKByK: { 1: 0.8 } },
    ];
    comp.SelectedPassK = 5;
    fixture.detectChanges();

    expect(comp.MissingPassKCount).toBe(1);
    expect(comp.PlotPoints).toHaveLength(1);
    expect(fixture.nativeElement.textContent as string).toContain('1 pass@5: —');
  });

  it('falls back to an available pass@k for display when saved SelectedPassK is missing (PR-5)', () => {
    getSettingSpy.mockReturnValue(JSON.stringify({ SelectedPassK: 5 }));
    TestBed.configureTestingModule({
      imports: [ParetoFrontierWidgetComponent],
    });
    const fixture = TestBed.createComponent(ParetoFrontierWidgetComponent);
    const comp = fixture.componentInstance;
    comp.Candidates = [
      { Id: 'only-k1', Label: 'Only K1', CostUSD: 0.02, Accuracy: 0.85, PassAtKByK: { 1: 0.85 } },
    ];
    fixture.detectChanges();

    expect(comp.SelectedPassK).toBe(5); // Saved preference is preserved
    expect(comp.EffectivePassK).toBe(1); // Display falls back to available k
    expect(comp.PlotPoints).toHaveLength(1);
    expect(fixture.nativeElement.textContent as string).not.toContain('No Pareto Data');
    const svg = fixture.nativeElement.querySelector('svg.pfw-svg') as SVGElement;
    expect(svg.getAttribute('aria-label')).toContain('pass@1');
    expect(setSettingDebouncedSpy).not.toHaveBeenCalled();
  });

  it('formats all Pareto X-axis ticks with uniform decimal places', () => {
    TestBed.configureTestingModule({
      imports: [ParetoFrontierWidgetComponent],
    });
    const fixture = TestBed.createComponent(ParetoFrontierWidgetComponent);
    const comp = fixture.componentInstance;
    comp.Candidates = [
      { Id: 'a', Label: 'A', CostUSD: 0.059, Accuracy: 0.8 },
      { Id: 'b', Label: 'B', CostUSD: 0.12, Accuracy: 0.9 },
    ];
    fixture.detectChanges();

    const decimalCounts = comp.XTicks.map((tick) => {
      const match = tick.Label.match(/\.(\d+)$/);
      return match ? match[1].length : 0;
    });
    expect(new Set(decimalCounts).size).toBe(1);
    expect(decimalCounts[0]).toBe(3);
  });
});
