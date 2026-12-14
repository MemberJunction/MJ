/**
 * @fileoverview Public entry point for `@memberjunction/conversations-runtime`.
 *
 * Pure-TypeScript, framework-agnostic runtime for MemberJunction conversational AI
 * experiences. Consumable from browser (Angular widget, React, Vue, Node-side workers)
 * or server (Node tests, CLI tools).
 *
 * @module @memberjunction/conversations-runtime
 */

// Top-level runtime singleton
export { ConversationsRuntime } from './ConversationsRuntime';

// Sub-components and their public types
export { MentionParser, type Mention, type MentionParseResult } from './mentions/MentionParser';
export { MentionAutocomplete } from './mentions/MentionAutocomplete';
export { IntersectAcceptedSkills } from './mentions/SkillNarrowing';
export type {
    MentionGroupKey,
    MentionPerson,
    MentionPopulationFilter,
    MentionSearchField,
    MentionSuggestion,
    MentionSuggestionPreset,
    MentionSuggestionScope,
} from './mentions/MentionSuggestion';
export {
    BuildConversationTimeline,
    CollectRealtimeSessionIDs,
    FindRealtimeSessionMeta,
    IsVisibleRealtimeTurn,
    MapRealtimeSessionMeta,
    REALTIME_SESSION_META_FIELDS,
    SessionCardDurationLabel,
    SessionCardIsSameDayRange,
    SessionCardMessageCountLabel,
    SessionCardSpeakerLabel,
    SessionCardStartedAt,
    SessionCardStatusChip,
    SessionCardTitle,
    type ConversationTimelineItem,
    type RealtimeSessionMetaRow,
    type RealtimeSessionStatusChip,
    type RealtimeSessionTimelineGroup,
    type RealtimeSessionTimelineMeta,
    type RealtimeTimelineSourceDetail,
} from './timeline/RealtimeSessionTimeline';
export {
    ConversationBridge,
    type ConversationSwitchEvent,
    type ConversationDeepLink,
} from './bridge/ConversationBridge';
export {
    DefaultAgentResolver,
    type DefaultAgentResolveOptions,
    type DefaultAgentResolutionResult,
    type DefaultAgentResolutionSource,
} from './default-agent/DefaultAgentResolver';
export {
    SessionsObserver,
    type SessionLifecycleEvent,
    type SessionChannelState,
    type SessionEndReason,
} from './sessions/SessionsObserver';
export {
    ConversationStreaming,
    type CompletionEvent,
    type TaskGraphStreamEvent,
    type MessageProgressUpdate,
    type MessageProgressMetadata,
    type MessageProgressCallback,
    type StreamingConnectionStatus,
} from './streaming/ConversationStreaming';
export {
    ConversationLiveness,
    RECONCILE_THROTTLE_MS,
    type ReconciliationReason,
} from './streaming/ConversationLiveness';
export {
    ConversationTail,
    type ConversationTailResult,
} from './streaming/ConversationTail';
export {
    ConversationAgentRunner,
    type ProcessMessageInput,
} from './agent-runner/ConversationAgentRunner';

// Adapter interfaces + defaults
export {
    type INotificationAdapter,
    type NotificationLevel,
    ConsoleNotificationAdapter,
} from './adapters/INotificationAdapter';
export {
    type IActiveTaskTracker,
    NoOpActiveTaskTracker,
} from './adapters/IActiveTaskTracker';
export {
    type ISessionsAdapter,
    NoOpSessionsAdapter,
} from './adapters/ISessionsAdapter';

// Context interface — exported so hosts implementing custom runtime
// composition can use it. The runtime itself implements it.
export type { IConversationsRuntimeContext } from './context/IConversationsRuntimeContext';

// Re-export `ClientToolRegistry` from `@memberjunction/ai-agent-client` so consumers
// can use the runtime's tool layer (`runtime.Tools`) without importing a second package
// just to know the type. The class itself is owned by `ai-agent-client` — we are NOT
// reimplementing it, just exposing the established surface here.
export {
    ClientToolRegistry,
    type ClientToolDefinition,
    type ClientToolHandler,
} from '@memberjunction/ai-agent-client';

export {
    SideQuestionController,
    type SideQuestionScopeState,
    type AskSideQuestionInput,
    type AskSideQuestionResult,
} from './side-questions/SideQuestionController';
