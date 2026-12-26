/**
 * @module @memberjunction/livekit-room-server
 *
 * Multi-instance coordination registry backed by the `LiveKitRoomRegistry` table
 * (`MJ: Live Kit Room Registries`). Replaces single-instance in-memory Maps/Sets
 * for SIP room claims, extension watcher leases, active host instance ownership,
 * session bridge counts, compact `mj.turn` turn-state snapshots, and idempotent
 * `egress_ended` recording completion tracking across SQL Server and PostgreSQL.
 */

import { BaseSingleton, UUIDsEqual } from '@memberjunction/global';
import {
  type IMetadataProvider,
  LogError,
  LogStatus,
  Metadata,
  RunView,
  type UserInfo,
} from '@memberjunction/core';
import type { MJLiveKitRoomRegistryEntity } from '@memberjunction/core-entities';
import type { RoomTurnSnapshot } from '@memberjunction/ai-bridge-server';
import type { CompactTurnStateSnapshot } from './livekit-participant-service';

/** Canonical MJ entity name for the LiveKit room coordination registry. */
export const LIVEKIT_ROOM_REGISTRY_ENTITY_NAME = 'MJ: Live Kit Room Registries';

/** Well-known RoomName key used for singleton extension watcher leadership lease across instances. */
export const LIVEKIT_SIP_WATCHER_LEASE_KEY = '__extension__:livekit-sip-watcher';

/** Default SIP room claim lease duration (5 minutes) — renewed while calls stay active. */
export const DEFAULT_SIP_CLAIM_TTL_MS = 300_000;

/** Default extension watcher lease duration (30 seconds) — bounds failover time after instance crash. */
export const DEFAULT_EXTENSION_LEASE_TTL_MS = 30_000;

/** Bounded recent egress completion history kept in RoomStateJSON to preserve idempotency without unbounded JSON growth. */
const MAX_TRACKED_EGRESS_IDS = 50;

/** Maximum SQL Server retries when two instances race on the initial INSERT into LiveKitRoomRegistry. */
const MAX_SQLSERVER_CAS_RETRIES = 2;

/** Maximum CAS retries when concurrent room state updates race on different egress IDs in TryMarkEgressProcessed. */
const MAX_EGRESS_CAS_RETRIES = 3;

/**
 * Maximum CAS retries when host and egress-outcome writes from several instances race on RoomStateJSON. Every retry
 * re-reads the row, so a write gives up only after it loses six races in a row.
 */
const MAX_ROOM_STATE_CAS_RETRIES = 5;

/** Core SQL schema fallback if the active provider does not declare ConfigData.MJCoreSchemaName. */
const DEFAULT_CORE_SCHEMA = '__mj';

/** Regex ensuring interpolated schema names remain strict SQL identifiers. */
const SAFE_SCHEMA_IDENTIFIER_RE = /^[A-Za-z_][A-Za-z0-9_]*$/;

/** In-memory/SQL representation of a row in `LiveKitRoomRegistry`. */
export interface LiveKitRoomRegistryRecord {
  ID: string;
  RoomName: string;
  HostInstanceID: string | null;
  OwnerUserID: string | null;
  SessionBridgeCount: number;
  SipClaimedBy: string | null;
  SipClaimExpiresAt: Date | null;
  TurnStateJSON: string | null;
  RoomStateJSON: string | null;
  UpdatedAt: Date;
}

/** Result of an optimistic CAS claim attempt against `LiveKitRoomRegistry`. */
export interface SipClaimAttemptResult {
  Acquired: boolean;
  HolderID: string | null;
  ExpiresAt: Date | null;
  Record: LiveKitRoomRegistryRecord | null;
}

/** Structured egress completion outcome stored inside `RoomStateJSON`. */
export interface EgressOutcomeRecord {
  EgressID: string;
  Status: 'completed' | 'failed';
  OutputLocation?: string;
  Error?: string;
  RecordingFileID?: string;
  ConversationID?: string;
  ProcessedAt: string;
}

/** Parsed JSON structure stored inside `LiveKitRoomRegistry.RoomStateJSON`. */
export interface LiveKitRoomStatePayload {
  LastEgress?: EgressOutcomeRecord;
  ProcessedEgressIDs?: string[];
  LastWebhookEvent?: string;
  LastWebhookEventID?: string;
  LastWebhookAt?: string;
  HostUpdatedAt?: string;
  /** Server-tracked E2EE state for the room; once true, cloud egress & agent joins are refused server-side. */
  E2EEEnabled?: boolean;
}

/** Input for updating host ownership and metadata on a registry row. */
export interface UpsertRoomHostInput {
  RoomName: string;
  HostInstanceID: string | null;
  OwnerUserID?: string | null;
  RoomStatePatch?: Partial<LiveKitRoomStatePayload>;
}

/** Input for recording an egress webhook completion or failure against a room. */
export interface RecordEgressOutcomeInput {
  RoomName: string;
  Outcome: EgressOutcomeRecord;
}

/** Primitive SQL parameter value accepted by `LiveKitSqlCapableProvider.ExecuteSQL`. */
export type LiveKitSqlParam = string | number | boolean | Date | null | undefined;

/** Default row shape returned by `LiveKitSqlCapableProvider.ExecuteSQL`. */
export type LiveKitSqlRow = Record<string, LiveKitSqlParam>;

/** Accepted turn-state snapshot inputs persisted to `LiveKitRoomRegistry.TurnStateJSON`. */
export type LiveKitTurnStateInput =
  | RoomTurnSnapshot
  | CompactTurnStateSnapshot
  | Omit<CompactTurnStateSnapshot, 'UpdatedAt'>
  | string;

/** Structural interface for providers supporting parameterized `ExecuteSQL`. */
export interface LiveKitSqlCapableProvider extends IMetadataProvider {
  PlatformKey?: string;
  ExecuteSQL<T = LiveKitSqlRow>(
    query: string,
    parameters?: LiveKitSqlParam[],
    options?: { description?: string; ignoreLogging?: boolean; isMutation?: boolean },
    contextUser?: UserInfo,
  ): Promise<T[]>;
}

/** Backing persistence store interface for `LiveKitRoomRegistryService` (DB store in prod, in-memory in unit tests). */
export interface ILiveKitRoomRegistryStore {
  GetByRoomName(
    roomName: string,
    contextUser?: UserInfo,
    provider?: IMetadataProvider,
  ): Promise<LiveKitRoomRegistryRecord | null>;

  TryAcquireClaim(
    roomName: string,
    holderID: string,
    leaseTtlMs: number,
    ownerUserID: string | null,
    contextUser?: UserInfo,
    provider?: IMetadataProvider,
  ): Promise<SipClaimAttemptResult>;

  RenewClaim(
    roomName: string,
    holderID: string,
    leaseTtlMs: number,
    contextUser?: UserInfo,
    provider?: IMetadataProvider,
  ): Promise<boolean>;

  ReleaseClaim(
    roomName: string,
    holderID: string,
    contextUser?: UserInfo,
    provider?: IMetadataProvider,
  ): Promise<boolean>;

  UpsertRoomHost(
    input: UpsertRoomHostInput,
    contextUser?: UserInfo,
    provider?: IMetadataProvider,
  ): Promise<LiveKitRoomRegistryRecord | null>;

  AdjustSessionBridgeCount(
    roomName: string,
    hostInstanceID: string,
    delta: number,
    ownerUserID: string | null,
    contextUser?: UserInfo,
    provider?: IMetadataProvider,
  ): Promise<LiveKitRoomRegistryRecord | null>;

  SetTurnState(
    roomName: string,
    hostInstanceID: string | null,
    turnStateJson: string | null,
    contextUser?: UserInfo,
    provider?: IMetadataProvider,
  ): Promise<void>;

  TryMarkEgressProcessed(
    roomName: string,
    egressID: string,
    contextUser?: UserInfo,
    provider?: IMetadataProvider,
  ): Promise<boolean>;

  RecordEgressOutcome(
    input: RecordEgressOutcomeInput,
    contextUser?: UserInfo,
    provider?: IMetadataProvider,
  ): Promise<LiveKitRoomRegistryRecord | null>;
}

interface RawRegistryRow {
  ID?: string;
  RoomName?: string;
  HostInstanceID?: string | null;
  OwnerUserID?: string | null;
  SessionBridgeCount?: number;
  SipClaimedBy?: string | null;
  SipClaimExpiresAt?: Date | string | null;
  TurnStateJSON?: string | null;
  RoomStateJSON?: string | null;
  UpdatedAt?: Date | string | null;
}

function hasExecuteSQL(provider: IMetadataProvider | undefined): provider is LiveKitSqlCapableProvider {
  if (!provider) {
    return false;
  }
  const candidate = provider as Partial<LiveKitSqlCapableProvider>;
  return typeof candidate.ExecuteSQL === 'function';
}

function resolveSqlProvider(explicitProvider?: IMetadataProvider): LiveKitSqlCapableProvider | null {
  const candidate = explicitProvider ?? Metadata.Provider;
  return hasExecuteSQL(candidate) ? candidate : null;
}

function resolveSchemaName(provider: LiveKitSqlCapableProvider): string {
  const configured = provider.ConfigData?.MJCoreSchemaName?.trim();
  if (configured && SAFE_SCHEMA_IDENTIFIER_RE.test(configured)) {
    return configured;
  }
  return DEFAULT_CORE_SCHEMA;
}

