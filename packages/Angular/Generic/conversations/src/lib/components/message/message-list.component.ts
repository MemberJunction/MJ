import {
  Component,
  Input,
  Output,
  HostBinding,
  EventEmitter,
  ViewChild,
  ViewContainerRef,
  OnInit,
  OnDestroy,
  OnChanges,
  SimpleChanges,
  ChangeDetectorRef,
  ElementRef,
  AfterViewInit,
  AfterViewChecked,
  ComponentRef,
  EmbeddedViewRef,
  ViewRef,
  TemplateRef
} from '@angular/core';
import { MJConversationDetailEntity, MJConversationEntity, RatingJSON } from '@memberjunction/core-entities';
import { Observable, Subscription, merge } from 'rxjs';
import { debounceTime, filter, map, skip } from 'rxjs/operators';
import { BaseEntity, BaseEntityEvent, UserInfo, CompositeKey } from '@memberjunction/core';
import { MJEvent, MJEventType, MJGlobal, NormalizeUUID, UUIDMap, UUIDsEqual, UUIDSet } from '@memberjunction/global';
import { AIEngineBase } from '@memberjunction/ai-engine-base';
import { BaseAngularComponent } from '@memberjunction/ng-base-types';
import { MessageItemComponent, MessageAttachment, MessageArtifactRef, MessagePendingArtifactRef } from './message-item.component';
import type { OpenAppNavigationEvent } from '../../models/app-navigation-event';
import type { AgentPreviewActionEvent } from '../agent/agent-preview-popover.model';
import type { MJChatCitationTransform } from '../slots/slot-interfaces';
import {
  BeforeResponseFormSubmittedEventArgs,
  AfterResponseFormSubmittedEventArgs,
  BeforeStopClickedEventArgs,
} from '../../events/chat-events';
import { RealtimeSessionTimelineCardComponent } from '../realtime/realtime-session-timeline-card.component';
import { LazyArtifactInfo } from '../../models/lazy-artifact-info';
import {
  DeduplicateRepeatedArtifactVersionsAcrossMessages,
  SelectDistinctLatestArtifacts,
} from '../../utils/distinct-artifacts';
import {
  BuildConversationTimeline,
  ConversationTimelineItem,
  RealtimeSessionTimelineGroup,
  RealtimeSessionTimelineMeta
} from '../../utils/realtime-session-timeline';
import { MJAIAgentRunEntityExtended } from '@memberjunction/ai-core-plus';
import { DEFAULT_TRANSCRIPT_PAGE_SIZE } from '../../utils/conversation-detail-window';
import {
    ResolveDateJumpTarget,
    type DateJumpPeriod,
    type DateJumpOutcome
} from '../../utils/date-jump';
import { EMPTY_FORK_CHIPS, type ForkChipOpenRequest, type ForkViewLayout, type LatestTurn, type MessageForkChip } from '../../utils/conversation-forks';
import type { MessageHandoffInfo } from './agent-handoff-card.component';
import {
  LookupHandoffByDetailId,
  ResolveHandedOffFromForMessage,
} from '../../utils/agent-handoff-map';

/** Context handed to the `messageRenderer` slot template per message. */
interface MessageRendererContext {
  $implicit: MJConversationDetailEntity;
  message: MJConversationDetailEntity;
}

/**
 * One per rendered message in the list. Three paths can produce an entry:
 *   - `component`        — the default `MessageItemComponent` (single message).
 *   - `embedded`         — an `EmbeddedViewRef` from the consumer's
 *                          `messageRenderer` slot template (full per-message
 *                          replacement, PR 2c slot system).
 *   - `realtime-session` — a `RealtimeSessionTimelineCardComponent` collapsing
 *                          an entire past realtime session into one timeline
 *                          card (PR #2787 co-agent timeline). The grouping pass
 *                          (`BuildConversationTimeline`) emits these alongside
 *                          normal messages — see the timeline utility for the
 *                          rules.
 *
 * Discriminated by the `kind` tag for ergonomic narrowing.
 */
type RenderedMessageEntry =
  | { kind: 'component'; ref: ComponentRef<MessageItemComponent>; subs?: Subscription[] }
  | { kind: 'embedded'; ref: EmbeddedViewRef<MessageRendererContext>; subs?: Subscription[] }
  | { kind: 'realtime-session'; ref: ComponentRef<RealtimeSessionTimelineCardComponent>; subs?: Subscription[] }
  /**
   * A timeline item that has been UNMOUNTED to keep the DOM bounded — replaced by a
   * fixed-height div so the scroll range is unchanged. Stored under the item's own
   * timeline key so it can be swapped back for the real view on scroll-back.
   */
  | { kind: 'spacer'; ref: EmbeddedViewRef<SpacerContext>; subs?: Subscription[] };

/** Context for the spacer template — the height the unmounted item occupied. */
interface SpacerContext {
  height: number;
}

/**
 * Container component for displaying a list of messages
 * Uses dynamic component creation (like skip-chat) to avoid Angular binding overhead
 * This dramatically improves performance when messages are added/removed
 */
/** Dropdown label per period. Kept beside the guard so a new period cannot render blank. */
const DATE_JUMP_LABELS: Record<DateJumpPeriod, string> = {
    'today': 'Today',
    'yesterday': 'Yesterday',
    'last-week': 'Last week',
    'last-month': 'Last month'
};

/** Narrows the template's string to the period union — the template cannot type its own literals. */
function isDateJumpPeriod(value: string): value is DateJumpPeriod {
    return Object.prototype.hasOwnProperty.call(DATE_JUMP_LABELS, value);
}

@Component({
  standalone: false,
  selector: 'mj-conversation-message-list',
  templateUrl: './message-list.component.html',
  styleUrls: ['./message-list.component.css']
})
export class MessageListComponent extends BaseAngularComponent implements OnInit, OnDestroy, OnChanges, AfterViewInit, AfterViewChecked {
  @Input() public messages: MJConversationDetailEntity[] = [];
  @Input() public Conversation!: MJConversationEntity | null;

  /** @deprecated Use {@link Conversation}. */
  @Input() public set conversation(value: MJConversationEntity | null) {
    this.Conversation = value;
  }
  /** @deprecated Use {@link Conversation}. */
  public get conversation(): MJConversationEntity | null {
    return this.Conversation;
  }

  /** Fork chips per normalized detail id, from the chat area's fork summaries. A new map is pushed into the items on screen. */
  @Input()
  public set ForkChipMap(value: ReadonlyMap<string, readonly MessageForkChip[]>) {
    this._forkChipMap = value ?? new Map();
    this.applyForkChips();
  }
  public get ForkChipMap(): ReadonlyMap<string, readonly MessageForkChip[]> {
    return this._forkChipMap ?? new Map();
  }
  private _forkChipMap: ReadonlyMap<string, readonly MessageForkChip[]> = new Map();

  /** How a fork view draws its rows; null in Main. A new layout is pushed into the items on screen. */
  @Input()
  public set ForkLayout(value: ForkViewLayout | null) {
    this._forkLayout = value ?? null;
    this.applyForkLayout();
  }
  public get ForkLayout(): ForkViewLayout | null {
    return this._forkLayout ?? null;
  }
  private _forkLayout: ForkViewLayout | null = null;

  /** True when the person may start forks; a new value is pushed into the items on screen. False hides the fork actions. */
  @Input()
  public set CanFork(value: boolean) {
    this._canFork = value !== false;
    this.applyCanFork();
  }
  public get CanFork(): boolean {
    return this._canFork !== false;
  }
  private _canFork = true;

  /** The latest turn that in-place Edit and Regenerate may change; null when there is none. A new value is pushed into the items on screen. */
  @Input()
  public set InPlaceTurn(value: LatestTurn | null) {
    this._inPlaceTurn = value ?? null;
    this.applyInPlaceRoles();
  }
  public get InPlaceTurn(): LatestTurn | null {
    return this._inPlaceTurn ?? null;
  }
  private _inPlaceTurn: LatestTurn | null = null;

  @Input() public CurrentUser!: UserInfo;

  /** @deprecated Use {@link CurrentUser}. */
  @Input() public set currentUser(value: UserInfo) {
    this.CurrentUser = value;
  }
  /** @deprecated Use {@link CurrentUser}. */
  public get currentUser(): UserInfo {
    return this.CurrentUser;
  }
  @Input() public IsProcessing: boolean = false;

  /** @deprecated Use {@link IsProcessing}. */
  @Input() public set isProcessing(value: boolean) {
    this.IsProcessing = value;
  }
  /** @deprecated Use {@link IsProcessing}. */
  public get isProcessing(): boolean {
    return this.IsProcessing;
  }
  /** Whether the built-in "No messages yet" filler renders for empty conversations. Hosts with their own empty-state chrome set false. */
  @Input() public ShowEmptyFill: boolean = true;

  /** @deprecated Use {@link ShowEmptyFill}. */
  @Input() public set showEmptyFill(value: boolean) {
    this.ShowEmptyFill = value;
  }
  /** @deprecated Use {@link ShowEmptyFill}. */
  public get showEmptyFill(): boolean {
    return this.ShowEmptyFill;
  }
  /** Whether the sticky date header + jump-to-date dropdown render. */
  @Input() public ShowDateNavigation: boolean = true;

  /** @deprecated Use {@link ShowDateNavigation}. */
  @Input() public set showDateNavigation(value: boolean) {
    this.ShowDateNavigation = value;
  }
  /** @deprecated Use {@link ShowDateNavigation}. */
  public get showDateNavigation(): boolean {
    return this.ShowDateNavigation;
  }
  // Per-message feature gates — forwarded onto each MessageItemComponent instance
  // (see applyMessageItemFeatureFlags). All default true.
  @Input() public ShowAgentRunDetails: boolean = true;

  /** @deprecated Use {@link ShowAgentRunDetails}. */
  @Input() public set showAgentRunDetails(value: boolean) {
    this.ShowAgentRunDetails = value;
  }
  /** @deprecated Use {@link ShowAgentRunDetails}. */
  public get showAgentRunDetails(): boolean {
    return this.ShowAgentRunDetails;
  }
  @Input() public ShowReactions: boolean = true;

  /** @deprecated Use {@link ShowReactions}. */
  @Input() public set showReactions(value: boolean) {
    this.ShowReactions = value;
  }
  /** @deprecated Use {@link ShowReactions}. */
  public get showReactions(): boolean {
    return this.ShowReactions;
  }
  @Input() public ShowMessageRating: boolean = true;

  /** Show the Cited Sources footer bar beneath AI messages containing citations. */
  @Input()
  public set ShowCitedSources(value: boolean) {
    if (value === this._showCitedSources) {
      return;
    }
    this._showCitedSources = value;
    this.restampAssistantIdentity();
  }
  public get ShowCitedSources(): boolean {
    return this._showCitedSources;
  }
  private _showCitedSources = true;

  /** Transform `[[Entity|ID|Label]]` tokens into inline clickable chips inside message text. */
  @Input()
  public set EnableInlineCitations(value: boolean) {
    if (value === this._enableInlineCitations) {
      return;
    }
    this._enableInlineCitations = value;
    this.restampAssistantIdentity();
  }
  public get EnableInlineCitations(): boolean {
    return this._enableInlineCitations;
  }
  private _enableInlineCitations = true;

  /** Optional per-message hook to filter, reorder, relabel, or append custom citations. */
  @Input()
  public set CitationTransform(value: MJChatCitationTransform | undefined) {
    if (value === this._citationTransform) {
      return;
    }
    this._citationTransform = value;
    this.restampAssistantIdentity();
  }
  public get CitationTransform(): MJChatCitationTransform | undefined {
    return this._citationTransform;
  }
  private _citationTransform?: MJChatCitationTransform;

  /** Optional slot template replacing `<mj-cited-sources-bar>` (forwarded from `mjChatSlot="citedSources"`). */
  @Input()
  public set CitedSourcesTemplate(value: TemplateRef<unknown> | null) {
    if (value === this._citedSourcesTemplate) {
      return;
    }
    this._citedSourcesTemplate = value;
    this.restampAssistantIdentity();
  }
  public get CitedSourcesTemplate(): TemplateRef<unknown> | null {
    return this._citedSourcesTemplate;
  }
  private _citedSourcesTemplate: TemplateRef<unknown> | null = null;

  /** Optional slot template customizing individual source pills (forwarded from `mjChatSlot="citedSourcePill"`). */
  @Input()
  public set CitedSourcePillTemplate(value: TemplateRef<unknown> | null) {
    if (value === this._citedSourcePillTemplate) {
      return;
    }
    this._citedSourcePillTemplate = value;
    this.restampAssistantIdentity();
  }
  public get CitedSourcePillTemplate(): TemplateRef<unknown> | null {
    return this._citedSourcePillTemplate;
  }
  private _citedSourcePillTemplate: TemplateRef<unknown> | null = null;

  /** @deprecated Use {@link ShowMessageRating}. */
  @Input() public set showMessageRating(value: boolean) {
    this.ShowMessageRating = value;
  }
  /** @deprecated Use {@link ShowMessageRating}. */
  public get showMessageRating(): boolean {
    return this.ShowMessageRating;
  }
  @Input() public AllowPinning: boolean = true;

  /** @deprecated Use {@link AllowPinning}. */
  @Input() public set allowPinning(value: boolean) {
    this.AllowPinning = value;
  }
  /** @deprecated Use {@link AllowPinning}. */
  public get allowPinning(): boolean {
    return this.AllowPinning;
  }
  @Input() public AllowMessageEdit: boolean = true;

  /** @deprecated Use {@link AllowMessageEdit}. */
  @Input() public set allowMessageEdit(value: boolean) {
    this.AllowMessageEdit = value;
  }
  /** @deprecated Use {@link AllowMessageEdit}. */
  public get allowMessageEdit(): boolean {
    return this.AllowMessageEdit;
  }
  @Input() public AllowMessageDelete: boolean = true;

  /** @deprecated Use {@link AllowMessageDelete}. */
  @Input() public set allowMessageDelete(value: boolean) {
    this.AllowMessageDelete = value;
  }
  /** @deprecated Use {@link AllowMessageDelete}. */
  public get allowMessageDelete(): boolean {
    return this.AllowMessageDelete;
  }
  /**
   * Hides response forms and actionable commands on each message.
   * Restamped onto already-rendered items — they are created dynamically.
   */
  @Input()
  public set ReadOnly(value: boolean) {
    if (value === this._readOnly) {
      return;
    }
    this._readOnly = value;
    this.restampAssistantIdentity();
  }
  public get ReadOnly(): boolean {
    return this._readOnly;
  }
  private _readOnly = false;

