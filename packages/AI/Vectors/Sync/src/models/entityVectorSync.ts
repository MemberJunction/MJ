import { createHash } from 'node:crypto';
import { BaseEmbeddings, GetAIAPIKey } from '@memberjunction/ai';
import { AIEmbeddingRunner, EmbeddingCarrierPrompts, EmbeddingRunResult } from '@memberjunction/ai-prompts';
import { CredentialEngine } from '@memberjunction/credentials';
import { BaseResponse, IndexDescription, IndexList, VectorDBBase, VectorRecord } from '@memberjunction/ai-vectordb';
import { PageRecordsParams, VectorBase } from '@memberjunction/ai-vectors';
import { BaseEntity, CompositeKey, EntityField, EntityFieldInfo, EntityInfo, GetIndexRestrictedFieldNames, IMetadataProvider, LogError, LogStatus, LogStatusEx, Metadata, RunView, RunViewResult, TypeScriptTypeFromSQLType, UserInfo, WellKnownUserSource } from '@memberjunction/core';
import { MJAIModelEntity, MJEntityDocumentEntity, MJEntityDocumentTypeEntity, MJEntityRecordDocumentEntity, MJTemplateContentEntity,
  MJTemplateContentTypeEntity, MJTemplateEntity, MJTemplateEntityExtended, MJTemplateParamEntity, MJVectorDatabaseEntity, MJVectorIndexEntity } from '@memberjunction/core-entities';
import { Float32VectorToBase64, IsValidUUID, MJGlobal, NormalizeUUID, UUIDsEqual } from '@memberjunction/global';
import { pipeline } from 'node:stream/promises';
import { EmbeddingData, TemplateParamData, VectorEmeddingData, VectorizeEntityParams, VectorizeEntityResponse, VectorizeProgressUpdate } from '../generic/vectorSync.types';
import { EntityDocumentConfiguration, EntityDocumentMetadataConfig, EntityDocumentFieldConfig } from '../generic/entityDocumentConfig.types';
import { CombineExtraFilters, GetEntityDocumentRecordFilter, ParseEntityDocumentConfiguration } from '../generic/entityDocumentConfig';
import { EntityDocumentCache } from '@memberjunction/entity-documents';
import { PagedRecords } from './PagedRecords';
import { EntityDocumentTemplateDataBuilder } from './EntityDocumentTemplateData';
import { NormalizeTemporalValue } from '../generic/temporalValues';
import { AsyncBatchTransform } from './AsyncBatchTransform';
import { Transform, TransformCallback, Writable } from 'node:stream';
import { AIEngine } from '@memberjunction/aiengine';
import { TemplateEngineServer } from '@memberjunction/templates';
import { TemplateRenderResult } from '@memberjunction/templates-base-types';
import { KnowledgeHubMetadataEngine } from '@memberjunction/core-entities';
import { OrphanPruneDenial, PlanRecordDocumentPrune, PrunableRecordDocument, RecordDocumentDeleteDenial, RecordDocumentVectorTarget, RemoveRecordDocuments, SplitDuplicateRecordDocuments } from './entityRecordDocumentPruner';

/**
 * Runs in progress in this process, by entity document. A second run of the same document waits for
 * the first: two at once can both create the Entity Record Document row for a record (#417).
 * Runs on other servers are not covered; the duplicate cleanup on the next run removes what they leave.
 */
const runsInProgress = new Map<string, Promise<unknown>>();

/** The paging loop's account of a run: every RecordID it paged, and whether it reached the end. */
type PagingState = {
  SeenRecordIDs: Set<string>;
  /** True only when paging ended because the last page was short; false after an error or a halted cursor. */
  Completed: boolean;
};

/**
 * Per-invocation mutable state for a single {@link EntityVectorSyncer.VectorizeEntity} run.
 * Keeps errors and the effective user isolated when multiple documents run concurrently
 * on the same syncer instance.
 */
interface VectorizeRunContext {
  contextUser: UserInfo;
  renderErrors: { RecordID: string; Message: string }[];
  embedErrors: { RecordID: string; Message: string }[];
  upsertErrors: { RecordID: string; Message: string }[];
}

/**
 * Class that specializes in vectorizing entities using embedding models and upserting them into Vector Databases 
 */
export class EntityVectorSyncer extends VectorBase {
  StartTime: Date;

  /** @deprecated Use {@link StartTime}. */
  get _startTime(): Date {
    return this.StartTime;
  }
  /** @deprecated Use {@link StartTime}. */
  set _startTime(value: Date) {
    this.StartTime = value;
  }
  EndTime: Date;

  /** @deprecated Use {@link EndTime}. */
  get _endTime(): Date {
    return this.EndTime;
  }
  /** @deprecated Use {@link EndTime}. */
  set _endTime(value: Date) {
    this.EndTime = value;
  }
  /** Accumulates render errors for legacy direct helper calls without a per-run context */
  private _renderErrors: { RecordID: string; Message: string }[] = [];
  /** Accumulates embedding generation errors for legacy direct helper calls without a per-run context */
  private _embedErrors: { RecordID: string; Message: string }[] = [];
  /** Accumulates vector-DB upsert errors for legacy direct helper calls without a per-run context */
  private _upsertErrors: { RecordID: string; Message: string }[] = [];
  /** The current run's vector database, index and provider config; duplicate and orphan rows are removed through it. */
  private _vectorTarget: RecordDocumentVectorTarget = { VectorDB: null };

  /**
   * Returns the active metadata provider — explicit override (via `this.Provider = ...`)
   * if set, otherwise the global default. Provided as `ProviderToUse` for backward
   * compatibility with code paths that referenced this name before the base class
   * standardized on the `Provider` getter/setter.
   */
  protected get ProviderToUse(): IMetadataProvider {
    return this.Provider;
  }

  /** @param provider - Optional request-scoped metadata provider; see {@link VectorBase} constructor. */
  constructor(provider?: IMetadataProvider | null) {
    super(provider);
  }

  /**
   * Verbose, entity-scoped progress line. Suppressed unless verbose logging is on
   * (MJ_VERBOSE), and always prefixed with the entity document name so the lines from
   * concurrently-running vectorization pipelines stay attributable in interleaved output.
   * Regular-mode callers (e.g. the Vectorize Entity action) print the concise per-document
   * summary instead.
   */
  private vlog(scope: string, message: string): void {
    LogStatusEx({ message: `   [${scope}] ${message}`, verboseOnly: true });
  }

  /**
   * Refreshes the EntityDocumentCache and configures the AIEngine and TemplateEngineServer
   * @param forceRefresh If true, the cache and enginges will be refreshed even if it is already loaded
   * @param contextUser The context user to use to refresh the cache and configure the engines
   */
  public async Config(forceRefresh: boolean, contextUser?: UserInfo): Promise<void> {
    // Persist contextUser on the syncer so downstream helpers that read
    // `super.CurrentUser` (GetActiveEntityDocuments, GetVectorDatabaseAndEmbeddingClassByEntityDocumentID,
    // etc.) have a valid user. Without this, calls that only invoke Config()
    // before a RunView() fail with "User not found in metadata".
    if (contextUser) {
      super.CurrentUser = contextUser;
    }
    await EntityDocumentCache.Instance.Refresh(forceRefresh, contextUser);
    await AIEngine.Instance.Config(forceRefresh, contextUser);
    await KnowledgeHubMetadataEngine.Instance.Config(forceRefresh, contextUser);
    await TemplateEngineServer.Instance.Config(forceRefresh, contextUser);
  }

  public async VectorizeEntity(params: VectorizeEntityParams, contextUser?: UserInfo): Promise<VectorizeEntityResponse> {
    if (!contextUser) {
      throw new Error('ContextUser is required to vectorize the entity');
    }
    // One run per entity document per process: a second call waits for the first, then runs.
    const guardKey = String(params.entityDocumentID ?? `entity:${params.entityID}`).toLowerCase();
    const previous = runsInProgress.get(guardKey);
    const run = (async (): Promise<VectorizeEntityResponse> => {
      if (previous) {
        this.vlog(guardKey, 'waiting for a run of the same entity document to finish');
        await previous.catch(() => undefined);
      }
      return this.vectorizeEntityRun(params, contextUser);
    })();
    runsInProgress.set(guardKey, run);
    try {
      return await run;
    } finally {
      if (runsInProgress.get(guardKey) === run) {
        runsInProgress.delete(guardKey);
      }
    }
  }

