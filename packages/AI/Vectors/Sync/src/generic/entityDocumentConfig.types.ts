/**
 * Configuration interface for EntityDocument.Configuration JSON column.
 *
 * Controls how the vectorization pipeline processes records for a given
 * entity document — which fields get into vector metadata, how they're
 * truncated, how records are filtered, and pipeline tuning knobs.
 *
 * All fields are optional. NULL / missing means "use system defaults."
 */

/* ------------------------------------------------------------------ */
/*  Top-level EntityDocument Configuration                             */
/* ------------------------------------------------------------------ */

export interface EntityDocumentConfiguration {
    /**
     * Strategy for generating vector record IDs in the vector database:
     * - "hash" (default): SHA-1 hash of `<EntityDocumentID>_<compositeKey>`.
     *   Safe everywhere — stays under provider ID length limits, handles
     *   composite primary keys, and namespaces by entity document so two
     *   documents writing the same entity into one index never collide.
     * - "recordId": the source record's primary key value is used directly
     *   as the vector ID (UUIDs are normalized to lowercase for cross-platform
     *   portability; composite PK values are joined with "||"). Makes vectors
     *   portable between systems and lets the record be identified without a
     *   RecordID metadata field. Requires that only ONE entity document writes
     *   to the index (or namespace) — otherwise IDs collide. Changing this on
     *   an already-populated index orphans previously-written vectors under
     *   their old hashed IDs; purge or re-create the index when switching.
     */
    vectorIdStrategy?: 'hash' | 'recordId';

    /** Controls which entity fields appear in vector metadata and how they're stored */
    metadata?: EntityDocumentMetadataConfig;

    /** Reserved: no code reads these settings yet. See {@link EntityDocumentSchedulingConfig}. */
    scheduling?: EntityDocumentSchedulingConfig;

    /** Pipeline tuning — batch sizes, concurrency, rate limiting */
    pipeline?: EntityDocumentPipelineConfig;

    /** Record filtering — limit which records get vectorized */
    recordFilter?: EntityDocumentRecordFilterConfig;

    /** Content chunking for long-form text fields */
    chunking?: EntityDocumentChunkingConfig;
}

/* ------------------------------------------------------------------ */
/*  Metadata Field Configuration                                       */
/* ------------------------------------------------------------------ */

export interface EntityDocumentMetadataConfig {
    /**
     * Strategy for selecting which fields go into vector metadata:
     * - "all":      include every non-PK, non-uniqueidentifier, non-binary,
     *               non-system field (current default behavior)
     * - "include":  only include fields listed in `fields`. Explicitly listed
     *               fields are honored even when the "all" heuristics would
     *               skip them (PKs, uniqueidentifiers, __mj_* fields) — only
     *               binary column types remain unstorable.
     * - "exclude":  include all "all"-eligible fields EXCEPT those listed in `fields`
     * - "explicit": the metadata object contains EXACTLY the fields listed in
     *               `fields` and nothing else — none of the system-injected keys
     *               (RecordID, Entity, TemplateID) are added, and `includeEntityIcon`
     *               / `includeUpdatedAt` flip to opt-in (default false). Use this
     *               to keep vector metadata minimal — e.g. only the fields you
     *               filter on. Field selection follows the same rules as "include".
     */
    fieldStrategy?: 'all' | 'include' | 'exclude' | 'explicit';

    /**
     * Per-field overrides. The key is the entity field name.
     * Only relevant when fieldStrategy is "include" or "exclude",
     * or when you need to override truncation for specific fields
     * under "all" mode.
     */
    fields?: Record<string, EntityDocumentFieldConfig>;

    /**
     * Global default truncation limit in characters for fields with
     * MaxLength > 5000 or nvarchar(MAX). Default: 1000.
     * Individual field overrides in `fields` take precedence.
     */
    defaultTruncationLimit?: number;

    /**
     * Whether to include the entity icon in vector metadata.
     * Default: true — except under fieldStrategy "explicit", where the
     * default flips to false (explicit mode is opt-in for everything).
     */
    includeEntityIcon?: boolean;

    /**
     * Whether to include __mj_UpdatedAt in vector metadata for
     * freshness display in search results.
     * Default: true — except under fieldStrategy "explicit", where the
     * default flips to false (explicit mode is opt-in for everything).
     */
    includeUpdatedAt?: boolean;
}

export interface EntityDocumentFieldConfig {
    /**
     * Whether this field is included in vector metadata.
     * Used with "include" strategy to explicitly list fields,
     * or with "exclude" strategy to mark specific fields for exclusion.
     * Under "all" strategy, set to false to exclude a specific field.
     */
    included?: boolean;

    /**
     * Override the truncation limit for this specific field (in characters).
     * Only applies to large text fields. NULL means use the global
     * defaultTruncationLimit.
     */
    truncationLimit?: number;

    /**
     * Whether this field should be used as the primary display title
     * in search result cards. At most one field should be marked.
     * If none are marked, the system uses IsNameField from entity metadata.
     */
    isDisplayTitle?: boolean;

    /**
     * Whether this field should be used as the snippet/preview text
     * in search result cards. At most one field should be marked.
     */
    isSnippetField?: boolean;