function isPostgreSQL(provider: LiveKitSqlCapableProvider): boolean {
  return provider.PlatformKey === 'postgresql';
}

function toDateOrNull(value: Date | string | null | undefined): Date | null {
  if (value == null) {
    return null;
  }
  if (value instanceof Date) {
    return Number.isNaN(value.getTime()) ? null : value;
  }
  const parsed = new Date(value);
  return Number.isNaN(parsed.getTime()) ? null : parsed;
}

function normalizeRow(row: RawRegistryRow): LiveKitRoomRegistryRecord | null {
  if (!row.ID || !row.RoomName) {
    return null;
  }
  return {
    ID: String(row.ID),
    RoomName: String(row.RoomName),
    HostInstanceID: row.HostInstanceID ?? null,
    OwnerUserID: row.OwnerUserID ?? null,
    SessionBridgeCount: Number(row.SessionBridgeCount ?? 0),
    SipClaimedBy: row.SipClaimedBy ?? null,
    SipClaimExpiresAt: toDateOrNull(row.SipClaimExpiresAt),
    TurnStateJSON: row.TurnStateJSON ?? null,
    RoomStateJSON: row.RoomStateJSON ?? null,
    UpdatedAt: toDateOrNull(row.UpdatedAt) ?? new Date(),
  };
}

function entityToRecord(entity: MJLiveKitRoomRegistryEntity): LiveKitRoomRegistryRecord {
  return {
    ID: entity.ID,
    RoomName: entity.RoomName,
    HostInstanceID: entity.HostInstanceID,
    OwnerUserID: entity.OwnerUserID,
    SessionBridgeCount: entity.SessionBridgeCount,
    SipClaimedBy: entity.SipClaimedBy,
    SipClaimExpiresAt: entity.SipClaimExpiresAt,
    TurnStateJSON: entity.TurnStateJSON,
    RoomStateJSON: entity.RoomStateJSON,
    UpdatedAt: entity.UpdatedAt,
  };
}