  private async vectorizeEntityRun(params: VectorizeEntityParams, contextUser: UserInfo): Promise<VectorizeEntityResponse> {

    const startTime: number = new Date().getTime();
    const runContext: VectorizeRunContext = {
      contextUser,
      renderErrors: [],
      embedErrors: [],
      upsertErrors: [],
    };
    await TemplateEngineServer.Instance.Config(false, contextUser);

    const entityDocument: MJEntityDocumentEntity = await this.GetEntityDocument(params.entityDocumentID, contextUser);

    const md = this.ProviderToUse;
    const entity: EntityInfo | undefined = md.Entities.find((e) => UUIDsEqual(e.ID, params.entityID));
    if (!entity) {
      throw new Error(`Entity with ID ${params.entityID} not found.`);
    }
    if (!UUIDsEqual(entity.ID, entityDocument.EntityID)) {
      throw new Error(
        `Entity ID mismatch: entity document "${entityDocument.Name}" (${entityDocument.ID}) belongs to entity ${entityDocument.EntityID}, not ${entity.ID} ("${entity.Name}").`
      );
    }

    const vectorIndexEntity: MJVectorIndexEntity = this.getVectorIndexForEntityDocument(entityDocument);
    const obj: VectorEmeddingData = await this.GetVectorDatabaseAndEmbeddingClassByEntityDocumentID(params.entityDocumentID, false, vectorIndexEntity, contextUser);

    // The index decides the vector width, so the index decides the model. Refuses an index with
    // no declared width, backfilling from the provider first where the provider can tell us.
    const indexDimensions: number | null = await this.ResolveIndexDimensions(vectorIndexEntity, obj.vectorDB, contextUser);

    // Parse configuration for pipeline tuning
    const docConfig = this.parseDocumentConfig(entityDocument);
    const pipelineConfig = docConfig.pipeline;
    const delayTimeMS: number = pipelineConfig?.delayBetweenCallsMs ?? 0;

    this.vlog(entityDocument.Name, `vectorizing entity "${entity.Name}" (model ${obj.embeddingModelAPIName || 'unknown'})`);

    const template: MJTemplateEntityExtended | undefined = TemplateEngineServer.Instance.Templates.find((t: MJTemplateEntityExtended) => UUIDsEqual(t.ID, entityDocument.TemplateID));
    if(!template){
      throw new Error(`Template not found with ID ${entityDocument.TemplateID}`);
    }

    if(template.Content.length === 0){
      throw new Error(`Template ${template.ID} does not have an associated Template Content record`);
    }

    if(template.Content.length > 1){
      throw new Error('Templates used by Entity Documents should only have one associated Template Content record.');
    }

    if (EntityVectorSyncer.INBOX_ZERO_PROSE_ENTITIES.has(entity.Name.trim().toLowerCase())) {
      const refusal = `Refusing generic EntityVectorSyncer embedding for "${entity.Name}": private Inbox records MUST route through InboxSemanticSearchService with mandatory non-'Off' PII redaction, zero-prose vector metadata, and native owner/account pre-filtering (R1-H15).`;
      LogError(refusal);
      return {
        success: false,
        status: 'Failed',
        errorMessage: refusal,
        totalRecords: 0,
        processedRecords: 0,
        errorCount: 1,
        elapsedMs: new Date().getTime() - startTime,
      };
    }

    this.ValidateTemplateContextParamAlignment(template);

    // Pipeline tuning: explicit params override config, config overrides defaults
    const pageSize: number = params.listBatchCount || pipelineConfig?.fetchBatchSize || 50;
    const dataStream = new PagedRecords();
    const templateContent = template.Content[0];

    const vectorCreator = this.createVectorCreator(
      template, templateContent, obj.embeddingRunner, obj.aiModelID, obj.embeddingModelAPIName, delayTimeMS,
      params.VectorizeBatchCount || pipelineConfig?.vectorizeBatchSize,
      pipelineConfig?.maxConcurrentEmbeddings,
      indexDimensions,
      vectorIndexEntity.Name,
      runContext
    );

    // Parse the VectorIndex's ProviderConfig (opaque JSON blob) so Pinecone and
    // other drivers can read driver-specific settings (e.g. namespaceField).
    const vectorIndexProviderConfig = this.parseProviderConfig(vectorIndexEntity.ProviderConfig);

    const providerIndexName = AIEngine.Instance.GetProviderIndexName(vectorIndexEntity);
    const vectorUpserter = this.createVectorUpserter(
      entityDocument, templateContent, obj.vectorDB, providerIndexName, delayTimeMS,
      params.UpsertBatchCount || pipelineConfig?.upsertBatchSize,
      vectorIndexProviderConfig,
      runContext
    );
    // Where this run's vectors live: duplicate Entity Record Documents found while upserting, and
    // orphans found at the end, are removed together with their vectors.
    // Kept per run, not read back from the syncer: runs of other documents on the same syncer replace
    // `_vectorTarget` while this one is still upserting.
    const vectorTarget: RecordDocumentVectorTarget = { VectorDB: obj.vectorDB, IndexName: providerIndexName, ProviderConfig: vectorIndexProviderConfig };
    this._vectorTarget = vectorTarget;

    const erdUpserter = new AsyncBatchTransform<EmbeddingData, undefined, EmbeddingData>({
      BatchSize: 10,
      ConcurrencyLimit: 2,
      ProcessBatch: async (batch: EmbeddingData[]): Promise<EmbeddingData[]> => {
        // Batch the existing-ERD lookup: one RunView per batch instead of one per
        // record (the previous Promise.all(map(...)) issued an N+1 read storm —
        // ~1 RunView per source record — which tripped the sequential/duplicate
        // RunView telemetry). Saves remain per-record (BaseEntity contract).
        await this.UpsertEntityRecordDocumentBatch(batch, runContext.contextUser, vectorTarget);
        return batch;
      },
    });

    // Track progress: count records fed into the paging stream and records that exit the pipeline
    let totalRecordsFed = 0;
    let processedRecords = 0;
    const onProgress = params.OnProgress;

    // Wrap addPage to track total records fed into the stream
    const originalAddPage = dataStream.addPage.bind(dataStream);
    dataStream.addPage = (items: Record<string, unknown>[]) => {
      totalRecordsFed += items.length;
      originalAddPage(items);
    };

    // Progress tracker sits at the end of the pipeline and emits updates.
    // Throttled to emit only when the percentage changes to avoid flooding PubSub.
    let lastEmittedPct = -1;
    let dataStreamEnded = false;
    const { renderErrors, embedErrors, upsertErrors } = runContext; // capture per-run arrays for use in Transform closure
    const progressTracker = new Transform({
      objectMode: true,
      transform(chunk: EmbeddingData, _encoding: BufferEncoding, callback: TransformCallback) {
        processedRecords++;
        if (onProgress) {
          const elapsed = new Date().getTime() - startTime;
          const pct = totalRecordsFed > 0 ? Math.min(Math.round((processedRecords / totalRecordsFed) * 100), 99) : 0;

          // Detect when all records have been processed and data stream is done
          if (dataStreamEnded && processedRecords >= totalRecordsFed) {
            const allErrors = [...renderErrors, ...embedErrors, ...upsertErrors];
            onProgress({
              TotalRecords: totalRecordsFed,
              ProcessedRecords: processedRecords,
              Stage: allErrors.length > 0 ? 'error' : 'complete',
              PercentComplete: 100,
              ElapsedMs: elapsed,
              Errors: allErrors.length > 0 ? allErrors : undefined,
            });
          } else {
            // Throttle: only emit on 5% boundaries to avoid flooding PubSub/WebSocket
            const bucket = Math.floor(pct / 5) * 5;
            if (bucket !== lastEmittedPct) {
              lastEmittedPct = bucket;
              onProgress({
                TotalRecords: totalRecordsFed,
                ProcessedRecords: processedRecords,
                Stage: 'upserting',
                PercentComplete: pct,
                ElapsedMs: elapsed,
              });
            }
          }
        }
        callback(null, chunk);
      }
    });

    // Track when the data stream finishes feeding records
    const originalEndStream = dataStream.endStream.bind(dataStream);
    dataStream.endStream = () => {
      dataStreamEnded = true;
      originalEndStream();
    };

    const pagingState: PagingState = { SeenRecordIDs: new Set<string>(), Completed: false };
    this.startDataPaging(dataStream, params, md, entity, template, vectorIndexEntity, entityDocument, pageSize, runContext, pagingState);

    this.vlog(entityDocument.Name, 'pipeline started');
    // Terminal sink: a Writable that discards each chunk after the
    // progressTracker has accounted for it. Using a PassThrough here causes
    // `pipeline()` to hang because PassThrough buffers its readable side
    // (objectMode HWM=16) and nothing downstream drains it — write
    // backpressure compounds until the writable side never emits 'finish'.
    // An explicit Writable consumer eliminates that buffer and lets the
    // pipeline complete the moment progressTracker forwards the last chunk.
    await pipeline(
      dataStream,
      vectorCreator,
      vectorUpserter,
      erdUpserter,
      progressTracker,
      new Writable({
        objectMode: true,
        write(_chunk, _encoding, callback) { callback(); },
      })
    );

    // Orphan prune (#5201): only after a full, completed pass over the document's records, so the
    // seen set is the complete list of records the document still covers.
    let prunedRecords = 0;
    let pruneSkippedReason: string | undefined;
    if (ShouldPruneAfterRun(params, pagingState, pipelineConfig?.pruneOrphans)) {
      const denial = OrphanPruneDenial(entity, runContext.contextUser, md);
      if (denial) {
        pruneSkippedReason = denial;
        LogStatus(`[${entityDocument.Name}] orphan prune skipped: ${denial}`);
      } else {
        prunedRecords = await this.PruneOrphanedRecordDocuments(entityDocument, pagingState.SeenRecordIDs, vectorTarget, runContext.contextUser);
        if (prunedRecords > 0) {
          LogStatus(`[${entityDocument.Name}] removed ${prunedRecords} orphaned or duplicate Entity Record Document(s) and their vectors`);
        }
      }
    }

    const elapsedMs: number = new Date().getTime() - startTime;
    const elapsedSeconds = elapsedMs / 1000;
    this.vlog(entityDocument.Name, `finished — ${processedRecords}/${totalRecordsFed} records in ${elapsedSeconds.toFixed(1)}s`);

    // Emit final 100% completion with any accumulated render + embed + upsert errors.
    // This post-pipeline emission is authoritative: by the time pipeline() resolves, every
    // upsert batch has settled, so upsertErrors is fully populated.
    const allErrors = [...runContext.renderErrors, ...runContext.embedErrors, ...runContext.upsertErrors];
    if (onProgress) {
      onProgress({
        TotalRecords: totalRecordsFed,
        ProcessedRecords: processedRecords,
        Stage: allErrors.length > 0 ? 'error' : 'complete',
        PercentComplete: 100,
        ElapsedMs: elapsedMs,
        Errors: allErrors.length > 0 ? allErrors : undefined,
      });
    }

    // Reflect reality in the success flag: a run that failed template render, embedding generation,
    // or vector upsert must NOT report success. Callers that inspect `success` (KnowledgePipeline,
    // KnowledgeAgent) already handle the false branch.
    const success = allErrors.length === 0 && (totalRecordsFed === 0 || processedRecords === totalRecordsFed);
    const errorMessage = this.buildVectorizeErrorSummary(totalRecordsFed, processedRecords, runContext);
    const status = success ? 'Complete' : 'CompletedWithErrors';
    return {
      success, status, errorMessage,
      totalRecords: totalRecordsFed,
      processedRecords,
      errorCount: allErrors.length,
      elapsedMs,
      prunedRecords,
      pruneSkippedReason,
    };
  }

  /**
   * Removes every Entity Record Document (and its vector) stored for the given records of an entity,
   * across all of the entity's documents. Used when records are deleted (#406). Returns the number of
   * rows removed. A document whose vector database cannot be resolved is skipped and logged.
   */
  public async RemoveRecordVectors(entityID: string, recordIDs: string[], contextUser: UserInfo): Promise<number> {
    if (recordIDs.length === 0) return 0;
    const inClause = recordIDs.map(id => `'${id.replace(/'/g, "''")}'`).join(',');
    const stored = await super.RunView.RunView<PrunableRecordDocument & { EntityDocumentID: string }>({
      EntityName: 'MJ: Entity Record Documents',
      ExtraFilter: `EntityID='${entityID}' AND RecordID IN (${inClause})`,
      Fields: ['ID', 'RecordID', 'VectorID', 'EntityDocumentID'],
      ResultType: 'simple',
      IgnoreMaxRows: true,
      BypassCache: true,
    }, contextUser);
    if (!stored.Success) {
      LogError(`RemoveRecordVectors: could not read Entity Record Documents for entity ${entityID}: ${stored.ErrorMessage}`);
      return 0;
    }

    const byDocument = new Map<string, PrunableRecordDocument[]>();
    for (const row of stored.Results) {
      const key = String(row.EntityDocumentID).toLowerCase();
      const list = byDocument.get(key);
      if (list) list.push(row); else byDocument.set(key, [row]);
    }

    let removed = 0;
    for (const [entityDocumentID, rows] of byDocument) {
      try {
        const target = await this.resolveVectorTarget(entityDocumentID);
        const result = await RemoveRecordDocuments(rows, target, contextUser, this.Provider);
        removed += result.RemovedRows;
      } catch (e) {
        LogError(`RemoveRecordVectors: skipped entity document ${entityDocumentID}: ${e instanceof Error ? e.message : String(e)}`);
      }
    }
    return removed;
  }

  /** The vector database, provider index name and provider config for an entity document. */
  private async resolveVectorTarget(entityDocumentID: string): Promise<RecordDocumentVectorTarget> {
    const entityDocument = await this.GetEntityDocument(entityDocumentID);
    const vectorIndexEntity = this.getVectorIndexForEntityDocument(entityDocument);
    const obj = await this.GetVectorDatabaseAndEmbeddingClassByEntityDocumentID(entityDocumentID, false, vectorIndexEntity);
    return {
      VectorDB: obj.vectorDB,
      IndexName: AIEngine.Instance.GetProviderIndexName(vectorIndexEntity),
      ProviderConfig: this.parseProviderConfig(vectorIndexEntity.ProviderConfig),
    };
  }

  /**
   * Removes the document's Entity Record Documents (and their vectors) whose RecordID the run did not
   * page — deleted, re-keyed, or now outside the record filter — plus duplicate rows for one RecordID.
   * Before deleting any would-be orphan, re-reads it as the system user on the document's entity with
   * the document's record filter so records hidden from the caller by a `PreRunView` hook (such as
   * multi-tenancy) are never pruned. Returns the number of rows removed. Never throws.
   */
  protected async PruneOrphanedRecordDocuments(
    entityDocument: MJEntityDocumentEntity,
    seenRecordIDs: ReadonlySet<string>,
    target: RecordDocumentVectorTarget,
    contextUser: UserInfo
  ): Promise<number> {
    try {
      const stored = await super.RunView.RunView<PrunableRecordDocument>({
        EntityName: 'MJ: Entity Record Documents',
        ExtraFilter: `EntityDocumentID='${entityDocument.ID}'`,
        Fields: ['ID', 'RecordID', 'VectorID', '__mj_UpdatedAt'],
        ResultType: 'simple',
        IgnoreMaxRows: true,
        BypassCache: true,
      }, contextUser);
      if (!stored.Success) {
        LogError(`[${entityDocument.Name}] orphan prune skipped: could not read Entity Record Documents: ${stored.ErrorMessage}`);
        return 0;
      }

      const effectiveSeenRecordIDs = new Set<string>(seenRecordIDs);
      const unseenRecordIDs: string[] = [];
      const seenUnseen = new Set<string>();
      for (const row of stored.Results) {
        const recordID = String(row.RecordID);
        if (!seenRecordIDs.has(recordID) && !seenUnseen.has(recordID)) {
          seenUnseen.add(recordID);
          unseenRecordIDs.push(recordID);
        }
      }

      if (unseenRecordIDs.length > 0 && !WellKnownUserSource.Instance.IsSystemUser(contextUser)) {
        const md = this.ProviderToUse;
        const sourceEntity = md.Entities.find((e) => UUIDsEqual(e.ID, entityDocument.EntityID));
        if (!sourceEntity) {
          LogError(`[${entityDocument.Name}] orphan confirm skipped: entity ${entityDocument.EntityID} not found; keeping ${unseenRecordIDs.length} unseen record(s)`);
          for (const id of unseenRecordIDs) effectiveSeenRecordIDs.add(id);
        } else {
          const systemUser = await WellKnownUserSource.Instance.GetSystemUser(md);
          if (!systemUser) {
            LogStatus(`[${entityDocument.Name}] orphan confirm skipped: system user unavailable; keeping ${unseenRecordIDs.length} unseen record(s)`);
            for (const id of unseenRecordIDs) effectiveSeenRecordIDs.add(id);
          } else {
            const confirmedPresent = await this.confirmStillPresentRecordIDs(sourceEntity, entityDocument, unseenRecordIDs, systemUser);
            for (const id of confirmedPresent) effectiveSeenRecordIDs.add(id);
          }
        }
      }

      const plan = PlanRecordDocumentPrune(stored.Results, effectiveSeenRecordIDs);
      if (plan.Remove.length === 0) {
        return 0;
      }
      const result = await RemoveRecordDocuments(plan.Remove, target, contextUser, this.Provider, plan.KeepVectorIDs);
      if (result.Failed > 0) {
        LogError(`[${entityDocument.Name}] orphan prune: ${result.Failed} removal(s) failed; the next full run retries them`);
      }
      return result.RemovedRows;
    } catch (e) {
      LogError(`[${entityDocument.Name}] orphan prune failed: ${e instanceof Error ? e.message : String(e)}`);
      return 0;
    }
  }

