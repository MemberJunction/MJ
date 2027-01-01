import {
  Component,
  Input,
  Output,
  EventEmitter,
  ChangeDetectorRef,
  OnDestroy,
  AfterViewInit,
  OnInit,
  OnChanges,
  SimpleChanges,
  DoCheck,
  Optional,
  TemplateRef,
  ViewChild,
  ElementRef
} from '@angular/core';
import { MJConversationDetailEntity, MJConversationEntity, MJArtifactEntity, MJArtifactVersionEntity, MJTaskEntity, MJAISkillEntity, RatingJSON, UserInfoEngine } from '@memberjunction/core-entities';
import { UserInfo, RunView, CompositeKey, KeyValuePair } from '@memberjunction/core';
import { BaseAngularComponent, HasActionableCommandRenderer } from '@memberjunction/ng-base-types';
import type { BindingRequestCardModel } from '@memberjunction/connected-accounts-core';
import type { ActionableCommandContinueEvent, ActionableCommandManageDrawerEvent } from './actionable-command-host.component';
import { AIEngineBase } from '@memberjunction/ai-engine-base';
import {
  AgentResponseForm,
  FormQuestion,
  ChoiceQuestionType,
  ActionableCommand,
  AutomaticCommand,
  OpenResourceCommand,
  ConversationUtility,
  IsApprovalResponseForm,
  MJAIAgentRunEntityExtended,
  GetCachedMessageCitations,
  type FormResponseContent,
  type MessageCitation,
  type MentionContent
} from '@memberjunction/ai-core-plus';
// In-app link token scanning (app chips, code ranges) — the shared, UI-agnostic single source of
// truth also used by form fields, comments, tasks and MobileApp.
import {
  FindMarkdownCodeRanges,
  IsIndexInCodeRange,
  NormalizeAppNavPayload,
  SanitizeAppNavParams,
  ScanWikiAppNavTokens,
  ExcludeByUUIDs,
  IsValidUUID,
  UUIDsEqual,
  UUIDSet,
  type AppNavChipPayload
} from '@memberjunction/global';
import type { OpenAppNavigationEvent } from '../../models/app-navigation-event';
import type { AgentApprovalCardResult } from './agent-approval-card.component';
import type { IMJChatCitedSourcesContext, MJChatCitationTransform } from '../slots/slot-interfaces';
import { FormResponseUtils } from '@memberjunction/ng-forms';
import { MentionParserService } from '../../services/mention-parser.service';
import { FormatAgentFailureForDisplay } from '../../utils/agent-failure-display';
import { SavePinState } from '../../utils/pin-state';
import { PlanModePreference } from '../../utils/plan-mode-preference';
import { MarkdownService, type ImageClickedEventArgs } from '@memberjunction/ng-markdown';
import { MentionAutocompleteService } from '../../services/mention-autocomplete.service';
import { UICommandHandlerService } from '../../services/ui-command-handler.service';
import type { ActionableCommandExecutionState } from './actionable-commands.component';
import { ConversationAgentService } from '../../services/conversation-agent.service';
import {
  BeforeResponseFormSubmittedEventArgs,
  AfterResponseFormSubmittedEventArgs,
  BeforeStopClickedEventArgs,
} from '../../events/chat-events';
import { Subscription } from 'rxjs';
import { ConversationsRuntime } from '@memberjunction/conversations-runtime';
import { ResolveSkillChipColors } from '@memberjunction/ng-composer';
import { BadgeTextForAttachment } from '../../util/attachment-badge';
import { EMPTY_FORK_CHIPS, ForkChipAriaLabel, ForkChipIcon, ForkChipOpenRequestOf, type ForkChipOpenRequest, type MessageForkChip } from '../../utils/conversation-forks';
import { ResolveMessageSourceBadge, type MessageSourceBadge } from '../../utils/home-thread-filters';
import { MJNotificationService } from '@memberjunction/ng-notifications';
import {
  AgentAccentVar,
  type MessageHandoffInfo,
  type MessageHandedOffFromInfo,
} from './agent-handoff-card.component';
import { AgentPreviewPopoverService } from '../agent/agent-preview-popover.service';
import {
  AGENT_PREVIEW_FOCUS_OPEN_DELAY_MS,
  AGENT_PREVIEW_HOVER_OPEN_DELAY_MS,
  type AgentPreviewActionEvent,
} from '../agent/agent-preview-popover.model';

/** How a saved edit of a message is applied: as a new fork, in place with a rerun of its turn, or in place only. */
export type MessageEditMode = 'Fork' | 'Resend' | 'Save';

/**
 * Represents an attachment on a message for display
 */
/**
 * How much the displayed progress can still be trusted for an in-flight run.
 *
 * - `live` — the server is heart-beating; the timer means what it says.
 * - `checking` — nothing has been heard for a while and the client is re-reading durable state.
 * - `stalled` — silent long enough that the server's own watchdog will force-fail the run.
 */
export type MessageLivenessState = 'live' | 'checking' | 'stalled';

/**
 * Silence after which an in-flight run is no longer presented as healthy. Three missed heartbeats
 * (`AgentRunWatchdogConfig.heartbeatIntervalMs` is 30s), so ordinary jitter never trips it.
 */
/**
 * How long the Stop control stays in its "Stopping…" state before it is offered again. The
 * server's cancellation poll runs every few seconds, so a stop that has not landed by now
 * most likely did not take.
 */
export const STOP_RETRY_AFTER_MS = 15_000;

export const LIVENESS_CHECKING_MS = 90_000;

/**
 * Silence after which the run is presented as stalled. Matches the watchdog's
 * `staleThresholdMinutes`, which is the point the server force-fails the run — so the UI stops
 * claiming progress exactly when the server stops believing in it.
 */
export const LIVENESS_STALLED_MS = 5 * 60_000;

/** Minimum gap between re-check requests from one message. The pill re-evaluates every second. */
export const LIVENESS_RECHECK_THROTTLE_MS = 30_000;

export interface MessageAttachment {
  id: string;
  type: 'Image' | 'Video' | 'Audio' | 'Document';
  mimeType: string;
  fileName: string | null;
  sizeBytes: number;
  width?: number;
  height?: number;
  thumbnailUrl?: string;
  contentUrl?: string;
  /** Source of the attachment: 'upload' for chat uploads, 'artifact' for artifact picker */
  source?: 'upload' | 'artifact';
  /** For source='artifact': the underlying MJArtifact.ID so clicks can open the viewer. */
  artifactId?: string;
  /** For source='artifact': the underlying MJArtifactVersion.ID. */
  artifactVersionId?: string;
  /** For source='artifact': resolved MJArtifactType.Name, e.g. "Data Snapshot". Drives the type badge. */
  artifactTypeName?: string;
}

/**
 * A fully-loaded artifact + its version to render as a card under a message.
 * A single message can carry more than one DISTINCT artifact (e.g. a research
 * report plus a standalone generated infographic), so the message renders an
 * array of these — one card each.
 */
export interface MessageArtifactRef {
  artifact: MJArtifactEntity;
  version: MJArtifactVersionEntity;
}

/**
 * An artifact known to be attached to a message whose entity rows are still loading.
 *
 * These fields all come off `LazyArtifactInfo`, which the conversation query populates
 * synchronously — only the artifact and version ENTITIES are lazy, because a version's `Content`
 * can be arbitrarily large. Carrying the display data rather than a bare count means the
 * placeholder can name what is arriving and match its final styling.
 */
export interface MessagePendingArtifactRef {
  artifactId: string;
  artifactName: string;
  visibility: string;
}

const ARTIFACT_RESOURCE_TYPES = new Set(['artifact', 'file']);
const FALLBACK_ARTIFACT_RESOURCE_TYPES = new Set(['report', 'dashboard']);

function matchesAttachedArtifactTarget(
  rawResourceId: string | undefined,
  artifacts: readonly MessageArtifactRef[],
  pendingArtifacts: readonly MessagePendingArtifactRef[],
  suppressNonUuidPlaceholder: boolean
): boolean {
  const trimmed = rawResourceId?.trim();
  if (!trimmed) {
    return true;
  }
  const normalizedName = trimmed.toLowerCase();
  for (const ref of artifacts) {
    if (
      UUIDsEqual(ref.artifact.ID, trimmed) ||
      UUIDsEqual(ref.version.ID, trimmed) ||
      ref.artifact.Name?.trim().toLowerCase() === normalizedName ||
      ref.version.Name?.trim().toLowerCase() === normalizedName
    ) {
      return true;
    }
  }
  for (const pending of pendingArtifacts) {
    if (
      UUIDsEqual(pending.artifactId, trimmed) ||
      pending.artifactName?.trim().toLowerCase() === normalizedName
    ) {
      return true;
    }
  }
  return suppressNonUuidPlaceholder && !IsValidUUID(trimmed);
}

/**
 * Filters out redundant `open:resource` actionable commands when the message already displays
 * inline artifact card(s), preventing duplicate "Open Document" buttons underneath artifact cards
 * while keeping valid navigation links to real dashboards, queries, views, records, and external URLs.
 */
export function FilterRedundantArtifactCommands(
  commands: readonly ActionableCommand[],
  artifacts: readonly MessageArtifactRef[],
  pendingArtifacts: readonly MessagePendingArtifactRef[] = []
): ActionableCommand[] {
  if (commands.length === 0) {
    return [];
  }
  const hasAttachedArtifacts = artifacts.length > 0 || pendingArtifacts.length > 0;
  if (!hasAttachedArtifacts) {
    return commands.slice();
  }
  return commands.filter((cmd) => {
    if (cmd.type !== 'open:resource') {
      return true;
    }
    const resourceCmd = cmd as OpenResourceCommand;
    const rt = (resourceCmd.resourceType ?? '').trim().toLowerCase();
    if (ARTIFACT_RESOURCE_TYPES.has(rt)) {
      return !matchesAttachedArtifactTarget(resourceCmd.resourceId, artifacts, pendingArtifacts, true);
    }
    if (FALLBACK_ARTIFACT_RESOURCE_TYPES.has(rt)) {
      return !matchesAttachedArtifactTarget(resourceCmd.resourceId, artifacts, pendingArtifacts, false);
    }
    return true;
  });
}

/** Shared empty result so the placeholder getter allocates nothing once loading has finished. */
const NO_PENDING_ARTIFACTS: readonly MessagePendingArtifactRef[] = Object.freeze([]);

/**
 * Component for displaying a single message in a conversation
 * Follows the dynamic rendering pattern from skip-chat for optimal performance
 * This component is created dynamically via ViewContainerRef.createComponent()
 */
@Component({
  standalone: false,
  selector: 'mj-conversation-message-item',
  templateUrl: './message-item.component.html',
  styleUrls: [
    './message-row.css',
    './message-item.component.css',
    '../../styles/custom-agent-icons.css'
  ]
})
export class MessageItemComponent extends BaseAngularComponent implements OnInit, AfterViewInit, OnDestroy, OnChanges, DoCheck {
  @Input() public message!: MJConversationDetailEntity;
  @Input() public Conversation!: MJConversationEntity | null;

  /** @deprecated Use {@link Conversation}. */
  @Input() public set conversation(value: MJConversationEntity | null) {
    this.Conversation = value;
  }
  /** @deprecated Use {@link Conversation}. */
  public get conversation(): MJConversationEntity | null {
    return this.Conversation;
  }
  @Input() public CurrentUser!: UserInfo;

  /** @deprecated Use {@link CurrentUser}. */
  @Input() public set currentUser(value: UserInfo) {
    this.CurrentUser = value;
  }
  /** @deprecated Use {@link CurrentUser}. */
  public get currentUser(): UserInfo {
    return this.CurrentUser;
  }
  @Input() public AllMessages!: MJConversationDetailEntity[];

  /** @deprecated Use {@link AllMessages}. */
  @Input() public set allMessages(value: MJConversationDetailEntity[]) {
    this.AllMessages = value;
  }
  /** @deprecated Use {@link AllMessages}. */
  public get allMessages(): MJConversationDetailEntity[] {
    return this.AllMessages;
  }

  /**
   * The chips under this message: the forks placed under it and, on a fork's first own message, the
   * fork's alternatives (an original chip and the other forks of the replaced message). Set by the message list.
   */
  @Input() public ForkChips: readonly MessageForkChip[] = EMPTY_FORK_CHIPS;

  /** A chip was clicked: the host opens that fork, or for an original chip, its view at the replaced message. */
  @Output() public ForkOpenRequested = new EventEmitter<ForkChipOpenRequest>();

  /** The rail a fork view draws this row on: 'Inherited' (faded, dashed) or 'Own' (solid); null in Main. Set by the message list. */
  @Input() public ForkRail: 'Inherited' | 'Own' | null = null;

  /** The fork marker shown under this row (the last inherited row of a fork view); null for none. Set by the message list. */
  @Input() public ForkMarkerText: string | null = null;

  /** True when the person may start forks; false hides "Fork from here", and Edit and Regenerate then work in place ({@link EditMode}, {@link InPlaceRole}). Set by the message list. */
  @Input() public CanFork = true;

  /** The row's role in the latest turn when forking is off: its user message ('User') or its answer ('Answer'); null otherwise. Set by the message list. */
  @Input() public InPlaceRole: 'User' | 'Answer' | null = null;

  /** Asks the host to rerun this user message's turn in place, after "Save and resend" saved the new text. */
  @Output() public ResendInPlaceRequested = new EventEmitter<MJConversationDetailEntity>();

  /** True for the latest user message and the last message of the view; their actions show labels. Set by the message list. */
  @Input() public IsLatestTurn = false;

  /** True while another message of the view is being edited; this row's footer then hides. Set by the message list. */
  @Input() public EditOpenElsewhere = false;

  /** True for the answer that "Save and resend" will replace while that edit is open; the row dims. Set by the message list. */
  @Input() public PendingReplace = false;

  /** Emits true when this row's inline editor opens and false when it closes. */
  @Output() public EditingChanged = new EventEmitter<boolean>();

  /** Outgoing agent handoff card metadata attached to this source AI message. */
  @Input() public Handoff: MessageHandoffInfo | null = null;

  /** Incoming agent handoff provenance attached to this target AI message. */
  @Input() public HandedOffFrom: MessageHandedOffFromInfo | null = null;

  /** CSS custom property reference for the target agent's accent color on a handed-off target message. */
  public get TargetAccentVar(): string {
    if (!this.HandedOffFrom) {
      return 'var(--mj-brand-primary)';
    }
    return AgentAccentVar(this.message?.AgentID ?? this.HandedOffFrom.TargetAgent.ID);
  }

  /** CSS custom property reference for the source agent's accent color on a handed-off target message. */
  public get HandedOffFromAccentVar(): string {
    if (!this.HandedOffFrom) {
      return 'var(--mj-brand-primary)';
    }
    return AgentAccentVar(this.HandedOffFrom.SourceAgent.ID);
  }

  /**
   * True when this message is a handed-off target AI message that has not yet produced
   * its first streamed token (still in its initial placeholder state).
   */
  public get IsHandedOffTargetJoining(): boolean {
    if (!this.HandedOffFrom || !this.IsInProgressAIMessage) {
      return false;
    }
    const raw = (this.message?.Message ?? '').trim();
    return raw.length === 0 || raw === '⏳ Starting...';
  }

  /** True when this source message handed off to a target agent (and did not fail). */
  public get IsSourceTransferred(): boolean {
    return Boolean(this.Handoff) && this.Handoff?.Status !== 'Failed';
  }

  /**
   * How a saved edit is applied: 'Fork' while the person may fork; with forking off, 'Resend' on the
   * latest user message and 'Save' on an earlier one; null on an inherited row of a fork view (the row
   * belongs to the parent path, so Fork from here is offered there instead).
   */
  public get EditMode(): MessageEditMode | null {
    if (this.ForkRail === 'Inherited') {
      return null;
    }
    if (this.CanFork !== false) {
      return 'Fork';
    }
    return (this.InPlaceRole ?? null) === 'User' ? 'Resend' : 'Save';
  }

  /** The label of the edit's save button. */
  public get EditSaveLabel(): string {
    switch (this.EditMode) {
      case 'Resend':
        return 'Save and resend';
      case 'Save':
        return 'Save';
      default:
        return 'Save as fork';
    }
  }

  /** The icon of the edit's save button. */
  public get EditSaveIcon(): string {
    switch (this.EditMode) {
      case 'Resend':
        return 'fa-solid fa-rotate-left';
      case 'Save':
        return 'fa-solid fa-check';
      default:
        return 'fa-solid fa-code-branch';
    }
  }

  /** The keyboard hint under the editor. */
  public get EditHint(): string {
    switch (this.EditMode) {
      case 'Resend':
        return 'Enter saves and resends, Shift+Enter for a new line, Escape cancels';
      case 'Save':
        return 'Enter saves, Shift+Enter for a new line, Escape cancels';
      default:
        return 'Enter saves as a fork, Shift+Enter for a new line, Escape cancels';
    }
  }

  /** The note on the editor's button row: what the save does to the conversation; null for a plain Save. */
  public get EditNote(): string | null {
    switch (this.EditMode) {
      case 'Resend':
        return 'The current answer will be replaced.';
      case 'Save':
        return null;
      default:
        return 'The original message stays here.';
    }
  }

  /** The tooltip of the Regenerate button. */
  public get RegenerateTitle(): string {
    return this.CanFork !== false ? 'Regenerate as a fork' : 'Regenerate';
  }

  /** The icon of a chip (see {@link ForkChipIcon}). */
  public ChipIcon(chip: MessageForkChip): string {
    return ForkChipIcon(chip);
  }

  /** The aria-label of a chip (see {@link ForkChipAriaLabel}). */
  public ChipAriaLabel(chip: MessageForkChip): string {
    return ForkChipAriaLabel(chip);
  }

  /** Opens the chip's fork, or the original chip's view at the replaced message; the click does not reach the message bubble. */
  public OnForkChipClick(chip: MessageForkChip, event: Event): void {
    event.stopPropagation();
    this.ForkOpenRequested.emit(ForkChipOpenRequestOf(chip));
  }

  @Input() public IsProcessing: boolean = false;

  /**
   * Set by the list while this in-progress bubble shows streamed reply text rather than a status
   * line. Rendered as the `streaming` class, which the stylesheet uses to lift the status cap.
   */
  @Input() public IsStreaming: boolean = false;
  /** @deprecated Use {@link IsProcessing}. */
  @Input() public set isProcessing(value: boolean) {
    this.IsProcessing = value;
  }
  /** @deprecated Use {@link IsProcessing}. */
  public get isProcessing(): boolean {
    return this.IsProcessing;
  }
  @Input() public Artifact?: MJArtifactEntity;

  /** @deprecated Use {@link Artifact}. */
  @Input() public set artifact(value: MJArtifactEntity | undefined) {
    this.Artifact = value;
  }
  /** @deprecated Use {@link Artifact}. */
  public get artifact(): MJArtifactEntity | undefined {
    return this.Artifact;
  }
  @Input() public artifactVersion?: MJArtifactVersionEntity;
  /**
   * All distinct artifacts attached to this message, each at its latest version.
   * Preferred over the single `artifact`/`artifactVersion` inputs above (which are
   * retained for backward compatibility and kept pointed at the first entry).
   */
  @Input() public Artifacts: MessageArtifactRef[] = [];

  /** @deprecated Use {@link Artifacts}. */
  @Input() public set artifacts(value: MessageArtifactRef[]) {
    this.Artifacts = value;
  }
  /** @deprecated Use {@link Artifacts}. */
  public get artifacts(): MessageArtifactRef[] {
    return this.Artifacts;
  }
  @Input() public AgentRun: MJAIAgentRunEntityExtended | null = null;

  /** @deprecated Use {@link AgentRun}. */
  @Input() public set agentRun(value: MJAIAgentRunEntityExtended | null) {
    this.AgentRun = value;
  }
  /** @deprecated Use {@link AgentRun}. */
  public get agentRun(): MJAIAgentRunEntityExtended | null {
    return this.AgentRun;
  } // Passed from parent, loaded once per conversation
  @Input() public UserAvatarMap: Map<string, {imageUrl: string | null; iconClass: string | null}> = new Map();

  /** @deprecated Use {@link UserAvatarMap}. */
  @Input() public set userAvatarMap(value: Map<string, {imageUrl: string | null; iconClass: string | null}>) {
    this.UserAvatarMap = value;
  }
  /** @deprecated Use {@link UserAvatarMap}. */
  public get userAvatarMap(): Map<string, {imageUrl: string | null; iconClass: string | null}> {
    return this.UserAvatarMap;
  }
  @Input() public Ratings?: RatingJSON[];

  /** @deprecated Use {@link Ratings}. */
  @Input() public set ratings(value: RatingJSON[] | undefined) {
    this.Ratings = value;
  }
  /** @deprecated Use {@link Ratings}. */
  public get ratings(): RatingJSON[] | undefined {
    return this.Ratings;
  } // Pre-loaded ratings from parent (RatingsJSON from query)
  @Input() public IsLastMessage: boolean = false;

  /** @deprecated Use {@link IsLastMessage}. */
  @Input() public set isLastMessage(value: boolean) {
    this.IsLastMessage = value;
  }
  /** @deprecated Use {@link IsLastMessage}. */
  public get isLastMessage(): boolean {
    return this.IsLastMessage;
  } // Whether this is the last message in the conversation

  /**
   * True when this is the most recent message in the timeline (or standalone usage).
   * Defaults to true so standalone usages never unexpectedly auto-collapse.
   */
  @Input() public IsLatestMessage: boolean = true;

  /** Hysteresis threshold (px): only collapse when rendered .message-text exceeds this height. */
  private static readonly COLLAPSE_TRIGGER_HEIGHT_PX = 220;

  private _isLongMessage = false;
  private _isTextExpanded = false;
  private _lastMessageIdForCollapse: string | null = null;
  private _lastMeasuredDisplayMessage: string | null = null;
  private _lastMeasuredStatus: string | null = null;
  private _messageTextElRef?: ElementRef<HTMLElement>;
  private _messageTextResizeObserver: ResizeObserver | null = null;

  @ViewChild('messageTextEl')
  private set messageTextEl(ref: ElementRef<HTMLElement> | undefined) {
    if (this._messageTextElRef === ref) {
      return;
    }
    this._messageTextElRef = ref;
    this.disconnectMessageTextResizeObserver();
    if (ref?.nativeElement) {
      this.measureMessageTextHeight();
      this.observeMessageTextResize(ref.nativeElement);
    }
  }
  private get messageTextEl(): ElementRef<HTMLElement> | undefined {
    return this._messageTextElRef;
  }
  @Input() public Attachments: MessageAttachment[] = [];

  /** @deprecated Use {@link Attachments}. */
  @Input() public set attachments(value: MessageAttachment[]) {
    this.Attachments = value;
  }
  /** @deprecated Use {@link Attachments}. */
  public get attachments(): MessageAttachment[] {
    return this.Attachments;
  } // Attachments for this message

