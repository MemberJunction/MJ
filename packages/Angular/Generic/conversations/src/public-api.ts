/*
 * Public API Surface of @memberjunction/ng-conversations
 */

// Module
export * from './lib/conversations.module';

// Models
export * from './lib/models/conversation-state.model';
export * from './lib/models/notification.model';
export * from './lib/models/lazy-artifact-info';
export * from './lib/models/navigation-request.model';
export * from './lib/models/app-navigation-event';
// Host rules for an agent turn: reply mode, routes, and the host turn handler contract
export * from './lib/models/agent-turn.model';
export * from './lib/utils/agent-turn-routing';
export * from './lib/utils/agent-handoff-map';
// Decision routing for an unmentioned message (EnableDecisionRouting, on by default)
// NOTE: the routing decision's builders and types, and IsAgentAllowed, live in
// @memberjunction/ai-core-plus — import them from there directly.
export * from './lib/utils/decision-routing';
// Fork rules: the delete guard and the open view (Main or one fork)
export * from './lib/utils/conversation-branching';
export * from './lib/utils/conversation-forks';
export * from './lib/utils/thread-replies';
export * from './lib/utils/home-thread-filters';
export * from './lib/utils/agent-failure-display';
export * from './lib/utils/project-ux-core';

// Services - State
export * from './lib/services/data-cache.service';
export * from './lib/services/artifact-state.service';
export * from './lib/services/agent-state.service';
export * from './lib/services/conversation-liveness-dom.service';
export * from './lib/services/conversation-agent.service';
export * from './lib/services/active-tasks.service';
export * from './lib/services/conversation-tasks-filter';
export * from './lib/services/conversation-streaming.service';
export * from './lib/services/dialog.service';
export * from './lib/services/export.service';
// NOTE: OS-level and in-app notifications live in `@memberjunction/ng-notifications`
// (`OSNotificationService` and `MJNotificationService`).
export * from './lib/services/toast.service';
export * from './lib/services/mention-parser.service';
// AI-aware mention suggestion engine (BaseSingleton — use MentionAutocompleteService.Instance).
// NOTE: the generic MentionSuggestion TYPE lives in @memberjunction/ng-composer — import it
// from there directly (no re-exports between packages).
export * from './lib/services/mention-autocomplete.service';
export * from './lib/services/collection-permission.service';
export * from './lib/services/artifact-permission.service';
export * from './lib/services/artifact-use-tracking.service';
export * from './lib/services/collection-state.service';
export * from './lib/services/library-creation.service';
export * from './lib/services/conversation-attachment.service';
export * from './lib/services/graphql-attachment-blob-store';
export * from './lib/services/actionable-command-handler.base';
export * from './lib/services/ui-command-handler.service';
export * from './lib/services/conversation-bridge.service';
export * from './lib/services/home-conversation.service';
export * from './lib/services/realtime-session.service';
export * from './lib/services/realtime-desktop-control.service';
export { BrowserTabControlHost, MJ_SHARED_SURFACE_CONTROL_HOST } from './lib/services/realtime-tab-control.service';
export type { RealtimeTabNavigationPolicy } from './lib/services/realtime-tab-actions';
export * from './lib/services/browser-realtime-media-host';
// NOTE: the realtime session types (RealtimeCaption, RealtimeConnectionState,
// RealtimeSessionRunOptions, …), the channel plugin base class, and the delegation-result
// parser now live in `@memberjunction/realtime-runtime`. Import them from there directly —
// MJ does not re-export across package boundaries.
export * from './lib/services/realtime-pairing';
export * from './lib/services/user-authorization';
export * from './lib/services/realtime-sessions-adapter';
export * from './lib/services/realtime-session-review.service';
// Shared lazy ONNX/WASM Edge AI worker host + Stage 6C.1 pre-discovery service
export * from './lib/services/edge-ai/edge-ai-protocol';
export * from './lib/services/edge-ai/edge-ai-worker-host';
export * from './lib/services/edge-ai/edge-agent-pre-discovery.service';