  /**
   * Re-reads candidate orphan RecordIDs on the document's own entity as the system user with the
   * document's record filter (`Configuration.recordFilter.extraFilter`). Any record still present
   * and matching the filter — for example one hidden from the caller's paging pass by a `PreRunView`
   * hook — is returned so the prune leaves it untouched.
   *
   * Fails closed per batch: if a confirm read fails, every RecordID in that batch is treated as
   * present so a transient read error never deletes live vectors.
   */
  private async confirmStillPresentRecordIDs(
    entity: EntityInfo,
    entityDocument: MJEntityDocumentEntity,
    candidateRecordIDs: ReadonlyArray<string>,
    systemUser: UserInfo
  ): Promise<Set<string>> {
    const present = new Set<string>();
    const pkFields = entity.PrimaryKeys;
    if (!pkFields || pkFields.length === 0 || candidateRecordIDs.length === 0) {
      return present;
    }

    const docFilter = GetEntityDocumentRecordFilter(entityDocument);
    const pkNames = pkFields.map(f => f.Name);
    const queryable: Array<{ recordID: string; key: CompositeKey }> = [];

    for (const recordID of candidateRecordIDs) {
      const parsed = this.parseConfirmRecordKey(entity, recordID);
      if (parsed) {
        queryable.push({ recordID, key: parsed });
      }
    }

    const CONFIRM_BATCH_SIZE = 100;
    for (let i = 0; i < queryable.length; i += CONFIRM_BATCH_SIZE) {
      const batch = queryable.slice(i, i + CONFIRM_BATCH_SIZE);
      try {
        const keyFilter = this.buildConfirmKeyFilter(entity, batch.map(b => b.key));
        const extraFilter = CombineExtraFilters(keyFilter, docFilter);
        const rv = await super.RunView.RunView<Record<string, unknown>>({
          EntityName: entity.Name,
          ExtraFilter: extraFilter,
          Fields: pkNames,
          ResultType: 'simple',
          IgnoreMaxRows: true,
          BypassCache: true,
        }, systemUser);
        if (!rv.Success) {
          LogError(`[${entityDocument.Name}] orphan confirm read failed for ${batch.length} candidate(s): ${rv.ErrorMessage}; keeping them`);
          for (const item of batch) present.add(item.recordID);
          continue;
        }
        const returnedIDs = new Set<string>();
        const returnedIDsLower = new Set<string>();
        for (const row of rv.Results) {
          const id = this.BuildRecordID(entity, row);
          returnedIDs.add(id);
          returnedIDsLower.add(id.toLowerCase());
        }
        for (const item of batch) {
          const compact = item.key.ToCompactURLSegment();
          if (
            returnedIDs.has(item.recordID) ||
            returnedIDs.has(compact) ||
            returnedIDsLower.has(item.recordID.toLowerCase()) ||
            returnedIDsLower.has(compact.toLowerCase())
          ) {
            present.add(item.recordID);
          }
        }
      } catch (e) {
        LogError(`[${entityDocument.Name}] orphan confirm read threw for ${batch.length} candidate(s): ${e instanceof Error ? e.message : String(e)}; keeping them`);
        for (const item of batch) present.add(item.recordID);
      }
    }

    return present;
  }

  /**
   * Parses a stored `Entity Record Documents.RecordID` back into a `CompositeKey` matching
   * `entity.PrimaryKeys`, or returns `null` when the stored value cannot match any current row
   * of `entity` (for example after re-keying or a malformed UUID/integer literal).
   */
  private parseConfirmRecordKey(entity: EntityInfo, recordID: string): CompositeKey | null {
    const pkFields = entity.PrimaryKeys;
    if (!pkFields || pkFields.length === 0 || !recordID) {
      return null;
    }
    let key: CompositeKey;
    try {
      key = CompositeKey.FromURLSegment(entity, recordID);
    } catch {
      return null;
    }
    if (key.KeyValuePairs.length !== pkFields.length) {
      return null;
    }
    const pkByLowerName = new Map(pkFields.map(f => [f.Name.toLowerCase(), f]));
    const seenFields = new Set<string>();
    for (const kv of key.KeyValuePairs) {
      const field = pkByLowerName.get(kv.FieldName.toLowerCase());
      if (!field || seenFields.has(field.Name.toLowerCase())) {
        return null;
      }
      seenFields.add(field.Name.toLowerCase());
      kv.FieldName = field.Name;
      if (kv.Value == null || String(kv.Value).length === 0) {
        return null;
      }
      const sqlType = (field.Type ?? '').trim().toLowerCase();
      if ((sqlType === 'uniqueidentifier' || sqlType === 'uuid') && !IsValidUUID(String(kv.Value))) {
        return null;
      }
      if ((sqlType === 'int' || sqlType === 'integer' || sqlType === 'bigint' || sqlType === 'smallint' || sqlType === 'tinyint') && !/^-?\d+$/.test(String(kv.Value))) {
        return null;
      }
    }
    return key;
  }

  private buildConfirmKeyFilter(entity: EntityInfo, keys: ReadonlyArray<CompositeKey>): string {
    if (entity.PrimaryKeys.length === 1) {
      const pkName = entity.FirstPrimaryKey.Name; // first-pk-ok: only reached when the entity has one key column
      const values = keys.map(k => `'${String(k.KeyValuePairs[0].Value).replace(/'/g, "''")}'`).join(',');
      return `${pkName} IN (${values})`;
    }
    return keys.map(k => `(${k.ToWhereClause()})`).join(' OR ');
  }

  /**
   * Build a human-readable summary of render + embed + upsert failures accumulated during the run,
   * or an empty string when there were none.
   */
  private buildVectorizeErrorSummary(totalFed?: number, processed?: number, runContext?: VectorizeRunContext): string {
    const renderErrors = runContext?.renderErrors ?? this._renderErrors;
    const embedErrors = runContext?.embedErrors ?? this._embedErrors;
    const upsertErrors = runContext?.upsertErrors ?? this._upsertErrors;
    const parts: string[] = [];
    if (renderErrors.length > 0) {
      parts.push(`${renderErrors.length} record(s) failed template rendering`);
    }
    if (embedErrors.length > 0) {
      parts.push(`${embedErrors.length} record(s) failed embedding generation`);
    }
    if (upsertErrors.length > 0) {
      parts.push(`${upsertErrors.length} record(s) failed vector upsert`);
    }
    if (parts.length === 0 && totalFed !== undefined && processed !== undefined && processed < totalFed) {
      parts.push(`${totalFed - processed} record(s) failed to complete the vectorization pipeline`);
    }
    return parts.join('; ');
  }

  /**
   * Creates an AsyncBatchTransform that renders templates and generates embeddings
   * in the main thread. This replaces the worker_threads-based VectorizeTemplates
   * worker, which couldn't access ClassFactory registrations in its isolated V8 context.
   */
  private createVectorCreator(
    template: MJTemplateEntityExtended,
    templateContent: MJTemplateContentEntity,
    embeddingRunner: AIEmbeddingRunner,
    aiModelID: string,
    embeddingModelAPIName: string,
    delayTimeMS: number,
    batchSize?: number,
    concurrencyLimit?: number,
    indexDimensions?: number | null,
    indexName?: string,
    runContext?: VectorizeRunContext
  ): AsyncBatchTransform<Record<string, unknown>, undefined, EmbeddingData> {
    return new AsyncBatchTransform<Record<string, unknown>, undefined, EmbeddingData>({
      BatchSize: batchSize || 50,
      ConcurrencyLimit: concurrencyLimit ?? 2,
      ProcessBatch: (batch: Record<string, unknown>[]): Promise<EmbeddingData[]> =>
        this.renderAndEmbedBatch(batch, template, templateContent, embeddingRunner, aiModelID, embeddingModelAPIName, delayTimeMS, indexDimensions ?? undefined, indexName, runContext),
    });
  }

  /**
   * Creates an AsyncBatchTransform that upserts vectors to the vector database
   * in the main thread. This replaces the worker_threads-based UpsertVectors
   * worker for the same ClassFactory reasons.
   */
  private createVectorUpserter(
    entityDocument: MJEntityDocumentEntity,
    templateContent: MJTemplateContentEntity,
    vectorDB: VectorDBBase,
    indexName: string,
    delayTimeMS: number,
    batchSize?: number,
    providerConfig?: Record<string, unknown>,
    runContext?: VectorizeRunContext
  ): AsyncBatchTransform<EmbeddingData, undefined, EmbeddingData> {
    return new AsyncBatchTransform<EmbeddingData, undefined, EmbeddingData>({
      BatchSize: batchSize || 50,
      ConcurrencyLimit: 2,
      ProcessBatch: (batch: EmbeddingData[]): Promise<EmbeddingData[]> =>
        this.upsertBatchToVectorDB(batch, entityDocument, templateContent, vectorDB, indexName, delayTimeMS, providerConfig, runContext),
    });
  }

  /**
   * Renders templates for a batch of entity records and generates embeddings for the rendered text.
   * Tracks render failures and attaches error info to the returned EmbeddingData array so the
   * caller can surface them through the progress callback.
   */
  private async renderAndEmbedBatch(
    batch: Record<string, unknown>[],
    template: MJTemplateEntityExtended,
    templateContent: MJTemplateContentEntity,
    embeddingRunner: AIEmbeddingRunner,
    aiModelID: string,
    embeddingModelAPIName: string,
    delayTimeMS: number,
    embeddingDimensions?: number,
    indexName?: string,
    runContext?: VectorizeRunContext
  ): Promise<EmbeddingData[]> {
    const contextUser = runContext?.contextUser ?? this.CurrentUser;
    const renderErrors = runContext?.renderErrors ?? this._renderErrors;
    const embedErrors = runContext?.embedErrors ?? this._embedErrors;
    TemplateEngineServer.Instance.SetupNunjucks();
    const validEntries: { text: string; record: Record<string, unknown> }[] = [];

    let blankOutputCount = 0;
    for (const entityData of batch) {
      // No pre-validation — entity records commonly have null fields (e.g. Bio, State)
      // and the Nunjucks templates handle missing data gracefully via {% if Field %} conditionals.
      // Pass SuppressWarnings=true since entity doc vectorization doesn't need warnings for missing fields.
      const result: TemplateRenderResult = await TemplateEngineServer.Instance.RenderTemplate(
        template, templateContent, entityData, true, true, { ContextUser: contextUser }
      );
      if (result.Success) {
        if (result.Output && result.Output.trim().length > 0) {
          validEntries.push({ text: result.Output, record: entityData });
        } else {
          blankOutputCount++;
        }
      } else {
        const recordID = String(entityData.__mj_recordID ?? entityData.ID ?? 'unknown');
        LogError(`Error rendering template for record ${recordID}`, undefined, result.Message);
        renderErrors.push({ RecordID: recordID, Message: result.Message });
      }
    }

    if (blankOutputCount > 0) {
      LogStatus(
        `EntityVectorSyncer: skipped ${blankOutputCount} record(s) whose rendered template "${template.Name}" produced empty text.`
      );
    }

    if (validEntries.length === 0) {
      return [];
    }

    let embeddings: EmbeddingRunResult;
    try {
      embeddings = await this.EmbedRenderedTexts(
        validEntries.map(e => e.text), embeddingRunner, aiModelID, embeddingDimensions, template.Name, contextUser
      );
    } catch (err) {
      const msg = `Embedding model "${embeddingModelAPIName}" threw an error: ${err instanceof Error ? err.message : String(err)}`;
      LogError(msg);
      for (const entry of validEntries) {
        const recordID = String(entry.record.__mj_recordID ?? entry.record.ID ?? 'unknown');
        embedErrors.push({ RecordID: recordID, Message: msg });
      }
      return [];
    }

    if (delayTimeMS > 0) {
      await new Promise<void>((resolve) => setTimeout(resolve, delayTimeMS));
    }

    if (!embeddings || !embeddings.Success || !embeddings.Vectors || embeddings.Vectors.length === 0) {
      const msg = `Embedding model "${embeddingModelAPIName}" failed: ${embeddings?.ErrorMessage ?? 'Returned 0 vectors'}. Check credentials and check model availability.`;
      LogError(msg);
      for (const entry of validEntries) {
        const recordID = String(entry.record.__mj_recordID ?? entry.record.ID ?? 'unknown');
        embedErrors.push({ RecordID: recordID, Message: msg });
      }
      return [];
    }

    if (embeddings.Vectors.length !== validEntries.length) {
      const msg = `Embedding model "${embeddingModelAPIName}" returned ${embeddings.Vectors.length} vector(s) for ${validEntries.length} record(s); count mismatch.`;
      LogError(msg);
      for (const entry of validEntries) {
        const recordID = String(entry.record.__mj_recordID ?? entry.record.ID ?? 'unknown');
        embedErrors.push({ RecordID: recordID, Message: msg });
      }
      return [];
    }

    this.AssertVectorWidth(embeddings, embeddingDimensions, embeddingModelAPIName, indexName);

    return embeddings.Vectors.map((vector: number[], index: number) => ({
      ID: index,
      Vector: vector,
      EntityData: validEntries[index].record,
      __mj_recordID: String(validEntries[index].record.__mj_recordID),
      __mj_compositeKey: String(validEntries[index].record.__mj_compositeKey ?? ''),
      EntityDocument: validEntries[index].record.__mj_entityDocument as Record<string, unknown>,
      VectorID: String(validEntries[index].record.VectorID ?? ''),
      VectorIndexID: String(validEntries[index].record.VectorIndexID ?? ''),
      // The RENDERED text for this record, i.e. exactly what was embedded above. This flows into
      // EntityRecordDocument.DocumentText, the audit trail for "what text got embedded for record X";
      // the raw template (templateContent.TemplateText) is the same string for every record.
      TemplateContent: validEntries[index].text,
    }));
  }

  /**
   * Refuse a batch whose vectors are not the width the index accepts, before a single record is
   * upserted.
   *
   * The `Dimensions` argument threaded into `RunEmbedding` is a **request hint, not a contract**:
   * only some providers honour it (OpenAI's `text-embedding-3-*` family does), a local ONNX model
   * is free to ignore it entirely, and nothing downstream ever compared what came back against
   * what the index accepts. The consequences split by provider and both are bad:
   *
   *   - A provider that enforces width rejects the upsert. Pinecone's own driver already knows
   *     this failure by name — see the comment on its `CreateRecords` catch block quoting
   *     *"Vector dimension 1536 does not match the dimension of the index 512"* — but it only
   *     learns it after the API round trip, per batch, for the whole run.
   *   - A provider that does not enforce width accepts them, and the index silently ends up
   *     holding vectors of two widths, which makes similarity search quietly meaningless.
   *
   * Throwing is deliberate and not per-record: every vector in the run comes from the same model,
   * so a first-batch mismatch is a run-level misconfiguration. Continuing would spend the
   * embedding budget on vectors that cannot be stored.
   *
   * Skipped when the index declares no width — see {@link ResolveIndexDimensions} for when that
   * is legitimate.
   */
  protected AssertVectorWidth(
    embeddings: EmbeddingRunResult,
    expectedDimensions: number | undefined,
    embeddingModelAPIName: string,
    indexName?: string
  ): void {
    if (!expectedDimensions || expectedDimensions <= 0) {
      return;
    }
    const offending = embeddings.Vectors.find(v => Array.isArray(v) && v.length !== expectedDimensions);
    if (!offending) {
      return;
    }
    const modelLabel = embeddings.ModelName || embeddingModelAPIName || 'the configured embedding model';
    throw new Error(
      `Embedding width mismatch: model "${modelLabel}" returned ${offending.length}-dimension vectors, ` +
      `but vector index "${indexName ?? 'unknown'}" accepts ${expectedDimensions} dimensions. ` +
      `Nothing was upserted. Either point the index at a model that produces ${expectedDimensions} dimensions, ` +
      `or create an index of ${offending.length} dimensions for this model.`
    );
  }

