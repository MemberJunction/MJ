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
  NormalizeLeaderboardEntryMetadata,
  TESTING_GET_BENCHMARK_LEADERBOARD_KEY,
  type BenchmarkConfigKind,
  type BenchmarkDefinitionSummary,
  type GetBenchmarkLeaderboardInput,
  type GetBenchmarkLeaderboardOutput,
  type Leaderboard,
  type LeaderboardEntry,
  type LeaderboardHistory,
} from '@memberjunction/testing-engine-base';
import {
  LoadBenchmarkSuiteOptions,
  LoadTestingWorkbenchSnapshot,
} from '../testing-workbench-data';
import {
  LoadTestingWorkbenchFilters,
  SaveTestingWorkbenchFilters,
} from '../testing-workbench-prefs';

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

export type BenchmarkKindFilter = 'all' | BenchmarkConfigKind;

export interface BenchmarkHeatmapConfigColumn {
  Slug: string;
  Name: string;
  ConfigKind: BenchmarkConfigKind;
  Vendor?: string;
  ModelsUsedLabel: string;
  IsInconclusive: boolean;
}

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

function isValidLeaderboardEntry(raw: unknown): raw is LeaderboardEntry {
  if (!raw || typeof raw !== 'object') return false;
  const e = raw as Record<string, unknown>;
  return typeof e['configSlug'] === 'string' && typeof e['aiConfigurationName'] === 'string';
}

const CHART_WIDTH = 640; // SVG viewBox width for benchmark version regression trendline
const CHART_HEIGHT = 210; // SVG viewBox height for benchmark version regression trendline
const CHART_PAD_X = 48; // Horizontal inset keeping Y-axis labels unclipped
const CHART_PAD_Y = 24; // Vertical inset keeping top/bottom labels unclipped
const SERIES_TOKEN_COLORS: readonly string[] = [
  'var(--mj-brand-primary)',
  'var(--mj-status-success)',
  'var(--mj-status-warning)',
  'var(--mj-status-info)',
  'var(--mj-status-error)',
];

