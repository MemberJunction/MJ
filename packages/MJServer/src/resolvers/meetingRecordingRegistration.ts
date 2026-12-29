/**
 * @fileoverview Canonical LiveKit egress recording registration — the server-side path that registers
 * completed LiveKit egress recordings (composite, audio-only, and per-track) into `MJ: Files` via
 * `MJStorage` and optionally links them to an `MJ: Conversations` record.
 *
 * When a room or track egress completes, {@link RegisterEgressRecordingFile}:
 *
 *  1. Resolves the configured **egress storage account** (`MJStorage` account pointing at the same sink
 *     LiveKit egress wrote to, so MJ can read/stream it).
 *  2. Optionally resolves/creates a Meeting-Room Conversation (`ResolveMeetingConversation: true`) or uses
 *     an explicit `ConversationID`.
 *  3. Creates the `MJ: Files` row for the recording (`video/mp4`, `audio/ogg`, `audio/mp4`, etc.) — by
 *     default pointing DIRECTLY at the egress output with no byte copy. An OPTIONAL copy-to-canonical path
 *     (OFF by default, behind config) reads the bytes and re-uploads into a separate canonical provider.
 *  4. When a Conversation is associated, stamps `Conversation.RecordingFileID` (+ `EgressID`) and saves.
 *
 * {@link RegisterMeetingRecordingFile} delegates directly to {@link RegisterEgressRecordingFile} with
 * `ResolveMeetingConversation: true`. Everything is best-effort: any failure returns a non-throwing
 * failure result and logs — a recording that fails to register never crashes the caller.
 *
 * ## Required configuration
 *
 * The egress sink and the MJStorage account must point at the **same** bucket/container so MJ can read the
 * file LiveKit wrote. `StartMeetingRoomRecording` (`meetingRecordingStorage.ts`) guarantees that by building the
 * sink from the same account this module reads: the first account of the provider named by
 *
 *   - env: `MJ_MEETING_RECORDING_STORAGE_PROVIDER=<MJ: File Storage Providers ID>`
 *
 * When unset, registration returns a clear, non-throwing failure explaining the config is required (the
 * recording still stopped; it just isn't registered as an `MJ: Files` row).
 *
 * ### Optional copy-to-canonical ("copy into Box")
 *
 * To copy the recording OUT of the egress sink into a separate canonical provider (e.g. Box) instead of
 * pointing the Files row at the sink, set a DIFFERENT provider via:
 *
 *   - env: `MJ_MEETING_RECORDING_CANONICAL_STORAGE_PROVIDER=<provider id>`
 *
 * When set and different from the sink provider, the bytes are read from the sink and uploaded into the
 * canonical provider, and the Files row points there. OFF by default.
 *
 * @module @memberjunction/server
 * @author MemberJunction.com
 */

import { IMetadataProvider, UserInfo, RunView, LogError, LogStatus } from '@memberjunction/core';
import { EscapeSQLString, UUIDsEqual } from '@memberjunction/global';
import {
  BUILT_IN_CONVERSATION_TYPE_IDS,
  CONVERSATION_TYPE_CODES,
  ConversationEngine,
  MJConversationEntity,
  MJFileEntity,
  MJMeetingRecordingSegmentEntity,
} from '@memberjunction/core-entities';
import { UserCache } from '@memberjunction/generic-database-provider';
import {
  NormalizeRecordingMode,
  RecordingMimeTypeForMode,
  type WebhookEgressType,
  type MeetingRecordingMode,
} from '@memberjunction/livekit-room-server';
import { FileStorageEngine } from '@memberjunction/storage';

const CONVERSATION_ENTITY = 'MJ: Conversations';
const FILES_ENTITY = 'MJ: Files';
const MEETING_ENTITY = 'MJ: Meetings';
const RECORDING_SEGMENT_ENTITY = 'MJ: Meeting Recording Segments';
const MEETING_ROOM_CONVERSATION_TYPE = 'Meeting Room';
/** Milliseconds per second used to convert LiveKit egress output duration to whole seconds. */
const MS_PER_SECOND = 1000;

/**
 * Input describing a completed LiveKit egress recording artifact (composite, audio-only, or per-track)
 * to register into MJStorage (`MJ: Files`).
 */
export interface EgressRecordingResult {
  /** The LiveKit egress session id (correlates the recording back to the conversation and segment). */
  EgressID: string;
  /** The LiveKit room name associated with the recording (the Conversation's `ExternalID`). */
  RoomName: string;
  /** The output file's path/key in the egress storage sink. Required to register; `undefined` if egress failed or is still in progress. */
  OutputLocation?: string;
  /** The output file size in bytes, when the egress reported it. */
  OutputSizeBytes?: number;
  /** Recorded output duration in milliseconds, when reported by LiveKit egress. */
  OutputDurationMs?: number;
  /** Canonical capture mode: `'Composite'` (default), `'AudioOnly'`, or `'PerTrack'`. */
  RecordingMode?: MeetingRecordingMode;
  /** LiveKit egress request type (`'room_composite'`, `'track'`, `'track_composite'`, etc.) when known. */
  EgressType?: WebhookEgressType;
  /** Explicit flag indicating a per-track egress that must never stamp Conversations or MeetingRecordingSegments. */
  IsTrackEgress?: boolean;
  /** LiveKit track SID (`TR_...`) for per-track egresses. */
  TrackID?: string;
  /** Optional explicit MIME content type override (e.g. `'audio/ogg'`, `'audio/mp4'`, `'video/mp4'`). */
  ContentType?: string;
  /** Optional explicit `MJ: Files.Name` override. */
  FileName?: string;
  /** True when LiveKit reported a failed/aborted egress run. */
  IsFailed?: boolean;
  /** Failure detail reported by LiveKit when {@link IsFailed} is true. */
  ErrorMessage?: string;
}

