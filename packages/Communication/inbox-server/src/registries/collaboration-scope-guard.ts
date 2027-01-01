/**
 * Fail-closed conversation scope guard for `MJCollaborationInboxProvider` and `InboxService`.
 *
 * Ensures Unified Inbox only ingests, exposes, reacts to, and dispatches replies for unbound
 * global human-owned `MJ: Conversations` (`ApplicationScope = 'Global'`, `ApplicationID IS NULL`,
 * and non-system `UserID`). Conversations scoped to or bound to an owning application
 * (`ApplicationScope = 'Application'` or `'Both'`, non-null `ApplicationID`, or system-owned
 * conversations) are strictly excluded at sync time and rejected fail-closed on read-through,
 * audience resolution, reaction, and outbound dispatch — including for pre-existing threads.
 *
 * @module @memberjunction/inbox-server
 */

import {
  EscapeSQLString,
  IsValidUUID,
  UUIDsEqual,
  UUIDSet,
} from '@memberjunction/global';
import {
  DatabaseProviderBase,
  LogError,
  RunView,
  WellKnownUserSource,
  type IMetadataProvider,
  type UserInfo,
} from '@memberjunction/core';
import type { MJConversationEntity } from '@memberjunction/core-entities';
import { SystemUserID } from '@memberjunction/generic-database-provider';

/** Chunk size for SQL `IN (...)` / `NOT IN (...)` batch lookups across SQL Server and PostgreSQL. */
export const INBOX_SQL_IN_CHUNK_SIZE = 200; // Matches bounded SQL IN-list chunk size to avoid query-plan and parameter limits

/** Canonical error code surfaced when an Inbox thread targets an application-scoped conversation. */
export const INBOX_CONVERSATION_SCOPE_RESTRICTED_ERROR_CODE = 'CONVERSATION_SCOPE_RESTRICTED';

/** Machine-readable reason why a conversation was denied by the collaboration scope guard. */
export type CollaborationScopeDenialCode =
  | 'APPLICATION_SCOPED'
  | 'APPLICATION_BOUND'
  | 'SYSTEM_OWNED'
  | 'MISSING_OR_INVALID_SCOPE'
  | 'MISSING_OWNER'
  | 'FLS_DENIED'
  | 'INVALID_CONVERSATION_ID'
  | 'IDENTITY_RESOLUTION_FAILED'
  | 'NOT_FOUND'
  | 'LOOKUP_FAILED';

/** Verdict returned by {@link EvaluateCollaborationConversationScope} and {@link VerifyCollaborationConversationScope}. */
export type CollaborationConversationScopeVerdict =
  | { Allowed: true }
  | {
      Allowed: false;
      ReasonCode: CollaborationScopeDenialCode;
      /** True only when the caller can read the conversation and it is explicitly excluded by scope/ownership policy. */
      ScopeRestricted: boolean;
      ErrorMessage: string;
    };

/** Normalized collaboration dispatch/read target distinguishing brand-new compose from persisted conversations. */
export type CollaborationConversationTarget =
  | { Kind: 'new_compose' }
  | { Kind: 'persisted'; ConversationId: string }
  | { Kind: 'invalid'; ErrorMessage: string };

/** Explicit result returned by {@link ResolveKnownSystemUserIds} so lookup failures fail closed. */
export type SystemUserResolutionResult =
  | { Ok: true; SystemUserIds: UUIDSet }
  | { Ok: false; ErrorMessage: string };

/** Result returned by {@link VerifyCollaborationConversationScopeBatch} distinguishing query failures from ineligible rows. */
export type CollaborationScopeBatchResult =
  | { Ok: true; AllowedIds: UUIDSet }
  | { Ok: false; ErrorMessage: string };

/** Minimum `MJ: Conversations` fields required to evaluate collaboration inbox eligibility. */
export interface CollaborationConversationScopeRow {
  ID?: string | null;
  UserID?: string | null;
  ApplicationScope?: MJConversationEntity['ApplicationScope'] | string | null;
  ApplicationID?: string | null;
}

/**
 * Splits `items` into deterministic chunks of at most `chunkSize` elements for bounded SQL `IN`
 * and `NOT IN` predicates across SQL Server and PostgreSQL.
 */
export function ChunkValues<T>(
  items: ReadonlyArray<T>,
  chunkSize: number = INBOX_SQL_IN_CHUNK_SIZE,
): T[][] {
  const safeSize = Math.max(1, Math.floor(chunkSize));
  const chunks: T[][] = [];
  for (let start = 0; start < items.length; start += safeSize) {
    chunks.push(items.slice(start, start + safeSize));
  }
  return chunks;
}

