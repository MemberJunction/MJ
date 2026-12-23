import { NO_ERRORS_SCHEMA } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { FormsModule } from '@angular/forms';
import { describe, expect, it, vi } from 'vitest';
import type { IMetadataProvider } from '@memberjunction/core';
import type { GetBenchmarkLeaderboardOutput, Leaderboard } from '@memberjunction/testing-engine-base';
import { TestingBenchmarksComponent } from './testing-benchmarks.component';

const SAMPLE_LEADERBOARD: Leaderboard = {
  version: '1.0.0',
  generatedAt: '2026-12-23T00:00:00.000Z',
  latestMjVersion: '6.3.0',
  entries: [
    {
      rank: 1,
      benchmarkRunId: 'run-std',
      configSlug: 'standard',
      aiConfigurationName: 'Standard',
      mjVersion: '6.3.0',
      gitSha: 'abc',
      runDate: '2026-12-23T00:00:00.000Z',
      status: 'complete',
      coverageRatio: 1,
      intelligenceIndex: 82.4,
      reliabilityPassK: 76.0,
      latencyP50Ms: 1200,
      latencyP95Ms: 2100,
      totalCostUsd: 0.45,
      valueScore: 71.5,
      paretoOptimal: true,
      paretoRank: 1,
      pillarScores: [
        {
          pillarId: 'agents',
          pillarName: 'Agents',
          weight: 1,
          tier: 1,
          intelligenceIndex: 82.4,
          reliabilityPassK: 76.0,
          latencyP50Ms: 1200,
          latencyP95Ms: 2100,
          totalCostUsd: 0.45,
          targetCount: 1,
          evaluatedCount: 1,
        },
      ],
      targetScores: [
        {
          targetId: 'sage',
          targetName: 'Sage',
          pillarId: 'agents',
          kind: 'agent',
          score: 89.7,
          passK: 85.0,
          latencyP50Ms: 1200,
          latencyP95Ms: 2100,
          totalCostUsd: 0.12,
          trialsExecuted: 3,
          trialsPassed: 3,
        },
      ],
    },
  ],
};

function mockProvider(output: GetBenchmarkLeaderboardOutput): IMetadataProvider {
  return {
    Entities: [],
    RouteOperation: vi.fn(async () => ({ Success: true, Output: output })),
  } as unknown as IMetadataProvider;
}

describe('TestingBenchmarksComponent (DOM)', () => {
  it('auto-loads benchmark definitions and renders leaderboard + target heatmap', async () => {
    TestBed.configureTestingModule({
      imports: [FormsModule],
      declarations: [TestingBenchmarksComponent],
      schemas: [NO_ERRORS_SCHEMA],
    });
    const fixture = TestBed.createComponent(TestingBenchmarksComponent);
    const comp = fixture.componentInstance;
    comp.Provider = mockProvider({
      Definitions: [
        {
          Id: 'mj-bench-v1',
          Name: 'MJ Bench v1.0',
          Version: '1.0.0',
          Description: 'Default benchmark',
          Source: 'repository',
          PillarCount: 1,
          TargetCount: 1,
        },
      ],
      ActiveBenchmarkId: 'mj-bench-v1',
      Leaderboard: SAMPLE_LEADERBOARD,
      History: SAMPLE_LEADERBOARD,
      Source: 'artifact',
    });

    await comp.LoadBenchmarkData();
    fixture.detectChanges();

    expect(comp.SortedEntries.length).toBe(1);
    expect(comp.HeatmapRows.length).toBe(1);
    expect(comp.HeatmapRows[0].TargetName).toBe('Sage');
    expect(comp.FormatMetric(null, 1)).toBe('—');
    expect(comp.FormatMetric(82.45, 1, '%')).toBe('82.5%');
  });

  it('surfaces server warnings and rejects malformed JSON imports without crashing', async () => {
    TestBed.configureTestingModule({
      imports: [FormsModule],
      declarations: [TestingBenchmarksComponent],
      schemas: [NO_ERRORS_SCHEMA],
    });
    const fixture = TestBed.createComponent(TestingBenchmarksComponent);
    const comp = fixture.componentInstance;
    comp.Provider = mockProvider({
      Definitions: [],
      ActiveBenchmarkId: 'custom-bench',
      Leaderboard: null,
      History: null,
      Source: 'none',
      Warning: 'No leaderboard artifact found for "Custom Bench".',
    });

    await comp.LoadBenchmarkData('custom-bench');
    expect(comp.LeaderboardWarning).toContain('Custom Bench');
    expect(comp.SortedEntries.length).toBe(0);

    comp.JsonDraft = '{"entries":[{"bad":true}]}';
    comp.OnApplyJsonPayload();
    expect(comp.JsonParseError).toContain('configSlug');
  });
});