  /**
   * Artifacts attached to this message whose entity rows have not arrived yet.
   *
   * The parent knows these synchronously — the message-to-artifact map is already in memory —
   * while loading each artifact and version row is not. Without them the message rendered as
   * finished with nothing where the image belonged, then the card appeared unannounced seconds
   * later, which reads as "generation failed" rather than "still loading".
   *
   * Set alongside, not instead of, {@link artifacts}: on a message that already shows a report and
   * is still loading an image, both render at once. Entries whose artifact has since loaded are
   * filtered out by {@link pendingArtifactPlaceholders}.
   */
  @Input() public PendingArtifacts: readonly MessagePendingArtifactRef[] = [];

  /** @deprecated Use {@link PendingArtifacts}. */
  @Input() public set pendingArtifacts(value: readonly MessagePendingArtifactRef[]) {
    this.PendingArtifacts = value;
  }
  /** @deprecated Use {@link PendingArtifacts}. */
  public get pendingArtifacts(): readonly MessagePendingArtifactRef[] {
    return this.PendingArtifacts;
  }

  /**
   * Optional additive per-message slot template (forwarded from chat-area's
   * `mjChatSlot="messageExtra"`). Rendered inside the bubble after the message
   * content, before attachments. Receives the message as `$implicit` + a named
   * `message` context binding. Null when no consumer template is projected.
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

  // --- Host-level feature gates (forwarded from mj-conversation-chat-area) ---
  // All default true so existing consumers are unaffected; set false to remove
  // the affordance entirely (the control is not rendered, not merely disabled).
  /** Show the per-message agent run-detail grid (run ID, step/token counts, $ cost). */
  @Input() public ShowAgentRunDetails: boolean = true;

  /** @deprecated Use {@link ShowAgentRunDetails}. */
  @Input() public set showAgentRunDetails(value: boolean) {
    this.ShowAgentRunDetails = value;
  }
  /** @deprecated Use {@link ShowAgentRunDetails}. */
  public get showAgentRunDetails(): boolean {
    return this.ShowAgentRunDetails;
  }
  /** Show the per-message reaction buttons (like / comment). */
  @Input() public ShowReactions: boolean = true;

  /** @deprecated Use {@link ShowReactions}. */
  @Input() public set showReactions(value: boolean) {
    this.ShowReactions = value;
  }
  /** @deprecated Use {@link ShowReactions}. */
  public get showReactions(): boolean {
    return this.ShowReactions;
  }
  /** Show the per-message thumbs rating control on completed AI messages. */
  @Input() public ShowMessageRating: boolean = true;

  /** Show the Cited Sources footer bar beneath AI messages that cite records. */
  @Input() public ShowCitedSources: boolean = true;

  /**
   * Transform `[[Entity|ID|Label]]` and `@{type:"record",...}` citation tokens into
   * inline clickable chips inside the message body. Set to `false` to keep inline prose
   * clean while still optionally rendering the bottom Cited Sources bar.
   */
  @Input() public EnableInlineCitations: boolean = true;

  /**
   * Optional per-message hook to filter, reorder, relabel, or append custom/structured
   * citations (records, artifacts, or external URLs) before rendering the Cited Sources bar.
   */
  @Input() public CitationTransform?: MJChatCitationTransform;

  /**
   * Optional custom template replacing the entire `<mj-cited-sources-bar>` footer
   * (forwarded from `mjChatSlot="citedSources"`).
   */
  @Input() public CitedSourcesTemplate: TemplateRef<unknown> | null = null;

  /**
   * Optional custom template for each individual source pill inside `<mj-cited-sources-bar>`
   * (forwarded from `mjChatSlot="citedSourcePill"`).
   */
  @Input() public CitedSourcePillTemplate: TemplateRef<unknown> | null = null;

  /** @deprecated Use {@link ShowMessageRating}. */
  @Input() public set showMessageRating(value: boolean) {
    this.ShowMessageRating = value;
  }
  /** @deprecated Use {@link ShowMessageRating}. */
  public get showMessageRating(): boolean {
    return this.ShowMessageRating;
  }
  /** Allow pinning messages (the per-message pin button). */
  @Input() public AllowPinning: boolean = true;

  /** @deprecated Use {@link AllowPinning}. */
  @Input() public set allowPinning(value: boolean) {
    this.AllowPinning = value;
  }
  /** @deprecated Use {@link AllowPinning}. */
  public get allowPinning(): boolean {
    return this.AllowPinning;
  }
  /** Allow editing the user's own messages (the per-message edit button). */
  @Input() public AllowMessageEdit: boolean = true;

  /** @deprecated Use {@link AllowMessageEdit}. */
  @Input() public set allowMessageEdit(value: boolean) {
    this.AllowMessageEdit = value;
  }
  /** @deprecated Use {@link AllowMessageEdit}. */
  public get allowMessageEdit(): boolean {
    return this.AllowMessageEdit;
  }
  /** Allow deleting the user's own messages (the per-message delete button). */
  @Input() public AllowMessageDelete: boolean = true;

  /** @deprecated Use {@link AllowMessageDelete}. */
  @Input() public set allowMessageDelete(value: boolean) {
    this.AllowMessageDelete = value;
  }
  /** @deprecated Use {@link AllowMessageDelete}. */
  public get allowMessageDelete(): boolean {
    return this.AllowMessageDelete;
  }
  /** Hides the response form and actionable commands on this message. */
  @Input() public ReadOnly = false;

  /**
   * Whether the Stop control is offered on an in-progress agent reply, and the Continue control on
   * a stopped one. A host can turn stopping off for a surface without making the conversation
   * read-only. Default true.
   */
  @Input() public AllowStopRun = true;

  /**
   * How many agent replies are in flight in the open view. The per-reply Stop control is offered
   * only above one: with a single run the composer's send slot is the stop control, so a pill here
   * would be a second control for the same thing. With several runs the pill is the only way to
   * say which one, and the composer stops them all.
   */
  @Input() public InFlightCount = 0;

  /**
   * Whether the viewer may stop this reply's run. The host decides from who started it: a user
   * stops their own runs, the conversation's owner stops any. Default true.
   */
  @Input() public StopAllowed = true;

  /**
   * Whether inline markdown links in message text open in a new browser tab (`target="_blank"`).
   * In-page fragment links (`#heading`) and `mailto:` / `tel:` / `sms:` links stay in the
   * current tab. Default `true`.
   */
  @Input() public OpenLinksInNewTab: boolean = true;
  /** Host override for the AI message display name (white-label persona). Null = the agent record's name. */
  @Input() public AssistantDisplayName: string | null = null;