  /** Whether message items offer Stop on an in-progress agent reply. Default true. */
  @Input() public AllowStopRun = true;

  /**
   * How many agent replies are in flight in the open view; items offer their own Stop only above
   * one. Changes mid-session as runs start and finish, so it is restamped onto rendered items.
   */
  @Input()
  public set InFlightCount(value: number) {
    if (value === this._inFlightCount) {
      return;
    }
    this._inFlightCount = value;
    this.restampAssistantIdentity();
  }
  public get InFlightCount(): number {
    return this._inFlightCount;
  }
  private _inFlightCount = 0;

  /**
   * The in-flight replies the viewer may stop (the host decides: its own runs, or every run when
   * it owns the conversation). An in-flight reply outside this set shows no Stop. Changes as runs
   * start and finish, so it is restamped onto rendered items.
   */
  @Input()
  public set StoppableDetailIds(value: string[] | null | undefined) {
    const next = value ? new UUIDSet(value) : null;
    const prev = this._stoppableDetailIds;
    const same = prev === next || (!!prev && !!next && prev.Size === next.Size && value!.every((id) => prev.Has(id)));
    if (same) {
      return;
    }
    this._stoppableDetailIds = next;
    this.restampAssistantIdentity();
  }
  public get StoppableDetailIds(): string[] {
    return this._stoppableDetailIds ? [...this._stoppableDetailIds] : [];
  }
  /** Null until the host binds the input: then every in-flight reply is stoppable, as before. */
  private _stoppableDetailIds: UUIDSet | null = null;

  /** Whether the host lets the viewer stop this reply's run. */
  private stopAllowedFor(detailId: string): boolean {
    return this._stoppableDetailIds?.Has(detailId) ?? true;
  }

  /**
   * Whether inline markdown links in messages open in a new browser tab (`target="_blank"`).
   * In-page fragment links (`#heading`) and `mailto:` / `tel:` / `sms:` links stay in the
   * current tab. Default `true`.
   */
  @Input()
  public set OpenLinksInNewTab(value: boolean) {
    if (value === this._openLinksInNewTab) {
      return;
    }
    this._openLinksInNewTab = value;
    this.restampAssistantIdentity();
  }
  public get OpenLinksInNewTab(): boolean {
    return this._openLinksInNewTab;
  }
  private _openLinksInNewTab = true;

  // ── Windowed-transcript paging state ────────────────────────────────────────
  // The list renders only the LOADED window, not the whole conversation. These two
  // describe what lies above it. Unused until the Phase 5 sentinel lands; wired now so
  // the host binding is in place and the component's contract is stable.

  /**
   * True when older pages remain above the loaded window.
   *
   * Setter rather than a plain input: flipping this creates or destroys the sentinel via
   * `@if`, and the observer has to be re-pointed at the new element. Relying on an ambient
   * `ngAfterViewChecked` tick to notice is fragile — once the list settles there may not be
   * another one.
   */
  @Input()
  public set HasMoreAbove(value: boolean) {
    if (value === this._hasMoreAbove) {
      return;
    }
    this._hasMoreAbove = value;
    // Gates the date navigator too — see updateDateFilterVisibility. Without this the button
    // would only re-evaluate on a `messages` change, so exhausting history would leave it up.
    this.updateDateFilterVisibility();
    // Deferred: the `@if` has not rendered the sentinel yet at set time.
    Promise.resolve().then(() => this.syncOlderObserver());
  }
  public get HasMoreAbove(): boolean {
    return this._hasMoreAbove;
  }
  private _hasMoreAbove = false;

  /** True while an older page is in flight. */
  @Input() public IsLoadingOlder: boolean = false;

  /**
   * The host's scrolling element, used as the sentinel observer's root.
   *
   * This component's own container does NOT scroll — hosts wrap it in their own scroller
   * (in the chat area, `.chat-messages-container`, which carries the `min-height: 0` a flex
   * child needs). Passing it in is deterministic; discovering it by walking the DOM depends
   * on layout having settled, which is not knowable from in here.
   *
   * Optional: when omitted the component falls back to walking its ancestors.
   */
  @Input()
  public set ScrollRoot(value: HTMLElement | null | undefined) {
    const next = value ?? null;
    if (next === this._scrollRoot) {
      return;
    }
    this._scrollRoot = next;
    this._scrollParent = next;
    // The root changed, so any live observer is pointed at the wrong element.
    Promise.resolve().then(() => this.syncOlderObserver());
  }
  public get ScrollRoot(): HTMLElement | null {
    return this._scrollRoot;
  }
  private _scrollRoot: HTMLElement | null = null;

  /**
   * Marks the host as "someone else owns the scrolling", which drops `overflow-y` on this
   * component's own container.
   *
   * `position: sticky` pins to the nearest ancestor with `overflow-y: auto|scroll`. When a
   * host supplies a scroller, this component's container still declared `overflow-y: auto`
   * but never actually scrolled (its content grows to fit), so the sticky date header bound
   * to a container whose `scrollTop` is permanently 0 — it rendered, then rode out of view
   * with the messages and could not be clicked.
   *
   * Driven off `_scrollRoot` rather than `resolveScrollParent()` on purpose: the DOM walk is
   * lazy and layout-dependent, and dropping `overflow-y` for a consumer that turned out to
   * have NO scrolling ancestor would leave the transcript unable to scroll or page at all.
   * The explicit input is the only signal that is safe here — a host that passes it has, by
   * definition, a scroller of its own.
   */
  @HostBinding('class.mj-list-host-scrolled')
  public get HostSuppliesScroller(): boolean {
    return this._scrollRoot !== null;
  }

  // ── Assistant identity overrides — static host config forwarded to every message
  //    item (null = engine identity). Setters (not ngOnChanges) so an imperative
  //    host — `@ViewChild(MessageListComponent).assistantDisplayName = …` — restamps
  //    too, and so identity changes don't pay a check on every other input's cycle.
  //    Identity can land AFTER first render (branding resolves async) or change
  //    mid-session (per-conversation persona), and message items are created
  //    dynamically with the overrides stamped as static config — so a change has to
  //    restamp the ALREADY-rendered items or existing bubbles keep the old identity
  //    until the next messages-array mutation. ──
  /** Display name shown on AI messages. Null = the engine-resolved agent name. */
  @Input()
  public set AssistantDisplayName(value: string | null) {
    if (value !== this._assistantDisplayName) {
      this._assistantDisplayName = value;
      this.restampAssistantIdentity();
    }
  }
  public get AssistantDisplayName(): string | null {
    return this._assistantDisplayName;
  }

  /** @deprecated Use {@link AssistantDisplayName}. */
  public get assistantDisplayName(): string | null {
    return this.AssistantDisplayName;
  }
  /** @deprecated Use {@link AssistantDisplayName}. */
  @Input() public set assistantDisplayName(value: string | null) {
    this.AssistantDisplayName = value;
  }
  private _assistantDisplayName: string | null = null;

  /** Image URL for the AI message avatar. Null = the agent's Font Awesome icon. */
  @Input()
  public set AssistantAvatarUrl(value: string | null) {
    if (value !== this._assistantAvatarUrl) {
      this._assistantAvatarUrl = value;
      this.restampAssistantIdentity();
    }
  }
  public get AssistantAvatarUrl(): string | null {
    return this._assistantAvatarUrl;
  }

  /** @deprecated Use {@link AssistantAvatarUrl}. */
  public get assistantAvatarUrl(): string | null {
    return this.AssistantAvatarUrl;
  }
  /** @deprecated Use {@link AssistantAvatarUrl}. */
  @Input() public set assistantAvatarUrl(value: string | null) {
    this.AssistantAvatarUrl = value;
  }
  private _assistantAvatarUrl: string | null = null;
  @Input() public ArtifactMap: Map<string, LazyArtifactInfo[]> = new Map();

  /** @deprecated Use {@link ArtifactMap}. */
  @Input() public set artifactMap(value: Map<string, LazyArtifactInfo[]>) {
    this.ArtifactMap = value;
  }
  /** @deprecated Use {@link ArtifactMap}. */
  public get artifactMap(): Map<string, LazyArtifactInfo[]> {
    return this.ArtifactMap;
  }
  @Input() public AgentRunMap: Map<string, MJAIAgentRunEntityExtended> = new Map();

  /** @deprecated Use {@link AgentRunMap}. */
  @Input() public set agentRunMap(value: Map<string, MJAIAgentRunEntityExtended>) {
    this.AgentRunMap = value;
  }
  /** @deprecated Use {@link AgentRunMap}. */
  public get agentRunMap(): Map<string, MJAIAgentRunEntityExtended> {
    return this.AgentRunMap;
  }

  /** Map of source ConversationDetail.ID -> MessageHandoffInfo for rendering handoff cards and target provenance. */
  @Input()
  public set HandoffMap(value: ReadonlyMap<string, MessageHandoffInfo> | null) {
    this._handoffMap = value ?? new Map<string, MessageHandoffInfo>();
    this.applyHandoffs();
  }
  public get HandoffMap(): ReadonlyMap<string, MessageHandoffInfo> {
    return this._handoffMap;
  }
  private _handoffMap: ReadonlyMap<string, MessageHandoffInfo> = new Map();

  @Input() public RatingsMap: Map<string, RatingJSON[]> = new Map();

  /** @deprecated Use {@link RatingsMap}. */
  @Input() public set ratingsMap(value: Map<string, RatingJSON[]>) {
    this.RatingsMap = value;
  }
  /** @deprecated Use {@link RatingsMap}. */
  public get ratingsMap(): Map<string, RatingJSON[]> {
    return this.RatingsMap;
  }
  @Input() public UserAvatarMap: Map<string, {imageUrl: string | null; iconClass: string | null}> = new Map();

  /** @deprecated Use {@link UserAvatarMap}. */
  @Input() public set userAvatarMap(value: Map<string, {imageUrl: string | null; iconClass: string | null}>) {
    this.UserAvatarMap = value;
  }
  /** @deprecated Use {@link UserAvatarMap}. */
  public get userAvatarMap(): Map<string, {imageUrl: string | null; iconClass: string | null}> {
    return this.UserAvatarMap;
  }
  @Input() public AttachmentsMap: Map<string, MessageAttachment[]> = new Map();

  /** @deprecated Use {@link AttachmentsMap}. */
  @Input() public set attachmentsMap(value: Map<string, MessageAttachment[]>) {
    this.AttachmentsMap = value;
  }
  /** @deprecated Use {@link AttachmentsMap}. */
  public get attachmentsMap(): Map<string, MessageAttachment[]> {
    return this.AttachmentsMap;
  }
  /**
   * Optional session-row enrichment for realtime SESSION BLOCKS, keyed by
   * `NormalizeUUID(sessionId)` (agent name / status / close reason). Details stamped
   * with an `AgentSessionID` collapse into one timeline card per session — see
   * `BuildConversationTimeline` — and this map dresses those cards up when present.
   */
  @Input() public SessionMetaMap: Map<string, RealtimeSessionTimelineMeta> = new Map();

  /** @deprecated Use {@link SessionMetaMap}. */
  @Input() public set sessionMetaMap(value: Map<string, RealtimeSessionTimelineMeta>) {
    this.SessionMetaMap = value;
  }
  /** @deprecated Use {@link SessionMetaMap}. */
  public get sessionMetaMap(): Map<string, RealtimeSessionTimelineMeta> {
    return this.SessionMetaMap;
  }

  /**
   * Optional per-iteration custom message renderer. When set, the list renders each
   * message via this template (full replacement) instead of the default
   * `MessageItemComponent`. Forwarded by chat-area when a consumer projects
   * `mjChatSlot="messageRenderer"`. The template receives the message as
   * `$implicit` and as a named `message` context binding.
   *
   * Consumers opting into a custom renderer take full responsibility for displaying
   * the message — edit/delete/retry affordances, artifacts, ratings, attachments,
   * etc. The minimal `MJChatMessageBubbleDefaultComponent` ships as a ready-to-use
   * bubble renderer.
   */
  @Input() public MessageRendererTemplate: TemplateRef<unknown> | null = null;

  /** @deprecated Use {@link MessageRendererTemplate}. */
  @Input() public set messageRendererTemplate(value: TemplateRef<unknown> | null) {
    this.MessageRendererTemplate = value;
  }
  /** @deprecated Use {@link MessageRendererTemplate}. */
  public get messageRendererTemplate(): TemplateRef<unknown> | null {
    return this.MessageRendererTemplate;
  }

  /**
   * Optional per-message additive decoration template, projected INSIDE the default
   * `MessageItemComponent` (after the message text). Forwarded by chat-area when a
   * consumer projects `mjChatSlot="messageExtra"`. Ignored when
   * `messageRendererTemplate` is set (custom renderers own all per-message content).
   */
  @Input() public MessageExtraTemplate: TemplateRef<unknown> | null = null;

  /** @deprecated Use {@link MessageExtraTemplate}. */
  @Input() public set messageExtraTemplate(value: TemplateRef<unknown> | null) {
    this.MessageExtraTemplate = value;
  }
  /** @deprecated Use {@link MessageExtraTemplate}. */
  public get messageExtraTemplate(): TemplateRef<unknown> | null {
    return this.MessageExtraTemplate;
  }

  @Output() public EditMessage = new EventEmitter<MJConversationDetailEntity>();

  /**
   * @deprecated Use {@link EditMessage}.
   *
   * The same emitter under the old binding name, so a template still binding
   * (editMessage) keeps working. Must stay AFTER EditMessage: class fields
   * initialise in order, and the other way round this captures undefined.
   */
  @Output() public editMessage = this.EditMessage;
  @Output() public DeleteMessage = new EventEmitter<MJConversationDetailEntity>();

