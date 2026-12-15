/**
 * Analysis-related types for DBAutoDoc
 */

import { TableDefinition } from './state.js';

// case-violation-ok-legacy-back-compat: Legacy exported type contract (>14d) — renaming breaks consumers
export interface DependencyGraph {
  nodes: Map<string, TableNode>;
  levels: TableNode[][];
}

// case-violation-ok-legacy-back-compat: Legacy exported type contract (>14d) — renaming breaks consumers
export interface TableNode {
  schema: string;
  table: string;
  fullName: string;
  dependsOn: TableNode[];
  dependents: TableNode[];
  level: number;
  tableDefinition?: TableDefinition;
}

// case-violation-ok-legacy-back-compat: Legacy exported type contract (>14d) — renaming breaks consumers
export interface BackpropagationTrigger {
  sourceTable: string;
  targetTable: string;
  insight: string;
  confidence: number;
}

// case-violation-ok-legacy-back-compat: Legacy exported type contract (>14d) — renaming breaks consumers
export interface ConvergenceResult {
  converged: boolean;
  reason: string;
  iterationsPerformed: number;
  suggestions?: string[];
}

// case-violation-ok-legacy-back-compat: Legacy exported type contract (>14d) — renaming breaks consumers
export interface AnalysisMetrics {
  tablesAnalyzed: number;
  columnsAnalyzed: number;
  totalTokensUsed: number;
  totalInputTokens: number;
  totalOutputTokens: number;
  totalCost: number;
  averageConfidence: number;
  lowConfidenceCount: number;
  backpropagationCount: number;
  iterationCount: number;
}

// case-violation-ok-legacy-back-compat: Legacy exported type contract (>14d) — renaming breaks consumers
export interface TableAnalysisContext {
  schema: string;
  table: string;
  rowCount: number;
  /** The table's level in the dependency graph (0 = depends on nothing). */
  dependencyLevel?: number; // case-violation-ok-legacy-back-compat: added to a camelCase interface; its siblings and the state/config/prompt keys are camelCase
  columns: any[];
  dependsOn: any[];
  dependents: any[];
  sampleData: any[];
  parentDescriptions?: ParentTableDescription[];
  userNotes?: string;
  seedContext?: any;
  allTables?: Array<{ schema: string; name: string }>;
  /** Ground truth for this table from config — AI must align with this */
  groundTruth?: TableGroundTruthContext;
  /** Cross-table FK candidate stats from discovery phase — helps LLM make better FK decisions */
  fkCandidateStats?: Array<{ sourceColumn: string; targetSchema: string; targetTable: string; targetColumn: string; valueOverlap: number; cardinalityRatio: number; confidence: number }>;
  /** Enum candidate evidence per column — columns that passed the deterministic pre-filter */
  enumCandidates?: EnumCandidateContext[];
  /** Existing indexes on the table, one formatted line each (see FormatIndexHint) — evidence for keys */
  existingIndexes?: string[];
  /** Data quality facts about the table and its relationships, one sentence each. */
  dataQuality?: string[]; // case-violation-ok-legacy-back-compat: added to a camelCase interface; its siblings and the state/config/prompt keys are camelCase
  /** True when any column, table, or relationship quality finding exists for this table. */
  hasDataQuality?: boolean; // case-violation-ok-legacy-back-compat: added to a camelCase interface; its siblings and the state/config/prompt keys are camelCase
}

/**
 * Pre-filter result for a single column identified as a potential enum.
 * Injected into the table-analysis prompt so the LLM can make a verdict.
 */
// case-violation-ok-legacy-back-compat: Legacy exported type contract (>14d) — renaming breaks consumers
export interface EnumCandidateContext {
  columnName: string;
  values: string[];
  distinctCount: number;
  totalRows: number;
  cardinalityRatio: number;
  dataType: string;
  maxLength?: number;
  /** Spellings that differed only by case or surrounding whitespace and were folded into one value. */
  variantsFolded?: number; // case-violation-ok-legacy-back-compat: added to a camelCase interface; its siblings and the state/config/prompt keys are camelCase
}

// case-violation-ok-legacy-back-compat: Legacy exported type contract (>14d) — renaming breaks consumers
export interface TableGroundTruthContext {
  tableDescription?: string;
  tableNotes?: string;
  businessDomain?: string;
  columnDescriptions?: Record<string, string>;
  columnNotes?: Record<string, string>;
}

// case-violation-ok-legacy-back-compat: Legacy exported type contract (>14d) — renaming breaks consumers
export interface ParentTableDescription {
  schema: string;
  table: string;
  description: string;
}

// case-violation-ok-legacy-back-compat: Legacy exported type contract (>14d) — renaming breaks consumers
export interface AnalysisResult {
  success: boolean;
  tableDescription?: string;
  reasoning?: string;
  confidence?: number;
  columnDescriptions?: ColumnDescriptionResult[];
  inferredBusinessDomain?: string;
  errorMessage?: string;
  tokensUsed: number;
}

// case-violation-ok-legacy-back-compat: Legacy exported type contract (>14d) — renaming breaks consumers
export interface ColumnDescriptionResult {
  columnName: string;
  description: string;
  reasoning: string;
  /** Optional enum/value-list verdict from LLM analysis */
  valueList?: ValueListResult;
}

/**
 * LLM's assessment of whether a column is an enum/value-list.
 * Returned as part of the table-analysis prompt response.
 */
// case-violation-ok-legacy-back-compat: Legacy exported type contract (>14d) — renaming breaks consumers
export interface ValueListResult {
  isEnum: boolean;
  type: 'List' | 'ListOrUserEntry';
  confidence: number;
  values: string[];
  reasoning: string;
}
