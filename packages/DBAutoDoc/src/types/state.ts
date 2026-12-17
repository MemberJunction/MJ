/**
 * State file format for DBAutoDoc
 * Tracks all documentation, iterations, and analysis progress
 */

import { RelationshipDiscoveryPhase, CachedColumnStats } from './discovery.js';
import { SampleQuery, SampleQueryGenerationSummary } from './sample-queries.js';
import { OrganicKeyCluster, OrganicKeyDetectionPhase } from './organic-keys.js';
import type { IncrementalPhaseReport } from './incremental.js';
import type { AutoDocPluginStateSection } from '../plugins/types.js';
import type { AutoDocIndex } from './driver.js';
import type { DataQualityFinding, DataQualityPhase } from './data-quality.js';

// case-violation-ok-legacy-back-compat: Legacy exported type contract (>14d) — renaming breaks consumers
export interface DatabaseDocumentation {
  version: string;
  summary: AnalysisSummary; // Now includes timing and iteration counts
  database: DatabaseInfo;
  seedContext?: SeedContext;
  phases: AnalysisPhases; // Multi-phase workflow organization
  schemas: SchemaDefinition[]; // Deliverable: Database structure with descriptions
  sampleQueries?: SampleQueriesDeliverable; // Deliverable: Training queries generated from schemas
  /**
   * Deliverable: organic-key clusters detected by the optional organic-key
   * detection phase. Empty/absent when that phase didn't run.
   */
  organicKeyClusters?: OrganicKeyCluster[];
  /**
   * Deliverable: data quality findings, derived from statistics, the catalog and the probe
   * measurements in `phases.dataQuality`. Absent when the phase did not run.
   */
  dataQuality?: DataQualityFinding[]; // case-violation-ok-legacy-back-compat: added to a camelCase interface; its siblings and the state/config/prompt keys are camelCase
  resumedFromFile?: string; // Path to the state file this analysis resumed from
  /** Path to the baseline state file when produced via an incremental schema-change run. */
  incrementalFromFile?: string; // case-violation-ok-legacy-back-compat: persisted alongside camelCase siblings in state.json
  /**
   * Per-plugin sections, keyed by plugin registration name. Each holds the plugin's hook-run
   * history and whatever data the plugin chose to persist. Absent in state files from runs
   * that loaded no plugins.
   */
  plugins?: Record<string, AutoDocPluginStateSection>;
}

/**
 * Summary of analysis with timing and high-level metrics
 * Moved timing fields from top-level DatabaseDocumentation here
 */
// case-violation-ok-legacy-back-compat: Legacy exported type contract (>14d) — renaming breaks consumers
export interface AnalysisSummary {
  // Timing and versioning
  createdAt: string;
  lastModified: string;
  totalIterations: number;

  // Token and cost metrics
  totalPromptsRun: number;
  totalInputTokens: number;
  totalOutputTokens: number;
  totalTokens: number;
  estimatedCost: number;

  // Schema metrics
  totalSchemas: number;
  totalTables: number;
  totalColumns: number;
}

// case-violation-ok-legacy-back-compat: Legacy exported type contract (>14d) — renaming breaks consumers
export interface DatabaseInfo {
  name: string;
  server: string;
  analyzedAt: string;
  /** Database platform the run connected to. Absent in state files from older versions. */
  provider?: 'sqlserver' | 'mysql' | 'postgresql' | 'oracle';
}

// case-violation-ok-legacy-back-compat: Legacy exported type contract (>14d) — renaming breaks consumers
export interface SeedContext {
  overallPurpose?: string;
  businessDomains?: string[];
  customInstructions?: string;
  industryContext?: string;
  /** See SeedContextConfig.keyPassMaxChars. */
  keyPassMaxChars?: number;
}

/**
 * Multi-phase workflow organization
 * Each phase is optional and tracked separately
 * Phases describe HOW deliverables were generated (process history)
 */