  /**
   * The width this index accepts, or `null` when the index legitimately has none.
   *
   * Order of preference:
   *
   *   1. `VectorIndex.Dimensions` when it is set. This is the operator's declaration, or the width
   *      `MJVectorIndexEntityServer` learned by probing the embedding model at create time and
   *      wrote back once the provider accepted the index. It is what the embedding request honours.
   *   2. Fallback only: the provider's own answer, via `ListIndexes()`, written back onto the row.
   *      This covers rows whose `Dimensions` is still null: indexes created before the create-time
   *      probe existed (the Knowledge Hub create-index form never set it, and the old write-back
   *      never ran when the provider call failed), and a row read before its detached provisioning
   *      has finished writing back. Refusing those rows outright would strand them, so the
   *      provider is asked first and the row is repaired.
   *   3. Refuse. An index whose width nobody can state cannot have embeddings checked against
   *      it, and that is the exact state the check exists to prevent.
   *
   * `null` is returned only for a driver that owns no index object
   * ({@link VectorDBBase.ManagesIndexes} `=== false`): for `SimpleVectorServiceProvider` the
   * "index" is a logical pairing and the vectors live in `MJ: Entity Record Documents.VectorJSON`,
   * a JSON column with no fixed width. There is nothing to check against and nothing to refuse.
   */
  protected async ResolveIndexDimensions(vectorIndex: MJVectorIndexEntity, vectorDB: VectorDBBase, contextUser?: UserInfo): Promise<number | null> {
    if (!vectorDB.ManagesIndexes) {
      return null;
    }

    if (vectorIndex.Dimensions && vectorIndex.Dimensions > 0) {
      return vectorIndex.Dimensions;
    }

    const described = await this.describeIndexInProvider(vectorIndex, vectorDB);
    if (described) {
      LogStatus(`Vector index "${vectorIndex.Name}" had no Dimensions recorded; the provider reports ${described.dimension}. Writing it back to the record.`);
      vectorIndex.Dimensions = described.dimension;
      if (!vectorIndex.Metric && described.metric) {
        vectorIndex.Metric = described.metric;
      }
      if (!vectorIndex.ExternalID) {
        vectorIndex.ExternalID = described.name;
      }
      const saved = contextUser
        ? await this.saveEntityWithUser(vectorIndex, contextUser)
        : await this.SaveEntity(vectorIndex);
      if (!saved) {
        // The width is still usable for this run even if we could not persist it; say so rather
        // than silently re-querying the provider on every future run.
        LogError(`Could not write the provider-reported Dimensions back to vector index "${vectorIndex.Name}": ${vectorIndex.LatestResult?.CompleteMessage ?? 'save returned false'}`);
      }
      return described.dimension;
    }

    throw new Error(
      `Vector index "${vectorIndex.Name}" (ID: ${vectorIndex.ID}) has no Dimensions recorded, and the vector ` +
      `database provider could not tell us the width of the index it holds. Without a width, the embeddings ` +
      `this run produces cannot be checked against the index and could be silently unusable. ` +
      `Set Dimensions on the Vector Index record to the width of its embedding model (for example 1536 for ` +
      `text-embedding-3-small, 768 for all-mpnet-base-v2), or recreate the index so the provider reports it.`
    );
  }

  /**
   * Ask the provider to describe this index, matching on `ExternalID` first and then `Name`.
   *
   * Both are tried because `ExternalID` — the provider's own identifier, which is the sanitized
   * form of the name — is null on every row whose write-back never completed, which is precisely
   * the population this lookup exists to repair.
   *
   * A provider that reports `dimension: 0` is reporting "I do not know" (Qdrant's list endpoint
   * does exactly this), not a zero-width index, so it is treated as no answer.
   */
  private async describeIndexInProvider(vectorIndex: MJVectorIndexEntity, vectorDB: VectorDBBase): Promise<IndexDescription | null> {
    const wanted = [vectorIndex.ExternalID, vectorIndex.Name]
      .filter((n): n is string => !!n && n.trim().length > 0)
      .map(n => n.trim().toLowerCase());
    if (wanted.length === 0) {
      return null;
    }

    try {
      const list: IndexList = await vectorDB.ListIndexes();
      const match = (list.indexes ?? []).find(i => wanted.includes((i.name ?? '').trim().toLowerCase()));
      if (!match || !(match.dimension > 0)) {
        return null;
      }
      return match;
    } catch (e: unknown) {
      const msg = e instanceof Error ? e.message : String(e);
      LogError(`Could not list indexes on the vector database provider while resolving the width of "${vectorIndex.Name}": ${msg}`);
      return null;
    }
  }

  /**
   * Embeds one batch of rendered texts on the entity document's model. The `ModelID` pin keeps the
   * vector index single-model: unpinned, the runner may answer from any Embeddings model.
   * `embeddingDimensions` is the index's `MJ: Vector Indexes.Dimensions` (undefined for the model's
   * native size).
   */
  protected async EmbedRenderedTexts(
    texts: string[],
    embeddingRunner: AIEmbeddingRunner,
    aiModelID: string,
    embeddingDimensions: number | undefined,
    templateName: string,
    contextUser?: UserInfo
  ): Promise<EmbeddingRunResult> {
    return embeddingRunner.RunEmbedding({
      Texts: texts,
      PromptName: EmbeddingCarrierPrompts.VectorSync,
      ModelID: aiModelID,
      Dimensions: embeddingDimensions,
      ContextUser: contextUser ?? this.CurrentUser,
      Description: `Vector sync batch (${templateName})`,
    });
  }

  /**
   * Upserts a batch of embedding data as vector records into the vector database.
   */
  /** Default max chars for large text fields (nvarchar(MAX) or MaxLength > 5000) in vector metadata */
  private static readonly DEFAULT_LARGE_FIELD_TRUNCATION = 1000;

  /**
   * Parse a provider config JSON string into a plain object.
   * Returns undefined if the value is null/empty or invalid JSON.
   */
  private parseProviderConfig(raw: string | null | undefined): Record<string, unknown> | undefined {
    if (!raw) return undefined;
    try {
      const parsed = JSON.parse(raw);
      return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
          ? parsed as Record<string, unknown>
          : undefined;
    } catch {
      LogError(`Invalid JSON in VectorIndex.ProviderConfig, ignoring`);
      return undefined;
    }
  }

  /**
   * Parse the EntityDocumentConfiguration JSON from an entity document.
   * Returns an empty object if the Configuration column is null or invalid JSON.
   */
  private parseDocumentConfig(entityDocument: MJEntityDocumentEntity): EntityDocumentConfiguration {
    return ParseEntityDocumentConfiguration(entityDocument);
  }

  /** Column types that can never be stored in vector metadata, even by explicit inclusion */
  private static readonly UNSTORABLE_TYPES = new Set(['varbinary', 'image', 'binary', 'timestamp', 'rowversion']);

  /**
   * Multi-user Inbox entities whose shared vector index metadata is restricted strictly to
   * non-sensitive routing keys (zero Subject, BodyPlainText, Snippet, or Sender prose).
   */
  private static readonly INBOX_ZERO_PROSE_ENTITIES = new Set([
    'mj: inbox messages',
    'mj: inbox threads',
  ]);
  private static readonly INBOX_ALLOWED_ROUTING_METADATA_FIELDS = new Set([
    'id',
    'threadid',
    'accountid',
    'owneruserid',
    'receivedat',
    'sentat',
    'lastmessageat',
    'direction',
    'sourcechannelkind',
    'deletionstate',
  ]);

  /**
   * Get fields to include in vector metadata for display in search results.
   * Respects EntityDocumentConfiguration.metadata.fieldStrategy and per-field overrides.
   *
   * Default behavior (no config or fieldStrategy = "all"):
   *   Include all fields except PKs, uniqueidentifiers, binary types, and system (__mj_*) fields.
   *
   * "include" / "explicit" strategy: only fields listed in config.metadata.fields with
   *   included=true. Explicit inclusion wins over the implicit-eligibility heuristics —
   *   the candidate set is the entity's FULL field list, so uniqueidentifiers, PKs, and
   *   __mj_* fields can be included by name. Only genuinely unstorable binary types are
   *   refused (with a logged warning, never a silent drop).
   * "exclude" strategy: all eligible fields except those listed with included=false.
   *
   * Whatever the strategy, a field that field-level security restricts for any role is never
   * stored: vector metadata is shared by every reader of the index. Naming one explicitly is
   * refused with a logged warning.
   */
  private getDisplayFields(entityInfo: EntityInfo | undefined, metadataConfig?: EntityDocumentMetadataConfig): EntityFieldInfo[] {
    let configured = this.getConfiguredDisplayFields(entityInfo, metadataConfig);
    const entityLower = entityInfo?.Name?.trim().toLowerCase() ?? '';
    if (EntityVectorSyncer.INBOX_ZERO_PROSE_ENTITIES.has(entityLower)) {
      configured = configured.filter(f => {
        if (EntityVectorSyncer.INBOX_ALLOWED_ROUTING_METADATA_FIELDS.has(f.Name.toLowerCase())) {
          return true;
        }
        if (metadataConfig?.fields?.[f.Name]?.included === true) {
          LogError(`Field "${f.Name}" of "${entityInfo?.Name}" contains private Inbox content and cannot be stored in shared vector metadata — ignoring its explicit inclusion`);
        }
        return false;
      });
    }
    const restricted = GetIndexRestrictedFieldNames(entityInfo);
    if (restricted.size === 0) return configured;
    return configured.filter(f => {
      if (!restricted.has(f.Name.toLowerCase())) return true;
      if (metadataConfig?.fields?.[f.Name]?.included === true) {
        LogError(`Field "${f.Name}" of "${entityInfo?.Name}" is restricted by field-level security for at least one role and cannot be stored in vector metadata — ignoring its explicit inclusion`);
      }
      return false;
    });
  }

  /** The display fields the entity document's metadata configuration selects, before field-level security is applied. */
  private getConfiguredDisplayFields(entityInfo: EntityInfo | undefined, metadataConfig?: EntityDocumentMetadataConfig): EntityFieldInfo[] {
    if (!entityInfo) return [];

    const strategy = metadataConfig?.fieldStrategy ?? 'all';
    const fieldOverrides: Record<string, EntityDocumentFieldConfig> = metadataConfig?.fields ?? {};

    if (strategy === 'include' || strategy === 'explicit') {
      return entityInfo.Fields.filter(f => {
        if (fieldOverrides[f.Name]?.included !== true) return false;
        if (EntityVectorSyncer.UNSTORABLE_TYPES.has(f.Type.toLowerCase())) {
          LogError(`Field "${f.Name}" is a binary type (${f.Type}) and cannot be stored in vector metadata — ignoring its explicit inclusion`);
          return false;
        }
        return true;
      });
    }

    // Implicit strategies ('all' / 'exclude'): keep the conservative default diet —
    // no PKs, no uniqueidentifiers, no binary types, no system fields.
    const skipTypes = new Set(['uniqueidentifier', ...EntityVectorSyncer.UNSTORABLE_TYPES]);
    const allEligible = entityInfo.Fields.filter(f =>
      !f.IsPrimaryKey &&
      !f.Name.startsWith('__mj_') &&
      !skipTypes.has(f.Type.toLowerCase())
    );

    // Include all eligible fields, respecting individual exclusions
    return allEligible.filter(f => fieldOverrides[f.Name]?.included !== false);
  }

  /**
   * Get the truncation limit for a field based on its MaxLength and
   * optional per-field or global overrides from EntityDocumentConfiguration.
   */
  private getFieldTruncationLimit(field: EntityFieldInfo, metadataConfig?: EntityDocumentMetadataConfig): number {
    // Check for per-field override first
    const fieldConfig = metadataConfig?.fields?.[field.Name];
    if (fieldConfig?.truncationLimit != null && fieldConfig.truncationLimit > 0) {
      return fieldConfig.truncationLimit;
    }

    // For small fields, use the field's own MaxLength
    if (field.MaxLength && field.MaxLength > 0 && field.MaxLength <= 5000) {
      return field.MaxLength;
    }

    // Large field — use global override or default
    return metadataConfig?.defaultTruncationLimit ?? EntityVectorSyncer.DEFAULT_LARGE_FIELD_TRUNCATION;
  }

  /** SQL column types stored as JS numbers in vector metadata without an explicit storeAs */
  private static readonly NUMERIC_SQL_TYPES = new Set([
    'int', 'bigint', 'smallint', 'tinyint',
    'float', 'real', 'decimal', 'numeric', 'money', 'smallmoney',
  ]);

  /** Pinecone's vector ID limit; the most restrictive among supported providers */
  private static readonly MAX_VECTOR_ID_BYTES = 512;

