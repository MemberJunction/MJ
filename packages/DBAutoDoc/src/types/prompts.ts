/**
 * Prompt-related types for DBAutoDoc
 */

// case-violation-ok-legacy-back-compat: Legacy exported type contract (>14d) — renaming breaks consumers
export interface PromptExecutionResult<T> {
  success: boolean;
  result?: T;
  errorMessage?: string;
  tokensUsed: number;
  cost?: number;
  promptInput?: string;
  promptOutput?: string;
  inputTokens?: number;
  outputTokens?: number;
  guardrailExceeded?: boolean;
}

// case-violation-ok-legacy-back-compat: Legacy exported type contract (>14d) — renaming breaks consumers
export interface TableAnalysisPromptResult {
  tableDescription: string;
  reasoning: string;
  confidence: number;
  columnDescriptions: ColumnDescriptionPromptResult[];
  foreignKeys?: ForeignKeyPromptResult[];
  /** LLM-proposed primary key for this table */
  primaryKey?: PrimaryKeyPromptResult;
  inferredBusinessDomain?: string;
  parentTableInsights?: ParentTableInsight[];
}

/** LLM-proposed primary key — must pass deterministic eligibility check before acceptance */
// case-violation-ok-legacy-back-compat: Legacy exported type contract (>14d) — renaming breaks consumers
export interface PrimaryKeyPromptResult {
  /** Column name(s) that form the primary key. Use array for composite keys. */
  columns: string[];
  confidence: number;
  reasoning: string;
}

// case-violation-ok-legacy-back-compat: Legacy exported type contract (>14d) — renaming breaks consumers
export interface ForeignKeyPromptResult {
  columnName: string;
  referencesSchema: string;
  referencesTable: string;
  referencesColumn: string;
  confidence: number;
}

/** Result from per-table FK pruning pass — proposes which FKs to remove */
// case-violation-ok-legacy-back-compat: Legacy exported type contract (>14d) — renaming breaks consumers
export interface FKPruningProposal {
  index: number;
  action: 'remove';
  reasoning: string;
}

/** Result from holistic FK pruning pass — final decision on proposed removals */
// case-violation-ok-legacy-back-compat: Legacy exported type contract (>14d) — renaming breaks consumers
export interface FKPruningFinalDecision {
  index: number;
  action: 'remove' | 'keep';
  reasoning: string;
}

// case-violation-ok-legacy-back-compat: Legacy exported type contract (>14d) — renaming breaks consumers
export interface ParentTableInsight {
  parentTable: string;  // "schema.table" format
  insight: string;
  confidence: number;
}

// case-violation-ok-legacy-back-compat: Legacy exported type contract (>14d) — renaming breaks consumers
export interface ColumnDescriptionPromptResult {
  columnName: string;
  description: string;
  reasoning: string;
  /** Optional enum/value-list verdict — present only for columns flagged as enum candidates */
  valueList?: {
    isEnum: boolean;
    type: 'List' | 'ListOrUserEntry';
    confidence: number;
    values: string[];
    reasoning: string;
  };
}

// case-violation-ok-legacy-back-compat: Legacy exported type contract (>14d) — renaming breaks consumers
export interface BackpropagationPromptResult {
  needsRevision: boolean;
  revisedDescription?: string;
  reasoning: string;
  confidence: number;
}

// case-violation-ok-legacy-back-compat: Legacy exported type contract (>14d) — renaming breaks consumers
export interface SchemaSanityCheckPromptResult {
  schemaDescription: string;
  inconsistencies: string[];
  suggestions: string[];
}

// case-violation-ok-legacy-back-compat: Legacy exported type contract (>14d) — renaming breaks consumers
export interface CrossSchemaSanityCheckPromptResult {
  insights: string[];
  globalPatterns: string[];
  suggestions: string[];
}

// case-violation-ok-legacy-back-compat: Legacy exported type contract (>14d) — renaming breaks consumers
export interface ConvergenceCheckPromptResult {
  hasConverged: boolean;
  reasoning: string;
  recommendedActions: string[];
}

// case-violation-ok-legacy-back-compat: Legacy exported type contract (>14d) — renaming breaks consumers
export interface SemanticComparisonPromptResult {
  tableMateriallyChanged: boolean;
  tableChangeReasoning: string;
  columnChanges: ColumnChangeResult[];
}

// case-violation-ok-legacy-back-compat: Legacy exported type contract (>14d) — renaming breaks consumers
export interface ColumnChangeResult {
  columnName: string;
  materiallyChanged: boolean;
  changeReasoning: string;
}

