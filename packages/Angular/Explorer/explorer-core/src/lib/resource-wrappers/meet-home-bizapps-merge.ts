import {
  BaseEntity,
  CompositeKey,
  Metadata,
  RunView,
  type EntityInfo,
  type IMetadataProvider,
} from '@memberjunction/core';
import { EscapeSQLString, UUIDsEqual } from '@memberjunction/global';
import type { MeetingInfo } from '@memberjunction/graphql-dataprovider';

/**
 * Runtime-only entity name for the optional BizApps Tasks Meetings entity.
 * Inspected dynamically via `IMetadataProvider.EntityByName` — ZERO compile-time dependency
 * on any `@memberjunction/bizapps-*` or `@mj-biz-apps/*` package.
 */
export const BIZAPPS_MEETINGS_ENTITY_NAME = 'MJ_BizApps_Tasks: Meetings';

/** Maximum upcoming BizApps meeting rows queried per Meet Home hub refresh. */
const MAX_BIZAPPS_MEETINGS_PER_LOAD = 50; // UI page ceiling for upcoming BizApps meetings merged into Meet Home
/** Milliseconds in 24 hours used as the recent-window cutoff when filtering upcoming BizApps meetings. */
const RECENT_BIZAPPS_WINDOW_MS = 24 * 60 * 60 * 1_000; // 24h lookback so just-started or ongoing meetings stay visible

/** Lightweight `ResultType: 'simple'` projection returned from `MJ_BizApps_Tasks: Meetings`. */
export interface BizAppsMeetingSimpleRow {
  ID: string;
  Title?: string | null;
  Name?: string | null;
  Description?: string | null;
  Status?: string | null;
  StartTime?: string | null;
  ScheduledStartAt?: string | null;
  EndTime?: string | null;
  ScheduledEndAt?: string | null;
  CoreMeetingID?: string | null;
  VideoMeetingID?: string | null;
}

/** Unified, deduplicated Meet Home card model combining Core `MJ: Meetings` and optional BizApps rows. */
export interface MeetHomeUnifiedMeetingItem {
  /** Stable unique rendering key across Core and BizApps records. */
  Key: string;
  /** Core `MJ: Meetings` record when backed by MJ Meet. */
  CoreMeeting: MeetingInfo | null;
  /** Linked or standalone `MJ_BizApps_Tasks: Meetings` primary key when present. */
  BizAppsMeetingID: string | null;
  /** Entity name to navigate to when opening the linked business record. */
  SourceEntityName: string | null;
  /** Optional `SourceEntityID` from Core `MJ: Meetings` provenance. */
  SourceEntityID: string | null;
  /** Optional `SourceRecordID` (or `BizAppsMeetingID`) for 1-click "Open Business Meeting". */
  SourceRecordID: string | null;
  /** Display title for the tile. */
  Title: string;
  /** Display status (`Live`, `Scheduled`, `Ended`, `Cancelled`, or BizApps status). */
  Status: string;
  /** Scheduled or actual start ISO timestamp for sorting. */
  SortTimestamp: number;
  /** True when the tile represents an ended/past meeting eligible for Replay. */
  IsPast: boolean;
  /** True when this tile originates solely from BizApps with no Core `MJ: Meetings` row yet. */
  IsBizAppsOnly: boolean;
}

/** Result of saving an ad-hoc Core `MJ: Meetings` record into `MJ_BizApps_Tasks: Meetings`. */
export interface SaveToBizAppsResult {
  Success: boolean;
  BizAppsMeetingID?: string;
  ErrorMessage?: string;
}

/**
 * Runtime check determining whether `MJ_BizApps_Tasks: Meetings` is installed in the active metadata.
 * Uses `provider.EntityByName` when a provider is supplied (multi-provider safe) with fallback to `Metadata.Provider`.
 */
export function FindBizAppsMeetingsEntity(provider?: IMetadataProvider | null): EntityInfo | undefined {
  const md = provider ?? Metadata.Provider;
  return md?.EntityByName(BIZAPPS_MEETINGS_ENTITY_NAME);
}

/**
 * Builds a status/date `ExtraFilter` for upcoming `MJ_BizApps_Tasks: Meetings` queries using only
 * columns declared on the runtime entity metadata so old/archived rows do not crowd out upcoming calls.
 */