  /**
   * @deprecated Use {@link DeleteMessage}.
   *
   * The same emitter under the old binding name, so a template still binding
   * (deleteMessage) keeps working. Must stay AFTER DeleteMessage: class fields
   * initialise in order, and the other way round this captures undefined.
   */
  @Output() public deleteMessage = this.DeleteMessage;
  /** Forwarded from MessageItemComponent: the user asked for a new reply in place of an AI reply. */
  @Output() public RegenerateRequested = new EventEmitter<MJConversationDetailEntity>();
  /** @deprecated Use {@link RegenerateRequested}. Emits with it, for hosts that still bind the old name. */
  @Output() public RetryMessage = new EventEmitter<MJConversationDetailEntity>();

  /**
   * @deprecated Use {@link RegenerateRequested}.
   *
   * The same emitter under the old binding name, so a template still binding
   * (retryMessage) keeps working. Must stay AFTER RetryMessage: class fields
   * initialise in order, and the other way round this captures undefined.
   */
  @Output() public retryMessage = this.RetryMessage;
  /** Forwarded from MessageItemComponent: the user edited a message to save as a new fork. */
  @Output() public EditResendRequested = new EventEmitter<{ Message: MJConversationDetailEntity; NewText: string }>();
  /** A chip was clicked in one of the items: a fork to open, or the view and message of an original chip. */
  @Output() public ForkOpenRequested = new EventEmitter<ForkChipOpenRequest>();
  /** An item asked to fork the conversation at its message. */
  @Output() public ForkRequested = new EventEmitter<MJConversationDetailEntity>();
  /** Forwarded from MessageItemComponent: "Save and resend" saved a user message; the host reruns its turn. */
  @Output() public ResendInPlaceRequested = new EventEmitter<MJConversationDetailEntity>();
  @Output() public TestFeedbackMessage = new EventEmitter<MJConversationDetailEntity>();

  /**
   * @deprecated Use {@link TestFeedbackMessage}.
   *
   * The same emitter under the old binding name, so a template still binding
   * (testFeedbackMessage) keeps working. Must stay AFTER TestFeedbackMessage: class fields
   * initialise in order, and the other way round this captures undefined.
   */
  @Output() public testFeedbackMessage = this.TestFeedbackMessage;
  @Output() public ArtifactClicked = new EventEmitter<{artifactId: string; versionId?: string}>();

  /**
   * @deprecated Use {@link ArtifactClicked}.
   *
   * The same emitter under the old binding name, so a template still binding
   * (artifactClicked) keeps working. Must stay AFTER ArtifactClicked: class fields
   * initialise in order, and the other way round this captures undefined.
   */
  @Output() public artifactClicked = this.ArtifactClicked;
  @Output() public MessageEdited = new EventEmitter<MJConversationDetailEntity>();

  /**
   * @deprecated Use {@link MessageEdited}.
   *
   * The same emitter under the old binding name, so a template still binding
   * (messageEdited) keeps working. Must stay AFTER MessageEdited: class fields
   * initialise in order, and the other way round this captures undefined.
   */
  @Output() public messageEdited = this.MessageEdited;
  @Output() public OpenEntityRecord = new EventEmitter<{entityName: string; compositeKey: CompositeKey}>();

  /**
   * @deprecated Use {@link OpenEntityRecord}.
   *
   * The same emitter under the old binding name, so a template still binding
   * (openEntityRecord) keeps working. Must stay AFTER OpenEntityRecord: class fields
   * initialise in order, and the other way round this captures undefined.
   */
  @Output() public openEntityRecord = this.OpenEntityRecord;
  /** Emitted when the user activates an inline App Navigation chip (`@{type:"app",...}` or `[[app:...]]`). */
  @Output() public OpenApp = new EventEmitter<OpenAppNavigationEvent>();
  /** Emitted when the user clicks "Configure Bindings" in an `@Agent` hover preview card. */
  @Output() public ConfigureAgentBindings = new EventEmitter<AgentPreviewActionEvent>();

  /** @deprecated Use {@link ConfigureAgentBindings}. */
  @Output() public configureAgentBindings = this.ConfigureAgentBindings;
  @Output() public SuggestedResponseSelected = new EventEmitter<{text: string; customInput?: string}>();

  /**
   * @deprecated Use {@link SuggestedResponseSelected}.
   *
   * The same emitter under the old binding name, so a template still binding
   * (suggestedResponseSelected) keeps working. Must stay AFTER SuggestedResponseSelected: class fields
   * initialise in order, and the other way round this captures undefined.
   */
  @Output() public suggestedResponseSelected = this.SuggestedResponseSelected;
  @Output() public AttachmentClicked = new EventEmitter<MessageAttachment>();

  /**
   * @deprecated Use {@link AttachmentClicked}.
   *
   * The same emitter under the old binding name, so a template still binding
   * (attachmentClicked) keeps working. Must stay AFTER AttachmentClicked: class fields
   * initialise in order, and the other way round this captures undefined.
   */
  @Output() public attachmentClicked = this.AttachmentClicked;
  @Output() public DiagnosticRequested = new EventEmitter<string>();

  /**
   * @deprecated Use {@link DiagnosticRequested}.
   *
   * The same emitter under the old binding name, so a template still binding
   * (diagnosticRequested) keeps working. Must stay AFTER DiagnosticRequested: class fields
   * initialise in order, and the other way round this captures undefined.
   */
  @Output() public diagnosticRequested = this.DiagnosticRequested; // emits messageId

  /**
   * Relays a message item's `BeforeStopClicked`: fired before an in-progress run is stopped,
   * cancelable by setting `event.Cancel = true`.
   */
  @Output() public BeforeStopClicked = new EventEmitter<BeforeStopClickedEventArgs>();

  /** Relays a message item's uncanceled stop request: the host stops the run behind that AI reply. */
  @Output() public StopMessage = new EventEmitter<MJConversationDetailEntity>();
  @Output() public MessagePinToggled = new EventEmitter<MJConversationDetailEntity>();

  /**
   * @deprecated Use {@link MessagePinToggled}.
   *
   * The same emitter under the old binding name, so a template still binding
   * (messagePinToggled) keeps working. Must stay AFTER MessagePinToggled: class fields
   * initialise in order, and the other way round this captures undefined.
   */
  @Output() public messagePinToggled = this.MessagePinToggled;

  /** A message's run has gone quiet; the host should re-read durable state. Emits messageId. */
  @Output() public LivenessCheckRequested = new EventEmitter<string>();
  /** Emitted with the `MJ: AI Agent Sessions.ID` when a realtime session block's Open affordance is clicked. */
  @Output() public RealtimeSessionOpenRequested = new EventEmitter<string>();

  /**
   * @deprecated Use {@link RealtimeSessionOpenRequested}.
   *
   * The same emitter under the old binding name, so a template still binding
   * (realtimeSessionOpenRequested) keeps working. Must stay AFTER RealtimeSessionOpenRequested: class fields
   * initialise in order, and the other way round this captures undefined.
   */
  @Output() public realtimeSessionOpenRequested = this.RealtimeSessionOpenRequested;

  /** Forwarded from MessageItemComponent — see its docs. */
  @Output() public BeforeResponseFormSubmitted = new EventEmitter<BeforeResponseFormSubmittedEventArgs>();

  /**
   * @deprecated Use {@link BeforeResponseFormSubmitted}.
   *
   * The same emitter under the old binding name, so a template still binding
   * (beforeResponseFormSubmitted) keeps working. Must stay AFTER BeforeResponseFormSubmitted: class fields
   * initialise in order, and the other way round this captures undefined.
   */
  @Output() public beforeResponseFormSubmitted = this.BeforeResponseFormSubmitted;
  /** Forwarded from MessageItemComponent — see its docs. */
  @Output() public AfterResponseFormSubmitted = new EventEmitter<AfterResponseFormSubmittedEventArgs>();

  /**
   * @deprecated Use {@link AfterResponseFormSubmitted}.
   *
   * The same emitter under the old binding name, so a template still binding
   * (afterResponseFormSubmitted) keeps working. Must stay AFTER AfterResponseFormSubmitted: class fields
   * initialise in order, and the other way round this captures undefined.
   */
  @Output() public afterResponseFormSubmitted = this.AfterResponseFormSubmitted;
  @Output() public TaskGraphPanelRequested = new EventEmitter<{
    parentTaskId: string;
    workflowTitle: string;
    workflowName?: string;
    isRunning?: boolean;
  }>();
  /** @deprecated Use {@link TaskGraphPanelRequested}. */
  @Output() public taskGraphPanelRequested = this.TaskGraphPanelRequested;

  @Output() public ScrollToMessageRequested = new EventEmitter<string>();
  /** @deprecated Use {@link ScrollToMessageRequested}. */
  @Output() public scrollToMessageRequested = this.ScrollToMessageRequested;

  /**
   * Asks the host to load the next older page. Fired when the "earlier messages"
   * sentinel scrolls into view — never on a raw scroll event, so a fast scroll costs
   * one emit rather than one per pixel.
   */
  @Output() public OlderRequested = new EventEmitter<void>();

  /**
   * Asks the host to page older history far enough back to satisfy a date jump, then scroll.
   * Emitted instead of handled locally because paging belongs to the window store.
   */
  @Output() public DateJumpRequested = new EventEmitter<DateJumpPeriod>();

  @ViewChild('messageContainer', { read: ViewContainerRef }) MessageContainerRef!: ViewContainerRef;

  /** @deprecated Use {@link MessageContainerRef}. */
  get messageContainerRef(): ViewContainerRef {
    return this.MessageContainerRef;
  }
  /** @deprecated Use {@link MessageContainerRef}. */
  set messageContainerRef(value: ViewContainerRef) {
    this.MessageContainerRef = value;
  }
  @ViewChild('scrollContainer') ScrollContainer!: ElementRef;

  /** @deprecated Use {@link ScrollContainer}. */
  get scrollContainer(): ElementRef {
    return this.ScrollContainer;
  }
  /** @deprecated Use {@link ScrollContainer}. */
  set scrollContainer(value: ElementRef) {
    this.ScrollContainer = value;
  }
  /** Only present while `HasMoreAbove` is true — the `@if` creates and destroys it. */
  @ViewChild('olderSentinel') OlderSentinel?: ElementRef<HTMLElement>;

  /** @deprecated Use {@link OlderSentinel}. */
  get olderSentinel(): ElementRef<HTMLElement> | undefined {
    return this.OlderSentinel;
  }
  /** @deprecated Use {@link OlderSentinel}. */
  set olderSentinel(value: ElementRef<HTMLElement> | undefined) {
    this.OlderSentinel = value;
  }
  /** Template rendered in place of an unmounted timeline item. */
  @ViewChild('spacerTemplate') private spacerTemplate?: TemplateRef<SpacerContext>;

  /**
   * Per-message rendered entries — see `RenderedMessageEntry` for the 3-way
   * union (default MessageItemComponent / consumer messageRenderer slot
   * embedded view / collapsed realtime session timeline card).
   */
  private _renderedMessages = new Map<string, RenderedMessageEntry>();

  /**
   * Per-message artifact-load counter, so a stale in-flight load cannot clobber a newer one.
   * Keyed by the child instance and held weakly, so an entry lives exactly as long as its
   * component — nothing to prune when a message leaves the timeline.
   *
   * Created on first use rather than as a field initializer. `message-list-windowing.test.ts`
   * constructs this component off the prototype, which runs none of the initializers; a
   * field initializer here failed nine of its cases.
   */
  private _artifactLoadGeneration?: WeakMap<MessageItemComponent, number>;

  private get artifactLoadGeneration(): WeakMap<MessageItemComponent, number> {
    return (this._artifactLoadGeneration ??= new WeakMap<MessageItemComponent, number>());
  }
  private _shouldScrollToBottom = false;
  private _previousMessageCount = 0; // Track previous count to detect new messages

  /** Watches the "earlier messages" sentinel. Rebuilt whenever the sentinel comes or goes. */
  private _olderObserver?: IntersectionObserver;
  /**
   * Set when the newest render PREPENDED older content, so `ngAfterViewChecked` can hold
   * the user's reading position instead of letting the browser's pixel-based `scrollTop`
   * slide them to unfamiliar content.
   */
  private _restoreScrollAfterPrepend = false;
  /** `scrollHeight` captured immediately before a prepend render. */
  private _heightBeforePrepend = 0;
  /** Memoized result of {@link resolveScrollParent} — the host's scroller, not ours. */
  private _scrollParent: HTMLElement | null = null;
  /** What the live observer is currently watching, so a stale pairing can be detected. */
  private _observedSentinel: HTMLElement | null = null;
  private _observedRoot: HTMLElement | null = null;
  /** Guards the no-scroll-parent warning so it fires once, not every checked cycle. */
  private _warnedNoScrollParent = false;
  /** Guards the missing-spacer-template warning the same way. */
  private _warnedNoSpacerTemplate = false;

  // ── DOM unmount (bounded transcript) ────────────────────────────────────────
  // Paging up 20 times would otherwise leave 200 live MessageItemComponents mounted.
  // Items far from the viewport are destroyed and replaced by a height-holding spacer,
  // then remounted from `messages` (already in memory — no network) on scroll-back.

  /** Rendered pixel height per timeline key, captured just before an item is unmounted. */
  private _measuredHeights = new Map<string, number>();
  /** Watches spacers so an item remounts as the user scrolls back toward it. */
  private _spacerObserver?: IntersectionObserver;
  /** Which spacers the live observer is watching, so it is only rebuilt when the set changes. */
  private _observedSpacerKeys = '';
  /** Scroller the window listener is attached to, and its coalescing frame handle. */
  private _scrollListenerTarget: HTMLElement | null = null;
  private _onScroll: (() => void) | null = null;
  private _scrollFrame: number | null = null;

  /** Items kept mounted beyond the visible page, above and below. */
  private static readonly MOUNT_BUFFER = 5;
  /**
   * Height used for an item unmounted before it was ever measured. Only a first-render
   * fallback — a real measurement replaces it and is preferred forever after.
   */
  private static readonly ESTIMATED_MESSAGE_HEIGHT = 72;
  private static readonly ESTIMATED_SESSION_HEIGHT = 88;
  /** Frames spent waiting for a scroller to appear, and the pending rAF handle. */
  private _scrollParentRetries = 0;
  private _scrollParentRetryHandle: number | null = null;
  /** ~1s at 60fps — long enough for layout to settle, short enough to report a real fault. */
  private static readonly MAX_SCROLL_PARENT_RETRIES = 60;
  /**
   * Render key of the FIRST timeline item last time we rendered. A change here means older
   * content arrived at the head — the only reliable way to tell a prepend from an append,
   * since both grow `messages.length`.
   */
  private _previousFirstKey: string | null = null;

