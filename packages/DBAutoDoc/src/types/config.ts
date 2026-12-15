import type { AutoDocPluginConfigEntry } from '../plugins/types.js';
import type { IncrementalConfig } from './incremental.js';
import type { DataQualityCheck } from './data-quality.js';

/**
 * Configuration types for DBAutoDoc
 */

/** Bounds and thresholds for key verification. Every field has a documented default. */
// case-violation-ok-legacy-back-compat: Legacy exported type contract (>14d) — renaming breaks consumers
export interface KeyVerificationConfig {
    /** Run the probe at all. Default true — `false` makes every key Unprobed, not Verified. */
    enabled?: boolean;
    /** Distinct child values sampled per probe. Default 1000. */
    sampleSize?: number;
    /** Hard cap on probes per run. Default 500. Past it, candidates are Unprobed. */
    maxProbes?: number;
    /** Per-probe timeout in ms. Default 5000. A slow probe is Unprobed, not Refuted. */
    probeTimeoutMs?: number;
    /**
     * Containment floor for Verified. Default 0.05.
     *
     * Deliberately far below FKDetector's 75% GATE 6: that gate decides whether a
     * *statistically discovered* FK is real, where near-perfect containment is the
     * evidence. This floor answers a much weaker question — "does this join match
     * anything at all?" — whose whole point is to catch the 0% case (a namespaced
     * parent key, a type-mismatched cross-schema guess) without discarding a
     * genuinely sparse soft key in a connector schema full of orphans.
     */
    minContainment?: number;
}

/**
 * Numeric thresholds for the data quality rules. Every field is optional and has a documented
 * default. Keys are camelCase like every other key in a DBAutoDoc config file.
 */
export interface DataQualityThresholds {
    /** HighNullRate at or above this percent of NULLs (below 100). Default 90. */
    highNullRatePercent?: number; // case-violation-ok-legacy-back-compat: config file keys are camelCase across DBAutoDoc
    /** ForeignKeyMostlyNull at or above this percent of NULLs. Default 90. */
    foreignKeyMostlyNullPercent?: number; // case-violation-ok-legacy-back-compat: config file keys are camelCase across DBAutoDoc
    /** NearUnique when distinct / non-null rows is at or above this and below 1. Default 0.99. */
    nearUniqueRatio?: number; // case-violation-ok-legacy-back-compat: config file keys are camelCase across DBAutoDoc
    /** Non-null rows a column needs before NearUnique, UndeclaredUnique, OneToOne and NullableNeverNull apply. Default 100. */
    minRowsForUniqueness?: number; // case-violation-ok-legacy-back-compat: config file keys are camelCase across DBAutoDoc
    /** Tables with fewer rows get no column findings. Default 10. */
    minRowsForColumnChecks?: number; // case-violation-ok-legacy-back-compat: config file keys are camelCase across DBAutoDoc
    /** NumericStoredAsText / DateStoredAsText: share of non-blank values that must parse. Default 0.9. */
    storedAsTextShare?: number; // case-violation-ok-legacy-back-compat: config file keys are camelCase across DBAutoDoc
    /** Spelling variants are measured only for text columns with at most this many distinct values. Default 100. */
    variantsMaxDistinct?: number; // case-violation-ok-legacy-back-compat: config file keys are camelCase across DBAutoDoc
    /** FutureDate: days past the database clock before a value counts as in the future. Default 1. */
    futureDateToleranceDays?: number; // case-violation-ok-legacy-back-compat: config file keys are camelCase across DBAutoDoc
    /** OrphanedForeignKey on a discovered key is a warning at or above this percent of checked rows. Default 5. */
    orphanWarningPercent?: number; // case-violation-ok-legacy-back-compat: config file keys are camelCase across DBAutoDoc
    /** LengthAtCapacity only for declared character lengths at or above this. Default 8. */
    lengthAtCapacityMinDeclared?: number; // case-violation-ok-legacy-back-compat: config file keys are camelCase across DBAutoDoc
    /** LengthAtCapacity when probed: minimum rows at full declared length before reporting truncation. Default 5. */
    lengthAtCapacityMinRows?: number; // case-violation-ok-legacy-back-compat: config file keys are camelCase across DBAutoDoc
    /** StaleRowCountEstimate when |estimate - exact| / exact is at least this. Default 0.1. */
    rowCountDriftRatio?: number; // case-violation-ok-legacy-back-compat: config file keys are camelCase across DBAutoDoc
}