// case-violation-ok-legacy-back-compat: Legacy exported type contract (>14d) — renaming breaks consumers
export interface AnalysisPhases {
  dataSampling?: DataSamplingPhase; // Table data sampling (statistics and sample values); absent on states older than this field
  keyDetection?: RelationshipDiscoveryPhase; // Primary key and foreign key detection
  descriptionGeneration: AnalysisRun[]; // Table and column description analysis
  queryGeneration?: QueryGenerationPhase; // Metadata about query generation process
  organicKeyDetection?: OrganicKeyDetectionPhase; // Optional organic-key cluster detection (runs after description + PK/FK)
  /** Present when this state was produced by an incremental schema-evolution run. */
  incremental?: IncrementalPhaseReport; // case-violation-ok-legacy-back-compat: persisted alongside camelCase siblings in AnalysisPhases
  // Data quality measurements and phase status (findings are in `dataQuality` at the root)
  dataQuality?: DataQualityPhase; // case-violation-ok-legacy-back-compat: added to a camelCase interface; its siblings and the state/config/prompt keys are camelCase
}

/**
 * Data sampling phase metadata. `skipped` is honoured by a later resume (the run opted out, so a
 * resume does not start the pass); `partial` means the pass was interrupted and a resume finishes it.
 */
// case-violation-ok-legacy-back-compat: Legacy exported type contract (>14d) — renaming breaks consumers
export interface DataSamplingPhase {
  status: 'completed' | 'partial' | 'skipped';
  startedAt: string;
  completedAt?: string;
  /** Tables sampled by the runs that produced this state, cumulative across resumes. */
  sampledTables: number;
  totalTables: number;
}

/**
 * Query generation phase metadata (process tracking)
 * The actual queries are stored as a top-level deliverable
 */
// case-violation-ok-legacy-back-compat: Legacy exported type contract (>14d) — renaming breaks consumers
export interface QueryGenerationPhase {
  startedAt: string;
  completedAt?: string;
  status: 'running' | 'completed' | 'failed';
  queriesGenerated: number;
  tokensUsed: number;
  inputTokens: number;
  outputTokens: number;
  estimatedCost: number;
  errorMessage?: string;
}

/**
 * Sample queries deliverable (product of analysis)
 * Training queries generated from database schemas for AI agents
 */
// case-violation-ok-legacy-back-compat: Legacy exported type contract (>14d) — renaming breaks consumers
export interface SampleQueriesDeliverable {
  generatedAt: string;
  status: 'completed' | 'partial' | 'failed';
  queries: SampleQuery[];
  summary: SampleQueryGenerationSummary;
  modelUsed?: string;
}

// case-violation-ok-legacy-back-compat: Legacy exported type contract (>14d) — renaming breaks consumers
export interface SchemaDefinition {
  name: string;
  tables: TableDefinition[];
  description?: string;
  descriptionIterations: DescriptionIteration[];
  inferredPurpose?: string;
  businessDomains?: string[];
}

// case-violation-ok-legacy-back-compat: Legacy exported type contract (>14d) — renaming breaks consumers
export interface TableDefinition {
  name: string;
  /** Row count. Read from catalog estimates at introspection; the data quality phase replaces it with the exact count. */
  rowCount: number;
  /** The catalog's estimate, kept when the data quality phase replaced `rowCount` with an exact count that differed. */
  rowCountEstimate?: number; // case-violation-ok-legacy-back-compat: added to a camelCase interface; its siblings and the state/config/prompt keys are camelCase
  dependencyLevel?: number;
  dependsOn: ForeignKeyReference[];
  dependents: ForeignKeyReference[];
  columns: ColumnDefinition[];
  /**
   * Indexes that exist on the table in the database, read during introspection and shown to the
   * LLM as key evidence. Absent when they were not read (`analysis.useExistingIndexes: false`, an
   * older state file, or a catalog read that failed); an empty array means the table has none.
   */
  indexes?: AutoDocIndex[];
  description?: string;
  descriptionIterations: DescriptionIteration[];
  userNotes?: string;
  userDescription?: string;
  userApproved?: boolean;
}

