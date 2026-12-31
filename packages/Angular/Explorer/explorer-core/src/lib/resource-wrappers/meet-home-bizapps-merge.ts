import {
  BaseEntity,
  CompositeKey,
  Metadata,
  RunView,
  type EntityFieldInfo,
  type EntityInfo,
  type IMetadataProvider,
  type UserInfo,
} from '@memberjunction/core';
import { EscapeSQLString, UUIDSet, UUIDsEqual } from '@memberjunction/global';
import type { MeetingInfo } from '@memberjunction/graphql-dataprovider';

/**
 * Runtime-only entity name for the optional BizApps Tasks Meetings entity.
 * Inspected dynamically via `IMetadataProvider.EntityByName` — ZERO compile-time dependency
 * on any `@memberjunction/bizapps-*` or `@mj-biz-apps/*` package.
 */
export const BIZAPPS_MEETINGS_ENTITY_NAME = 'MJ_BizApps_Tasks: Meetings';

/** Runtime-only entity name for `bizapps-common` People used to resolve `OrganizerPersonID`. */
export const BIZAPPS_PEOPLE_ENTITY_NAME = 'MJ_BizApps_Common: People';

/** Maximum upcoming BizApps meeting rows queried per Meet Home hub refresh. */
const MAX_BIZAPPS_MEETINGS_PER_LOAD = 50; // UI page ceiling for upcoming BizApps meetings merged into Meet Home
/** Milliseconds in 24 hours used as the recent-window cutoff when filtering upcoming BizApps meetings. */
const RECENT_BIZAPPS_WINDOW_MS = 24 * 60 * 60 * 1_000; // 24h lookback so just-started or ongoing meetings stay visible
/** Fallback duration (30 minutes) when a Core MJ Meet record has no explicit end timestamp. */
const DEFAULT_BIZAPPS_MEETING_DURATION_MS = 30 * 60 * 1_000; // 30m default meeting slot ensuring EndsAt > StartsAt
/** Maximum character length for `MJ_BizApps_Tasks: Meetings.Name` (`nvarchar(255)`). */
const MAX_BIZAPPS_MEETING_NAME_LENGTH = 255; // Matches __mj_BizAppsTasks.Meeting.Name nvarchar(255) column width

/** Canonical `Fields` projected from `MJ_BizApps_Tasks: Meetings` when present on runtime metadata. */
const BIZAPPS_MEETING_PROJECTION_FIELDS: readonly string[] = [
  'ID',
  'Name',
  'Description',
  'Status',
  'StartsAt',
  'EndsAt',
  'TimeZone',
  'OrganizerPersonID',
  'CoreMeetingID',
  'VideoMeetingID',
  'VideoJoinURL',
];

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * In-flight save coalescing map keyed by `(backendScope | actorID | meetingID)` so concurrent saves
 * across independent provider objects targeting the same backend coalesce into one write (R2-M8).
 */
const inFlightSavesByScopeKey = new Map<string, Promise<SaveToBizAppsResult>>();
const providerInstanceTokens = new WeakMap<IMetadataProvider, number>();
let nextProviderInstanceToken = 1;

/** Lightweight `ResultType: 'simple'` projection returned from `MJ_BizApps_Tasks: Meetings`. */
export interface BizAppsMeetingSimpleRow {
  ID: string;
  Name?: string | null;
  Description?: string | null;
  Status?: string | null;
  StartsAt?: string | null;
  EndsAt?: string | null;
  TimeZone?: string | null;
  OrganizerPersonID?: string | null;
  CoreMeetingID?: string | null;
  VideoMeetingID?: string | null;
  VideoJoinURL?: string | null;
  Visibility?: string | null;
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
  /** Display status (`Live`, `Scheduled`, `Ended`, `Cancelled`, or BizApps status such as `InProgress`). */
  Status: string;
  /** Scheduled or actual start ISO timestamp for sorting. */
  SortTimestamp: number;
  /** Optional scheduled/actual end ISO timestamp preserved from BizApps rows so ongoing calls stay on the agenda. */
  EndsAtIso: string | null;
  /** True when the tile represents an ended/past meeting eligible for Replay. */
  IsPast: boolean;
  /** True when this tile originates solely from BizApps with no Core `MJ: Meetings` row yet. */
  IsBizAppsOnly: boolean;
}

/** Optional runtime configuration when saving a Core `MJ: Meetings` call to `MJ_BizApps_Tasks: Meetings`. */
export interface SaveCoreMeetingToBizAppsOptions {
  /** Trusted public Explorer/Meet base URL (e.g. `https://app.example.com`) for absolute `VideoJoinURL` persistence. */
  PublicBaseUrl?: string | null;
}

/** Optional matching options for {@link DoesBizAppsRowMatchCoreMeeting} and {@link MergeAndDeduplicateMeetHomeMeetings}. */
export interface MeetHomeMatchOptions {
  /** Trusted public Explorer/Meet base URL used to verify absolute `VideoJoinURL` origin before matching. */
  ExpectedBaseUrl?: string | null;
}

/** Result of saving an ad-hoc Core `MJ: Meetings` record into `MJ_BizApps_Tasks: Meetings`. */
export interface SaveToBizAppsResult {
  Success: boolean;
  BizAppsMeetingID?: string;
  ErrorMessage?: string;
}