/**
 * The data quality phase. Omitted means "use the defaults" (on); set `enabled: false` to skip it,
 * `probes: false` to keep only the checks that need no extra SQL, or switch single checks off in
 * `checks`. Defaults are resolved in `quality/DataQualityConfig.ts`.
 */
export interface DataQualityConfig {
    /** Run the phase. Default true. */
    enabled?: boolean; // case-violation-ok-legacy-back-compat: config file keys are camelCase across DBAutoDoc
    /** Run the SQL probes. Default true. False keeps the statistics and catalog checks only: zero extra queries. */
    probes?: boolean; // case-violation-ok-legacy-back-compat: config file keys are camelCase across DBAutoDoc
    /** Timeout per probe statement in ms. Default 60000. A timed-out table is recorded as skipped, never as clean. */
    probeTimeoutMs?: number; // case-violation-ok-legacy-back-compat: config file keys are camelCase across DBAutoDoc
    /** Tables with more rows are not probed. Default 20000000; 0 means no cap. */
    maxRowsForProbe?: number; // case-violation-ok-legacy-back-compat: config file keys are camelCase across DBAutoDoc
    /** Columns per probe statement. Default 40. */
    columnBatchSize?: number; // case-violation-ok-legacy-back-compat: config file keys are camelCase across DBAutoDoc
    /** Relationships per orphan-probe statement. Default 8. */
    relationshipBatchSize?: number; // case-violation-ok-legacy-back-compat: config file keys are camelCase across DBAutoDoc
    /** Wall-clock cap on all probes in ms. Default 0 (none). Tables left over are skipped and the phase is partial. */
    maxPhaseDurationMs?: number; // case-violation-ok-legacy-back-compat: config file keys are camelCase across DBAutoDoc
    /** Example values carried on a finding (spelling variants, the constant value, the placeholder date). Default 5; 0 for none. */
    includeSampleValues?: number; // case-violation-ok-legacy-back-compat: config file keys are camelCase across DBAutoDoc
    /** Most findings shown per column in the table-analysis prompt. Default 3. */
    promptMaxFindingsPerColumn?: number; // case-violation-ok-legacy-back-compat: config file keys are camelCase across DBAutoDoc
    /** Per-check switches. Every check defaults to on except ExactDuplicateRows and UnreferencedParentRows. */
    checks?: Partial<Record<DataQualityCheck, boolean>>; // case-violation-ok-legacy-back-compat: config file keys are camelCase across DBAutoDoc
    thresholds?: DataQualityThresholds; // case-violation-ok-legacy-back-compat: config file keys are camelCase across DBAutoDoc
}

// case-violation-ok-legacy-back-compat: Legacy exported type contract (>14d) — renaming breaks consumers
export interface DBAutoDocConfig {
  version: string;
  database: DatabaseConfig;
  ai: AIConfig;
  analysis: AnalysisConfig;
  output: OutputConfig;
  schemas: SchemaFilterConfig;
  tables: TableFilterConfig;
  seedContext?: SeedContextConfig;
  groundTruth?: GroundTruthConfig;
  /**
   * Plugins to run. Built-in plugins run by default unless listed here with `Enabled: false`;
   * external plugins are listed with a `Module` (npm package or file path) to load.
   */
  plugins?: AutoDocPluginConfigEntry[];
}

/**
 * Seed context providing high-level business information about the database.
 * This is injected into prompts to guide analysis but does NOT override AI output.
 */
// case-violation-ok-legacy-back-compat: Legacy exported type contract (>14d) — renaming breaks consumers
export interface SeedContextConfig {
  file?: string;
  files?: string[];
  overallPurpose?: string;
  businessDomains?: string[];
  customInstructions?: string;
  industryContext?: string;
  /**
   * Cap, in characters, on the customInstructions text sent to each PK/FK inference prompt. A per-table
   * prompt gets only the paragraphs that name its table. Default 6000; 0 sends none.
   */
  keyPassMaxChars?: number;
}

/**
 * Ground truth configuration — authoritative documentation provided by the user.
 * Ground truth descriptions ALWAYS take priority over AI-generated descriptions.
 * Tables/columns with ground truth are never overwritten by the analysis engine.
 */