function parseRoomState(json: string | null): LiveKitRoomStatePayload {
  if (!json) {
    return {};
  }
  try {
    const parsed = JSON.parse(json) as LiveKitRoomStatePayload;
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

function appendEgressID(ids: string[] | undefined, egressID: string): string[] {
  const existing = Array.isArray(ids) ? ids.filter((id) => id !== egressID) : [];
  existing.push(egressID);
  if (existing.length > MAX_TRACKED_EGRESS_IDS) {
    return existing.slice(existing.length - MAX_TRACKED_EGRESS_IDS);
  }
  return existing;
}

function mergeRoomState(
  currentState: LiveKitRoomStatePayload,
  patch: Partial<LiveKitRoomStatePayload>,
): LiveKitRoomStatePayload {
  const merged: LiveKitRoomStatePayload = { ...currentState, ...patch };
  if (currentState.E2EEEnabled === true && patch.E2EEEnabled !== false) {
    merged.E2EEEnabled = true;
  }
  if (Array.isArray(currentState.ProcessedEgressIDs) || Array.isArray(patch.ProcessedEgressIDs)) {
    let combined = Array.isArray(currentState.ProcessedEgressIDs) ? [...currentState.ProcessedEgressIDs] : [];
    if (Array.isArray(patch.ProcessedEgressIDs)) {
      for (const id of patch.ProcessedEgressIDs) {
        combined = appendEgressID(combined, id);
      }
    }
    merged.ProcessedEgressIDs = combined;
  }
  return merged;
}

function isUniqueConstraintErrorMessage(message: string): boolean {
  return (
    message.includes('UQ_LiveKitRoomRegistry_RoomName') ||
    message.includes('2627') ||
    message.includes('2601') ||
    message.includes('23505') ||
    message.toLowerCase().includes('unique constraint') ||
    message.toLowerCase().includes('duplicate key')
  );
}

/**
 * Dual-database (SQL Server + PostgreSQL) persistent store for `LiveKitRoomRegistry`.
 * Uses atomic compare-and-set SQL statements (`INSERT ... ON CONFLICT ... WHERE ... RETURNING`
 * on PostgreSQL; trigger-safe `UPDATE ... OUTPUT ... INTO @Out` + unique-conflict retry on SQL Server)
 * with server-clock (`GETUTCDATE()` / `NOW()`) lease expiration comparisons so instances with
 * clock skew still agree on lease ownership.
 */
export class DatabaseLiveKitRoomRegistryStore implements ILiveKitRoomRegistryStore {
  private readonly offlineFallback = new InMemoryLiveKitRoomRegistryStore();

  public async GetByRoomName(
    roomName: string,
    contextUser?: UserInfo,
    provider?: IMetadataProvider,
  ): Promise<LiveKitRoomRegistryRecord | null> {
    const sqlProvider = resolveSqlProvider(provider);
    if (!sqlProvider?.ExecuteSQL) {
      return this.offlineFallback.GetByRoomName(roomName);
    }

    const schema = resolveSqlProviderSchema(sqlProvider);
    const query = isPostgreSQL(sqlProvider)
      ? `SELECT "ID", "RoomName", "HostInstanceID", "OwnerUserID", "SessionBridgeCount", "SipClaimedBy", "SipClaimExpiresAt", "TurnStateJSON", "RoomStateJSON", "UpdatedAt"
         FROM ${schema}."LiveKitRoomRegistry"
         WHERE "RoomName" = $1`
      : `SELECT [ID], [RoomName], [HostInstanceID], [OwnerUserID], [SessionBridgeCount], [SipClaimedBy], [SipClaimExpiresAt], [TurnStateJSON], [RoomStateJSON], [UpdatedAt]
         FROM [${schema}].[LiveKitRoomRegistry]
         WHERE [RoomName] = ?`;
    const rows = await sqlProvider.ExecuteSQL<RawRegistryRow>(
      query,
      [roomName],
      { description: 'LiveKitRoomRegistry.GetByRoomName', ignoreLogging: true },
      contextUser,
    );
    if (Array.isArray(rows) && rows.length > 0) {
      return normalizeRow(rows[0]);
    }
    return null;
  }

  public async TryAcquireClaim(
    roomName: string,
    holderID: string,
    leaseTtlMs: number,
    ownerUserID: string | null,
    contextUser?: UserInfo,
    provider?: IMetadataProvider,
  ): Promise<SipClaimAttemptResult> {
    const sqlProvider = resolveSqlProvider(provider);
    if (!sqlProvider?.ExecuteSQL) {
      return this.offlineFallback.TryAcquireClaim(roomName, holderID, leaseTtlMs, ownerUserID);
    }

    const ttlMs = Math.max(1, Math.trunc(leaseTtlMs));
    const schema = resolveSqlProviderSchema(sqlProvider);

    if (isPostgreSQL(sqlProvider)) {
      const query = `
        INSERT INTO ${schema}."LiveKitRoomRegistry"
          ("RoomName", "OwnerUserID", "SessionBridgeCount", "SipClaimedBy", "SipClaimExpiresAt", "UpdatedAt")
        VALUES
          ($1, $2, 0, $3, NOW() + ($4 * INTERVAL '1 millisecond'), NOW())
        ON CONFLICT ("RoomName") DO UPDATE
        SET "SipClaimedBy" = $3,
            "SipClaimExpiresAt" = NOW() + ($4 * INTERVAL '1 millisecond'),
            "OwnerUserID" = COALESCE(${schema}."LiveKitRoomRegistry"."OwnerUserID", $2),
            "UpdatedAt" = NOW()
        WHERE ${schema}."LiveKitRoomRegistry"."SipClaimedBy" IS NULL
           OR ${schema}."LiveKitRoomRegistry"."SipClaimedBy" = $3
           OR ${schema}."LiveKitRoomRegistry"."SipClaimExpiresAt" <= NOW()
        RETURNING "ID", "RoomName", "HostInstanceID", "OwnerUserID", "SessionBridgeCount", "SipClaimedBy", "SipClaimExpiresAt", "TurnStateJSON", "RoomStateJSON", "UpdatedAt"
      `;
      const rows = await sqlProvider.ExecuteSQL<RawRegistryRow>(
        query,
        [roomName, ownerUserID, holderID, ttlMs],
        { description: 'LiveKitRoomRegistry.TryAcquireClaim(pg)', ignoreLogging: true, isMutation: true },
        contextUser,
      );
      const claimed = Array.isArray(rows) && rows.length > 0 ? normalizeRow(rows[0]) : null;
      if (claimed) {
        return {
          Acquired: true,
          HolderID: claimed.SipClaimedBy,
          ExpiresAt: claimed.SipClaimExpiresAt,
          Record: claimed,
        };
      }
      const current = await this.GetByRoomName(roomName, contextUser, provider);
      return {
        Acquired: false,
        HolderID: current?.SipClaimedBy ?? null,
        ExpiresAt: current?.SipClaimExpiresAt ?? null,
        Record: current,
      };
    }

    for (let attempt = 0; attempt <= MAX_SQLSERVER_CAS_RETRIES; attempt++) {
      const updated = await this.sqlServerCasClaimUpdate(sqlProvider, schema, roomName, holderID, ttlMs, ownerUserID, contextUser);
      if (updated) {
        return {
          Acquired: true,
          HolderID: updated.SipClaimedBy,
          ExpiresAt: updated.SipClaimExpiresAt,
          Record: updated,
        };
      }

      const existing = await this.GetByRoomName(roomName, contextUser, provider);
      if (existing) {
        if (existing.SipClaimedBy === holderID) {
          return {
            Acquired: true,
            HolderID: existing.SipClaimedBy,
            ExpiresAt: existing.SipClaimExpiresAt,
            Record: existing,
          };
        }
        if (existing.SipClaimExpiresAt && existing.SipClaimExpiresAt.getTime() > Date.now()) {
          return {
            Acquired: false,
            HolderID: existing.SipClaimedBy,
            ExpiresAt: existing.SipClaimExpiresAt,
            Record: existing,
          };
        }
        // Lease expired concurrently between UPDATE and SELECT; loop to retry CAS UPDATE.
        continue;
      }

      try {
        const inserted = await this.sqlServerInsertClaim(sqlProvider, schema, roomName, holderID, ttlMs, ownerUserID, contextUser);
        if (inserted) {
          return {
            Acquired: true,
            HolderID: inserted.SipClaimedBy,
            ExpiresAt: inserted.SipClaimExpiresAt,
            Record: inserted,
          };
        }
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        if (!isUniqueConstraintErrorMessage(msg)) {
          throw err;
        }
      }
    }

    const latest = await this.GetByRoomName(roomName, contextUser, provider);
    return {
      Acquired: false,
      HolderID: latest?.SipClaimedBy ?? null,
      ExpiresAt: latest?.SipClaimExpiresAt ?? null,
      Record: latest,
    };
  }

  public async RenewClaim(
    roomName: string,
    holderID: string,
    leaseTtlMs: number,
    contextUser?: UserInfo,
    provider?: IMetadataProvider,
  ): Promise<boolean> {
    const sqlProvider = resolveSqlProvider(provider);
    if (!sqlProvider?.ExecuteSQL) {
      return this.offlineFallback.RenewClaim(roomName, holderID, leaseTtlMs);
    }

    const ttlMs = Math.max(1, Math.trunc(leaseTtlMs));
    const schema = resolveSqlProviderSchema(sqlProvider);
    if (isPostgreSQL(sqlProvider)) {
      const rows = await sqlProvider.ExecuteSQL<RawRegistryRow>(
        `UPDATE ${schema}."LiveKitRoomRegistry"
         SET "SipClaimExpiresAt" = NOW() + ($3 * INTERVAL '1 millisecond'),
             "UpdatedAt" = NOW()
         WHERE "RoomName" = $1 AND "SipClaimedBy" = $2
         RETURNING "ID"`,
        [roomName, holderID, ttlMs],
        { description: 'LiveKitRoomRegistry.RenewClaim(pg)', ignoreLogging: true, isMutation: true },
        contextUser,
      );
      return Array.isArray(rows) && rows.length > 0;
    }

    const rows = await sqlProvider.ExecuteSQL<RawRegistryRow>(
      `DECLARE @Out TABLE ([ID] UNIQUEIDENTIFIER);
       UPDATE [${schema}].[LiveKitRoomRegistry]
       SET [SipClaimExpiresAt] = DATEADD(millisecond, ?, GETUTCDATE()),
           [UpdatedAt] = GETUTCDATE()
       OUTPUT INSERTED.[ID] INTO @Out
       WHERE [RoomName] = ? AND [SipClaimedBy] = ?;
       SELECT [ID] FROM @Out;`,
      [ttlMs, roomName, holderID],
      { description: 'LiveKitRoomRegistry.RenewClaim(mssql)', ignoreLogging: true, isMutation: true },
      contextUser,
    );
    return Array.isArray(rows) && rows.length > 0;
  }

  public async ReleaseClaim(
    roomName: string,
    holderID: string,
    contextUser?: UserInfo,
    provider?: IMetadataProvider,
  ): Promise<boolean> {
    const sqlProvider = resolveSqlProvider(provider);
    if (!sqlProvider?.ExecuteSQL) {
      return this.offlineFallback.ReleaseClaim(roomName, holderID);
    }

    const schema = resolveSqlProviderSchema(sqlProvider);
    if (isPostgreSQL(sqlProvider)) {
      const rows = await sqlProvider.ExecuteSQL<RawRegistryRow>(
        `UPDATE ${schema}."LiveKitRoomRegistry"
         SET "SipClaimedBy" = NULL,
             "SipClaimExpiresAt" = NULL,
             "UpdatedAt" = NOW()
         WHERE "RoomName" = $1 AND "SipClaimedBy" = $2
         RETURNING "ID"`,
        [roomName, holderID],
        { description: 'LiveKitRoomRegistry.ReleaseClaim(pg)', ignoreLogging: true, isMutation: true },
        contextUser,
      );
      return Array.isArray(rows) && rows.length > 0;
    }

    const rows = await sqlProvider.ExecuteSQL<RawRegistryRow>(
      `DECLARE @Out TABLE ([ID] UNIQUEIDENTIFIER);
       UPDATE [${schema}].[LiveKitRoomRegistry]
       SET [SipClaimedBy] = NULL,
           [SipClaimExpiresAt] = NULL,
           [UpdatedAt] = GETUTCDATE()
       OUTPUT INSERTED.[ID] INTO @Out
       WHERE [RoomName] = ? AND [SipClaimedBy] = ?;
       SELECT [ID] FROM @Out;`,
      [roomName, holderID],
      { description: 'LiveKitRoomRegistry.ReleaseClaim(mssql)', ignoreLogging: true, isMutation: true },
      contextUser,
    );
    return Array.isArray(rows) && rows.length > 0;
  }

  public async UpsertRoomHost(
    input: UpsertRoomHostInput,
    contextUser?: UserInfo,
    provider?: IMetadataProvider,
  ): Promise<LiveKitRoomRegistryRecord | null> {
    const sqlProvider = resolveSqlProvider(provider);
    if (!sqlProvider?.ExecuteSQL) {
      return this.offlineFallback.UpsertRoomHost(input);
    }

    const schema = resolveSqlProviderSchema(sqlProvider);
    const patch = input.RoomStatePatch;
    const hasPatch = patch != null && Object.keys(patch).length > 0;

    if (!hasPatch) {
      if (isPostgreSQL(sqlProvider)) {
        const rows = await sqlProvider.ExecuteSQL<RawRegistryRow>(
          `INSERT INTO ${schema}."LiveKitRoomRegistry"
             ("RoomName", "HostInstanceID", "OwnerUserID", "SessionBridgeCount", "UpdatedAt")
           VALUES
             ($1, $2, $3, 0, NOW())
           ON CONFLICT ("RoomName") DO UPDATE
           SET "HostInstanceID" = COALESCE($2, ${schema}."LiveKitRoomRegistry"."HostInstanceID"),
               "OwnerUserID" = COALESCE($3, ${schema}."LiveKitRoomRegistry"."OwnerUserID"),
               "UpdatedAt" = NOW()
           RETURNING "ID", "RoomName", "HostInstanceID", "OwnerUserID", "SessionBridgeCount", "SipClaimedBy", "SipClaimExpiresAt", "TurnStateJSON", "RoomStateJSON", "UpdatedAt"`,
          [input.RoomName, input.HostInstanceID, input.OwnerUserID ?? null],
          { description: 'LiveKitRoomRegistry.UpsertRoomHost(pg)', ignoreLogging: true, isMutation: true },
          contextUser,
        );
        return Array.isArray(rows) && rows.length > 0 ? normalizeRow(rows[0]) : null;
      }

      return this.sqlServerUpsertHostWithoutState(sqlProvider, schema, input, contextUser);
    }

    return this.upsertRoomStateWithCas(
      sqlProvider,
      schema,
      input.RoomName,
      input.HostInstanceID,
      input.OwnerUserID ?? null,
      (currentState) => mergeRoomState(currentState, patch),
      patch.E2EEEnabled !== false,
      contextUser,
      provider,
    );
  }

  public async AdjustSessionBridgeCount(
    roomName: string,
    hostInstanceID: string,
    delta: number,
    ownerUserID: string | null,
    contextUser?: UserInfo,
    provider?: IMetadataProvider,
  ): Promise<LiveKitRoomRegistryRecord | null> {
    const sqlProvider = resolveSqlProvider(provider);
    if (!sqlProvider?.ExecuteSQL) {
      return this.offlineFallback.AdjustSessionBridgeCount(roomName, hostInstanceID, delta, ownerUserID);
    }

    const intDelta = Math.trunc(delta);
    const schema = resolveSqlProviderSchema(sqlProvider);

    if (isPostgreSQL(sqlProvider)) {
      const initialCount = Math.max(0, intDelta);
      const rows = await sqlProvider.ExecuteSQL<RawRegistryRow>(
        `INSERT INTO ${schema}."LiveKitRoomRegistry"
           ("RoomName", "HostInstanceID", "OwnerUserID", "SessionBridgeCount", "UpdatedAt")
         VALUES
           ($1, $2, $3, $4, NOW())
         ON CONFLICT ("RoomName") DO UPDATE
         SET "HostInstanceID" = $2,
             "OwnerUserID" = COALESCE(${schema}."LiveKitRoomRegistry"."OwnerUserID", $3),
             "SessionBridgeCount" = GREATEST(0, ${schema}."LiveKitRoomRegistry"."SessionBridgeCount" + $5),
             "UpdatedAt" = NOW()
         RETURNING "ID", "RoomName", "HostInstanceID", "OwnerUserID", "SessionBridgeCount", "SipClaimedBy", "SipClaimExpiresAt", "TurnStateJSON", "RoomStateJSON", "UpdatedAt"`,
        [roomName, hostInstanceID, ownerUserID, initialCount, intDelta],
        { description: 'LiveKitRoomRegistry.AdjustSessionBridgeCount(pg)', ignoreLogging: true, isMutation: true },
        contextUser,
      );
      return Array.isArray(rows) && rows.length > 0 ? normalizeRow(rows[0]) : null;
    }

    const updateRows = await sqlProvider.ExecuteSQL<RawRegistryRow>(
      `DECLARE @Out TABLE ([ID] UNIQUEIDENTIFIER, [RoomName] NVARCHAR(255), [HostInstanceID] NVARCHAR(255), [OwnerUserID] UNIQUEIDENTIFIER, [SessionBridgeCount] INT, [SipClaimedBy] NVARCHAR(255), [SipClaimExpiresAt] DATETIMEOFFSET, [TurnStateJSON] NVARCHAR(MAX), [RoomStateJSON] NVARCHAR(MAX), [UpdatedAt] DATETIMEOFFSET);
       UPDATE [${schema}].[LiveKitRoomRegistry]
       SET [HostInstanceID] = ?,
           [OwnerUserID] = COALESCE([OwnerUserID], ?),
           [SessionBridgeCount] = CASE WHEN ([SessionBridgeCount] + ?) < 0 THEN 0 ELSE ([SessionBridgeCount] + ?) END,
           [UpdatedAt] = GETUTCDATE()
       OUTPUT INSERTED.[ID], INSERTED.[RoomName], INSERTED.[HostInstanceID], INSERTED.[OwnerUserID], INSERTED.[SessionBridgeCount], INSERTED.[SipClaimedBy], INSERTED.[SipClaimExpiresAt], INSERTED.[TurnStateJSON], INSERTED.[RoomStateJSON], INSERTED.[UpdatedAt] INTO @Out
       WHERE [RoomName] = ?;
       SELECT * FROM @Out;`,
      [hostInstanceID, ownerUserID, intDelta, intDelta, roomName],
      { description: 'LiveKitRoomRegistry.AdjustSessionBridgeCount(mssql-update)', ignoreLogging: true, isMutation: true },
      contextUser,
    );
    if (Array.isArray(updateRows) && updateRows.length > 0) {
      return normalizeRow(updateRows[0]);
    }
    if (intDelta <= 0) {
      return null;
    }

    try {
      const insertRows = await sqlProvider.ExecuteSQL<RawRegistryRow>(
        `DECLARE @Out TABLE ([ID] UNIQUEIDENTIFIER, [RoomName] NVARCHAR(255), [HostInstanceID] NVARCHAR(255), [OwnerUserID] UNIQUEIDENTIFIER, [SessionBridgeCount] INT, [SipClaimedBy] NVARCHAR(255), [SipClaimExpiresAt] DATETIMEOFFSET, [TurnStateJSON] NVARCHAR(MAX), [RoomStateJSON] NVARCHAR(MAX), [UpdatedAt] DATETIMEOFFSET);
         INSERT INTO [${schema}].[LiveKitRoomRegistry]
           ([RoomName], [HostInstanceID], [OwnerUserID], [SessionBridgeCount], [UpdatedAt])
         OUTPUT INSERTED.[ID], INSERTED.[RoomName], INSERTED.[HostInstanceID], INSERTED.[OwnerUserID], INSERTED.[SessionBridgeCount], INSERTED.[SipClaimedBy], INSERTED.[SipClaimExpiresAt], INSERTED.[TurnStateJSON], INSERTED.[RoomStateJSON], INSERTED.[UpdatedAt] INTO @Out
         VALUES (?, ?, ?, ?, GETUTCDATE());
         SELECT * FROM @Out;`,
        [roomName, hostInstanceID, ownerUserID, intDelta],
        { description: 'LiveKitRoomRegistry.AdjustSessionBridgeCount(mssql-insert)', ignoreLogging: true, isMutation: true },
        contextUser,
      );
      return Array.isArray(insertRows) && insertRows.length > 0 ? normalizeRow(insertRows[0]) : null;
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (isUniqueConstraintErrorMessage(msg)) {
        return this.AdjustSessionBridgeCount(roomName, hostInstanceID, delta, ownerUserID, contextUser, provider);
      }
      throw err;
    }
  }

  public async SetTurnState(
    roomName: string,
    hostInstanceID: string | null,
    turnStateJson: string | null,
    contextUser?: UserInfo,
    provider?: IMetadataProvider,
  ): Promise<void> {
    const sqlProvider = resolveSqlProvider(provider);
    if (!sqlProvider?.ExecuteSQL) {
      return this.offlineFallback.SetTurnState(roomName, hostInstanceID, turnStateJson);
    }

    const schema = resolveSqlProviderSchema(sqlProvider);
    if (isPostgreSQL(sqlProvider)) {
      await sqlProvider.ExecuteSQL<RawRegistryRow>(
        `INSERT INTO ${schema}."LiveKitRoomRegistry"
           ("RoomName", "HostInstanceID", "SessionBridgeCount", "TurnStateJSON", "UpdatedAt")
         VALUES
           ($1, $2, 0, $3, NOW())
         ON CONFLICT ("RoomName") DO UPDATE
         SET "HostInstanceID" = COALESCE($2, ${schema}."LiveKitRoomRegistry"."HostInstanceID"),
             "TurnStateJSON" = $3,
             "UpdatedAt" = NOW()`,
        [roomName, hostInstanceID, turnStateJson],
        { description: 'LiveKitRoomRegistry.SetTurnState(pg)', ignoreLogging: true, isMutation: true },
        contextUser,
      );
      return;
    }

    const rows = await sqlProvider.ExecuteSQL<RawRegistryRow>(
      `DECLARE @Out TABLE ([ID] UNIQUEIDENTIFIER);
       UPDATE [${schema}].[LiveKitRoomRegistry]
       SET [HostInstanceID] = COALESCE(?, [HostInstanceID]),
           [TurnStateJSON] = ?,
           [UpdatedAt] = GETUTCDATE()
       OUTPUT INSERTED.[ID] INTO @Out
       WHERE [RoomName] = ?;
       SELECT [ID] FROM @Out;`,
      [hostInstanceID, turnStateJson, roomName],
      { description: 'LiveKitRoomRegistry.SetTurnState(mssql-update)', ignoreLogging: true, isMutation: true },
      contextUser,
    );
    if (Array.isArray(rows) && rows.length > 0) {
      return;
    }

    try {
      await sqlProvider.ExecuteSQL<RawRegistryRow>(
        `INSERT INTO [${schema}].[LiveKitRoomRegistry]
           ([RoomName], [HostInstanceID], [SessionBridgeCount], [TurnStateJSON], [UpdatedAt])
         VALUES (?, ?, 0, ?, GETUTCDATE())`,
        [roomName, hostInstanceID, turnStateJson],
        { description: 'LiveKitRoomRegistry.SetTurnState(mssql-insert)', ignoreLogging: true, isMutation: true },
        contextUser,
      );
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (isUniqueConstraintErrorMessage(msg)) {
        await sqlProvider.ExecuteSQL<RawRegistryRow>(
          `UPDATE [${schema}].[LiveKitRoomRegistry]
           SET [HostInstanceID] = COALESCE(?, [HostInstanceID]),
               [TurnStateJSON] = ?,
               [UpdatedAt] = GETUTCDATE()
           WHERE [RoomName] = ?`,
          [hostInstanceID, turnStateJson, roomName],
          { description: 'LiveKitRoomRegistry.SetTurnState(mssql-retry)', ignoreLogging: true, isMutation: true },
          contextUser,
        );
      } else {
        throw err;
      }
    }
  }

  public async TryMarkEgressProcessed(
    roomName: string,
    egressID: string,
    contextUser?: UserInfo,
    provider?: IMetadataProvider,
  ): Promise<boolean> {
    const sqlProvider = resolveSqlProvider(provider);
    if (!sqlProvider?.ExecuteSQL) {
      return this.offlineFallback.TryMarkEgressProcessed(roomName, egressID);
    }

    const schema = resolveSqlProviderSchema(sqlProvider);
    for (let attempt = 0; attempt <= MAX_EGRESS_CAS_RETRIES; attempt++) {
      const existing = await this.GetByRoomName(roomName, contextUser, provider);
      const state = parseRoomState(existing?.RoomStateJSON ?? null);
      if (state.ProcessedEgressIDs?.includes(egressID)) {
        return false;
      }

      const nextState: LiveKitRoomStatePayload = {
        ...state,
        ProcessedEgressIDs: appendEgressID(state.ProcessedEgressIDs, egressID),
      };
      const nextJson = JSON.stringify(nextState);
      const expectedPrevJson = existing?.RoomStateJSON ?? null;

      if (isPostgreSQL(sqlProvider)) {
        if (!existing) {
          try {
            await sqlProvider.ExecuteSQL<RawRegistryRow>(
              `INSERT INTO ${schema}."LiveKitRoomRegistry" ("RoomName", "SessionBridgeCount", "RoomStateJSON", "UpdatedAt")
               VALUES ($1, 0, $2, NOW())`,
              [roomName, nextJson],
              { description: 'LiveKitRoomRegistry.TryMarkEgressProcessed(pg-insert)', ignoreLogging: true, isMutation: true },
              contextUser,
            );
            return true;
          } catch (err) {
            const msg = err instanceof Error ? err.message : String(err);
            if (isUniqueConstraintErrorMessage(msg)) {
              continue;
            }
            throw err;
          }
        }
        const rows = await sqlProvider.ExecuteSQL<RawRegistryRow>(
          `UPDATE ${schema}."LiveKitRoomRegistry"
           SET "RoomStateJSON" = $2, "UpdatedAt" = NOW()
           WHERE "RoomName" = $1 AND "RoomStateJSON" IS NOT DISTINCT FROM $3
           RETURNING "ID"`,
          [roomName, nextJson, expectedPrevJson],
          { description: 'LiveKitRoomRegistry.TryMarkEgressProcessed(pg-cas)', ignoreLogging: true, isMutation: true },
          contextUser,
        );
        if (Array.isArray(rows) && rows.length > 0) {
          return true;
        }
        continue;
      }

      if (!existing) {
        try {
          await sqlProvider.ExecuteSQL<RawRegistryRow>(
            `INSERT INTO [${schema}].[LiveKitRoomRegistry] ([RoomName], [SessionBridgeCount], [RoomStateJSON], [UpdatedAt])
             VALUES (?, 0, ?, GETUTCDATE())`,
            [roomName, nextJson],
            { description: 'LiveKitRoomRegistry.TryMarkEgressProcessed(mssql-insert)', ignoreLogging: true, isMutation: true },
            contextUser,
          );
          return true;
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);
          if (isUniqueConstraintErrorMessage(msg)) {
            continue;
          }
          throw err;
        }
      }

      const wherePrev = expectedPrevJson === null ? '[RoomStateJSON] IS NULL' : '[RoomStateJSON] = ?';
      const params = expectedPrevJson === null ? [nextJson, roomName] : [nextJson, roomName, expectedPrevJson];
      const rows = await sqlProvider.ExecuteSQL<RawRegistryRow>(
        `DECLARE @Out TABLE ([ID] UNIQUEIDENTIFIER);
         UPDATE [${schema}].[LiveKitRoomRegistry]
         SET [RoomStateJSON] = ?, [UpdatedAt] = GETUTCDATE()
         OUTPUT INSERTED.[ID] INTO @Out
         WHERE [RoomName] = ? AND ${wherePrev};
         SELECT [ID] FROM @Out;`,
        params,
        { description: 'LiveKitRoomRegistry.TryMarkEgressProcessed(mssql-cas)', ignoreLogging: true, isMutation: true },
        contextUser,
      );
      if (Array.isArray(rows) && rows.length > 0) {
        return true;
      }
    }

    return false;
  }

  public async RecordEgressOutcome(
    input: RecordEgressOutcomeInput,
    contextUser?: UserInfo,
    provider?: IMetadataProvider,
  ): Promise<LiveKitRoomRegistryRecord | null> {
    const sqlProvider = resolveSqlProvider(provider);
    if (!sqlProvider?.ExecuteSQL) {
      return this.offlineFallback.RecordEgressOutcome(input);
    }

    const schema = resolveSqlProviderSchema(sqlProvider);
    return this.upsertRoomStateWithCas(
      sqlProvider,
      schema,
      input.RoomName,
      null,
      null,
      (currentState) => ({
        ...currentState,
        LastEgress: input.Outcome,
        ProcessedEgressIDs: appendEgressID(currentState.ProcessedEgressIDs, input.Outcome.EgressID),
      }),
      true,
      contextUser,
      provider,
    );
  }

  private async sqlServerCasClaimUpdate(
    provider: LiveKitSqlCapableProvider,
    schema: string,
    roomName: string,
    holderID: string,
    ttlMs: number,
    ownerUserID: string | null,
    contextUser?: UserInfo,
  ): Promise<LiveKitRoomRegistryRecord | null> {
    const rows = await provider.ExecuteSQL<RawRegistryRow>(
      `DECLARE @Out TABLE ([ID] UNIQUEIDENTIFIER, [RoomName] NVARCHAR(255), [HostInstanceID] NVARCHAR(255), [OwnerUserID] UNIQUEIDENTIFIER, [SessionBridgeCount] INT, [SipClaimedBy] NVARCHAR(255), [SipClaimExpiresAt] DATETIMEOFFSET, [TurnStateJSON] NVARCHAR(MAX), [RoomStateJSON] NVARCHAR(MAX), [UpdatedAt] DATETIMEOFFSET);
       UPDATE [${schema}].[LiveKitRoomRegistry]
       SET [SipClaimedBy] = ?,
           [SipClaimExpiresAt] = DATEADD(millisecond, ?, GETUTCDATE()),
           [OwnerUserID] = COALESCE([OwnerUserID], ?),
           [UpdatedAt] = GETUTCDATE()
       OUTPUT INSERTED.[ID], INSERTED.[RoomName], INSERTED.[HostInstanceID], INSERTED.[OwnerUserID], INSERTED.[SessionBridgeCount], INSERTED.[SipClaimedBy], INSERTED.[SipClaimExpiresAt], INSERTED.[TurnStateJSON], INSERTED.[RoomStateJSON], INSERTED.[UpdatedAt] INTO @Out
       WHERE [RoomName] = ?
         AND ([SipClaimedBy] IS NULL OR [SipClaimedBy] = ? OR [SipClaimExpiresAt] <= GETUTCDATE());
       SELECT * FROM @Out;`,
      [holderID, ttlMs, ownerUserID, roomName, holderID],
      { description: 'LiveKitRoomRegistry.TryAcquireClaim(mssql-update)', ignoreLogging: true, isMutation: true },
      contextUser,
    );
    return Array.isArray(rows) && rows.length > 0 ? normalizeRow(rows[0]) : null;
  }

  private async sqlServerInsertClaim(
    provider: LiveKitSqlCapableProvider,
    schema: string,
    roomName: string,
    holderID: string,
    ttlMs: number,
    ownerUserID: string | null,
    contextUser?: UserInfo,
  ): Promise<LiveKitRoomRegistryRecord | null> {
    const rows = await provider.ExecuteSQL<RawRegistryRow>(
      `DECLARE @Out TABLE ([ID] UNIQUEIDENTIFIER, [RoomName] NVARCHAR(255), [HostInstanceID] NVARCHAR(255), [OwnerUserID] UNIQUEIDENTIFIER, [SessionBridgeCount] INT, [SipClaimedBy] NVARCHAR(255), [SipClaimExpiresAt] DATETIMEOFFSET, [TurnStateJSON] NVARCHAR(MAX), [RoomStateJSON] NVARCHAR(MAX), [UpdatedAt] DATETIMEOFFSET);
       INSERT INTO [${schema}].[LiveKitRoomRegistry]
         ([RoomName], [OwnerUserID], [SessionBridgeCount], [SipClaimedBy], [SipClaimExpiresAt], [UpdatedAt])
       OUTPUT INSERTED.[ID], INSERTED.[RoomName], INSERTED.[HostInstanceID], INSERTED.[OwnerUserID], INSERTED.[SessionBridgeCount], INSERTED.[SipClaimedBy], INSERTED.[SipClaimExpiresAt], INSERTED.[TurnStateJSON], INSERTED.[RoomStateJSON], INSERTED.[UpdatedAt] INTO @Out
       VALUES (?, ?, 0, ?, DATEADD(millisecond, ?, GETUTCDATE()), GETUTCDATE());
       SELECT * FROM @Out;`,
      [roomName, ownerUserID, holderID, ttlMs],
      { description: 'LiveKitRoomRegistry.TryAcquireClaim(mssql-insert)', ignoreLogging: true, isMutation: true },
      contextUser,
    );
    return Array.isArray(rows) && rows.length > 0 ? normalizeRow(rows[0]) : null;
  }

  private async sqlServerUpsertHostWithoutState(
    provider: LiveKitSqlCapableProvider,
    schema: string,
    input: UpsertRoomHostInput,
    contextUser?: UserInfo,
  ): Promise<LiveKitRoomRegistryRecord | null> {
    const updateRows = await provider.ExecuteSQL<RawRegistryRow>(
      `DECLARE @Out TABLE ([ID] UNIQUEIDENTIFIER, [RoomName] NVARCHAR(255), [HostInstanceID] NVARCHAR(255), [OwnerUserID] UNIQUEIDENTIFIER, [SessionBridgeCount] INT, [SipClaimedBy] NVARCHAR(255), [SipClaimExpiresAt] DATETIMEOFFSET, [TurnStateJSON] NVARCHAR(MAX), [RoomStateJSON] NVARCHAR(MAX), [UpdatedAt] DATETIMEOFFSET);
       UPDATE [${schema}].[LiveKitRoomRegistry]
       SET [HostInstanceID] = COALESCE(?, [HostInstanceID]),
           [OwnerUserID] = COALESCE(?, [OwnerUserID]),
           [UpdatedAt] = GETUTCDATE()
       OUTPUT INSERTED.[ID], INSERTED.[RoomName], INSERTED.[HostInstanceID], INSERTED.[OwnerUserID], INSERTED.[SessionBridgeCount], INSERTED.[SipClaimedBy], INSERTED.[SipClaimExpiresAt], INSERTED.[TurnStateJSON], INSERTED.[RoomStateJSON], INSERTED.[UpdatedAt] INTO @Out
       WHERE [RoomName] = ?;
       SELECT * FROM @Out;`,
      [input.HostInstanceID, input.OwnerUserID ?? null, input.RoomName],
      { description: 'LiveKitRoomRegistry.UpsertRoomHost(mssql-update)', ignoreLogging: true, isMutation: true },
      contextUser,
    );
    if (Array.isArray(updateRows) && updateRows.length > 0) {
      return normalizeRow(updateRows[0]);
    }

    try {
      const insertRows = await provider.ExecuteSQL<RawRegistryRow>(
        `DECLARE @Out TABLE ([ID] UNIQUEIDENTIFIER, [RoomName] NVARCHAR(255), [HostInstanceID] NVARCHAR(255), [OwnerUserID] UNIQUEIDENTIFIER, [SessionBridgeCount] INT, [SipClaimedBy] NVARCHAR(255), [SipClaimExpiresAt] DATETIMEOFFSET, [TurnStateJSON] NVARCHAR(MAX), [RoomStateJSON] NVARCHAR(MAX), [UpdatedAt] DATETIMEOFFSET);
         INSERT INTO [${schema}].[LiveKitRoomRegistry]
           ([RoomName], [HostInstanceID], [OwnerUserID], [SessionBridgeCount], [UpdatedAt])
         OUTPUT INSERTED.[ID], INSERTED.[RoomName], INSERTED.[HostInstanceID], INSERTED.[OwnerUserID], INSERTED.[SessionBridgeCount], INSERTED.[SipClaimedBy], INSERTED.[SipClaimExpiresAt], INSERTED.[TurnStateJSON], INSERTED.[RoomStateJSON], INSERTED.[UpdatedAt] INTO @Out
         VALUES (?, ?, ?, 0, GETUTCDATE());
         SELECT * FROM @Out;`,
        [input.RoomName, input.HostInstanceID, input.OwnerUserID ?? null],
        { description: 'LiveKitRoomRegistry.UpsertRoomHost(mssql-insert)', ignoreLogging: true, isMutation: true },
        contextUser,
      );
      return Array.isArray(insertRows) && insertRows.length > 0 ? normalizeRow(insertRows[0]) : null;
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (isUniqueConstraintErrorMessage(msg)) {
        return this.sqlServerUpsertHostWithoutState(provider, schema, input, contextUser);
      }
      throw err;
    }
  }

  /**
   * Updates `RoomStateJSON` using optimistic compare-and-set with optional SQL-level sticky `E2EEEnabled`.
   * @throws When every compare-and-set attempt loses to another writer.
   */
  private async upsertRoomStateWithCas(
    sqlProvider: LiveKitSqlCapableProvider,
    schema: string,
    roomName: string,
    hostInstanceID: string | null,
    ownerUserID: string | null,
    transformState: (current: LiveKitRoomStatePayload) => LiveKitRoomStatePayload,
    stickyE2EE: boolean,
    contextUser?: UserInfo,
    provider?: IMetadataProvider,
  ): Promise<LiveKitRoomRegistryRecord | null> {
    for (let attempt = 0; attempt <= MAX_ROOM_STATE_CAS_RETRIES; attempt++) {
      const existing = await this.GetByRoomName(roomName, contextUser, provider);
      const currentState = parseRoomState(existing?.RoomStateJSON ?? null);
      const nextState = transformState(currentState);
      const nextJson = JSON.stringify(nextState);
      const expectedPrevJson = existing?.RoomStateJSON ?? null;

      if (isPostgreSQL(sqlProvider)) {
        if (!existing) {
          try {
            const insertRows = await sqlProvider.ExecuteSQL<RawRegistryRow>(
              `INSERT INTO ${schema}."LiveKitRoomRegistry"
                 ("RoomName", "HostInstanceID", "OwnerUserID", "SessionBridgeCount", "RoomStateJSON", "UpdatedAt")
               VALUES
                 ($1, $2, $3, 0, $4, NOW())
               RETURNING "ID", "RoomName", "HostInstanceID", "OwnerUserID", "SessionBridgeCount", "SipClaimedBy", "SipClaimExpiresAt", "TurnStateJSON", "RoomStateJSON", "UpdatedAt"`,
              [roomName, hostInstanceID, ownerUserID, nextJson],
              { description: 'LiveKitRoomRegistry.UpsertRoomState(pg-insert)', ignoreLogging: true, isMutation: true },
              contextUser,
            );
            if (Array.isArray(insertRows) && insertRows.length > 0) {
              return normalizeRow(insertRows[0]);
            }
          } catch (err) {
            const msg = err instanceof Error ? err.message : String(err);
            if (isUniqueConstraintErrorMessage(msg)) {
              continue;
            }
            throw err;
          }
          continue;
        }

        const roomStateExpr = stickyE2EE
          ? `CASE WHEN "RoomStateJSON" IS NOT NULL AND ("RoomStateJSON"::jsonb ->> 'E2EEEnabled') = 'true' THEN ($4::text::jsonb || '{"E2EEEnabled":true}'::jsonb)::text ELSE $4::text END`
          : '$4';
        const rows = await sqlProvider.ExecuteSQL<RawRegistryRow>(
          `UPDATE ${schema}."LiveKitRoomRegistry"
           SET "HostInstanceID" = COALESCE($2, "HostInstanceID"),
               "OwnerUserID" = COALESCE($3, "OwnerUserID"),
               "RoomStateJSON" = ${roomStateExpr},
               "UpdatedAt" = NOW()
           WHERE "RoomName" = $1 AND "RoomStateJSON" IS NOT DISTINCT FROM $5
           RETURNING "ID", "RoomName", "HostInstanceID", "OwnerUserID", "SessionBridgeCount", "SipClaimedBy", "SipClaimExpiresAt", "TurnStateJSON", "RoomStateJSON", "UpdatedAt"`,
          [roomName, hostInstanceID, ownerUserID, nextJson, expectedPrevJson],
          { description: 'LiveKitRoomRegistry.UpsertRoomState(pg-cas)', ignoreLogging: true, isMutation: true },
          contextUser,
        );
        if (Array.isArray(rows) && rows.length > 0) {
          return normalizeRow(rows[0]);
        }
        continue;
      }

      if (!existing) {
        try {
          const insertRows = await sqlProvider.ExecuteSQL<RawRegistryRow>(
            `DECLARE @Out TABLE ([ID] UNIQUEIDENTIFIER, [RoomName] NVARCHAR(255), [HostInstanceID] NVARCHAR(255), [OwnerUserID] UNIQUEIDENTIFIER, [SessionBridgeCount] INT, [SipClaimedBy] NVARCHAR(255), [SipClaimExpiresAt] DATETIMEOFFSET, [TurnStateJSON] NVARCHAR(MAX), [RoomStateJSON] NVARCHAR(MAX), [UpdatedAt] DATETIMEOFFSET);
             INSERT INTO [${schema}].[LiveKitRoomRegistry]
               ([RoomName], [HostInstanceID], [OwnerUserID], [SessionBridgeCount], [RoomStateJSON], [UpdatedAt])
             OUTPUT INSERTED.[ID], INSERTED.[RoomName], INSERTED.[HostInstanceID], INSERTED.[OwnerUserID], INSERTED.[SessionBridgeCount], INSERTED.[SipClaimedBy], INSERTED.[SipClaimExpiresAt], INSERTED.[TurnStateJSON], INSERTED.[RoomStateJSON], INSERTED.[UpdatedAt] INTO @Out
             VALUES (?, ?, ?, 0, ?, GETUTCDATE());
             SELECT * FROM @Out;`,
            [roomName, hostInstanceID, ownerUserID, nextJson],
            { description: 'LiveKitRoomRegistry.UpsertRoomState(mssql-insert)', ignoreLogging: true, isMutation: true },
            contextUser,
          );
          if (Array.isArray(insertRows) && insertRows.length > 0) {
            return normalizeRow(insertRows[0]);
          }
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);
          if (isUniqueConstraintErrorMessage(msg)) {
            continue;
          }
          throw err;
        }
        continue;
      }

      const wherePrev = expectedPrevJson === null ? '[RoomStateJSON] IS NULL' : '[RoomStateJSON] = ?';
      const roomStateExpr = stickyE2EE
        ? `CASE WHEN ISJSON([RoomStateJSON]) = 1 AND JSON_VALUE([RoomStateJSON], '$.E2EEEnabled') = 'true' THEN JSON_MODIFY(?, '$.E2EEEnabled', CAST(1 AS BIT)) ELSE ? END`
        : '?';
      const baseParams: LiveKitSqlParam[] = stickyE2EE
        ? [hostInstanceID, ownerUserID, nextJson, nextJson, roomName]
        : [hostInstanceID, ownerUserID, nextJson, roomName];
      const params: LiveKitSqlParam[] = expectedPrevJson === null ? baseParams : [...baseParams, expectedPrevJson];

      const updateRows = await sqlProvider.ExecuteSQL<RawRegistryRow>(
        `DECLARE @Out TABLE ([ID] UNIQUEIDENTIFIER, [RoomName] NVARCHAR(255), [HostInstanceID] NVARCHAR(255), [OwnerUserID] UNIQUEIDENTIFIER, [SessionBridgeCount] INT, [SipClaimedBy] NVARCHAR(255), [SipClaimExpiresAt] DATETIMEOFFSET, [TurnStateJSON] NVARCHAR(MAX), [RoomStateJSON] NVARCHAR(MAX), [UpdatedAt] DATETIMEOFFSET);
         UPDATE [${schema}].[LiveKitRoomRegistry]
         SET [HostInstanceID] = COALESCE(?, [HostInstanceID]),
             [OwnerUserID] = COALESCE(?, [OwnerUserID]),
             [RoomStateJSON] = ${roomStateExpr},
             [UpdatedAt] = GETUTCDATE()
         OUTPUT INSERTED.[ID], INSERTED.[RoomName], INSERTED.[HostInstanceID], INSERTED.[OwnerUserID], INSERTED.[SessionBridgeCount], INSERTED.[SipClaimedBy], INSERTED.[SipClaimExpiresAt], INSERTED.[TurnStateJSON], INSERTED.[RoomStateJSON], INSERTED.[UpdatedAt] INTO @Out
         WHERE [RoomName] = ? AND ${wherePrev};
         SELECT * FROM @Out;`,
        params,
        { description: 'LiveKitRoomRegistry.UpsertRoomState(mssql-cas)', ignoreLogging: true, isMutation: true },
        contextUser,
      );
      if (Array.isArray(updateRows) && updateRows.length > 0) {
        return normalizeRow(updateRows[0]);
      }
    }

    throw new Error(
      `LiveKitRoomRegistry: the room state of '${roomName}' was not saved; other writers won all ${MAX_ROOM_STATE_CAS_RETRIES + 1} attempts.`,
    );
  }
}

