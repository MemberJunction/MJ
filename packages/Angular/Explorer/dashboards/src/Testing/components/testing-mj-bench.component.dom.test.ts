import fs from 'node:fs';
import path from 'node:path';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { Component, Directive, Input } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { describe, expect, it } from 'vitest';
import type { Leaderboard, LeaderboardHistory } from '@memberjunction/testing-engine-base';
import { TestingMJBenchComponent } from './testing-mj-bench.component';

@Component({ standalone: true, selector: 'mj-loading', template: '' })
class StubLoading { @Input() text = ''; @Input() size = ''; }
@Component({ standalone: true, selector: 'mj-empty-state', template: '<div class="stub-empty">{{ Title }} {{ Message }}</div>' })
class StubEmptyState { @Input() Icon = ''; @Input() Title = ''; @Input() Message = ''; }
@Component({ standalone: true, selector: 'mj-alert', template: '<div class="stub-alert">{{ Message }}</div>' })
class StubAlert { @Input() Variant = ''; @Input() Size = ''; @Input() Message = ''; }
@Directive({ standalone: true, selector: 'button[mjButton]' })
class StubMJButton { @Input() variant = ''; @Input() size = ''; }

function makeLeaderboard(): Leaderboard {
  return {
    version: '1.0.0',
    generatedAt: '2026-12-22T12:00:00Z',
    latestMjVersion: '6.2.0',
    entries: [
      {
        rank: 1,
        benchmarkRunId: 'run-gemini',
        configSlug: 'gemini-frontier',
        aiConfigurationName: 'MJ Bench: Gemini Frontier',
        mjVersion: '6.2.0',
        gitSha: 'abc1234',
        runDate: '2026-12-22T12:00:00Z',
        intelligenceIndex: 91.2,
        reliabilityPassK: 88.5,
        latencyP50Ms: 1200,
        latencyP95Ms: 2400,
        totalCostUsd: 1.2,
        valueScore: 81.4,
        paretoOptimal: true,
        paretoRank: 1,
        pillarScores: [
          {
            pillarId: 'flagship',
            pillarName: 'Flagship Agents',
            weight: 0.4,
            tier: 1,
            intelligenceIndex: 91.2,
            reliabilityPassK: 88.5,
            latencyP50Ms: 1200,
            latencyP95Ms: 2400,
            totalCostUsd: 1.2,
            targetCount: 1,
            evaluatedCount: 1,
          },
        ],
        targetScores: [
          {
            targetId: 'agent-sage',
            targetName: 'Sage',
            pillarId: 'flagship',
            kind: 'agent',
            score: 91.2,
            passK: 88.5,
            latencyP50Ms: 1200,
            latencyP95Ms: 2400,
            totalCostUsd: 1.2,
            trialsExecuted: 3,
            trialsPassed: 3,
          },
        ],
      },
      {
        rank: 2,
        benchmarkRunId: 'run-fast',
        configSlug: 'fast',
        aiConfigurationName: 'Fast',
        mjVersion: '6.2.0',
        gitSha: 'abc1234',
        runDate: '2026-12-22T11:00:00Z',
        intelligenceIndex: 74.5,
        reliabilityPassK: 68.0,
        latencyP50Ms: 450,
        latencyP95Ms: 850,
        totalCostUsd: 0.18,
        valueScore: 166.2,
        paretoOptimal: true,
        paretoRank: 1,
        pillarScores: [
          {
            pillarId: 'flagship',
            pillarName: 'Flagship Agents',
            weight: 0.4,
            tier: 1,
            intelligenceIndex: 74.5,
            reliabilityPassK: 68.0,
            latencyP50Ms: 450,
            latencyP95Ms: 850,
            totalCostUsd: 0.18,
            targetCount: 1,
            evaluatedCount: 1,
          },
        ],
        targetScores: [
          {
            targetId: 'agent-sage',
            targetName: 'Sage',
            pillarId: 'flagship',
            kind: 'agent',
            score: 74.5,
            passK: 68.0,
            latencyP50Ms: 450,
            latencyP95Ms: 850,
            totalCostUsd: 0.18,
            trialsExecuted: 3,
            trialsPassed: 2,
          },
        ],
      },
    ],
  };
}

