import {
  BaseEngine,
  BaseEnginePropertyConfig,
  CompositeKey,
  IMetadataProvider,
  Metadata,
  RunView,
  UserInfo,
} from '@memberjunction/core';
import { EscapeSQLString, UUIDMap, UUIDSet, UUIDsEqual } from '@memberjunction/global';
import {
  MJMLAlgorithmEntity,
  MJMLAlgorithmUseCaseEntity,
  MJMLAlgorithmUseCaseRankingEntity,
  MJMLModelEntity,
  MJMLModelScoringBindingEntity,
  MJMLTrainingPipelineEntity,
  MJMLTrainingRunEntity,
  MJExperimentEntity,
  MJExperimentSessionEntity,
  MJExperimentSessionIterationEntity,
  MJProcessRunDetailEntity,
  MJProcessRunEntity,
  MJRecordProcessEntity,
} from '@memberjunction/core-entities';
import { PSIterationRow, PSProcessRunRow } from '../predictive-studio.view-models';

/** The columns of a scored Process Run Detail the Predictive Studio surfaces read; `ID` is the keyset paging cursor. */
export type PSRunDetailRow = Pick<MJProcessRunDetailEntity, 'ID' | 'RecordID' | 'ResultPayload' | 'Status' | 'CompletedAt' | '__mj_CreatedAt'>;

/** A run's details as read by {@link PredictiveStudioEngine.LoadRunDetails}; `Capped` is true when the run has more. */
export interface PSRunDetails {
  Rows: PSRunDetailRow[];
  Capped: boolean;
}

/**
 * Recommendation levels used by the Algorithm Use Case Rankings matrix, ordered weakest → strongest.
 * Used to rank algorithms within a chosen scenario in the catalog "Guide me" picker.
 */
export type RecommendationLevel = 'NotRecommended' | 'Weak' | 'Viable' | 'Strong' | 'Primary';

/** Numeric rank for each {@link RecommendationLevel} (higher = better fit). */
export const RECOMMENDATION_RANK: Record<RecommendationLevel, number> = {
  NotRecommended: 0,
  Weak: 1,
  Viable: 2,
  Strong: 3,
  Primary: 4,
};

/** Minimal shape of a ranking row consumed by {@link ComputeBestLevels} (decoupled from the entity). */
export interface RankingRow {
  MLAlgorithmID: string;
  MLAlgorithmUseCaseID: string;
  RecommendationLevel: RecommendationLevel;
}

/**
 * Pure ranking-matrix reducer: given ranking rows and a set of selected use-case IDs, returns each
 * algorithm's BEST recommendation level (max by rank) across those scenarios. Extracted from the
 * engine so it is unit-testable without a metadata provider / DB.
 */
export function ComputeBestLevels(rankings: RankingRow[], useCaseIds: string[]): UUIDMap<RecommendationLevel> {
  const out = new UUIDMap<RecommendationLevel>();
  if (useCaseIds.length === 0) return out;
  const selected = new UUIDSet(useCaseIds);
  for (const ranking of rankings) {
    if (!selected.Has(ranking.MLAlgorithmUseCaseID)) continue;
    const current = out.Get(ranking.MLAlgorithmID);
    if (!current || RECOMMENDATION_RANK[ranking.RecommendationLevel] > RECOMMENDATION_RANK[current]) {
      out.Set(ranking.MLAlgorithmID, ranking.RecommendationLevel);
    }
  }
  return out;
}


/**
 * PredictiveStudioEngine — the single, process-wide cache + domain-logic layer for the Predictive
 * Studio dashboard. Follows the canonical MJ BaseEngine pattern (Config() declaring
 * BaseEnginePropertyConfig[], lazy-loaded, ObserveProperty reactivity for free).
 *
 * It caches the SMALL Predictive Studio reference entities (algorithms, use cases, the rankings
 * matrix, models, pipelines, training runs, experiments + sessions + iterations) via RunView so
 * the panels bind to in-memory arrays and stay reactive to saves/deletes. Large columns
 * (serialized model artifacts, feature schemas) live on the entities themselves but these tables
 * are small enough to fully cache.
 */
export class PredictiveStudioEngine extends BaseEngine<PredictiveStudioEngine> {
  /** Singleton accessor — never `new` this class directly. */
  public static get Instance(): PredictiveStudioEngine {
    return super.getInstance<PredictiveStudioEngine>();
  }

