import {
  ChangeDetectionStrategy,
  ChangeDetectorRef,
  Component,
  Input,
  OnInit,
  inject,
} from '@angular/core';
import {
  CompositeKey,
  Metadata,
  type IMetadataProvider,
  type IRemoteOperationProvider,
} from '@memberjunction/core';
import { SafeJSONParse, UUIDsEqual } from '@memberjunction/global';
import { BaseAngularComponent } from '@memberjunction/ng-base-types';
import { SharedService } from '@memberjunction/ng-shared';
import type {
  MatrixCellClickEvent,
  MatrixColumnClickEvent,
  MatrixRowClickEvent,
  ParetoWidgetCandidate,
  TestResultsMatrixData,
} from '@memberjunction/ng-testing';
import {
  TESTING_GET_BENCHMARK_LEADERBOARD_KEY,
  type BenchmarkDefinitionSummary,
  type GetBenchmarkLeaderboardInput,
  type GetBenchmarkLeaderboardOutput,
  type Leaderboard,
  type LeaderboardEntry,
  type LeaderboardHistory,
} from '@memberjunction/testing-engine-base';
import {
  LoadTestingWorkbenchSnapshot,
} from '../testing-workbench-data';

export type BenchmarkSortColumn =
  | 'rank'
  | 'aiConfigurationName'
  | 'mjVersion'
  | 'intelligenceIndex'
  | 'reliabilityPassK'
  | 'latencyP50Ms'
  | 'latencyP95Ms'
  | 'totalCostUsd'
  | 'valueScore';

export interface BenchmarkHeatmapRow {
  TargetId: string;
  TargetName: string;
  PillarId: string;
  Kind: 'agent' | 'prompt' | 'service';
  ScoresByConfig: Record<string, number | null>;
}

export interface BenchmarkTrendSeries {
  ConfigSlug: string;
  ConfigName: string;
  Color: string;
  Points: Array<{
    Version: string;
    Value: number;
    X: number;
    Y: number;
  }>;
  Polyline: string;
}

function parseSemverParts(version: string): number[] {
  const clean = version.trim().replace(/^v/i, '').split('-')[0];
  return clean.split('.').map((part) => {
    const parsed = Number.parseInt(part, 10);
    return Number.isFinite(parsed) ? parsed : 0;
  });
}

function compareSemver(a: string, b: string): number {
  const pa = parseSemverParts(a);
  const pb = parseSemverParts(b);
  const len = Math.max(pa.length, pb.length);
  for (let i = 0; i < len; i++) {
    const diff = (pa[i] ?? 0) - (pb[i] ?? 0);
    if (diff !== 0) return diff;
  }
  return a.localeCompare(b);
}

const CHART_WIDTH = 640; // SVG viewBox width for benchmark version regression trendline
const CHART_HEIGHT = 210; // SVG viewBox height for benchmark version regression trendline
const CHART_PAD_X = 48; // Horizontal inset keeping Y-axis labels unclipped
const CHART_PAD_Y = 24; // Vertical inset keeping top/bottom labels unclipped
const SERIES_TOKEN_COLORS: readonly string[] = [
  'var(--mj-brand-primary)',
  'var(--mj-status-success)',
  'var(--mj-status-warning)',
  'var(--mj-text-violet)',
  'var(--mj-status-info)',
  'var(--mj-status-error)',
];

/**
 * Generic, metadata-driven Testing Benchmarks workspace.
 *
 * Supports switching across any benchmark definition (defaulting to shipped `MJ Bench v1.0`),
 * auto-loading Leaderboard + Heatmap + Regression Trends from `Testing.GetBenchmarkLeaderboard`,
 * and inspecting Suite-scoped Matrix & Pareto Frontier comparisons across AI configurations.
 */
