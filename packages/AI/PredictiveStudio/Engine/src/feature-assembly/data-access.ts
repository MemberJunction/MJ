/**
 * @module feature-assembly/data-access
 *
 * The **data-access seam** for the FeatureAssembly executor. The executor reads
 * source rows (entities, Queries, external entities) and persisted embedding
 * vectors through this narrow, read-only interface rather than calling
 * `RunView` directly. This keeps the executor:
 *
 * - **Testable without a live database** — unit tests inject an in-memory
 *   implementation backed by plain arrays (no DB, no GraphQL).
 * - **Single-pathed** — the same executor code runs in all three contexts
 *   (train / materialize / on-demand), with only the data-access implementation
 *   differing between a real `RunView`-backed reader and a test fixture.
 *
 * The production implementation ({@link RunViewDataAccess}) wraps
 * `@memberjunction/core`'s `RunView` and always passes the `contextUser` so the
 * reads honor per-user data isolation on the server.
 */

import { RunView, type UserInfo, type IMetadataProvider } from '@memberjunction/core';
import { RunPredictiveUnboundedRead } from '../util/unbounded-read';

/**
 * A single fetched row — a plain map of column name → value. Deliberately loose
 * because sources come from heterogeneous entities/queries; the executor selects
 * and types the columns it needs downstream.
 */
export type SourceRow = Record<string, string | number | boolean | Date | null | undefined>;

/**
 * Read parameters for fetching rows from a named source. A subset of MJ's
 * `RunViewParams`, narrowed to what FeatureAssembly needs (read-only).
 */
export interface FetchRowsParams {
  /** Entity / external-entity name to read from. */
  EntityName: string;
  /** Optional SQL-ish filter expression (passed through to RunView's `ExtraFilter`). */
  ExtraFilter?: string;
  /** Optional ordering expression (passed through to RunView's `OrderBy`). */
  OrderBy?: string;
  /** Optional column projection — narrows the read for performance. */
  Fields?: string[];
  /** Optional cap on rows returned. */
  MaxRows?: number;
}

/**
 * Result of a {@link IFeatureDataAccess.fetchRows} call.
 */
export interface FetchRowsResult {
  /** Whether the read succeeded. */
  Success: boolean;
  /** The fetched rows (empty when `Success` is false). */
  Rows: SourceRow[];
  /**
   * Rows matching the read's filter as counted by the database, whatever cap applied. Equals `Rows.length` for an
   * uncapped read and is larger when `MaxRows` cut the read short. Required so an implementation that forgets the
   * count cannot switch the read-cap refusal off (it compares this against the cap; fail closed). `0` on a failed read.
   */
  TotalRowCount: number;
  /** Error detail when `Success` is false. */
  ErrorMessage?: string;
}

/**
 * The read-only data-access contract the FeatureAssembly executor depends on.
 *
 * Implementations:
 * - {@link RunViewDataAccess} — production, wraps `RunView` (DB-backed).
 * - test fixtures — in-memory, back the unit tests with plain arrays.
 */
export interface IFeatureDataAccess {
  /**
   * Fetch rows from a named source (entity / external entity / query-backed
   * entity). Returns a {@link FetchRowsResult} — never throws for logical
   * read failures (mirrors `RunView`'s non-throwing contract).
   */
  fetchRows(params: FetchRowsParams): Promise<FetchRowsResult>;  // case-violation-ok-legacy-back-compat: the type is named in an exported signature, so consumers build object literals against it; an interface has no runtime carrier for a stub

  /**
   * Fetch a persisted, version-pinned embedding vector for a single record of
   * an entity (plan §5.2). Returns the dense numeric vector, or `null` when no
   * persisted embedding exists for that record/model.
   *
   * The default implementation is a documented integration seam (see
   * {@link RunViewDataAccess.fetchEmbedding}); tests supply vectors directly.
   *
   * @param entity entity whose persisted embedding is requested
   * @param recordId primary-key value of the record
   * @param embeddingModelRef pinned embedding-model id/name (part of model lineage)
   * @param dims expected dimensionality
   */
  fetchEmbedding(entity: string, recordId: string, embeddingModelRef: string, dims: number): Promise<number[] | null>;  // case-violation-ok-legacy-back-compat: the type is named in an exported signature, so consumers build object literals against it; an interface has no runtime carrier for a stub
}

