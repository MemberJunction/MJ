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
import { EscapeSQLString } from '@memberjunction/global';
import type { MJMeetingEntity, MJMeetingRecordingSegmentEntity } from '@memberjunction/core-entities';
import { UserCache } from '@memberjunction/generic-database-provider';
import { FileStorageEngine, ResolveAccountStorageConfig } from '@memberjunction/storage';
import {
  LiveKitEgressService,
  NormalizeRecordingMode,
  RecordingMimeTypeForMode,
  type EgressStorageSink,
  type MeetingRecordingMode,
  type RecordingInfo,
  type RecordingStorageStatus,
} from '@memberjunction/livekit-room-server';
import { CorrelateRecordingStart, ResolveStorageAccountForProvider } from './meetingRecordingRegistration.js';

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
export function BuildEgressSink(driverKey: string, values: Record<string, unknown>, accountName: string): EgressStorageSink {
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
  /** When true, signals that E2EE is enabled on the meeting/room (server refuses cloud egress). */
  E2EEEnabled?: boolean;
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

/**
 * Inspects whether cloud meeting recording storage (`MJ_MEETING_RECORDING_STORAGE_PROVIDER`) is
 * configured with an active MJStorage account backed by a LiveKit-compatible driver (S3, GCS, Azure).
 */
export async function GetMeetingRecordingStorageStatus(
  contextUser: UserInfo,
  provider: IMetadataProvider,
): Promise<RecordingStorageStatus> {
  try {
    return await LiveKitEgressService.GetRecordingStorageStatus({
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
  } catch (error: unknown) {
    const msg = error instanceof Error ? error.message : String(error);
    LogError(`[MeetingRecording] GetMeetingRecordingStorageStatus failed: ${msg}`);
    return {
      Configured: false,
      ProviderID: process.env[MEETING_RECORDING_STORAGE_PROVIDER_ENV]?.trim() || undefined,
      SupportedForLiveKitEgress: false,
      WarningMessage: msg,
    };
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
): Promise<MeetingRecordingSegmentStartResult> {
  const options: StartMeetingRecordingOptions =
    typeof layoutOrOptions === 'string' ? { Layout: layoutOrOptions } : (layoutOrOptions ?? {});
  const mode = NormalizeRecordingMode(options.RecordingMode);
  const egressService = new LiveKitEgressService();

  // Check E2EE refusal before allocating storage or segment rows.
  if (options.E2EEEnabled) {
    await egressService.StartRoomRecording({
      RoomName: roomName,
      Layout: options.Layout,
      RecordingMode: mode,
      E2EEEnabled: true,
      Storage: { Kind: 'ServerConfigured' },
    });
  }

  const storage = await ResolveMeetingRecordingStorage(contextUser, provider);
  const meetingID = await resolveMeetingIdByRoomName(roomName, contextUser, provider);
  const nextSegmentIndex = meetingID ? await allocateNextSegmentIndex(meetingID, contextUser, provider) : 1;
  const extension = mode === 'AudioOnly' ? 'm4a' : 'mp4';

  const info = await egressService.StartRoomRecording({
    RoomName: roomName,
    Layout: options.Layout,
    RecordingMode: mode,
    E2EEEnabled: options.E2EEEnabled,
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
 * keeping the meeting session alive. Returns the stopped egress metadata and matching segment details.
 */
export async function PauseMeetingRoomRecording(
  roomName: string,
  egressID: string | undefined,
  contextUser: UserInfo,
  provider: IMetadataProvider,
): Promise<MeetingRecordingSegmentStartResult> {
  const systemUser = UserCache.Instance.GetSystemUser() ?? contextUser;
  const resolvedSegment = await findActiveOrMatchingSegment(roomName, egressID, systemUser, provider);
  const targetEgressID = egressID?.trim() || resolvedSegment?.EgressID;
  const egressService = new LiveKitEgressService();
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

/** Looks up the parent `MJ: Meetings` row ID for a LiveKit room name, if one exists. */
async function resolveMeetingIdByRoomName(
  roomName: string,
  contextUser: UserInfo,
  provider: IMetadataProvider,
): Promise<string | null> {
  if (!roomName || !provider || typeof (provider as unknown as { RunView?: unknown }).RunView !== 'function') {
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
  EgressID: string;
  SegmentIndex: number;
  RecordingMode: string;
}

/** Finds an active or matching recording segment for pause operations. */
async function findActiveOrMatchingSegment(
  roomName: string,
  egressID: string | undefined,
  systemUser: UserInfo,
  provider: IMetadataProvider,
): Promise<RecordingSegmentLookupRow | null> {
  if (!provider) {
    return null;
  }
  const rv = RunView.FromMetadataProvider(provider);
  if (egressID?.trim()) {
    const byEgress = await rv.RunView<RecordingSegmentLookupRow>(
      {
        EntityName: RECORDING_SEGMENT_ENTITY,
        ExtraFilter: `EgressID='${EscapeSQLString(egressID.trim())}'`,
        Fields: ['ID', 'EgressID', 'SegmentIndex', 'RecordingMode'],
        MaxRows: 1,
        SkipTotalRowCount: true,
        BypassCache: true,
        ResultType: 'simple',
      },
      systemUser,
    );
    if (byEgress.Success && byEgress.Results.length > 0) {
      return byEgress.Results[0];
    }
  }

  const meetingID = await resolveMeetingIdByRoomName(roomName, systemUser, provider);
  if (!meetingID) {
    return null;
  }
  const latest = await rv.RunView<RecordingSegmentLookupRow>(
    {
      EntityName: RECORDING_SEGMENT_ENTITY,
      ExtraFilter: `MeetingID='${EscapeSQLString(meetingID)}' AND Status='Recording'`,
      Fields: ['ID', 'EgressID', 'SegmentIndex', 'RecordingMode'],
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
function readConfigString(values: Record<string, unknown>, field: string, accountName: string): string {
  const value = optionalConfigString(values, field);
  if (!value) {
    throw new Error(`The meeting recording account '${accountName}' has no '${field}' in its credential, and LiveKit needs it to write recordings.`);
  }
  return value;
}

/** Reads an optional string value from driver config; blank counts as absent. */
function optionalConfigString(values: Record<string, unknown>, field: string): string | undefined {
  const value = values[field];
  return typeof value === 'string' && value.trim() !== '' ? value : undefined;
}

/** Reads the GCS service-account key, which the driver accepts as a JSON string or an object. */
function readKeyJSON(values: Record<string, unknown>, accountName: string): string {
  const keyJSON = values.keyJSON;
  if (keyJSON && typeof keyJSON === 'object') {
    return JSON.stringify(keyJSON);
  }
  return readConfigString(values, 'keyJSON', accountName);
}
