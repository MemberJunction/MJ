/**
 * EnumCandidateGate — deterministic pre-filter for enum/value-list detection.
 *
 * Evaluates column metadata and statistics to decide whether a column should be
 * presented to the LLM as a potential enum. Only string-typed, low-cardinality
 * columns with short max-length pass the gate.
 *
 * The gate intentionally errs on the side of exclusion: false negatives
 * (missing a real enum) are far cheaper than false positives (locking a
 * free-text field to a dropdown).
 */

import { ColumnDefinition, ColumnStatistics } from '../types/state.js';
import { EnumCandidateContext } from '../types/analysis.js';

/** Configuration knobs for the pre-filter gates */
export interface EnumGateConfig {
  /** Maximum column declared length to consider (default 50) */
  MaxColumnLength: number;
  /** Upper bound on distinct values (default 50) */
  MaxDistinctValues: number;
  /** Minimum total rows before applying cardinality ratio (default 50) */
  MinTotalRows: number;
  /** Maximum cardinality ratio (distinct / total) to pass (default 0.05) */
  MaxCardinalityRatio: number;
  /** Regex patterns for column names to always exclude */
  ExcludeColumnNamePatterns: RegExp[];
  /**
   * Treat spellings that differ only by letter case or surrounding whitespace ('Active',
   * 'ACTIVE', 'Active ') as one value, kept in its most frequent spelling (default false).
   * Turned on by the data quality phase's CaseWhitespaceVariants check.
   */
  FoldSpellingVariants: boolean;
}

/** Result returned when a column passes the gate */
export interface EnumCandidate {
  ColumnName: string;
  Values: string[];
  DistinctCount: number;
  TotalRows: number;
  CardinalityRatio: number;
  dataType: string;  // case-violation-ok-legacy-back-compat: the old name is also read off a value typed `any`, where a rename would compile and silently return undefined
  MaxLength?: number;
}

const DEFAULT_CONFIG: EnumGateConfig = {
  MaxColumnLength: 50,
  MaxDistinctValues: 50,
  MinTotalRows: 50,
  MaxCardinalityRatio: 0.05,
  ExcludeColumnNamePatterns: [
    /Notes?$/i,
    /Description$/i,
    /Comment$/i,
    /Address/i,
    // MJ's own system columns: their domain is defined by MJ, not by whatever a sample holds.
    /^__mj_/i,
    // Audit columns naming who wrote the row (e.g. CreatedBy, cst_add_user): a list of users, not a closed set.
    /(^|_)(add|change|changed|create|created|modify|modified|update|updated|delete|deleted|insert|inserted)_?(user|usr|by|login)$/i,
  ],
  FoldSpellingVariants: false,
};

