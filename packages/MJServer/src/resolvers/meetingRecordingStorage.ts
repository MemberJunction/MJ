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

import { IMetadataProvider, LogStatus, UserInfo } from '@memberjunction/core';
import { FileStorageEngine, ResolveAccountStorageConfig } from '@memberjunction/storage';
import { LiveKitEgressService, type EgressStorageSink, type RecordingInfo } from '@memberjunction/livekit-room-server';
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

/**
 * Starts a composite recording of a room, written to the meeting recording storage, and correlates it with the room's
 * Meeting-Room Conversation. The object key is the one the storage account's driver reads, so the stop flow can
 * register the file LiveKit reports.
 *
 * @throws Error when a configured recording storage is unusable (see {@link ResolveMeetingRecordingStorage}) or LiveKit
 *   refuses.
 */
export async function StartMeetingRoomRecording(
  roomName: string,
  contextUser: UserInfo,
  provider: IMetadataProvider,
  layout?: string,
): Promise<RecordingInfo> {
  const storage = await ResolveMeetingRecordingStorage(contextUser, provider);
  const info = await new LiveKitEgressService().StartRoomRecording({
    RoomName: roomName,
    Layout: layout,
    Storage: storage.Sink,
    Filepath: storage.StorageKey(`${RecordingKeySegment(roomName)}/${Date.now()}.mp4`),
  });
  // Best-effort: stamps the EgressID on the room's conversation if it exists yet; the stop flow resolves it otherwise.
  void CorrelateRecordingStart(roomName, info.EgressID, contextUser, provider);
  return info;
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
