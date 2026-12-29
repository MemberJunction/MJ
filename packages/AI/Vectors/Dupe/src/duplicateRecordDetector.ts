/**
 * @fileoverview Modernized duplicate record detection engine.
 *
 * Orchestrates the full pipeline: vectorize records, query for similar candidates,
 * optionally apply hybrid search (RRF) and reranking, persist match results,
 * and auto-merge high-confidence duplicates.
 *
 * Supports three record-source modes:
 * 1. List-based batch detection (ListID provided)
 * 2. View-based detection (ViewID provided)
 * 3. Entity-wide detection (no ListID/ViewID — scans all records or applies ExtraFilter)
 *
 * Also supports single-record checks via CheckSingleRecord().
 *
 * @module @memberjunction/ai-vector-dupe
 */

import { GetAIAPIKey } from "@memberjunction/ai";
import { AIEmbeddingRunner, EmbeddingCarrierPrompts } from "@memberjunction/ai-prompts";
import {
    PotentialDuplicateRequest,
    PotentialDuplicateResponse,
    CompositeKey,
    UserInfo,
    BaseEntity,
    PotentialDuplicateResult,
    LogError,
    LogStatus,
    RecordMergeRequest,
    EntityInfo,
    EntityFieldInfo,
    PotentialDuplicate,
    DuplicateDetectionOptions,
    DuplicateDetectionProgress,
    HasVectorStore,
    PickPreferredEntityDocument,
} from "@memberjunction/core";
import { BaseResponse, VectorDBBase, VectorDatabaseConfiguration } from "@memberjunction/ai-vectordb";
import { MJGlobal, UUIDsEqual, NormalizeUUID } from "@memberjunction/global";
import {
    MJDuplicateRunDetailEntity,
    MJDuplicateRunDetailMatchEntity,
    MJDuplicateRunEntity,
    MJEntityDocumentEntity,
    MJListEntity,
    KnowledgeHubMetadataEngine,
} from "@memberjunction/core-entities";
import { VectorBase } from "@memberjunction/ai-vectors";
import { CombineExtraFilters, EntityDocumentTemplateDataBuilder, EntityVectorSyncer, GetEntityDocumentRecordFilter, VectorizeEntityParams } from "@memberjunction/ai-vector-sync";
import { AIEngine } from "@memberjunction/aiengine";
import { SelectStoredVector, StoredVectorRow } from "./storedVectors";
import { EntityDocumentTemplateParser } from "@memberjunction/entity-documents";
import { TemplateEngineServer } from "@memberjunction/templates";
import type { MJTemplateEntityExtended, MJTemplateContentEntity } from "@memberjunction/core-entities";
import {
    DuplicateReasoningProvider,
    DECISION_REASONING_PROVIDER_KEY,
    DECISION_THEN_PROMPT_REASONING_PROVIDER_KEY,
} from "./reasoning/DuplicateReasoningProvider";
import {
    DuplicateReasoningInput,
    DuplicateReasoningOutput,
    DuplicateReasoningCandidateVerdict,
    ReasoningCandidate,
    ReasoningFieldDelta,
} from "./reasoning/DuplicateReasoningTypes";
import { MatchedSetDeltaBuilder } from "./reasoning/MatchedSetDeltaBuilder";
import type { DecisionReasoningProvider, DuplicateCandidateProbability } from "./reasoning/DecisionReasoningProvider";
import {
    DUPLICATE_ENTRY_CHECK_MAX_DECISION_FIELDS,
    DUPLICATE_ENTRY_CHECK_MAX_FIELD_TEXT_LENGTH,
    DUPLICATE_ENTRY_CHECK_SERVER_BUDGET_MS,
    DuplicateEntryCandidate,
    DuplicateEntryCheckOptions,
    DuplicateEntryCheckResult,
    DuplicateEntryCheckStatus,
} from "./duplicateEntryCheckTypes";
import { EntryCheckDeadline, EntryCheckStoppedError } from "./entryCheckDeadline";

/** Default number of nearest neighbors to retrieve per record */
const DEFAULT_TOP_K = 5;

/** Default concurrency limit for parallel vector queries */
const DEFAULT_QUERY_CONCURRENCY = 10;

/** Default batch size for loading records and parallel database saves */
const DEFAULT_BATCH_SIZE = 500;

/**
 * Maximum number of records to embed and query in a single vector similarity sub-batch.
 * Keeps memory and API payload sizes bounded within each outer processing batch.
 */
const VECTOR_QUERY_BATCH_SIZE = 100;

/**
 * Upper bound on how many per-record results {@link DuplicateRecordDetector.GetDuplicateRecords}
 * keeps in memory for the returned response.
 *
 * The run itself is batched, but the RESULTS were previously accumulated for its whole duration —
 * O(records), not O(batch). On a 61,671-record entity that alone exhausted an 8 GB heap and the
 * process died before the run could finish, so whole-entity detection could not complete at all.
 *
 * Retaining them was never load-bearing: every result is already persisted per batch as
 * `Duplicate Run Detail` / `Duplicate Run Detail Match` rows, so the array is a second copy of
 * durable data. It is capped rather than removed so small runs keep returning what they always
 * did; past the cap, `ResultsTruncated` says so and the database is the source of truth.
 */
const MAX_RETAINED_RESULTS = 1000;

/** Default batch size for parallel database saves */
const SAVE_BATCH_SIZE = 20;

/**
 * How many times TopK to query for when the entity document has a record filter. Candidates that
 * fail the filter are dropped after the query, so asking for only TopK would let them take slots
 * that a genuine duplicate should have had; the result is trimmed back to TopK afterwards.
 *
 * A heuristic: when most of a record's nearest neighbors fail the filter, fewer than TopK can
 * survive. Those neighbors are vectors sync stored before the filter excluded their records;
 * once stale vectors are removed from the index (#5201), the over-fetch should rarely matter.
 */
const RECORD_FILTER_TOPK_FACTOR = 3;

/** Entity Document Type name of documents built for duplicate detection. */
const RECORD_DUPLICATE_DOCUMENT_TYPE = 'Record Duplicate';

/** Entity Document Type name of documents built for `Provider.SearchEntity`. */
const SEARCH_DOCUMENT_TYPE = 'Search';

/**
 * The entity-document ReasoningModes that turn on the entry-time check. Both carry a typed
 * decision, which is fast enough to answer while a person types.
 */
const ENTRY_CHECK_REASONING_MODES: ReadonlySet<string> = new Set([
    DECISION_REASONING_PROVIDER_KEY,
    DECISION_THEN_PROMPT_REASONING_PROVIDER_KEY,
]);

/**
 * Metadata structure returned by vector DB for each matched record.
 */
interface VectorMatchMetadata {
    RecordID: string;
    Entity: string;
    TemplateID: string;
}

/**
 * A single match from a vector DB query with typed metadata.
 */
interface VectorMatch {
    id: string;
    score: number;
    metadata: VectorMatchMetadata | null;
}

/**
 * Internal result from querying duplicates for a single source record.
 */
interface RecordQueryResult {
    SourceKey: CompositeKey;
    TemplateText: string;
    Duplicates: PotentialDuplicateResult;
    /** Matches the vector DB returned before any filtering; undefined when the query failed. */
    RawMatchCount?: number;
}

/**
 * A matched set's reasoning verdict together with the detector-resolved literal survivor
 * field map. The provider returns the verdict (with per-field {@link DuplicateReasoningFieldChoice}
 * choices addressed by record id); the detector resolves those choices to literal
 * `{FieldName, Value}` entries (ready for {@link RecordMergeRequest.FieldMap}) by reading the
 * chosen record's value out of the matched-set deltas it already loaded for the prompt.
 */
interface SetReasoning {
    Output: DuplicateReasoningOutput;
    /** FieldChoices resolved to literal values; empty when the reasoner proposed none. */
    FieldMap: { FieldName: string; Value: unknown }[];
}

/**
 * What the entry-time check carries into its decision step: the unsaved record, its vector
 * candidates narrowed to those the context user can read, and their display names.
 */
interface EntryCheckCandidates {
    EntityInfo: EntityInfo;
    EntityDocument: MJEntityDocumentEntity;
    /** The unsaved record built from the entered values. */
    Record: BaseEntity;
    /** The vector query result, holding only the readable candidates. */
    Query: RecordQueryResult;
    /** Display name by normalized compact record id, for every readable candidate. */
    DisplayNames: Map<string, string>;
    ContextUser: UserInfo;
    /** The check's budget and cancellation. */
    Deadline: EntryCheckDeadline;
}

/** The entry-time decision's outcome: the flagged candidates, or why there are none. */
type EntryCheckDecision = { Candidates: DuplicateEntryCandidate[] } | { Error: string };

/**
 * Modernized duplicate record detection engine.
 *
 * Supports:
 * - List-based batch detection (getDuplicateRecords)
 * - View/filter/full-entity batch detection (vector-first approach)
 * - Single-record duplicate check (CheckSingleRecord)
 * - Entry-time check of a new record's unsaved values, flag only (CheckRecordValues)
 * - Hybrid search via RRF when vector DB supports it
 * - Optional post-retrieval reranking via MJ's BaseReranker
 * - Configurable topK, thresholds, and progress reporting
 */
export class DuplicateRecordDetector extends VectorBase {
    private vectorDB: VectorDBBase;
    private _embeddingRunner: AIEmbeddingRunner | null = null;
    private embeddingModelID: string | null = null;
    /**
     * Protected getter/setter for the AIEmbeddingRunner instance used by duplicate detection.
     */
    protected get EmbeddingRunner(): AIEmbeddingRunner {
        if (!this._embeddingRunner) {
            this._embeddingRunner = new AIEmbeddingRunner();
        }
        return this._embeddingRunner;
    }
    protected set EmbeddingRunner(value: AIEmbeddingRunner) {
        this._embeddingRunner = value;
    }
    /**
     * The embedding model's API identifier (e.g. 'Xenova/gte-small', 'text-embedding-3-small'),
     * resolved from the entity document's AIModel.
     */
    private embeddingModelAPIName: string | null = null;
    /** The Pinecone/pgvector/Qdrant index name resolved from the entity document's VectorIndex */
    private indexName: string;
    /**
     * The width of the vectors in that index (`MJ: Vector Indexes.Dimensions`), passed as
     * `Dimensions` to every `RunEmbedding` call (the runner forwards it to the provider's
     * `EmbedTexts`). Entity vector sync embeds at this width when it fills the index, so the
     * probe must match it: a 512-wide index probed with 1,536-wide vectors rejects every query,
     * and the run completes with no matches. Undefined when the index sets no width; the model's
     * default then applies on both paths.
     */
    private embeddingDimensions: number | undefined = undefined;
    /** Records in the current batch run whose stored vector was reused (#5203). */
    private storedVectorHits = 0;
    /** Records in the current batch run that were embedded because no usable stored vector existed. */
    private embeddedRecords = 0;
    /**
     * The EntityDocumentID for this run. Passed as the vector query `id` for providers that key
     * by EntityDocumentID (the in-process SimpleVectorServiceProvider — see
     * {@link VectorDBBase.QueryKeyIsEntityDocumentID}) instead of the logical index name.
     */
    private entityDocumentID: string;
    /**
     * Tracks already-seen source↔match pairs across the entire run to suppress inverse duplicates.
     * If A→B is persisted, B→A is skipped. Key format: "smallerID::largerID" for consistent ordering.
     */
    private _seenPairs = new Set<string>();

    /**
     * Run duplicate detection for records identified by ListID, ViewID, ExtraFilter,
     * or all records in the entity (vector-first approach).
     *
     * **Batching strategy:**
     * - Records are loaded as lightweight IDs first, then processed in outer batches of
     *   {@link DEFAULT_BATCH_SIZE} (500) records.
     * - Within each outer batch, embedding and vector similarity queries are further
     *   sub-batched into chunks of {@link VECTOR_QUERY_BATCH_SIZE} (100) records to keep
     *   API payloads and memory bounded.
     * - Vector queries within each sub-batch run with configurable concurrency
     *   (default {@link DEFAULT_QUERY_CONCURRENCY} = 10).
     *
     * **Resume support:**
     * - {@link MJDuplicateRunEntity.ProcessedItemCount} and
     *   {@link MJDuplicateRunEntity.LastProcessedOffset} are persisted after each outer batch.
     * - On restart, processing resumes from {@link MJDuplicateRunEntity.LastProcessedOffset}.
     *
     * **Cancellation:**
     * - {@link MJDuplicateRunEntity.CancellationRequested} is re-loaded from the database
     *   between outer batches. If set to `true`, processing stops and the run can be resumed later.
     *
     * @param params - The detection request specifying entity, document, list/view/filter, and options
     * @param contextUser - The user context for entity operations and security
     * @returns A response containing all potential duplicate results and an overall status
     */
    public async GetDuplicateRecords(params: PotentialDuplicateRequest, contextUser?: UserInfo): Promise<PotentialDuplicateResponse> {
        this.CurrentUser = contextUser;
        this._seenPairs.clear(); // Reset for each new run
        this.storedVectorHits = 0;
        this.embeddedRecords = 0;
        const options = params.Options ?? {};
        const startTime = Date.now();

        const response = new PotentialDuplicateResponse();
        response.PotentialDuplicateResult = [];

        // Step 1: Validate entity document
        const entityDocument = await this.ValidateEntityDocument(params.EntityDocumentID);
        if (!entityDocument) {
            response.ErrorMessage = `No active Entity Document found for ID ${params.EntityDocumentID}`;
            response.Status = 'Error';
            return response;
        }

        // Step 2: Optionally vectorize source records (default: skip — vectors should already exist from sync)
        if (options.Revectorize) {
            this.reportProgress(options, 'Vectorizing', 0, 0, 0, startTime);
            await this.VectorizeSourceRecords(entityDocument, contextUser);
        }

        // Step 3: Initialize providers
        await this.InitializeProviders(entityDocument);

        // Step 4: Create or load DuplicateRun
        const duplicateRun = await this.ResolveOrCreateDuplicateRun(params, entityDocument, options);

        // Step 5: Load record IDs to check (batch-friendly — only IDs)
        this.reportProgress(options, 'Loading', 0, 0, 0, startTime);
        const entityInfo = this.Metadata.EntityByID(entityDocument.EntityID);
        if (!entityInfo) {
            response.ErrorMessage = `Entity not found for ID ${entityDocument.EntityID}`;
            response.Status = 'Error';
            duplicateRun.ProcessingStatus = 'Failed';
            duplicateRun.ProcessingErrorMessage = response.ErrorMessage;
            duplicateRun.EndedAt = new Date();
            await this.SaveEntity(duplicateRun);
            return response;
        }

        const recordIDs = await this.LoadRecordIDsToCheck(params, entityInfo, this.GetRecordFilter(entityDocument));
        if (recordIDs.length === 0) {
            response.ErrorMessage = 'No records found to check for duplicates';
            response.Status = 'Error';
            duplicateRun.ProcessingStatus = 'Failed';
            duplicateRun.ProcessingErrorMessage = response.ErrorMessage;
            duplicateRun.EndedAt = new Date();
            await this.SaveEntity(duplicateRun);
            return response;
        }

        // Step 6: Process in batches with resume support
        const batchSize = DEFAULT_BATCH_SIZE;
        const concurrency = this.GetQueryConcurrency(entityDocument);
        const topK = options.TopK ?? DEFAULT_TOP_K;
        const templateParser = EntityDocumentTemplateParser.CreateInstance();
        let totalMatchesFound = 0;

        // Update run with total count for progress tracking
        duplicateRun.TotalItemCount = recordIDs.length;
        duplicateRun.BatchSize = batchSize;
        await this.SaveEntity(duplicateRun);

        // Resume from last processed offset if available
        const resumeOffset = duplicateRun.LastProcessedOffset ?? 0;
        if (resumeOffset > 0) {
            LogStatus(`Duplicate detection: resuming from offset ${resumeOffset}`);
        }

        // Carried across batches instead of the full result set. The queue holds only candidates
        // that can actually auto-merge; the counter keeps the response's total honest once
        // PotentialDuplicateResult is capped.
        const autoMergeQueue: PotentialDuplicateResult[] = [];
        let totalRecordsWithDuplicates = 0;

        for (let offset = resumeOffset; offset < recordIDs.length; offset += batchSize) {
            // Check for cancellation between batches
            await duplicateRun.Load(duplicateRun.ID);
            if (duplicateRun.CancellationRequested) {
                LogStatus(`Duplicate detection: cancellation requested at offset ${offset}`);
                duplicateRun.ProcessingStatus = 'In Progress'; // Will be resumed later
                duplicateRun.EndedAt = new Date();
                await this.SaveEntity(duplicateRun);
                response.Status = 'Success'; // Partial success — can be resumed
                return response;
            }

            const batchIDs = recordIDs.slice(offset, offset + batchSize);
            const batchResults = await this.processBatch(
                batchIDs, entityInfo, entityDocument, templateParser, duplicateRun.ID,
                topK, concurrency, options, startTime, recordIDs.length, offset, totalMatchesFound, contextUser
            );
            // Retain a bounded sample for the response, and collect the auto-merge queue.
            // Everything in batchResults.Results is already persisted (processBatch writes the
            // Detail and Detail Match rows), so dropping the overflow loses no data — only the
            // in-memory copy that used to grow for the whole run.
            totalRecordsWithDuplicates += batchResults.Results.length;
            for (const result of batchResults.Results) {
                if (response.PotentialDuplicateResult.length < MAX_RETAINED_RESULTS) {
                    response.PotentialDuplicateResult.push(result);
                } else {
                    response.ResultsTruncated = true;
                }
                // Auto-merge still runs AFTER the full pass (below), so detection continues to
                // see the pre-merge dataset exactly as before. Only the eligible candidates are
                // carried, which is a small fraction of results by definition — they must clear
                // the absolute threshold.
                if (this.resultHasAutoMergeCandidate(result, entityDocument, options)) {
                    autoMergeQueue.push(result);
                }
            }
            totalMatchesFound += batchResults.MatchesFound;

            // Update cursor for resume support
            duplicateRun.ProcessedItemCount = offset + batchIDs.length;
            duplicateRun.LastProcessedOffset = offset + batchSize;
            await this.SaveEntity(duplicateRun);
        }

        // Step 7: Complete the duplicate run
        duplicateRun.ProcessingStatus = 'Complete';
        duplicateRun.EndedAt = new Date();
        const runSaveSuccess = await this.SaveEntity(duplicateRun);
        if (!runSaveSuccess) {
            throw new Error(`Failed to update Duplicate Run record ${duplicateRun.ID}`);
        }

        // Step 8: Auto-merge high-confidence matches
        this.reportProgress(options, 'Merging', recordIDs.length, recordIDs.length, totalMatchesFound, startTime);
        response.TotalRecordsWithDuplicates = totalRecordsWithDuplicates;
        await this.ProcessAutoMerges(autoMergeQueue, entityDocument, options);

        response.Status = 'Success';
        LogStatus(`Duplicate detection complete: ${recordIDs.length} records checked, ${totalMatchesFound} matches found ` +
            `(${this.storedVectorHits} stored vector(s) reused, ${this.embeddedRecords} record(s) embedded)`);
        return response;
    }

