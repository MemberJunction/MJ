/**
 * @fileoverview Public entry point for `@memberjunction/livekit-room-core`.
 *
 * Framework-agnostic, pure-TypeScript core for the MJ-native realtime room UX. Wraps `livekit-client`
 * into an observable {@link LiveKitRoomController} and supporting helpers, consumable from any framework.
 *
 * @module @memberjunction/livekit-room-core
 */

export {
  LiveKitRoomController,
  DEFAULT_SPEECH_ROOM_OPTIONS,
  DefaultRoomFactory, defaultRoomFactory,
  DefaultRoleResolver, defaultRoleResolver,
  type ILiveKitRoomSdk,
  type ILiveKitLocalParticipant,
  type ILiveKitLocalTrackPublication,
  type LiveKitRoomFactory,
  type LiveKitRoleResolver,
  type LiveKitRoomControllerOptions,
  type ILiveKitRoomController,
} from './livekit-room-controller';

export {
  FakeLiveKitRoomSdk,
  type FakeSentTextCall,
  type FakeSentFileCall,
  type FakePublishedDataCall,
} from './fake-livekit-room-sdk';

export {
  LiveKitAudioMeter,
  AUDIO_METER_BIN_COUNT,
  AUDIO_METER_SILENCE_FLOOR,
  AUDIO_METER_ATTACK,
  AUDIO_METER_DECAY,
  type LiveKitAudioMeterFrame,
} from './audio-meter';

export { LiveKitMediaPreview } from './livekit-preview';
export { ToMediaParticipant, ToMediaDevice, ToMediaDeviceKind, ToLiveKitDeviceKind } from './media-adapters';
export {
  LiveKitPreviewRoomController,
  LIVEKIT_PREVIEW_PEOPLE,
  LIVEKIT_PREVIEW_ROOM_NAME,
  LIVEKIT_PREVIEW_LOCAL_IDENTITY,
  type LiveKitPreviewPerson,
  type LiveKitPreviewRoomOptions,
} from './livekit-preview-room-controller';
export {
  ApplyNoiseFilter,
  applyNoiseFilter,
  ApplyNoiseFilterWithFallback,
  ApplyBackgroundEffect,
  applyBackgroundEffect,
  ResolveBackgroundImageForProcessing,
  IsSvgDataUrl,
  CreateRnnoiseAudioWorkletProcessor,
  DetectKrispLicenseAvailable,
  IsLiveKitCloudServerUrl,
  RnnoiseAudioWorkletProcessor,
  RNNOISE_WORKLET_PROCESSOR_NAME,
  type LiveKitNoiseFilterApplyOptions,
  type LiveKitNoiseFilterResult,
} from './livekit-effects';
export {
  LiveKitPreviewBackgroundEffects,
  type ILiveKitPreviewBackgroundEffects,
  type LiveKitPreviewBackgroundEffectsOptions,
  type LiveKitPreviewEffectResult,
  type LiveKitPreviewEffectStatus,
  type LiveKitPreviewEffectTrack,
} from './livekit-preview-effects';

export {
  CreateEmptyConnectionStats,
  ParseRtcStatsReports,
  type LiveKitStatsSampleCursor,
  type RtcStatsEntryLike,
  type RtcStatsReportLike,
} from './connection-stats';

export {
  LiveKitDeviceHotSwapMonitor,
  type LiveKitDeviceHotSwapMonitorOptions,
  type MediaDevicesHotSwapSource,
} from './device-hotswap';

export {
  MutedSpeechDetector,
  ComputeRmsLevel,
  DEFAULT_MUTED_SPEECH_RMS_THRESHOLD,
  DEFAULT_MUTED_SPEECH_HOLD_FRAMES,
  DEFAULT_MUTED_SPEECH_COOLDOWN_MS,
  DEFAULT_MUTED_SPEECH_POLL_MS,
  MUTED_SPEECH_ALERT_MESSAGE,
  type MutedSpeechDetectorOptions,
} from './muted-speech-detector';

export {
  LiveKitRoomEventBus,
  type LiveKitEventHandler,
  type LiveKitRoomEventMap,
  type LiveKitCancelableEvent,
  type LiveKitBeforeConnectEvent,
  type LiveKitBeforeDisconnectEvent,
  type LiveKitBeforeMediaToggleEvent,
  type LiveKitBeforeSendDataEvent,
  type LiveKitBeforeDeviceSwitchEvent,
  type LiveKitBeforeSendTextEvent,
  type LiveKitBeforeSendFileEvent,
  type LiveKitBeforePerformRpcEvent,
  type LiveKitParticipantJoinedEvent,
  type LiveKitParticipantLeftEvent,
  type LiveKitActiveSpeakersEvent,
  type LiveKitDisconnectedEvent,
} from './events';

export {
  ApplyHandRaiseAction,
  ParseHandRaiseMessage,
  SerializeHandRaiseMessage,
  SortRaisedHandsFIFO,
  type LiveKitRaisedHandEntry,
  type LiveKitHandRaiseMessage,
} from './raise-hand-queue';