// case-violation-ok-legacy-back-compat: Legacy exported type contract (>14d) — renaming breaks consumers
export interface GroundTruthConfig {
  /** Database-level ground truth description */
  databaseDescription?: string;
  /** Schema-level ground truth */
  schemas?: Record<string, SchemaGroundTruth>;
  /** Table-level ground truth, keyed by "schema.table" */
  tables?: Record<string, TableGroundTruth>;
}

// case-violation-ok-legacy-back-compat: Legacy exported type contract (>14d) — renaming breaks consumers
export interface SchemaGroundTruth {
  description?: string;
  businessDomain?: string;
  notes?: string;
}

// case-violation-ok-legacy-back-compat: Legacy exported type contract (>14d) — renaming breaks consumers
export interface TableGroundTruth {
  description?: string;
  notes?: string;
  businessDomain?: string;
  /** Column-level ground truth, keyed by column name */
  columns?: Record<string, ColumnGroundTruth>;
}

// case-violation-ok-legacy-back-compat: Legacy exported type contract (>14d) — renaming breaks consumers
export interface ColumnGroundTruth {
  description?: string;
  notes?: string;
}

// case-violation-ok-legacy-back-compat: Legacy exported type contract (>14d) — renaming breaks consumers
export interface DatabaseConfig {
  provider?: 'sqlserver' | 'mysql' | 'postgresql' | 'oracle'; // Default: sqlserver
  server: string;
  port?: number;
  database: string;
  user: string;
  password: string;
  // SQL Server specific
  encrypt?: boolean;
  trustServerCertificate?: boolean;
  // Connection pool and timeout settings
  connectionTimeout?: number;
  requestTimeout?: number;
  maxConnections?: number;
  minConnections?: number;
  idleTimeoutMillis?: number;
}

// case-violation-ok-legacy-back-compat: Legacy exported type contract (>14d) — renaming breaks consumers
export interface AIConfig {
  provider: 'gemini' | 'openai' | 'anthropic' | 'groq' | 'mistral' | 'vertex' | 'azure' | 'cerebras' | 'openrouter' | 'xai' | 'bedrock';
  model: string;
  apiKey: string;
  temperature?: number;
  maxTokens?: number;
  /**
   * Wall-clock ceiling, in milliseconds, on EACH model call. `0` disables the bound.
   * Default: 120000 (two minutes).
   *
   * Every LLM call in this package was previously unbounded. The retry machinery below cannot
   * help: it only engages once a promise settles, and a provider that accepts the socket and then
   * stops sending never settles one. `maxTokens` bounds the RESPONSE, not the wait.
   *
   * The bound is applied two ways at once, mirroring how `AIPromptRunner` bounds its own calls:
   * the request is aborted through `ChatParams.cancellationToken` (which the provider drivers
   * forward to their SDKs, so the socket is torn down rather than abandoned) AND the awaited
   * promise is rejected, so a driver that ignores the signal still cannot park a caller forever.
   */
  callTimeoutMs?: number;
  /** @deprecated Use rateLimits.requestsPerMinute instead */
  requestsPerMinute?: number;
  effortLevel?: number; // Optional effort level 1-100 (1=lowest, 100=highest). Not all models support this.
  pricing?: TokenPricingConfig;
  /** Rate limiting configuration for API calls */
  rateLimits?: RateLimitConfig;
  /** Retry configuration for failed API calls (429, network errors) */
  retry?: RetryConfig;
  /**
   * Per-purpose model overrides. Keys are purpose names (e.g., "fkPruning").
   * Each override can specify a different model, temperature, maxTokens, and effortLevel.
   * If a purpose is not listed, the default model/settings from the parent AIConfig are used.
   */
  modelOverrides?: Record<string, ModelOverride>;
}

/**
 * Rate limiting configuration for LLM API calls.
 */
// case-violation-ok-legacy-back-compat: Legacy exported type contract (>14d) — renaming breaks consumers
export interface RateLimitConfig {
  /** Max requests per minute (0 = unlimited). Provider defaults apply if not set. */
  requestsPerMinute?: number;
  /** Max tokens per minute (0 = unlimited). Not enforced yet — reserved for future use. */
  tokensPerMinute?: number;
  /** Max concurrent LLM requests (default: 1 = serial). For future parallelization. */
  maxParallelRequests?: number;
}

/**
 * Retry configuration for handling transient API failures (429 rate limits, network errors).
 */