@Component({
  standalone: false,
  selector: 'app-testing-benchmarks',
  templateUrl: './testing-benchmarks.component.html',
  styleUrls: ['./testing-benchmarks.component.css'],
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class TestingBenchmarksComponent extends BaseAngularComponent implements OnInit {
  private readonly cdr = inject(ChangeDetectorRef);

  @Input() HideToolbar = false;

  public ActiveSection: 'leaderboard' | 'suite-matrix' = 'leaderboard';
  public IsLoading = false;
  public LoadError: string | null = null;
  public Definitions: BenchmarkDefinitionSummary[] = [];
  public SelectedBenchmarkId = '';
  public DataSource: 'artifact' | 'live-db' | 'none' = 'none';

  public LeaderboardPayload: Leaderboard | null = null;
  public HistoryPayload: LeaderboardHistory | null = null;

  public SortColumn: BenchmarkSortColumn = 'rank';
  public SortDirection: 'asc' | 'desc' = 'asc';
  public SelectedPillar = 'all';
  public TrendMetric: 'intelligenceIndex' | 'reliabilityPassK' = 'intelligenceIndex';
  public JsonLoaderOpen = false;
  public JsonDraft = '';
  public JsonParseError: string | null = null;

  public SortedEntries: LeaderboardEntry[] = [];
  public PillarOptions: Array<{ Id: string; Name: string }> = [];
  public HeatmapConfigs: Array<{ Slug: string; Name: string }> = [];
  public HeatmapRows: BenchmarkHeatmapRow[] = [];
  public TrendVersions: string[] = [];
  public TrendSeries: BenchmarkTrendSeries[] = [];

  // Suite-scoped Matrix & Pareto Frontier state
  public SuiteLoading = false;
  public SuiteOptions: Array<{ ID: string; Name: string }> = [];
  public SelectedSuiteId = '';
  public ParetoCandidates: ParetoWidgetCandidate[] = [];
  public MatrixData: TestResultsMatrixData | null = null;
  public SuiteTrialsCount: number | null = null;

  public readonly ChartWidth = CHART_WIDTH;
  public readonly ChartHeight = CHART_HEIGHT;
  public readonly ChartPadX = CHART_PAD_X;
  public readonly ChartPadY = CHART_PAD_Y;

  public get ActiveDefinition(): BenchmarkDefinitionSummary | null {
    return this.Definitions.find((d) => d.Id === this.SelectedBenchmarkId) ?? this.Definitions[0] ?? null;
  }

  public get SelectedSuiteName(): string {
    return this.SuiteOptions.find((s) => UUIDsEqual(s.ID, this.SelectedSuiteId))?.Name ?? 'Selected Suite';
  }

  public ngOnInit(): void {
    void this.LoadBenchmarkData();
    void this.LoadSuiteMatrixData();
  }

  public OnRefresh(): void {
    void this.LoadBenchmarkData(this.SelectedBenchmarkId || undefined);
    void this.LoadSuiteMatrixData(this.SelectedSuiteId || undefined);
  }

  public SetSection(section: 'leaderboard' | 'suite-matrix'): void {
    this.ActiveSection = section;
    this.cdr.markForCheck();
  }

  public OnSelectBenchmark(benchmarkId: string): void {
    this.SelectedBenchmarkId = benchmarkId;
    this.SelectedPillar = 'all';
    void this.LoadBenchmarkData(benchmarkId);
  }

  public OnSelectSuite(suiteId: string): void {
    this.SelectedSuiteId = suiteId;
    void this.LoadSuiteMatrixData(suiteId);
  }

  public async LoadBenchmarkData(benchmarkId?: string): Promise<void> {
    this.IsLoading = true;
    this.LoadError = null;
    this.cdr.markForCheck();
    try {
      const provider: IMetadataProvider = this.ProviderToUse ?? Metadata.Provider;
      const remote = provider as Partial<IRemoteOperationProvider>;
      if (typeof remote.RouteOperation === 'function') {
        const res = await remote.RouteOperation<GetBenchmarkLeaderboardInput, GetBenchmarkLeaderboardOutput>(
          TESTING_GET_BENCHMARK_LEADERBOARD_KEY,
          { BenchmarkId: benchmarkId ?? null },
          { provider },
        );
        if (res.Success && res.Output) {
          this.Definitions = res.Output.Definitions ?? [];
          this.SelectedBenchmarkId = res.Output.ActiveBenchmarkId || this.Definitions[0]?.Id || '';
          this.LeaderboardPayload = res.Output.Leaderboard;
          this.HistoryPayload = res.Output.History;
          this.DataSource = res.Output.Source;
          this.recomputeViewModels();
          return;
        }
        this.LoadError = res.ErrorMessage ?? 'Could not load benchmark leaderboard from server.';
      } else {
        this.LoadError = 'Current provider does not support Testing.GetBenchmarkLeaderboard.';
      }
    } catch (err) {
      this.LoadError = err instanceof Error ? err.message : 'Failed to load benchmark leaderboard.';
    } finally {
      this.IsLoading = false;
      this.cdr.markForCheck();
    }
  }

  public async LoadSuiteMatrixData(suiteId?: string): Promise<void> {
    this.SuiteLoading = true;
    this.cdr.markForCheck();
    try {
      const provider: IMetadataProvider = this.ProviderToUse ?? Metadata.Provider;
      const snap = await LoadTestingWorkbenchSnapshot(provider, suiteId ? { SuiteId: suiteId } : undefined);
      this.SuiteOptions = snap.SuiteOptions;
      if (!suiteId && this.SuiteOptions.length > 0) {
        // Default to the suite whose runs produced the Pareto candidates (richest multi-config suite), else first suite
        const preferred =
          this.SuiteOptions.find((s) => s.Name === 'MJ Bench — Sage') ??
          this.SuiteOptions.find((s) => s.Name.startsWith('MJ Bench —')) ??
          this.SuiteOptions[0];
        if (preferred) {
          this.SelectedSuiteId = preferred.ID;
          const scopedSnap = await LoadTestingWorkbenchSnapshot(provider, { SuiteId: preferred.ID });
          this.ParetoCandidates = scopedSnap.ParetoCandidates;
          this.MatrixData = scopedSnap.MatrixData;
          this.SuiteTrialsCount = scopedSnap.MaxExecutedTrials;
          return;
        }
      }
      this.ParetoCandidates = snap.ParetoCandidates;
      this.MatrixData = snap.MatrixData;
      this.SuiteTrialsCount = snap.MaxExecutedTrials;
    } finally {
      this.SuiteLoading = false;
      this.cdr.markForCheck();
    }
  }

  public OnSort(column: BenchmarkSortColumn): void {
    if (this.SortColumn === column) {
      this.SortDirection = this.SortDirection === 'asc' ? 'desc' : 'asc';
    } else {
      this.SortColumn = column;
      this.SortDirection = column === 'rank' || column === 'aiConfigurationName' || column === 'latencyP50Ms' || column === 'latencyP95Ms' || column === 'totalCostUsd'
        ? 'asc'
        : 'desc';
    }
    this.recomputeSortedEntries();
    this.cdr.markForCheck();
  }

  public OnSelectPillar(pillarId: string): void {
    this.SelectedPillar = pillarId;
    this.recomputeHeatmap();
    this.cdr.markForCheck();
  }

  public SetTrendMetric(metric: 'intelligenceIndex' | 'reliabilityPassK'): void {
    this.TrendMetric = metric;
    this.recomputeTrends();
    this.cdr.markForCheck();
  }

  public OnToggleJsonLoader(): void {
    this.JsonLoaderOpen = !this.JsonLoaderOpen;
    this.JsonParseError = null;
    this.cdr.markForCheck();
  }

  public OnApplyJsonPayload(): void {
    this.JsonParseError = null;
    const raw = this.JsonDraft.trim();
    if (!raw) {
      this.JsonParseError = 'Paste a benchmark leaderboard or history JSON document first.';
      this.cdr.markForCheck();
      return;
    }
    const parsed = SafeJSONParse<Leaderboard>(raw, false);
    if (!parsed || !Array.isArray(parsed.entries)) {
      this.JsonParseError = 'JSON must contain an "entries" array matching leaderboard.schema.json.';
      this.cdr.markForCheck();
      return;
    }
    this.LeaderboardPayload = parsed;
    this.HistoryPayload = parsed;
    this.DataSource = 'artifact';
    this.JsonLoaderOpen = false;
    this.recomputeViewModels();
    this.cdr.markForCheck();
  }

  public HeatCellStyle(score: number | null): Record<string, string> {
    if (score == null) {
      return { background: 'var(--mj-bg-surface-sunken)', color: 'var(--mj-text-muted)' };
    }
    if (score >= 85) {
      return { background: 'var(--mj-status-success-bg)', color: 'var(--mj-status-success-text)' };
    }
    if (score >= 65) {
      return { background: 'var(--mj-status-warning-bg)', color: 'var(--mj-status-warning-text)' };
    }
    return { background: 'var(--mj-status-error-bg)', color: 'var(--mj-status-error-text)' };
  }

  public AxisTickY(value: number): number {
    const plotHeight = CHART_HEIGHT - CHART_PAD_Y * 2;
    return CHART_PAD_Y + plotHeight - (value / 100) * plotHeight;
  }

  public VersionTickX(index: number): number {
    const plotWidth = CHART_WIDTH - CHART_PAD_X * 2;
    if (this.TrendVersions.length <= 1) {
      return CHART_PAD_X + plotWidth / 2;
    }
    return CHART_PAD_X + (index / (this.TrendVersions.length - 1)) * plotWidth;
  }

  public FormatLatency(ms: number | null | undefined): string {
    if (ms == null || !Number.isFinite(ms) || ms <= 0) return '—';
    return ms >= 1000 ? `${(ms / 1000).toFixed(1)}s` : `${Math.round(ms)}ms`;
  }

  public FormatCost(usd: number | null | undefined): string {
    if (usd == null || !Number.isFinite(usd)) return '—';
    return `$${usd.toFixed(usd >= 1 ? 2 : 4)}`;
  }

  public OnMatrixCellClick(event: MatrixCellClickEvent): void {
    if (event.testRunId) {
      SharedService.Instance.OpenEntityRecord('MJ: Test Runs', CompositeKey.FromID(event.testRunId));
    }
  }

  public OnMatrixRowClick(event: MatrixRowClickEvent): void {
    if (event.testId) {
      SharedService.Instance.OpenEntityRecord('MJ: Tests', CompositeKey.FromID(event.testId));
    }
  }

  public OnMatrixColumnClick(event: MatrixColumnClickEvent): void {
    if (event.suiteRunId) {
      SharedService.Instance.OpenEntityRecord('MJ: Test Suite Runs', CompositeKey.FromID(event.suiteRunId));
    }
  }

  private recomputeViewModels(): void {
    this.recomputeSortedEntries();
    this.recomputeHeatmap();
    this.recomputeTrends();
  }

  private recomputeSortedEntries(): void {
    const entries = [...(this.LeaderboardPayload?.entries ?? [])];
    const dir = this.SortDirection === 'asc' ? 1 : -1;
    entries.sort((a, b) => {
      switch (this.SortColumn) {
        case 'aiConfigurationName':
          return a.aiConfigurationName.localeCompare(b.aiConfigurationName) * dir;
        case 'mjVersion':
          return compareSemver(a.mjVersion, b.mjVersion) * dir;
        case 'intelligenceIndex':
          return (a.intelligenceIndex - b.intelligenceIndex) * dir;
        case 'reliabilityPassK':
          return (a.reliabilityPassK - b.reliabilityPassK) * dir;
        case 'latencyP50Ms':
          return (a.latencyP50Ms - b.latencyP50Ms) * dir;
        case 'latencyP95Ms':
          return (a.latencyP95Ms - b.latencyP95Ms) * dir;
        case 'totalCostUsd':
          return (a.totalCostUsd - b.totalCostUsd) * dir;
        case 'valueScore':
          return (a.valueScore - b.valueScore) * dir;
        case 'rank':
        default:
          return (a.rank - b.rank) * dir;
      }
    });
    this.SortedEntries = entries;
  }

  private recomputeHeatmap(): void {
    const entries = this.LeaderboardPayload?.entries ?? [];
    const pillarMap = new Map<string, string>();
    const configs: Array<{ Slug: string; Name: string }> = [];
    const rowMap = new Map<string, BenchmarkHeatmapRow>();

    for (const entry of entries) {
      if (!configs.some((c) => c.Slug === entry.configSlug)) {
        configs.push({ Slug: entry.configSlug, Name: entry.aiConfigurationName });
      }
      for (const p of entry.pillarScores ?? []) {
        if (!pillarMap.has(p.pillarId)) {
          pillarMap.set(p.pillarId, p.pillarName);
        }
      }
      for (const t of entry.targetScores ?? []) {
        if (this.SelectedPillar !== 'all' && t.pillarId !== this.SelectedPillar) {
          continue;
        }
        const existing = rowMap.get(t.targetId) ?? {
          TargetId: t.targetId,
          TargetName: t.targetName,
          PillarId: t.pillarId,
          Kind: t.kind,
          ScoresByConfig: {},
        };
        existing.ScoresByConfig[entry.configSlug] = t.score;
        rowMap.set(t.targetId, existing);
      }
    }

    this.PillarOptions = Array.from(pillarMap.entries()).map(([Id, Name]) => ({ Id, Name }));
    this.HeatmapConfigs = configs;
    this.HeatmapRows = Array.from(rowMap.values()).map((row) => {
      for (const cfg of configs) {
        if (!(cfg.Slug in row.ScoresByConfig)) {
          row.ScoresByConfig[cfg.Slug] = null;
        }
      }
      return row;
    });
  }

  private recomputeTrends(): void {
    const historyEntries = this.HistoryPayload?.entries ?? this.LeaderboardPayload?.entries ?? [];
    const versions = Array.from(new Set(historyEntries.map((e) => e.mjVersion))).sort(compareSemver);
    this.TrendVersions = versions;
    if (versions.length === 0) {
      this.TrendSeries = [];
      return;
    }

    const byConfig = new Map<string, { Name: string; ByVersion: Map<string, number> }>();
    for (const entry of historyEntries) {
      const bucket = byConfig.get(entry.configSlug) ?? {
        Name: entry.aiConfigurationName,
        ByVersion: new Map<string, number>(),
      };
      const value = this.TrendMetric === 'intelligenceIndex' ? entry.intelligenceIndex : entry.reliabilityPassK;
      bucket.ByVersion.set(entry.mjVersion, value);
      byConfig.set(entry.configSlug, bucket);
    }

    const series: BenchmarkTrendSeries[] = [];
    let colorIdx = 0;
    for (const [slug, cfg] of byConfig.entries()) {
      const color = SERIES_TOKEN_COLORS[colorIdx % SERIES_TOKEN_COLORS.length];
      colorIdx++;
      const points: BenchmarkTrendSeries['Points'] = [];
      versions.forEach((v, idx) => {
        const val = cfg.ByVersion.get(v);
        if (val != null) {
          points.push({
            Version: v,
            Value: val,
            X: this.VersionTickX(idx),
            Y: this.AxisTickY(val),
          });
        }
      });
      if (points.length > 0) {
        series.push({
          ConfigSlug: slug,
          ConfigName: cfg.Name,
          Color: color,
          Points: points,
          Polyline: points.map((pt) => `${pt.X.toFixed(1)},${pt.Y.toFixed(1)}`).join(' '),
        });
      }
    }
    this.TrendSeries = series;
  }
}