  /**
   * Build the vector database record ID for one embedding item, honoring
   * EntityDocumentConfiguration.vectorIdStrategy.
   *
   * - 'hash' (default): SHA-1 of `<entityDocumentID>_<compositeKey>` — deterministic,
   *   collision-safe across entity documents sharing an index, and always 40 chars.
   * - 'recordId': the primary key value(s) directly. UUID values are normalized to
   *   lowercase so IDs stay identical across SQL Server (uppercase GUIDs) and
   *   PostgreSQL (lowercase). Composite PK values are joined with '||'. Fails loudly
   *   on empty keys or IDs exceeding the provider limit — a silent hash fallback
   *   would defeat the portability this strategy exists for.
   */
  private buildVectorId(entityDocumentID: string, compositeKey: string, strategy: 'hash' | 'recordId'): string {
    if (strategy === 'recordId') {
      if (!compositeKey) {
        throw new Error(`vectorIdStrategy 'recordId': record has no composite key value — cannot build a vector ID`);
      }
      // compositeKey format is "Field|Value" or "F1|V1||F2|V2" — extract the value(s)
      const values = compositeKey.split('||').map(pair => {
        const sep = pair.indexOf('|');
        const value = sep >= 0 ? pair.substring(sep + 1) : pair;
        return IsValidUUID(value) ? NormalizeUUID(value) : value;
      });
      const id = values.join('||');
      if (Buffer.byteLength(id, 'utf8') > EntityVectorSyncer.MAX_VECTOR_ID_BYTES) {
        throw new Error(
          `vectorIdStrategy 'recordId': ID for record "${compositeKey}" exceeds the ${EntityVectorSyncer.MAX_VECTOR_ID_BYTES}-byte ` +
          `vector ID limit. Use the 'hash' strategy for this entity document.`
        );
      }
      return id;
    }

    // Default 'hash' strategy — stays under provider ID limits (40 chars) and
    // namespaces by entity document so re-syncing upserts in place (no duplicates)
    return createHash('sha1').update(`${entityDocumentID}_${compositeKey}`).digest('hex');
  }

  /**
   * Build the vector metadata object for one embedding item.
   *
   * Under 'all' / 'include' / 'exclude' strategies (the historical behavior), the
   * system keys RecordID / Entity / TemplateID are always present, and EntityIcon /
   * __mj_UpdatedAt default ON (opt-out via includeEntityIcon / includeUpdatedAt).
   *
   * Under the 'explicit' strategy, metadata contains EXACTLY the configured fields:
   * no system keys, and EntityIcon / __mj_UpdatedAt flip to opt-in (default false).
   *
   * `protected` and decomposed into focused `add*Metadata` steps (each also `protected`)
   * so a subclass can override just the piece it cares about — e.g. a custom EntityIcon
   * resolution, or different chunk-aware display-field handling — without having to
   * reimplement this whole method.
   */
  protected buildVectorMetadata(
    embeddingItem: EmbeddingData,
    entityDocument: MJEntityDocumentEntity,
    templateContent: MJTemplateContentEntity,
    entityInfo: EntityInfo | undefined,
    displayFields: EntityFieldInfo[],
    metadataConfig?: EntityDocumentMetadataConfig
  ): Record<string, string | number | boolean> {
    const explicit = metadataConfig?.fieldStrategy === 'explicit';
    const record = embeddingItem.EntityData as Record<string, unknown>;
    const metadata: Record<string, string | number | boolean> = {};

    this.addSystemMetadata(metadata, embeddingItem, entityDocument, templateContent, explicit);
    this.addEntityIconMetadata(metadata, entityInfo, metadataConfig, explicit);
    this.addUpdatedAtMetadata(metadata, record, metadataConfig, explicit);
    this.addDisplayFieldsMetadata(metadata, record, displayFields, metadataConfig);

    return metadata;
  }

  /**
   * Adds the system-injected RecordID / Entity / EntityDocumentID / TemplateID keys — omitted
   * entirely under the 'explicit' strategy, where metadata contains only configured fields.
   *
   * EntityDocumentID is what scopes a query to one document when several documents share an
   * index (`SharedIndexFilterOptions.EntityDocumentIDs`) — duplicate detection filters on it.
   */
  protected addSystemMetadata(
    metadata: Record<string, string | number | boolean>,
    embeddingItem: EmbeddingData,
    entityDocument: MJEntityDocumentEntity,
    templateContent: MJTemplateContentEntity,
    explicit: boolean
  ): void {
    if (explicit) return;
    metadata['RecordID'] = String(embeddingItem.__mj_compositeKey ?? '');
    metadata['Entity'] = entityDocument.Entity;
    metadata['EntityDocumentID'] = entityDocument.ID;
    metadata['TemplateID'] = templateContent.ID;
  }

  /** Adds EntityIcon: opt-out by default, opt-in under the 'explicit' strategy. */
  protected addEntityIconMetadata(
    metadata: Record<string, string | number | boolean>,
    entityInfo: EntityInfo | undefined,
    metadataConfig: EntityDocumentMetadataConfig | undefined,
    explicit: boolean
  ): void {
    const includeIcon = explicit ? metadataConfig?.includeEntityIcon === true : metadataConfig?.includeEntityIcon !== false;
    if (entityInfo?.Icon && includeIcon) {
      metadata['EntityIcon'] = entityInfo.Icon;
    }
  }

  /** Adds __mj_UpdatedAt for recency sorting: opt-out by default, opt-in under the 'explicit' strategy. */
  protected addUpdatedAtMetadata(
    metadata: Record<string, string | number | boolean>,
    record: Record<string, unknown>,
    metadataConfig: EntityDocumentMetadataConfig | undefined,
    explicit: boolean
  ): void {
    const includeUpdatedAt = explicit ? metadataConfig?.includeUpdatedAt === true : metadataConfig?.includeUpdatedAt !== false;
    if (record['__mj_UpdatedAt'] && includeUpdatedAt) {
      metadata['__mj_UpdatedAt'] = String(NormalizeTemporalValue(null, record['__mj_UpdatedAt']));
    }
  }

  /**
   * Adds configured display fields with type-aware storage: numeric SQL types stay
   * numeric, date fields can convert to epoch seconds/milliseconds via `storeAs`,
   * uniqueidentifier values are lowercase-normalized, and long strings are truncated.
   */
  /**
   * A display field's value as a number. A temporal field arrives as normalized text (`YYYY-MM-DD`
   * or ISO 8601, see {@link NormalizeTemporalValue}), which `Number()` turns into NaN, so it is read
   * back as epoch milliseconds, the documented meaning of `storeAs: 'number'` for a date.
   */
  private metadataNumber(field: EntityFieldInfo, val: unknown): number {
    if (TypeScriptTypeFromSQLType(field.Type ?? '') === 'Date') {
      return val instanceof Date ? val.getTime() : Date.parse(String(val));
    }
    return Number(val);
  }

  protected addDisplayFieldsMetadata(
    metadata: Record<string, string | number | boolean>,
    record: Record<string, unknown>,
    displayFields: EntityFieldInfo[],
    metadataConfig?: EntityDocumentMetadataConfig
  ): void {
    for (const field of displayFields) {
      const val = NormalizeTemporalValue(field.Type, record[field.Name]);
      if (val == null) continue;

      const fieldCfg = metadataConfig?.fields?.[field.Name];
      const storeAs  = fieldCfg?.storeAs;
      const fieldType = field.Type?.toLowerCase() ?? '';
      const isNumericType = EntityVectorSyncer.NUMERIC_SQL_TYPES.has(fieldType);

      if (storeAs === 'epochSeconds' || storeAs === 'epochMilliseconds') {
        const ms = new Date(String(val)).getTime();
        if (!Number.isNaN(ms)) {
          metadata[field.Name] = storeAs === 'epochSeconds' ? Math.floor(ms / 1000) : ms;
        }
      } else if (storeAs === 'number' || (storeAs == null && isNumericType)) {
        const n = this.metadataNumber(field, val);
        if (!Number.isNaN(n)) metadata[field.Name] = n;
      } else if (storeAs === 'boolean') {
        metadata[field.Name] = Boolean(val);
      } else if (fieldType === 'uniqueidentifier' && IsValidUUID(String(val))) {
        // Normalize UUID casing so metadata filters behave identically across
        // SQL Server (uppercase GUIDs) and PostgreSQL (lowercase)
        metadata[field.Name] = NormalizeUUID(String(val));
      } else {
        const strVal = String(val);
        const limit  = this.getFieldTruncationLimit(field, metadataConfig);
        metadata[field.Name] = strVal.length > limit ? strVal.substring(0, limit) : strVal;
      }
    }
  }

  private async upsertBatchToVectorDB(
    batch: EmbeddingData[],
    entityDocument: MJEntityDocumentEntity,
    templateContent: MJTemplateContentEntity,
    vectorDB: VectorDBBase,
    indexName: string,
    delayTimeMS: number,
    providerConfig?: Record<string, unknown>,
    runContext?: VectorizeRunContext
  ): Promise<EmbeddingData[]> {
    const upsertErrors = runContext?.upsertErrors ?? this._upsertErrors;
    // Parse entity document configuration for ID strategy + metadata enrichment settings
    const docConfig = this.parseDocumentConfig(entityDocument);
    const metadataConfig = docConfig.metadata;
    const idStrategy = docConfig.vectorIdStrategy ?? 'hash';

    // Short-circuit for read-only providers (e.g. SimpleVectorServiceProvider,
    // which reads vectors directly from MJ: Entity Record Documents.VectorBinary / VectorJSON
    // — there is no remote store to upsert into). Still stamp VectorIDs on the
    // batch so the downstream ERD upserter has consistent record IDs to write.
    if (vectorDB.IsReadOnly) {
      for (const embeddingItem of batch) {
        embeddingItem.VectorID = this.buildVectorId(entityDocument.ID, String(embeddingItem.__mj_compositeKey ?? ''), idStrategy);
      }
      return batch;
    }

    // Get entity metadata for enriching vector metadata with display fields
    const md = this.ProviderToUse;
    const entityInfo = md.Entities.find(e => UUIDsEqual(e.ID, entityDocument.EntityID));
    const displayFields = this.getDisplayFields(entityInfo, metadataConfig);

    const vectorRecords: VectorRecord[] = batch.map((embeddingItem: EmbeddingData) => {
      const vectorId = this.buildVectorId(entityDocument.ID, String(embeddingItem.__mj_compositeKey ?? ''), idStrategy);
      embeddingItem.VectorID = vectorId;

      const metadata = this.buildVectorMetadata(embeddingItem, entityDocument, templateContent, entityInfo, displayFields, metadataConfig);
      const record = embeddingItem.EntityData as Record<string, unknown>;

      return {
        id: vectorId,
        values: embeddingItem.Vector,
        metadata,
        providerTemporaryDirectives: vectorDB.BuildProviderDirectives(record, providerConfig ?? {}),
      };
    });

    const response: BaseResponse = await vectorDB.CreateRecords(vectorRecords, indexName, providerConfig);
    if (!response.success) {
      const message = response.message || 'Unknown vector database error';
      LogError('Unable to save records to vector database', undefined, message);
      // Record one error per record in the failed batch so the run's success flag and the
      // progress callback reflect the failure instead of silently reporting success.
      for (const item of batch) {
        upsertErrors.push({ RecordID: String(item.__mj_recordID ?? ''), Message: `Vector upsert failed: ${message}` });
      }
    }

    if (delayTimeMS > 0) {
      await new Promise<void>((resolve) => setTimeout(resolve, delayTimeMS));
    }
    return batch;
  }

  /**
   * The filter on the records a run vectorizes: the list's members when the run is for a list,
   * and the entity document's record filter (`Configuration.recordFilter.extraFilter`) when one
   * is set, ANDed together. Undefined when neither applies.
   */
  protected BuildRecordPageFilter(entity: EntityInfo, params: VectorizeEntityParams, entityDocument: MJEntityDocumentEntity, md: IMetadataProvider): string | undefined {
    const listFilter = params.listID ? this.BuildListFilter(entity, md.ConfigData.MJCoreSchemaName, params.listID) : undefined;
    const combinedInputFilter = CombineExtraFilters(listFilter, params.extraFilter);
    return CombineExtraFilters(combinedInputFilter, GetEntityDocumentRecordFilter(entityDocument));
  }

  /**
   * Vectorizes a specific subset of records identified by their `CompositeKey` primary keys
   * without scanning the entire entity table (spec §11.6 / §19.8).
   */
  public async VectorizeRecords(
    entityID: string,
    recordIDs: CompositeKey[],
    contextUser: UserInfo,
    entityDocumentID?: string,
  ): Promise<VectorizeEntityResponse> {
    if (recordIDs.length === 0) {
      return {
        success: true,
        status: 'Complete',
        errorMessage: '',
        totalRecords: 0,
        processedRecords: 0,
        errorCount: 0,
        elapsedMs: 0,
      };
    }
    const extraFilter = recordIDs.map((k) => `(${k.ToWhereClause()})`).join(' OR ');
    return await this.VectorizeEntity(
      {
        entityID,
        entityDocumentID,
        extraFilter,
        CurrentUser: contextUser,
      },
      contextUser,
    );
  }

  private async saveEntityWithUser(entity: BaseEntity, contextUser: UserInfo): Promise<boolean> {
    entity.ContextCurrentUser = contextUser;
    return await entity.Save();
  }