/** The egress output a completed meeting recording produced — alias of {@link EgressRecordingResult}. */
export type MeetingRecordingEgressResult = EgressRecordingResult;

/** Config inputs for registration — env vars are read here; a host may override via the optional params. */
export interface MeetingRecordingRegistrationConfig {
  /**
   * The `MJ: File Storage Providers` id whose accounts target the egress sink (where LiveKit wrote the
   * recording). Falls back to `process.env.MJ_MEETING_RECORDING_STORAGE_PROVIDER`.
   */
  SinkStorageProviderID?: string;
  /**
   * OPTIONAL canonical provider id — when set AND different from the sink, the recording is copied into it and
   * the Files row points there (the "copy into Box" option). Falls back to
   * `process.env.MJ_MEETING_RECORDING_CANONICAL_STORAGE_PROVIDER`. OFF by default.
   */
  CanonicalStorageProviderID?: string;
}

/** Options controlling {@link RegisterEgressRecordingFile} behavior. */
export interface EgressRecordingRegistrationOptions extends MeetingRecordingRegistrationConfig {
  /**
   * Optional explicit `MJ: Conversations.ID` to stamp with `RecordingFileID` (+ `EgressID`).
   * When omitted and {@link ResolveMeetingConversation} is false/unset, no Conversation row is created or stamped.
   */
  ConversationID?: string;
  /**
   * When true, resolves or creates the room's Meeting-Room `MJ: Conversations` record and stamps
   * `RecordingFileID` (+ `EgressID`), while maintaining multi-segment `MJ: Meeting Recording Segments` rows.
   * Used by {@link RegisterMeetingRecordingFile}.
   */
  ResolveMeetingConversation?: boolean;
}

/** The outcome of registering an egress recording into MJStorage (`MJ: Files`). */
export interface EgressRecordingRegistrationResult {
  /** Whether the recording was registered (`MJ: Files` row created and any requested Conversation/segment stamped). */
  Success: boolean;
  /** A clear, human-readable explanation when {@link Success} is false (config missing, no output, save failed). */
  ErrorMessage?: string;
  /** The newly created (or idempotently matched) `MJ: Files` row id, when {@link Success} is true. */
  RecordingFileID?: string;
  /** The resolved or stamped `MJ: Conversations` id, when conversation linking was requested. */
  ConversationID?: string;
  /** The matched or created `MJ: Meeting Recording Segments` row ID, when a parent meeting exists. */
  SegmentID?: string;
  /** The 1-based ordinal of the recording segment, when a parent meeting exists. */
  SegmentIndex?: number;
  /** The `MJ: File Storage Providers` id the `MJ: Files` row points to. */
  ProviderID?: string;
  /** The storage key (`ProviderKey`) stored on the `MJ: Files` row. */
  ProviderKey?: string;
  /** The resolved MIME content type stored on the `MJ: Files` row. */
  ContentType?: string;
}

/** The outcome of registering a meeting recording. */
export type MeetingRecordingRegistrationResult = EgressRecordingRegistrationResult;

/**
 * Infers the canonical MIME content type for a completed LiveKit egress recording based on explicit override,
 * output filename extension, and canonical {@link MeetingRecordingMode}.
 */
export function ResolveRecordingContentType(egress: EgressRecordingResult): string {
  if (egress.ContentType && egress.ContentType.trim() !== '') {
    return egress.ContentType.trim();
  }
  const mode = NormalizeRecordingMode(egress.RecordingMode);
  const location = (egress.OutputLocation ?? '').toLowerCase().split('?')[0];
  if (location.endsWith('.ogg') || location.endsWith('.oga') || location.endsWith('.opus')) {
    return 'audio/ogg';
  }
  if (location.endsWith('.mp3')) {
    return 'audio/mpeg';
  }
  if (location.endsWith('.wav')) {
    return 'audio/wav';
  }
  if (location.endsWith('.m4a')) {
    return 'audio/mp4';
  }
  if (location.endsWith('.webm')) {
    return mode === 'AudioOnly' || mode === 'PerTrack' ? 'audio/webm' : 'video/webm';
  }
  if (location.endsWith('.mp4')) {
    return mode === 'AudioOnly' ? 'audio/mp4' : 'video/mp4';
  }
  if (mode === 'PerTrack') {
    return 'audio/ogg';
  }
  return RecordingMimeTypeForMode(mode);
}

/**
 * Returns true when `egress` represents a LiveKit per-track / track-composite egress (as opposed to a
 * room-composite egress, including Meet's `RecordingMode: 'PerTrack'` room-composite recordings).
 */
function isTrackEgressRecording(egress: EgressRecordingResult): boolean {
  if (egress.IsTrackEgress === true) {
    return true;
  }
  if (egress.EgressType === 'track' || egress.EgressType === 'track_composite') {
    return true;
  }
  return Boolean(egress.TrackID && egress.TrackID.trim() !== '');
}

/**
 * Registers a completed LiveKit egress recording (composite, audio-only, or per-track) into MJStorage
 * (`MJ: Files`), returning `RecordingFileID`. Optionally resolves/stamps an associated `MJ: Conversations`
 * row when `options.ConversationID` or `options.ResolveMeetingConversation` is provided.
 *
 * Best-effort — never throws; returns a failure result with a clear message instead.
 *
 * @param egress The completed egress result (must carry a non-empty `OutputLocation`).
 * @param contextUser The authenticated user (for DB writes + credential access).
 * @param provider The metadata provider servicing this request.
 * @param options Optional storage overrides and conversation-stamping behavior.
 */