export {
  ParseReactionMessage,
  SerializeReactionMessage,
  PruneExpiredReactions,
  type LiveKitReactionMessage,
} from './reaction-sync';

export {
  ParseTranscriptionTextStream,
  UpsertCaptionSegment,
  type LiveKitCaptionSegment,
} from './captions';

export type {
  LiveKitConnectionStatus,
  LiveKitDisconnectReason,
  LiveKitParticipantRole,
  LiveKitTrackKind,
  LiveKitParticipantView,
  LiveKitParticipantMedia,
  LiveKitAvatarAudioOnly,
  LiveKitDataMessage,
  LiveKitRoomError,
  LiveKitErrorDevice,
  LiveKitLocalMediaState,
  LiveKitDevice,
  LiveKitRoomConnectOptions,
  LiveKitRoomState,
  LiveKitTrackSourceMapper,
  LiveKitBackgroundEffect,
  LiveKitNoiseFilterBackend,
  LiveKitIceTransportMode,
  LiveKitConnectionStats,
  LiveKitDeviceHotSwapEvent,
  LiveKitE2EEOptions,
  LiveKitRpcInvocation,
  LiveKitRpcHandler,
  LiveKitPerformRpcOptions,
  LiveKitSendTextOptions,
  LiveKitStreamTextOptions,
  LiveKitTextStreamHandle,
  LiveKitSendFileOptions,
  LiveKitTextStreamEvent,
  LiveKitByteStreamEvent,
} from './types';

export {
  LiveKitRoomTelemetryTracker,
  DEFAULT_TELEMETRY_TOPIC,
  type LiveKitTopicTelemetryCounts,
  type LiveKitRpcMethodTelemetryCounts,
  type LiveKitRoomTelemetrySnapshot,
} from './room-telemetry';

export {
  LIVEKIT_CANONICAL_TOPICS,
  LIVEKIT_ROOM_STATE_TOPIC,
  LIVEKIT_ANNOTATE_TOPIC,
  LIVEKIT_REACTION_TOPIC,
  LIVEKIT_MODERATION_TOPIC,
  LIVEKIT_CALL_CONTROL_TOPIC,
  LIVEKIT_CALL_CONTROL_ACTIONS,
  LIVEKIT_WHITEBOARD_SYNC_REQ_TOPIC,
  LIVEKIT_VISION_ATTACHMENT_TOPIC,
  LIVEKIT_TRANSCRIPTION_TOPIC,
  LIVEKIT_LEGACY_TOPICS,
  LIVEKIT_LEGACY_TOPIC_TO_CANONICAL,
  LIVEKIT_TOPIC_COMPAT_ALIASES,
  LIVEKIT_CANONICAL_ATTRIBUTES,
  LIVEKIT_AGENT_STATES,
  NormalizeLiveKitTopic,
  IsLegacyLiveKitTopic,
  IsCanonicalLiveKitTopic,
  IsChatTopic,
  IsWhiteboardTopic,
  IsHandRaisedTopic,
  IsRoomStateTopic,
  IsAnnotateTopic,
  IsReactionTopic,
  IsCallControlTopic,
  IsValidCallControlAction,
  SerializeCallControlMessage,
  ParseCallControlMessage,
  IsWhiteboardSyncReqTopic,
  IsVisionAttachmentTopic,
  IsTranscriptionTopic,
  IsAgentStateTopic,
  IsValidAgentState,
  ReadAgentStateAttribute,
  type LiveKitCanonicalTopic,
  type LiveKitLegacyTopic,
  type LiveKitKnownTopic,
  type LiveKitCanonicalAttribute,
  type LiveKitAgentState,
  type LiveKitCallControlAction,
  type LiveKitCallControlMessage,
} from './topic-registry';

export {
  LiveKitScreenShare,
  ToDisplayCaptureOptions,
  CapScreenShareTrack,
  type LiveKitScreenShareParticipant,
  type ScreenShareRequester,
  type ScreenShareStartOutcome,
} from './livekit-screen-share';

export {
  GALLERY_PAGE_SIZES,
  DEFAULT_GALLERY_PAGE_SIZE,
  SortAndPaginateGalleryTiles,
  type GalleryPageSize,
  type GallerySortableParticipant,
  type GallerySortInput,
  type GallerySortResult,
} from './gallery-tile-sorter';

export {
  CanParticipantShareScreen,
  SerializeRoomStateMessage,
  ParseRoomStateMessage,
  type LiveKitSharePolicy,
  type LiveKitRoomStateMessage,
} from './room-state-sync';

export {
  NORMALIZED_ANNOTATION_MIN,
  NORMALIZED_ANNOTATION_MAX,
  DEFAULT_ANNOTATION_LASER_FADE_MS,
  ClampNormalizedCoord,
  NormalizeAnnotationPoints,
  SerializeAnnotateMessage,
  ParseAnnotateMessage,
  ApplyAnnotateMessage,
  PruneExpiredLasers,
  type LiveKitAnnotationTool,
  type LiveKitAnnotationPoint,
  type LiveKitAnnotationStroke,
  type LiveKitAnnotateAction,
  type LiveKitAnnotateMessage,
  type LiveKitAnnotationRoomState,
} from './annotation-sync';

