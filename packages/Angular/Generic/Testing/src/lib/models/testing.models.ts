import type { InspectableRunEntity } from '@memberjunction/testing-engine-base';

/**
 * Normalizes a `MJ: Test Runs.TargetType` value (including eval-driver literals like
 * `'AI Agent'` / `'AI Prompt'`) into the entity name accepted by Run Tape Viewer and
 * Test Promotion Dialog.
 */
export function ResolveInspectableRunEntity(targetType: string | null | undefined): InspectableRunEntity | null {
  if (!targetType) {
    return null;
  }
  const normalized = targetType.trim().toLowerCase();
  if (normalized === 'mj: ai agent runs' || normalized === 'ai agent run' || normalized === 'agent' || normalized === 'ai agent') {
    return 'MJ: AI Agent Runs';
  }
  if (normalized === 'mj: ai prompt runs' || normalized === 'ai prompt run' || normalized === 'prompt' || normalized === 'ai prompt') {
    return 'MJ: AI Prompt Runs';
  }
  return null;
}

/**
 * Testing Framework Models
 * Shared interfaces and types for the testing framework
 */

/**
 * Represents a tag applied to a test run or test suite run.
 * Tags are stored as JSON arrays in the database.
 */
export interface TestTag {
  /** The tag value (e.g., "Opus 4.5", "GPT-4", "Production Config") */
  value: string;
  /** Optional category for grouping tags (e.g., "Model", "Environment", "Version") */
  category?: string;
  /** Optional color for display purposes (hex code) */
  color?: string;
}

/**
 * Helper functions for working with Tags JSON
 */
export class TagsHelper {
  /**
   * Parse tags from JSON string
   * @param tagsJson JSON string containing tags array
   * @returns Array of tag strings or TestTag objects
   */
  static ParseTags(tagsJson: string | null | undefined): string[] {
    if (!tagsJson) return [];
    try {
      const parsed = JSON.parse(tagsJson);
      if (Array.isArray(parsed)) {
        return parsed.map(tag => typeof tag === 'string' ? tag : tag.value || String(tag));
      }
      return [];
    } catch {
      return [];
    }
  }

  /** @deprecated Use {@link ParseTags}. */
  static parseTags(tagsJson: string | null | undefined): string[] {
    return this.ParseTags(tagsJson);
  }

  /**
   * Parse tags as full TestTag objects
   * @param tagsJson JSON string containing tags array
   * @returns Array of TestTag objects
   */
  static ParseTagObjects(tagsJson: string | null | undefined): TestTag[] {
    if (!tagsJson) return [];
    try {
      const parsed = JSON.parse(tagsJson);
      if (Array.isArray(parsed)) {
        return parsed.map(tag => {
          if (typeof tag === 'string') {
            return { value: tag };
          }
          return tag as TestTag;
        });
      }
      return [];
    } catch {
      return [];
    }
  }

  /** @deprecated Use {@link ParseTagObjects}. */
  static parseTagObjects(tagsJson: string | null | undefined): TestTag[] {
    return this.ParseTagObjects(tagsJson);
  }

  /**
   * Convert tags array to JSON string for storage
   * @param tags Array of tag strings or TestTag objects
   * @returns JSON string
   */
  static ToJson(tags: (string | TestTag)[]): string {
    const normalized = tags.map(tag => typeof tag === 'string' ? tag : tag.value);
    return JSON.stringify(normalized);
  }

  /** @deprecated Use {@link ToJson}. */
  static toJson(tags: (string | TestTag)[]): string {
    return this.ToJson(tags);
  }

  /**
   * Add a tag to an existing tags JSON string
   * @param tagsJson Existing tags JSON
   * @param newTag Tag to add
   * @returns Updated JSON string
   */
  static AddTag(tagsJson: string | null | undefined, newTag: string): string {
    const tags = this.ParseTags(tagsJson);
    if (!tags.includes(newTag)) {
      tags.push(newTag);
    }
    return JSON.stringify(tags);
  }

  /** @deprecated Use {@link AddTag}. */
  static addTag(tagsJson: string | null | undefined, newTag: string): string {
    return this.AddTag(tagsJson, newTag);
  }

  /**
   * Remove a tag from an existing tags JSON string
   * @param tagsJson Existing tags JSON
   * @param tagToRemove Tag to remove
   * @returns Updated JSON string
   */
  static RemoveTag(tagsJson: string | null | undefined, tagToRemove: string): string {
    const tags = this.ParseTags(tagsJson).filter(t => t !== tagToRemove);
    return JSON.stringify(tags);
  }