  /**
   * Fetches one page of entity records using the run's explicit `contextUser` so concurrent runs
   * sharing this syncer instance never read pages as another run's user.
   */
  private async pageRecordsForRun<T>(params: PageRecordsParams, entity: EntityInfo, contextUser: UserInfo): Promise<T[]> {
    const useKeyset = !!params.AfterKey;
    const rvResult: RunViewResult<T> = await this.RunView.RunView<T>({
      EntityName: entity.Name,
      ResultType: params.ResultType,
      MaxRows: params.PageSize,
      SkipTotalRowCount: params.ResultType !== 'count_only',
      BypassCache: true,
      ...(useKeyset
        ? { AfterKey: params.AfterKey, OrderBy: entity.FirstPrimaryKey!.Name } // first-pk-ok: keyset AfterKey/OrderBy is single-column by design; callers gate on CanUseKeysetPagination (PrimaryKeys.length === 1)
        : { StartRow: Math.max(0, (params.PageNumber - 1) * params.PageSize) }),
      ExtraFilter: params.Filter,
    }, contextUser);

    if (!rvResult.Success) {
      throw new Error(rvResult.ErrorMessage);
    }

    return rvResult.Results;
  }

  /**
   * Starts the async data paging loop that feeds records into the stream pipeline.
   */
  private startDataPaging(
    dataStream: PagedRecords,
    params: VectorizeEntityParams,
    md: IMetadataProvider,
    entity: EntityInfo,
    template: MJTemplateEntityExtended,
    vectorIndexEntity: MJVectorIndexEntity,
    entityDocument: MJEntityDocumentEntity,
    pageSize: number,
    runContext?: VectorizeRunContext,
    pagingState?: PagingState
  ): void {
    const getData = async (): Promise<void> => {
      // Prefer keyset (seek) pagination for entities with a single-column orderable PK.
      // Keyset stays O(log N) per page regardless of depth, which matters for the
      // millions-of-records entities that vectorization sometimes ingests.
      // Falls back to OFFSET-based PageNumber when the entity has a composite PK
      // (correct but progressively slower on deep pages).
      const canUseKeyset = this.CanUseKeysetPagination(params.entityID);
      const pkField = entity.FirstPrimaryKey; // first-pk-ok: keyset cursor column, only read under useKeysetForThisRun, which CanUseKeysetPagination gates on PrimaryKeys.length === 1
      let pageNumber = 0;
      let lastSeenKey: CompositeKey | undefined;

      if (params.StartingOffset) {
        if (canUseKeyset) {
          // Keyset can't "skip ahead" without knowing the PK at that offset. If callers
          // pass StartingOffset (rare), we fall back to OFFSET mode for this run.
          LogStatus(`StartingOffset=${params.StartingOffset} is set — using OFFSET-based pagination for this run (keyset unavailable when skipping ahead).`);
        } else {
          pageNumber = params.StartingOffset * pageSize;
          LogStatus(`Starting at offset ${params.StartingOffset} (skipping first ${pageNumber} records)`);
        }
      }

      const useKeysetForThisRun = canUseKeyset && !params.StartingOffset;
      const pageFilter = this.BuildRecordPageFilter(entity, params, entityDocument, md);
      let pageIndex = 0;

      let hasMore = true;
      while (hasMore) {
        const pageRecordRequest: PageRecordsParams = {
          EntityID: params.entityID,
          PageNumber: useKeysetForThisRun ? 0 : pageNumber,
          PageSize: pageSize,
          ResultType: 'simple',
          AfterKey: useKeysetForThisRun ? lastSeenKey : undefined,
        };

        pageRecordRequest.Filter = pageFilter;

        const recordsPage: unknown[] = runContext
          ? await this.pageRecordsForRun<unknown>(pageRecordRequest, entity, runContext.contextUser)
          : await super.PageRecordsByEntityID<unknown>(pageRecordRequest);
        const relatedData: TemplateParamData[] = await this.GetRelatedTemplateDataForBatch(entity, recordsPage, template, runContext?.contextUser);
        const items: Record<string, unknown>[] = [];

        this.vlog(entityDocument.Name, `fetched page ${pageIndex + 1} (${recordsPage.length} records)`);

        for (const record of recordsPage) {
          const typedRecord = record as Record<string, unknown>;
          const templateData: Record<string, unknown> = await this.GetTemplateData(entity, typedRecord, template, relatedData, runContext?.contextUser);
          templateData.__mj_recordID = this.BuildRecordID(entity, typedRecord);
          pagingState?.SeenRecordIDs.add(String(templateData.__mj_recordID));
          templateData.__mj_compositeKey = entity.PrimaryKeys.map((key) => `${key.Name}|${typedRecord[key.Name]}`).join('||');
          templateData.VectorIndexID = vectorIndexEntity.ID;
          templateData.TemplateContent = template.Content[0].TemplateText;
          templateData.__mj_entityDocument = { ID: entityDocument.ID, EntityID: entityDocument.EntityID, Name: entityDocument.Name };
          items.push(templateData);
        }

        dataStream.addPage(items);
        if (recordsPage.length < pageSize) {
          hasMore = false;
          // The only normal end of paging; the halts below and the catch leave Completed false.
          if (pagingState) pagingState.Completed = true;
          break;
        }

        if (useKeysetForThisRun && pkField) {
          // Advance the keyset cursor to the last record's PK value
          const lastRecord = recordsPage[recordsPage.length - 1] as Record<string, unknown>;
          const lastValue = lastRecord[pkField.Name];
          if (lastValue == null) {
            // Defensive: PK should never be null. If it is, we can't keyset-advance, so stop.
            LogError(`Keyset pagination: last record on page ${pageIndex + 1} has null PK; halting iteration.`);
            break;
          }
          // Safety net: the cursor must strictly advance each page. If it doesn't, the seek
          // window is repeating (e.g. the query isn't ordered by the PK, or a caching layer
          // is returning a stale page) and we'd loop forever. Bail with a clear diagnostic.
          const prevKeyValue = lastSeenKey?.KeyValuePairs?.[0]?.Value;
          if (prevKeyValue != null && String(prevKeyValue) === String(lastValue)) {
            LogError(`Keyset cursor did not advance (stuck at ${pkField.Name}=${lastValue}); halting to avoid an infinite loop. ` +
              `The seek page is repeating — check that the query is ordered by ${pkField.Name} and not served from a stale cache.`);
            break;
          }
          lastSeenKey = CompositeKey.FromKeyValuePair(pkField.Name, lastValue);
        } else {
          pageNumber++;
        }
        pageIndex++;
      }

      dataStream.endStream();
    };

    getData().catch((error) => {
      LogError('Error during data paging', undefined, error);
      dataStream.endStream();
    });
  }

  /**
   * This method will create a default Entity Document for the given entityID, vectorDatabase, and AIModel
   * @param entityID
   * @param vectorDatabase
   * @param AIModel
   * @returns
   */
  public async CreateDefaultEntityDocument(
    EntityID: string,
    VectorDatabase: MJVectorDatabaseEntity,
    AIModel: MJAIModelEntity,
    ContextUser?: UserInfo
  ): Promise<MJEntityDocumentEntity> {
    const md = this.ProviderToUse;
    const effectiveUser = ContextUser ?? super.CurrentUser;
    const entity = md.Entities.find((e) => UUIDsEqual(e.ID, EntityID));
    if (!entity) throw new Error(`Entity with ID ${EntityID} not found.`);

    const EDTemplate: string = entity.Fields.map((ef) => {
      return `${ef.Name}: {{${ef.Name}}}`;
    }).join(' ');

    const rv: RunView = new RunView();
    const rvResult: RunViewResult<MJEntityDocumentTypeEntity> = await rv.RunView<MJEntityDocumentTypeEntity>({
      EntityName: 'MJ: Entity Document Types',
      ExtraFilter: `Name = 'Record Duplicate'`,
    }, effectiveUser);

    if (!rvResult.Success) {
      throw new Error(`Unable to fetch Entity Document Type: ${rvResult.ErrorMessage}`);
    }

    if(rvResult.Results.length === 0){
      throw new Error('Record Duplicate Entity Document Type not found');
    }

    const entityDocumentType: MJEntityDocumentTypeEntity = rvResult.Results[0];

    const entityDocument: MJEntityDocumentEntity = await md.GetEntityObject<MJEntityDocumentEntity>('MJ: Entity Documents');
    entityDocument.NewRecord();
    entityDocument.Name = `Default duplicate record Entity Document for the ${entity.Name} entity using vector database ${VectorDatabase.Name} and AI Model ${AIModel.Name}`;
    entityDocument.EntityID = EntityID;
    entityDocument.TypeID = entityDocumentType.ID;
    entityDocument.Status = 'Active';
    entityDocument.TemplateID = EDTemplate;
    entityDocument.VectorDatabaseID = VectorDatabase.ID;
    entityDocument.AIModelID = AIModel.ID;
    let saveResult = ContextUser
      ? await this.saveEntityWithUser(entityDocument, effectiveUser)
      : await this.SaveEntity(entityDocument);
    if (saveResult) {
      return entityDocument;
    } else {
      throw new Error(`Failed to save Entity Document for ${EntityID}`);
    }
  }

  /**
   * Resolve the embedding driver and vector-DB driver for an Entity Document.
   *
   * @param vectorIndex When supplied, the embedding model is taken from the **index**
   * (`VectorIndex.EmbeddingModelID`, a NOT NULL column) rather than from
   * `EntityDocument.AIModelID`. The index's accepted width is fixed when the index is created and
   * the width of an embedding is a property of the model, so the index is the only party whose
   * opinion about the model can be right. `EntityDocument.AIModelID` is nullable, and when it is
   * null this used to fall through to `GetAIModel()` with no argument — an arbitrary pick out of
   * an unordered list, which is how an index ends up holding vectors of a width it never agreed to.
   * A document that names a different model is reported rather than quietly honoured.
   */
  protected async GetVectorDatabaseAndEmbeddingClassByEntityDocumentID( entityDocumentID: string, createDocumentIfNotFound?: boolean, vectorIndex?: MJVectorIndexEntity, contextUser?: UserInfo ): Promise<VectorEmeddingData> {
    let entityDocument: MJEntityDocumentEntity | null = EntityDocumentCache.Instance.GetDocument(entityDocumentID);
    if (!entityDocument) {
      if (createDocumentIfNotFound) {
          LogStatus(`No active Entity Document found for entity ${entityDocumentID}, creating one`);
          const defaultVectorDB: MJVectorDatabaseEntity = this.GetVectorDatabase();
          const defaultAIModel: MJAIModelEntity = this.GetAIModel();
          entityDocument = await this.CreateDefaultEntityDocument(entityDocumentID, defaultVectorDB, defaultAIModel, contextUser);
      } 
      else {
        throw new Error(`No Entity Document found for ID=${entityDocumentID}`);
      }
    }

    if (!entityDocument.VectorDatabaseID) {
      throw new Error(`Entity Document '${entityDocument.Name}' (${entityDocument.ID}) cannot be vectorized: VectorDatabaseID is required but is null.`);
    }
    // The index's EmbeddingModelID, when set, decides the model (see ResolveEmbeddingModel), so a
    // document with no AIModelID is refused only when there is no index model to fall back on.
    if (!entityDocument.AIModelID && !vectorIndex?.EmbeddingModelID) {
      throw new Error(`Entity Document '${entityDocument.Name}' (${entityDocument.ID}) cannot be vectorized: AIModelID is required but is null, and its vector index names no EmbeddingModelID.`);
    }

    const vectorDBEntity: MJVectorDatabaseEntity = this.GetVectorDatabase(entityDocument.VectorDatabaseID);
    const aiModelEntity: MJAIModelEntity = this.ResolveEmbeddingModel(entityDocument, vectorIndex);

    // Embedding credentials are not resolved here. AIEmbeddingRunner resolves them on every call
    // (credential bindings first, then AI_VENDOR_API_KEY__<DRIVER>) and runs a driver that needs no
    // key, such as LocalEmbedding, without one. A cloud model with no credentials fails that call with
    // "No Embeddings model has credentials available", naming the candidates. This legacy lookup only
    // fills the deprecated `embeddingAPIKey` / `embedding` fields for older callers.
    const embeddingAPIKey: string = GetAIAPIKey(aiModelEntity.DriverClass) || '';
    // An empty vector-DB key is legitimate for in-process and colocated providers; whether the
    // database really needs one is decided after instantiation, below.
    const vectorDBAPIKey: string = (await this.ResolveVectorDBAPIKey(vectorDBEntity, contextUser)) || '';

    const embeddingRunner = new AIEmbeddingRunner();
    // Pass a sentinel when there's no key so the base ctor's non-empty requirement is satisfied
    // for colocated providers (which authenticate via the borrowed host connection, not a key).
    const vectorDB = MJGlobal.Instance.ClassFactory.CreateInstance<VectorDBBase>(VectorDBBase, vectorDBEntity.ClassKey, vectorDBAPIKey || 'colocated');

    if (!vectorDB) {
      throw Error(`Failed to create Vector Database instance for ${vectorDBEntity.ClassKey}`);
    }

    // Colocated providers (e.g. PgVectorColocated) store vectors in the application's own DB.
    // Wire in the active data-provider connection; they need no API key. External providers
    // (Pinecone/Qdrant) still require a key — enforce that here, after instantiation.
    vectorDB.TryWireColocatedHost(this.Provider);
    if (!vectorDB.SupportsColocatedQuery && vectorDB.RequiresAPIKey && !vectorDBAPIKey) {
      throw Error(`No API Key found for Vector Database ${vectorDBEntity.ClassKey}`);
    }

    LogStatus(`Using vector database ${vectorDBEntity.Name} and AI Model ${aiModelEntity.Name}`);

    const legacyEmbedding = this.legacyEmbeddingAccessor(aiModelEntity.DriverClass, embeddingAPIKey);
    const obj: VectorEmeddingData = {
      get embedding(): BaseEmbeddings | undefined {
        return legacyEmbedding();
      },
      embeddingRunner,
      aiModelID: aiModelEntity.ID,
      vectorDB,
      vectorDBClassKey: vectorDBEntity.ClassKey,
      vectorDBAPIKey: vectorDBAPIKey,
      embeddingDriverClass: aiModelEntity.DriverClass,
      embeddingAPIKey: embeddingAPIKey,
      embeddingModelAPIName: aiModelEntity.APIName ?? '',
    };

    return obj;
  }

