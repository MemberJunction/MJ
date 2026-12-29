/**
 * @fileoverview Meeting-Room recording start: where a LiveKit room recording is written, and starting it there.
 *
 * A recording is written by LiveKit egress and later registered as an `MJ: Files` row that MJStorage reads
 * ({@link RegisterMeetingRecordingFile}). Both sides must mean the same bucket and the same object key, so this module
 * derives the egress sink from the one MJStorage account that registration reads: the first account of the provider
 * named by `MJ_MEETING_RECORDING_STORAGE_PROVIDER`. The deployment configures the bucket once, as that account's
 * credential, and the object key comes from that account's driver, so the bucket and key cannot drift apart.
 *
 * Only providers that LiveKit egress can upload to can hold meeting recordings: `AWS S3 Storage`,
 * `Google Cloud Storage` and `Azure Blob Storage`. Any other provider fails the start with a message saying so.
 * With the setting unset, recordings go to the egress server's own storage, as they did before it existed.
 *
 * @module @memberjunction/server
 */

import { IMetadataProvider, LogError, LogStatus, RunView, UserInfo } from '@memberjunction/core';
import { EscapeSQLString, UUIDsEqual } from '@memberjunction/global';
import type { MJMeetingEntity, MJMeetingRecordingSegmentEntity } from '@memberjunction/core-entities';
import { UserCache } from '@memberjunction/generic-database-provider';
import { FileStorageEngine, ResolveAccountStorageConfig, type AccountStorageConfig } from '@memberjunction/storage';
import {
  E2EERecordingUnsupportedError,
  LiveKitEgressService,
  LiveKitParticipantService,
  LiveKitRoomRegistryService,
  NormalizeRecordingMode,
  RecordingMimeTypeForMode,
  type EgressStorageSink,
  type WebhookEgressType,
  type MeetingRecordingMode,
  type RecordingFileType,
  type RecordingInfo,
  type RecordingStorageStatus,
  type TrackRecordingInfo,
} from '@memberjunction/livekit-room-server';
import {
  CorrelateRecordingStart,
  RegisterEgressRecordingFile,
  ResolveStorageAccountForProvider,
  type EgressRecordingRegistrationOptions,
  type EgressRecordingRegistrationResult,
} from './meetingRecordingRegistration.js';

/**
 * The env var naming the `MJ: File Storage Providers` id whose account holds meeting recordings. Registration reads the
 * same variable (it can also take the id as an explicit override); both must resolve the same account.
 */
export const MEETING_RECORDING_STORAGE_PROVIDER_ENV = 'MJ_MEETING_RECORDING_STORAGE_PROVIDER';

/** The MJStorage driver keys whose storage LiveKit egress can upload to. */
const AWS_S3_DRIVER_KEY = 'AWS S3 Storage';
const GCS_DRIVER_KEY = 'Google Cloud Storage';
const AZURE_DRIVER_KEY = 'Azure Blob Storage';

/** Where a meeting recording is written. */
export interface MeetingRecordingStorage {
  /** The upload target handed to LiveKit egress. */
  Sink: EgressStorageSink;
  /**
   * The key egress writes an object name under. For a recording account it is the key that account's MJStorage driver
   * reads the name from (its key prefix included, wherever the driver took it from), so the key LiveKit reports back is
   * one registration resolves to the same object.
   */
  StorageKey: (objectName: string) => string;
}

/**
 * Resolves where meeting recordings are written.
 *
 * - With `MJ_MEETING_RECORDING_STORAGE_PROVIDER` set: the sink is built from that provider's first MJStorage account,
 *   and keys come from the account's driver.
 * - Unset: the egress server's own storage (`ServerConfigured`), as before this setting existed. That works only on a
 *   self-hosted egress server configured with storage; LiveKit Cloud refuses it, and the recording is not registered.
 *
 * @throws Error naming what is wrong with a configured provider: no account, a provider LiveKit cannot write to, or a
 *   value the sink needs.
 */
export async function ResolveMeetingRecordingStorage(contextUser: UserInfo, provider: IMetadataProvider): Promise<MeetingRecordingStorage> {
  const providerID = process.env[MEETING_RECORDING_STORAGE_PROVIDER_ENV];
  if (!providerID) {
    LogStatus(
      `[MeetingRecording] ${MEETING_RECORDING_STORAGE_PROVIDER_ENV} is not set: recording to the egress server's own storage. ` +
        'LiveKit Cloud has none and will refuse the recording.',
    );
    return { Sink: { Kind: 'ServerConfigured' }, StorageKey: (objectName) => objectName };
  }

  await FileStorageEngine.Instance.Config(false, contextUser, provider);
  const accountID = ResolveStorageAccountForProvider(providerID);
  const resolved = accountID ? FileStorageEngine.Instance.GetAccountWithProvider(accountID) : null;
  if (!accountID || !resolved) {
    throw new Error(`No MJStorage account is linked to the meeting recording provider '${providerID}'. Create a File Storage Account for it.`);
  }

  const config = await ResolveAccountStorageConfig({ accountEntity: resolved.account, providerEntity: resolved.provider, contextUser });
  const sink = BuildEgressSink(resolved.provider.ServerDriverKey, config.Values, resolved.account.Name);
  const driver = await FileStorageEngine.Instance.GetDriver(accountID, contextUser);
  return { Sink: sink, StorageKey: (objectName) => driver.GetStorageKey(objectName) };
}