export function BuildBizAppsUpcomingMeetingsFilter(
  entity: EntityInfo,
  now: Date = new Date(),
): string | undefined {
  const fieldNames = new Set((entity.Fields ?? []).map((f) => f.Name));
  const clauses: string[] = [];
  if (fieldNames.has('Status')) {
    clauses.push(`Status IN ('Scheduled', 'In Progress', 'Live')`);
  }
  const cutoffIso = EscapeSQLString(new Date(now.getTime() - RECENT_BIZAPPS_WINDOW_MS).toISOString());
  const dateField = fieldNames.has('ScheduledEndAt')
    ? 'ScheduledEndAt'
    : fieldNames.has('EndTime')
      ? 'EndTime'
      : fieldNames.has('ScheduledStartAt')
        ? 'ScheduledStartAt'
        : fieldNames.has('StartTime')
          ? 'StartTime'
          : null;
  if (dateField) {
    clauses.push(`(${dateField} IS NULL OR ${dateField} >= '${cutoffIso}')`);
  }
  return clauses.length > 0 ? clauses.join(' OR ') : undefined;
}

/**
 * Loads upcoming `MJ_BizApps_Tasks: Meetings` rows using `RunView` (`ResultType: 'simple'`) when
 * the optional BizApps entity is installed; returns `[]` cleanly when uninstalled.
 */
export async function LoadBizAppsUpcomingMeetings(
  provider?: IMetadataProvider | null,
): Promise<BizAppsMeetingSimpleRow[]> {
  const entity = FindBizAppsMeetingsEntity(provider);
  if (!entity || !provider) {
    return [];
  }
  const rv = RunView.FromMetadataProvider(provider);
  const fieldNames = new Set((entity.Fields ?? []).map((f) => f.Name));
  const orderBy = fieldNames.has('ScheduledStartAt')
    ? 'ScheduledStartAt ASC'
    : fieldNames.has('StartTime')
      ? 'StartTime ASC'
      : '__mj_CreatedAt DESC';
  const result = await rv.RunView<BizAppsMeetingSimpleRow>(
    {
      EntityName: BIZAPPS_MEETINGS_ENTITY_NAME,
      ExtraFilter: BuildBizAppsUpcomingMeetingsFilter(entity),
      OrderBy: orderBy,
      MaxRows: MAX_BIZAPPS_MEETINGS_PER_LOAD,
      ResultType: 'simple',
    },
    provider.CurrentUser,
  );
  if (!result.Success || !Array.isArray(result.Results)) {
    return [];
  }
  return result.Results;
}

/**
 * Checks whether a BizApps row corresponds to `coreMeeting` using `CoreMeetingID === coreMeeting.ID`
 * (case-insensitive UUID match) first, falling back to `VideoMeetingID` matching `coreMeeting.ID`,
 * `coreMeeting.RoomName`, or `coreMeeting.JoinCode` for legacy rows.
 */
export function DoesBizAppsRowMatchCoreMeeting(
  coreMeeting: MeetingInfo,
  row: BizAppsMeetingSimpleRow,
): boolean {
  if (row.CoreMeetingID && UUIDsEqual(coreMeeting.ID, row.CoreMeetingID)) {
    return true;
  }
  const legacyRef = row.VideoMeetingID?.trim();
  if (!legacyRef) {
    return false;
  }
  if (UUIDsEqual(coreMeeting.ID, legacyRef)) {
    return true;
  }
  if (coreMeeting.RoomName && coreMeeting.RoomName.trim().toLowerCase() === legacyRef.toLowerCase()) {
    return true;
  }
  if (coreMeeting.JoinCode && coreMeeting.JoinCode.trim().toLowerCase() === legacyRef.toLowerCase()) {
    return true;
  }
  return false;
}

/**
 * Merges Core `MJ: Meetings` with optional runtime-detected `MJ_BizApps_Tasks: Meetings` rows,
 * deduplicating cleanly by `CoreMeetingID` (with `VideoMeetingID` fallback) so the same meeting
 * NEVER renders twice on Meet Home.
 */
