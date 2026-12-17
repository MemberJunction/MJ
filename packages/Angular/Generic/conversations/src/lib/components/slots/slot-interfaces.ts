/**
 * @fileoverview Interface contracts for the chat-area's slot system.
 *
 * Each slot has a typed interface so the widget can speak with confidence to
 * whatever component (default or consumer-supplied) is rendered into it. Each
 * interface is paired with an exported standalone default component (in
 * `*-default.component.ts` siblings) that consumers can:
 *
 * 1. **Project an ad-hoc template into**, via the `mjChatSlot` directive.
 * 2. **Wrap with a containment pattern** — render the default inside their own
 *    component to add framing without losing the default behavior.
 * 3. **Subclass** — extend the default standalone component, override only what
 *    they need, declare the subclass as the slot's component.
 *
 * @module @memberjunction/ng-conversations
 */

import type { EventEmitter } from '@angular/core';
import type { MJConversationDetailEntity, MJConversationEntity } from '@memberjunction/core-entities';
import type { MessageCitation } from '@memberjunction/ai-core-plus';

/** State surfaced to the agent-presence slot for visualization. */
export type MJChatAgentPresenceState = 'idle' | 'listening' | 'thinking' | 'speaking';

/** Contract for the `emptyState` slot — what renders before any messages exist. */
export interface IMJChatEmptyStateComponent {
    /** Top-line welcome text. */
    Greeting: string;
    /** Optional secondary line beneath the greeting. */
    Subtext?: string;
    /** Optional suggested prompts to render as clickable chips. */
    SuggestedPrompts?: string[];
    /** Emitted when the user selects one of the suggested prompts. */
    PromptSelected: EventEmitter<string>;
}

/**
 * Contract for the `agentPresence` slot — character / avatar / voice-state
 * visualization, rendered alongside the chat composer.
 */
export interface IMJChatAgentPresenceComponent {
    State: MJChatAgentPresenceState;
    /** Display name of the agent, e.g., "Sage" or "Sid". */
    AgentName?: string;
    /** Optional avatar image URL. */
    AvatarUrl?: string;
    /** Visual intensity — subtle for production chat, prominent for tutor surfaces. */
    Mode?: 'subtle' | 'prominent';
}

/** Contract for the `header` slot — top bar above the message list. */
export interface IMJChatHeaderComponent {
    ConversationTitle?: string | null;
    SharedBy?: string | null;
    /** Number of artifacts on the conversation (for an inline badge). */
    ArtifactCount?: number;
    /** Pass-through whether the artifact-count chip should render at all. */
    ShowArtifactIndicator?: boolean;
}

/**
 * Template CONTEXT for the `headerActions` slot — extra host buttons rendered
 * INSIDE the default header's action strip, as the last children after the
 * stock buttons (pin / artifacts / members / pickers / export / share).
 *
 * Unlike the other slot contracts this is a template-context shape, not a
 * component contract: the slot is purely additive chrome, so consumers project
 * an ad-hoc `<ng-template mjChatSlot="headerActions" let-conversation>` rather
 * than implementing a component. For visual parity, projected buttons should
 * use `mjButton variant="flat" size="sm"` like the stock actions.
 *
 * NOT rendered when a full `header` slot is projected — that slot replaces the
 * entire header, actions included.
 */
// case-violation-ok-legacy-back-compat: Legacy exported type contract (>14d) — renaming breaks consumers
export interface IMJChatHeaderActionsContext {
    /** The active conversation (null before one exists). */
    $implicit: MJConversationEntity | null;
    /** The active conversation's ID (null before one exists). */
    conversationId: string | null;
    /** True while an agent turn is in flight — disable actions that mutate the conversation. */
    isProcessing: boolean;
}

/**
 * Template CONTEXT for the `composerExtra` slot — host UI rendered directly ABOVE the
 * composer, wherever the chat area shows one: the conversation's composer, the
 * new-conversation composer, and the built-in empty state's composer.
 *
 * Like `headerActions` this is a template-context shape, not a component contract: project
 * an ad-hoc `<ng-template mjChatSlot="composerExtra" let-conversation let-busy="IsProcessing">`.
 * Nothing renders in that spot when no template is projected, so the default layout is
 * unchanged. Its keys are PascalCase, per MJ's naming rules for new public members; the older
 * `headerActions` context keeps its camelCase keys.
 */