  /** @deprecated Use {@link AssistantDisplayName}. */
  @Input() public set assistantDisplayName(value: string | null) {
    this.AssistantDisplayName = value;
  }
  /** @deprecated Use {@link AssistantDisplayName}. */
  public get assistantDisplayName(): string | null {
    return this.AssistantDisplayName;
  }
  /** Host image URL for the AI message avatar. Null = the agent's Font Awesome icon. */
  @Input()
  public set AssistantAvatarUrl(value: string | null) {
    if (value !== this._assistantAvatarUrl) {
      this._assistantAvatarUrl = value;
      // A new URL gets a fresh chance even if the previous one 404'd.
      this.AssistantAvatarFailed = false;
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

  /** The last assistantAvatarUrl failed to load — fall back to the icon branch. */
  public AssistantAvatarFailed = false;

  /** @deprecated Use {@link AssistantAvatarFailed}. */
  public get assistantAvatarFailed() {
    return this.AssistantAvatarFailed;
  }
  /** @deprecated Use {@link AssistantAvatarFailed}. */
  public set assistantAvatarFailed(value) {
    this.AssistantAvatarFailed = value;
  }

  /** The avatar image URL actually rendered: host override -> agent LogoURL ->
   *  default Persona PreviewImageURL, and null after a load error so a broken/whitespace
   *  URL degrades cleanly to the agent icon instead of a broken-image glyph. */
  public get EffectiveAssistantAvatarUrl(): string | null {
    if (this.AssistantAvatarFailed) return null;
    const hostUrl = this._assistantAvatarUrl?.trim();
    if (hostUrl) return hostUrl;
    if (!this.IsAIMessage) return null;
    const agentID = this.message?.AgentID;
    if (!agentID) return null;
    let agent: ReturnType<AIEngineBase['ReadableAgents']['find']>;
    try {
      agent = AIEngineBase.Instance?.ReadableAgents?.find(a => UUIDsEqual(a.ID, agentID));
    } catch {
      // Permission-constrained users may lack AI Agents read access.
    }
    const logoUrl = agent?.LogoURL?.trim();
    if (logoUrl) return logoUrl;
    if (typeof AIEngineBase.Instance?.ResolveAgentPersona === 'function') {
      try {
        const personaUrl = AIEngineBase.Instance.ResolveAgentPersona(agentID)?.Persona?.PreviewImageURL?.trim();
        if (personaUrl) return personaUrl;
      } catch {
        // Permission-constrained users (e.g. Space Participant) may lack persona/model permissions.
      }
    }
    return null;
  }

  /** @deprecated Use {@link EffectiveAssistantAvatarUrl}. */
  public get effectiveAssistantAvatarUrl(): string | null {
    return this.EffectiveAssistantAvatarUrl;
  }

  @Output() public EditClicked = new EventEmitter<MJConversationDetailEntity>();

  /**
   * @deprecated Use {@link EditClicked}.
   *
   * The same emitter under the old binding name, so a template still binding
   * (editClicked) keeps working. Must stay AFTER EditClicked: class fields
   * initialise in order, and the other way round this captures undefined.
   */
  @Output() public editClicked = this.EditClicked;
  @Output() public DeleteClicked = new EventEmitter<MJConversationDetailEntity>();

  /**
   * @deprecated Use {@link DeleteClicked}.
   *
   * The same emitter under the old binding name, so a template still binding
   * (deleteClicked) keeps working. Must stay AFTER DeleteClicked: class fields
   * initialise in order, and the other way round this captures undefined.
   */
  @Output() public deleteClicked = this.DeleteClicked;
  /** Emits this AI reply when the user asks for a new one; the host regenerates it on a new branch. */
  @Output() public RegenerateRequested = new EventEmitter<MJConversationDetailEntity>();

  /**
   * @deprecated Use {@link RegenerateRequested}.
   *
   * The same emitter under the old binding name, so a template still binding
   * (RetryClicked) keeps working. Must stay AFTER RegenerateRequested: class fields
   * initialise in order, and the other way round this captures undefined.
   */
  @Output() public RetryClicked = this.RegenerateRequested;

  /**
   * @deprecated Use {@link RegenerateRequested}.
   *
   * The same emitter under the old binding name, so a template still binding
   * (retryClicked) keeps working. Must stay AFTER RetryClicked: class fields
   * initialise in order, and the other way round this captures undefined.
   */
  @Output() public retryClicked = this.RetryClicked;
  @Output() public TestFeedbackClicked = new EventEmitter<MJConversationDetailEntity>();

  /**
   * @deprecated Use {@link TestFeedbackClicked}.
   *
   * The same emitter under the old binding name, so a template still binding
   * (testFeedbackClicked) keeps working. Must stay AFTER TestFeedbackClicked: class fields
   * initialise in order, and the other way round this captures undefined.
   */
  @Output() public testFeedbackClicked = this.TestFeedbackClicked;
  @Output() public ArtifactClicked = new EventEmitter<{artifactId: string; versionId?: string}>();

  /**
   * @deprecated Use {@link ArtifactClicked}.
   *
   * The same emitter under the old binding name, so a template still binding
   * (artifactClicked) keeps working. Must stay AFTER ArtifactClicked: class fields
   * initialise in order, and the other way round this captures undefined.
   */
  @Output() public artifactClicked = this.ArtifactClicked;
  @Output() public ArtifactActionPerformed = new EventEmitter<{action: string; artifactId: string}>();

  /**
   * @deprecated Use {@link ArtifactActionPerformed}.
   *
   * The same emitter under the old binding name, so a template still binding
   * (artifactActionPerformed) keeps working. Must stay AFTER ArtifactActionPerformed: class fields
   * initialise in order, and the other way round this captures undefined.
   */
  @Output() public artifactActionPerformed = this.ArtifactActionPerformed;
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
  @Output() public diagnosticRequested = this.DiagnosticRequested; // emits messageId on Shift+Click
  @Output() public MessagePinToggled = new EventEmitter<MJConversationDetailEntity>();

  /**
   * @deprecated Use {@link MessagePinToggled}.
   *
   * The same emitter under the old binding name, so a template still binding
   * (messagePinToggled) keeps working. Must stay AFTER MessagePinToggled: class fields
   * initialise in order, and the other way round this captures undefined.
   */
  @Output() public messagePinToggled = this.MessagePinToggled;

  /**
   * Raised when this message's run has gone quiet long enough that the displayed state may be
   * fiction (MJ #4222). The parent answers by re-reading durable state; if the run really is alive
   * its heartbeat advances and the pill returns to 'live' on the next tick.
   */
  @Output() public LivenessCheckRequested = new EventEmitter<string>(); // emits messageId

  /**
   * Cancelable — fired BEFORE the response form's values are sent back as a new
   * conversation message. Listeners may set `event.Cancel = true` to halt the
   * submission (e.g., a validation pass that finds required fields unfilled).
   * When canceled, the corresponding {@link afterResponseFormSubmitted} event is
   * NOT fired and `suggestedResponseSelected` is NOT emitted.
   * Follows MJ's established Before/After cancelable event pattern.
   */
  @Output() public BeforeResponseFormSubmitted = new EventEmitter<BeforeResponseFormSubmittedEventArgs>();

  /**
   * @deprecated Use {@link BeforeResponseFormSubmitted}.
   *
   * The same emitter under the old binding name, so a template still binding
   * (beforeResponseFormSubmitted) keeps working. Must stay AFTER BeforeResponseFormSubmitted: class fields
   * initialise in order, and the other way round this captures undefined.
   */
  @Output() public beforeResponseFormSubmitted = this.BeforeResponseFormSubmitted;

  /**
   * Fired AFTER the response form's values have been submitted. Carries the form id
   * (using the message ID as a stable per-message identifier) and the submitted
   * values map. Not fired when {@link beforeResponseFormSubmitted} was canceled.
   */
  @Output() public AfterResponseFormSubmitted = new EventEmitter<AfterResponseFormSubmittedEventArgs>();

  /**
   * @deprecated Use {@link AfterResponseFormSubmitted}.
   *
   * The same emitter under the old binding name, so a template still binding
   * (afterResponseFormSubmitted) keeps working. Must stay AFTER AfterResponseFormSubmitted: class fields
   * initialise in order, and the other way round this captures undefined.
   */
  @Output() public afterResponseFormSubmitted = this.AfterResponseFormSubmitted;
  /** Emits the edited text of this message; the host saves it as a new fork. */
  @Output() public EditResendRequested = new EventEmitter<{ Message: MJConversationDetailEntity; NewText: string }>();
  /** "Fork from here" was clicked. */
  @Output() public ForkRequested = new EventEmitter<MJConversationDetailEntity>();

  /**
   * Fired BEFORE a stop is requested, when the person clicks Stop on this in-progress agent
   * reply. Listeners may set `event.Cancel = true` to keep the run going; the control then
   * stays available and nothing else happens. Carries the reply's detail id and the run id
   * when the chat has seen the run row.
   */
  @Output() public BeforeStopClicked = new EventEmitter<BeforeStopClickedEventArgs>();

  /**
   * Fired when a stop was requested and no `BeforeStopClicked` listener canceled it. Carries
   * the reply's conversation detail; the host resolves the run behind it, stops it, and fires
   * its `AfterStopClicked` with the outcome.
   */
  @Output() public StopRequested = new EventEmitter<MJConversationDetailEntity>();

  /**
   * Fired when the user clicks the Task Graph button on the inline workflow card to view
   * the visual `<mj-task-graph-run-view>` flowchart in the conversation's right-side panel.
   */
  @Output() public TaskGraphPanelRequested = new EventEmitter<{
    parentTaskId: string;
    workflowTitle: string;
    workflowName: string;
    isRunning: boolean;
  }>();

  /** @deprecated Use {@link TaskGraphPanelRequested}. */
  @Output() public taskGraphPanelRequested = this.TaskGraphPanelRequested;

  /**
   * Fired when the user clicks the Workflow Context Header chip to jump to the originating
   * workflow message (`message.ParentID`). Allows the virtualized message list / chat area to
   * materialize off-screen messages before scrolling and highlighting.
   */
  @Output() public ScrollToMessageRequested = new EventEmitter<string>();

  /** @deprecated Use {@link ScrollToMessageRequested}. */
  @Output() public scrollToMessageRequested = this.ScrollToMessageRequested;

  /**
   * True from the moment Stop was clicked until the message leaves In-Progress, so the button
   * reads "Stopping…" and cannot be clicked twice while the server catches up. Falls back to
   * false after {@link STOP_RETRY_AFTER_MS} if the run is still going, so a stop that did not
   * take (the row write was refused, the owning process is gone) can be tried again.
   */
  public IsStopping = false;
  private _stopRetryTimer: ReturnType<typeof setTimeout> | null = null;

  private _loadTime: number = Date.now();
  private _elapsedTimeInterval: any = null;
  /** Set in ngOnDestroy so async work that settles afterwards cannot re-arm the elapsed-time interval. */
  private _isDestroyed = false;
  public ElapsedTimeFormatted: string = '0:00';

  /** @deprecated Use {@link ElapsedTimeFormatted}. */
  public get _elapsedTimeFormatted(): string {
    return this.ElapsedTimeFormatted;
  }
  /** @deprecated Use {@link ElapsedTimeFormatted}. */
  public set _elapsedTimeFormatted(value: string) {
    this.ElapsedTimeFormatted = value;
  }
  public AgentRunDurationFormatted: string = '0:00';

  /** @deprecated Use {@link AgentRunDurationFormatted}. */
  public get _agentRunDurationFormatted(): string {
    return this.AgentRunDurationFormatted;
  }
  /** @deprecated Use {@link AgentRunDurationFormatted}. */
  public set _agentRunDurationFormatted(value: string) {
    this.AgentRunDurationFormatted = value;
  }
  public IsEditing: boolean = false;

  /** @deprecated Use {@link IsEditing}. */
  public get isEditing(): boolean {
    return this.IsEditing;
  }
  /** @deprecated Use {@link IsEditing}. */
  public set isEditing(value: boolean) {
    this.IsEditing = value;
  }
  public EditedText: string = '';

  /** @deprecated Use {@link EditedText}. */
  public get editedText(): string {
    return this.EditedText;
  }
  /** @deprecated Use {@link EditedText}. */
  public set editedText(value: string) {
    this.EditedText = value;
  }
  private originalText: string = '';

  // Track previous status for DoCheck comparison
  private _previousMessageStatus: 'Complete' | 'In-Progress' | 'Error' | undefined = undefined;

  /**
   * Cached values updated in ngDoCheck so they stay stable through Angular's
   * dev-mode verify pass. The underlying message entity properties (Status,
   * Message) can mutate between the check and verify passes (e.g., from
   * WebSocket streaming updates), which causes ExpressionChangedAfterItHasBeenCheckedError
   * if templates read the live properties directly.
   */
  private _messageClasses: string = 'message-item';
  private _stableDisplayMessage: string = '';
  private _stableIsInProgressAIMessage: boolean = false;
  private _stableLivenessState: MessageLivenessState = 'live';
  /** When this component started watching the current run. Bounds the server-clock comparison. */
  private _livenessWatchStart: number = Date.now();
  /** Last time a re-check was requested, so a quiet run asks once per window, not once per second. */
  private _lastLivenessRequestAt: number = 0;

  // Agent run details
  public IsAgentDetailsExpanded: boolean = false;

  /** @deprecated Use {@link IsAgentDetailsExpanded}. */
  public get isAgentDetailsExpanded(): boolean {
    return this.IsAgentDetailsExpanded;
  }
  /** @deprecated Use {@link IsAgentDetailsExpanded}. */
  public set isAgentDetailsExpanded(value: boolean) {
    this.IsAgentDetailsExpanded = value;
  }
  public DetailTasks: MJTaskEntity[] = [];

  /** @deprecated Use {@link DetailTasks}. */
  public get detailTasks(): MJTaskEntity[] {
    return this.DetailTasks;
  }
  /** @deprecated Use {@link DetailTasks}. */
  public set detailTasks(value: MJTaskEntity[]) {
    this.DetailTasks = value;
  }
  private tasksLoaded: boolean = false;
  private _tasksLoadInFlight: boolean = false;
  private _tasksReloadQueued: boolean = false;
  private _taskGraphSub: Subscription | null = null;
  private _taskPollCounter: number = 0;
  public WorkflowElapsedFormatted: string = '0:00';
  public ExpandedWorkflowStepIds = new Set<string>();
  /**
   * When this message is a bottom continuation reply (`this.message.ParentID` points to the
   * originating workflow message), holds the root `MJ: Tasks` row for that workflow so the UI
   * can render a relational Workflow Context Header without string-parsing.
   */
  public OriginatingWorkflowTask: MJTaskEntity | null = null;

  // Memoization for mention parsing to prevent repeated parsing on change detection
  private _cachedDisplayMessage: string = '';
  /** The raw Message the cached display text was computed from. */
  private _cachedRawText: string = '';
  private _cachedHadHandoff: boolean = false;
  private _cachedEnableInlineCitations: boolean = true;
  /** Memoized deduplicated (and optionally transformed) citations for the current message. */
  private _cachedCitationsRawText: string = '';
  private _cachedCitationsMessage: MJConversationDetailEntity | null = null;
  private _cachedCitationsTransform: MJChatCitationTransform | undefined = undefined;
  private _cachedCitations: readonly MessageCitation[] = [];

  /** Stable bound callback handed to projected `citedSources` templates so they can invoke default navigation. */
  public readonly OpenCitationBound = (citation: MessageCitation): void => {
    this.OnCitedSourceClicked(citation);
  };

  // Shared AI mention/suggestion engine (BaseSingleton — same instance the composer plugins use)
  private mentionAutocomplete = MentionAutocompleteService.Instance;

  private activeAgentPreviewSourceId: string | null = null;
  private activeAgentPreviewTriggerEl: HTMLElement | null = null;

  constructor(
    private cdRef: ChangeDetectorRef,
    private mentionParser: MentionParserService,
    private uiCommandHandler: UICommandHandlerService,
    private agentService: ConversationAgentService,
    private markdownService: MarkdownService,
    @Optional() private agentPreviewPopover?: AgentPreviewPopoverService
  ) {
    super();
  }

  async ngOnInit() {
    // AIEngineBase is deferred at startup; kick off the load early so the
    // template-bound aiAgentInfo getter finds populated .Agents data when
    // change detection asks for it. Fire-and-forget — the getter falls back
    // to defaults until it's loaded.
    AIEngineBase.Instance.EnsureLoaded();

    // Warm the conversation-manager-agent cache (DefaultAgentResolver chain)
    // so the synchronous isConversationManager getter returns the right answer
    // on first render. Fire-and-forget — the getter returns false until cached,
    // matching the pre-PR-2 behavior of the previous hardcoded check.
    void this.agentService.getConversationManagerAgent();

    // Auto-load associated workflow tasks for AI messages so the inline workflow
    // execution card renders immediately without requiring the user to open the gear icon.
    if (this.IsAIMessage && this.message?.ID) {
      void this.loadTasks();
      this.subscribeToTaskGraphEvents();
    }

    // Execute automatic commands if present
    await this.executeAutomaticCommands();
  }

  private subscribeToTaskGraphEvents(): void {
    if (this._taskGraphSub) {
      return;
    }
    this._taskGraphSub = ConversationsRuntime.Instance.Streaming.TaskGraphEvents$.subscribe((evt) => {
      if (!this.IsAIMessage || !this.message?.ID) {
        return;
      }
      const matchesMessage = evt.conversationDetailId && UUIDsEqual(evt.conversationDetailId, this.message.ID);
      const matchesTask =
        this.DetailTasks.length > 0 &&
        this.DetailTasks.some(
          (t) =>
            (evt.ParentTaskID && (UUIDsEqual(t.ID, evt.ParentTaskID) || UUIDsEqual(t.ParentID, evt.ParentTaskID))) ||
            (evt.TaskID && UUIDsEqual(t.ID, evt.TaskID))
        );
      if (matchesMessage || matchesTask || (this.DetailTasks.length === 0 && this.IsLastMessageInConversation)) {
        void this.loadTasks();
      }
    });
  }

  ngOnChanges(_changes: SimpleChanges) {
    // Reload tasks if message ID is present on an AI message and hasn't loaded yet
    if (this.IsAIMessage && this.message?.ID && !this.tasksLoaded) {
      void this.loadTasks();
      this.subscribeToTaskGraphEvents();
    }
  }

  /**
   * DoCheck lifecycle hook - detects changes to message properties
   * This runs on every change detection cycle, so we check if Status actually changed
   * This is more reliable than ngOnChanges when the message object reference doesn't change
   */
  ngDoCheck() {
    if (!this.message) {
      return;
    }

    const currentStatus = this.message.Status;

    // Check if status changed from non-Complete to Complete
    if (this._previousMessageStatus !== 'Complete' && currentStatus === 'Complete') {
      // When an AI turn finishes, check if it submitted a durable task graph for this message
      if (this.IsAIMessage && this.message.ID) {
        void this.loadTasks();
      }
      if (!this.HasActiveWorkflowTasks) {
        this.stopElapsedTimeUpdater();
      }

      // Force immediate synchronous change detection for dynamically created components
      // markForCheck() only schedules a check which may not run for dynamic components
      // detectChanges() forces immediate view update so UI shows timer stopped right away
      this.cdRef.detectChanges();
    }

    // Update previous status for next check
    this._previousMessageStatus = currentStatus;

    // Once the run has ended (stopped or otherwise) the Stop control is gone; clear the
    // "stopping" state so a later in-progress message on this item starts clean.
    if (currentStatus !== 'In-Progress' && this.IsStopping) {
      this.IsStopping = false;
      this.clearStopRetryTimer();
    }

    // Rebuild cached values so they're stable during Angular's check/verify cycle.
    // ngDoCheck runs once per CD pass but NOT during the dev-mode verify pass, so
    // snapshotting here produces values that don't change between the two reads.
    this._messageClasses = this.buildMessageClasses();
    this._stableIsInProgressAIMessage = this.IsAIMessage && currentStatus === 'In-Progress';
    this._stableDisplayMessage = this.computeDisplayMessage();

    const currentMessageId = this.message.ID ?? null;
    if (currentMessageId !== this._lastMessageIdForCollapse) {
      this._lastMessageIdForCollapse = currentMessageId;
      this._isTextExpanded = false;
      this._isLongMessage = false;
      this._lastMeasuredDisplayMessage = null;
      this._lastMeasuredStatus = null;
    }

    if (
      this._messageTextElRef?.nativeElement &&
      (this._lastMeasuredDisplayMessage !== this._stableDisplayMessage ||
        this._lastMeasuredStatus !== (currentStatus ?? null))
    ) {
      this.measureMessageTextHeight();
    }

    // Nothing in flight means nothing to watch — restart the clock so a run that begins later is
    // measured from when it began, not from when this component was created.
    const inFlight = this.isLivenessInFlight();
    const needsTimer = inFlight || this.HasActiveWorkflowTasks;
    this.refreshLivenessState();

    // Re-arm the elapsed timer here, not only in ngAfterViewInit. A message that becomes
    // in-progress AFTER the view initialised — the common case, since the row is rendered before
    // the agent starts — otherwise never got an interval, so its pill never ticked and its liveness
    // state was never recomputed on a schedule.
    if (needsTimer && this._elapsedTimeInterval === null) {
      this.startElapsedTimeUpdater();
    } else if (!needsTimer) {
      this.stopElapsedTimeUpdater();
    }
  }

  /** Whether something is still running for this message, read live rather than from a cache. */
  private isLivenessInFlight(): boolean {
    return (this.IsAIMessage && this.message?.Status === 'In-Progress') || this.IsAgentRunActive;
  }

  /**
   * Recompute the liveness state, and ask the host to re-read durable state when it has degraded.
   *
   * Called from ngDoCheck AND from the one-second timer, and the timer path is the load-bearing
   * one. `ChangeDetectorRef.detectChanges()` re-renders this view but does NOT re-invoke this
   * component's own `ngDoCheck` — that runs only when an ancestor's change detection reaches this
   * node. During the outage this exists to report, nothing triggers an ancestor pass, so a state
   * computed only in `ngDoCheck` freezes at 'live' and the pill keeps counting as though healthy.
   */
  private refreshLivenessState(): void {
    if (!this.isLivenessInFlight()) {
      // Nothing in flight means nothing to watch — restart the clock so a run that begins later is
      // measured from when it began, not from when this component was created.
      this._livenessWatchStart = Date.now();
      this._stableLivenessState = 'live';
      return;
    }

    this._stableLivenessState = this.computeLivenessState();
    if (this._stableLivenessState !== 'live') {
      this.requestLivenessCheck();
    }
  }

  /**
   * Classify how much the displayed progress can still be trusted.
   *
   * Only meaningful while something is in flight; a finished message is always reported `live`.
   */
  private computeLivenessState(): MessageLivenessState {
    if (!this.isLivenessInFlight()) {
      return 'live';
    }

    const silence = this.runSilenceMs();
    if (silence >= LIVENESS_STALLED_MS) {
      return 'stalled';
    }
    if (silence >= LIVENESS_CHECKING_MS) {
      return 'checking';
    }
    return 'live';
  }

  /**
   * How long the server has been silent about this run, in milliseconds.
   *
   * The primary signal is the browser time at which the last push frame for the run, or for this
   * message, arrived (progress, streamed content, or the server's 60s liveness pulse). Frames that
   * name the message cover a row with no MJ agent run, such as one written by a host's own turn
   * handler. The run's own
   * `LastHeartbeatAt` / `__mj_UpdatedAt` count too, but on the healthy path they are frozen at the
   * start time: progress frames carry the server's in-memory entity, which is not saved mid-run.
   * They matter when the run was re-read from the database.
   *
   * Server stamps are on the DATABASE clock and compared against the browser's, so the result is
   * bounded by how long this component has actually been watching: we can never claim more silence
   * than we have observed. A browser clock running fast cannot invent a stall.
   */
  private runSilenceMs(): number {
    const now = Date.now();
    const watching = Math.max(0, now - this._livenessWatchStart);

    const stamps = [this.AgentRun?.LastHeartbeatAt, this.AgentRun?.__mj_UpdatedAt]
      .filter((d): d is Date => d != null)
      .map(d => new Date(d).getTime())
      .filter(t => !Number.isNaN(t));

    const streaming = ConversationsRuntime.Instance.Streaming;
    const heard = [
      this.AgentRun?.ID ? streaming.LastHeardFromRun(this.AgentRun.ID) : undefined,
      this.message?.ID ? streaming.LastHeardForMessage(this.message.ID) : undefined,
    ];
    for (const t of heard) {
      if (t != null) {
        stamps.push(t);
      }
    }

    if (stamps.length === 0) {
      // No run row yet, or one carrying no timestamps. Our own watch time is all we have.
      return watching;
    }

    const serverSilence = now - Math.max(...stamps);
    return Math.max(0, Math.min(serverSilence, watching));
  }

  /**
   * Ask the parent to re-read durable state for this message, at most once per window.
   *
   * This closes the loop with the reconciliation triggers: those fire on transport events, and this
   * one fires on the symptom itself — a run that has simply gone quiet, with no event to notice.
   */
  private requestLivenessCheck(): void {
    const now = Date.now();
    if (now - this._lastLivenessRequestAt < LIVENESS_RECHECK_THROTTLE_MS) {
      return;
    }
    this._lastLivenessRequestAt = now;
    this.LivenessCheckRequested.emit(this.message.ID);
  }

  /** How much the displayed progress can still be trusted. See {@link MessageLivenessState}. */
  public get LivenessState(): MessageLivenessState {
    return this._stableLivenessState;
  }

  ngAfterViewInit() {
    // Use message creation timestamp if available (for reconnecting to in-progress messages)
    // Otherwise use current time for brand new messages
    if (this.message?.__mj_CreatedAt) {
      this._loadTime = new Date(this.message.__mj_CreatedAt).getTime();
    } else {
      this._loadTime = Date.now();
    }
    this.startElapsedTimeUpdater();
    this.measureMessageTextHeight();
    this.cdRef.detectChanges();
  }

  ngOnDestroy() {
    this._isDestroyed = true;
    if (this.activeAgentPreviewSourceId) {
      this.agentPreviewPopover?.CloseImmediately(this.activeAgentPreviewSourceId);
      this.activeAgentPreviewSourceId = null;
      this.activeAgentPreviewTriggerEl = null;
    }
    this.stopElapsedTimeUpdater();
    this.clearStopRetryTimer();
    this.disconnectMessageTextResizeObserver();
    if (this._taskGraphSub) {
      this._taskGraphSub.unsubscribe();
      this._taskGraphSub = null;
    }
  }

  /** True when this settled, non-latest message exceeds the collapse height threshold. */
  public get CanCollapseText(): boolean {
    return !this.IsLatestMessage
      && !this.IsStreaming
      && this.MessageStatus !== 'In-Progress'
      && !this.IsHandedOffTargetJoining
      && !this.isEditing
      && this._isLongMessage;
  }

  /** True when the message text is currently clipped to its collapsed max-height. */
  public get IsTextCollapsed(): boolean {
    return this.CanCollapseText && !this._isTextExpanded;
  }

  /** True when the Show more / Show less toggle button should be rendered. */
  public get ShowCollapseToggle(): boolean {
    return this.CanCollapseText;
  }

  /** Toggles between collapsed and expanded presentation for a long non-latest message. */
  public ToggleTextExpanded(): void {
    this._isTextExpanded = !this._isTextExpanded;
    this.cdRef.detectChanges();
  }

  private measureMessageTextHeight(): boolean {
    const el = this._messageTextElRef?.nativeElement;
    if (!el) {
      return false;
    }
    this._lastMeasuredDisplayMessage = this._stableDisplayMessage ?? this.displayMessage;
    this._lastMeasuredStatus = this.message?.Status ?? null;
    const nextIsLong = el.scrollHeight > MessageItemComponent.COLLAPSE_TRIGGER_HEIGHT_PX;
    if (nextIsLong !== this._isLongMessage) {
      this._isLongMessage = nextIsLong;
      this.cdRef.markForCheck();
      return true;
    }
    return false;
  }

  private observeMessageTextResize(el: HTMLElement): void {
    if (typeof ResizeObserver === 'undefined') {
      return;
    }
    this._messageTextResizeObserver = new ResizeObserver(() => {
      if (this.measureMessageTextHeight()) {
        this.cdRef.detectChanges();
      }
    });
    this._messageTextResizeObserver.observe(el);
  }

  private disconnectMessageTextResizeObserver(): void {
    if (this._messageTextResizeObserver) {
      this._messageTextResizeObserver.disconnect();
      this._messageTextResizeObserver = null;
    }
  }

  /**
   * Handles clicks on the message bubble.
   * Shift+Click on any AI message emits a diagnosticRequested event so the parent
   * can dump live streaming state to the browser console — useful for debugging
   * stuck or forever-spinning conversations without any code changes.
   */
  public OnMessageBubbleClick(event: MouseEvent): void {
    const appBadge = (event.target as HTMLElement | null)?.closest?.('.mention-badge.app') as HTMLElement | null;
    if (appBadge) {
      event.preventDefault();
      event.stopPropagation();
      this.openAppNavBadge(appBadge);
      return;
    }
    const recordBadge = (event.target as HTMLElement | null)?.closest?.('.mention-badge.record') as HTMLElement | null;
    if (recordBadge) {
      event.preventDefault();
      event.stopPropagation();
      this.openRecordLinkBadge(recordBadge);
      return;
    }
    if (!event.shiftKey || !this.IsAIMessage) return;
    event.preventDefault();
    event.stopPropagation();
    this.DiagnosticRequested.emit(this.message.ID);
  }

  /** @deprecated Use {@link OnMessageBubbleClick}. */
  public onMessageBubbleClick(event: MouseEvent): void {
    return this.OnMessageBubbleClick(event);
  }

  /** Keyboard accessibility (Enter / Space) for focusable inline record citation and app navigation chips. */
  public OnMessageBubbleKeydown(event: KeyboardEvent): void {
    if (event.key !== 'Enter' && event.key !== ' ') {
      return;
    }
    const appBadge = (event.target as HTMLElement | null)?.closest?.('.mention-badge.app') as HTMLElement | null;
    if (appBadge) {
      event.preventDefault();
      event.stopPropagation();
      this.openAppNavBadge(appBadge);
      return;
    }
    const recordBadge = (event.target as HTMLElement | null)?.closest?.('.mention-badge.record') as HTMLElement | null;
    if (!recordBadge) {
      return;
    }
    event.preventDefault();
    event.stopPropagation();
    this.openRecordLinkBadge(recordBadge);
  }

  /** Agent ID backing the AI avatar/sender header preview trigger, or `null` for non-AI/unresolved messages. */
  public get PreviewableAgentID(): string | null {
    if (!this.IsAIMessage) {
      return null;
    }
    const id = this.message?.AgentID || this.AgentRun?.AgentID || null;
    return id && id.trim() ? id.trim() : null;
  }

  /** Delegated hover entry for inline `@Agent` mention chips inside rendered message markdown. */
  public OnMessageBubbleMouseOver(event: MouseEvent): void {
    const badge = this.findAgentMentionBadge(event.target);
    if (!badge) {
      return;
    }
    const related = event.relatedTarget as Node | null;
    if (related && badge.contains(related)) {
      return;
    }
    const agentId = badge.getAttribute('data-agent-id')?.trim();
    if (!agentId) {
      return;
    }
    const agentName = badge.getAttribute('data-agent-name')?.trim() || badge.textContent?.trim() || null;
    this.openAgentPreviewForTrigger(badge, agentId, agentName, AGENT_PREVIEW_HOVER_OPEN_DELAY_MS);
  }

  /** Delegated hover exit for inline `@Agent` mention chips; starts the 250ms grace timer. */
  public OnMessageBubbleMouseOut(event: MouseEvent): void {
    const badge = this.findAgentMentionBadge(event.target);
    if (!badge) {
      return;
    }
    const related = event.relatedTarget as Node | null;
    if (related && badge.contains(related)) {
      return;
    }
    this.closeAgentPreviewForTrigger(badge);
  }

  /** Delegated keyboard focus entry for inline `@Agent` mention chips. */
  public OnMessageBubbleFocusIn(event: FocusEvent): void {
    const badge = this.findAgentMentionBadge(event.target);
    if (!badge) {
      return;
    }
    const agentId = badge.getAttribute('data-agent-id')?.trim();
    if (!agentId) {
      return;
    }
    const agentName = badge.getAttribute('data-agent-name')?.trim() || badge.textContent?.trim() || null;
    this.openAgentPreviewForTrigger(badge, agentId, agentName, AGENT_PREVIEW_FOCUS_OPEN_DELAY_MS);
  }

  /** Delegated keyboard blur exit for inline `@Agent` mention chips. */
  public OnMessageBubbleFocusOut(event: FocusEvent): void {
    const badge = this.findAgentMentionBadge(event.target);
    if (!badge) {
      return;
    }
    const related = event.relatedTarget as Node | null;
    if (related && badge.contains(related)) {
      return;
    }
    this.closeAgentPreviewForTrigger(badge);
  }

  /** Hover/focus entry on the AI message avatar or sender name header. */
  public OnAgentHeaderPreviewEnter(event: MouseEvent | FocusEvent, immediate: boolean = false): void {
    const agentId = this.PreviewableAgentID;
    const triggerEl = event.currentTarget as HTMLElement | null;
    if (!agentId || !triggerEl) {
      return;
    }
    const agentName = this.AiAgentInfo?.name || this.message?.Agent || null;
    this.openAgentPreviewForTrigger(
      triggerEl,
      agentId,
      agentName,
      immediate ? AGENT_PREVIEW_FOCUS_OPEN_DELAY_MS : AGENT_PREVIEW_HOVER_OPEN_DELAY_MS
    );
  }

  /** Hover/blur exit on the AI message avatar or sender name header. */
  public OnAgentHeaderPreviewLeave(event: MouseEvent | FocusEvent): void {
    const triggerEl = event.currentTarget as HTMLElement | null;
    if (!triggerEl) {
      return;
    }
    this.closeAgentPreviewForTrigger(triggerEl);
  }

  private findAgentMentionBadge(target: EventTarget | null): HTMLElement | null {
    if (!target || !(target instanceof HTMLElement)) {
      return null;
    }
    return target.closest('.mention-badge.agent[data-agent-id]') as HTMLElement | null;
  }

  private openAgentPreviewForTrigger(
    triggerEl: HTMLElement,
    agentId: string,
    agentName: string | null,
    hoverDelayMs: number
  ): void {
    if (!this.agentPreviewPopover) {
      return;
    }
    const sourceId = `msg:${this.message?.ID ?? 'row'}:agent:${agentId}`;
    this.activeAgentPreviewSourceId = sourceId;
    this.activeAgentPreviewTriggerEl = triggerEl;
    this.agentPreviewPopover.RequestOpen({
      SourceID: sourceId,
      AgentID: agentId,
      AgentName: agentName,
      AnchorElement: triggerEl,
      CurrentUser: this.CurrentUser ?? null,
      Provider: this.Provider,
      HoverDelayMs: hoverDelayMs,
      OnConfigureBindings: (actionEvent) => this.ConfigureAgentBindings.emit(actionEvent),
      OnOpenAgent: (actionEvent) => {
        const entityName = 'MJ: AI Agents';
        const compositeKey = CompositeKey.FromID(actionEvent.AgentID);
        this.OpenEntityRecord.emit({ entityName, compositeKey });
      },
    });
  }

  private closeAgentPreviewForTrigger(triggerEl: HTMLElement): void {
    if (!this.agentPreviewPopover) {
      return;
    }
    if (this.activeAgentPreviewTriggerEl && this.activeAgentPreviewTriggerEl !== triggerEl) {
      return;
    }
    this.agentPreviewPopover.RequestClose(this.activeAgentPreviewSourceId ?? undefined);
  }

  /** Handles clicks on a pill inside the `<mj-cited-sources-bar>` footer or custom `citedSources` slot. */
  public OnCitedSourceClicked(citation: MessageCitation): void {
    if (citation.Kind === 'artifact') {
      if (citation.ArtifactID) {
        this.ArtifactClicked.emit({ artifactId: citation.ArtifactID });
      }
      return;
    }
    if (citation.Kind === 'url') {
      const rawUrl = citation.Url?.trim();
      if (rawUrl && /^https?:\/\//i.test(rawUrl) && typeof window !== 'undefined') {
        window.open(
          rawUrl,
          this.OpenLinksInNewTab ? '_blank' : '_self',
          this.OpenLinksInNewTab ? 'noopener,noreferrer' : undefined
        );
      }
      return;
    }
    if (citation.Kind !== 'record' || !citation.EntityName) {
      return;
    }
    const compositeKey = this.resolveCompositeKeyForRecord(
      citation.EntityName,
      citation.Keys ?? (citation.RecordID ? { ID: citation.RecordID } : {}),
      citation.RecordID
    );
    if (!compositeKey) {
      console.warn('Cited source: incomplete primary key', citation.EntityName, citation.RecordID);
      return;
    }
    this.OpenEntityRecord.emit({ entityName: citation.EntityName, compositeKey });
  }

  /** Builds the strongly-typed context passed to a projected `mjChatSlot="citedSources"` template. */
  public GetCitedSourcesTemplateContext(): IMJChatCitedSourcesContext {
    const citations = this.CitedSources;
    return {
      $implicit: citations,
      citations,
      message: this.message,
      openCitation: this.OpenCitationBound,
    };
  }

  private openAppNavBadge(el: HTMLElement): void {
    const rawTarget = el.getAttribute('data-app-target');
    const rawNav = el.getAttribute('data-app-nav') ?? undefined;
    const rawParamsJson = el.getAttribute('data-app-params');
    let parsedParams: unknown = undefined;
    if (rawParamsJson) {
      try {
        parsedParams = JSON.parse(rawParamsJson);
      } catch {
        parsedParams = undefined;
      }
    }
    const normalized = NormalizeAppNavPayload({
      app: rawTarget,
      nav: rawNav,
      params: SanitizeAppNavParams(parsedParams),
    });
    if (!normalized) {
      return;
    }
    const payload: OpenAppNavigationEvent = {
      AppNameOrID: normalized.AppNameOrID,
      ...(normalized.NavItemName ? { NavItemName: normalized.NavItemName } : {}),
      ...(normalized.QueryParams ? { QueryParams: normalized.QueryParams } : {}),
    };
    this.OpenApp.emit(payload);
  }

  private openRecordLinkBadge(el: HTMLElement): void {
    const entityName = el.getAttribute('data-record-entity');
    const keysJson = el.getAttribute('data-record-keys');
    if (!entityName) return;
    let keys: Record<string, string | number> = {};
    try {
      keys = keysJson ? (JSON.parse(keysJson) as Record<string, string | number>) : {};
    } catch {
      return;
    }
    const compositeKey = this.resolveCompositeKeyForRecord(entityName, keys);
    if (!compositeKey) {
      console.warn('Record link: incomplete primary key', entityName, keysJson);
      return;
    }
    this.OpenEntityRecord.emit({ entityName, compositeKey });
  }

  private resolveCompositeKeyForRecord(
    entityName: string,
    keys: Record<string, string | number>,
    fallbackRecordId?: string
  ): CompositeKey | null {
    const entity = this.ProviderToUse?.EntityByName?.(entityName);
    if (!entity) {
      console.warn('Record link: unknown entity', entityName);
      return null;
    }
    const primaryKeyNames = entity.PrimaryKeys.map(pk => pk.Name);
    const content: MentionContent = {
      type: 'record',
      name: entityName,
      entityName,
      keys,
    };
    const compositeKey = ConversationUtility.CompositeKeyFromRecordLink(content, primaryKeyNames);
    if (compositeKey) {
      return compositeKey;
    }
    // Single primary key whose column is not named `ID` (e.g. `[[Entity|42|Label]]`)
    if (primaryKeyNames.length === 1) {
      const singleValue = fallbackRecordId ?? (keys['ID'] != null ? String(keys['ID']) : undefined);
      if (singleValue) {
        return new CompositeKey([{ FieldName: primaryKeyNames[0], Value: singleValue }]);
      }
    }
    return null;
  }

  /**
   * Starts the elapsed time updater interval for temporary messages, active agent runs,
   * and active durable workflow task graphs.
   */
  private startElapsedTimeUpdater(): void {
    if (this._isDestroyed) {
      return;
    }
    if (this.IsInProgressAIMessage || this.IsAgentRunActive || this.HasActiveWorkflowTasks) {
      // Initial update
      this.updateTimers();
      this.cdRef.markForCheck();

      // Start interval if not already running
      if (this._elapsedTimeInterval === null) {
        this._elapsedTimeInterval = setInterval(() => {
          this.updateTimers();
          // Use detectChanges to force immediate synchronous view update
          // markForCheck only schedules a check which may not happen if parent already checked
          this.cdRef.detectChanges();
        }, 1000);
      }
    }
  }

  /** Clears the elapsed time interval, if one is running. */
  private stopElapsedTimeUpdater(): void {
    if (this._elapsedTimeInterval !== null) {
      clearInterval(this._elapsedTimeInterval);
      this._elapsedTimeInterval = null;
    }
  }

  /**
   * Update all timer displays
   * Called every second by the interval timer
   */
  private updateTimers(): void {
    const currentStatus = this.message?.Status;
    this._stableIsInProgressAIMessage = this.IsAIMessage && currentStatus === 'In-Progress';
    this._stableDisplayMessage = this.computeDisplayMessage();
    this._messageClasses = this.buildMessageClasses();

    if (this._previousMessageStatus !== 'Complete' && currentStatus === 'Complete') {
      this._previousMessageStatus = 'Complete';
      if (this.IsAIMessage && this.message?.ID) {
        void this.loadTasks();
      }
    }

    // Update temporary message elapsed time
    if (this.IsInProgressAIMessage) {
      this.ElapsedTimeFormatted = this.formatElapsedTime(this.ElapsedTimeSinceLoad);
    }

    // Update agent run duration for active runs or while child workflow tasks are still running
    if (this.IsAgentRunActive || this.HasActiveWorkflowTasks) {
      const startCandidates: number[] = [];
      if (this.AgentRun?.__mj_CreatedAt) {
        const t = new Date(this.AgentRun.__mj_CreatedAt).getTime();
        if (!Number.isNaN(t)) {
          startCandidates.push(t);
        }
      }
      for (const task of (this.DetailTasks ?? [])) {
        const raw = task.StartedAt || task.__mj_CreatedAt;
        if (raw) {
          const t = new Date(raw).getTime();
          if (!Number.isNaN(t)) {
            startCandidates.push(t);
          }
        }
      }
      if (startCandidates.length > 0) {
        const earliestStart = Math.min(...startCandidates);
        this.AgentRunDurationFormatted = this.formatDurationFromMs(Math.max(0, Date.now() - earliestStart));
      }
    }

    // Update active workflow elapsed timer and poll task rows every 3s for real-time status updates
    if (this.HasActiveWorkflowTasks) {
      this.WorkflowElapsedFormatted = this.computeWorkflowElapsedFormatted();
      this._taskPollCounter = (this._taskPollCounter + 1) % 3;
      if (this._taskPollCounter === 0) {
        void this.loadTasks();
      }
    }

    // Silence only grows with time, so it has to be re-evaluated on the clock rather than on
    // change detection. This is the only path that runs while the transport is dead.
    this.refreshLivenessState();

    // The tick stops itself: change detection does not reliably reach this row once it finishes.
    if (!this.isLivenessInFlight() && !this.HasActiveWorkflowTasks && !this._tasksLoadInFlight) {
      this.stopElapsedTimeUpdater();
    }
  }

  private formatElapsedTime(elapsedTime: number): string {
    let seconds = Math.floor(elapsedTime / 1000);
    let minutes = Math.floor(seconds / 60);
    seconds = seconds % 60;
    let hours = Math.floor(minutes / 60);
    minutes = minutes % 60;
    let formattedTime = (hours > 0 ? hours + ':' : '') +
      (minutes < 10 && hours > 0 ? '0' : '') + minutes + ':' +
      (seconds < 10 ? '0' : '') + seconds;
    return formattedTime;
  }

  private formatDurationFromMs(diffMs: number): string {
    if (diffMs <= 0) {
      return '0:00';
    }

    let seconds = Math.max(1, Math.floor(diffMs / 1000));
    let minutes = Math.floor(seconds / 60);
    seconds = seconds % 60;
    let hours = Math.floor(minutes / 60);
    minutes = minutes % 60;
    let formattedTime = (hours > 0 ? hours + ':' : '') +
      (minutes < 10 && hours > 0 ? '0' : '') + minutes + ':' +
      (seconds < 10 ? '0' : '') + seconds;
    return formattedTime;
  }

  /**
   * Time since the message was created: its server creation time once it has one, else when it was first shown. An
   * agent's reply first renders as a local placeholder, before the server acknowledges the run; it takes the reply
   * row's creation time when the acknowledgement arrives, so the timer counts from when the server's row began.
   */
  public get ElapsedTimeSinceLoad(): number {
    const createdAt = this.message?.__mj_CreatedAt;
    // Never negative: the server's clock can run ahead of this browser's.
    return Math.max(0, Date.now() - (createdAt ? new Date(createdAt).getTime() : this._loadTime));
  }

  /** @deprecated Use {@link ElapsedTimeSinceLoad}. */
  public get elapsedTimeSinceLoad(): number {
    return this.ElapsedTimeSinceLoad;
  }

  public get IsAIMessage(): boolean {
    return this.message.Role?.trim().toLowerCase() === 'ai';
  }

  /** @deprecated Use {@link IsAIMessage}. */
  public get isAIMessage(): boolean {
    return this.IsAIMessage;
  }

  /**
   * The agent identity as shown in the UI: the ENGINE-resolved identity (see
   * {@link engineAgentInfo}) with the host's `assistantDisplayName` override
   * applied to the name when set. Internal logic that must compare against the
   * real agent name (e.g. {@link isConversationManager}) uses `engineAgentInfo`
   * directly, so a display override can never change routing/behavior decisions.
   */
  public get AiAgentInfo(): { name: string; iconClass: string; role: string } | null {
    const info = this.engineAgentInfo;
    if (!info) return null;
    const override = this.AssistantDisplayName?.trim();
    return override ? { ...info, name: override } : info;
  }

  /** @deprecated Use {@link AiAgentInfo}. */
  public get aiAgentInfo(): { name: string; iconClass: string; role: string } | null {
    return this.AiAgentInfo;
  }

  /** Normalized Font Awesome icon class for the assistant avatar fallback. */
  public get EffectiveAssistantIconClass(): string {
    return this.normalizeIconClass(this.AiAgentInfo?.iconClass || 'fa-robot');
  }

  /** @deprecated Use {@link EffectiveAssistantIconClass}. */
  public get effectiveAssistantIconClass(): string {
    return this.EffectiveAssistantIconClass;
  }

  /** The engine-resolved agent identity — no host display overrides applied.
   *  Protected (not private) so the template's run-details header — which labels
   *  the REAL agent's diagnostics and record link — can read it directly. */
  protected get engineAgentInfo(): { name: string; iconClass: string; role: string } | null {
    if (!this.IsAIMessage) return null;

    // Get agent ID from denormalized field (populated when message is created)
    const agentID = this.message.AgentID;

    // Look up agent from AIEngineBase cache
    if (agentID) {
      let agent: ReturnType<AIEngineBase['ReadableAgents']['find']>;
      try {
        agent = AIEngineBase.Instance?.ReadableAgents?.find(a => UUIDsEqual(a.ID, agentID));
      } catch {
        // Permission-constrained users may lack AI Agents read access.
      }
      if (agent) {
        return {
          name: agent.Name || 'AI Assistant',
          iconClass: agent.IconClass || 'fa-robot',
          role: agent.Description || 'AI Assistant'
        };
      } else {
        // Fallback to denormalized message.Agent name when a brand-new instance hasn't refreshed cache yet
        if (this.message.Agent) {
          return {
            name: this.message.Agent,
            iconClass: 'fa-robot',
            role: 'AI Assistant'
          };
        }
        // Only log if the message is complete (should have AgentID by then)
        if (this.message.Status === 'Complete') {
          console.warn('⚠️ Agent not found in cache for ID:', agentID);
        }
      }
    }
    // Note: In-progress messages won't have AgentID yet, so we don't log warnings for them

    // Default fallback for AI messages without agent info
    return {
      name: 'AI Assistant',
      iconClass: 'fa-robot',
      role: 'AI Assistant'
    };
  }

  public get IsUserMessage(): boolean {
    return this.message.Role?.trim().toLowerCase() === 'user';
  }

  /** @deprecated Use {@link IsUserMessage}. */
  public get isUserMessage(): boolean {
    return this.IsUserMessage;
  }

  /**
   * Get the actual sender name for user messages
   * Uses the denormalized User field from the view if available,
   * otherwise falls back to current user name
   */
  public get MessageSenderName(): string {
    // Use the denormalized User field from the ConversationDetail view
    // This is populated from the UserID (if present) or falls back to Conversation.UserID
    if (this.message.User) {
      return this.message.User;
    }

    // Fallback to current user name (for backwards compatibility)
    return this.CurrentUser.Name;
  }

  /** @deprecated Use {@link MessageSenderName}. */
  public get messageSenderName(): string {
    return this.MessageSenderName;
  }

  /**
   * Get the user's avatar image URL from the userAvatarMap
   * Uses fast O(1) lookup by UserID
   */
  public get UserAvatarUrl(): string | null {
    if (!this.IsUserMessage || !this.message.UserID) {
      return null;
    }
    const avatarData = this.UserAvatarMap.get(this.message.UserID);
    return avatarData?.imageUrl || null;
  }

  /** @deprecated Use {@link UserAvatarUrl}. */
  public get userAvatarUrl(): string | null {
    return this.UserAvatarUrl;
  }

  /**
   * Get the user's avatar icon class from the userAvatarMap
   * Uses fast O(1) lookup by UserID
   */
  public get UserAvatarIconClass(): string | null {
    if (!this.IsUserMessage || !this.message.UserID) {
      return null;
    }
    const avatarData = this.UserAvatarMap.get(this.message.UserID);
    return avatarData?.iconClass || null;
  }

  /** @deprecated Use {@link UserAvatarIconClass}. */
  public get userAvatarIconClass(): string | null {
    return this.UserAvatarIconClass;
  }

  public get IsConversationManager(): boolean {
    // Resolved at runtime via the conversation manager agent registered through
    // ConversationsRuntime's DefaultAgentResolver chain — explicit input wins,
    // then app-scoped Application Setting, then global Application Setting, then
    // the code-const Sage fallback. Replaces the previous hardcoded 'Sage'
    // name check. Returns false until the agent service has cached the
    // resolved agent (warmed by message-input's first routing call).
    // Compares the ENGINE-resolved name deliberately: a host assistantDisplayName
    // override renames what the user SEES, never what the component decides.
    const cmName = this.agentService.ConversationManagerAgentName;
    if (!cmName) return false;
    return this.engineAgentInfo?.name === cmName;
  }

  /** @deprecated Use {@link IsConversationManager}. */
  public get isConversationManager(): boolean {
    return this.IsConversationManager;
  }

  public get DisplayMessage(): string {
    return this._stableDisplayMessage;
  }

  /** @deprecated Use {@link DisplayMessage}. */
  public get displayMessage(): string {
    return this.DisplayMessage;
  }

  /**
   * Deduplicated (and optionally host-transformed) citations for the current message.
   * Backed by `ConversationEngine`'s zero-`RunView` `WeakMap` + detail cache so repeated
   * Angular CD passes and Overlay ↔ Full Chat Workspace switches hit O(1).
   */
  public get CitedSources(): readonly MessageCitation[] {
    const raw = this.displaySourceText();
    if (
      raw !== this._cachedCitationsRawText ||
      this.message !== this._cachedCitationsMessage ||
      this.CitationTransform !== this._cachedCitationsTransform
    ) {
      const baseCitations = GetCachedMessageCitations(this.message, raw).Citations;
      this._cachedCitationsRawText = raw;
      this._cachedCitationsMessage = this.message;
      this._cachedCitationsTransform = this.CitationTransform;
      this._cachedCitations = this.CitationTransform
        ? this.CitationTransform(baseCitations, this.message)
        : baseCitations;
    }
    return this._cachedCitations;
  }

  /**
   * Computes the display message from the current message text. Called from
   * ngDoCheck to snapshot the value; templates read _stableDisplayMessage.
   */
  private computeDisplayMessage(): string {
    const raw = this.displaySourceText();
    const hadHandoff = Boolean(this.Handoff);
    const enableInlineCitations = this.EnableInlineCitations !== false;

    // ngDoCheck calls this every pass; an unchanged Message is the same string object, so this
    // compare is a pointer check and nothing below runs until the text or inline-citation toggle changes.
    if (
      raw === this._cachedRawText &&
      hadHandoff === this._cachedHadHandoff &&
      enableInlineCitations === this._cachedEnableInlineCitations &&
      this._cachedDisplayMessage
    ) {
      return this._cachedDisplayMessage;
    }

    let text = raw;

    // For legacy Sage delegation (when no Handoff card is rendered), only show the delegation line (starts with emoji)
    if (this.IsConversationManager && text && !this.Handoff) {
      const delegationMatch = text.match(/🤖.*Delegating to.*Agent.*/);
      if (delegationMatch) {
        text = delegationMatch[0];
      }
    }

    // Transform @mentions (and inline citations when EnableInlineCitations is enabled) to HTML pills
    const transformed = this.transformMentionsToHTML(text, enableInlineCitations);

    this._cachedRawText = raw;
    this._cachedHadHandoff = hadHandoff;
    this._cachedEnableInlineCitations = enableInlineCitations;
    this._cachedDisplayMessage = transformed;

    return transformed;
  }

  /**
   * The text the bubble renders from: the stored message, with a failed agent reply formatted as the chat has always
   * shown one (see {@link FormatAgentFailureForDisplay}). Display only: the entity's text is never changed.
   */
  private displaySourceText(): string {
    const raw = this.message.Message || '';
    if (this.IsAIMessage && this.message.Status === 'Error') {
      return FormatAgentFailureForDisplay(raw, this.AiAgentInfo?.name ?? 'Agent');
    }
    return raw;
  }

  /**
   * Transform @mentions in text to HTML badge elements
   * Supports both JSON format (@{type:"agent",id:"uuid",...}) and legacy text format (@AgentName)
   * Uses inline HTML that markdown will preserve
   */
  private transformMentionsToHTML(text: string, enableInlineCitations: boolean = this.EnableInlineCitations !== false): string {
    if (!text) return '';

    const codeRanges = FindMarkdownCodeRanges(text);

    // Parse (or hit ConversationEngine O(1) cache for) inline citations
    const parsedCitations = GetCachedMessageCitations(this.message, text);

    // Parse all @{...} tokens and [[app:...]] direct app-navigation chips
    const tokens = ConversationUtility.ParseSpecialContent(text);
    const wikiOccurrences = enableInlineCitations
      ? parsedCitations.Occurrences.filter((o) => o.Syntax === 'wiki')
      : [];
    const wikiAppNavMatches = ScanWikiAppNavTokens(text, codeRanges);
    if (tokens.length === 0 && wikiOccurrences.length === 0 && wikiAppNavMatches.length === 0) {
      return text;
    }

    const mentionCitationIndexByStart = new Map<number, number>();
    if (enableInlineCitations) {
      for (const occ of parsedCitations.Occurrences) {
        if (occ.Syntax === 'mention') {
          mentionCitationIndexByStart.set(occ.StartIndex, occ.Citation.Index);
        }
      }
    }

    // Get available agents and users for name/icon lookup (only when @{...} tokens exist)
    const agents = tokens.length > 0 && this.mentionAutocomplete ? this.mentionAutocomplete.getAvailableAgents() : [];
    const users = tokens.length > 0 && this.mentionAutocomplete ? this.mentionAutocomplete.getAvailableUsers() : [];

    const replacements: Array<{ startIndex: number; endIndex: number; html: string }> = [];

    for (const token of tokens) {
      // Never transform tokens that start inside markdown code blocks or inline code spans. The brace
      // scanner already skips code while no `@{` is open; this also covers spans let through after
      // an earlier unclosed `@{` (matches ParseMessageCitations and the shared in-app link parser).
      if (IsIndexInCodeRange(token.startIndex, codeRanges)) {
        continue;
      }

      let html = '';
      switch (token.mode) {
        case 'mention': {
          const mentionContent = token.content as Omit<MentionContent, 'type'> & {
            type: MentionContent['type'] | 'skill';
            configId?: string;
            config?: string;
          };
          if (mentionContent.type === 'app') {
            const appPayload = NormalizeAppNavPayload({
              app: mentionContent.app,
              nav: mentionContent.nav,
              params: mentionContent.params,
              label: mentionContent.label ?? mentionContent.name,
            });
            html = appPayload ? this.renderAppNavHTML(appPayload) : token.originalText;
          } else {
            html = this.renderMentionHTML(
              mentionContent,
              agents,
              users,
              mentionCitationIndexByStart.get(token.startIndex)
            );
          }
          break;
        }
        case 'form':
          html = this.renderFormHTML(
            token.content as FormResponseContent
          );
          break;
        default:
          html = token.originalText;
      }
      replacements.push({ startIndex: token.startIndex, endIndex: token.endIndex, html });
    }

    for (const occ of wikiOccurrences) {
      replacements.push({
        startIndex: occ.StartIndex,
        endIndex: occ.EndIndex,
        html: this.renderWikiCitationHTML(occ.Citation),
      });
    }

    for (const appMatch of wikiAppNavMatches) {
      replacements.push({
        startIndex: appMatch.StartIndex,
        endIndex: appMatch.EndIndex,
        html: this.renderAppNavHTML(appMatch.Payload),
      });
    }

    // Sort ascending by start (outer/longer span first on ties), discard any overlap,
    // then splice in reverse order to preserve indices.
    replacements.sort((a, b) => a.startIndex - b.startIndex || b.endIndex - a.endIndex);
    const nonOverlapping: Array<{ startIndex: number; endIndex: number; html: string }> = [];
    let lastEnd = -1;
    for (const item of replacements) {
      if (item.startIndex < lastEnd) continue;
      lastEnd = item.endIndex;
      nonOverlapping.push(item);
    }

    const parts: string[] = [];
    let cursor = 0;
    for (const rep of nonOverlapping) {
      if (rep.startIndex > cursor) {
        parts.push(text.slice(cursor, rep.startIndex));
      }
      parts.push(rep.html);
      cursor = rep.endIndex;
    }
    if (cursor < text.length) {
      parts.push(text.slice(cursor));
    }

    return parts.join('');
  }

  /**
   * Escapes both HTML special characters and CommonMark inline syntax metacharacters as numeric
   * HTML character references so `<mj-markdown>` renders chip labels as literal text and never
   * synthesizes nested `<img>`, `<a>`, or emphasis elements inside an inline chip span.
   */
  private escapeChipLabelForMarkdown(text: string): string {
    return this.escapeHtml(text).replace(/[[\]()*_`~!\\:@.]/g, (ch) => `&#${ch.charCodeAt(0)};`);
  }

  private renderAppNavHTML(payload: AppNavChipPayload): string {
    const appIcon = this.resolveAppIconClass(payload.AppNameOrID);
    const label = payload.Label;
    const ariaLabel = label.toLowerCase().startsWith('open ')
      ? label
      : `Open ${label}`;
    const navAttr = payload.NavItemName
      ? ` data-app-nav="${this.escapeHtml(payload.NavItemName)}"`
      : '';
    const paramsAttr = payload.QueryParams && Object.keys(payload.QueryParams).length > 0
      ? ` data-app-params="${this.escapeHtml(JSON.stringify(payload.QueryParams))}"`
      : '';
    const leadingIcon = appIcon
      ? `<i class="${this.escapeHtml(appIcon)}" aria-hidden="true"></i>`
      : '';
    const launchIcon = `<i class="fa-solid fa-arrow-up-right-from-square app-nav-launch-icon" aria-hidden="true"></i>`;

    return (
      `<span class="mention-badge app app-nav-chip" role="link" tabindex="0"` +
      ` title="${this.escapeHtml(ariaLabel)}" aria-label="${this.escapeHtml(ariaLabel)}"` +
      ` data-app-target="${this.escapeHtml(payload.AppNameOrID)}"${navAttr}${paramsAttr}>` +
      `${leadingIcon}${this.escapeChipLabelForMarkdown(label)}${launchIcon}</span>`
    );
  }

  private resolveAppIconClass(appNameOrId: string): string {
    const apps = this.ProviderToUse?.Applications;
    if (!apps || apps.length === 0) {
      return '';
    }
    const needle = appNameOrId.trim().toLowerCase();
    const match = apps.find(
      a =>
        UUIDsEqual(a.ID, appNameOrId) ||
        a.Name?.trim().toLowerCase() === needle ||
        a.Path?.trim().toLowerCase() === needle
    );
    const rawIcon = match?.Icon?.trim();
    return rawIcon ? this.normalizeIconClass(rawIcon) : '';
  }

  private renderWikiCitationHTML(citation: MessageCitation): string {
    const entityName = citation.EntityName ?? '';
    const entity = entityName ? this.ProviderToUse?.EntityByName?.(entityName) : undefined;
    const entityDisplayName = entity?.DisplayNameOrName?.trim() || entityName;
    const iconClass = this.normalizeIconClass(entity?.Icon || 'fa-solid fa-up-right-from-square');
    const keys = citation.Keys ?? (citation.RecordID ? { ID: citation.RecordID } : {});
    const label =
      entityName && citation.DisplayName.trim().toLowerCase() === entityName.trim().toLowerCase()
        ? entityDisplayName
        : citation.DisplayName;
    const ariaLabel =
      entityDisplayName && entityDisplayName.toLowerCase() !== label.trim().toLowerCase()
        ? `Open ${label} (${entityDisplayName})`
        : `Open ${label}`;
    const indexBadge = `<span class="citation-index">[${citation.Index}]</span>`;

    return (
      `<span class="mention-badge record citation-chip" role="link" tabindex="0"` +
      ` title="${this.escapeHtml(ariaLabel)}" aria-label="${this.escapeHtml(ariaLabel)}"` +
      ` data-record-entity="${this.escapeHtml(entityName)}"` +
      ` data-record-keys="${this.escapeHtml(JSON.stringify(keys))}"` +
      ` data-citation-index="${citation.Index}">` +
      `${indexBadge}<i class="${this.escapeHtml(iconClass)}" aria-hidden="true"></i>${this.escapeHtml(label)}</span>`
    );
  }

  private renderMentionHTML(
    content: Omit<MentionContent, 'type'> & {
      type: MentionContent['type'] | 'skill';
      configId?: string;
      config?: string;
    },
    agents: Array<{ ID: string; Name?: string | null; IconClass?: string | null; LogoURL?: string | null }>,
    users: Array<{ ID: string; Name?: string | null }>,
    citationIndex?: number
  ): string {
    let name = typeof content.name === 'string' ? content.name : '';
    let iconClass = '';
    let logoURL = '';
    let configPresetName = '';
    let inlineStyle = '';

    let recordEntityDisplayName = '';

    // Look up actual name and icon if ID provided
    if (content.type === 'agent') {
      let readableAgents: Array<{ ID: string; Name?: string | null; IconClass?: string | null; LogoURL?: string | null }> | undefined;
      try {
        readableAgents = AIEngineBase.Instance?.ReadableAgents;
      } catch {
        // Permission-constrained users may lack AI Agents read access.
      }
      const agent =
        agents?.find(a => UUIDsEqual(a.ID, content.id)) ??
        readableAgents?.find(a => UUIDsEqual(a.ID, content.id));
      if (agent) {
        name = typeof agent.Name === 'string' && agent.Name ? agent.Name : name;
        iconClass = typeof agent.IconClass === 'string' ? agent.IconClass : '';
        logoURL = typeof agent.LogoURL === 'string' ? agent.LogoURL : '';
      }

      const rawConfigName = typeof content.config === 'string' ? content.config.trim() : '';
      if (rawConfigName) {
        // Check for configuration preset (suppress only if it matches the agent's default preset)
        if (content.configId && content.id && AIEngineBase.Instance) {
          try {
            const presets = AIEngineBase.Instance.GetAgentConfigurationPresets?.(content.id, true);
            if (presets && presets.length > 0) {
              const defaultPreset = presets.find(p => p.IsDefault) || presets[0];
              const isNonDefault = !UUIDsEqual(content.configId, defaultPreset?.ID);
              if (isNonDefault) {
                configPresetName = rawConfigName;
              }
            } else {
              configPresetName = rawConfigName;
            }
          } catch {
            // Permission-constrained users may lack AI Agent Configurations access; keep raw config name.
            configPresetName = rawConfigName;
          }
        } else {
          configPresetName = rawConfigName;
        }
      }
    } else if (content.type === 'user' && users) {
      const user = users.find(u => UUIDsEqual(u.ID, content.id));
      if (user?.Name) name = user.Name;
    } else if (content.type === 'entity') {
      const entity = this.mentionAutocomplete.getAvailableEntities().find(e => UUIDsEqual(e.ID, content.id));
      name = entity ? entity.DisplayNameOrName : name;
      iconClass = this.normalizeIconClass(entity?.Icon || 'fa-solid fa-table');
    } else if (content.type === 'query') {
      const query = this.mentionAutocomplete.getAvailableQueries().find(q => UUIDsEqual(q.ID, content.id));
      if (query) name = query.Name;
      iconClass = this.normalizeIconClass(this.mentionAutocomplete.getQueriesEntityIcon());
    } else if (content.type === 'skill') {
      let skill: MJAISkillEntity | undefined;
      try {
        skill = AIEngineBase.Instance?.Skills?.find(s => UUIDsEqual(s.ID, content.id));
      } catch {
        // Permission-constrained users may lack AI Skills read access; fall back to token label.
      }
      if (skill) name = skill.Name;
      iconClass = this.normalizeIconClass(skill?.IconClass || 'fa-solid fa-wand-magic-sparkles');
      // Per-skill accent color (AISkill.Color) overrides the standard skill fill. The label must
      // follow that fill, so both come from the composer chip's ResolveSkillChipColors.
      if (skill?.Color) {
        const colors = ResolveSkillChipColors(skill.Color);
        inlineStyle = ` style="background: ${this.escapeHtml(colors.Background)}; color: ${this.escapeHtml(colors.Label)}; border-color: rgba(255, 255, 255, 0.35);"`;
      }
    } else if (content.type === 'record') {
      name = name.trim();
      const entityName = typeof content.entityName === 'string' ? content.entityName.trim() : '';
      const recordEntity = entityName
        ? this.ProviderToUse?.EntityByName?.(entityName)
        : undefined;
      recordEntityDisplayName = recordEntity?.DisplayNameOrName?.trim() || entityName || 'record';
      if (name && entityName && name.toLowerCase() === entityName.toLowerCase()) {
        name = recordEntityDisplayName;
      }
      iconClass = this.normalizeIconClass(recordEntity?.Icon || 'fa-solid fa-up-right-from-square');
    }

    const iconOnly = content.type === 'record' && !name;
    const escapedName = name ? this.escapeHtml(name) : '';
    const baseType =
      content.type === 'agent' || content.type === 'entity' || content.type === 'query' || content.type === 'skill' || content.type === 'record'
        ? content.type
        : 'user';
    const typeClass =
      baseType +
      (iconOnly ? ' icon-only' : '') +
      (content.type === 'record' && citationIndex != null ? ' citation-chip' : '');

    // Build preset indicator HTML if present
    const presetIndicator = configPresetName
      ? `<span class="preset-indicator">${this.escapeHtml(configPresetName)}</span>`
      : '';
    const citationIndexBadge =
      content.type === 'record' && citationIndex != null
        ? `<span class="citation-index">[${citationIndex}]</span>`
        : '';

    const recordEntityName = typeof content.entityName === 'string' ? content.entityName.trim() : '';
    const recordOpenLabel = content.type === 'record'
      ? (name
          ? (recordEntityDisplayName && recordEntityDisplayName.toLowerCase() !== name.toLowerCase()
              ? `Open ${name} (${recordEntityDisplayName})`
              : `Open ${name}`)
          : `Open ${recordEntityDisplayName || 'record'}`)
      : '';
    const recordAttrs = content.type === 'record' && recordEntityName
      ? ` role="link" tabindex="0" title="${this.escapeHtml(recordOpenLabel)}" aria-label="${this.escapeHtml(recordOpenLabel)}" data-record-entity="${this.escapeHtml(recordEntityName)}" data-record-keys="${this.escapeHtml(JSON.stringify(ConversationUtility.RecordLinkKeyMap(content as MentionContent)))}"${citationIndex != null ? ` data-citation-index="${citationIndex}"` : ''}`
      : '';
    const agentId = content.type === 'agent' && typeof content.id === 'string' ? content.id.trim() : '';
    const agentAttrs = agentId
      ? ` tabindex="0" aria-haspopup="dialog" data-agent-id="${this.escapeHtml(agentId)}" data-agent-name="${this.escapeHtml(name)}"`
      : '';
    const extraAttrs = recordAttrs || agentAttrs;

    const safeLogoURL = typeof logoURL === 'string' && this.isSafeImageUrl(logoURL) ? logoURL.trim() : '';

    // Generate HTML based on whether we have an icon
    if (safeLogoURL) {
      return `<span class="mention-badge ${typeClass}"${inlineStyle}${extraAttrs}>${citationIndexBadge}<img src="${this.escapeHtml(safeLogoURL)}" alt="" role="presentation" />${escapedName}${presetIndicator}</span>`;
    } else if (iconClass) {
      return `<span class="mention-badge ${typeClass}"${inlineStyle}${extraAttrs}>${citationIndexBadge}<i class="${this.escapeHtml(iconClass)}" aria-hidden="true"></i>${escapedName}${presetIndicator}</span>`;
    } else {
      return `<span class="mention-badge ${typeClass}"${inlineStyle}${extraAttrs}>${citationIndexBadge}${escapedName}${presetIndicator}</span>`;
    }
  }

  /**
   * Validates that an image URL uses an allowed scheme (`https:`, `http:`, relative `/`, or
   * `data:image/`) and contains no ASCII control characters before interpolating into `<img src=...>`.
   */
  private isSafeImageUrl(rawUrl: string): boolean {
    const trimmed = rawUrl.trim();
    if (!trimmed) {
      return false;
    }
    for (let i = 0; i < trimmed.length; i++) {
      const code = trimmed.charCodeAt(i);
      if (code <= 0x1f || code === 0x7f) {
        return false;
      }
    }
    if (trimmed.startsWith('/') && !trimmed.startsWith('//')) {
      return true;
    }
    const lower = trimmed.toLowerCase();
    if (lower.startsWith('data:image/')) {
      return true;
    }
    if (lower.startsWith('https://') || lower.startsWith('http://')) {
      try {
        const parsed = new URL(trimmed);
        return parsed.protocol === 'https:' || parsed.protocol === 'http:';
      } catch {
        return false;
      }
    }
    return false;
  }

  /**
   * Normalize a Font Awesome icon class to include a style family (defaults to fa-solid)
   * so stored values that omit one (e.g. 'fa-table') still render.
   */
  private normalizeIconClass(iconClass: string): string {
    if (!iconClass) return 'fa-solid fa-table';
    if (iconClass.includes('fa-') && !/\b(fa-solid|fa-regular|fa-light|fa-thin|fa-duotone|fa-brands|fa-sharp)\b/.test(iconClass)) {
      return `fa-solid ${iconClass}`;
    }
    return iconClass;
  }

  private renderFormHTML(content: Partial<FormResponseContent>): string {
    if (content.approval) {
      return this.renderApprovalPillHTML(content);
    }
    if (!content.fields || content.fields.length === 0) {
      return FormResponseUtils.EscapeHtml(JSON.stringify(content));
    }

    // Filter out fields with empty/null/undefined values (optional fields not provided)
    const nonEmptyFields = content.fields.filter(f => {
      const value = f.value;
      return value != null && value !== '' && !(Array.isArray(value) && value.length === 0);
    });

    if (nonEmptyFields.length === 0) {
      return FormResponseUtils.EscapeHtml(JSON.stringify(content));
    }

    if (nonEmptyFields.length === 1) {
      // Single field - simple inline pill
      const field = nonEmptyFields[0];
      const value = this.formatFieldValueHtml(field);
      return `<span class="form-response-pill single-field"><i class="fa fa-check" aria-hidden="true"></i>${value}</span>`;
    } else {
      // Multiple fields - vertical question/answer layout
      const title = content.title ? FormResponseUtils.EscapeHtml(content.title) : 'Form Response';
      const fieldsHTML = nonEmptyFields.map(f => {
        const label = FormResponseUtils.EscapeHtml(f.label || f.name || '');
        const value = this.formatFieldValueHtml(f);
        return `<div class="pill-field">
          <div class="field-question">${label}</div>
          <div class="field-answer">${value}</div>
        </div>`;
      }).join('');

      return `<div class="form-response-pill multi-field">
        <div class="pill-header">
          <i class="fa fa-check-square" aria-hidden="true"></i>
          ${title}
        </div>
        <div class="pill-fields">${fieldsHTML}</div>
      </div>`;
    }
  }

  private renderApprovalPillHTML(content: Partial<FormResponseContent>): string {
    const approval = content.approval!;
    const approved = approval.decision === 'approve';
    const stateClass = approved ? 'approval-pill--approved' : 'approval-pill--rejected';
    const iconClass = approved ? 'fa-solid fa-circle-check' : 'fa-solid fa-circle-xmark';
    const statusLabel = approved ? 'Approved' : 'Rejected';
    const summaryLabel = approval.actionLabel || content.title;
    const extraFields = (content.fields ?? []).filter((f) => {
      const val = f.value;
      if (f.name === 'decision' || val == null || val === '') {
        return false;
      }
      return !(Array.isArray(val) && val.length === 0);
    });

    if (extraFields.length === 0) {
      const labelHtml = summaryLabel ? ` ${FormResponseUtils.EscapeHtml(summaryLabel)}` : '';
      return `<span class="form-response-pill single-field approval-pill ${stateClass}"><i class="${iconClass}" aria-hidden="true"></i><strong>${statusLabel}</strong>${labelHtml}</span>`;
    }

    const headerLabel = summaryLabel
      ? `${statusLabel}: ${FormResponseUtils.EscapeHtml(summaryLabel)}`
      : statusLabel;
    const fieldsHTML = extraFields
      .map((f) => {
        const label = FormResponseUtils.EscapeHtml(f.label || f.name || '');
        const value = this.formatFieldValueHtml(f);
        return `<div class="pill-field">
          <div class="field-question">${label}</div>
          <div class="field-answer">${value}</div>
        </div>`;
      })
      .join('');
    return `<div class="form-response-pill multi-field approval-pill ${stateClass}">
      <div class="pill-header">
        <i class="${iconClass}" aria-hidden="true"></i>
        ${headerLabel}
      </div>
      <div class="pill-fields">${fieldsHTML}</div>
    </div>`;
  }

  /**
   * Format a field value for HTML display using the shared FormResponseUtils.
   * This handles the inline-HTML context where values need HTML escaping.
   */
  private formatFieldValueHtml(field: { name?: string; value: unknown; label?: string; type?: string; displayValue?: string }): string {
    if (field.value == null) return '';

    // For choice types with displayValue, use it directly
    const choiceTypes = ['buttongroup', 'radio', 'dropdown', 'checkbox'];
    if (field.type && choiceTypes.includes(field.type) && field.displayValue) {
      return FormResponseUtils.EscapeHtml(field.displayValue);
    }

    // Textarea values render as formatted Markdown — agent-authored long-form content
    // (e.g. the approved Plan in the plan-approval response) is Markdown by convention,
    // and the submitted-form pill should look as good as the live form's preview did.
    // Script safety: the whole message passes through mj-markdown's stripJavaScript.
    if (field.type === 'textarea' && typeof field.value === 'string' && field.value.trim().length > 0) {
      try {
        return `<div class="field-answer-markdown">${this.markdownService.parse(field.value)}</div>`;
      } catch {
        // fall through to the escaped-plaintext path below
      }
    }

    // Delegate type-aware formatting to shared utility (no schema question available here)
    const formatted = FormResponseUtils.FormatValue(field.value, null, field.type || null);
    return FormResponseUtils.EscapeHtml(formatted);
  }

  private escapeHtml(text: string): string {
    return FormResponseUtils.EscapeHtml(text);
  }

  public get IsInProgressAIMessage(): boolean {
    return this._stableIsInProgressAIMessage;
  }

  /**
   * Whether this message offers a Stop control: an AI reply still in progress, in a conversation
   * the viewer may write to, when the host lets the viewer stop this run ({@link StopAllowed}),
   * while more than one reply is in flight (see {@link InFlightCount}).
   * The server's permission check is the real gate; this only decides whether the control is shown.
   */
  public get CanStopRun(): boolean {
    return this.IsInProgressAIMessage && !this.ReadOnly && this.AllowStopRun && this.StopAllowed !== false && this.InFlightCount > 1;
  }

  /** Stop button handler: marks the message as stopping and hands the request to the host. */
  public OnStopClick(): void {
    if (!this.CanStopRun || this.IsStopping) {
      return;
    }
    // Listeners see the request first and may veto it. Cancel propagates synchronously through
    // the message-list and chat-area re-emit bindings, so by the time emit() returns,
    // event.Cancel reflects every subscriber's answer (same contract as the response-form pair).
    const beforeEvent = new BeforeStopClickedEventArgs(this.message.ID, this.AgentRun?.ID ?? null);
    this.BeforeStopClicked.emit(beforeEvent);
    if (beforeEvent.Cancel) {
      return;
    }
    this.IsStopping = true;
    this.clearStopRetryTimer();
    this._stopRetryTimer = setTimeout(() => {
      this._stopRetryTimer = null;
      this.IsStopping = false;
      this.cdRef?.markForCheck?.();
    }, STOP_RETRY_AFTER_MS);
    this.StopRequested.emit(this.message);
  }

  private clearStopRetryTimer(): void {
    if (this._stopRetryTimer) {
      clearTimeout(this._stopRetryTimer);
      this._stopRetryTimer = null;
    }
  }

  /** @deprecated Use {@link IsInProgressAIMessage}. */
  public get isInProgressAIMessage(): boolean {
    return this.IsInProgressAIMessage;
  }

  public get IsAgentRunActive(): boolean {
    if (!this.AgentRun) {
      return false;
    }
    const status = this.AgentRun.Status?.toLowerCase();
    return status === 'in-progress' || status === 'running';
  }

  /** @deprecated Use {@link IsAgentRunActive}. */
  public get isAgentRunActive(): boolean {
    return this.IsAgentRunActive;
  }

  public get MessageStatus(): 'Complete' | 'In-Progress' | 'Error' {
    return this.message.Status || 'Complete';
  }

  /** @deprecated Use {@link MessageStatus}. */
  public get messageStatus(): 'Complete' | 'In-Progress' | 'Error' {
    return this.MessageStatus;
  }

  public GetStatusText(): string {
    switch (this.MessageStatus) {
      case 'In-Progress':
        return 'Processing...';
      case 'Error':
        return 'Failed';
      default:
        return '';
    }
  }

  /** @deprecated Use {@link GetStatusText}. */
  public getStatusText(): string {
    return this.GetStatusText();
  }

  public get IsFirstMessageInConversation(): boolean {
    return this.AllMessages.indexOf(this.message) === 0;
  }

  /** @deprecated Use {@link IsFirstMessageInConversation}. */
  public get isFirstMessageInConversation(): boolean {
    return this.IsFirstMessageInConversation;
  }

  public get IsLastMessageInConversation(): boolean {
    return this.AllMessages.indexOf(this.message) === this.AllMessages.length - 1;
  }

  /** @deprecated Use {@link IsLastMessageInConversation}. */
  public get isLastMessageInConversation(): boolean {
    return this.IsLastMessageInConversation;
  }

  /**
   * Determine if rating component should be shown inline (Option C - Hybrid).
   * Show for latest completed AI message that user hasn't rated yet.
   * For older/already-rated messages, ratings accessible via gear menu.
   */
  public ShouldShowRating(): boolean {
    // Must be an AI message
    if (!this.IsAIMessage) return false;

    // Must be completed (not in progress or failed)
    if (this.MessageStatus !== 'Complete') return false;

    // Must not be editing
    if (this.IsEditing) return false;

    // Must be the last message in conversation
    if (!this.IsLastMessageInConversation) return false;

    // Check if current user has already rated this message
    if (this.Ratings && this.Ratings.length > 0) {
      const currentUserId = this.CurrentUser?.ID;
      const userHasRated = this.Ratings.some(r => UUIDsEqual(r.UserID, currentUserId));

      // If user already rated, don't show inline (accessible via gear menu)
      if (userHasRated) return false;
    }

    // Show inline rating for latest completed AI message not yet rated by user
    return true;
  }

  /** @deprecated Use {@link ShouldShowRating}. */
  public shouldShowRating(): boolean {
    return this.ShouldShowRating();
  }

  /**
   * Check if message has any ratings (for gear icon badge)
   */
  public HasRatings(): boolean {
    return !!(this.Ratings && this.Ratings.length > 0);
  }

  /** @deprecated Use {@link HasRatings}. */
  public hasRatings(): boolean {
    return this.HasRatings();
  }

  /**
   * Get rating count for badge display on gear icon
   */
  public GetRatingCount(): number {
    return this.Ratings?.length || 0;
  }

  /** @deprecated Use {@link GetRatingCount}. */
  public getRatingCount(): number {
    return this.GetRatingCount();
  }

  /**
   * Get thumbs up count (ratings >= 8)
   */
  public GetThumbsUpCount(): number {
    return this.Ratings?.filter(r => r.Rating ? r.Rating >= 8 : false).length || 0;
  }

  /** @deprecated Use {@link GetThumbsUpCount}. */
  public getThumbsUpCount(): number {
    return this.GetThumbsUpCount();
  }

  /**
   * Get thumbs down count (ratings <= 3)
   */
  public GetThumbsDownCount(): number {
    return this.Ratings?.filter(r => r.Rating ? r.Rating <= 3 : false).length || 0;
  }

  /** @deprecated Use {@link GetThumbsDownCount}. */
  public getThumbsDownCount(): number {
    return this.GetThumbsDownCount();
  }

  /**
   * Determine if pin/delete actions should show inline (with rating buttons).
   * Show for latest completed AI message that user hasn't rated yet.
   */
  public ShouldShowInlineActions(): boolean {
    // Same logic as shouldShowRating - latest unrated message
    return this.ShouldShowRating();
  }

  /** @deprecated Use {@link ShouldShowInlineActions}. */
  public shouldShowInlineActions(): boolean {
    return this.ShouldShowInlineActions();
  }

  private static readonly SUPPORTING_ARTIFACTS_EXPANDED_SETTING_KEY = 'mj.conversations.supportingArtifactsExpanded';
  private static readonly EMPTY_ARTIFACTS: MessageArtifactRef[] = [];

  private _lastArtifactsInput: MessageArtifactRef[] | null = null;
  private _sortedDisplayArtifactsCache: MessageArtifactRef[] = MessageItemComponent.EMPTY_ARTIFACTS;
  private _supportingArtifactsCache: MessageArtifactRef[] = MessageItemComponent.EMPTY_ARTIFACTS;
  private _lastSingleArtifact: MJArtifactEntity | null = null;
  private _lastSingleArtifactVersion: MJArtifactVersionEntity | null = null;
  private _singleArtifactCache: MessageArtifactRef[] = MessageItemComponent.EMPTY_ARTIFACTS;

  /**
   * Whether the Supporting Artifacts grid is expanded when a message has multiple artifacts.
   * Defaults to `false` (collapsed) when unset and persists the user's global preference via `UserInfoEngine`.
   */
  public IsSupportingArtifactsExpanded: boolean = MessageItemComponent.readSupportingArtifactsExpandedPref();

  private static readSupportingArtifactsExpandedPref(): boolean {
    try {
      const raw = UserInfoEngine.Instance?.GetSetting(MessageItemComponent.SUPPORTING_ARTIFACTS_EXPANDED_SETTING_KEY);
      if (raw === 'true') {
        return true;
      }
      if (raw === 'false') {
        return false;
      }
    } catch {
      // Fallback when UserInfoEngine is not initialized (e.g., unit test harnesses)
    }
    return false;
  }

  public ToggleSupportingArtifacts(event?: Event): void {
    event?.stopPropagation();
    this.IsSupportingArtifactsExpanded = !this.IsSupportingArtifactsExpanded;
    try {
      UserInfoEngine.Instance?.SetSettingDebounced(
        MessageItemComponent.SUPPORTING_ARTIFACTS_EXPANDED_SETTING_KEY,
        String(this.IsSupportingArtifactsExpanded)
      );
    } catch {
      // Ignore in test harnesses without UserInfoEngine
    }
    this.cdRef.detectChanges();
  }

  /**
   * The artifacts to render under this message, one card each, ordered chronologically
   * (`version.__mj_CreatedAt` / `artifact.__mj_CreatedAt` ascending) so intermediate
   * step outputs appear first and the final deliverable appears last.
   * Prefers the `artifacts` array; falls back to the legacy single `artifact`/`artifactVersion`
   * inputs so older callers that set only those keep working.
   */
  public get DisplayArtifacts(): MessageArtifactRef[] {
    if (this.Artifacts && this.Artifacts.length > 0) {
      if (this.Artifacts.length === 1) {
        return this.Artifacts;
      }
      if (this._lastArtifactsInput !== this.Artifacts) {
        this._lastArtifactsInput = this.Artifacts;
        const indexed = this.Artifacts.map((item, idx) => {
          const rawDate = item.version?.__mj_CreatedAt ?? item.artifact?.__mj_CreatedAt ?? null;
          const timeMs = rawDate ? new Date(rawDate).getTime() : NaN;
          return { item, idx, timeMs };
        });
        indexed.sort((a, b) => {
          if (!Number.isNaN(a.timeMs) && !Number.isNaN(b.timeMs) && a.timeMs !== b.timeMs) {
            return a.timeMs - b.timeMs;
          }
          return a.idx - b.idx;
        });
        this._sortedDisplayArtifactsCache = indexed.map((entry) => entry.item);
        this._supportingArtifactsCache = this._sortedDisplayArtifactsCache.slice(0, -1);
      }
      return this._sortedDisplayArtifactsCache;
    }
    if (this.Artifact && this.artifactVersion) {
      if (
        this._lastSingleArtifact !== this.Artifact ||
        this._lastSingleArtifactVersion !== this.artifactVersion
      ) {
        this._lastSingleArtifact = this.Artifact;
        this._lastSingleArtifactVersion = this.artifactVersion;
        this._singleArtifactCache = [{ artifact: this.Artifact, version: this.artifactVersion }];
      }
      return this._singleArtifactCache;
    }
    return MessageItemComponent.EMPTY_ARTIFACTS;
  }

  /** @deprecated Use {@link DisplayArtifacts}. */
  public get displayArtifacts(): MessageArtifactRef[] {
    return this.DisplayArtifacts;
  }

  /**
   * Earlier step-output artifacts (`#1 .. #N-1`) when this message carries multiple artifacts.
   * Rendered in a compact, collapsible 2-column grid above the featured final deliverable.
   */
  public get SupportingArtifacts(): MessageArtifactRef[] {
    const all = this.DisplayArtifacts;
    return all.length > 1 ? this._supportingArtifactsCache : MessageItemComponent.EMPTY_ARTIFACTS;
  }

  /**
   * The final deliverable artifact (created last) when this message carries multiple artifacts,
   * or the sole artifact when there is only one.
   */
  public get PrimaryArtifact(): MessageArtifactRef | null {
    const all = this.DisplayArtifacts;
    return all.length > 0 ? all[all.length - 1] : null;
  }

  public get HasArtifact(): boolean {
    return this.DisplayArtifacts.length > 0;
  }

  /** @deprecated Use {@link HasArtifact}. */
  public get hasArtifact(): boolean {
    return this.HasArtifact;
  }

  /**
   * Label for a pending artifact. Says what is happening as well as to what — a bare artifact name
   * beside a spinner reads as a title, not as progress, which is the confusion this whole change
   * exists to remove. Matches the media previews' "Loading image..." phrasing.
   */
  public PendingLabel(pending: MessagePendingArtifactRef): string {
    return pending.artifactName ? `Loading ${pending.artifactName}...` : 'Loading attachment...';
  }

  /** @deprecated Use {@link PendingLabel}. */
  public pendingLabel(pending: MessagePendingArtifactRef): string {
    return this.PendingLabel(pending);
  }

  /**
   * The pending artifacts that still have no card of their own, filtered per artifact rather than
   * suppressed wholesale: a message can hold a loaded report and an in-flight image at once, and
   * gating on `displayArtifacts.length` would leave that image's window silent.
   */
  public get PendingArtifactPlaceholders(): readonly MessagePendingArtifactRef[] {
    // Shared constant in the steady state, which the parent now keeps us in most of the time by
    // only publishing artifacts that are genuinely still loading. The component is CheckAlways and
    // runs a per-second refresh while an agent run is active, so allocating here would cost for
    // the life of every message.
    if (this.PendingArtifacts.length === 0) {
      return NO_PENDING_ARTIFACTS;
    }
    // Case-insensitive, not string equality: these two IDs come from different sources — one from the
    // conversation query, one off a loaded entity — and SQL Server returns upper-case UUIDs where
    // PostgreSQL returns lower-case. A case-sensitive match left a placeholder sitting above the
    // very card it was waiting for. See guides/UUID_COMPARISON_GUIDE.md.
    // A set-based exclude, not a nested `.some(UUIDsEqual(...))`: this getter is re-read on every
    // change-detection pass of a CheckAlways component, once per message.
    const loadedIds = this.DisplayArtifacts.map(a => a.artifact.ID);
    return ExcludeByUUIDs(this.PendingArtifacts, loadedIds, p => p.artifactId);
  }

  /** @deprecated Use {@link PendingArtifactPlaceholders}. */
  public get pendingArtifactPlaceholders(): readonly MessagePendingArtifactRef[] {
    return this.PendingArtifactPlaceholders;
  }

  /**
   * Check if the artifact is a system-only artifact
   */
  public get IsSystemArtifact(): boolean {
    return this.Artifact?.Visibility === 'System Only';
  }

  /** @deprecated Use {@link IsSystemArtifact}. */
  public get isSystemArtifact(): boolean {
    return this.IsSystemArtifact;
  }

  /**
   * Unified time pill text for all AI message states
   * Returns the appropriate time display based on message state:
   * - Temporary messages (in-progress): Live elapsed time
   * - Active agent runs / active workflow task graphs: Live duration (updated every second)
   * - Completed messages: Final generation time (including any child workflow task graph)
   * - Failed messages: Time before failure
   */
  public get TimePillText(): string | null {
    return this.calculateTimePillText();
  }

  // ── A stopped reply ──────────────────────────────────────────────────────────────────────
  /** The message the Continue control sends; the next turn then resumes the stopped run. */
  public static readonly ContinueMessage = 'Continue where you left off';

  /** True when the reply's run was cancelled, by the user or otherwise. */
  public get IsStoppedRun(): boolean {
    return this.AgentRun?.Status === MJAIAgentRunEntityExtended.CancelledStatus;
  }

  /** True when the user stopped the reply's run (the stopped reply, as against a timeout). */
  public get WasStoppedByUser(): boolean {
    return MJAIAgentRunEntityExtended.IsUserStopped(this.AgentRun?.Status, this.AgentRun?.CancellationReason);
  }

  /** The "N steps kept" line under a stopped reply; null when the run kept nothing or was not stopped. */
  public get StoppedLineText(): string | null {
    if (!this.IsStoppedRun) {
      return null;
    }
    const steps = this.AgentRunStepCount;
    return steps > 0 ? `${steps} ${steps === 1 ? 'step' : 'steps'} kept` : null;
  }

  /**
   * Whether the Continue control is offered: the last message in the conversation is a reply the
   * user stopped, the viewer may write, and the host allows stopping ({@link AllowStopRun}). Any
   * message resumes the run; this one says so.
   */
  public get CanContinueStoppedRun(): boolean {
    return this.WasStoppedByUser && this.IsLastMessageInConversation && !this.ReadOnly && this.AllowStopRun !== false;
  }

  /** The Continue control: sends {@link ContinueMessage} the way a suggested response is sent. */
  public OnContinueClick(): void {
    if (!this.CanContinueStoppedRun) {
      return;
    }
    this.SuggestedResponseSelected.emit({ text: MessageItemComponent.ContinueMessage });
  }

  /** @deprecated Use {@link TimePillText}. */
  public get timePillText(): string | null {
    return this.TimePillText;
  }

  private calculateTimePillText(): string | null {
    if (this.IsUserMessage) {
      return null;
    }

    // A stopped run: neutral, named as such, with the time it ran before the stop.
    if (this.IsStoppedRun) {
      const duration = this.AgentRunDuration ?? this.FormattedGenerationTime;
      return duration ? `Stopped · ${duration}` : 'Stopped';
    }

    // For temporary messages (in-progress), show live elapsed time
    if (this.IsInProgressAIMessage) {
      return this.ElapsedTimeFormatted;
    }

    // For active agent runs or active child workflow task graphs, keep the pill ticking live
    if (this.IsAgentRunActive || this.HasActiveWorkflowTasks) {
      return this.AgentRunDuration ?? this.WorkflowDurationDisplay;
    }

    // For completed/failed messages with an agent run (and optional child workflow tasks),
    // use the combined agentRun + workflow task span.
    if (this.AgentRun?.__mj_CreatedAt && this.AgentRun?.__mj_UpdatedAt) {
      return this.AgentRunDuration;
    }

    if ((this.DetailTasks?.length ?? 0) > 0) {
      return this.WorkflowDurationDisplay;
    }

    // No agent run — fall back to message entity timestamps.
    const fromMessage = this.FormattedGenerationTime;
    if (fromMessage) {
      return fromMessage;
    }

    // Last resort: the live elapsed-time string is frozen at the value it had
    // when status flipped to Complete (the interval is cleared in ngDoCheck). If
    // the same component instance handled the in-progress phase, this is the
    // accurate duration the user just watched tick. If the message arrived already
    // complete (no in-progress phase observed), `_elapsedTimeFormatted` is still
    // its initial '0:00' — return null in that case so the time pill doesn't render
    // a misleading zero.
    return this.ElapsedTimeFormatted !== '0:00' ? this.ElapsedTimeFormatted : null;
  }

  public get FormattedGenerationTime(): string | null {
    // Only show generation time for AI messages
    if (this.IsUserMessage || !this.message.__mj_CreatedAt || !this.message.__mj_UpdatedAt) {
      return null;
    }

    // Calculate generation time from created -> updated timestamps
    const createdAt = new Date(this.message.__mj_CreatedAt);
    const updatedAt = new Date(this.message.__mj_UpdatedAt);
    const diffMs = updatedAt.getTime() - createdAt.getTime();

    // If no time difference, don't show (e.g., not yet completed)
    if (diffMs <= 0) {
      return null;
    }

    const seconds = diffMs / 1000;

    if (seconds < 1) {
      return `${Math.round(diffMs)}ms`;
    } else if (seconds < 60) {
      return `${seconds.toFixed(1)}s`;
    } else {
      const mins = Math.floor(seconds / 60);
      const secs = Math.floor(seconds % 60);
      return `${mins}m ${secs}s`;
    }
  }

  /** @deprecated Use {@link FormattedGenerationTime}. */
  public get formattedGenerationTime(): string | null {
    return this.FormattedGenerationTime;
  }

  /**
   * Returns the cached CSS class string. Updated in ngDoCheck so the value
   * is stable within a single change detection cycle, preventing
   * ExpressionChangedAfterItHasBeenCheckedError.
   */
  public get MessageClasses(): string {
    return this._messageClasses;
  }

  /** @deprecated Use {@link MessageClasses}. */
  public get messageClasses(): string {
    return this.MessageClasses;
  }

  /**
   * Returns turn-origin provenance metadata (`Routine`, `Wake`, `Email`, `SMS`, `Phone`, etc.)
   * when this message carries a non-null `SourceTypeID`, or `null` for direct user chat.
   */
  public get SourceProvenanceBadge(): MessageSourceBadge | null {
    return this.message ? ResolveMessageSourceBadge(this.message) : null;
  }

  private buildMessageClasses(): string {
    const classes: string[] = ['message-item'];
    if (this.IsAIMessage) {
      classes.push('ai-message');
      if (this.IsInProgressAIMessage) {
        classes.push('in-progress');
        if (this.IsStreaming) {
          classes.push('streaming');
        }
      }
    } else if (this.IsUserMessage) {
      classes.push('user-message');
    }
    if (this.message?.IsPinned) {
      classes.push('pinned');
    }
    if (this.IsEditing) {
      classes.push('editing');
    }
    if (this.PendingReplace) {
      classes.push('pending-replace');
    }
    if (this.ForkRail === 'Inherited') {
      classes.push('fork-rail-inherited');
    } else if (this.ForkRail === 'Own') {
      classes.push('fork-rail-own');
    }
    if (this.Handoff) {
      classes.push('handoff-source');
      if (this.Handoff.Status !== 'Failed') {
        classes.push('msg--handed', 'handoff-source-transferred');
      }
    }
    if (this.HandedOffFrom) {
      classes.push('target-block', 'handoff-target');
    }
    return classes.join(' ');
  }

  public get IsMessageEdited(): boolean {
    // Only show edited badge if user actually edited the message content
    // The OriginalMessageChanged flag is set server-side when the Message field changes on update
    if (!this.IsUserMessage) {
      return false;
    }
    return this.message.OriginalMessageChanged === true;
  }

  /** @deprecated Use {@link IsMessageEdited}. */
  public get isMessageEdited(): boolean {
    return this.IsMessageEdited;
  }

  public OnEditClick(): void {
    if (!this.IsProcessing && !this.IsEditing) {
      this.StartEditing();
    }
  }

  /** @deprecated Use {@link OnEditClick}. */
  public onEditClick(): void {
    return this.OnEditClick();
  }

  public StartEditing(): void {
    this.originalText = this.message.Message || '';
    this.EditedText = this.originalText;
    this.IsEditing = true;
    this.EditingChanged.emit(true);

    // Focus textarea after Angular renders it
    Promise.resolve().then(() => {
      const textarea = document.querySelector('.message-edit-textarea') as HTMLTextAreaElement;
      if (textarea) {
        textarea.focus();
        textarea.setSelectionRange(textarea.value.length, textarea.value.length);
      }
      this.cdRef.detectChanges();
    });
  }

  /** @deprecated Use {@link StartEditing}. */
  public startEditing(): void {
    return this.StartEditing();
  }

  public CancelEditing(): void {
    this.closeEditor();
  }

  /** @deprecated Use {@link CancelEditing}. */
  public cancelEditing(): void {
    return this.CancelEditing();
  }

  /**
   * Saves the edit. With forking on, hands the text to the host, which saves it as a new fork; this row is
   * not changed. With forking off, saves the text on this row (the server marks it edited) and, for the
   * latest user message, then asks the host to rerun its turn. A failed save keeps the editor open.
   */
  public async SaveEdit(): Promise<void> {
    const text = this.EditedText.trim();
    const mode = this.EditMode;
    if (!text || this.EditedText === this.originalText || mode == null) {
      this.CancelEditing();
      return;
    }
    if (mode === 'Fork') {
      this.EditResendRequested.emit({ Message: this.message, NewText: text });
      this.closeEditor();
      return;
    }
    const previous = this.message.Message;
    this.message.Message = text;
    if (!(await this.message.Save())) {
      this.message.Message = previous;
      MJNotificationService.Instance.CreateSimpleNotification('Could not save the message', 'error', 3000);
      this.cdRef.detectChanges();
      return;
    }
    this.closeEditor();
    this.MessageEdited.emit(this.message);
    if (mode === 'Resend') {
      this.ResendInPlaceRequested.emit(this.message);
    }
  }

  /** Closes the inline editor, tells the list, and renders. */
  private closeEditor(): void {
    const wasEditing = this.IsEditing;
    this.IsEditing = false;
    this.EditedText = '';
    this.originalText = '';
    if (wasEditing) {
      this.EditingChanged.emit(false);
    }
    this.cdRef.detectChanges();
  }

  /** @deprecated Use {@link SaveEdit}. */
  public async saveEdit(): Promise<void> {
    return this.SaveEdit();
  }

  public OnEditKeydown(event: KeyboardEvent): void {
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      this.CancelEditing();
    } else if (event.key === 'Enter' && !event.shiftKey) {
      event.preventDefault();
      void this.SaveEdit();
    }
  }

  /** @deprecated Use {@link OnEditKeydown}. */
  public onEditKeydown(event: KeyboardEvent): void {
    return this.OnEditKeydown(event);
  }

  public OnDeleteClick(): void {
    if (!this.IsProcessing) {
      this.DeleteClicked.emit(this.message);
    }
  }

  /** @deprecated Use {@link OnDeleteClick}. */
  public onDeleteClick(): void {
    return this.OnDeleteClick();
  }

  public async PinMessage(): Promise<void> {
    // Optimistic update — toggle immediately so the UI responds at once
    const previousValue = this.message.IsPinned;
    this.message.IsPinned = !previousValue;
    this.cdRef.detectChanges();

    const saved = await SavePinState(this.ProviderToUse, this.message.ID, !previousValue);
    if (!saved) {
      // Revert on failure
      this.message.IsPinned = previousValue;
      this.cdRef.detectChanges();
      console.error('Failed to save pin state for message', this.message.ID);
    } else {
      // Notify parent so it can patch the conversation cache in-place.
      // Without this, navigating away and back rebuilds entities from stale cache data,
      // causing the pin state to appear lost until the next full page reload.
      this.MessagePinToggled.emit(this.message);
    }
  }

  public OnTestFeedbackClick(): void {
    if (!this.IsProcessing) {
      this.TestFeedbackClicked.emit(this.message);
    }
  }

  /** @deprecated Use {@link OnTestFeedbackClick}. */
  public onTestFeedbackClick(): void {
    return this.OnTestFeedbackClick();
  }

  /**
   * True for an AI reply that is finished and not being edited, for a person who may write, so a new
   * reply can be asked for: as a fork while the person may fork, else in place on the latest answer only.
   */
  public get CanRegenerate(): boolean {
    const offered = this.CanFork !== false || (this.InPlaceRole ?? null) === 'Answer';
    return offered && this.IsAIMessage && !this.ReadOnly && !this.IsProcessing && !this.IsEditing && this.MessageStatus !== 'In-Progress';
  }

  /**
   * Fork from here (a new fork that replaces this message): only on a finished user message the current
   * person wrote (the author rule of Edit), when the person may write and may fork, not while processing
   * or editing. Not on agent answers; Regenerate covers those.
   */
  public get CanStartFork(): boolean {
    return this.CanFork !== false && !this.ReadOnly && !this.IsProcessing && !this.IsEditing && !!this.message?.ID
      && this.MessageStatus === 'Complete' && this.IsUserMessage && this.isOwnMessage();
  }

  /** True when the current person wrote this message. */
  private isOwnMessage(): boolean {
    return !!this.message.UserID && UUIDsEqual(this.message.UserID, this.CurrentUser?.ID);
  }

  /** Edit: only the author of a finished user message who may write, when the host allows edits and {@link EditMode} is not null. */
  public get CanEdit(): boolean {
    return this.EditMode != null && this.AllowMessageEdit && this.IsUserMessage && !this.ReadOnly && !this.IsEditing
      && this.MessageStatus === 'Complete' && this.isOwnMessage();
  }

  /**
   * True when the row shows its action group (Edit and Fork from here on a user message, Regenerate on an
   * older answer): a finished row, not being edited, while nothing is processing, for a person who may write.
   */
  public get ShowsActionGroup(): boolean {
    return !this.IsEditing && !this.IsProcessing && this.MessageStatus === 'Complete' && !this.ReadOnly
      && (this.CanEdit || this.CanStartFork || this.ShowsHeaderRegenerate);
  }

  /** Regenerate in the header's action group: an answer that is not the last message (the last one carries it in its footer). */
  public get ShowsHeaderRegenerate(): boolean {
    return this.CanRegenerate && !this.IsLastMessage;
  }

  /** Regenerate in the footer of the last message. */
  public get ShowsFooterRegenerate(): boolean {
    return this.CanRegenerate && this.IsLastMessage;
  }

  /** True when the last message shows its footer: not while this row or another row of the view is being edited. */
  public get ShowsFooter(): boolean {
    return !this.IsEditing && !this.EditOpenElsewhere && this.IsLastMessage
      && (this.IsConversationOwner || (this.IsAIMessage && this.MessageStatus === 'Complete'));
  }

  /** Asks the host to fork the conversation at this message; the click does not reach the message bubble. */
  public OnForkClick(event: Event): void {
    event.stopPropagation();
    if (this.CanStartFork) {
      this.ForkRequested.emit(this.message);
    }
  }

  /** Asks the host for a new reply in place of this one, when {@link CanRegenerate} allows it. */
  public OnRegenerateClick(): void {
    if (this.CanRegenerate) {
      this.RegenerateRequested.emit(this.message);
    }
  }

  /** @deprecated Use {@link OnRegenerateClick}. */
  public OnRetryClick(): void {
    this.OnRegenerateClick();
  }

  /** @deprecated Use {@link OnRegenerateClick}. */
  public onRetryClick(): void {
    this.OnRegenerateClick();
  }

  public OnArtifactClick(): void {
    if (this.HasArtifact && this.Artifact) {
      this.ArtifactClicked.emit({
        artifactId: this.Artifact.ID,
        versionId: this.artifactVersion?.ID
      });
    }
  }

  /** @deprecated Use {@link OnArtifactClick}. */
  public onArtifactClick(): void {
    return this.OnArtifactClick();
  }

  public OnArtifactActionPerformed(event: {action: string; artifact: MJArtifactEntity; version?: MJArtifactVersionEntity}): void {
    // Handle artifact actions from inline-artifact component
    if (event.action === 'open') {
      this.ArtifactClicked.emit({
        artifactId: event.artifact.ID,
        versionId: event.version?.ID
      });
    } else {
      // Emit other actions to parent
      this.ArtifactActionPerformed.emit({ action: event.action, artifactId: event.artifact.ID });
    }
  }

  /** @deprecated Use {@link OnArtifactActionPerformed}. */
  public onArtifactActionPerformed(event: {action: string; artifact: MJArtifactEntity; version?: MJArtifactVersionEntity}): void {
    return this.OnArtifactActionPerformed(event);
  }

  public ToggleReaction(type: 'like' | 'comment'): void {
    // TODO: Implement reaction toggling
    console.log('Toggle reaction:', type, 'for message:', this.message.ID);
  }

  /** @deprecated Use {@link ToggleReaction}. */
  public toggleReaction(type: 'like' | 'comment'): void {
    return this.ToggleReaction(type);
  }

  public OnSaveArtifact(event: Event): void {
    event.stopPropagation();
    // TODO: Implement artifact save
    console.log('Save artifact for message:', this.message.ID);
  }

  /** @deprecated Use {@link OnSaveArtifact}. */
  public onSaveArtifact(event: Event): void {
    return this.OnSaveArtifact(event);
  }

  public OnShareArtifact(event: Event): void {
    event.stopPropagation();
    // TODO: Implement artifact share
    console.log('Share artifact for message:', this.message.ID);
  }

  /** @deprecated Use {@link OnShareArtifact}. */
  public onShareArtifact(event: Event): void {
    return this.OnShareArtifact(event);
  }

  public OnExportArtifact(event: Event): void {
    event.stopPropagation();
    // TODO: Implement artifact export
    console.log('Export artifact for message:', this.message.ID);
  }

  /** @deprecated Use {@link OnExportArtifact}. */
  public onExportArtifact(event: Event): void {
    return this.OnExportArtifact(event);
  }

  /**
   * Handle attachment thumbnail click
   * Emits the attachment for the parent to display in the image viewer
   */
  public OnAttachmentClick(attachment: MessageAttachment): void {
    this.AttachmentClicked.emit(attachment);
  }

  /** @deprecated Use {@link OnAttachmentClick}. */
  public onAttachmentClick(attachment: MessageAttachment): void {
    return this.OnAttachmentClick(attachment);
  }

  /**
   * An image in the message text was clicked: open it in the chat's image viewer, the way an
   * attachment thumbnail opens there.
   */
  public OnMarkdownImageClicked(image: ImageClickedEventArgs): void {
    this.AttachmentClicked.emit({
      id: image.Src,
      type: 'Image',
      mimeType: '',
      fileName: image.Alt || null,
      sizeBytes: 0,
      contentUrl: image.Src,
    });
  }

  /**
   * Check if message has any attachments
   */
  public get HasAttachments(): boolean {
    return this.Attachments && this.Attachments.length > 0;
  }

  /** @deprecated Use {@link HasAttachments}. */
  public get hasAttachments(): boolean {
    return this.HasAttachments;
  }

  /**
   * Get only image attachments
   */
  public get ImageAttachments(): MessageAttachment[] {
    return this.Attachments?.filter(a => a.type === 'Image') || [];
  }

  /** @deprecated Use {@link ImageAttachments}. */
  public get imageAttachments(): MessageAttachment[] {
    return this.ImageAttachments;
  }

  /**
   * Format file size for display
   */
  public FormatFileSize(bytes: number): string {
    if (bytes < 1024) return bytes + ' B';
    if (bytes < 1024 * 1024) return (bytes / 1024).toFixed(1) + ' KB';
    return (bytes / (1024 * 1024)).toFixed(1) + ' MB';
  }

  /** @deprecated Use {@link FormatFileSize}. */
  public formatFileSize(bytes: number): string {
    return this.FormatFileSize(bytes);
  }

  /** Compact UPPERCASE badge label (artifact-type name wins over file extension). */
  public BadgeTextFor(attachment: MessageAttachment): string {
    return BadgeTextForAttachment(attachment);
  }

  /** @deprecated Use {@link BadgeTextFor}. */
  public badgeTextFor(attachment: MessageAttachment): string {
    return this.BadgeTextFor(attachment);
  }

  /**
   * Whether this message has an associated agent run
   * Based on whether the message has an AgentID (not whether agentRun object is loaded)
   */
  public get HasAgentRun(): boolean {
    return !!this.message?.AgentID;
  }

  /** @deprecated Use {@link HasAgentRun}. */
  public get hasAgentRun(): boolean {
    return this.HasAgentRun;
  }

  /**
   * Whether the agent-run gear's expanded panel would actually render anything —
   * used to gate the gear button itself so it doesn't appear as a dead control
   * that opens an empty popup. The panel hosts, in order: the run-details section
   * (only when `showAgentRunDetails`), associated tasks, and (non-last messages
   * only) the delete / rating / pin overflow. With `showAgentRunDetails=false` and
   * none of those enabled — a white-labeled end-user surface — the gear vanishes
   * entirely instead of opening onto nothing.
   *
   * Each arm below mirrors the corresponding template condition EXACTLY; keep them
   * in lockstep with `message-item.component.html`'s `.agent-details-panel` block.
   *
   * Defaults leave it unchanged: with `showAgentRunDetails=true` (the default) this
   * is unconditionally true, so the gear renders exactly as before — including the
   * pre-existing window where `agentRun` hasn't loaded yet and the panel is briefly
   * empty. That window is deliberately preserved (byte-identical defaults) rather
   * than fixed here.
   */
  public get HasAgentDetailsPanelContent(): boolean {
    // Run-details enabled → gear shows for any agent-run message (the button
    // already AND-gates hasAgentRun), exactly as before the gate existed — even
    // before the agentRun object finishes loading. This keeps the default
    // (showAgentRunDetails=true) byte-identical.
    if (this.ShowAgentRunDetails) return true;
    if (this.DetailTasks.length > 0) return true;
    if (!this.IsLastMessage) {
      if (this.AllowMessageDelete && this.IsConversationOwner) return true;
      if (this.AllowPinning) return true;
      // The rating only renders inside the template's `messageStatus === 'Complete'`
      // branch, so an incomplete/errored message must NOT count it as content —
      // otherwise the gear reappears over an empty panel, which is the whole bug
      // this getter exists to prevent.
      if (this.ShowMessageRating && this.MessageStatus === 'Complete') return true;
    }
    return false;
  }

  /** @deprecated Use {@link HasAgentDetailsPanelContent}. */
  public get hasAgentDetailsPanelContent(): boolean {
    return this.HasAgentDetailsPanelContent;
  }

  /**
   * Toggle the agent details panel expansion
   */
  public async ToggleAgentDetails(): Promise<void> {
    this.IsAgentDetailsExpanded = !this.IsAgentDetailsExpanded;

    // Load tasks when expanding if not already loaded
    if (this.IsAgentDetailsExpanded && !this.tasksLoaded) {
      await this.loadTasks();
    }

    this.cdRef.detectChanges();
  }

  /** @deprecated Use {@link ToggleAgentDetails}. */
  public async toggleAgentDetails(): Promise<void> {
    return this.ToggleAgentDetails();
  }

  /**
   * Load tasks associated with this conversation detail
   */
  private async loadTasks(): Promise<void> {
    if (!this.message?.ID || !this.CurrentUser) {
      return;
    }
    if (this._tasksLoadInFlight) {
      this._tasksReloadQueued = true;
      return;
    }

    this._tasksLoadInFlight = true;
    try {
      const safeMsgId = this.message.ID.replace(/'/g, "''");
      const safeParentId = this.message.ParentID ? this.message.ParentID.replace(/'/g, "''") : null;
      const extraFilter = safeParentId
        ? `ConversationDetailID='${safeMsgId}' OR (ConversationDetailID='${safeParentId}' AND ParentID IS NULL)`
        : `ConversationDetailID='${safeMsgId}'`;

      const rv = RunView.FromMetadataProvider(this.ProviderToUse);
      const result = await rv.RunView<MJTaskEntity>(
        {
          EntityName: 'MJ: Tasks',
          ExtraFilter: extraFilter,
          OrderBy: '__mj_CreatedAt ASC',
          ResultType: 'entity_object',
          BypassCache: true
        },
        this.CurrentUser
      );

      if (this._isDestroyed) {
        return;
      }
      if (result.Success) {
        const allTasks = result.Results || [];
        if (safeParentId) {
          this.DetailTasks = allTasks.filter((t) => UUIDsEqual(t.ConversationDetailID, this.message.ID));
          this.OriginatingWorkflowTask =
            allTasks.find(
              (t) => !t.ParentID && UUIDsEqual(t.ConversationDetailID, this.message.ParentID)
            ) || null;
        } else {
          this.DetailTasks = allTasks;
          this.OriginatingWorkflowTask = null;
        }
        this.tasksLoaded = true;
        this.WorkflowElapsedFormatted = this.computeWorkflowElapsedFormatted();
        if (this.HasActiveWorkflowTasks) {
          this.AgentRunDurationFormatted = this.WorkflowElapsedFormatted;
          if (this._elapsedTimeInterval === null) {
            this.startElapsedTimeUpdater();
          }
        }
        this.cdRef?.detectChanges();
      }
    } catch (error) {
      console.error('Failed to load tasks for conversation detail:', error);
    } finally {
      this._tasksLoadInFlight = false;
      if (this._tasksReloadQueued && !this._isDestroyed) {
        this._tasksReloadQueued = false;
        void this.loadTasks();
      }
    }
  }

  private static readonly EMPTY_WORKFLOW_TASKS: MJTaskEntity[] = [];
  private _workflowCacheFingerprint: string | null = null;
  private _workflowParentTaskCache: MJTaskEntity | null = null;
  private _workflowStepsCache: MJTaskEntity[] = MessageItemComponent.EMPTY_WORKFLOW_TASKS;
  private _workflowTitleCache: string = 'Agent Workflow';
  private _workflowStatusCache: 'Running' | 'Complete' | 'Failed' | 'Cancelled' = 'Complete';
  private _workflowCompletedStepCountCache: number = 0;
  private _workflowSkippedStepCountCache: number = 0;
  private _workflowProgressPercentCache: number = 0;
  private _workflowParentTaskIdCache: string | null = null;
  private _workflowStepSummariesCache: Map<string, string | null> = new Map<string, string | null>();

  private computeWorkflowFingerprint(tasks: MJTaskEntity[] | null | undefined): string {
    if (!tasks || tasks.length === 0) {
      return '';
    }
    let fp = `${tasks.length}`;
    for (let i = 0; i < tasks.length; i++) {
      const t = tasks[i];
      fp += `|${t.ID ?? ''}:${t.ParentID ?? ''}:${t.AgentID ?? ''}:${t.Name ?? ''}:${t.Status ?? ''}:${t.PercentComplete ?? ''}:${String(t.__mj_CreatedAt ?? '')}:${t.Description ?? ''}:${t.OutputPayload?.length ?? 0}:${t.OutputPayload?.slice(0, 64) ?? ''}`;
    }
    return fp;
  }

  private ensureWorkflowCache(): void {
    const tasks = this.DetailTasks;
    const fp = this.computeWorkflowFingerprint(tasks);
    if (this._workflowCacheFingerprint === fp && this._workflowStepsCache) {
      return;
    }
    this._workflowCacheFingerprint = fp;
    if (!this._workflowStepSummariesCache) {
      this._workflowStepSummariesCache = new Map<string, string | null>();
    } else {
      this._workflowStepSummariesCache.clear();
    }

    if (!tasks || tasks.length === 0) {
      this._workflowParentTaskCache = null;
      this._workflowStepsCache = MessageItemComponent.EMPTY_WORKFLOW_TASKS;
      this._workflowTitleCache = 'Agent Workflow';
      this._workflowStatusCache = 'Complete';
      this._workflowCompletedStepCountCache = 0;
      this._workflowSkippedStepCountCache = 0;
      this._workflowProgressPercentCache = 0;
      this._workflowParentTaskIdCache = null;
      return;
    }

    // 1. Parent container task detection
    let parent: MJTaskEntity | null = null;
    if (tasks.length > 1) {
      const parentIdsWithChildren = new UUIDSet(tasks.map((child) => child.ParentID));
      const parentCandidate = tasks.find(
        (t) => !t.ParentID && parentIdsWithChildren.Has(t.ID)
      );
      if (parentCandidate) {
        parent = parentCandidate;
      } else {
        parent = tasks.find((t) => !t.ParentID && !t.AgentID) ?? null;
      }
    }
    this._workflowParentTaskCache = parent;

    // 2. Ordered executable steps
    const steps = parent
      ? tasks.filter((t) => !UUIDsEqual(t.ID, parent.ID))
      : [...tasks];
    steps.sort((a, b) => {
      const aTime = a.__mj_CreatedAt ? new Date(a.__mj_CreatedAt).getTime() : 0;
      const bTime = b.__mj_CreatedAt ? new Date(b.__mj_CreatedAt).getTime() : 0;
      return aTime - bTime;
    });
    this._workflowStepsCache = steps;

    // 3. Title & ParentTaskID
    if (parent?.Name) {
      this._workflowTitleCache = parent.Name;
    } else if (steps.length === 1) {
      this._workflowTitleCache = steps[0].Name || 'Agent Task';
    } else {
      this._workflowTitleCache = 'Agent Workflow';
    }
    this._workflowParentTaskIdCache =
      parent?.ID ??
      tasks.find((t) => !!t.ParentID)?.ParentID ??
      null;

    // 4. Status, counts, and progress percent in one pass
    if (steps.length === 0) {
      this._workflowStatusCache = 'Complete';
      this._workflowCompletedStepCountCache = 0;
      this._workflowSkippedStepCountCache = 0;
      this._workflowProgressPercentCache = 0;
    } else {
      let hasFailed = false;
      let hasRunning = false;
      let allCancelled = true;
      let completedCount = 0;
      let skippedCount = 0;
      let progressSum = 0;

      for (const step of steps) {
        const status = step.Status;
        if (status !== 'Cancelled') {
          allCancelled = false;
        }
        if (status === 'Failed') {
          hasFailed = true;
        } else if (status === 'In Progress' || status === 'Pending' || status === 'Deferred') {
          hasRunning = true;
        }
        if (status === 'Complete') {
          completedCount++;
          progressSum += 100;
        } else if (status === 'Skipped') {
          skippedCount++;
          progressSum += 100;
        } else if (status === 'In Progress') {
          progressSum += Math.max(15, Math.min(95, step.PercentComplete || 50));
        }
      }

      if (hasFailed) {
        this._workflowStatusCache = 'Failed';
      } else if (hasRunning) {
        this._workflowStatusCache = 'Running';
      } else if (allCancelled) {
        this._workflowStatusCache = 'Cancelled';
      } else {
        this._workflowStatusCache = 'Complete';
      }
      this._workflowCompletedStepCountCache = completedCount;
      this._workflowSkippedStepCountCache = skippedCount;
      this._workflowProgressPercentCache = Math.round(progressSum / steps.length);
    }

    // 5. Single forward pass O(S * K) step summary computation with running seenUpstream map
    const seenUpstream = new Map<string, string>();
    for (const step of steps) {
      const { summary, parsedPayload } = this.computeSingleStepSummary(step, seenUpstream);
      if (step.ID) {
        this._workflowStepSummariesCache.set(step.ID, summary);
      }
      if (parsedPayload) {
        for (const [k, v] of Object.entries(parsedPayload)) {
          seenUpstream.set(k, JSON.stringify(v));
        }
      }
    }
  }

  private computeSingleStepSummary(
    step: MJTaskEntity,
    seenUpstream: ReadonlyMap<string, string>
  ): { summary: string | null; parsedPayload: Record<string, unknown> | null } {
    let parsedPayload: Record<string, unknown> | null = null;
    const rawPayload = step.OutputPayload?.trim();
    if (rawPayload) {
      try {
        const parsed = JSON.parse(rawPayload) as unknown;
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
          parsedPayload = parsed as Record<string, unknown>;
        }
      } catch {
        // Non-JSON payload handled as raw string below
      }
    }

    const desc = step.Description || '';
    const outputMarker = desc.indexOf('--- Output ---');
    if (outputMarker !== -1) {
      const rawOutput = desc.slice(outputMarker + '--- Output ---'.length).trim();
      if (rawOutput.length > 0 && !rawOutput.startsWith('output available (')) {
        const summary = rawOutput.length > 360 ? rawOutput.slice(0, 360) + '…' : rawOutput;
        return { summary, parsedPayload };
      }
    }

    if (rawPayload) {
      const deltaText = this.formatStepPayloadPreview(rawPayload, parsedPayload, seenUpstream);
      if (deltaText) {
        const summary = deltaText.length > 360 ? deltaText.slice(0, 360) + '…' : deltaText;
        return { summary, parsedPayload };
      }
    }

    const cleanDesc = desc.trim();
    if (step.Status === 'Skipped') {
      const summary = cleanDesc.length > 0
        ? `Skipped (conditional prerequisite not met) — ${cleanDesc}`
        : 'Skipped (conditional prerequisite not met)';
      return { summary, parsedPayload };
    }
    return { summary: cleanDesc.length > 0 ? cleanDesc : null, parsedPayload };
  }

  private formatStepPayloadPreview(
    rawPayload: string,
    parsedPayload: Record<string, unknown> | null,
    seenUpstream: ReadonlyMap<string, string>
  ): string | null {
    if (!rawPayload) {
      return null;
    }
    if (!parsedPayload) {
      return rawPayload;
    }
    const delta: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(parsedPayload)) {
      if (seenUpstream.get(k) !== JSON.stringify(v)) {
        delta[k] = v;
      }
    }
    const source = Object.keys(delta).length > 0 ? delta : parsedPayload;
    const synthesis = (typeof source.synthesis === 'object' && source.synthesis !== null && !Array.isArray(source.synthesis))
      ? (source.synthesis as Record<string, unknown>)
      : undefined;
    const report = (typeof source.report === 'object' && source.report !== null && !Array.isArray(source.report))
      ? (source.report as Record<string, unknown>)
      : undefined;
    const candidate =
      source.summary ??
      source.message ??
      source.explanation ??
      source.analysis ??
      synthesis?.executiveSummary ??
      report?.description ??
      report?.name ??
      source.title ??
      source.queryName;
    if (typeof candidate === 'string' && candidate.trim()) {
      return candidate.trim();
    }
    return JSON.stringify(source);
  }

  /**
   * Smoothly scrolls the chat viewport to the originating workflow message (`this.message.ParentID`)
   * and briefly highlights it when the user clicks the Workflow Context Header chip.
   */
  public ScrollToOriginatingWorkflow(event: MouseEvent): void {
    event.stopPropagation();
    if (!this.message?.ParentID) {
      return;
    }
    const targetId = this.message.ParentID;
    if (this.ScrollToMessageRequested.observed) {
      this.ScrollToMessageRequested.emit(targetId);
      return;
    }
    if (typeof document === 'undefined') {
      return;
    }
    const candidates = Array.from(document.querySelectorAll<HTMLElement>('[data-message-id]'));
    const targetEl = candidates.find((el) => UUIDsEqual(el.getAttribute('data-message-id'), targetId));
    if (targetEl) {
      targetEl.scrollIntoView({ behavior: 'smooth', block: 'center' });
      targetEl.classList.add('workflow-origin-highlight');
      setTimeout(() => targetEl.classList.remove('workflow-origin-highlight'), 2200);
    }
  }

  /**
   * Returns the parent workflow container task when `DetailTasks` contains a parent-child hierarchy.
   * Prevents rendering the container parent task as a duplicate step card alongside its child steps.
   */
  public get WorkflowParentTask(): MJTaskEntity | null {
    this.ensureWorkflowCache();
    return this._workflowParentTaskCache;
  }

  /**
   * Ordered executable workflow steps for this message (excluding the container parent row).
   */
  public get WorkflowSteps(): MJTaskEntity[] {
    this.ensureWorkflowCache();
    return this._workflowStepsCache;
  }

  /** Title shown in the inline Workflow Execution Card header. */
  public get WorkflowTitle(): string {
    this.ensureWorkflowCache();
    return this._workflowTitleCache;
  }

  /** Aggregate status of the workflow ('Running' | 'Complete' | 'Failed' | 'Cancelled'). */
  public get WorkflowStatus(): 'Running' | 'Complete' | 'Failed' | 'Cancelled' {
    this.ensureWorkflowCache();
    return this._workflowStatusCache;
  }

  /** Whether any workflow step is still pending or actively executing. */
  public get HasActiveWorkflowTasks(): boolean {
    this.ensureWorkflowCache();
    return this._workflowStepsCache.length > 0 && this._workflowStatusCache === 'Running';
  }

  /** Number of completed workflow steps. */
  public get WorkflowCompletedStepCount(): number {
    this.ensureWorkflowCache();
    return this._workflowCompletedStepCountCache;
  }

  /** Number of conditionally skipped workflow steps. */
  public get WorkflowSkippedStepCount(): number {
    this.ensureWorkflowCache();
    return this._workflowSkippedStepCountCache;
  }

  /** Overall completion percentage (0-100) across all workflow steps. */
  public get WorkflowProgressPercent(): number {
    this.ensureWorkflowCache();
    return this._workflowProgressPercentCache;
  }

  /** Formatted total duration for the workflow execution card. */
  public get WorkflowDurationDisplay(): string {
    if (this.HasActiveWorkflowTasks) {
      return this.WorkflowElapsedFormatted;
    }
    return this.computeWorkflowElapsedFormatted();
  }

  private computeWorkflowElapsedFormatted(): string {
    const tasks = this.DetailTasks ?? [];
    if (tasks.length === 0) {
      return '0:00';
    }
    const startTimes = tasks
      .map((t) => (t.StartedAt ? new Date(t.StartedAt).getTime() : t.__mj_CreatedAt ? new Date(t.__mj_CreatedAt).getTime() : NaN))
      .filter((n) => !Number.isNaN(n));
    if (startTimes.length === 0) {
      return '0:00';
    }
    const earliest = Math.min(...startTimes);
    if (this.HasActiveWorkflowTasks) {
      return this.formatDurationFromMs(Math.max(0, Date.now() - earliest));
    }
    const endTimes = tasks
      .map((t) => (t.CompletedAt ? new Date(t.CompletedAt).getTime() : t.__mj_UpdatedAt ? new Date(t.__mj_UpdatedAt).getTime() : NaN))
      .filter((n) => !Number.isNaN(n));
    const latest = endTimes.length > 0 ? Math.max(...endTimes) : Date.now();
    return this.formatDurationFromMs(Math.max(1000, latest - earliest));
  }

  /** Parent task ID for opening `<mj-task-graph-run-view>` in the right-side panel. */
  public get WorkflowParentTaskID(): string | null {
    this.ensureWorkflowCache();
    return this._workflowParentTaskIdCache;
  }

  /** Whether the completed workflow step list is expanded (always expanded while Running). */
  public IsWorkflowStepsExpanded: boolean = true;

  public ToggleWorkflowStepsExpanded(event?: Event): void {
    event?.stopPropagation();
    if (this.WorkflowStatus === 'Running') {
      return;
    }
    this.IsWorkflowStepsExpanded = !this.IsWorkflowStepsExpanded;
    this.cdRef.detectChanges();
  }

  public OpenTaskGraphPanel(event?: Event): void {
    event?.stopPropagation();
    const parentId = this.WorkflowParentTaskID;
    if (!parentId) {
      return;
    }
    this.TaskGraphPanelRequested.emit({
      parentTaskId: parentId,
      workflowTitle: this.WorkflowTitle,
      workflowName: this.WorkflowTitle,
      isRunning: this.WorkflowStatus === 'Running',
    });
  }

  public ToggleWorkflowStepExpand(stepId: string): void {
    if (this.ExpandedWorkflowStepIds.has(stepId)) {
      this.ExpandedWorkflowStepIds.delete(stepId);
    } else {
      this.ExpandedWorkflowStepIds.add(stepId);
    }
    this.cdRef.detectChanges();
  }

  public IsWorkflowStepExpanded(stepId: string): boolean {
    return this.ExpandedWorkflowStepIds.has(stepId);
  }

  public FormatWorkflowStepDuration(step: MJTaskEntity): string | null {
    if (step.Status === 'Skipped') {
      return 'Skipped';
    }
    if (step.Status === 'Cancelled') {
      return 'Cancelled';
    }
    const startRaw = step.StartedAt || step.__mj_CreatedAt;
    if (!startRaw) {
      return null;
    }
    const startMs = new Date(startRaw).getTime();
    if (Number.isNaN(startMs)) {
      return null;
    }
    if (step.Status === 'In Progress') {
      return this.formatDurationFromMs(Math.max(0, Date.now() - startMs));
    }
    if (step.Status === 'Pending') {
      return 'Queued';
    }
    const endRaw = step.CompletedAt || step.__mj_UpdatedAt;
    if (!endRaw) {
      return null;
    }
    const endMs = new Date(endRaw).getTime();
    if (Number.isNaN(endMs) || endMs < startMs) {
      return null;
    }
    return this.formatDurationFromMs(Math.max(1000, endMs - startMs));
  }

  public GetWorkflowStepSummary(step: MJTaskEntity): string | null {
    this.ensureWorkflowCache();
    if (step?.ID && this._workflowStepSummariesCache.has(step.ID)) {
      return this._workflowStepSummariesCache.get(step.ID) ?? null;
    }
    return this.computeSingleStepSummary(step, new Map<string, string>()).summary;
  }

  public OpenWorkflowStepAgentRun(step: MJTaskEntity, event: MouseEvent): void {
    event.stopPropagation();
    if (!step.AgentRunID) {
      return;
    }
    const entityName = 'MJ: AI Agent Runs';
    const compositeKey = CompositeKey.FromID(step.AgentRunID);
    this.OpenEntityRecord.emit({ entityName, compositeKey });
  }

  /**
   * Get formatted duration for the agent run (including any child workflow task graph).
   * For active runs or active workflow task graphs: returns the 1s interval-updated string.
   * For completed runs: spans from earliest start (agentRun or task) to latest end (agentRun or task).
   */
  public get AgentRunDuration(): string | null {
    const detailTasks = this.DetailTasks ?? [];
    if (!this.AgentRun || !this.AgentRun.__mj_CreatedAt) {
      return detailTasks.length > 0 ? this.WorkflowDurationDisplay : null;
    }

    // For active runs or active child workflow task graphs, return the interval-updated field
    // to avoid ExpressionChangedAfterItHasBeenCheckedError
    if (this.IsAgentRunActive || this.HasActiveWorkflowTasks) {
      return this.AgentRunDurationFormatted !== '0:00'
        ? this.AgentRunDurationFormatted
        : this.WorkflowElapsedFormatted;
    }

    // For completed runs, calculate static duration spanning the agent run and any child workflow tasks
    if (!this.AgentRun.__mj_UpdatedAt) {
      return detailTasks.length > 0 ? this.WorkflowDurationDisplay : null;
    }
    const startCandidates: number[] = [new Date(this.AgentRun.__mj_CreatedAt).getTime()];
    const endCandidates: number[] = [new Date(this.AgentRun.__mj_UpdatedAt).getTime()];
    for (const task of detailTasks) {
      const sRaw = task.StartedAt || task.__mj_CreatedAt;
      if (sRaw) {
        const sMs = new Date(sRaw).getTime();
        if (!Number.isNaN(sMs)) {
          startCandidates.push(sMs);
        }
      }
      const eRaw = task.CompletedAt || task.__mj_UpdatedAt;
      if (eRaw) {
        const eMs = new Date(eRaw).getTime();
        if (!Number.isNaN(eMs)) {
          endCandidates.push(eMs);
        }
      }
    }
    const earliestStart = Math.min(...startCandidates.filter((n) => !Number.isNaN(n)));
    const latestEnd = Math.max(...endCandidates.filter((n) => !Number.isNaN(n)));
    const diffMs = latestEnd - earliestStart;

    if (diffMs <= 0) {
      return null;
    }

    return this.formatDurationFromMs(diffMs);
  }

  /** @deprecated Use {@link AgentRunDuration}. */
  public get agentRunDuration(): string | null {
    return this.AgentRunDuration;
  }

  /**
   * Get total tokens used in the agent run
   */
  public get AgentRunTotalTokens(): number {
    if (!this.AgentRun) {
      return 0;
    }
    return (this.AgentRun.TotalPromptTokensUsed || 0) + (this.AgentRun.TotalCompletionTokensUsed || 0);
  }

  /** @deprecated Use {@link AgentRunTotalTokens}. */
  public get agentRunTotalTokens(): number {
    return this.AgentRunTotalTokens;
  }

  /**
   * Get total cost of the agent run
   */
  public get AgentRunTotalCost(): number {
    return this.AgentRun?.TotalCost || 0;
  }

  /** @deprecated Use {@link AgentRunTotalCost}. */
  public get agentRunTotalCost(): number {
    return this.AgentRunTotalCost;
  }

  /**
   * Get number of steps in the agent run
   */
  public get AgentRunStepCount(): number {
    // Count from the Steps array if available
    if (this.AgentRun && (this.AgentRun as any).Steps) {
      return (this.AgentRun as any).Steps.length;
    }
    return 0;
  }

  /** @deprecated Use {@link AgentRunStepCount}. */
  public get agentRunStepCount(): number {
    return this.AgentRunStepCount;
  }

  /**
   * Format number with commas
   */
  public FormatNumber(num: number): string {
    return num.toLocaleString();
  }

  /** @deprecated Use {@link FormatNumber}. */
  public formatNumber(num: number): string {
    return this.FormatNumber(num);
  }

  /**
   * Open the agent run entity record in a new tab
   */
  public OpenAgentRunRecord(): void {
    if (!this.AgentRun?.ID) return;

    const compositeKey = new CompositeKey([
      new KeyValuePair('ID', this.AgentRun.ID)
    ]);

    this.OpenEntityRecord.emit({
      entityName: 'MJ: AI Agent Runs',
      compositeKey
    });
  }

  /** @deprecated Use {@link OpenAgentRunRecord}. */
  public openAgentRunRecord(): void {
    return this.OpenAgentRunRecord();
  }

  /**
   * Open the agent entity record in a new tab
   */
  public OpenAgentRecord(): void {
    if (!this.AgentRun?.AgentID) return;

    const compositeKey = new CompositeKey([
      new KeyValuePair('ID', this.AgentRun.AgentID)
    ]);

    this.OpenEntityRecord.emit({
      entityName: 'MJ: AI Agents',
      compositeKey
    });
  }

  /** @deprecated Use {@link OpenAgentRecord}. */
  public openAgentRecord(): void {
    return this.OpenAgentRecord();
  }

  /**
   * Check if current user is the conversation owner
   */
  public get IsConversationOwner(): boolean {
    return UUIDsEqual(this.Conversation?.UserID, this.CurrentUser.ID);
  }

  /** @deprecated Use {@link IsConversationOwner}. */
  public get isConversationOwner(): boolean {
    return this.IsConversationOwner;
  }

  /**
   * Get agent response form from message
   * Uses ResponseForm property from MJConversationDetailEntity
   *
   * Cached against the raw JSON string so the getter returns a stable object reference
   * for the same input. Without caching, `JSON.parse` produces a new object every call,
   * which makes Angular's `@if (responseForm)` template index churn between CD passes —
   * the classic NG0100 "ExpressionChangedAfterItHasBeenCheckedError" we used to hit here.
   */
  private _responseFormRaw: string | null | undefined = undefined;
  private _responseFormCache: AgentResponseForm | null = null;
  public get ResponseForm(): AgentResponseForm | null {
    const rawData = this.message.ResponseForm ?? null;
    if (rawData === this._responseFormRaw) return this._responseFormCache;
    this._responseFormRaw = rawData;
    if (!rawData) {
      this._responseFormCache = null;
      return null;
    }
    try {
      this._responseFormCache = (JSON.parse(rawData) as AgentResponseForm) || null;
    } catch (error) {
      console.error('Failed to parse response form:', error, 'Raw data:', rawData);
      this._responseFormCache = null;
    }
    return this._responseFormCache;
  }

  /** @deprecated Use {@link ResponseForm}. */
  public get responseForm(): AgentResponseForm | null {
    return this.ResponseForm;
  }

  /** True when {@link ResponseForm} should render as a distinct inline approval card. */
  public get IsApprovalForm(): boolean {
    return IsApprovalResponseForm(this.ResponseForm);
  }

  /**
   * Get actionable commands from message
   * Uses ActionableCommands property from MJConversationDetailEntity
   *
   * Cached against the raw JSON string (see {@link responseForm} for rationale).
   */
  private _actionableCommandsRaw: string | null | undefined = undefined;
  private _actionableCommandsArtifactSig: string = '';
  private _actionableCommandsCache: ActionableCommand[] = [];
  public get ActionableCommands(): ActionableCommand[] {
    const rawData = this.message?.ActionableCommands ?? null;
    const artifacts = this.DisplayArtifacts ?? [];
    const pending = this.PendingArtifacts ?? NO_PENDING_ARTIFACTS;
    const artifactSig =
      artifacts.map((a) => `${a.artifact?.ID ?? ''}:${a.version?.ID ?? ''}`).join('|') +
      '#' +
      pending.map((p) => p.artifactId).join('|');
    if (rawData === this._actionableCommandsRaw && artifactSig === this._actionableCommandsArtifactSig) {
      return this._actionableCommandsCache;
    }
    this._actionableCommandsRaw = rawData;
    this._actionableCommandsArtifactSig = artifactSig;
    if (!rawData) {
      this._actionableCommandsCache = [];
      return this._actionableCommandsCache;
    }
    try {
      const commands = JSON.parse(rawData);
      this._actionableCommandsCache = Array.isArray(commands)
        ? FilterRedundantArtifactCommands(commands as ActionableCommand[], artifacts, pending)
        : [];
    } catch (error) {
      console.error('Failed to parse actionable commands:', error);
      this._actionableCommandsCache = [];
    }
    return this._actionableCommandsCache;
  }

  /** @deprecated Use {@link ActionableCommands}. */
  public get actionableCommands(): ActionableCommand[] {
    return this.ActionableCommands;
  }

  /**
   * Actionable commands that have a registered `@RegisterClass(BaseActionableCommandRenderer, type)`
   * inline card plugin (such as `request:binding` or OpenApp custom cards).
   */
  public get PluginCardCommands(): ActionableCommand[] {
    return this.ActionableCommands.filter((cmd) => HasActionableCommandRenderer(cmd.type));
  }

  /**
   * Actionable commands without a registered inline card plugin, rendered as standard buttons
   * inside `<mj-actionable-commands>`.
   */
  public get StandardActionableCommands(): ActionableCommand[] {
    return this.ActionableCommands.filter((cmd) => !HasActionableCommandRenderer(cmd.type));
  }

  /** Slide-in Access & Bindings drawer state opened from an inline binding request card. */
  public BindingDrawerVisible = false;
  public BindingDrawerAccountId: string | null = null;
  public BindingDrawerRequestModel: BindingRequestCardModel | null = null;

  /** Handles the 1-click "Continue with <Agent>" CTA from an inline actionable command plugin card. */
  public OnPluginCardContinue(event: ActionableCommandContinueEvent): void {
    if (event.Prompt && event.Prompt.trim().length > 0) {
      this.SuggestedResponseSelected.emit({ text: event.Prompt.trim() });
    }
  }

  /** Opens the L2 `<mj-binding-request-drawer>` when the user clicks "Manage all scopes & agents". */
  public OnPluginCardManageDrawer(event: ActionableCommandManageDrawerEvent): void {
    this.BindingDrawerAccountId = event.AccountId;
    this.BindingDrawerRequestModel = (event.Model as BindingRequestCardModel | null) ?? null;
    this.BindingDrawerVisible = true;
    this.cdRef.markForCheck();
  }

  /** Closes the slide-in binding management drawer. */
  public OnBindingDrawerClosed(): void {
    this.BindingDrawerVisible = false;
    this.cdRef.markForCheck();
  }

  /**
   * Handle agent response form submission
   * Converts form data to the new @{_mode:"form",...} format
   */
  public OnFormSubmitted(formData: Record<string, any>): void {
    const form = this.ResponseForm;
    if (!form) {
      console.error('No response form available for submission');
      return;
    }

    // Build fields array with proper labels and type metadata
    const fields = Object.entries(formData).map(([questionId, value]) => {
      const question = form.questions.find(q => q.id === questionId);
      const questionType = typeof question?.type === 'string' ? question.type : question?.type?.type;

      // Look up display value for choice types (buttongroup, radio, dropdown, checkbox)
      const displayValue = this.getChoiceDisplayValue(question, value);

      return {
        name: questionId,
        value: value,
        label: question?.label || questionId,
        type: questionType, // Include type for proper formatting
        displayValue: displayValue // Include friendly display text for choice fields
      };
    });

    // ── PR 2c follow-up: Before/After cancelable event wiring ──
    // Emit beforeResponseFormSubmitted so consumers can veto (e.g., a validation
    // pass that finds required fields unfilled). Cancel propagates synchronously
    // through the message-list + chat-area re-emit bindings, so by the time .emit()
    // returns, event.Cancel reflects every subscriber's final answer. We use the
    // message ID as the form id — each AgentResponseForm is attached to exactly
    // one message, giving a stable per-message identifier.
    const beforeEvent = new BeforeResponseFormSubmittedEventArgs(this.message.ID, formData);
    this.BeforeResponseFormSubmitted.emit(beforeEvent);
    if (beforeEvent.Cancel) {
      return;
    }

    // Plan-approval semantics: approving a plan is a HIGHER-ORDER signal, not just a form
    // reply — it ends the plan phase, so the conversation switches out of Plan Mode and the
    // follow-up run executes the approved plan instead of planning again. Rejection leaves
    // Plan Mode on so the agent re-plans (the optional feedback field steers it).
    this.applyPlanDecision(formData);

    // Create formatted message using ConversationUtility
    const formMessage = ConversationUtility.CreateFormResponse(
      'formSubmit', // Generic action name
      fields,
      form.title
    );

    // Emit the formatted message
    this.SuggestedResponseSelected.emit({
      text: formMessage,
      customInput: undefined // No longer needed with new format
    });

    this.AfterResponseFormSubmitted.emit(
      new AfterResponseFormSubmittedEventArgs(this.message.ID, formData)
    );
  }

  /** @deprecated Use {@link OnFormSubmitted}. */
  public onFormSubmitted(formData: Record<string, any>): void {
    return this.OnFormSubmitted(formData);
  }

  /**
   * Handles a persisted decision from {@link AgentApprovalCardComponent}, firing Before/After
   * cancelable events and emitting a structured `@{"_mode":"form",...}` response carrying
   * `ConfirmedApprovalRequestID` back into the conversation.
   */
  public OnApprovalResolved(result: AgentApprovalCardResult): void {
    const form = this.ResponseForm;
    if (!form) {
      console.error('No response form available for approval resolution');
      return;
    }

    const beforeEvent = new BeforeResponseFormSubmittedEventArgs(this.message.ID, result.FormData);
    this.BeforeResponseFormSubmitted.emit(beforeEvent);
    if (beforeEvent.Cancel) {
      return;
    }

    const fields = Object.entries(result.FormData).map(([questionId, value]) => {
      const question = form.questions.find((q) => q.id === questionId);
      const questionType = typeof question?.type === 'string' ? question.type : question?.type?.type;
      const typedValue = value as string | number | boolean | string[];
      const displayValue =
        questionId === 'decision'
          ? result.Status
          : this.getChoiceDisplayValue(question, typedValue);

      return {
        name: questionId,
        value,
        label: question?.label || (questionId === 'comment' ? 'Note' : questionId === 'decision' ? 'Decision' : questionId),
        type: questionType,
        displayValue,
      };
    });

    const title = form.title || form.approval?.actionLabel;
    const formMessage = ConversationUtility.CreateFormResponse('formSubmit', fields, title, {
      decision: result.Decision,
      ...(result.ConfirmedApprovalRequestID
        ? { ConfirmedApprovalRequestID: result.ConfirmedApprovalRequestID }
        : {}),
      ...(form.approval?.actionLabel ? { actionLabel: form.approval.actionLabel } : {}),
      ...(form.approval?.targetSummary ? { targetSummary: form.approval.targetSummary } : {}),
    });

    this.SuggestedResponseSelected.emit({
      text: formMessage,
      customInput: undefined,
    });

    this.AfterResponseFormSubmitted.emit(
      new AfterResponseFormSubmittedEventArgs(this.message.ID, result.FormData)
    );
  }

  /**
   * Detects a plan-approval form submission (the Plan Mode HITL card — identified by its
   * 'plan' + 'decision' questions, see BaseAgent.buildPlanApprovalForm) and applies the
   * decision's conversation-level effect: APPROVE switches this conversation out of Plan
   * Mode (plan phase complete — execute); REJECT intentionally leaves it on (re-plan).
   */
  private applyPlanDecision(formData: Record<string, unknown>): void {
    const form = this.ResponseForm;
    const isPlanForm =
      !!form?.questions.some(q => q.id === 'plan') &&
      !!form?.questions.some(q => q.id === 'decision');
    if (!isPlanForm) {
      return;
    }
    if (formData['decision'] === 'approve' && this.message.ConversationID) {
      PlanModePreference.Set(this.message.ConversationID, false);
    }
  }

  /** Per-command UI execution state map for inline `invoke:handler` actionable commands. */
  public ActionableCommandStates: Record<string, ActionableCommandExecutionState> = {};

  /**
   * Handle actionable command execution
   */
  public async OnCommandExecuted(command: ActionableCommand): Promise<void> {
    const commandIndex = this.ActionableCommands.indexOf(command);
    const stateKey = commandIndex >= 0 ? `${command.type}_${commandIndex}` : `${command.type}_0`;
    const isInvokeHandler = command.type === 'invoke:handler';
    if (isInvokeHandler) {
      this.ActionableCommandStates = {
        ...this.ActionableCommandStates,
        [stateKey]: { Status: 'running' },
      };
      this.cdRef.markForCheck();
    }
    try {
      const result = await this.uiCommandHandler.ExecuteActionableCommand(command, {
        conversationId: this.message.ConversationID,
        conversationDetailId: this.message.ID,
        Provider: this.ProviderToUse,
      });
      if (isInvokeHandler) {
        if (result) {
          if (result.Success) {
            this.ActionableCommandStates = {
              ...this.ActionableCommandStates,
              [stateKey]: {
                Status: 'completed',
                CompletedLabel: result.CompletedLabel ?? 'Completed',
              },
            };
            this.cdRef.markForCheck();
            if (result.ShouldTriggerFollowUp && command.onSuccessPrompt) {
              this.SuggestedResponseSelected.emit({ text: command.onSuccessPrompt });
            }
          } else {
            this.ActionableCommandStates = {
              ...this.ActionableCommandStates,
              [stateKey]: {
                Status: 'error',
                ErrorMessage: result.Message ?? 'Action could not be completed.',
              },
            };
            this.cdRef.markForCheck();
          }
        } else {
          this.ActionableCommandStates = {
            ...this.ActionableCommandStates,
            [stateKey]: { Status: 'idle' },
          };
          this.cdRef.markForCheck();
        }
      }
    } catch (error) {
      // compose:email by TYPE ONLY: its body and recipients are the user's correspondence.
      console.error('Failed to execute command:', command.type === 'compose:email' ? command.type : command, error);
      if (isInvokeHandler) {
        this.ActionableCommandStates = {
          ...this.ActionableCommandStates,
          [stateKey]: {
            Status: 'error',
            ErrorMessage: error instanceof Error ? error.message : 'Action failed unexpectedly.',
          },
        };
        this.cdRef.markForCheck();
      }
    }
  }

  /** @deprecated Use {@link OnCommandExecuted}. */
  public async onCommandExecuted(command: ActionableCommand): Promise<void> {
    return this.OnCommandExecuted(command);
  }

  /**
   * Execute automatic commands when message loads
   * This is called after a message with automatic commands is received
   */
  private async executeAutomaticCommands(): Promise<void> {
    try {
      if (!this.IsLastMessage)
        return; // we only do this when the message is the last one in the conversation

      // TODO - IMPORTANT
      // BELOW, after doing the commands,
      // we need to mark the message as haveing completed its automatic commands to avoid re-running on reload


      // For now, check if the property exists (will be added to schema)
      const rawData = (this.message as any).AutomaticCommands;
      if (!rawData) return;

      // Parse JSON string to array of AutomaticCommand objects
      const commands: AutomaticCommand[] = JSON.parse(rawData);
      if (Array.isArray(commands) && commands.length > 0) {
        await this.uiCommandHandler.executeAutomaticCommands(commands);
      }
    } catch (error) {
      console.error('Failed to execute automatic commands:', error);
    }
  }

  /**
   * Get the display value for choice-type questions (buttongroup, radio, dropdown, checkbox)
   * This looks up the option's label based on the selected value
   */
  private getChoiceDisplayValue(question: FormQuestion | undefined, value: string | number | boolean | string[]): string | undefined {
    if (!question) return undefined;

    // Get the question type object
    const typeObj = question.type;
    if (typeof typeObj === 'string') return undefined;

    // Check if it's a choice type with options
    const choiceTypes = ['buttongroup', 'radio', 'dropdown', 'checkbox'];
    if (!choiceTypes.includes(typeObj.type)) return undefined;

    const choiceType = typeObj as ChoiceQuestionType;
    if (!choiceType.options || choiceType.options.length === 0) return undefined;

    // Handle array values (checkbox with multiple selections)
    if (Array.isArray(value)) {
      const labels = value.map(v => {
        const option = choiceType.options.find(opt => opt.value === v);
        return option?.label || String(v);
      });
      return labels.join(', ');
    }

    // Handle single value
    const option = choiceType.options.find(opt => opt.value === value);
    return option?.label;
  }

}