// case-violation-ok-legacy-back-compat: Legacy exported type contract (>14d) — renaming breaks consumers
export interface RetryConfig {
  /** Max number of retries before giving up (default: 5) */
  maxRetries?: number;
  /** Initial delay in ms before first retry (default: 30000 = 30s) */
  initialDelayMs?: number;
  /** Maximum delay in ms (default: 480000 = 8 min). Backoff won't exceed this. */
  maxDelayMs?: number;
  /** Multiplier for exponential backoff (default: 2). Delay doubles each retry. */
  backoffMultiplier?: number;
}

/**
 * Override settings for a specific purpose (e.g., FK pruning with a stronger model).
 * Only the fields specified here will override the defaults from AIConfig.
 */
// case-violation-ok-legacy-back-compat: Legacy exported type contract (>14d) — renaming breaks consumers
export interface ModelOverride {
  model?: string;
  temperature?: number;
  maxTokens?: number;
  effortLevel?: number;
  /** Per-model rate limits (Pro models typically have lower limits than Flash) */
  rateLimits?: RateLimitConfig;
}

/**
 * Token pricing configuration for cost estimation.
 * Costs are specified in dollars per 1 million tokens.
 */
// case-violation-ok-legacy-back-compat: Legacy exported type contract (>14d) — renaming breaks consumers
export interface TokenPricingConfig {
  inputCostPer1MTokens: number;   // Cost per 1M input tokens (e.g., 0.50 for Gemini 3 Flash)
  outputCostPer1MTokens: number;  // Cost per 1M output tokens (e.g., 3.00 for Gemini 3 Flash)
}

// case-violation-ok-legacy-back-compat: Legacy exported type contract (>14d) — renaming breaks consumers
export interface AnalysisConfig {
  cardinalityThreshold: number;
  sampleSize: number;
  includeStatistics: boolean;
  includePatternAnalysis: boolean;
  skipSampling?: boolean;
  convergence: ConvergenceConfig;
  backpropagation: BackpropagationConfig;
  sanityChecks: SanityCheckConfig;
  guardrails?: GuardrailsConfig;
  relationshipDiscovery?: RelationshipDiscoveryConfig;
  sampleQueryGeneration?: SampleQueryGenerationConfig;
  organicKeyDetection?: OrganicKeyDetectionConfig;
  /**
   * Bounds and thresholds for verifying a proposed key against the data before it is
   * emitted. See `KeyVerificationConfig` in `discovery/JoinProbe.ts` for the defaults
   * and the reasoning behind each one. Omitted means "use the defaults" — NOT "skip
   * verification"; set `keyVerification.enabled: false` for that.
   */
  keyVerification?: KeyVerificationConfig;
  /**
   * Read the existing indexes on every table and show them to the LLM as evidence for keys and
   * important columns (default true). Indexes often exist where no PK/FK is declared.
   */
  useExistingIndexes?: boolean;
  /**
   * Options for incremental schema-change runs (`--incremental <state.json>`).
   */
  incremental?: IncrementalConfig; // case-violation-ok-legacy-back-compat: DBAutoDoc config.json uses camelCase across AnalysisConfig
  /**
   * Data quality findings from the statistics already collected plus one consolidated probe per
   * table. Omitted means "use the defaults" (on); set `dataQuality.enabled: false` to skip it.
   */
  dataQuality?: DataQualityConfig; // case-violation-ok-legacy-back-compat: added to a camelCase interface; its siblings and the state/config/prompt keys are camelCase
}

/**
 * Configuration for organic-key cluster detection.
 *
 * Organic keys (per MJ PR #2193) are cross-entity navigation rules based on
 * shared business values rather than declared FKs (e.g. matching contact records
 * across CRM systems by email). This pass clusters columns whose descriptions +
 * sample values indicate they share a value space, and emits proposed clusters
 * for human review.
 *
 * Off by default — opt-in via `enabled: true`. Requires an AI provider (the
 * existing `ai` config) for both embeddings and per-cluster refinement.
 *
 * NOTE: This pass deliberately does NOT iterate. Clustering happens once, the
 * LLM refiner runs once per cluster, and the pass terminates. No convergence
 * loop, no multi-pass expansion. If a future version reintroduces iteration,
 * `maxIterations` would join this config section.
 */
// case-violation-ok-legacy-back-compat: Legacy exported type contract (>14d) — renaming breaks consumers
export interface OrganicKeyDetectionConfig {
  /** Enable the organic-key detection pass (default: false). */
  enabled: boolean;