  private _algorithms: MJMLAlgorithmEntity[] = [];
  private _useCases: MJMLAlgorithmUseCaseEntity[] = [];
  private _rankings: MJMLAlgorithmUseCaseRankingEntity[] = [];
  private _models: MJMLModelEntity[] = [];
  private _scoringBindings: MJMLModelScoringBindingEntity[] = [];
  private _recordProcesses: MJRecordProcessEntity[] = [];
  private _pipelines: MJMLTrainingPipelineEntity[] = [];
  private _trainingRuns: MJMLTrainingRunEntity[] = [];
  private _experiments: MJExperimentEntity[] = [];
  private _sessions: MJExperimentSessionEntity[] = [];
  private _iterations: MJExperimentSessionIterationEntity[] = [];

  public async Config(forceRefresh?: boolean, contextUser?: UserInfo, provider?: IMetadataProvider): Promise<void> {
    const c: Partial<BaseEnginePropertyConfig>[] = [
      { Type: 'entity', EntityName: 'MJ: ML Algorithms', PropertyName: '_algorithms', OrderBy: 'Name' },
      { Type: 'entity', EntityName: 'MJ: ML Algorithm Use Cases', PropertyName: '_useCases', OrderBy: 'DisplayOrder' },
      { Type: 'entity', EntityName: 'MJ: ML Algorithm Use Case Rankings', PropertyName: '_rankings' },
      { Type: 'entity', EntityName: 'MJ: ML Models', PropertyName: '_models', OrderBy: '__mj_UpdatedAt DESC' },
      { Type: 'entity', EntityName: 'MJ: ML Model Scoring Bindings', PropertyName: '_scoringBindings', OrderBy: '__mj_UpdatedAt DESC' },
      { Type: 'entity', EntityName: 'MJ: Record Processes', PropertyName: '_recordProcesses', OrderBy: 'Name' },
      { Type: 'entity', EntityName: 'MJ: ML Training Pipelines', PropertyName: '_pipelines', OrderBy: 'Name' },
      { Type: 'entity', EntityName: 'MJ: ML Training Runs', PropertyName: '_trainingRuns', OrderBy: '__mj_CreatedAt DESC' },
      { Type: 'entity', EntityName: 'MJ: Experiments', PropertyName: '_experiments', OrderBy: 'Name' },
      { Type: 'entity', EntityName: 'MJ: Experiment Sessions', PropertyName: '_sessions', OrderBy: '__mj_CreatedAt DESC' },
      { Type: 'entity', EntityName: 'MJ: Experiment Session Iterations', PropertyName: '_iterations', OrderBy: 'Sequence' },
    ];
    await super.Load(c, provider ?? Metadata.Provider, forceRefresh, contextUser);
  }

  // ---- Cached arrays (sync getters; observe via ObserveProperty for reactive UI) ----

  public get Algorithms(): MJMLAlgorithmEntity[] {
    return this._algorithms ?? [];
  }
  public get UseCases(): MJMLAlgorithmUseCaseEntity[] {
    return this._useCases ?? [];
  }
  public get Rankings(): MJMLAlgorithmUseCaseRankingEntity[] {
    return this._rankings ?? [];
  }
  public get Models(): MJMLModelEntity[] {
    return this._models ?? [];
  }
  /** Scoring bindings — a model → (target entity + column, optional Record Process) deployment link. */
  public get ScoringBindings(): MJMLModelScoringBindingEntity[] {
    return this._scoringBindings ?? [];
  }
  /** Record Processes — used to resolve the schedule (cron) + status of a binding's bound process. */
  public get RecordProcesses(): MJRecordProcessEntity[] {
    return this._recordProcesses ?? [];
  }
  public get Pipelines(): MJMLTrainingPipelineEntity[] {
    return this._pipelines ?? [];
  }
  public get TrainingRuns(): MJMLTrainingRunEntity[] {
    return this._trainingRuns ?? [];
  }
  public get Experiments(): MJExperimentEntity[] {
    return this._experiments ?? [];
  }
  public get Sessions(): MJExperimentSessionEntity[] {
    return this._sessions ?? [];
  }
  public get Iterations(): MJExperimentSessionIterationEntity[] {
    return this._iterations ?? [];
  }

  // ---- Domain helpers ----

  /** Look up an ML Model by ID (for joining a scoring binding to its model). */
  public ModelByID(modelId: string | null | undefined): MJMLModelEntity | undefined {
    if (!modelId) return undefined;
    return this.Models.find((m) => UUIDsEqual(m.ID, modelId));
  }