/**
 * Maps an MJStorage account's driver config to the egress sink for the same storage. Pure: the caller has already
 * resolved the values. The driver's own environment fallbacks (`STORAGE_AWS_*` and so on) are not read here, so a
 * missing value fails loudly instead of pointing the egress somewhere else.
 *
 * @param driverKey The provider's `ServerDriverKey`.
 * @param values The account's driver config values (from `ResolveAccountStorageConfig`).
 * @param accountName The account's name, for error messages.
 * @throws Error when the provider cannot be an egress sink, or a value the sink needs is missing.
 */
export function BuildEgressSink(driverKey: string, values: AccountStorageConfig['Values'], accountName: string): EgressStorageSink {
  const read = (field: string): string => readConfigString(values, field, accountName);
  switch (driverKey) {
    case AWS_S3_DRIVER_KEY:
      return { Kind: 'S3', Bucket: read('defaultBucket'), Region: read('region'), AccessKey: read('accessKeyID'), Secret: read('secretAccessKey') };
    case GCS_DRIVER_KEY:
      return { Kind: 'GCP', Bucket: read('defaultBucket'), CredentialsJSON: readKeyJSON(values, accountName) };
    case AZURE_DRIVER_KEY:
      return { Kind: 'Azure', AccountName: read('accountName'), AccountKey: read('accountKey'), ContainerName: read('defaultContainer') };
    default:
      throw new Error(
        `The meeting recording account '${accountName}' uses the '${driverKey}' storage provider, which LiveKit cannot write recordings to. ` +
          `Use an ${AWS_S3_DRIVER_KEY}, ${GCS_DRIVER_KEY} or ${AZURE_DRIVER_KEY} provider.`,
      );
  }
}

const MEETING_ENTITY = 'MJ: Meetings';
const RECORDING_SEGMENT_ENTITY = 'MJ: Meeting Recording Segments';

/** Options for starting or resuming a meeting room recording segment. */
export interface StartMeetingRecordingOptions {
  /** Optional LiveKit composite layout (ignored when `RecordingMode === 'AudioOnly'`). */
  Layout?: string;
  /** Capture mode (`'Composite'` default, `'AudioOnly'`, or `'PerTrack'`). */
  RecordingMode?: MeetingRecordingMode;
  /** Optional encoded container format (`'MP4'` or `'OGG'`). Defaults to `'MP4'`. */
  FileType?: RecordingFileType;
  /** When true, signals that E2EE is enabled on the meeting/room (server refuses cloud egress). */
  E2EEEnabled?: boolean;
}

/** Parameters for {@link StartAudioOnlyRoomRecording}. */
export interface StartAudioOnlyRecordingStorageParams {
  /** The LiveKit room name to record. */
  RoomName: string;
  /** Encoded audio container format (`'OGG'` default, or `'MP4'`). */
  FileType?: RecordingFileType;
  /**
   * Optional relative filename stem/name (e.g. `'call-audio.ogg'`); a unique timestamp+sequence suffix is
   * appended before the extension so repeated recordings in the same room never overwrite each other.
   * Defaults to `<timestamp>-<seq>.<ogg|mp4>`.
   */
  FileName?: string;
  /**
   * When true, calls {@link CorrelateRecordingStart} on start to stamp `Conversation.EgressID`
   * (and clear any prior `Conversation.RecordingFileID`) on the room's Meeting-Room Conversation.
   */
  CorrelateConversation?: boolean;
  /** When true, signals that E2EE is enabled on the room (server refuses cloud egress). */
  E2EEEnabled?: boolean;
}

/** Parameters for {@link StartTrackEgressRecording}. */
export interface StartTrackRecordingStorageParams {
  /** The LiveKit room name containing the track. */
  RoomName: string;
  /** The LiveKit track SID (`TR_...`) to record. */
  TrackID: string;
  /** File extension for the direct track file (default: `'ogg'`). */
  FileExtension?: string;
  /** When true, omits LiveKit's JSON manifest sidecar alongside the recorded track file. */
  DisableManifest?: boolean;
  /**
   * @deprecated Track egresses are independent of the room's full recording and never stamp or clear
   * `Conversation.RecordingFileID` / `Conversation.EgressID`. Ignored.
   */
  CorrelateConversation?: boolean;
  /** When true, signals that E2EE is enabled on the room (server refuses cloud egress). */
  E2EEEnabled?: boolean;
}