export {
  NormalizeDialInPhoneNumber,
  NormalizeDialInPin,
  FormatDialInTelUri,
  FormatDialInDisplay,
} from './meeting-dial-in';

export {
  MEETING_DURATION_PRESET_MINUTES,
  DEFAULT_MEETING_DURATION_MINUTES,
  DEFAULT_MEETING_SLOT_INTERVAL_MINUTES,
  MIN_MEETING_DURATION_MINUTES,
  MAX_MEETING_DURATION_MINUTES,
  MIN_MEETING_PASSCODE_LENGTH,
  MAX_MEETING_TITLE_LENGTH,
  COMMON_MEETING_TIMEZONES,
  IsValidIanaTimeZone,
  ComputeNextMeetingSlot,
  ComputeMeetingEndDate,
  LocalDateTimeInTimeZoneToUtc,
  FormatDateTimeInTimeZone,
  FormatDateTimeLocalValue,
  CreateDefaultMeetingScheduleDraft,
  FormatMeetingJoinUrl,
  CheckWallClockInTimeZone,
  DescribeNonexistentWallClock,
  ResolveMeetPublicBaseUrl,
  ValidateMeetingScheduleDraft,
  FormatMeetingInviteText,
  type MeetingScheduleAccessPolicy,
  type MeetingScheduleRecordingPolicy,
  type MeetingScheduleChatPolicy,
  type MeetingScheduleScreenSharePolicy,
  type MeetingScheduleInviteeRole,
  type MeetingScheduleInvitee,
  type MeetingScheduleDraft,
  type MeetingScheduleValidationError,
  type MeetingScheduleValidationResult,
  type MeetingInviteTextInput,
  type MeetingWallClockKind,
  type MeetingWallClockCheck,
} from './meeting-schedule-draft';

export {
  ICS_MAX_LINE_OCTETS,
  FormatIcsUtcTimestamp,
  EscapeIcsText,
  FoldIcsLine,
  BuildMeetingIcs,
  type MeetingIcsMethod,
  type MeetingIcsStatus,
  type MeetingIcsOrganizer,
  type MeetingIcsAttendee,
  type MeetingIcsInput,
} from './meeting-ics';

export {
  DEFAULT_STARTING_SOON_THRESHOLD_MINUTES,
  ResolveMeetingEmbedCardViewModel,
  ResolveMeetingArtifactReadiness,
  ARTIFACT_BADGE_LABELS,
  type ArtifactBadgeKind,
  type MeetingArtifactReadiness,
  type MeetingRecordingMediaKind,
  type MeetingEmbedCardState,
  type MeetingEmbedCardTone,
  type MeetingEmbedCardInput,
  type MeetingEmbedCardViewModel,
} from './meeting-embed-card';

export {
  FormatMeetingTimestamp,
  FormatMeetingRange,
  FormatMeetingElapsed,
  ResolveMeetingDisplayTimeZone,
  GetLocalTimeZone,
  ParseMeetingDate,
  type MeetingTimestampStyle,
  type MeetingTimestampFormatOptions,
} from './meeting-timestamp-format';

export {
  DEFAULT_MEET_AGENT_BEHAVIOR_MODE,
  MEET_AGENT_BEHAVIOR_PRESETS,
  IsMeetAgentBehaviorMode,
  GetMeetAgentBehaviorPreset,
  MapMeetAgentBehaviorToTurnSettings,
  InferMeetAgentBehaviorMode,
  ResolveMeetAgentPresenceStatus,
  type MeetAgentBehaviorMode,
  type MeetAgentTurnMode,
  type MeetAgentTurnAddressing,
  type MeetAgentVoiceOutput,
  type MeetAgentBehaviorPreset,
  type MeetAgentTurnSettings,
  type MeetAgentPresenceStatus,
} from './meet-agent-behavior';

export {
  INITIAL_MEET_OVERLAY_STATE,
  CreateMeetOverlayState,
  NormalizeMeetOverlayState,
  ReduceMeetOverlayState,
  HasOpenMeetOverlay,
  type MeetDrawerTab,
  type MeetPopover,
  type MeetModal,
  type MeetStageMode,
  type MeetOverlayCoordinatorState,
  type MeetOverlayAction,
} from './meet-overlay-coordinator';

export {
  MJ_WHITEBOARD_ARTIFACT_TYPE_ID,
  BuildLegacyWhiteboardArtifactDescription,
  IsWhiteboardArtifactForMeeting,
  WHITEBOARD_ARTIFACT_MEETING_ID_KEY,
  WHITEBOARD_ARTIFACT_ROOM_NAME_KEY,
  WHITEBOARD_ARTIFACT_MEETING_MARKER_PREFIX,
  BuildWhiteboardArtifactMeetingMarker,
  BuildWhiteboardArtifactDescription,
  BuildWhiteboardArtifactAssociation,
  ParseWhiteboardArtifactMeetingMarker,
  type WhiteboardArtifactMeetingAssociation,
} from './meeting-whiteboard-association';
