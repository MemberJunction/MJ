import {
  ChangeDetectionStrategy,
  ChangeDetectorRef,
  Component,
  Input,
  OnInit,
  inject,
} from '@angular/core';
import { RunView } from '@memberjunction/core';
import { SafeJSONParse } from '@memberjunction/global';
import { BaseAngularComponent } from '@memberjunction/ng-base-types';
import type {
  Leaderboard,
  LeaderboardEntry,
  LeaderboardHistory,
  RunContextDetails,
} from '@memberjunction/testing-engine-base';

export type MJBenchSortColumn =
  | 'rank'
  | 'aiConfigurationName'
  | 'mjVersion'
  | 'intelligenceIndex'
  | 'reliabilityPassK'
  | 'latencyP50Ms'
  | 'latencyP95Ms'
  | 'totalCostUsd'
  | 'valueScore';

export interface MJBenchHeatmapRow {
  TargetId: string;
  TargetName: string;
  PillarId: string;
  Kind: 'agent' | 'prompt' | 'service';
  ScoresByConfig: Record<string, number | null>;
}

export interface MJBenchTrendSeries {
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

interface DBSuiteRunRow {
  ID: string;
  SuiteID: string;
  Suite: string | null;
  StartedAt: string | Date | null;
  RunContextDetails: string | null;
}

const CHART_WIDTH = 640; // ViewBox width for the MJ Version regression SVG trendline
const CHART_HEIGHT = 210; // ViewBox height for the MJ Version regression SVG trendline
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
 * Testing Workbench `MJ Bench` tab displaying:
 * 1. Artificial-Analysis-style sortable Overall Leaderboard with Pareto badges
 * 2. AI Configuration × Agent/Prompt semantic heatmap
 * 3. MJ Version regression SVG trendline (Intelligence Index & pass^k)
 */
@Component({
  standalone: false,
  selector: 'app-testing-mj-bench',
  templateUrl: './testing-mj-bench.component.html',
  styleUrls: ['./testing-mj-bench.component.css'],
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class TestingMJBenchComponent extends BaseAngularComponent implements OnInit {
  private readonly cdr = inject(ChangeDetectorRef);

  private _leaderboardPayload: Leaderboard | null = null;
  private _historyPayload: LeaderboardHistory | null = null;

  @Input()
  public set LeaderboardPayload(value: Leaderboard | null) {
    this._leaderboardPayload = value;
    this.recomputeViewModels();
    this.cdr.markForCheck();
  }
  public get LeaderboardPayload(): Leaderboard | null {
    return this._leaderboardPayload;
  }

  @Input()
  public set HistoryPayload(value: LeaderboardHistory | null) {
    this._historyPayload = value;
    this.recomputeViewModels();
    this.cdr.markForCheck();
  }
  public get HistoryPayload(): LeaderboardHistory | null {
    return this._historyPayload;
  }

  public IsLoading = false;
  public LoadError: string | null = null;
  public LiveDbEntries: LeaderboardEntry[] = [];
  public SortColumn: MJBenchSortColumn = 'rank';
  public SortDirection: 'asc' | 'desc' = 'asc';
  public SelectedPillar = 'all';
  public TrendMetric: 'intelligenceIndex' | 'reliabilityPassK' = 'intelligenceIndex';
  public JsonLoaderOpen = false;
  public JsonDraft = '';
  public JsonParseError: string | null = null;

  public SortedEntries: LeaderboardEntry[] = [];
  public PillarOptions: Array<{ Id: string; Name: string }> = [];
  public HeatmapConfigs: Array<{ Slug: string; Name: string }> = [];
  public HeatmapRows: MJBenchHeatmapRow[] = [];
  public TrendVersions: string[] = [];
  public TrendSeries: MJBenchTrendSeries[] = [];
  public readonly ChartWidth = CHART_WIDTH;
  public readonly ChartHeight = CHART_HEIGHT;
  public readonly ChartPadX = CHART_PAD_X;
  public readonly ChartPadY = CHART_PAD_Y;

  public async ngOnInit(): Promise<void> {
    this.recomputeViewModels();
    await this.LoadLiveBenchmarkRuns();
  }

  public get EffectiveEntries(): LeaderboardEntry[] {
    if (this._leaderboardPayload && this._leaderboardPayload.entries.length > 0) {
      return this._leaderboardPayload.entries;
    }
    return this.LiveDbEntries;
  }

  public get EffectiveHistoryEntries(): LeaderboardEntry[] {
    if (this._historyPayload && this._historyPayload.entries.length > 0) {
      return this._historyPayload.entries;
    }
    return this.EffectiveEntries;
  }

  public get DataSourceLabel(): string {
    if (this._leaderboardPayload && this._leaderboardPayload.entries.length > 0) {
      return `mj-bench leaderboard v${this._leaderboardPayload.version}`;
    }
    if (this.LiveDbEntries.length > 0) {
      return 'Live DB benchmark runs';
    }
    return 'No runs loaded';
  }

  public async LoadLiveBenchmarkRuns(): Promise<void> {
    if (!this.ProviderToUse) {
      return;
    }
    this.IsLoading = true;
    this.LoadError = null;
    this.cdr.markForCheck();
    try {
      const rv = RunView.FromMetadataProvider(this.ProviderToUse);
      const res = await rv.RunView<DBSuiteRunRow>({
        EntityName: 'MJ: Test Suite Runs',
        Fields: ['ID', 'SuiteID', 'Suite', 'StartedAt', 'RunContextDetails'],
        ExtraFilter: "RunContextDetails LIKE '%aiConfigurationId%'",
        OrderBy: 'StartedAt DESC',
        MaxRows: 100,
        ResultType: 'simple',
      });
      if (!res.Success) {
        this.LoadError = res.ErrorMessage || 'Could not load benchmark suite runs.';
        return;
      }
      this.LiveDbEntries = this.buildEntriesFromDbRows(res.Results ?? []);
      this.recomputeViewModels();
    } catch (error) {
      this.LoadError = error instanceof Error ? error.message : 'Failed to load live benchmark runs.';
    } finally {
      this.IsLoading = false;
      this.cdr.markForCheck();
    }
  }

  public ToggleSort(column: MJBenchSortColumn): void {
    if (this.SortColumn === column) {
      this.SortDirection = this.SortDirection === 'asc' ? 'desc' : 'asc';
    } else {
      this.SortColumn = column;
      this.SortDirection =
        column === 'intelligenceIndex' || column === 'reliabilityPassK' || column === 'valueScore'
          ? 'desc'
          : 'asc';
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
    this.recomputeTrendline();
    this.cdr.markForCheck();
  }

  public ToggleJsonLoader(): void {
    this.JsonLoaderOpen = !this.JsonLoaderOpen;
    this.JsonParseError = null;
    this.cdr.markForCheck();
  }

  public ApplyJsonPayload(): void {
    this.JsonParseError = null;
    const parsed = SafeJSONParse<Leaderboard>(this.JsonDraft);
    if (!parsed || !Array.isArray(parsed.entries)) {
      this.JsonParseError = 'Invalid JSON: expected an MJ Bench leaderboard object with an "entries" array.';
      this.cdr.markForCheck();
      return;
    }
    this._leaderboardPayload = parsed;
    this.recomputeViewModels();
    this.JsonLoaderOpen = false;
    this.cdr.markForCheck();
  }

  public HeatCellStyle(score: number | null): Record<string, string> {
    if (score === null || !Number.isFinite(score)) {
      return { background: 'var(--mj-bg-surface-sunken)', color: 'var(--mj-text-muted)' };
    }
    const clamped = Math.max(0, Math.min(100, score));
    const pct = Math.round(12 + (clamped / 100) * 34);
    if (clamped >= 80) {
      return {
        background: `color-mix(in srgb, var(--mj-status-success) ${pct}%, var(--mj-bg-surface))`,
        color: 'var(--mj-text-primary)',
      };
    }
    if (clamped >= 60) {
      return {
        background: `color-mix(in srgb, var(--mj-status-warning) ${pct}%, var(--mj-bg-surface))`,
        color: 'var(--mj-text-primary)',
      };
    }
    return {
      background: `color-mix(in srgb, var(--mj-status-error) ${pct}%, var(--mj-bg-surface))`,
      color: 'var(--mj-text-primary)',
    };
  }

  public FormatLatency(ms: number): string {
    return ms >= 1000 ? `${(ms / 1000).toFixed(2)}s` : `${Math.round(ms)}ms`;
  }

  public FormatCost(usd: number): string {
    return `$${usd.toFixed(3)}`;
  }

  public SortIcon(column: MJBenchSortColumn): string {
    if (this.SortColumn !== column) return 'fa-solid fa-sort';
    return this.SortDirection === 'asc' ? 'fa-solid fa-sort-up' : 'fa-solid fa-sort-down';
  }

  public AxisTickY(value: number): number {
    const innerHeight = CHART_HEIGHT - CHART_PAD_Y * 2;
    return CHART_PAD_Y + innerHeight * (1 - value / 100);
  }

  public VersionTickX(index: number): number {
    const innerWidth = CHART_WIDTH - CHART_PAD_X * 2;
    if (this.TrendVersions.length <= 1) {
      return CHART_PAD_X + innerWidth / 2;
    }
    return CHART_PAD_X + (innerWidth * index) / (this.TrendVersions.length - 1);
  }

  private buildEntriesFromDbRows(rows: readonly DBSuiteRunRow[]): LeaderboardEntry[] {
    const seen = new Map<string, LeaderboardEntry>();
    for (const row of rows) {
      const ctx = SafeJSONParse<RunContextDetails>(row.RunContextDetails ?? '');
      if (!ctx?.aiConfigurationId || !ctx.aiConfigurationName) continue;
      const slug = ctx.aiConfigurationName.trim().toLowerCase().replace(/[^a-z0-9]+/g, '-');
      if (seen.has(slug)) continue;
      seen.set(slug, {
        rank: seen.size + 1,
        benchmarkRunId: ctx.benchmarkRunId ?? row.ID,
        configSlug: slug,
        aiConfigurationId: ctx.aiConfigurationId,
        aiConfigurationName: ctx.aiConfigurationName,
        mjVersion: ctx.mjVersion ?? 'live-db',
        gitSha: ctx.gitSha ?? '0000000',
        runDate: new Date(row.StartedAt ?? Date.now()).toISOString(),
        intelligenceIndex: 0,
        reliabilityPassK: 0,
        latencyP50Ms: 0,
        latencyP95Ms: 0,
        totalCostUsd: 0,
        valueScore: 0,
        paretoOptimal: false,
        paretoRank: 1,
        pillarScores: [],
        targetScores: [],
      });
    }
    return [...seen.values()];
  }

  private recomputeViewModels(): void {
    this.recomputeSortedEntries();
    this.recomputePillarOptions();
    this.recomputeHeatmap();
    this.recomputeTrendline();
  }

  private recomputeSortedEntries(): void {
    const entries = [...this.EffectiveEntries];
    const dir = this.SortDirection === 'asc' ? 1 : -1;
    entries.sort((a, b) => {
      const va = a[this.SortColumn];
      const vb = b[this.SortColumn];
      if (typeof va === 'string' && typeof vb === 'string') {
        return va.localeCompare(vb) * dir;
      }
      return (Number(va) - Number(vb)) * dir;
    });
    this.SortedEntries = entries;
  }

  private recomputePillarOptions(): void {
    const map = new Map<string, string>();
    for (const entry of this.EffectiveEntries) {
      for (const pillar of entry.pillarScores) {
        if (!map.has(pillar.pillarId)) {
          map.set(pillar.pillarId, pillar.pillarName);
        }
      }
    }
    this.PillarOptions = [...map.entries()].map(([Id, Name]) => ({ Id, Name }));
  }

  private recomputeHeatmap(): void {
    const entries = this.EffectiveEntries;
    this.HeatmapConfigs = entries.map((e) => ({ Slug: e.configSlug, Name: e.aiConfigurationName }));

    const rowMap = new Map<string, MJBenchHeatmapRow>();
    for (const entry of entries) {
      for (const target of entry.targetScores) {
        if (this.SelectedPillar !== 'all' && target.pillarId !== this.SelectedPillar) continue;
        let row = rowMap.get(target.targetId);
        if (!row) {
          row = {
            TargetId: target.targetId,
            TargetName: target.targetName,
            PillarId: target.pillarId,
            Kind: target.kind,
            ScoresByConfig: {},
          };
          rowMap.set(target.targetId, row);
        }
        row.ScoresByConfig[entry.configSlug] = target.score;
      }
    }

    for (const row of rowMap.values()) {
      for (const cfg of this.HeatmapConfigs) {
        if (!(cfg.Slug in row.ScoresByConfig)) {
          row.ScoresByConfig[cfg.Slug] = null;
        }
      }
    }
    this.HeatmapRows = [...rowMap.values()];
  }

  private recomputeTrendline(): void {
    const history = this.EffectiveHistoryEntries;
    const versions = [...new Set(history.map((e) => e.mjVersion))].sort();
    this.TrendVersions = versions;
    if (versions.length === 0) {
      this.TrendSeries = [];
      return;
    }

    const byConfig = new Map<string, { name: string; byVersion: Map<string, number> }>();
    for (const entry of history) {
      let cfg = byConfig.get(entry.configSlug);
      if (!cfg) {
        cfg = { name: entry.aiConfigurationName, byVersion: new Map<string, number>() };
        byConfig.set(entry.configSlug, cfg);
      }
      cfg.byVersion.set(entry.mjVersion, entry[this.TrendMetric]);
    }

    const series: MJBenchTrendSeries[] = [];
    let colorIdx = 0;
    for (const [slug, cfg] of byConfig) {
      const points = versions
        .map((version, idx) => {
          const val = cfg.byVersion.get(version);
          if (val === undefined) return null;
          return {
            Version: version,
            Value: val,
            X: this.VersionTickX(idx),
            Y: this.AxisTickY(Math.max(0, Math.min(100, val))),
          };
        })
        .filter((pt): pt is NonNullable<typeof pt> => pt !== null);

      if (points.length === 0) continue;
      series.push({
        ConfigSlug: slug,
        ConfigName: cfg.name,
        Color: SERIES_TOKEN_COLORS[colorIdx % SERIES_TOKEN_COLORS.length],
        Points: points,
        Polyline: points.map((p) => `${p.X.toFixed(1)},${p.Y.toFixed(1)}`).join(' '),
      });
      colorIdx += 1;
    }
    this.TrendSeries = series;
  }
}