/** Parameters for {@link StopAndRegisterEgressRecording}. */
export interface StopAndRegisterEgressRecordingParams {
  /** The LiveKit egress id to stop and register. */
  EgressID: string;
  /**
   * Optional expected LiveKit room name. When provided, server-side ownership verification checks that
   * `EgressID` belongs to `RoomName` before stopping the egress.
   */
  RoomName?: string;
  /** Canonical recording capture mode (`'Composite'`, `'AudioOnly'`, or `'PerTrack'`). */
  RecordingMode?: MeetingRecordingMode;
  /** Optional LiveKit egress request type (`'room_composite'`, `'track'`, `'track_composite'`, etc.). */
  EgressType?: WebhookEgressType;
  /** Explicit flag indicating a per-track egress that must never stamp Conversations or MeetingRecordingSegments. */
  IsTrackEgress?: boolean;
  /** LiveKit track SID (`TR_...`) for per-track egresses. */
  TrackID?: string;
  /** Optional explicit MIME content type override for the `MJ: Files` row. */
  ContentType?: string;
  /** Optional explicit `MJ: Files.Name` override. */
  FileName?: string;
  /** Optional registration options (provider overrides, `ConversationID`, `ResolveMeetingConversation`). */
  RegistrationOptions?: EgressRecordingRegistrationOptions;
}

/** Result of starting, pausing, or resuming a meeting room recording segment. */
export interface MeetingRecordingSegmentStartResult extends RecordingInfo {
  /** Created or updated `MJ: Meeting Recording Segments` row ID, when a parent meeting row exists. */
  SegmentID?: string;
  /** 1-based chronological segment ordinal allocated for this recording run. */
  SegmentIndex?: number;
  /** Normalized recording mode used for this segment. */
  RecordingMode: MeetingRecordingMode;
}

const ADMIN_ROLE_NAMES = new Set([
  'system',
  'system administrator',
  'administrator',
  'admin',
  'administration',
]);

/** Returns true when `user` is an Owner or holds an administrative role entitled to storage diagnostics. */
function isRecordingStorageAdminUser(user: UserInfo | null | undefined): boolean {
  if (!user) {
    return false;
  }
  if (typeof user.Type === 'string' && user.Type.trim().toLowerCase() === 'owner') {
    return true;
  }
  const roles = user.UserRoles ?? [];
  return roles.some((ur) => {
    const roleName = typeof ur.Role === 'string' ? ur.Role.trim().toLowerCase() : '';
    return ADMIN_ROLE_NAMES.has(roleName);
  });
}

/** Redacts internal provider/account names, driver keys, and exception messages for non-admin callers. */
function sanitizeRecordingStorageStatusForCaller(
  status: RecordingStorageStatus,
  isAdmin: boolean,
): RecordingStorageStatus {
  if (isAdmin) {
    return status;
  }
  const warning =
    status.Configured && status.SupportedForLiveKitEgress
      ? undefined
      : 'Cloud recording storage is not currently configured for this environment. Contact your administrator.';
  return {
    Configured: status.Configured,
    SupportedForLiveKitEgress: status.SupportedForLiveKitEgress,
    WarningMessage: warning,
  };
}

/**
 * Inspects whether cloud meeting recording storage (`MJ_MEETING_RECORDING_STORAGE_PROVIDER`) is
 * configured with an active MJStorage account backed by a LiveKit-compatible driver (S3, GCS, Azure).
 * Non-admin callers receive a sanitized boolean + generic warning without internal provider/account
 * names, driver keys, or raw exception details.
 */
export async function GetMeetingRecordingStorageStatus(
  contextUser: UserInfo,
  provider: IMetadataProvider,
): Promise<RecordingStorageStatus> {
  const isAdmin = isRecordingStorageAdminUser(contextUser);
  try {
    const status = await LiveKitEgressService.GetRecordingStorageStatus({
      ResolveProviderAccount: async (providerID: string) => {
        await FileStorageEngine.Instance.Config(false, contextUser, provider);
        const accountID = ResolveStorageAccountForProvider(providerID);
        const resolved = accountID ? FileStorageEngine.Instance.GetAccountWithProvider(accountID) : null;
        if (!accountID || !resolved) {
          return null;
        }
        return {
          ProviderID: providerID,
          ProviderName: resolved.provider.Name,
          DriverKey: resolved.provider.ServerDriverKey,
          AccountID: accountID,
          AccountName: resolved.account.Name,
        };
      },
    });
    return sanitizeRecordingStorageStatusForCaller(status, isAdmin);
  } catch (error: unknown) {
    const msg = error instanceof Error ? error.message : String(error);
    LogError(`[MeetingRecording] GetMeetingRecordingStorageStatus failed: ${msg}`);
    return sanitizeRecordingStorageStatusForCaller(
      {
        Configured: false,
        ProviderID: process.env[MEETING_RECORDING_STORAGE_PROVIDER_ENV]?.trim() || undefined,
        SupportedForLiveKitEgress: false,
        WarningMessage: 'Unable to verify cloud recording storage configuration. Check server logs for details.',
      },
      isAdmin,
    );
  }
}

