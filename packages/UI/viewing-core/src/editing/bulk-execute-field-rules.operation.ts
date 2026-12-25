/**
 * @fileoverview Shared L2/Server Remote Operation contract for `Entity.BulkExecuteFieldRules`.
 */

import {
  BaseRemotableOperation,
  type RemoteOpExecMode,
} from '@memberjunction/core';
import type { FieldRuleSet } from '@memberjunction/global';
import { ENTITY_BULK_UPDATE_REQUIRED_SCOPE } from './bulk-update.operation.js';

/** Stable registry key for multi-field rules dry-run preview and apply execution. */
export const ENTITY_BULK_EXECUTE_FIELD_RULES_KEY = 'Entity.BulkExecuteFieldRules';

/** Default maximum number of records evaluated during a single Dry-Run Preview. */
export const DEFAULT_BULK_EDIT_PREVIEW_LIMIT = 50; // Caps dry-run preview evaluation so 5k–100k row selections stay instant
/** Minimum allowed PreviewLimit value for bounded preview sampling. */
export const MIN_BULK_EDIT_PREVIEW_LIMIT = 1; // At least one record must be evaluated when running a preview
/** Maximum allowed PreviewLimit value for bounded preview sampling. */
export const MAX_BULK_EDIT_PREVIEW_LIMIT = 200; // Hard ceiling on previewed records to keep payloads and DOM rendering snappy

/** Execution mode for `Entity.BulkExecuteFieldRules`. */
export type BulkExecuteFieldRulesMode = 'preview' | 'apply';

/** Input payload for `Entity.BulkExecuteFieldRules`. */
export interface BulkExecuteFieldRulesInput {
  /** Target MemberJunction entity name. */
  EntityName: string;
  /** Concatenated `CompositeKey` strings (or bare single-PK values) identifying target records. */
  RecordKeys: string[];
  /** Multi-field rule set to preview or apply. */
  RuleSet: FieldRuleSet;
  /** `'preview'` runs a non-mutating dry-run returning diffs + signed PreviewToken; `'apply'` persists changes. */
  Mode: BulkExecuteFieldRulesMode;
  /** Verifiable preview token returned by a prior `'preview'` call (required above threshold or on non-static rules). */
  PreviewToken?: string;
  /** Optional `MJ: Record Processes` ID if rules were loaded from a saved template (written to `MJ: Process Runs`). */
  TemplateRecordProcessID?: string;
  /** Optional batch size override for execution. */
  BatchSize?: number;
  /**
   * Maximum number of records to evaluate and return diffs for when `Mode === 'preview'`
   * (default `50`, clamped to `1..200`). `PreviewToken` still signs over the full `RecordKeys` set.
   * Ignored when `Mode === 'apply'`.
   */
  PreviewLimit?: number;
}

/** Single per-record, per-field diff entry returned by preview or apply. */
export interface BulkExecuteFieldRulesDiffRow {
  RecordKey: string;
  RecordDisplayName: string;
  FieldName: string;
  OldValue: unknown;
  NewValue: unknown;
  Status: 'ready' | 'unchanged' | 'skipped' | 'error';
  Message?: string;
}

/** Structured result returned by `Entity.BulkExecuteFieldRules`. */
export interface BulkExecuteFieldRulesOutput {
  Success: boolean;
  Mode: BulkExecuteFieldRulesMode;
  ProcessRunID?: string;
  PreviewToken?: string;
  PreviewExpiresAt?: string;
  TotalAttempted: number;
  /** True when `Mode === 'preview'` evaluated a bounded sample rather than every key in `RecordKeys`. */
  PreviewSampled?: boolean;
  /** Number of records actually evaluated in `Mode === 'preview'` (<= `TotalAttempted`). */
  PreviewedRecordCount?: number;
  ChangedRecordCount: number;
  UpdatedCount: number;
  SkippedCount: number;
  FailedCount: number;
  FailedRecordKeys: string[];
  Diffs: BulkExecuteFieldRulesDiffRow[];
  ValidationErrors: string[];
  Warnings: string[];
  EstimatedAiTokens?: number;
  EstimatedAiCostUsd?: number;
  ErrorMessage?: string;
}

/**
 * Typed client/shared Remote Operation declaration for `Entity.BulkExecuteFieldRules`.
 * Server execution is implemented in `@memberjunction/server` (`EntityBulkExecuteFieldRulesServerOperation`).
 */
export class EntityBulkExecuteFieldRulesOperation extends BaseRemotableOperation<
  BulkExecuteFieldRulesInput,
  BulkExecuteFieldRulesOutput
> {
  public readonly OperationKey = ENTITY_BULK_EXECUTE_FIELD_RULES_KEY;
  public override readonly ExecutionMode: RemoteOpExecMode = 'LongRunning';
  public override readonly RequiredScope = ENTITY_BULK_UPDATE_REQUIRED_SCOPE;

  public override get DisallowMagicLinkScope(): boolean {
    return true;
  }

  public override readonly AllowScopeLimitedPrincipals = false;

  public override get GrantsServerWriteAuthority(): boolean {
    return false;
  }
}