type ExistingMeetingLookupResult =
  | { Ok: true; ExistingID: string | null }
  | { Ok: false; ErrorMessage: string };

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
 * canonical columns (`Status`, `EndsAt` / `StartsAt`) declared on runtime entity metadata so old
 * or cancelled rows do not crowd out upcoming calls.
 */
export function BuildBizAppsUpcomingMeetingsFilter(
  entity: EntityInfo,
  now: Date = new Date(),
): string | undefined {
  const fieldNames = collectFieldNames(entity);
  const clauses: string[] = [];
  if (fieldNames.has('Status')) {
    clauses.push(`Status IN ('Scheduled', 'InProgress')`);
  }
  const cutoffIso = EscapeSQLString(new Date(now.getTime() - RECENT_BIZAPPS_WINDOW_MS).toISOString());
  const dateField = fieldNames.has('EndsAt') ? 'EndsAt' : fieldNames.has('StartsAt') ? 'StartsAt' : null;
  if (dateField) {
    clauses.push(`(${dateField} IS NULL OR ${dateField} >= '${cutoffIso}')`);
  }
  return clauses.length > 0 ? clauses.join(' AND ') : undefined;
}

/**
 * Loads upcoming `MJ_BizApps_Tasks: Meetings` rows using `RunView` (`ResultType: 'simple'`) when
 * the optional BizApps entity is installed; returns `[]` cleanly when uninstalled.
 * Only projects fields declared in runtime metadata so optional columns such as `CoreMeetingID`
 * work both before and after `bizapps-tasks` adds them.
 */