    /**
     * Check a single record for duplicates without requiring a list.
     * Embeds the record and queries for matches directly.
     */
    public async CheckSingleRecord(
        EntityDocumentID: string,
        RecordID: CompositeKey,
        Options?: DuplicateDetectionOptions,
        ContextUser?: UserInfo
    ): Promise<PotentialDuplicateResult> {
        this.CurrentUser = ContextUser;
        const options = Options ?? {};

        const entityDocument = await this.ValidateEntityDocument(EntityDocumentID);
        if (!entityDocument) {
            throw new Error(`No active Entity Document found for ID ${EntityDocumentID}`);
        }

        await this.InitializeProviders(entityDocument);

        // Load the single record
        const entityInfo = this.Metadata.EntityByID(entityDocument.EntityID);
        if (!entityInfo) {
            throw new Error(`Entity not found for ID ${entityDocument.EntityID}`);
        }

        const records = await this.RunView.RunView<BaseEntity>({
            EntityName: entityInfo.Name,
            ExtraFilter: this.BuildExtraFilter([RecordID]),
            ResultType: 'entity_object',
        }, this.CurrentUser);

        if (!records.Success || records.Results.length === 0) {
            throw new Error(`Record not found: ${RecordID.ToString()}`);
        }

        const record = records.Results[0];
        const single = await this.QueryCandidatesForRecord(record, entityDocument, options, ContextUser);
        if (!single) {
            return new PotentialDuplicateResult();
        }

        // Annotate the (non-persisted) single-record result with LLM reasoning when the entity
        // has it enabled and the set clears the gate — same gate as the batch path. There are no
        // match rows to stamp run ids onto here; the verdict rides on the returned result so a
        // real-time "is this a duplicate?" caller gets recommendation + resolved field map too.
        const reasoning = await this.RunReasoningForSet(single, entityInfo, entityDocument, ContextUser);
        if (reasoning) {
            this.applyReasoningToResult(single.Duplicates, reasoning.Output, reasoning.FieldMap);
        }
        return single.Duplicates;
    }

    /**
     * Check values a person is entering for a new record against the entity's existing records, and
     * flag the plausible duplicates. It only flags: nothing is saved, merged or blocked.
     *
     * 1. **The switch.** The check runs only for an entity with an Active entity document that has
     *    `EnableLLMReasoning` on and whose `ReasoningMode` is `'Decision'` or `'DecisionThenPrompt'`
     *    (see {@link FindEntryCheckDocument}). Without one the result is `NotConfigured` and nothing
     *    else runs.
     * 2. **Candidates.** The values, each text cut to {@link DUPLICATE_ENTRY_CHECK_MAX_FIELD_TEXT_LENGTH},
     *    become an unsaved entity object, rendered by the document's template, embedded, and queried
     *    with the same TopK and threshold as {@link CheckSingleRecord}.
     * 3. **Permission.** The vector index does not know who is asking, so the candidates are narrowed
     *    to those the context user can read, with one RunView as that user.
     * 4. **Decision.** One {@link DecisionReasoningProvider.DecideCandidates} call over the readable
     *    candidates, in either mode: the prompt half of `'DecisionThenPrompt'` is too slow for entry,
     *    and it can recommend a merge. Its state is bounded by
     *    {@link DUPLICATE_ENTRY_CHECK_MAX_DECISION_FIELDS} and the field-text limit. A candidate is
     *    flagged when the provider bands it `Uncertain`, by its own threshold, on the probability
     *    calibrated for the model that answered. A candidate the decision gave no answer for is
     *    flagged. A failed decision flags nothing, and neither does a decision from a model with no
     *    calibration: its probabilities can't be banded, and flagging every candidate would be the
     *    vector threshold alone. Both give a `Failed` result with the reason.
     *
     * **Budget.** The whole check is bounded by `options.TimeoutMS`
     * ({@link DUPLICATE_ENTRY_CHECK_SERVER_BUDGET_MS} by default) and by `options.CancellationToken`.
     * No step starts once either has fired, the check stops waiting for a running step, and the
     * decision call receives both, so the model call is aborted. A stopped check is `Failed`.
     *
     * Never throws: any failure is a `Failed` result with the reason.
     *
     * @param entityName the entity the new record belongs to
     * @param values the entered values by field name; fields the entity does not have are ignored
     * @param contextUser the person entering the record. Required: the candidates are narrowed to the
     *   records this user can read, and without a user the check fails rather than skip that step.
     * @param options overrides for TopK and the potential-match threshold, the budget and cancellation
     * @returns the flagged candidates, most probable first, or why there are none
     */
    public async CheckRecordValues(
        entityName: string,
        values: Record<string, unknown>,
        contextUser: UserInfo,
        options?: DuplicateEntryCheckOptions
    ): Promise<DuplicateEntryCheckResult> {
        const startTime = Date.now();
        if (!contextUser) {
            return this.entryCheckResult('Failed', startTime, [],
                'A context user is required: the check shows only the records that user can read');
        }
        this.CurrentUser = contextUser;
        const deadline = new EntryCheckDeadline(
            options?.TimeoutMS ?? DUPLICATE_ENTRY_CHECK_SERVER_BUDGET_MS, options?.CancellationToken
        );
        try {
            return await this.runEntryCheck(entityName, values, options ?? {}, contextUser, deadline, startTime);
        } catch (e) {
            if (e instanceof EntryCheckStoppedError) {
                // Running out of the budget, or being cancelled, is how an abandoned check ends: not a fault.
                return this.entryCheckResult('Failed', startTime, [], e.message);
            }
            const message = e instanceof Error ? e.message : String(e);
            LogError(`Duplicate entry check for ${entityName} failed: ${message}`);
            return this.entryCheckResult('Failed', startTime, [], message);
        } finally {
            deadline.Dispose();
        }
    }

    /**
     * Evaluates an unsaved record's field values against an active `MJ: Entity Documents`
     * vector index and returns readable `PotentialDuplicate` candidates sorted by descending
     * probability score (spec §11.4 / §19.8).
     *
     * Unlike {@link CheckRecordValues}, this method does not require an LLM reasoning mode to be
     * enabled on the EntityDocument — it performs template rendering, embedding, vector similarity
     * search, and read-permission filtering directly so sync engines (such as MJ Peer Sync's
     * pre-save identity gate) can evaluate threshold bands (`DuplicateThreshold` vs
     * `PotentialMatchThreshold`) deterministically.
     */
    public async FindCandidatesForValues(
        entityName: string,
        values: Record<string, unknown>,
        contextUser: UserInfo,
        options?: {
            EntityDocumentID?: string | null;
            TopK?: number;
            PotentialMatchThreshold?: number;
        },
    ): Promise<PotentialDuplicate[]> {
        if (!contextUser) {
            throw new Error('DuplicateRecordDetector.FindCandidatesForValues: contextUser is required');
        }
        this.CurrentUser = contextUser;

        await KnowledgeHubMetadataEngine.Instance.Config(false, contextUser);
        let entityDocument: MJEntityDocumentEntity | null = null;
        if (options?.EntityDocumentID) {
            entityDocument = await this.ValidateEntityDocument(options.EntityDocumentID);
        } else {
            entityDocument = this.findMatchingDocument(entityName);
        }
        if (!entityDocument) {
            return [];
        }

        const entityInfo = this.Metadata.EntityByID(entityDocument.EntityID);
        if (!entityInfo) {
            return [];
        }

        await this.InitializeProviders(entityDocument);
        const record = await this.BuildUnsavedRecord(entityInfo, values, contextUser);
        const query = await this.QueryCandidatesForRecord(
            record,
            entityDocument,
            {
                TopK: options?.TopK ?? DEFAULT_TOP_K,
            },
            contextUser,
        );
        if (!query || query.Duplicates.Duplicates.length === 0) {
            return [];
        }

        const readableNames = await this.LoadReadableCandidateNames(
            query.Duplicates.Duplicates,
            entityInfo,
            contextUser,
        );
        const minScore = options?.PotentialMatchThreshold ?? entityDocument.PotentialMatchThreshold ?? 0;

        return query.Duplicates.Duplicates
            .filter((d) => readableNames.has(NormalizeUUID(d.ToCompactURLSegment())) && (d.ProbabilityScore ?? 0) >= minScore)
            .sort((a, b) => (b.ProbabilityScore ?? 0) - (a.ProbabilityScore ?? 0));
    }

    /**
     * The document {@link FindCandidatesForValues} matches with when the caller names none: the
     * entity's `Record Duplicate` document, else any other with a vector store. A `Record Duplicate`
     * or `Search` document without one is misconfigured, and is still returned so that the check fails
     * with the reason: finding no candidates would let the caller create a duplicate. A document of
     * another type without one (`Canon`, `Context`) is complete as it is, and is passed over.
     */
    private findMatchingDocument(entityName: string): MJEntityDocumentEntity | null {
        const active = KnowledgeHubMetadataEngine.Instance.GetEntityDocumentsForEntity(entityName)
            .filter(d => d.Status === 'Active');
        const recordDuplicate = active.filter(d => d.Type === RECORD_DUPLICATE_DOCUMENT_TYPE);
        return PickPreferredEntityDocument(recordDuplicate.length > 0
            ? recordDuplicate
            : active.filter(d => d.Type === SEARCH_DOCUMENT_TYPE || HasVectorStore(d)));
    }

    /**
     * Render one record with the entity document's template, embed it, and query the vector index
     * for its candidates. Shared by {@link CheckSingleRecord} (a saved record) and
     * {@link CheckRecordValues} (an unsaved one).
     *
     * @param deadline bounds each step, for the entry-time check; without one the steps are unbounded
     * @returns the record's query result, or null when the query produced none
     */
    protected async QueryCandidatesForRecord(
        record: BaseEntity,
        entityDocument: MJEntityDocumentEntity,
        options: DuplicateDetectionOptions,
        contextUser?: UserInfo,
        deadline?: EntryCheckDeadline
    ): Promise<RecordQueryResult | null> {
        const step = <T>(name: string, work: () => Promise<T>): Promise<T> => deadline ? deadline.Run(name, work) : work();
        const templateParser = EntityDocumentTemplateParser.CreateInstance();
        const templateTexts = await step('rendering the template',
            () => this.GenerateTemplateTexts(templateParser, entityDocument, [record], contextUser));
        const embedResult = await step('embedding the record', () => this.EmbeddingRunner.RunEmbedding({
            Texts: templateTexts,
            PromptName: EmbeddingCarrierPrompts.DuplicateDetection,
            ModelID: this.embeddingModelID ?? undefined,
            Dimensions: this.embeddingDimensions,
            ContextUser: contextUser,
            Description: `Duplicate detection single record (${entityDocument.Name})`
        }));
        if (!embedResult.Success || !embedResult.Vectors || embedResult.Vectors.length === 0) {
            throw new Error(`Embedding failed for duplicate detection: ${embedResult.ErrorMessage ?? 'Unknown error'}`);
        }
        const vectors = embedResult.Vectors;

        const topK = options.TopK ?? DEFAULT_TOP_K;
        const recordFilter = this.GetRecordFilter(entityDocument);
        const queryResults = await step('querying the vector index', () => this.QueryDuplicatesForRecords(
            [record], vectors, templateTexts, entityDocument, this.CandidateQueryTopK(topK, recordFilter), options,
            this.GetQueryConcurrency(entityDocument)
        ));
        if (recordFilter) {
            await step('applying the record filter', () => this.FilterNonExistentMatches(queryResults, record.EntityInfo, recordFilter));
        }
        this.TrimToTopK(queryResults, topK);
        return queryResults[0] ?? null;
    }

    // ─────────────────────────────────────────────
    // Entry-Time Check
    // ─────────────────────────────────────────────

    /**
     * The entity document that turns the entry-time check on for an entity: an Active document with
     * `EnableLLMReasoning` on whose `ReasoningMode` is `'Decision'` or `'DecisionThenPrompt'`. The
     * check makes a decision-model call on every pause in typing, so switching reasoning off on the
     * document turns the check off too, as it turns off reasoning in batch runs
     * ({@link IsReasoningGateOpen}). When several qualify,
     * {@link PickPreferredEntityDocument} decides: one with a vector index, then the oldest, so
     * adding a document never silently changes which one an entity uses.
     *
     * @returns the document, or null when the check is not configured for the entity
     */
    protected async FindEntryCheckDocument(entityName: string): Promise<MJEntityDocumentEntity | null> {
        await KnowledgeHubMetadataEngine.Instance.Config(false, this.CurrentUser);
        const documents = KnowledgeHubMetadataEngine.Instance.GetEntityDocumentsForEntity(entityName)
            .filter(d => d.Status === 'Active' && d.EnableLLMReasoning && ENTRY_CHECK_REASONING_MODES.has(d.ReasoningMode));
        return PickPreferredEntityDocument(documents);
    }