  /** Look up a Record Process by ID (for resolving a binding's schedule/status). */
  public RecordProcessByID(processId: string | null | undefined): MJRecordProcessEntity | undefined {
    if (!processId) return undefined;
    return this.RecordProcesses.find((p) => UUIDsEqual(p.ID, processId));
  }

  /** Look up an algorithm name by ID (for joining iterations/runs/models to a display name). */
  public AlgorithmName(algorithmId: string | null | undefined): string {
    if (!algorithmId) return 'Unknown';
    return this.Algorithms.find((a) => UUIDsEqual(a.ID, algorithmId))?.Name ?? 'Unknown';
  }

  /** All ranking rows for a given use case, joined to their algorithm and ranked best-first. */
  public RankingsForUseCase(useCaseId: string): MJMLAlgorithmUseCaseRankingEntity[] {
    return this.Rankings.filter((r) => UUIDsEqual(r.MLAlgorithmUseCaseID, useCaseId)).sort(
      (a, b) => RECOMMENDATION_RANK[b.RecommendationLevel] - RECOMMENDATION_RANK[a.RecommendationLevel],
    );
  }

  /**
   * Given a set of selected use-case IDs, compute each algorithm's BEST recommendation level
   * across those scenarios (max by rank) — the core of the catalog "Guide me" picker.
   * Returns a map of algorithmId → best level (keyed case-insensitively), omitting algorithms with no ranking row.
   */
  public BestLevelsForScenarios(useCaseIds: string[]): UUIDMap<RecommendationLevel> {
    return ComputeBestLevels(this.Rankings, useCaseIds);
  }

  /** Iterations belonging to a session, in sequence order. */
  public IterationsForSession(sessionId: string): MJExperimentSessionIterationEntity[] {
    return this.Iterations.filter((i) => UUIDsEqual(i.ExperimentSessionID, sessionId)).sort(
      (a, b) => a.Sequence - b.Sequence,
    );
  }

  private static readonly trainedNotPublishedStatuses: ReadonlySet<MJMLModelEntity['Status']> = new Set<MJMLModelEntity['Status']>([
    'Draft',
    'Validated',
    'KeepBaseline',
  ]);

  /** Published models only — the production-quality set used for headline KPIs. */
  public get PublishedModels(): MJMLModelEntity[] {
    return this.Models.filter((m) => m.Status === 'Published');
  }

  /**
   * Trained models not yet published (`Draft`, `Validated`, `KeepBaseline` with a `TrainedAt`), newest first.
   */
  public get TrainedNotPublishedModels(): MJMLModelEntity[] {
    const trainedTime = (m: MJMLModelEntity): number => (m.TrainedAt ? new Date(m.TrainedAt).getTime() : 0);
    return this.Models
      .filter((m) => m.TrainedAt != null && PredictiveStudioEngine.trainedNotPublishedStatuses.has(m.Status))
      .sort((a, b) => trainedTime(b) - trainedTime(a));
  }

  /** Sessions whose status is `Running` — the active experiment count. */
  public get RunningSessions(): MJExperimentSessionEntity[] {
    return this.Sessions.filter((s) => s.Status === 'Running');
  }

  /**
   * Resolve a model's human-readable display name generically: the producing pipeline's name when
   * available (the most meaningful label — what the model predicts), else the model's denormalized
   * `Pipeline` view field, else a version-stamped fallback. Entity-agnostic — never hardcodes any
   * business entity.
   */
  public ModelDisplayName(model: MJMLModelEntity): string {
    const pipeline = this.Pipelines.find((p) => UUIDsEqual(p.ID, model.PipelineID));
    return pipeline?.Name ?? model.Pipeline ?? `Model v${model.Version}`;
  }

  /**
   * Map the engine's cached iterations for a session into the pure {@link PSIterationRow} shape the
   * view-model derivations consume — joining each iteration to its algorithm name via the resulting
   * training run (iteration → run → algorithm), since iterations don't carry the algorithm directly.
   */
  public IterationRowsForSession(sessionId: string): PSIterationRow[] {
    return this.IterationsForSession(sessionId).map((it) => ({
      ID: it.ID,
      ExperimentSessionID: it.ExperimentSessionID,
      Sequence: it.Sequence,
      Label: it.Label,
      Status: it.Status,
      Score: it.Score,
      ComputeCost: it.ComputeCost,
      TokensUsed: it.TokensUsed,
      Rationale: it.Rationale,
      AlgorithmName: this.AlgorithmForIteration(it.ID),
    }));
  }