  // ─── Clustering ──────────────────────────────────────────────────────
  /**
   * How aggressive should clustering be? The detector auto-calibrates the
   * merge distance from the actual embedding geometry — this knob just picks
   * how loose to be when deciding what counts as "close enough" to merge:
   *
   *   - 'strict':     few, tight clusters. Only obvious matches. Lower recall, higher precision.
   *   - 'balanced':   default. Catches most real organic keys without too much noise.
   *   - 'permissive': more clusters, including borderline cases. Higher recall, more LLM review work.
   *
   * Internally maps to a percentile of the pairwise distance distribution
   * (strict ~ p1, balanced ~ p5, permissive ~ p15).
   */
  clusteringSensitivity?: 'strict' | 'balanced' | 'permissive';
  /**
   * Advanced / debugging override — explicit cosine-distance threshold. Set ONLY
   * to bypass auto-calibration (e.g. ablation studies, reproducing a specific run).
   * Normal users should set `clusteringSensitivity` instead.
   */
  mergeThreshold?: number;
  /** Minimum members for a cluster to be reported. Default: 2. */
  minClusterSize?: number;
  /** Minimum distinct tables a cluster must span. Default: 2. */
  minDistinctTables?: number;
  /** Number of sample values per column to include in the embedding input and refiner prompt. Default: 5. */
  sampleValueCount?: number;
  /**
   * Set `AutoCreateRelatedViewOnForm` on every emitted organic key. Default FALSE.
   *
   * Was a hardcoded `true`: each emitted key auto-created one related-record grid per
   * spoke — around 22 per key on a real run — each grid a value-join on a column the
   * detector had never verified. A machine-proposed key should be opted into.
   */
  autoCreateRelatedViewOnForm?: boolean;

  // ─── LLM Refinement ──────────────────────────────────────────────────
  /** Concurrency for per-cluster LLM refinement calls. Default: 4. */
  refinementConcurrency?: number;
  /** Max retries per LLM call on transient failure. Default: 2. */
  maxRefinementRetries?: number;
  /** When a single cluster's refinement errors, fail the whole pass or just skip that cluster. Default: 'skip'. */
  onRefinementError?: 'fail' | 'skip';

  // ─── Budget / Cost ───────────────────────────────────────────────────
  /**
   * Token budget for the normalization pass. Default: 0 = unlimited.
   *
   * Enforced by NOT SCHEDULING further tables once the running total exceeds it; calls already in
   * flight are allowed to finish, so the recorded total may overshoot by up to `concurrency`
   * tables' worth. The result reports `BudgetExhausted` and how many tables were skipped, because
   * normalizing 300 of 500 tables and reporting success is its own defect.
   *
   * This was declared and read nowhere, so the pass had no token, cost or call-count cap at all.
   */
  tokenBudget?: number;

  // ─── Embeddings ──────────────────────────────────────────────────────
  /**
   * Embedding provider override. Maps to a MemberJunction `BaseEmbeddings` driver
   * (resolved via the ClassFactory). The API key is taken from the top-level `ai` config.
   *
   * When absent this defaults to the embedding driver of the SAME vendor as the configured LLM
   * provider, because that is the one credential the operator has definitely supplied. It used to
   * default to the literal `openai`, which meant the shipped default configuration handed a Gemini
   * key to `OpenAIEmbedding`. A vendor with no embedding driver (anthropic, groq, openrouter, …)
   * is a named error asking for an explicit choice; `local` needs no key at all.
   */
  embedding?: {
    provider?: 'openai' | 'gemini' | 'mistral' | 'azure' | 'bedrock' | 'ollama' | 'local';
    model?: string;
    dimensions?: number;
    batchSize?: number;
    endpoint?: string;
    /** Disk path for the embedding cache. Default: `<outputDir>/embedding-cache.json`. */
    cachePath?: string;
  };

  // ─── Output ──────────────────────────────────────────────────────────
  /** Path (relative to outputDir) for the detected-organic-keys JSON output. Default: `detected-organic-keys.json`. */
  outputFile?: string;
}