  /**
   * Pick the embedding model: the index's when we have an index, the document's otherwise.
   *
   * When both are set and they disagree, the index wins and the disagreement is logged. The
   * disagreement is a genuine misconfiguration — one of the two is going to produce vectors the
   * index cannot hold — but it is the operator's to fix, and failing the run would strand every
   * tenant whose document and index drifted apart while still embedding correctly.
   */
  protected ResolveEmbeddingModel(entityDocument: MJEntityDocumentEntity, vectorIndex?: MJVectorIndexEntity): MJAIModelEntity {
    if (!vectorIndex?.EmbeddingModelID) {
      return this.GetAIModel(entityDocument.AIModelID);
    }

    if (entityDocument.AIModelID && !UUIDsEqual(entityDocument.AIModelID, vectorIndex.EmbeddingModelID)) {
      LogError(
        `Entity Document "${entityDocument.Name}" names embedding model ${entityDocument.AIModelID}, but vector index ` +
        `"${vectorIndex.Name}" was built for ${vectorIndex.EmbeddingModelID}. Using the index's model — the index's ` +
        `vector width is fixed and the document cannot change it. Point the document at the index's model, or at a ` +
        `different index, to clear this.`
      );
    }

    return this.GetAIModel(vectorIndex.EmbeddingModelID);
  }

  /**
   * Backs the deprecated `VectorEmeddingData.embedding`: builds the driver the way this class did
   * before AIEmbeddingRunner, on first read only. Nothing in MJ reads it, so normally nothing is built.
   */
  private legacyEmbeddingAccessor(driverClass: string, apiKey: string): () => BaseEmbeddings | undefined {
    let driver: BaseEmbeddings | undefined;
    return () => {
      driver ??= MJGlobal.Instance.ClassFactory.CreateInstance<BaseEmbeddings>(BaseEmbeddings, driverClass, apiKey) ?? undefined;
      return driver;
    };
  }

  /**
   * Resolves the API key for a vector database provider. Checks the Credential Engine
   * first (if VectorDatabase.CredentialID is set), then falls back to the legacy
   * environment variable AI_VENDOR_API_KEY__<ClassKey>.
   */
  protected async ResolveVectorDBAPIKey(vectorDBEntity: MJVectorDatabaseEntity, contextUser?: UserInfo): Promise<string> {
    const effectiveUser = contextUser ?? super.CurrentUser;
    if (vectorDBEntity.CredentialID) {
      try {
        await CredentialEngine.Instance.Config(false, effectiveUser);
        const credentialEntity = CredentialEngine.Instance.getCredentialById(vectorDBEntity.CredentialID);
        if (credentialEntity) {
          const resolved = await CredentialEngine.Instance.getCredential(credentialEntity.Name, {
            credentialId: vectorDBEntity.CredentialID,
            contextUser: effectiveUser,
            subsystem: 'VectorSync',
          });
          // The credential Values JSON may store the key as "apiKey" or as a raw string
          const apiKey = resolved.values.apiKey ?? resolved.values.api_key;
          if (apiKey) {
            LogStatus(`Using Credential Engine API key for vector DB "${vectorDBEntity.Name}"`);
            return apiKey;
          }
          LogError(`Credential "${credentialEntity.Name}" for vector DB "${vectorDBEntity.Name}" has no apiKey field, falling back to environment variable`);
        } else {
          LogError(`Credential ID ${vectorDBEntity.CredentialID} not found for vector DB "${vectorDBEntity.Name}", falling back to environment variable`);
        }
      } catch (e: unknown) {
        const msg = e instanceof Error ? e.message : String(e);
        LogError(`Failed to resolve credential for vector DB "${vectorDBEntity.Name}": ${msg}, falling back to environment variable`);
      }
    }
    // Fallback to legacy environment variable
    return GetAIAPIKey(vectorDBEntity.ClassKey);
  }

  public async GetEntityDocument(EntityDocumentID: string, ContextUser?: UserInfo): Promise<MJEntityDocumentEntity | null> {
    // Unconditional: `Refresh` owns the decision (see EntityDocumentCache.StaleAfterMs). Gating
    // on `IsLoaded` here is what made an out-of-band Entity Document edit invisible until the
    // process restarted — once loaded, this branch never asked again.
    await EntityDocumentCache.Instance.Refresh(false, ContextUser ?? super.CurrentUser);
    return EntityDocumentCache.Instance.GetDocument(EntityDocumentID);
  }

  public async GetEntityDocumentByName(EntityDocumentName: string, ContextUser?: UserInfo): Promise<MJEntityDocumentEntity | null> {
    await EntityDocumentCache.Instance.Refresh(false, ContextUser);
    return EntityDocumentCache.Instance.GetDocumentByName(EntityDocumentName);
  }

  /**
   * Returns active Entity Documents for vectorization. Defaults to the
   * `Record Duplicate` document type for back-compat with the historical use
   * case (duplicate detection); pass `entityDocumentType` to target a different
   * type (e.g. `'Search'` for the search-tier vector pool that backs
   * `Provider.SearchEntity`).
   *
   * Every Active document of the type is returned, so an entity with two of them gets both
   * vectorized; the default `hash` vector ID includes the document ID, so their vectors do not
   * collide. Keeping only one per entity would leave the other's vectors stale with nothing in the
   * log to say so (#7923). A document whose vectors another subsystem writes belongs in that
   * subsystem's own Entity Document Type, not in one this is called for.
   *
   * **Cache source.** Reads from `KnowledgeHubMetadataEngine`'s cached
   * EntityDocuments array (already loaded by `Config()` above) — no fresh
   * RunView. The denormalized `Type` and `Entity` columns are available on
   * the cached rows, so the type and entity filters are pure client-side
   * predicates.
   *
   * **Empty result is not an error.** When no Active documents match (none configured
   * yet, or all inactive), this returns an empty array — it does NOT throw. An unknown/
   * misspelled `entityDocumentType` is surfaced as a `LogStatus` warning, still returning
   * `[]`. Callers treat the empty case as "nothing to do" (e.g. `VectorizeEntityAction`
   * reports `NO_DOCUMENTS` success), so the unattended daily Entity Vector Sync job isn't
   * flagged as failed on a fresh DB with no Search documents.
   *
   * @param entityNames If provided, only Entity Documents for the specified entities will be returned.
   * @param entityDocumentType Name of the EntityDocumentType to filter by. Defaults to 'Record Duplicate'. Pass 'Search' for the search-tier pool.
   * @returns Every Active Entity Document of the given type; `[]` when none match.
   */
  public async GetActiveEntityDocuments(entityNames?: string[], entityDocumentType: string = 'Record Duplicate'): Promise<MJEntityDocumentEntity[]> {
    // Ensure the engine is loaded (idempotent — Config() above already ran it,
    // but defensive in case a caller invokes this method directly without
    // calling Config first).
    await KnowledgeHubMetadataEngine.Instance.Config(false, super.CurrentUser);

    const typeNameLower = entityDocumentType.trim().toLowerCase();
    const candidates = KnowledgeHubMetadataEngine.Instance.EntityDocuments.filter(d =>
      d.Status === 'Active' &&
      d.Type?.trim().toLowerCase() === typeNameLower
    );

    const entityNamesLower = entityNames && entityNames.length > 0
      ? new Set(entityNames.map(n => n.trim().toLowerCase()))
      : null;
    const filtered = entityNamesLower
      ? candidates.filter(d => entityNamesLower.has(d.Entity?.trim().toLowerCase() ?? ''))
      : candidates;

    if (filtered.length === 0) {
      // No active EntityDocuments matched. This is a benign "nothing configured
      // (yet)" state, NOT an error: we return an empty array and let the caller
      // decide what to do (the Vectorize Entity action treats it as a no-op
      // success). This previously threw when the type name resolved to zero rows
      // of any status, but that hard-failed unattended jobs — e.g. the daily
      // "Entity Vector Sync" on a fresh DB with no Search-type docs configured —
      // reporting the run as failed for an expected empty state. A warning is
      // enough to flag a likely-misspelled type name without crashing the caller.
      const typeExists = KnowledgeHubMetadataEngine.Instance.EntityDocuments.some(
        d => d.Type?.trim().toLowerCase() === typeNameLower
      );
      if (!typeExists) {
        LogStatus(`GetActiveEntityDocuments: no EntityDocuments reference type "${entityDocumentType}" (the type name may be misspelled, or no documents of this type exist yet). Returning empty set.`);
      }
    }
    return filtered;
  }

  /**
   * Resolves the VectorIndex for the given EntityDocument by looking up its VectorIndexID
   * using the AIEngine vector index cache. If VectorIndexID is not set on the
   * EntityDocument, throws a descriptive error instructing the user to configure it.
   */
  private getVectorIndexForEntityDocument(entityDocument: MJEntityDocumentEntity): MJVectorIndexEntity {
    if (!entityDocument.VectorIndexID) {
      throw new Error(
        `Entity Document "${entityDocument.Name}" (ID: ${entityDocument.ID}) does not have a VectorIndexID configured. ` +
        `Please edit the Entity Document and select a Vector Index before running vectorization. ` +
        `You can create a Vector Index in the Knowledge Hub > Vector Indexes section.`
      );
    }

    const vectorIndex = AIEngine.Instance.GetVectorIndexByID(entityDocument.VectorIndexID);
    if (!vectorIndex) {
      throw new Error(
        `Vector Index with ID "${entityDocument.VectorIndexID}" not found for Entity Document "${entityDocument.Name}". ` +
        `The configured VectorIndexID may refer to a deleted index. Please update the Entity Document's Vector Index setting.`
      );
    }

    return vectorIndex;
  }

  protected async CreateTemplateForEntityDocument(entityDocument: MJEntityDocumentEntity): Promise<MJTemplateEntity> {
    const templateEntity: MJTemplateEntityExtended = await super.Metadata.GetEntityObject<MJTemplateEntityExtended>('MJ: Templates');
    templateEntity.NewRecord();
    templateEntity.Name = `Template for EntityDocument ${entityDocument.EntityID}`;
    templateEntity.Description = `The template used by EntityDocument ${entityDocument.ID}`
    templateEntity.UserID = super.CurrentUser.ID;
    templateEntity.IsActive = true;
    templateEntity.CategoryID = null;

    const templateEntitySaveResult = await super.SaveEntity(templateEntity);
    if(!templateEntitySaveResult){
      LogError('Error saving Template Entity', undefined, templateEntity.LatestResult);
      throw new Error(templateEntity.LatestResult.CompleteMessage);
    }
    LogStatus(`Successfully created new Template Entity ${templateEntity.ID}`);

    //next, create the template contents record
    await TemplateEngineServer.Instance.Config(false, super.CurrentUser);
    const textContentType: MJTemplateContentTypeEntity = TemplateEngineServer.Instance.TemplateContentTypes.find((type: MJTemplateContentTypeEntity) => type.Name === 'Text');
    if(!textContentType){
      throw new Error('Text template content type not found');
    }

    const entityFields: EntityField[] = await this.GetEntityFieldsForSimilaritySearch(entityDocument.EntityID);

    const templateContentsEntity: MJTemplateContentEntity = await super.Metadata.GetEntityObject<MJTemplateContentEntity>('MJ: Template Contents');
    templateContentsEntity.NewRecord();
    templateContentsEntity.TemplateID = templateEntity.ID;
    templateContentsEntity.TypeID = textContentType.ID;
    templateContentsEntity.Priority = 1;
    templateContentsEntity.IsActive = true;
    templateContentsEntity.TemplateText = this.BuildTemplateContent(entityFields);

    const templateContentsEntitySaveResult = await super.SaveEntity(templateContentsEntity);
    if(!templateContentsEntitySaveResult){
      LogError('Error saving Template Entity', undefined, templateContentsEntity.LatestResult);
      throw new Error(templateContentsEntity.LatestResult.CompleteMessage);
    }
    LogStatus(`Successfully created new Template Content Entity ${templateContentsEntity.ID}`);

    //next, create the template params record
    const templateParamsEntity: MJTemplateParamEntity = await super.Metadata.GetEntityObject<MJTemplateParamEntity>('MJ: Template Params');
    templateParamsEntity.NewRecord();
    templateParamsEntity.TemplateID = templateEntity.ID;
    templateParamsEntity.Name = 'Entity';
    templateParamsEntity.Description = 'The entity object to be used in the template';
    templateParamsEntity.Type = 'Record';
    templateParamsEntity.DefaultValue = null;
    templateParamsEntity.IsRequired = true;
    templateParamsEntity.LinkedParameterName = null;
    templateParamsEntity.LinkedParameterField = null;
    templateParamsEntity.ExtraFilter = null;
    templateParamsEntity.EntityID = entityDocument.EntityID;
    templateParamsEntity.RecordID = null;

    const templateParamsEntitySaveResult = await super.SaveEntity(templateParamsEntity);
    if(!templateParamsEntitySaveResult){
      LogError('Error saving Template Entity', undefined, templateParamsEntity.LatestResult);
      throw new Error(templateParamsEntity.LatestResult.CompleteMessage);
    }
    LogStatus(`Successfully created new Template Param Entity ${templateParamsEntity.ID}`);
    
    templateEntity.Content.push(templateContentsEntity);
    templateEntity.Params.push(templateParamsEntity);
    TemplateEngineServer.Instance.AddTemplate(templateEntity);

    return templateEntity;
  }