  /** Resolve an iteration's algorithm display name via its training run (or 'Unknown'). */
  public AlgorithmForIteration(iterationId: string): string {
    const run = this.TrainingRuns.find((r) => UUIDsEqual(r.ExperimentSessionIterationID, iterationId));
    return run ? this.AlgorithmName(run.AlgorithmID) : 'Unknown';
  }

  /**
   * The `MJ: Record Processes` IDs that ML scoring write-backs run through — every scoring binding's
   * bound Record Process. Used to scope the Home activity feed to ML-scoring runs without depending
   * on a typed `WorkType='ML Model'` enum value (which is registered at runtime, not in the type).
   */
  public get ScoringRecordProcessIDs(): string[] {
    const ids = this.ScoringBindings.map((b) => b.RecordProcessID).filter((id): id is string => !!id);
    return [...new Set(ids)];
  }

  /**
   * Load recent ML-scoring process runs on demand (NOT bulk-cached — `MJ: Process Runs` grows
   * unbounded). Scopes to runs whose `RecordProcessID` is one of the ML scoring bindings'
   * processes, optionally to the last `sinceDays`, capped at `maxRows`, newest first. Returns the
   * pure {@link PSProcessRunRow} shape for the Home derivations. Returns `[]` (never throws) on any
   * failure or when there are no scoring bindings to scope to.
   *
   * @param provider The provider to run against (multi-provider correctness).
   * @param user The acting user (server-side audit/security).
   * @param options.sinceDays Only runs started within this many days (default 7).
   * @param options.maxRows Row cap (default 50).
   */
  public async LoadRecentScoringRuns(
    provider: IMetadataProvider,
    user: UserInfo | undefined,
    options?: { sinceDays?: number; maxRows?: number },
  ): Promise<PSProcessRunRow[]> {
    return this.loadRunsForProcessIds(this.ScoringRecordProcessIDs, provider, user, options);
  }

  /**
   * Record Processes (`WorkType='ML Model'`) configured to score with `modelId` — the cached link from a
   * model to the processes that run it, idle/scheduled/bound alike (no DB hit). The `modelId` is read from
   * each Record Process's stored `Configuration` JSON.
   */
  public RecordProcessesForModel(modelId: string): MJRecordProcessEntity[] {
    return this.RecordProcesses.filter((rp) => {
      const id = this.recordProcessModelId(rp);
      return id != null && UUIDsEqual(id, modelId);
    });
  }

  /** The cached scoring bindings of a training pipeline (a binding scores with the pipeline's Published model). */
  public ScoringBindingsForPipeline(pipelineId: string): MJMLModelScoringBindingEntity[] {
    return this.ScoringBindings.filter((b) => UUIDsEqual(b.MLTrainingPipelineID, pipelineId));
  }

  /** The cached Record-Process ids scoring with `modelId`. */
  public RecordProcessIDsForModel(modelId: string): string[] {
    return this.RecordProcessesForModel(modelId).map((rp) => rp.ID);
  }

  /** Parse a Record Process's stored `modelId` (the `WorkType='ML Model'` config), or null. */
  private recordProcessModelId(rp: MJRecordProcessEntity): string | null {
    try {
      const cfg: unknown = JSON.parse(rp.Configuration ?? '{}');
      const id = (cfg as { modelId?: unknown })?.modelId;
      return typeof id === 'string' ? id : null;
    } catch {
      return null;
    }
  }

  /**
   * Load recent process runs for ONE model's Record Processes — same DB-light, on-demand contract as
   * {@link LoadRecentScoringRuns}, scoped to a single model. Powers the "Models in Production" per-model
   * run history (a model needs no scoring binding to have runs — any `WorkType='ML Model'` Record Process
   * run persists here).
   */
  public async LoadRecentRunsForModel(
    modelId: string,
    provider: IMetadataProvider,
    user: UserInfo | undefined,
    options?: { sinceDays?: number; maxRows?: number },
  ): Promise<PSProcessRunRow[]> {
    return this.loadRunsForProcessIds(this.RecordProcessIDsForModel(modelId), provider, user, options);
  }