    /**
     * Build an unsaved entity object holding the entered values, so the entity document's template
     * renders it as it renders a saved record. Values for fields the entity does not have are ignored,
     * and text longer than {@link DUPLICATE_ENTRY_CHECK_MAX_FIELD_TEXT_LENGTH} is cut, so the
     * template, the embedding and the decision state never see more of a field than that.
     */
    protected async BuildUnsavedRecord(
        entityInfo: EntityInfo,
        values: Record<string, unknown>,
        contextUser: UserInfo
    ): Promise<BaseEntity> {
        const record = await this.Metadata.GetEntityObject<BaseEntity>(entityInfo.Name, contextUser);
        record.NewRecord();
        record.SetMany(boundEnteredValues(values), true);
        return record;
    }

    /**
     * The display names of the candidates the context user can read, from one RunView over the
     * candidate keys run as that user, so entity permissions and row-level security apply. A
     * candidate missing from the map must not be shown. When the RunView fails the map is empty:
     * a candidate is shown only when the user is known to be able to read it.
     *
     * @param contextUser the person the candidates are narrowed for; the RunView runs as this user
     * @returns display name by normalized compact record id ({@link NormalizeUUID})
     */
    protected async LoadReadableCandidateNames(
        candidates: PotentialDuplicate[],
        entityInfo: EntityInfo,
        contextUser: UserInfo
    ): Promise<Map<string, string>> {
        const names = new Map<string, string>();
        if (candidates.length === 0) {
            return names;
        }
        const nameFields = this.DisplayNameFields(entityInfo);
        const result = await this.RunView.RunView<Record<string, unknown>>({
            EntityName: entityInfo.Name,
            ExtraFilter: candidates.map(c => `(${c.ToWhereClause()})`).join(' OR '),
            Fields: [...new Set([...entityInfo.PrimaryKeys.map(pk => pk.Name), ...nameFields.map(f => f.Name)])],
            ResultType: 'simple',
            MaxRows: candidates.length,
            SkipTotalRowCount: true,
        }, contextUser);
        if (!result.Success) {
            LogError(`Duplicate entry check: could not confirm which ${entityInfo.Name} candidates are readable: ${result.ErrorMessage}`);
            return names;
        }
        for (const row of result.Results) {
            const recordID = CompositeKey.FromEntityRecord(entityInfo, row).ToCompactURLSegment();
            names.set(NormalizeUUID(recordID), this.rowDisplayName(row, nameFields) || recordID);
        }
        return names;
    }

    /**
     * The decision provider the entry-time check asks: whatever the class factory holds for the
     * `'Decision'` mode, which is {@link DecisionReasoningProvider} unless an app registers a
     * subclass. Null when that registration is not a decision provider.
     */
    protected ResolveEntryDecisionProvider(): DecisionReasoningProvider | null {
        const provider = MJGlobal.Instance.ClassFactory.CreateInstance<DuplicateReasoningProvider>(
            DuplicateReasoningProvider, DECISION_REASONING_PROVIDER_KEY
        );
        return isDecisionReasoningProvider(provider) ? provider : null;
    }

    /**
     * The fields whose values make up a record's display name: every `IsNameField` field in
     * Sequence order, or the entity's single `NameField` when none is flagged.
     */
    protected DisplayNameFields(entityInfo: EntityInfo): EntityFieldInfo[] {
        const nameFields = entityInfo.Fields
            .filter(f => f.IsNameField)
            .sort((a, b) => (a.Sequence ?? 9999) - (b.Sequence ?? 9999));

        // Fall back to singular NameField if no IsNameField flags
        if (nameFields.length === 0 && entityInfo.NameField) {
            nameFields.push(entityInfo.NameField);
        }
        return nameFields;
    }

    /**
     * The steps of {@link CheckRecordValues} after it has recorded the start time, each bounded by
     * the deadline. May throw, {@link EntryCheckStoppedError} included.
     */
    private async runEntryCheck(
        entityName: string,
        values: Record<string, unknown>,
        options: DuplicateDetectionOptions,
        contextUser: UserInfo,
        deadline: EntryCheckDeadline,
        startTime: number
    ): Promise<DuplicateEntryCheckResult> {
        const entityDocument = await deadline.Run('finding the entity document', () => this.FindEntryCheckDocument(entityName));
        if (!entityDocument) {
            return this.entryCheckResult('NotConfigured', startTime);
        }
        const entityInfo = this.Metadata.EntityByID(entityDocument.EntityID);
        if (!entityInfo) {
            return this.entryCheckResult('Failed', startTime, [], `Entity not found for ID ${entityDocument.EntityID}`);
        }
        await deadline.Run('loading the embedding and vector providers', () => this.InitializeProviders(entityDocument));
        const record = await deadline.Run('building the unsaved record', () => this.BuildUnsavedRecord(entityInfo, values, contextUser));
        const query = await this.QueryCandidatesForRecord(record, entityDocument, options, contextUser, deadline);
        if (!query) {
            return this.entryCheckResult('Checked', startTime);
        }
        const displayNames = await this.keepReadableCandidates(query, entityInfo, contextUser, deadline);
        if (query.Duplicates.Duplicates.length === 0) {
            return this.entryCheckResult('Checked', startTime);
        }
        const decision = await this.decideEntryCandidates({
            EntityInfo: entityInfo, EntityDocument: entityDocument, Record: record, Query: query,
            DisplayNames: displayNames, ContextUser: contextUser, Deadline: deadline,
        });
        return 'Error' in decision
            ? this.entryCheckResult('Failed', startTime, [], decision.Error)
            : this.entryCheckResult('Checked', startTime, decision.Candidates);
    }

    /** Narrow a query result's candidates, in place, to those the context user can read. */
    private async keepReadableCandidates(
        query: RecordQueryResult,
        entityInfo: EntityInfo,
        contextUser: UserInfo,
        deadline: EntryCheckDeadline
    ): Promise<Map<string, string>> {
        const names = await deadline.Run('checking which candidates the user can read',
            () => this.LoadReadableCandidateNames(query.Duplicates.Duplicates, entityInfo, contextUser));
        query.Duplicates.Duplicates = query.Duplicates.Duplicates.filter(
            d => names.has(NormalizeUUID(d.ToCompactURLSegment()))
        );
        return names;
    }

    /**
     * Ask the decision about the readable candidates, with the unsaved record's own values as the
     * source, and flag the ones the provider bands `Uncertain`. The decision call gets the deadline's
     * signal and remaining time, so the model call is aborted when the check must stop.
     */
    private async decideEntryCandidates(state: EntryCheckCandidates): Promise<EntryCheckDecision> {
        const provider = this.ResolveEntryDecisionProvider();
        if (!provider) {
            return { Error: `No DecisionReasoningProvider is registered for the '${DECISION_REASONING_PROVIDER_KEY}' reasoning mode` };
        }
        const input = await state.Deadline.Run('loading the candidates\' field values', () => this.BuildReasoningInput(
            state.Query, state.EntityInfo, state.EntityDocument, state.ContextUser, state.Record
        ));
        const decision = await state.Deadline.Run('asking the decision model', () => provider.DecideCandidates(
            this.BoundEntryDecisionInput(input), {
                Provider: this._provider,
                ContextUser: state.ContextUser,
                CancellationToken: state.Deadline.Signal,
                TimeoutMS: state.Deadline.RemainingMS,
            }
        ));
        if (!decision.Success) {
            const message = `Decision failed: ${decision.ErrorMessage ?? 'unknown error'}`;
            LogError(`Duplicate entry check for ${state.EntityInfo.Name}: ${message}. Nothing is flagged.`);
            return { Error: message };
        }
        if (decision.UncalibratedModel) {
            // Not logged here: the provider logs a missing calibration once per model, not per check.
            return { Error: `The decision model "${decision.UncalibratedModel}" has no calibration, so nothing is flagged` };
        }
        return { Candidates: this.flagEntryCandidates(provider, decision.Candidates, state) };
    }

    /**
     * The entry-time decision's input, bounded: at most {@link DUPLICATE_ENTRY_CHECK_MAX_DECISION_FIELDS}
     * differing fields, the ones the person entered first, and every value and label cut to
     * {@link DUPLICATE_ENTRY_CHECK_MAX_FIELD_TEXT_LENGTH}. A candidate's stored values are cut too:
     * a long Notes field on an existing record would otherwise reach the model in full.
     */
    protected BoundEntryDecisionInput(input: DuplicateReasoningInput): DuplicateReasoningInput {
        const sourceID = input.SourceRecord.RecordID;
        const entered = (delta: ReasoningFieldDelta): boolean => delta.Values.some(
            v => this.recordIdMatches(v.RecordID, sourceID) && v.Value != null && v.Value.trim().length > 0
        );
        const fields = [...input.FieldDeltas.filter(entered), ...input.FieldDeltas.filter(d => !entered(d))]
            .slice(0, DUPLICATE_ENTRY_CHECK_MAX_DECISION_FIELDS)
            .map(delta => ({
                FieldName: delta.FieldName,
                Values: delta.Values.map(v => ({ RecordID: v.RecordID, Value: v.Value == null ? null : truncateText(v.Value) })),
            }));
        return {
            ...input,
            SourceRecord: { ...input.SourceRecord, Label: truncateText(input.SourceRecord.Label) },
            Candidates: input.Candidates.map(c => ({ ...c, Label: truncateText(c.Label) })),
            FieldDeltas: fields,
        };
    }

    /**
     * The candidates the provider bands `Uncertain` (they cannot be ruled out), most probable first.
     * The decision answers in input order, so each answer lines up with the query's candidate at the
     * same index.
     */
    private flagEntryCandidates(
        provider: DecisionReasoningProvider,
        answers: DuplicateCandidateProbability[],
        state: EntryCheckCandidates
    ): DuplicateEntryCandidate[] {
        const flagged: DuplicateEntryCandidate[] = [];
        answers.forEach((answer, index) => {
            const duplicate = state.Query.Duplicates.Duplicates[index];
            if (!duplicate || provider.BandCandidate(answer).Recommendation !== 'Uncertain') {
                return;
            }
            const recordID = duplicate.ToCompactURLSegment();
            flagged.push({
                RecordID: recordID,
                DisplayName: state.DisplayNames.get(NormalizeUUID(recordID)) ?? recordID,
                VectorScore: duplicate.ProbabilityScore,
                Probability: answer.Probability,
            });
        });
        return flagged.sort(compareMostProbableFirst);
    }

    /** A row's name-field values joined with spaces; empty when it has none the user may read. */
    private rowDisplayName(row: Record<string, unknown>, nameFields: EntityFieldInfo[]): string {
        return nameFields
            .map(f => row[f.Name])
            .filter(v => v != null && String(v).trim() !== '')
            .map(v => String(v))
            .join(' ');
    }

    private entryCheckResult(
        status: DuplicateEntryCheckStatus,
        startTime: number,
        candidates: DuplicateEntryCandidate[] = [],
        errorMessage?: string
    ): DuplicateEntryCheckResult {
        const result: DuplicateEntryCheckResult = { Status: status, Candidates: candidates, ElapsedMs: Date.now() - startTime };
        if (errorMessage) {
            result.ErrorMessage = errorMessage;
        }
        return result;
    }

    // ─────────────────────────────────────────────
    // Batch Processing
    // ─────────────────────────────────────────────

    /**
     * Process a single outer batch of record IDs through the full duplicate detection pipeline.
     *
     * Steps:
     * 1. Load full record data for template rendering
     * 2. Build source metadata for rich UI display
     * 3. Create DuplicateRunDetail records
     * 4. Sub-batch records into chunks of {@link VECTOR_QUERY_BATCH_SIZE} (default 100)
     *    for embedding + vector similarity querying, keeping memory and API payloads bounded
     * 5. Persist match results and update run details
     *
     * @param batchIDs - Primary key values for records in this batch
     * @param entityInfo - Entity metadata
     * @param entityDocument - The entity document driving vectorization
     * @param templateParser - Reusable template parser instance
     * @param duplicateRunID - ID of the parent DuplicateRun record
     * @param topK - Number of nearest neighbors to retrieve per record
     * @param concurrency - Max parallel vector queries within each sub-batch
     * @param options - Detection options (thresholds, callbacks, etc.)
     * @param startTime - Epoch ms for elapsed-time progress reporting
     * @param totalRecords - Total records across all batches (for progress reporting)
     * @param processedSoFar - Records processed before this batch (for progress reporting)
     * @param matchesSoFar - Matches found before this batch (for progress reporting)
     * @param contextUser - The user context for entity operations
     * @returns Combined results and match count for this batch
     */
    private async processBatch(
        batchIDs: string[],
        entityInfo: EntityInfo,
        entityDocument: MJEntityDocumentEntity,
        templateParser: ReturnType<typeof EntityDocumentTemplateParser.CreateInstance>,
        duplicateRunID: string,
        topK: number,
        concurrency: number,
        options: DuplicateDetectionOptions,
        startTime: number,
        totalRecords: number,
        processedSoFar: number,
        matchesSoFar: number,
        contextUser: UserInfo
    ): Promise<{ Results: PotentialDuplicateResult[]; MatchesFound: number }> {
        // 6a: Load full record data for this batch (needed for template rendering). Each id is a
        //     compact key segment (see LoadRecordIDsToCheck), so this rebuilds the entity's real
        //     key — a single column of any name, or a composite key — rather than assuming one column.
        const compositeKeys = batchIDs.map(id => CompositeKey.FromURLSegment(entityInfo, id));
        const records = await this.LoadRecordsByKeys(compositeKeys, entityInfo);
        if (records.length === 0) {
            return { Results: [], MatchesFound: 0 };
        }

        // 6b: Build source record metadata map for rich UI display
        const sourceMetadataMap = this.buildSourceMetadataMap(records, entityInfo);

        // 6c: Create DuplicateRunDetail records for this batch
        const duplicateRunDetails = await this.CreateRunDetailRecords(batchIDs, duplicateRunID, entityInfo, sourceMetadataMap);

        // 6d: Sub-batch embedding + vector queries in chunks of VECTOR_QUERY_BATCH_SIZE
        //     to keep API payload sizes and memory bounded
        const recordFilter = this.GetRecordFilter(entityDocument);
        const queryTopK = this.CandidateQueryTopK(topK, recordFilter);
        const allQueryResults: RecordQueryResult[] = [];
        const subBatches = chunkArray(records, VECTOR_QUERY_BATCH_SIZE);

        // The vectors sync already stored for these records (#5203): reused when current, so only
        // records without a usable one are embedded again.
        const storedVectors = await this.LoadStoredVectors(records, entityDocument);

        let subBatchOffset = 0;
        for (let i = 0; i < subBatches.length; i++) {
            const subRecords = subBatches[i];

            // Template text for every record: the hybrid keyword half of the query uses it.
            this.reportProgress(options, 'Embedding', totalRecords, processedSoFar + subBatchOffset, matchesSoFar, startTime);
            const subTemplateTexts = await this.GenerateTemplateTexts(templateParser, entityDocument, subRecords, contextUser);
            const subVectors = await this.VectorsForRecords(subRecords, subTemplateTexts, storedVectors, entityDocument, contextUser);

            // Query vector DB for each record in the sub-batch with concurrency control
            this.reportProgress(options, 'Querying', totalRecords, processedSoFar + subBatchOffset, matchesSoFar, startTime);
            const subQueryResults = await this.QueryDuplicatesForRecords(
                subRecords, subVectors, subTemplateTexts, entityDocument, queryTopK, options, concurrency
            );
            allQueryResults.push(...subQueryResults);
            subBatchOffset += subRecords.length;
        }
        this.AssertDocumentVectorsFound(allQueryResults);

        // 6d.5: Drop matches that point to records which no longer exist in the source
        //       entity (stale "ghost" vectors left behind when records are deleted or
        //       re-seeded with new IDs), or that fail the entity document's record filter.
        //       See FilterNonExistentMatches() for the why.
        await this.FilterNonExistentMatches(allQueryResults, entityInfo, recordFilter);
        this.TrimToTopK(allQueryResults, topK);

        // 6e: Persist match results and update run details
        this.reportProgress(options, 'Matching', totalRecords, processedSoFar, matchesSoFar, startTime);
        const results = await this.PersistMatchResults(
            allQueryResults, duplicateRunDetails, entityInfo, entityDocument, options, startTime, contextUser,
            totalRecords, processedSoFar, matchesSoFar
        );

        const batchMatches = results.reduce((sum, r) => sum + r.Duplicates.length, 0);
        return { Results: results, MatchesFound: batchMatches };
    }