/**
 * Builds chunked SQL `NOT IN` clauses (each bounded to {@link INBOX_SQL_IN_CHUNK_SIZE} values)
 * suitable for appending to an `AND`-joined `ExtraFilter`.
 */
export function BuildChunkedSqlNotInClauses(
  column: string,
  values: ReadonlyArray<string>,
): string[] {
  const unique = new UUIDSet();
  const nonUuidUnique = new Set<string>();
  const ordered: string[] = [];
  for (const raw of values) {
    const trimmed = typeof raw === 'string' ? raw.trim() : '';
    if (!trimmed) continue;
    if (IsValidUUID(trimmed)) {
      if (!unique.Has(trimmed)) {
        unique.Add(trimmed);
        ordered.push(trimmed);
      }
    } else if (!nonUuidUnique.has(trimmed)) {
      nonUuidUnique.add(trimmed);
      ordered.push(trimmed);
    }
  }
  if (ordered.length === 0) {
    return [];
  }
  return ChunkValues(ordered).map((chunk) => {
    const inList = chunk.map((id) => `'${EscapeSQLString(id)}'`).join(', ');
    return `${column} NOT IN (${inList})`;
  });
}

/**
 * Returns true when `rawProviderThreadId` is an unreconciled local compose placeholder
 * (`local-thr-*`) that does not yet reference a persisted `MJ: Conversations` row.
 */
export function IsUnreconciledLocalThreadId(rawProviderThreadId: string | null | undefined): boolean {
  if (typeof rawProviderThreadId !== 'string') {
    return false;
  }
  const trimmed = rawProviderThreadId.trim();
  return trimmed.startsWith('local-thr-') && trimmed.length > 'local-thr-'.length;
}

/**
 * Normalizes a raw `MJCollaboration` provider thread target consistently across read-through,
 * audience resolution, reaction, validation, and outbound dispatch:
 * - empty/null or `local-thr-*` placeholder -> `'new_compose'`
 * - valid UUID -> `'persisted'`
 * - any other non-empty string -> `'invalid'` (rejected before reaching UUID database predicates)
 */
export function NormalizeCollaborationConversationTarget(
  rawProviderThreadId: string | null | undefined,
): CollaborationConversationTarget {
  if (rawProviderThreadId === null || rawProviderThreadId === undefined) {
    return { Kind: 'new_compose' };
  }
  if (typeof rawProviderThreadId !== 'string') {
    return { Kind: 'invalid', ErrorMessage: 'Invalid MJ Collaboration conversation identifier.' };
  }
  const trimmed = rawProviderThreadId.trim();
  if (!trimmed || IsUnreconciledLocalThreadId(trimmed)) {
    return { Kind: 'new_compose' };
  }
  if (!IsValidUUID(trimmed)) {
    return { Kind: 'invalid', ErrorMessage: 'Invalid MJ Collaboration conversation identifier.' };
  }
  return { Kind: 'persisted', ConversationId: trimmed };
}

/**
 * Resolves the set of well-known system user IDs for `provider`.
 *
 * Contract:
 * - Always includes the canonical platform {@link SystemUserID} alongside any system user ID
 *   returned by {@link WellKnownUserSource.Instance.GetSystemUser}.
 * - Fails closed (`Ok: false`) if `GetSystemUser(provider)` throws/rejects OR returns `null` on a
 *   live {@link DatabaseProviderBase} (where `null` indicates a database lookup failure or missing
 *   platform system identity row).
 * - Non-database providers (such as lightweight mock providers where `WellKnownUserSource` returns
 *   `null` by design) retain the canonical `SystemUserID` plus synchronous `IsSystemUser` checks.
 */
export async function ResolveKnownSystemUserIds(
  provider: IMetadataProvider,
): Promise<SystemUserResolutionResult> {
  const ids = new UUIDSet([SystemUserID]);
  let resolved: UserInfo | null = null;
  try {
    resolved = await WellKnownUserSource.Instance.GetSystemUser(provider);
  } catch (err) {
    LogError(
      `[CollaborationScopeGuard] WellKnownUserSource.GetSystemUser failed: ${err instanceof Error ? err.message : String(err)}`,
    );
    return {
      Ok: false,
      ErrorMessage:
        'Unable to verify platform system user identity for MJ Collaboration conversation scope.',
    };
  }

  if (resolved?.ID && resolved.ID.trim()) {
    ids.Add(resolved.ID.trim());
    return { Ok: true, SystemUserIds: ids };
  }

  if (provider instanceof DatabaseProviderBase) {
    LogError(
      '[CollaborationScopeGuard] WellKnownUserSource.GetSystemUser returned null for a live DatabaseProviderBase.',
    );
    return {
      Ok: false,
      ErrorMessage:
        'Unable to verify platform system user identity for MJ Collaboration conversation scope.',
    };
  }

  return { Ok: true, SystemUserIds: ids };
}