function resolveSqlProviderSchema(provider: LiveKitSqlCapableProvider): string {
  return resolveSchemaName(provider);
}

/**
 * Deterministic in-memory `ILiveKitRoomRegistryStore` for unit tests and multi-instance
 * simulation harnesses where two MJAPI service instances share a single backing store.
 */
export class InMemoryLiveKitRoomRegistryStore implements ILiveKitRoomRegistryStore {
  private readonly records = new Map<string, LiveKitRoomRegistryRecord>();
  private idCounter = 0;

  public async GetByRoomName(roomName: string): Promise<LiveKitRoomRegistryRecord | null> {
    const rec = this.records.get(roomName);
    return rec ? { ...rec } : null;
  }

  public async TryAcquireClaim(
    roomName: string,
    holderID: string,
    leaseTtlMs: number,
    ownerUserID: string | null,
  ): Promise<SipClaimAttemptResult> {
    const now = Date.now();
    const existing = this.records.get(roomName);
    if (
      existing &&
      existing.SipClaimedBy &&
      existing.SipClaimedBy !== holderID &&
      existing.SipClaimExpiresAt &&
      existing.SipClaimExpiresAt.getTime() > now
    ) {
      return {
        Acquired: false,
        HolderID: existing.SipClaimedBy,
        ExpiresAt: existing.SipClaimExpiresAt,
        Record: { ...existing },
      };
    }

    const expiresAt = new Date(now + Math.max(1, Math.trunc(leaseTtlMs)));
    const next: LiveKitRoomRegistryRecord = existing
      ? {
          ...existing,
          OwnerUserID: existing.OwnerUserID ?? ownerUserID,
          SipClaimedBy: holderID,
          SipClaimExpiresAt: expiresAt,
          UpdatedAt: new Date(now),
        }
      : {
          ID: `00000000-0000-0000-0000-${String(++this.idCounter).padStart(12, '0')}`,
          RoomName: roomName,
          HostInstanceID: null,
          OwnerUserID: ownerUserID,
          SessionBridgeCount: 0,
          SipClaimedBy: holderID,
          SipClaimExpiresAt: expiresAt,
          TurnStateJSON: null,
          RoomStateJSON: null,
          UpdatedAt: new Date(now),
        };
    this.records.set(roomName, next);
    return {
      Acquired: true,
      HolderID: holderID,
      ExpiresAt: expiresAt,
      Record: { ...next },
    };
  }