  public CurrentDateDisplay: string = 'Today';

  /** @deprecated Use {@link CurrentDateDisplay}. */
  public get currentDateDisplay(): string {
    return this.CurrentDateDisplay;
  }
  /** @deprecated Use {@link CurrentDateDisplay}. */
  public set currentDateDisplay(value: string) {
    this.CurrentDateDisplay = value;
  }
  public ShowDateNav: boolean = false;

  /** @deprecated Use {@link ShowDateNav}. */
  public get showDateNav(): boolean {
    return this.ShowDateNav;
  }
  /** @deprecated Use {@link ShowDateNav}. */
  public set showDateNav(value: boolean) {
    this.ShowDateNav = value;
  }
  public ShouldShowDateFilter: boolean = false;

  /** @deprecated Use {@link ShouldShowDateFilter}. */
  public get shouldShowDateFilter(): boolean {
    return this.ShouldShowDateFilter;
  }
  /** @deprecated Use {@link ShouldShowDateFilter}. */
  public set shouldShowDateFilter(value: boolean) {
    this.ShouldShowDateFilter = value;
  }

  constructor(private cdRef: ChangeDetectorRef, private hostRef: ElementRef<HTMLElement>) {
    super();
  }

  public ToggleDateNav(): void {
    this.ShowDateNav = !this.ShowDateNav;
  }

  /** @deprecated Use {@link ToggleDateNav}. */
  public toggleDateNav(): void {
    return this.ToggleDateNav();
  }

  /**
   * Handles a date-navigator selection.
   *
   * The list cannot page history itself — it is a Generic widget with no store — so it asks
   * the host, which owns the window and runs the older-page loop, then calls back into
   * {@link ScrollToDateTarget}. The label updates immediately so the dropdown feels responsive
   * while paging runs.
   */
  public JumpToDate(period: string): void {
    this.ShowDateNav = false;
    if (!isDateJumpPeriod(period)) {
      return;
    }
    this.CurrentDateDisplay = DATE_JUMP_LABELS[period];
    this.DateJumpRequested.emit(period);
  }

  /** @deprecated Use {@link JumpToDate}. */
  public jumpToDate(period: string): void {
    return this.JumpToDate(period);
  }

  /**
   * Scrolls to the start of `period` within the currently loaded messages.
   *
   * Called by the host AFTER it has paged as far back as it intends to, so whatever is loaded
   * now is the best answer available. Returns the outcome rather than failing silently — the
   * plan's explicit requirement for this path.
   */
  public ScrollToDateTarget(period: DateJumpPeriod): DateJumpOutcome {
    if (!this.messages || this.messages.length === 0) {
      return 'empty';
    }

    const { Detail } = ResolveDateJumpTarget(this.messages, period, new Date());
    // A miss lands the user on the oldest loaded message — where paging left them — rather
    // than leaving the viewport wherever it happened to be.
    const target = Detail ?? this.messages[0];
    const scrolled = this.scrollToDetail(target);
    if (!scrolled) {
      return 'empty';
    }
    return Detail ? 'reached' : 'oldest';
  }

  /**
   * Scrolls a loaded detail into view, mounted or not.
   *
   * Resolves through the TIMELINE KEY rather than querying `[data-message-id]`, because the
   * jump target is by definition far above the viewport — exactly the region this component
   * unmounts and replaces with height-holding spacers. A DOM query for the message id misses
   * every unmounted target, which made a legitimate jump report "nothing loaded to jump to".
   *
   * Spacers carry the same timeline key as the item they stand in for, so scrolling to the
   * key lands on the right place either way; the spacer observer then remounts the real item
   * as it enters the viewport.
   */
  private scrollToDetail(detail: MJConversationDetailEntity): boolean {
    return this.scrollToTimelineEntry(detail.ID, detail.AgentSessionID, 'start');
  }

  /**
   * Scrolls a LOADED message into view by id, mounted or not, and returns whether it landed.
   *
   * Public because the pins panel's "Jump to message" lives on the host: a pin can be far
   * above the viewport, which is exactly the region this component unmounts into spacers, so
   * the host's own `[data-message-id]` query found nothing and the button silently did
   * nothing. Resolution goes through the timeline key instead — see
   * {@link scrollToTimelineEntry}.
   *
   * Returns false when the message is not in the loaded window at all; the host decides
   * whether to page back for it or tell the user.
   */
  public ScrollToMessage(messageId: string): boolean {
    const detail = this.messages?.find(m => UUIDsEqual(m.ID, messageId));
    if (!detail) {
      return false;
    }
    return this.scrollToTimelineEntry(detail.ID, detail.AgentSessionID, 'center');
  }

  /**
   * The node standing for a LOADED message on screen — the mounted item, the spacer holding
   * its place while it is unmounted, or the session card a session-stamped row folds into.
   * Null when the message is not in the loaded window. Hosts that need to MEASURE a message
   * (not just scroll to it) use this instead of a `[data-message-id]` query, which fails for
   * exactly the cases listed — see {@link scrollToTimelineEntry}.
   */
  /**
   * Refreshes one rendered message in place: the streaming path's alternative to replacing the
   * whole `messages` array, which rebuilds the timeline and re-measures the mounted range on
   * every delta. Marks the item as streaming so its stylesheet can lift the status-line cap.
   *
   * @returns false only when the message has no rendered entry at all, so the caller can fall
   * back to the full path for that one update. A spacer or a session card standing in for the
   * message is a no-op: the entity holds the text and a remount renders it.
   */
  public RefreshRenderedMessage(
    message: MJConversationDetailEntity,
    options?: { markStreaming?: boolean }
  ): boolean {
    const existing = this._renderedMessages.get(this.getMessageKey(message));
    if (!existing) {
      return false;
    }
    switch (existing.kind) {
      case 'embedded':
        existing.ref.context.$implicit = message;
        existing.ref.context.message = message;
        if (!existing.ref.destroyed) {
          existing.ref.detectChanges();
        }
        return true;
      case 'component':
        existing.ref.instance.message = message;
        existing.ref.instance.agentRun = this.AgentRunMap?.get(message.ID) || null;
        if (options?.markStreaming !== false) {
          existing.ref.instance.IsStreaming = true;
        }
        if (!this.isViewDestroyed(existing.ref.changeDetectorRef)) {
          existing.ref.changeDetectorRef.detectChanges();
        }
        return true;
      default:
        return true;
    }
  }

  public FindTimelineElement(messageId: string): HTMLElement | null {
    const detail = this.messages?.find(m => UUIDsEqual(m.ID, messageId));
    if (!detail) {
      return null;
    }
    return this.resolveTimelineNode(detail.ID, detail.AgentSessionID) ?? null;
  }

  /**
   * Shared resolution for both jump paths: timeline key -> rendered node.
   *
   * Two things a `[data-message-id]` query cannot do, and both matter here:
   *   - A session-stamped row folds into its session CARD, so the row itself never has a
   *     node of its own; the card is what is on screen.
   *   - An item far from the viewport is unmounted and replaced by a height-holding spacer,
   *     which carries the SAME timeline key — so scrolling to the key lands in the right
   *     place either way, and the spacer observer remounts the real item on arrival.
   */
  private scrollToTimelineEntry(
    detailId: string,
    agentSessionId: string | null,
    block: ScrollLogicalPosition
  ): boolean {
    const node = this.resolveTimelineNode(detailId, agentSessionId);
    if (!node) {
      return false;
    }
    node.scrollIntoView({ behavior: 'smooth', block });
    return true;
  }

  /** Timeline key -> rendered node for a detail (or the session card its stamped row folds into). */
  private resolveTimelineNode(detailId: string, agentSessionId: string | null): HTMLElement | undefined {
    const stampedSessionId = agentSessionId?.trim() || null;
    const timeline = BuildConversationTimeline(this.messages);
    const item = timeline.find(entry =>
      entry.Kind === 'session'
        ? stampedSessionId !== null && UUIDsEqual(entry.Group.SessionID, stampedSessionId)
        : UUIDsEqual(entry.Detail.ID, detailId)
    );
    return item ? this.nodeForKey(this.getTimelineKey(item)) : undefined;
  }

  // Track whether initial render has happened
  private _initialRenderComplete = false;
  private _agentAvatarChangesSub: Subscription | null = null;

  ngOnInit() {
    // Initial render will happen in ngAfterViewInit when ViewContainerRef is available
    this.subscribeToAgentAvatarChanges();
  }

  ngAfterViewInit() {
    // ViewContainerRef is now available - perform initial render if we have messages
    if (this.messages && this.messages.length > 0 && this.MessageContainerRef && !this._initialRenderComplete) {
      this._initialRenderComplete = true;
      this.updateMessages(this.messages);
      this.updateDateFilterVisibility();
    }
  }

  ngOnChanges(changes: SimpleChanges) {
    // React to messages array changes
    // Note: On initial load, messageContainerRef may not be available yet (ngOnChanges runs before ngAfterViewInit)
    // In that case, ngAfterViewInit will handle the initial render
    if (changes['messages'] && this.messages && this.MessageContainerRef) {
      this._initialRenderComplete = true;
      // Capture the pre-render height so a prepend can be corrected for. Must happen
      // BEFORE updateMessages — afterwards the new rows are already in the layout — and
      // must read the HOST's scroller, which is the element whose height actually changes.
      this._heightBeforePrepend = this.resolveScrollParent()?.scrollHeight ?? 0;
      this.updateMessages(this.messages);
      this.updateDateFilterVisibility();
    }

    // Watch for artifactMap changes to handle newly created artifacts
    // While artifacts are pre-loaded during initial peripheral data load,
    // new artifacts can be created mid-conversation (e.g., by agent runs)
    // This ensures artifact cards appear in messages immediately without requiring a refresh
    if ((changes['ArtifactMap'] || changes['artifactMap']) && this.messages && this.MessageContainerRef) {
      this.updateMessages(this.messages);
    }

    // Watch for attachmentsMap changes to handle newly created attachments
    // This ensures media attachments (e.g., images generated by agents) appear
    // immediately without requiring a page refresh
    if (changes['attachmentsMap'] && this.messages && this.MessageContainerRef) {
      this.updateMessages(this.messages);
    }

    // Watch for session-meta changes so realtime session blocks pick up their
    // agent name / status chip once the (async, batched) session lookup lands
    if (changes['sessionMetaMap'] && this.messages && this.MessageContainerRef) {
      this.updateMessages(this.messages);
    }

    // Watch for agent-run changes so a run refreshed mid-flight reaches the rendered bubble.
    // `agentRun` is stamped onto each item as static config at create/update time, so a replaced
    // map alone never reaches an item already on screen — it keeps the object it was given.
    //
    // This became load-bearing with per-message liveness (MJ #4222): reconciliation re-reads the
    // run over HTTP precisely when the socket is dead, and if the fresh `LastHeartbeatAt` cannot
    // reach the bubble, the pill stays degraded while the client is in fact being told the run is
    // healthy. Observed directly — the pill held 'checking…' for a full minute across successful
    // reconciles.
    // Keyed by whichever input name the host bound — the deprecated alias or the current one.
    const agentRunMapChanged = changes['AgentRunMap'] ?? changes['agentRunMap'];
    if (agentRunMapChanged && this.messages && this.MessageContainerRef) {
      this.updateMessages(this.messages);
    }

  }

  /** The fork marker shown on its own when the view has no rows (a draft fork with no earlier rows); null otherwise. */
  public get EmptyViewMarkerText(): string | null {
    const layout = this.ForkLayout;
    return layout && !layout.MarkerDetailID ? layout.MarkerText : null;
  }

  /** The chips placed under a message. */
  private chipsFor(detailId: string): readonly MessageForkChip[] {
    return this.ForkChipMap.get(NormalizeUUID(detailId)) ?? EMPTY_FORK_CHIPS;
  }

  /** Pushes the current chips into every rendered message component. */
  private applyForkChips(): void {
    for (const [, rendered] of this._renderedMessages ?? new Map<string, RenderedMessageEntry>()) {
      if (rendered.kind === 'component') {
        const instance = rendered.ref.instance as MessageItemComponent;
        instance.ForkChips = this.chipsFor(instance.message.ID);
        rendered.ref.changeDetectorRef.markForCheck();
      }
    }
  }

  /** The rail of a row in the current layout. */
  private railFor(detailId: string): 'Inherited' | 'Own' | null {
    const layout = this.ForkLayout;
    if (!layout) {
      return null;
    }
    return layout.InheritedIDs.has(NormalizeUUID(detailId)) ? 'Inherited' : 'Own';
  }

  /** The fork marker under a row in the current layout. */
  private markerFor(detailId: string): string | null {
    const layout = this.ForkLayout;
    return layout?.MarkerDetailID && UUIDsEqual(layout.MarkerDetailID, detailId) ? layout.MarkerText : null;
  }

  /** Pushes the current layout into every rendered message component. */
  private applyForkLayout(): void {
    for (const [, rendered] of this._renderedMessages ?? new Map<string, RenderedMessageEntry>()) {
      if (rendered.kind === 'component') {
        const instance = rendered.ref.instance as MessageItemComponent;
        instance.ForkRail = this.railFor(instance.message.ID);
        instance.ForkMarkerText = this.markerFor(instance.message.ID);
        rendered.ref.changeDetectorRef.markForCheck();
      }
    }
  }

  /** The in-place role of a row in the current turn. */
  private inPlaceRoleFor(detailId: string): 'User' | 'Answer' | null {
    const turn = this.InPlaceTurn;
    if (!turn) {
      return null;
    }
    if (UUIDsEqual(turn.UserDetailID, detailId)) {
      return 'User';
    }
    return turn.AnswerDetailID && UUIDsEqual(turn.AnswerDetailID, detailId) ? 'Answer' : null;
  }

  /** Pushes the in-place roles into every rendered message component. */
  private applyInPlaceRoles(): void {
    for (const [, rendered] of this._renderedMessages ?? new Map<string, RenderedMessageEntry>()) {
      if (rendered.kind === 'component') {
        const instance = rendered.ref.instance as MessageItemComponent;
        instance.InPlaceRole = this.inPlaceRoleFor(instance.message.ID);
        instance.PendingReplace = this.pendingReplaceFor(instance.message.ID);
        rendered.ref.changeDetectorRef.markForCheck();
      }
    }
  }