// Components
export * from './lib/components/workspace/conversation-workspace.component';
export * from './lib/components/navigation/conversation-navigation.component';
export * from './lib/components/sidebar/conversation-sidebar.component';
export * from './lib/components/sidebar/my-agents-section.component';
export * from './lib/components/sidebar/routines-section.component';
export * from './lib/components/conversation/conversation-list.component';
export * from './lib/components/conversation/conversation-chat-area.component';
export * from './lib/components/conversation/conversation-remote-browser-controller';
export * from './lib/components/conversation/conversation-empty-state.component';
export * from './lib/components/message/message-item.component';
export * from './lib/components/message/cited-sources-bar.component';
export * from './lib/components/message/agent-approval-card.component';
export * from './lib/components/message/agent-handoff-card.component';
export * from './lib/components/message/message-list.component';
export * from './lib/components/message/message-input.component';
export type { ChatSendProgress } from './lib/components/message/send-progress';
// AI-aware composer wrapper (mj-ai-composer): mj-message-input-box + the three AI trigger
// plugins built in, proxying the input box's full inputs/outputs/methods surface.
export * from './lib/components/composer/ai-composer.component';
// Composer trigger-provider plugins ('@' / '#' / '/') — ClassFactory-registered; also
// directly instantiable for explicit provider lists.
export * from './lib/composer-plugins/base-conversation-mention.provider';
export * from './lib/composer-plugins/agent-mention.provider';
export * from './lib/composer-plugins/record-mention.provider';
export * from './lib/composer-plugins/skill-command.provider';
export * from './lib/composer-plugins/load-composer-plugins';
// NOTE: MessageInputBoxComponent, MentionEditorComponent (+ PendingAttachment), and
// MentionDropdownComponent live in @memberjunction/ng-composer — import from there directly.
export * from './lib/components/message/conversation-message-rating.component';
export * from './lib/components/collection/collection-tree.component';
export * from './lib/components/collection/collection-view.component';
export * from './lib/components/collection/collections-full-view.component';
export * from './lib/components/collection/collection-artifact-card.component';
export * from './lib/components/collection/artifact-collection-picker-modal.component';
export * from './lib/components/collection/collection-share-modal.component';
export * from './lib/components/artifact/artifact-share-modal.component';
export * from './lib/components/project/project-selector.component';
export * from './lib/components/project/project-form-modal.component';
export * from './lib/components/task/tasks-full-view.component';
export * from './lib/components/tasks/task-widget.component';
export * from './lib/components/agent/agent-process-panel.component';
export * from './lib/components/agent/active-agent-indicator.component';
export * from './lib/components/agent/agent-instance-editor-modal.component';
export * from './lib/components/agent/agent-preview-popover.model';
export * from './lib/components/agent/agent-preview-data.service';
export * from './lib/components/agent/agent-preview-popover.component';
export * from './lib/components/agent/agent-preview-popover.service';
export * from './lib/components/active-tasks/active-tasks-panel.component';
export * from './lib/components/notification/notification-badge.component';
export * from './lib/components/notification/activity-indicator.component';
export * from './lib/components/toast/toast.component';
export * from './lib/components/global-tasks/global-tasks-panel.component';
export * from './lib/components/attachment/image-viewer.component';
export * from './lib/components/overlay/chat-overlay.component';