/** Value shapes that make a column a poor closed list even when its cardinality is low. */
const VALUE_SHAPES_NOT_ENUM: RegExp[] = [
  /^(19|20)\d{2}$/, // years
  /^\{?[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\}?$/i, // GUIDs
  /^\d{4}-\d{2}-\d{2}([ T].*)?$/, // ISO dates and timestamps
];

/** Set of data-type base names eligible for enum detection (string types) */
const STRING_TYPES = new Set([
  'char', 'nchar', 'varchar', 'nvarchar',
  'character', 'character varying',
]);

/** Data patterns that indicate key-shaped columns — always excluded */
const EXCLUDED_PATTERNS = new Set<string>(['sequential', 'guid', 'composite']);

export class EnumCandidateGate {
  private readonly config: EnumGateConfig;

  constructor(config?: Partial<EnumGateConfig>) {
    this.config = { ...DEFAULT_CONFIG, ...config };
  }

  /**
   * Evaluate all columns of a table and return candidates that pass every gate.
   */
  public EvaluateTable(
    columns: ColumnDefinition[],
    tableRowCount: number
  ): EnumCandidateContext[] {
    const candidates: EnumCandidateContext[] = [];
    for (const col of columns) {
      const candidate = this.EvaluateColumn(col, tableRowCount);
      if (candidate) {
        candidates.push(candidate);
      }
    }
    return candidates;
  }

  /** @deprecated Use {@link EvaluateTable}. */
  public evaluateTable(
    columns: ColumnDefinition[],
    tableRowCount: number
  ): EnumCandidateContext[] {
    return this.EvaluateTable(columns, tableRowCount);
  }

  /**
   * Evaluate a single column against all deterministic gates.
   * Returns an EnumCandidateContext if the column passes, or null if it doesn't.
   */
  public EvaluateColumn(
    column: ColumnDefinition,
    tableRowCount: number
  ): EnumCandidateContext | null {
    if (!this.passesDataTypeGate(column.dataType)) return null;
    if (!this.passesColumnLengthGate(column)) return null;
    if (!this.passesNameExclusionGate(column.name)) return null;
    if (!this.passesKeyGate(column)) return null;
    if (!this.passesPatternGate(column.statistics)) return null;

    const stats = column.statistics;
    if (!stats) return null;

    if (!this.passesDistinctCountGate(stats.distinctCount)) return null;
    if (!this.passesCardinalityGate(stats, tableRowCount)) return null;

    const { Values: values, Folded: folded } = this.extractValues(stats);
    if (values.length < 2) return null;
    if (!this.passesValueShapeGate(values)) return null;

    return {
      columnName: column.name,
      values,
      distinctCount: stats.distinctCount,
      totalRows: tableRowCount,
      cardinalityRatio: tableRowCount > 0 ? stats.distinctCount / tableRowCount : 1,
      dataType: column.dataType,
      maxLength: this.declaredLength(column) ?? undefined,
      ...(folded > 0 ? { variantsFolded: folded } : {}),
    };
  }

  /**
   * Checks an LLM value-list verdict against the data. The verdict counts only for a column that
   * passes every gate here, and its values are cut down to the ones observed in that column, so a
   * value the model invented never reaches the output. Returns the values to keep, or null when
   * the verdict should be dropped (not a candidate, or fewer than two observed values remain).
   */
  public FilterVerdictValues(
    column: ColumnDefinition,
    tableRowCount: number,
    verdictValues: string[]
  ): string[] | null {
    const candidate = this.EvaluateColumn(column, tableRowCount);
    if (!candidate) return null;
    if (!this.config.FoldSpellingVariants) {
      const observed = new Set(candidate.values);
      const kept = verdictValues.filter(v => observed.has(v));
      return kept.length >= 2 ? kept : null;
    }
    // Match on the folded spelling and return the observed (canonical) one, once.
    const canonical = new Map(candidate.values.map(v => [foldSpelling(v), v]));
    const kept: string[] = [];
    for (const v of verdictValues) {
      const match = canonical.get(foldSpelling(v));
      if (match !== undefined && !kept.includes(match)) kept.push(match);
    }
    return kept.length >= 2 ? kept : null;
  }

  /** @deprecated Use {@link EvaluateColumn}. */
  public evaluateColumn(
    column: ColumnDefinition,
    tableRowCount: number
  ): EnumCandidateContext | null {
    return this.EvaluateColumn(column, tableRowCount);
  }

  // ─── Individual Gates ─────────────────────────────────────────────

  /**
   * Gate: column must be a string-family type.
   */
  private passesDataTypeGate(dataType: string): boolean {
    const baseType = this.parseBaseType(dataType);
    // 'text' is allowed only if it's length-bounded (handled by length gate)
    return STRING_TYPES.has(baseType) || baseType === 'text';
  }

  /**
   * Gate: declared column length must be ≤ maxColumnLength.
   * Unbounded text/varchar(max) is excluded.
   *
   * The drivers report the bare type name (`varchar`, `nvarchar`) with the length in
   * `column.maxLength`, so the length comes from there when the type string carries none.
   * Reading only the type string made every varchar/nvarchar column look unbounded, so no
   * string column was ever a candidate.
   */
  private passesColumnLengthGate(column: ColumnDefinition): boolean {
    const baseType = this.parseBaseType(column.dataType);
    const length = this.declaredLength(column);

    // Unbounded text type — exclude
    if (baseType === 'text' && length === null) return false;
    // varchar(max) / nvarchar(max) — exclude
    if (length === null && (baseType === 'varchar' || baseType === 'nvarchar')) return false;
    // Length known and exceeds limit
    if (length !== null && length > this.config.MaxColumnLength) return false;

    return true;
  }

  /**
   * Gate: column name must not match any exclusion pattern.
   */
  private passesNameExclusionGate(columnName: string): boolean {
    return !this.config.ExcludeColumnNamePatterns.some(pattern => pattern.test(columnName));
  }

  /**
   * Gate: primary keys and foreign keys are not enum candidates.
   */
  private passesKeyGate(column: ColumnDefinition): boolean {
    return !column.isPrimaryKey && !column.isForeignKey;
  }

  /**
   * Gate: exclude key-shaped data patterns (sequential, guid, composite).
   */
  private passesPatternGate(stats: ColumnStatistics | undefined): boolean {
    if (!stats?.dataPattern) return true;
    return !EXCLUDED_PATTERNS.has(stats.dataPattern);
  }

  /**
   * Gate: the observed values must not all be years, GUIDs or dates. A year column grows every
   * year, and GUIDs and dates are keys or timestamps, so none of them is a closed set.
   */
  private passesValueShapeGate(values: string[]): boolean {
    return !VALUE_SHAPES_NOT_ENUM.some(shape => values.every(v => shape.test(v)));
  }

  /**
   * Gate: distinct count must be ≥ 2 and ≤ maxDistinctValues.
   */
  private passesDistinctCountGate(distinctCount: number): boolean {
    return distinctCount >= 2 && distinctCount <= this.config.MaxDistinctValues;
  }

  /**
   * Gate: cardinality ratio must be ≤ threshold, unless the table is small.
   * For small tables (< minTotalRows), the ratio gate is skipped to avoid
   * false positives from low-volume data.
   */
  private passesCardinalityGate(
    stats: ColumnStatistics,
    tableRowCount: number
  ): boolean {
    // Small tables bypass the ratio gate — LLM decides
    if (tableRowCount < this.config.MinTotalRows) return true;

    const ratio = tableRowCount > 0 ? stats.distinctCount / tableRowCount : 1;
    return ratio <= this.config.MaxCardinalityRatio;
  }

  // ─── Helpers ──────────────────────────────────────────────────────

  /**
   * Extract the base SQL type name, lowercased, without length/precision.
   * e.g. "nvarchar(50)" → "nvarchar", "CHARACTER VARYING" → "character varying"
   */
  private parseBaseType(dataType: string): string {
    // Remove parenthetical (length/precision)
    const base = dataType.replace(/\(.*\)/, '').trim().toLowerCase();
    return base;
  }

  /** The declared length: from the type string when it carries one, else from the driver's maxLength. */
  private declaredLength(column: ColumnDefinition): number | null {
    return this.parseDeclaredLength(column.dataType) ?? column.maxLength ?? null;
  }

  /**
   * Parse the declared length from a type string.
   * Returns null for unbounded types or types without length.
   * e.g. "varchar(50)" → 50, "nvarchar(max)" → null, "text" → null
   */
  private parseDeclaredLength(dataType: string): number | null {
    const match = dataType.match(/\((\d+|max)\)/i);
    if (!match) return null;
    if (match[1].toLowerCase() === 'max') return null;
    return parseInt(match[1], 10);
  }

  /**
   * Extract distinct string values from column statistics.
   * Trims whitespace, drops empty strings and null-like sentinels.
   */
  private extractValues(stats: ColumnStatistics): { Values: string[]; Folded: number } {
    const rawValues = this.collectRawValues(stats);
    return this.normalizeValues(rawValues);
  }

  /**
   * Collect raw string values from valueDistribution or sampleValues.
   */
  private collectRawValues(stats: ColumnStatistics): string[] {
    // Prefer valueDistribution — it's comprehensive
    if (stats.valueDistribution && stats.valueDistribution.length > 0) {
      return stats.valueDistribution
        .map(v => String(v.value))
        .filter(v => v !== 'null' && v !== 'undefined');
    }
    // Fallback to sampleValues
    if (stats.sampleValues && stats.sampleValues.length > 0) {
      return stats.sampleValues
        .filter((v): v is string | number => v !== null && v !== undefined)
        .map(v => String(v));
    }
    return [];
  }

  /**
   * Trim whitespace, drop empty strings and null-like sentinels. Case is kept as written unless
   * `FoldSpellingVariants` is on; then spellings that differ only by case collapse into the first
   * one seen, which is the most frequent because values arrive in frequency order.
   */
  private normalizeValues(values: string[] | undefined): { Values: string[]; Folded: number } {
    if (!Array.isArray(values)) return { Values: [], Folded: 0 };
    const NULL_SENTINELS = new Set(['', 'NULL', 'null', 'N/A', 'n/a', '-', '--']);
    const seen = new Set<string>();
    const seenFolded = new Set<string>();
    const result: string[] = [];
    let folded = 0;

    for (const raw of values) {
      if (typeof raw !== 'string') continue;
      const trimmed = raw.trim();
      if (NULL_SENTINELS.has(trimmed)) continue;
      if (seen.has(trimmed)) {
        // Differs from an earlier value only by surrounding whitespace.
        if (this.config.FoldSpellingVariants && raw !== trimmed) folded++;
        continue;
      }
      seen.add(trimmed);
      if (this.config.FoldSpellingVariants) {
        const key = foldSpelling(trimmed);
        if (seenFolded.has(key)) {
          folded++;
          continue;
        }
        seenFolded.add(key);
      }
      result.push(trimmed);
    }

    return { Values: result, Folded: folded };
  }
}

/** The key two spellings share when they differ only by letter case or surrounding whitespace. */
function foldSpelling(value: string): string {
  return value.trim().toLowerCase();
}