  /** The message whose inline editor is open; null when none is. */
  private editingDetailId: string | null = null;

  /** True when a message other than `detailId` has its inline editor open. */
  private editOpenElsewhere(detailId: string): boolean {
    return this.editingDetailId != null && !UUIDsEqual(this.editingDetailId, detailId);
  }

  /** True for the latest turn's answer while its user message is edited with "Save and resend". */
  private pendingReplaceFor(detailId: string): boolean {
    const turn = this.InPlaceTurn;
    return !!turn?.AnswerDetailID && this.editingDetailId != null
      && UUIDsEqual(this.editingDetailId, turn.UserDetailID) && UUIDsEqual(turn.AnswerDetailID, detailId);
  }

  /** A row's inline editor opened or closed: records it and pushes the edit state into every rendered row. */
  private onRowEditingChanged(detailId: string, open: boolean): void {
    if (open) {
      this.editingDetailId = detailId;
    } else if (this.editingDetailId != null && UUIDsEqual(this.editingDetailId, detailId)) {
      this.editingDetailId = null;
    }
    this.applyEditState();
  }

  /** Pushes the edit state (another row editing, answer pending replace) into every rendered message component. */
  private applyEditState(): void {
    for (const [, rendered] of this._renderedMessages ?? new Map<string, RenderedMessageEntry>()) {
      if (rendered.kind === 'component') {
        const instance = rendered.ref.instance as MessageItemComponent;
        instance.EditOpenElsewhere = this.editOpenElsewhere(instance.message.ID);
        instance.PendingReplace = this.pendingReplaceFor(instance.message.ID);
        rendered.ref.changeDetectorRef.markForCheck();
      }
    }
  }

  /** Pushes {@link CanFork} into every rendered message component. */
  private applyCanFork(): void {
    for (const [, rendered] of this._renderedMessages ?? new Map<string, RenderedMessageEntry>()) {
      if (rendered.kind === 'component') {
        const instance = rendered.ref.instance as MessageItemComponent;
        instance.CanFork = this.CanFork;
        rendered.ref.changeDetectorRef.markForCheck();
      }
    }
  }

  /**
   * Re-stamp the assistant-identity overrides onto every already-rendered message
   * item. Called from the identity setters (see the inputs above) — items are created
   * dynamically with these values stamped as static config, so without this a change
   * that arrives after first render wouldn't reach existing bubbles.
   *
   * No-op before the first render (the map is empty), so it's safe to fire during
   * Angular's initial input binding.
   */
  private restampAssistantIdentity(): void {
    for (const entry of this._renderedMessages.values()) {
      if (entry.kind === 'component') {
        this.applyMessageItemFeatureFlags(entry.ref.instance);
        entry.ref.changeDetectorRef.markForCheck();
      }
    }
  }

  private subscribeToAgentAvatarChanges(): void {
    const entityEvents$ = MJGlobal.Instance.GetEventListener(false).pipe(
      filter((event: MJEvent) => {
        if (
          event.event !== MJEventType.ComponentEvent ||
          event.eventCode !== BaseEntity.BaseEventCode ||
          !event.args
        ) {
          return false;
        }
        const args = event.args as BaseEntityEvent;
        const entityName =
          args.type === 'remote-invalidate'
            ? args.entityName
            : args.baseEntity?.EntityInfo?.Name;
        const norm = entityName?.trim().toLowerCase() ?? '';
        return norm === 'mj: ai agents' || norm === 'mj: ai agent personas';
      })
    );

    const engine = AIEngineBase.Instance;
    const streams: Observable<void>[] = [entityEvents$.pipe(map(() => undefined))];
    if (typeof engine?.ObserveProperty === 'function') {
      streams.push(
        engine.ObserveProperty('_agents').pipe(skip(1), map(() => undefined)),
        engine.ObserveProperty('_agentPersonas').pipe(skip(1), map(() => undefined))
      );
    }

    this._agentAvatarChangesSub = merge(...streams)
      .pipe(debounceTime(40))
      .subscribe(() => {
        this.refreshRenderedAgentAvatars();
      });
  }

  private refreshRenderedAgentAvatars(): void {
    for (const entry of this._renderedMessages.values()) {
      if (entry.kind === 'component') {
        entry.ref.instance.AssistantAvatarFailed = false;
        entry.ref.changeDetectorRef.markForCheck();
      }
    }
    this.cdRef.markForCheck();
  }

  ngAfterViewChecked() {
    // Mutually exclusive on purpose: scrolling to the bottom would undo a prepend restore.
    if (this._restoreScrollAfterPrepend) {
      this.restoreScrollAfterPrepend();
      this._restoreScrollAfterPrepend = false;
    } else if (this._shouldScrollToBottom) {
      this.scrollToBottom();
      this._shouldScrollToBottom = false;
    }
    // Measure while things are on screen, so an item has a real height recorded before it
    // ever needs a spacer — the plan's "measure offsetHeight the first time an item is
    // mounted and remember it by key".
    this.measureMountedItems();
    this.syncScrollListener();
    this.syncOlderObserver();
    this.syncSpacerObserver();
  }

  /** The rendered sentinel, read from the DOM so it does not depend on view-query timing. */
  private findSentinelElement(): HTMLElement | null {
    return this.hostRef.nativeElement.querySelector('.transcript-older-sentinel');
  }

  /**
   * Whether this instance is actually on screen.
   *
   * `offsetParent` is null for any element in a `display: none` subtree — which is how the
   * chat area parks the message lists of conversations you are not currently looking at.
   */
  private isHostVisible(): boolean {
    const host = this.hostRef.nativeElement;
    return host.offsetParent !== null || getComputedStyle(host).position === 'fixed';
  }

  /**
   * Retries {@link syncOlderObserver} on animation frames until a scroller appears.
   *
   * Bounded: after {@link MAX_SCROLL_PARENT_RETRIES} frames it gives up and logs the DOM
   * chain it walked, so a genuine host-layout problem names itself instead of presenting
   * as "paging silently doesn't work".
   */
  private scheduleScrollParentRetry(): void {
    if (this._scrollParentRetryHandle !== null) {
      return;   // one retry loop at a time
    }
    // A HIDDEN instance can never resolve a scroller: the chat area keeps one message list
    // alive per visited conversation in a DOM cache, and a display:none subtree reports
    // every height as 0, so `scrollHeight > clientHeight` is false all the way up. Keep
    // waiting (it may be shown later) but never burn the retry budget or warn — that noise
    // would point at the wrong instance entirely.
    if (!this.isHostVisible()) {
      this._scrollParentRetryHandle = requestAnimationFrame(() => {
        this._scrollParentRetryHandle = null;
        this.syncOlderObserver();
      });
      return;
    }
    if (this._scrollParentRetries >= MessageListComponent.MAX_SCROLL_PARENT_RETRIES) {
      this.warnNoScrollParentOnce();
      return;
    }
    this._scrollParentRetries++;
    this._scrollParentRetryHandle = requestAnimationFrame(() => {
      this._scrollParentRetryHandle = null;
      this.syncOlderObserver();
    });
  }

  /** One-time diagnostic dump of the ancestor chain, so the failure is self-explaining. */
  private warnNoScrollParentOnce(): void {
    if (this._warnedNoScrollParent) {
      return;
    }
    this._warnedNoScrollParent = true;

    const chain: Array<Record<string, unknown>> = [];
    let el: HTMLElement | null =
      this.findSentinelElement() ?? this.ScrollContainer?.nativeElement ?? null;
    while (el && chain.length < 20) {
      const style = getComputedStyle(el);
      chain.push({
        el: el.className || el.tagName,
        overflowY: style.overflowY,
        scrollHeight: el.scrollHeight,
        clientHeight: el.clientHeight
      });
      el = el.parentElement;
    }

    console.warn(
      '[MessageList] "Earlier messages" is showing but no scrolling ancestor was found, so '
      + 'older pages cannot auto-load. The host must give the transcript a scrollable container '
      + '(overflow-y: auto AND a bounded height, e.g. min-height: 0 on a flex child). '
      + 'Walked from '
      + (this.OlderSentinel ? 'the sentinel' : this.ScrollContainer ? 'the list container' : 'NOTHING — both view children are undefined')
      + ':',
      chain
    );
  }

  /**
   * The element that ACTUALLY scrolls the transcript.
   *
   * This component's own `.message-list-container` does not scroll: the chat area wraps it
   * in `.chat-messages-container`, and that outer div is the one carrying `min-height: 0`
   * alongside `overflow-y: auto` — the pair a flex child needs before it will scroll instead
   * of growing to fit its content. Targeting the inner div means writing `scrollTop` on an
   * element whose `scrollHeight === clientHeight`, which silently does nothing, and giving
   * an IntersectionObserver a root that never scrolls.
   *
   * Walking up keeps this component agnostic about the host's markup — any consumer that
   * wraps it in its own scroller works the same way.
   */
  private resolveScrollParent(): HTMLElement | null {
    // Host-supplied root wins — no discovery, no timing dependency.
    if (this._scrollRoot?.isConnected) {
      return this._scrollRoot;
    }
    if (this._scrollParent && this._scrollParent.isConnected) {
      return this._scrollParent;
    }
    // Start from the sentinel when it exists: it is the element being observed, so it is
    // guaranteed present exactly when the walk matters. `@ViewChild('scrollContainer')`
    // resolves on Angular's own schedule and can still be undefined here, which would end
    // the walk before it began.
    let el: HTMLElement | null =
      this.findSentinelElement() ?? this.ScrollContainer?.nativeElement ?? null;
    while (el) {
      const overflowY = getComputedStyle(el).overflowY;
      if ((overflowY === 'auto' || overflowY === 'scroll') && el.scrollHeight > el.clientHeight) {
        this._scrollParent = el;
        return el;
      }
      el = el.parentElement;
    }
    return null;   // nothing overflows yet — short conversation, nothing to scroll
  }

  /**
   * Holds the user's reading position after older content is spliced in above.
   *
   * `scrollTop` is a pixel offset from the top, so inserting content above silently shifts
   * everything down — the user ends up looking at messages they never scrolled to. Adding
   * the height delta puts the same message back under their eyes.
   */
  private restoreScrollAfterPrepend(): void {
    const el = this.resolveScrollParent();
    if (!el) {
      return;
    }
    const delta = el.scrollHeight - this._heightBeforePrepend;
    if (delta > 0) {
      el.scrollTop = el.scrollTop + delta;
    }
  }

  /**
   * True when the environment provides `IntersectionObserver`.
   *
   * False under SSR and in the unit-test projects. Both observer syncs are reached a
   * microtask late (see the `HasMoreAbove` setter), so a spec that stubs the global and
   * restores it synchronously has already restored it by the time the sync runs — the
   * constructor call then throws inside a `.then()` with no catch, which surfaces as an
   * unhandled rejection rather than a test failure and fails the run despite every
   * assertion passing.
   */
  private get canObserve(): boolean {
    return typeof IntersectionObserver !== 'undefined';
  }

  /**
   * Keeps the IntersectionObserver attached to the current sentinel element.
   *
   * The sentinel lives inside `@if (HasMoreAbove)`, so it is created and destroyed as the
   * user reaches the top of the loaded window and as older pages arrive. Runs every checked
   * cycle and is a no-op once attached.
   *
   * Observer-on-sentinel rather than a scroll listener: a fast scroll costs one callback,
   * not one per frame.
   */
  private syncOlderObserver(): void {
    if (!this.canObserve) {
      return;
    }
    if (!this.HasMoreAbove) {
      this._olderObserver?.disconnect();
      this._olderObserver = undefined;
      this._observedSentinel = null;
      this._observedRoot = null;
      return;
    }

    // Query the DOM rather than reading `@ViewChild('olderSentinel')`.
    //
    // The sentinel lives inside `@if`, so the view query resolves on Angular's own
    // schedule — and `updateMessages` detaches/reattaches this component's change detector
    // around every render, which makes that schedule hard to reason about. Reading the host
    // element directly is timing-independent: if the div is on the page, we find it.
    const el = this.findSentinelElement();
    if (!el) {
      this.scheduleScrollParentRetry();   // not rendered yet — look again next frame
      return;
    }

    // The scroll parent is not resolvable until something actually overflows, which is not
    // true on the first checked cycle. Bailing (rather than observing with a null root)
    // matters: a viewport-rooted observer never sees a sentinel clipped inside a scrolled
    // container, so it would silently never fire.
    const root = this.resolveScrollParent();
    if (!root) {
      // A scroller only becomes findable once its content overflows, which is not true on
      // the tick the sentinel first renders. Retry on animation frames rather than waiting
      // for another change-detection pass — once the list settles there may not be one.
      this.scheduleScrollParentRetry();
      return;
    }
    this._scrollParentRetries = 0;

    // Rebuild whenever EITHER end of the relationship changes — `@if` swaps the sentinel
    // element as HasMoreAbove toggles, and the root only becomes known once content
    // overflows. Observing a stale element or a stale root is silent, not loud.
    if (this._olderObserver && this._observedSentinel === el && this._observedRoot === root) {
      return;
    }
    this._olderObserver?.disconnect();

    this._olderObserver = new IntersectionObserver(
      entries => {
        // Re-check the flags at fire time: the observer can fire while a load is already
        // running, and LoadOlder's own guard shouldn't be the only thing standing between
        // a fast scroll and a burst of duplicate requests.
        if (entries.some(e => e.isIntersecting) && this.HasMoreAbove && !this.IsLoadingOlder) {
          this.OlderRequested.emit();
        }
      },
      // Root must be the REAL scroller, not this component's own container — an observer
      // rooted on a non-scrolling ancestor reports the sentinel as permanently visible.
      { root, threshold: 0.01 }
    );
    this._olderObserver.observe(el);
    this._observedSentinel = el;
    this._observedRoot = root;
  }