  /** The most run details one read returns; a larger run is read up to this many and reported {@link PSRunDetails.Capped}. */
  public static readonly MaxRunDetailRows = 50_000;
  /** {@link MaxRunDetailRows} formatted for the notices that tell a user a run was capped ("50,000"). */
  public static readonly MaxRunDetailRowsLabel = PredictiveStudioEngine.MaxRunDetailRows.toLocaleString('en-US');
  private static readonly runDetailPageSize = 1000;

  /**
   * Reads a run's process run details one keyset page at a time (read-only, only the columns the surfaces use), up to
   * {@link PredictiveStudioEngine.MaxRunDetailRows}. Throws, with the provider's error message, when a page fails to load,
   * so the caller shows the failure instead of an empty run.
   */
  public async LoadRunDetails(runId: string, provider: IMetadataProvider, user: UserInfo | undefined): Promise<PSRunDetails> {
    const entityInfo = provider.EntityByName('MJ: Process Run Details');
    if (!entityInfo) {
      throw new Error("The 'MJ: Process Run Details' entity is not in this provider's metadata.");
    }
    const rv = RunView.FromMetadataProvider(provider);
    const rows: PSRunDetailRow[] = [];
    let lastKey: CompositeKey | undefined;
    while (true) {
      const page = await rv.RunView<PSRunDetailRow>(
        {
          EntityName: 'MJ: Process Run Details',
          ExtraFilter: `ProcessRunID = '${EscapeSQLString(runId)}'`,
          Fields: ['ID', 'RecordID', 'ResultPayload', 'Status', 'CompletedAt', '__mj_CreatedAt'],
          MaxRows: PredictiveStudioEngine.runDetailPageSize,
          AfterKey: lastKey,
          ResultType: 'simple',
        },
        user,
      );
      if (!page.Success || !page.Results) {
        throw new Error(`Could not read the predictions of run ${runId}: ${page.ErrorMessage || 'the request failed'}`);
      }
      rows.push(...page.Results);
      if (page.Results.length < PredictiveStudioEngine.runDetailPageSize) {
        return { Rows: rows, Capped: false };
      }
      if (rows.length >= PredictiveStudioEngine.MaxRunDetailRows) {
        // Capped only when the run really has more: a run of exactly the cap is complete.
        const probe = await rv.RunView<Pick<PSRunDetailRow, 'ID'>>(
          {
            EntityName: 'MJ: Process Run Details',
            ExtraFilter: `ProcessRunID = '${EscapeSQLString(runId)}'`,
            Fields: ['ID'],
            MaxRows: 1,
            SkipTotalRowCount: true,
            AfterKey: CompositeKey.FromEntityRecord(entityInfo, page.Results[page.Results.length - 1]),
            ResultType: 'simple',
          },
          user,
        );
        return { Rows: rows, Capped: probe.Success && probe.Results.length > 0 };
      }
      lastKey = CompositeKey.FromEntityRecord(entityInfo, page.Results[page.Results.length - 1]);
    }
  }

  /** Shared run-loader: recent `MJ: Process Runs` for a set of Record-Process ids (capped, newest-first). */
  private async loadRunsForProcessIds(
    processIds: string[],
    provider: IMetadataProvider,
    user: UserInfo | undefined,
    options?: { sinceDays?: number; maxRows?: number },
  ): Promise<PSProcessRunRow[]> {
    if (processIds.length === 0) return [];
    const sinceDays = options?.sinceDays ?? 7;
    const maxRows = options?.maxRows ?? 50;
    const sinceIso = new Date(Date.now() - sinceDays * 24 * 60 * 60 * 1000).toISOString();
    const idList = processIds.map((id) => `'${id}'`).join(',');

    const rv = RunView.FromMetadataProvider(provider);
    const result = await rv.RunView<MJProcessRunEntity>(
      {
        EntityName: 'MJ: Process Runs',
        ExtraFilter: `RecordProcessID IN (${idList}) AND __mj_CreatedAt >= '${sinceIso}'`,
        OrderBy: '__mj_CreatedAt DESC',
        MaxRows: maxRows,
        ResultType: 'entity_object',
      },
      user,
    );
    if (!result.Success) return [];
    return (result.Results ?? []).map((r) => ({
      ID: r.ID,
      Status: r.Status,
      StartTime: r.StartTime,
      CreatedAt: r.__mj_CreatedAt,
      SuccessCount: r.SuccessCount,
      TotalItemCount: r.TotalItemCount,
      ProcessName: r.RecordProcess,
      EntityName: r.Entity,
      DryRun: r.DryRun,
    }));
  }
}
