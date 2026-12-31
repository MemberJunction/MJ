/**
 * @fileoverview Public entry point for `@memberjunction/livekit-room-server`.
 *
 * Server-side LiveKit room support for MemberJunction: scoped token minting + the agent-room session-start
 * coordinator that bridges a realtime model session into a LiveKit room.
 *
 * @module @memberjunction/livekit-room-server
 */

import { LoadLiveKitBridge } from '@memberjunction/ai-bridge-livekit';

// The coordinator's StartAgentRoomSession resolves the 'LiveKitBridge' driver via the engine's
// ClassFactory, so its @RegisterClass registration MUST have run. Importing the driver package here —
// the server-side LiveKit layer that DEPENDS on the driver — guarantees it: loading this package (which
// MJServer does) registers the bridge. The no-op call is a tree-shake guard. Without this the room start
// fails with "No bridge driver registered for DriverClass 'LiveKitBridge'".
LoadLiveKitBridge();

export {
  DEFAULT_OBSERVER_TTL_SECONDS,
  LiveKitTokenService,
  LiveKitUserIdentity,
  GuestParticipantIdentity,
  DirectGuestParticipantIdentity,
  type LiveKitServerConfig,
  type LiveKitTokenRole,
  type MintObserverTokenOptions,
  type MintTokenParams,
  type MintBotTokenOptions,
  type MintedToken,
  type TokenMetadataMap,
  type TokenMetadataValue,
} from './livekit-token-service';

export {
  LiveKitAgentRoomCoordinator,
  LIVEKIT_BRIDGE_DRIVER_CLASS,
  type BridgeOps,
  type RealtimeSessionFactory,
  type RoomConversationArtifactSummary,
  type RealtimeSessionStartContext,
  type AgentRoomHostOptions,
  type StartAgentRoomSessionParams,
  type AgentRoomSession,
} from './livekit-agent-room-coordinator';

export {
  LiveKitEgressService,
  E2EERecordingUnsupportedError,
  E2EE_RECORDING_UNSUPPORTED,
  RECORDING_STORAGE_PROVIDER_ENV,
  LIVEKIT_SUPPORTED_STORAGE_DRIVERS,
  NormalizeRecordingMode,
  RecordingMimeTypeForMode,
  BuildEgressUpload,
  WsToHttpUrl,
  wsToHttpUrl,
  type MeetingRecordingMode,
  type EgressClientLike,
  type EgressStorageSink,
  type EgressS3Sink,
  type EgressGCPSink,
  type EgressAzureSink,
  type EgressServerConfiguredSink,
  type RecordingFileType,
  type StartRecordingParams,
  type StartTrackRecordingParams,
  type PauseRecordingParams,
  type PausedRecordingInfo,
  type ResumeRecordingParams,
  type PausedRecordingSessionState,
  type RecordingStorageAccountSummary,
  type RecordingStorageStatusOptions,
  type RecordingStorageStatus,
  type RecordingInfo,
  type TrackRecordingInfo,
  type RoomE2EEStateResolver,
} from './livekit-egress-service';

export {
  LiveKitParticipantService,
  LIVEKIT_TURN_ATTRIBUTE_KEY,
  BuildCompactTurnSnapshot,
  SerializeCompactTurnSnapshot,
  type CompactTurnStateSnapshot,
  type LiveKitParticipantServiceOptions,
  type ParticipantUpdateClientLike,
  type ParticipantUpdateResult,
  type RemoveParticipantOptions,
  type TrackSubscriptionParticipantKind,
  type UpdateParticipantPermissionsParams,
  type UpdateTrackSubscriptionsParams,
} from './livekit-participant-service';

export {
  LiveKitSipService,
  LIVEKIT_PARTICIPANT_KIND_SIP,
  LIVEKIT_SIP_ATTRIBUTES,
  SIP_DIAL_REQUEST_TIMEOUT_SECONDS,
  SIP_DIAL_MAX_DURATION_SECONDS,
  type SipClientLike,
  type RoomServiceClientLike,
  type RoomParticipantSummary,
  type SipTrunkSummary,
  type DialSipParticipantParams,
  type EnsureInboundRoutingParams,
  type InboundRoutingResult,
  SIP_CARRIER_PRESETS,
  SipConfigurationError,
  IsValidSipE164,
  NormalizeSipAddress,
  DescribeOutboundTrunkWarnings,
  MaskSipCredential,
  MaskSipNumber,
  RedactSipSecrets,
  type SipCarrier,
  type SipCarrierPreset,
  type SipTrunkTransport,
  type EnsureOutboundTrunkParams,
  type OutboundTrunkResult,
  type SipOutboundTrunkSummary,
  type SipDispatchRuleSummary,
} from './livekit-sip-service';