// case-violation-ok-legacy-back-compat: Legacy exported type contract (>14d) — renaming breaks consumers
export interface SampleQueryGenerationConfig {
  enabled: boolean;                     // Enable sample query generation (default: false)
  queriesPerTable: number;              // Number of queries to generate per table (default: 5)
  maxExecutionTime: number;             // Max time to execute validation queries in ms (default: 30000)
  includeMultiQueryPatterns: boolean;   // Generate related query patterns (default: true)
  validateAlignment: boolean;           // Validate alignment between related queries (default: true)
  tokenBudget: number;                  // Token budget for query generation phase (default: 100000, set to 0 for unlimited)
  maxRowsInSample: number;              // Max rows to return in sample results (default: 10)
  maxTables?: number;                   // Max tables to generate queries for (default: 10, set to 0 for all tables)
  enableQueryFix?: boolean;             // Enable automatic query fix attempts (default: true)
  maxFixAttempts?: number;              // Maximum number of fix attempts per query (default: 3)
  enableQueryRefinement?: boolean;      // Enable LLM-based result analysis and refinement (default: false)
  maxRefinementAttempts?: number;       // Maximum refinement iterations per query (default: 1)
}

// case-violation-ok-legacy-back-compat: Legacy exported type contract (>14d) — renaming breaks consumers
export interface RelationshipDiscoveryConfig {
  enabled: boolean;          // Enable automatic discovery (default: true)

  // Triggers for when to run discovery
  triggers: {
    runOnMissingPKs: boolean;        // Run if any table missing PK (default: true)
    runOnInsufficientFKs: boolean;   // Run if FK count below threshold (default: true)
    fkDeficitThreshold: number;      // Run if actual FKs < threshold % of expected (default: 0.4)
  };

  // Token budget allocation
  tokenBudget: {
    maxTokens?: number;              // Max tokens for discovery phase (default: 25% of total)
    ratioOfTotal?: number;           // Alternative: ratio of total budget (0-1, default: 0.25)
  };

  // Confidence thresholds
  confidence: {
    primaryKeyMinimum: number;       // Min confidence to treat as PK (default: 0.7)
    foreignKeyMinimum: number;       // Min confidence to treat as FK (default: 0.6)
    llmValidationThreshold: number;  // Use LLM validation if confidence below this (default: 0.8)
  };

  // Sampling configuration
  sampling: {
    maxRowsPerTable: number;         // Max rows to sample per table (default: 1000)
    statisticalSignificance: number; // Min sample size for valid statistics (default: 100)
    valueOverlapSampleSize: number;  // Rows to check for FK value overlap (default: 500)
  };

  // Pattern matching
  patterns: {
    primaryKeyNames: string[];       // Regex patterns for PK names (e.g., [".*[Ii][Dd]$", "^pk_.*"])
    foreignKeyNames: string[];       // Regex patterns for FK names (e.g., [".*[Ii][Dd]$", "^fk_.*"])
    compositeKeyIndicators: string[]; // Patterns suggesting composite keys
  };

  // LLM assistance
  llmValidation: {
    enabled: boolean;                // Use LLM to validate candidates (default: true)
    batchSize: number;               // Validate N candidates per LLM call (default: 5)
  };

  // Backpropagation in discovery
  backpropagation: {
    enabled: boolean;                // Re-analyze after discoveries (default: true)
    maxIterations: number;           // Max discovery iterations (default: 10)
  };

  /**
   * Use existing unique indexes as PK evidence for tables with no declared primary key (default true):
   * a unique index on NOT NULL columns becomes a candidate even when the statistics can't show
   * uniqueness (e.g. an empty table), and composite unique indexes are considered when no single column
   * qualifies (next to a qualifying single-column key they are alternate keys and are not added).
   * Needs `analysis.useExistingIndexes` (also default true).
   */
  indexBackedCandidates?: boolean;
}

// case-violation-ok-legacy-back-compat: Legacy exported type contract (>14d) — renaming breaks consumers
export interface GuardrailsConfig {
  // Hard limits - stop execution when exceeded
  maxTokensPerRun?: number;        // Stop after N tokens total (default: unlimited)
  maxDurationSeconds?: number;      // Stop after N seconds (default: unlimited)
  maxCostDollars?: number;          // Stop after $N spent (default: unlimited)
  maxTokensPerPrompt?: number;      // Truncate individual prompts (default: model max)

  // Per-phase token limits
  maxTokensPerPhase?: {
    discovery?: number;             // Max tokens for discovery phase
    analysis?: number;              // Max tokens for main analysis phase
    sanityChecks?: number;          // Max tokens for sanity checks
  };

  // Per-iteration limits
  maxTokensPerIteration?: number;   // Max tokens per iteration (soft limit, warns at threshold)
  maxIterationDurationSeconds?: number; // Max duration per iteration