// case-violation-ok-legacy-back-compat: Legacy exported type contract (>14d) — renaming breaks consumers
export interface ColumnDefinition {
  name: string;
  dataType: string;
  isNullable: boolean;
  isPrimaryKey: boolean;
  isForeignKey: boolean;
  /** True when the primary key was declared in the database catalog (as opposed to AI-inferred). */
  isCatalogPrimaryKey?: boolean; // case-violation-ok-legacy-back-compat: persisted alongside camelCase siblings in ColumnDefinition
  /** True when the foreign key was declared in the database catalog (as opposed to AI-inferred). */
  isCatalogForeignKey?: boolean; // case-violation-ok-legacy-back-compat: persisted alongside camelCase siblings in ColumnDefinition
  foreignKeyReferences?: ForeignKeyReference;
  /**
   * Declared maximum length, in characters, of a character column. Undefined when unknown or
   * unbounded (varchar(max), PostgreSQL varchar without a length).
   */
  maxLength?: number;
  checkConstraint?: string;
  defaultValue?: string;
  possibleValues?: any[];
  statistics?: ColumnStatistics;
  description?: string;
  descriptionIterations: DescriptionIteration[];
  userDescription?: string;
  userApproved?: boolean;
  /** LLM-driven enum/value-list verdict for this column */
  valueListVerdict?: ValueListVerdict;
}

/**
 * LLM verdict on whether a column represents a finite value list (enum).
 * Persisted on ColumnDefinition for downstream emission into additionalSchemaInfo.
 */
// case-violation-ok-legacy-back-compat: Legacy exported type contract (>14d) — renaming breaks consumers
export interface ValueListVerdict {
  /** Whether the LLM determined this column is an enum */
  isEnum: boolean;
  /** 'List' = closed set, 'ListOrUserEntry' = dropdown that also accepts new values */
  type: 'List' | 'ListOrUserEntry';
  /** LLM confidence 0–1 */
  confidence: number;
  /** The enum values the LLM confirmed */
  values: string[];
  /** LLM reasoning for the verdict */
  reasoning: string;
  /** How the verdict was produced */
  source: 'llm' | 'check_constraint' | 'user_override';
  /** Cardinality snapshot at decision time for audit on re-run */
  cardinalityAtDecision?: { distinct: number; total: number };
  /** ISO timestamp when the verdict was made */
  decidedAt: string;
  /** Which model produced the verdict */
  modelUsed?: string;
}

// case-violation-ok-legacy-back-compat: Legacy exported type contract (>14d) — renaming breaks consumers
export interface ForeignKeyReference {
  schema: string;
  table: string;
  column: string;
  referencedColumn: string;
  /** The constraint this column pair belongs to, when introspected. Groups the columns of a composite key. */
  constraintName?: string;
  /**
   * Declared constraints only: false when the database does not guarantee existing rows satisfy
   * the constraint (SQL Server WITH NOCHECK, PostgreSQL NOT VALID, MySQL engines that do not
   * enforce foreign keys). Undefined when unknown (older state files, discovered keys).
   */
  isTrusted?: boolean; // case-violation-ok-legacy-back-compat: added to a camelCase interface; its siblings and the state/config/prompt keys are camelCase
  /** Declared constraints only: true when the constraint is disabled and checks nothing. */
  isDisabled?: boolean; // case-violation-ok-legacy-back-compat: added to a camelCase interface; its siblings and the state/config/prompt keys are camelCase
}

/**
 * Column statistics merged from both discovery cache and description analysis
 * Replaces separate ColumnStatisticsCache - now embedded in column definitions
 */
// case-violation-ok-legacy-back-compat: Legacy exported type contract (>14d) — renaming breaks consumers
export interface ColumnStatistics {
  // Core statistics (from discovery cache)
  totalRows: number;
  distinctCount: number;
  uniquenessRatio: number; // distinctCount / totalRows
  nullCount: number;
  nullPercentage: number;