function makeHistory(): LeaderboardHistory {
  const lb = makeLeaderboard();
  return {
    version: '1.0.0',
    generatedAt: '2026-12-22T12:00:00Z',
    latestMjVersion: '6.2.0',
    entries: [
      { ...lb.entries[1], benchmarkRunId: 'run-fast-61', mjVersion: '6.1.0', intelligenceIndex: 70.0 },
      ...lb.entries,
    ],
  };
}

describe('TestingMJBenchComponent (DOM) & pixel regression guards', () => {
  it('renders graceful empty state with CLI instructions when entries are empty', () => {
    TestBed.configureTestingModule({
      declarations: [TestingMJBenchComponent],
      imports: [CommonModule, FormsModule, StubLoading, StubEmptyState, StubAlert, StubMJButton],
    });
    const fixture = TestBed.createComponent(TestingMJBenchComponent);
    fixture.detectChanges();

    const empty = fixture.nativeElement.querySelector('[data-testid="mj-bench-empty-state"]') as HTMLElement | null;
    expect(empty).not.toBeNull();
    expect(empty?.textContent).toContain('mj test bench run');
    expect(fixture.nativeElement.querySelector('[data-testid="mj-bench-leaderboard-table"]')).toBeNull();
  });

  it('renders sortable leaderboard, heatmap, and SVG regression trendline from payload', () => {
    TestBed.configureTestingModule({
      declarations: [TestingMJBenchComponent],
      imports: [CommonModule, FormsModule, StubLoading, StubEmptyState, StubAlert, StubMJButton],
    });
    const fixture = TestBed.createComponent(TestingMJBenchComponent);
    fixture.componentInstance.LeaderboardPayload = makeLeaderboard();
    fixture.componentInstance.HistoryPayload = makeHistory();
    fixture.detectChanges();

    const table = fixture.nativeElement.querySelector('[data-testid="mj-bench-leaderboard-table"]') as HTMLElement;
    expect(table.textContent).toContain('MJ Bench: Gemini Frontier');
    expect(table.textContent).toContain('91.2');
    expect(table.textContent).toContain('Optimal');

    fixture.componentInstance.ToggleSort('totalCostUsd');
    fixture.detectChanges();
    expect(fixture.componentInstance.SortedEntries[0].configSlug).toBe('fast');

    const heatmap = fixture.nativeElement.querySelector('[data-testid="mj-bench-heatmap-table"]') as HTMLElement;
    expect(heatmap.textContent).toContain('Sage');
    expect(heatmap.textContent).toContain('91.2');
    expect(heatmap.textContent).toContain('74.5');

    const svg = fixture.nativeElement.querySelector('[data-testid="mj-bench-trend-svg"]') as SVGElement;
    expect(svg.querySelectorAll('polyline').length).toBe(2);
    fixture.componentInstance.SetTrendMetric('reliabilityPassK');
    fixture.detectChanges();
    expect(fixture.componentInstance.TrendMetric).toBe('reliabilityPassK');
  });

  it('shows live unexported DB runs honestly without inventing zero indices or Pareto ranks', () => {
    TestBed.configureTestingModule({
      declarations: [TestingMJBenchComponent],
      imports: [CommonModule, FormsModule, StubLoading, StubEmptyState, StubAlert, StubMJButton],
    });
    const fixture = TestBed.createComponent(TestingMJBenchComponent);
    fixture.componentInstance.LiveDbRuns = [
      {
        SuiteRunId: 'sr-live-1',
        SuiteName: 'MJ Bench Flagship',
        AiConfigurationName: 'MJ Bench: Claude Frontier',
        MjVersion: '6.2.0',
        Status: 'Completed',
        StartedAt: '2026-12-22T12:00:00Z',
        PassedTests: 4,
        FailedTests: 1,
        TotalTests: 5,
        TotalCostUsd: 0.425,
      },
    ];
    fixture.detectChanges();

    expect(fixture.nativeElement.querySelector('[data-testid="mj-bench-leaderboard-table"]')).toBeNull();
    const liveTable = fixture.nativeElement.querySelector('[data-testid="mj-bench-live-runs-table"]') as HTMLElement;
    expect(liveTable).not.toBeNull();
    expect(liveTable.textContent).toContain('MJ Bench: Claude Frontier');
    expect(liveTable.textContent).toContain('4/5');
    expect(liveTable.textContent).toContain('$0.425');
    expect(liveTable.textContent).toContain('Not yet exported');
    expect(liveTable.textContent).not.toContain('Rank 1');
  });

  it('sorts MJ versions semantically on the regression trendline (6.10.0 after 6.2.0)', () => {
    TestBed.configureTestingModule({
      declarations: [TestingMJBenchComponent],
      imports: [CommonModule, FormsModule, StubLoading, StubEmptyState, StubAlert, StubMJButton],
    });
    const fixture = TestBed.createComponent(TestingMJBenchComponent);
    const lb = makeLeaderboard();
    fixture.componentInstance.LeaderboardPayload = lb;
    fixture.componentInstance.HistoryPayload = {
      version: '1.0.0',
      generatedAt: '2026-12-22T12:00:00Z',
      latestMjVersion: '6.10.0',
      entries: [
        { ...lb.entries[0], benchmarkRunId: 'r-610', mjVersion: '6.10.0', intelligenceIndex: 93 },
        { ...lb.entries[0], benchmarkRunId: 'r-62', mjVersion: '6.2.0', intelligenceIndex: 90 },
        { ...lb.entries[0], benchmarkRunId: 'r-61', mjVersion: '6.1.0', intelligenceIndex: 88 },
      ],
    };
    fixture.detectChanges();
    expect(fixture.componentInstance.TrendVersions).toEqual(['6.1.0', '6.2.0', '6.10.0']);
  });

  it('shows configMatchVerified badges for mismatch, unverified, and verified runs', () => {
    TestBed.configureTestingModule({
      declarations: [TestingMJBenchComponent],
      imports: [CommonModule, FormsModule, StubLoading, StubEmptyState, StubAlert, StubMJButton],
    });
    const fixture = TestBed.createComponent(TestingMJBenchComponent);
    const lb = makeLeaderboard();
    lb.entries[0] = { ...lb.entries[0], configMatchVerified: false };
    lb.entries[1] = { ...lb.entries[1], configMatchVerified: undefined };
    lb.entries.push({
      ...lb.entries[0],
      rank: 3,
      benchmarkRunId: 'run-verified',
      configSlug: 'claude-frontier',
      aiConfigurationName: 'MJ Bench: Claude Frontier',
      configMatchVerified: true,
    });
    fixture.componentInstance.LeaderboardPayload = lb;
    fixture.detectChanges();

    expect(
      fixture.nativeElement.querySelector('[data-testid="mj-bench-verify-gemini-frontier"]')?.textContent?.trim(),
    ).toBe('Config Mismatch');
    expect(
      fixture.nativeElement.querySelector('[data-testid="mj-bench-verify-fast"]')?.textContent?.trim(),
    ).toBe('Unverified');
    expect(
      fixture.nativeElement.querySelector('[data-testid="mj-bench-verify-claude-frontier"]')?.textContent?.trim(),
    ).toBe('Verified');
  });

  it('loads history.json into HistoryPayload and deduplicates heatmap configuration columns', () => {
    TestBed.configureTestingModule({
      declarations: [TestingMJBenchComponent],
      imports: [CommonModule, FormsModule, StubLoading, StubEmptyState, StubAlert, StubMJButton],
    });
    const fixture = TestBed.createComponent(TestingMJBenchComponent);
    const history = makeHistory();
    fixture.componentInstance.JsonDraft = JSON.stringify(history);
    fixture.componentInstance.ApplyJsonPayload();
    fixture.detectChanges();

    expect(fixture.componentInstance.TrendVersions).toEqual(['6.1.0', '6.2.0']);
    expect(fixture.componentInstance.HeatmapConfigs.map((c) => c.Slug).sort()).toEqual(['fast', 'gemini-frontier']);
    expect(fixture.componentInstance.DataSourceLabel).toContain('+ history');

    // Even if duplicate configSlug entries are passed straight via [LeaderboardPayload], columns stay unique
    fixture.componentInstance.LeaderboardPayload = history;
    fixture.detectChanges();
    expect(fixture.componentInstance.HeatmapConfigs.map((c) => c.Slug).sort()).toEqual(['fast', 'gemini-frontier']);
  });

  it('excludes partial and configMatchVerified=false runs when deriving leaderboard from history.json and recomputes ranks/Pareto', () => {
    TestBed.configureTestingModule({
      declarations: [TestingMJBenchComponent],
      imports: [CommonModule, FormsModule, StubLoading, StubEmptyState, StubAlert, StubMJButton],
    });
    const fixture = TestBed.createComponent(TestingMJBenchComponent);
    const base = makeLeaderboard().entries;
    const history: LeaderboardHistory = {
      version: '1.0.0',
      generatedAt: '2026-12-22T12:00:00Z',
      latestMjVersion: '6.2.0',
      entries: [
        { ...base[0], rank: 1, status: 'partial', coverageRatio: 0.5 },
        { ...base[1], rank: 2, configSlug: 'mismatch-cfg', aiConfigurationName: 'Mismatch', configMatchVerified: false },
        {
          ...base[0],
          rank: 5,
          benchmarkRunId: 'run-a',
          configSlug: 'config-a',
          aiConfigurationName: 'Config A',
          intelligenceIndex: 88,
          totalCostUsd: 0.6,
          paretoOptimal: false,
          paretoRank: 9,
        },
        {
          ...base[1],
          rank: 8,
          benchmarkRunId: 'run-b',
          configSlug: 'config-b',
          aiConfigurationName: 'Config B',
          intelligenceIndex: 70,
          totalCostUsd: 1.2,
          paretoOptimal: true,
          paretoRank: 1,
        },
        {
          ...base[1],
          rank: 3,
          benchmarkRunId: 'run-old',
          configSlug: 'config-old',
          aiConfigurationName: 'Old Ver',
          mjVersion: '6.1.0',
          intelligenceIndex: 99,
          totalCostUsd: 0.1,
        },
      ],
    };

    fixture.componentInstance.JsonDraft = JSON.stringify(history);
    fixture.componentInstance.ApplyJsonPayload();
    fixture.detectChanges();

    const rows = fixture.componentInstance.SortedEntries;
    expect(rows.map((r) => r.configSlug)).toEqual(['config-a', 'config-b']);
    expect(rows.map((r) => r.rank)).toEqual([1, 2]);
    expect(rows[0].paretoOptimal).toBe(true);
    expect(rows[0].paretoRank).toBe(1);
    expect(rows[1].paretoOptimal).toBe(false);
    expect(rows[1].paretoRank).toBe(2);
    expect(fixture.componentInstance.LeaderboardPayload?.latestMjVersion).toBe('6.2.0');
  });

  it('preserves CSS pixel fixes for Eval Architect drawer clearance and Runs Evaluation pill clipping', () => {
    const drawerCss = fs.readFileSync(
      path.resolve(__dirname, '../testing-dashboard.component.css'),
      'utf8',
    );
    expect(drawerCss).toContain('.copilot-body > *');
    expect(drawerCss).toContain('flex-shrink: 0;');
    expect(drawerCss).toContain('padding: 12px 12px 160px;');

    const runsSource = fs.readFileSync(
      path.resolve(__dirname, './testing-runs.component.ts'),
      'utf8',
    );
    expect(runsSource).toContain('minmax(138px, 156px)');
    expect(runsSource).toContain('.col-eval,');
  });
});