/**
 * Starts a composite or audio-only recording of a room, written to the meeting recording storage,
 * persists a sequential `MJ: Meeting Recording Segments` row when a parent `MJ: Meetings` row exists,
 * and correlates it with the room's Meeting-Room Conversation.
 *
 * Refuses cloud recording with {@link E2EERecordingUnsupportedError} (`E2EE_RECORDING_UNSUPPORTED`)
 * whenever E2EE is active on the room.
 *
 * @throws Error when E2EE is enabled, configured recording storage is unusable, or LiveKit refuses.
 */
export async function StartMeetingRoomRecording(
  roomName: string,
  contextUser: UserInfo,
  provider: IMetadataProvider,
  layoutOrOptions?: string | StartMeetingRecordingOptions,
  extraOptions?: StartMeetingRecordingOptions,
): Promise<MeetingRecordingSegmentStartResult> {
  const options: StartMeetingRecordingOptions =
    typeof layoutOrOptions === 'string'
      ? { Layout: layoutOrOptions, ...(extraOptions ?? {}) }
      : (layoutOrOptions ?? extraOptions ?? {});
  const mode = NormalizeRecordingMode(options.RecordingMode);
  const systemUser = UserCache.Instance.GetSystemUser() ?? contextUser;
  const egressService = new LiveKitEgressService();

  // Server-enforced E2EE refusal: check BOTH caller flag AND authoritative server room state
  // (LiveKitRoomRegistry + LiveKit room metadata) before allocating storage or segment rows so
  // callers cannot bypass the refusal by omitting E2EEEnabled or sending E2EEEnabled: false.
  const serverE2EE = await isRoomE2EEOnServer(roomName, systemUser, provider);
  if (options.E2EEEnabled || serverE2EE) {
    throw new E2EERecordingUnsupportedError();
  }

  const storage = await ResolveMeetingRecordingStorage(contextUser, provider);
  const meetingID = await resolveMeetingIdByRoomName(roomName, contextUser, provider);
  const nextSegmentIndex = meetingID ? await allocateNextSegmentIndex(meetingID, contextUser, provider) : 1;
  const extension =
    options.FileType === 'OGG'
      ? 'ogg'
      : mode === 'AudioOnly'
        ? (options.FileType === 'MP4' ? 'mp4' : 'm4a')
        : 'mp4';

  const info = await egressService.StartRoomRecording({
    RoomName: roomName,
    Layout: options.Layout,
    RecordingMode: mode,
    ...(options.FileType !== undefined ? { FileType: options.FileType } : {}),
    E2EEEnabled: false,
    Storage: storage.Sink,
    Filepath: storage.StorageKey(`${RecordingKeySegment(roomName)}/seg-${nextSegmentIndex}-${Date.now()}.${extension}`),
  });

  const segmentID = meetingID
    ? await createRecordingSegmentRow(meetingID, info.EgressID, nextSegmentIndex, mode, contextUser, provider)
    : undefined;

  // Best-effort: stamps the EgressID on the room's conversation if it exists yet; the stop flow resolves it otherwise.
  void CorrelateRecordingStart(roomName, info.EgressID, contextUser, provider);
  return {
    ...info,
    SegmentID: segmentID,
    SegmentIndex: meetingID ? nextSegmentIndex : undefined,
    RecordingMode: mode,
  };
}

/**
 * Pauses an active meeting room recording by stopping its current egress segment cleanly while
 * keeping the meeting session alive. Strictly verifies that any caller-supplied `egressID`
 * belongs to `roomName` (both via `MeetingRecordingSegment.MeetingID` and LiveKit egress room
 * ownership) BEFORE stopping or updating any segment row.
 */
export async function PauseMeetingRoomRecording(
  roomName: string,
  egressID: string | undefined,
  contextUser: UserInfo,
  provider: IMetadataProvider,
): Promise<MeetingRecordingSegmentStartResult> {
  const systemUser = UserCache.Instance.GetSystemUser() ?? contextUser;
  const egressService = new LiveKitEgressService();
  const meetingID = await resolveMeetingIdByRoomName(roomName, systemUser, provider);
  const trimmedEgressID = egressID?.trim() || undefined;

  let resolvedSegment: RecordingSegmentLookupRow | null = null;
  if (trimmedEgressID) {
    resolvedSegment = await verifyAndResolveExplicitEgressForRoom(
      roomName,
      meetingID,
      trimmedEgressID,
      egressService,
      systemUser,
      provider,
    );
  } else {
    resolvedSegment = await findActiveSegmentForMeeting(meetingID, systemUser, provider);
  }

  const targetEgressID = trimmedEgressID || resolvedSegment?.EgressID;
  const info = await egressService.PauseRecording({
    RoomName: roomName,
    EgressID: targetEgressID,
    CurrentSegmentIndex: resolvedSegment?.SegmentIndex,
    RecordingMode: resolvedSegment ? NormalizeRecordingMode(resolvedSegment.RecordingMode) : undefined,
  });

  if (resolvedSegment) {
    await markSegmentProcessing(resolvedSegment.ID, systemUser, provider);
  }

  return {
    ...info,
    RoomName: roomName,
    SegmentID: resolvedSegment?.ID,
    SegmentIndex: resolvedSegment?.SegmentIndex,
    RecordingMode: NormalizeRecordingMode(resolvedSegment?.RecordingMode ?? info.RecordingMode),
  };
}