/** Returns true when `userId` matches a known platform system service account. */
export function IsSystemOwnedUserId(
  userId: string | null | undefined,
  systemUserIds: UUIDSet,
): boolean {
  if (typeof userId !== 'string' || !userId.trim()) {
    return false;
  }
  if (systemUserIds.Has(userId)) {
    return true;
  }
  return WellKnownUserSource.Instance.IsSystemUser({ ID: userId.trim() } as UserInfo);
}

/**
 * Verifies fail-closed that `MJ: Conversations` metadata is available AND field-level security
 * allows `user` to read the fields required for scope enforcement (`ApplicationScope`,
 * `ApplicationID`, and `UserID`).
 *
 * Missing metadata or missing FLS helper methods return `false` so null-masked provider
 * projections cannot be mistaken for genuinely `null` `ApplicationID` values.
 */
export function HasReadableConversationScopeFields(
  provider: IMetadataProvider,
  user: UserInfo,
): boolean {
  if (typeof provider.EntityByName !== 'function') {
    return false;
  }
  const convEntity = provider.EntityByName('MJ: Conversations');
  if (!convEntity) {
    return false;
  }
  if (convEntity.EffectiveReadFieldSecurityApplies === false) {
    return true;
  }
  if (convEntity.EffectiveReadFieldSecurityApplies !== true) {
    return false;
  }
  if (typeof convEntity.GetEffectiveDeniedReadFields !== 'function') {
    return false;
  }
  const denied = convEntity.GetEffectiveDeniedReadFields(user);
  if (!denied || typeof denied.has !== 'function') {
    return false;
  }
  return !(
    denied.has('applicationscope') ||
    denied.has('applicationid') ||
    denied.has('userid')
  );
}

/**
 * Builds the SQL Server & PostgreSQL compatible `ExtraFilter` predicate restricting
 * `MJ: Conversations` queries to global, unbound, non-system-owned conversations.
 */
export function BuildEligibleCollaborationConversationSqlFilter(systemUserIds: UUIDSet): string {
  const clauses: string[] = [
    "ApplicationScope = 'Global'",
    'ApplicationID IS NULL',
  ];
  const sysIds = [...systemUserIds].filter((id) => Boolean(id && id.trim()));
  if (sysIds.length === 1) {
    clauses.push(`UserID <> '${EscapeSQLString(sysIds[0])}'`);
  } else if (sysIds.length > 1) {
    const inList = sysIds.map((id) => `'${EscapeSQLString(id)}'`).join(', ');
    clauses.push(`UserID NOT IN (${inList})`);
  }
  return clauses.join(' AND ');
}

/**
 * Evaluates a loaded `MJ: Conversations` row fail-closed for `MJCollaborationInboxProvider`.
 *
 * Enforces the exact canonical enum contract aligned with SQL (`ApplicationScope = 'Global'`):
 * - `ApplicationScope` must equal `'Global'` exactly (rejects `'Application'`, `'Both'`, null,
 *   empty, missing, whitespace-padded, differently-cased, or unknown values)
 * - `ApplicationID` must be strictly `null` (rejects any non-null/non-empty value or omitted field)
 * - `UserID` must be a non-empty, non-system user ID
 */