  public async RenewClaim(roomName: string, holderID: string, leaseTtlMs: number): Promise<boolean> {
    const existing = this.records.get(roomName);
    if (!existing || existing.SipClaimedBy !== holderID) {
      return false;
    }
    const now = Date.now();
    existing.SipClaimExpiresAt = new Date(now + Math.max(1, Math.trunc(leaseTtlMs)));
    existing.UpdatedAt = new Date(now);
    return true;
  }

  public async ReleaseClaim(roomName: string, holderID: string): Promise<boolean> {
    const existing = this.records.get(roomName);
    if (!existing || existing.SipClaimedBy !== holderID) {
      return false;
    }
    existing.SipClaimedBy = null;
    existing.SipClaimExpiresAt = null;
    existing.UpdatedAt = new Date();
    return true;
  }

  public async UpsertRoomHost(input: UpsertRoomHostInput): Promise<LiveKitRoomRegistryRecord | null> {
    const now = new Date();
    const existing = this.records.get(input.RoomName);
    const mergedState = input.RoomStatePatch
      ? JSON.stringify(mergeRoomState(parseRoomState(existing?.RoomStateJSON ?? null), input.RoomStatePatch))
      : (existing?.RoomStateJSON ?? null);
    const next: LiveKitRoomRegistryRecord = existing
      ? {
          ...existing,
          HostInstanceID: input.HostInstanceID ?? existing.HostInstanceID,
          OwnerUserID: input.OwnerUserID ?? existing.OwnerUserID,
          RoomStateJSON: mergedState,
          UpdatedAt: now,
        }
      : {
          ID: `00000000-0000-0000-0000-${String(++this.idCounter).padStart(12, '0')}`,
          RoomName: input.RoomName,
          HostInstanceID: input.HostInstanceID,
          OwnerUserID: input.OwnerUserID ?? null,
          SessionBridgeCount: 0,
          SipClaimedBy: null,
          SipClaimExpiresAt: null,
          TurnStateJSON: null,
          RoomStateJSON: mergedState,
          UpdatedAt: now,
        };
    this.records.set(input.RoomName, next);
    return { ...next };
  }