export async function RegisterEgressRecordingFile(
  egress: EgressRecordingResult,
  contextUser: UserInfo,
  provider: IMetadataProvider,
  options?: EgressRecordingRegistrationOptions,
): Promise<EgressRecordingRegistrationResult> {
  try {
    const systemUser = UserCache.Instance.GetSystemUser() ?? contextUser;
    const isTrackEgress = isTrackEgressRecording(egress);
    const resolveMeetingConversation = Boolean(options?.ResolveMeetingConversation) && !isTrackEgress;
    const existingSegment = resolveMeetingConversation
      ? await findRecordingSegmentByEgressID(egress.EgressID, systemUser, provider)
      : null;

    // Handle failed/aborted egress cleanly by marking the segment Failed with ErrorMessage.
    if (egress.IsFailed && (!egress.OutputLocation || egress.OutputLocation.trim() === '')) {
      const failureReason = egress.ErrorMessage ?? `LiveKit egress ${egress.EgressID} failed.`;
      const failedSegment = resolveMeetingConversation
        ? await upsertRecordingSegmentOutcome(
            egress,
            existingSegment,
            { Status: 'Failed', ErrorMessage: failureReason },
            systemUser,
            provider,
          )
        : null;
      return {
        Success: false,
        ErrorMessage: failureReason,
        SegmentID: failedSegment?.SegmentID,
        SegmentIndex: failedSegment?.SegmentIndex,
      };
    }

    if (!egress.OutputLocation || egress.OutputLocation.trim() === '') {
      return {
        Success: false,
        ErrorMessage:
          'The recording has no output yet (egress still in progress) — nothing to register. ' + 'Register only after the egress has stopped/completed.',
      };
    }

    // Idempotency guard on MeetingRecordingSegment: if this EgressID already finalized a Ready segment with a FileID,
    // backfill any missing/zero duration, file size, ended-at, or MIME metadata from the later webhook without
    // creating duplicate MJ: Files or MJ: Meeting Recording Segments rows.
    if (existingSegment?.Status === 'Ready' && existingSegment.FileID) {
      await backfillReadySegmentMetadata(existingSegment, egress, systemUser, provider);
      LogStatus(
        `RegisterEgressRecordingFile: egress ${egress.EgressID} already registered as segment ${existingSegment.ID} (index ${existingSegment.SegmentIndex}) with file ${existingSegment.FileID}.`,
      );
      const resolvedConv = await resolveMeetingConversationWithRecording(egress, contextUser, provider);
      return {
        Success: true,
        RecordingFileID: existingSegment.FileID,
        ConversationID: resolvedConv.ConversationID ?? undefined,
        SegmentID: existingSegment.ID,
        SegmentIndex: existingSegment.SegmentIndex,
      };
    }

    const sinkProviderID = options?.SinkStorageProviderID ?? process.env.MJ_MEETING_RECORDING_STORAGE_PROVIDER;
    if (!sinkProviderID) {
      return {
        Success: false,
        ErrorMessage:
          'No meeting-recording storage provider is configured. Set MJ_MEETING_RECORDING_STORAGE_PROVIDER ' +
          'to the MJ: File Storage Providers id ' +
          'whose accounts target the same sink LiveKit egress writes to.',
      };
    }

    await FileStorageEngine.Instance.Config(false, contextUser, provider);

    const sinkAccountID = ResolveStorageAccountForProvider(sinkProviderID);
    if (!sinkAccountID) {
      return {
        Success: false,
        ErrorMessage:
          `No active MJStorage account is linked to the configured meeting-recording provider '${sinkProviderID}'. ` +
          'Create a File Storage Account for that provider pointing at the egress sink bucket/container.',
      };
    }

    let conversationID: string | null = null;
    let explicitConversationEntity: MJConversationEntity | null = null;
    if (resolveMeetingConversation) {
      const resolved = await resolveMeetingConversationWithRecording(egress, contextUser, provider);
      conversationID = resolved.ConversationID;
      if (!conversationID) {
        return { Success: false, ErrorMessage: 'Could not resolve or create the Meeting-Room Conversation for the recording.' };
      }

      // Standalone-room idempotency guard: only reuse Conversation.RecordingFileID when there is NO
      // MeetingRecordingSegment row AND NO parent MJ: Meetings row tracking multi-segment recordings.
      // For multi-segment meetings, idempotency is decided strictly from MeetingRecordingSegment (keyed by
      // EgressID + FileID) so segment 2+ after Pause/Resume can NEVER inherit segment 1's file.
      if (resolved.ExistingRecordingFileID && !existingSegment) {
        const parentMeetingID = await resolveMeetingIDForRoom(egress.RoomName, systemUser, provider);
        if (!parentMeetingID) {
          LogStatus(
            `RegisterEgressRecordingFile: egress ${egress.EgressID} already registered as file ${resolved.ExistingRecordingFileID} on conversation ${conversationID}.`,
          );
          return {
            Success: true,
            RecordingFileID: resolved.ExistingRecordingFileID,
            ConversationID: conversationID,
          };
        }
      }
    } else if (!isTrackEgress && options?.ConversationID && options.ConversationID.trim() !== '') {
      // Validate explicit ConversationID BEFORE creating any MJ: Files row so a bad ID never leaves an orphan file.
      conversationID = options.ConversationID.trim();
      explicitConversationEntity = await provider.GetEntityObject<MJConversationEntity>(CONVERSATION_ENTITY, contextUser);
      if (!(await explicitConversationEntity.Load(conversationID))) {
        return {
          Success: false,
          ErrorMessage: `Could not load conversation ${conversationID} to associate with the recording.`,
        };
      }
    }

    const mode = NormalizeRecordingMode(egress.RecordingMode ?? existingSegment?.RecordingMode);
    const contentType = ResolveRecordingContentType({ ...egress, RecordingMode: egress.RecordingMode ?? mode });
    const fileLocation = await resolveFileLocation(egress, sinkProviderID, sinkAccountID, contentType, contextUser, options);
    if (!fileLocation.Success) {
      return {
        Success: false,
        ErrorMessage: fileLocation.ErrorMessage,
        ...(conversationID ? { ConversationID: conversationID } : {}),
      };
    }

    const existingFileID = await findRecordingFileByProviderKey(fileLocation.ProviderID, fileLocation.ProviderKey, contextUser, provider);
    const fileID =
      existingFileID ??
      (await createRecordingFileRow(egress, fileLocation.ProviderID, fileLocation.ProviderKey, contentType, contextUser, provider));
    if (!fileID) {
      return {
        Success: false,
        ErrorMessage: 'Failed to create the MJ: Files row for the recording.',
        ...(conversationID ? { ConversationID: conversationID } : {}),
      };
    }

    const segOutcome = resolveMeetingConversation
      ? await upsertRecordingSegmentOutcome(
          egress,
          existingSegment,
          { Status: 'Ready', FileID: fileID },
          systemUser,
          provider,
        )
      : null;

    if (conversationID) {
      const stamped = await stampConversationRecording(
        conversationID,
        fileID,
        egress.EgressID,
        contextUser,
        provider,
        explicitConversationEntity ?? undefined,
      );
      if (!stamped) {
        return {
          Success: false,
          ErrorMessage: 'Created the recording file but failed to stamp it onto the Conversation.',
          ConversationID: conversationID,
          RecordingFileID: fileID,
          ...(segOutcome?.SegmentID ? { SegmentID: segOutcome.SegmentID } : {}),
          ...(segOutcome?.SegmentIndex !== undefined ? { SegmentIndex: segOutcome.SegmentIndex } : {}),
          ProviderID: fileLocation.ProviderID,
          ProviderKey: fileLocation.ProviderKey,
          ContentType: contentType,
        };
      }
    }

    LogStatus(`RegisterEgressRecordingFile: registered recording ${fileID} for room '${egress.RoomName}' (${contentType}).`);
    return {
      Success: true,
      RecordingFileID: fileID,
      ...(conversationID ? { ConversationID: conversationID } : {}),
      ...(segOutcome?.SegmentID ? { SegmentID: segOutcome.SegmentID } : {}),
      ...(segOutcome?.SegmentIndex !== undefined ? { SegmentIndex: segOutcome.SegmentIndex } : {}),
      ProviderID: fileLocation.ProviderID,
      ProviderKey: fileLocation.ProviderKey,
      ContentType: contentType,
    };
  } catch (error) {
    const msg = error instanceof Error ? error.message : String(error);
    LogError(`RegisterEgressRecordingFile failed: ${msg}`);
    return { Success: false, ErrorMessage: msg };
  }
}