export function MergeAndDeduplicateMeetHomeMeetings(
  coreMeetings: readonly MeetingInfo[],
  bizAppsRows: readonly BizAppsMeetingSimpleRow[],
  resolveEntityName?: (entityID: string) => string | null,
): MeetHomeUnifiedMeetingItem[] {
  const consumedBizAppsIds = new Set<string>();
  const items: MeetHomeUnifiedMeetingItem[] = [];

  for (const core of coreMeetings) {
    const matchedBizAppsRows = bizAppsRows.filter((row) => DoesBizAppsRowMatchCoreMeeting(core, row));
    for (const matchedRow of matchedBizAppsRows) {
      consumedBizAppsIds.add(matchedRow.ID.toLowerCase());
    }
    const matchedBizApps = matchedBizAppsRows[0] ?? null;

    const sourceEntityID = core.SourceEntityID ?? null;
    const resolvedCoreSourceEntityName =
      sourceEntityID && typeof resolveEntityName === 'function' ? resolveEntityName(sourceEntityID) : null;

    // Never pair BIZAPPS_MEETINGS_ENTITY_NAME with a non-BizApps core.SourceRecordID.
    // Use (resolvedCoreSourceEntityName, core.SourceRecordID) when core has explicit provenance;
    // otherwise pair (BIZAPPS_MEETINGS_ENTITY_NAME, matchedBizApps.ID) when linked via BizApps.
    let sourceEntityName: string | null = null;
    let sourceRecordID: string | null = null;
    if (core.SourceRecordID && resolvedCoreSourceEntityName) {
      sourceEntityName = resolvedCoreSourceEntityName;
      sourceRecordID = core.SourceRecordID;
    } else if (matchedBizApps) {
      sourceEntityName = BIZAPPS_MEETINGS_ENTITY_NAME;
      sourceRecordID = matchedBizApps.ID;
    } else if (core.SourceRecordID && sourceEntityID) {
      sourceEntityName = null;
      sourceRecordID = core.SourceRecordID;
    }

    items.push({
      Key: `core:${core.ID}`,
      CoreMeeting: core,
      BizAppsMeetingID: matchedBizApps?.ID ?? null,
      SourceEntityName: sourceEntityName,
      SourceEntityID: sourceEntityID,
      SourceRecordID: sourceRecordID,
      Title: core.Title,
      Status: core.Status,
      SortTimestamp: parseSortTime(core.ScheduledStartAt ?? core.StartedAt ?? core.CreatedAt),
      IsPast: core.Status === 'Ended' || core.Status === 'Cancelled',
      IsBizAppsOnly: false,
    });
  }

  for (const row of bizAppsRows) {
    if (consumedBizAppsIds.has(row.ID.toLowerCase())) {
      continue;
    }
    const status = (row.Status || 'Scheduled').trim();
    const isPast = status.toLowerCase() === 'completed' || status.toLowerCase() === 'ended' || status.toLowerCase() === 'cancelled';
    items.push({
      Key: `bizapps:${row.ID}`,
      CoreMeeting: null,
      BizAppsMeetingID: row.ID,
      SourceEntityName: BIZAPPS_MEETINGS_ENTITY_NAME,
      SourceEntityID: null,
      SourceRecordID: row.ID,
      Title: row.Title?.trim() || row.Name?.trim() || 'Business Meeting',
      Status: status,
      SortTimestamp: parseSortTime(row.ScheduledStartAt ?? row.StartTime ?? undefined),
      IsPast: isPast,
      IsBizAppsOnly: true,
    });
  }

  return items.sort((a, b) => {
    const aLive = a.Status === 'Live' ? 1 : 0;
    const bLive = b.Status === 'Live' ? 1 : 0;
    if (aLive !== bLive) {
      return bLive - aLive;
    }
    return b.SortTimestamp - a.SortTimestamp;
  });
}

/**
 * Persists an ad-hoc Core `MJ: Meetings` call into `MJ_BizApps_Tasks: Meetings` when the optional
 * BizApps entity is installed at runtime. Hydrates only fields declared in the entity's metadata
 * via `BaseEntity.LoadFromData` (zero compile-time BizApps types, zero `.Get()`/`.Set()`).
 */