  public async AdjustSessionBridgeCount(
    roomName: string,
    hostInstanceID: string,
    delta: number,
    ownerUserID: string | null,
  ): Promise<LiveKitRoomRegistryRecord | null> {
    const now = new Date();
    const existing = this.records.get(roomName);
    if (!existing) {
      if (delta <= 0) {
        return null;
      }
      const created: LiveKitRoomRegistryRecord = {
        ID: `00000000-0000-0000-0000-${String(++this.idCounter).padStart(12, '0')}`,
        RoomName: roomName,
        HostInstanceID: hostInstanceID,
        OwnerUserID: ownerUserID,
        SessionBridgeCount: Math.max(0, Math.trunc(delta)),
        SipClaimedBy: null,
        SipClaimExpiresAt: null,
        TurnStateJSON: null,
        RoomStateJSON: null,
        UpdatedAt: now,
      };
      this.records.set(roomName, created);
      return { ...created };
    }
    existing.HostInstanceID = hostInstanceID;
    existing.OwnerUserID = existing.OwnerUserID ?? ownerUserID;
    existing.SessionBridgeCount = Math.max(0, existing.SessionBridgeCount + Math.trunc(delta));
    existing.UpdatedAt = now;
    return { ...existing };
  }

  public async SetTurnState(
    roomName: string,
    hostInstanceID: string | null,
    turnStateJson: string | null,
  ): Promise<void> {
    const now = new Date();
    const existing = this.records.get(roomName);
    if (existing) {
      existing.HostInstanceID = hostInstanceID ?? existing.HostInstanceID;
      existing.TurnStateJSON = turnStateJson;
      existing.UpdatedAt = now;
      return;
    }
    this.records.set(roomName, {
      ID: `00000000-0000-0000-0000-${String(++this.idCounter).padStart(12, '0')}`,
      RoomName: roomName,
      HostInstanceID: hostInstanceID,
      OwnerUserID: null,
      SessionBridgeCount: 0,
      SipClaimedBy: null,
      SipClaimExpiresAt: null,
      TurnStateJSON: turnStateJson,
      RoomStateJSON: null,
      UpdatedAt: now,
    });
  }