export interface IMJChatComposerExtraContext {
    /** The active conversation (null before one exists). */
    $implicit: MJConversationEntity | null;
    /** The active conversation's ID (null before one exists). */
    ConversationId: string | null;
    /** True while an agent turn is in flight. */
    IsProcessing: boolean;
}

/**
 * Contract for the `messageExtra` slot — per-message inline decoration rendered
 * within the message bubble, after the content.
 */
export interface IMJChatMessageExtraComponent {
    Message: MJConversationDetailEntity;
}

/**
 * Contract for the `demonstrationSurface` slot — full-width adjacent surface
 * for content the agent is "walking through" (e.g., annotated lesson material,
 * step-by-step screenshots). Off unless a slot is supplied.
 */
export interface IMJChatDemonstrationSurfaceComponent {
    /** Optional content payload — shape is consumer-defined. */
    Content?: unknown;
    /** Whether the surface should be visible. */
    Visible?: boolean;
}

/**
 * Contract for the `messageRenderer` slot — per-item template applied to every
 * message in the list. Unlike the other slots (which replace a fixed positional
 * zone), `messageRenderer` is invoked once per message via `*ngTemplateOutlet`
 * with the message as the implicit context (`let-message`).
 *
 * Lets consumers swap the entire feed-vs-bubble-vs-anything-else rendering
 * decision without forking. Two default components ship:
 *
 *   • `MJChatMessageFeedDefaultComponent` — the existing avatar+name+timestamp
 *     feed layout (current behavior; default when no slot is supplied).
 *   • `MJChatMessageBubbleDefaultComponent` — bubble layout where identity
 *     comes from side + shape (user on right, agent on left), using the
 *     `--mj-chat-bubble-*` tokens for color.
 *
 * Implementing components keep the contract minimal — just receive the message
 * entity and render however they want. Subclasses extend a default to inherit
 * its shell and override specific behavior.
 */
export interface IMJChatMessageRendererComponent {
    /** The conversation detail row to render. */
    Message: MJConversationDetailEntity | null;
}

/**
 * Optional transform callback that lets downstream applications filter, reorder,
 * relabel, or append custom external/structured citations per message without
 * forking the conversations widget.
 */
export type MJChatCitationTransform = (
    citations: readonly MessageCitation[],
    message: MJConversationDetailEntity
) => readonly MessageCitation[];

/**
 * Template CONTEXT for the `citedSources` slot — replaces the entire
 * `<mj-cited-sources-bar>` footer beneath AI messages that have citations.
 *
 * Project via:
 * `<ng-template mjChatSlot="citedSources" let-citations let-message="message" let-openCitation="openCitation">`
 */
// case-violation-ok-legacy-back-compat: Legacy exported type contract (>14d) — renaming breaks consumers
export interface IMJChatCitedSourcesContext {
    /** Resolved (post-transform) citations for this message. */
    $implicit: readonly MessageCitation[];
    /** Named alias for `$implicit`. */
    citations: readonly MessageCitation[];
    /** The conversation detail row these citations belong to. */
    message: MJConversationDetailEntity;
    /** Triggers the widget's built-in open handler for a citation (record, artifact, or URL). */
    openCitation: (citation: MessageCitation) => void;
}

/**
 * Template CONTEXT for the `citedSourcePill` slot — customizes each individual
 * source pill inside `<mj-cited-sources-bar>` while keeping the bar's header,
 * wrapping layout, and `"+K more"` / `"Show less"` overflow toggle intact.
 *
 * Project via:
 * `<ng-template mjChatSlot="citedSourcePill" let-citation let-icon="icon" let-title="title" let-open="open">`
 */
// case-violation-ok-legacy-back-compat: Legacy exported type contract (>14d) — renaming breaks consumers
export interface IMJChatCitedSourcePillContext {
    /** The citation rendered by this pill. */
    $implicit: MessageCitation;
    /** Named alias for `$implicit`. */
    citation: MessageCitation;
    /** Resolved Font Awesome icon class (from `EntityInfo.Icon` or citation kind fallback). */
    icon: string;
    /** Resolved human-friendly entity display name (`EntityInfo.DisplayNameOrName`), or empty string for non-record citations. */
    entityDisplayName: string;
    /** Accessible title / tooltip label for the citation. */
    title: string;
    /** Triggers the bar's click handler (stops event propagation and emits `CitationClicked`). */
    open: (event?: Event) => void;
}