  ngOnDestroy() {
    this._agentAvatarChangesSub?.unsubscribe();
    this._agentAvatarChangesSub = null;
    this.detachScrollListener();
    this._olderObserver?.disconnect();
    this._olderObserver = undefined;
    this._spacerObserver?.disconnect();
    this._spacerObserver = undefined;
    if (this._scrollParentRetryHandle !== null) {
      cancelAnimationFrame(this._scrollParentRetryHandle);
      this._scrollParentRetryHandle = null;
    }

    // Clean up all dynamically created components AND embedded views (both have destroy()).
    this._renderedMessages.forEach((entry) => {
      if (entry) {
        this.destroyRenderedEntry(entry);
      }
    });
    this._renderedMessages.clear();

    if (this.MessageContainerRef) {
      this.MessageContainerRef.clear();
    }
  }

  /**
   * Unsubscribes all dynamic `@Output()` EventEmitter subscriptions attached to a
   * rendered timeline entry before destroying its underlying `ComponentRef` or `EmbeddedViewRef`.
   */
  private destroyRenderedEntry(entry: RenderedMessageEntry): void {
    if (entry.subs) {
      for (const sub of entry.subs) {
        sub?.unsubscribe();
      }
      entry.subs.length = 0;
    }
    entry.ref.destroy();
  }

  /**
   * Called when messages array changes
   * Efficiently updates the DOM without re-rendering everything
   */
  @Input()
  set MessagesUpdate(messages: MJConversationDetailEntity[]) {
    if (messages && this.MessageContainerRef) {
      this.updateMessages(messages);
    }
  }

  /** @deprecated Use {@link MessagesUpdate}. */
  @Input() set messagesUpdate(value: MJConversationDetailEntity[]) {
    this.MessagesUpdate = value;
  }

  /**
   * Updates the message list using dynamic component creation
   * Only adds/removes changed messages for optimal performance
   *
   * REALTIME SESSIONS: details stamped with an `AgentSessionID` (turns persisted during
   * a live realtime session) do NOT render as normal chat bubbles. The timeline pass
   * (`BuildConversationTimeline`) collapses each session's stamped rows into ONE session
   * block, rendered as a `RealtimeSessionTimelineCardComponent` at the session's
   * chronological position. Everything else renders exactly as before.
   */
  private updateMessages(messages: MJConversationDetailEntity[]): void {
    // Temporarily detach change detection for performance
    this.cdRef.detach();

    try {
      // Build the timeline first — collapses contiguous realtime-session rows
      // into ONE session block per session, leaving normal messages in place.
      // See `BuildConversationTimeline` in `utils/realtime-session-timeline`.
      const timeline = BuildConversationTimeline(messages);

      // Build cross-message deduped artifact map ONLY across visible non-session messages so a
      // collapsed realtime-session row can never suppress an artifact card on a later visible reply.
      const orderedMessageIds: string[] = [];
      for (const item of timeline) {
        if (item.Kind !== 'session' && item.Detail.ID) {
          orderedMessageIds.push(item.Detail.ID);
        }
      }
      this.dedupedArtifactMap = DeduplicateRepeatedArtifactVersionsAcrossMessages(
        orderedMessageIds,
        this.ArtifactMap ?? new Map()
      );

      // Remove rendered items (messages AND session blocks) that no longer exist
      const currentKeys = new Set(timeline.map(item => this.getTimelineKey(item)));
      const editingBefore = this.editingDetailId;
      this._renderedMessages.forEach((entry, key) => {
        if (!currentKeys.has(key)) {
          if (entry.kind === 'component' && this.editingDetailId != null && UUIDsEqual(entry.ref.instance.message?.ID, this.editingDetailId)) {
            this.editingDetailId = null;
          }
          this.destroyRenderedEntry(entry);
          this._renderedMessages.delete(key);
        }
      });
      if (editingBefore !== this.editingDetailId) {
        this.applyEditState();
      }

      // Add or update timeline items in chronological order. `renderMessageItem`
      // internally branches on the slot template (messageRenderer) vs the
      // default MessageItemComponent; `renderSessionBlock` always creates a
      // RealtimeSessionTimelineCardComponent.
      // The timeline index is passed through so newly created views land at the RIGHT
      // position. `createComponent` appends by default, which would put prepended older
      // messages at the bottom of the DOM despite being the oldest content.
      // Items far from the viewport are UNMOUNTED and replaced by a height-holding spacer,
      // so paging a long way up leaves a bounded DOM rather than hundreds of live message
      // components. The tail and any in-progress message are always kept.
      const range = this.computeMountedRange(timeline);
      const lastMessageKey = this.findLastMessageKey(timeline);
      const lastUserKey = this.findLastUserMessageKey(timeline);
      for (let i = 0; i < timeline.length; i++) {
        const item = timeline[i];
        const mounted = (i >= range.start && i <= range.end)
          || this.mustStayMounted(item, i, timeline.length);

        if (!mounted) {
          this.ensureSpacer(this.getTimelineKey(item), item, i);
        } else if (item.Kind === 'session') {
          this.renderSessionBlock(item.Group, i);
        } else {
          const key = this.getMessageKey(item.Detail);
          this.renderMessageItem(item.Detail, messages, key === lastMessageKey, key === lastMessageKey || key === lastUserKey, i);
        }
      }

      // Decide where the viewport should end up.
      //
      // A raw `length > previousCount` check cannot tell an append from a prepend — paging
      // older history also grows the array, and treating that as "someone sent a message"
      // would snap the user to the newest message every time they scrolled up. Compare the
      // FIRST timeline key instead: if it changed, older content arrived at the head.
      const previousCount = this._previousMessageCount;
      this._previousMessageCount = messages.length;

      const firstKey = timeline.length > 0 ? this.getTimelineKey(timeline[0]) : null;
      const prepended = this._previousFirstKey !== null
        && firstKey !== null
        && firstKey !== this._previousFirstKey;
      this._previousFirstKey = firstKey;

      if (prepended) {
        this._restoreScrollAfterPrepend = true;
      } else if (messages.length > previousCount) {
        this._shouldScrollToBottom = true;
      }
    } finally {
      // Re-attach change detection
      this.cdRef.reattach();
      this.cdRef.detectChanges();
    }
  }

  /**
   * The span of timeline indices that stay mounted.
   *
   * Follows the tail on first paint and whenever nothing measurable is on screen. Once items
   * are rendered, the span is centred on what the reader is actually looking at — measured
   * from scroll position, plus {@link MessageListComponent.MOUNT_BUFFER} either side — so
   * scrolling back does not collapse the window to the newest messages on the next render.
   *
   * (An earlier design pinned the top of the span with a remembered key instead. It was
   * replaced by the measurement below for the reason that comment explains, and the key no
   * longer exists.)
   */
  private computeMountedRange(
    timeline: ConversationTimelineItem<MJConversationDetailEntity>[]
  ): { start: number; end: number } {
    const lastIndex = timeline.length - 1;
    const span = DEFAULT_TRANSCRIPT_PAGE_SIZE + MessageListComponent.MOUNT_BUFFER * 2;
    const tailRange = { start: Math.max(0, timeline.length - span), end: lastIndex };

    const root = this.resolveScrollParent();
    if (!root || this._renderedMessages.size === 0) {
      return tailRange;   // first paint — follow the tail
    }

    // Derived from SCROLL POSITION, which nothing in the render loop feeds back into.
    //
    // Reacting to spacer intersections instead is circular: a spacer's height is an
    // estimate, so where it sits decides what is visible, which decides which spacers fire,
    // which changes what is mounted, which changes heights. That loop is what made the
    // transcript replay the same region; constraining it to one direction only traded the
    // ping-pong for dead zones that never remounted.
    const rootTop = root.getBoundingClientRect().top;
    const viewportHeight = root.clientHeight;
    let firstVisible = -1;
    let lastVisible = -1;

    for (let i = 0; i < timeline.length; i++) {
      const node = this.nodeForKey(this.getTimelineKey(timeline[i]));
      if (!node || typeof node.getBoundingClientRect !== 'function') {
        continue;
      }
      const rect = node.getBoundingClientRect();
      const top = rect.top - rootTop;
      const bottom = top + rect.height;
      if (bottom > 0 && firstVisible < 0) {
        firstVisible = i;
      }
      if (top < viewportHeight) {
        lastVisible = i;
      }
    }
    if (firstVisible < 0 || lastVisible < 0) {
      return tailRange;
    }

    return {
      start: Math.max(0, firstVisible - MessageListComponent.MOUNT_BUFFER),
      end: Math.min(lastIndex, lastVisible + MessageListComponent.MOUNT_BUFFER)
    };
  }

  /**
   * Resolves the first real Element node in an embedded view's `rootNodes`, skipping
   * Comment/Text anchors (such as `@if` blocks at the root of a consumer `messageRenderer`
   * slot template) whose lack of `getBoundingClientRect` / `offsetHeight` would otherwise throw.
   */
  private firstElementNode(rootNodes: readonly unknown[]): HTMLElement | undefined {
    for (const node of rootNodes) {
      if (node && typeof node === 'object' && (node as Node).nodeType === 1) {
        return node as HTMLElement;
      }
    }
    return undefined;
  }

  /** Resolves the DOM element for any rendered entry kind. */
  private elementForEntry(entry: RenderedMessageEntry): HTMLElement | undefined {
    return entry.kind === 'embedded' || entry.kind === 'spacer'
      ? this.firstElementNode(entry.ref.rootNodes)
      : (entry.ref.location.nativeElement as HTMLElement | undefined);
  }

  /** The rendered DOM node for a timeline key, whatever kind of entry backs it. */
  private nodeForKey(key: string): HTMLElement | undefined {
    const entry = this._renderedMessages.get(key);
    return entry ? this.elementForEntry(entry) : undefined;
  }

  /**
   * Items that must never be unmounted regardless of position.
   *
   * The tail carries streaming output, `isLastMessage` affordances and suggested
   * responses; an in-progress message is mid-stream and would lose its live state.
   */
  private mustStayMounted(
    item: ConversationTimelineItem<MJConversationDetailEntity>,
    index: number,
    timelineLength: number
  ): boolean {
    if (index === timelineLength - 1) {
      return true;
    }
    return item.Kind === 'message' && item.Detail.Status === 'In-Progress';
  }

  /**
   * Records what an entry occupied on screen, so its spacer holds exactly that much space.
   *
   * Called immediately BEFORE destroying — afterwards the node is gone. A wrong height here
   * is the failure mode that makes scrolling jump, which is the whole thing spacers exist
   * to prevent.
   */
  private rememberHeight(key: string, entry: RenderedMessageEntry): void {
    const node = this.elementForEntry(entry);
    const height = node?.offsetHeight ?? 0;
    if (height > 0) {
      this._measuredHeights.set(key, height);
    }
  }

  /** Measured height when we have one, else a kind-appropriate estimate. */
  private heightFor(key: string, item: ConversationTimelineItem<MJConversationDetailEntity>): number {
    const measured = this._measuredHeights.get(key);
    if (measured !== undefined) {
      return measured;
    }
    return item.Kind === 'session'
      ? MessageListComponent.ESTIMATED_SESSION_HEIGHT
      : MessageListComponent.ESTIMATED_MESSAGE_HEIGHT;
  }

  /**
   * Measures every currently-mounted item.
   *
   * Runs each checked cycle so an item has a real height recorded BEFORE it scrolls far
   * enough to be unmounted — otherwise its first spacer is always a guess.
   */
  private measureMountedItems(): void {
    this._renderedMessages.forEach((entry, key) => {
      if (entry.kind === 'spacer') {
        return;
      }
      const node = this.elementForEntry(entry);
      const height = node?.offsetHeight ?? 0;
      if (height > 0) {
        this._measuredHeights.set(key, height);
      }
    });
  }


  /**
   * Replaces a mounted item with a height-holding spacer, or leaves an existing spacer
   * alone. Stored under the item's own timeline key so {@link updateMessages}'s
   * remove-stale pass and the remount path both find it.
   */
  private ensureSpacer(
    key: string,
    item: ConversationTimelineItem<MJConversationDetailEntity>,
    timelineIndex: number
  ): void {
    const existing = this._renderedMessages.get(key);
    if (existing?.kind === 'spacer') {
      return;
    }
    if (!this.spacerTemplate) {
      // Staying mounted is the safe choice, but silently doing so means the transcript
      // grows without bound and nothing says why. Report it once.
      if (!this._warnedNoSpacerTemplate) {
        this._warnedNoSpacerTemplate = true;
        console.warn(
          '[MessageList] spacerTemplate did not resolve, so off-screen messages cannot be '
          + 'unmounted and the DOM will grow with every page loaded.'
        );
      }
      return;
    }
    if (existing) {
      this.rememberHeight(key, existing);
      this.destroyRenderedEntry(existing);
      this._renderedMessages.delete(key);
    }

    const viewRef = this.MessageContainerRef.createEmbeddedView<SpacerContext>(
      this.spacerTemplate,
      { height: this.heightFor(key, item) },
      { index: timelineIndex }
    );
    this._renderedMessages.set(key, { kind: 'spacer', ref: viewRef });
  }

  /**
   * Re-evaluates the mounted window as the user scrolls.
   *
   * Attached once to the host's scroller. Coalesced onto an animation frame so a fast scroll
   * costs one re-render per frame rather than one per event, and skipped entirely when the
   * window has not actually moved.
   */
  private syncScrollListener(): void {
    const root = this.resolveScrollParent();
    if (!root || root === this._scrollListenerTarget) {
      return;
    }
    this.detachScrollListener();
    this._scrollListenerTarget = root;
    this._onScroll = () => {
      if (this._scrollFrame !== null) {
        return;
      }
      this._scrollFrame = requestAnimationFrame(() => {
        this._scrollFrame = null;
        if (this.messages?.length) {
          this.syncMountedWindowOnScroll();
        }
      });
    };
    root.addEventListener('scroll', this._onScroll, { passive: true });
  }

  /**
   * Re-evaluates the virtualized mount window after a scroll frame, skipping
   * {@link updateMessages} completely when no timeline entry needs to mount or
   * unmount. Without this guard, every scroll frame re-stamps and runs synchronous
   * `detectChanges()` across every mounted bubble (including actively streaming
   * replies with diagrams).
   */
  private syncMountedWindowOnScroll(): void {
    if (!this.messages?.length || !this.MessageContainerRef) {
      return;
    }
    const timeline = BuildConversationTimeline(this.messages);
    const range = this.computeMountedRange(timeline);

    for (let i = 0; i < timeline.length; i++) {
      const item = timeline[i];
      const key = this.getTimelineKey(item);
      const shouldBeMounted = (i >= range.start && i <= range.end)
        || this.mustStayMounted(item, i, timeline.length);
      const existing = this._renderedMessages.get(key);
      if (shouldBeMounted ? (!existing || existing.kind === 'spacer') : (existing && existing.kind !== 'spacer')) {
        this.updateMessages(this.messages);
        return;
      }
    }
  }