export function EvaluateCollaborationConversationScope(
  conv: CollaborationConversationScopeRow | null | undefined,
  systemUserIds: UUIDSet,
): CollaborationConversationScopeVerdict {
  if (!conv) {
    return {
      Allowed: false,
      ReasonCode: 'NOT_FOUND',
      ScopeRestricted: false,
      ErrorMessage: 'MJ Collaboration conversation was not found or is not accessible to the caller.',
    };
  }

  const scope = conv.ApplicationScope;
  if (scope === 'Application') {
    return {
      Allowed: false,
      ReasonCode: 'APPLICATION_SCOPED',
      ScopeRestricted: true,
      ErrorMessage:
        'This conversation is scoped to an owning application and cannot be accessed or modified through Unified Inbox.',
    };
  }
  if (scope === 'Both') {
    return {
      Allowed: false,
      ReasonCode: 'APPLICATION_BOUND',
      ScopeRestricted: true,
      ErrorMessage:
        'This conversation is bound to an owning application and cannot be accessed or modified through Unified Inbox.',
    };
  }
  if (scope !== 'Global') {
    return {
      Allowed: false,
      ReasonCode: 'MISSING_OR_INVALID_SCOPE',
      ScopeRestricted: false,
      ErrorMessage:
        'Unable to verify MJ Collaboration conversation ApplicationScope; access blocked fail-closed.',
    };
  }

  if (conv.ApplicationID !== null) {
    const hasAppId =
      typeof conv.ApplicationID === 'string'
        ? conv.ApplicationID.trim().length > 0
        : conv.ApplicationID !== undefined;
    return {
      Allowed: false,
      ReasonCode: hasAppId ? 'APPLICATION_BOUND' : 'MISSING_OR_INVALID_SCOPE',
      ScopeRestricted: hasAppId,
      ErrorMessage: hasAppId
        ? 'This conversation is bound to an owning application and cannot be accessed or modified through Unified Inbox.'
        : 'Unable to verify MJ Collaboration conversation ApplicationID; access blocked fail-closed.',
    };
  }

  if (typeof conv.UserID !== 'string' || !conv.UserID.trim()) {
    return {
      Allowed: false,
      ReasonCode: 'MISSING_OWNER',
      ScopeRestricted: false,
      ErrorMessage:
        'Unable to verify MJ Collaboration conversation owner; access blocked fail-closed.',
    };
  }

  if (IsSystemOwnedUserId(conv.UserID, systemUserIds)) {
    return {
      Allowed: false,
      ReasonCode: 'SYSTEM_OWNED',
      ScopeRestricted: true,
      ErrorMessage:
        'System-owned conversations are managed by their owning application and cannot be accessed or modified through Unified Inbox.',
    };
  }

  return { Allowed: true };
}

/**
 * Performs a live (`BypassCache: true`) caller-scoped verification of a single `MJ: Conversations`
 * record for collaboration inbox access, reaction, or outbound dispatch.
 *
 * Rejects non-UUID identifiers before issuing any database query and verifies that the returned
 * row ID matches the requested UUID.
 */
export async function VerifyCollaborationConversationScope(
  provider: IMetadataProvider,
  user: UserInfo,
  conversationId: string | null | undefined,
): Promise<CollaborationConversationScopeVerdict> {
  const trimmedId = typeof conversationId === 'string' ? conversationId.trim() : '';
  if (!trimmedId) {
    return {
      Allowed: false,
      ReasonCode: 'NOT_FOUND',
      ScopeRestricted: false,
      ErrorMessage: 'MJ Collaboration conversation ID is required.',
    };
  }
  if (!IsValidUUID(trimmedId)) {
    return {
      Allowed: false,
      ReasonCode: 'INVALID_CONVERSATION_ID',
      ScopeRestricted: false,
      ErrorMessage: 'Invalid MJ Collaboration conversation identifier.',
    };
  }

  if (!HasReadableConversationScopeFields(provider, user)) {
    return {
      Allowed: false,
      ReasonCode: 'FLS_DENIED',
      ScopeRestricted: false,
      ErrorMessage:
        'Unable to verify MJ Collaboration conversation scope due to field-level security restrictions.',
    };
  }

  const sysRes = await ResolveKnownSystemUserIds(provider);
  if (sysRes.Ok === false) {
    return {
      Allowed: false,
      ReasonCode: 'IDENTITY_RESOLUTION_FAILED',
      ScopeRestricted: false,
      ErrorMessage: sysRes.ErrorMessage,
    };
  }

  const rv = RunView.FromMetadataProvider(provider);
  let res;
  try {
    res = await rv.RunView<CollaborationConversationScopeRow>(
      {
        EntityName: 'MJ: Conversations',
        Fields: ['ID', 'UserID', 'ApplicationScope', 'ApplicationID'],
        ExtraFilter: `ID = '${EscapeSQLString(trimmedId)}'`,
        MaxRows: 1,
        BypassCache: true,
        ResultType: 'simple',
      },
      user,
    );
  } catch (err) {
    LogError(
      `[CollaborationScopeGuard] Scope lookup threw for conversation '${trimmedId}': ${err instanceof Error ? err.message : String(err)}`,
    );
    return {
      Allowed: false,
      ReasonCode: 'LOOKUP_FAILED',
      ScopeRestricted: false,
      ErrorMessage: 'Unable to verify MJ Collaboration conversation scope.',
    };
  }

  if (!res.Success) {
    LogError(
      `[CollaborationScopeGuard] Scope lookup failed for conversation '${trimmedId}': ${res.ErrorMessage || 'query failed'}`,
    );
    return {
      Allowed: false,
      ReasonCode: 'LOOKUP_FAILED',
      ScopeRestricted: false,
      ErrorMessage: 'Unable to verify MJ Collaboration conversation scope.',
    };
  }
  if (res.Results.length === 0) {
    return {
      Allowed: false,
      ReasonCode: 'NOT_FOUND',
      ScopeRestricted: false,
      ErrorMessage: 'MJ Collaboration conversation was not found or is not accessible to the caller.',
    };
  }

  const row = res.Results[0];
  if (!row?.ID || !UUIDsEqual(row.ID, trimmedId)) {
    LogError(
      `[CollaborationScopeGuard] Scope lookup returned mismatched conversation ID '${row?.ID ?? ''}' for requested '${trimmedId}'.`,
    );
    return {
      Allowed: false,
      ReasonCode: 'NOT_FOUND',
      ScopeRestricted: false,
      ErrorMessage: 'MJ Collaboration conversation was not found or is not accessible to the caller.',
    };
  }

  return EvaluateCollaborationConversationScope(row, sysRes.SystemUserIds);
}