/**
 * Registers a completed meeting recording: resolves the Meeting-Room Conversation, creates the `MJ: Files`
 * row for the egress recording, and stamps `Conversation.RecordingFileID` (+ `EgressID`). Delegates directly
 * to {@link RegisterEgressRecordingFile}. Best-effort — never throws; returns a failure result instead.
 *
 * @param egress The completed egress result (must carry an `OutputLocation`).
 * @param contextUser The authenticated user (for DB writes + credential access).
 * @param provider The metadata provider servicing this request.
 * @param config Optional config overrides (otherwise read from env).
 */
export async function RegisterMeetingRecordingFile(
  egress: MeetingRecordingEgressResult,
  contextUser: UserInfo,
  provider: IMetadataProvider,
  config?: MeetingRecordingRegistrationConfig,
): Promise<MeetingRecordingRegistrationResult> {
  return RegisterEgressRecordingFile(egress, contextUser, provider, {
    ...config,
    ResolveMeetingConversation: true,
  });
}

/** @deprecated Use {@link RegisterMeetingRecordingFile}. */
export async function registerMeetingRecordingFile(
  egress: MeetingRecordingEgressResult,
  contextUser: UserInfo,
  provider: IMetadataProvider,
  config?: MeetingRecordingRegistrationConfig,
): Promise<MeetingRecordingRegistrationResult> {
  return RegisterMeetingRecordingFile(egress, contextUser, provider, config);
}

/**
 * Best-effort correlation when a recording STARTS: stamps `Conversation.EgressID` onto the room's
 * Meeting-Room Conversation (if it already exists) so a live recording is tracked against the room. If the
 * conversation doesn't exist yet, this resolves to `false` silently — the stop-flow will resolve/create it.
 * Never throws.
 *
 * @param roomName The LiveKit room name (= the Conversation's `ExternalID`).
 * @param egressID The egress id that just started.
 * @param contextUser The authenticated user.
 * @param provider The metadata provider.
 * @returns `true` when an existing conversation was stamped, else `false`.
 */
export async function CorrelateRecordingStart(roomName: string, egressID: string, contextUser: UserInfo, provider: IMetadataProvider): Promise<boolean> {
  try {
    const conversationMatch = await findConversationByRoomName(roomName, contextUser, provider);
    if (!conversationMatch) {
      return false; // not created yet — stop-flow resolves/creates it
    }
    const conversation = await provider.GetEntityObject<MJConversationEntity>(CONVERSATION_ENTITY, contextUser);
    if (!(await conversation.Load(conversationMatch.ID))) {
      return false;
    }
    const isNewEgress = conversation.EgressID !== egressID;
    conversation.EgressID = egressID;
    if (isNewEgress) {
      // Decouple subsequent segments (after Pause/Resume) from any previous segment's RecordingFileID.
      conversation.RecordingFileID = null;
    }
    if (await conversation.Save()) {
      return true;
    }
    LogError(`correlateRecordingStart: failed to stamp EgressID: ${conversation.LatestResult?.CompleteMessage ?? 'unknown error'}`);
    return false;
  } catch (error) {
    // Never fail the recording start on correlation.
    LogError(`correlateRecordingStart (best-effort) failed: ${error instanceof Error ? error.message : String(error)}`);
    return false;
  }
}

/** @deprecated Use {@link CorrelateRecordingStart}. */
export async function correlateRecordingStart(roomName: string, egressID: string, contextUser: UserInfo, provider: IMetadataProvider): Promise<boolean> {
  return CorrelateRecordingStart(roomName, egressID, contextUser, provider);
}