  public async TryMarkEgressProcessed(roomName: string, egressID: string): Promise<boolean> {
    const existing = this.records.get(roomName);
    const state = parseRoomState(existing?.RoomStateJSON ?? null);
    if (state.ProcessedEgressIDs?.includes(egressID)) {
      return false;
    }
    await this.UpsertRoomHost({
      RoomName: roomName,
      HostInstanceID: existing?.HostInstanceID ?? null,
      RoomStatePatch: {
        ProcessedEgressIDs: appendEgressID(state.ProcessedEgressIDs, egressID),
      },
    });
    return true;
  }

  public async RecordEgressOutcome(input: RecordEgressOutcomeInput): Promise<LiveKitRoomRegistryRecord | null> {
    const existing = this.records.get(input.RoomName);
    const state = parseRoomState(existing?.RoomStateJSON ?? null);
    return this.UpsertRoomHost({
      RoomName: input.RoomName,
      HostInstanceID: existing?.HostInstanceID ?? null,
      RoomStatePatch: {
        LastEgress: input.Outcome,
        ProcessedEgressIDs: appendEgressID(state.ProcessedEgressIDs, input.Outcome.EgressID),
      },
    });
  }

  public Clear(): void {
    this.records.clear();
  }
}

/**
 * Multi-instance coordination singleton for LiveKit rooms backed by `LiveKitRoomRegistry`.
 * Used across MJAPI instances for optimistic CAS SIP room claims, singleton extension watcher
 * leadership leases, compact turn-state fallback queries, active host ownership, and
 * idempotent egress recording completion tracking.
 */