/**
 * Resumes a previously paused meeting room recording by allocating the next sequential
 * `SegmentIndex` (`MAX(SegmentIndex) + 1`) and starting a fresh LiveKit egress segment.
 */
export async function ResumeMeetingRoomRecording(
  roomName: string,
  contextUser: UserInfo,
  provider: IMetadataProvider,
  options?: StartMeetingRecordingOptions,
): Promise<MeetingRecordingSegmentStartResult> {
  return StartMeetingRoomRecording(roomName, contextUser, provider, options);
}

/** Type guard verifying that a metadata provider exposes `RunView`. */
function isRunViewProvider(provider: IMetadataProvider | null | undefined): boolean {
  return Boolean(provider && 'RunView' in provider && typeof provider.RunView === 'function');
}

/** Looks up the parent `MJ: Meetings` row ID for a LiveKit room name, if one exists. */
async function resolveMeetingIdByRoomName(
  roomName: string,
  contextUser: UserInfo,
  provider: IMetadataProvider,
): Promise<string | null> {
  if (!roomName || !isRunViewProvider(provider)) {
    return null;
  }
  const systemUser = UserCache.Instance.GetSystemUser() ?? contextUser;
  const rv = RunView.FromMetadataProvider(provider);
  const result = await rv.RunView<{ ID: string }>(
    {
      EntityName: MEETING_ENTITY,
      ExtraFilter: `RoomName='${EscapeSQLString(roomName)}'`,
      Fields: ['ID'],
      OrderBy: '__mj_CreatedAt DESC',
      MaxRows: 1,
      SkipTotalRowCount: true,
      BypassCache: true,
      ResultType: 'simple',
    },
    systemUser,
  );
  return result.Success && result.Results.length > 0 ? result.Results[0].ID : null;
}

/** Computes the next 1-based `SegmentIndex` for a meeting (`MAX(SegmentIndex) + 1`). */
async function allocateNextSegmentIndex(
  meetingID: string,
  contextUser: UserInfo,
  provider: IMetadataProvider,
): Promise<number> {
  const systemUser = UserCache.Instance.GetSystemUser() ?? contextUser;
  const rv = RunView.FromMetadataProvider(provider);
  const result = await rv.RunView<{ SegmentIndex: number }>(
    {
      EntityName: RECORDING_SEGMENT_ENTITY,
      ExtraFilter: `MeetingID='${EscapeSQLString(meetingID)}'`,
      Fields: ['SegmentIndex'],
      OrderBy: 'SegmentIndex DESC',
      MaxRows: 1,
      SkipTotalRowCount: true,
      BypassCache: true,
      ResultType: 'simple',
    },
    systemUser,
  );
  const currentMax = result.Success && result.Results.length > 0 ? Number(result.Results[0].SegmentIndex) : 0;
  return Number.isFinite(currentMax) && currentMax >= 1 ? currentMax + 1 : 1;
}

/** Creates a `Recording` segment row as the system user (RLS restricts writes to System role). */
async function createRecordingSegmentRow(
  meetingID: string,
  egressID: string,
  segmentIndex: number,
  mode: MeetingRecordingMode,
  contextUser: UserInfo,
  provider: IMetadataProvider,
): Promise<string | undefined> {
  try {
    const systemUser = UserCache.Instance.GetSystemUser() ?? contextUser;
    const segment = await provider.GetEntityObject<MJMeetingRecordingSegmentEntity>(RECORDING_SEGMENT_ENTITY, systemUser);
    segment.NewRecord();
    segment.MeetingID = meetingID;
    segment.EgressID = egressID;
    segment.SegmentIndex = segmentIndex;
    segment.RecordingMode = mode;
    segment.Status = 'Recording';
    segment.StartedAt = new Date();
    segment.MimeType = RecordingMimeTypeForMode(mode);
    if (await segment.Save()) {
      return segment.ID;
    }
    LogError(
      `[MeetingRecording] Failed to create MeetingRecordingSegment row: ${segment.LatestResult?.CompleteMessage ?? 'unknown error'}`,
    );
    return undefined;
  } catch (error: unknown) {
    LogError(
      `[MeetingRecording] Error creating MeetingRecordingSegment row: ${error instanceof Error ? error.message : String(error)}`,
    );
    return undefined;
  }
}

interface RecordingSegmentLookupRow {
  ID: string;
  MeetingID: string;
  EgressID: string;
  SegmentIndex: number;
  RecordingMode: string;
}

/**
 * Verifies that an explicit caller-supplied `egressID` genuinely belongs to `roomName` / `meetingID`
 * before allowing Pause to stop it or mutate its segment row. Fails closed with `FORBIDDEN` if:
 *  - a `MeetingRecordingSegment` row exists for `egressID` whose `MeetingID` does not match `meetingID`; OR
 *  - LiveKit's `GetRoomForEgress` reports a different room; OR
 *  - neither `MeetingRecordingSegment`, LiveKit, nor a room Conversation confirms ownership by `roomName`.
 */