// Dependency-Level Sanity Check Types
// case-violation-ok-legacy-back-compat: Legacy exported type contract (>14d) — renaming breaks consumers
export interface DependencyLevelSanityCheckResult {
  hasMaterialIssues: boolean;
  overallAssessment: string;
  tableIssues: TableIssue[];
  crossTableObservations: CrossTableObservation[];
}

// case-violation-ok-legacy-back-compat: Legacy exported type contract (>14d) — renaming breaks consumers
export interface TableIssue {
  tableName: string;
  issueType: 'description' | 'business_purpose' | 'relationships' | 'terminology';
  severity: 'high' | 'medium' | 'low';
  description: string;
  suggestedFix: string;
}

// case-violation-ok-legacy-back-compat: Legacy exported type contract (>14d) — renaming breaks consumers
export interface CrossTableObservation {
  tables: string[];
  observation: string;
  impact: string;
  recommendation: string;
}

// Schema-Level Sanity Check Types
// case-violation-ok-legacy-back-compat: Legacy exported type contract (>14d) — renaming breaks consumers
export interface SchemaLevelSanityCheckResult {
  hasMaterialIssues: boolean;
  schemaCoherence: 'excellent' | 'good' | 'fair' | 'poor';
  overallAssessment: string;
  schemaLevelIssues: SchemaLevelIssue[];
  tableIssues: TableIssue[];
  architecturalPatterns: ArchitecturalPattern[];
  businessDomainSuggestions: BusinessDomainSuggestion[];
}

// case-violation-ok-legacy-back-compat: Legacy exported type contract (>14d) — renaming breaks consumers
export interface SchemaLevelIssue {
  issueType: 'consistency' | 'relationships' | 'business_domain' | 'naming' | 'architecture' | 'missing_pattern';
  severity: 'high' | 'medium' | 'low';
  description: string;
  affectedTables: string[];
  suggestedSchemaDescription?: string;
}

// case-violation-ok-legacy-back-compat: Legacy exported type contract (>14d) — renaming breaks consumers
export interface ArchitecturalPattern {
  pattern: 'audit_trail' | 'configuration' | 'lookup' | 'transaction' | 'versioning' | 'soft_delete' | 'hierarchy';
  tables: string[];
  description: string;
}

// case-violation-ok-legacy-back-compat: Legacy exported type contract (>14d) — renaming breaks consumers
export interface BusinessDomainSuggestion {
  suggestedDomain: string;
  reasoning: string;
  confidence: 'high' | 'medium' | 'low';
}

// Cross-Schema Sanity Check Types
// case-violation-ok-legacy-back-compat: Legacy exported type contract (>14d) — renaming breaks consumers
export interface CrossSchemaSanityCheckResult {
  hasMaterialIssues: boolean;
  overallConsistency: 'excellent' | 'good' | 'fair' | 'poor';
  overallAssessment: string;
  crossSchemaIssues: CrossSchemaIssue[];
  terminologyConflicts: TerminologyConflict[];
  schemaIssues: SchemaIssue[];
  databaseLevelObservations: DatabaseLevelObservation[];
}

// case-violation-ok-legacy-back-compat: Legacy exported type contract (>14d) — renaming breaks consumers
export interface CrossSchemaIssue {
  issueType: 'terminology' | 'shared_tables' | 'relationships' | 'business_domains' | 'naming' | 'duplication';
  severity: 'high' | 'medium' | 'low';
  description: string;
  affectedSchemas: string[];
  affectedTables: Array<{ schema: string; table: string }>;
  suggestedResolution: string;
}

// case-violation-ok-legacy-back-compat: Legacy exported type contract (>14d) — renaming breaks consumers
export interface TerminologyConflict {
  term: string;
  usages: Array<{
    schema: string;
    table: string;
    meaning: string;
  }>;
  recommendedStandardization: string;
}

// case-violation-ok-legacy-back-compat: Legacy exported type contract (>14d) — renaming breaks consumers
export interface SchemaIssue {
  schemaName: string;
  issueType: 'description' | 'business_domain' | 'relationships';
  description: string;
  suggestedFix: string;
}

// case-violation-ok-legacy-back-compat: Legacy exported type contract (>14d) — renaming breaks consumers
export interface DatabaseLevelObservation {
  observation: string;
  impact: string;
  recommendation: string;
}

// case-violation-ok-legacy-back-compat: Legacy exported type contract (>14d) — renaming breaks consumers
export interface PKPruningProposal {
  index: number;
  action: "keep" | "remove";
  reasoning: string;
}