// Components declared AND exported by ConversationsModule but previously missing
// from public-api. They are used in the templates of exported components (e.g.
// mj-conversation-chat-area), so a consumer app compiling in Angular's
// local-compilation / HMR mode fails to build (NG3004: "Unable to import
// component … not exported from @memberjunction/ng-conversations") unless every
// module-exported component is importable from the package entry point.
export * from './lib/components/collection/artifact-create-modal.component';
export * from './lib/components/collection/collection-form-modal.component';
export * from './lib/components/conversation/conversation-agent-picker.component';
export * from './lib/components/conversation/conversation-mode-picker.component';
export * from './lib/components/conversation/pinned-messages-panel.component';
export * from './lib/components/conversation/forks-popover.component';
export * from './lib/components/dialogs/input-dialog.component';
export * from './lib/components/dialogs/rating-dialog.component';
export * from './lib/components/export/export-modal.component';
export * from './lib/components/library/library-full-view.component';
export * from './lib/components/library/library.models';
export * from './lib/components/library/library-workspace.component';
export * from './lib/components/library/library-prefetch.service';
export * from './lib/components/library/library-remote-drive-pane.component';
export * from './lib/components/library/library-create-dialog.component';
export * from './lib/components/members/members-modal.component';
export * from './lib/components/message/actionable-commands.component';
export * from './lib/components/message/workflow-plan-card.component';
export * from './lib/components/search/search-panel.component';
export * from './lib/components/shared/user-picker.component';
export * from './lib/components/tasks/tasks-dropdown.component';
export * from './lib/directives/search-shortcut.directive';
// SearchResult / SearchResultType are the payload of SearchPanelComponent's
// ResultSelected output, so consumers cannot type a handler without them.
export type { SearchResult, SearchResultType } from './lib/services/search.service';

// PR 2c — Widget extension surface (slots, events, design tokens)
export * from './lib/services/conversations-runtime-bootstrap.service';
export * from './lib/directives/chat-slot.directive';
export * from './lib/components/slots/slot-interfaces';
export * from './lib/components/slots/mj-chat-empty-state-default.component';
export * from './lib/components/slots/mj-chat-agent-presence-default.component';
export * from './lib/components/slots/mj-chat-header-default.component';
export * from './lib/components/slots/mj-chat-message-extra-default.component';
export * from './lib/components/slots/mj-chat-demonstration-surface-default.component';
export * from './lib/components/slots/mj-chat-message-bubble-default.component';
export * from './lib/events/chat-events';

// Realtime / voice (PR #2787 — co-agent realtime sessions)
export * from './lib/components/realtime/realtime-agent-picker.component';
// Real-time "call mode" overlay + its componentized parts
export * from './lib/components/realtime/realtime-session-overlay.component';
export * from './lib/components/realtime/realtime-session-state';
export * from './lib/components/realtime/realtime-agent-banner.component';
export * from './lib/components/realtime/realtime-agent-orb.component';
export * from './lib/components/realtime/realtime-session-thread.component';
export * from './lib/components/realtime/realtime-delegation-card.component';
export * from './lib/components/realtime/realtime-activity-rail.component';
export * from './lib/components/realtime/realtime-surface-tabs.component';
export * from './lib/components/realtime/realtime-surface-tabs.model';
export * from './lib/components/realtime/realtime-surface-stage.model';
export * from './lib/components/realtime/realtime-surface-placement-prefs';
export * from './lib/components/realtime/realtime-surface-panel-prefs';
export * from './lib/components/realtime/realtime-disclosure';
export * from './lib/components/realtime/realtime-audio-visuals';
export * from './lib/components/realtime/realtime-composer.component';
export * from './lib/components/realtime/realtime-channel-strip.component';
// Conversation-timeline collapse of past realtime sessions (one card per session) + its pure grouping pass
export * from './lib/components/realtime/realtime-session-timeline-card.component';
export * from './lib/utils/realtime-session-timeline';
// Pluggable interactive-channel contract (registry-resolved client plugins) + pane host
export * from './lib/components/realtime/channels/client-context-channel';
export * from './lib/components/realtime/channels/tour-channel';
export * from './lib/components/realtime/channels/realtime-channel-pane.component';
export * from './lib/components/realtime/channels/channel-onboarding-panel.component';
// Live whiteboard channel plugin + artifact viewer (thin consumers of the generic board).
// NOTE: the whiteboard itself (engine, tools, components, export builders) lives in
// @memberjunction/ng-whiteboard — import board types/components from there directly.
export * from './lib/components/realtime/whiteboard/whiteboard-channel';
export * from './lib/components/realtime/whiteboard/whiteboard-channel-config';
export * from './lib/components/realtime/whiteboard/whiteboard-artifact-viewer.component';
// Remote Browser channel plugin (client-direct, server-hosted browser) + its live surface + tools.
export * from './lib/components/realtime/remote-browser/remote-browser-channel';
export * from './lib/components/realtime/remote-browser/remote-browser-surface.component';
export * from './lib/components/realtime/remote-browser/remote-browser-tools';
export * from './lib/components/realtime/remote-browser/remote-browser-audio-player';
// Media channel plugin (Tabs-layout media display surface) + its state engine, tools, and surface.
export * from './lib/components/realtime/media/media-channel';
export * from './lib/components/realtime/media/media-channel-state';
export * from './lib/components/realtime/media/media-channel-tools';
export * from './lib/components/realtime/media/realtime-media-surface.component';
// Identity Verification channel (generic, opt-in): prove an email address mid-call. State machine + surface.
export * from './lib/components/realtime/identity-verification/identity-verification-channel';
export * from './lib/components/realtime/identity-verification/identity-verification-model';
export * from './lib/components/realtime/identity-verification/identity-verification-surface.component';
// Camera and Screen Share channels (opt-in, on demand): the agent asks, the user turns the capture on. State + surface.
export * from './lib/components/realtime/capture/realtime-capture-channel';
export * from './lib/components/realtime/capture/realtime-capture-model';
export * from './lib/components/realtime/capture/realtime-capture-surface.component';
// The Avatar channel (in every call, inert without video): the agent's video on its surface.
export * from './lib/components/realtime/avatar/realtime-avatar-channel';
export * from './lib/components/realtime/avatar/realtime-avatar-surface.component';