async function verifyAndResolveExplicitEgressForRoom(
  roomName: string,
  meetingID: string | null,
  egressID: string,
  egressService: LiveKitEgressService,
  systemUser: UserInfo,
  provider: IMetadataProvider,
): Promise<RecordingSegmentLookupRow | null> {
  let segmentMatch: RecordingSegmentLookupRow | null = null;
  let ownedBySegment = false;

  if (isRunViewProvider(provider)) {
    const rv = RunView.FromMetadataProvider(provider);
    const byEgress = await rv.RunView<RecordingSegmentLookupRow>(
      {
        EntityName: RECORDING_SEGMENT_ENTITY,
        ExtraFilter: `EgressID='${EscapeSQLString(egressID)}'`,
        Fields: ['ID', 'MeetingID', 'EgressID', 'SegmentIndex', 'RecordingMode'],
        MaxRows: 1,
        SkipTotalRowCount: true,
        BypassCache: true,
        ResultType: 'simple',
      },
      systemUser,
    );
    if (!byEgress.Success) {
      throw new Error(`FORBIDDEN: Unable to verify ownership of recording egress '${egressID}'.`);
    }
    if (byEgress.Results.length > 0) {
      const seg = byEgress.Results[0];
      if (!meetingID || !UUIDsEqual(seg.MeetingID, meetingID)) {
        throw new Error(`FORBIDDEN: Recording egress '${egressID}' does not belong to room '${roomName}'.`);
      }
      segmentMatch = seg;
      ownedBySegment = true;
    }
  }

  let ownedByLiveKit = false;
  if (typeof egressService.GetRoomForEgress === 'function') {
    const actualRoom = await egressService.GetRoomForEgress(egressID);
    if (actualRoom) {
      if (actualRoom !== roomName) {
        throw new Error(`FORBIDDEN: Recording egress '${egressID}' does not belong to room '${roomName}'.`);
      }
      ownedByLiveKit = true;
    }
  }

  if (!ownedBySegment && !ownedByLiveKit) {
    const ownedByConversation = await doesRoomConversationOwnEgress(roomName, egressID, systemUser, provider);
    if (!ownedByConversation) {
      throw new Error(`FORBIDDEN: Recording egress '${egressID}' does not belong to room '${roomName}'.`);
    }
  }

  return segmentMatch;
}

/** Checks whether a non-archived Meeting-Room Conversation for `roomName` owns `egressID`. */
async function doesRoomConversationOwnEgress(
  roomName: string,
  egressID: string,
  systemUser: UserInfo,
  provider: IMetadataProvider,
): Promise<boolean> {
  if (!isRunViewProvider(provider)) {
    return false;
  }
  const rv = RunView.FromMetadataProvider(provider);
  const res = await rv.RunView<{ ID: string }>(
    {
      EntityName: 'MJ: Conversations',
      ExtraFilter: `EgressID='${EscapeSQLString(egressID)}' AND ExternalID='${EscapeSQLString(roomName)}' AND (IsArchived IS NULL OR IsArchived=0)`,
      Fields: ['ID'],
      MaxRows: 1,
      SkipTotalRowCount: true,
      BypassCache: true,
      ResultType: 'simple',
    },
    systemUser,
  );
  return res.Success && res.Results.length > 0;
}

/** Finds the latest active (`Status='Recording'`) segment strictly scoped to `meetingID`. */
async function findActiveSegmentForMeeting(
  meetingID: string | null,
  systemUser: UserInfo,
  provider: IMetadataProvider,
): Promise<RecordingSegmentLookupRow | null> {
  if (!meetingID || !isRunViewProvider(provider)) {
    return null;
  }
  const rv = RunView.FromMetadataProvider(provider);
  const latest = await rv.RunView<RecordingSegmentLookupRow>(
    {
      EntityName: RECORDING_SEGMENT_ENTITY,
      ExtraFilter: `MeetingID='${EscapeSQLString(meetingID)}' AND Status='Recording'`,
      Fields: ['ID', 'MeetingID', 'EgressID', 'SegmentIndex', 'RecordingMode'],
      OrderBy: 'SegmentIndex DESC',
      MaxRows: 1,
      SkipTotalRowCount: true,
      BypassCache: true,
      ResultType: 'simple',
    },
    systemUser,
  );
  return latest.Success && latest.Results.length > 0 ? latest.Results[0] : null;
}

/** Checks server-authoritative E2EE state from both `LiveKitRoomRegistry` and LiveKit room metadata. */
async function isRoomE2EEOnServer(
  roomName: string,
  systemUser: UserInfo,
  provider: IMetadataProvider,
): Promise<boolean> {
  if (!roomName?.trim()) {
    return false;
  }
  try {
    if (typeof LiveKitRoomRegistryService?.Instance?.IsRoomE2EE === 'function') {
      const registryE2EE = await LiveKitRoomRegistryService.Instance.IsRoomE2EE(roomName, systemUser, provider);
      if (registryE2EE) {
        return true;
      }
    }
  } catch {
    // Ignore registry unavailability in isolated unit tests; fall through to LiveKit metadata check.
  }
  try {
    if (typeof LiveKitParticipantService === 'function') {
      const participantService = new LiveKitParticipantService();
      if (typeof participantService.IsRoomE2EE === 'function') {
        const liveKitE2EE = await participantService.IsRoomE2EE(roomName);
        if (liveKitE2EE) {
          return true;
        }
      }
    }
  } catch {
    // Ignore unconfigured LiveKit client in isolated unit tests.
  }
  return false;
}