export async function LoadBizAppsUpcomingMeetings(
  provider?: IMetadataProvider | null,
): Promise<BizAppsMeetingSimpleRow[]> {
  const entity = FindBizAppsMeetingsEntity(provider);
  if (!entity || !provider) {
    return [];
  }
  const rv = RunView.FromMetadataProvider(provider);
  const fieldNames = collectFieldNames(entity);
  const fields = BIZAPPS_MEETING_PROJECTION_FIELDS.filter((name) => fieldNames.has(name));
  const orderBy = fieldNames.has('StartsAt') ? 'StartsAt ASC' : '__mj_CreatedAt DESC';
  const result = await rv.RunView<BizAppsMeetingSimpleRow>(
    {
      EntityName: BIZAPPS_MEETINGS_ENTITY_NAME,
      ExtraFilter: BuildBizAppsUpcomingMeetingsFilter(entity),
      OrderBy: orderBy,
      Fields: fields.length > 0 ? fields : undefined,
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
 * Checks whether a BizApps row corresponds to `coreMeeting`.
 *
 * Precedence & contradiction guard:
 * 1. If `row.CoreMeetingID` is populated, it is authoritative: returns `UUIDsEqual(coreMeeting.ID, row.CoreMeetingID)`
 *    directly and NEVER falls through to legacy `VideoMeetingID` or `VideoJoinURL` when it contradicts.
 * 2. Otherwise falls back to `VideoMeetingID` matching `coreMeeting.ID`, `RoomName`, or `JoinCode`.
 * 3. Finally matches `VideoJoinURL` ending in `/meet/<JoinCode>` (enforcing origin parity when `ExpectedBaseUrl` is known).
 */
export function DoesBizAppsRowMatchCoreMeeting(
  coreMeeting: MeetingInfo,
  row: BizAppsMeetingSimpleRow,
  options?: MeetHomeMatchOptions,
): boolean {
  return scoreBizAppsRowMatch(coreMeeting, row, options?.ExpectedBaseUrl) > 0;
}

/**
 * Merges Core `MJ: Meetings` with optional runtime-detected `MJ_BizApps_Tasks: Meetings` rows,
 * deduplicating cleanly by ranked match strength (`CoreMeetingID` > `VideoMeetingID` > `VideoJoinURL`)
 * so each BizApps row is consumed at most once and the same meeting NEVER renders twice on Meet Home.
 */
export function MergeAndDeduplicateMeetHomeMeetings(
  coreMeetings: readonly MeetingInfo[],
  bizAppsRows: readonly BizAppsMeetingSimpleRow[],
  resolveEntityName?: (entityID: string) => string | null,
  options?: MeetHomeMatchOptions,
): MeetHomeUnifiedMeetingItem[] {
  // R2-M9 & R3-M6: Global highest-score assignment where each BizApps row is only eligible for its own
  // strongest identity match(es), preventing a duplicate row's weak URL match from leaking to another meeting.
  interface MatchCandidate {
    CoreIndex: number;
    RowIndex: number;
    Score: number;
  }
  const rawCandidates: MatchCandidate[] = [];
  const maxScoreByRow = new Map<number, number>();
  for (let cIdx = 0; cIdx < coreMeetings.length; cIdx++) {
    const core = coreMeetings[cIdx]!;
    for (let rIdx = 0; rIdx < bizAppsRows.length; rIdx++) {
      const row = bizAppsRows[rIdx]!;
      const score = scoreBizAppsRowMatch(core, row, options?.ExpectedBaseUrl);
      if (score > 0) {
        rawCandidates.push({ CoreIndex: cIdx, RowIndex: rIdx, Score: score });
        const prevMax = maxScoreByRow.get(rIdx) ?? 0;
        if (score > prevMax) {
          maxScoreByRow.set(rIdx, score);
        }
      }
    }
  }
  const candidates = rawCandidates.filter((c) => c.Score === maxScoreByRow.get(c.RowIndex));
  candidates.sort((a, b) => {
    if (b.Score !== a.Score) {
      return b.Score - a.Score;
    }
    if (a.CoreIndex !== b.CoreIndex) {
      return a.CoreIndex - b.CoreIndex;
    }
    return a.RowIndex - b.RowIndex;
  });

  const primaryRowByCoreIndex = new Map<number, BizAppsMeetingSimpleRow>();
  const consumedBizAppsIds = new UUIDSet();
  // Pass 1: Assign highest-scoring unique primary BizApps row per Core meeting globally.
  for (const cand of candidates) {
    if (primaryRowByCoreIndex.has(cand.CoreIndex)) {
      continue;
    }
    const row = bizAppsRows[cand.RowIndex]!;
    if (consumedBizAppsIds.Has(row.ID)) {
      continue;
    }
    primaryRowByCoreIndex.set(cand.CoreIndex, row);
    consumedBizAppsIds.Add(row.ID);
  }
  // Pass 2: Consume any additional duplicate BizApps rows matching an already-matched Core meeting.
  for (const cand of candidates) {
    const row = bizAppsRows[cand.RowIndex]!;
    if (!consumedBizAppsIds.Has(row.ID)) {
      consumedBizAppsIds.Add(row.ID);
    }
  }

  const items: MeetHomeUnifiedMeetingItem[] = [];
  for (let cIdx = 0; cIdx < coreMeetings.length; cIdx++) {
    items.push(
      buildCoreUnifiedItem(coreMeetings[cIdx]!, primaryRowByCoreIndex.get(cIdx) ?? null, resolveEntityName),
    );
  }

  for (const row of bizAppsRows) {
    if (consumedBizAppsIds.Has(row.ID)) {
      continue;
    }
    items.push(buildBizAppsOnlyUnifiedItem(row));
  }

  return items.sort(compareUnifiedMeetingItems);
}

/**
 * Persists an ad-hoc Core `MJ: Meetings` call into `MJ_BizApps_Tasks: Meetings` when the optional
 * BizApps entity is installed at runtime. Hydrates only canonical fields declared in the entity's
 * metadata via `BaseEntity.LoadFromData` (zero compile-time BizApps types, zero `.Get()`/`.Set()`).
 *
 * Security & concurrency guarantees:
 * - Preserves restricted visibility (`Visibility = 'Private'` unless `AccessPolicy === 'Open'`).
 * - Prevents non-host/non-Owner callers from exporting restricted meetings.
 * - Captures `CurrentUser` once and aborts if the active principal switches across awaits.
 * - Fails closed when deduplication lookup fails; coalesces concurrent in-flight saves per meeting.
 */
export async function SaveCoreMeetingToBizApps(
  provider: IMetadataProvider,
  meeting: MeetingInfo,
  options?: SaveCoreMeetingToBizAppsOptions,
): Promise<SaveToBizAppsResult> {
  const entityInfo = FindBizAppsMeetingsEntity(provider);
  if (!entityInfo) {
    return { Success: false, ErrorMessage: `${BIZAPPS_MEETINGS_ENTITY_NAME} is not installed in this environment.` };
  }

  const actor = provider.CurrentUser;
  if (!actor?.ID?.trim()) {
    return { Success: false, ErrorMessage: 'You must be signed in to save this meeting to BizApps Meetings.' };
  }

  const authError = checkExportAuthorization(meeting, actor);
  if (authError) {
    return { Success: false, ErrorMessage: authError };
  }

  const flightKey = buildInFlightSaveKey(provider, actor.ID, meeting.ID);
  const existingFlight = inFlightSavesByScopeKey.get(flightKey);
  if (existingFlight) {
    return existingFlight;
  }

  const savePromise = executeSaveCoreMeetingToBizApps(provider, entityInfo, meeting, actor, options).finally(() => {
    inFlightSavesByScopeKey.delete(flightKey);
  });
  inFlightSavesByScopeKey.set(flightKey, savePromise);
  return savePromise;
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

async function executeSaveCoreMeetingToBizApps(
  provider: IMetadataProvider,
  entityInfo: EntityInfo,
  meeting: MeetingInfo,
  actor: UserInfo,
  options?: SaveCoreMeetingToBizAppsOptions,
): Promise<SaveToBizAppsResult> {
  try {
    const fieldMap = buildFieldMap(entityInfo);
    const fieldNames = new Set(fieldMap.keys());
    const joinUrl = buildCanonicalJoinUrl(meeting.JoinCode, options?.PublicBaseUrl);

    const visibilityField = fieldMap.get('Visibility');
    if (isRestrictedMeeting(meeting) && (!visibilityField || !isFieldWritableOnCreate(entityInfo, visibilityField, actor))) {
      return {
        Success: false,
        ErrorMessage: `Cannot save restricted meeting: ${BIZAPPS_MEETINGS_ENTITY_NAME} does not expose a creatable Visibility field to preserve Private access.`,
      };
    }

    // R2-M8, R3-M4, R4-H2: Refuse uncorrelated pre-migration inserts or create-denied/read-only correlation columns,
    // and only include correlation fields that are actually creatable by the actor in the final payload.
    const coreMeetingField = fieldMap.get('CoreMeetingID');
    const videoJoinField = fieldMap.get('VideoJoinURL');
    const coreMeetingIDWritable = Boolean(coreMeetingField && isFieldWritableOnCreate(entityInfo, coreMeetingField, actor));
    const videoJoinURLWritable = Boolean(videoJoinField && isFieldWritableOnCreate(entityInfo, videoJoinField, actor));
    const hasDurableCorrelationKey = coreMeetingIDWritable || Boolean(videoJoinURLWritable && joinUrl);
    if (!hasDurableCorrelationKey) {
      return {
        Success: false,
        ErrorMessage: `Cannot save meeting to ${BIZAPPS_MEETINGS_ENTITY_NAME}: no writable durable correlation field (CoreMeetingID or VideoJoinURL with JoinCode) is available to guarantee idempotent deduplication.`,
      };
    }

    const capturedHeadersSig = serializeProviderDynamicHeaders(provider);
    const dedup = await findExistingBizAppsMeetingId(
      provider,
      fieldNames,
      meeting,
      joinUrl,
      actor,
      options?.PublicBaseUrl,
    );
    if (!dedup.Ok) {
      return { Success: false, ErrorMessage: dedup.ErrorMessage };
    }
    if (dedup.ExistingID) {
      // R8-H1: Revalidate active principal & dynamic header (org) scope before returning a dedup match.
      if (!isSameActivePrincipalAndScope(provider, actor, capturedHeadersSig)) {
        return {
          Success: false,
          ErrorMessage: 'Active user or organization scope changed while resolving existing BizApps meeting; operation aborted.',
        };
      }
      return { Success: true, BizAppsMeetingID: dedup.ExistingID };
    }

    const organizerResult = await resolveOrganizerIfRequired(provider, fieldMap, actor);
    if (!organizerResult.Ok) {
      return { Success: false, ErrorMessage: organizerResult.ErrorMessage };
    }

    if (!isSameActivePrincipalAndScope(provider, actor, capturedHeadersSig)) {
      return { Success: false, ErrorMessage: 'Active user or organization scope changed while saving meeting to BizApps Meetings; operation aborted.' };
    }

    const record = await provider.GetEntityObject<BaseEntity>(BIZAPPS_MEETINGS_ENTITY_NAME, actor);
    record.NewRecord();

    const payload = buildBizAppsMeetingPayload(meeting, fieldNames, organizerResult.OrganizerPersonID, joinUrl, {
      CoreMeetingIDWritable: coreMeetingIDWritable,
      VideoJoinURLWritable: videoJoinURLWritable,
    });
    await record.LoadFromData(payload);

    // R2-M10 & R8-H1: Revalidate captured principal AND dynamic header (org/tenant) scope IMMEDIATELY before Save().
    if (!isSameActivePrincipalAndScope(provider, actor, capturedHeadersSig)) {
      return { Success: false, ErrorMessage: 'Active user or organization scope changed before persisting meeting to BizApps Meetings; operation aborted.' };
    }

    const saved = await record.Save();
    if (!saved) {
      return {
        Success: false,
        ErrorMessage: record.LatestResult?.CompleteMessage ?? 'Failed to save meeting to BizApps Meetings.',
      };
    }

    // R8-H1: Revalidate active principal & dynamic header (org) scope AFTER Save() before returning the saved ID.
    if (!isSameActivePrincipalAndScope(provider, actor, capturedHeadersSig)) {
      return {
        Success: false,
        ErrorMessage: 'Active user or organization scope changed while persisting meeting to BizApps Meetings.',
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

function isFieldWritableOnCreate(entityInfo: EntityInfo, field: EntityFieldInfo, actor: UserInfo): boolean {
  const f = field as Partial<{ ReadOnly?: boolean }>;
  if (f.ReadOnly === true) {
    return false;
  }
  // R4-H2: Honor EntityInfo.IsFieldCreatableByUser so FLS create-denied fields (which MJ silently drops on insert) are rejected fail-closed!
  if (typeof entityInfo.IsFieldCreatableByUser === 'function' && !entityInfo.IsFieldCreatableByUser(field.Name, actor)) {
    return false;
  }
  return true;
}

function serializeProviderDynamicHeaders(provider: IMetadataProvider | undefined): string {
  const withHeaders = provider as Partial<{ GetDynamicHeaders?: () => ReadonlyMap<string, string> }> | undefined;
  if (!withHeaders || typeof withHeaders.GetDynamicHeaders !== 'function') {
    return '[]';
  }
  const headers = withHeaders.GetDynamicHeaders();
  if (!headers) {
    return '[]';
  }
  const entries: Array<[string, string]> = [];
  for (const [k, v] of headers.entries()) {
    const normKey = k.trim().toLowerCase();
    if (normKey === 'x-mj-diagnostic-session') {
      continue;
    }
    entries.push([normKey, String(v ?? '')]);
  }
  entries.sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));
  return JSON.stringify(entries);
}

function isSameActivePrincipalAndScope(
  provider: IMetadataProvider,
  actor: UserInfo,
  capturedHeadersSig: string,
): boolean {
  return (
    Boolean(provider.CurrentUser && UUIDsEqual(provider.CurrentUser.ID, actor.ID)) &&
    serializeProviderDynamicHeaders(provider) === capturedHeadersSig
  );
}

function buildInFlightSaveKey(provider: IMetadataProvider, actorId: string, meetingId: string): string {
  const providerWithUrl = provider as Partial<{ URL?: string; ConfigData?: { URL?: string } }>;
  const backendOrigin = (providerWithUrl.URL ?? providerWithUrl.ConfigData?.URL ?? '').trim().toLowerCase();
  const scopePrefix = backendOrigin
    ? `url:${backendOrigin}`
    : (() => {
        let token = providerInstanceTokens.get(provider);
        if (token == null) {
          token = nextProviderInstanceToken++;
          providerInstanceTokens.set(provider, token);
        }
        return `prov:${token}`;
      })();
  const headerSig = serializeProviderDynamicHeaders(provider);
  return `${scopePrefix}|${headerSig}|${actorId.trim().toLowerCase()}|${meetingId.trim().toLowerCase()}`;
}

function isRestrictedMeeting(meeting: MeetingInfo): boolean {
  return meeting.AccessPolicy !== 'Open';
}

function checkExportAuthorization(meeting: MeetingInfo, actor: UserInfo): string | null {
  if (!isRestrictedMeeting(meeting)) {
    return null;
  }
  if (actor.Type === 'Owner' || actor.Type === 'System') {
    return null;
  }
  if (meeting.HostUserID && UUIDsEqual(meeting.HostUserID, actor.ID)) {
    return null;
  }
  return 'Only the meeting host or an Owner may export a restricted MJ Meet call to BizApps Meetings.';
}

function collectFieldNames(entity: EntityInfo): Set<string> {
  return new Set((entity.Fields ?? []).map((f) => f.Name));
}

function buildFieldMap(entity: EntityInfo): Map<string, EntityFieldInfo> {
  const map = new Map<string, EntityFieldInfo>();
  for (const field of entity.Fields ?? []) {
    map.set(field.Name, field);
  }
  return map;
}

function scoreBizAppsRowMatch(
  coreMeeting: MeetingInfo,
  row: BizAppsMeetingSimpleRow,
  expectedBaseUrl?: string | null,
): number {
  const explicitCoreId = row.CoreMeetingID?.trim();
  if (explicitCoreId) {
    // Canonical CoreMeetingID is authoritative: a mismatching ID never falls through to weak heuristics.
    return UUIDsEqual(coreMeeting.ID, explicitCoreId) ? 3 : 0;
  }
  const legacyRef = row.VideoMeetingID?.trim();
  if (legacyRef) {
    if (UUIDsEqual(coreMeeting.ID, legacyRef)) {
      return 2;
    }
    if (coreMeeting.RoomName && coreMeeting.RoomName.trim().toLowerCase() === legacyRef.toLowerCase()) {
      return 2;
    }
    if (coreMeeting.JoinCode && coreMeeting.JoinCode.trim().toLowerCase() === legacyRef.toLowerCase()) {
      return 2;
    }
  }
  return doesJoinUrlMatchJoinCode(row.VideoJoinURL, coreMeeting.JoinCode, expectedBaseUrl) ? 1 : 0;
}

function buildCoreUnifiedItem(
  core: MeetingInfo,
  matchedBizApps: BizAppsMeetingSimpleRow | null,
  resolveEntityName?: (entityID: string) => string | null,
): MeetHomeUnifiedMeetingItem {
  const sourceEntityID = core.SourceEntityID ?? null;
  const resolvedCoreSourceEntityName =
    sourceEntityID && typeof resolveEntityName === 'function' ? resolveEntityName(sourceEntityID) : null;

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

  return {
    Key: `core:${core.ID}`,
    CoreMeeting: core,
    BizAppsMeetingID: matchedBizApps?.ID ?? null,
    SourceEntityName: sourceEntityName,
    SourceEntityID: sourceEntityID,
    SourceRecordID: sourceRecordID,
    Title: core.Title,
    Status: core.Status,
    SortTimestamp: parseSortTime(core.ScheduledStartAt ?? core.StartedAt ?? core.CreatedAt),
    EndsAtIso: core.ScheduledEndAt ?? core.EndedAt ?? null,
    IsPast: core.Status === 'Ended' || core.Status === 'Cancelled',
    IsBizAppsOnly: false,
  };
}

function buildBizAppsOnlyUnifiedItem(row: BizAppsMeetingSimpleRow): MeetHomeUnifiedMeetingItem {
  const status = (row.Status || 'Scheduled').trim();
  const normalized = status.toLowerCase();
  const isPast = normalized === 'completed' || normalized === 'cancelled';
  return {
    Key: `bizapps:${row.ID}`,
    CoreMeeting: null,
    BizAppsMeetingID: row.ID,
    SourceEntityName: BIZAPPS_MEETINGS_ENTITY_NAME,
    SourceEntityID: null,
    SourceRecordID: row.ID,
    Title: row.Name?.trim() || 'Business Meeting',
    Status: status,
    SortTimestamp: parseSortTime(row.StartsAt ?? undefined),
    EndsAtIso: row.EndsAt ?? null,
    IsPast: isPast,
    IsBizAppsOnly: true,
  };
}

function compareUnifiedMeetingItems(a: MeetHomeUnifiedMeetingItem, b: MeetHomeUnifiedMeetingItem): number {
  const aLive = isLiveStatus(a.Status) ? 1 : 0;
  const bLive = isLiveStatus(b.Status) ? 1 : 0;
  if (aLive !== bLive) {
    return bLive - aLive;
  }
  return b.SortTimestamp - a.SortTimestamp;
}

function isLiveStatus(status: string): boolean {
  return status === 'Live' || status === 'InProgress';
}

function doesJoinUrlMatchJoinCode(
  joinUrl: string | null | undefined,
  joinCode: string | null | undefined,
  expectedBaseUrl?: string | null,
): boolean {
  const cleanUrl = joinUrl?.trim();
  const cleanCode = joinCode?.trim();
  if (!cleanUrl || !cleanCode) {
    return false;
  }
  const expectedSuffix = `/meet/${encodeURIComponent(cleanCode).toLowerCase()}`;
  // R3-M5: Treat protocol-relative URLs (`//other.test/meet/...`) as cross-origin URLs, NOT relative paths!
  if (cleanUrl.startsWith('/') && !cleanUrl.startsWith('//')) {
    const pathOnly = (cleanUrl.split(/[?#]/)[0] ?? '').replace(/\/+$/, '').toLowerCase();
    return pathOnly === expectedSuffix || pathOnly.endsWith(expectedSuffix);
  }
  try {
    const normalizedUrl = cleanUrl.startsWith('//') ? `https:${cleanUrl}` : cleanUrl;
    const parsed = new URL(normalizedUrl);
    if (expectedBaseUrl?.trim()) {
      const expected = new URL(expectedBaseUrl.trim());
      if (parsed.origin.toLowerCase() !== expected.origin.toLowerCase()) {
        return false;
      }
    }
    const cleanPath = parsed.pathname.replace(/\/+$/, '').toLowerCase();
    return cleanPath === expectedSuffix || cleanPath.endsWith(expectedSuffix);
  } catch {
    return false;
  }
}

function buildCanonicalJoinUrl(joinCode: string | null | undefined, publicBaseUrl?: string | null): string | null {
  const cleanCode = joinCode?.trim();
  if (!cleanCode) {
    return null;
  }
  const suffix = `/meet/${encodeURIComponent(cleanCode)}`;
  const rawBase = publicBaseUrl?.trim() ?? '';
  if (!rawBase) {
    return suffix;
  }
  let normalizedBase = rawBase;
  while (normalizedBase.endsWith('/')) {
    normalizedBase = normalizedBase.slice(0, -1);
  }
  return normalizedBase ? `${normalizedBase}${suffix}` : suffix;
}

function mapCoreStatusToBizAppsStatus(status: MeetingInfo['Status']): 'Scheduled' | 'InProgress' | 'Completed' | 'Cancelled' {
  switch (status) {
    case 'Live':
      return 'InProgress';
    case 'Ended':
      return 'Completed';
    case 'Cancelled':
      return 'Cancelled';
    case 'Scheduled':
    default:
      return 'Scheduled';
  }
}

function resolveMeetingWindow(meeting: MeetingInfo): { StartsAt: Date; EndsAt: Date } {
  const startRaw = meeting.ScheduledStartAt ?? meeting.StartedAt ?? meeting.CreatedAt;
  const startMs = startRaw ? Date.parse(startRaw) : NaN;
  const startsAt = Number.isFinite(startMs) ? new Date(startMs) : new Date();

  const endRaw = meeting.ScheduledEndAt ?? meeting.EndedAt;
  const endMs = endRaw ? Date.parse(endRaw) : NaN;
  const endsAt =
    Number.isFinite(endMs) && endMs > startsAt.getTime()
      ? new Date(endMs)
      : new Date(startsAt.getTime() + DEFAULT_BIZAPPS_MEETING_DURATION_MS);

  return { StartsAt: startsAt, EndsAt: endsAt };
}

function resolveValidTimeZone(): string {
  try {
    const tz = Intl.DateTimeFormat().resolvedOptions().timeZone;
    if (tz && tz.trim().length > 0) {
      return tz.trim();
    }
  } catch {
    // Fall back to UTC when Intl timeZone is unavailable
  }
  return 'UTC';
}

function buildBizAppsMeetingPayload(
  meeting: MeetingInfo,
  fieldNames: ReadonlySet<string>,
  organizerPersonID: string | null,
  joinUrl: string | null,
  writableCorrelation: { CoreMeetingIDWritable: boolean; VideoJoinURLWritable: boolean },
): Record<string, string | Date | null> {
  const payload: Record<string, string | Date | null> = {};
  const { StartsAt, EndsAt } = resolveMeetingWindow(meeting);
  const cleanTitle = (meeting.Title?.trim() || 'MJ Meet Call').slice(0, MAX_BIZAPPS_MEETING_NAME_LENGTH);

  if (fieldNames.has('Name')) {
    payload['Name'] = cleanTitle;
  }
  if (fieldNames.has('Description') && meeting.Description) {
    payload['Description'] = meeting.Description;
  }
  if (fieldNames.has('Status')) {
    payload['Status'] = mapCoreStatusToBizAppsStatus(meeting.Status);
  }
  if (fieldNames.has('StartsAt')) {
    payload['StartsAt'] = StartsAt;
  }
  if (fieldNames.has('EndsAt')) {
    payload['EndsAt'] = EndsAt;
  }
  if (fieldNames.has('ActualStartedAt') && meeting.StartedAt) {
    const actualStartMs = Date.parse(meeting.StartedAt);
    if (Number.isFinite(actualStartMs)) {
      payload['ActualStartedAt'] = new Date(actualStartMs);
    }
  }
  if (fieldNames.has('ActualEndedAt') && meeting.EndedAt) {
    const actualEndMs = Date.parse(meeting.EndedAt);
    if (Number.isFinite(actualEndMs)) {
      payload['ActualEndedAt'] = new Date(actualEndMs);
    }
  }
  if (fieldNames.has('TimeZone')) {
    payload['TimeZone'] = resolveValidTimeZone();
  }
  if (fieldNames.has('LocationType')) {
    payload['LocationType'] = 'Virtual';
  }
  if (fieldNames.has('Visibility')) {
    payload['Visibility'] = isRestrictedMeeting(meeting) ? 'Private' : 'Standard';
  }
  if (fieldNames.has('OrganizerPersonID') && organizerPersonID) {
    payload['OrganizerPersonID'] = organizerPersonID;
  }
  // Only write CoreMeetingID / VideoJoinURL when metadata exposes the column AND the actor has Create permission (R4-H2).
  // Never write VideoMeetingID directly from client code: MeetingEntityServer reserves it for video provider sync.
  if (fieldNames.has('CoreMeetingID') && writableCorrelation.CoreMeetingIDWritable) {
    payload['CoreMeetingID'] = meeting.ID;
  }
  if (fieldNames.has('VideoJoinURL') && writableCorrelation.VideoJoinURLWritable && joinUrl) {
    payload['VideoJoinURL'] = joinUrl;
  }
  return payload;
}

async function resolveOrganizerIfRequired(
  provider: IMetadataProvider,
  fieldMap: ReadonlyMap<string, EntityFieldInfo>,
  actor: UserInfo,
): Promise<{ Ok: true; OrganizerPersonID: string | null } | { Ok: false; ErrorMessage: string }> {
  const organizerField = fieldMap.get('OrganizerPersonID');
  if (!organizerField) {
    return { Ok: true, OrganizerPersonID: null };
  }
  const personId = await resolveOrganizerPersonId(provider, actor);
  if (!personId && organizerField.AllowsNull === false) {
    return {
      Ok: false,
      ErrorMessage: `Cannot save meeting to ${BIZAPPS_MEETINGS_ENTITY_NAME}: your user account is not linked to a Person record in ${BIZAPPS_PEOPLE_ENTITY_NAME}.`,
    };
  }
  return { Ok: true, OrganizerPersonID: personId };
}

/**
 * Resolves the `MJ_BizApps_Common: People.ID` for `user` using:
 * 1. `user.LinkedEntityID` / `LinkedEntityRecordID` when it points to `People` or an IS-A subtype of `People`.
 * 2. Fallback query on `MJ_BizApps_Common: People` by `LinkedUserID` when that entity & field exist.
 */
async function resolveOrganizerPersonId(
  provider: IMetadataProvider,
  user: UserInfo,
): Promise<string | null> {
  if (!user?.ID?.trim()) {
    return null;
  }
  const fromUserLink = personIdFromUserLink(provider, user);
  if (fromUserLink) {
    return fromUserLink;
  }
  const peopleEntity = provider.EntityByName(BIZAPPS_PEOPLE_ENTITY_NAME);
  if (!peopleEntity || typeof RunView.FromMetadataProvider !== 'function') {
    return null;
  }
  const peopleFields = collectFieldNames(peopleEntity);
  if (!peopleFields.has('LinkedUserID')) {
    return null;
  }
  const rv = RunView.FromMetadataProvider(provider);
  const res = await rv.RunView<{ ID: string }>(
    {
      EntityName: BIZAPPS_PEOPLE_ENTITY_NAME,
      ExtraFilter: `LinkedUserID='${EscapeSQLString(user.ID)}'`,
      Fields: ['ID'],
      MaxRows: 1,
      SkipTotalRowCount: true,
      ResultType: 'simple',
    },
    user,
  );
  return res.Success && res.Results.length > 0 && res.Results[0]?.ID ? res.Results[0].ID : null;
}

function personIdFromUserLink(provider: IMetadataProvider, user: UserInfo): string | null {
  const linkedEntityID = typeof user.LinkedEntityID === 'string' ? user.LinkedEntityID.trim() : '';
  const linkedRecordID = typeof user.LinkedEntityRecordID === 'string' ? user.LinkedEntityRecordID.trim() : '';
  if (!UUID_PATTERN.test(linkedEntityID) || !UUID_PATTERN.test(linkedRecordID)) {
    return null;
  }
  const peopleEntityIds = collectPeopleEntityHierarchyIds(provider);
  return peopleEntityIds.Has(linkedEntityID) ? linkedRecordID : null;
}

function collectPeopleEntityHierarchyIds(provider: IMetadataProvider): UUIDSet {
  const ids = new UUIDSet();
  const people = provider.EntityByName(BIZAPPS_PEOPLE_ENTITY_NAME);
  if (!people) {
    return ids;
  }
  ids.Add(people.ID);
  const entities = provider.Entities ?? [];
  let grew = true;
  while (grew) {
    grew = false;
    for (const entity of entities) {
      if (entity.ParentID && ids.Has(entity.ParentID) && !ids.Has(entity.ID)) {
        ids.Add(entity.ID);
        grew = true;
      }
    }
  }
  return ids;
}

/**
 * Checks whether a `MJ_BizApps_Tasks: Meetings` row already links to `meeting` via `CoreMeetingID`,
 * `VideoMeetingID`, or canonical `VideoJoinURL`. Fails closed if the lookup query itself fails.
 */
async function findExistingBizAppsMeetingId(
  provider: IMetadataProvider,
  fieldNames: ReadonlySet<string>,
  meeting: MeetingInfo,
  joinUrl: string | null,
  actor: UserInfo,
  expectedBaseUrl?: string | null,
): Promise<ExistingMeetingLookupResult> {
  const coreMeetingID = meeting.ID?.trim();
  if (!coreMeetingID || typeof RunView.FromMetadataProvider !== 'function') {
    return { Ok: true, ExistingID: null };
  }
  const escaped = EscapeSQLString(coreMeetingID);
  const predicates: string[] = [];
  if (fieldNames.has('CoreMeetingID')) {
    predicates.push(`CoreMeetingID='${escaped}'`);
  }
  // R3-M3: Check VideoMeetingID against ALL display-matching keys (ID, RoomName, JoinCode) so save dedup matches display matching.
  if (fieldNames.has('VideoMeetingID')) {
    const videoIdCandidates = new Set<string>([coreMeetingID]);
    if (meeting.RoomName?.trim()) {
      videoIdCandidates.add(meeting.RoomName.trim());
    }
    if (meeting.JoinCode?.trim()) {
      videoIdCandidates.add(meeting.JoinCode.trim());
    }
    const escapedList = Array.from(videoIdCandidates)
      .map((val) => `'${EscapeSQLString(val)}'`)
      .join(', ');
    predicates.push(videoIdCandidates.size === 1 ? `VideoMeetingID=${escapedList}` : `VideoMeetingID IN (${escapedList})`);
  }
  if (fieldNames.has('VideoJoinURL') && joinUrl) {
    predicates.push(`VideoJoinURL='${EscapeSQLString(joinUrl)}'`);
    const relativeJoin = buildCanonicalJoinUrl(meeting.JoinCode, null);
    if (relativeJoin && relativeJoin !== joinUrl) {
      predicates.push(`VideoJoinURL='${EscapeSQLString(relativeJoin)}'`);
    }
  }
  if (predicates.length === 0) {
    return { Ok: true, ExistingID: null };
  }
  const fields: string[] = ['ID'];
  for (const col of ['CoreMeetingID', 'VideoMeetingID', 'VideoJoinURL', 'Visibility'] as const) {
    if (fieldNames.has(col)) {
      fields.push(col);
    }
  }

  const rv = RunView.FromMetadataProvider(provider);
  const existing = await rv.RunView<BizAppsMeetingSimpleRow>(
    {
      EntityName: BIZAPPS_MEETINGS_ENTITY_NAME,
      ExtraFilter: predicates.join(' OR '),
      Fields: fields,
      MaxRows: 10,
      SkipTotalRowCount: true,
      ResultType: 'simple',
    },
    actor,
  );
  if (!existing.Success) {
    return {
      Ok: false,
      ErrorMessage: `Unable to verify existing BizApps meeting before saving: ${existing.ErrorMessage ?? 'query failed'}`,
    };
  }
  const rows = Array.isArray(existing.Results) ? existing.Results : [];
  if (rows.length === 0) {
    return { Ok: true, ExistingID: null };
  }

  // R2-M7: Rank candidate rows with the same scoring policy used for display matching (rejecting contradictory CoreMeetingID).
  const ranked = rows
    .map((row) => ({ Row: row, Score: scoreBizAppsRowMatch(meeting, row, expectedBaseUrl) }))
    .filter((entry) => entry.Score > 0)
    .sort((a, b) => b.Score - a.Score);

  const best = ranked[0]?.Row ?? (rows.length === 1 && !rows[0]!.CoreMeetingID && !rows[0]!.VideoMeetingID && !rows[0]!.VideoJoinURL ? rows[0]! : null);
  if (!best?.ID) {
    return { Ok: true, ExistingID: null };
  }

  // R2-M7 & R3-M4: Refuse attaching a restricted Core meeting to any existing BizApps row whose Visibility is NOT explicitly 'Private'!
  if (isRestrictedMeeting(meeting) && fieldNames.has('Visibility')) {
    const vis = typeof best.Visibility === 'string' ? best.Visibility.trim().toLowerCase() : '';
    if (vis !== 'private') {
      return {
        Ok: false,
        ErrorMessage: `Existing BizApps meeting '${best.ID}' has Visibility='${best.Visibility ?? 'null'}', which cannot preserve Private access for this restricted MJ Meet call.`,
      };
    }
  }
  return { Ok: true, ExistingID: best.ID };
}

function parseSortTime(iso?: string | null): number {
  if (!iso) {
    return 0;
  }
  const parsed = Date.parse(iso);
  return Number.isFinite(parsed) ? parsed : 0;
}