/**
 * Batch-verifies a set of `MJ: Conversations` IDs live (`BypassCache: true`) under `user` and
 * returns an explicit status result distinguishing verification/lookup errors from ineligible rows.
 *
 * Non-UUID strings are rejected without issuing database queries, and every returned row ID is
 * verified against the requested UUID set.
 */
export async function VerifyCollaborationConversationScopeBatch(
  provider: IMetadataProvider,
  user: UserInfo,
  conversationIds: ReadonlyArray<string>,
): Promise<CollaborationScopeBatchResult> {
  const allowed = new UUIDSet();
  if (conversationIds.length === 0) {
    return { Ok: true, AllowedIds: allowed };
  }
  if (!HasReadableConversationScopeFields(provider, user)) {
    return {
      Ok: false,
      ErrorMessage:
        'Unable to verify MJ Collaboration conversation scope due to field-level security restrictions.',
    };
  }

  const sysRes = await ResolveKnownSystemUserIds(provider);
  if (sysRes.Ok === false) {
    return sysRes;
  }

  const validUuids = new UUIDSet();
  for (const rawId of conversationIds) {
    const trimmed = typeof rawId === 'string' ? rawId.trim() : '';
    if (trimmed && IsValidUUID(trimmed)) {
      validUuids.Add(trimmed);
    }
  }
  if (validUuids.Size === 0) {
    return { Ok: true, AllowedIds: allowed };
  }

  const rv = RunView.FromMetadataProvider(provider);
  for (const chunk of ChunkValues([...validUuids])) {
    const inList = chunk.map((id) => `'${EscapeSQLString(id)}'`).join(', ');
    let res;
    try {
      res = await rv.RunView<CollaborationConversationScopeRow>(
        {
          EntityName: 'MJ: Conversations',
          Fields: ['ID', 'UserID', 'ApplicationScope', 'ApplicationID'],
          ExtraFilter: `ID IN (${inList})`,
          MaxRows: chunk.length,
          BypassCache: true,
          ResultType: 'simple',
        },
        user,
      );
    } catch (err) {
      LogError(
        `[CollaborationScopeGuard] Batch scope lookup threw: ${err instanceof Error ? err.message : String(err)}`,
      );
      return {
        Ok: false,
        ErrorMessage: 'Unable to verify MJ Collaboration conversation scope.',
      };
    }

    if (!res.Success) {
      LogError(
        `[CollaborationScopeGuard] Batch scope lookup failed: ${res.ErrorMessage || 'query failed'}`,
      );
      return {
        Ok: false,
        ErrorMessage: 'Unable to verify MJ Collaboration conversation scope.',
      };
    }

    for (const row of res.Results) {
      if (
        row.ID &&
        validUuids.Has(row.ID) &&
        EvaluateCollaborationConversationScope(row, sysRes.SystemUserIds).Allowed
      ) {
        allowed.Add(row.ID);
      }
    }
  }

  return { Ok: true, AllowedIds: allowed };
}

/**
 * Convenience fail-closed wrapper around {@link VerifyCollaborationConversationScopeBatch} for
 * read/list filtering: returns only permitted conversation UUIDs and an empty set on lookup error.
 */
export async function FilterAccessibleCollaborationConversationIds(
  provider: IMetadataProvider,
  user: UserInfo,
  conversationIds: ReadonlyArray<string>,
): Promise<UUIDSet> {
  const res = await VerifyCollaborationConversationScopeBatch(provider, user, conversationIds);
  return res.Ok ? res.AllowedIds : new UUIDSet();
}