  // Data patterns (from discovery cache)
  dataPattern?: 'sequential' | 'guid' | 'composite' | 'natural' | 'unknown';
  sampleValues: any[];
  valueDistribution?: Array<{ value: string | number; frequency: number }>;

  // Data ranges
  min?: any;
  max?: any;
  minValue?: string | number; // Alias for min
  maxValue?: string | number; // Alias for max

  // Numeric statistics
  avg?: number;
  stdDev?: number;
  median?: number;
  percentiles?: {
    p25: number;
    p50: number;
    p75: number;
    p95: number;
  };

  // String statistics
  avgLength?: number;
  maxLength?: number;
  minLength?: number;
  commonPrefixes?: string[];

  // Pattern detection
  formatPattern?: string;
  containsUrls?: boolean;
  containsEmails?: boolean;
  containsPhones?: boolean;

  // Cache metadata
  computedAt?: string;
  queryTimeMs?: number;
}

// case-violation-ok-legacy-back-compat: Legacy exported type contract (>14d) — renaming breaks consumers
export interface DescriptionIteration {
  description: string;
  reasoning: string;
  generatedAt: string;
  modelUsed: string;
  confidence?: number;
  triggeredBy?: 'initial' | 'backpropagation' | 'refinement' | 'dependency_sanity_check' | 'schema_sanity_check' | 'cross_schema_sanity_check' | 'ground_truth' | 'existing_db_description';
  changedFrom?: string;
  /** If true, this description came from user-provided ground truth config */
  isGroundTruth?: boolean;
}

// case-violation-ok-legacy-back-compat: Legacy exported type contract (>14d) — renaming breaks consumers
export interface AnalysisRun {
  runId: string;
  startedAt: string;
  completedAt?: string;
  status: 'in_progress' | 'completed' | 'failed' | 'converged';
  levelsProcessed: number;
  iterationsPerformed: number;
  backpropagationCount: number;
  sanityCheckCount: number;
  converged: boolean;
  convergenceReason?: string;
  modelUsed: string;
  vendor: string;
  temperature: number;
  topP?: number;
  topK?: number;
  totalTokensUsed: number;
  totalInputTokens: number;
  totalOutputTokens: number;
  estimatedCost: number;
  warnings: string[];
  errors: string[];
  processingLog: ProcessingLogEntry[];
  sanityChecks: SanityCheckRecord[];
  resumedFromFile?: string; // Path to the state file this run resumed from
  resumedAt?: string; // Timestamp when this run resumed

  // Granular guardrail tracking
  phaseMetrics?: PhaseMetrics; // Per-phase token and cost tracking
  iterationMetrics?: IterationMetrics[]; // Per-iteration tracking
  guardrailsEnforced?: GuardrailEnforcement; // Info about guardrails that triggered
}

/**
 * Per-phase token and cost metrics for granular guardrail enforcement
 */
// case-violation-ok-legacy-back-compat: Legacy exported type contract (>14d) — renaming breaks consumers
export interface PhaseMetrics {
  discovery?: PhaseMetric;     // Discovery phase
  analysis?: PhaseMetric;      // Main analysis phase
  sanityChecks?: PhaseMetric;  // Sanity checks phase
}

// case-violation-ok-legacy-back-compat: Legacy exported type contract (>14d) — renaming breaks consumers
export interface PhaseMetric {
  startedAt: string;
  completedAt?: string;
  tokensUsed: number;
  inputTokens: number;
  outputTokens: number;
  estimatedCost: number;
  warned?: boolean;      // Did this phase trigger a token warning?
  exceeded?: boolean;    // Did this phase exceed its hard limit?
}

/**
 * Per-iteration metrics for detecting iteration-level resource exhaustion
 */