/**
 * Resolves the Meeting-Room Conversation for a completed recording: prefer matching by `EgressID` (set on
 * start), fall back to the room name (`ExternalID` + `Type`), else create one following the transcript
 * sink's pattern (scoped `Application` so it stays out of the normal chat list).
 */
export async function ResolveMeetingConversation(
  egress: MeetingRecordingEgressResult,
  contextUser: UserInfo,
  provider: IMetadataProvider,
): Promise<string | null> {
  const byEgress = await findConversationByEgressID(egress.EgressID, contextUser, provider);
  if (byEgress) {
    return byEgress.ID;
  }
  const byRoom = await findConversationByRoomName(egress.RoomName, contextUser, provider);
  if (byRoom) {
    return byRoom.ID;
  }
  return createMeetingConversation(egress.RoomName, contextUser, provider);
}

/** @deprecated Use {@link ResolveMeetingConversation}. */
export async function resolveMeetingConversation(
  egress: MeetingRecordingEgressResult,
  contextUser: UserInfo,
  provider: IMetadataProvider,
): Promise<string | null> {
  return ResolveMeetingConversation(egress, contextUser, provider);
}

interface ConversationMatchRow {
  ID: string;
  RecordingFileID?: string | null;
  EgressID?: string | null;
}

async function resolveMeetingConversationWithRecording(
  egress: MeetingRecordingEgressResult,
  contextUser: UserInfo,
  provider: IMetadataProvider,
): Promise<{ ConversationID: string | null; ExistingRecordingFileID?: string }> {
  const byEgress = await findConversationByEgressID(egress.EgressID, contextUser, provider);
  if (byEgress) {
    const existingFile =
      byEgress.RecordingFileID && byEgress.EgressID === egress.EgressID
        ? byEgress.RecordingFileID
        : undefined;
    return { ConversationID: byEgress.ID, ExistingRecordingFileID: existingFile };
  }
  const byRoom = await findConversationByRoomName(egress.RoomName, contextUser, provider);
  if (byRoom) {
    const existingFile =
      byRoom.RecordingFileID && byRoom.EgressID === egress.EgressID ? byRoom.RecordingFileID : undefined;
    return { ConversationID: byRoom.ID, ExistingRecordingFileID: existingFile };
  }
  const created = await createMeetingConversation(egress.RoomName, contextUser, provider);
  return { ConversationID: created };
}

/** Finds a non-archived Meeting-Room Conversation by its `EgressID`. */
async function findConversationByEgressID(egressID: string, contextUser: UserInfo, provider: IMetadataProvider): Promise<ConversationMatchRow | null> {
  if (!egressID) {
    return null;
  }
  const rv = RunView.FromMetadataProvider(provider);
  const found = await rv.RunView<ConversationMatchRow>(
    {
      EntityName: CONVERSATION_ENTITY,
      ExtraFilter: `EgressID='${EscapeSQLString(egressID)}' AND Type='${EscapeSQLString(MEETING_ROOM_CONVERSATION_TYPE)}' AND (IsArchived IS NULL OR IsArchived=0)`,
      Fields: ['ID', 'RecordingFileID', 'EgressID'],
      OrderBy: '__mj_CreatedAt DESC',
      MaxRows: 1,
      SkipTotalRowCount: true,
      BypassCache: true,
      ResultType: 'simple',
    },
    contextUser,
  );
  return found.Success && found.Results.length > 0 ? found.Results[0] : null;
}

/** Finds a non-archived Meeting-Room Conversation by room name (`ExternalID` + `Type`). */
async function findConversationByRoomName(roomName: string, contextUser: UserInfo, provider: IMetadataProvider): Promise<ConversationMatchRow | null> {
  if (!roomName) {
    return null;
  }
  const rv = RunView.FromMetadataProvider(provider);
  const found = await rv.RunView<ConversationMatchRow>(
    {
      EntityName: CONVERSATION_ENTITY,
      ExtraFilter: `ExternalID='${EscapeSQLString(roomName)}' AND Type='${EscapeSQLString(MEETING_ROOM_CONVERSATION_TYPE)}' AND (IsArchived IS NULL OR IsArchived=0)`,
      Fields: ['ID', 'RecordingFileID', 'EgressID'],
      OrderBy: '__mj_CreatedAt DESC',
      MaxRows: 1,
      SkipTotalRowCount: true,
      BypassCache: true,
      ResultType: 'simple',
    },
    contextUser,
  );
  return found.Success && found.Results.length > 0 ? found.Results[0] : null;
}

/** Creates a Meeting-Room Conversation for a room (scoped `Application`, keyed by room name) — mirrors the transcript sink. */
async function createMeetingConversation(roomName: string, contextUser: UserInfo, provider: IMetadataProvider): Promise<string | null> {
  const conversation = await provider.GetEntityObject<MJConversationEntity>(CONVERSATION_ENTITY, contextUser);
  conversation.NewRecord();
  conversation.UserID = contextUser.ID;
  conversation.Name = `Meeting Room ${roomName}`;
  conversation.TypeID =
    ConversationEngine.Instance.ResolveConversationTypeID(CONVERSATION_TYPE_CODES.MEETING_ROOM) ?? BUILT_IN_CONVERSATION_TYPE_IDS.MEETING_ROOM;
  conversation.ExternalID = roomName;
  conversation.ApplicationScope = 'Application';
  if (await conversation.Save()) {
    return conversation.ID;
  }
  LogError(
    `registerMeetingRecordingFile: failed to create Meeting-Room conversation for room '${roomName}': ${conversation.LatestResult?.CompleteMessage ?? 'unknown error'}`,
  );
  return null;
}

/** Result of resolving where the Files row should point (sink directly, or copied into a canonical provider). */
interface FileLocationResult {
  Success: boolean;
  ErrorMessage?: string;
  ProviderID: string;
  ProviderKey: string;
}