  /** @deprecated Use {@link RemoveTag}. */
  static removeTag(tagsJson: string | null | undefined, tagToRemove: string): string {
    return this.RemoveTag(tagsJson, tagToRemove);
  }

  /**
   * Get unique tags from multiple test runs
   * @param tagsJsonArray Array of tags JSON strings
   * @returns Unique sorted tags
   */
  static GetUniqueTags(tagsJsonArray: (string | null | undefined)[]): string[] {
    const allTags = new Set<string>();
    for (const tagsJson of tagsJsonArray) {
      this.ParseTags(tagsJson).forEach(tag => allTags.add(tag));
    }
    return Array.from(allTags).sort();
  }

  /** @deprecated Use {@link GetUniqueTags}. */
  static getUniqueTags(tagsJsonArray: (string | null | undefined)[]): string[] {
    return this.GetUniqueTags(tagsJsonArray);
  }
}

/**
 * Analytics data point for charting
 */
export interface TestRunDataPoint {
  date: Date;
  passRate: number;
  totalTests: number;
  passedTests: number;
  failedTests: number;
  avgDuration: number;
  totalCost: number;
  tags: string[];
  runId: string;
}

/**
 * Aggregated analytics for a time period
 */
export interface TestAnalyticsSummary {
  period: string;
  totalRuns: number;
  avgPassRate: number;
  totalTests: number;
  passedTests: number;
  failedTests: number;
  avgDuration: number;
  totalCost: number;
  trend: 'up' | 'down' | 'stable';
  trendValue: number;
}

/**
 * Comparison data between two test suite runs
 */
export interface TestRunComparison {
  testId: string;
  testName: string;
  runA: {
    status: string;
    score: number | null;
    duration: number | null;
    cost: number | null;
  } | null;
  runB: {
    status: string;
    score: number | null;
    duration: number | null;
    cost: number | null;
  } | null;
  scoreDiff: number | null;
  durationDiff: number | null;
  statusChanged: boolean;
}

/**
 * Filter options for test analytics
 */
export interface TestAnalyticsFilter {
  dateRange?: {
    start: Date;
    end: Date;
  };
  tags?: string[];
  status?: string[];
  minPassRate?: number;
  maxPassRate?: number;
}

/**
 * Data for a single cell in the test results matrix
 */
export interface MatrixCellData {
  /** Test run ID for navigation */
  testRunId: string;
  /** Test ID */
  testId: string;
  /** Test name */
  testName: string;
  /** Test status */
  status: string;
  /** Test score (0-1) */
  score: number | null;
  /** Duration in seconds */
  duration: number | null;
  /** Cost in USD */
  cost: number | null;
  /** Optional retry attempt count for this cell */
  retryCount?: number;
  /** Optional flag indicating DecisionJudge vs LLMJudge disagreement */
  hasDisagreement?: boolean;
  /** Optional flag indicating disagreement exceeded calibration threshold */
  flaggedForCalibration?: boolean;
  /** Optional 1-based trial index when cell represents one trial */
  trialIndex?: number;
  /** Optional total trial count when cell represents one trial */
  trialTotal?: number;
}

/**
 * Data for a column (suite run) in the test results matrix
 */
export interface MatrixColumnData {
  /** Suite run ID */
  suiteRunId: string;
  /** Run date */
  date: Date;
  /** Tags for this run */
  tags: string[];
  /** Suite run status */
  status: string;
  /** Pass rate (0-100) */
  passRate: number;
  /** Map of testId to cell data */
  testResults: Map<string, MatrixCellData>;
}

/**
 * Data for a row (test) in the test results matrix
 */
export interface MatrixRowData {
  /** Test ID */
  testId: string;
  /** Test name */
  testName: string;
  /** Optional unbiased `pass@k` map (0..1) keyed by `k` */
  passAtK?: Record<number, number>;
  /** Optional exact `pass^k` consistency map (0..1) keyed by `k` */
  passHatK?: Record<number, number>;
  /** Optional non-double-counted total cost in USD across displayed runs */
  totalCostUSD?: number | null;
  /** Optional median latency in milliseconds */
  medianLatencyMs?: number | null;
  /** Optional p95 latency in milliseconds */
  p95LatencyMs?: number | null;
  /** Optional aggregate retry count across displayed runs */
  retryCount?: number;
  /** Optional aggregate judge disagreement count across displayed runs */
  disagreementCount?: number;
}

/**
 * Complete matrix data structure for the test results matrix component
 */
export interface TestResultsMatrixData {
  /** Columns (suite runs) - most recent first */
  columns: MatrixColumnData[];
  /** Rows (unique tests across all columns) */
  rows: MatrixRowData[];
}