export {
  LiveKitWebhookParser,
  type LiveKitRoomWebhookEvent,
  type WebhookEgressInfo,
  type WebhookEgressPayloadLike,
  type WebhookEgressType,
  type WebhookReceiverLike,
} from './livekit-webhook';

export {
  LiveKitWebhookDispatcher,
  HandleLiveKitWebhookHttp,
  CreateDefaultWebhookParser,
  HTTP_STATUS_OK,
  HTTP_STATUS_BAD_REQUEST,
  HTTP_STATUS_UNAUTHORIZED,
  HTTP_STATUS_SERVICE_UNAVAILABLE,
  type LiveKitWebhookHttpRequest,
  type LiveKitWebhookHttpResponse,
  type LiveKitWebhookRawBody,
  type LiveKitWebhookResponsePayload,
  type LiveKitWebhookEventHandler,
  type LiveKitEgressEndedHandler,
  type LiveKitEgressDispatchOutcome,
  type LiveKitWebhookDispatchResult,
  type HandleLiveKitWebhookHttpOptions,
} from './livekit-webhook-handler';

export {
  LiveKitRoomRegistryService,
  DatabaseLiveKitRoomRegistryStore,
  InMemoryLiveKitRoomRegistryStore,
  LIVEKIT_ROOM_REGISTRY_ENTITY_NAME,
  LIVEKIT_SIP_WATCHER_LEASE_KEY,
  DEFAULT_SIP_CLAIM_TTL_MS,
  DEFAULT_EXTENSION_LEASE_TTL_MS,
  type LiveKitRoomRegistryRecord,
  type SipClaimAttemptResult,
  type EgressOutcomeRecord,
  type LiveKitRoomStatePayload,
  type UpsertRoomHostInput,
  type RecordEgressOutcomeInput,
  type LiveKitSqlCapableProvider,
  type LiveKitSqlParam,
  type LiveKitSqlRow,
  type LiveKitTurnStateInput,
  type ILiveKitRoomRegistryStore,
} from './livekit-room-registry';

export * from './room-handoff/handoff-types';
export * from './room-handoff/handoff-offer-registry';
export * from './room-handoff/room-handoff-engine';
export * from './room-authorization';
export * from './meeting-dial-in-service';

export {
  LiveKitCaptionsScribeService,
  MJCaptionsScribePersistence,
  DefaultCreateWebVTTFileRecord,
  FormatWebVTT,
  FormatWebVTTTimestamp,
  LIVEKIT_TRANSCRIPTION_TOPIC,
  type WebVTTCaptionSegment,
  type PublishedCaptionEnvelope,
  type CaptionsScribePublisher,
  type CaptionsWebVTTSaver,
  type ICaptionsScribePersistence,
  type StartCaptionsScribeParams,
  type ScribeAudioChunkInput,
  type CaptionsScribeSessionState,
  type StopCaptionsScribeResult,
} from './livekit-captions-scribe';

export {
  LIVEKIT_CALL_CONTROL_TOPIC,
  LIVEKIT_CALL_CONTROL_ACTIONS,
  IsValidCallControlAction,
  SerializeCallControlMessage,
  type LiveKitCallControlAction,
  type LiveKitCallControlMessage,
} from './call-control';

export { DEFAULT_LIVEKIT_NATIVE_MODULE, ResolveLiveKitNativeModuleSpecifier } from './livekit-native-module';

// Room audio player (contact-center hold music + ducked announcements).
export * from './room-audio/audio-decoder';
export * from './room-audio/comfort-tone';
export * from './room-audio/pcm-frame-pump';
export * from './room-audio/room-audio-decode-cache';
export * from './room-audio/room-audio-sources';
export * from './room-audio/room-speech-synthesizer';
export * from './room-audio/room-audio-player';