// case-violation-ok-legacy-back-compat: Legacy exported type contract (>14d) — renaming breaks consumers
export interface IterationMetrics {
  iterationNumber: number;
  startedAt: string;
  completedAt?: string;
  tokensUsed: number;
  inputTokens: number;
  outputTokens: number;
  estimatedCost: number;
  duration: number; // milliseconds
  warned?: boolean;  // Did this iteration trigger a warning?
}

/**
 * Information about guardrails that were enforced or triggered
 */
// case-violation-ok-legacy-back-compat: Legacy exported type contract (>14d) — renaming breaks consumers
export interface GuardrailEnforcement {
  exceedances: GuardrailExceeded[];  // Which limits were exceeded
  warnings: GuardrailWarning[];      // Which warnings were triggered
  stoppedDueToGuardrails?: boolean;  // Was execution stopped due to guardrails?
  stoppedReason?: string;            // Reason for stopping
}

// case-violation-ok-legacy-back-compat: Legacy exported type contract (>14d) — renaming breaks consumers
export interface GuardrailExceeded {
  type: 'tokens_per_run' | 'tokens_per_phase' | 'tokens_per_iteration' | 'duration' | 'cost' | 'iteration_duration';
  phase?: string;                    // Phase name if phase-specific
  iteration?: number;                // Iteration number if iteration-specific
  limit: number;
  actual: number;
  unit: string;                      // 'tokens', 'seconds', 'dollars', etc.
}

// case-violation-ok-legacy-back-compat: Legacy exported type contract (>14d) — renaming breaks consumers
export interface GuardrailWarning {
  type: string;                      // Type of warning
  phase?: string;                    // Phase name if phase-specific
  iteration?: number;                // Iteration number if iteration-specific
  percentage: number;                // How close to limit (0-100)
  message: string;
}

// case-violation-ok-legacy-back-compat: Legacy exported type contract (>14d) — renaming breaks consumers
export interface ProcessingLogEntry {
  timestamp: string;
  level: number;
  schema: string;
  table: string;
  action: 'analyze' | 'backpropagate' | 'dependency_sanity_check' | 'schema_sanity_check' | 'cross_schema_sanity_check';
  result: 'success' | 'changed' | 'unchanged' | 'error';
  message?: string;
  tokensUsed?: number;
  promptInput?: string;
  promptOutput?: string;
  inputTokens?: number;
  outputTokens?: number;
  semanticComparison?: {
    tableMateriallyChanged: boolean;
    tableChangeReasoning: string;
    columnChanges: Array<{
      columnName: string;
      materiallyChanged: boolean;
      changeReasoning: string;
    }>;
  };
}

// case-violation-ok-legacy-back-compat: Legacy exported type contract (>14d) — renaming breaks consumers
export interface SanityCheckRecord {
  timestamp: string;
  checkType: 'dependency_level' | 'schema_level' | 'cross_schema';
  scope: string; // e.g., "level 2", "AssociationDemo schema", "all schemas"
  hasMaterialIssues: boolean;
  issuesFound: number;
  tablesAffected: string[];
  result: 'no_issues' | 'issues_corrected' | 'issues_flagged';
  tokensUsed: number;
  promptInput?: string;
  promptOutput?: string;
}

/**
 * DEPRECATED: ColumnStatisticsCache is no longer used
 * Statistics are now embedded directly in ColumnDefinition.statistics
 * This type remains for backward compatibility with old state files
 */
// case-violation-ok-legacy-back-compat: Legacy exported type contract (>14d) — renaming breaks consumers
export interface ColumnStatisticsCache {
  computedAt: string;
  totalSchemas: number;
  totalTables: number;
  totalColumns: number;
  tables: Record<string, TableStatisticsEntry>; // Key: "schema.table"
}

/**
 * DEPRECATED: TableStatisticsEntry is no longer used
 * This type remains for backward compatibility with old state files
 */
// case-violation-ok-legacy-back-compat: Legacy exported type contract (>14d) — renaming breaks consumers
export interface TableStatisticsEntry {
  schemaName: string;
  tableName: string;
  totalRows: number;
  columns: CachedColumnStats[];
}
