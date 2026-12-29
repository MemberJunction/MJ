import {
  BaseRemotableOperation,
  type RemoteOpExecMode,
} from '@memberjunction/core';
import type { ViewingFieldValue } from '../types/view-metadata.types.js';

/** Stable registry key for server-side single-field bulk updates. */
export const ENTITY_BULK_UPDATE_FIELD_KEY = 'Entity.BulkUpdateField';

/** API-key scope ceiling required to invoke {@link BulkUpdateEntityFieldOperation}. */
export const ENTITY_BULK_UPDATE_REQUIRED_SCOPE = 'entity:update';

/**
 * Maximum number of record keys accepted by a single `Entity.BulkUpdateField` invocation.
 * Prevents unbounded server memory/lock amplification from oversized payloads.
 */
export const MAX_REMOTE_BULK_UPDATE_RECORDS = 5000; // ResourceGuard: bounds single Remote Operation bulk update payload and server runtime

/** Input payload for `Entity.BulkUpdateField`. */
export interface BulkUpdateEntityFieldInput {
  /** Target MemberJunction entity name (e.g. `'MJ_BizApps_Common: People'`). */
  EntityName: string;
  /**
   * Concatenated `CompositeKey` strings (e.g. `'ID|0B44A839-...'`) identifying each record to update.
   * Single-primary-key entities also accept raw key values.
   */
  RecordKeys: string[];
  /** Target entity field name to update across all supplied records. */
  FieldName: string;
  /** New field value applied to every eligible record. */
  NewValue: ViewingFieldValue;
  /** Optional per-TransactionGroup batch size override (clamped to `1..MAX_BULK_EDIT_RECORDS`). */
  BatchSize?: number;
}

/** Structured result returned by `Entity.BulkUpdateField`. */
export interface BulkUpdateEntityFieldOutput {
  /** True when every requested record was updated without batch or per-record failures. */
  Success: boolean;
  /** Total deduplicated records attempted. */
  TotalAttempted: number;
  /** Total records successfully updated (including records already equal to `NewValue`). */
  UpdatedCount: number;
  /** Number of server-side `TransactionGroup` batches executed. */
  BatchCount: number;
  /** Zero-based indices of any batches whose `TransactionGroup.Submit()` failed. */
  FailedBatchIndices: number[];
  /** Keys of individual records that failed loading, RLS, permission checks, validation, or commit. */
  FailedRecordKeys: string[];
  /** First human-readable error message encountered, if any. */
  ErrorMessage?: string;
}

/**
 * Typed client/shared Remote Operation declaration for `Entity.BulkUpdateField`.
 *
 * Server execution is implemented and registered in `@memberjunction/server`
 * (`EntityBulkUpdateFieldServerOperation`), which enforces entity update permissions,
 * field-level security (FLS), row-level security (RLS via server-side `InnerLoad`),
 * `WriteAuthority`, `RecordChange` audit trails, chunked `TransactionGroup` commits,
 * and RO-3 progress notifications.
 */
export class BulkUpdateEntityFieldOperation extends BaseRemotableOperation<
  BulkUpdateEntityFieldInput,
  BulkUpdateEntityFieldOutput
> {
  public readonly OperationKey = ENTITY_BULK_UPDATE_FIELD_KEY;
  public override readonly ExecutionMode: RemoteOpExecMode = 'LongRunning';
  public override readonly RequiredScope = ENTITY_BULK_UPDATE_REQUIRED_SCOPE;

  public override get DisallowMagicLinkScope(): boolean {
    return true;
  }

  public override readonly AllowScopeLimitedPrincipals = false;

  /**
   * Generic user-initiated bulk CRUD MUST NOT grant `ServerOperationOnly` write authority —
   * otherwise a client could bypass `WriteAuthority: 'ServerOperationOnly'` via bulk edit.
   */
  public override get GrantsServerWriteAuthority(): boolean {
    return false;
  }
}