/** Result of {@link ICountingDataAccess.CountRows}. */
export interface CountRowsResult {
  readonly Success: boolean;
  readonly Count: number;
  readonly ErrorMessage?: string;
}

/** Data access that can also count a source exactly, as complete reads require. */
export interface ICountingDataAccess extends IFeatureDataAccess {
  /** The number of rows `fetchRows` with the same entity and filter must return. */
  CountRows(params: { readonly EntityName: string; readonly ExtraFilter?: string }): Promise<CountRowsResult>;
}

/**
 * Production {@link IFeatureDataAccess} backed by `@memberjunction/core`'s
 * `RunView`. Always passes `contextUser` so server-side reads honor per-user
 * data isolation, and always reads through the caller's `IMetadataProvider`
 * (multi-provider correctness — there is no global-provider fallback).
 */
export class RunViewDataAccess implements ICountingDataAccess {
  private readonly runView: RunView;
  private readonly contextUser: UserInfo;

  /**
   * @param contextUser the request's user (isolation/audit)
   * @param provider the provider every read runs on
   */
  constructor(contextUser: UserInfo, provider: IMetadataProvider) {
    this.contextUser = contextUser;
    this.runView = RunView.FromMetadataProvider(provider);
  }

  /** @inheritdoc */
  public async fetchRows(params: FetchRowsParams): Promise<FetchRowsResult> {
    const result = await RunPredictiveUnboundedRead(() => this.runView.RunView<SourceRow>(
      {
        EntityName: params.EntityName,
        ExtraFilter: params.ExtraFilter ?? '',
        OrderBy: params.OrderBy ?? '',
        Fields: params.Fields,
        MaxRows: params.MaxRows,
        // No explicit cap means "every matching row". Without this, RunView silently applies the
        // entity's UserViewMaxRows (1000 by default) — training would quietly fit on the first
        // 1000 rows of a larger population and scoring hydration could miss records.
        IgnoreMaxRows: params.MaxRows === undefined,
        ResultType: 'simple',
      },
      this.contextUser,
    ));

    if (!result.Success) {
      return { Success: false, Rows: [], TotalRowCount: 0, ErrorMessage: result.ErrorMessage };
    }
    // The read does not skip the count, so RunView reports it; a read without one cannot be checked for truncation.
    if (result.TotalRowCount === undefined) {
      return { Success: false, Rows: [], TotalRowCount: 0, ErrorMessage: `${params.EntityName}: the read returned no total row count, so it cannot be checked for truncation` };
    }
    return { Success: true, Rows: result.Results || [], TotalRowCount: result.TotalRowCount };
  }

  /**
   * @inheritdoc
   *
   * INTEGRATION SEAM (plan §5.2): wiring persisted embeddings is a later-phase
   * task (PS-FEAT-1 pulls persisted vectors; the concrete read depends on the
   * vector-store binding — pgvector / Qdrant / Pinecone / SQL Server via
   * `EntityVectorSyncer`). Until that binding is wired, this returns `null`
   * (no persisted embedding), which the executor handles by emitting zero-filled
   * embedding columns. It MUST NOT regenerate embeddings inline — embeddings are
   * persisted + version-pinned (anti-skew, §6.5). Tests inject vectors directly
   * via an in-memory `IFeatureDataAccess`, so this stub never blocks them.
   */
  public async fetchEmbedding(_entity: string, _recordId: string, _embeddingModelRef: string, _dims: number): Promise<number[] | null> {
    return null;
  }

  /** @inheritdoc */
  public async CountRows(params: { readonly EntityName: string; readonly ExtraFilter?: string }): Promise<CountRowsResult> {
    const result = await RunPredictiveUnboundedRead(() => this.runView.RunView<SourceRow>(
      { EntityName: params.EntityName, ExtraFilter: params.ExtraFilter || '', ResultType: 'count_only', IgnoreMaxRows: true },
      this.contextUser,
    ));
    if (!result.Success) return { Success: false, Count: 0, ErrorMessage: result.ErrorMessage };
    // A count_only read always counts; a result without one is not a count.
    if (result.TotalRowCount === undefined) return { Success: false, Count: 0, ErrorMessage: `${params.EntityName}: the count read returned no total row count` };
    return { Success: true, Count: result.TotalRowCount };
  }
}