  protected BuildTemplateContent(entityFields: EntityField[]): string {
    return entityFields.map((field: EntityField) => {
      return `{{${field.Name}}}`;
    }).join(' ');
  }

  protected async GetEntityFieldsForSimilaritySearch(entityID: string): Promise<EntityField[]> {
    //We only want fields that can potentially be the same across records
    //which means things such as IDs, timestamps, etc. are not useful
    //as they're likely to be unique or not that helpful in determining similarity
    const runViewResult: RunViewResult<EntityField> = await super.RunView.RunView<EntityField>({
      EntityName: 'MJ: Entity Fields',
      ExtraFilter: `EntityID = '${entityID}' AND IsPrimaryKey = 0 AND IsUnique = 0 AND AutoIncrement = 0 and Type NOT IN ('datetimeoffset', 'datetime')`,
      ResultType: 'entity_object',
    }, super.CurrentUser);

    if (!runViewResult.Success) {
      throw new Error(runViewResult.ErrorMessage);
    }

    return runViewResult.Results;
  }

  /**
   * The data one record's template renders. Built by {@link EntityDocumentTemplateDataBuilder}, which
   * duplicate detection renders with too, so the text it queries with matches the text stored here.
   */
  protected async GetTemplateData(entity: EntityInfo, record: Record<string, unknown>, template: MJTemplateEntityExtended, relatedData: TemplateParamData[], contextUser?: UserInfo): Promise<Record<string, unknown>> {
    return this.templateDataBuilder(contextUser).BuildTemplateData(entity, record, template, relatedData);
  }

  /**
   * The record-id string persisted to `MJ: Entity Record Documents.RecordID` and carried through
   * the pipeline as `__mj_recordID`: the entity's actual primary key column(s) read off the row,
   * in compact URL-segment form — the bare value for a single-column key (whatever that column
   * is called), `F1|v1||F2|v2` for a composite key. `CompositeKey.FromURLSegment` reads either
   * form back, so a customer entity keyed by `individual_id` or `(OrderID, LineNo)` round-trips
   * instead of being reduced to whichever column happens to be listed first.
   */
  protected BuildRecordID(entity: EntityInfo, record: Record<string, unknown>): string {
    return CompositeKey.FromEntityRecord(entity, record).ToCompactURLSegment();
  }

  /** The related-entity rows a page of records' templates render; see {@link EntityDocumentTemplateDataBuilder.LoadRelatedData}. */
  protected async GetRelatedTemplateDataForBatch(entity: EntityInfo, records: unknown[], template: MJTemplateEntityExtended, contextUser?: UserInfo): Promise<TemplateParamData[]> {
    return this.templateDataBuilder(contextUser).LoadRelatedData(entity, records as Record<string, unknown>[], template);
  }

  private templateDataBuilder(contextUser?: UserInfo): EntityDocumentTemplateDataBuilder {
    return new EntityDocumentTemplateDataBuilder(super.RunView, contextUser ?? super.CurrentUser, super.Provider);
  }

  /**
   * Creates or updates the Entity Record Document for a single source record.
   * Thin back-compat wrapper over {@link UpsertEntityRecordDocumentBatch}; the pipeline
   * uses the batch path directly to avoid an N+1 read per record.
   */
  protected async UpsertEntityRecordDocumentRecords(embeddingData: EmbeddingData, contextUser: UserInfo): Promise<void> {
    await this.UpsertEntityRecordDocumentBatch([embeddingData], contextUser);
  }

  /**
   * Creates or updates Entity Record Documents for a batch of source records.
   *
   * **Reads are batched + parallel, saves are per-record.** Previously each record did its own
   * `RunView` to find its existing ERD — an N+1 read storm (~1 query per source record)
   * that dominated the upsert phase and tripped the sequential/duplicate-RunView telemetry.
   * Here we group by (EntityID, EntityDocumentID) and issue the existence checks for ALL groups
   * in a SINGLE `RunViews` batch (one round trip, run in parallel) with a `RecordID IN (…)` filter
   * per group, map the results by RecordID, then find-or-create + `Save()` each record (the
   * per-record `Save()` is inherent to the BaseEntity contract). Grouping is usually a single read
   * within one entity's pipeline; a mixed batch produces several views, now executed together.
   */
  protected async UpsertEntityRecordDocumentBatch(batch: EmbeddingData[], contextUser: UserInfo, vectorTarget?: RecordDocumentVectorTarget): Promise<void> {
    if (batch.length === 0) {
      return;
    }
    const md: IMetadataProvider = super.Metadata;
    const rv: RunView = super.RunView;

    // Group by (EntityID, EntityDocumentID). Constant within one entity's pipeline run,
    // but grouped so a mixed batch still issues exactly one read per distinct combination.
    const groups = new Map<string, EmbeddingData[]>();
    for (const item of batch) {
      const ed = item.EntityDocument ?? {};
      const key = `${String(ed.EntityID)}|${String(ed.ID)}`;
      const existing = groups.get(key);
      if (existing) {
        existing.push(item);
      } else {
        groups.set(key, [item]);
      }
    }

    const groupList = [...groups.entries()].map(([key, items]) => {
      const sep = key.indexOf('|');
      return {
        entityID: key.substring(0, sep),
        entityDocumentID: key.substring(sep + 1),
        items,
      };
    });

    // One batched, parallel existence read covering every group — replaces the prior
    // sequential one-RunView-per-group loop.
    const existenceReads = await rv.RunViews(
      groupList.map(g => {
        const inClause = g.items.map(i => `'${String(i.__mj_recordID).replace(/'/g, "''")}'`).join(',');
        return {
          EntityName: 'MJ: Entity Record Documents',
          ExtraFilter: `EntityID = '${g.entityID}' AND EntityDocumentID = '${g.entityDocumentID}' AND RecordID IN (${inClause})`,
          ResultType: 'entity_object' as const,
          // A find-or-create read: it must see the database, and each batch's filter is unique, so
          // a cached copy would only be written and then dropped by the saves below.
          BypassCache: true,
        };
      }),
      contextUser
    );

    for (let gi = 0; gi < groupList.length; gi++) {
      const { items } = groupList[gi];
      const result = existenceReads[gi] as RunViewResult<MJEntityRecordDocumentEntity>;
      let existingByRecordID = new Map<string, MJEntityRecordDocumentEntity>();
      if (result?.Success) {
        // Several rows for one record (#417): keep the newest, remove the rest with their vectors
        // unless the kept row uses the same vector.
        const { Keep, Duplicates } = SplitDuplicateRecordDocuments(result.Results);
        existingByRecordID = Keep;
        if (Duplicates.length > 0) {
          const denial = RecordDocumentDeleteDenial(contextUser, md);
          if (denial) {
            LogStatus(`Duplicate Entity Record Documents kept: ${denial}`);
          } else {
            const keepVectorIDs = new Set([...Keep.values()].map(k => k.VectorID).filter((v): v is string => !!v));
            await RemoveRecordDocuments(Duplicates, vectorTarget ?? this._vectorTarget, contextUser, md, keepVectorIDs);
          }
        }
      } else {
        LogError('Error getting existing Entity Record Documents', undefined, result?.ErrorMessage);
      }

      const saveConcurrency = 10;
      for (let i = 0; i < items.length; i += saveConcurrency) {
        const chunk = items.slice(i, i + saveConcurrency);
        await Promise.all(
          chunk.map((item) =>
            this.saveEntityRecordDocument(item, existingByRecordID.get(String(item.__mj_recordID)), md, contextUser)
          )
        );
      }
    }
  }

  /**
   * Find-or-create + persist a single Entity Record Document from its embedding data.
   * `existingErd` (when provided) is reused so the caller can resolve existence in a
   * single batched read rather than one query per record.
   */
  private async saveEntityRecordDocument(
    embeddingData: EmbeddingData,
    existingErd: MJEntityRecordDocumentEntity | undefined,
    md: IMetadataProvider,
    contextUser: UserInfo
  ): Promise<void> {
    const vectorIndexID: string = String(embeddingData.VectorIndexID);
    const vectorIndex = AIEngine.Instance.GetVectorIndexByID(vectorIndexID);
    if (!vectorIndex) {
      LogError(`Vector Index with ID ${vectorIndexID} not found in AIEngine cache`);
      return;
    }

    const entityDocument: Record<string, unknown> = embeddingData.EntityDocument;
    const entityID: string = String(entityDocument.EntityID);
    const recordID: string = String(embeddingData.__mj_recordID);
    const entityDocumentID: string = String(entityDocument.ID);

    let erdEntity: MJEntityRecordDocumentEntity | undefined = existingErd;
    if (!erdEntity) {
      erdEntity = await md.GetEntityObject<MJEntityRecordDocumentEntity>('MJ: Entity Record Documents', contextUser);
      erdEntity.NewRecord();
    }

    erdEntity.EntityID = entityID;
    erdEntity.RecordID = recordID;
    erdEntity.DocumentText = embeddingData.TemplateContent ?? null;
    erdEntity.VectorID = embeddingData.VectorID != null ? String(embeddingData.VectorID) : null;
    // Both persisted forms: JSON for readers that predate the binary column, float32 bytes (base64) for
    // readers that prefer a copy over a parse (SimpleVectorServiceProvider, clustering).
    erdEntity.VectorJSON = JSON.stringify(embeddingData.Vector);
    erdEntity.VectorBinary = Float32VectorToBase64(embeddingData.Vector);
    erdEntity.VectorIndexID = vectorIndexID;
    erdEntity.EntityRecordUpdatedAt = new Date();
    erdEntity.EntityDocumentID = entityDocumentID;
    erdEntity.ContextCurrentUser = contextUser;

    const erdEntitySaveResult: boolean = await erdEntity.Save({ SaveReturnMode: 'datestamps_only' });
    if (!erdEntitySaveResult) {
      LogError('Error saving Entity Record Document Entity', undefined, erdEntity.LatestResult);
    }
    // Per-record success is intentionally NOT logged — it fired once per record (hundreds
    // of lines per entity). The per-entity summary (action) / verbose pipeline lines cover it.
  }

  /**
   * This method is resposnible for determining if the template(s) given have aligned parameters, meaning they don't have overlapping parameter names that have
   * different meanings. It is okay for scenarios where there are > 1 template in use for a message to have different parameter names, but if they have the SAME parameter names
   * they must not have different settings.
   */
  protected ValidateTemplateContextParamAlignment(template: MJTemplateEntityExtended): boolean {
    // the params are defined in each template they will be in the Params property of the template
    const seenParams: {[key: string]: MJTemplateParamEntity } = {};
    for (const templateParam of template.Params) {
      const param: MJTemplateParamEntity | undefined = seenParams[templateParam.Name];
      // we have a duplicate parameter name, now we need to check if the definitions are the same
      if(param && param.Type !== templateParam.Type){
        throw new Error(`Parameter ${param.Name} has different types in different templates`);
      }
      else {
        seenParams[templateParam.Name] = templateParam;
      }
    }

    // if we get here, we are good, otherwise we will have thrown an exception
    return true;
  }

  /**
   * Build the SQL filter to select records that are in the given list.
   * For single PK entities, uses a simple IN clause.
   * For composite PK entities, uses an EXISTS clause that concatenates PK columns to match the RecordID format.
   */
  protected BuildListFilter(entity: EntityInfo, listDetailsSchema: string, listId: string): string {
    const primaryKeys = entity.PrimaryKeys;

    if (primaryKeys.length === 1) {
      // Simple case: single primary key
      // Use a simple IN clause matching the first PK field
      const pkField = primaryKeys[0].Name;
      return `${pkField} IN (SELECT RecordID FROM ${listDetailsSchema}.vwListDetails WHERE ListID = '${listId}')`;
    } else {
      // Composite key case: need to match concatenated key format
      // RecordID format is "Field1|Value1||Field2|Value2" (using CompositeKey delimiters)
      // Build SQL expression that concatenates the PK fields in the same format
      // Format: 'Field1|' + CAST(Value1 AS NVARCHAR(MAX)) + '||' + 'Field2|' + CAST(Value2 AS NVARCHAR(MAX))
      const concatParts = primaryKeys.map((pk, index) => {
        const fieldNameLiteral = `'${pk.Name}|'`;
        const fieldValue = `CAST([${pk.Name}] AS NVARCHAR(MAX))`;
        if (index === 0) {
          return `${fieldNameLiteral} + ${fieldValue}`;
        } else {
          return `'||' + ${fieldNameLiteral} + ${fieldValue}`;
        }
      });
      const compositeKeyExpr = concatParts.join(' + ');

      // Use EXISTS with a subquery that matches the concatenated key against RecordID
      return `EXISTS (
        SELECT 1 FROM ${listDetailsSchema}.vwListDetails ld
        WHERE ld.ListID = '${listId}'
        AND ld.RecordID = (${compositeKeyExpr})
      )`;
    }
  }
}

/**
 * Whether a finished run may prune orphaned Entity Record Documents. Only a run that paged every
 * record the document covers can tell an orphan from a record it did not look at: not a list run,
 * not a filtered subset run (such as `VectorizeRecords` passing `extraFilter`), not one that
 * started at an offset, not one whose paging stopped early, and not when the document opts out
 * with `Configuration.pipeline.pruneOrphans: false`.
 */
export function ShouldPruneAfterRun(
  params: Pick<VectorizeEntityParams, 'listID' | 'StartingOffset' | 'extraFilter'>,
  pagingState: Pick<PagingState, 'Completed'>,
  pruneOrphans: boolean | undefined
): boolean {
  return !params.listID && !params.StartingOffset && !params.extraFilter?.trim() && pagingState.Completed && pruneOrphans !== false;
}