    /**
     * Reads the stored vectors (`MJ: Entity Record Documents`) for a batch of records in one RunView
     * and returns the usable one per record, keyed by the record's compact key. See
     * {@link SelectStoredVector} for when a stored vector is usable. A failed read logs and returns an
     * empty map, so every record is embedded as before.
     */
    protected async LoadStoredVectors(records: BaseEntity[], entityDocument: MJEntityDocumentEntity): Promise<Map<string, number[]>> {
        const usable = new Map<string, number[]>();
        if (records.length === 0 || !entityDocument.VectorIndexID) return usable;
        const recordIDs = records.map(r => r.PrimaryKey.ToCompactURLSegment());
        const inClause = recordIDs.map(id => `'${id.replace(/'/g, "''")}'`).join(',');
        const result = await this.RunView.RunView<StoredVectorRow>({
            EntityName: 'MJ: Entity Record Documents',
            ExtraFilter: `EntityDocumentID='${entityDocument.ID}' AND RecordID IN (${inClause})`,
            Fields: ['RecordID', 'VectorIndexID', 'VectorBinary', 'VectorJSON', 'EntityRecordUpdatedAt', '__mj_UpdatedAt'],
            ResultType: 'simple',
            IgnoreMaxRows: true,
            BypassCache: true,
        }, this.CurrentUser);
        if (!result.Success) {
            LogError(`Duplicate detection: could not read stored vectors, embedding the batch instead: ${result.ErrorMessage}`);
            return usable;
        }
        const rowsByRecord = new Map<string, StoredVectorRow[]>();
        for (const row of result.Results) {
            const key = String(row.RecordID);
            const list = rowsByRecord.get(key);
            if (list) list.push(row); else rowsByRecord.set(key, [row]);
        }
        records.forEach((record, index) => {
            const rows = rowsByRecord.get(recordIDs[index]);
            if (!rows) return;
            const vector = SelectStoredVector(rows, entityDocument.VectorIndexID, this.embeddingDimensions, this.recordUpdatedAt(record));
            if (vector) usable.set(recordIDs[index], vector);
        });
        return usable;
    }

    /**
     * One query vector per record, in record order: the stored vector when there is a usable one,
     * otherwise a fresh embedding of the record's template text (one RunEmbedding call for all of them).
     */
    protected async VectorsForRecords(
        records: BaseEntity[],
        templateTexts: string[],
        storedVectors: Map<string, number[]>,
        entityDocument: MJEntityDocumentEntity,
        contextUser: UserInfo
    ): Promise<number[][]> {
        const vectors: (number[] | null)[] = records.map(r =>
            storedVectors.size > 0 ? storedVectors.get(r.PrimaryKey.ToCompactURLSegment()) ?? null : null
        );
        const missing = vectors.map((v, i) => (v ? -1 : i)).filter(i => i >= 0);
        this.storedVectorHits += records.length - missing.length;
        if (missing.length > 0) {
            const embedResult = await this.EmbeddingRunner.RunEmbedding({
                Texts: missing.map(i => templateTexts[i]),
                PromptName: EmbeddingCarrierPrompts.DuplicateDetection,
                ModelID: this.embeddingModelID ?? undefined,
                Dimensions: this.embeddingDimensions,
                ContextUser: contextUser,
                Description: `Duplicate detection batch (${entityDocument.Name})`
            });
            if (!embedResult.Success || !embedResult.Vectors || embedResult.Vectors.length !== missing.length) {
                throw new Error(`Embedding failed for duplicate detection batch: ${embedResult.ErrorMessage ?? 'Unknown error'}`);
            }
            missing.forEach((recordIndex, k) => { vectors[recordIndex] = embedResult.Vectors[k]; });
            this.embeddedRecords += missing.length;
        }
        return vectors as number[][];
    }

    /** The record's `__mj_UpdatedAt`, or null when the entity has none. */
    private recordUpdatedAt(record: BaseEntity): Date | null {
        const value = record.Fields?.find(f => f.Name === '__mj_UpdatedAt')?.Value;
        return value instanceof Date ? value : value != null ? new Date(String(value)) : null;
    }

    // ─────────────────────────────────────────────
    // Record ID Loading (multiple strategies)
    // ─────────────────────────────────────────────

    /**
     * Load the IDs of records to check, using the appropriate strategy based on the request.
     * Returns an array of primary key value strings.
     */
    /**
     * Resolve the ids to check. Every id is a compact CompositeKey URL segment — the bare value for
     * a single-column key (whatever the column is called), `F1|v1||F2|v2` for a composite key —
     * which is the form `MJ: List Details.RecordID` already holds; `CompositeKey.FromURLSegment`
     * rebuilds the real key from it for any entity.
     *
     * Every loader reads with `IgnoreMaxRows`. Without it RunView falls back to the entity's
     * `UserViewMaxRows` (1,000 by default) and returns only the first page of ids. The run then sets
     * `TotalItemCount` from that page, so it checks a fraction of the records and still reports
     * itself complete: "1000 of 1000" on a 61,671-record entity.
     */
    protected async LoadRecordIDsToCheck(params: PotentialDuplicateRequest, entityInfo: EntityInfo, recordFilter?: string | null): Promise<string[]> {
        if (params.ListID) {
            return this.KeepRecordIDsPassingFilter(await this.LoadRecordIDsFromList(params.ListID), entityInfo, recordFilter);
        }
        if (params.ViewID) {
            return this.KeepRecordIDsPassingFilter(await this.LoadRecordIDsFromView(params.ViewID, entityInfo), entityInfo, recordFilter);
        }
        // ExtraFilter or all records, narrowed by the record filter
        return this.LoadRecordIDsFromEntity(entityInfo, CombineExtraFilters(params.ExtraFilter, recordFilter));
    }

    /**
     * Narrow a list's or view's record ids to those that pass the entity document's record filter,
     * so a record the filter excludes is never checked whatever the run's source.
     *
     * @returns the ids unchanged when there is no filter, otherwise those that pass it, in order
     */
    protected async KeepRecordIDsPassingFilter(ids: string[], entityInfo: EntityInfo, recordFilter?: string | null): Promise<string[]> {
        if (!recordFilter || ids.length === 0) {
            return ids;
        }
        const passing = await this.LoadExistingRecordIDs(entityInfo, entityInfo.FirstPrimaryKey.Name, ids, recordFilter); // first-pk-ok: LoadExistingRecordIDs reads pkField only when PrimaryKeys.length === 1; composite keys are rebuilt from the segment
        const kept = ids.filter(id => passing.has(NormalizeUUID(id)));
        if (kept.length < ids.length) {
            LogStatus(`Duplicate detection: ${ids.length - kept.length} of ${ids.length} record(s) excluded by the entity document's record filter`);
        }
        return kept;
    }