  private detachScrollListener(): void {
    if (this._scrollListenerTarget && this._onScroll) {
      this._scrollListenerTarget.removeEventListener('scroll', this._onScroll);
    }
    this._scrollListenerTarget = null;
    this._onScroll = null;
    if (this._scrollFrame !== null) {
      cancelAnimationFrame(this._scrollFrame);
      this._scrollFrame = null;
    }
  }

  /**
   * Watches the current spacers so scrolling back toward one remounts it.
   *
   * Rebuilt on every render because spacers come and go. Remounting reads from `messages`,
   * which is already in memory — this never triggers a fetch.
   */
  private syncSpacerObserver(): void {
    if (!this.canObserve) {
      return;
    }
    const root = this.resolveScrollParent();
    if (!root) {
      this._spacerObserver?.disconnect();
      this._spacerObserver = undefined;
      this._observedSpacerKeys = '';
      return;
    }
    const spacers: Array<{ key: string; el: HTMLElement }> = [];
    this._renderedMessages.forEach((entry, key) => {
      if (entry.kind === 'spacer') {
        const el = entry.ref.rootNodes[0] as HTMLElement | undefined;
        if (el) {
          spacers.push({ key, el });
        }
      }
    });
    if (spacers.length === 0) {
      this._spacerObserver?.disconnect();
      this._spacerObserver = undefined;
      this._observedSpacerKeys = '';
      return;
    }

    // Rebuild ONLY when the spacer set actually changes.
    //
    // This runs every checked cycle, and a fresh IntersectionObserver delivers an initial
    // callback for everything it observes. Rebuilding unconditionally therefore re-fired
    // remountAround on every change-detection pass, which re-rendered, which triggered
    // another pass — the transcript visibly stuck, replaying the same region.
    const signature = spacers.map(s => s.key).sort().join('|');
    if (this._spacerObserver && signature === this._observedSpacerKeys) {
      return;
    }
    this._spacerObserver?.disconnect();
    this._observedSpacerKeys = signature;

    this._spacerObserver = new IntersectionObserver(
      entries => {
        const hit = entries.find(e => e.isIntersecting);
        if (!hit) {
          return;
        }
        // The range is computed from scroll position; a spacer coming into view just means
        // it is time to recompute. No key is threaded through, so there is no feedback loop.
        if (this.messages?.length) {
          this.updateMessages(this.messages);
        }
      },
      { root, threshold: 0.01 }
    );
    for (const s of spacers) {
      this._spacerObserver.observe(s.el);
    }
  }


  /** Stable render key for a timeline item — message ID, or a prefixed session key for session blocks. */
  private getTimelineKey(item: ConversationTimelineItem<MJConversationDetailEntity>): string {
    return item.Kind === 'session' ? this.getSessionKey(item.Group.SessionID) : this.getMessageKey(item.Detail);
  }

  /** Render key for a session block (case-insensitive on the session id; prefixed so it can't collide with message IDs). */
  private getSessionKey(sessionId: string): string {
    return `session:${NormalizeUUID(sessionId)}`;
  }

  /** The render key of the LAST normal message item in the timeline (drives `isLastMessage`), or null when none. */
  private findLastMessageKey(timeline: ConversationTimelineItem<MJConversationDetailEntity>[]): string | null {
    for (let i = timeline.length - 1; i >= 0; i--) {
      const item = timeline[i];
      if (item.Kind === 'message') {
        return this.getMessageKey(item.Detail);
      }
    }
    return null;
  }

  /** The render key of the last User message item in the timeline (the latest turn's user message), or null when none. */
  private findLastUserMessageKey(timeline: ConversationTimelineItem<MJConversationDetailEntity>[]): string | null {
    for (let i = timeline.length - 1; i >= 0; i--) {
      const item = timeline[i];
      if (item.Kind === 'message' && item.Detail.Role === 'User') {
        return this.getMessageKey(item.Detail);
      }
    }
    return null;
  }

  /**
   * Creates or updates the ONE timeline card a realtime session collapses to.
   * Click/Open on the card bubbles up via {@link realtimeSessionOpenRequested} so the
   * chat area can host the SESSION REVIEW overlay for it.
   */
  private renderSessionBlock(group: RealtimeSessionTimelineGroup, timelineIndex: number): void {
    const key = this.getSessionKey(group.SessionID);
    const meta = this.SessionMetaMap.get(NormalizeUUID(group.SessionID)) ?? null;
    const existing = this._renderedMessages.get(key);

    if (existing && existing.kind === 'realtime-session') {
      // Update existing card in place.
      const instance = existing.ref.instance;
      instance.Group = group;
      instance.Meta = meta;
      existing.ref.changeDetectorRef.markForCheck();
      return;
    }

    // Different kind at this key (e.g. mode changed) — drop the old entry, fall through to create.
    if (existing) {
      this.destroyRenderedEntry(existing);
      this._renderedMessages.delete(key);
    }

    const componentRef = this.MessageContainerRef.createComponent(
      RealtimeSessionTimelineCardComponent,
      { index: timelineIndex }
    );
    componentRef.instance.Group = group;
    componentRef.instance.Meta = meta;
    // The card says "You" on the viewer's own call and names the caller on anyone else's, which is
    // why it takes the viewer's id rather than their name.
    componentRef.instance.CurrentUserID = this.CurrentUser?.ID ?? null;
    const openSub = componentRef.instance.OpenRequested.subscribe((sessionId: string) => this.RealtimeSessionOpenRequested.emit(sessionId));
    this._renderedMessages.set(key, { kind: 'realtime-session', ref: componentRef, subs: [openSub] });
  }

  /**
   * Creates or updates one normal chat message item. Routes to the
   * consumer-projected `messageRenderer` slot template (EmbeddedViewRef path)
   * when present, otherwise falls back to the default `MessageItemComponent`
   * dynamic-component path. Both paths flow through the shared
   * `createRenderedEntry` / `updateMessageItemInstance` helpers.
   */
  private renderMessageItem(
    message: MJConversationDetailEntity,
    messages: MJConversationDetailEntity[],
    isLastMessage: boolean,
    isLatestTurn: boolean,
    timelineIndex: number
  ): void {
    const key = this.getMessageKey(message);
    // `index` is only used for the `isLastMessage` heuristic inside
    // updateMessageItemInstance — synthesize a value that produces the right
    // boolean (last index when `isLastMessage` is true, else 0 — any non-last
    // index works since it just affects that one comparison).
    const index = isLastMessage ? messages.length - 1 : 0;
    const useCustomRenderer = this.MessageRendererTemplate !== null;
    const existing = this._renderedMessages.get(key);

    if (existing && existing.kind === 'embedded' && useCustomRenderer) {
      // Update existing embedded view from messageRenderer slot
      existing.ref.context.$implicit = message;
      existing.ref.context.message = message;
      if (!existing.ref.destroyed) {
        existing.ref.markForCheck();
        existing.ref.detectChanges();
      }
      return;
    }
    if (existing && existing.kind === 'component' && !useCustomRenderer) {
      // Update existing MessageItemComponent in place
      this.updateMessageItemInstance(existing.ref, message, messages, index, isLatestTurn);
      return;
    }
    if (existing) {
      // Rendering kind changed (e.g. component↔embedded, or a session block was
      // overwritten with a message). Destroy + recreate.
      this.destroyRenderedEntry(existing);
      this._renderedMessages.delete(key);
    }

    this.createRenderedEntry(message, messages, index, isLatestTurn, key, useCustomRenderer, timelineIndex);
  }

  /**
   * Updates an existing `MessageItemComponent` in place — used on the default
   * (non-custom-renderer) path when a message's status / artifacts / agent-run /
   * etc. changes mid-stream.
   */
  private updateMessageItemInstance(
    ref: ComponentRef<MessageItemComponent>,
    message: MJConversationDetailEntity,
    messages: MJConversationDetailEntity[],
    index: number,
    isLatestTurn: boolean
  ): void {
    const instance = ref.instance;
    const previousMessage = instance.message;

    instance.Provider = this.Provider;
    instance.message = message;
    // Streaming ends with the message. It is deliberately NOT cleared on an in-progress full
    // render (an artifact landing mid-stream): that would snap the status cap back on for a frame.
    if (message.Status !== 'In-Progress') {
      instance.IsStreaming = false;
    }
    instance.allMessages = messages;
    instance.isProcessing = this.IsProcessing;
    instance.userAvatarMap = this.UserAvatarMap;
    instance.isLastMessage = (index === messages.length - 1);
    instance.IsLatestMessage = (index === messages.length - 1);
    instance.messageExtraTemplate = this.MessageExtraTemplate;
    this.applyMessageItemFeatureFlags(instance);

    instance.agentRun = this.AgentRunMap.get(message.ID) || null;
    instance.ratings = this.RatingsMap.get(message.ID);
    instance.attachments = this.AttachmentsMap.get(message.ID) || [];
    instance.Handoff = LookupHandoffByDetailId(this._handoffMap, message.ID);
    instance.HandedOffFrom = ResolveHandedOffFromForMessage(message, this._handoffMap);
    instance.ForkChips = this.chipsFor(message.ID);
    instance.ForkRail = this.railFor(message.ID);
    instance.ForkMarkerText = this.markerFor(message.ID);
    instance.InPlaceRole = this.inPlaceRoleFor(message.ID);
    this.applyRowTurnState(instance, isLatestTurn);

    // After the inputs above, for the same reason as the create path: this can force a
    // synchronous child pass, which would otherwise paint the previous refresh's agent run,
    // ratings and attachments.
    this.applyArtifactsToInstance(instance, message.ID, ref.changeDetectorRef);

    // Status or in-place entity mutations (e.g. message.Load() in handleMessageCompletion)
    // require explicit detectChanges on the dynamically created MessageItemComponent child.
    if (previousMessage && previousMessage.Status !== message.Status) {
      ref.changeDetectorRef.markForCheck();
    }
    if (!this.isViewDestroyed(ref.changeDetectorRef)) {
      ref.changeDetectorRef.detectChanges();
    }
  }

  /** Pushes updated handoff cards and target provenance onto already-rendered message items. */
  private applyHandoffs(): void {
    for (const entry of this._renderedMessages.values()) {
      if (entry.kind !== 'component') {
        continue;
      }
      const instance = entry.ref.instance;
      const msg = instance.message;
      if (!msg?.ID) {
        continue;
      }
      const nextHandoff = LookupHandoffByDetailId(this._handoffMap, msg.ID);
      const nextHandedOffFrom = ResolveHandedOffFromForMessage(msg, this._handoffMap);
      if (instance.Handoff !== nextHandoff || instance.HandedOffFrom !== nextHandedOffFrom) {
        instance.Handoff = nextHandoff;
        instance.HandedOffFrom = nextHandedOffFrom;
        if (!this.isViewDestroyed(entry.ref.changeDetectorRef)) {
          entry.ref.changeDetectorRef.detectChanges();
        }
      }
    }
  }

  /** Sets a row's latest-turn flag and its edit state. */
  private applyRowTurnState(instance: MessageItemComponent, isLatestTurn: boolean): void {
    instance.IsLatestTurn = isLatestTurn;
    instance.EditOpenElsewhere = this.editOpenElsewhere(instance.message.ID);
    instance.PendingReplace = this.pendingReplaceFor(instance.message.ID);
  }

  /**
   * Forward the host-level per-message feature gates onto a MessageItemComponent
   * instance. These are static host config (not per-message data), so the same
   * values apply to every message; applied on both the create and in-place-update
   * paths so a mid-session rebind stays consistent.
   */
  private applyMessageItemFeatureFlags(instance: MessageItemComponent): void {
    instance.showAgentRunDetails = this.ShowAgentRunDetails;
    instance.showReactions = this.ShowReactions;
    instance.showMessageRating = this.ShowMessageRating;
    instance.ShowCitedSources = this.ShowCitedSources;
    instance.EnableInlineCitations = this.EnableInlineCitations;
    instance.CitationTransform = this.CitationTransform;
    instance.CitedSourcesTemplate = this.CitedSourcesTemplate;
    instance.CitedSourcePillTemplate = this.CitedSourcePillTemplate;
    instance.allowPinning = this.AllowPinning;
    instance.allowMessageEdit = this.AllowMessageEdit;
    instance.allowMessageDelete = this.AllowMessageDelete;
    instance.ReadOnly = this.ReadOnly;
    instance.AllowStopRun = this.AllowStopRun;
    instance.InFlightCount = this.InFlightCount;
    // `message` is set after the flags on the create path (and absent in prototype-built specs).
    instance.StopAllowed = instance.message ? this.stopAllowedFor(instance.message.ID) : true;
    instance.OpenLinksInNewTab = this.OpenLinksInNewTab;
    instance.CanFork = this.CanFork;
    instance.assistantDisplayName = this.AssistantDisplayName;
    instance.assistantAvatarUrl = this.AssistantAvatarUrl;
  }