/**
 * Resolves the `(ProviderID, ProviderKey)` the Files row should point at. Default: the egress output in
 * the sink provider (no copy). When a DIFFERING canonical provider is configured, copies the bytes into it
 * and points there instead.
 */
async function resolveFileLocation(
  egress: EgressRecordingResult,
  sinkProviderID: string,
  sinkAccountID: string,
  contentType: string,
  contextUser: UserInfo,
  config?: MeetingRecordingRegistrationConfig,
): Promise<FileLocationResult> {
  const outputLocation = egress.OutputLocation!;
  const canonicalProviderID = config?.CanonicalStorageProviderID ?? process.env.MJ_MEETING_RECORDING_CANONICAL_STORAGE_PROVIDER;

  // Default: point directly at the sink output — playback streams straight from it, no byte copy.
  if (!canonicalProviderID || UUIDsEqual(canonicalProviderID, sinkProviderID)) {
    return { Success: true, ProviderID: sinkProviderID, ProviderKey: outputLocation };
  }

  // OPTIONAL "copy into Box": a separate canonical provider IS configured and differs from the sink —
  // read the bytes from the sink and upload them into the canonical provider, then point there.
  const canonicalKey = await CopyEgressOutputToCanonical(
    outputLocation,
    sinkAccountID,
    canonicalProviderID,
    contextUser,
    contentType,
    egress.EgressID,
  );
  if (!canonicalKey.Success) {
    return { Success: false, ErrorMessage: canonicalKey.ErrorMessage, ProviderID: '', ProviderKey: '' };
  }
  return { Success: true, ProviderID: canonicalProviderID, ProviderKey: canonicalKey.ProviderKey };
}

/** Result of a canonical copy. */
interface CanonicalCopyResult {
  Success: boolean;
  ErrorMessage?: string;
  ProviderKey: string;
}

/**
 * OPTIONAL — copies the egress recording OUT of the sink account into a configured canonical provider (the "copy
 * into Box" option). Reads the bytes via the sink driver's `GetObject({ fullPath })` and re-uploads them
 * into the canonical provider via `FileStorageEngine.UploadFile`. Returns the canonical `ProviderKey`.
 */
export async function CopyEgressOutputToCanonical(
  outputLocation: string,
  sinkAccountID: string,
  canonicalProviderID: string,
  contextUser: UserInfo,
  mimeType: string = 'video/mp4',
  egressID?: string,
): Promise<CanonicalCopyResult> {
  const engine = FileStorageEngine.Instance;
  const canonicalAccountID = ResolveStorageAccountForProvider(canonicalProviderID);
  if (!canonicalAccountID) {
    return {
      Success: false,
      ErrorMessage: `No active MJStorage account is linked to the configured canonical provider '${canonicalProviderID}'.`,
      ProviderKey: '',
    };
  }

  const sinkDriver = await engine.GetDriver(sinkAccountID, contextUser);
  const bytes = await sinkDriver.GetObject({ fullPath: outputLocation });

  const fallbackExt = mimeType.includes('ogg') ? 'ogg' : 'mp4';
  const safeEgressSuffix = egressID?.trim() ? egressID.trim().replace(/[^A-Za-z0-9_-]/g, '_') : String(Date.now());
  const fileName = outputLocation.split('/').pop() || `recording-${safeEgressSuffix}.${fallbackExt}`;
  const uploaded = await engine.UploadFile({
    content: bytes,
    fileName,
    mimeType,
    contextUser,
    storageAccountId: canonicalAccountID,
    pathPrefix: `meeting-recordings/${new Date().toISOString().slice(0, 10)}`,
  });
  return { Success: true, ProviderKey: uploaded.StoragePath };
}

/** @deprecated Use {@link CopyEgressOutputToCanonical}. */
export async function copyEgressOutputToCanonical(
  outputLocation: string,
  sinkAccountID: string,
  canonicalProviderID: string,
  contextUser: UserInfo,
): Promise<CanonicalCopyResult> {
  return CopyEgressOutputToCanonical(outputLocation, sinkAccountID, canonicalProviderID, contextUser);
}

/** Builds a descriptive `MJ: Files.Name` for composite, audio-only, or per-track egress recordings. */
function buildRecordingFileName(egress: EgressRecordingResult): string {
  if (egress.FileName && egress.FileName.trim() !== '') {
    return egress.FileName.trim();
  }
  const dateStamp = new Date().toISOString().slice(0, 10);
  switch (NormalizeRecordingMode(egress.RecordingMode)) {
    case 'PerTrack':
      return `Track Recording${egress.TrackID ? ` (${egress.TrackID})` : ''} — ${egress.RoomName} — ${dateStamp}`;
    case 'AudioOnly':
      return `Audio Recording — ${egress.RoomName} — ${dateStamp}`;
    case 'Composite':
    default:
      return `Meeting Recording — ${egress.RoomName} — ${dateStamp}`;
  }
}

/** Looks up an existing `MJ: Files` row matching `(ProviderID, ProviderKey)` so registration retries are idempotent. */
async function findRecordingFileByProviderKey(
  providerID: string,
  providerKey: string,
  contextUser: UserInfo,
  provider: IMetadataProvider,
): Promise<string | null> {
  if (!providerID || !providerKey || !provider || !('RunView' in provider) || typeof provider.RunView !== 'function') {
    return null;
  }
  const rv = RunView.FromMetadataProvider(provider);
  const res = await rv.RunView<{ ID: string }>(
    {
      EntityName: FILES_ENTITY,
      ExtraFilter: `ProviderID='${EscapeSQLString(providerID)}' AND ProviderKey='${EscapeSQLString(providerKey)}'`,
      Fields: ['ID'],
      OrderBy: '__mj_CreatedAt DESC',
      MaxRows: 1,
      SkipTotalRowCount: true,
      BypassCache: true,
      ResultType: 'simple',
    },
    contextUser,
  );
  return res.Success && res.Results.length > 0 ? res.Results[0].ID : null;
}