  // Warning thresholds (at X% of limits)
  warnThresholds?: {
    tokenPercentage?: number;       // Warn at % of maxTokensPerRun (default: 80%)
    durationPercentage?: number;    // Warn at % of maxDurationSeconds (default: 80%)
    costPercentage?: number;        // Warn at % of maxCostDollars (default: 80%)
    iterationTokenPercentage?: number; // Warn at % of maxTokensPerIteration (default: 80%)
    phaseTokenPercentage?: number;  // Warn at % of maxTokensPerPhase (default: 80%)
  };

  // Enable/disable guardrail enforcement
  enabled?: boolean;                // Enable all guardrails (default: true)
  stopOnExceeded?: boolean;         // Stop immediately when limit exceeded (default: true)
};

// case-violation-ok-legacy-back-compat: Legacy exported type contract (>14d) — renaming breaks consumers
export interface ConvergenceConfig {
  maxIterations: number;
  stabilityWindow: number;
  confidenceThreshold: number;
}

// case-violation-ok-legacy-back-compat: Legacy exported type contract (>14d) — renaming breaks consumers
export interface BackpropagationConfig {
  enabled: boolean;
  maxDepth: number;
}

// case-violation-ok-legacy-back-compat: Legacy exported type contract (>14d) — renaming breaks consumers
export interface SanityCheckConfig {
  dependencyLevel: boolean;
  schemaLevel: boolean;
  crossSchema: boolean;
}

// case-violation-ok-legacy-back-compat: Legacy exported type contract (>14d) — renaming breaks consumers
export interface OutputConfig {
  stateFile: string;
  outputDir?: string; // Base output directory for numbered runs
  sqlFile: string;
  markdownFile: string;
  /** Entity-relationship diagram options for `export --mermaid` (see ErdConfig). */
  erd?: ErdConfig;
}

/**
 * How `export --mermaid` draws the schema. The default (`full`) is one diagram of every table,
 * which Mermaid refuses above ~50,000 characters of source; `clusters` splits the FK graph into
 * hub-centred subject areas that each fit. Every value can be overridden per run by an export flag.
 */
/** `full`: one schema-wide diagram. `clusters`: one diagram per subject area. `both`: write both. */
export type ErdMode = 'full' | 'clusters' | 'both';

/** Columns drawn in each ERD entity: every column, primary and foreign keys only, or none. */
export type ErdColumnMode = 'all' | 'keys' | 'none';

/** Defaults for the numeric `ErdConfig` settings; the single source the CLI flag help and the docs quote. */
export const ERD_DEFAULTS = {
  hubMinInbound: 8,
  lookupMaxRows: 5000,
  pageSize: 50,
  minClusterSize: 4,
} as const;

// case-violation-ok-legacy-back-compat: Legacy exported type contract (>14d) — renaming breaks consumers
export interface ErdConfig {
  /** Default `full`. */
  mode?: ErdMode;
  /** Default `all` for the full diagram and `keys` for subject-area diagrams. */
  columns?: ErdColumnMode;
  /** A table referenced by at least this many other tables becomes a cluster hub (default `ERD_DEFAULTS.hubMinInbound`). */
  hubMinInbound?: number;
  /** A table that references nothing and has fewer rows than this is a reference (lookup) table, listed rather than drawn (default `ERD_DEFAULTS.lookupMaxRows`). */
  lookupMaxRows?: number;
  /** Tables per diagram page beyond the hub; a larger cluster is paginated (default `ERD_DEFAULTS.pageSize`). */
  pageSize?: number;
  /** A hub whose cluster is smaller than this is folded into the neighbouring cluster it links to most (default `ERD_DEFAULTS.minClusterSize`). */
  minClusterSize?: number;
  /** Table names always treated as hubs, in addition to those found by hubMinInbound. */
  hubs?: string[];
  /** Table names left out of every diagram (still listed on the index). */
  excludeTables?: string[];
  /** Table names always treated as reference tables regardless of row count. */
  lookupTables?: string[];
}

// case-violation-ok-legacy-back-compat: Legacy exported type contract (>14d) — renaming breaks consumers
export interface SchemaFilterConfig {
  include?: string[];
  exclude?: string[];
}

// case-violation-ok-legacy-back-compat: Legacy exported type contract (>14d) — renaming breaks consumers
export interface TableFilterConfig {
  exclude?: string[];
}