export class LiveKitRoomRegistryService extends BaseSingleton<LiveKitRoomRegistryService> {
  private store: ILiveKitRoomRegistryStore = new DatabaseLiveKitRoomRegistryStore();

  protected constructor() {
    super();
  }

  public static get Instance(): LiveKitRoomRegistryService {
    return super.getInstance<LiveKitRoomRegistryService>();
  }

  /** Overrides the persistence store (pass `null` to restore `DatabaseLiveKitRoomRegistryStore`). */
  public SetStore(store: ILiveKitRoomRegistryStore | null): void {
    this.store = store ?? new DatabaseLiveKitRoomRegistryStore();
  }

  /** Returns the currently configured persistence store. */
  public GetStore(): ILiveKitRoomRegistryStore {
    return this.store;
  }

  /** Fetches the latest persisted registry row for `roomName`, bypassing entity caches. */
  public async GetRoomRecord(
    roomName: string,
    contextUser?: UserInfo,
    provider?: IMetadataProvider,
  ): Promise<LiveKitRoomRegistryRecord | null> {
    return this.store.GetByRoomName(roomName, contextUser, provider);
  }

  /** Attempts an optimistic CAS SIP claim on `roomName` for `holderID`. */
  public async TryClaimSipRoom(
    roomName: string,
    holderID: string,
    contextUser?: UserInfo,
    options?: { leaseTtlMs?: number; ownerUserID?: string | null; provider?: IMetadataProvider },
  ): Promise<SipClaimAttemptResult> {
    return this.store.TryAcquireClaim(
      roomName,
      holderID,
      options?.leaseTtlMs ?? DEFAULT_SIP_CLAIM_TTL_MS,
      options?.ownerUserID ?? null,
      contextUser,
      options?.provider,
    );
  }

  /** Extends an existing SIP room claim owned by `holderID`. */
  public async RenewSipLease(
    roomName: string,
    holderID: string,
    contextUser?: UserInfo,
    options?: { leaseTtlMs?: number; provider?: IMetadataProvider },
  ): Promise<boolean> {
    return this.store.RenewClaim(
      roomName,
      holderID,
      options?.leaseTtlMs ?? DEFAULT_SIP_CLAIM_TTL_MS,
      contextUser,
      options?.provider,
    );
  }

  /** Releases a SIP room claim if still owned by `holderID`. */
  public async ReleaseSipClaim(
    roomName: string,
    holderID: string,
    contextUser?: UserInfo,
    provider?: IMetadataProvider,
  ): Promise<boolean> {
    return this.store.ReleaseClaim(roomName, holderID, contextUser, provider);
  }

  /** Acquires the cluster-wide extension watcher lease so only one MJAPI instance polls active SIP rooms. */
  public async TryAcquireWatcherLease(
    holderID: string,
    contextUser?: UserInfo,
    options?: { leaseKey?: string; leaseTtlMs?: number; provider?: IMetadataProvider },
  ): Promise<boolean> {
    const result = await this.store.TryAcquireClaim(
      options?.leaseKey ?? LIVEKIT_SIP_WATCHER_LEASE_KEY,
      holderID,
      options?.leaseTtlMs ?? DEFAULT_EXTENSION_LEASE_TTL_MS,
      null,
      contextUser,
      options?.provider,
    );
    return result.Acquired;
  }

  /** Renews the cluster-wide extension watcher lease if still held by `holderID`. */
  public async RenewWatcherLease(
    holderID: string,
    contextUser?: UserInfo,
    options?: { leaseKey?: string; leaseTtlMs?: number; provider?: IMetadataProvider },
  ): Promise<boolean> {
    return this.store.RenewClaim(
      options?.leaseKey ?? LIVEKIT_SIP_WATCHER_LEASE_KEY,
      holderID,
      options?.leaseTtlMs ?? DEFAULT_EXTENSION_LEASE_TTL_MS,
      contextUser,
      options?.provider,
    );
  }

  /** Releases the cluster-wide extension watcher lease if currently held by `holderID`. */
  public async ReleaseWatcherLease(
    holderID: string,
    contextUser?: UserInfo,
    options?: { leaseKey?: string; provider?: IMetadataProvider },
  ): Promise<void> {
    await this.store.ReleaseClaim(
      options?.leaseKey ?? LIVEKIT_SIP_WATCHER_LEASE_KEY,
      holderID,
      contextUser,
      options?.provider,
    );
  }

  /** Upserts host ownership and optional room state patch for `roomName`. */
  public async UpsertRoomHost(
    input: UpsertRoomHostInput,
    contextUser?: UserInfo,
    provider?: IMetadataProvider,
  ): Promise<LiveKitRoomRegistryRecord | null> {
    return this.store.UpsertRoomHost(input, contextUser, provider);
  }

  /** Atomically adjusts `SessionBridgeCount` (clamped >= 0) when a bridge joins or leaves on `hostInstanceID`. */
  public async AdjustSessionBridgeCount(
    roomName: string,
    hostInstanceID: string,
    delta: number,
    ownerUserID: string | null,
    contextUser?: UserInfo,
    provider?: IMetadataProvider,
  ): Promise<LiveKitRoomRegistryRecord | null> {
    return this.store.AdjustSessionBridgeCount(roomName, hostInstanceID, delta, ownerUserID, contextUser, provider);
  }

  /** Persists the latest compact turn-state JSON snapshot for cross-instance fallback queries. */
  public async SetTurnState(
    roomName: string,
    hostInstanceID: string | null,
    turnState: LiveKitTurnStateInput | null,
    contextUser?: UserInfo,
    provider?: IMetadataProvider,
  ): Promise<void> {
    const serialized = turnState == null ? null : (typeof turnState === 'string' ? turnState : JSON.stringify(turnState));
    await this.store.SetTurnState(roomName, hostInstanceID, serialized, contextUser, provider);
  }

  /** Reads and parses the latest turn-state snapshot for `roomName` from the shared registry. */
  public async GetTurnState<T>(
    roomName: string,
    contextUser?: UserInfo,
    provider?: IMetadataProvider,
  ): Promise<T | null> {
    const rec = await this.store.GetByRoomName(roomName, contextUser, provider);
    if (!rec?.TurnStateJSON) {
      return null;
    }
    try {
      return JSON.parse(rec.TurnStateJSON) as T;
    } catch (err) {
      LogStatus(`[LiveKitRoomRegistry] Corrupt TurnStateJSON on room "${roomName}": ${err instanceof Error ? err.message : String(err)}`);
      return null;
    }
  }

  /** Atomically checks and marks an egress ID as claimed for processing on `roomName`. */
  public async TryClaimEgressProcessing(
    roomName: string,
    egressID: string,
    contextUser?: UserInfo,
    provider?: IMetadataProvider,
  ): Promise<boolean> {
    return this.store.TryMarkEgressProcessed(roomName, egressID, contextUser, provider);
  }

  /** Records the completion or failure outcome of an `egress_ended` event into `RoomStateJSON`. */
  public async RecordEgressOutcome(
    input: RecordEgressOutcomeInput,
    contextUser?: UserInfo,
    provider?: IMetadataProvider,
  ): Promise<LiveKitRoomRegistryRecord | null> {
    return this.store.RecordEgressOutcome(input, contextUser, provider);
  }

  /** Persists server-authoritative E2EE state for `roomName` into `RoomStateJSON`. */
  public async SetRoomE2EE(
    roomName: string,
    enabled: boolean,
    contextUser?: UserInfo,
    provider?: IMetadataProvider,
  ): Promise<LiveKitRoomRegistryRecord | null> {
    if (!roomName?.trim()) {
      return null;
    }
    return this.store.UpsertRoomHost(
      {
        RoomName: roomName,
        HostInstanceID: null,
        OwnerUserID: null,
        RoomStatePatch: { E2EEEnabled: enabled },
      },
      contextUser,
      provider,
    );
  }

  /** Returns `true` when `LiveKitRoomRegistry` records E2EE as enabled for `roomName`. */
  public async IsRoomE2EE(
    roomName: string,
    contextUser?: UserInfo,
    provider?: IMetadataProvider,
  ): Promise<boolean> {
    if (!roomName?.trim()) {
      return false;
    }
    try {
      const rec = await this.store.GetByRoomName(roomName, contextUser, provider);
      if (!rec?.RoomStateJSON) {
        return false;
      }
      const parsed = JSON.parse(rec.RoomStateJSON) as LiveKitRoomStatePayload;
      return parsed.E2EEEnabled === true;
    } catch {
      return false;
    }
  }

  /** Helper checking whether a given user UUID owns a registry row. */
  public IsRoomOwner(record: LiveKitRoomRegistryRecord | null, userID: string | undefined): boolean {
    return Boolean(record?.OwnerUserID && userID && UUIDsEqual(record.OwnerUserID, userID));
  }
}