/** Creates the `MJ: Files` row pointing at the recording (no byte copy in the default path). */
async function createRecordingFileRow(
  egress: EgressRecordingResult,
  providerID: string,
  providerKey: string,
  contentType: string,
  contextUser: UserInfo,
  provider: IMetadataProvider,
): Promise<string | null> {
  const file = await provider.GetEntityObject<MJFileEntity>(FILES_ENTITY, contextUser);
  file.NewRecord();
  file.Name = buildRecordingFileName(egress);
  file.ContentType = contentType;
  file.ProviderID = providerID;
  file.ProviderKey = providerKey;
  file.Status = 'Uploaded';
  if (await file.Save()) {
    return file.ID;
  }
  LogError(`RegisterEgressRecordingFile: failed to save MJ: Files row: ${file.LatestResult?.CompleteMessage ?? 'unknown error'}`);
  return null;
}

interface ExistingSegmentSummary {
  ID: string;
  MeetingID: string;
  FileID?: string | null;
  SegmentIndex: number;
  RecordingMode: string;
  Status: string;
  DurationSeconds?: number | null;
  FileSizeBytes?: number | null;
  EndedAt?: Date | string | null;
  MimeType?: string | null;
}

/** Looks up an existing `MJ: Meeting Recording Segments` row by its unique `EgressID`. */
async function findRecordingSegmentByEgressID(
  egressID: string,
  systemUser: UserInfo,
  provider: IMetadataProvider,
): Promise<ExistingSegmentSummary | null> {
  if (!egressID || !provider) {
    return null;
  }
  const rv = RunView.FromMetadataProvider(provider);
  const res = await rv.RunView<ExistingSegmentSummary>(
    {
      EntityName: RECORDING_SEGMENT_ENTITY,
      ExtraFilter: `EgressID='${EscapeSQLString(egressID)}'`,
      Fields: ['ID', 'MeetingID', 'FileID', 'SegmentIndex', 'RecordingMode', 'Status', 'DurationSeconds', 'FileSizeBytes', 'EndedAt', 'MimeType'],
      MaxRows: 1,
      SkipTotalRowCount: true,
      BypassCache: true,
      ResultType: 'simple',
    },
    systemUser,
  );
  return res.Success && res.Results.length > 0 ? res.Results[0] : null;
}

/**
 * Backfills missing or zero `DurationSeconds`, `FileSizeBytes`, `EndedAt`, and `MimeType` onto an already-`Ready`
 * segment when a later `egress_ended` webhook arrives with richer output metadata than the synchronous Pause/Stop call.
 * Strictly idempotent: never creates a new `MJ: Files` row or alters `FileID`.
 */
