/**
 * @fileoverview Core public HTTP router mounting the generic signed LiveKit webhook endpoint.
 *
 * Mounted in `@memberjunction/server` via `ApiRoute('/livekit/webhook')`, this endpoint receives
 * room, participant, SIP, and `egress_ended` webhooks regardless of whether SIP telephony
 * extensions are enabled. Signature verification responds `401` on invalid JWT/body hashes,
 * returns `200 OK` immediately on valid signatures, and dispatches downstream handling
 * asynchronously through {@link LiveKitWebhookDispatcher}.
 *
 * @module @memberjunction/server
 */

import express, { type Request, type Response, type Router } from 'express';
import { LogError, Metadata, type IMetadataProvider, type UserInfo } from '@memberjunction/core';
import { UserCache } from '@memberjunction/generic-database-provider';
import {
  HandleLiveKitWebhookHttp,
  LiveKitWebhookDispatcher,
  type HandleLiveKitWebhookHttpOptions,
  type LiveKitEgressDispatchOutcome,
  type LiveKitRoomWebhookEvent,
  type WebhookEgressInfo,
} from '@memberjunction/livekit-room-server';
import {
  RegisterMeetingRecordingFile,
  type MeetingRecordingEgressResult,
  type MeetingRecordingRegistrationResult,
} from '../resolvers/meetingRecordingRegistration.js';

/** Relative route path mounted via `ApiRoute(LIVEKIT_WEBHOOK_ROUTE_PATH)`. */
export const LIVEKIT_WEBHOOK_ROUTE_PATH = '/livekit/webhook';

/** Function signature matching {@link RegisterMeetingRecordingFile} for test injection. */
export type RecordingRegistrationFn = (
  egress: MeetingRecordingEgressResult,
  contextUser: UserInfo,
  provider: IMetadataProvider,
) => Promise<MeetingRecordingRegistrationResult>;

/** Options for {@link WireLiveKitWebhookEgressHandler}. */
export interface WireLiveKitWebhookEgressOptions {
  RegisterRecording?: RecordingRegistrationFn;
  GetSystemUser?: () => UserInfo | null | undefined;
  GetProvider?: () => IMetadataProvider;
}

/** Options for {@link CreateLiveKitWebhookRouter}. */
export interface CreateLiveKitWebhookRouterOptions {
  /** Override HTTP webhook handler options (e.g., custom `Parser` or `Dispatcher` in tests). */
  HttpOptions?: HandleLiveKitWebhookHttpOptions;
  /** Override egress handler wiring options; pass `false` to skip auto-wiring. */
  EgressWiring?: WireLiveKitWebhookEgressOptions | false;
}

/**
 * Registers the `egress_ended` webhook consumer onto {@link LiveKitWebhookDispatcher.Instance}
 * so completed LiveKit Egress jobs idempotently invoke {@link RegisterMeetingRecordingFile}
 * and failed/aborted egress jobs record their failure state without throwing.
 */