/** Transitions a paused segment from `Recording` to `Processing` until egress finalizes. */
async function markSegmentProcessing(
  segmentID: string,
  systemUser: UserInfo,
  provider: IMetadataProvider,
): Promise<void> {
  try {
    const segment = await provider.GetEntityObject<MJMeetingRecordingSegmentEntity>(RECORDING_SEGMENT_ENTITY, systemUser);
    if (!(await segment.Load(segmentID))) {
      return;
    }
    if (segment.Status === 'Recording') {
      segment.Status = 'Processing';
      segment.EndedAt = new Date();
      if (!(await segment.Save())) {
        LogError(
          `[MeetingRecording] Failed to mark segment ${segmentID} Processing: ${segment.LatestResult?.CompleteMessage ?? 'unknown error'}`,
        );
      }
    }
  } catch (error: unknown) {
    LogError(
      `[MeetingRecording] Error marking segment ${segmentID} Processing: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
}

/**
 * Starts an audio-only composite recording of a LiveKit room, writing to the canonical MJStorage egress sink.
 * Defaults to `'OGG'` container output unless `params.FileType` specifies `'MP4'`.
 */
export async function StartAudioOnlyRoomRecording(
  params: StartAudioOnlyRecordingStorageParams,
  contextUser: UserInfo,
  provider: IMetadataProvider,
): Promise<RecordingInfo> {
  const systemUser = UserCache.Instance.GetSystemUser() ?? contextUser;
  const serverE2EE = await isRoomE2EEOnServer(params.RoomName, systemUser, provider);
  if (params.E2EEEnabled || serverE2EE) {
    throw new E2EERecordingUnsupportedError();
  }
  const fileType: RecordingFileType = params.FileType ?? 'OGG';
  const ext = fileType === 'OGG' ? 'ogg' : 'mp4';
  const leafName = buildUniqueAudioRecordingLeafName(params.FileName, ext);
  const storage = await ResolveMeetingRecordingStorage(contextUser, provider);
  const info = await new LiveKitEgressService().StartRoomRecording({
    RoomName: params.RoomName,
    RecordingMode: 'AudioOnly',
    FileType: fileType,
    Storage: storage.Sink,
    Filepath: storage.StorageKey(`${RecordingKeySegment(params.RoomName)}/${leafName}`),
  });
  if (params.CorrelateConversation) {
    void CorrelateRecordingStart(params.RoomName, info.EgressID, contextUser, provider);
  }
  return info;
}

/**
 * Starts a raw per-track recording (LiveKit track egress) targeting the canonical MJStorage egress sink and
 * driver storage key.
 */
export async function StartTrackEgressRecording(
  params: StartTrackRecordingStorageParams,
  contextUser: UserInfo,
  provider: IMetadataProvider,
): Promise<TrackRecordingInfo> {
  const systemUser = UserCache.Instance.GetSystemUser() ?? contextUser;
  const serverE2EE = await isRoomE2EEOnServer(params.RoomName, systemUser, provider);
  if (params.E2EEEnabled || serverE2EE) {
    throw new E2EERecordingUnsupportedError();
  }
  const storage = await ResolveMeetingRecordingStorage(contextUser, provider);
  const safeRoom = RecordingKeySegment(params.RoomName);
  const safeTrack = RecordingKeySegment(params.TrackID);
  const ext = normalizeFileExtension(params.FileExtension);
  const info = await new LiveKitEgressService().StartTrackRecording({
    RoomName: params.RoomName,
    TrackID: params.TrackID,
    Storage: storage.Sink,
    Filepath: storage.StorageKey(`${safeRoom}/tracks/${safeTrack}-${Date.now()}.${ext}`),
    DisableManifest: params.DisableManifest,
  });
  // Never correlate track egresses onto the room Conversation: CorrelateRecordingStart clears RecordingFileID
  // and overwrites EgressID, which would clobber an active or completed room composite/audio recording.
  return info;
}

/**
 * Stops an active LiveKit egress recording (composite, audio-only, or per-track) and registers its output
 * into `MJ: Files` via {@link RegisterEgressRecordingFile}, returning `RecordingFileID`.
 *
 * **Authorization precondition:** This is a low-level server primitive that performs no user-role
 * authorization itself. Callers MUST authorize the requesting user and verify egress/room ownership
 * before calling `StopAndRegisterEgressRecording` (pass `params.RoomName` to additionally verify that
 * `params.EgressID` belongs to the expected room before stopping).
 */
export async function StopAndRegisterEgressRecording(
  params: StopAndRegisterEgressRecordingParams,
  contextUser: UserInfo,
  provider: IMetadataProvider,
): Promise<EgressRecordingRegistrationResult> {
  const egressService = new LiveKitEgressService();
  if (params.RoomName !== undefined && params.RoomName.trim() === '') {
    return {
      Success: false,
      ErrorMessage: 'RoomName must be a non-empty string when provided.',
    };
  }
  const expectedRoom = params.RoomName?.trim();
  if (expectedRoom) {
    try {
      const systemUser = UserCache.Instance.GetSystemUser() ?? contextUser;
      const meetingID = await resolveMeetingIdByRoomName(expectedRoom, systemUser, provider);
      await verifyAndResolveExplicitEgressForRoom(
        expectedRoom,
        meetingID,
        params.EgressID,
        egressService,
        systemUser,
        provider,
      );
    } catch (error) {
      return {
        Success: false,
        ErrorMessage: error instanceof Error ? error.message : String(error),
      };
    }
  }
  const info = await egressService.StopRecording(params.EgressID);
  return RegisterEgressRecordingFile(
    {
      EgressID: info.EgressID,
      RoomName: info.RoomName,
      OutputLocation: info.OutputLocation,
      OutputSizeBytes: info.OutputSizeBytes,
      RecordingMode: params.RecordingMode,
      EgressType: params.EgressType,
      IsTrackEgress: params.IsTrackEgress,
      TrackID: params.TrackID,
      ContentType: params.ContentType,
      FileName: params.FileName,
    },
    contextUser,
    provider,
    params.RegistrationOptions,
  );
}

/**
 * The room name as one safe object-key segment. The room name can come from a client, and LiveKit expands `{...}`
 * templates in a filepath, so anything outside `[A-Za-z0-9_-]` (path separators, `..`, braces) becomes `_`. MJ room
 * names (`mj-mtg-<uuid>`) pass through unchanged.
 */
export function RecordingKeySegment(roomName: string): string {
  const segment = roomName.replace(/[^A-Za-z0-9_-]/g, '_');
  if (!segment) {
    throw new Error('Cannot record a room with an empty name.');
  }
  return segment;
}

/** Reads a required string value from driver config, naming the account and field when it is blank. */
function readConfigString(values: AccountStorageConfig['Values'], field: string, accountName: string): string {
  const value = optionalConfigString(values, field);
  if (!value) {
    throw new Error(`The meeting recording account '${accountName}' has no '${field}' in its credential, and LiveKit needs it to write recordings.`);
  }
  return value;
}

/** Reads an optional string value from driver config; blank counts as absent. */
function optionalConfigString(values: AccountStorageConfig['Values'], field: string): string | undefined {
  const value = values[field];
  return typeof value === 'string' && value.trim() !== '' ? value : undefined;
}

let audioRecordingLeafCounter = 0;

/**
 * Builds a collision-free recording leaf filename. Even when a fixed `FileName` (such as `'call-audio.ogg'`)
 * is supplied, a timestamp and monotonic counter suffix are inserted before the extension so repeated starts
 * in the same room never overwrite previous objects in storage.
 */
function buildUniqueAudioRecordingLeafName(fileName: string | undefined, defaultExt: string): string {
  const uniqueSuffix = `${Date.now()}-${++audioRecordingLeafCounter}`;
  if (!fileName) {
    return `${uniqueSuffix}.${defaultExt}`;
  }
  const cleaned = sanitizeFileNameSegment(fileName);
  const dotIdx = cleaned.lastIndexOf('.');
  if (dotIdx > 0 && dotIdx < cleaned.length - 1) {
    const stem = cleaned.slice(0, dotIdx);
    const ext = cleaned.slice(dotIdx + 1);
    return `${stem}-${uniqueSuffix}.${ext}`;
  }
  return `${cleaned}-${uniqueSuffix}.${defaultExt}`;
}

/** Sanitizes a single filename leaf while preserving a single dot extension. */
function sanitizeFileNameSegment(fileName: string): string {
  const cleaned = fileName.replace(/[^A-Za-z0-9._-]/g, '_').replace(/\.{2,}/g, '_');
  if (!cleaned) {
    throw new Error('Cannot use an empty recording file name.');
  }
  return cleaned;
}

/** Normalizes an optional file extension to safe alphanumeric characters, defaulting to `'ogg'`. */
function normalizeFileExtension(ext?: string): string {
  const trimmed = (ext ?? 'ogg')
    .replace(/^\.+/, '')
    .replace(/[^A-Za-z0-9]/g, '')
    .toLowerCase();
  return trimmed || 'ogg';
}

/** Reads the GCS service-account key, which the driver accepts as a JSON string or an object. */
function readKeyJSON(values: AccountStorageConfig['Values'], accountName: string): string {
  const keyJSON = values.keyJSON;
  if (keyJSON && typeof keyJSON === 'object') {
    return JSON.stringify(keyJSON);
  }
  return readConfigString(values, 'keyJSON', accountName);
}