  /**
   * Creates a new rendered entry — either a `MessageItemComponent` (default path)
   * or an `EmbeddedViewRef` from the consumer's `messageRenderer` slot template.
   * Stores the entry in `_renderedMessages` and stamps a back-reference on the
   * message entity.
   */
  private createRenderedEntry(
    message: MJConversationDetailEntity,
    messages: MJConversationDetailEntity[],
    index: number,
    isLatestTurn: boolean,
    key: string,
    useCustomRenderer: boolean,
    timelineIndex: number
  ): void {
    if (useCustomRenderer && this.MessageRendererTemplate) {
      // The slot directive carries TemplateRef<unknown>; assert the contract here
      // (consumers' `let-message` bindings consume the message context shape below).
      const template = this.MessageRendererTemplate as TemplateRef<MessageRendererContext>;
      const viewRef = this.MessageContainerRef.createEmbeddedView<MessageRendererContext>(
        template,
        { $implicit: message, message },
        { index: timelineIndex }
      );
      this._renderedMessages.set(key, { kind: 'embedded', ref: viewRef });
      // Stamp back-ref for parity with the component path.
      (message as unknown as { _viewRef?: EmbeddedViewRef<MessageRendererContext> })._viewRef = viewRef;
      // Run an immediate check on the embedded view so templates declared in OnPush hosts
      // paint synchronously on initial load, conversation switch, and newly sent messages.
      if (!viewRef.destroyed) {
        viewRef.detectChanges();
      }
      return;
    }

    const componentRef = this.MessageContainerRef.createComponent(MessageItemComponent, { index: timelineIndex });
    const instance = componentRef.instance;

    instance.Provider = this.Provider;
    instance.message = message;
    instance.conversation = this.Conversation;
    instance.currentUser = this.CurrentUser;
    instance.allMessages = messages;
    instance.isProcessing = this.IsProcessing;
    instance.userAvatarMap = this.UserAvatarMap;
    instance.isLastMessage = (index === messages.length - 1);
    instance.IsLatestMessage = (index === messages.length - 1);
    instance.messageExtraTemplate = this.MessageExtraTemplate;
    this.applyMessageItemFeatureFlags(instance);

    instance.agentRun = this.AgentRunMap.get(message.ID) || null;
    instance.ratings = this.RatingsMap.get(message.ID);
    instance.attachments = this.AttachmentsMap.get(message.ID) || [];
    instance.Handoff = LookupHandoffByDetailId(this._handoffMap, message.ID);
    instance.HandedOffFrom = ResolveHandedOffFromForMessage(message, this._handoffMap);
    instance.ForkChips = this.chipsFor(message.ID);
    instance.ForkRail = this.railFor(message.ID);
    instance.ForkMarkerText = this.markerFor(message.ID);
    instance.InPlaceRole = this.inPlaceRoleFor(message.ID);
    this.applyRowTurnState(instance, isLatestTurn);
    const subs: Subscription[] = [
      instance.EditingChanged.subscribe((open: boolean) => this.onRowEditingChanged(instance.message.ID, open)),
      instance.EditResendRequested.subscribe((e) => this.EditResendRequested.emit(e)),
      instance.ForkOpenRequested.subscribe((e: ForkChipOpenRequest) => this.ForkOpenRequested.emit(e)),
      instance.ForkRequested.subscribe((m: MJConversationDetailEntity) => this.ForkRequested.emit(m)),
      instance.ResendInPlaceRequested.subscribe((m: MJConversationDetailEntity) => this.ResendInPlaceRequested.emit(m)),
      instance.editClicked.subscribe((msg: MJConversationDetailEntity) => this.EditMessage.emit(msg)),
      instance.deleteClicked.subscribe((msg: MJConversationDetailEntity) => this.DeleteMessage.emit(msg)),
      instance.RegenerateRequested.subscribe((msg: MJConversationDetailEntity) => {
        this.RegenerateRequested.emit(msg);
        this.RetryMessage.emit(msg);
      }),
      instance.BeforeStopClicked.subscribe((e: BeforeStopClickedEventArgs) => this.BeforeStopClicked.emit(e)),
      instance.StopRequested.subscribe((msg: MJConversationDetailEntity) => this.StopMessage.emit(msg)),
      instance.testFeedbackClicked.subscribe((msg: MJConversationDetailEntity) => this.TestFeedbackMessage.emit(msg)),
      instance.artifactClicked.subscribe((data: {artifactId: string; versionId?: string}) => this.ArtifactClicked.emit(data)),
      instance.messageEdited.subscribe((msg: MJConversationDetailEntity) => this.MessageEdited.emit(msg)),
      instance.openEntityRecord.subscribe((data: {entityName: string; compositeKey: CompositeKey}) => this.OpenEntityRecord.emit(data)),
      instance.OpenApp.subscribe((data: OpenAppNavigationEvent) => this.OpenApp.emit(data)),
      instance.ConfigureAgentBindings.subscribe((data: AgentPreviewActionEvent) => this.ConfigureAgentBindings.emit(data)),
      instance.suggestedResponseSelected.subscribe((data: {text: string; customInput?: string}) => this.SuggestedResponseSelected.emit(data)),
      instance.attachmentClicked.subscribe((attachment: MessageAttachment) => this.AttachmentClicked.emit(attachment)),
      instance.diagnosticRequested.subscribe((messageId: string) => this.DiagnosticRequested.emit(messageId)),
      instance.LivenessCheckRequested.subscribe((messageId: string) => this.LivenessCheckRequested.emit(messageId)),
      instance.messagePinToggled.subscribe((msg: MJConversationDetailEntity) => this.MessagePinToggled.emit(msg)),
      instance.beforeResponseFormSubmitted.subscribe((e: BeforeResponseFormSubmittedEventArgs) => this.BeforeResponseFormSubmitted.emit(e)),
      instance.afterResponseFormSubmitted.subscribe((e: AfterResponseFormSubmittedEventArgs) => this.AfterResponseFormSubmitted.emit(e)),
      instance.TaskGraphPanelRequested.subscribe((data: { parentTaskId: string; workflowTitle: string; workflowName?: string; isRunning?: boolean }) => this.TaskGraphPanelRequested.emit(data)),
      instance.ScrollToMessageRequested.subscribe((messageId: string) => this.ScrollToMessageRequested.emit(messageId)),
    ];

    if (instance.artifactActionPerformed) {
      subs.push(
        instance.artifactActionPerformed.subscribe((data: {action: string; artifactId: string}) => {
          // Parent can handle artifact actions (save, fork, history, share)
          console.log('Artifact action:', data);
        })
      );
    }

    // LAST, deliberately. It publishes the pending-artifact list and forces the child's first
    // change-detection pass, which runs ngOnInit/ngAfterViewInit — so agentRun, ratings,
    // attachments and every output subscription above must already be in place. Called earlier,
    // ngAfterViewInit saw agentRun === null and never started the run-duration timer, and the
    // first paint showed the rating control on an already-rated message.
    this.applyArtifactsToInstance(instance, message.ID, componentRef.changeDetectorRef);

    this._renderedMessages.set(key, { kind: 'component', ref: componentRef, subs });
    // Preserve the existing back-ref pattern from the skip-chat performance design.
    (message as unknown as { _componentRef?: ComponentRef<MessageItemComponent> })._componentRef = componentRef;
  }

  /**
   * Resolves the DISTINCT artifacts for a message (one entry per artifactId at its
   * latest version), lazy-loads them all, and applies them to the rendered
   * message-item. Loads in the background so the UI never blocks.
   *
   * WHY WE SURFACE THEM ALL (design rationale — see PR discussion w/ Pranav & Ethan):
   * A single message can legitimately carry more than one DISTINCT artifact — e.g. a
   * research report PLUS a *standalone* generated infographic. This is deliberately
   * NOT in conflict with the server-side consolidation in AgentRunner
   * (Pranav, 5664b86: "keep the report's embedded image in the report, not as a
   * duplicate artifact"): that logic only suppresses media that is *embedded inline*
   * (base64) in another artifact's payload — a true duplicate. Genuinely standalone
   * sibling artifacts (the report uses SVG charts; the infographic is a separate JPEG)
   * are correctly kept as separate artifacts, and the UI must show every one of them.
   *
   * The earlier `artifactList[length - 1]` ("show only the most recent") approach
   * (EL-BC, 95492622) assumed consolidation always left exactly one artifact per
   * message; when it legitimately leaves two, that silently hid the report behind the
   * image. Grouping by artifactId (latest version each) shows all distinct artifacts
   * while still collapsing multiple *versions* of the same artifact to one card.
   */
  private applyArtifactsToInstance(
    instance: MessageItemComponent,
    messageId: string,
    childCdRef: ChangeDetectorRef
  ): void {
    const infos = this.resolveDistinctArtifacts(messageId);
    // Advanced on EVERY path, the clear included: a load that settles later compares against this,
    // and a stale response must not repaint an artifact the map has since dropped.
    const generation = (this.artifactLoadGeneration.get(instance) ?? 0) + 1;
    this.artifactLoadGeneration.set(instance, generation);

    // Only artifacts that still need a round trip. LazyArtifactInfo.isLoaded answers exactly this,
    // so an artifact already in hand is never announced — announcing everything and filtering
    // downstream re-flashed a placeholder above a rendered card once a second.
    const pending = infos.filter(info => !info.isLoaded);
    const dirty = this.publishPendingArtifacts(instance, infos.length === 0, pending);

    // zone.js 0.15: the parent's detectChanges does not reach a dynamically created child.
    if (dirty && !this.isViewDestroyed(childCdRef)) {
      childCdRef.detectChanges();
    }
    if (infos.length > 0) {
      void this.loadArtifactsInto(instance, infos, generation, childCdRef);
    }
  }

  /**
   * Publishes what the message should show right now, returning whether anything changed.
   * Clearing is the branch with something to erase, so it counts as dirty whenever the message
   * previously had a card or a placeholder.
   */
  private publishPendingArtifacts(
    instance: MessageItemComponent,
    clear: boolean,
    pending: readonly MessagePendingArtifactRef[]
  ): boolean {
    if (clear) {
      const hadSomething = instance.hasArtifact || instance.pendingArtifacts.length > 0;
      instance.artifacts = [];
      instance.artifact = undefined;
      instance.artifactVersion = undefined;
      instance.pendingArtifacts = [];
      return hadSomething;
    }
    const changed =
      instance.pendingArtifacts.length !== pending.length ||
      pending.some((p, i) => instance.pendingArtifacts[i]?.artifactId !== p.artifactId);
    instance.pendingArtifacts = pending;
    return changed;
  }

  /**
   * Loads the artifact and version rows, then hands them to the message — unless a newer refresh
   * has taken over or the view is gone (scrolled out of the timeline, conversation switched), in
   * which case the result is dropped: detectChanges on a destroyed view throws.
   */
  private async loadArtifactsInto(
    instance: MessageItemComponent,
    infos: readonly LazyArtifactInfo[],
    generation: number,
    childCdRef: ChangeDetectorRef
  ): Promise<void> {
    let refs: MessageArtifactRef[] = [];
    try {
      refs = await Promise.all(
        infos.map(info =>
          Promise.all([info.getArtifact(), info.getVersion()]).then(([artifact, version]) => ({ artifact, version }))
        )
      );
    } catch (err) {
      // Fall through with no refs: the placeholders still have to clear, or the message keeps a
      // permanent loading row.
      console.error('Failed to lazy-load artifacts:', err);
    }
    if (this.artifactLoadGeneration.get(instance) !== generation || this.isViewDestroyed(childCdRef)) {
      return;
    }
    if (refs.length > 0) {
      instance.artifacts = refs;
      // Keep the legacy single inputs pointed at the first entry for back-compat.
      instance.artifact = refs[0]?.artifact;
      instance.artifactVersion = refs[0]?.version;
    }
    instance.pendingArtifacts = [];
    childCdRef.detectChanges();
    this.cdRef.detectChanges();
  }

  /** Has this child view been destroyed? `ViewRef` declares `destroyed` non-optionally. */
  private isViewDestroyed(ref: ChangeDetectorRef): boolean {
    return (ref as ViewRef).destroyed;
  }

  /**
   * Cross-message deduplicated artifact map rebuilt on every `updateMessages` pass.
   * Suppresses legacy repeated links to an already-displayed artifact version on later turns.
   */
  private dedupedArtifactMap: UUIDMap<LazyArtifactInfo[]> | null = null;

  /**
   * Groups a message's artifact list by artifactId, keeping the highest version of
   * each, while omitting unchanged artifact versions already rendered on an earlier message.
   */
  private resolveDistinctArtifacts(messageId: string): LazyArtifactInfo[] {
    if (this.dedupedArtifactMap) {
      return this.dedupedArtifactMap.Get(messageId) ?? [];
    }
    const list = this.ArtifactMap.get(messageId);
    if (!list || list.length === 0) {
      return [];
    }
    return SelectDistinctLatestArtifacts(list);
  }

  /**
   * Generates a unique key for a message
   * Uses ID if available, otherwise uses a temporary key
   */
  private getMessageKey(message: MJConversationDetailEntity): string {
    return message.ID && message.ID.length > 0
      ? message.ID
      : `temp_${message.__mj_CreatedAt?.getTime() || Date.now()}`;
  }

  /**
   * Determines whether to show the date filter dropdown
   * Only show if conversation is long and spans multiple days
   */
  private updateDateFilterVisibility(): void {
    // `messages` is the loaded WINDOW, not the conversation. The 20-message / 3-day heuristic
    // below reads it as if it were full history, so under windowing a long multi-week thread
    // opens with ~10 items, fails the length check, and never offers date navigation at all —
    // the one case where it is most useful. `HasMoreAbove` is the only windowing-safe signal
    // that more conversation exists above, so it short-circuits the heuristic.
    if (this.HasMoreAbove) {
      this.ShouldShowDateFilter = true;
      return;
    }
    if (!this.messages || this.messages.length < 20) {
      this.ShouldShowDateFilter = false;
      return;
    }

    // Check if messages span more than 2 days
    const dates = this.messages
      .map(m => m.__mj_CreatedAt)
      .filter(d => d != null)
      .map(d => new Date(d!).setHours(0, 0, 0, 0));

    if (dates.length === 0) {
      this.ShouldShowDateFilter = false;
      return;
    }

    const uniqueDates = new Set(dates);
    const daySpan = uniqueDates.size;

    // Show filter if conversation has 20+ messages and spans 3+ days
    this.ShouldShowDateFilter = daySpan >= 3;
  }

  /**
   * Scrolls the message list to the bottom
   */
  private scrollToBottom(): void {
    if (this.ScrollContainer && this.ScrollContainer.nativeElement) {
      Promise.resolve().then(() => {
        const element = this.ScrollContainer.nativeElement;
        element.scrollTop = element.scrollHeight;
      });
    }
  }

  /**
   * Removes a message from the rendered list
   * Called externally when a message is deleted
   */
  public RemoveMessage(message: MJConversationDetailEntity): void {
    const key = this.getMessageKey(message);
    const entry = this._renderedMessages.get(key);
    if (entry) {
      this.destroyRenderedEntry(entry);
      this._renderedMessages.delete(key);
    }
  }

  /** @deprecated Use {@link RemoveMessage}. */
  public removeMessage(message: MJConversationDetailEntity): void {
    return this.RemoveMessage(message);
  }
}