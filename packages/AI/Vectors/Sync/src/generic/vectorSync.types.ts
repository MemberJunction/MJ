import { BaseEmbeddings, EmbedTextsResult } from "@memberjunction/ai";
import { AIEmbeddingRunner } from "@memberjunction/ai-prompts";
import { VectorDBBase } from "@memberjunction/ai-vectordb";
import { BaseEntity, UserInfo } from "@memberjunction/core";
import { MJEntityDocumentEntity, MJTemplateContentEntity, MJTemplateEntityExtended } from "@memberjunction/core-entities";

// case-violation-ok-legacy-back-compat: Legacy exported type contract (>14d) — renaming breaks consumers
export type VectorizeEntityParams = {
    entityID: string;
    entityDocumentID?: string;
    /**
     * If defined, all records within the given list will be vectorized
     * instead of all records within the entity. Note that the list's
     * EntityID field must equal the entityID parameter.
    */
    listID?: string;
    /**
     * Optional SQL WHERE clause filter to restrict vectorization to specific records
     * (e.g., incremental post-save re-indexing by primary keys in Peer Sync).
     */
    extraFilter?: string;
    /**
     * The number of records to fetch from the list at a time. Defaults to 50.
     */
    listBatchCount?: number;
    /**
     * The number of records to vectorize at a time. Defaults to 50.
     */
    VectorizeBatchCount?: number;
    /**
     * The number of records to upsert to the vector database at a time. Defaults to 50.
     */
    UpsertBatchCount?: number;
    /**
     * The UserInfo object to use
     */
    CurrentUser?: UserInfo;
    /**
     * The number of records to skip before starting to fetch records from the list.
     */
    StartingOffset?: number;
    options?: VectorizeEntityOptions;
    /**
     * Optional callback invoked during vectorization with progress updates.
     * Called after each batch is upserted to the vector database.
     */
    OnProgress?: (update: VectorizeProgressUpdate) => void;
}

// case-violation-ok-legacy-back-compat: Legacy exported type contract (>14d) — renaming breaks consumers
export type VectorizeEntityOptions = {
    /** Delay in ms between API calls to avoid rate limiting */
    delayTimeMS?: number;
    /** Whether to force re-vectorization of already-vectorized records */
    forceRevectorize?: boolean;
}

/**
 * Progress update emitted during vectorization.
 * Pass a callback via VectorizeEntityParams.OnProgress to receive updates.
 */
export type VectorizeProgressUpdate = {
    /** Total records to process (may increase as pages are fetched) */
    TotalRecords: number;
    /** Number of records processed so far */
    ProcessedRecords: number;
    /** Current pipeline stage */
    Stage: 'embedding' | 'upserting' | 'complete' | 'error';
    /** Percent complete (0-100) */
    PercentComplete: number;
    /** Elapsed time in ms since pipeline start */
    ElapsedMs: number;
    /** Records that failed template rendering, if any. Populated at 'complete' stage. */
    Errors?: { RecordID: string; Message: string }[];
}

// case-violation-ok-legacy-back-compat: Legacy exported type contract (>14d) — renaming breaks consumers
export type VectorizeEntityResponse = {
    success: boolean;
    status: string;
    errorMessage: string;
    /** Total source records fed into the pipeline for this entity. */
    totalRecords?: number;
    /** Records that completed the pipeline (rendered, embedded, and upserted). */
    processedRecords?: number;
    /** Count of records that failed template rendering or vector upsert. */
    errorCount?: number;
    /** Wall-clock duration of this entity's vectorization, in milliseconds. */
    elapsedMs?: number;
}

export type EmbeddingData = {
    ID: number;
    Vector: number[];
    VectorID?: string;
    EntityData: Record<string, unknown>;
    __mj_recordID: string | number;
    __mj_compositeKey?: string;
    /** Plain object representation of the entity document */
    EntityDocument?: Record<string, unknown>;
    /**
     * The RENDERED document text for this record: the exact string that was embedded, persisted as
     * `EntityRecordDocument.DocumentText`. Not the raw template, which is identical for every record.
     */
    TemplateContent?: string;
    VectorIndexID?: string;
};

// case-violation-ok-legacy-back-compat: Legacy exported type contract (>14d) — renaming breaks consumers
export type VectorEmeddingData = {
    /**
     * @deprecated Use {@link embeddingRunner}. Embedding now goes through AIEmbeddingRunner, which
     * brings credential resolution, failover and run rows. For older callers this is still a working
     * driver, built on first read with the legacy environment-variable key.
     */
    embedding?: BaseEmbeddings;
    /** Runs the embedding calls. Pass {@link aiModelID} as `ModelID` so every vector comes from the document's model. */
    embeddingRunner: AIEmbeddingRunner;
    /** The entity document's embedding model (`MJ: AI Models.ID`). */
    aiModelID: string;
    vectorDB: VectorDBBase;
    vectorDBClassKey: string;
    vectorDBAPIKey: string;
    embeddingDriverClass: string;
    /**
     * The legacy `AI_VENDOR_API_KEY__<DRIVER>` value, or '' when unset (normal for keyless drivers).
     * Informational only: AIEmbeddingRunner resolves credentials itself.
     */
    embeddingAPIKey: string;
    /** The AIModel's APIName (e.g. 'Xenova/gte-small') — required by some providers
     *  (LocalEmbedding throws if absent) to identify the underlying model. */
    embeddingModelAPIName: string;
};

/**
 * @deprecated Worker contexts are no longer used since worker_threads were replaced
 * with main-thread async processing. Kept for backward compatibility.
 */
// case-violation-ok-legacy-back-compat: Legacy exported type contract (>14d) — renaming breaks consumers
export type AnnotateWorkerContext = {
    executionId: number;
    entity: BaseEntity;
    entityDocument: Record<string, unknown>;
    template: MJTemplateEntityExtended;
    templateContent: MJTemplateContentEntity;
    embeddingDriverClass: string;
    embeddingAPIKey: string;
    delayTimeMS: number;
  };

/**
 * @deprecated Worker contexts are no longer used since worker_threads were replaced
 * with main-thread async processing. Kept for backward compatibility.
 */
// case-violation-ok-legacy-back-compat: Legacy exported type contract (>14d) — renaming breaks consumers
export type ArchiveWorkerContext = {
    executionId: number;
    entity: BaseEntity;
    entityDocument: MJEntityDocumentEntity;
    vectorDBClassKey: string;
    vectorDBAPIKey: string;
    templateContent: MJTemplateContentEntity;
    embeddings: EmbedTextsResult;
    delayTimeMS: number;
  };
  
  export type TemplateParamData = {
    ParamName: string;
    Data: unknown[];
  };