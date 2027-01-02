/**
 * @memberjunction/inbox-core — Pure L0 Unified Inbox headless engines, models, and cancelable events.
 * Zero Angular, React, DOM, or MemberJunction runtime dependencies.
 */

export * from './types/inbox-models.js';
export * from './events/inbox-events.js';
export * from './engines/stream-state.engine.js';
export * from './engines/left-rail.engine.js';
export * from './engines/multi-select.engine.js';
export * from './engines/compose-reply.engine.js';
export * from './engines/governance-settings.engine.js';
export * from './engines/redaction-preflight.engine.js';
export * from './engines/rules.engine.js';
export * from './engines/search.engine.js';
export * from './engines/record-preview-adapter.engine.js';
export * from './engines/keyboard-shortcuts.engine.js';
export * from './engines/connected-records.engine.js';
export * from './engines/attachment-preview.engine.js';
export * from './engines/media-attachment-cache.engine.js';
export * from './engines/outbound-attachments.engine.js';
export * from './engines/markdown-preview.engine.js';
export * from './engines/spreadsheet-preview.engine.js';
export * from './engines/channel-capabilities.engine.js';
export * from './engines/channel-context.engine.js';
export * from './engines/channel-subscription.engine.js';
export * from './engines/client-open.engine.js';
export * from './engines/fingerprint.engine.js';
export * from './engines/message-format.engine.js';
export * from './engines/email-dark-mode.engine.js';
export * from './engines/email-quote.engine.js';
export * from './engines/email-html.engine.js';
export * from './engines/emoji-catalog.engine.js';
export * from './engines/reactions.engine.js';
export * from './engines/person-hovercard.engine.js';
export * from './engines/meeting-invite.engine.js';
export * from './engines/chat-stream.engine.js';
export * from './engines/user-view-smart-filter.engine.js';
export * from './engines/semantic-mention-feedback.engine.js';
export * from './engines/semantic-mention-decoration.engine.js';
export * from './engines/semantic-mention-ranges.engine.js';
// Backwards-compatible calendar re-exports (canonical source is @memberjunction/calendar-core).
export * from '@memberjunction/calendar-core';
export * from './engines/agent-inbox-provenance.engine.js';