    /**
     * How to store this field's value in vector metadata.
     *
     * - `'string'` (default): coerce to string via String(val), with truncation applied.
     * - `'number'`: store as a JS number via Number(val). Skipped when NaN.
     * - `'boolean'`: store as a JS boolean via Boolean(val).
     * - `'epochSeconds'`: parse val as a date and store Unix epoch seconds (integer).
     *   Use for datetime/datetimeoffset fields — enables numeric range filters in Pinecone.
     * - `'epochMilliseconds'`: same as epochSeconds but millisecond precision.
     *
     * SQL integer/float column types are stored as numbers automatically with no
     * explicit setting needed. Use this option only when you need to override
     * the default or convert a date to a numeric epoch.
     */
    storeAs?: 'string' | 'number' | 'boolean' | 'epochSeconds' | 'epochMilliseconds';
}

/* ------------------------------------------------------------------ */
/*  Scheduling Configuration                                           */
/* ------------------------------------------------------------------ */

/**
 * Reserved per-document sync settings. **No code reads them yet**, so `enabled: false` does not keep a
 * document out of a sync. The `Entity Vector Sync - Daily` job vectorizes every Active document of the
 * type it names; what decides whether a document is in it is the document's Status and Type.
 */
export interface EntityDocumentSchedulingConfig {
    /**
     * Whether automated sync is enabled for this entity document.
     * Default: false (manual sync only).
     */
    enabled?: boolean;

    /**
     * Cron expression for scheduled sync (e.g. "0 2 * * *" for daily at 2 AM).
     * Mutually exclusive with `intervalSeconds`.
     */
    cronExpression?: string;

    /**
     * Interval in seconds between sync runs. Only used if cronExpression
     * is not set. Minimum: 300 (5 minutes).
     */
    intervalSeconds?: number;

    /**
     * Whether to run a full sync or only incremental (records changed
     * since last sync). Default: "incremental".
     */
    syncMode?: 'full' | 'incremental';

    /**
     * For incremental mode, the timestamp column used to detect changes.
     * Default: "__mj_UpdatedAt".
     */
    changeTrackingColumn?: string;
}

/* ------------------------------------------------------------------ */
/*  Pipeline Tuning Configuration                                      */
/* ------------------------------------------------------------------ */

export interface EntityDocumentPipelineConfig {
    /**
     * Number of records to fetch from the database per page.
     * Default: 100.
     */
    fetchBatchSize?: number;

    /**
     * Number of records to render templates and embed in parallel.
     * Default: 50.
     */
    vectorizeBatchSize?: number;

    /**
     * Number of vectors to upsert to the vector DB in a single call.
     * Default: 50. Capped by VectorDatabaseConfiguration.throughput.maxUpsertBatchSize.
     */
    upsertBatchSize?: number;

    /**
     * Maximum number of concurrent embedding API calls.
     * Controls parallelism in the AsyncBatchTransform pipeline.
     * Default: 3.
     */
    maxConcurrentEmbeddings?: number;

    /**
     * Delay in milliseconds between API calls to avoid rate limiting.
     * Default: 0 (no delay).
     */
    delayBetweenCallsMs?: number;

    /**
     * Whether to force re-vectorization of records that have already
     * been vectorized (by their deterministic SHA-1 ID). Default: false.
     */
    forceRevectorize?: boolean;

    /**
     * Whether a full run removes Entity Record Documents (and their vectors) for records it no
     * longer covers — deleted, re-keyed, or excluded by the record filter — and duplicate rows for
     * one record. Runs only after a complete pass (not for list runs or runs with a StartingOffset).
     * Default: true. Set false for very large indexes where the in-memory RecordID set is too costly.
     */
    pruneOrphans?: boolean;
}

/* ------------------------------------------------------------------ */
/*  Record Filtering Configuration                                     */
/* ------------------------------------------------------------------ */

export interface EntityDocumentRecordFilterConfig {
    /**
     * A SQL predicate a record must satisfy to be vectorized, to be checked by a batch
     * duplicate-detection run, and to be offered as a candidate (a single-record or
     * entry-time check still checks the record it is given). Uses the same syntax as
     * RunView's ExtraFilter (e.g. "Status = 'Active' AND IsDeleted = 0"); keep to plain
     * comparisons so it also runs on PostgreSQL (see the package README).
     * A record that fails it stays readable everywhere else. Read through
     * {@link GetEntityDocumentRecordFilter}.
     */
    extraFilter?: string;

    /**
     * Maximum number of records to vectorize in a single run.
     * 0 or undefined means no limit.
     */
    maxRecords?: number;

    /**
     * Starting offset — skip this many records before vectorizing.
     * Useful for resuming after a partial failure.
     */
    startingOffset?: number;
}

/* ------------------------------------------------------------------ */
/*  Content Chunking Configuration                                     */
/* ------------------------------------------------------------------ */

export interface EntityDocumentChunkingConfig {
    /**
     * Whether to enable chunking for long-form text content.
     * When enabled, records with text exceeding `maxChunkTokens` are
     * split into multiple vectors with shared metadata.
     * Default: false (entire rendered template = one vector).
     */
    enabled?: boolean;

    /**
     * Maximum tokens per chunk. The embedding model's context window
     * is the hard ceiling. Default: 512.
     */
    maxChunkTokens?: number;

    /**
     * Number of tokens to overlap between consecutive chunks.
     * Ensures context continuity at chunk boundaries. Default: 50.
     */
    overlapTokens?: number;

    /**
     * Chunking strategy:
     * - "token":     split on token boundaries (most precise)
     * - "sentence":  split on sentence boundaries (more readable)
     * - "paragraph": split on paragraph/double-newline boundaries
     */
    strategy?: 'token' | 'sentence' | 'paragraph';
}