async function backfillReadySegmentMetadata(
  existing: ExistingSegmentSummary,
  egress: MeetingRecordingEgressResult,
  systemUser: UserInfo,
  provider: IMetadataProvider,
): Promise<void> {
  const incomingDuration =
    typeof egress.OutputDurationMs === 'number' && Number.isFinite(egress.OutputDurationMs) && egress.OutputDurationMs > 0
      ? Math.round(egress.OutputDurationMs / MS_PER_SECOND)
      : null;
  const incomingSize =
    typeof egress.OutputSizeBytes === 'number' && Number.isFinite(egress.OutputSizeBytes) && egress.OutputSizeBytes > 0
      ? Math.trunc(egress.OutputSizeBytes)
      : null;
  const mode = NormalizeRecordingMode(egress.RecordingMode ?? existing.RecordingMode);
  const incomingMime = egress.OutputLocation ? inferMimeType(egress.OutputLocation, mode) : null;

  const needsDuration = incomingDuration != null && (existing.DurationSeconds == null || existing.DurationSeconds <= 0);
  const needsSize = incomingSize != null && (existing.FileSizeBytes == null || existing.FileSizeBytes <= 0);
  const needsEndedAt = !existing.EndedAt;
  const needsMime = Boolean(incomingMime) && !existing.MimeType;

  if (!needsDuration && !needsSize && !needsEndedAt && !needsMime) {
    return;
  }

  try {
    const segment = await provider.GetEntityObject<MJMeetingRecordingSegmentEntity>(RECORDING_SEGMENT_ENTITY, systemUser);
    if (!(await segment.Load(existing.ID))) {
      return;
    }
    let dirty = false;
    if (needsDuration && incomingDuration != null) {
      segment.DurationSeconds = incomingDuration;
      dirty = true;
    }
    if (needsSize && incomingSize != null) {
      segment.FileSizeBytes = incomingSize;
      dirty = true;
    }
    if (needsEndedAt && !segment.EndedAt) {
      segment.EndedAt = new Date();
      dirty = true;
    }
    if (needsMime && incomingMime && !segment.MimeType) {
      segment.MimeType = incomingMime;
      dirty = true;
    }
    if (dirty && !(await segment.Save())) {
      LogError(
        `registerMeetingRecordingFile: failed to backfill metadata on Ready segment ${existing.ID}: ${segment.LatestResult?.CompleteMessage ?? 'unknown error'}`,
      );
    }
  } catch (error: unknown) {
    LogError(
      `registerMeetingRecordingFile: error backfilling Ready segment ${existing.ID}: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
}

/** Idempotently updates (or creates when missing) a `MJ: Meeting Recording Segments` row on egress completion/failure. */
async function upsertRecordingSegmentOutcome(
  egress: MeetingRecordingEgressResult,
  existing: ExistingSegmentSummary | null,
  outcome: { Status: 'Ready' | 'Failed'; FileID?: string; ErrorMessage?: string },
  systemUser: UserInfo,
  provider: IMetadataProvider,
): Promise<{ SegmentID: string; SegmentIndex: number } | null> {
  try {
    const mode = NormalizeRecordingMode(egress.RecordingMode ?? existing?.RecordingMode);
    const mimeType = inferMimeType(egress.OutputLocation, mode);
    const durationSeconds =
      typeof egress.OutputDurationMs === 'number' && Number.isFinite(egress.OutputDurationMs) && egress.OutputDurationMs >= 0
        ? Math.round(egress.OutputDurationMs / MS_PER_SECOND)
        : null;
    const fileSizeBytes =
      typeof egress.OutputSizeBytes === 'number' && Number.isFinite(egress.OutputSizeBytes) && egress.OutputSizeBytes >= 0
        ? Math.trunc(egress.OutputSizeBytes)
        : null;

    let meetingID: string | null = existing?.MeetingID ?? null;
    if (!existing) {
      meetingID = await resolveMeetingIDForRoom(egress.RoomName, systemUser, provider);
      if (!meetingID) {
        return null; // Standalone room without a parent MJ: Meetings row
      }
    }

    const segment = await provider.GetEntityObject<MJMeetingRecordingSegmentEntity>(RECORDING_SEGMENT_ENTITY, systemUser);
    if (existing) {
      if (!(await segment.Load(existing.ID))) {
        return null;
      }
    } else {
      const nextIndex = await resolveNextSegmentIndex(meetingID!, systemUser, provider);
      segment.NewRecord();
      segment.MeetingID = meetingID!;
      segment.EgressID = egress.EgressID;
      segment.SegmentIndex = nextIndex;
      segment.RecordingMode = mode;
      segment.StartedAt = new Date();
    }

    segment.Status = outcome.Status;
    segment.EndedAt = new Date();
    if (outcome.FileID) {
      segment.FileID = outcome.FileID;
    }
    if (durationSeconds != null) {
      segment.DurationSeconds = durationSeconds;
    }
    if (fileSizeBytes != null) {
      segment.FileSizeBytes = fileSizeBytes;
    }
    segment.MimeType = mimeType;
    if (outcome.Status === 'Failed') {
      segment.ErrorMessage = outcome.ErrorMessage ?? 'LiveKit egress failed.';
    } else {
      segment.ErrorMessage = null;
    }

    if (await segment.Save()) {
      return { SegmentID: segment.ID, SegmentIndex: segment.SegmentIndex };
    }
    LogError(
      `registerMeetingRecordingFile: failed to save MeetingRecordingSegment for egress ${egress.EgressID}: ${segment.LatestResult?.CompleteMessage ?? 'unknown error'}`,
    );
    return null;
  } catch (error: unknown) {
    LogError(
      `registerMeetingRecordingFile: unexpected error updating MeetingRecordingSegment: ${error instanceof Error ? error.message : String(error)}`,
    );
    return null;
  }
}

async function resolveMeetingIDForRoom(roomName: string, systemUser: UserInfo, provider: IMetadataProvider): Promise<string | null> {
  if (!roomName) {
    return null;
  }
  const rv = RunView.FromMetadataProvider(provider);
  const res = await rv.RunView<{ ID: string }>(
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
  return res.Success && res.Results.length > 0 ? res.Results[0].ID : null;
}

async function resolveNextSegmentIndex(meetingID: string, systemUser: UserInfo, provider: IMetadataProvider): Promise<number> {
  const rv = RunView.FromMetadataProvider(provider);
  const res = await rv.RunView<{ SegmentIndex: number }>(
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
  const maxIdx = res.Success && res.Results.length > 0 ? Number(res.Results[0].SegmentIndex) : 0;
  return Number.isFinite(maxIdx) && maxIdx >= 1 ? maxIdx + 1 : 1;
}

function inferMimeType(outputLocation: string | undefined, mode: MeetingRecordingMode): string {
  const lower = (outputLocation ?? '').toLowerCase();
  if (lower.endsWith('.ogg') || lower.endsWith('.oga')) {
    return 'audio/ogg';
  }
  if (lower.endsWith('.m4a')) {
    return 'audio/mp4';
  }
  if (lower.endsWith('.webm')) {
    return mode === 'AudioOnly' ? 'audio/webm' : 'video/webm';
  }
  return RecordingMimeTypeForMode(mode);
}

/** Loads the Conversation (or uses an already-loaded entity) and stamps `RecordingFileID` (+ `EgressID`), then saves. */
async function stampConversationRecording(
  conversationID: string,
  fileID: string,
  egressID: string,
  contextUser: UserInfo,
  provider: IMetadataProvider,
  preloadedConversation?: MJConversationEntity,
): Promise<boolean> {
  let conversation = preloadedConversation;
  if (!conversation) {
    conversation = await provider.GetEntityObject<MJConversationEntity>(CONVERSATION_ENTITY, contextUser);
    if (!(await conversation.Load(conversationID))) {
      LogError(`registerMeetingRecordingFile: could not load conversation ${conversationID} to stamp the recording.`);
      return false;
    }
  }
  conversation.RecordingFileID = fileID;
  conversation.EgressID = egressID;
  if (await conversation.Save()) {
    return true;
  }
  LogError(`registerMeetingRecordingFile: failed to stamp the Conversation: ${conversation.LatestResult?.CompleteMessage ?? 'unknown error'}`);
  return false;
}

/**
 * Resolves an MJStorage account linked to a provider id (the first one). `IsActive` lives on the
 * *provider*, not the account, so provider-level inactivity is handled upstream by the engine's driver
 * cache; here we just pick the provider's account. Meeting recordings are written to (`StartMeetingRoomRecording`) and
 * registered from this same account. {@link FileStorageEngine} must already be configured.
 */
export function ResolveStorageAccountForProvider(providerID: string): string | null {
  const accounts = FileStorageEngine.Instance.GetAccountsByProviderID(providerID);
  return accounts.length > 0 ? accounts[0].ID : null;
}