    /**
     * Load record IDs from a list's detail records.
     */
    protected async LoadRecordIDsFromList(listID: string): Promise<string[]> {
        const sanitizedListID = listID.replace(/'/g, "''");
        const viewResults = await this.RunView.RunView<{ RecordID: string }>({
            EntityName: 'MJ: List Details',
            ExtraFilter: `ListID = '${sanitizedListID}'`,
            Fields: ['RecordID'],
            ResultType: 'simple',
            IgnoreMaxRows: true, // every member, not the first UserViewMaxRows (see LoadRecordIDsToCheck)
        }, this.CurrentUser);

        if (!viewResults.Success) {
            throw new Error(`Failed to load list details: ${viewResults.ErrorMessage}`);
        }
        return viewResults.Results.map(r => r.RecordID);
    }

    /**
     * Load record IDs by running a saved view.
     */
    protected async LoadRecordIDsFromView(viewID: string, entityInfo: EntityInfo): Promise<string[]> {
        const sanitizedViewID = viewID.replace(/'/g, "''");

        // Load the view definition to get its filter
        const viewEntity = await this.RunViewForSingleValue<BaseEntity>(
            'MJ: User Views', `ID = '${sanitizedViewID}'`
        );
        if (!viewEntity) {
            throw new Error(`View not found: ${viewID}`);
        }

        // Run the entity with the view's filter to get the key column(s) of every row
        const viewResults = await this.RunView.RunView<Record<string, unknown>>({
            ViewID: viewID,
            Fields: entityInfo.PrimaryKeys.map(pk => pk.Name),
            ResultType: 'simple',
            IgnoreMaxRows: true, // every row of the view, not the first UserViewMaxRows (see LoadRecordIDsToCheck)
        }, this.CurrentUser);

        if (!viewResults.Success) {
            throw new Error(`Failed to run view ${viewID}: ${viewResults.ErrorMessage}`);
        }
        return viewResults.Results.map(r => CompositeKey.FromEntityRecord(entityInfo, r).ToCompactURLSegment());
    }

    /**
     * Load record IDs directly from the entity, optionally filtered.
     * Selects only the primary key column(s) with ResultType: 'simple' for efficiency.
     */
    protected async LoadRecordIDsFromEntity(entityInfo: EntityInfo, extraFilter?: string): Promise<string[]> {
        const viewResults = await this.RunView.RunView<Record<string, unknown>>({
            EntityName: entityInfo.Name,
            ExtraFilter: extraFilter,
            Fields: entityInfo.PrimaryKeys.map(pk => pk.Name),
            ResultType: 'simple',
            IgnoreMaxRows: true, // every matching row, not the first UserViewMaxRows (see LoadRecordIDsToCheck)
        }, this.CurrentUser);

        if (!viewResults.Success) {
            throw new Error(`Failed to load record IDs from ${entityInfo.Name}: ${viewResults.ErrorMessage}`);
        }
        return viewResults.Results.map(r => CompositeKey.FromEntityRecord(entityInfo, r).ToCompactURLSegment());
    }

    // ─────────────────────────────────────────────
    // Validation & Setup
    // ─────────────────────────────────────────────

    /**
     * Validate and return an entity document, or null if not found.
     */
    /**
     * Validates that an entity document exists and is usable. Uses the
     * KnowledgeHubMetadataEngine cache for instant lookups without database queries.
     */
    protected async ValidateEntityDocument(entityDocumentID: string): Promise<MJEntityDocumentEntity | null> {
        // Ensure KH engine is initialized (no-op if already loaded)
        await KnowledgeHubMetadataEngine.Instance.Config(false, this.CurrentUser);
        const doc = KnowledgeHubMetadataEngine.Instance.GetEntityDocumentByID(entityDocumentID);
        return doc ?? null;
    }

    /**
     * Initializes embedding model, vector DB, and index name providers.
     * Called once per detection run rather than per-record. Uses AIEngine
     * and KnowledgeHubMetadataEngine caches to avoid redundant database queries.
     */
    protected async InitializeProviders(entityDocument: MJEntityDocumentEntity): Promise<void> {
        // Skip re-initialization if providers are already set for this entity document
        if (this._embeddingRunner && this.vectorDB && this.indexName) {
            return;
        }

        if (!entityDocument.AIModelID) {
            throw new Error(`Entity Document '${entityDocument.Name}' (${entityDocument.ID}) cannot be used for duplicate detection: AIModelID is required but is null.`);
        }
        if (!entityDocument.VectorDatabaseID) {
            throw new Error(`Entity Document '${entityDocument.Name}' (${entityDocument.ID}) cannot be used for duplicate detection: VectorDatabaseID is required but is null.`);
        }

        const aiModel = this.GetAIModel(entityDocument.AIModelID);
        this.embeddingModelID = entityDocument.AIModelID;
        this.embeddingModelAPIName = aiModel.APIName;
        // Captured for the vector query id when the provider keys by EntityDocumentID (SVS).
        this.entityDocumentID = entityDocument.ID;
        const vectorDB = this.GetVectorDatabase(entityDocument.VectorDatabaseID);

        // Only the vector DB key is resolved here. AIEmbeddingRunner resolves embedding
        // credentials on each call and runs a keyless driver (LocalEmbedding) without one.
        // An empty vector-DB key is legitimate for in-process and colocated providers, so we
        // don't pre-throw; whether the DB genuinely needs one is decided AFTER instantiation
        // via VectorDBBase.RequiresAPIKey. Mirrors EntityVectorSyncer.
        const vectorDBAPIKey = GetAIAPIKey(vectorDB.ClassKey) || '';

        this._embeddingRunner = new AIEmbeddingRunner();
        // Sentinel when keyless so the base ctor's non-empty requirement is satisfied for
        // local providers (which authenticate via the host process, not a key).
        this.vectorDB = MJGlobal.Instance.ClassFactory.CreateInstance<VectorDBBase>(
            VectorDBBase, vectorDB.ClassKey, vectorDBAPIKey || 'colocated'
        );

        if (!this.vectorDB) {
            throw new Error(`Failed to create VectorDB instance for ${vectorDB.ClassKey}`);
        }
        if (!this.vectorDB.SupportsColocatedQuery && this.vectorDB.RequiresAPIKey && !vectorDBAPIKey) {
            throw new Error(`No API Key found for Vector Database ${vectorDB.ClassKey}`);
        }

        // Resolve the vector index name from the entity document's VectorIndexID
        // Uses the AIEngine vector index cache instead of a RunView query
        if (entityDocument.VectorIndexID) {
            const vectorIndex = AIEngine.Instance.GetVectorIndexByID(entityDocument.VectorIndexID);
            if (vectorIndex) {
                this.indexName = AIEngine.Instance.GetProviderIndexName(vectorIndex);
                this.embeddingDimensions = vectorIndex.Dimensions ?? undefined;
            }
        }
        if (!this.indexName) {
            throw new Error(
                `No vector index found for entity document "${entityDocument.Name}" (ID: ${entityDocument.ID}). ` +
                `Ensure VectorIndexID is set on the entity document. You can create and assign a Vector Index ` +
                `in the Knowledge Hub > Vector Indexes section.`
            );
        }

        LogStatus(`Providers initialized: AI Model=${aiModel.DriverClass}, VectorDB=${vectorDB.ClassKey}, Index=${this.indexName}`);
    }

    /**
     * Run vectorization for the entity document's records.
     */
    protected async VectorizeSourceRecords(entityDocument: MJEntityDocumentEntity, contextUser: UserInfo): Promise<void> {
        // Thread this detector's provider (request-scoped on the server) down into the
        // syncer so vectorization rides the same connection instead of the global default
        const vectorizer = new EntityVectorSyncer(this._provider);
        vectorizer.CurrentUser = contextUser;

        const request: VectorizeEntityParams = {
            entityID: entityDocument.EntityID,
            entityDocumentID: entityDocument.ID,
            listBatchCount: 20,
            options: {},
            CurrentUser: contextUser,
        };

        LogStatus(`Vectorizing entity records for document ${entityDocument.Name}`);
        await vectorizer.VectorizeEntity(request, contextUser);
    }

    /**
     * Read the maxConcurrentRequests from the VectorDatabase entity's Configuration column,
     * falling back to DEFAULT_QUERY_CONCURRENCY if not set.
     */
    protected GetQueryConcurrency(entityDocument: MJEntityDocumentEntity): number {
        const vectorDBEntity = this.GetVectorDatabase(entityDocument.VectorDatabaseID);
        if (vectorDBEntity.Configuration) {
            try {
                const config: VectorDatabaseConfiguration = JSON.parse(vectorDBEntity.Configuration);
                if (config.throughput?.maxConcurrentRequests != null) {
                    return config.throughput.maxConcurrentRequests;
                }
            } catch {
                // Invalid JSON in Configuration — fall through to default
            }
        }
        return DEFAULT_QUERY_CONCURRENCY;
    }

    // ─────────────────────────────────────────────
    // DuplicateRun Management
    // ─────────────────────────────────────────────

    /**
     * Resolve an existing DuplicateRun or create a new one.
     * Supports both list-based and list-free operation.
     */
    protected async ResolveOrCreateDuplicateRun(
        params: PotentialDuplicateRequest,
        entityDocument: MJEntityDocumentEntity,
        options: DuplicateDetectionOptions
    ): Promise<MJDuplicateRunEntity> {
        // If a specific run ID was provided, load it
        if (options.DuplicateRunID) {
            return this.LoadDuplicateRun(options.DuplicateRunID);
        }

        // If a ListID is provided, try to find an existing run for that list
        if (params.ListID) {
            const existing = await this.FindDuplicateRunByListID(params.ListID);
            if (existing) {
                return existing;
            }
        }

        // Create a new DuplicateRun
        return this.CreateDuplicateRun(entityDocument, params.ListID);
    }

    /**
     * Create a new DuplicateRun record.
     */
    protected async CreateDuplicateRun(
        entityDocument: MJEntityDocumentEntity,
        listID?: string
    ): Promise<MJDuplicateRunEntity> {
        const dupeRun = await this.Metadata.GetEntityObject<MJDuplicateRunEntity>('MJ: Duplicate Runs', this.CurrentUser);
        dupeRun.NewRecord();
        dupeRun.EntityID = entityDocument.EntityID;
        dupeRun.EntityDocumentID = entityDocument.ID;
        dupeRun.StartedByUserID = this.CurrentUser?.ID;
        dupeRun.StartedAt = new Date();
        dupeRun.ProcessingStatus = 'In Progress';
        dupeRun.ApprovalStatus = 'Pending';
        if (listID) {
            dupeRun.SourceListID = listID;
        }

        const success = await this.SaveEntity(dupeRun);
        if (!success) {
            throw new Error('Failed to create Duplicate Run record');
        }
        return dupeRun;
    }

    protected async LoadDuplicateRun(duplicateRunID: string): Promise<MJDuplicateRunEntity> {
        const dupeRun = await this.Metadata.GetEntityObject<MJDuplicateRunEntity>('MJ: Duplicate Runs', this.CurrentUser);
        dupeRun.ContextCurrentUser = this.CurrentUser;
        const success = await dupeRun.Load(duplicateRunID);
        if (!success) {
            throw new Error(`Failed to load Duplicate Run record ${duplicateRunID}`);
        }
        return dupeRun;
    }

    /**
     * Try to find an existing DuplicateRun for a given ListID. Returns null if none found.
     */
    protected async FindDuplicateRunByListID(listID: string): Promise<MJDuplicateRunEntity | null> {
        return this.RunViewForSingleValue<MJDuplicateRunEntity>(
            'MJ: Duplicate Runs', `SourceListID = '${listID.replace(/'/g, "''")}'`
        );
    }

    // ─────────────────────────────────────────────
    // Entity Loading
    // ─────────────────────────────────────────────

    /**
     * Load full entity objects for a batch of composite keys.
     */
    protected async LoadRecordsByKeys(compositeKeys: CompositeKey[], entityInfo: EntityInfo): Promise<BaseEntity[]> {
        if (compositeKeys.length === 0) {
            return [];
        }

        const rvResult = await this.RunView.RunView<BaseEntity>({
            EntityName: entityInfo.Name,
            ExtraFilter: this.BuildExtraFilter(compositeKeys),
            ResultType: 'entity_object',
        }, this.CurrentUser);

        if (!rvResult.Success) {
            throw new Error(rvResult.ErrorMessage);
        }
        return rvResult.Results;
    }

    /**
     * Load records from an entity that are members of the specified list.
     * Kept for backward compatibility.
     */
    protected async LoadRecordsByListID(listID: string, entityID: string): Promise<BaseEntity[]> {
        const entityInfo: EntityInfo = this.Metadata.EntityByID(entityID);
        if (!entityInfo) {
            throw new Error(`Entity not found for ID ${entityID}`);
        }

        if (entityInfo.PrimaryKeys.length !== 1) {
            // Composite key: vwListDetails.RecordID holds the full `F1|v1||F2|v2` segment, which no
            // single column can be compared against — rebuild each key and load by key instead.
            const recordIDs = await this.LoadRecordIDsFromList(listID);
            return this.LoadRecordsByKeys(recordIDs.map(id => CompositeKey.FromURLSegment(entityInfo, id)), entityInfo);
        }

        const sanitizedListID = listID.replace(/'/g, "''");
        // The entity is arbitrary — its single key column can have any name. List Details store
        // that column's raw value, so compare the entity's real key column against it.
        const rvResult = await this.RunView.RunView<BaseEntity>({
            EntityName: entityInfo.Name,
            ExtraFilter: `${entityInfo.FirstPrimaryKey.Name} IN (SELECT RecordID FROM __mj.vwListDetails WHERE ListID = '${sanitizedListID}')`, // first-pk-ok: guarded by PrimaryKeys.length === 1 above
            ResultType: 'entity_object',
        }, this.CurrentUser);

        if (!rvResult.Success) {
            throw new Error(rvResult.ErrorMessage);
        }
        return rvResult.Results;
    }

    protected async LoadListEntity(listID: string): Promise<MJListEntity> {
        const list = await this.Metadata.GetEntityObject<MJListEntity>('MJ: Lists');
        list.ContextCurrentUser = this.CurrentUser;
        const success = await list.Load(listID);
        if (!success) {
            throw new Error(`Failed to load List record ${listID}`);
        }
        return list;
    }

    // ─────────────────────────────────────────────
    // Template Generation & Embedding
    // ─────────────────────────────────────────────

    /**
     * Generate the template text for each record: the text that is embedded and queried with.
     *
     * It must be the text vector sync embedded for the record, or the query vector describes a
     * different document than the stored one and genuine duplicates fall below the threshold. So
     * the template is rendered exactly as sync renders it: from the row RunView returns for the
     * record ({@link LoadTemplateRows}), with every `Entity` param's related rows (a person's
     * Phones, Emails...), through the same {@link EntityDocumentTemplateDataBuilder} sync uses.
     *
     * @throws when a related param's rows can't be loaded: a query rendered without them can't
     * match the stored text, and would quietly miss the duplicates the run exists to find
     */
    protected async GenerateTemplateTexts(
        templateParser: ReturnType<typeof EntityDocumentTemplateParser.CreateInstance>,
        entityDocument: MJEntityDocumentEntity,
        records: BaseEntity[],
        contextUser: UserInfo
    ): Promise<string[]> {
        await TemplateEngineServer.Instance.Config(false, contextUser);
        const template = this.loadTemplate(entityDocument);
        const templateContent = template.Content[0] as MJTemplateContentEntity;
        TemplateEngineServer.Instance.SetupNunjucks();
        if (records.length === 0) {
            return [];
        }

        const entityInfo = records[0].EntityInfo;
        const rows = await this.LoadTemplateRows(records, entityInfo);
        const dataBuilder = new EntityDocumentTemplateDataBuilder(this.RunView, contextUser ?? this.CurrentUser, this.Provider);
        // Only saved records have related rows: a new record's key, even a client-generated one, has none yet.
        const savedRows = rows.filter((_, index) => records[index].IsSaved);
        const relatedData = await dataBuilder.LoadRelatedData(entityInfo, savedRows, template);
        const missingParams = dataBuilder.MissingRelatedParams(template, relatedData);
        if (missingParams.length > 0) {
            throw new Error(`Duplicate detection could not load the related rows for template param(s) ${missingParams.join(', ')} ` +
                `of entity document '${entityDocument.Name}'; without them the query text would not match the text vector sync stored`);
        }

        const templateTexts: string[] = [];
        for (const [index, record] of records.entries()) {
            const data = dataBuilder.BuildTemplateData(entityInfo, rows[index], template, relatedData);

            // Skip validation and suppress its warnings, as sync does: records commonly have null
            // fields, and the templates handle them with {% if %} conditionals.
            const result = await TemplateEngineServer.Instance.RenderTemplate(
                template, templateContent, data, true, true, { ContextUser: contextUser ?? this.CurrentUser }
            );

            if (result.Success) {
                templateTexts.push(result.Output);
            } else {
                LogError(`Template render failed for record ${record.PrimaryKey.ToString()}: ${result.Message}`);
                templateTexts.push('');
            }
        }
        return templateTexts;
    }

    /**
     * Each record's row as vector sync reads it — RunView with `ResultType: 'simple'` and every
     * column — in the order of `records`, so the template renders the values sync rendered.
     * `BaseEntity.GetAll()` differs: it turns date fields into `Date` objects, for one.
     *
     * An unsaved record (the entry-time check), or one whose row is no longer there, renders from its own values.
     */
    protected async LoadTemplateRows(records: BaseEntity[], entityInfo: EntityInfo): Promise<Record<string, unknown>[]> {
        const saved = records.filter(r => r.IsSaved);
        const rowsByKey = new Map<string, Record<string, unknown>>();
        if (saved.length > 0) {
            const result = await this.RunView.RunView<Record<string, unknown>>({
                EntityName: entityInfo.Name,
                ExtraFilter: this.BuildExtraFilter(saved.map(r => r.PrimaryKey)),
                ResultType: 'simple',
                IgnoreMaxRows: true, // bounded by the key filter; an entity's UserViewMaxRows can be smaller than a sub-batch
            }, this.CurrentUser);
            if (!result.Success) {
                throw new Error(`Failed to load ${entityInfo.Name} rows for template rendering: ${result.ErrorMessage}`);
            }
            for (const row of result.Results) {
                rowsByKey.set(NormalizeUUID(CompositeKey.FromEntityRecord(entityInfo, row).ToCompactURLSegment()), row);
            }
        }
        return records.map(r =>
            (r.IsSaved ? rowsByKey.get(NormalizeUUID(r.PrimaryKey.ToCompactURLSegment())) : undefined) ?? r.GetAll()
        );
    }

    /**
     * Load the template entity from TemplateEngineServer for the given entity document.
     */
    protected loadTemplate(entityDocument: MJEntityDocumentEntity): MJTemplateEntityExtended {
        const template = TemplateEngineServer.Instance.Templates.find(
            (t: MJTemplateEntityExtended) => UUIDsEqual(t.ID, entityDocument.TemplateID)
        ) as MJTemplateEntityExtended;

        if (!template) {
            throw new Error(`Template not found for ID ${entityDocument.TemplateID}`);
        }
        if (template.Content.length === 0) {
            throw new Error(`Template ${template.ID} has no content records`);
        }
        return template;
    }

    // ─────────────────────────────────────────────
    // Vector Query & Hybrid Search
    // ─────────────────────────────────────────────

    /**
     * Query the vector DB for duplicates of each record, with concurrency control.
     *
     * Creates one async task per record, then executes them via {@link RunWithConcurrency}
     * with the specified concurrency limit. Each task embeds and queries a single record
     * against the vector index.
     *
     * Supports hybrid search (vector + keyword) with RRF fusion when the vector DB provider
     * supports it (checked via `SupportsHybridSearch`).
     *
     * Post-query, results are:
     * 1. Parsed from raw vector matches into typed {@link PotentialDuplicate} objects
     * 2. Filtered to remove self-matches (same record as source)
     * 3. Filtered by the potential match threshold (from options or entity document)
     *
     * @param records - The source records to find duplicates for
     * @param vectors - Pre-computed embedding vectors, one per record (same index order)
     * @param templateTexts - Rendered template texts for hybrid keyword search
     * @param entityDocument - The entity document providing thresholds and configuration
     * @param topK - Number of nearest neighbors to retrieve per record
     * @param options - Detection options including threshold overrides
     * @param concurrency - Max parallel vector queries
     * @returns One {@link RecordQueryResult} per input record
     */
    protected async QueryDuplicatesForRecords(
        records: BaseEntity[],
        vectors: number[][],
        templateTexts: string[],
        entityDocument: MJEntityDocumentEntity,
        topK: number,
        options: DuplicateDetectionOptions,
        concurrency: number
    ): Promise<RecordQueryResult[]> {
        const tasks = records.map((record, index) => async (): Promise<RecordQueryResult> => {
            const compositeKey = record.PrimaryKey;
            const vector = vectors[index];
            const templateText = templateTexts[index];

            const queryResponse = await this.executeVectorQuery(vector, templateText, topK, options);

            if (!queryResponse.success) {
                LogError(`Failed to query index for record ${compositeKey.ToString()}`);
                const emptyResult = new PotentialDuplicateResult();
                emptyResult.EntityID = entityDocument.EntityID;
                emptyResult.RecordCompositeKey = compositeKey;
                return { SourceKey: compositeKey, TemplateText: templateText, Duplicates: emptyResult };
            }

            const rawMatchCount = Array.isArray(queryResponse.data?.matches) ? queryResponse.data.matches.length : 0;
            const dupeResult = this.ParseVectorMatches(queryResponse, compositeKey);
            this.ProjectCandidateMetadata(dupeResult.Duplicates, record.EntityInfo);
            dupeResult.Duplicates = this.FilterSelfMatches(dupeResult.Duplicates, compositeKey);
            const potentialThreshold = options.PotentialMatchThreshold ?? entityDocument.PotentialMatchThreshold;
            dupeResult.Duplicates = dupeResult.Duplicates.filter(
                (d) => d.ProbabilityScore >= potentialThreshold
            );
            dupeResult.EntityID = entityDocument.EntityID;
            dupeResult.RecordCompositeKey = compositeKey;

            return { SourceKey: compositeKey, TemplateText: templateText, Duplicates: dupeResult, RawMatchCount: rawMatchCount };
        });

        return RunWithConcurrency(tasks, concurrency);
    }

    /**
     * Execute a vector query — uses hybrid search with RRF when the provider supports it.
     */
    protected async executeVectorQuery(
        vector: number[],
        templateText: string,
        topK: number,
        options: DuplicateDetectionOptions
    ): Promise<BaseResponse> {
        // Providers that store vectors in MJ keyed by EntityDocumentID (the in-process
        // SimpleVectorServiceProvider) need the EntityDocumentID as the query id; external/
        // colocated providers key by the logical index name. See VectorDBBase.QueryKeyIsEntityDocumentID.
        const queryId = this.vectorDB.QueryKeyIsEntityDocumentID ? this.entityDocumentID : this.indexName;
        const filter = this.BuildDocumentScopeFilter();

        if (this.vectorDB.SupportsHybridSearch && templateText) {
            return this.vectorDB.HybridQuery({
                vector,
                topK,
                KeywordQuery: templateText,
                Alpha: options.KeywordSearchWeight != null ? (1.0 - options.KeywordSearchWeight) : 0.7,
                FusionMethod: options.FusionMethod ?? 'rrf',
                includeMetadata: true,
                includeValues: false,
                ...(filter ? { filter } : {}),
            }, this.CurrentUser);
        }

        return this.vectorDB.QueryIndex({
            id: queryId,
            vector,
            topK,
            includeMetadata: true,
            includeValues: false,
            ...(filter ? { filter } : {}),
        }, this.CurrentUser);
    }

    /**
     * The metadata filter that scopes a vector query to this run's entity document, in the
     * provider's native syntax — or undefined when the provider already scopes by document
     * ({@link VectorDBBase.QueryKeyIsEntityDocumentID}). Without it, an index shared by several
     * documents returns the other documents' vectors, which point at other entities' records, as
     * candidates and lets them take TopK slots.
     */
    protected BuildDocumentScopeFilter(): object | undefined {
        if (!this.ScopesQueriesByMetadataFilter) {
            return undefined;
        }
        return this.vectorDB.BuildMetadataFilter({ EntityDocumentIDs: [this.entityDocumentID] });
    }

    /** True when queries reach this document's vectors through a metadata filter, not the query key. */
    protected get ScopesQueriesByMetadataFilter(): boolean {
        return !this.vectorDB.QueryKeyIsEntityDocumentID;
    }

    /**
     * Fails a run when every document-scoped query in a batch came back empty. Every synced record
     * is its own nearest neighbour, so an all-empty batch means the index holds no vectors tagged
     * with this document: in practice, vectors synced before sync stored `EntityDocumentID`, which
     * the scope filter cannot see. A clear error beats a run that silently finds no duplicates.
     */
    protected AssertDocumentVectorsFound(queryResults: RecordQueryResult[]): void {
        if (!this.ScopesQueriesByMetadataFilter) {
            return;
        }
        const answered = queryResults.filter(qr => qr.RawMatchCount !== undefined);
        if (answered.length === 0 || answered.some(qr => (qr.RawMatchCount ?? 0) > 0)) {
            return;
        }
        throw new Error(
            `No vectors in index "${this.indexName}" are tagged with entity document ${this.entityDocumentID}. ` +
            `Vectors synced before the document ID was stored with each vector cannot be matched to it: ` +
            `re-sync this document's vectors, then run detection again.`
        );
    }

    /**
     * Parse raw vector DB matches into a PotentialDuplicateResult.
     */
    public ParseVectorMatches(queryResponse: BaseResponse, sourceKey?: CompositeKey): PotentialDuplicateResult {
        const result = new PotentialDuplicateResult();

        if (!queryResponse.data?.matches) {
            return result;
        }

        for (const match of queryResponse.data.matches as VectorMatch[]) {
            if (!match?.id) continue;
            if (!match.metadata?.RecordID) {
                LogError(`Invalid vector metadata for match: ${match.id}`);
                continue;
            }

            const duplicate = new PotentialDuplicate();
            this.loadCandidateKey(duplicate, match.metadata.RecordID, sourceKey);
            // Upstream self-match filter: every record is its own nearest neighbor (cosine ~1.0),
            // so the source record itself comes back as a top "match". Drop it here, the moment we
            // parse it, with a normalized key-string compare that does NOT depend on
            // CompositeKey.Equals downstream — a record must never be flagged as its own duplicate.
            if (sourceKey && this.isSameRecord(duplicate, sourceKey)) {
                continue;
            }
            duplicate.ProbabilityScore = match.score;
            // Capture the full vector metadata for rich UI display
            duplicate.VectorMetadata = { ...match.metadata } as Record<string, string>;
            result.Duplicates.push(duplicate);
        }

        return result;
    }

    /**
     * Remove from each candidate's `VectorMetadata` the fields of `entityInfo` the current user may not
     * read. The metadata was written by the sync under another identity and is returned to this user for
     * display, so it is projected here the same way their own reads are. Mutates the candidates.
     */
    protected ProjectCandidateMetadata(candidates: PotentialDuplicate[], entityInfo: EntityInfo | undefined): void {
        if (!entityInfo || !this.CurrentUser) return;
        const denied = entityInfo.GetDeniedReadFields(this.CurrentUser);
        if (denied.size === 0) return;
        for (const candidate of candidates) {
            if (!candidate.VectorMetadata) continue;
            candidate.VectorMetadata = Object.fromEntries(
                Object.entries(candidate.VectorMetadata).filter(([key]) => !denied.has(key.toLowerCase()))
            );
        }
    }

    /**
     * True when two composite keys identify the same record. Compares the normalized
     * (trimmed, lower-cased) URL-segment representation, so it is robust to UUID-casing
     * differences across platforms (SQL Server upper- vs PostgreSQL lower-case) and to a
     * bare-PK vs concatenated key shape.
     */
    protected isSameRecord(a: CompositeKey, b: CompositeKey): boolean {
        return a.Values().trim().toLowerCase() === b.Values().trim().toLowerCase();
    }

    /**
     * Populate a candidate's composite key from a vector match's RecordID, tolerant of the two
     * formats different vector providers emit:
     *   - **Concatenated** ("ID|<guid>", or "F1|v1||F2|v2" for composite PKs) — e.g. providers that
     *     stored the full key. Parsed via {@link CompositeKey.LoadFromConcatenatedString}.
     *   - **Bare primary-key value** ("<guid>") — what the in-process SimpleVectorServiceProvider
     *     returns, since it stores `MJ: Entity Record Documents.RecordID` as the raw PK value. For
     *     this form we rebuild the key using the source record's PK field name(s).
     *
     * Getting this wrong leaves `KeyValuePairs` empty (the bare value has no field delimiter, so
     * `LoadFromConcatenatedString` no-ops), which silently breaks self-match filtering, candidate
     * field-delta loading (the reasoner sees an empty candidate), and `MatchRecordID` persistence.
     */
    protected loadCandidateKey(candidate: PotentialDuplicate, recordID: string, sourceKey?: CompositeKey): void {
        if (recordID.includes(CompositeKey.DefaultValueDelimiter)) {
            candidate.LoadFromConcatenatedString(recordID);
            return;
        }
        const pkFieldNames = sourceKey?.KeyValuePairs?.map(kv => kv.FieldName) ?? [];
        if (pkFieldNames.length === 1) {
            // Bare single-column PK value — pair it with the source's PK field name.
            candidate.KeyValuePairs = [{ FieldName: pkFieldNames[0], Value: recordID }];
            return;
        }
        // Composite PK delivered without delimiters, or unknown field names — best effort.
        candidate.LoadFromConcatenatedString(recordID);
    }

    /**
     * Filter out self-matches where the candidate is the same record as the source.
     */
    /**
     * Build a map of recordID → JSON metadata string from loaded BaseEntity records.
     * Extracts the entity's name field and a few key display fields for rich UI rendering.
     */
    protected buildSourceMetadataMap(records: BaseEntity[], entityInfo: EntityInfo): Map<string, string> {
        const metadataMap = new Map<string, string>();
        // Fields the user may not read are left out: the records were loaded for this user, and the
        // map is shown to them. Reading them as absent also keeps Get() from refusing them.
        const readable = (fieldName: string) => entityInfo.IsFieldReadableByUser(fieldName, this.CurrentUser);
        for (const record of records) {
            // Keyed by the same compact segment the batch ids use, so CreateRunDetailRecords can
            // look the metadata up by record id for single-column and composite keys alike.
            const id = record.PrimaryKey.ToCompactURLSegment();
            metadataMap.set(id, JSON.stringify(this.BuildRecordMetadata(fieldName => (readable(fieldName) ? record.Get(fieldName) : undefined), entityInfo)));
        }
        return metadataMap;
    }

    /**
     * The record metadata a run stores for display: the entity name and icon, the combined
     * display name (every `IsNameField` value in Sequence order) as `Name`, each name field on its
     * own, and the entity's `DefaultInView` fields (long values truncated to 200 characters).
     *
     * @param getValue reads one field's value off the record, whatever form the record is in
     */
    protected BuildRecordMetadata(getValue: (fieldName: string) => unknown, entityInfo: EntityInfo): Record<string, string> {
        const nameFields = this.DisplayNameFields(entityInfo);
        const meta: Record<string, string> = {
            Entity: entityInfo.Name,
        };
        if (entityInfo.Icon) {
            meta['EntityIcon'] = entityInfo.Icon;
        }

        const nameParts = nameFields
            .map(f => getValue(f.Name))
            .filter(v => v != null && String(v).trim() !== '')
            .map(v => String(v));
        if (nameParts.length > 0) {
            meta['Name'] = nameParts.join(' ');
        }

        // Each name field on its own, for downstream resolution
        for (const nf of nameFields) {
            const val = getValue(nf.Name);
            if (val != null) meta[nf.Name] = String(val);
        }

        for (const field of this.RecordMetadataDisplayFields(entityInfo)) {
            if (!meta[field.Name]) { // Don't overwrite name fields
                const val = getValue(field.Name);
                if (val != null) {
                    const str = String(val);
                    meta[field.Name] = str.length > 200 ? str.substring(0, 197) + '...' : str;
                }
            }
        }
        return meta;
    }

    /** The `DefaultInView` fields record metadata carries besides the name fields, in Sequence order. */
    protected RecordMetadataDisplayFields(entityInfo: EntityInfo): EntityFieldInfo[] {
        const internalNames = new Set(['ID', '__mj_CreatedAt', '__mj_UpdatedAt']);
        return entityInfo.Fields
            .filter(f => f.DefaultInView && !f.IsPrimaryKey && !internalNames.has(f.Name))
            .sort((a, b) => (a.Sequence ?? 9999) - (b.Sequence ?? 9999));
    }

    protected FilterSelfMatches(duplicates: PotentialDuplicate[], sourceKey: CompositeKey): PotentialDuplicate[] {
        // Use CompositeKey.Equals (case-insensitive for UUID values) rather than a raw
        // ToString() string comparison. The vector metadata RecordID and the loaded
        // record's PrimaryKey can differ in UUID casing across platforms (SQL Server
        // uppercase vs. PostgreSQL lowercase), which would let a true self-match slip
        // past a case-sensitive string compare.
        return duplicates.filter((d) => !d.Equals(sourceKey));
    }

    /**
     * Remove matches whose target record no longer exists in the source entity.
     *
     * Vector indexes (e.g. Pinecone) retain embeddings keyed by each record's composite
     * key via a deterministic vector ID. When records are deleted — or re-seeded with new
     * primary keys — their old vectors linger as "ghosts". A nearest-neighbour query then
     * happily returns those ghosts, often the record's OWN former vector (identical name,
     * ~0.98 score), which to a user looks exactly like a record matching itself. The
     * per-record self-match filter can't catch these because the ghost carries the OLD id.
     *
     * We verify every distinct match key for the batch against the live table in a single
     * batched query and drop any that don't resolve. Keys are compared in compact URL-segment
     * form, so this works for a single-column key of any name and for composite keys.
     *
     * With the entity document's record filter, a match whose record fails the filter is dropped
     * the same way: its vector may predate the filter, or the record may have changed since sync.
     *
     * Mutates `queryResults` in place.
     *
     * @param recordFilter the entity document's record filter ({@link GetRecordFilter}), if any
     */
    protected async FilterNonExistentMatches(queryResults: RecordQueryResult[], entityInfo: EntityInfo, recordFilter?: string | null): Promise<void> {
        // Collect every distinct match key across the batch, in the same compact segment form
        // LoadExistingRecordIDs reads back off the live rows.
        const matchIds = new Set<string>();
        for (const qr of queryResults) {
            for (const dupe of qr.Duplicates.Duplicates) {
                const id = dupe.ToCompactURLSegment();
                if (id) {
                    matchIds.add(id);
                }
            }
        }
        if (matchIds.size === 0) {
            return;
        }

        const matchRows = new Map<string, Record<string, unknown>>();
        const existing = await this.LoadExistingRecordIDs(entityInfo, entityInfo.FirstPrimaryKey.Name, [...matchIds], recordFilter, matchRows); // first-pk-ok: LoadExistingRecordIDs reads pkField only when PrimaryKeys.length === 1; composite keys are rebuilt from the segment

        // Drop ghost (non-existent) matches in place.
        for (const qr of queryResults) {
            const before = qr.Duplicates.Duplicates.length;
            qr.Duplicates.Duplicates = qr.Duplicates.Duplicates.filter(
                (d) => existing.has(NormalizeUUID(d.ToCompactURLSegment()))
            );
            this.FillMissingMatchMetadata(qr.Duplicates.Duplicates, matchRows, entityInfo);
            const removed = before - qr.Duplicates.Duplicates.length;
            if (removed > 0) {
                const reason = recordFilter
                    ? 'records no longer exist or fail the entity document\'s record filter'
                    : 'records no longer exist — likely orphaned vectors';
                LogStatus(`Duplicate detection: dropped ${removed} match(es) for source ${qr.SourceKey.ToString()} (${reason})`);
            }
        }
    }

    /**
     * Gives each match that has no display name the same record metadata a run detail carries.
     * What a vector store returns as match metadata depends on the store: the in-memory store
     * returns only the record id, so without this every such match would show as a bare id. A
     * match whose vector metadata already names the record keeps it; the record's metadata is
     * laid over whatever else it had.
     *
     * @param matchRows the existing matches' rows, keyed by normalized compact record id (see
     * {@link LoadExistingRecordIDs})
     */
    protected FillMissingMatchMetadata(
        duplicates: PotentialDuplicate[],
        matchRows: Map<string, Record<string, unknown>>,
        entityInfo: EntityInfo
    ): void {
        for (const dupe of duplicates) {
            if (dupe.VectorMetadata?.['Name']) {
                continue;
            }
            const row = matchRows.get(NormalizeUUID(dupe.ToCompactURLSegment()));
            if (row) {
                dupe.VectorMetadata = { ...dupe.VectorMetadata, ...this.BuildRecordMetadata(fieldName => row[fieldName], entityInfo) };
            }
        }
    }

    /**
     * Return the set of record keys (compact URL segments, normalized for case-insensitive UUID
     * comparison) that actually exist in the entity, for the given candidate ids — themselves
     * compact segments. A single-column key uses one `IN (...)` per chunk; a composite key needs
     * one `(F1=.. AND F2=..)` term per record. Batched to stay within reasonable query sizes.
     *
     * @param pkField the single key column — read only when the entity has exactly one primary
     * key; a composite key's columns come from `entityInfo.PrimaryKeys`.
     * @param recordFilter the entity document's record filter, if any: only records that also pass
     * it count as existing
     * @param rowsOut when given, the query also reads the fields record metadata carries (see
     * {@link BuildRecordMetadata}), and each existing record's row lands here under the same
     * normalized key the returned set uses
     * @throws when a record filter is set and can't be applied — failing open would let the records
     * it excludes through
     */
    protected async LoadExistingRecordIDs(
        entityInfo: EntityInfo,
        pkField: string,
        ids: string[],
        recordFilter?: string | null,
        rowsOut?: Map<string, Record<string, unknown>>
    ): Promise<Set<string>> {
        const existing = new Set<string>();
        const singleColumn = entityInfo.PrimaryKeys.length === 1;
        const keyFields = entityInfo.PrimaryKeys.map(pk => pk.Name);
        const fields = rowsOut
            ? [...new Set([
                ...keyFields,
                ...this.DisplayNameFields(entityInfo).map(f => f.Name),
                ...this.RecordMetadataDisplayFields(entityInfo).map(f => f.Name),
            ])]
            : keyFields;
        for (const chunk of chunkArray(ids, DEFAULT_BATCH_SIZE)) {
            const keyFilter = singleColumn
                ? `${pkField} IN (${chunk.map((id) => `'${String(id).replace(/'/g, "''")}'`).join(',')})`
                : chunk.map((id) => `(${CompositeKey.FromURLSegment(entityInfo, id).ToWhereClause()})`).join(' OR ');
            const rv = await this.RunView.RunView<Record<string, unknown>>({
                EntityName: entityInfo.Name,
                ExtraFilter: CombineExtraFilters(keyFilter, recordFilter),
                Fields: fields,
                ResultType: 'simple',
                IgnoreMaxRows: true, // bounded by the key filter; an entity's UserViewMaxRows can be smaller than a chunk
            }, this.CurrentUser);

            if (rv.Success) {
                for (const r of rv.Results) {
                    const key = NormalizeUUID(CompositeKey.FromEntityRecord(entityInfo, r).ToCompactURLSegment());
                    existing.add(key);
                    rowsOut?.set(key, r);
                }
            } else if (recordFilter) {
                throw new Error(`Failed to apply the entity document's record filter (${recordFilter}) to ${entityInfo.Name}: ${rv.ErrorMessage}`);
            } else {
                // Fail open: if we can't verify existence, don't silently delete every match.
                LogError(`FilterNonExistentMatches: failed to verify record existence for ${entityInfo.Name}: ${rv.ErrorMessage}`);
                for (const id of chunk) {
                    existing.add(NormalizeUUID(id));
                }
            }
        }
        return existing;
    }

    /**
     * The entity document's record filter (`Configuration.recordFilter.extraFilter`): the records
     * that take part in duplicate detection. A batch run checks only records that pass it, and every
     * run offers only candidates that pass it. {@link CheckSingleRecord} and the entry-time check
     * still check the record they are given, since the caller asked about that record. Vector sync
     * applies the same filter to the records it vectorizes.
     *
     * @returns the predicate, or null when none is set
     */
    protected GetRecordFilter(entityDocument: MJEntityDocumentEntity): string | null {
        return GetEntityDocumentRecordFilter(entityDocument);
    }

    /**
     * How many neighbors to query for so that TopK survive the record filter: TopK times
     * {@link RECORD_FILTER_TOPK_FACTOR} when a filter is set, TopK otherwise.
     */
    protected CandidateQueryTopK(topK: number, recordFilter: string | null): number {
        return recordFilter ? topK * RECORD_FILTER_TOPK_FACTOR : topK;
    }

    /** Keep at most TopK candidates per result, in the order the query ranked them. Mutates in place. */
    protected TrimToTopK(queryResults: RecordQueryResult[], topK: number): void {
        for (const qr of queryResults) {
            if (qr.Duplicates.Duplicates.length > topK) {
                qr.Duplicates.Duplicates = qr.Duplicates.Duplicates.slice(0, topK);
            }
        }
    }

    // ─────────────────────────────────────────────
    // Run Detail & Match Persistence (Batched)
    // ─────────────────────────────────────────────

    /**
     * Create DuplicateRunDetail records for a batch of record IDs.
     */
    protected async CreateRunDetailRecords(
        recordIDs: string[],
        duplicateRunID: string,
        entityInfo: EntityInfo,
        metadataMap?: Map<string, string>
    ): Promise<MJDuplicateRunDetailEntity[]> {
        const results: MJDuplicateRunDetailEntity[] = [];

        for (const batch of chunkArray(recordIDs, SAVE_BATCH_SIZE)) {
            const batchResults = await Promise.all(
                batch.map(async (recordID) => {
                    const runDetail = await this.Metadata.GetEntityObject<MJDuplicateRunDetailEntity>('MJ: Duplicate Run Details', this.CurrentUser);
                    runDetail.NewRecord();
                    runDetail.DuplicateRunID = duplicateRunID;
                    // Store RecordID in the full MJ URL-segment form ("ID|<uuid>", or
                    // "F1|v1||F2|v2" for a composite key) — persistDetailMatches parses it back
                    // with LoadFromConcatenatedString. `recordID` is a compact segment, so the key
                    // is rebuilt from the entity's real column(s) rather than an assumed one.
                    runDetail.RecordID = CompositeKey.FromURLSegment(entityInfo, recordID).ToURLSegment();
                    runDetail.MatchStatus = 'Pending';
                    runDetail.MergeStatus = 'Pending';
                    runDetail.RecordMetadata = metadataMap?.get(recordID) ?? null;
                    const success = await this.SaveEntity(runDetail);
                    if (!success) {
                        LogError("Failed to save MJDuplicateRunDetailEntity", undefined, runDetail.LatestResult);
                        return null;
                    }
                    return runDetail;
                })
            );
            for (const r of batchResults) {
                if (r) results.push(r);
            }
        }

        return results;
    }

    /**
     * Persist match results and update run detail records.
     *
     * When LLM reasoning is enabled on the entity document AND a matched set clears the
     * reasoning gate (top vector score >= ReasoningThreshold), reasoning runs ONCE for the
     * whole set; the verdict is written onto every match row's LLM* columns and carried on
     * the result for the auto-merge step. When reasoning is disabled the loop is unchanged.
     */
    protected async PersistMatchResults(
        queryResults: RecordQueryResult[],
        duplicateRunDetails: MJDuplicateRunDetailEntity[],
        entityInfo: EntityInfo,
        entityDocument: MJEntityDocumentEntity,
        options: DuplicateDetectionOptions,
        startTime: number,
        contextUser?: UserInfo,
        totalRecords?: number,
        processedSoFar: number = 0,
        matchesSoFar: number = 0
    ): Promise<PotentialDuplicateResult[]> {
        const results: PotentialDuplicateResult[] = [];
        let matchesFound = 0;

        for (const qr of queryResults) {
            this.suppressInverseDuplicates(qr);

            results.push(qr.Duplicates);
            matchesFound += qr.Duplicates.Duplicates.length;

            // Reasoning gate: runs once per set, only when enabled + above threshold.
            // Returns undefined (and is byte-for-byte inert) when reasoning is disabled.
            const reasoning = await this.RunReasoningForSet(qr, entityInfo, entityDocument, contextUser);
            if (reasoning) {
                this.applyReasoningToResult(qr.Duplicates, reasoning.Output, reasoning.FieldMap);
            }

            await this.persistDetailMatches(qr, duplicateRunDetails, reasoning?.Output);

            const effectiveTotal = totalRecords ?? queryResults.length;
            const effectiveProcessed = totalRecords != null ? processedSoFar + results.length : results.length;
            const effectiveMatches = matchesSoFar + matchesFound;
            this.reportProgress(options, 'Matching', effectiveTotal, effectiveProcessed, effectiveMatches, startTime, qr.SourceKey.Values());
        }

        return results;
    }

    /**
     * Drop inverse duplicates in place: if A→B was already persisted this run, skip B→A.
     */
    protected suppressInverseDuplicates(qr: RecordQueryResult): void {
        const sourceId = qr.SourceKey.Values();
        qr.Duplicates.Duplicates = qr.Duplicates.Duplicates.filter(dupe => {
            const matchId = dupe.Values();
            const pairKey = sourceId < matchId ? `${sourceId}::${matchId}` : `${matchId}::${sourceId}`;
            if (this._seenPairs.has(pairKey)) {
                return false; // Inverse already recorded
            }
            this._seenPairs.add(pairKey);
            return true;
        });
    }

    /**
     * Locate the matching run-detail row, create the per-candidate match records (carrying
     * the set's LLM verdict when present), mark the detail complete, and stamp the created
     * match-record IDs back onto the result (kept in lockstep with Duplicates for auto-merge).
     */
    protected async persistDetailMatches(
        qr: RecordQueryResult,
        duplicateRunDetails: MJDuplicateRunDetailEntity[],
        reasoning?: DuplicateReasoningOutput
    ): Promise<void> {
        const sourceKey = qr.SourceKey;
        const detail = duplicateRunDetails.find((d) => {
            const detailKey = new CompositeKey();
            detailKey.LoadFromConcatenatedString(d.RecordID);
            return detailKey.Equals(sourceKey);
        });

        if (!detail) {
            LogError(`No Duplicate Run Detail found for ${qr.SourceKey.ToString()}`);
            return;
        }

        const matchRecords = await this.CreateMatchRecordsForDetail(detail.ID, qr.Duplicates, reasoning);
        qr.Duplicates.DuplicateRunDetailMatchRecordIDs = matchRecords.map((m) => m.ID);
        detail.MatchStatus = 'Complete';
        const success = await this.SaveEntity(detail);
        if (!success) {
            LogError(`Failed to update Duplicate Run Detail record ${detail.ID}`);
        }
    }

    /**
     * Create match records for a single run detail, saving in parallel batches.
     *
     * When a per-set {@link DuplicateReasoningOutput} is supplied, each match row gets THIS
     * candidate's own verdict (recommendation / confidence / reasoning), while the set-level
     * proposed survivor / field map / run id ride along on every row.
     */
    protected async CreateMatchRecordsForDetail(
        duplicateRunDetailID: string,
        duplicateResult: PotentialDuplicateResult,
        reasoning?: DuplicateReasoningOutput
    ): Promise<MJDuplicateRunDetailMatchEntity[]> {
        const matchRecords: MJDuplicateRunDetailMatchEntity[] = [];

        for (const batch of chunkArray(duplicateResult.Duplicates, SAVE_BATCH_SIZE)) {
            const batchResults = await Promise.all(
                batch.map(async (dupe) => {
                    const match = await this.Metadata.GetEntityObject<MJDuplicateRunDetailMatchEntity>(
                        'MJ: Duplicate Run Detail Matches', this.CurrentUser
                    );
                    match.NewRecord();
                    match.DuplicateRunDetailID = duplicateRunDetailID;
                    match.MatchRecordID = dupe.ToURLSegment();
                    match.MatchProbability = dupe.ProbabilityScore;
                    match.MatchedAt = new Date();
                    match.Action = '';
                    match.ApprovalStatus = 'Pending';
                    match.MergeStatus = 'Pending';
                    match.RecordMetadata = dupe.VectorMetadata ? JSON.stringify(dupe.VectorMetadata) : null;
                    if (reasoning && reasoning.Success) {
                        this.applyReasoningToMatch(match, reasoning, dupe.Values());
                    }
                    const success = await this.SaveEntity(match);
                    return success ? match : null;
                })
            );
            for (const m of batchResults) {
                if (m) matchRecords.push(m);
            }
        }

        return matchRecords;
    }

    /**
     * Write the LLM verdict + run id onto a single match row's generated columns. The
     * recommendation / confidence / reasoning are taken from THIS candidate's own verdict (judged
     * independently), so a false-positive candidate reads NotDuplicate even when another candidate
     * in the same set is a confident Merge. Falls back to the set-level summary only when the
     * reasoner returned no per-candidate verdict for this record. The proposed survivor + field
     * map stay set-level (they describe the merge of the set's true duplicates). The run id is
     * the set's, unless this candidate's verdict came from a run of its own.
     *
     * @param candidateRecordID this candidate's record id (matches the input candidate RecordID)
     */
    protected applyReasoningToMatch(
        match: MJDuplicateRunDetailMatchEntity,
        reasoning: DuplicateReasoningOutput,
        candidateRecordID: string
    ): void {
        const verdict = this.findCandidateVerdict(reasoning, candidateRecordID);
        match.LLMRecommendation = verdict ? verdict.Recommendation : reasoning.Recommendation;
        match.LLMConfidence = verdict ? verdict.Confidence : reasoning.Confidence;
        match.LLMReasoning = (verdict?.Reasoning || reasoning.Reasoning) || null;
        match.LLMProposedSurvivorRecordID = reasoning.SurvivorRecordID;
        match.LLMProposedFieldMap = reasoning.FieldChoices.length > 0
            ? JSON.stringify(reasoning.FieldChoices)
            : null;
        this.applyRunIDsToMatch(match, reasoning, verdict);
    }

    /**
     * Point the match row at the run that produced its verdict: the verdict's own prompt run when
     * it carries one (a candidate `DecisionThenPrompt`'s decision dropped), else the set's run.
     */
    private applyRunIDsToMatch(
        match: MJDuplicateRunDetailMatchEntity,
        reasoning: DuplicateReasoningOutput,
        verdict: DuplicateReasoningCandidateVerdict | undefined
    ): void {
        if (verdict?.AIPromptRunID) {
            match.AIPromptRunID = verdict.AIPromptRunID;
            match.AIAgentRunID = null;
            return;
        }
        match.AIPromptRunID = reasoning.AIPromptRunID ?? null;
        match.AIAgentRunID = reasoning.AIAgentRunID ?? null;
    }

    /** This candidate's own verdict, matched by record id, or undefined when the reasoner returned none for it. */
    private findCandidateVerdict(
        reasoning: DuplicateReasoningOutput,
        candidateRecordID: string
    ): DuplicateReasoningCandidateVerdict | undefined {
        return reasoning.CandidateVerdicts.find(v => this.recordIdMatches(v.RecordID, candidateRecordID));
    }

    // ─────────────────────────────────────────────
    // LLM Reasoning (gated, per matched set)
    // ─────────────────────────────────────────────

    /**
     * Run LLM reasoning for one source record's matched set, ONCE, only when:
     *   1. the entity document has EnableLLMReasoning = true, AND
     *   2. the set is non-empty, AND
     *   3. the set's top MatchProbability >= the (non-null) ReasoningThreshold.
     *
     * Returns `undefined` in every other case — including when reasoning is disabled — so
     * the surrounding persist/merge path stays byte-for-byte identical to the vector-only
     * behavior. A failed reasoning call returns an output with Success = false (never throws),
     * so one bad set never aborts the run.
     */
    protected async RunReasoningForSet(
        qr: RecordQueryResult,
        entityInfo: EntityInfo,
        entityDocument: MJEntityDocumentEntity,
        contextUser?: UserInfo
    ): Promise<SetReasoning | undefined> {
        if (!this.IsReasoningGateOpen(qr, entityDocument)) {
            return undefined;
        }

        const provider = this.ResolveReasoningProvider(entityDocument);
        if (!provider) {
            return undefined;
        }

        const input = await this.BuildReasoningInput(qr, entityInfo, entityDocument, contextUser);
        const output = await provider.Reason(input, { Provider: this._provider, ContextUser: contextUser });
        if (!output.Success) {
            LogError(`Reasoning failed for set ${qr.SourceKey.ToString()}: ${output.ErrorMessage ?? 'unknown error'}`);
            return { Output: output, FieldMap: [] };
        }
        // Guard the LLM's structured choices against the actual set before persisting/merging:
        //  - a SurvivorRecordID that isn't one of the set's records is hallucinated → null it out.
        //  - per-field choices are resolved to literal values (and empty overrides dropped) below.
        this.validateSurvivor(output, input);
        // Resolve the reasoner's per-field choices to literal survivor values now, while the
        // matched-set deltas (loaded for the prompt) are in hand.
        const fieldMap = this.resolveReasoningFieldMap(output, input.FieldDeltas);
        return { Output: output, FieldMap: fieldMap };
    }

    /**
     * Null out a hallucinated survivor: the reasoner can return a SurvivorRecordID that isn't
     * any record in the set (a made-up GUID, or a candidate that was filtered out). Persisting
     * it would carry a phantom id to the UI and auto-merge. Validate against the set's record
     * ids (source + candidates) and drop it if it doesn't match.
     */
    protected validateSurvivor(output: DuplicateReasoningOutput, input: DuplicateReasoningInput): void {
        if (!output.SurvivorRecordID) {
            return;
        }
        const setRecordIDs = [input.SourceRecord.RecordID, ...input.Candidates.map(c => c.RecordID)];
        const matches = setRecordIDs.some(id => this.recordIdMatches(id, output.SurvivorRecordID!));
        if (!matches) {
            LogError(`Reasoning returned a SurvivorRecordID not in the set ('${output.SurvivorRecordID}') — ignoring.`);
            output.SurvivorRecordID = null;
        }
    }

    /**
     * Resolve the reasoner's per-field survivor choices ({FieldName, SourceRecordID}) into
     * literal `{FieldName, Value}` entries for {@link RecordMergeRequest.FieldMap}, by reading
     * the chosen record's value out of the matched-set deltas. Choices whose field or record
     * can't be located in the deltas are skipped (the survivor's existing value then stands),
     * so a partial/garbled choice can never inject an undefined override into the merge.
     */
    protected resolveReasoningFieldMap(
        output: DuplicateReasoningOutput,
        fieldDeltas: ReasoningFieldDelta[]
    ): { FieldName: string; Value: unknown }[] {
        const resolved: { FieldName: string; Value: unknown }[] = [];
        for (const choice of output.FieldChoices ?? []) {
            const delta = fieldDeltas.find(d => d.FieldName === choice.FieldName);
            const cell = delta?.Values.find(v => this.recordIdMatches(v.RecordID, choice.SourceRecordID));
            // Skip a choice whose resolved value is empty: overriding the survivor's field with an
            // empty value would BLANK OUT good data. An empty override carries no information, so
            // the survivor's existing value should stand.
            if (cell && cell.Value != null && cell.Value.trim().length > 0) {
                resolved.push({ FieldName: choice.FieldName, Value: cell.Value });
            }
        }
        return resolved;
    }

    /** Case-insensitive, trimmed equality of two record-id (URL-segment) strings. */
    protected recordIdMatches(a: string, b: string): boolean {
        return a.trim().toLowerCase() === b.trim().toLowerCase();
    }

    /**
     * Gate predicate: reasoning enabled + non-empty set + top score clears the threshold.
     * A null ReasoningThreshold means "no gate" — reasoning runs for any non-empty set.
     */
    protected IsReasoningGateOpen(qr: RecordQueryResult, entityDocument: MJEntityDocumentEntity): boolean {
        if (!entityDocument.EnableLLMReasoning) {
            return false;
        }
        const dupes = qr.Duplicates.Duplicates;
        if (dupes.length === 0) {
            return false;
        }
        const threshold = entityDocument.ReasoningThreshold;
        if (threshold == null) {
            return true;
        }
        const topScore = Math.max(...dupes.map(d => d.ProbabilityScore));
        return topScore >= threshold;
    }

    /**
     * Resolve the reasoning provider for this entity document's ReasoningMode via the
     * ClassFactory. Returns null when ClassFactory falls back to the abstract base (no
     * implementation registered for the mode) so the caller can skip gracefully.
     */
    protected ResolveReasoningProvider(entityDocument: MJEntityDocumentEntity): DuplicateReasoningProvider | null {
        const provider = MJGlobal.Instance.ClassFactory.CreateInstance<DuplicateReasoningProvider>(
            DuplicateReasoningProvider, entityDocument.ReasoningMode
        );
        // A bare abstract-base instance means no concrete provider was registered for the
        // mode (CreateInstance falls back to the base class). Its Reason() is abstract, so
        // treat it as "no provider" rather than calling and throwing.
        if (!provider || provider.constructor === DuplicateReasoningProvider) {
            LogError(`No DuplicateReasoningProvider registered for ReasoningMode '${entityDocument.ReasoningMode}'`);
            return null;
        }
        return provider;
    }

    /**
     * Assemble the reasoning input for a matched set: source description, candidate
     * descriptions, and the differing-field deltas loaded for the whole set.
     *
     * @param unsavedSource the source record when it is not saved yet (the entry-time check): its
     *   in-memory values stand in for the database row the delta load cannot find
     */
    protected async BuildReasoningInput(
        qr: RecordQueryResult,
        entityInfo: EntityInfo,
        entityDocument: MJEntityDocumentEntity,
        contextUser?: UserInfo,
        unsavedSource?: BaseEntity
    ): Promise<DuplicateReasoningInput> {
        // Load the field deltas first — the same pass yields a record-id → name label map, which
        // gives BOTH the source and the candidates real names (loaded from the records) instead of
        // raw GUIDs. The vector-metadata name is a weaker fallback; the GUID is the last resort.
        const deltaBuilder = new MatchedSetDeltaBuilder(this.RunView);
        const allKeys = [qr.SourceKey, ...qr.Duplicates.Duplicates];
        const { FieldDeltas: fieldDeltas, Labels: labels } = await deltaBuilder.Build(entityInfo, allKeys, contextUser, unsavedSource);

        const candidates: ReasoningCandidate[] = qr.Duplicates.Duplicates.map(d => ({
            RecordID: d.Values(),
            Label: this.resolveRecordLabel(labels, d.Values(), this.reasoningLabel(d.VectorMetadata)),
            VectorScore: d.ProbabilityScore,
            Provenance: 'Local',
            DependentCount: entityInfo.RelatedEntities.length,
        }));

        const sourceRecordID = qr.SourceKey.Values();
        return {
            EntityName: entityInfo.Name,
            EntityDescription: entityInfo.Description ?? null,
            EntityDocument: entityDocument,
            SourceRecord: {
                RecordID: sourceRecordID,
                Label: this.resolveRecordLabel(labels, sourceRecordID, null),
                Provenance: 'Local',
                DependentCount: entityInfo.RelatedEntities.length,
            },
            Candidates: candidates,
            FieldDeltas: fieldDeltas,
        };
    }

    /**
     * Resolve a record's display label: prefer the name loaded from the record (via the delta
     * builder), then a secondary fallback (e.g. a candidate's vector-metadata name), then the
     * raw record-id key as a last resort. Guards against the loaded label itself being the
     * record key (the engine's own fallback) so we still try the secondary source.
     */
    protected resolveRecordLabel(labels: Map<string, string>, recordID: string, fallback: string | null): string {
        const loaded = labels.get(recordID);
        if (loaded && loaded.trim().length > 0 && loaded !== recordID) {
            return loaded;
        }
        if (fallback && fallback.trim().length > 0) {
            return fallback;
        }
        return recordID;
    }

    /** Extract a display label from a candidate's vector metadata snapshot, if present. */
    protected reasoningLabel(metadata?: Record<string, string>): string | null {
        if (metadata && typeof metadata['Name'] === 'string' && metadata['Name'].trim().length > 0) {
            return metadata['Name'];
        }
        return null;
    }

    /**
     * Carry the set-level verdict + resolved survivor field map onto the result, and each
     * candidate's own verdict onto its {@link PotentialDuplicate}, so the auto-merge step
     * (AutoMergeAboveAbsolute) can consult both recommendations and apply the literal
     * {FieldName, Value} overrides via {@link RecordMergeRequest.FieldMap}. The UI still reads
     * the persisted per-row {@link MJDuplicateRunDetailMatchEntity.LLMProposedFieldMap} (the raw
     * choices) and lets the reviewer override before a manual merge.
     */
    protected applyReasoningToResult(
        result: PotentialDuplicateResult,
        output: DuplicateReasoningOutput,
        fieldMap: { FieldName: string; Value: unknown }[]
    ): void {
        if (!output.Success) {
            return;
        }
        result.ReasoningRecommendation = output.Recommendation;
        result.ReasoningFieldMap = fieldMap.length > 0 ? fieldMap : undefined;
        result.ReasoningText = output.Reasoning?.trim() ? output.Reasoning : undefined;
        for (const dupe of result.Duplicates) {
            dupe.ReasoningRecommendation = this.findCandidateVerdict(output, dupe.Values())?.Recommendation;
        }
    }

    // ─────────────────────────────────────────────
    // Auto-Merge
    // ─────────────────────────────────────────────

    /**
     * Automatically merge records that meet the absolute match threshold.
     */
    protected async ProcessAutoMerges(
        results: PotentialDuplicateResult[],
        entityDocument: MJEntityDocumentEntity,
        options: DuplicateDetectionOptions = {}
    ): Promise<void> {
        // Respect the entity's merge policy. MergeRecords() throws when an entity has
        // AllowRecordMerge = false, so attempting auto-merge on such an entity would not
        // just fail to merge — it would abort the whole detection run. For these entities
        // the matches are still persisted for manual review; we simply skip auto-merge.
        const entityInfo = this.Metadata.EntityByName(entityDocument.Entity);
        if (entityInfo && !entityInfo.AllowRecordMerge) {
            LogStatus(`Auto-merge skipped for "${entityDocument.Entity}": entity does not allow record merging — matches recorded for manual review only.`);
            return;
        }

        const absoluteThreshold = options.AbsoluteMatchThreshold ?? entityDocument.AbsoluteMatchThreshold;
        for (const dupeResult of results) {
            for (const [index, dupe] of dupeResult.Duplicates.entries()) {
                if (!this.IsAutoMergeEligible(dupe, dupeResult, entityDocument, absoluteThreshold)) {
                    continue;
                }
                await this.executeAutoMerge(dupe, dupeResult, entityDocument, index);
            }
        }
    }

    /**
     * True when a result carries at least one candidate that {@link ProcessAutoMerges} could act
     * on. Used to decide what the run must carry across batches: results with no eligible
     * candidate are already persisted and are never read again, so holding them only grows the
     * heap.
     *
     * Deliberately reuses {@link IsAutoMergeEligible}, so a subclass that narrows eligibility
     * narrows what is retained too, and the two can never disagree.
     */
    protected resultHasAutoMergeCandidate(
        result: PotentialDuplicateResult,
        entityDocument: MJEntityDocumentEntity,
        options: DuplicateDetectionOptions = {}
    ): boolean {
        const entityInfo = this.Metadata.EntityByName(entityDocument.Entity);
        if (entityInfo && !entityInfo.AllowRecordMerge) {
            return false;
        }
        const absoluteThreshold = options.AbsoluteMatchThreshold ?? entityDocument.AbsoluteMatchThreshold;
        return result.Duplicates.some((dupe) =>
            this.IsAutoMergeEligible(dupe, result, entityDocument, absoluteThreshold));
    }

    /**
     * Decide whether a single candidate is eligible for automatic merge.
     *
     * Back-compat path (EnableLLMReasoning = false): eligible iff the vector score meets the
     * absolute threshold — byte-for-byte the original behavior. `AutomationLevel` is ignored.
     *
     * Reasoning path (EnableLLMReasoning = true): `AutomationLevel` governs.
     *   - ReviewAll / LLMGated → never auto-merge (everything goes to human review).
     *   - AutoMergeAboveAbsolute → at/above the absolute threshold AND the set's LLM
     *     recommendation is 'Merge' AND this candidate's own verdict is 'Merge'. A set-level
     *     'Merge' only says that SOME candidate is a duplicate, so it never merges a candidate
     *     the reasoner judged otherwise, or returned no verdict for.
     */
    protected IsAutoMergeEligible(
        dupe: PotentialDuplicate,
        dupeResult: PotentialDuplicateResult,
        entityDocument: MJEntityDocumentEntity,
        absoluteThreshold: number
    ): boolean {
        const aboveAbsolute = dupe.ProbabilityScore >= absoluteThreshold;
        if (!entityDocument.EnableLLMReasoning) {
            return aboveAbsolute;
        }
        if (entityDocument.AutomationLevel !== 'AutoMergeAboveAbsolute') {
            return false;
        }
        return aboveAbsolute
            && dupeResult.ReasoningRecommendation === 'Merge'
            && dupe.ReasoningRecommendation === 'Merge';
    }

    /**
     * Execute one guarded auto-merge for an eligible candidate, applying the LLM's resolved
     * field map when present, and stamp the match record on success.
     */
    protected async executeAutoMerge(
        dupe: PotentialDuplicate,
        dupeResult: PotentialDuplicateResult,
        entityDocument: MJEntityDocumentEntity,
        index: number
    ): Promise<void> {
        const mergeParams = new RecordMergeRequest();
        mergeParams.EntityName = entityDocument.Entity;
        mergeParams.SurvivingRecordCompositeKey = dupeResult.RecordCompositeKey;
        mergeParams.RecordsToMerge = [dupe];
        if (dupeResult.ReasoningFieldMap && dupeResult.ReasoningFieldMap.length > 0) {
            mergeParams.FieldMap = dupeResult.ReasoningFieldMap;
        }

        // Guard each merge so a single failure (e.g. a permission or FK issue on
        // one pair) is logged and skipped rather than aborting the entire run.
        try {
            const mergeResult = await this.Metadata.MergeRecords(mergeParams, this.CurrentUser);
            if (mergeResult.Success) {
                await this.updateMatchRecordAfterMerge(dupeResult.DuplicateRunDetailMatchRecordIDs[index]);
            } else {
                LogError(`Failed to merge ${dupeResult.RecordCompositeKey.ToString()} and ${dupe.ToString()}: ${mergeResult.OverallStatus ?? 'unknown error'}`);
            }
        } catch (err) {
            LogError(`Auto-merge threw for ${dupeResult.RecordCompositeKey.ToString()} and ${dupe.ToString()}`, undefined, err);
        }
    }

    /**
     * Update a match record's status after a successful merge.
     */
    private async updateMatchRecordAfterMerge(matchRecordID: string): Promise<void> {
        const matchRecord = await this.Metadata.GetEntityObject<MJDuplicateRunDetailMatchEntity>(
            'MJ: Duplicate Run Detail Matches', this.CurrentUser
        );
        const loaded = await matchRecord.Load(matchRecordID);
        if (!loaded) {
            LogError(`Failed to load match record ${matchRecordID} for merge status update`);
            return;
        }

        matchRecord.MergeStatus = 'Complete';
        matchRecord.Action = 'Merged';
        matchRecord.MergedAt = new Date();

        const saved = await matchRecord.Save();
        if (!saved) {
            LogError(`Failed to update match record ${matchRecordID} after merge`);
        }
    }

    // ─────────────────────────────────────────────
    // Progress Reporting
    // ─────────────────────────────────────────────

    private reportProgress(
        options: DuplicateDetectionOptions,
        phase: DuplicateDetectionProgress['Phase'],
        totalRecords: number,
        processedRecords: number,
        matchesFound: number,
        startTime: number,
        currentRecordID?: string
    ): void {
        if (options.OnProgress) {
            options.OnProgress({
                Phase: phase,
                TotalRecords: totalRecords,
                ProcessedRecords: processedRecords,
                MatchesFound: matchesFound,
                CurrentRecordID: currentRecordID,
                ElapsedMs: Date.now() - startTime,
            });
        }
    }
}

// ─────────────────────────────────────────────
// Utility Functions
// ─────────────────────────────────────────────

/**
 * Split an array into chunks of a given size.
 */
function chunkArray<T>(array: T[], chunkSize: number): T[][] {
    const chunks: T[][] = [];
    for (let i = 0; i < array.length; i += chunkSize) {
        chunks.push(array.slice(i, i + chunkSize));
    }
    return chunks;
}

/**
 * Whether a reasoning provider is a decision provider. Checked by shape, not `instanceof`, so this
 * module need not load the decision provider and the AI engine behind it; the package index
 * registers the provider, as it does every other reasoning mode's.
 */
function isDecisionReasoningProvider(provider: DuplicateReasoningProvider | null): provider is DecisionReasoningProvider {
    return provider != null
        && 'DecideCandidates' in provider && typeof provider.DecideCandidates === 'function'
        && 'BandCandidate' in provider && typeof provider.BandCandidate === 'function';
}

/**
 * The entered values with every string cut to {@link DUPLICATE_ENTRY_CHECK_MAX_FIELD_TEXT_LENGTH}.
 * Other values pass through as they are.
 */
function boundEnteredValues(values: Record<string, unknown>): Record<string, unknown> {
    const bounded: Record<string, unknown> = {};
    for (const [name, value] of Object.entries(values)) {
        bounded[name] = typeof value === 'string' ? truncateText(value) : value;
    }
    return bounded;
}

/**
 * Text cut to at most `max` characters; a cut text ends with an ellipsis, so a reader (the decision
 * model included) can tell it was cut.
 */
function truncateText(text: string, max: number = DUPLICATE_ENTRY_CHECK_MAX_FIELD_TEXT_LENGTH): string {
    return text.length <= max ? text : `${text.slice(0, max - 1)}\u2026`;
}

/**
 * Orders flagged candidates most probable first. A candidate the decision gave no answer for sorts
 * after every answered one; ties fall back to the vector score.
 */
function compareMostProbableFirst(a: DuplicateEntryCandidate, b: DuplicateEntryCandidate): number {
    const byProbability = (b.Probability ?? -1) - (a.Probability ?? -1);
    return byProbability !== 0 ? byProbability : b.VectorScore - a.VectorScore;
}

/**
 * Run async tasks with a concurrency limit.
 * Executes up to `limit` tasks in parallel, queuing the rest.
 */
async function RunWithConcurrency<T>(tasks: (() => Promise<T>)[], limit: number): Promise<T[]> {
    const results: T[] = [];
    let index = 0;

    async function runNext(): Promise<void> {
        while (index < tasks.length) {
            const currentIndex = index++;
            results[currentIndex] = await tasks[currentIndex]();
        }
    }

    const workers = Array.from({ length: Math.min(limit, tasks.length) }, () => runNext());
    await Promise.all(workers);
    return results;
}