// Interactive Component channel: hosts any component artifact (mj-react-component) next to the call, with a
// contract derived from the component's own spec. The pure parts (spec -> contract, config, data-state bounding,
// instance engine, artifact source port) are framework-free; the channel and surface are the Angular layer.
export * from './lib/components/realtime/interactive-component/interactive-component-types';
export * from './lib/components/realtime/interactive-component/interactive-component-config';
export * from './lib/components/realtime/interactive-component/component-contract';
export * from './lib/components/realtime/interactive-component/component-data-state';
export * from './lib/components/realtime/interactive-component/component-instance-engine';
export * from './lib/components/realtime/interactive-component/component-spec-content';
export * from './lib/components/realtime/interactive-component/run-view-component-artifact-source';
export * from './lib/components/realtime/interactive-component/interactive-component-channel';
export * from './lib/components/realtime/interactive-component/realtime-interactive-component-surface.component';
export * from './lib/components/realtime/artifact-workspace/artifact-workspace-types';
export * from './lib/components/realtime/artifact-workspace/artifact-workspace-engine';
export * from './lib/components/realtime/artifact-workspace/artifact-workspace-channel';
export * from './lib/components/realtime/artifact-workspace/realtime-artifact-workspace-surface.component';
// Reusable Two-Level Cards channel plugin + Level 1/Level 2 card UI components.
export * from './lib/components/realtime/cards/realtime-cards-channel';
export * from './lib/components/realtime/cards/realtime-cards-surface.component';
export * from './lib/components/realtime/cards/realtime-card-item.component';
// Time-aligned Evidence Playback component (recorded session audio synced to the transcript).
export * from './lib/components/realtime/evidence-playback/realtime-evidence-playback.component';
export * from './lib/services/composer-draft-store';

// Browser Notetaker Studio (L2 reusable capture, live scratchpad, transcript, enhanced notes, MJ Doc publish).
export * from './lib/notetaker/notetaker-types';
export * from './lib/notetaker/notetaker-layout-prefs';
export * from './lib/notetaker/notetaker-live-agent-prefs';
export * from './lib/notetaker/browser-notetaker-audio-tap';
export * from './lib/notetaker/graphql-notetaker-transport';
export * from './lib/notetaker/browser-notetaker-media-host';
export * from './lib/notetaker/notetaker-live-agent-picker.component';
export * from './lib/notetaker/notetaker-live-agent-rail.component';
export * from './lib/notetaker/notetaker-call-agent-tab.component';
export * from './lib/notetaker/notetaker-studio.component';
export * from './lib/components/message/actionable-command-host.component';
