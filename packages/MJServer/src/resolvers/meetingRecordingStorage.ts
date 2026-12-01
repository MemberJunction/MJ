/**
 * @fileoverview Meeting-Room recording start: where a LiveKit room recording is written, and starting it there.
 *
 * A recording is written by LiveKit egress and later registered as an `MJ: Files` row that MJStorage reads
 * ({@link RegisterMeetingRecordingFile}). Both sides must mean the same bucket and the same object key, so this module
 * derives the egress sink from the one MJStorage account that registration reads: the first account of the provider
 * named by `MJ_MEETING_RECORDING_STORAGE_PROVIDER`. The deployment configures the bucket once, as that account's
 * credential, and the two sides cannot drift apart.
 *
 * Only providers that LiveKit egress can upload to can hold meeting recordings: `AWS S3 Storage`,
 * `Google Cloud Storage` and `Azure Blob Storage`. Any other provider fails the start with a message saying so.
 *
 * @module @memberjunction/server
 */

import { IMetadataProvider, UserInfo } from '@memberjunction/core';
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

/** The AWS S3 driver's key prefix when its config names none (see `AWSFileStorage`). */
const AWS_DEFAULT_KEY_PREFIX = '/';

/** Where a meeting recording is written: the egress sink, and the object-key prefix the MJStorage driver reads under. */
export interface MeetingRecordingStorage {
  /** The upload target handed to LiveKit egress. */
  Sink: EgressStorageSink;
  /**
   * Prepended to the recording's object name to form the key egress writes. It is the key prefix the account's
   * MJStorage driver adds on read, so the key LiveKit reports back is one the driver resolves to the same object.
   */
  ObjectKeyPrefix: string;
}

/**
 * Resolves where meeting recordings are written, from the MJStorage account of the configured recording provider.
 *
 * @throws Error naming what is missing: the provider setting, an account for it, a usable provider type, or a value
 *   the sink needs.
 */
export async function ResolveMeetingRecordingStorage(contextUser: UserInfo, provider: IMetadataProvider): Promise<MeetingRecordingStorage> {
  const providerID = process.env[MEETING_RECORDING_STORAGE_PROVIDER_ENV];
  if (!providerID) {
    throw new Error(
      `Meeting recording storage is not configured. Set ${MEETING_RECORDING_STORAGE_PROVIDER_ENV} to the MJ: File Storage Providers id ` +
        'whose account holds meeting recordings (an AWS S3, Google Cloud Storage or Azure Blob Storage provider).',
    );
  }

  await FileStorageEngine.Instance.Config(false, contextUser, provider);
  const accountID = ResolveStorageAccountForProvider(providerID);
  const resolved = accountID ? FileStorageEngine.Instance.GetAccountWithProvider(accountID) : null;
  if (!resolved) {
    throw new Error(`No MJStorage account is linked to the meeting recording provider '${providerID}'. Create a File Storage Account for it.`);
  }

  const config = await ResolveAccountStorageConfig({ accountEntity: resolved.account, providerEntity: resolved.provider, contextUser });
  return BuildMeetingRecordingStorage(resolved.provider.ServerDriverKey, config.Values, resolved.account.Name);
}

/**
 * Maps an MJStorage account's driver config to the egress sink for the same storage. Pure: the caller has already
 * resolved the values.
 *
 * @param driverKey The provider's `ServerDriverKey`.
 * @param values The account's driver config values (from `ResolveAccountStorageConfig`).
 * @param accountName The account's name, for error messages.
 * @throws Error when the provider cannot be an egress sink, or a value the sink needs is missing.
 */
export function BuildMeetingRecordingStorage(driverKey: string, values: Record<string, unknown>, accountName: string): MeetingRecordingStorage {
  const read = (field: string): string => readConfigString(values, field, accountName);
  switch (driverKey) {
    case AWS_S3_DRIVER_KEY: {
      const prefix = optionalConfigString(values, 'keyPrefix') ?? AWS_DEFAULT_KEY_PREFIX;
      return {
        Sink: { Kind: 'S3', Bucket: read('defaultBucket'), Region: read('region'), AccessKey: read('accessKeyID'), Secret: read('secretAccessKey') },
        // The driver reads `prefix + name` with the prefix ending in '/' (AWSFileStorage._normalizeKey).
        ObjectKeyPrefix: prefix.endsWith('/') ? prefix : `${prefix}/`,
      };
    }
    case GCS_DRIVER_KEY:
      return {
        Sink: { Kind: 'GCP', Bucket: read('defaultBucket'), CredentialsJSON: readKeyJSON(values, accountName) },
        ObjectKeyPrefix: '',
      };
    case AZURE_DRIVER_KEY:
      return {
        Sink: { Kind: 'Azure', AccountName: read('accountName'), AccountKey: read('accountKey'), ContainerName: read('defaultContainer') },
        ObjectKeyPrefix: '',
      };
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
 * @throws Error when the storage cannot be resolved (see {@link ResolveMeetingRecordingStorage}) or LiveKit refuses.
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
    Filepath: `${storage.ObjectKeyPrefix}${RecordingKeySegment(roomName)}/${Date.now()}.mp4`,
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