export function WireLiveKitWebhookEgressHandler(options: WireLiveKitWebhookEgressOptions = {}): void {
  const registerFn = options.RegisterRecording ?? RegisterMeetingRecordingFile;
  const resolveSystemUser = options.GetSystemUser ?? (() => UserCache.Instance.GetSystemUser() ?? null);
  const resolveProvider = options.GetProvider ?? (() => Metadata.Provider); // global-provider-ok: Inbound public LiveKit webhook endpoint runs without per-request GraphQL provider context

  LiveKitWebhookDispatcher.Instance.SetEgressEndedHandler(
    async (event: LiveKitRoomWebhookEvent, egress: WebhookEgressInfo): Promise<LiveKitEgressDispatchOutcome> => {
      const contextUser = resolveSystemUser();
      const roomName = egress.RoomName || event.RoomName;

      const isTrackEgress =
        egress.EgressType === 'track' ||
        egress.EgressType === 'track_composite' ||
        Boolean(egress.TrackID && egress.TrackID.trim() !== '');
      const recordingMode = egress.RecordingMode ?? (isTrackEgress ? 'PerTrack' : undefined);

      if (egress.IsFailed && !egress.IsCompleted) {
        const failureReason = egress.Error ?? `LiveKit egress ${egress.EgressID} ended with failure status ${egress.Status}.`;
        LogError(`[LiveKitWebhook] egress_ended failed for room "${roomName}" (egress ${egress.EgressID}): ${failureReason}`);
        let segmentID: string | undefined;
        let segmentIndex: number | undefined;
        if (contextUser && !isTrackEgress) {
          const failOutcome = await registerFn(
            {
              EgressID: egress.EgressID,
              RoomName: roomName,
              ...(recordingMode ? { RecordingMode: recordingMode } : {}),
              ...(egress.EgressType ? { EgressType: egress.EgressType } : {}),
              ...(egress.TrackID ? { TrackID: egress.TrackID } : {}),
              IsFailed: true,
              ErrorMessage: failureReason,
            },
            contextUser,
            resolveProvider(),
          );
          segmentID = failOutcome.SegmentID;
          segmentIndex = failOutcome.SegmentIndex;
        }
        return {
          Success: false,
          ErrorMessage: failureReason,
          SegmentID: segmentID,
          SegmentIndex: segmentIndex,
        };
      }

      if (!egress.OutputLocation) {
        const msg = `LiveKit egress_ended for egress ${egress.EgressID} carried no output file location.`;
        LogError(`[LiveKitWebhook] ${msg}`);
        return { Success: false, ErrorMessage: msg };
      }

      if (!contextUser) {
        const msg = 'Unable to resolve system user while registering egress_ended meeting recording.';
        LogError(`[LiveKitWebhook] ${msg}`);
        return { Success: false, ErrorMessage: msg };
      }

      const result = await registerFn(
        {
          EgressID: egress.EgressID,
          RoomName: roomName,
          OutputLocation: egress.OutputLocation,
          OutputSizeBytes: egress.OutputSizeBytes,
          OutputDurationMs: egress.OutputDurationMs,
          ...(recordingMode ? { RecordingMode: recordingMode } : {}),
          ...(egress.EgressType ? { EgressType: egress.EgressType } : {}),
          ...(isTrackEgress ? { IsTrackEgress: true } : {}),
          ...(egress.TrackID ? { TrackID: egress.TrackID } : {}),
        },
        contextUser,
        resolveProvider(),
      );

      if (!result.Success) {
        LogError(
          `[LiveKitWebhook] RegisterMeetingRecordingFile failed for egress ${egress.EgressID}: ${result.ErrorMessage ?? 'unknown error'}`,
        );
      }

      return {
        Success: result.Success,
        RecordingFileID: result.RecordingFileID,
        ConversationID: result.ConversationID,
        SegmentID: result.SegmentID,
        SegmentIndex: result.SegmentIndex,
        ErrorMessage: result.ErrorMessage,
      };
    },
  );
}

/**
 * Creates the Express router handling `POST /livekit/webhook` (mounted via `ApiRoute('/livekit/webhook')`).
 * Uses `express.raw` across all content types so unparsed payload bytes reach LiveKit's
 * `WebhookReceiver` SHA-256 signature verification unaltered.
 */
export function CreateLiveKitWebhookRouter(options: CreateLiveKitWebhookRouterOptions = {}): Router {
  if (options.EgressWiring !== false) {
    WireLiveKitWebhookEgressHandler(options.EgressWiring);
  }

  const router = express.Router();
  router.post('/', express.raw({ type: '*/*' }), async (req: Request, res: Response) => {
    try {
      await HandleLiveKitWebhookHttp(req, res, options.HttpOptions);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      LogError(`[LiveKitWebhook] Unexpected router error: ${msg}`);
      if (!res.headersSent) {
        res.status(500).json({ error: 'Internal error processing LiveKit webhook.' });
      }
    }
  });
  return router;
}