/**
 * Generic, metadata-driven Testing Benchmarks workspace.
 *
 * Supports switching across any benchmark definition (defaulting to shipped `MJ Bench v1.0`),
 * filtering across Single Models, Model Families, Blended Configs, and Vendors, inspecting
 * `Inconclusive` verdicts and `ModelsUsed` provenance, and lazily exploring Suite-scoped
 * Matrix & Pareto Frontier comparisons across AI configurations.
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
  public LeaderboardWarning: string | null = null;
  public Definitions: BenchmarkDefinitionSummary[] = [];
  public SelectedBenchmarkId = '';
  public DataSource: 'artifact' | 'live-db' | 'none' = 'none';

  public LeaderboardPayload: Leaderboard | null = null;
  public HistoryPayload: LeaderboardHistory | null = null;

  public SortColumn: BenchmarkSortColumn = 'rank';
  public SortDirection: 'asc' | 'desc' = 'asc';
  public SelectedConfigKind: BenchmarkKindFilter = 'all';
  public SelectedVendor = 'all';
  public SelectedPillar = 'all';
  public TrendMetric: 'intelligenceIndex' | 'reliabilityPassK' = 'intelligenceIndex';
  public JsonLoaderOpen = false;
  public JsonDraft = '';
  public JsonParseError: string | null = null;

  public TotalEntryCount = 0;
  public AvailableVendors: string[] = [];
  public KindCounts: Record<BenchmarkKindFilter, number> = {
    all: 0,
    'single-model': 0,
    'model-family': 0,
    'blended-config': 0,
  };
  public SortedEntries: LeaderboardEntry[] = [];
  public PillarOptions: Array<{ Id: string; Name: string }> = [];
  public HeatmapConfigs: BenchmarkHeatmapConfigColumn[] = [];
  public HeatmapRows: BenchmarkHeatmapRow[] = [];
  public TrendVersions: string[] = [];
  public TrendSeries: BenchmarkTrendSeries[] = [];

  // Suite-scoped Matrix & Pareto Frontier state (loaded lazily on first visit to Suite Matrix)
  public SuiteLoading = false;
  public SuiteLoaded = false;
  public SuiteLoadError: string | null = null;
  public SuiteOptions: Array<{ ID: string; Name: string }> = [];
  public SelectedSuiteId = '';
  public SelectedPassK = 1;
  public ParetoCandidates: ParetoWidgetCandidate[] = [];
  public MatrixData: TestResultsMatrixData | null = null;
  public SuiteTrialsCount: number | null = null;

  public readonly ChartWidth = CHART_WIDTH;
  public readonly ChartHeight = CHART_HEIGHT;
  public readonly ChartPadX = CHART_PAD_X;
  public readonly ChartPadY = CHART_PAD_Y;

  private leaderboardRequestSeq = 0;
  private matrixRequestSeq = 0;

  public get ActiveDefinition(): BenchmarkDefinitionSummary | null {
    return this.Definitions.find((d) => d.Id === this.SelectedBenchmarkId) ?? this.Definitions[0] ?? null;
  }

  public get SelectedSuiteName(): string {
    return this.SuiteOptions.find((s) => UUIDsEqual(s.ID, this.SelectedSuiteId))?.Name ?? 'Selected Suite';
  }

  public get HasActiveEntryFilters(): boolean {
    return this.SelectedConfigKind !== 'all' || this.SelectedVendor !== 'all';
  }

  public ngOnInit(): void {
    this.SelectedPassK = LoadTestingWorkbenchFilters().Matrix.PassK;
    void this.LoadBenchmarkData();
  }

  public OnRefresh(): void {
    void this.LoadBenchmarkData(this.SelectedBenchmarkId || undefined);
    if (this.ActiveSection === 'suite-matrix' || this.SuiteLoaded) {
      void this.LoadSuiteMatrixData(this.SelectedSuiteId || undefined);
    }
  }

  public SetSection(section: 'leaderboard' | 'suite-matrix'): void {
    this.ActiveSection = section;
    if (section === 'suite-matrix' && !this.SuiteLoaded && !this.SuiteLoading) {
      void this.LoadSuiteMatrixData(this.SelectedSuiteId || undefined);
    }
    this.cdr.markForCheck();
  }

  public OnSelectBenchmark(benchmarkId: string): void {
    this.SelectedBenchmarkId = benchmarkId;
    this.SelectedPillar = 'all';
    this.SelectedConfigKind = 'all';
    this.SelectedVendor = 'all';
    void this.LoadBenchmarkData(benchmarkId);
  }

  public OnSelectConfigKind(kind: BenchmarkKindFilter): void {
    this.SelectedConfigKind = kind;
    this.recomputeViewModels();
    this.cdr.markForCheck();
  }

  public OnSelectVendor(vendor: string): void {
    this.SelectedVendor = vendor;
    this.recomputeViewModels();
    this.cdr.markForCheck();
  }

  public OnResetEntryFilters(): void {
    this.SelectedConfigKind = 'all';
    this.SelectedVendor = 'all';
    this.recomputeViewModels();
    this.cdr.markForCheck();
  }

  public OnSelectSuite(suiteId: string): void {
    this.SelectedSuiteId = suiteId;
    void this.LoadSuiteMatrixData(suiteId);
  }

  public OnPassKChange(k: number): void {
    this.SelectedPassK = k;
    const filters = LoadTestingWorkbenchFilters();
    filters.Matrix.PassK = k;
    void SaveTestingWorkbenchFilters(filters);
    this.cdr.markForCheck();
  }

  public async LoadBenchmarkData(benchmarkId?: string): Promise<void> {
    const seq = ++this.leaderboardRequestSeq;
    this.IsLoading = true;
    this.LoadError = null;
    this.LeaderboardWarning = null;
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
        if (seq !== this.leaderboardRequestSeq) return;
        if (res.Success && res.Output) {
          this.Definitions = res.Output.Definitions ?? [];
          this.SelectedBenchmarkId = res.Output.ActiveBenchmarkId || this.Definitions[0]?.Id || '';
          this.LeaderboardPayload = this.normalizeLeaderboard(res.Output.Leaderboard);
          this.HistoryPayload = this.normalizeLeaderboard(res.Output.History);
          this.DataSource = res.Output.Source;
          this.LeaderboardWarning = res.Output.Warning ?? null;
          this.recomputeFilterCatalog();
          this.recomputeViewModels();
          return;
        }
        this.LoadError = res.ErrorMessage ?? 'Could not load benchmark leaderboard from server.';
      } else {
        this.LoadError = 'Current provider does not support Testing.GetBenchmarkLeaderboard.';
      }
    } catch (err) {
      if (seq !== this.leaderboardRequestSeq) return;
      this.LoadError = err instanceof Error ? err.message : 'Failed to load benchmark leaderboard.';
    } finally {
      if (seq === this.leaderboardRequestSeq) {
        this.IsLoading = false;
        this.cdr.markForCheck();
      }
    }
  }

  public async LoadSuiteMatrixData(suiteId?: string): Promise<void> {
    const seq = ++this.matrixRequestSeq;
    this.SuiteLoading = true;
    this.SuiteLoadError = null;
    this.cdr.markForCheck();
    try {
      const provider: IMetadataProvider = this.ProviderToUse ?? Metadata.Provider;
      let targetSuiteId = suiteId?.trim() || this.SelectedSuiteId;

      if (this.SuiteOptions.length === 0 || !targetSuiteId) {
        const opts = await LoadBenchmarkSuiteOptions(provider);
        if (seq !== this.matrixRequestSeq) return;
        this.SuiteOptions = opts.Suites;
        if (opts.ErrorMessage) {
          this.SuiteLoadError = opts.ErrorMessage;
        }
        if (!targetSuiteId) {
          targetSuiteId = opts.RecommendedSuiteId;
        }
      }

      this.SelectedSuiteId = targetSuiteId;
      if (!targetSuiteId) {
        this.ParetoCandidates = [];
        this.MatrixData = null;
        this.SuiteTrialsCount = null;
        this.SuiteLoaded = true;
        return;
      }

      const snap = await LoadTestingWorkbenchSnapshot(provider, { SuiteId: targetSuiteId });
      if (seq !== this.matrixRequestSeq) return;
      this.ParetoCandidates = snap.ParetoCandidates;
      this.MatrixData = snap.MatrixData;
      this.SuiteTrialsCount = snap.MaxExecutedTrials;
      if (snap.LoadErrors.length > 0) {
        this.SuiteLoadError = snap.LoadErrors.join(' ');
      }
      this.SuiteLoaded = true;
    } catch (err) {
      if (seq !== this.matrixRequestSeq) return;
      this.SuiteLoadError = err instanceof Error ? err.message : 'Failed to load suite matrix and Pareto frontier.';
    } finally {
      if (seq === this.matrixRequestSeq) {
        this.SuiteLoading = false;
        this.cdr.markForCheck();
      }
    }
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
      this.JsonParseError = 'Paste a benchmark leaderboard or history JSON payload.';
      this.cdr.markForCheck();
      return;
    }
    const parsed = SafeJSONParse<Leaderboard | LeaderboardHistory>(raw, false);
    if (!parsed || !Array.isArray(parsed.entries) || !parsed.entries.every(isValidLeaderboardEntry)) {
      this.JsonParseError = 'Invalid JSON: expected an object with an "entries" array containing configSlug and aiConfigurationName.';
      this.cdr.markForCheck();
      return;
    }
    const normalizedEntries = parsed.entries.map((entry) =>
      NormalizeLeaderboardEntryMetadata({
        ...entry,
        pillarScores: Array.isArray(entry.pillarScores) ? entry.pillarScores : [],
        targetScores: Array.isArray(entry.targetScores) ? entry.targetScores : [],
      }),
    );
    const normalizedPayload: Leaderboard = { ...(parsed as Leaderboard), entries: normalizedEntries };
    this.LeaderboardPayload = normalizedPayload;
    this.HistoryPayload = { ...(parsed as LeaderboardHistory), entries: normalizedEntries };
    this.DataSource = 'artifact';
    this.LeaderboardWarning = null;
    this.JsonLoaderOpen = false;
    this.SelectedConfigKind = 'all';
    this.SelectedVendor = 'all';
    this.recomputeFilterCatalog();
    this.recomputeViewModels();
    this.cdr.markForCheck();
  }

  public OnSort(col: BenchmarkSortColumn): void {
    if (this.SortColumn === col) {
      this.SortDirection = this.SortDirection === 'asc' ? 'desc' : 'asc';
    } else {
      this.SortColumn = col;
      this.SortDirection = col === 'rank' || col === 'aiConfigurationName' || col === 'latencyP50Ms' || col === 'latencyP95Ms' || col === 'totalCostUsd' ? 'asc' : 'desc';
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

  public ConfigKindLabel(kind?: BenchmarkConfigKind): string {
    switch (kind) {
      case 'single-model':
        return 'Single Model';
      case 'model-family':
        return 'Model Family';
      case 'blended-config':
      default:
        return 'Blended';
    }
  }

  public ModelsUsedLabel(entry: LeaderboardEntry): string {
    const models = entry.modelsUsed ?? [];
    return models.length > 0 ? models.join(', ') : '';
  }

  public InconclusiveTooltip(entry: LeaderboardEntry): string {
    const reason = entry.inconclusiveReason ?? 'infrastructure or judge error';
    const detail = entry.inconclusiveDetail ? ` — ${entry.inconclusiveDetail}` : '';
    return `Inconclusive run (${reason})${detail}`;
  }

  public FormatMetric(value: number | null | undefined, digits = 1, suffix = ''): string {
    if (value == null || !Number.isFinite(value)) return '—';
    return `${value.toFixed(digits)}${suffix}`;
  }

  public FormatLatency(ms: number | null | undefined): string {
    if (ms == null || !Number.isFinite(ms) || ms <= 0) return '—';
    return ms >= 1000 ? `${(ms / 1000).toFixed(1)}s` : `${Math.round(ms)}ms`;
  }

  public FormatCost(usd: number | null | undefined): string {
    if (usd == null || !Number.isFinite(usd)) return '—';
    return usd < 0.01 ? `$${usd.toFixed(4)}` : `$${usd.toFixed(2)}`;
  }

  public HeatCellStyle(score: number | null | undefined): Record<string, string> {
    if (score == null || !Number.isFinite(score)) {
      return { background: 'transparent', color: 'var(--mj-text-muted)' };
    }
    if (score >= 85) {
      return { background: 'color-mix(in srgb, var(--mj-status-success) 16%, transparent)', color: 'var(--mj-status-success-text)' };
    }
    if (score >= 65) {
      return { background: 'color-mix(in srgb, var(--mj-status-warning) 16%, transparent)', color: 'var(--mj-status-warning-text)' };
    }
    return { background: 'color-mix(in srgb, var(--mj-status-error) 16%, transparent)', color: 'var(--mj-status-error-text)' };
  }

  public AxisTickY(value: number): number {
    const clamped = Math.max(0, Math.min(100, value));
    const usable = CHART_HEIGHT - CHART_PAD_Y * 2;
    return CHART_PAD_Y + usable * (1 - clamped / 100);
  }

  public VersionTickX(index: number): number {
    const count = this.TrendVersions.length;
    const usable = CHART_WIDTH - CHART_PAD_X * 2;
    if (count <= 1) return CHART_WIDTH / 2;
    return CHART_PAD_X + (usable * index) / (count - 1);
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

  private normalizeLeaderboard<T extends Leaderboard | LeaderboardHistory>(payload: T | null): T | null {
    if (!payload) return null;
    return {
      ...payload,
      entries: (payload.entries ?? []).map((entry) => NormalizeLeaderboardEntryMetadata(entry)),
    };
  }

  private matchesActiveFilters(entry: LeaderboardEntry): boolean {
    const kind = entry.configKind ?? 'blended-config';
    if (this.SelectedConfigKind !== 'all' && kind !== this.SelectedConfigKind) {
      return false;
    }
    if (this.SelectedVendor !== 'all') {
      const vendor = (entry.vendor ?? '').trim();
      if (vendor.toLowerCase() !== this.SelectedVendor.toLowerCase()) {
        return false;
      }
    }
    return true;
  }

  private recomputeFilterCatalog(): void {
    const entries = this.LeaderboardPayload?.entries ?? [];
    this.TotalEntryCount = entries.length;
    const counts: Record<BenchmarkKindFilter, number> = {
      all: entries.length,
      'single-model': 0,
      'model-family': 0,
      'blended-config': 0,
    };
    const vendors = new Set<string>();
    for (const entry of entries) {
      const kind = entry.configKind ?? 'blended-config';
      counts[kind] += 1;
      if (entry.vendor?.trim()) {
        vendors.add(entry.vendor.trim());
      }
    }
    this.KindCounts = counts;
    this.AvailableVendors = [...vendors].sort((a, b) => a.localeCompare(b));
    if (this.SelectedVendor !== 'all' && !this.AvailableVendors.includes(this.SelectedVendor)) {
      this.SelectedVendor = 'all';
    }
  }

  private recomputeViewModels(): void {
    this.recomputeSortedEntries();
    this.recomputeHeatmap();
    this.recomputeTrends();
  }

  private recomputeSortedEntries(): void {
    const entries = (this.LeaderboardPayload?.entries ?? []).filter((e) => this.matchesActiveFilters(e));
    const dir = this.SortDirection === 'asc' ? 1 : -1;
    entries.sort((a, b) => {
      switch (this.SortColumn) {
        case 'aiConfigurationName':
          return a.aiConfigurationName.localeCompare(b.aiConfigurationName) * dir;
        case 'mjVersion':
          return compareSemver(a.mjVersion ?? '', b.mjVersion ?? '') * dir;
        case 'intelligenceIndex':
          return ((a.intelligenceIndex ?? -1) - (b.intelligenceIndex ?? -1)) * dir;
        case 'reliabilityPassK':
          return ((a.reliabilityPassK ?? -1) - (b.reliabilityPassK ?? -1)) * dir;
        case 'latencyP50Ms':
          return ((a.latencyP50Ms ?? Number.MAX_SAFE_INTEGER) - (b.latencyP50Ms ?? Number.MAX_SAFE_INTEGER)) * dir;
        case 'latencyP95Ms':
          return ((a.latencyP95Ms ?? Number.MAX_SAFE_INTEGER) - (b.latencyP95Ms ?? Number.MAX_SAFE_INTEGER)) * dir;
        case 'totalCostUsd':
          return ((a.totalCostUsd ?? Number.MAX_SAFE_INTEGER) - (b.totalCostUsd ?? Number.MAX_SAFE_INTEGER)) * dir;
        case 'valueScore':
          return ((a.valueScore ?? -1) - (b.valueScore ?? -1)) * dir;
        case 'rank':
        default:
          return ((a.rank ?? Number.MAX_SAFE_INTEGER) - (b.rank ?? Number.MAX_SAFE_INTEGER)) * dir;
      }
    });
    this.SortedEntries = entries;
  }

  private recomputeHeatmap(): void {
    const entries = (this.LeaderboardPayload?.entries ?? []).filter((e) => this.matchesActiveFilters(e));
    const pillarMap = new Map<string, string>();
    const configs: BenchmarkHeatmapConfigColumn[] = [];
    const rowMap = new Map<string, BenchmarkHeatmapRow>();

    for (const entry of entries) {
      if (!configs.some((c) => c.Slug === entry.configSlug)) {
        configs.push({
          Slug: entry.configSlug,
          Name: entry.aiConfigurationName,
          ConfigKind: entry.configKind ?? 'blended-config',
          Vendor: entry.vendor,
          ModelsUsedLabel: this.ModelsUsedLabel(entry),
          IsInconclusive: entry.verdict === 'inconclusive',
        });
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
    const rawHistory = this.HistoryPayload?.entries ?? this.LeaderboardPayload?.entries ?? [];
    const historyEntries = rawHistory.filter((e) => this.matchesActiveFilters(e));
    const versions = Array.from(new Set(historyEntries.map((e) => e.mjVersion).filter(Boolean))).sort(compareSemver);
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
      if (value != null && Number.isFinite(value)) {
        bucket.ByVersion.set(entry.mjVersion, value);
      }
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