export async function SaveCoreMeetingToBizApps(
  provider: IMetadataProvider,
  meeting: MeetingInfo,
): Promise<SaveToBizAppsResult> {
  const entityInfo = FindBizAppsMeetingsEntity(provider);
  if (!entityInfo) {
    return { Success: false, ErrorMessage: `${BIZAPPS_MEETINGS_ENTITY_NAME} is not installed in this environment.` };
  }

  try {
    const fieldNames = new Set((entityInfo.Fields ?? []).map((f) => f.Name));

    // Idempotency check: prevent creating duplicate BizApps rows for the same Core MJ: Meetings record.
    const existingId = await findExistingBizAppsMeetingId(provider, fieldNames, meeting.ID);
    if (existingId) {
      return { Success: true, BizAppsMeetingID: existingId };
    }

    const record = await provider.GetEntityObject<BaseEntity>(BIZAPPS_MEETINGS_ENTITY_NAME, provider.CurrentUser);
    record.NewRecord();

    const payload: Record<string, string | Date | null> = {};
    if (fieldNames.has('Title')) {
      payload['Title'] = meeting.Title;
    } else if (fieldNames.has('Name')) {
      payload['Name'] = meeting.Title;
    }
    if (fieldNames.has('Description') && meeting.Description) {
      payload['Description'] = meeting.Description;
    }
    if (fieldNames.has('CoreMeetingID')) {
      payload['CoreMeetingID'] = meeting.ID;
    }
    if (fieldNames.has('VideoMeetingID')) {
      payload['VideoMeetingID'] = meeting.ID;
    }
    if (fieldNames.has('StartTime') && (meeting.ScheduledStartAt || meeting.StartedAt)) {
      payload['StartTime'] = new Date(meeting.ScheduledStartAt ?? meeting.StartedAt!);
    }
    if (fieldNames.has('EndTime') && (meeting.ScheduledEndAt || meeting.EndedAt)) {
      payload['EndTime'] = new Date(meeting.ScheduledEndAt ?? meeting.EndedAt!);
    }

    await record.LoadFromData(payload);
    const saved = await record.Save();
    if (!saved) {
      return {
        Success: false,
        ErrorMessage: record.LatestResult?.CompleteMessage ?? 'Failed to save meeting to BizApps Meetings.',
      };
    }

    const pk = record.PrimaryKey;
    const savedId = pk.KeyValuePairs[0]?.Value != null ? String(pk.KeyValuePairs[0].Value) : undefined;
    return { Success: true, BizAppsMeetingID: savedId };
  } catch (error) {
    return {
      Success: false,
      ErrorMessage: error instanceof Error ? error.message : String(error),
    };
  }
}

/** Builds a `CompositeKey` from an entity name + record ID using metadata when available. */
export function BuildBusinessRecordCompositeKey(
  provider: IMetadataProvider | null | undefined,
  entityName: string,
  recordID: string,
): CompositeKey {
  const entityInfo = provider?.EntityByName(entityName);
  if (entityInfo) {
    return CompositeKey.FromURLSegment(entityInfo, recordID);
  }
  return CompositeKey.FromID(recordID); // first-pk-ok: fallback when optional BizApps entity metadata is absent in isolated unit tests
}

/** Checks whether a `MJ_BizApps_Tasks: Meetings` row already links to `coreMeetingID`. */
async function findExistingBizAppsMeetingId(
  provider: IMetadataProvider,
  fieldNames: ReadonlySet<string>,
  coreMeetingID: string,
): Promise<string | null> {
  if (!coreMeetingID?.trim() || typeof RunView.FromMetadataProvider !== 'function') {
    return null;
  }
  const escaped = EscapeSQLString(coreMeetingID.trim());
  const predicates: string[] = [];
  if (fieldNames.has('CoreMeetingID')) {
    predicates.push(`CoreMeetingID='${escaped}'`);
  }
  if (fieldNames.has('VideoMeetingID')) {
    predicates.push(`VideoMeetingID='${escaped}'`);
  }
  if (predicates.length === 0) {
    return null;
  }
  try {
    const rv = RunView.FromMetadataProvider(provider);
    const existing = await rv.RunView<{ ID: string }>(
      {
        EntityName: BIZAPPS_MEETINGS_ENTITY_NAME,
        ExtraFilter: predicates.join(' OR '),
        Fields: ['ID'],
        MaxRows: 1,
        SkipTotalRowCount: true,
        ResultType: 'simple',
      },
      provider.CurrentUser,
    );
    if (existing.Success && Array.isArray(existing.Results) && existing.Results.length > 0 && existing.Results[0]?.ID) {
      return existing.Results[0].ID;
    }
    return null;
  } catch {
    return null;
  }
}

function parseSortTime(iso?: string | null): number {
  if (!iso) {
    return 0;
  }
  const parsed = Date.parse(iso);
  return Number.isFinite(parsed) ? parsed : 0;
}
