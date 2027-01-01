import { Component, Input, Output, EventEmitter, OnInit, OnDestroy, ChangeDetectorRef, ViewChild, ViewChildren, QueryList, ContentChildren, TemplateRef, ElementRef, AfterViewChecked, Optional, inject } from '@angular/core';
import { CdkOverlayOrigin, type ConnectedPosition } from '@angular/cdk/overlay';
import { BaseAngularComponent } from '@memberjunction/ng-base-types';
import { BaseEntity, BaseEntityEvent, UserInfo, RunView, RunQuery, CompositeKey, LogStatusEx, TransformSimpleObjectToEntityObject, DataSnapshot } from '@memberjunction/core';
import { MJConversationEntity, MJConversationDetailEntity, type MJProjectEntity, type MJUserEntity, type MJUserSettingEntity, MJAIAgentRunEntity, MJArtifactEntity, MJTaskEntity, type MJAIAgentConfigurationEntity, ArtifactMetadataEngine, ConversationEngine, ShouldReplaceDetailAgentRun, CONVERSATIONS_FORK_AUTHORIZATION, CONVERSATIONS_FORKING_SETTING_KEY, UserInfoEngine, ConversationDetailComplete, RatingJSON, ArtifactJSON, ConversationBranchRow, WorkflowSaveOperation, type WorkflowSaveInput, type ConversationScope, type CreateForkInput, type MJConversationBranchEntity, type ForkPoint, type ForkKind, type ForkParticipant, type ForkSummary } from '@memberjunction/core-entities';
import { MJAIAgentEntityExtended, MJAIAgentRunEntityExtended, CaptureDataSnapshotCommand, AppContextSnapshot, ConversationUtility, OpenResourceCommand, type ExecuteAgentResult, type WorkflowSpec, type TaskGraphSpec } from "@memberjunction/ai-core-plus";
import { ActionableCommandRequest, UICommandHandlerService } from '../../services/ui-command-handler.service';
import { AIEngineBase } from '@memberjunction/ai-engine-base';
import { GraphQLDataProvider } from '@memberjunction/graphql-dataprovider';
import { AgentStateService } from '../../services/agent-state.service';
import { ConversationLivenessDomService } from '../../services/conversation-liveness-dom.service';
import { ConversationAgentService } from '../../services/conversation-agent.service';
import {
  ConversationDetailWindowStore,
  ConversationDetailWindowSnapshot
} from '../../services/conversation-detail-window.store';
import { ActiveTasksService } from '../../services/active-tasks.service';
import { PendingAttachment, SendSlotMode } from '@memberjunction/ng-composer';
import { MentionAutocompleteService } from '../../services/mention-autocomplete.service';
import { ArtifactPermissionService } from '../../services/artifact-permission.service';
import { ConversationAttachmentService } from '../../services/conversation-attachment.service';
import { MJResourcePermissionShareAdapter, ResourceShareContext } from '@memberjunction/ng-resource-permissions';

/** `MJ: Resource Types.ID` for Conversations. */
const CONVERSATIONS_RESOURCE_TYPE_ID = '81D4BC3D-9FEB-EF11-B01A-286B35C04427';
import { STOP_RETRY_AFTER_MS, MessageAttachment } from '../message/message-item.component';
import { AgentPreviewPopoverService } from '../agent/agent-preview-popover.service';
import {
  AGENT_PREVIEW_FOCUS_OPEN_DELAY_MS,
  AGENT_PREVIEW_HOVER_OPEN_DELAY_MS,
  type AgentPreviewActionEvent,
} from '../agent/agent-preview-popover.model';
import { LazyArtifactInfo } from '../../models/lazy-artifact-info';
import type { OpenAppNavigationEvent } from '../../models/app-navigation-event';
import { MessageInputComponent } from '../message/message-input.component';
import { ExpectedAgentID, type ChatSendProgress } from '../message/send-progress';
import { ArtifactViewerPanelComponent, NavigationRequest, AnalyzeArtifactService, InteractiveFormApplyService } from '@memberjunction/ng-artifacts';
import type { ComponentSpec } from '@memberjunction/interactive-component-types';
import type { FormAgentContext } from '@memberjunction/ng-base-forms';
import { MJNotificationService } from '@memberjunction/ng-notifications';
import { ComposerDraftStore } from '../../services/composer-draft-store';
import { ConversationEmptyStateComponent } from './conversation-empty-state.component';
import { TestFeedbackDialogData, TestFeedbackDialogResult } from '@memberjunction/ng-testing';
import { DialogService as ConversationsDialogService } from '../../services/dialog.service';
import { ConfirmMoveIntoFolder } from '../../utils/folder-move';
import { GetProjectColorClass, NormalizeProjectIcon } from '../../utils/project-ux-core';
import { Subject, firstValueFrom } from 'rxjs';
import { debounceTime, filter, map, takeUntil } from 'rxjs/operators';
import { ConversationStreamingService } from '../../services/conversation-streaming.service';
import { ConversationBridgeService } from '../../services/conversation-bridge.service';
import { HomeConversationService, type HomeConversationAgentInfo } from '../../services/home-conversation.service';
import {
  FilterMessagesBySourceMode,
  HasMixedMessageSources,
  type ThreadSourceFilterMode,
} from '../../utils/home-thread-filters';
import { AgentClientService } from '@memberjunction/ng-agent-client';
import { ConversationsRuntime, type MentionPerson } from '@memberjunction/conversations-runtime';
import type { SessionEndReason } from '@memberjunction/realtime-runtime';
import type { AgentReplyMode, AgentTurnHandler } from '../../models/agent-turn.model';
import { RealtimeSessionService } from '../../services/realtime-session.service';
import { UserHoldsAuthorization } from '../../services/user-authorization';
import { RealtimeSessionReview, RealtimeSessionReviewService } from '../../services/realtime-session-review.service';
import { GenerateAndApplyConversationName, GenerateAndApplyForkName, SaveForkName } from '../../services/conversation-naming';
import type { ExportArtifactLinkTarget, ExportBranding } from '../../services/export.service';
import { RealtimeNavigateRequest, RealtimeStartLiveRequest } from '../realtime/realtime-session-overlay.component';
import {
  CollectRealtimeSessionIDs,
  MapRealtimeSessionMeta,
  REALTIME_SESSION_META_FIELDS,
  RealtimeSessionMetaRow,
  RealtimeSessionTimelineMeta
} from '../../utils/realtime-session-timeline';
import {
  ResolveDateJumpTarget,
  CombineDateJumpOutcome,
  DescribeDateJumpOutcome,
  DATE_JUMP_MAX_PAGES,
  type DateJumpPeriod,
  type DateJumpOutcome
} from '../../utils/date-jump';
import { CompareMessagesByCreatedAt, UpsertMessageById } from '../../utils/message-list-order';
import { SavePinState } from '../../utils/pin-state';
import { InjectFrameZone } from '../../util/frame-zone';
import { MessageListComponent } from '../message/message-list.component';
import { IsForkPointOrEarlier } from '../../utils/conversation-branching';
import {
  BackLabelOf,
  BuildForkBreadcrumbs,
  BuildForkHeaderPath,
  BuildForkMarkerText,
  BuildForkComposerHint,
  BuildForkViewLayout,
  BuildViewForkChipMap,
  CanForkFrom,
  FindLatestTurn,
  FirstOwnRowID,
  ForkDependsOnRows,
  IsRowInOpenView,
  MAIN_COMPOSER_PLACEHOLDER,
  MAIN_OPEN_VIEW,
  ParentForkIdOf,
  ReadBranchIdOf,
  SameOpenView,
  SplitForkRows,
  TurnRowsAfter,
  FORK_COMPOSER_PLACEHOLDER,
  ForkInitials,
  ForkKindIcon,
  DRAFT_FORK_TITLE,
  type ConversationOpenView,
  type DraftForkOpenView,
  type ForkBreadcrumb,
  type ForkChainRow,
  type ForkHeaderPath,
  type ForkChipAvatar,
  type ForkChipOpenRequest,
  type ForkRows,
  type ForkViewLayout,
  type LatestTurn,
  type MessageForkChip
} from '../../utils/conversation-forks';
import { DecideArtifactPanelAction, SnapshotArtifactVersions, ArtifactPanelAction, ArtifactPanelBaseline, ArtifactVersionRef } from '../../utils/artifact-panel-action';
import { GetThreadReplyRoots, type ThreadReplyRevealRequest } from '../../utils/thread-replies';
import { NormalizeUUID, UUIDsEqual, UUIDSet, UUIDMap, IndexByUUID, IsValidUUID, MJGlobal, MJEventType, type MJEvent } from '@memberjunction/global';
import { AgentAccentVar, type MessageHandoffInfo } from '../message/agent-handoff-card.component';
import {
  BuildHandoffsByDetailId,
  LoadHandoffStepsForRuns,
  type HandoffRunStepRow,
} from '../../utils/agent-handoff-map';
import { FindContinuityAgentMessage } from '../../utils/agent-turn-routing';

const EMPTY_THREAD_REPLY_ROOTS = new UUIDMap<string>();

// PR 2c — Widget extension surface
import { ChatSlotDirective, type MJChatSlotName } from '../../directives/chat-slot.directive';
import { ConversationCallStartOptions } from '../realtime/capture/realtime-capture-channel';
import { ConversationRemoteBrowserController } from './conversation-remote-browser-controller';
import { RemoteBrowserSurfaceComponent } from '../realtime/remote-browser/remote-browser-surface.component';
import { DescribeCallFailureNotice } from '../realtime/realtime-call-failure-notice';
import type {
  IMJChatAgentPresenceComponent,
  MJChatAgentPresenceState,
  IMJChatEmptyStateComponent,
  MJChatCitationTransform,
} from '../slots/slot-interfaces';
import {
  BeforeAgentTurnEventArgs,
  AfterAgentTurnEventArgs,
  BeforeToolInvokedEventArgs,
  AfterToolInvokedEventArgs,
  BeforeResponseFormSubmittedEventArgs,
  AfterResponseFormSubmittedEventArgs,
  BeforeStopClickedEventArgs,
  AfterStopClickedEventArgs,
  BeforeArtifactPanelOpenEventArgs,
  AfterArtifactPanelOpenEventArgs,
  SessionStartedEventArgs,
  SessionChannelStateChangedEventArgs,
  SessionEndedEventArgs,
} from '../../events/chat-events';

/**
 * Configuration for the persona/character rendering in the `agentPresence` slot.
 * Off by default — opt in via `showAgentCharacter`. Mirrors {@link IMJChatAgentPresenceComponent}.
 */
export interface AgentCharacterConfig {
  /** Optional avatar URL. */
  avatarUrl?: string;
  /** Display name. */
  characterName?: string;
  /** Visual intensity. */
  voiceStateMode?: 'subtle' | 'prominent';
  /** Current voice state — drives state-colored styling on the default presence component. */
  state?: MJChatAgentPresenceState;
}

/**
 * Configuration payload for the `emptyState` slot's default component. When
 * supplied, drives the empty-state's greeting / subtext / suggested prompts.
 */
export interface EmptyStateConfig {
  greeting?: string;
  subtext?: string;
  suggestedPrompts?: string[];
  /** Hide the default suggested prompts even if greeting/subtext are set. */
  hideDefaultPrompts?: boolean;
}

/** Run statuses that mean the run is over, for the run-list fallback. `Paused` is still working. */
const RUN_LIST_TERMINAL_STATUSES: string[] = ['Completed', 'AwaitingFeedback', 'Failed', 'Cancelled'];

/** Default width (percentage) for the artifact viewer pane */
export const DEFAULT_ARTIFACT_PANE_WIDTH = 40;

/**
 * ReadReplyFromTop: how long bottom-follow stays off after a turn lands at its top, so a status
 * row or a repeated completion emit arriving right behind the landing cannot yank the reader
 * back down. Re-armed per frame while a streamed reply grows beneath an anchored turn, so a turn
 * that never settles (a cancelled run, a dropped socket) releases it a moment after its last delta.
 */
const POST_LANDING_FOLLOW_HOLD_MS = 1500;
/** A scroll position this far from where the stream last pinned it means the reader moved. */
const STREAM_ANCHOR_TOLERANCE_PX = 2;
/** Numbers the forks popovers of the chat areas on a page, so each popover id is unique. */
let forksPopoverCount = 0;

/** How many times a new fork's composer prefill waits for the composer to render, and how long each wait is. */
const PREFILL_MAX_ATTEMPTS = 10;
const PREFILL_RETRY_MS = 100;

/** True when a key event comes from a text field or an editable element, where Escape belongs to the field. */
function isTextEntryTarget(target: EventTarget | null): boolean {
  const el = target as Partial<Pick<HTMLElement, 'isContentEditable' | 'tagName'>> | null;
  const tag = el?.tagName ?? '';
  return !!el?.isContentEditable || tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT';
}

/** True when a key event comes from inside an open menu's trigger (`aria-expanded="true"`), which closes on Escape itself. */
function isInOpenMenuTrigger(target: EventTarget | null): boolean {
  const el = target as Partial<Pick<Element, 'closest'>> | null;
  return !!el?.closest?.('[aria-expanded="true"]');
}

/** No rows; one shared instance so {@link ConversationChatAreaComponent.InPlaceTurn} can compare by identity. */
const NO_DETAILS: MJConversationDetailEntity[] = [];
/** No fork rows; one shared instance for the same reason. */
const NO_BRANCHES: ConversationBranchRow[] = [];
const NEW_CONVERSATION_TITLE = 'New Conversation';

/** Local display time until the saved detail supplies its creation time. */
interface DisplayedSend extends ChatSendProgress {
  SubmittedAt: number;
}

/** What {@link ConversationChatAreaComponent.StoppableDetailIds} depends on; compared by reference. */
interface StoppableDetailIdsKey {
  inFlight: string[];
  runs: Map<string, MJAIAgentRunEntityExtended>;
  messages: MJConversationDetailEntity[];
  messageCount: number;
  userId: string | null;
  ownerId: string | null;
  conversationId: string | null;
  canStopAnyRun: boolean;
  gated: boolean;
}

@Component({
  standalone: false,
  selector: 'mj-conversation-chat-area',
  templateUrl: `./conversation-chat-area.component.html`,
  styleUrls: ['../message/message-row.css', '../../styles/custom-agent-icons.css', './conversation-chat-area.component.css']
})
export class ConversationChatAreaComponent extends BaseAngularComponent implements OnInit, OnDestroy, AfterViewChecked  {
  @Input() EnvironmentId!: string;

  /** @deprecated Use {@link EnvironmentId}. */
  @Input() set environmentId(value: string) {
    this.EnvironmentId = value;
  }
  /** @deprecated Use {@link EnvironmentId}. */
  get environmentId(): string {
    return this.EnvironmentId;
  }
  @Input() CurrentUser!: UserInfo;

  /** @deprecated Use {@link CurrentUser}. */
  @Input() set currentUser(value: UserInfo) {
    this.CurrentUser = value;
  }
  /** @deprecated Use {@link CurrentUser}. */
  get currentUser(): UserInfo {
    return this.CurrentUser;
  }

  // LOCAL STATE INPUTS - passed from parent workspace
  private _conversationId: string | null = null;
  @Input()
  set ConversationId(value: string | null) {
    if (value !== this._conversationId) {
      // Leaving a conversation is a save point for its in-progress draft.
      // (Optional-chained: harness-constructed instances may skip field initializers.)
      this.draftStore?.Flush();
      // Switching between the welcome screen and a saved chat unmounts the
      // entire composer list. Re-read drafts on the next mount, never while
      // typing or switching between two still-mounted conversation inputs.
      if (!value || !this._conversationId) {
        this.initialDraftSnapshots?.clear();
      }
      this._conversationId = value;
      this.SourceFilterMode = 'all';
      this.IsSourceFilterDrawerOpen = false;
      this.ShowHeaderOverflowMenu = false;
      // SESSION-REVIEW lifecycle: changing the active conversation must NEVER leave a
      // stale review overlay hosted over the new conversation. A LIVE call is untouched
      // by this — the overlay's live mode renders off RealtimeSession.Active$, not
      // RealtimeReview (and a review can't open while a call is live anyway).
      this.ClearRealtimeSessionReview();
      // Trigger change handler after initialization is complete
      // Only skip during Angular's initial binding before ngOnInit completes
      if (this.isInitialized) {
        this.prepareStandbyRemoteBrowser(value);
        this.onConversationChanged(value);
      }
    }
  }
  get ConversationId(): string | null {
    return this._conversationId;
  }

  /** @deprecated Use {@link ConversationId}. */
  get conversationId(): string | null {
    return this.ConversationId;
  }
  /** @deprecated Use {@link ConversationId}. */
  @Input() set conversationId(value: string | null) {
    this.ConversationId = value;
  }

  private _conversation: MJConversationEntity | null = null;
  @Input()
  set Conversation(value: MJConversationEntity | null) {
    this._conversation = value;
    if (value?.ID && value.Name) {
      this.syncCachedMessageInputName(value.ID, value.Name);
    }
  }
  get Conversation(): MJConversationEntity | null {
    return this._conversation;
  }

  /** @deprecated Use {@link Conversation}. */
  @Input() set conversation(value: MJConversationEntity | null) {
    this.Conversation = value;
  }
  /** @deprecated Use {@link Conversation}. */
  get conversation(): MJConversationEntity | null {
    return this.Conversation;
  }
  /**
   * When true, render the normal message-list + message-input layout even
   * before a conversation exists, instead of the centered empty-state
   * welcome card. Lets host pages (e.g. Form Builder cockpit) put the chat
   * header + mode picker front-and-center on first open and let the user
   * pick a mode before typing. The first send still routes through
   * MessageInputComponent and triggers conversationCreated as usual.
   */
  @Input() SuppressNewConversationEmptyState = false;

  /**
   * When set by the host wrapper (for example after deep-link permission verification fails
   * or a share is revoked), displays a clean access-denied state without rendering messages.
   */
  @Input() AccessDeniedMessage: string | null = null;

  /** @deprecated Use {@link SuppressNewConversationEmptyState}. */
  @Input() set suppressNewConversationEmptyState(value: ConversationChatAreaComponent['SuppressNewConversationEmptyState']) {
    this.SuppressNewConversationEmptyState = value;
  }
  /** @deprecated Use {@link SuppressNewConversationEmptyState}. */
  get suppressNewConversationEmptyState(): ConversationChatAreaComponent['SuppressNewConversationEmptyState'] {
    return this.SuppressNewConversationEmptyState;
  }

  /**
   * Host-level MASTER cap for the composer's mention/command triggers.
   * Defaults true. When false, ALL triggers (@ agents, # entities, / skills)
   * are off regardless of the per-type flags below. Hosts addressing a single
   * fixed agent (e.g. Form Builder cockpit) can set false wholesale.
   */
  @Input() AllowMentions = true;

  /** @deprecated Use {@link AllowMentions}. */
  @Input() set allowMentions(value: ConversationChatAreaComponent['AllowMentions']) {
    this.AllowMentions = value;
  }
  /** @deprecated Use {@link AllowMentions}. */
  get allowMentions(): ConversationChatAreaComponent['AllowMentions'] {
    return this.AllowMentions;
  }

  /**
   * Per-type caps under {@link allowMentions}, all default true. Let a host keep
   * one trigger while dropping another — e.g. a white-label surface pinned to a
   * default agent that wants to offer `/` skill-commands but NOT `@` agent
   * mentions (an `@` overrides the pinned default agent in message routing).
   * Effective only when `allowMentions` is also true.
   */
  @Input() AllowAgentMentions = true;

  /** @deprecated Use {@link AllowAgentMentions}. */
  @Input() set allowAgentMentions(value: ConversationChatAreaComponent['AllowAgentMentions']) {
    this.AllowAgentMentions = value;
  }
  /** @deprecated Use {@link AllowAgentMentions}. */
  get allowAgentMentions(): ConversationChatAreaComponent['AllowAgentMentions'] {
    return this.AllowAgentMentions;
  }
  @Input() AllowEntityMentions = true;

  /** @deprecated Use {@link AllowEntityMentions}. */
  @Input() set allowEntityMentions(value: ConversationChatAreaComponent['AllowEntityMentions']) {
    this.AllowEntityMentions = value;
  }
  /** @deprecated Use {@link AllowEntityMentions}. */
  get allowEntityMentions(): ConversationChatAreaComponent['AllowEntityMentions'] {
    return this.AllowEntityMentions;
  }
  @Input() AllowSkillCommands = true;

  /** @deprecated Use {@link AllowSkillCommands}. */
  @Input() set allowSkillCommands(value: ConversationChatAreaComponent['AllowSkillCommands']) {
    this.AllowSkillCommands = value;
  }
  /** @deprecated Use {@link AllowSkillCommands}. */
  get allowSkillCommands(): ConversationChatAreaComponent['AllowSkillCommands'] {
    return this.AllowSkillCommands;
  }

  /**
   * Host-level cap for attachments. Defaults true. When false, the host
   * disables attachments regardless of agent modality support — useful for
   * surfaces where attachments don't make sense (cockpit text-only flows).
   * When true (default), attachment availability still depends on the
   * agent's modality support, computed at runtime.
   */
  @Input() AllowAttachments = true;

  /** @deprecated Use {@link AllowAttachments}. */
  @Input() set allowAttachments(value: ConversationChatAreaComponent['AllowAttachments']) {
    this.AllowAttachments = value;
  }
  /** @deprecated Use {@link AllowAttachments}. */
  get allowAttachments(): ConversationChatAreaComponent['AllowAttachments'] {
    return this.AllowAttachments;
  }

  /**
   * Host-level cap for the composer's Plan Mode toggle. Defaults true
   * (current behavior). White-labeled / end-user hosts that don't expose
   * plan-mode workflows set false to remove the button entirely.
   */
  @Input() AllowPlanMode = true;

  /** @deprecated Use {@link AllowPlanMode}. */
  @Input() set allowPlanMode(value: ConversationChatAreaComponent['AllowPlanMode']) {
    this.AllowPlanMode = value;
  }
  /** @deprecated Use {@link AllowPlanMode}. */
  get allowPlanMode(): ConversationChatAreaComponent['AllowPlanMode'] {
    return this.AllowPlanMode;
  }

  /**
   * Host-level cap for the composer's realtime voice-call launcher (and its
   * options caret). Defaults true (current behavior). Hosts with no voice
   * experience set false to remove the buttons entirely.
   */
  @Input() AllowRealtime = true;

  /** @deprecated Use {@link AllowRealtime}. */
  @Input() set allowRealtime(value: ConversationChatAreaComponent['AllowRealtime']) {
    this.AllowRealtime = value;
  }
  /** @deprecated Use {@link AllowRealtime}. */
  get allowRealtime(): ConversationChatAreaComponent['AllowRealtime'] {
    return this.AllowRealtime;
  }

  /**
   * Host-level cap for starting conversation forks: Fork from here, and Edit or
   * Regenerate as a fork. Defaults true (current behavior). Hosts with no forking
   * experience set false; Edit and Regenerate then change the latest turn in place,
   * as for a person without the `Conversations: Fork` authorization. UI only: deny
   * that authorization to a role to stop the server creating forks as well.
   */
  @Input() AllowForking = true;

  private _allowRemoteBrowser = false;
  /**
   * Host-level opt-in for the conversation's Remote Browser: the header's Browser button, its drawer,
   * and the `browser_*` tools that let this conversation's agents drive it. Defaults false; a host
   * that wants an agent-driven browser beside the chat sets true.
   */
  @Input()
  set AllowRemoteBrowser(value: boolean) {
    this._allowRemoteBrowser = value;
    if (!value) {
      this.standbyPreparedConversationId = null;
      this.CloseRemoteBrowserPanel();
      void this.remoteBrowser?.Close();
    } else if (this.isInitialized) {
      this.prepareStandbyRemoteBrowser(this.ConversationId);
    }
  }
  get AllowRemoteBrowser(): boolean {
    return this._allowRemoteBrowser;
  }

  /** @deprecated Use {@link AllowRemoteBrowser}. */
  @Input() set allowRemoteBrowser(value: ConversationChatAreaComponent['AllowRemoteBrowser']) {
    this.AllowRemoteBrowser = value;
  }
  /** @deprecated Use {@link AllowRemoteBrowser}. */
  get allowRemoteBrowser(): ConversationChatAreaComponent['AllowRemoteBrowser'] {
    return this.AllowRemoteBrowser;
  }

  /**
   * Host-level cap for stopping and continuing agent runs: the composer's Stop and Stop all, the
   * Stop pill on an in-progress reply, the Continue button on a stopped reply, and the "Continue,
   * or tell {agent} what to do differently" placeholder. Defaults true (current behavior). Hosts
   * with no stop experience (a review surface, a space whose runs are managed elsewhere) set false
   * without making the conversation read-only. UI only: a run stopped from another client still
   * shows as stopped, and the next message still continues it. The composer's status line
   * ({@link StatusText}) is not part of the cap: it reports that a reply is in flight either way.
   */
  @Input() public AllowStopRun = true;

  /**
   * Whether the message list renders its built-in "No messages yet" filler
   * when a conversation has zero messages. Defaults true. Hosts that render
   * their own empty-state chrome around the chat area set false.
   */
  @Input() ShowEmptyFill = true;

  /** @deprecated Use {@link ShowEmptyFill}. */
  @Input() set showEmptyFill(value: ConversationChatAreaComponent['ShowEmptyFill']) {
    this.ShowEmptyFill = value;
  }
  /** @deprecated Use {@link ShowEmptyFill}. */
  get showEmptyFill(): ConversationChatAreaComponent['ShowEmptyFill'] {
    return this.ShowEmptyFill;
  }

  /**
   * Whether the built-in centered loading indicator renders while a
   * conversation loads. Defaults true. When false the pane stays blank
   * during the load (the loading branch still short-circuits rendering, so
   * no premature empty-state flash). Hosts with their own loading chrome
   * set false.
   */
  @Input() ShowLoadingState = true;

  /** @deprecated Use {@link ShowLoadingState}. */
  @Input() set showLoadingState(value: ConversationChatAreaComponent['ShowLoadingState']) {
    this.ShowLoadingState = value;
  }
  /** @deprecated Use {@link ShowLoadingState}. */
  get showLoadingState(): ConversationChatAreaComponent['ShowLoadingState'] {
    return this.ShowLoadingState;
  }

  /**
   * Read each reply from its top instead of its bottom.
   *
   * Default false (current behaviour): the pane follows the tail, so a run ends with the
   * reader looking at the END of the answer and scrolling back up to start reading it.
   *
   * When true, sending and the run itself behave as before, but when the reply lands and
   * the reader was following it, the turn — the reader's own message with the reply under
   * it — is scrolled so it starts at the top of the pane, IF it is taller than the pane. A
   * turn that fits stays where it is: it is all on screen anyway. A reader who scrolled up
   * during the run is never moved; the scroll-to-bottom button is their way back.
   */
  @Input() ReadReplyFromTop = false;

  /** @deprecated Use {@link ReadReplyFromTop}. */
  @Input() set readReplyFromTop(value: ConversationChatAreaComponent['ReadReplyFromTop']) {
    this.ReadReplyFromTop = value;
  }
  /** @deprecated Use {@link ReadReplyFromTop}. */
  get readReplyFromTop(): ConversationChatAreaComponent['ReadReplyFromTop'] {
    return this.ReadReplyFromTop;
  }

  /**
   * Whether inline markdown links in conversation messages open in a new browser tab
   * (`target="_blank"` with `rel="noopener noreferrer"`). In-page fragment links (`#heading`)
   * and `mailto:` / `tel:` / `sms:` links stay in the current tab. Default `true` so clicking
   * an external link in a reply does not navigate away from the active conversation; set `false`
   * to open links in the current tab.
   */
  @Input() OpenLinksInNewTab = true;

  // --- Additional host-level feature gates (all default true; false removes the
  //     affordance entirely). Forwarded to the message list / message items / empty
  //     state so white-labeled end-user surfaces can pare the chat down through the
  //     component contract instead of CSS on internal class names. ---
  /** Show the per-message agent run-detail grid (run ID, step/token counts, $ cost). */
  @Input() ShowAgentRunDetails = true;

  /** @deprecated Use {@link ShowAgentRunDetails}. */
  @Input() set showAgentRunDetails(value: ConversationChatAreaComponent['ShowAgentRunDetails']) {
    this.ShowAgentRunDetails = value;
  }
  /** @deprecated Use {@link ShowAgentRunDetails}. */
  get showAgentRunDetails(): ConversationChatAreaComponent['ShowAgentRunDetails'] {
    return this.ShowAgentRunDetails;
  }
  /** Show the per-message reaction buttons (like / comment). */
  @Input() ShowReactions = true;

  /** @deprecated Use {@link ShowReactions}. */
  @Input() set showReactions(value: ConversationChatAreaComponent['ShowReactions']) {
    this.ShowReactions = value;
  }
  /** @deprecated Use {@link ShowReactions}. */
  get showReactions(): ConversationChatAreaComponent['ShowReactions'] {
    return this.ShowReactions;
  }
  /** Show the per-message thumbs rating control on completed AI messages. */
  @Input() ShowMessageRating = true;

  /** Show the Cited Sources footer bar beneath AI messages containing citations. */
  @Input() ShowCitedSources = true;

  /** Transform inline `[[Entity|ID|Label]]` and `@{type:"record",...}` citations into clickable chips. */
  @Input() EnableInlineCitations = true;

  /** Optional per-message callback to filter, reorder, relabel, or append custom citations. */
  @Input() CitationTransform?: MJChatCitationTransform;

  /** @deprecated Use {@link ShowMessageRating}. */
  @Input() set showMessageRating(value: ConversationChatAreaComponent['ShowMessageRating']) {
    this.ShowMessageRating = value;
  }
  /** @deprecated Use {@link ShowMessageRating}. */
  get showMessageRating(): ConversationChatAreaComponent['ShowMessageRating'] {
    return this.ShowMessageRating;
  }
  /** Allow pinning messages (per-message pin button, the header pin chip, and the pinned-messages panel). */
  @Input() AllowPinning = true;

  /** @deprecated Use {@link AllowPinning}. */
  @Input() set allowPinning(value: ConversationChatAreaComponent['AllowPinning']) {
    this.AllowPinning = value;
  }
  /** @deprecated Use {@link AllowPinning}. */
  get allowPinning(): ConversationChatAreaComponent['AllowPinning'] {
    return this.AllowPinning;
  }
  /** Allow editing the user's own messages (per-message edit button). */
  @Input() AllowMessageEdit = true;

  /** @deprecated Use {@link AllowMessageEdit}. */
  @Input() set allowMessageEdit(value: ConversationChatAreaComponent['AllowMessageEdit']) {
    this.AllowMessageEdit = value;
  }
  /** @deprecated Use {@link AllowMessageEdit}. */
  get allowMessageEdit(): ConversationChatAreaComponent['AllowMessageEdit'] {
    return this.AllowMessageEdit;
  }
  /** Allow deleting the user's own messages (per-message delete button). */
  @Input() AllowMessageDelete = true;

  /** @deprecated Use {@link AllowMessageDelete}. */
  @Input() set allowMessageDelete(value: ConversationChatAreaComponent['AllowMessageDelete']) {
    this.AllowMessageDelete = value;
  }
  /** @deprecated Use {@link AllowMessageDelete}. */
  get allowMessageDelete(): ConversationChatAreaComponent['AllowMessageDelete'] {
    return this.AllowMessageDelete;
  }
  /**
   * Host-forced read-only. Hides every composer. A View share
   * ({@link IsReadOnlyView}) with this left false keeps today's disabled composer.
   */
  @Input() ReadOnly = false;

  /** Banner copy when {@link ReadOnly} is set. Null uses the View-share text. */
  @Input() ReadOnlyMessage: string | null = null;
  /** Show the empty-state's built-in suggested-prompt chips (and the @mention tip). */
  @Input() ShowSuggestedPrompts = true;

  /** @deprecated Use {@link ShowSuggestedPrompts}. */
  @Input() set showSuggestedPrompts(value: ConversationChatAreaComponent['ShowSuggestedPrompts']) {
    this.ShowSuggestedPrompts = value;
  }
  /** @deprecated Use {@link ShowSuggestedPrompts}. */
  get showSuggestedPrompts(): ConversationChatAreaComponent['ShowSuggestedPrompts'] {
    return this.ShowSuggestedPrompts;
  }
  /** Show the message list's sticky date header + jump-to-date navigation. */
  @Input() ShowDateNavigation = true;

  /** @deprecated Use {@link ShowDateNavigation}. */
  @Input() set showDateNavigation(value: ConversationChatAreaComponent['ShowDateNavigation']) {
    this.ShowDateNavigation = value;
  }
  /** @deprecated Use {@link ShowDateNavigation}. */
  get showDateNavigation(): ConversationChatAreaComponent['ShowDateNavigation'] {
    return this.ShowDateNavigation;
  }

  // --- Assistant identity overrides (both default null = engine-resolved agent
  //     identity, today's behavior). White-label hosts brand the AI side of the
  //     message feed — the persona NAME shown on AI messages and an IMAGE avatar
  //     replacing the Font Awesome agent icon — through the component contract
  //     instead of ::ng-deep on .message-sender / .avatar-circle internals.
  //     Complements agentCharacterConfig, which covers only the presence strip. ---
  /** Display name for AI messages (e.g. a per-tenant persona). Null = the agent record's name. */
  @Input() AssistantDisplayName: string | null = null;

  /** @deprecated Use {@link AssistantDisplayName}. */
  @Input() set assistantDisplayName(value: string | null) {
    this.AssistantDisplayName = value;
  }
  /** @deprecated Use {@link AssistantDisplayName}. */
  get assistantDisplayName(): string | null {
    return this.AssistantDisplayName;
  }
  /** Image URL for the AI message avatar. Null = the agent's Font Awesome icon. */
  @Input() AssistantAvatarUrl: string | null = null;

  /** @deprecated Use {@link AssistantAvatarUrl}. */
  @Input() set assistantAvatarUrl(value: string | null) {
    this.AssistantAvatarUrl = value;
  }
  /** @deprecated Use {@link AssistantAvatarUrl}. */
  get assistantAvatarUrl(): string | null {
    return this.AssistantAvatarUrl;
  }

  private _isNewConversation: boolean = false;
  @Input()
  set IsNewConversation(value: boolean) {
    this._isNewConversation = value;
    if (value) {
      this.focusEmptyStateInput();
    }
  }
  get IsNewConversation(): boolean {
    return this._isNewConversation;
  }

  /** @deprecated Use {@link IsNewConversation}. */
  get isNewConversation(): boolean {
    return this.IsNewConversation;
  }
  /** @deprecated Use {@link IsNewConversation}. */
  @Input() set isNewConversation(value: boolean) {
    this.IsNewConversation = value;
  }

  /** Optional target Project ID for a new unsaved conversation (assigned on first message). */
  @Input() PendingProjectId: string | null = null;

  // Using getter/setter to ensure correct type handling
  private _pendingMessage: string | null = null;
  @Input()
  set PendingMessage(value: string | null) {
    const previousPendingMessage = this._pendingMessage;
    // Handle case where an object is incorrectly passed
    if (value && typeof value === 'object' && 'text' in value) {
      this._pendingMessage = (value as { text: string }).text;
    } else {
      this._pendingMessage = value;
    }
    // Once the host clears the pending message (consumed), drop the captured target so a later
    // pending message can't be misrouted to a stale conversation.
    if (!this._pendingMessage) {
      this._pendingMessageTargetId = null;
      this._pendingMessageReservedTargetId = null;
    } else if (this._pendingMessage !== previousPendingMessage) {
      this._pendingMessageReservedTargetId = null;
    }
  }
  get PendingMessage(): string | null {
    return this._pendingMessage;
  }

  /** @deprecated Use {@link PendingMessage}. */
  get pendingMessage(): string | null {
    return this.PendingMessage;
  }
  /** @deprecated Use {@link PendingMessage}. */
  @Input() set pendingMessage(value: string | null) {
    this.PendingMessage = value;
  }

  /**
   * The conversation the {@link pendingMessage} was created FOR. The pending message's
   * auto-send is delivered ONLY to the cached input whose conversationId matches this —
   * NOT the live-active conversationId. Without this, swapping conversations during the
   * (async) auto-send window lets the swapped-to conversation's input grab the still-set
   * pendingMessage and send it too, duplicating the message into the wrong conversation.
   *
   * Hosts MAY set this explicitly; it also self-resolves from {@link _pendingMessageTargetId}
   * (captured in onEmptyStateMessageSent) so the guard works regardless of host wiring.
   */
  @Input() PendingMessageConversationId: string | null = null;

  /** @deprecated Use {@link PendingMessageConversationId}. */
  @Input() set pendingMessageConversationId(value: string | null) {
    this.PendingMessageConversationId = value;
  }
  /** @deprecated Use {@link PendingMessageConversationId}. */
  get pendingMessageConversationId(): string | null {
    return this.PendingMessageConversationId;
  }

  /** Internally-captured target for {@link pendingMessage}, set when this component creates a
   *  new conversation from the empty state. Host-independent; immune to conversation-swap timing. */
  private _pendingMessageTargetId: string | null = null;
  private _pendingMessageReservedTargetId: string | null = null;

  /**
   * The conversation a pending message must be delivered to. Prefers the explicit host input,
   * then the internally-captured new-conversation target, finally the active conversation
   * (legacy fallback for single-conversation hosts that never swap).
   */
  public get EffectivePendingMessageTarget(): string | null {
    return this.PendingMessageConversationId ?? this._pendingMessageTargetId ?? this.ConversationId;
  }

  public ShouldDeliverPendingMessageTo(conversationId: string): boolean {
    const targetId = this.EffectivePendingMessageTarget;
    return UUIDsEqual(conversationId, targetId) && !UUIDsEqual(this._pendingMessageReservedTargetId, targetId);
  }

  /** @deprecated Use {@link ShouldDeliverPendingMessageTo}. */
  public shouldDeliverPendingMessageTo(conversationId: string): boolean {
    return this.ShouldDeliverPendingMessageTo(conversationId);
  }

  // Using getter/setter to ensure reactivity
  private _pendingAttachments: PendingAttachment[] | null = null;
  @Input()
  set PendingAttachments(value: PendingAttachment[] | null) {
    this._pendingAttachments = value;
  }
  get PendingAttachments(): PendingAttachment[] | null {
    return this._pendingAttachments;
  }

  /** @deprecated Use {@link PendingAttachments}. */
  get pendingAttachments(): PendingAttachment[] | null {
    return this.PendingAttachments;
  }
  /** @deprecated Use {@link PendingAttachments}. */
  @Input() set pendingAttachments(value: PendingAttachment[] | null) {
    this.PendingAttachments = value;
  }

  @Input() PendingArtifactId: string | null = null;

  /** @deprecated Use {@link PendingArtifactId}. */
  @Input() set pendingArtifactId(value: string | null) {
    this.PendingArtifactId = value;
  }
  /** @deprecated Use {@link PendingArtifactId}. */
  get pendingArtifactId(): string | null {
    return this.PendingArtifactId;
  }
  @Input() PendingArtifactVersionNumber: number | null = null;

  /** @deprecated Use {@link PendingArtifactVersionNumber}. */
  @Input() set pendingArtifactVersionNumber(value: number | null) {
    this.PendingArtifactVersionNumber = value;
  }
  /** @deprecated Use {@link PendingArtifactVersionNumber}. */
  get pendingArtifactVersionNumber(): number | null {
    return this.PendingArtifactVersionNumber;
  }
  @Input() PendingArtifactConversationId: string | null = null;

  /** @deprecated Use {@link PendingArtifactConversationId}. */
  @Input() set pendingArtifactConversationId(value: string | null) {
    this.PendingArtifactConversationId = value;
  }
  /** @deprecated Use {@link PendingArtifactConversationId}. */
  get pendingArtifactConversationId(): string | null {
    return this.PendingArtifactConversationId;
  }

  /** When true, the component is rendered inside the floating overlay (hides suggested topics, etc.) */
  @Input() OverlayMode: boolean = false;

  /** @deprecated Use {@link OverlayMode}. */
  @Input() set overlayMode(value: boolean) {
    this.OverlayMode = value;
  }
  /** @deprecated Use {@link OverlayMode}. */
  get overlayMode(): boolean {
    return this.OverlayMode;
  }

  /** Show the Export button in the conversation header. Default true. */
  @Input() ShowExportButton: boolean = true;

  /** @deprecated Use {@link ShowExportButton}. */
  @Input() set showExportButton(value: boolean) {
    this.ShowExportButton = value;
  }
  /** @deprecated Use {@link ShowExportButton}. */
  get showExportButton(): boolean {
    return this.ShowExportButton;
  }

  /** Label for the header Export button (white-label hosts relabel it, e.g. "Download"). */
  @Input() ExportButtonLabel: string = 'Export';

  /** @deprecated Use {@link ExportButtonLabel}. */
  @Input() set exportButtonLabel(value: string) {
    this.ExportButtonLabel = value;
  }
  /** @deprecated Use {@link ExportButtonLabel}. */
  get exportButtonLabel(): string {
    return this.ExportButtonLabel;
  }

  /** Font Awesome class(es) for the header Export button's icon. */
  @Input() ExportButtonIcon: string = 'fa-solid fa-download';

  /** @deprecated Use {@link ExportButtonIcon}. */
  @Input() set exportButtonIcon(value: string) {
    this.ExportButtonIcon = value;
  }
  /** @deprecated Use {@link ExportButtonIcon}. */
  get exportButtonIcon(): string {
    return this.ExportButtonIcon;
  }

  /**
   * Branding applied to exported files (theme tokens / logo / title) — forwarded
   * to the export modal, where it also defaults the "Include branding" checkbox
   * on. See `ExportBranding` in the export service. Null (default) keeps the
   * stock unthemed export.
   */
  @Input() ExportBranding: ExportBranding | null = null;

  /** @deprecated Use {@link ExportBranding}. */
  @Input() set exportBranding(value: ExportBranding | null) {
    this.ExportBranding = value;
  }
  /** @deprecated Use {@link ExportBranding}. */
  get exportBranding(): ExportBranding | null {
    return this.ExportBranding;
  }

  /**
   * Builds a link that opens an exported artifact in the host app; passed to the export
   * modal. This package has no router, so only the host can build it. Null (default)
   * exports artifacts with their IDs only.
   */
  @Input() ExportArtifactLink: ((target: ExportArtifactLinkTarget) => string | null) | null = null;

  /** Show the Share button in the conversation header. Default true. */
  @Input() ShowShareButton: boolean = true;

  /** @deprecated Use {@link ShowShareButton}. */
  @Input() set showShareButton(value: boolean) {
    this.ShowShareButton = value;
  }
  /** @deprecated Use {@link ShowShareButton}. */
  get showShareButton(): boolean {
    return this.ShowShareButton;
  }

  /** Show the artifact count indicator in the conversation header. Default true. */
  @Input() ShowArtifactIndicator: boolean = true;

  /** @deprecated Use {@link ShowArtifactIndicator}. */
  @Input() set showArtifactIndicator(value: boolean) {
    this.ShowArtifactIndicator = value;
  }
  /** @deprecated Use {@link ShowArtifactIndicator}. */
  get showArtifactIndicator(): boolean {
    return this.ShowArtifactIndicator;
  }

  private _appContext: Record<string, unknown> | null = null;

  /** Application context snapshot for AI agent awareness. Included in agent execution data. */
  @Input()
  set AppContext(value: AppContextSnapshot | Record<string, unknown> | null) {
    this._appContext = value as Record<string, unknown> | null;
  }
  get AppContext(): Record<string, unknown> | null {
    return this._appContext;
  }

  /** @deprecated Use {@link AppContext}. */
  @Input() set appContext(value: AppContextSnapshot | Record<string, unknown> | null) {
    this.AppContext = value;
  }
  /** @deprecated Use {@link AppContext}. */
  get appContext(): Record<string, unknown> | null {
    return this._appContext;
  }

  /**
   * Optional default agent ID for the conversation. Forwarded to
   * `<mj-message-input>` as its `[defaultAgentId]` so the first message
   * routes directly to this agent instead of Sage. See
   * `MessageInputComponent.routeMessage` priority rules — explicit
   * @mention and prior-agent continuity still take precedence.
   *
   * Embedded chat surfaces (Form Builder cockpit, future domain chats)
   * set this to the specialist agent's ID; the main Chat app leaves it
   * unset to preserve the Sage-fronted UX.
   */
  @Input() DefaultAgentId: string | null = null;

  /** @deprecated Use {@link DefaultAgentId}. */
  @Input() set defaultAgentId(value: string | null) {
    this.DefaultAgentId = value;
  }
  /** @deprecated Use {@link DefaultAgentId}. */
  get defaultAgentId(): string | null {
    return this.DefaultAgentId;
  }

  // ── Host rules for chats with several people ────────────────────────────
  // All opt-in and forwarded to every composer the chat area shows. Left at their defaults,
  // the chat area behaves exactly as before. See MessageInputComponent for each rule in full.

  /**
   * When a message starts an agent turn. `'Always'` (the default) answers every message;
   * `'MentionOnly'` answers only a message that tags an agent, and posts any other message
   * with no turn at all (no reply row, no placeholder, no turn events).
   */
  @Input() AgentReplyMode: AgentReplyMode = 'Always';

  /**
   * The agents that may answer in this chat: narrows the '@' list, every route, the
   * conversation manager's delegation, and the pin and voice pickers. Null (the default)
   * allows every agent the user can run; an empty list allows none.
   */
  @Input() AllowedAgentIDs: readonly string[] | null = null;

  /**
   * The people the '@' list offers, such as the chat's members. Null (the default) offers only
   * the current user, as before.
   */
  @Input() MentionPeople: readonly MentionPerson[] | null = null;

  /**
   * The first moment of the conversation an agent turn may read. The server loads the agent's
   * history from there and uses no summary of earlier messages. Null (the default) reads the
   * whole conversation.
   */
  @Input() AgentHistoryFrom: Date | null = null;

  /**
   * Runs agent turns on the host's server instead of MJ's own path, after routing and
   * `BeforeAgentTurn`, before any reply row exists. Null (the default) runs them on MJ's path.
   */
  @Input() AgentTurnHandler: AgentTurnHandler | null = null;

  /**
   * Whether MJ names a new conversation from its first message or its first voice utterance.
   * True (the default) keeps today's behavior; a host that names its own chats turns it off.
   */
  @Input() AutoNameConversation: boolean = true;

  /**
   * Whether an untagged message asks one fast typed decision which agent in the conversation
   * should answer it, instead of always going back to the last agent that answered. It replaces
   * that agent only when the answer is confident and arrives within `DECISION_ROUTING_TIMEOUT_MS`
   * (350 ms). On by default; false makes no decision call and keeps today's routing. See
   * `MessageInputComponent.EnableDecisionRouting`.
   *
   * While it is on, each qualifying message sends conversation text to the model behind the `Calibrated Decision` prompt, which
   * can be a different vendor from the agents' own: the first 1,000 characters of the new message,
   * the last 6 turns (150 characters each), each participant's name, description and last reply,
   * and the names of their artifact versions. Each call writes an `MJ: AI Prompt Runs` row, even
   * when the answer comes too late to be used.
   */
  @Input() EnableDecisionRouting: boolean = true;

  /**
   * Opt-in Stage 6C.1 client-side Edge AI Pre-Discovery (`bge-small-en-v1.5` Top-5 ->
   * `ms-marco-MiniLM-L-6-v2` in a lazy WASM Web Worker). Forwarded to
   * `MessageInputComponent.EnableEdgePreDiscovery`.
   */
  @Input() EnableEdgePreDiscovery: boolean = false;

  /**
   * Scope to apply when this surface CREATES a new conversation. Forwarded
   * to `ConversationEngine.CreateConversation` so the new row's
   * `ApplicationScope` column is stamped correctly. Embedded surfaces
   * (e.g. the Form Builder cockpit) set this to `'Application'` so their
   * conversations don't pollute the main Chat app list. Main Chat leaves
   * it as the default `'Global'`. Has no effect on existing conversations.
   */
  @Input() ApplicationScope: 'Global' | 'Application' | 'Both' = 'Global';

  /** @deprecated Use {@link ApplicationScope}. */
  @Input() set applicationScope(value: 'Global' | 'Application' | 'Both') {
    this.ApplicationScope = value;
  }
  /** @deprecated Use {@link ApplicationScope}. */
  get applicationScope(): 'Global' | 'Application' | 'Both' {
    return this.ApplicationScope;
  }

  /**
   * Application ID to bind a newly-created conversation to. REQUIRED when
   * `applicationScope` is 'Application' or 'Both' (DB CHECK constraint
   * enforces it). Used by embedded chat surfaces to scope their
   * conversations to their owning Application.
   */
  @Input() ApplicationId: string | null = null;

  /** @deprecated Use {@link ApplicationId}. */
  @Input() set applicationId(value: string | null) {
    this.ApplicationId = value;
  }
  /** @deprecated Use {@link ApplicationId}. */
  get applicationId(): string | null {
    return this.ApplicationId;
  }

  /**
   * "What is this conversation about?" — the Entity ID this conversation
   * references. Forwarded to `ConversationEngine.CreateConversation` so
   * the new row's `LinkedEntityID` is stamped at creation time. Paired
   * with {@link linkedRecordId} (DB CHECK requires both populated or both
   * null). Form Builder cockpit passes the MJ: Components entity ID;
   * Component Studio's AI panel does the same. Surfaces use this to
   * later list "prior conversations about THIS form/component."
   * Has no effect on existing conversations.
   */
  @Input() LinkedEntityId: string | null = null;

  /** @deprecated Use {@link LinkedEntityId}. */
  @Input() set linkedEntityId(value: string | null) {
    this.LinkedEntityId = value;
  }
  /** @deprecated Use {@link LinkedEntityId}. */
  get linkedEntityId(): string | null {
    return this.LinkedEntityId;
  }

  /**
   * Primary key of the linked record, serialized as a string. Used with
   * {@link linkedEntityId}. Form Builder cockpit passes the active
   * form's ComponentID; Component Studio's AI panel passes the
   * currently-selected component's ID.
   */
  @Input() LinkedRecordId: string | null = null;

  /** @deprecated Use {@link LinkedRecordId}. */
  @Input() set linkedRecordId(value: string | null) {
    this.LinkedRecordId = value;
  }
  /** @deprecated Use {@link LinkedRecordId}. */
  get linkedRecordId(): string | null {
    return this.LinkedRecordId;
  }

  /**
   * Whether the conversation header should render the per-conversation
   * agent picker. Default true. The picker lets a user pin a default
   * agent on the active conversation (saved to
   * `MJConversationEntity.DefaultAgentID`), so non-mention messages route
   * to that agent instead of through Sage. Surfaces with no meaningful
   * agent-choice UX can set this to false to hide the widget.
   */
  @Input() ShowAgentPicker: boolean = true;

  /** @deprecated Use {@link ShowAgentPicker}. */
  @Input() set showAgentPicker(value: boolean) {
    this.ShowAgentPicker = value;
  }
  /** @deprecated Use {@link ShowAgentPicker}. */
  get showAgentPicker(): boolean {
    return this.ShowAgentPicker;
  }

  /**
   * Whether the chat header should render the per-agent mode/quality
   * picker (Draft / Standard / High, etc.). Default true. The picker
   * auto-hides when the bound agent has fewer than 2 configured
   * presets, so embedders rarely need to set this explicitly — turn
   * off only when the surface should never expose model-tier choice
   * (kiosks, specialty embeds).
   */
  @Input() ShowAgentModePicker: boolean = true;

  /** @deprecated Use {@link ShowAgentModePicker}. */
  @Input() set showAgentModePicker(value: boolean) {
    this.ShowAgentModePicker = value;
  }
  /** @deprecated Use {@link ShowAgentModePicker}. */
  get showAgentModePicker(): boolean {
    return this.ShowAgentModePicker;
  }

  /**
   * The mode/preset picker's selected configuration ID, forwarded to
   * `<mj-message-input>` so non-mention routes apply it on the next
   * send. Past messages are NOT retroactively re-routed — the picker
   * only affects subsequent requests. Updated when the user picks a
   * row in the mode picker; the picker itself persists the choice
   * per-user, per-agent via UserInfoEngine.
   */
  public ActiveAgentConfigurationPresetId: string | null = null;

  /** An explicit new chat or its first send, never an idle or loading host. */
  public get ShowNewConversationTitle(): boolean {
    return this.IsNewConversation || !!this.FirstTurnFeedback;
  }

  public get HasPreConversationHeader(): boolean {
    return this.ShowNewConversationTitle || Boolean(this.ShowSidebarToggle || this.slotTemplate('headerActions'));
  }

  /** Target the conversation owner, pinned or host default, then Sage. */
  public get ModePickerTargetAgentId(): string | null {
    return this.CurrentOwnerAgent?.ID
        ?? this.Conversation?.DefaultAgentID
        ?? this.DefaultAgentId
        ?? this.conversationManagerAgent?.ID
        ?? null;
  }

  private _cachedOwnerAgentKey?: string;
  private _cachedOwnerAgent: { ID: string; Name: string; IsConversationManager: boolean } | null = null;

  /**
   * Current conversation owner agent for the header `.with-chip` and composer
   * placeholder: continuity (last non-Sage reply not preceded by a newer
   * `@Sage` user message) -> pinned/default agent -> conversation manager.
   * Memoized by message count and active routing inputs so template evaluation
   * does not scan `messages` on every change-detection cycle.
   */
  public get CurrentOwnerAgent(): { ID: string; Name: string; IsConversationManager: boolean } | null {
    const managerId = this.conversationManagerAgent?.ID ?? null;
    const rows = this.DisplayMessages?.length ? this.DisplayMessages : this.messages ?? [];
    const lastRow = rows.length > 0 ? rows[rows.length - 1] : null;
    const defaultId = this.Conversation?.DefaultAgentID ?? this.DefaultAgentId ?? null;
    const floorMs = this.AgentHistoryFrom ? new Date(this.AgentHistoryFrom).getTime() : '';
    const allowedKey = this.AllowedAgentIDs ? this.AllowedAgentIDs.join(',') : '';
    const cacheKey = `${rows.length}|${lastRow?.ID ?? ''}|${lastRow?.AgentID ?? ''}|${defaultId ?? ''}|${managerId ?? ''}|${floorMs}|${allowedKey}`;
    if (this._cachedOwnerAgentKey === cacheKey) {
      return this._cachedOwnerAgent ?? null;
    }

    const continuity = FindContinuityAgentMessage(
      rows,
      managerId,
      {
        conversationManagerName: this.conversationManagerAgent?.Name ?? null,
        isWithinFloor: msg => !this.AgentHistoryFrom || msg.__mj_CreatedAt >= this.AgentHistoryFrom,
      },
    );
    let targetId: string | null = null;
    if (continuity?.AgentID && this.isOwnerAgentAllowed(continuity.AgentID)) {
      targetId = continuity.AgentID;
    } else {
      const fallbackId = defaultId ?? managerId;
      if (fallbackId && this.isOwnerAgentAllowed(fallbackId)) {
        targetId = fallbackId;
      }
    }
    if (!targetId) {
      this._cachedOwnerAgentKey = cacheKey;
      this._cachedOwnerAgent = null;
      return null;
    }
    const meta = this.resolveHandoffAgentMeta(targetId);
    const isManager = managerId ? UUIDsEqual(targetId, managerId) : false;
    const owner = {
      ID: targetId,
      Name: meta?.Name || (isManager ? (this.conversationManagerAgent?.Name || 'Assistant') : 'Agent'),
      IsConversationManager: isManager,
    };
    this._cachedOwnerAgentKey = cacheKey;
    this._cachedOwnerAgent = owner;
    return owner;
  }

  public get CurrentOwnerAgentName(): string {
    return this.CurrentOwnerAgent?.Name || this.conversationManagerAgent?.Name || 'Assistant';
  }

  public get CurrentOwnerAccentVar(): string {
    return AgentAccentVar(this.CurrentOwnerAgent?.ID);
  }

  private isOwnerAgentAllowed(agentId: string | null | undefined): boolean {
    if (!agentId) {
      return false;
    }
    if (this.AllowedAgentIDs == null) {
      return true;
    }
    return this.AllowedAgentIDs.some(allowed => UUIDsEqual(allowed, agentId));
  }

  private resolveHandoffAgentMeta(agentId: string): {
    Name?: string | null;
    LogoURL?: string | null;
    IconClass?: string | null;
  } | null {
    if (this.conversationManagerAgent && UUIDsEqual(this.conversationManagerAgent.ID, agentId)) {
      return {
        Name: this.conversationManagerAgent.Name,
        LogoURL: this.conversationManagerAgent.LogoURL,
        IconClass: this.conversationManagerAgent.IconClass,
      };
    }
    let agents: MJAIAgentEntityExtended[] | undefined;
    try {
      agents = AIEngineBase.Instance?.ReadableAgents;
    } catch {
      // Permission-constrained users may lack AI Agents read access; fall back to message metadata below.
    }
    const found = agents?.find(a => UUIDsEqual(a.ID, agentId));
    if (found) {
      return {
        Name: found.Name,
        LogoURL: found.LogoURL,
        IconClass: found.IconClass,
      };
    }
    const msg = this.messages?.find(m => UUIDsEqual(m.AgentID, agentId) && m.Agent);
    if (msg) {
      return { Name: msg.Agent };
    }
    return null;
  }

  /**
   * Mode picker emitted a new selection. Store it; the next message's
   * route picks it up via `<mj-message-input>`'s
   * `[agentConfigurationPresetId]` binding. Past messages stay routed
   * as they were — the change is forward-only.
   */
  public OnAgentModePresetChanged(presetId: string | null): void {
    this.ActiveAgentConfigurationPresetId = presetId;
    this.cdr.markForCheck();
  }

  /** Refreshes derived header/composer bindings after the user pins a new default agent on the conversation. */
  public OnConversationDefaultAgentChanged(_agentId: string | null): void {
    this.cdr.markForCheck();
  }

  private async handleAgentCatalogInvalidated(): Promise<void> {
    try {
      const user = this.CurrentUser ?? this.ProviderToUse.CurrentUser;
      // AIEngineBase auto-refreshes _agents/_agentPersonas/_agentPermissions in-memory on
      // BaseEntity events; only reload the active conversation's DefaultAgentID if needed.
      const current = this.Conversation;
      if (current?.ID && user) {
        const refreshed = await this.ProviderToUse.GetEntityObject<MJConversationEntity>('MJ: Conversations', user);
        const loaded = await refreshed.InnerLoad(CompositeKey.FromID(current.ID));
        if (loaded && this.Conversation === current && refreshed.DefaultAgentID !== current.DefaultAgentID) {
          current.DefaultAgentID = refreshed.DefaultAgentID;
        }
      }
      this.cdr.markForCheck();
    } catch {
      // Best-effort live refresh — never disrupt active chat
    }
  }

  /** Greeting message shown in the empty state when no conversation is active */
  @Input() EmptyStateGreeting: string = 'How can I help you?';

  /** @deprecated Use {@link EmptyStateGreeting}. */
  @Input() set emptyStateGreeting(value: string) {
    this.EmptyStateGreeting = value;
  }
  /** @deprecated Use {@link EmptyStateGreeting}. */
  get emptyStateGreeting(): string {
    return this.EmptyStateGreeting;
  }

  // Sidebar toggle - when true, shows toggle button in header to expand sidebar
  @Input() ShowSidebarToggle: boolean = false;

  /** @deprecated Use {@link ShowSidebarToggle}. */
  @Input() set showSidebarToggle(value: boolean) {
    this.ShowSidebarToggle = value;
  }
  /** @deprecated Use {@link ShowSidebarToggle}. */
  get showSidebarToggle(): boolean {
    return this.ShowSidebarToggle;
  }

  // ────────────────────────────────────────────────────────────────────
  // PR 2c — Widget extension surface (additive — no breaking changes)
  // ────────────────────────────────────────────────────────────────────

  /**
   * When true, the `agentPresence` slot is allowed to render (using the
   * supplied `agentCharacterConfig` for visualization data). Off by default
   * so existing embeds (Form Builder, Component Studio AI Assistant, the
   * corner overlay) see no UI change.
   */
  @Input() ShowAgentCharacter: boolean = false;

  /** @deprecated Use {@link ShowAgentCharacter}. */
  @Input() set showAgentCharacter(value: boolean) {
    this.ShowAgentCharacter = value;
  }
  /** @deprecated Use {@link ShowAgentCharacter}. */
  get showAgentCharacter(): boolean {
    return this.ShowAgentCharacter;
  }

  /**
   * Visualization data forwarded to the `agentPresence` slot's default
   * component (or to any consumer-projected template via slot context).
   * Includes avatar URL, character name, voice state, and visual intensity.
   */
  @Input() AgentCharacterConfig: AgentCharacterConfig | null = null;

  /** @deprecated Use {@link AgentCharacterConfig}. */
  @Input() set agentCharacterConfig(value: AgentCharacterConfig | null) {
    this.AgentCharacterConfig = value;
  }
  /** @deprecated Use {@link AgentCharacterConfig}. */
  get agentCharacterConfig(): AgentCharacterConfig | null {
    return this.AgentCharacterConfig;
  }

  /**
   * Structured config for the `emptyState` slot's default component —
   * greeting, subtext, and optional suggested prompts. Backwards-compatible
   * with the existing `emptyStateGreeting` input (which still wins when
   * `emptyStateConfig` is null).
   */
  @Input() EmptyStateConfig: EmptyStateConfig | null = null;

  /** @deprecated Use {@link EmptyStateConfig}. */
  @Input() set emptyStateConfig(value: EmptyStateConfig | null) {
    this.EmptyStateConfig = value;
  }
  /** @deprecated Use {@link EmptyStateConfig}. */
  get emptyStateConfig(): EmptyStateConfig | null {
    return this.EmptyStateConfig;
  }

  /**
   * Activate the `demonstrationSurface` slot layout-mode. Per Matt's 06-10
   * placement design: when true AND a consumer has projected
   * `mjChatSlot="demonstrationSurface"`, the chat-content-area restructures
   * into [stage | conversation-rail] — the stage takes the main pane, the
   * messages pane shrinks to a side rail (below the stage on mobile). When
   * false (default), no layout change; the chat-area renders as normal.
   *
   * The consumer is expected to drive this from their own state (e.g., an
   * agent emits a demonstration intent → host sets this true; user dismisses
   * → host sets it false). The widget itself doesn't decide.
   */
  @Input() ShowDemonstrationSurface: boolean = false;

  /** @deprecated Use {@link ShowDemonstrationSurface}. */
  @Input() set showDemonstrationSurface(value: boolean) {
    this.ShowDemonstrationSurface = value;
  }
  /** @deprecated Use {@link ShowDemonstrationSurface}. */
  get showDemonstrationSurface(): boolean {
    return this.ShowDemonstrationSurface;
  }

  /**
   * Content payload forwarded to the `demonstrationSurface` slot via
   * `$implicit` + named `content` context. Shape is consumer-defined per the
   * {@link IMJChatDemonstrationSurfaceComponent} interface — the widget
   * doesn't introspect or render it directly, just hands it through.
   */
  @Input() DemonstrationSurfaceContent: unknown = null;

  /** @deprecated Use {@link DemonstrationSurfaceContent}. */
  @Input() set demonstrationSurfaceContent(value: unknown) {
    this.DemonstrationSurfaceContent = value;
  }
  /** @deprecated Use {@link DemonstrationSurfaceContent}. */
  get demonstrationSurfaceContent(): unknown {
    return this.DemonstrationSurfaceContent;
  }

  /**
   * True when the demonstrationSurface layout-mode is BOTH opted-in
   * (`showDemonstrationSurface`) AND has a slot template projected to render
   * into. Both conditions must hold for the layout restructure to kick in.
   */
  public get IsDemonstrationActive(): boolean {
    return this.ShowDemonstrationSurface && this.SlotTemplate('demonstrationSurface') !== null;
  }

  /** @deprecated Use {@link IsDemonstrationActive}. */
  public get isDemonstrationActive(): boolean {
    return this.IsDemonstrationActive;
  }

  // ────────────────────────────────────────────────────────────────────
  // PR 2c — Before/After cancelable @Output() events
  // ────────────────────────────────────────────────────────────────────
  //
  // Listeners set `event.Cancel = true` on the `Before*` event to halt the
  // default behavior; the matching `After*` event then does NOT fire.
  // Informational events (progress, shown notifications, session lifecycle)
  // stay as single emitters without a Before-pair.
  //
  // WIRING STATUS:
  //   ✓ beforeAgentTurn / afterAgentTurn — wired in message-input.component:
  //     BeforeAgentTurn fires once per turn on every route, before any reply
  //     row exists (re-emitted from chat-area).
  //   ✓ beforeResponseFormSubmitted / afterResponseFormSubmitted — wired in
  //     message-item.component's `onFormSubmitted()`, forwarded through
  //     message-list to chat-area.
  //   ✓ beforeToolInvoked / afterToolInvoked — wired AND cancel-enforced.
  //     Subscribed to AgentClientService.ToolRequested$ / ToolExecuted$ in
  //     ngOnInit. When a listener sets event.Cancel = true, the chat-area's
  //     subscriber copies it back to the ClientToolRequestEvent and
  //     AgentClientSession.handleToolRequest short-circuits dispatch (tool
  //     handler NOT called, ToolExecuted$ NOT emitted, server receives a
  //     failure response carrying any CancelReason).
  //   ✓ sessionStarted / sessionChannelStateChanged / sessionEnded — subscribed
  //     to ConversationsRuntime.Sessions.SessionLifecycle$ in ngOnInit. The
  //     runtime's SessionsObserver consumes whichever ISessionsAdapter the host
  //     registered at bootstrap; the Angular default is RealtimeSessionsAdapter,
  //     which bridges RealtimeSessionService's SessionStarted$ / ActiveChannels$
  //     (diffed for open/close) / SessionEnded$. Non-Angular hosts (React,
  //     Vue, Node) register their own adapter — the chat-area code is unchanged.

  /**
   * Cancelable — fired once per agent turn, on every route, after routing picked the agent and
   * before any reply row exists. Cancel it to write nothing more, or set `RedirectAgentId` to
   * send the turn to another allowed agent. A message that starts no turn fires nothing.
   */
  @Output() BeforeAgentTurn = new EventEmitter<BeforeAgentTurnEventArgs>();

  /**
   * @deprecated Use {@link BeforeAgentTurn}.
   *
   * The same emitter under the old binding name, so a template still binding
   * (beforeAgentTurn) keeps working. Must stay AFTER BeforeAgentTurn: class fields
   * initialise in order, and the other way round this captures undefined.
   */
  @Output() beforeAgentTurn = this.BeforeAgentTurn;
  /** Fired AFTER a successful agent turn completes, on every route. */
  @Output() AfterAgentTurn = new EventEmitter<AfterAgentTurnEventArgs>();

  /**
   * Emitted after an agent response message has been committed to the active conversation.
   */
  @Output() AgentMessageReceived = new EventEmitter<{
    message: MJConversationDetailEntity;
    agentResult: ExecuteAgentResult;
  }>();

  /**
   * @deprecated Use {@link AfterAgentTurn}.
   *
   * The same emitter under the old binding name, so a template still binding
   * (afterAgentTurn) keeps working. Must stay AFTER AfterAgentTurn: class fields
   * initialise in order, and the other way round this captures undefined.
   */
  @Output() afterAgentTurn = this.AfterAgentTurn;

  /** Cancelable — fired BEFORE a registered client tool is invoked by the agent. */
  @Output() BeforeToolInvoked = new EventEmitter<BeforeToolInvokedEventArgs>();

  /**
   * @deprecated Use {@link BeforeToolInvoked}.
   *
   * The same emitter under the old binding name, so a template still binding
   * (beforeToolInvoked) keeps working. Must stay AFTER BeforeToolInvoked: class fields
   * initialise in order, and the other way round this captures undefined.
   */
  @Output() beforeToolInvoked = this.BeforeToolInvoked;
  /** Fired AFTER a client tool invocation completes. */
  @Output() AfterToolInvoked = new EventEmitter<AfterToolInvokedEventArgs>();

  /**
   * @deprecated Use {@link AfterToolInvoked}.
   *
   * The same emitter under the old binding name, so a template still binding
   * (afterToolInvoked) keeps working. Must stay AFTER AfterToolInvoked: class fields
   * initialise in order, and the other way round this captures undefined.
   */
  @Output() afterToolInvoked = this.AfterToolInvoked;

  /** Cancelable — fired BEFORE a response form's submitted values are sent. */
  @Output() BeforeResponseFormSubmitted = new EventEmitter<BeforeResponseFormSubmittedEventArgs>();

  /**
   * @deprecated Use {@link BeforeResponseFormSubmitted}.
   *
   * The same emitter under the old binding name, so a template still binding
   * (beforeResponseFormSubmitted) keeps working. Must stay AFTER BeforeResponseFormSubmitted: class fields
   * initialise in order, and the other way round this captures undefined.
   */
  @Output() beforeResponseFormSubmitted = this.BeforeResponseFormSubmitted;
  /** Fired AFTER a response form's values have been sent. */
  @Output() AfterResponseFormSubmitted = new EventEmitter<AfterResponseFormSubmittedEventArgs>();

  /**
   * @deprecated Use {@link AfterResponseFormSubmitted}.
   *
   * The same emitter under the old binding name, so a template still binding
   * (afterResponseFormSubmitted) keeps working. Must stay AFTER AfterResponseFormSubmitted: class fields
   * initialise in order, and the other way round this captures undefined.
   */
  @Output() afterResponseFormSubmitted = this.AfterResponseFormSubmitted;

  /**
   * Fired BEFORE an in-progress agent run is stopped from its reply. Cancelable: set
   * `event.Cancel = true` to keep the run going; `AfterStopClicked` then does not fire.
   */
  @Output() BeforeStopClicked = new EventEmitter<BeforeStopClickedEventArgs>();

  /**
   * Fired AFTER a stop was attempted, with whether the run's row was marked Cancelled.
   * Not fired when `BeforeStopClicked` was canceled.
   */
  @Output() AfterStopClicked = new EventEmitter<AfterStopClickedEventArgs>();

  /**
   * Cancelable — fired BEFORE the built-in right-hand artifact viewer drawer opens.
   * Set `event.Cancel = true` to open the artifact in a host-managed workspace drawer
   * instead; `ShowArtifactPanel` stays unchanged and `AfterArtifactPanelOpen` does not fire.
   */
  @Output() BeforeArtifactPanelOpen = new EventEmitter<BeforeArtifactPanelOpenEventArgs>();

  /**
   * @deprecated Use {@link BeforeArtifactPanelOpen}.
   *
   * The same emitter under the old binding name, so a template still binding
   * (beforeArtifactPanelOpen) keeps working. Must stay AFTER BeforeArtifactPanelOpen: class fields
   * initialise in order, and the other way round this captures undefined.
   */
  @Output() beforeArtifactPanelOpen = this.BeforeArtifactPanelOpen;

  /**
   * Fired AFTER the built-in artifact viewer drawer opens.
   * Not fired when `BeforeArtifactPanelOpen` was canceled.
   */
  @Output() AfterArtifactPanelOpen = new EventEmitter<AfterArtifactPanelOpenEventArgs>();

  /**
   * @deprecated Use {@link AfterArtifactPanelOpen}.
   *
   * The same emitter under the old binding name, so a template still binding
   * (afterArtifactPanelOpen) keeps working. Must stay AFTER AfterArtifactPanelOpen: class fields
   * initialise in order, and the other way round this captures undefined.
   */
  @Output() afterArtifactPanelOpen = this.AfterArtifactPanelOpen;

  /** Informational. */
  @Output() SessionStarted = new EventEmitter<SessionStartedEventArgs>();

  /**
   * @deprecated Use {@link SessionStarted}.
   *
   * The same emitter under the old binding name, so a template still binding
   * (sessionStarted) keeps working. Must stay AFTER SessionStarted: class fields
   * initialise in order, and the other way round this captures undefined.
   */
  @Output() sessionStarted = this.SessionStarted;
  /** Informational. */
  @Output() SessionChannelStateChanged = new EventEmitter<SessionChannelStateChangedEventArgs>();

  /**
   * @deprecated Use {@link SessionChannelStateChanged}.
   *
   * The same emitter under the old binding name, so a template still binding
   * (sessionChannelStateChanged) keeps working. Must stay AFTER SessionChannelStateChanged: class fields
   * initialise in order, and the other way round this captures undefined.
   */
  @Output() sessionChannelStateChanged = this.SessionChannelStateChanged;
  /** Informational. */
  @Output() SessionEnded = new EventEmitter<SessionEndedEventArgs>();

  /**
   * @deprecated Use {@link SessionEnded}.
   *
   * The same emitter under the old binding name, so a template still binding
   * (sessionEnded) keeps working. Must stay AFTER SessionEnded: class fields
   * initialise in order, and the other way round this captures undefined.
   */
  @Output() sessionEnded = this.SessionEnded;

  @Output() ConversationRenamed = new EventEmitter<{conversationId: string; name: string; description: string}>();

  /**
   * @deprecated Use {@link ConversationRenamed}.
   *
   * The same emitter under the old binding name, so a template still binding
   * (conversationRenamed) keeps working. Must stay AFTER ConversationRenamed: class fields
   * initialise in order, and the other way round this captures undefined.
   */
  @Output() conversationRenamed = this.ConversationRenamed;
  @Output() OpenEntityRecord = new EventEmitter<{entityName: string; compositeKey: CompositeKey}>();

  /**
   * @deprecated Use {@link OpenEntityRecord}.
   *
   * The same emitter under the old binding name, so a template still binding
   * (openEntityRecord) keeps working. Must stay AFTER OpenEntityRecord: class fields
   * initialise in order, and the other way round this captures undefined.
   */
  @Output() openEntityRecord = this.OpenEntityRecord;
  /** Emitted when the user activates an inline App Navigation chip (`@{type:"app",...}` or `[[app:...]]`). */
  @Output() public OpenApp = new EventEmitter<OpenAppNavigationEvent>();
  /** Emitted when the user clicks "Configure Bindings" in an `@Agent` hover preview card. */
  @Output() ConfigureAgentBindings = new EventEmitter<AgentPreviewActionEvent>();

  /** @deprecated Use {@link ConfigureAgentBindings}. */
  @Output() configureAgentBindings = this.ConfigureAgentBindings;

  /**
   * A realtime session that CREATED its own conversation has ended — the new
   * conversation is named (background, shared helper) and ready. The workspace folds
   * it into the cached list and selects it when the conversation list is visible.
   */
  @Output() RealtimeConversationReady = new EventEmitter<{conversationId: string; select: boolean}>();

  /**
   * @deprecated Use {@link RealtimeConversationReady}.
   *
   * The same emitter under the old binding name, so a template still binding
   * (realtimeConversationReady) keeps working. Must stay AFTER RealtimeConversationReady: class fields
   * initialise in order, and the other way round this captures undefined.
   */
  @Output() realtimeConversationReady = this.RealtimeConversationReady;
  @Output() navigationRequest = new EventEmitter<NavigationRequest>();
  @Output() TaskClicked = new EventEmitter<MJTaskEntity>();

  /**
   * @deprecated Use {@link TaskClicked}.
   *
   * The same emitter under the old binding name, so a template still binding
   * (taskClicked) keeps working. Must stay AFTER TaskClicked: class fields
   * initialise in order, and the other way round this captures undefined.
   */
  @Output() taskClicked = this.TaskClicked;
  @Output() ArtifactLinkClicked = new EventEmitter<{type: 'conversation' | 'collection'; id: string}>();

  /**
   * @deprecated Use {@link ArtifactLinkClicked}.
   *
   * The same emitter under the old binding name, so a template still binding
   * (artifactLinkClicked) keeps working. Must stay AFTER ArtifactLinkClicked: class fields
   * initialise in order, and the other way round this captures undefined.
   */
  @Output() artifactLinkClicked = this.ArtifactLinkClicked;
  @Output() SidebarToggleClicked = new EventEmitter<void>();

  /**
   * @deprecated Use {@link SidebarToggleClicked}.
   *
   * The same emitter under the old binding name, so a template still binding
   * (sidebarToggleClicked) keeps working. Must stay AFTER SidebarToggleClicked: class fields
   * initialise in order, and the other way round this captures undefined.
   */
  @Output() sidebarToggleClicked = this.SidebarToggleClicked;

  /** Hosts with a collapsed conversation list can opt in to a direct compose action. */
  @Output() NewConversationRequested = new EventEmitter<void>();

  // STATE CHANGE OUTPUTS - notify parent of state changes
  // conversationCreated now includes pendingMessage and pendingAttachments to ensure atomic state update
  @Output() ConversationCreated = new EventEmitter<{
    conversation: MJConversationEntity;
    pendingMessage?: string;
    pendingAttachments?: PendingAttachment[];
  }>();

  /**
   * @deprecated Use {@link ConversationCreated}.
   *
   * The same emitter under the old binding name, so a template still binding
   * (conversationCreated) keeps working. Must stay AFTER ConversationCreated: class fields
   * initialise in order, and the other way round this captures undefined.
   */
  @Output() conversationCreated = this.ConversationCreated;
  @Output() PendingArtifactConsumed = new EventEmitter<void>();

  /**
   * @deprecated Use {@link PendingArtifactConsumed}.
   *
   * The same emitter under the old binding name, so a template still binding
   * (pendingArtifactConsumed) keeps working. Must stay AFTER PendingArtifactConsumed: class fields
   * initialise in order, and the other way round this captures undefined.
   */
  @Output() pendingArtifactConsumed = this.PendingArtifactConsumed;
  @Output() PendingMessageConsumed = new EventEmitter<void>();

  /**
   * @deprecated Use {@link PendingMessageConsumed}.
   *
   * The same emitter under the old binding name, so a template still binding
   * (pendingMessageConsumed) keeps working. Must stay AFTER PendingMessageConsumed: class fields
   * initialise in order, and the other way round this captures undefined.
   */
  @Output() pendingMessageConsumed = this.PendingMessageConsumed;
  // pendingMessageRequested is deprecated - use conversationCreated with pendingMessage instead
  @Output() PendingMessageRequested = new EventEmitter<{text: string; attachments: PendingAttachment[]}>();

  /**
   * @deprecated Use {@link PendingMessageRequested}.
   *
   * The same emitter under the old binding name, so a template still binding
   * (pendingMessageRequested) keeps working. Must stay AFTER PendingMessageRequested: class fields
   * initialise in order, and the other way round this captures undefined.
   */
  @Output() pendingMessageRequested = this.PendingMessageRequested;

  private scrollContainer?: ElementRef<HTMLElement>;
  private messageScrollRootEl: HTMLElement | null = null;

  /** The transcript scroller; watched so the scroll-to-bottom arrow follows content that grows or shrinks without a scroll. */
  @ViewChild('scrollContainer') private set scrollContainerRef(ref: ElementRef<HTMLElement> | undefined) {
    this.scrollContainer = ref;
    const nextEl = ref?.nativeElement ?? null;
    if (nextEl !== this.messageScrollRootEl) {
      // Defer updating the template-bound [ScrollRoot] reference past ViewChild resolution so
      // Angular does not observe null -> HTMLDivElement within the same change-detection pass (NG0100).
      Promise.resolve().then(() => {
        if (!this.destroy$?.closed && (this.scrollContainer?.nativeElement ?? null) === nextEl && this.messageScrollRootEl !== nextEl) {
          this.messageScrollRootEl = nextEl;
          this.cdr?.markForCheck?.();
        }
      });
    }
    this.watchScrollContent(nextEl);
  }

  /** Re-checks the scroll state when the transcript or its content changes size; null when nothing is watched. */
  private scrollResizeObserver: ResizeObserver | null = null;

  /** Watches `container` and its content for size changes (a new view, removed rows), which fire no scroll event. */
  private watchScrollContent(container: HTMLElement | null): void {
    this.scrollResizeObserver?.disconnect();
    this.scrollResizeObserver = null;
    if (!container || typeof ResizeObserver === 'undefined') {
      return;
    }
    const observer = new ResizeObserver(() => {
      if (this.readerAtBottom && Date.now() >= (this.bottomFollowSuppressedUntil ?? 0)) {
        container.scrollTop = container.scrollHeight;
      }
      this.CheckScroll();
    });
    observer.observe(container);
    for (const child of Array.from(container.children)) {
      observer.observe(child);
    }
    this.scrollResizeObserver = observer;
  }
  @ViewChildren('messageInput') private messageInputComponents!: QueryList<MessageInputComponent>;

  /**
   * Prefill the composer with draft text (NOT sent — unlike pendingMessage) and focus
   * it. Targets the empty-state input for new/unsaved conversations, else the active
   * conversation's cached input. Emits composerDraftConsumed once applied. Retries
   * briefly because the target input mounts asynchronously (config params can arrive
   * before the first render).
   */
  @Input() ComposerDraft: string | null = null;

  /** @deprecated Use {@link ComposerDraft}. */
  @Input() set composerDraft(value: string | null) {
    this.ComposerDraft = value;
  }
  /** @deprecated Use {@link ComposerDraft}. */
  get composerDraft(): string | null {
    return this.ComposerDraft;
  }

  @Output() ComposerDraftConsumed = new EventEmitter<void>();

  /**
   * @deprecated Use {@link ComposerDraftConsumed}.
   *
   * The same emitter under the old binding name, so a template still binding
   * (composerDraftConsumed) keeps working. Must stay AFTER ComposerDraftConsumed: class fields
   * initialise in order, and the other way round this captures undefined.
   */
  @Output() composerDraftConsumed = this.ComposerDraftConsumed;

  /**
   * Pre-address the composer to an AGENT as a resolved mention pill (+ space +
   * focus) — the chip-resolving sibling of {@link composerDraft}. Value = the
   * agent's name. Emits composerAgentMentionConsumed once applied.
   */
  @Input()
  set ComposerAgentMention(value: string | null) {
    if (value && value !== this._composerAgentMention) {
      this._composerAgentMention = value;
      this.applyComposerAgentMention(0);
    } else if (!value) {
      this._composerAgentMention = null;
    }
  }
  get ComposerAgentMention(): string | null {
    return this._composerAgentMention;
  }

  /** @deprecated Use {@link ComposerAgentMention}. */
  get composerAgentMention(): string | null {
    return this.ComposerAgentMention;
  }
  /** @deprecated Use {@link ComposerAgentMention}. */
  @Input() set composerAgentMention(value: string | null) {
    this.ComposerAgentMention = value;
  }
  private _composerAgentMention: string | null = null;

  @Output() ComposerAgentMentionConsumed = new EventEmitter<void>();

  /**
   * @deprecated Use {@link ComposerAgentMentionConsumed}.
   *
   * The same emitter under the old binding name, so a template still binding
   * (composerAgentMentionConsumed) keeps working. Must stay AFTER ComposerAgentMentionConsumed: class fields
   * initialise in order, and the other way round this captures undefined.
   */
  @Output() composerAgentMentionConsumed = this.ComposerAgentMentionConsumed;

  /**
   * Per-user persisted composer drafts (UserInfoEngine-backed): restore on mount,
   * debounced-persist while typing, flush on blur/switch, delete on send.
   * See {@link ComposerDraftStore} for the storage contract.
   */
  private readonly draftStore = new ComposerDraftStore();

  /**
   * ONE-SHOT restore snapshot per composer key. This MUST NOT be a live read:
   * the store updates on every keystroke (DraftStateChanged), and a live binding
   * would re-stage the serialized draft into the composer while the user types —
   * rewriting content and scrambling the caret. The first evaluation per key wins
   * for the life of the mounted input: a pending agent pre-address or host-supplied
   * composerDraft outranks the persisted draft (fresher intent); afterwards the
   * binding returns the frozen snapshot so the initialDraft setter's dedupe holds.
   */
  private readonly initialDraftSnapshots = new Map<string, string | null>();

  public GetInitialDraftFor(conversationId: string | null): string | null {
    const key = conversationId ? NormalizeUUID(conversationId) : 'new';
    if (!this.initialDraftSnapshots.has(key)) {
      let snapshot: string | null;
      if (this._composerAgentMention) {
        snapshot = null; // pre-address wins; never restore over it
      } else if (!conversationId && this.ComposerDraft) {
        snapshot = this.ComposerDraft;
      } else {
        snapshot = this.draftStore.GetDraft(conversationId);
      }
      this.initialDraftSnapshots.set(key, snapshot);
    }
    return this.initialDraftSnapshots.get(key) ?? null;
  }

  /** Live draft persistence (store debounces the server write). */
  public OnDraftStateChanged(conversationId: string | null, serialized: string): void {
    // verboseOnly: fires on every keystroke, same as the store's own SetDraft log below it.
    LogStatusEx({ message: `[Drafts] chat-area: draft change for '${conversationId ?? 'new'}' (${serialized.length} chars)`, verboseOnly: true });
    this.draftStore.SetDraft(conversationId, serialized);
  }

  /** Blur = a natural save point — persist immediately. */
  public OnComposerBlurred(): void {
    this.draftStore.Flush();
  }

  /** Cold deep-link boots can take several seconds before a composer mounts. */
  private static readonly AGENT_MENTION_MAX_ATTEMPTS = 60; // × 150ms ≈ 9s

  private applyComposerAgentMention(attempt: number): void {
    const agentName = this._composerAgentMention;
    if (!agentName) {
      return;
    }
    // New/unsaved conversations render the empty-state composer; established ones
    // use the active cached input. Both resolve the agent to a pill.
    const activeInput =
      this.getActiveMessageInputComponent() ??
      this.messageInputComponents?.last ??
      this.messageInputComponents?.first;
    const target = this.emptyStateComponent ? 'empty-state' : activeInput ? 'active-input' : null;
    if (attempt === 0 || attempt % 10 === 0 || target) {
      console.log(`[Omnibar→Chat] chat-area apply('${agentName}') attempt ${attempt}: target=${target ?? 'none-mounted'}`);
    }
    const insert: Promise<boolean> | null = this.emptyStateComponent
      ? this.emptyStateComponent.InsertAgentMention(agentName, true)
      : activeInput
        ? activeInput.InsertAgentMention(agentName, true)
        : null;
    if (insert) {
      void insert.then((applied: boolean) => {
        if (applied) {
          console.log(`[Omnibar→Chat] chat-area apply('${agentName}'): APPLIED on ${target} (attempt ${attempt})`);
          this._composerAgentMention = null;
          this.ComposerAgentMentionConsumed.emit();
        } else if (attempt < ConversationChatAreaComponent.AGENT_MENTION_MAX_ATTEMPTS) {
          setTimeout(() => this.applyComposerAgentMention(attempt + 1), 150);
        } else {
          console.error(`[Omnibar→Chat] chat-area apply('${agentName}'): GAVE UP after ${attempt} attempts — composer never became insertable`);
        }
      });
      return;
    }
    if (attempt < ConversationChatAreaComponent.AGENT_MENTION_MAX_ATTEMPTS) {
      setTimeout(() => this.applyComposerAgentMention(attempt + 1), 150);
    } else {
      console.error(`[Omnibar→Chat] chat-area apply('${agentName}'): GAVE UP after ${attempt} attempts — no composer mounted (emptyState=${!!this.emptyStateComponent}, inputs=${this.messageInputComponents?.length ?? 0})`);
    }
  }

  /** The empty-state input applied the staged draft — clear + inform the host. */
  public OnComposerDraftApplied(): void {
    this.ComposerDraft = null;
    this.ComposerDraftConsumed.emit();
  }
  @ViewChild(ArtifactViewerPanelComponent) private artifactViewerComponent?: ArtifactViewerPanelComponent;
  @ViewChild(ConversationEmptyStateComponent) private emptyStateComponent?: ConversationEmptyStateComponent;
  @ViewChild('emptyStateInput') private emptyStateInput?: MessageInputComponent;

  // UI only. Neither optimistic text nor files are part of agent context or the
  // window's paging cursors. Each attempt survives a tab switch independently.
  private readonly outgoing = new Map<string, DisplayedSend>();
  private firstTurn?: DisplayedSend;
  /** One handoff only, from our own blank global chat to its first composer. */
  private freshlyCreatedId?: string;
  public EditingBlocked: string | null = null;
  public RetryingHistory = false;

  public get HistoryUnavailable(): boolean {
    return !this.messages.length && this.windowStore.LoadFailed;
  }

  public async RetryHistory(): Promise<void> {
    if (this.RetryingHistory || !this.HistoryUnavailable) return;
    this.RetryingHistory = true;
    try {
      await this.ReloadMessages();
    } finally {
      this.RetryingHistory = false;
      this.cdr.markForCheck();
    }
  }

  /** Keep the pending row through creation, the host round trip and initial load. */
  public get FirstTurnFeedback(): DisplayedSend | undefined {
    const turn = this.firstTurn;
    if (!turn || !UUIDsEqual(turn.UserID, this.CurrentUser?.ID) || this.AccessDeniedMessage) return;
    if (this.IsNewConversation || !this.ConversationId) return turn;
    return UUIDsEqual(turn.ConversationID, this.ConversationId) && !this.OpenViewBranchId ? turn : undefined;
  }

  private belongsToView(turn: ChatSendProgress): boolean {
    const branch = this.OpenViewBranchId;
    return UUIDsEqual(turn.UserID, this.CurrentUser?.ID) && UUIDsEqual(turn.ConversationID, this.ConversationId)
      && ((!turn.BranchID && !branch) || UUIDsEqual(turn.BranchID, branch));
  }

  public get SendFeedback(): DisplayedSend[] {
    const first = this.FirstTurnFeedback;
    if (first) return [first];
    if (!this.outgoing.size || this.AccessDeniedMessage || this.IsNewConversation) return [];
    return [...this.outgoing.values()].filter(turn => this.belongsToView(turn));
  }

  public FailedAgentImage?: string;

  public get ReservePendingActions(): boolean {
    // Embedded chats may project a row of reply actions only once a detail ID exists.
    return !!this.slotTemplate('messageExtra') ||
      (this.AllowMessageDelete && !this.EffectiveReadOnly && UUIDsEqual(this.Conversation?.UserID, this.CurrentUser.ID));
  }

  public get SendingAvatar() {
    return this.knownUserAvatar(this.CurrentUser.ID);
  }

  /** A preview never creates a conversation detail or starts a run. Use only readable local metadata. */
  public PreparingAgent(turn: ChatSendProgress) {
    const id = turn.ExpectedAgentID;
    if (!id || turn.Stage === 'failed' || turn.Stage === 'routing' || !this.isOwnerAgentAllowed(id)) return null;
    const catalog = AIEngineBase.Instance;
    const agent = catalog.ReadableAgents.find(a => UUIDsEqual(a.ID, id));
    if (!agent) return null;
    return {
      Name: this.AssistantDisplayName?.trim() || agent.Name,
      Icon: agent.IconClass || 'fa-robot',
      Image: this.AssistantAvatarUrl?.trim() || agent.LogoURL?.trim() || catalog.ResolveAgentPersona?.(id)?.Persona?.PreviewImageURL?.trim()
    };
  }

  public SendPreview(text: string): string {
    return text.includes('@{') || text.includes('#{') || text.includes('[[')
      ? ConversationsRuntime.Instance.Mentions.toPlainText(text)
      : text;
  }

  public ShowSendingText(turn: ChatSendProgress): boolean {
    // A refresh can return the committed user row before attachment saving finishes.
    return turn.Stage !== 'routing' && turn.Stage !== 'preparing' && (!turn.DetailID || !this.messages.some(m => UUIDsEqual(m.ID, turn.DetailID)));
  }

  // An Angular output disconnects when a loading pane replaces its composer.
  // Keep the attempt with this chat area until confirmation, even across views.
  public readonly TrackSend = (turn: ChatSendProgress, detachedDetail?: MJConversationDetailEntity): void => {
    if (this.disposed || !UUIDsEqual(turn.UserID, this.CurrentUser?.ID)) return;
    this.OnSendProgress(turn);
    if (detachedDetail) void this.OnMessageSent(detachedDetail);
  };

  private disposed = false;
  private initialAttempt?: string;

  public OnSendProgress(turn: ChatSendProgress): void {
    if (!UUIDsEqual(turn.UserID, this.CurrentUser?.ID)) return;
    const previous = this.outgoing.get(turn.AttemptID);
    if (turn.Stage === 'failed' && previous?.Stage === 'uploading' && previous.DetailID
        && UUIDsEqual(turn.ConversationID, this.ConversationId)) {
      // Upload failed and rollback succeeded. A refresh might have fetched
      // the provisional detail between its insertion and removal.
      this.windowStore.RemoveDetail(previous.DetailID);
      this.messages = this.messages.filter(m => !UUIDsEqual(m.ID, previous.DetailID));
      this.AttachmentsByDetailId.delete(previous.DetailID);
    }
    if (turn.Stage === 'sending' && this.belongsToView(turn)) {
      this.pendingScrollAttempt = turn.AttemptID;
    }
    if (turn.Stage === 'sending' && !this.initialAttempt &&
        UUIDsEqual(this._pendingMessageReservedTargetId, turn.ConversationID)) {
      this.initialAttempt = turn.AttemptID;
    }
    let submittedAt = previous?.SubmittedAt;
    if (turn.Stage === 'sending' && UUIDsEqual(this.firstTurn?.ConversationID, turn.ConversationID)) {
      submittedAt = this.firstTurn?.SubmittedAt;
      this.firstTurn = undefined;
    }
    if (turn.Stage === 'settled' || turn.Stage === 'cancelled') {
      this.outgoing.delete(turn.AttemptID);
    } else {
      this.outgoing.set(turn.AttemptID, { ...turn, SubmittedAt: submittedAt ?? Date.now() });
    }
    if (this.initialAttempt === turn.AttemptID && ['failed', 'cancelled', 'saved'].includes(turn.Stage)) {
      // A failed card (or cancelled draft) owns any retry. Reopening the
      // conversation must never replay the host's original text or files.
      this.initialAttempt = undefined;
      if (UUIDsEqual(this._pendingMessageReservedTargetId, turn.ConversationID)) {
        this.PendingMessage = null;
        this.PendingAttachments = null;
        this.PendingMessageConsumed.emit();
      }
    }
    this.cdr.markForCheck();
  }

  private canRecover(turn: ChatSendProgress): boolean {
    return turn.Stage === 'failed' && !this.EffectiveReadOnly && !this.IsProcessing
      && this.SendFeedback.some(visible => visible === turn);
  }

  private removeFailure(turn: ChatSendProgress): void {
    if (this.firstTurn === turn) this.firstTurn = undefined;
    else this.outgoing.delete(turn.AttemptID);
    this.EditingBlocked = null;
  }

  public RetrySend(turn: ChatSendProgress): void {
    if (!this.canRecover(turn)) return;
    if (!turn.ConversationID) {
      this.removeFailure(turn);
      void this.OnEmptyStateMessageSent({ text: turn.Text, attachments: turn.Attachments });
      return;
    }
    const input = this.getActiveMessageInputComponent();
    if (!input || input.IsSending || input.ReadOnly || input.Disabled) return;
    this.removeFailure(turn);
    void input.SendMessageWithText(turn.Text, turn.Attachments, { IsRetry: true, TargetBranchID: turn.BranchID });
  }

  public EditSend(turn: ChatSendProgress): void {
    if (!this.canRecover(turn)) return;
    const input = turn.ConversationID ? this.getActiveMessageInputComponent() : this.emptyStateComponent ?? this.emptyStateInput;
    if (!input?.EditFailedSend(turn.Text, turn.Attachments)) {
      this.EditingBlocked = turn.AttemptID;
      return;
    }
    this.removeFailure(turn);
  }

  /**
   * Slot-fill templates supplied by consumers via the `mjChatSlot` directive.
   * Looked up by slot name with {@link slotTemplate}.
   */
  @ContentChildren(ChatSlotDirective) private chatSlotChildren!: QueryList<ChatSlotDirective>;

  /**
   * Public helper for the template + consumers — resolve a slot name to the
   * consumer-supplied `TemplateRef`, or `null` if no consumer template was
   * projected for that slot. When `null`, the template should render the
   * slot's default standalone component.
   */
  public SlotTemplate(name: MJChatSlotName): TemplateRef<unknown> | null {
    return this.chatSlotChildren?.find((s) => s.SlotName === name)?.Template ?? null;
  }

  /** @deprecated Use {@link SlotTemplate}. */
  public slotTemplate(name: MJChatSlotName): TemplateRef<unknown> | null {
    return this.SlotTemplate(name);
  }

  public messages: MJConversationDetailEntity[] = [];
  public ShowScrollToBottomIcon = false;

  /** @deprecated Use {@link ShowScrollToBottomIcon}. */
  public get showScrollToBottomIcon() {
    return this.ShowScrollToBottomIcon;
  }
  /** @deprecated Use {@link ShowScrollToBottomIcon}. */
  public set showScrollToBottomIcon(value) {
    this.ShowScrollToBottomIcon = value;
  }
  private scrollToBottom = false;
  private scrollToBottomScheduled = false;
  private scrollToBottomRafHandle: number | null = null;
  private scrollToBottomSettleHandle: ReturnType<typeof setTimeout> | null = null;
  private scrollToBottomRetryHandle: ReturnType<typeof setTimeout> | null = null;
  private scrollToBottomInitialPassDone = false;
  /**
   * Whether the reader was at (within a few px of) the bottom at the last scroll event.
   * An in-place message update only follows the tail for a reader who is already there;
   * one who scrolled up to reread history is left alone, whichever mode is on.
   */
  private readerAtBottom = true;
  /** readReplyFromTop: the reader's message that opened the current turn. */
  private currentTurnStartMessageId: string | null = null;
  /** readReplyFromTop: set when the reply lands, consumed once it has rendered. */
  private pendingTurnStartMessageId: string | null = null;
  /**
   * readReplyFromTop: while a landing is under way, bottom-follow timers already armed by the
   * last progress updates must not fire and drag the reader back down.
   */
  private bottomFollowSuppressedUntil = 0;
  /**
   * ReadReplyFromTop while a reply streams: the scroll position the turn's top was last pinned
   * to, `'declined'` once the reader has moved away (they are then left alone and completion
   * decides as it always has), null before the turn's first delta. Reset where the turn opens.
   */
  private streamAnchor: number | 'declined' | null = null;
  /**
   * The turn's first message as rendered, and the clearance above it, resolved once per turn for
   * the stream pin: both are stable across frames and finding them is a timeline walk plus a
   * computed style, which is not work for a 60fps path. Re-resolved only if the node leaves the DOM.
   */
  private streamPin: { target: HTMLElement; clearance: number } | null = null;
  private readonly ngZone = InjectFrameZone();
  private turnStartRetryHandle: ReturnType<typeof setTimeout> | null = null;
  /** Gap kept between the pane's top edge and the turn's first message. */
  private static readonly TURN_TOP_GAP_PX = 16;
  private lastLoadedConversationId: string | null = null; // Track which conversation's peripheral data was loaded
  /**
   * The conversation whose artifacts are currently held in {@link ArtifactsByDetailId}.
   * Unlike {@link lastLoadedConversationId} (which {@link resetComponentState} zeroes on every
   * message send / agent response to force {@link loadPeripheralData} to re-run), this stays set
   * to the owning conversation until {@link ArtifactsByDetailId} is actually cleared or rebuilt
   * for another conversation.
   */
  private artifactMapConversationId: string | null = null;
  private currentlyLoadingConversationId: string | null = null; // Track which conversation is currently being loaded
  private conversationLoadToken = 0; // Monotonic token to discard stale async conversation loads
  /** The conversation whose load has ended; null while a load runs and before the first one. */
  private readyConversationId: string | null = null;
  /** Emits each time a conversation load ends. */
  private readonly conversationLoadEnded$ = new Subject<void>();
  /** The reconcile passes in progress, shared by every caller that arrives while they run. */
  private reconcileInFlight: Promise<void> | null = null;
  /** Reason for one more reconcile pass, requested while a pass was running. */
  private reconcileRerunReason: string | null = null;
  /**
   * Set when a TRANSPORT reconnect asks for a pass; consumed by the next pass that starts. Held as a
   * flag rather than read off the pass's reason because {@link ReconcileNow} folds requests that
   * arrive mid-pass into one follow-up carrying only the LAST reason — a reconnect followed by a
   * tab-visible would otherwise lose the window refresh the reconnect needs.
   */
  private reconcileWindowRefreshPending = false;
  public IsProcessing: boolean = false;

  /** @deprecated Use {@link IsProcessing}. */
  public get isProcessing(): boolean {
    return this.IsProcessing;
  }
  /** @deprecated Use {@link IsProcessing}. */
  public set isProcessing(value: boolean) {
    this.IsProcessing = value;
  }
  private intentCheckMessage: MJConversationDetailEntity | null = null; // Temporary message shown during intent checking
  public IsLoadingConversation: boolean = false;

  /** @deprecated Use {@link IsLoadingConversation}. */
  public get isLoadingConversation(): boolean {
    // Hosts can provide a populated transcript before startup finishes.
    // Only an uninitialized *empty* view needs the additional loading state.
    return this.IsLoadingConversation || (!!this.ConversationId && !this.isInitialized && !this.messages.length);
  }
  /** @deprecated Use {@link IsLoadingConversation}. */
  public set isLoadingConversation(value: boolean) {
    this.IsLoadingConversation = value;
  } // Set to true only when actively loading conversation data

  // User avatar map derived from engine cache
  public UserAvatarMap: Map<string, {imageUrl: string | null; iconClass: string | null}> = new Map();

  /** @deprecated Use {@link UserAvatarMap}. */
  public get userAvatarMap(): Map<string, {imageUrl: string | null; iconClass: string | null}> {
    return this.UserAvatarMap;
  }
  /** @deprecated Use {@link UserAvatarMap}. */
  public set userAvatarMap(value: Map<string, {imageUrl: string | null; iconClass: string | null}>) {
    this.UserAvatarMap = value;
  }
  public MemberCount: number = 1;

  /** @deprecated Use {@link MemberCount}. */
  public get memberCount(): number {
    return this.MemberCount;
  }
  /** @deprecated Use {@link MemberCount}. */
  public set memberCount(value: number) {
    this.MemberCount = value;
  }
  public ArtifactCount: number = 0;

  /** @deprecated Use {@link ArtifactCount}. */
  public get artifactCount(): number {
    return this.ArtifactCount;
  }
  /** @deprecated Use {@link ArtifactCount}. */
  public set artifactCount(value: number) {
    this.ArtifactCount = value;
  }
  public ArtifactCountDisplay: number = 0;

  /** @deprecated Use {@link ArtifactCountDisplay}. */
  public get artifactCountDisplay(): number {
    return this.ArtifactCountDisplay;
  }
  /** @deprecated Use {@link ArtifactCountDisplay}. */
  public set artifactCountDisplay(value: number) {
    this.ArtifactCountDisplay = value;
  }
  public IsShared: boolean = false;

  /** @deprecated Use {@link IsShared}. */
  public get isShared(): boolean {
    return this.IsShared;
  }
  /** @deprecated Use {@link IsShared}. */
  public set isShared(value: boolean) {
    this.IsShared = value;
  }
  public ShowExportModal: boolean = false;

  /** @deprecated Use {@link ShowExportModal}. */
  public get showExportModal(): boolean {
    return this.ShowExportModal;
  }
  /** @deprecated Use {@link ShowExportModal}. */
  public set showExportModal(value: boolean) {
    this.ShowExportModal = value;
  }
  public ShowShareModal: boolean = false;

  /** @deprecated Use {@link ShowShareModal}. */
  public get showShareModal(): boolean {
    return this.ShowShareModal;
  }
  /** @deprecated Use {@link ShowShareModal}. */
  public set showShareModal(value: boolean) {
    this.ShowShareModal = value;
  }
  public ShareContext: ResourceShareContext | null = null;

  /** @deprecated Use {@link ShareContext}. */
  public get shareContext(): ResourceShareContext | null {
    return this.ShareContext;
  }
  /** @deprecated Use {@link ShareContext}. */
  public set shareContext(value: ResourceShareContext | null) {
    this.ShareContext = value;
  }
  public ShareAdapter = new MJResourcePermissionShareAdapter(CONVERSATIONS_RESOURCE_TYPE_ID);

  /** @deprecated Use {@link ShareAdapter}. */
  public get shareAdapter() {
    return this.ShareAdapter;
  }
  /** @deprecated Use {@link ShareAdapter}. */
  public set shareAdapter(value) {
    this.ShareAdapter = value;
  }
  public ShowAgentPanel: boolean = false;

  /** @deprecated Use {@link ShowAgentPanel}. */
  public get showAgentPanel(): boolean {
    return this.ShowAgentPanel;
  }
  /** @deprecated Use {@link ShowAgentPanel}. */
  public set showAgentPanel(value: boolean) {
    this.ShowAgentPanel = value;
  }
  public ShowMembersModal: boolean = false;

  /** @deprecated Use {@link ShowMembersModal}. */
  public get showMembersModal(): boolean {
    return this.ShowMembersModal;
  }
  /** @deprecated Use {@link ShowMembersModal}. */
  public set showMembersModal(value: boolean) {
    this.ShowMembersModal = value;
  }
  public ShowProjectSelector: boolean = false;
  private projectSelectorReturnFocusEl: HTMLElement | null = null;

  /** @deprecated Use {@link ShowProjectSelector}. */
  public get showProjectSelector(): boolean {
    return this.ShowProjectSelector;
  }
  /** @deprecated Use {@link ShowProjectSelector}. */
  public set showProjectSelector(value: boolean) {
    this.ShowProjectSelector = value;
  }
  public ShowArtifactPanel: boolean = false;
  public SelectedTaskGraphPanel: { parentTaskId: string; workflowTitle: string } | null = null;
  public ShowRemoteBrowserPanel: boolean = false;
  public RemoteBrowserUrlInput: string = '';
  public IsRemoteBrowserNavigating: boolean = false;

  /** Whether this conversation's browser is running, shown or not (the header button stays lit while it is). */
  public get IsRemoteBrowserLive(): boolean {
    return this.remoteBrowser?.ConversationId != null;
  }

  /** The conversation's browser, built on first open so a chat area that never opens one pays nothing. */
  private remoteBrowser: ConversationRemoteBrowserController | null = null;

  private ensureRemoteBrowser(): ConversationRemoteBrowserController {
    if (!this.remoteBrowser) {
      const browser = new ConversationRemoteBrowserController({
        OnAutoOpenSurface: () => this.OpenRemoteBrowserPanel(),
        // Fires on open, close and a real URL change, never per screencast frame.
        OnStateChange: () => {
          this.RemoteBrowserUrlInput = browser.CurrentUrl ?? '';
          this.cdr.detectChanges();
        },
        OnSessionRefused: (message) => {
          this.ShowRemoteBrowserPanel = false;
          MJNotificationService.Instance.CreateSimpleNotification(message, 'error', 6000);
          this.cdr.detectChanges();
        },
      });
      const provider = this.ProviderToUse;
      browser.Initialize(this.agentClientService, provider instanceof GraphQLDataProvider ? provider : null);
      this.remoteBrowser = browser;
    }
    return this.remoteBrowser;
  }

  @ViewChild('conversationRemoteBrowserSurface')
  set ConversationRemoteBrowserSurface(surface: RemoteBrowserSurfaceComponent | undefined) {
    if (surface) {
      this.remoteBrowser?.BindSurface(surface);
    } else {
      this.remoteBrowser?.UnbindSurface();
    }
  }

  /** @deprecated Use {@link ShowArtifactPanel}. */
  public get showArtifactPanel(): boolean {
    return this.ShowArtifactPanel;
  }
  /** @deprecated Use {@link ShowArtifactPanel}. */
  public set showArtifactPanel(value: boolean) {
    this.ShowArtifactPanel = value;
  }
  public ShowArtifactsModal: boolean = false;

  /** @deprecated Use {@link ShowArtifactsModal}. */
  public get showArtifactsModal(): boolean {
    return this.ShowArtifactsModal;
  }
  /** @deprecated Use {@link ShowArtifactsModal}. */
  public set showArtifactsModal(value: boolean) {
    this.ShowArtifactsModal = value;
  }
  public ShowSystemArtifacts: boolean = false;

  /** @deprecated Use {@link ShowSystemArtifacts}. */
  public get showSystemArtifacts(): boolean {
    return this.ShowSystemArtifacts;
  }
  /** @deprecated Use {@link ShowSystemArtifacts}. */
  public set showSystemArtifacts(value: boolean) {
    this.ShowSystemArtifacts = value;
  } // Toggle for showing system-only artifacts
  public SelectedArtifactId: string | null = null;

  /** @deprecated Use {@link SelectedArtifactId}. */
  public get selectedArtifactId(): string | null {
    return this.SelectedArtifactId;
  }
  /** @deprecated Use {@link SelectedArtifactId}. */
  public set selectedArtifactId(value: string | null) {
    this.SelectedArtifactId = value;
  }
  public SelectedVersionNumber: number | undefined = undefined;

  /** @deprecated Use {@link SelectedVersionNumber}. */
  public get selectedVersionNumber(): number | undefined {
    return this.SelectedVersionNumber;
  }
  /** @deprecated Use {@link SelectedVersionNumber}. */
  public set selectedVersionNumber(value: number | undefined) {
    this.SelectedVersionNumber = value;
  } // Version to show in artifact viewer

  /**
   * Bumped whenever artifacts are MERGED into `artifactsByDetailId` by something other than the
   * turn in flight — today only the scroll-up paging path. A before/after diff spanning such a
   * merge cannot tell an artifact that arrived from an older page from one a run just created, so
   * the baseline records this counter and the decision refuses to infer creations when it moved.
   */
  private artifactMapGeneration = 0;

  /**
   * Bumped whenever the USER changes what the artifact panel is showing (clicks a card, opens one
   * from the modal or a deep link, closes the panel). An agent turn can finish while such a click
   * is in flight — two completion handlers run per turn, each holding its own pre-turn snapshot —
   * and without this the slower one would pull the panel back onto the run's artifact and discard
   * the selection the user just made.
   */
  private artifactSelectionEpoch = 0;
  public ArtifactPaneWidth: number = DEFAULT_ARTIFACT_PANE_WIDTH;

  /** @deprecated Use {@link ArtifactPaneWidth}. */
  public get artifactPaneWidth(): number {
    return this.ArtifactPaneWidth;
  }
  /** @deprecated Use {@link ArtifactPaneWidth}. */
  public set artifactPaneWidth(value: number) {
    this.ArtifactPaneWidth = value;
  }
  public IsArtifactPaneMaximized: boolean = false;

  /** @deprecated Use {@link IsArtifactPaneMaximized}. */
  public get isArtifactPaneMaximized(): boolean {
    return this.IsArtifactPaneMaximized;
  }
  /** @deprecated Use {@link IsArtifactPaneMaximized}. */
  public set isArtifactPaneMaximized(value: boolean) {
    this.IsArtifactPaneMaximized = value;
  } // Track maximize state
  private artifactPaneWidthBeforeMaximize: number = DEFAULT_ARTIFACT_PANE_WIDTH;
  public ExpandedArtifactId: string | null = null;

  /** @deprecated Use {@link ExpandedArtifactId}. */
  public get expandedArtifactId(): string | null {
    return this.ExpandedArtifactId;
  }
  /** @deprecated Use {@link ExpandedArtifactId}. */
  public set expandedArtifactId(value: string | null) {
    this.ExpandedArtifactId = value;
  } // Track which artifact card is expanded in modal
  public ShowCollectionPicker: boolean = false;

  /** @deprecated Use {@link ShowCollectionPicker}. */
  public get showCollectionPicker(): boolean {
    return this.ShowCollectionPicker;
  }
  /** @deprecated Use {@link ShowCollectionPicker}. */
  public set showCollectionPicker(value: boolean) {
    this.ShowCollectionPicker = value;
  }
  public CollectionPickerArtifactId: string | null = null;

  /** @deprecated Use {@link CollectionPickerArtifactId}. */
  public get collectionPickerArtifactId(): string | null {
    return this.CollectionPickerArtifactId;
  }
  /** @deprecated Use {@link CollectionPickerArtifactId}. */
  public set collectionPickerArtifactId(value: string | null) {
    this.CollectionPickerArtifactId = value;
  }
  public CollectionPickerExcludedIds: string[] = [];

  /** @deprecated Use {@link CollectionPickerExcludedIds}. */
  public get collectionPickerExcludedIds(): string[] {
    return this.CollectionPickerExcludedIds;
  }
  /** @deprecated Use {@link CollectionPickerExcludedIds}. */
  public set collectionPickerExcludedIds(value: string[]) {
    this.CollectionPickerExcludedIds = value;
  }
  public CollectionPickerVersionId: string | null = null;

  /** @deprecated Use {@link CollectionPickerVersionId}. */
  public get collectionPickerVersionId(): string | null {
    return this.CollectionPickerVersionId;
  }
  /** @deprecated Use {@link CollectionPickerVersionId}. */
  public set collectionPickerVersionId(value: string | null) {
    this.CollectionPickerVersionId = value;
  }
  public CollectionPickerArtifactName: string = '';

  /** @deprecated Use {@link CollectionPickerArtifactName}. */
  public get collectionPickerArtifactName(): string {
    return this.CollectionPickerArtifactName;
  }
  /** @deprecated Use {@link CollectionPickerArtifactName}. */
  public set collectionPickerArtifactName(value: string) {
    this.CollectionPickerArtifactName = value;
  }
  public CollectionPickerVersionNumber: number | null = null;

  /** @deprecated Use {@link CollectionPickerVersionNumber}. */
  public get collectionPickerVersionNumber(): number | null {
    return this.CollectionPickerVersionNumber;
  }
  /** @deprecated Use {@link CollectionPickerVersionNumber}. */
  public set collectionPickerVersionNumber(value: number | null) {
    this.CollectionPickerVersionNumber = value;
  }

  // Artifact permissions
  public CanShareSelectedArtifact: boolean = false;

  /** @deprecated Use {@link CanShareSelectedArtifact}. */
  public get canShareSelectedArtifact(): boolean {
    return this.CanShareSelectedArtifact;
  }
  /** @deprecated Use {@link CanShareSelectedArtifact}. */
  public set canShareSelectedArtifact(value: boolean) {
    this.CanShareSelectedArtifact = value;
  }
  public CanEditSelectedArtifact: boolean = false;

  /** @deprecated Use {@link CanEditSelectedArtifact}. */
  public get canEditSelectedArtifact(): boolean {
    return this.CanEditSelectedArtifact;
  }
  /** @deprecated Use {@link CanEditSelectedArtifact}. */
  public set canEditSelectedArtifact(value: boolean) {
    this.CanEditSelectedArtifact = value;
  }

  // Share modal state
  public IsArtifactShareModalOpen: boolean = false;

  /** @deprecated Use {@link IsArtifactShareModalOpen}. */
  public get isArtifactShareModalOpen(): boolean {
    return this.IsArtifactShareModalOpen;
  }
  /** @deprecated Use {@link IsArtifactShareModalOpen}. */
  public set isArtifactShareModalOpen(value: boolean) {
    this.IsArtifactShareModalOpen = value;
  }
  public ArtifactToShare: MJArtifactEntity | null = null;

  /** @deprecated Use {@link ArtifactToShare}. */
  public get artifactToShare(): MJArtifactEntity | null {
    return this.ArtifactToShare;
  }
  /** @deprecated Use {@link ArtifactToShare}. */
  public set artifactToShare(value: MJArtifactEntity | null) {
    this.ArtifactToShare = value;
  }


  // Artifact mapping: ConversationDetailID -> Array of LazyArtifactInfo
  // Uses lazy-loading pattern: display data loaded immediately, full entities on-demand
  // Supports multiple artifacts per conversation detail (0-N relationship)
  public ArtifactsByDetailId = new Map<string, LazyArtifactInfo[]>();

  /** @deprecated Use {@link ArtifactsByDetailId}. */
  public get artifactsByDetailId() {
    return this.ArtifactsByDetailId;
  }
  /** @deprecated Use {@link ArtifactsByDetailId}. */
  public set artifactsByDetailId(value) {
    this.ArtifactsByDetailId = value;
  }

  // System artifacts mapping: ConversationDetailID -> Array of LazyArtifactInfo (Visibility='System Only')
  // Kept separate so we can toggle their display without reloading
  // Made public so it can be passed to MessageInputComponent for payload loading
  public SystemArtifactsByDetailId = new Map<string, LazyArtifactInfo[]>();

  /** @deprecated Use {@link SystemArtifactsByDetailId}. */
  public get systemArtifactsByDetailId() {
    return this.SystemArtifactsByDetailId;
  }
  /** @deprecated Use {@link SystemArtifactsByDetailId}. */
  public set systemArtifactsByDetailId(value) {
    this.SystemArtifactsByDetailId = value;
  }

  // Cached combined artifacts map - updated when toggle changes
  private _combinedArtifactsMap: Map<string, LazyArtifactInfo[]> | null = null;

  // Agent run mapping: ConversationDetailID -> MJAIAgentRunEntityExtended
  // Loaded once per conversation and kept in sync as new runs are created
  public AgentRunsByDetailId = new Map<string, MJAIAgentRunEntityExtended>();

  /** @deprecated Use {@link AgentRunsByDetailId}. */
  public get agentRunsByDetailId() {
    return this.AgentRunsByDetailId;
  }
  /** @deprecated Use {@link AgentRunsByDetailId}. */
  public set agentRunsByDetailId(value) {
    this.AgentRunsByDetailId = value;
  }

  /**
   * Handoff metadata by source conversation detail ID, built from the source
   * run's `Handoff` step (`MJ: AI Agent Run Steps`) and subsequent target reply.
   */
  public HandoffsByDetailId = new Map<string, MessageHandoffInfo>();

  private handoffStepsByRunId = new Map<string, HandoffRunStepRow>();

  /**
   * Ratings by conversation detail ID (parsed from RatingsJSON)
   */
  public RatingsByDetailId = new Map<string, RatingJSON[]>();

  /** @deprecated Use {@link RatingsByDetailId}. */
  public get ratingsByDetailId() {
    return this.RatingsByDetailId;
  }
  /** @deprecated Use {@link RatingsByDetailId}. */
  public set ratingsByDetailId(value) {
    this.RatingsByDetailId = value;
  }

  /**
   * Attachments by conversation detail ID (loaded from ConversationDetailAttachments)
   */
  public AttachmentsByDetailId = new Map<string, MessageAttachment[]>();

  /** @deprecated Use {@link AttachmentsByDetailId}. */
  public get attachmentsByDetailId() {
    return this.AttachmentsByDetailId;
  }
  /** @deprecated Use {@link AttachmentsByDetailId}. */
  public set attachmentsByDetailId(value) {
    this.AttachmentsByDetailId = value;
  }

  /**
   * In-progress message IDs for streaming reconnection
   * Passed to message-input component to reconnect PubSub updates
   */
  public get InProgressMessageIds(): string[] {
    return this._inProgressMessageIds ?? [];
  }
  public set InProgressMessageIds(value: string[]) {
    this._inProgressMessageIds = value;
    this.syncSendSlot();
  }
  private _inProgressMessageIds: string[] = [];
  /** Tracks the ID each in-progress reply entity was last registered under so adopting the server's row ID drops the local placeholder UUID. */
  private inProgressIdByEntity?: WeakMap<MJConversationDetailEntity, string>;

  // ── The composer's send slot as the stop control ──────────────────────────────────────
  // While replies are in flight the composer's send slot is the stop control (one run: "Stop
  // {agent}"; several: "Stop all N", and each reply shows its own pill as well). The slot's mode,
  // label and status line are derived here from the in-flight replies; the generic composer box
  // knows nothing about runs. A stop goes through the same cancelable path as the per-reply pill.

  /** Replies the person asked to stop that have not left In-Progress yet. */
  public StoppingDetailIds = new Set<string>();
  private _stopFallbackTimers = new Map<string, ReturnType<typeof setTimeout>>();
  private _sendSlotTicker: ReturnType<typeof setInterval> | null = null;
  /** The elapsed time of the in-flight reply, ticked once a second while one is in flight. */
  public SendSlotElapsed: string | null = null;

  /** How many agent replies are in flight in the open view. */
  public get InFlightCount(): number {
    return this.InProgressMessageIds.length;
  }

  /**
   * Whether the viewer may stop every run in this conversation: they own it, or hold an
   * Owner-level grant on it. The same rule as the Share action. Everyone else stops only the
   * runs they started (see {@link CanStopDetail}).
   */
  public get CanStopAnyRun(): boolean {
    if (!this.Conversation || !this.CurrentUser) {
      return false;
    }
    return this.engine?.CanShareConversation?.(this.Conversation, this.CurrentUser.ID) ?? false;
  }

  /**
   * Whether the viewer may stop this in-flight reply. Read-only views and hosts that turned
   * stopping off stop nothing; the conversation's owner stops anything; anyone else stops only
   * a run they started. A run whose starter cannot be told (no run row yet, no user on the
   * reply or its request) is treated as the viewer's own, so a reply the viewer just sent is
   * stoppable before its run is known. The run entity enforces the same rule on the server when
   * the stop is saved (`MJAIAgentRunEntityExtended.StopPermitted`); this decides what the controls offer.
   */
  public CanStopDetail(detailId: string): boolean {
    return this.StoppableDetailIds.some((id) => UUIDsEqual(id, detailId));
  }

  /**
   * The in-flight replies the viewer may stop, in flight order. Computed once per change of
   * what it depends on (the in-flight set, the run rows, the messages, the viewer, the
   * conversation and the read-only and allow gates) and otherwise the same array, so the
   * template binding that hands it to the message list is stable between passes.
   */
  public get StoppableDetailIds(): string[] {
    const key: StoppableDetailIdsKey = {
      inFlight: this.InProgressMessageIds,
      runs: this.AgentRunsByDetailId,
      messages: this.messages,
      messageCount: this.messages?.length ?? 0,
      userId: this.CurrentUser?.ID ?? null,
      ownerId: this.Conversation?.UserID ?? null,
      conversationId: this.Conversation?.ID ?? null,
      canStopAnyRun: this.CanStopAnyRun,
      gated: this.EffectiveReadOnly || !this.AllowStopRun,
    };
    const memo = this._stoppableDetailIdsMemo;
    if (memo && (Object.keys(key) as Array<keyof StoppableDetailIdsKey>).every((k) => memo.key[k] === key[k])) {
      return memo.ids;
    }
    const ids = this.computeStoppableDetailIds(key);
    this._stoppableDetailIdsMemo = { key, ids };
    return ids;
  }
  private _stoppableDetailIdsMemo: { key: StoppableDetailIdsKey; ids: string[] } | null = null;

  /** The rule behind {@link CanStopDetail}, over the whole in-flight set with one message index. */
  private computeStoppableDetailIds(key: StoppableDetailIdsKey): string[] {
    if (key.gated) {
      return [];
    }
    if (!this.CurrentUser || key.canStopAnyRun) {
      return [...key.inFlight];
    }
    const byId = IndexByUUID(key.messages ?? []);
    const viewerId = this.CurrentUser.ID;
    // The same rule the run entity enforces on the server when the stop is saved.
    return key.inFlight.filter((id) => MJAIAgentRunEntityExtended.StopPermitted(viewerId, this.runStarterIdFor(id, byId), false));
  }

  /** How many in-flight replies the viewer may stop. */
  public get StoppableCount(): number {
    return this.StoppableDetailIds.length;
  }

  /** How many in-flight replies belong to other users, which the viewer may not stop. */
  public get OthersInFlightCount(): number {
    return this.InFlightCount - this.StoppableCount;
  }

  /** What the composer's send slot is: Stop while there are in-flight replies the viewer may stop. */
  public get SendSlotMode(): SendSlotMode {
    if (this.InFlightCount === 0 || this.StoppableCount === 0) {
      return 'send';
    }
    return this.isAnyStopping() ? 'stopping' : 'stop';
  }

  /** The count the slot shows: the in-flight replies the viewer may stop, or none when the slot is Send. */
  public get StopCount(): number {
    return this.SendSlotMode === 'send' ? 0 : this.StoppableCount;
  }

  /** The slot's tooltip and accessible name: "Stop {agent}", or "Stop all N runs". */
  public get StopLabel(): string {
    const count = this.StoppableCount;
    if (count > 1) {
      return `Stop all ${count} runs`;
    }
    const agent = this.inFlightAgentName(this.StoppableDetailIds);
    return agent ? `Stop ${agent}` : 'Stop';
  }

  /**
   * The composer's status line: who is working, or what is being stopped. Null with nothing in
   * flight. It is information, not a control, so when the host gates stopping (a read-only viewer
   * or a host with {@link AllowStopRun} off) it still shows the in-flight runs and stopping state.
   * When stopping is enabled and only other users' runs are in flight, the slot stays Send and the
   * line says whose work it is, so the viewer knows why there is nothing to stop.
   */
  public get StatusText(): string | null {
    if (this.InFlightCount === 0) {
      return null;
    }
    if (this.EffectiveReadOnly || !this.AllowStopRun) {
      const count = this.InFlightCount;
      const agent = this.inFlightAgentName(this.InProgressMessageIds);
      if (this.isAnyStopping(this.InProgressMessageIds)) {
        return count > 1 ? `Stopping ${count} runs…` : `Stopping ${agent ?? 'the run'}…`;
      }
      return count > 1 ? `${count} agents working` : `${agent ?? 'The agent'} is working`;
    }
    const mode = this.SendSlotMode;
    if (mode === 'send') {
      return this.othersWorkingText();
    }
    const count = this.StoppableCount;
    const agent = this.inFlightAgentName(this.StoppableDetailIds);
    if (mode === 'stopping') {
      return count > 1 ? `Stopping ${count} runs…` : `Stopping ${agent ?? 'the run'}…`;
    }
    return count > 1 ? `${count} agents working` : `${agent ?? 'The agent'} is working`;
  }

  /** The status line while only other users' runs are in flight, else null. */
  private othersWorkingText(): string | null {
    const others = this.OthersInFlightCount;
    if (others <= 0) {
      return null;
    }
    if (others > 1) {
      return `${others} agents working for other users`;
    }
    const agent = this.inFlightAgentName(this.InProgressMessageIds);
    return `${agent ?? 'An agent'} is working for another user`;
  }

  /** The elapsed time after the status line, for a single run that is working (not one being stopped). */
  public get StatusElapsed(): string | null {
    if (this.EffectiveReadOnly || !this.AllowStopRun) {
      return this.InFlightCount === 1 && !this.isAnyStopping(this.InProgressMessageIds) ? this.SendSlotElapsed : null;
    }
    return this.SendSlotMode === 'stop' && this.StoppableCount === 1 ? this.SendSlotElapsed : null;
  }

  /**
   * The composer's stop control. Every in-flight reply the viewer may stop (see
   * {@link CanStopDetail}) is stopped through the same path as the per-reply pill: `BeforeStopClicked` first (a listener that cancels keeps that run going),
   * then {@link OnStopMessage}, which fires `AfterStopClicked` with the outcome. Each reply asked
   * to stop reads as stopping until it leaves In-Progress, or until the retry window passes,
   * when the slot offers Stop again and a toast says the stop did not take.
   */
  public async OnComposerStopClicked(): Promise<void> {
    if (this.SendSlotMode !== 'stop') {
      return;
    }
    const byId = IndexByUUID(this.messages);
    for (const id of this.StoppableDetailIds) {
      const detail = byId.Get(id);
      if (!detail) {
        continue;
      }
      const before = new BeforeStopClickedEventArgs(detail.ID, this.AgentRunsByDetailId.get(detail.ID)?.ID ?? null);
      this.BeforeStopClicked.emit(before);
      if (before.Cancel) {
        continue;
      }
      this.markStopping(detail.ID);
      await this.OnStopMessage(detail);
    }
    this.cdr?.markForCheck?.();
  }

  /** The agent name of an in-flight reply: its run's agent, else the reply's, else the assistant name. */
  private agentNameFor(detailId: string): string | null {
    const run = this.AgentRunsByDetailId?.get(detailId);
    const detail = this.messages?.find((m) => UUIDsEqual(m.ID, detailId));
    return run?.Agent ?? detail?.Agent ?? this.assistantDisplayName ?? null;
  }

  /** The agent name of the first of `ids`, or null when there is none. */
  private inFlightAgentName(ids: string[]): string | null {
    const id = ids[0];
    return id ? this.agentNameFor(id) : null;
  }

  /**
   * The user who started an in-flight reply's run: the run's user, else the user on the reply,
   * else the user on the request the reply answers. Null when none of those is known.
   */
  private runStarterIdFor(detailId: string, byId: ReturnType<typeof IndexByUUID<MJConversationDetailEntity>>): string | null {
    const run = this.AgentRunsByDetailId?.get(detailId);
    if (run?.UserID) {
      return run.UserID;
    }
    const detail = byId.Get(detailId);
    if (detail?.UserID) {
      return detail.UserID;
    }
    const request = detail?.ParentID ? byId.Get(detail.ParentID) : undefined;
    return request?.UserID ?? null;
  }

  private isAnyStopping(ids: string[] = this.StoppableDetailIds): boolean {
    const inFlight = new UUIDSet(ids);
    for (const id of this.StoppingDetailIds ?? []) {
      if (inFlight.Has(id)) {
        return true;
      }
    }
    return false;
  }

  private markStopping(detailId: string): void {
    this.StoppingDetailIds ??= new Set<string>();
    this._stopFallbackTimers ??= new Map();
    this.StoppingDetailIds.add(detailId);
    this.clearStopFallbackTimer(detailId);
    this._stopFallbackTimers.set(detailId, setTimeout(() => {
      this._stopFallbackTimers.delete(detailId);
      if (!this.StoppingDetailIds.delete(detailId)) {
        return;
      }
      if (this.InProgressMessageIds.some((x) => UUIDsEqual(x, detailId))) {
        MJNotificationService.Instance.CreateSimpleNotification(`${this.agentNameFor(detailId) ?? 'The run'} did not stop. Try again.`, 'warning', 4000);
      }
      this.cdr?.markForCheck?.();
    }, STOP_RETRY_AFTER_MS));
  }

  private clearStopFallbackTimer(detailId: string): void {
    const timer = this._stopFallbackTimers?.get(detailId);
    if (timer) {
      clearTimeout(timer);
      this._stopFallbackTimers.delete(detailId);
    }
  }

  /**
   * Follows a change in the in-flight replies: a reply that left In-Progress is no longer
   * stopping, and the one-second elapsed ticker runs only while something is in flight.
   */
  private syncSendSlot(): void {
    // Specs build this component off its prototype, where field initializers never ran.
    this.StoppingDetailIds ??= new Set<string>();
    this._stopFallbackTimers ??= new Map();
    const inFlightIds = new UUIDSet(this.InProgressMessageIds);
    for (const id of [...this.StoppingDetailIds]) {
      if (!inFlightIds.Has(id)) {
        this.StoppingDetailIds.delete(id);
        this.clearStopFallbackTimer(id);
      }
    }
    const inFlight = this.InProgressMessageIds.length > 0;
    if (inFlight && !this._sendSlotTicker) {
      this.updateSendSlotElapsed();
      this._sendSlotTicker = setInterval(() => {
        this.updateSendSlotElapsed();
        this.cdr?.markForCheck?.();
      }, 1000);
    } else if (!inFlight && this._sendSlotTicker) {
      this.stopSendSlotTicker();
    }
  }

  private updateSendSlotElapsed(): void {
    const id = (this.EffectiveReadOnly || !this.AllowStopRun)
      ? this.InProgressMessageIds[0]
      : this.StoppableDetailIds[0];
    const detail = id ? this.messages.find((m) => UUIDsEqual(m.ID, id)) : undefined;
    const started = detail?.__mj_CreatedAt ? new Date(detail.__mj_CreatedAt).getTime() : NaN;
    this.SendSlotElapsed = Number.isFinite(started) ? ConversationChatAreaComponent.FormatElapsed(Date.now() - started) : null;
  }

  private stopSendSlotTicker(): void {
    if (this._sendSlotTicker) {
      clearInterval(this._sendSlotTicker);
      this._sendSlotTicker = null;
    }
    this.SendSlotElapsed = null;
  }

  /** `m:ss` (or `h:mm:ss`), the same shape as the reply's time pill. */
  public static FormatElapsed(ms: number): string {
    let seconds = Math.floor(Math.max(0, ms) / 1000);
    let minutes = Math.floor(seconds / 60);
    seconds = seconds % 60;
    const hours = Math.floor(minutes / 60);
    minutes = minutes % 60;
    return (hours > 0 ? `${hours}:` : '') + (hours > 0 && minutes < 10 ? '0' : '') + `${minutes}:` + (seconds < 10 ? '0' : '') + `${seconds}`;
  }

  /** @deprecated Use {@link InProgressMessageIds}. */
  public get inProgressMessageIds(): string[] {
    return this.InProgressMessageIds;
  }
  /** @deprecated Use {@link InProgressMessageIds}. */
  public set inProgressMessageIds(value: string[]) {
    this.InProgressMessageIds = value;
  }

  // Subject for cleanup on destroy
  private destroy$ = new Subject<void>();

  // Cache of message-input metadata for rendering multiple instances
  // Prevents destruction/recreation when switching conversations for performance
  private messageInputMetadataCache = new Map<string, {conversationId: string; conversationName: string | null}>();

  // Empty collections for hidden message-input components
  public readonly EmptyArtifactsMap = new Map<string, LazyArtifactInfo[]>();

  /** @deprecated Use {@link EmptyArtifactsMap}. */
  public get emptyArtifactsMap() {
    return this.EmptyArtifactsMap;
  }
  public readonly EmptyAgentRunsMap = new Map<string, MJAIAgentRunEntityExtended>();

  /** @deprecated Use {@link EmptyAgentRunsMap}. */
  public get emptyAgentRunsMap() {
    return this.EmptyAgentRunsMap;
  }
  public readonly EmptyInProgressIds: string[] = [];

  /** @deprecated Use {@link EmptyInProgressIds}. */
  public get emptyInProgressIds(): string[] {
    return this.EmptyInProgressIds;
  }

  // Loading state for peripheral data
  public IsLoadingPeripheralData: boolean = false;

  /** @deprecated Use {@link IsLoadingPeripheralData}. */
  public get isLoadingPeripheralData(): boolean {
    return this.IsLoadingPeripheralData;
  }
  /** @deprecated Use {@link IsLoadingPeripheralData}. */
  public set isLoadingPeripheralData(value: boolean) {
    this.IsLoadingPeripheralData = value;
  }

  // Subject to trigger artifact viewer refresh when new version is created
  public ArtifactViewerRefresh$ = new Subject<{artifactId: string; versionNumber: number}>();

  /** @deprecated Use {@link ArtifactViewerRefresh$}. */
  public get artifactViewerRefresh$() {
    return this.ArtifactViewerRefresh$;
  }
  /** @deprecated Use {@link ArtifactViewerRefresh$}. */
  public set artifactViewerRefresh$(value) {
    this.ArtifactViewerRefresh$ = value;
  }

  // Track initialization state to prevent loading messages before agents are ready
  private isInitialized: boolean = false;

  // Track whether we had active agents on the current conversation's last poll cycle.
  // Used to detect when polling transitions from active → no active agents (completion via poll).
  private hadActiveAgents: boolean = false;

  // Resize state
  private isResizing: boolean = false;
  private startX: number = 0;
  private startWidth: number = 0;

  // Stored bound references so addEventListener and removeEventListener get the same function object.
  private readonly boundOnResizeMove = this.onResizeMove.bind(this);
  private readonly boundOnResizeEnd = this.onResizeEnd.bind(this);
  private readonly boundOnResizeTouchMove = this.onResizeTouchMove.bind(this);
  private readonly boundOnResizeTouchEnd = this.onResizeTouchEnd.bind(this);

  // UserInfoEngine setting key for artifact pane width
  private readonly ARTIFACT_PANE_WIDTH_KEY = 'mj.conversations.artifactPaneWidth';

  // Pinned messages panel state
  public ShowPinsPanel: boolean = false;

  /** @deprecated Use {@link ShowPinsPanel}. */
  public get showPinsPanel(): boolean {
    return this.ShowPinsPanel;
  }
  /** @deprecated Use {@link ShowPinsPanel}. */
  public set showPinsPanel(value: boolean) {
    this.ShowPinsPanel = value;
  }

  /** True once the pin ENTITIES are loaded. The COUNT is known from conversation open. */
  private pinsHydrated = false;

  /** Spinner state for the panel's first open — the rows now arrive after the panel does. */
  public IsLoadingPins = false;

  /** @deprecated Use {@link IsLoadingPins}. */
  public get isLoadingPins() {
    return this.IsLoadingPins;
  }
  /** @deprecated Use {@link IsLoadingPins}. */
  public set isLoadingPins(value) {
    this.IsLoadingPins = value;
  }

  /**
   * TRUE pin count for the chip. Deliberately NOT `pinnedMessages.length`, which is 0 until
   * the panel has been opened and would hide the chip on a conversation full of pins.
   */
  get PinnedMessageCount(): number {
    return this.windowStore.PinnedTotalCount;
  }

  /** @deprecated Use {@link PinnedMessageCount}. */
  get pinnedMessageCount(): number {
    return this.PinnedMessageCount;
  }

  /**
   * Opens/closes the pins panel, hydrating its rows on first open. Opening it closes the forks list.
   *
   * Lazy on purpose: the panel is closed by default, so loading pin entities during
   * conversation open costs every user for a panel most never open.
   */
  public async TogglePinsPanel(): Promise<void> {
    this.ShowPinsPanel = !this.ShowPinsPanel;
    if (this.ShowPinsPanel) {
      this.ShowForksPopover = false;
    }
    if (this.ShowPinsPanel && !this.pinsHydrated && this.ConversationId) {
      this.IsLoadingPins = true;
      this.cdr.detectChanges();
      try {
        await this.hydratePinnedMessages(this.ConversationId);
      } finally {
        this.IsLoadingPins = false;
      }
    }
    this.cdr.detectChanges();
  }

  /**
   * The pinned messages on the open view's path, newest pin first.
   *
   * Read from the window store's separate pin set, NOT filtered out of `messages` — a pin
   * older than the loaded window would otherwise vanish from the panel. Loaded by
   * {@link hydratePinnedMessages} when the pins panel first opens, already ordered `Sequence DESC`.
   *
   * This and the three getters around it are TEMPLATE-BOUND, so they run on every change
   * detection cycle. They read the store's cheap single-value accessors rather than
   * `GetSnapshot()`, which copies the whole loaded window on every call — four of those per
   * cycle, during streaming per token, is exactly the length-proportional work this feature
   * exists to remove.
   */
  get PinnedMessages(): readonly MJConversationDetailEntity[] {
    return this.windowStore.PinnedDetails;
  }

  /** @deprecated Use {@link PinnedMessages}. */
  get pinnedMessages(): readonly MJConversationDetailEntity[] {
    return this.PinnedMessages;
  }

  /** True when older transcript pages remain above the loaded window (drives the sentinel). */
  get HasMoreMessagesAbove(): boolean {
    return this.windowStore.HasMoreAbove;
  }

  /** @deprecated Use {@link HasMoreMessagesAbove}. */
  get hasMoreMessagesAbove(): boolean {
    return this.HasMoreMessagesAbove;
  }

  /** True while an older transcript page is being fetched. */
  get IsLoadingOlderMessages(): boolean {
    return this.windowStore.IsLoadingOlder;
  }

  /** @deprecated Use {@link IsLoadingOlderMessages}. */
  get isLoadingOlderMessages(): boolean {
    return this.IsLoadingOlderMessages;
  }

  /**
   * The transcript list — needed so a date jump can scroll AFTER this component has finished
   * paging older history. The list owns the scroll; this component owns the window.
   */
  @ViewChild(MessageListComponent) private messageListComponent?: MessageListComponent;

  /**
   * The element that actually scrolls the transcript, handed to the message list so its
   * "earlier messages" observer has a correct root.
   *
   * The list's own container does not scroll — this one carries the `overflow-y: auto` and
   * `min-height: 0` that make it a real scroller. Passing it down beats having the list
   * discover it, which depends on layout having settled.
   */
  public get MessageScrollRoot(): HTMLElement | null {
    return this.messageScrollRootEl;
  }

  /** @deprecated Use {@link MessageScrollRoot}. */
  public get messageScrollRoot(): HTMLElement | null {
    return this.MessageScrollRoot;
  }

  /**
   * Loads the next older page — fired by the message list's "earlier messages" sentinel.
   *
   * `LoadOlder` already no-ops when nothing is above or a load is in flight, so repeated
   * observer fires during a fast scroll are harmless. `messages` is reassigned to a NEW
   * array so the list's ngOnChanges runs; the list then detects the prepend and holds the
   * user's scroll position rather than jumping.
   */
  public async OnOlderMessagesRequested(): Promise<void> {
    const conversationId = this.ConversationId;
    const loadToken = this.conversationLoadToken;
    const viewToken = this.viewReloadToken;
    await this.windowStore.LoadOlder(this.CurrentUser);
    if (!this.isCurrentViewContext(conversationId, viewToken, loadToken)) {
      return;
    }
    await this.refreshAfterPaging(conversationId!, loadToken, viewToken);
  }

  /** @deprecated Use {@link OnOlderMessagesRequested}. */
  public async onOlderMessagesRequested(): Promise<void> {
    return this.OnOlderMessagesRequested();
  }

  /**
   * Re-renders the transcript after one or more older pages have been merged.
   *
   * Costs proportional to what was ADDED, not to the whole window. It diffs the snapshot
   * against the rows currently rendered and hands only the difference to
   * {@link mergePeripheralsForNewRows} — so ordinary sentinel paging and a 50-page date jump
   * both pay per new row exactly once, and neither re-queries attachments for rows that are
   * already on screen.
   *
   * `this.messages` is assigned ONCE, after the peripherals land. Assigning it before the
   * await would show the rows a beat sooner, but the second assignment then changes bubble
   * heights (artifacts and attachments render) AFTER the list has already restored the
   * scroll position for the prepend — which is a visible jump. One render keeps the
   * measurement the list scrolls to and the content it finally paints in agreement.
   */
  private async refreshAfterPaging(
    conversationId: string,
    loadToken = this.conversationLoadToken,
    viewToken = this.viewReloadToken
  ): Promise<void> {
    if (!this.isCurrentViewContext(conversationId, viewToken, loadToken)) {
      return;
    }
    const snapshot = this.windowStore.GetSnapshot();
    const renderedIds = new Set(this.messages.map(m => NormalizeUUID(m.ID)));
    const newDetails = snapshot.Details.filter(d => !renderedIds.has(NormalizeUUID(d.ID)));

    if (newDetails.length > 0) {
      await this.mergePeripheralsForNewRows(conversationId, snapshot, newDetails, loadToken, viewToken);
      if (!this.isCurrentViewContext(conversationId, viewToken, loadToken)) {
        return;
      }
    }

    this.messages = [...snapshot.Details];
    this.cdr.detectChanges();
  }

  /**
   * Pages older history until a date jump can be satisfied, then scrolls to it.
   *
   * Windowing is exactly what broke the old implementation: the transcript no longer holds
   * every day, so "jump to last month" targets messages that are simply not loaded. This
   * pages until the target is in the loaded set, history runs out, or the page cap is hit —
   * and always reports the outcome, because the plan forbids a silent no-op here.
   */
  public async OnDateJumpRequested(period: DateJumpPeriod): Promise<void> {
    const conversationId = this.ConversationId;
    const loadToken = this.conversationLoadToken;
    const viewToken = this.viewReloadToken;
    let pagesLoaded = 0;

    // The loop's ONLY job is to load enough history for the jump to be answerable. It does
    // not decide whether the jump succeeded — see CombineDateJumpOutcome.
    while (pagesLoaded < DATE_JUMP_MAX_PAGES) {
      const snapshot = this.windowStore.GetSnapshot();
      const { NeedsOlder } = ResolveDateJumpTarget(snapshot.Details, period, new Date());
      if (!NeedsOlder || !snapshot.Cursor.HasMoreAbove) {
        break;                              // answerable, or no more history to load
      }

      // Store-level paging: the per-page peripheral rebuild is deferred to a single
      // refresh below, so a deep jump costs one rebuild instead of one per page.
      await this.windowStore.LoadOlder(this.CurrentUser);
      if (!this.isCurrentViewContext(conversationId, viewToken, loadToken)) {
        return;                             // user switched away mid-jump
      }
      pagesLoaded++;
    }

    // One rebuild for however many pages arrived, then let it render before measuring.
    if (pagesLoaded > 0) {
      await this.refreshAfterPaging(conversationId!, loadToken, viewToken);
      if (!this.isCurrentViewContext(conversationId, viewToken, loadToken)) {
        return;
      }
    }
    this.cdr.detectChanges();
    this.scrollToBottom = false;
    this.readerAtBottom = false;
    this.bottomFollowSuppressedUntil = Date.now() + 1500;
    this.cancelScheduledScrollToBottom();
    const scrollOutcome = this.messageListComponent?.ScrollToDateTarget(period) ?? 'empty';
    const finalOutcome = CombineDateJumpOutcome(scrollOutcome, pagesLoaded >= DATE_JUMP_MAX_PAGES);

    if (finalOutcome !== 'reached') {
      MJNotificationService.Instance.CreateSimpleNotification(
        DescribeDateJumpOutcome(finalOutcome, period), 'info', 3000
      );
    }
  }

  /** @deprecated Use {@link OnDateJumpRequested}. */
  public async onDateJumpRequested(period: DateJumpPeriod): Promise<void> {
    return this.OnDateJumpRequested(period);
  }

  // Test feedback dialog state
  public ShowTestFeedbackDialog: boolean = false;

  /** @deprecated Use {@link ShowTestFeedbackDialog}. */
  public get showTestFeedbackDialog(): boolean {
    return this.ShowTestFeedbackDialog;
  }
  /** @deprecated Use {@link ShowTestFeedbackDialog}. */
  public set showTestFeedbackDialog(value: boolean) {
    this.ShowTestFeedbackDialog = value;
  }
  public TestFeedbackDialogData: TestFeedbackDialogData | null = null;

  /** @deprecated Use {@link TestFeedbackDialogData}. */
  public get testFeedbackDialogData(): TestFeedbackDialogData | null {
    return this.TestFeedbackDialogData;
  }
  /** @deprecated Use {@link TestFeedbackDialogData}. */
  public set testFeedbackDialogData(value: TestFeedbackDialogData | null) {
    this.TestFeedbackDialogData = value;
  }

  // Image viewer state
  public ShowImageViewer: boolean = false;

  /** @deprecated Use {@link ShowImageViewer}. */
  public get showImageViewer(): boolean {
    return this.ShowImageViewer;
  }
  /** @deprecated Use {@link ShowImageViewer}. */
  public set showImageViewer(value: boolean) {
    this.ShowImageViewer = value;
  }
  public SelectedImageUrl: string = '';

  /** @deprecated Use {@link SelectedImageUrl}. */
  public get selectedImageUrl(): string {
    return this.SelectedImageUrl;
  }
  /** @deprecated Use {@link SelectedImageUrl}. */
  public set selectedImageUrl(value: string) {
    this.SelectedImageUrl = value;
  }
  public SelectedImageAlt: string = '';

  /** @deprecated Use {@link SelectedImageAlt}. */
  public get selectedImageAlt(): string {
    return this.SelectedImageAlt;
  }
  /** @deprecated Use {@link SelectedImageAlt}. */
  public set selectedImageAlt(value: string) {
    this.SelectedImageAlt = value;
  }
  public SelectedImageFileName: string = '';

  /** @deprecated Use {@link SelectedImageFileName}. */
  public get selectedImageFileName(): string {
    return this.SelectedImageFileName;
  }
  /** @deprecated Use {@link SelectedImageFileName}. */
  public set selectedImageFileName(value: string) {
    this.SelectedImageFileName = value;
  }

  // Upload indicator state (shown centered in conversation area)
  public IsUploadingAttachments: boolean = false;

  /** @deprecated Use {@link IsUploadingAttachments}. */
  public get isUploadingAttachments(): boolean {
    return this.IsUploadingAttachments;
  }
  /** @deprecated Use {@link IsUploadingAttachments}. */
  public set isUploadingAttachments(value: boolean) {
    this.IsUploadingAttachments = value;
  }
  public UploadingMessage: string = '';

  /** @deprecated Use {@link UploadingMessage}. */
  public get uploadingMessage(): string {
    return this.UploadingMessage;
  }
  /** @deprecated Use {@link UploadingMessage}. */
  public set uploadingMessage(value: string) {
    this.UploadingMessage = value;
  }

  // Attachment support based on agent modalities
  // Computed from conversation manager (Sage) and any previous agent in conversation
  public EnableAttachments: boolean = false;

  /** @deprecated Use {@link EnableAttachments}. */
  public get enableAttachments(): boolean {
    return this.EnableAttachments;
  }
  /** @deprecated Use {@link EnableAttachments}. */
  public set enableAttachments(value: boolean) {
    this.EnableAttachments = value;
  }
  public MaxAttachments: number = 10;

  /** @deprecated Use {@link MaxAttachments}. */
  public get maxAttachments(): number {
    return this.MaxAttachments;
  }
  /** @deprecated Use {@link MaxAttachments}. */
  public set maxAttachments(value: number) {
    this.MaxAttachments = value;
  }
  public MaxAttachmentSizeBytes: number = 20 * 1024 * 1024;

  /** @deprecated Use {@link MaxAttachmentSizeBytes}. */
  public get maxAttachmentSizeBytes(): number {
    return this.MaxAttachmentSizeBytes;
  }
  /** @deprecated Use {@link MaxAttachmentSizeBytes}. */
  public set maxAttachmentSizeBytes(value: number) {
    this.MaxAttachmentSizeBytes = value;
  } // 20MB default
  public AcceptedFileTypes: string = 'image/*';

  /** @deprecated Use {@link AcceptedFileTypes}. */
  public get acceptedFileTypes(): string {
    return this.AcceptedFileTypes;
  }
  /** @deprecated Use {@link AcceptedFileTypes}. */
  public set acceptedFileTypes(value: string) {
    this.AcceptedFileTypes = value;
  }
  private conversationManagerAgent: MJAIAgentEntityExtended | null = null;

  private engine = ConversationEngine.Instance;

  private windowStore = new ConversationDetailWindowStore(ConversationEngine.Instance);

  /**
   * This chat area's fork rows of the active conversation, loaded with the transcript. The scope of the
   * open view is built from them; no other chat area reads or changes them.
   */
  private branches: ConversationBranchRow[] = [];
  /** The conversation whose fork rows {@link branches} holds; null when none are loaded. */
  private branchRowsConversationId: string | null = null;
  /** The conversation and branch of the last Main fallback that {@link openViewScope} logged. */
  private scopeFallbackLogged: string | null = null;

  /** What this chat area shows of the active conversation: Main or one fork. Per instance, in memory only. */
  private openView: ConversationOpenView = MAIN_OPEN_VIEW;
  /**
   * The view the loaded rows belong to: the open view once its window is applied. While a view change
   * reloads, the rows on screen keep the layout of this view.
   */
  private windowView: ConversationOpenView = MAIN_OPEN_VIEW;
  /** True while a view change ends a voice session and reloads; other view changes are ignored meanwhile. */
  private viewChangeInFlight = false;
  /** True while a fork is being created and opened; other start actions are ignored meanwhile. */
  private forkStartInFlight = false;
  /** True while an in-place rerun hides a turn's answer and starts the agent again; other reruns are ignored meanwhile. */
  private inPlaceRerunInFlight = false;
  /** The in-place turn built for a window, with the inputs it was built from. */
  private inPlaceTurnCache: {
    Messages: MJConversationDetailEntity[];
    View: ConversationOpenView;
    Branches: ConversationBranchRow[];
    CanFork: boolean;
    CollapseThreads: boolean;
    Turn: LatestTurn | null;
  } | null = null;
  /** The draft whose fork a first send is creating, with that creation; a send in the same draft awaits it. */
  private draftForkStart: { View: DraftForkOpenView; ForkID: Promise<string | undefined> } | null = null;
  /** The fork a draft's first send created; the first user message sent into it names it ({@link nameForkFromFirstSend}). */
  private forkNamedByFirstSend: { ConversationID: string; ForkID: string } | null = null;
  /** True while the header title (the conversation name in Main, the fork name in a fork) is edited. */
  public IsRenamingTitle = false;
  /** The text of the title name field. */
  public TitleRenameText = '';
  /** The title name field; focused when renaming starts. */
  @ViewChild('titleNameInput') private titleNameInput?: ElementRef<HTMLInputElement>;
  /** The rename button of the header title; focus goes back to it when the name field closes from the keyboard. */
  @ViewChild('titleRenameButton', { read: ElementRef }) private titleRenameButton?: ElementRef<HTMLButtonElement>;
  /** The breadcrumb built for a view, with the inputs it was built from. */
  private breadcrumbCache: {
    View: ConversationOpenView;
    Branches: ConversationBranchRow[];
    Summaries: ForkSummary[];
    ConversationName: string;
    Crumbs: ForkBreadcrumb[];
  } | null = null;
  /** Increments on every view reload; a reload whose token is no longer current stops. */
  private viewReloadToken = 0;
  /**
   * The pins recorded before a view reload reset the store, with the conversation load they belong
   * to. A reload that replaces a running one in the same conversation load reuses them.
   */
  private pinsDuringViewReload: { LoadToken: number; Count: number; Details: MJConversationDetailEntity[] } | null = null;
  /** The fork summaries of the active conversation: chips, the fork header and the forks list read them. */
  public ForkSummaries: ForkSummary[] = [];
  /** True while the forks list is open. */
  public ShowForksPopover = false;
  /** The id of this chat area's forks popover; the header Forks button points at it. */
  public readonly ForksPopoverID = `mj-conversation-forks-popover-${++forksPopoverCount}`;
  /** The header Forks button; focus goes back to it when the forks list closes. */
  @ViewChild('forksButton', { read: ElementRef }) private forksButton?: ElementRef<HTMLButtonElement>;
  private forkSummaryRefreshTimer: ReturnType<typeof setTimeout> | null = null;
  /** Numbers each fork summary read, so an older read cannot overwrite a newer one. */
  private forkSummaryReadSequence = 0;
  /** The number of the newest fork summary read whose result is shown. */
  private forkSummaryShownSequence = 0;
  /**
   * The chip map built from {@link ForkSummaries} for a window view, with the summaries, the view, the
   * fork's first own row and the avatar map (and its version) it was built from.
   */
  private forkChipCache: {
    Summaries: ForkSummary[];
    View: ConversationOpenView;
    FirstOwnID: string | null;
    AvatarMap: Map<string, {imageUrl: string | null; iconClass: string | null}>;
    AvatarVersion: number;
    Map: ReadonlyMap<string, readonly MessageForkChip[]>;
  } | null = null;
  /** Increments each time {@link UserAvatarMap} is filled, so the chip map is built again with the new avatars. */
  private userAvatarMapVersion = 0;
  /** Active thread-source filter for primary threads (`'all' | 'chats' | 'proactive'`). */
  public SourceFilterMode: ThreadSourceFilterMode = 'all';
  /** Whether the inline thread-source filter strip is expanded below the header (collapsed by default). */
  public IsSourceFilterDrawerOpen: boolean = false;
  /** Whether the compact top-right `⋯` overflow menu popover is open. */
  public ShowHeaderOverflowMenu: boolean = false;
  /** Element ID for the header overflow menu popover (referenced by `aria-controls`). */
  public readonly HeaderOverflowMenuId: string = 'chat-header-overflow-menu';
  /** CDK overlay positions for the header overflow popover (anchored right-aligned below the trigger, flipping above if clipped). */
  public readonly HeaderOverflowPositions: ConnectedPosition[] = [
    { originX: 'end', originY: 'bottom', overlayX: 'end', overlayY: 'top', offsetY: 6 },
    { originX: 'end', originY: 'top', overlayX: 'end', overlayY: 'bottom', offsetY: -6 },
    { originX: 'start', originY: 'bottom', overlayX: 'start', overlayY: 'top', offsetY: 6 },
  ];
  @ViewChild('headerOverflowButton', { read: ElementRef }) private headerOverflowButton?: ElementRef<HTMLButtonElement>;
  @ViewChild('headerOverflowOrigin') public HeaderOverflowOrigin?: CdkOverlayOrigin;

  /** The loaded rows split for the window view, and the rows shown from that split. */
  private displayCache: {
    Messages: MJConversationDetailEntity[];
    View: ConversationOpenView;
    CollapseThreads: boolean;
    SourceFilter: ThreadSourceFilterMode;
    ThreadReplyRoots: UUIDMap<string>;
    MainFlow: MJConversationDetailEntity[];
    Split: ForkRows<MJConversationDetailEntity>;
    Rows: MJConversationDetailEntity[];
  } | null = null;
  /** The layout and composer hint of the rows shown, with the inputs they were built from. */
  private layoutCache: {
    Rows: MJConversationDetailEntity[];
    View: ConversationOpenView;
    Summaries: ForkSummary[];
    Layout: ForkViewLayout | null;
    Hint: string | null;
  } | null = null;

  /** The open view; Main when none was set. */
  public get OpenView(): ConversationOpenView {
    return this.openView ?? MAIN_OPEN_VIEW;
  }

  /** The branch whose path the open view reads; null is Main. */
  public get OpenViewBranchId(): string | null {
    return ReadBranchIdOf(this.OpenView);
  }

  /** The branch a composer of `conversationId` writes to: the open view's for the active conversation, else Main. */
  public TargetBranchIdFor(conversationId: string | null | undefined): string | null {
    return conversationId && UUIDsEqual(conversationId, this.ConversationId) ? this.OpenViewBranchId : null;
  }

  /**
   * The scope of what this chat area shows of a conversation: the open view's path for the active
   * conversation, Main for any other. Built from this chat area's own fork rows. While the rows of
   * the open fork are not loaded yet, returns Main and logs once per conversation and branch.
   */
  private openViewScope(conversationId: string): ConversationScope {
    const branchId = UUIDsEqual(conversationId, this.ConversationId) ? this.OpenViewBranchId : null;
    if (!branchId) {
      return ConversationEngine.TrunkScope(conversationId);
    }
    const branches = UUIDsEqual(this.branchRowsConversationId, conversationId) ? this.branches : [];
    const branch = branches.find(b => UUIDsEqual(b.ID, branchId));
    if (branch) {
      return { ConversationID: conversationId, BranchID: branch.ID, Branches: branches };
    }
    const key = `${NormalizeUUID(conversationId)}|${NormalizeUUID(branchId)}`;
    if (this.scopeFallbackLogged !== key) {
      this.scopeFallbackLogged = key;
      console.warn(`Conversation ${conversationId} is read in Main until the rows of fork ${branchId} are loaded`);
    }
    return ConversationEngine.TrunkScope(conversationId);
  }

  /** The open view's scope, passed to the artifact viewer; null with no conversation. */
  public get ArtifactViewerScope(): ConversationScope | null {
    const conversationId = this.ConversationId;
    return conversationId ? this.openViewScope(conversationId) : null;
  }

  /** The open view's scope, passed to the export modal; null with no conversation. */
  public get ExportScope(): ConversationScope | null {
    return this.ArtifactViewerScope;
  }

  /**
   * Answers the active composer's "which branch does this new message go to": the open fork, or null
   * for Main. In a draft fork, creates the fork first and opens it; undefined (the send stops) when
   * that fails. Bound to the composer's ResolveTargetBranch input, so it is one stable function.
   */
  public readonly ResolveComposerBranch = (): Promise<string | null | undefined> => this.resolveComposerBranch();

  private async resolveComposerBranch(): Promise<string | null | undefined> {
    const view = this.OpenView;
    if (view.Kind === 'DraftFork') {
      return this.materializeDraftFork(view);
    }
    if (view.Kind === 'Fork') {
      return view.BranchID;
    }
    return null;
  }

  /**
   * Keeps the fork rows loaded for a conversation as this chat area's rows, so
   * {@link openViewScope} can build the scope of the open fork.
   */
  private setBranchRows(conversationId: string, rows: ConversationBranchRow[]): void {
    this.branches = rows;
    this.branchRowsConversationId = conversationId;
  }

  /**
   * Voice session service — exposed to the template so the realtime "call mode"
   * overlay can be hosted here (it fills this conversation panel in place while
   * `Active$` is true). The trigger wiring lives in <mj-message-input>.
   */
  public readonly RealtimeSession = inject(RealtimeSessionService);

  /** Stateless loader for the call overlay's SESSION REVIEW mode (past realtime sessions). */
  private readonly realtimeReviewService = inject(RealtimeSessionReviewService);

  /**
   * The PAST realtime session currently under review, or null. While set (and no live
   * call is active) the realtime overlay renders in SESSION REVIEW mode over this
   * conversation panel. Populated via {@link OpenRealtimeSessionReview}; cleared when
   * the user closes the review or resumes it as a new live call.
   */
  public RealtimeReview: RealtimeSessionReview | null = null;

  /**
   * Session-row enrichment for the timeline's realtime SESSION BLOCKS (details stamped
   * with an `AgentSessionID` collapse to one card per session — see the message list's
   * timeline pass). Keyed by `NormalizeUUID(sessionId)`; loaded with ONE batched
   * `MJ: AI Agent Sessions` lookup per conversation, only when stamped rows exist.
   * Tolerant: a failed lookup leaves the map empty and cards render their generic label.
   */
  public RealtimeSessionMetaMap: Map<string, RealtimeSessionTimelineMeta> = new Map();

  /** @deprecated Use {@link RealtimeSessionMetaMap}. */
  public get realtimeSessionMetaMap(): Map<string, RealtimeSessionTimelineMeta> {
    return this.RealtimeSessionMetaMap;
  }
  /** @deprecated Use {@link RealtimeSessionMetaMap}. */
  public set realtimeSessionMetaMap(value: Map<string, RealtimeSessionTimelineMeta>) {
    this.RealtimeSessionMetaMap = value;
  }

  /** Agent name the overlay banner shows: the reviewed session's agent while reviewing, else the live call's. */
  public get RealtimeOverlayAgentName(): string {
    if (this.RealtimeReview && !this.RealtimeSession.IsActive) {
      return this.RealtimeReview.AgentName;
    }
    return this.RealtimeSession.CurrentAgentName;
  }

  /** @deprecated Use {@link RealtimeOverlayAgentName}. */
  public get realtimeOverlayAgentName(): string {
    return this.RealtimeOverlayAgentName;
  }

  // Shared AI mention/suggestion engine (BaseSingleton — same instance the composer plugins use)
  private mentionAutocompleteService = MentionAutocompleteService.Instance;

  constructor(
    private agentStateService: AgentStateService,
    private livenessDom: ConversationLivenessDomService,
    private conversationAgentService: ConversationAgentService,
    private activeTasks: ActiveTasksService,
    private cdr: ChangeDetectorRef,
    private artifactPermissionService: ArtifactPermissionService,
    private attachmentService: ConversationAttachmentService,
    private streamingService: ConversationStreamingService,
    private confirmDialog: ConversationsDialogService,
    private bridge: ConversationBridgeService,
    private analyzeArtifactService: AnalyzeArtifactService,
    private uiCommandHandler: UICommandHandlerService,
    private interactiveFormApplyService: InteractiveFormApplyService,
    private agentClientService: AgentClientService,
    @Optional() private homeConversationService?: HomeConversationService,
    @Optional() private agentPreviewPopover?: AgentPreviewPopoverService
  ) {
  super();}

  /**
   * Apply a form-role artifact's spec for the current user — an EntityFormOverride for a
   * whole form, a form contribution for a panel. The service picks the path, handles the
   * Create-vs-Modify decision, confirms via dialog, and notifies.
   *
   * The agent context names the record form the user has open (`AdditionalContext.Form`,
   * published by the record tab). The service reads that form's full composition from the
   * `FormCompositionRegistry`, to check a panel's placement against the live form and detect
   * an installed contribution holding the same key. With no open form it asks the server for
   * the composition instead.
   */
  async OnApplyFormRequested(event: { spec: unknown; entityName: string }): Promise<void> {
    const additional = (this.AppContext?.['AdditionalContext'] ?? null) as { Form?: FormAgentContext } | null;
    await this.interactiveFormApplyService.ConfirmAndApply(
      event.spec as ComponentSpec,
      event.entityName,
      this.ProviderToUse,
      additional?.Form ?? null,
    );
  }

  /** Embedded chat has no workspace to warm these independent caches.
   * A failed suggestion catalog must not prevent reading a conversation. */
  private async prepareChat(): Promise<void> {
    await Promise.all([this.configureConversationEngine(), this.prepareComposer()]);
  }

  private async prepareComposer(): Promise<void> {
    if (!this.mentionAutocompleteService.IsInitialized) {
      try {
        await this.mentionAutocompleteService.initialize(this.CurrentUser);
      } catch (error) {
        console.warn('Chat suggestions unavailable', error);
      }
    }
    if (!this.disposed) await this.initializeAttachmentSupport();
  }

  public ChatStartupFailed = false;

  private async configureConversationEngine(): Promise<void> {
    try {
      await this.engine.Config(false, this.CurrentUser);
      this.ChatStartupFailed = false;
    } catch (error) {
      this.ChatStartupFailed = true;
      console.error('Could not initialize conversations', error);
    }
  }

  public async RetryChatStartup(): Promise<void> {
    if (this.RetryingHistory || !this.ChatStartupFailed) return;
    this.RetryingHistory = true;
    try {
      await this.configureConversationEngine();
      if (!this.disposed && !this.ChatStartupFailed && this.ConversationId) {
        await this.onConversationChanged(this.ConversationId);
      }
    } finally {
      this.RetryingHistory = false;
      if (!this.disposed) this.cdr.markForCheck();
    }
  }

  async ngOnInit() {
    // Bind provider-aware services to this component's provider so multi-server
    // browser apps don't silently fall back to the global Metadata.Provider.
    const p = this.ProviderToUse;
    this.agentStateService.Provider = p;
    this.conversationAgentService.Provider = p;
    this.activeTasks.Provider = p;
    this.artifactPermissionService.Provider = p;
    this.attachmentService.Provider = p;
    this.analyzeArtifactService.Provider = p;

    if (this.homeConversationService) {
      if (this.currentUser) {
        void this.homeConversationService.LoadUserHomeConversations(this.currentUser);
      }
      this.homeConversationService.HomeByAgentId$.pipe(
        takeUntil(this.destroy$)
      ).subscribe(() => {
        this.cdr.markForCheck();
      });
    }

    // Live-refresh AIEngineBase, @mention autocomplete, and active conversation's DefaultAgentID
    // when personal agent instances are created/updated (e.g., conversational onboarding morphing
    // the thread from Chief of Staff template into the user's new @Pepper instance).
    MJGlobal.Instance.GetEventListener(false)
      .pipe(
        filter((event: MJEvent) => {
          if (event.event !== MJEventType.ComponentEvent || event.eventCode !== BaseEntity.BaseEventCode || !event.args) {
            return false;
          }
          const args = event.args as BaseEntityEvent;
          const entityName = args.type === 'remote-invalidate' ? args.entityName : args.baseEntity?.EntityInfo?.Name;
          const norm = entityName?.trim().toLowerCase() ?? '';
          return (
            norm === 'mj: ai agents' ||
            norm === 'mj: ai agent personas' ||
            norm === 'mj: ai agent permissions' ||
            // Saving or clearing a draft cannot change a conversation's default agent.
            // A remote event lacks the setting key, so keep its full refresh.
            (norm === 'mj: user settings' && (args.type === 'remote-invalidate' ||
              (args.baseEntity as MJUserSettingEntity).Setting !== ComposerDraftStore.COMPOSER_DRAFTS_SETTING))
          );
        }),
        debounceTime(150),
        takeUntil(this.destroy$)
      )
      .subscribe(() => {
        void this.handleAgentCatalogInvalidated();
      });

    // Subscribe to actionable commands from UICommandHandlerService so we can
    // intercept and locally handle commands that depend on the conversation
    // surface (e.g. `client:capture-data-snapshot`, which needs access to the
    // artifact viewer panel and the message input — both live in this chat-area).
    // The workspace's existing subscription still fires and bubbles every command
    // up to the host application; this is purely additive — host apps can still
    // override or augment behavior by handling the bubbled event.
    this.uiCommandHandler.actionableCommandRequested
      .pipe(takeUntil(this.destroy$))
      .subscribe((request: ActionableCommandRequest) => {
        const { command, conversationId } = request;
        if (conversationId && !this.isActiveConversation(conversationId)) {
          return;
        }
        if (command.type === 'client:capture-data-snapshot') {
          void this.handleCaptureDataSnapshotCommand(command);
          return;
        }
        if (command.type === 'open:resource') {
          if (this.isConversationArtifactCommand(command)) {
            if (this.OpenConversationArtifactForCommand(command)) {
              return;
            }
          }
          if (command.resourceType === 'Record' && command.entityName) {
            this.emitOpenResourceRecord(command);
            return;
          }
          if (this.OverlayMode) {
            this.handleOverlayOpenResourceCommand(command);
          }
        }
      });

    // REALTIME-CREATED CONVERSATIONS — three-beat lifecycle so the UI feels live:
    //  START: fold the server-created conversation into the cached list right away
    //         (it shows as 'New Conversation' while the call runs; no selection yet).
    //         Driven by SessionStarted$ — it fires AFTER mintSession resolves, so the
    //         created conversation id is guaranteed present (Active$ races the mint).
    //  FIRST UTTERANCE: auto-name it via the shared helper (background) — the list
    //         updates reactively through ConversationEngine.Conversations$.
    //  END:   select it (workspace gates on the list being visible).
    let namedThisSession = false;
    this.RealtimeSession.SessionStarted$
      .pipe(takeUntil(this.destroy$))
      .subscribe(() => {
        namedThisSession = false;
        this.onRealtimeSessionStarted();
      });
    // A call that ends over a failure (a failed start, a dropped connection, a time limit) is ended by the
    // runtime itself, which closes the call surface with it: say why, or the call just vanishes.
    this.RealtimeSession.SessionEnded$
      .pipe(takeUntil(this.destroy$))
      .subscribe((ended) => this.notifyIfCallFailed(ended.reason));
    let voiceWasActive = false;
    this.RealtimeSession.Active$
      .pipe(takeUntil(this.destroy$))
      .subscribe((active) => {
        if (voiceWasActive && !active) {
          this.onRealtimeSessionEnded();
        }
        voiceWasActive = active;
      });
    this.RealtimeSession.Captions$
      .pipe(takeUntil(this.destroy$))
      .subscribe((captions) => {
        if (namedThisSession || !this.AutoNameConversation) {
          return;
        }
        const created = this.RealtimeSession.SessionCreatedConversationId;
        const seed = this.RealtimeSession.FirstUserTranscript;
        if (created && seed && captions.some(c => c.Role === 'User')) {
          namedThisSession = true;
          void GenerateAndApplyConversationName({
            ConversationId: created,
            MessageText: seed,
            Provider: this.ProviderToUse as GraphQLDataProvider,
            CurrentUser: this.CurrentUser
          });
        }
      });

    // Bridge AgentClientService's tool-dispatch observables to chat-area's
    // Before/After cancelable @Outputs. `ToolRequested$` fires synchronously
    // BEFORE the tool runs; `ToolExecuted$` fires after a successful dispatch
    // (suppressed when the host vetoes via Cancel).
    //
    // Cancel-enforcement: the `ClientToolRequestEvent` carries a mutable
    // `Cancel: boolean` field. We emit the Angular `beforeToolInvoked` event
    // synchronously inside the RxJS subscriber, listeners can flip
    // `args.Cancel = true`, and we copy that decision back to `toolEvent.Cancel`
    // before the subscriber returns. `AgentClientSession.handleToolRequest` then
    // sees the veto, short-circuits dispatch, and reports the cancellation back
    // to the server. `afterToolInvoked` does NOT fire in the canceled case.
    this.agentClientService.ToolRequested$
      .pipe(takeUntil(this.destroy$))
      .subscribe((toolEvent) => {
        const args = new BeforeToolInvokedEventArgs(
          toolEvent.Request.ToolName,
          toolEvent.Request.Params
        );
        this.BeforeToolInvoked.emit(args);
        if (args.Cancel) {
          toolEvent.Cancel = true;
          toolEvent.CancelReason = args.CancelReason;
        }
      });
    this.agentClientService.ToolExecuted$
      .pipe(takeUntil(this.destroy$))
      .subscribe((toolEvent) => {
        this.AfterToolInvoked.emit(
          new AfterToolInvokedEventArgs(
            toolEvent.Request.ToolName,
            toolEvent.Request.Params,
            toolEvent.Result
          )
        );
      });

    // Bridge ConversationsRuntime.Sessions.SessionLifecycle$ → chat-area's
    // informational session* outputs. The runtime's SessionsObserver subscribes
    // to whichever ISessionsAdapter the host registered at bootstrap (today:
    // RealtimeSessionsAdapter from ConversationsRuntimeBootstrap, bridging
    // RealtimeSessionService from PR #2787). Each event variant maps 1:1 to one
    // of the three @Output() emitters declared above.
    ConversationsRuntime.Instance.Sessions.SessionLifecycle$
      .pipe(takeUntil(this.destroy$))
      .subscribe((event) => {
        switch (event.kind) {
          case 'session-started':
            this.SessionStarted.emit(
              new SessionStartedEventArgs(event.sessionId, event.channelKinds)
            );
            return;
          case 'session-channel':
            this.SessionChannelStateChanged.emit(
              new SessionChannelStateChangedEventArgs(
                event.sessionId,
                event.channelKind,
                event.state
              )
            );
            return;
          case 'session-ended':
            this.SessionEnded.emit(
              new SessionEndedEventArgs(event.sessionId, event.reason)
            );
            return;
        }
      });

    await this.prepareChat();
    if (this.disposed) return;

    // Load saved artifact pane width
    this.loadArtifactPaneWidth();

    // Mark as initialized so setter can trigger conversation changes
    this.isInitialized = true;

    // Initial load if there's already an active conversation
    if (this.ConversationId) {
      await this.onConversationChanged(this.ConversationId);
    }

    if (this.disposed) return;
    this.cdr.markForCheck();

    // Setup resize listeners
    window.addEventListener('mousemove', this.boundOnResizeMove);
    window.addEventListener('mouseup', this.boundOnResizeEnd);
    window.addEventListener('touchmove', this.boundOnResizeTouchMove);
    window.addEventListener('touchend', this.boundOnResizeTouchEnd);

    // Handle overlay→workspace handoffs: if the handed-off conversation is already
    // loaded, force a reload from the engine (which has the latest data).
    this.bridge.SwitchEvent$
      .pipe(takeUntil(this.destroy$))
      .subscribe(event => {
        if (event.Target === 'workspace' && event.ConversationID) {
          if (UUIDsEqual(event.ConversationID, this._conversationId)) {
            // Same conversation already displayed — reload from engine
            this.lastLoadedConversationId = null; // Reset so peripheral data reprocesses
            void this.onConversationChanged(event.ConversationID);
          }
          // Different conversation — engine cache is already warm, onConversationChanged
          // will read from it when the parent sets the conversationId input.
        }
      });

    // Subscribe to completion events from PubSub
    this.streamingService.completionEvents$
      .pipe(takeUntil(this.destroy$))
      .subscribe(async (event) => {
        // Find the message in our current conversation
        const conversationId = this.ConversationId;
        const message = this.messages.find(m => UUIDsEqual(m.ID, event.conversationDetailId));
        if (message && conversationId) {
          await this.handleMessageCompletion(message, event.agentRunId, conversationId);
        } else if (conversationId) {
          await this.refreshUnloadedCompletion(event.conversationDetailId, conversationId);
        }
      });

    // Reconciliation triggers that do NOT depend on a clean socket close. This is the
    // independent second layer: `retryAttempts`, `_socketStateSubject`,
    // `ServerConnectivityService`, `scheduleReconnection()` and `FireAndForgetHelper.onStreamEnd`
    // are all downstream of `on('closed')`, so on a half-open socket they fail together. The
    // supervisor coalesces socket-reconnect, stream-reconnect, tab-visible and browser-online
    // into one pass (MJ #4222).
    this.livenessDom.Start();
    ConversationsRuntime.Instance.Liveness.ReconciliationRequired$
      .pipe(takeUntil(this.destroy$))
      .subscribe((reason) => {
        void this.ReconcileNow(reason);
      });

    // Subscribe to polling-based agent state as a secondary fallback for completion detection.
    // The sessionId is persisted in localStorage and reused on refresh, so WebSocket events
    // normally arrive correctly. However, there's a brief timing gap between page load and
    // WebSocket reconnection where events can be lost. The catch-up check in
    // detectAndReconcileAgentRuns() is the primary fallback; polling is the last resort.
    this.agentStateService.activeAgents$
      .pipe(takeUntil(this.destroy$))
      .subscribe(async (agents) => {
        const conversationId = this.ConversationId;
        if (!conversationId) return;
        const conversationAgents = agents.filter(a => UUIDsEqual(a.run.ConversationID, conversationId));
        const hasActiveAgents = conversationAgents.length > 0;
        if (this.hadActiveAgents && !hasActiveAgents) {
          const loadToken = this.conversationLoadToken;
          const viewToken = this.viewReloadToken;
          this.hadActiveAgents = false;
          // Agents just completed — refresh the NEWEST window page to pick up new messages,
          // updated agent runs, and new artifacts. Deliberately not the engine's full-history
          // RefreshConversationDetails: that would re-query the whole conversation and, via
          // GetCachedDetails, replace the loaded window with every row.
          await this.windowStore.RefreshLatest(this.CurrentUser);
          if (!this.isCurrentViewContext(conversationId, viewToken, loadToken)) {
            return;
          }

          const refreshed = this.windowStore.GetSnapshot();
          this.messages = refreshed.Details;

          // Reprocess peripheral data (artifacts, ratings) from the refreshed window
          this.lastLoadedConversationId = null;
          await this.loadPeripheralData(conversationId, refreshed, loadToken);
          if (!this.isCurrentViewContext(conversationId, viewToken, loadToken)) {
            return;
          }

          // Clear active tasks for messages that are no longer in-progress
          for (const message of this.messages) {
            if (message.Status !== 'In-Progress') {
              const task = this.activeTasks.getByConversationDetailId(message.ID);
              if (task) {
                this.activeTasks.remove(task.id);
              }
            }
          }

          this.cdr.detectChanges();
          return;
        }
        this.hadActiveAgents = hasActiveAgents;
      });
  }

  /** A continuation may have arrived before its row did. Discover the row first,
   * then reload the window's artifacts once, including those of earlier task steps. */
  private async refreshUnloadedCompletion(detailId: string, conversationId: string): Promise<void> {
    const loadToken = this.conversationLoadToken;
    const viewToken = this.viewReloadToken;
    const isCurrent = () => viewToken === this.viewReloadToken && this.isCurrentConversationContext(conversationId, loadToken);
    const artifactBaseline = this.snapshotArtifactPanelBaseline();
    await this.reloadMessagesForActiveConversation();
    if (!isCurrent()) return;
    const newlyLoaded = detailId ? this.messages.find(m => UUIDsEqual(m.ID, detailId)) : undefined;
    if (!newlyLoaded) {
      await this.ReconcileNow('completion-for-unloaded-message');
      return;
    }

    const refreshed = await this.reloadArtifactsForMessage(newlyLoaded.ID, conversationId, loadToken);
    if (!isCurrent()) return;
    if (!refreshed) {
      // Preserve the previous recovery path when the detail has disappeared or
      // the window failed. Each successful attempt processes every loaded detail.
      const recent = this.messages.filter(m => m.Role === 'AI').slice(-3);
      for (const message of recent) {
        if (UUIDsEqual(message.ID, newlyLoaded.ID)) continue;
        const recovered = await this.reloadArtifactsForMessage(message.ID, conversationId, loadToken);
        if (!isCurrent()) return;
        if (recovered) break;
      }
    }
    this.resetComponentState(conversationId);
    await this.decideAndApplyArtifactPanel(artifactBaseline, conversationId);
    if (!isCurrent()) return;
    this.messages = [...this.messages];
    this.followTranscript('new', newlyLoaded);
    this.cdr.detectChanges();
  }

  /**
   * Initializes attachment support by checking if the conversation manager agent (Sage)
   * or any recent agent in the conversation supports non-text input modalities.
   */
  private async initializeAttachmentSupport(): Promise<void> {
    try {
      // Ensure AIEngineBase is configured with modality data
      await AIEngineBase.Instance.Config(false);

      // Get the conversation manager agent (Sage)
      this.conversationManagerAgent = await this.conversationAgentService.getConversationManagerAgent();

      if (this.conversationManagerAgent?.ID) {
        // Get attachment limits from agent metadata (uses Agent → Model → System → Default cascade)
        const limits = AIEngineBase.Instance.GetAgentAttachmentLimits(this.conversationManagerAgent.ID);
        this.EnableAttachments = limits.enabled;
        this.MaxAttachments = limits.maxAttachments;
        this.MaxAttachmentSizeBytes = limits.maxAttachmentSizeBytes;
        this.AcceptedFileTypes = limits.acceptedFileTypes;
        LogStatusEx({message: `Attachment support initialized: ${this.EnableAttachments} (max ${this.MaxAttachments}, ${(this.MaxAttachmentSizeBytes / 1024 / 1024).toFixed(0)}MB)`, verboseOnly: true});
      } else {
        // Default to false if we can't determine
        this.EnableAttachments = false;
        LogStatusEx({message: 'Attachment support disabled: conversation manager agent not available', verboseOnly: true});
      }
    } catch (error) {
      console.warn('Failed to initialize attachment support:', error);
      this.EnableAttachments = false;
    }
  }

  /**
   * Updates attachment support based on the current conversation context.
   * Called when conversation changes to check if any agent in the conversation supports attachments.
   */
  private updateAttachmentSupport(): void {
    // Determine which agent to use for limits - prefer last non-Sage agent, fall back to Sage
    let agentIdForLimits = this.conversationManagerAgent?.ID || null;

    // Check if any previous non-Sage agent in the conversation supports attachments
    if (this.messages.length > 0) {
      const lastNonSageAgent = this.messages
        .slice()
        .reverse()
        .find(msg =>
          msg.Role === 'AI' &&
          msg.AgentID &&
          !UUIDsEqual(msg.AgentID, this.conversationManagerAgent?.ID)
        );

      if (lastNonSageAgent?.AgentID) {
        try {
          // Check if this agent supports attachments
          if (AIEngineBase.Instance?.AgentSupportsAttachments(lastNonSageAgent.AgentID)) {
            agentIdForLimits = lastNonSageAgent.AgentID;
          }
        } catch {
          // Permission-constrained users may lack AI Agents / AI Models read access; fall back below.
        }
      }
    }

    // Get limits from the determined agent
    if (agentIdForLimits) {
      try {
        const limits = AIEngineBase.Instance?.GetAgentAttachmentLimits(agentIdForLimits);
        if (limits) {
          this.EnableAttachments = limits.enabled;
          this.MaxAttachments = limits.maxAttachments;
          this.MaxAttachmentSizeBytes = limits.maxAttachmentSizeBytes;
          this.AcceptedFileTypes = limits.acceptedFileTypes;
        } else {
          this.EnableAttachments = false;
        }
      } catch {
        // Permission-constrained users may lack AI Agents / AI Models read access (match initializeAttachmentSupport).
        this.EnableAttachments = false;
      }
    } else {
      this.EnableAttachments = false;
    }
  }

  private pendingScrollAttempt?: string;

  ngAfterViewChecked() {
    // Follow the sender's own new row in this render, before the first paint.
    // Never follow a detached composer or a later status update while the user is reading history.
    if (this.pendingScrollAttempt) {
      const turn = this.outgoing.get(this.pendingScrollAttempt);
      this.pendingScrollAttempt = undefined;
      const viewport = this.scrollContainer?.nativeElement;
      if (viewport && turn && this.belongsToView(turn)) viewport.scrollTop = viewport.scrollHeight;
    }
    if (this.scrollToBottom) {
      this.scheduleScrollToBottom(false);
    }
    if (this.pendingTurnStartMessageId) {
      const messageId = this.pendingTurnStartMessageId;
      this.pendingTurnStartMessageId = null;
      // Deferred for the same reason checkScroll() is not called synchronously below.
      setTimeout(() => this.scrollTurnToTop(messageId), 0);
    }
    // Removed synchronous checkScroll() from else branch to prevent
    // ExpressionChangedAfterItHasBeenCheckedError. Calling detectChanges()
    // inside ngAfterViewChecked re-enters change detection and causes
    // Angular's verification pass to see inconsistent state.
    // Scroll icon visibility is still updated via:
    // 1. (scroll)="checkScroll()" on the scroll container (user scroll events)
    // 2. setTimeout callback above (after programmatic scroll-to-bottom)
  }

  ngOnDestroy() {
    this.disposed = true;
    this.outgoing?.clear();
    this.firstTurn = undefined;
    this.scrollResizeObserver?.disconnect();
    this.scrollResizeObserver = null;
    this.cancelScheduledScrollToBottom();
    // Stop polling when component is destroyed
    this.agentStateService.stopPolling();
    if (this.forkSummaryRefreshTimer) {
      clearTimeout(this.forkSummaryRefreshTimer);
      this.forkSummaryRefreshTimer = null;
    }

    // Complete destroy subject to cleanup subscriptions
    this.destroy$.next();
    this.destroy$.complete();

    this.clearTurnTracking();
    this.stopSendSlotTicker();
    for (const id of [...(this._stopFallbackTimers?.keys() ?? [])]) {
      this.clearStopFallbackTimer(id);
    }

    // Collapsing the floating panel destroys this view while the session continues in the shell.
    // A standalone chat host still owns teardown when it leaves the application.
    if (!this.OverlayMode && this.RealtimeSession?.IsActive) {
      void this.RealtimeSession.EndRealtimeSession();
    }

    // Remove resize listeners
    if (typeof window !== 'undefined') {
      window.removeEventListener('mousemove', this.boundOnResizeMove);
      window.removeEventListener('mouseup', this.boundOnResizeEnd);
      window.removeEventListener('touchmove', this.boundOnResizeTouchMove);
      window.removeEventListener('touchend', this.boundOnResizeTouchEnd);
    }

    this.remoteBrowser?.Dispose();
  }

  private isActiveConversation(conversationId: string | null | undefined): boolean {
    return !this.disposed && !this.destroy$?.closed && UUIDsEqual(conversationId, this.ConversationId);
  }

  private isActiveConversationLoad(conversationId: string | null | undefined, loadToken: number): boolean {
    return loadToken === this.conversationLoadToken && this.isActiveConversation(conversationId);
  }

  private isCurrentConversationContext(conversationId: string | null | undefined, loadToken?: number): boolean {
    return loadToken != null
      ? this.isActiveConversationLoad(conversationId, loadToken)
      : this.isActiveConversation(conversationId);
  }

  private isCurrentViewContext(
    conversationId: string | null | undefined,
    viewToken: number,
    loadToken?: number
  ): boolean {
    return viewToken === this.viewReloadToken && this.isCurrentConversationContext(conversationId, loadToken);
  }

  private resetConversationScopedViewState(): void {
    this.lastLoadedConversationId = null;
    this.clearTurnTracking();
    this.ShowArtifactPanel = false;
    this.SelectedTaskGraphPanel = null;
    // A conversation's browser ends with it: the next conversation starts without one. Reloading the SAME
    // conversation (the overlay-to-workspace handoff) keeps it.
    const browserConversation = this.remoteBrowser?.ConversationId;
    if (!browserConversation || !UUIDsEqual(browserConversation, this._conversationId)) {
      this.ShowRemoteBrowserPanel = false;
      this.standbyPreparedConversationId = null;
      void this.remoteBrowser?.Close();
    }
    this.prepareStandbyRemoteBrowser(this._conversationId);
    this.SelectedArtifactId = null;
    this.SelectedVersionNumber = undefined;
    this.hostInterceptedArtifactId = null;
    this.CanShareSelectedArtifact = false;
    this.CanEditSelectedArtifact = false;
    this.ShowArtifactsModal = false;
    this.ShowSystemArtifacts = false;
    this.ExpandedArtifactId = null;
    this._combinedArtifactsMap = null;

    this.IsArtifactShareModalOpen = false;
    this.ArtifactToShare = null;
    this.ShowCollectionPicker = false;
    this.CollectionPickerArtifactId = null;
    this.CollectionPickerExcludedIds = [];
    this.CollectionPickerVersionId = null;
    this.CollectionPickerArtifactName = '';
    this.CollectionPickerVersionNumber = null;

    this.ShowImageViewer = false;
    this.SelectedImageUrl = '';
    this.SelectedImageAlt = '';
    this.SelectedImageFileName = '';
    this.ShowTestFeedbackDialog = false;
    this.TestFeedbackDialogData = null;
    this.ShowPinsPanel = false;
    this.pinsHydrated = false;
    this.ShowAgentPanel = false;
    this.ShowExportModal = false;
    this.ShowShareModal = false;
    this.ShareContext = null;
    this.ShowMembersModal = false;
    this.ShowProjectSelector = false;
    this.IsUploadingAttachments = false;
    this.UploadingMessage = '';
    this.intentCheckMessage = null;
    this.branches = [];
    this.branchRowsConversationId = null;
    this.openView = MAIN_OPEN_VIEW;
    this.windowView = MAIN_OPEN_VIEW;
    this.ForkSummaries = [];
    this.ShowForksPopover = false;
    this.IsRenamingTitle = false;
    this.HandoffsByDetailId = new Map();
    this.handoffStepsByRunId?.clear();
    if (this.forkSummaryRefreshTimer) {
      clearTimeout(this.forkSummaryRefreshTimer);
      this.forkSummaryRefreshTimer = null;
    }

    // Reset width along with the flag — otherwise a pane maximized in the
    // previous conversation leaves artifactPaneWidth at 100, and the next
    // artifact opens overflowing the viewport (chat area still visible).
    // Guarded so a non-maximized user-dragged width survives the switch.
    if (this.IsArtifactPaneMaximized) {
      this.resetArtifactPaneSizing();
    }
  }

  private resetArtifactPaneSizing(): void {
    this.IsArtifactPaneMaximized = false;
    this.ArtifactPaneWidth = DEFAULT_ARTIFACT_PANE_WIDTH;
  }

  private async onConversationChanged(conversationId: string | null): Promise<void> {
    if (this.ChatStartupFailed || this.disposed) return;
    // Prevent double-loading if we're already loading this same conversation
    // (ngDoCheck can fire multiple times during state changes)
    if (this.currentlyLoadingConversationId === conversationId && conversationId !== null) {
      return;
    }
    const loadToken = ++this.conversationLoadToken;
    this.readyConversationId = null;

    // Consume the handoff even when the host chose a different conversation.
    // Reopening an older chat, including a previously created one, always reads history.
    const freshId = this.freshlyCreatedId;
    this.freshlyCreatedId = undefined;
    this.resetConversationScopedViewState();

    // Reset poll-based completion tracking whenever we switch conversations,
    // so the first empty poll on the new conversation doesn't trigger a spurious reload.
    this.hadActiveAgents = false;

    if (conversationId) {
      this.currentlyLoadingConversationId = conversationId;
      if ((this.ArtifactsByDetailId?.size ?? 0) === 0 && this.artifactMapConversationId === null) {
        this.artifactMapConversationId = conversationId;
      }

      this.touchMessageInputCache(conversationId);

      // Only show loading spinner if the engine doesn't have cached data for this conversation.
      // This prevents the "no messages" flash when switching between conversations.
      const hasCachedMessages = this.engine.HasCachedDetails(conversationId);
      const fresh = !hasCachedMessages && !!freshId && UUIDsEqual(freshId, conversationId)
        && this.firstTurn?.Stage === 'sending' && this.belongsToView(this.firstTurn)
        && this.OpenView.Kind === 'Main' && !this.AccessDeniedMessage;
      if (!hasCachedMessages && !fresh) {
        this.IsLoadingConversation = true;
        this.messages = [];
        this.cdr.detectChanges();
      }

      try {
        if (fresh) {
          // The first detail has not been submitted yet. Bind a real empty window to
          // the new ID so the saved row advances its cursor like a normal local send.
          this.windowStore.Reset(conversationId);
          this.setBranchRows(conversationId, []);
          this.applyWindowSnapshot();
        } else {
          await this.loadMessages(conversationId, loadToken);
          if (!this.isActiveConversationLoad(conversationId, loadToken)) {
            return;
          }
          await this.restoreActiveTasks(conversationId);
        }
        if (!this.isActiveConversationLoad(conversationId, loadToken)) {
          return;
        }
        // TODO: Replace polling with PubSub - see plans/repair-conversations-ui-performance.md
        this.agentStateService.startPolling(this.CurrentUser, conversationId, this.openViewScope(conversationId));
      } catch (error) {
        if (!this.isActiveConversationLoad(conversationId, loadToken)) {
          return;
        }
        // Task restoration and polling can fail after the transcript has loaded.
        console.error('Error loading conversation:', error);
      } finally {
        if (!this.isActiveConversationLoad(conversationId, loadToken)) {
          return;
        }
        this.currentlyLoadingConversationId = null;
        this.IsLoadingConversation = false;

        // Create new array reference to trigger Angular change detection
        this.messages = [...this.messages];
        this.cdr.detectChanges();
        this.readyConversationId = conversationId;
        // Optional-chained: harness-constructed instances may skip field initializers.
        this.conversationLoadEnded$?.next();

        // Defensive fallback: force another change detection cycle after async ops complete
        setTimeout(() => {
          if (conversationId === this._conversationId && this.messages.length > 0) {
            this.messages = [...this.messages];
            this.cdr.detectChanges();
          }
        }, 50);
      }
    } else {
      // No active conversation - show empty state
      this.messages = [];
      this.ArtifactsByDetailId?.clear();
      this.SystemArtifactsByDetailId?.clear();
      this.ArtifactCount = 0;
      this.ArtifactCountDisplay = 0;
      this.MemberCount = 1;
      this.IsLoadingConversation = false;
      this.currentlyLoadingConversationId = null;
      this.lastLoadedConversationId = null;
      this.artifactMapConversationId = null;
      this.agentStateService.stopPolling();
      this.conversationLoadEnded$?.next();
    }
  }

  private _cachedInputsArray: Array<{conversationId: string; conversationName: string | null}> = [];
  private _cachedInputsKey = '';

  /** Max hidden composers kept mounted for draft/state preservation; older idle ones are unmounted. */
  private static readonly MAX_CACHED_MESSAGE_INPUTS = 10;

  /** Stable case-normalized track key for `@for` so case-only UUID changes reuse the mounted composer. */
  public NormalizeCachedInputId(conversationId: string): string {
    return NormalizeUUID(conversationId);
  }

  private findMessageInputCacheEntry(
    conversationId: string
  ): { key: string; meta: { conversationId: string; conversationName: string | null } } | undefined {
    const exact = this.messageInputMetadataCache.get(conversationId);
    if (exact) {
      return { key: conversationId, meta: exact };
    }
    for (const [key, meta] of this.messageInputMetadataCache.entries()) {
      if (UUIDsEqual(key, conversationId)) {
        return { key, meta };
      }
    }
    return undefined;
  }

  private resolveConversationNameForCache(conversationId: string): string | null {
    const activeConv = this.Conversation;
    if (activeConv?.Name && (!activeConv.ID || UUIDsEqual(activeConv.ID, conversationId))) {
      return activeConv.Name;
    }
    return this.engine?.GetConversation?.(conversationId)?.Name || null;
  }

  private syncCachedMessageInputName(conversationId: string, name: string): void {
    if (!this.messageInputMetadataCache || !conversationId || !name) {
      return;
    }
    const found = this.findMessageInputCacheEntry(conversationId);
    if (found && found.meta.conversationName !== name) {
      this.messageInputMetadataCache.set(found.key, {
        ...found.meta,
        conversationName: name,
      });
    }
  }

  private findMessageInputComponent(conversationId: string): MessageInputComponent | undefined {
    if (!this.messageInputComponents || !conversationId) {
      return undefined;
    }
    return this.messageInputComponents.find(component =>
      UUIDsEqual(component.ConversationId ?? component.conversationId, conversationId)
    );
  }

  /**
   * True when a cached hidden composer for `candidateId` is idle and safe to unmount.
   * Never evicts the newly-activated conversation, a conversation awaiting auto-send of
   * `PendingMessage`, a conversation hosting a live voice session, a conversation with
   * running tasks in `ActiveTasksService`, or a mounted composer with in-flight streaming
   * callbacks / DB watches / unsent file attachments (`HasActiveWork`).
   */
  private canEvictCachedMessageInput(candidateId: string, activeConversationId: string): boolean {
    if (UUIDsEqual(candidateId, activeConversationId) || UUIDsEqual(candidateId, this.ConversationId)) {
      return false;
    }
    if (this._pendingMessage && this.ShouldDeliverPendingMessageTo(candidateId)) {
      return false;
    }
    if (this.RealtimeSession?.IsActiveFor?.(candidateId)) {
      return false;
    }
    if (this.activeTasks?.HasActiveTasksForConversation?.(candidateId)) {
      return false;
    }
    const mounted = this.findMessageInputComponent(candidateId);
    if (mounted?.HasActiveWork) {
      return false;
    }
    return true;
  }

  /**
   * Registers `conversationId` as the most-recently-used composer and unmounts the
   * least-recently-used idle ones beyond the cap. Each cache entry keeps a live
   * `mj-message-input` component, so without a bound memory grows with every
   * conversation visited. Composers actively running an agent turn, holding unsent
   * file attachments, or hosting a live voice call are skipped until idle. Drafts
   * live in the draft store, so an evicted composer's frozen restore snapshot is
   * dropped to let a remount re-read the latest draft.
   */
  private touchMessageInputCache(conversationId: string): void {
    const existing = this.findMessageInputCacheEntry(conversationId);
    if (existing) {
      this.messageInputMetadataCache.delete(existing.key); // re-insert to refresh recency & align casing
    }
    const conversationName =
      existing?.meta.conversationName ?? this.resolveConversationNameForCache(conversationId);
    this.messageInputMetadataCache.set(conversationId, {
      conversationId,
      conversationName,
    });

    if (this.messageInputMetadataCache.size <= ConversationChatAreaComponent.MAX_CACHED_MESSAGE_INPUTS) {
      return;
    }

    for (const [candidateKey, entry] of [...this.messageInputMetadataCache.entries()]) {
      if (this.messageInputMetadataCache.size <= ConversationChatAreaComponent.MAX_CACHED_MESSAGE_INPUTS) {
        break;
      }
      if (!this.canEvictCachedMessageInput(entry.conversationId, conversationId)) {
        continue;
      }
      this.messageInputMetadataCache.delete(candidateKey);
      this.initialDraftSnapshots?.delete(NormalizeUUID(entry.conversationId));
    }
  }

  /**
   * Returns array of cached message-input metadata for rendering.
   * This allows multiple message-input components to exist simultaneously (hidden)
   * preserving their state when switching conversations.
   * Memoized on cache contents so template `@for` loops receive a stable array reference across CD ticks.
   */
  public GetCachedInputs(): Array<{conversationId: string; conversationName: string | null}> {
    if (this.messageInputMetadataCache.size === 0) {
      return this._cachedInputsArray.length === 0 ? this._cachedInputsArray : (this._cachedInputsArray = []);
    }
    let key = '';
    for (const [id, meta] of this.messageInputMetadataCache.entries()) {
      key += `${id}:${meta.conversationName ?? ''}|`;
    }
    if (key !== this._cachedInputsKey) {
      this._cachedInputsKey = key;
      this._cachedInputsArray = Array.from(this.messageInputMetadataCache.values());
    }
    return this._cachedInputsArray;
  }

  /** @deprecated Use {@link GetCachedInputs}. */
  public getCachedInputs(): Array<{conversationId: string; conversationName: string | null}> {
    return this.GetCachedInputs();
  }

  /**
   * Focus the message input inside the empty state component.
   * Uses a delay to allow Angular to render the empty state if it's being created.
   */
  private focusEmptyStateInput(): void {
    setTimeout(() => {
      if (this.emptyStateComponent) {
        this.emptyStateComponent.FocusInput();
      }
    }, 150);
  }

  /**
   * Get the message input component for the current conversation.
   * Since we cache multiple message-input instances (one per visited conversation),
   * we need to find the one that matches the current conversationId.
   */
  private getActiveMessageInputComponent(): MessageInputComponent | undefined {
    if (!this.ConversationId) {
      return undefined;
    }
    return this.findMessageInputComponent(this.ConversationId);
  }

  private async loadMessages(conversationId: string, loadToken: number): Promise<void> {
    try {
      // WINDOWED read: only the newest page of the transcript, not the whole conversation.
      // The store owns the loaded window and its paging cursors; the engine's full-history
      // LoadConversationDetails stays untouched for agent/server callers. There is no
      // forceRefresh here — a window is always fetched fresh, so no cache can go stale.
      //
      // DELIBERATE TRADE, both directions. The path this replaced went through
      // LoadConversationDetails, which cached per conversation id in the engine's
      // `_detailCache` — so re-entering a conversation you had already opened was instant
      // with zero database work. `LoadLatest` always fetches, so every re-entry now costs a
      // window read plus the follow-ups in LoadDetailWindow's round-trip profile. For a user
      // tabbing between a handful of conversations that is a REGRESSION against the old
      // behaviour, on a change whose headline is that opening a conversation got cheaper.
      //
      // Accepted for now because the win it buys is unbounded (first open no longer scales
      // with conversation length) and the loss is bounded (a fixed handful of queries), and
      // because the obvious remedy — caching partial windows — is exactly the thing that must
      // never leak into `_detailCache`, where `GetAgentContextWindow` would read it as
      // complete history. A separate `_partialDetailCache` is the shape to reach for if
      // measurement says re-entry is worth it. Measure before building it.
      // Pins are counted separately: a pin can sit far below the window's oldest Sequence,
      // and the pins panel must list ALL of them on the open view's path, not just the ones
      // currently on screen.
      // Fork rows load alongside the window: the scope and the fork summaries need them. The
      // pin count reads after the fork rows, because its filter is the scope of the open view's
      // path. First paint waits for the longer of the window read and the fork rows plus the pin
      // count. The count stays awaited: the load token only stops a count whose conversation load
      // was replaced, so a count still running when a view change starts in this load could
      // overwrite the new view's count.
      const [, branches] = await Promise.all([
        this.loadWindowForOpenView(conversationId),
        this.loadBranchesAndPinCount(conversationId, loadToken)
      ]);
      if (!this.isActiveConversationLoad(conversationId, loadToken)) {
        return;
      }
      this.setBranchRows(conversationId, branches);
      this.applyWindowSnapshot();
      const snapshot = this.windowStore.GetSnapshot();
      // The text and scope are known. Attachments, task restoration and
      // reconnection must not hold back the transcript or first composer.
      if (this.IsLoadingConversation && !snapshot.LoadFailed) {
        this.IsLoadingConversation = false;
        this.cdr.detectChanges();
      }

      // Check for missed completions (user navigated away, agent completed, user returned)
      for (const message of this.messages) {
        if (message.Status === 'In-Progress' && message.ID) {
          const recentCompletion = this.streamingService.GetRecentCompletion(message.ID);
          if (recentCompletion) {
            LogStatusEx({message: `📥 Found missed completion for message ${message.ID}, handling...`, verboseOnly: true});
            const viewToken = this.viewReloadToken;
            await this.handleMessageCompletion(message, recentCompletion.agentRunId, conversationId, loadToken);
            if (viewToken !== this.viewReloadToken || !this.isActiveConversationLoad(conversationId, loadToken)) {
              return;
            }
            this.streamingService.ClearRecentCompletion(message.ID);
          }
        }
      }

      this.followTranscript('load');

      // Process peripheral data (agent runs, artifacts, ratings, attachments) from engine cache
      await this.loadPeripheralData(conversationId, snapshot, loadToken);
      if (!this.isActiveConversationLoad(conversationId, loadToken)) {
        return;
      }

      await this.detectAndReconcileAgentRuns(conversationId, loadToken);
      if (!this.isActiveConversationLoad(conversationId, loadToken)) {
        return;
      }
      await this.handlePendingArtifactNavigation();

    } catch (error) {
      if (!this.isActiveConversationLoad(conversationId, loadToken)) {
        return;
      }
      console.error('Error loading messages:', error);
      // Keep the current transcript and sends received during the read. A cached
      // switch may still have the previous conversation's rows until first paint.
      this.messages = this.messages.filter(row => UUIDsEqual(row.ConversationID, conversationId));
    }
  }

  /**
   * Reads the store's loaded window into the transcript: messages, user avatars, attachment
   * support and in-progress message IDs.
   */
  private applyWindowSnapshot(): void {
    const snapshot = this.windowStore.GetSnapshot();
    this.messages = snapshot.Details;
    this.windowView = this.OpenView;

    // Copy user avatars from the window result
    this.UserAvatarMap.clear();
    for (const [userId, avatar] of snapshot.UserAvatars) {
      this.UserAvatarMap.set(userId, {
        imageUrl: avatar.ImageURL,
        iconClass: avatar.IconClass
      });
    }
    this.markUserAvatarMapChanged();

    this.updateAttachmentSupport();

    // Detect in-progress messages for streaming reconnection
    this.InProgressMessageIds = [...this.messages
      .filter(m => m.Status === 'In-Progress')
      .map(m => m.ID)];

    if (this.InProgressMessageIds.length > 0) {
      LogStatusEx({message: `🔌 Detected ${this.InProgressMessageIds.length} in-progress messages for reconnection`, verboseOnly: true});
    }
  }

  /**
   * The conversation's fork rows. An empty list when they cannot be read, so the transcript
   * still loads.
   */
  private async loadBranchesOrEmpty(conversationId: string): Promise<ConversationBranchRow[]> {
    return (await this.loadBranchesOrNull(conversationId)) ?? [];
  }

  /** The conversation's fork rows; null when they cannot be read. */
  private async loadBranchesOrNull(conversationId: string): Promise<ConversationBranchRow[] | null> {
    try {
      return await ConversationEngine.LoadBranchesFresh(conversationId, this.CurrentUser, this.ProviderToUse);
    } catch (error) {
      console.error(`Failed to load branches for conversation ${conversationId}:`, error);
      return null;
    }
  }

  /**
   * Loads the fork rows and keeps them, starts the fork summary read, then counts the pins
   * in the scope of the open view's path. Keeps and counts nothing when a newer conversation
   * load started.
   */
  private async loadBranchesAndPinCount(conversationId: string, loadToken: number): Promise<ConversationBranchRow[]> {
    const branches = await this.loadBranchesOrEmpty(conversationId);
    if (!this.isActiveConversationLoad(conversationId, loadToken)) {
      return branches;
    }
    this.setBranchRows(conversationId, branches);
    void this.loadForkSummaries(conversationId, branches, loadToken);
    try {
      await this.loadPinnedMessageCount(conversationId, loadToken);
    } catch (error) {
      // A rejected pin count must not abort the parallel transcript read.
      console.error('Failed to load pinned message count:', error);
    }
    return branches;
  }


  /**
   * Reads only the PIN COUNT on conversation open.
   *
   * `count_only` returns no rows at all — the chip needs a number, and the panel needs
   * nothing until it is opened. Hydrating every pin here put an unbounded `entity_object`
   * read on the critical path of a change whose whole point is a bounded open, and because
   * it was awaited AFTER the window load it also delayed first paint.
   *
   * The entities load in {@link hydratePinnedMessages}, on first panel open.
   */
  private async loadPinnedMessageCount(conversationId: string, loadToken: number): Promise<void> {
    const rv = RunView.FromMetadataProvider(this.ProviderToUse);
    const result = await rv.RunView<MJConversationDetailEntity>({
      EntityName: 'MJ: Conversation Details',
      ExtraFilter: `${ConversationEngine.LiveRowsFilter(ConversationEngine.ScopeFilter(this.openViewScope(conversationId)))} AND [IsPinned]=1`,
      ResultType: 'count_only'
    }, this.CurrentUser);

    if (!this.isActiveConversationLoad(conversationId, loadToken)) {
      return;
    }
    this.windowStore.SetPinnedCount(result.Success ? result.TotalRowCount ?? 0 : 0);
  }

  /**
   * Hydrates the pins panel's rows — first panel open only.
   *
   * Deliberately unbounded: the panel's contract is that it lists EVERY pin, including ones
   * below the loaded window, and by this point the user has explicitly asked for them.
   *
   * `entity_object` is required, not incidental — {@link onUnpinFromPanel} mutates `IsPinned`
   * and calls `.Save()` on these instances directly, so `'simple'` would break unpinning
   * from the panel with no error at all.
   */
  private async hydratePinnedMessages(conversationId: string): Promise<void> {
    const rv = RunView.FromMetadataProvider(this.ProviderToUse);
    const result = await rv.RunView<MJConversationDetailEntity>({
      EntityName: 'MJ: Conversation Details',
      ExtraFilter: `${ConversationEngine.LiveRowsFilter(ConversationEngine.ScopeFilter(this.openViewScope(conversationId)))} AND [IsPinned]=1`,
      OrderBy: 'Sequence DESC',   // newest pin first — the panel's order
      ResultType: 'entity_object'
    }, this.CurrentUser);

    if (!this.isActiveConversation(conversationId)) {
      return;
    }
    if (!result.Success) {
      console.error('Failed to load pinned messages:', result.ErrorMessage);
      return;   // keep the count — the chip stays honest even though the panel is empty
    }
    this.windowStore.SetPinnedDetails(result.Results ?? []);
    this.pinsHydrated = true;
  }

  /**
   * Reads the pin count in the scope of the open view's path and, when the pins panel's rows
   * are loaded, reads those rows again too. A read that throws is logged and changes nothing.
   */
  private async reloadPinsForScope(conversationId: string, loadToken: number): Promise<void> {
    try {
      await this.loadPinnedMessageCount(conversationId, loadToken);
      if (this.pinsHydrated && this.isActiveConversationLoad(conversationId, loadToken)) {
        await this.hydratePinnedMessages(conversationId);
      }
    } catch (error) {
      console.error(`Failed to read the pins for conversation ${conversationId}:`, error);
    }
  }


  /**
   * Reshapes one detail's artifacts into the UI's `LazyArtifactInfo` lists, splitting the
   * system-only ones out. Shared by the full rebuild and the incremental prepend so the two
   * can never disagree about how an artifact becomes a card.
   */
  private applyArtifactsForDetail(detailId: string, artifacts: ArtifactJSON[]): void {
    const artifactList: LazyArtifactInfo[] = [];
    const systemArtifactList: LazyArtifactInfo[] = [];

    for (const artifactData of artifacts) {
      const lazyInfo = new LazyArtifactInfo(artifactData, this.CurrentUser);
      if (artifactData.Visibility === 'System Only') {
        systemArtifactList.push(lazyInfo);
      } else {
        artifactList.push(lazyInfo);
      }
    }

    if (artifactList.length > 0) {
      this.ArtifactsByDetailId.set(detailId, artifactList);
    }
    if (systemArtifactList.length > 0) {
      this.SystemArtifactsByDetailId.set(detailId, systemArtifactList);
    }
  }

  /**
   * Extends the display maps with JUST the rows a prepend added.
   *
   * The counterpart to {@link loadPeripheralData}, which clears and rebuilds all four maps
   * over the whole accumulated window, re-queries attachments for every loaded id, and
   * re-allocates every `LazyArtifactInfo`. Paying that per page makes ordinary scroll-up
   * paging quadratic — ten pages back re-queries attachments for roughly fifty-five pages'
   * worth of ids — which, stacked on the per-page round trips documented on
   * `LoadDetailWindow`, ends up costing more than the single full load this feature replaced.
   *
   * Everything here is scoped to `newDetails`, so the cost is proportional to the PAGE. The
   * store already accumulates peripherals correctly across pages, so the snapshot's maps are
   * read only at the new ids.
   *
   * @param newDetails - Rows present in the snapshot that were not already rendered
   */
  private async mergePeripheralsForNewRows(
    conversationId: string,
    snapshot: ConversationDetailWindowSnapshot,
    newDetails: MJConversationDetailEntity[],
    loadToken = this.conversationLoadToken,
    viewToken = this.viewReloadToken
  ): Promise<void> {
    if (!this.isCurrentViewContext(conversationId, viewToken, loadToken)) {
      return;
    }
    const newIds = newDetails.map(d => d.ID).filter((id): id is string => !!id);

    // Merge, never clear — the rows already on screen keep the peripherals they were
    // rendered with.
    for (const detailId of newIds) {
      const agentRun = snapshot.AgentRunsByDetailId.get(detailId);
      if (agentRun) {
        this.AgentRunsByDetailId.set(detailId, agentRun as MJAIAgentRunEntityExtended);
      }
      const artifacts = snapshot.ArtifactsByDetailId.get(detailId);
      if (artifacts) {
        this.applyArtifactsForDetail(detailId, artifacts);
      }
      const ratings = snapshot.RatingsByDetailId.get(detailId);
      if (ratings) {
        this.RatingsByDetailId.set(detailId, ratings);
      }
    }

    if (newIds.length > 0) {
      const attachmentsMap = await this.attachmentService.loadAttachmentsForMessages(newIds, this.CurrentUser);
      if (!this.isCurrentViewContext(conversationId, viewToken, loadToken)) {
        return;
      }
      for (const [detailId, attachments] of attachmentsMap) {
        this.AttachmentsByDetailId.set(detailId, attachments);
      }
    }

    // Session meta MERGES here rather than replacing: an older page's sessions are additional
    // cards, and replacing would strip the status chips off the ones already rendered.
    const sessionMeta = await this.fetchRealtimeSessionMeta(newDetails, conversationId, loadToken);
    if (sessionMeta === null || !this.isCurrentViewContext(conversationId, viewToken, loadToken)) {
      return;
    }
    if (sessionMeta.size > 0) {
      this.RealtimeSessionMetaMap = new Map([...this.RealtimeSessionMetaMap, ...sessionMeta]);
    }

    const newRunIds = newIds
      .map(id => this.AgentRunsByDetailId.get(id)?.ID)
      .filter((id): id is string => !!id);
    if (newRunIds.length > 0) {
      await this.loadHandoffStepsForRunIds(newRunIds, conversationId, loadToken);
      if (!this.isCurrentViewContext(conversationId, viewToken, loadToken)) {
        return;
      }
    } else {
      this.rebuildHandoffsMap();
    }

    // A page of OLDER artifacts just entered the map. Any artifact-panel baseline taken before
    // this point can no longer be diffed against the map for creations — these arrived from
    // history, not from a run. See snapshotArtifactPanelBaseline.
    this.artifactMapGeneration++;

    // New references so the message list's ngOnChanges sees the extended maps.
    this.AgentRunsByDetailId = new Map(this.AgentRunsByDetailId);
    this.ArtifactsByDetailId = new Map(this.ArtifactsByDetailId);
    this.RatingsByDetailId = new Map(this.RatingsByDetailId);
    this.SystemArtifactsByDetailId = new Map(this.SystemArtifactsByDetailId);
    this.AttachmentsByDetailId = new Map(this.AttachmentsByDetailId);

    this._combinedArtifactsMap = null;
    this.ArtifactCount = this.calculateUniqueArtifactCount();
    this.updateArtifactCountDisplay();
  }

  /**
   * Builds the display maps (agent runs, artifacts, ratings) for the LOADED WINDOW.
   *
   * The peripherals arrive with the window itself — `ConversationEngine.LoadDetailWindow`
   * batches them in one `RunViews` scoped to the window's detail IDs — so this method only
   * reshapes them for the UI and issues no queries of its own.
   *
   * @param snapshot - The loaded window, from `windowStore.GetSnapshot()`. Passed in rather
   *   than read from the engine's `_detailCache`, which the windowed path never populates.
   */
  private async loadPeripheralData(
    conversationId: string,
    snapshot: ConversationDetailWindowSnapshot,
    loadToken = this.conversationLoadToken
  ): Promise<void> {
    const viewToken = this.viewReloadToken;
    if (!this.isCurrentConversationContext(conversationId, loadToken)) {
      return;
    }

    // Skip if we've already processed peripheral data for this conversation.
    if (this.lastLoadedConversationId && UUIDsEqual(this.lastLoadedConversationId, conversationId)) {
      return;
    }

    try {
      const cacheEntry = snapshot;

      // Reset marker before clearing maps so an aborted load cannot skip rebuilding on return
      this.lastLoadedConversationId = null;

      // Clear and rebuild component maps from the window's peripherals
      this.AgentRunsByDetailId.clear();
      this.ArtifactsByDetailId.clear();
      this.SystemArtifactsByDetailId.clear();
      this.RatingsByDetailId.clear();
      this.handoffStepsByRunId.clear();

      // Copy agent runs from engine (cast to extended type for UI compatibility)
      for (const [detailId, agentRun] of cacheEntry.AgentRunsByDetailId) {
        this.AgentRunsByDetailId.set(detailId, agentRun as MJAIAgentRunEntityExtended);
      }

      // Convert ArtifactJSON[] from engine cache into LazyArtifactInfo[] for UI
      for (const [detailId, artifacts] of cacheEntry.ArtifactsByDetailId) {
        this.applyArtifactsForDetail(detailId, artifacts);
      }
      this.artifactMapConversationId = conversationId;

      // Copy ratings from engine cache
      for (const [detailId, ratings] of cacheEntry.RatingsByDetailId) {
        this.RatingsByDetailId.set(detailId, ratings);
      }

      // Load attachments, realtime session meta, and handoff steps concurrently
      this.AttachmentsByDetailId.clear();
      const messageIds = cacheEntry.Details.map(d => d.ID).filter((id): id is string => !!id);
      const runIds = Array.from(this.AgentRunsByDetailId.values())
        .map(r => r?.ID)
        .filter((id): id is string => !!id);

      const [attachmentsMap, sessionMeta] = await Promise.all([
        messageIds.length > 0
          ? this.attachmentService.loadAttachmentsForMessages(messageIds, this.CurrentUser)
          : Promise.resolve(null),
        this.fetchRealtimeSessionMeta(cacheEntry.Details, conversationId, loadToken),
        this.loadHandoffStepsForRunIds(runIds, conversationId, loadToken),
      ]);
      if (viewToken !== this.viewReloadToken || !this.isCurrentConversationContext(conversationId, loadToken)) {
        return;
      }
      if (attachmentsMap) {
        for (const [detailId, attachments] of attachmentsMap) {
          this.AttachmentsByDetailId.set(detailId, attachments);
        }
      }
      if (sessionMeta !== null) {
        this.RealtimeSessionMetaMap = sessionMeta;
      }

      // Create new Map references to trigger Angular change detection
      this.AgentRunsByDetailId = new Map(this.AgentRunsByDetailId);
      this.ArtifactsByDetailId = new Map(this.ArtifactsByDetailId);
      this.RatingsByDetailId = new Map(this.RatingsByDetailId);
      this.SystemArtifactsByDetailId = new Map(this.SystemArtifactsByDetailId);
      this.AttachmentsByDetailId = new Map(this.AttachmentsByDetailId);

      // Clear combined cache since we loaded new artifacts
      this._combinedArtifactsMap = null;

      // Update artifact count for header display
      this.ArtifactCount = this.calculateUniqueArtifactCount();
      this.updateArtifactCountDisplay();

      this.lastLoadedConversationId = conversationId;

      // Trigger message re-render now that peripheral data is loaded
      this.messages = [...this.messages];
      this.cdr.detectChanges();
    } catch (error) {
      if (viewToken !== this.viewReloadToken || !this.isCurrentConversationContext(conversationId, loadToken)) return;
      console.error('Failed to process peripheral data:', error);
      this.lastLoadedConversationId = null;
      this.artifactMapConversationId = null;
    }
  }

  private async loadHandoffStepsForRunIds(
    runIds: readonly string[],
    conversationId?: string | null,
    loadToken = this.conversationLoadToken,
  ): Promise<void> {
    if (runIds.length > 0) {
      const viewToken = this.viewReloadToken;
      const steps = await LoadHandoffStepsForRuns(
        this.ProviderToUse,
        runIds,
      );
      if (
        viewToken !== this.viewReloadToken ||
        (conversationId != null && !this.isCurrentConversationContext(conversationId, loadToken))
      ) {
        return;
      }
      for (const step of steps) {
        if (step && step.ID && step.AgentRunID && (!step.StepType || step.StepType === 'Handoff')) {
          this.handoffStepsByRunId.set(step.ID, step);
        }
      }
    }
    this.rebuildHandoffsMap();
  }

  private rebuildHandoffsMap(): void {
    const stepsMap = this.handoffStepsByRunId;
    if (!stepsMap || stepsMap.size === 0 || !this.AgentRunsByDetailId || this.AgentRunsByDetailId.size === 0) {
      if (!this.HandoffsByDetailId || this.HandoffsByDetailId.size > 0) {
        this.HandoffsByDetailId = new Map();
      }
      return;
    }
    const engineAgents = AIEngineBase.Instance?.ReadableAgents ?? [];
    const agents =
      this.conversationManagerAgent &&
      !engineAgents.some(a => UUIDsEqual(a.ID, this.conversationManagerAgent?.ID))
        ? [this.conversationManagerAgent, ...engineAgents]
        : engineAgents;
    let presets: MJAIAgentConfigurationEntity[] = [];
    try {
      presets = AIEngineBase.Instance?.AgentConfigurations ?? [];
    } catch {
      // Permission-constrained users (e.g. Space Participant) may lack MJ: AI Agent Configurations read access.
    }
    this.HandoffsByDetailId = BuildHandoffsByDetailId({
      Messages: this.messages ?? [],
      AgentRunsByDetailId: this.AgentRunsByDetailId,
      HandoffSteps: Array.from(stepsMap.values()),
      Agents: agents,
      Presets: presets,
    });
  }

  /**
   * Loads the `MJ: AI Agent Sessions` rows referenced by the conversation's
   * session-stamped details (one batched lookup, narrow fields, only when stamped rows
   * exist) and rebuilds {@link realtimeSessionMetaMap} so the timeline's session cards
   * can show the agent name and a status / close-reason chip. TOLERANT by design: any
   * failure leaves the map empty — cards degrade to their generic label.
   */
  private async loadRealtimeSessionMeta(details: MJConversationDetailEntity[], conversationId?: string, loadToken?: number): Promise<void> {
    const metaMap = await this.fetchRealtimeSessionMeta(details, conversationId, loadToken);
    if (metaMap === null) {
      return;                 // stale load — the conversation changed underneath
    }
    // New reference so the message list's ngOnChanges sees the update
    this.RealtimeSessionMetaMap = metaMap;
  }

  /**
   * Reads the session rows for `details` and returns them, WITHOUT deciding what happens to
   * the component's map.
   *
   * Split from {@link loadRealtimeSessionMeta} because the two callers want opposite
   * policies: a full (re)load replaces the map, while prepending an older page must merge —
   * replacing there would strip the status chips off every session card already on screen.
   *
   * @returns The fetched meta, or null when the conversation changed mid-read.
   */
  private async fetchRealtimeSessionMeta(
    details: MJConversationDetailEntity[],
    conversationId?: string,
    loadToken?: number
  ): Promise<Map<string, RealtimeSessionTimelineMeta> | null> {
    // Collecting the ids and mapping the rows both live in the runtime, so the React Native thread
    // keys its map the same way (NormalizeUUID) and parses ClosedAt the same way. The query itself
    // stays here — it is the one part that is genuinely host-specific.
    const sessionIds = CollectRealtimeSessionIDs(details);

    let metaMap = new Map<string, RealtimeSessionTimelineMeta>();
    if (sessionIds.length > 0) {
      try {
        const idList = sessionIds.map(id => `'${id.replace(/'/g, "''")}'`).join(',');
        const rv = RunView.FromMetadataProvider(this.ProviderToUse);
        const result = await rv.RunView<RealtimeSessionMetaRow>({
          EntityName: 'MJ: AI Agent Sessions',
          ExtraFilter: `ID IN (${idList})`,
          Fields: [...REALTIME_SESSION_META_FIELDS],
          ResultType: 'simple'
        });
        if (result.Success) {
          metaMap = MapRealtimeSessionMeta(result.Results);
        }
      } catch (error) {
        console.warn('Failed to load realtime session meta — session cards render without status chips:', error);
      }
    }
    if (conversationId && !this.isCurrentConversationContext(conversationId, loadToken)) {
      return null;
    }
    return metaMap;
  }

  /**
   * REMOVED: Active tasks should only track currently-running tasks in this browser session.
   * Database tasks with 'In-Progress' status are shown in the Tasks dropdown via loadDatabaseTasks().
   * Restoring them here causes duplicate "Agent Processing..." entries.
   */
  private async restoreActiveTasks(conversationId: string): Promise<void> {
    // Intentionally empty - ActiveTasksService only tracks in-memory running tasks
    // Database tasks are loaded separately by TasksDropdownComponent
  }

  /**
   * A streamed delta landed on an in-progress message (MessageInputComponent.MessageStreamed).
   * Unlike {@link OnMessageSent} this does not replace the `messages` array: that rebuilt the
   * whole timeline, re-measured the mounted range and armed a scroll-to-bottom timer on every
   * delta, which is what made a streaming reply flash and jump. The bubble is refreshed in place
   * and the viewport is kept steady. With `ReadReplyFromTop` the turn lands at its top once, on
   * the first delta, and the reply grows beneath it; otherwise the bottom is pinned in the same
   * frame as the DOM update, so the growth and the scroll paint together.
   */
  public OnMessageStreamed(message: MJConversationDetailEntity): void {
    if (!this.isActiveConversation(message.ConversationID) || message.Status !== 'In-Progress') {
      return;
    }
    // A frame of a reply written in another view is not on screen here: it only refreshes the fork summaries.
    if (!IsRowInOpenView(this.OpenView, message)) {
      if (message.BranchID != null) {
        this.scheduleForkSummaryRefresh();
      }
      return;
    }
    const index = this.messages.findIndex(m => UUIDsEqual(m.ID, message.ID));
    if (index >= 0 && this.messages[index] !== message) {
      if (this.isSettled(this.messages[index])) {
        return; // a frame that outlived completion; the completion path owns the bubble
      }
      // Keep the array and the window pointing at the entity the stream mutates, in place: a new
      // array reference would rebuild the timeline, which is the cost this path exists to avoid.
      this.messages[index] = message;
      this.replaceDisplayedRow(message);
      this.windowStore.ApplyLocalDetail(message);
    }
    const rootId = this.collapsedThreadRootId(message);
    if (rootId !== null) {
      if (index < 0) {
        // A hidden reply's first frame: the full path adds the row once; later frames patch it in place above.
        this.ngZone.run(() => void this.OnMessageSent(message));
        return;
      }
      const root = (this.messages ?? []).find(m => UUIDsEqual(m.ID, rootId));
      if (root) {
        this.messageListComponent?.RefreshRenderedMessage(root);
      }
      return;
    }
    if (!this.messageListComponent?.RefreshRenderedMessage(message)) {
      // The first delta can beat the bubble's own render; the full path handles that one update.
      this.ngZone.run(() => void this.OnMessageSent(message));
      return;
    }
    this.followTranscript('stream', message);
  }

  /** Drops a landing still queued or retrying, so it cannot resolve after a newer one. */
  private cancelPendingLanding(): void {
    this.pendingTurnStartMessageId = null;
    if (this.turnStartRetryHandle) {
      clearTimeout(this.turnStartRetryHandle);
      this.turnStartRetryHandle = null;
    }
  }

  async OnMessageSent(message: MJConversationDetailEntity): Promise<void> {
    this.nameForkFromFirstSend(message);
    // A row of the active conversation written in another view (a turn started in Main while a
    // fork is open) is not on screen here and is not this view's send: it changes no draft.
    if (UUIDsEqual(message.ConversationID, this.ConversationId) && !this.acceptRowForOpenView(message)) {
      return;
    }
    // A saved local turn can be correlated by ID even when a subscription
    // delivered the real row first. An agent update never owns the user's draft.
    const sent = this.outgoing?.size ? [...this.outgoing.values()].find(turn =>
      turn.Stage === 'saved' && UUIDsEqual(turn.DetailID, message.ID)
      && UUIDsEqual(turn.ConversationID, message.ConversationID)) : undefined;
    if (sent) {
      this.outgoing.delete(sent.AttemptID);
      const input = this.findMessageInputComponent(sent.ConversationID);
      if (input && !input.GetSerializedDraft()) {
        this.draftStore.ClearDraft(sent.ConversationID);
        this.initialDraftSnapshots.delete(sent.ConversationID.trim().toLowerCase());
      }
    }

    // Guard: ignore events from hidden message-input instances belonging to other conversations.
    // Multiple inputs are kept alive in the DOM cache (one per visited conversation) and all
    // emit events to this single parent. Without this check, a background agent's response
    // for conversation A would pollute conversation B's message list.
    if (!UUIDsEqual(message.ConversationID, this.ConversationId)) {
      // Invalidate that conversation's cache so fresh data loads when the user switches back
      if (message.ConversationID) {
        this.resetComponentState(message.ConversationID);
      }
      return;
    }

    // Replace only the matching setup indicator. Unrelated live agent messages can
    // arrive while a different send is awaiting its reply in the same conversation.
    if (message.Role === 'AI' && message.ParentID && this.outgoing?.size) {
      for (const turn of this.outgoing.values()) {
        if (turn.Stage === 'preparing' && UUIDsEqual(turn.DetailID, message.ParentID)
            && UUIDsEqual(turn.ConversationID, message.ConversationID)) {
          this.outgoing.delete(turn.AttemptID);
        }
      }
    }

    // Mirror the row into the loaded window so its NewestSequence tracks live appends.
    // Local path only — the entity is already in hand, so this issues no query.
    this.windowStore.ApplyLocalDetail(message);

    // Check if message already exists in the array (by ID) to prevent duplicates
    // Messages can be emitted multiple times as they're updated (e.g., status changes)
    // An agent reply's placeholder takes the server row's ID when the run is acknowledged; a refresh may already have
    // brought that row in, so other copies of the ID are dropped.
    const upsert = UpsertMessageById(this.messages, message);
    this.messages = upsert.Messages;

    if (!upsert.Existed) {
      // Ensure current user is in the avatar map for new messages
      this.ensureCurrentUserInAvatarMap();

      // Invalidate cache when new message is added.
      // Without this, navigating away and back would load stale cached data
      // that doesn't include this new message.
      if (this.ConversationId) {
        this.resetComponentState(this.ConversationId);
      }
    }

    // Read files even if a refresh saw the row mid-upload. Local text-only
    // sends need no lookup. Other rows can have files, but need not wait.
    if (sent ? sent.Attachments.length > 0 : !upsert.Existed) {
      void this.loadAttachmentsForMessage(message.ID, message.ConversationID);
    }

    // A host turn can finish before this row is on screen. The completion is already in the
    // streaming service's replay window; apply it the way a conversation load does, so the
    // row does not stay In-Progress until the conversation is opened again. Register the row
    // for the live callback either way — an update of an existing In-Progress row included.
    if (message.Status === 'In-Progress' && message.ID) {
      const entityMap = (this.inProgressIdByEntity ??= new WeakMap());
      const previousId = entityMap.get(message);
      entityMap.set(message, message.ID);
      const withoutPrevious =
        previousId && !UUIDsEqual(previousId, message.ID)
          ? this.InProgressMessageIds.filter((id) => !UUIDsEqual(id, previousId))
          : this.InProgressMessageIds;
      if (!withoutPrevious.some((id) => UUIDsEqual(id, message.ID))) {
        this.InProgressMessageIds = [...withoutPrevious, message.ID];
      } else if (withoutPrevious !== this.InProgressMessageIds) {
        this.InProgressMessageIds = withoutPrevious;
      }
      const recentCompletion = this.streamingService.GetRecentCompletion(message.ID);
      if (recentCompletion) {
        const viewToken = this.viewReloadToken;
        const loadToken = this.conversationLoadToken;
        await this.handleMessageCompletion(message, recentCompletion.agentRunId, message.ConversationID, loadToken);
        if (viewToken !== this.viewReloadToken || !this.isCurrentConversationContext(message.ConversationID, loadToken)) return;
        this.streamingService.ClearRecentCompletion(message.ID);
      }
    } else if (this.isSettled(message)) {
      // The final frame of a reply can arrive as a plain send; it leaves the in-flight list here.
      this.dropSettledFromInFlight();
    }

    // Where the viewport goes: a fresh send follows — an in-place update of a message that
    // is already on screen must not re-run the send path's scroll or rebuild the handoffs map.
    if (!upsert.Existed) {
      this.rebuildHandoffsMap();
    }
    this.followTranscript(upsert.Existed ? 'update' : 'new', message);

    // Force change detection — zone.js 0.15 no longer patches graphql-ws WebSocket callbacks,
    // so progress updates that arrive via PubSub run outside Angular's zone. Without this,
    // the UI does not update when the messages array is modified from a streaming callback.
    this.cdr.detectChanges();
  }

  /** @deprecated Use {@link OnMessageSent}. */
  async onMessageSent(message: MJConversationDetailEntity): Promise<void> {
    return this.OnMessageSent(message);
  }

  OnInitialMessageAutoSendStarted(event: {conversationId: string}): void {
    if ((this.PendingMessage || this.PendingAttachments?.length) && this.isPendingMessageTarget(event.conversationId)) {
      this._pendingMessageReservedTargetId = event.conversationId;
    }
  }

  /** @deprecated Use {@link OnInitialMessageAutoSendStarted}. */
  onInitialMessageAutoSendStarted(event: {conversationId: string}): void {
    return this.OnInitialMessageAutoSendStarted(event);
  }

  OnInitialMessageAutoSendFailed(event: {conversationId: string}): void {
    if (UUIDsEqual(event.conversationId, this._pendingMessageReservedTargetId)) {
      this._pendingMessageReservedTargetId = null;
    }
  }

  /** @deprecated Use {@link OnInitialMessageAutoSendFailed}. */
  onInitialMessageAutoSendFailed(event: {conversationId: string}): void {
    return this.OnInitialMessageAutoSendFailed(event);
  }

  private isPendingMessageTarget(conversationId: string | null | undefined): boolean {
    return UUIDsEqual(conversationId, this.EffectivePendingMessageTarget);
  }

  /**
   * Loads attachments for a single message and adds them to the attachmentsByDetailId map.
   * Called after a new message is sent to ensure attachments are displayed immediately.
   */
  private async loadAttachmentsForMessage(messageId: string, conversationId: string | null | undefined): Promise<void> {
    try {
      const attachments = await this.attachmentService.loadAttachmentsForMessage(messageId, this.CurrentUser);
      if (!this.isActiveConversation(conversationId)) {
        return;
      }
      if (attachments.length > 0) {
        this.AttachmentsByDetailId.set(messageId, attachments);
        // Create new map reference to trigger Angular change detection
        this.AttachmentsByDetailId = new Map(this.AttachmentsByDetailId);
        this.cdr.markForCheck();
        LogStatusEx({message: `Loaded ${attachments.length} attachment(s) for message ${messageId}`, verboseOnly: true});
      }
    } catch (error) {
      console.warn('Failed to load attachments for message:', error);
    }
  }

  /**
   * Ensures the current user is in the avatar map
   * Called when new messages are created to ensure avatar data is available
   */
  private async ensureCurrentUserInAvatarMap(): Promise<void> {
    const userId = this.CurrentUser.ID;

    // If user already in map, skip
    if (this.UserAvatarMap.has(userId)) {
      return;
    }

    // Load the current user's avatar data
    const md = this.ProviderToUse;
    const userEntity = await md.GetEntityObject<MJUserEntity>('MJ: Users');
    await userEntity.Load(userId);

    this.UserAvatarMap.set(userId, {
      imageUrl: userEntity.UserImageURL || null,
      iconClass: userEntity.UserImageIconClass || null
    });
    this.markUserAvatarMapChanged();

    LogStatusEx({message: `👤 Added current user to avatar map`, verboseOnly: true});
  }

  /**
   * Handle agent run detected event from progress updates
   * This is called when the first progress update arrives with an agent run ID
   */
  async OnAgentRunDetected(event: {conversationId: string; conversationDetailId: string; agentRunId: string}): Promise<void> {
    // Guard: ignore events from a background conversation's (hidden, still-streaming) input
    // after a conversation swap. Without this, a background run would be written into the
    // active conversation's agent-run map and engine cache. See onMessageSent() for context.
    if (!this.isActiveConversation(event.conversationId)) {
      return;
    }
    await this.addAgentRunToMap(event.conversationId, event.conversationDetailId, event.agentRunId);
  }

  /** @deprecated Use {@link OnAgentRunDetected}. */
  async onAgentRunDetected(event: {conversationId: string; conversationDetailId: string; agentRunId: string}): Promise<void> {
    return this.OnAgentRunDetected(event);
  }

  /**
   * Handle message completion event from message-input
   * Refreshes the agent run data in-place to get final status and timestamps
   * Also reloads attachments created during agent execution (e.g., generated images)
   */
  async OnMessageComplete(event: {conversationId: string; conversationDetailId: string; agentId?: string}): Promise<void> {
    // Guard: ignore completion of a background conversation's run after a conversation swap.
    // Without this, a background run is refreshed into the active conversation's engine cache
    // (keyed by this.conversationId) and its attachments loaded into the active map.
    if (!this.isActiveConversation(event.conversationId)) {
      return;
    }

    const existingAgentRun = this.AgentRunsByDetailId.get(event.conversationDetailId);
    // finishWithoutAgentTurn also emits MessageComplete. A user-only turn
    // has already handled its files and cannot have generated agent media.
    if (!existingAgentRun?.ID && !event.agentId && this.messages.some(row =>
        row.Role === 'User' && UUIDsEqual(row.ID, event.conversationDetailId))) {
      this.cdr.markForCheck();
      return;
    }

    if (existingAgentRun?.ID) {
      // Refresh the SAME object by calling Load() - preserves all references
      // duck type check to see if we have a BaseEntity or not
      if (!!existingAgentRun.Load) {
        await existingAgentRun.Load(existingAgentRun.ID);
        if (!this.isActiveConversation(event.conversationId)) {
          return;
        }
      }
      else {
        // we do NOT have an existingAgentRun base entity, but rather a simple JSON object so we need to create an object here
        const md = this.ProviderToUse;
        const newEntity = await md.GetEntityObject<MJAIAgentRunEntityExtended>('MJ: AI Agent Runs');
        newEntity.LoadFromData(existingAgentRun);
        // swap the map entry to have this object now
        this.AgentRunsByDetailId.set(event.conversationDetailId, newEntity);

        // Also update ConversationEngine's cache
        if (event.conversationId) {
          ConversationEngine.Instance.SetAgentRunForDetail(event.conversationId, event.conversationDetailId, newEntity);
        }
      }

      await this.loadHandoffStepsForRunIds([existingAgentRun.ID], event.conversationId);
      if (!this.isActiveConversation(event.conversationId)) {
        return;
      }

      // Trigger re-render to show updated status
      this.messages = [...this.messages];
      this.cdr.detectChanges();
    } else {
      this.rebuildHandoffsMap();
    }

    // Reload attachments for this message to pick up newly created media attachments
    // (e.g., images generated by agent via Generate Image action)
    // This must be done after agent completion because attachments are created by AgentRunner
    // after the agent execution finishes
    await this.loadAttachmentsForMessage(event.conversationDetailId, event.conversationId);

    // Trigger change detection after async attachment loading to ensure UI updates
    this.cdr.detectChanges();
  }

  /** @deprecated Use {@link OnMessageComplete}. */
  async onMessageComplete(event: {conversationId: string; conversationDetailId: string; agentId?: string}): Promise<void> {
    return this.OnMessageComplete(event);
  }

  /**
   * Handle agent run update event from progress updates
   * This is called on EVERY progress update with the full, live agent run object
   * Provides real-time updates of status, timestamps, tokens, cost during execution
   */
  async OnAgentRunUpdate(event: {conversationId: string; conversationDetailId: string; agentRun?: MJAIAgentRunEntityExtended, agentRunId?: string}): Promise<void> {
    // Guard: ignore live progress updates from a background conversation's run after a swap.
    // Without this, a background run is written into the active conversation's agent-run map
    // and into ConversationEngine's cache keyed by this.conversationId. See onMessageSent().
    if (!this.isActiveConversation(event.conversationId)) {
      return;
    }
    if (event.agentRun) {
      const existingRun = this.AgentRunsByDetailId.get(event.conversationDetailId);
      if (!existingRun || ShouldReplaceDetailAgentRun(existingRun, event.agentRun)) {
        // Directly update map with fresh data from progress (no database query needed)
        // Don't create new Map - message-list component needs to keep the same reference
        this.AgentRunsByDetailId.set(event.conversationDetailId, event.agentRun);

        // Also update ConversationEngine's cache for other consumers
        if (event.conversationId) {
          ConversationEngine.Instance.SetAgentRunForDetail(event.conversationId, event.conversationDetailId, event.agentRun);
        }
      }
      if (!existingRun || !UUIDsEqual(existingRun.ID, event.agentRun.ID)) {
        this.rebuildHandoffsMap();
      }
    }
    else {
      // no agent run, should have agentRunId
      await this.addAgentRunToMap(event.conversationId, event.conversationDetailId, event.agentRunId!);
      return;
    }

    // Refresh the rendered message in place so its agentRun reference updates without
    // cloning the entire messages array and triggering a full virtual-timeline rebuild.
    const targetMessage = this.messages.find(m => UUIDsEqual(m.ID, event.conversationDetailId));
    if (!targetMessage || !this.messageListComponent?.RefreshRenderedMessage(targetMessage, { markStreaming: false })) {
      this.messages = [...this.messages];
    }
    this.cdr.detectChanges();
  }

  /** @deprecated Use {@link OnAgentRunUpdate}. */
  async onAgentRunUpdate(event: {conversationId: string; conversationDetailId: string; agentRun?: MJAIAgentRunEntityExtended, agentRunId?: string}): Promise<void> {
    return this.OnAgentRunUpdate(event);
  }

  /**
   * Public entry point to reload messages in the active conversation.
   * Called by the parent resource wrapper when the user clicks the Refresh button,
   * so that new agent responses are visible without a full page reload.
   */
  public async ReloadMessages(): Promise<void> {
    await this.reloadMessagesForActiveConversation();
  }

  /** @deprecated Use {@link ReloadMessages}. */
  public async reloadMessages(): Promise<void> {
    return this.ReloadMessages();
  }

  /**
   * Reload messages from the ConversationEngine cache (no DB round-trip).
   * The engine cache is kept warm by entity event handlers that auto-sync on save/delete.
   * Called when agent completion is detected to discover newly delegated agent messages.
   */
  private async reloadMessagesForActiveConversation(completion?: 'refreshed' | 'retry'): Promise<void> {
    const conversationId = this.ConversationId;
    if (!conversationId) {
      return;
    }

    try {
      // Refresh the newest window page rather than reading the engine's full-history cache,
      // which the windowed path never populates — reading it here returned undefined and
      // silently skipped everything below, so delegated-agent messages never appeared.
      const loadToken = this.conversationLoadToken;
      const viewToken = this.viewReloadToken;
      if (completion !== 'refreshed') {
        await this.windowStore.RefreshLatest(this.CurrentUser);
      }
      if (viewToken !== this.viewReloadToken || !this.isCurrentConversationContext(conversationId, loadToken)) {
        return;
      }

      // Take the current snapshot even when the same completion just refreshed it.
      // Local messages and handoffs can arrive while attachment reads are pending.
      let snapshot = this.windowStore.GetSnapshot();
      if (snapshot.LoadFailed || !UUIDsEqual(snapshot.ConversationID, conversationId)) return;
      if (completion === 'retry') {
        this.lastLoadedConversationId = null;
        await this.loadPeripheralData(conversationId, snapshot, loadToken);
        if (viewToken !== this.viewReloadToken || !this.isCurrentConversationContext(conversationId, loadToken)) return;
        snapshot = this.windowStore.GetSnapshot();
        if (snapshot.LoadFailed || !UUIDsEqual(snapshot.ConversationID, conversationId)) return;
      }
      const engineDetails = snapshot.Details;
      if (engineDetails.length === 0) {
        return;
      }

      // Track existing message IDs before reload to identify new messages
      const existingMessageIds = new Set(this.messages.map(m => NormalizeUUID(m.ID)));

      // Merge the refreshed window with existing client-side messages.
      // Preserves messages added client-side (e.g., server-followed handoff rows)
      // that haven't been picked up by entity events yet due to timing.
      const merged = new Map<string, MJConversationDetailEntity>();

      for (const msg of engineDetails) {
        merged.set(NormalizeUUID(msg.ID), msg);
      }

      // Preserve client-side messages not yet in the window
      for (const msg of this.messages) {
        const normalizedId = NormalizeUUID(msg.ID);
        if (!merged.has(normalizedId)) {
          merged.set(normalizedId, msg);
        }
      }

      this.messages = Array.from(merged.values()).sort(CompareMessagesByCreatedAt);

      // Find newly discovered messages (delegated agents)
      const newMessages = engineDetails.filter(m => !existingMessageIds.has(NormalizeUUID(m.ID)));

      // Check engine cache for agent runs on new messages
      const discoveredRunIds: string[] = [];
      for (const message of newMessages) {
        if (message.AgentID && message.ID) {
          const agentRun = this.engine.GetAgentRunForDetail(conversationId, message.ID);
          if (agentRun) {
            this.AgentRunsByDetailId.set(message.ID, agentRun as MJAIAgentRunEntityExtended);
            if (agentRun.ID) {
              discoveredRunIds.push(agentRun.ID);
            }
            LogStatusEx({message: `✅ Found cached agent run for new delegated message ${message.ID}`, verboseOnly: true});
          }
        }
      }
      await this.loadHandoffStepsForRunIds(discoveredRunIds, conversationId, loadToken);

      LogStatusEx({message: `✅ Refreshed ${engineDetails.length} messages from engine cache (${newMessages.length} new)`, verboseOnly: true});
    } catch (error) {
      console.error('Failed to reload messages for active conversation:', error);
    }
  }

  /**
   * Shows `next` for the active conversation. Ends a voice session open for the conversation first (a
   * session keeps the path it started on), then reloads the window, fork rows, artifact viewer, agent
   * polling, peripherals and pins on the view's path (a draft reads its parent's path up to its
   * anchor). A view equal to the open one changes nothing. Ignored while another view change runs.
   * @returns true when `next` is shown; false when ignored, when there is no conversation, or when the reload failed.
   */
  private async changeOpenView(next: ConversationOpenView): Promise<boolean> {
    const conversationId = this.ConversationId;
    if (!conversationId || this.viewChangeInFlight) {
      return false;
    }
    if (SameOpenView(this.OpenView, next)) {
      return true;
    }
    this.viewChangeInFlight = true;
    try {
      await this.endRealtimeSessionForViewChange(conversationId);
      if (!this.isActiveConversation(conversationId)) {
        return false;
      }
      this.IsRenamingTitle = false;
      this.openView = next;
      return await this.reloadWindowForView();
    } finally {
      this.viewChangeInFlight = false;
    }
  }

  /** Opens a fork of the active conversation in the full view. */
  public async OpenFork(branchId: string): Promise<boolean> {
    return this.changeOpenView({ Kind: 'Fork', BranchID: branchId });
  }

  /** Shows Main of the active conversation. */
  public async BackToMain(): Promise<boolean> {
    return this.changeOpenView(MAIN_OPEN_VIEW);
  }

  /**
   * The fork the back button opens; null is Main. A fork's parent fork, or a draft's ParentBranchID
   * (the view it started from).
   */
  public get BackForkId(): string | null {
    return ParentForkIdOf(this.OpenView, this.knownForkRows());
  }

  /** The label and aria-label of the back button: "Back to <parent fork>", or "Back to Main". */
  public get BackLabel(): string {
    const parentId = this.BackForkId;
    return BackLabelOf(parentId ? this.forkLabelOf(parentId) : null);
  }

  /** Goes up one level: opens the parent fork of the open fork or draft, else Main. */
  public async GoBack(): Promise<boolean> {
    const parentId = this.BackForkId;
    return parentId ? this.OpenFork(parentId) : this.BackToMain();
  }

  /**
   * The breadcrumb of the header in a fork: the conversation, each ancestor fork, then the open fork ("New fork"
   * in a draft). Empty in Main. The same array until the view, the fork rows, the summaries or the
   * conversation name change.
   */
  public get ForkBreadcrumbs(): ForkBreadcrumb[] {
    const view = this.OpenView;
    const branches = this.branches ?? [];
    const summaries = this.ForkSummaries ?? [];
    const conversationName = this.Conversation?.Name || 'Conversation';
    const cache = this.breadcrumbCache;
    if (cache && cache.View === view && cache.Branches === branches && cache.Summaries === summaries && cache.ConversationName === conversationName) {
      return cache.Crumbs;
    }
    const crumbs = BuildForkBreadcrumbs(view, conversationName, this.knownForkRows(), id => this.forkLabelOf(id));
    this.breadcrumbCache = { View: view, Branches: branches, Summaries: summaries, ConversationName: conversationName, Crumbs: crumbs };
    return crumbs;
  }

  /** The header path of the open fork or draft: the breadcrumb with the crumbs that collapse into an ellipsis. */
  public get HeaderPath(): ForkHeaderPath {
    const crumbs = this.ForkBreadcrumbs;
    if (this.headerPathCache?.Crumbs !== crumbs) {
      this.headerPathCache = { Crumbs: crumbs, Path: BuildForkHeaderPath(crumbs) };
    }
    return this.headerPathCache.Path;
  }
  private headerPathCache: { Crumbs: ForkBreadcrumb[]; Path: ForkHeaderPath } | null = null;

  /** The path's ellipsis was chosen: opens the forks list, which shows the whole chain. */
  public ShowWholePath(): void {
    if (!this.ShowForksPopover) {
      this.ToggleForksPopover();
    }
  }

  /**
   * Escape in the header or the transcript of a fork view: closes the forks list when it is open, else goes
   * up one level ({@link GoBack}). Ignored when an inner control handled the key (the rename field, a
   * message editor, an open menu), in a text field, and in Main.
   */
  public OnViewEscape(event: Event): void {
    if (event.defaultPrevented || this.IsRenamingTitle || isTextEntryTarget(event.target)) {
      return;
    }
    if (this.ShowHeaderOverflowMenu) {
      event.preventDefault();
      this.CloseHeaderOverflowMenu(true);
      return;
    }
    if (this.OpenView.Kind === 'Main') {
      return;
    }
    if (this.ShowForksPopover) {
      event.preventDefault();
      this.CloseForksPopover();
      return;
    }
    if (isInOpenMenuTrigger(event.target)) {
      return;
    }
    event.preventDefault();
    void this.GoBack();
  }

  /** A crumb was chosen: opens its fork, or Main for the conversation crumb. The last crumb opens nothing. */
  public async OpenCrumb(crumb: ForkBreadcrumb): Promise<boolean> {
    if (crumb.IsCurrent) {
      return false;
    }
    return crumb.BranchID ? this.OpenFork(crumb.BranchID) : this.BackToMain();
  }

  /** The fork rows this chat area knows: its loaded rows, then the rows of the fork summaries. */
  private knownForkRows(): ForkChainRow[] {
    const branches: ForkChainRow[] = this.branches ?? [];
    const summaries = this.ForkSummaries ?? [];
    return summaries.length === 0 ? branches : [...branches, ...summaries.map(s => s.Branch)];
  }

  /** A fork's row among the loaded rows or the summaries; null when neither has it. */
  private knownForkRow(branchId: string): ConversationBranchRow | null {
    return (this.branches ?? []).find(b => UUIDsEqual(b.ID, branchId))
      ?? (this.ForkSummaries ?? []).find(s => UUIDsEqual(s.Branch.ID, branchId))?.Branch
      ?? null;
  }

  /** The display name of a fork: its summary's, else the default from its row, else "Fork". */
  private forkLabelOf(branchId: string): string {
    const summary = (this.ForkSummaries ?? []).find(s => UUIDsEqual(s.Branch.ID, branchId));
    if (summary) {
      return summary.DisplayName;
    }
    const row = this.knownForkRow(branchId);
    return row ? ConversationEngine.ForkDisplayName(row, null) : 'Fork';
  }

  /** True when the open fork may be renamed: a saved fork (not a draft) of a conversation the person may write to. */
  public get CanRenameFork(): boolean {
    return this.OpenView.Kind === 'Fork' && !this.EffectiveReadOnly;
  }

  /** True when the conversation may be renamed from the header: Main is open and the person may write to it. */
  public get CanRenameConversation(): boolean {
    return this.OpenView.Kind === 'Main' && !!this.Conversation && !this.EffectiveReadOnly;
  }

  /** True when the header title may be renamed: the conversation in Main, the fork in a fork. */
  public get CanRenameTitle(): boolean {
    return this.OpenView.Kind === 'Main' ? this.CanRenameConversation : this.CanRenameFork;
  }

  /** The header title: the conversation name in Main, the open fork's display name in a fork or draft. */
  public get HeaderTitle(): string {
    return this.OpenView.Kind === 'Main' ? (this.Conversation?.Name || NEW_CONVERSATION_TITLE) : this.OpenViewTitle;
  }

  /** The label of the title rename button and name field. */
  public get TitleRenameLabel(): string {
    return this.OpenView.Kind === 'Main' ? 'Rename conversation' : 'Rename fork';
  }

  /** Turns the header title into a text field holding its current name, and focuses it. */
  public StartTitleRename(): void {
    if (!this.CanRenameTitle) {
      return;
    }
    this.TitleRenameText = this.HeaderTitle;
    this.IsRenamingTitle = true;
    this.cdr.detectChanges();
    const input = this.titleNameInput?.nativeElement;
    input?.focus();
    input?.select();
  }

  /** Closes the title name field without saving (Escape) and puts focus back on the rename button. */
  public CancelTitleRename(): void {
    if (!this.IsRenamingTitle) {
      return;
    }
    this.IsRenamingTitle = false;
    this.focusTitleRenameButton();
  }

  /** Puts focus on the title rename button once the name field is gone, when the button is on the page. */
  private focusTitleRenameButton(): void {
    this.cdr.detectChanges();
    const button = this.titleRenameButton?.nativeElement;
    if (button?.isConnected) {
      button.focus();
    }
  }

  /**
   * Saves the title name field (Enter, or leaving the field) to the conversation in Main or to the open
   * fork. With `restoreFocus` (Enter), focus goes back to the rename button.
   * @returns true when saved or unchanged; false when nothing was being renamed or the save failed.
   */
  public async SaveTitleRename(restoreFocus = false): Promise<boolean> {
    if (!this.IsRenamingTitle) {
      return false;
    }
    this.IsRenamingTitle = false;
    if (restoreFocus) {
      this.focusTitleRenameButton();
    }
    const view = this.OpenView;
    const conversationId = this.ConversationId;
    if (!conversationId || this.EffectiveReadOnly) {
      return false;
    }
    if (view.Kind === 'Main') {
      return this.saveConversationName(conversationId);
    }
    return view.Kind === 'Fork' ? this.saveForkName(conversationId, view.BranchID) : false;
  }

  /**
   * Saves the title field as the conversation's Name through the engine, then tells the host. A blank or
   * unchanged name saves nothing. Shows "Could not rename the conversation" when the save fails.
   */
  private async saveConversationName(conversationId: string): Promise<boolean> {
    const name = (this.TitleRenameText ?? '').trim();
    const conversation = this.Conversation;
    if (!conversation || !name || name === (conversation.Name ?? '').trim()) {
      return true;
    }
    try {
      await this.engine.SaveConversation(conversationId, { Name: name }, this.CurrentUser);
    } catch (error) {
      console.error(`Failed to rename conversation ${conversationId}:`, error);
      MJNotificationService.Instance.CreateSimpleNotification('Could not rename the conversation', 'error', 3000);
      return false;
    }
    if (conversation !== this.engine.GetConversation(conversationId)) {
      conversation.SetMany({ Name: name }, true, true);
    }
    this.ConversationRenamed.emit({ conversationId, name, description: conversation.Description ?? '' });
    return true;
  }

  /**
   * Saves the title field as the fork's Name through the branch entity, then refreshes the fork summaries.
   * A blank name clears the Name so the default label shows; an unchanged name saves nothing. Shows
   * "Could not rename the fork" when the save fails.
   */
  private async saveForkName(conversationId: string, forkId: string): Promise<boolean> {
    const name = (this.TitleRenameText ?? '').trim() || null;
    const stored = this.knownForkRow(forkId)?.Name?.trim() || null;
    if (name === stored || (stored === null && name === this.OpenViewTitle)) {
      return true;
    }
    let saved = false;
    try {
      saved = await SaveForkName({ ForkId: forkId, Name: name, Provider: this.ProviderToUse, CurrentUser: this.CurrentUser });
    } catch (error) {
      console.error(`Failed to rename fork ${forkId}:`, error);
    }
    if (!saved) {
      MJNotificationService.Instance.CreateSimpleNotification('Could not rename the fork', 'error', 3000);
      return false;
    }
    if (this.isActiveConversation(conversationId)) {
      await this.RefreshForkSummaries();
    }
    return true;
  }

  /**
   * Names a new Fork or Edit fork from its first message, in the background: runs the Name Conversation
   * prompt and saves the name only when the fork still has none, then refreshes the fork summaries. Off
   * when {@link AutoNameConversation} is false. Failures are logged; no notice.
   */
  private nameForkInBackground(conversationId: string, forkId: string, message: string | null | undefined): void {
    if (this.AutoNameConversation === false) {
      return;
    }
    const text = ConversationEngine.ForkPlainText(message);
    if (!text) {
      return;
    }
    void GenerateAndApplyForkName({
      ForkId: forkId,
      MessageText: text,
      Provider: this.ProviderToUse as GraphQLDataProvider,
      CurrentUser: this.CurrentUser,
    })
      .then(name => {
        if (name && this.isActiveConversation(conversationId)) {
          return this.RefreshForkSummaries();
        }
        return undefined;
      })
      .catch(error => console.error(`Failed to name fork ${forkId}:`, error));
  }

  /** Names the fork a draft's first send created from the first user message sent into it; once per fork. */
  private nameForkFromFirstSend(message: MJConversationDetailEntity): void {
    const pending = this.forkNamedByFirstSend;
    if (!pending || message.Role !== 'User' || !UUIDsEqual(message.ConversationID, pending.ConversationID)
      || !UUIDsEqual(message.BranchID ?? null, pending.ForkID)) {
      return;
    }
    this.forkNamedByFirstSend = null;
    this.nameForkInBackground(pending.ConversationID, pending.ForkID, message.Message);
  }

  /**
   * Opens a new fork that replaces `message` (Fork from here): the full fork view with no own rows,
   * starting at the row before the message on its path (the same fork point as an edit). Nothing is
   * created until the first send. Ends a voice session of the conversation first, then puts the
   * message's text in the composer unless the composer holds unsent text.
   * @returns false for a message of another conversation, when the row before it cannot be found (after
   * a notice), or when the view change is ignored.
   */
  public async OpenDraftFork(message: MJConversationDetailEntity): Promise<boolean> {
    const conversationId = this.ConversationId;
    if (!conversationId || !UUIDsEqual(message.ConversationID, conversationId)) {
      return false;
    }
    const forkPoint = await this.editForkPointOrNotify(message, 'Could not locate the message before this one');
    if (forkPoint === undefined || !this.isActiveConversation(conversationId)) {
      return false;
    }
    const opened = await this.changeOpenView({
      Kind: 'DraftFork',
      ParentBranchID: forkPoint.ParentBranchID,
      ForkFromSequence: forkPoint.ForkFromSequence,
      AnchorDetailID: this.loadedRowAt(forkPoint)?.ID ?? null,
      SourceDetailID: message.ID,
      SourceAuthorName: this.rowAuthorOf(message),
    });
    if (opened) {
      const draftView = this.OpenView;
      this.prefillComposer(message.Message, () => this.OpenView === draftView);
    }
    return opened;
  }

  /** The loaded row at a fork point (its branch and Sequence); null when there is none or it is not loaded. */
  private loadedRowAt(forkPoint: ForkPoint): MJConversationDetailEntity | null {
    const sequence = forkPoint.ForkFromSequence;
    if (sequence == null) {
      return null;
    }
    return (this.messages ?? []).find(m => m.Sequence === sequence && UUIDsEqual(m.BranchID ?? null, forkPoint.ParentBranchID)) ?? null;
  }

  /**
   * Puts `text` in the active composer, unless the composer holds unsent text or there is no text. When the
   * composer has not rendered yet after the view change, tries again shortly, while `stillOpen` holds.
   */
  private prefillComposer(text: string | null | undefined, stillOpen: () => boolean, attempt = 0): void {
    if (!text?.trim() || !stillOpen()) {
      return;
    }
    this.cdr.detectChanges();
    const input = this.getActiveMessageInputComponent();
    if (!input) {
      if (attempt < PREFILL_MAX_ATTEMPTS) {
        setTimeout(() => this.prefillComposer(text, stillOpen, attempt + 1), PREFILL_RETRY_MS);
      }
      return;
    }
    if (!input.GetSerializedDraft()) {
      input.SetDraft(text);
    }
  }

  /**
   * A chip was clicked: opens its fork. An original chip opens its view (a fork, or Main) positioned at
   * the replaced message, as a search hit does ({@link OpenMessage}).
   */
  public OnForkOpenRequested(event: ForkChipOpenRequest): void {
    const conversationId = this.ConversationId;
    if (event.Sequence != null && conversationId) {
      void this.OpenMessage(conversationId, event.BranchID, event.Sequence);
      return;
    }
    void (event.BranchID ? this.OpenFork(event.BranchID) : this.BackToMain());
  }

  /** Opens or closes the forks list. Opening it closes the pinned messages panel. */
  public ToggleForksPopover(): void {
    this.ShowForksPopover = !this.ShowForksPopover;
    if (this.ShowForksPopover) {
      this.ShowPinsPanel = false;
    }
  }

  /** Closes the forks list and puts focus back on the header Forks button when it is on the page. */
  public CloseForksPopover(): void {
    this.ShowForksPopover = false;
    const button = this.forksButton?.nativeElement;
    if (button?.isConnected) {
      button.focus();
    }
  }

  /** A row of the forks list was chosen: close the list and open that fork. */
  public OnForkSelectedFromList(branchId: string): void {
    this.CloseForksPopover();
    void this.OpenFork(branchId);
  }

  /**
   * Ends the voice session open for `conversationId`, if any, and waits for it. Shows a notice when it
   * ended. When ending fails, logs the error and returns, so the view change still goes on.
   */
  private async endRealtimeSessionForViewChange(conversationId: string): Promise<void> {
    if (!this.RealtimeSession.IsActiveFor(conversationId)) {
      return;
    }
    try {
      await this.RealtimeSession.EndRealtimeSession();
    } catch (error) {
      console.error('Failed to end the voice session before changing the view:', error);
      return;
    }
    MJNotificationService.Instance.CreateSimpleNotification('Voice session ended to change the view', 'info', 3000);
  }

  /**
   * Creates a fork, refreshes the fork summaries and opens the fork. Shows `failureText` when the
   * fork cannot be created, and `openFailureText` when it was created but could not be opened.
   * @returns the new fork's id when it is open; null otherwise.
   */
  private async createForkAndOpen(
    conversationId: string,
    input: CreateForkInput,
    failureText: string,
    openFailureText = 'The fork was created but could not be opened'
  ): Promise<string | null> {
    let fork: MJConversationBranchEntity;
    try {
      fork = await ConversationEngine.Instance.CreateFork(input, this.CurrentUser);
    } catch (error) {
      console.error('Failed to create a fork:', error);
      MJNotificationService.Instance.CreateSimpleNotification(failureText, 'error', 3000);
      return null;
    }
    if (!this.isActiveConversation(conversationId)) {
      return null;
    }
    this.addForkRow(conversationId, this.forkRowOf(fork));
    void this.RefreshForkSummaries();
    if (!(await this.OpenFork(fork.ID))) {
      MJNotificationService.Instance.CreateSimpleNotification(openFailureText, 'error', 3000);
      return null;
    }
    return fork.ID;
  }

  /**
   * Creates the fork of a draft on its first send and opens it. A send in the same draft while that
   * runs gets the same fork. Returns the new fork's id, or undefined (with a notice) when it could
   * not be created or opened, or while another start action runs; undefined stops the send.
   */
  private materializeDraftFork(view: DraftForkOpenView): Promise<string | undefined> {
    const running = this.draftForkStart;
    if (running && SameOpenView(running.View, view)) {
      return running.ForkID;
    }
    const conversationId = this.ConversationId;
    if (!conversationId) {
      return Promise.resolve(undefined);
    }
    if (this.forkStartInFlight) {
      MJNotificationService.Instance.CreateSimpleNotification('Could not create the fork; the message was not sent', 'error', 3000);
      return Promise.resolve(undefined);
    }
    const start = { View: view, ForkID: this.createDraftForkAndOpen(conversationId, view) };
    this.draftForkStart = start;
    return start.ForkID;
  }

  /**
   * Creates and opens the fork of a draft (Kind Fork, SourceDetailID the replaced message), with
   * {@link forkStartInFlight} set. Clears the draft's running creation when done; that runs after an
   * await, so after {@link materializeDraftFork} has recorded it.
   */
  private async createDraftForkAndOpen(conversationId: string, view: DraftForkOpenView): Promise<string | undefined> {
    this.forkStartInFlight = true;
    try {
      const forkId = await this.createForkAndOpen(
        conversationId,
        {
          ConversationID: conversationId,
          Kind: 'Fork',
          ParentBranchID: view.ParentBranchID,
          ForkFromSequence: view.ForkFromSequence,
          SourceDetailID: view.SourceDetailID,
        },
        'Could not create the fork; the message was not sent',
        'The fork was created but could not be opened; the message was not sent'
      );
      if (forkId) {
        this.forkNamedByFirstSend = { ConversationID: conversationId, ForkID: forkId };
      }
      return forkId ?? undefined;
    } finally {
      this.forkStartInFlight = false;
      this.draftForkStart = null;
    }
  }

  /** The fork row of a saved `MJ: Conversation Branches` entity. */
  private forkRowOf(fork: MJConversationBranchEntity): ConversationBranchRow {
    return {
      ID: fork.ID,
      ConversationID: fork.ConversationID,
      ParentBranchID: fork.ParentBranchID,
      ForkFromSequence: fork.ForkFromSequence,
      Name: fork.Name,
      Kind: fork.Kind,
      SourceDetailID: fork.SourceDetailID,
      UserID: fork.UserID,
      User: fork.User,
      __mj_CreatedAt: fork.__mj_CreatedAt,
    };
  }

  /** Adds a fork row to the conversation's rows, so the scope of the fork resolves at once. */
  private addForkRow(conversationId: string, row: ConversationBranchRow): void {
    this.setBranchRows(conversationId, [...this.branches.filter(b => !UUIDsEqual(b.ID, row.ID)), row]);
  }

  /**
   * Fork from here: opens a new fork that replaces the message (the draft view, {@link OpenDraftFork}).
   * Nothing is created until the first send, which creates the fork through {@link ResolveComposerBranch};
   * with no name, the fork is named from that first message. Only for a user message the current person
   * wrote. Ignored while another start action runs and when the person may not fork ({@link CanFork}).
   */
  async OnForkRequested(message: MJConversationDetailEntity): Promise<void> {
    if (!this.CanFork || this.forkStartInFlight || this.EffectiveReadOnly || !this.ConversationId) {
      return;
    }
    if (message.Role !== 'User' || !message.UserID || !UUIDsEqual(message.UserID, this.CurrentUser?.ID)) {
      return;
    }
    this.forkStartInFlight = true;
    try {
      await this.OpenDraftFork(message);
    } finally {
      this.forkStartInFlight = false;
    }
  }

  /**
   * Saves an edit as a fork: creates an Edit fork at the row before the edited message,
   * opens it, then sends the edited text into it. The original message stays where it was. Ignored
   * while another start action runs and when the person may not fork ({@link CanFork}); makes no fork
   * while the composer cannot send.
   */
  async OnEditResendRequested(event: { Message: MJConversationDetailEntity; NewText: string }): Promise<void> {
    if (!this.CanFork) {
      return;
    }
    const conversationId = this.ConversationId;
    if (this.forkStartInFlight || !conversationId) {
      return;
    }
    const input = this.composerReadyForResend();
    if (!input) {
      return;
    }
    const failureText = 'Could not create a fork for the edited message';
    this.forkStartInFlight = true;
    try {
      const forkPoint = await this.editForkPointOrNotify(event.Message, failureText);
      if (forkPoint === undefined) {
        return;
      }
      const forkId = await this.createForkAndOpen(conversationId, {
        ConversationID: conversationId,
        Kind: 'Edit',
        ParentBranchID: forkPoint.ParentBranchID,
        ForkFromSequence: forkPoint.ForkFromSequence,
        SourceDetailID: event.Message.ID,
      }, failureText);
      if (!forkId) {
        return;
      }
      const sent = await input.SendMessageWithText(event.NewText, undefined, { IsResend: true, TargetBranchID: forkId });
      if (!sent) {
        MJNotificationService.Instance.CreateSimpleNotification('The fork was created but the message was not sent', 'error', 3000);
        return;
      }
      this.nameForkInBackground(conversationId, forkId, event.NewText);
    } finally {
      this.forkStartInFlight = false;
    }
  }

  /**
   * Regenerates an answer as a fork: creates a Regenerate fork at the user message the
   * answer replied to, opens it, then runs the agent for that message again inside it. The first answer
   * stays where it was. Ignored while another start action runs; makes no fork while the composer cannot
   * send or when the user message is not in the loaded window. When the person may not fork
   * ({@link CanFork}), reruns the latest answer's turn in place instead ({@link InPlaceTurn}).
   */
  async OnRegenerateRequested(aiMessage: MJConversationDetailEntity): Promise<void> {
    if (!this.CanFork) {
      const turn = this.InPlaceTurn;
      if (!turn?.AnswerDetailID || !UUIDsEqual(turn.AnswerDetailID, aiMessage.ID)) {
        return;
      }
      const userMessage = (this.messages ?? []).find(m => UUIDsEqual(m.ID, turn.UserDetailID));
      if (!userMessage) {
        MJNotificationService.Instance.CreateSimpleNotification('Could not find the message this reply answers', 'error', 3000);
        return;
      }
      await this.rerunTurnInPlace(userMessage);
      return;
    }
    const conversationId = this.ConversationId;
    if (this.forkStartInFlight || !conversationId) {
      return;
    }
    const input = this.composerReadyForResend();
    if (!input) {
      return;
    }
    const userMessage = this.findUserMessageBefore(aiMessage);
    if (!userMessage) {
      MJNotificationService.Instance.CreateSimpleNotification('Could not find the message this reply answers', 'error', 3000);
      return;
    }
    this.forkStartInFlight = true;
    try {
      const forkPoint = ConversationEngine.RegenerateForkPoint(userMessage);
      const forkId = await this.createForkAndOpen(conversationId, {
        ConversationID: conversationId,
        Kind: 'Regenerate',
        ParentBranchID: forkPoint.ParentBranchID,
        ForkFromSequence: forkPoint.ForkFromSequence,
        SourceDetailID: aiMessage.ID,
      }, 'Could not create a fork for the regenerated reply');
      if (!forkId) {
        return;
      }
      let rerun = false;
      try {
        rerun = await input.RerunAgentForMessage(userMessage, forkId);
      } catch (error) {
        console.error('Failed to regenerate the reply:', error);
      }
      if (!rerun) {
        MJNotificationService.Instance.CreateSimpleNotification('The fork was created but the reply was not regenerated', 'error', 3000);
      }
    } finally {
      this.forkStartInFlight = false;
    }
  }

  /**
   * The latest turn that in-place Edit and Regenerate may change: the window view's last own user message
   * and its answer. Null while the person may fork, in a draft, and when a fork depends on the turn's
   * answer rows. The same object until the rows, the window view, the fork rows or CanFork change.
   */
  public get InPlaceTurn(): LatestTurn | null {
    const messages = this.messages ?? NO_DETAILS;
    const view = this.WindowView;
    const branches = UUIDsEqual(this.branchRowsConversationId, this.ConversationId) ? (this.branches ?? NO_BRANCHES) : NO_BRANCHES;
    const canFork = this.CanFork;
    const collapseThreads = Boolean(this.CollapseThreadReplies);
    const cache = this.inPlaceTurnCache;
    if (
      cache &&
      cache.Messages === messages &&
      cache.View === view &&
      cache.Branches === branches &&
      cache.CanFork === canFork &&
      cache.CollapseThreads === collapseThreads
    ) {
      return cache.Turn;
    }
    const turn = canFork ? null : this.unblockedLatestTurn(messages, view, branches);
    this.inPlaceTurnCache = {
      Messages: messages,
      View: view,
      Branches: branches,
      CanFork: canFork,
      CollapseThreads: collapseThreads,
      Turn: turn,
    };
    return turn;
  }

  /** The latest turn of the rows, or null when there is none or a fork depends on its answer rows. */
  private unblockedLatestTurn(messages: MJConversationDetailEntity[], view: ConversationOpenView, branches: ReadonlyArray<ConversationBranchRow>): LatestTurn | null {
    const mainFlow = this.CollapseThreadReplies ? this.displayState().MainFlow : messages;
    const turn = FindLatestTurn(mainFlow, view);
    const user = turn ? mainFlow.find(m => UUIDsEqual(m.ID, turn.UserDetailID)) : undefined;
    if (!turn || !user) {
      return null;
    }
    return ForkDependsOnRows(user.BranchID ?? null, this.turnRowsAfter(messages, user), branches) ? null : turn;
  }

  /** "Save and resend": the message item saved the new text of the latest user message; reruns its turn in place. */
  async OnResendInPlaceRequested(userMessage: MJConversationDetailEntity): Promise<void> {
    const turn = this.InPlaceTurn;
    if (!turn || !UUIDsEqual(turn.UserDetailID, userMessage.ID)) {
      return;
    }
    await this.rerunTurnInPlace(userMessage);
  }

  /**
   * Runs the turn of `userMessage` again in place: reads the fork rows fresh and refuses when a fork
   * depends on the turn's answer rows, hides those rows ({@link hideReplacedRows}), then reruns the agent
   * for the user message on its own branch. Shows a notice for each failure.
   */
  private async rerunTurnInPlace(userMessage: MJConversationDetailEntity): Promise<void> {
    const conversationId = this.ConversationId;
    if (!conversationId || this.inPlaceRerunInFlight || this.forkStartInFlight || this.EffectiveReadOnly) {
      return;
    }
    const input = this.composerReadyForResend();
    if (!input) {
      return;
    }
    const answerRows = this.turnRowsAfter(this.messages ?? [], userMessage);
    if (answerRows.some(r => r.Status === 'In-Progress')) {
      MJNotificationService.Instance.CreateSimpleNotification('Wait for the current reply to finish', 'error', 3000);
      return;
    }
    this.inPlaceRerunInFlight = true;
    try {
      let branches: ConversationBranchRow[];
      try {
        branches = await ConversationEngine.LoadBranchesFresh(conversationId, this.CurrentUser, this.ProviderToUse);
      } catch (error) {
        console.error(`Failed to load the forks of conversation ${conversationId} before a rerun:`, error);
        MJNotificationService.Instance.CreateSimpleNotification('Could not check the forks of this conversation; nothing was changed', 'error', 3000);
        return;
      }
      if (!this.isActiveConversation(conversationId)) {
        return;
      }
      this.setBranchRows(conversationId, branches);
      if (ForkDependsOnRows(userMessage.BranchID ?? null, answerRows, branches)) {
        MJNotificationService.Instance.CreateSimpleNotification('A fork depends on this answer, so it cannot be replaced', 'error', 3000);
        return;
      }
      if (!(await this.hideReplacedRows(answerRows))) {
        MJNotificationService.Instance.CreateSimpleNotification('Could not replace the answer', 'error', 3000);
        await this.reloadWindowForView();
        return;
      }
      let rerun = false;
      try {
        rerun = await input.RerunAgentForMessage(userMessage, userMessage.BranchID ?? null);
      } catch (error) {
        console.error('Failed to rerun the turn:', error);
      }
      if (!rerun) {
        MJNotificationService.Instance.CreateSimpleNotification('The reply was not regenerated', 'error', 3000);
      }
    } finally {
      this.inPlaceRerunInFlight = false;
    }
  }

  /**
   * The rows of `userMessage`'s turn that an in-place rerun replaces: when thread replies are
   * collapsed, the main-flow rows after `userMessage` plus any thread replies rooted on those rows.
   */
  private turnRowsAfter(messages: MJConversationDetailEntity[], userMessage: MJConversationDetailEntity): MJConversationDetailEntity[] {
    if (!this.CollapseThreadReplies) {
      return TurnRowsAfter(messages, userMessage);
    }
    const roots = GetThreadReplyRoots(messages);
    const mainFlow = messages.filter(m => !roots.Has(m.ID));
    const mainAfter = TurnRowsAfter(mainFlow, userMessage);
    const afterRoots = new UUIDSet(mainAfter.map(m => m.ID));
    return TurnRowsAfter(messages, userMessage).filter(m => {
      const rootId = roots.Get(m.ID);
      return afterRoots.Has(m.ID) || (rootId !== undefined && afterRoots.Has(rootId));
    });
  }

  /**
   * Marks each row replaced, one save at a time (parallel saves race on the server's transaction
   * counter): `ReplacedAt` set and `HiddenToUser` true; the rows are kept for audit. Takes the saved rows
   * off the screen. Stops at the first failed save, puts back that row's values and returns false.
   */
  private async hideReplacedRows(rows: MJConversationDetailEntity[]): Promise<boolean> {
    const replacedAt = new Date();
    const hidden: string[] = [];
    let allSaved = true;
    for (const row of rows) {
      const before = { HiddenToUser: row.HiddenToUser, ReplacedAt: row.ReplacedAt };
      row.HiddenToUser = true;
      row.ReplacedAt = replacedAt;
      if (await row.Save()) {
        hidden.push(row.ID);
        continue;
      }
      row.HiddenToUser = before.HiddenToUser;
      row.ReplacedAt = before.ReplacedAt;
      console.error(`Failed to replace ConversationDetail ${row.ID}: ${row.LatestResult?.CompleteMessage ?? 'unknown error'}`);
      allSaved = false;
      break;
    }
    if (hidden.length > 0) {
      for (const id of hidden) {
        this.windowStore.RemoveDetail(id);
      }
      const gone = new Set(hidden.map(id => NormalizeUUID(id)));
      this.messages = (this.messages ?? []).filter(m => !gone.has(NormalizeUUID(m.ID)));
      this.cdr.detectChanges();
    }
    return allSaved;
  }

  /**
   * The active composer when it can resend a message or rerun an agent now. Otherwise shows why
   * and returns null: no composer is mounted, it is read-only, or it is still sending (an agent
   * reply is running).
   */
  private composerReadyForResend(): MessageInputComponent | null {
    const input = this.getActiveMessageInputComponent();
    const problem = !input ? 'No composer is mounted for this conversation'
      : input.ReadOnly ? 'This conversation is read-only'
      : input.IsSending ? 'Wait for the current reply to finish'
      : null;
    if (problem) {
      MJNotificationService.Instance.CreateSimpleNotification(problem, 'error', 3000);
      return null;
    }
    return input ?? null;
  }

  /**
   * Where an edit of `message`, or a fork that replaces it, starts; undefined after a notice: `Could not
   * locate the message before this one` when the row before it is unknown, `failureText` when reading
   * that row failed.
   */
  private async editForkPointOrNotify(message: MJConversationDetailEntity, failureText: string): Promise<ForkPoint | undefined> {
    let forkPoint: ForkPoint | undefined;
    try {
      forkPoint = await this.resolveEditForkPoint(message);
    } catch (error) {
      console.error('Failed to read the message before the edited one:', error);
      MJNotificationService.Instance.CreateSimpleNotification(failureText, 'error', 3000);
      return undefined;
    }
    if (forkPoint === undefined) {
      MJNotificationService.Instance.CreateSimpleNotification('Could not locate the message before this one', 'error', 3000);
    }
    return forkPoint;
  }

  /**
   * Where an edit of `message`, or a fork that replaces it, starts: the row before it on the open path.
   * Loads one older row when the window does not hold it. Undefined when it cannot be determined.
   */
  private async resolveEditForkPoint(message: MJConversationDetailEntity): Promise<ForkPoint | undefined> {
    const snapshot = this.windowStore.GetSnapshot();
    const inWindow = ConversationEngine.EditForkPoint(message, this.messages, snapshot.Cursor.HasMoreAbove);
    if (inWindow !== undefined) {
      return inWindow;
    }
    const older = await ConversationEngine.Instance.LoadDetailWindow(
      { ConversationID: message.ConversationID, BeforeSequence: message.Sequence, PageSize: 1, RawOverread: 1, BranchID: this.OpenViewBranchId },
      this.CurrentUser
    );
    if (older.Failed) {
      return undefined;
    }
    const prev = older.Details[older.Details.length - 1];
    return prev ? ConversationEngine.ForkPointFrom(prev) : { ParentBranchID: null, ForkFromSequence: null };
  }

  /** The nearest earlier User row in the loaded window; null when the window holds none. */
  private findUserMessageBefore(aiMessage: MJConversationDetailEntity): MJConversationDetailEntity | null {
    const sorted = [...this.displayState().MainFlow].sort((a, b) => a.Sequence - b.Sequence);
    const index = sorted.findIndex(m => UUIDsEqual(m.ID, aiMessage.ID));
    for (let i = index - 1; i >= 0; i--) {
      if (sorted[i].Role === 'User') {
        return sorted[i];
      }
    }
    return null;
  }

  /**
   * Loads the fork summaries of a conversation load. Keeps the earlier ones when the read fails, and
   * drops a result when a newer read's result is already shown.
   */
  private async loadForkSummaries(conversationId: string, branches: ReadonlyArray<ConversationBranchRow>, loadToken: number): Promise<void> {
    const sequence = ++this.forkSummaryReadSequence;
    try {
      const summaries = await ConversationEngine.LoadForkSummaries(conversationId, this.CurrentUser, this.ProviderToUse, branches);
      if (sequence < this.forkSummaryShownSequence || !this.isActiveConversationLoad(conversationId, loadToken)) {
        return;
      }
      this.forkSummaryShownSequence = sequence;
      this.ForkSummaries = summaries;
      if (summaries.length === 0) {
        // The header Forks button goes away with the last fork, so the list closes too.
        this.ShowForksPopover = false;
      }
      this.cdr.markForCheck();
    } catch (error) {
      console.error(`Failed to load the forks of conversation ${conversationId}:`, error);
    }
  }

  /**
   * Reads the active conversation's fork rows again, keeps them, then reloads the fork
   * summaries. Keeps the earlier rows and the summaries when the rows cannot be read.
   */
  public async RefreshForkSummaries(): Promise<void> {
    const conversationId = this.ConversationId;
    if (!conversationId) {
      return;
    }
    const branches = await this.loadBranchesOrNull(conversationId);
    if (!branches || !this.isActiveConversation(conversationId)) {
      return;
    }
    this.setBranchRows(conversationId, branches);
    await this.loadForkSummaries(conversationId, branches, this.conversationLoadToken);
  }

  /**
   * The chips of each message, from the fork summaries; the same map until the summaries, the window
   * view, the fork's first own row or the avatar map change. In a fork's full view, that fork's own
   * chip is left out (it would open the view already open), and its first own row shows the fork's
   * alternatives: the original view of the message it replaced and the other forks placed there.
   */
  public get ForkChipMap(): ReadonlyMap<string, readonly MessageForkChip[]> {
    const summaries = this.ForkSummaries ?? [];
    const view = this.WindowView;
    const avatarMap = this.UserAvatarMap;
    const avatarVersion = this.userAvatarMapVersion;
    const firstOwnId = this.firstOwnRowIdOf(view);
    const cache = this.forkChipCache;
    if (cache && cache.Summaries === summaries && cache.View === view && cache.FirstOwnID === firstOwnId
      && cache.AvatarMap === avatarMap && cache.AvatarVersion === avatarVersion) {
      return cache.Map;
    }
    const map = BuildViewForkChipMap(summaries, view, firstOwnId, p => this.forkChipAvatar(p), new Date(), id => this.forkLabelOf(id));
    this.forkChipCache = { Summaries: summaries, View: view, FirstOwnID: firstOwnId, AvatarMap: avatarMap, AvatarVersion: avatarVersion, Map: map };
    return map;
  }

  /** The first own row of a fork view when the loaded window reaches it (see {@link FirstOwnRowID}); null in Main and in a draft. */
  private firstOwnRowIdOf(view: ConversationOpenView): string | null {
    if (view.Kind !== 'Fork') {
      return null;
    }
    const split = this.displayState().Split;
    return FirstOwnRowID(split, split.Inherited.length === 0 && this.HasMoreMessagesAbove);
  }

  /** Records that {@link UserAvatarMap} was filled, so the chip map is built again. */
  private markUserAvatarMapChanged(): void {
    this.userAvatarMapVersion = (this.userAvatarMapVersion ?? 0) + 1;
  }

  /** A person's entry in {@link UserAvatarMap}; ids compared without regard to case. */
  private knownUserAvatar(userId: string): {imageUrl: string | null; iconClass: string | null} | undefined {
    const avatars = this.UserAvatarMap;
    if (!avatars) {
      return undefined;
    }
    const direct = avatars.get(userId);
    if (direct) {
      return direct;
    }
    for (const [id, avatar] of avatars) {
      if (UUIDsEqual(id, userId)) {
        return avatar;
      }
    }
    return undefined;
  }

  /** The avatar of a fork participant: a person's image or icon when known, an agent's logo or icon. */
  private forkChipAvatar(participant: ForkParticipant): ForkChipAvatar {
    if (participant.Kind === 'User') {
      const known = this.knownUserAvatar(participant.ID);
      const label = participant.Name ?? 'Someone';
      return { Kind: 'User', ID: participant.ID, Label: label, Initials: ForkInitials(label), ImageURL: known?.imageUrl ?? null, IconClass: known?.iconClass ?? null };
    }
    const agent = AIEngineBase.Instance?.ReadableAgents?.find(a => UUIDsEqual(a.ID, participant.ID));
    const label = participant.Name ?? agent?.Name ?? 'Agent';
    return { Kind: 'Agent', ID: participant.ID, Label: label, Initials: ForkInitials(label), ImageURL: agent?.LogoURL ?? null, IconClass: agent?.IconClass ?? null };
  }

  /** The view the loaded rows belong to; Main when none was set. */
  public get WindowView(): ConversationOpenView {
    return this.windowView ?? MAIN_OPEN_VIEW;
  }

  /**
   * When true, thread replies in the loaded window are omitted from top-level `DisplayMessages` so
   * they can be rendered inside a collapsed thread under their root message (see
   * {@link GetThreadReplyRoots}).
   */
  @Input() CollapseThreadReplies: boolean = false;

  /**
   * Emits when a jump targets a collapsed thread reply, after scrolling to its top-level root
   * message, so the host can open the thread and reveal the reply.
   */
  @Output() ThreadReplyRevealRequested = new EventEmitter<ThreadReplyRevealRequest>();

  /**
   * The rows the message list shows for the window view; the same array until the rows or the view
   * change. Main shows every loaded row; a fork shows every inherited row, then its own rows; a draft
   * shows the rows up to its anchor.
   */
  public get DisplayMessages(): MJConversationDetailEntity[] {
    return this.displayState().Rows;
  }

  /** Returns the agent for which the active conversation is the user's primary thread, or null. */
  public get HomeThreadAgent(): HomeConversationAgentInfo | null {
    if (!this.conversation?.ID || !this.homeConversationService) {
      return null;
    }
    return this.homeConversationService.GetHomeAgentForConversation(this.conversation.ID);
  }

  /**
   * Returns the target agent if the user can promote the current conversation to be their
   * primary conversation with that agent (owned, non-archived, editable, and not already primary).
   */
  public get CanMakeHomeConversationTarget(): HomeConversationAgentInfo | null {
    if (
      !this.conversation?.ID ||
      !this.homeConversationService ||
      !this.currentUser ||
      this.EffectiveReadOnly ||
      this.conversation.IsArchived
    ) {
      return null;
    }
    if (this.conversation.UserID && !UUIDsEqual(this.conversation.UserID, this.currentUser.ID)) {
      return null;
    }
    const targetAgentId = this.conversation.DefaultAgentID ?? null;
    if (!targetAgentId) {
      return null;
    }
    if (this.homeConversationService.IsHomeConversationForAgent(this.conversation.ID, targetAgentId)) {
      return null;
    }
    const agent = AIEngineBase.Instance?.ReadableAgents?.find((a) => UUIDsEqual(a.ID, targetAgentId));
    return {
      AgentID: agent?.ID ?? targetAgentId,
      AgentName: agent?.Name?.trim() || 'Agent',
    };
  }

  /** True when loaded conversation details contain BOTH direct interactive chat turns and proactive/routed turns. */
  public get HasMixedMessageSources(): boolean {
    return HasMixedMessageSources(this.messages ?? []);
  }

  /**
   * True when the compact header `Filter` toggle button should appear:
   * only when loaded details contain BOTH interactive chats and proactive turns,
   * OR when a non-`'all'` filter is currently active so the user can always clear it.
   */
  public get ShowThreadSourceFilterButton(): boolean {
    if (!this.conversation?.ID) {
      return false;
    }
    return this.HasMixedMessageSources || this.SourceFilterMode !== 'all';
  }

  /**
   * True when the inline thread source filter strip (`All` / `Only my chats` / `Only proactive items`)
   * is expanded below the header. Collapsed by default so there is no permanent second header bar.
   */
  public get ShowThreadSourceFilterBar(): boolean {
    return this.ShowThreadSourceFilterButton && this.IsSourceFilterDrawerOpen;
  }

  /** Expands or collapses the inline thread source filter strip. */
  public ToggleSourceFilterDrawer(): void {
    if (!this.ShowThreadSourceFilterButton) {
      return;
    }
    this.IsSourceFilterDrawerOpen = !this.IsSourceFilterDrawerOpen;
    this.cdr.markForCheck();
  }

  /** True when the top-right `⋯` overflow menu has at least one action to surface. */
  public get HasHeaderOverflowActions(): boolean {
    return Boolean(this.Conversation && (this.ShowExportButton || this.CanMakeHomeConversationTarget));
  }

  /** Toggles the top-right `⋯` overflow popover menu. */
  public ToggleHeaderOverflowMenu(): void {
    if (!this.HasHeaderOverflowActions) {
      return;
    }
    this.ShowHeaderOverflowMenu = !this.ShowHeaderOverflowMenu;
    this.cdr.markForCheck();
  }

  /** Closes the top-right `⋯` overflow popover menu, optionally restoring focus to its trigger. */
  public CloseHeaderOverflowMenu(restoreFocus = false): void {
    if (!this.ShowHeaderOverflowMenu) {
      return;
    }
    this.ShowHeaderOverflowMenu = false;
    this.cdr.markForCheck();
    if (restoreFocus) {
      this.headerOverflowButton?.nativeElement?.focus();
    }
  }

  /** Handles Escape key inside the header overflow CDK overlay. */
  public OnHeaderOverflowKeydown(event: KeyboardEvent): void {
    if (event.key === 'Escape') {
      event.preventDefault();
      this.CloseHeaderOverflowMenu(true);
    }
  }

  /** Runs Export from the overflow menu and closes the popover. */
  public OnExportFromOverflow(): void {
    this.CloseHeaderOverflowMenu();
    this.ExportConversation();
  }

  /** Runs Set as primary from the overflow menu and closes the popover. */
  public OnMakeHomeConversationFromOverflow(): void {
    this.CloseHeaderOverflowMenu();
    void this.OnMakeHomeConversation();
  }

  /** Updates the active thread source filter (`'all' | 'chats' | 'proactive'`). */
  public SetSourceFilterMode(mode: ThreadSourceFilterMode): void {
    if (this.SourceFilterMode === mode) {
      return;
    }
    this.SourceFilterMode = mode;
    this.cdr.markForCheck();
  }

  /** Promotes the active conversation to be the user's primary thread for its pinned agent. */
  public async OnMakeHomeConversation(): Promise<void> {
    const target = this.CanMakeHomeConversationTarget;
    if (!target || !this.conversation?.ID || !this.homeConversationService) {
      return;
    }
    const res = await this.homeConversationService.SetHomeConversation(target.AgentID, this.conversation.ID);
    if (res.Success) {
      MJNotificationService.Instance?.CreateSimpleNotification(
        `Updated your primary conversation with ${target.AgentName}. Future activity will appear here.`,
        'success',
        3500
      );
      this.cdr.markForCheck();
    } else {
      MJNotificationService.Instance?.CreateSimpleNotification(
        res.Message || `Could not update your primary conversation with ${target.AgentName}.`,
        'error',
        4000
      );
    }
  }

  /** The loaded rows split for the window view, and the rows shown; rebuilt only when one of their inputs changes. */
  private displayState(): {
    ThreadReplyRoots: UUIDMap<string>;
    MainFlow: MJConversationDetailEntity[];
    Split: ForkRows<MJConversationDetailEntity>;
    Rows: MJConversationDetailEntity[];
  } {
    const messages = this.messages ?? [];
    const view = this.WindowView;
    const collapseThreads = Boolean(this.CollapseThreadReplies);
    const sourceFilter: ThreadSourceFilterMode = this.SourceFilterMode ?? 'all';
    const cache = this.displayCache;
    if (
      cache &&
      cache.Messages === messages &&
      cache.View === view &&
      cache.CollapseThreads === collapseThreads &&
      cache.SourceFilter === sourceFilter
    ) {
      return cache;
    }
    const threadReplyRoots = collapseThreads ? GetThreadReplyRoots(messages) : EMPTY_THREAD_REPLY_ROOTS;
    const mainFlow = collapseThreads ? messages.filter((m) => !threadReplyRoots.Has(m.ID)) : messages;
    const split = SplitForkRows(mainFlow, view);
    const baseRows = view.Kind === 'Main' ? mainFlow : [...split.Inherited, ...split.Own];
    const rows = sourceFilter === 'all' ? baseRows : FilterMessagesBySourceMode(baseRows, sourceFilter);
    const next = {
      Messages: messages,
      View: view,
      CollapseThreads: collapseThreads,
      SourceFilter: sourceFilter,
      ThreadReplyRoots: threadReplyRoots,
      MainFlow: mainFlow,
      Split: split,
      Rows: rows,
    };
    this.displayCache = next;
    return next;
  }

  /**
   * Top-level root ID for `message` when {@link CollapseThreadReplies} is on and `message` is a
   * thread reply; null when thread collapsing is off or `message` belongs in the main flow.
   */
  private collapsedThreadRootId(message: MJConversationDetailEntity): string | null {
    if (!this.CollapseThreadReplies) {
      return null;
    }
    const fromLoaded = this.displayState().ThreadReplyRoots.Get(message.ID);
    if (fromLoaded) {
      return fromLoaded;
    }
    const loaded = this.messages ?? [];
    if (loaded.some((m) => UUIDsEqual(m.ID, message.ID))) {
      return null;
    }
    return GetThreadReplyRoots([...loaded, message]).Get(message.ID) ?? null;
  }

  /**
   * Puts `message` in place of the row with its id in the displayed rows and their split, keeping those
   * arrays. They are copies of `messages`, so an entity replaced in place there is replaced here too.
   */
  private replaceDisplayedRow(message: MJConversationDetailEntity): void {
    const cache = this.displayCache;
    if (!cache || cache.Messages !== this.messages) {
      return;
    }
    this.replaceRowIn(cache.MainFlow, message);
    this.replaceRowIn(cache.Rows, message);
    this.replaceRowIn(cache.Split.Inherited, message);
    this.replaceRowIn(cache.Split.Own, message);
  }

  /** Puts `message` in place of the row with its id in `rows`; leaves `messages` itself alone. */
  private replaceRowIn(rows: MJConversationDetailEntity[], message: MJConversationDetailEntity): void {
    if (rows === this.messages) {
      return;
    }
    const index = rows.findIndex(m => UUIDsEqual(m.ID, message.ID));
    if (index >= 0) {
      rows[index] = message;
    }
  }

  /** True when older rows remain above the loaded window of the open view's path, in every view. */
  public get ListHasMoreAbove(): boolean {
    return this.HasMoreMessagesAbove;
  }

  /** The summary of the open fork; null in Main, in a draft, or before the summaries load. */
  public get OpenForkSummary(): ForkSummary | null {
    return this.forkSummaryOf(this.OpenView);
  }

  /** The summary of the fork a view shows; null for Main, a draft, or before the summaries load. */
  private forkSummaryOf(view: ConversationOpenView): ForkSummary | null {
    if (view.Kind !== 'Fork') {
      return null;
    }
    return (this.ForkSummaries ?? []).find(s => UUIDsEqual(s.Branch.ID, view.BranchID)) ?? null;
  }

  /** The title of the open fork: its display name, "New fork" for a draft. */
  public get OpenViewTitle(): string {
    const view = this.OpenView;
    if (view.Kind === 'DraftFork') {
      return DRAFT_FORK_TITLE;
    }
    return view.Kind === 'Fork' ? this.forkLabelOf(view.BranchID) : 'Fork';
  }

  /** The kind of the open fork (a draft is a Fork). */
  public get OpenViewKind(): ForkKind {
    return this.OpenForkSummary?.Kind ?? 'Fork';
  }

  /** The kind icon of the open fork. */
  public get OpenViewIcon(): string {
    return ForkKindIcon(this.OpenViewKind);
  }

  /** How the message list draws the rows shown; null in Main. */
  public get ForkLayout(): ForkViewLayout | null {
    return this.layoutState().Layout;
  }

  /** The composer placeholder of a conversation's composer: "Message this fork" in a fork or draft of the active conversation. */
  public ComposerPlaceholderFor(conversationId: string | null | undefined): string {
    const active = !!conversationId && UUIDsEqual(conversationId, this.ConversationId);
    if (active && this.OpenView.Kind !== 'Main') {
      return FORK_COMPOSER_PLACEHOLDER;
    }
    if (active && this.SendSlotMode === 'send' && this.AllowStopRun !== false) {
      const stoppedAgent = this.stoppedLastReplyAgent();
      if (stoppedAgent !== undefined) {
        return `Continue, or tell ${stoppedAgent ?? 'the agent'} what to do differently`;
      }
      if (this.HomeThreadAgent) {
        return MAIN_COMPOSER_PLACEHOLDER;
      }
      const owner = this.CurrentOwnerAgent;
      if (owner && !owner.IsConversationManager) {
        if (owner.Name.trim().toLowerCase() === 'video studio') {
          return `Ask ${owner.Name} for changes, like "make the opening faster"`;
        }
        return `Ask ${owner.Name} for changes or a follow-up...`;
      }
    }
    return MAIN_COMPOSER_PLACEHOLDER;
  }

  /**
   * The agent of the last shown message when it is a reply the user stopped (null when its name
   * is unknown); undefined when the last message is anything else. Any message sent now resumes
   * that run, so the placeholder says so.
   */
  private stoppedLastReplyAgent(): string | null | undefined {
    const rows = this.DisplayMessages;
    const last = rows[rows.length - 1];
    if (!last) {
      return undefined;
    }
    const run = this.AgentRunsByDetailId?.get(last.ID);
    if (!run?.WasStoppedByUser) {
      return undefined;
    }
    return run.Agent ?? last.Agent ?? this.assistantDisplayName ?? null;
  }

  /** The hint under the composer while a fork or draft window is shown; null in Main. */
  public get ComposerHint(): string | null {
    return this.layoutState().Hint;
  }

  /** The layout of the rows shown and the composer hint; rebuilt only when the rows, the window view or the summaries change. */
  private layoutState(): { Layout: ForkViewLayout | null; Hint: string | null } {
    const rows = this.DisplayMessages;
    const view = this.WindowView;
    const summaries = this.ForkSummaries ?? [];
    const cache = this.layoutCache;
    if (cache && cache.Rows === rows && cache.View === view && cache.Summaries === summaries) {
      return cache;
    }
    const isMain = view.Kind === 'Main';
    const next = {
      Rows: rows,
      View: view,
      Summaries: summaries,
      Layout: BuildForkViewLayout(rows, view, isMain ? null : this.forkMarkerText(view)),
      Hint: isMain ? null : this.composerHintFor(view),
    };
    this.layoutCache = next;
    return next;
  }

  /** The composer hint of a fork or draft view; reads the anchor row only when the summary has no anchor time. */
  private composerHintFor(view: ConversationOpenView): string {
    const anchorAt = this.forkSummaryOf(view)?.AnchorAt ?? this.anchorTimeOf(view);
    return BuildForkComposerHint(anchorAt, d => this.formatForkTime(d));
  }

  /**
   * The fork marker text of a fork or draft view. The "from" part names the author of the replaced
   * message (the fork's SourceDetailID) when the fork has one, else the anchor's author.
   */
  private forkMarkerText(view: ConversationOpenView): string {
    const format = (d: Date) => this.formatForkTime(d);
    if (view.Kind === 'DraftFork') {
      const sourceAuthor = view.SourceAuthorName ?? this.loadedAuthorOf(view.SourceDetailID);
      return BuildForkMarkerText({ IsDraft: true, StarterName: null, AnchorAuthorName: sourceAuthor, StartedAt: null }, format);
    }
    const summary = this.forkSummaryOf(view);
    const created = summary?.Branch.__mj_CreatedAt;
    return BuildForkMarkerText({
      IsDraft: false,
      StarterName: summary?.StartedByName ?? null,
      AnchorAuthorName: this.forkFromAuthorOf(view, summary),
      StartedAt: created ? new Date(created) : null,
    }, format);
  }

  /**
   * The author a fork's marker names: with a source message, the summary's source author, else that row's
   * author when it is loaded; with none, the summary's anchor author, else the loaded anchor row's.
   */
  private forkFromAuthorOf(view: ConversationOpenView, summary: ForkSummary | null): string | null {
    const sourceId = summary?.Branch.SourceDetailID ?? this.forkRowOfView(view)?.SourceDetailID ?? null;
    if (sourceId) {
      return summary?.SourceAuthorName ?? this.loadedAuthorOf(sourceId);
    }
    return summary?.AnchorAuthorName ?? this.anchorAuthorOf(view);
  }

  /** The fork row of a fork view among this chat area's fork rows; null for another view or when it is not loaded. */
  private forkRowOfView(view: ConversationOpenView): ConversationBranchRow | null {
    if (view.Kind !== 'Fork') {
      return null;
    }
    return (this.branches ?? []).find(b => UUIDsEqual(b.ID, view.BranchID)) ?? null;
  }

  /** The time of a view's anchor row; null when it is not loaded. */
  private anchorTimeOf(view: ConversationOpenView): Date | null {
    const anchor = this.anchorRowOf(view);
    return anchor?.__mj_CreatedAt ? new Date(anchor.__mj_CreatedAt) : null;
  }

  /** The author of a view's anchor row; null when it is not loaded. */
  private anchorAuthorOf(view: ConversationOpenView): string | null {
    const anchor = this.anchorRowOf(view);
    return anchor ? this.rowAuthorOf(anchor) : null;
  }

  /** The author of a loaded row; null when the row is not loaded. */
  private loadedAuthorOf(detailId: string): string | null {
    const row = (this.messages ?? []).find(m => UUIDsEqual(m.ID, detailId));
    return row ? this.rowAuthorOf(row) : null;
  }

  /** The author of a row: the agent of an agent row, else the person. */
  private rowAuthorOf(row: MJConversationDetailEntity): string | null {
    return (row.AgentID ? row.Agent : row.User) ?? null;
  }

  /**
   * The anchor of a view among the loaded rows: a draft's anchor row when it is loaded, else the view's
   * last inherited row.
   */
  private anchorRowOf(view: ConversationOpenView): MJConversationDetailEntity | null {
    const messages = this.messages ?? [];
    const anchorId = view.Kind === 'DraftFork' ? view.AnchorDetailID : null;
    const anchor = anchorId ? messages.find(m => UUIDsEqual(m.ID, anchorId)) : undefined;
    if (anchor) {
      return anchor;
    }
    const state = this.displayState();
    const inherited = view === this.WindowView ? state.Split.Inherited : SplitForkRows(state.MainFlow, view).Inherited;
    return inherited.length > 0 ? inherited[inherited.length - 1] : null;
  }

  /** A short date and time for fork text, in the person's locale. */
  private formatForkTime(d: Date): string {
    return d.toLocaleString(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
  }

  /** Refreshes the fork summaries once, shortly after a burst of fork rows. */
  private scheduleForkSummaryRefresh(): void {
    if (this.forkSummaryRefreshTimer) {
      clearTimeout(this.forkSummaryRefreshTimer);
    }
    this.forkSummaryRefreshTimer = setTimeout(() => {
      this.forkSummaryRefreshTimer = null;
      void this.RefreshForkSummaries();
    }, 400);
  }

  /**
   * Refreshes the fork summaries soon when `row` is a fork row, then tells whether the row belongs
   * on screen in the open view. A row written in another view (a turn started in Main while a fork
   * is open) does not.
   */
  private acceptRowForOpenView(row: { BranchID?: string | null }): boolean {
    if (row.BranchID != null) {
      this.scheduleForkSummaryRefresh();
    }
    return IsRowInOpenView(this.OpenView, row);
  }

  /**
   * Has the open artifact viewer load again in the open view's scope; it reads its `Scope` input
   * only when it loads. Asks for the selected version (0 asks for the newest); a version that
   * is not in the scope shows the newest one with a notice. Does nothing while the pane is closed.
   */
  private refreshArtifactViewerForScope(): void {
    if (!this.ShowArtifactPanel || !this.SelectedArtifactId) {
      return;
    }
    // Renders first, so the viewer's Scope input holds the new scope when it reloads.
    this.cdr.detectChanges();
    this.ArtifactViewerRefresh$.next({ artifactId: this.SelectedArtifactId, versionNumber: this.SelectedVersionNumber ?? 0 });
  }

  /**
   * Loads the window of the open view into the store: the newest page of the view's path; older pages
   * load as the person scrolls up. A draft's path is its parent's, and its first page ends at its
   * anchor; a draft with no anchor inherits nothing, so its window is empty.
   */
  private loadWindowForOpenView(conversationId: string): Promise<void> {
    const view = this.OpenView;
    const branchId = this.OpenViewBranchId;
    if (view.Kind !== 'DraftFork') {
      return this.windowStore.LoadLatest(conversationId, this.CurrentUser, branchId);
    }
    if (view.ForkFromSequence == null) {
      this.windowStore.Reset(conversationId, branchId);
      return Promise.resolve();
    }
    return this.windowStore.LoadLatest(conversationId, this.CurrentUser, branchId, view.ForkFromSequence);
  }

  /**
   * Reloads the window of the open view's path (see {@link loadWindowForOpenView}), then the fork
   * rows, the open artifact viewer, the agent runs, artifacts and ratings, and the pins in the scope
   * of the open view's path. The earlier fork rows stay when the rows cannot be read. The pin count
   * and the loaded pins keep their earlier values until that read lands. Restarts the agent-run poll
   * in the new scope. Stops when a newer view reload or conversation load starts; the newer load
   * reads the window, fork rows and pins again.
   *
   * @returns true when the window and peripherals loaded on the open view's path; false when there
   *   is no conversation, a newer load replaced this one, the window read failed, or the reload failed.
   */
  private async reloadWindowForView(): Promise<boolean> {
    const conversationId = this.ConversationId;
    if (!conversationId) {
      return false;
    }
    const reloadToken = ++this.viewReloadToken;
    const loadToken = this.conversationLoadToken;
    const isCurrent = (): boolean =>
      reloadToken === this.viewReloadToken && this.isActiveConversationLoad(conversationId, loadToken);
    try {
      const recorded = this.pinsDuringViewReload;
      const pins = recorded && recorded.LoadToken === loadToken
        ? recorded
        : { LoadToken: loadToken, Count: this.windowStore.PinnedTotalCount, Details: [...this.windowStore.PinnedDetails] };
      this.pinsDuringViewReload = pins;

      await this.loadWindowForOpenView(conversationId);
      if (!isCurrent()) {
        return false;
      }
      if (this.pinsHydrated) {
        this.windowStore.SetPinnedDetails(pins.Details);
      }
      this.windowStore.SetPinnedCount(pins.Count);

      const branches = await this.loadBranchesOrNull(conversationId);
      if (!isCurrent()) {
        return false;
      }
      if (branches) {
        this.setBranchRows(conversationId, branches);
      }
      this.applyWindowSnapshot();
      this.refreshArtifactViewerForScope();
      this.agentStateService.startPolling(this.CurrentUser, conversationId, this.openViewScope(conversationId));

      this.lastLoadedConversationId = null;
      await Promise.all([
        this.loadPeripheralData(conversationId, this.windowStore.GetSnapshot(), loadToken),
        this.reloadPinsForScope(conversationId, loadToken)
      ]);
      if (!isCurrent()) {
        return false;
      }
      this.cdr.detectChanges();
      return !this.windowStore.LoadFailed;
    } catch (error) {
      console.error('Failed to reload the conversation for the open view:', error);
      if (isCurrent()) {
        MJNotificationService.Instance.CreateSimpleNotification('Could not load this view of the conversation', 'error', 3000);
      }
      return false;
    } finally {
      // The newest reload owns the recorded pins; it clears them however it ends.
      if (reloadToken === this.viewReloadToken) {
        this.pinsDuringViewReload = null;
      }
    }
  }

  /** Detail ids whose completion this instance has already applied. A live callback and the replay window can both deliver one finish. */
  private handledCompletionIds?: Set<string>;

  /**
   * Handle message completion triggered by PubSub completion event
   * Reloads message, agent run, and artifacts, then updates UI
   * @param message The message that completed
   * @param agentRunId The ID of the agent run that completed
   */
  private async handleMessageCompletion(
    message: MJConversationDetailEntity,
    _agentRunId: string,
    expectedConversationId: string | null | undefined = message.ConversationID,
    loadToken = this.conversationLoadToken
  ): Promise<void> {
    const viewToken = this.viewReloadToken;
    const completionId = message.ID ? NormalizeUUID(message.ID) : '';
    const existingAgentRun = this.AgentRunsByDetailId.get(message.ID);
    const isNewContinuationRun = Boolean(
      _agentRunId && existingAgentRun?.ID && !UUIDsEqual(existingAgentRun.ID, _agentRunId)
    );
    if (completionId) {
      this.handledCompletionIds ??= new Set();
      if (isNewContinuationRun) {
        this.handledCompletionIds.delete(completionId);
      } else if (this.handledCompletionIds.has(completionId)) {
        return;
      }
      this.handledCompletionIds.add(completionId);
    }
    let finished = false;
    try {
      const isCurrent = () => viewToken === this.viewReloadToken && this.isCurrentConversationContext(expectedConversationId, loadToken);

      LogStatusEx({message: `🎉 Handling completion for message ${message.ID}`, verboseOnly: true});

      // Snapshot the artifact population before the reloads below so we can tell a NEW artifact
      // from a new VERSION of one already on screen (#529).
      const artifactBaseline = this.snapshotArtifactPanelBaseline();

      // The freshly loaded row also proves conversation membership for the artifact pass.
      const requestedId = message.ID;
      const loaded = await message.Load(requestedId);
      if (!isCurrent()) {
        return;
      }

      // If this is a bottom continuation reply linked via ParentID to an earlier workflow message,
      // also reload that originating message so its completion note and step artifacts stay fresh.
      if (message.ParentID) {
        const originMsg = (this.messages ?? []).find((m) => UUIDsEqual(m.ID, message.ParentID));
        if (originMsg?.ID) {
          await originMsg.Load(originMsg.ID);
          if (!isCurrent()) {
            return;
          }
          this.windowStore.ApplyLocalDetail(originMsg);
        }
      }

      // Reload agent run to get final status, timestamps, and cost
      if (isNewContinuationRun) {
        await this.addAgentRunToMap(message.ConversationID, message.ID, _agentRunId, true);
        if (!isCurrent()) {
          return;
        }
      } else {
        const agentRun = this.AgentRunsByDetailId.get(message.ID);
        if (agentRun?.ID) {
          await agentRun.Load(agentRun.ID);
          if (!isCurrent()) {
            return;
          }
          await this.loadHandoffStepsForRunIds([agentRun.ID], expectedConversationId, loadToken);
          if (!isCurrent()) {
            return;
          }
        }
      }

      // Reload artifacts for this completed message
      const validated = loaded && UUIDsEqual(message.ID, requestedId) && UUIDsEqual(message.ConversationID, expectedConversationId);
      const refreshed = await this.reloadArtifactsForMessage(validated ? message : requestedId, expectedConversationId, loadToken);
      if (!isCurrent()) {
        return;
      }

      // Merge delegated messages from the same refresh. A failed read still gets a retry.
      await this.reloadMessagesForActiveConversation(refreshed ? 'refreshed' : 'retry');
      if (!isCurrent()) {
        return;
      }

      // Invalidate cache since reloadMessages may have loaded new delegated-agent messages
      // that are not in the cache set by reloadArtifactsForMessage().
      // Without this, navigating away and back would show stale data.
      if (message.ConversationID) {
        this.resetComponentState(message.ConversationID);
      }

      // Update inProgressMessageIds to include new delegated agents
      // This triggers callback registration via the setter in message-input
      this.InProgressMessageIds = [...this.messages
        .filter(m => m.Status === 'In-Progress')
        .map(m => m.ID)];

      // Open/refresh the artifact panel from the version diff (not just the triggering message).
      // When Sage delegates to a sub-agent (e.g., Skip), the artifact is on the sub-agent's
      // message, not Sage's. Checking only the triggering message would miss delegated artifacts.
      // #529: a delegated build discovered here must surface even with the panel already open on
      // another artifact, so this is NOT gated on `!this.showArtifactPanel`.
      await this.decideAndApplyArtifactPanel(artifactBaseline, expectedConversationId);
      if (!isCurrent()) return;

      // Remove task from ActiveTasksService (clears spinner in conversation list)
      const task = this.activeTasks.getByConversationDetailId(message.ID);
      if (task) {
        this.activeTasks.remove(task.id);
      }

      // The completed message was mutated in place — refresh the window's copy too.
      this.windowStore.ApplyLocalDetail(message);

      // Force re-render with updated agent run and artifacts
      this.rebuildHandoffsMap();
      this.messages = [...this.messages];
      this.cdr.detectChanges();

      LogStatusEx({message: `✅ Completion handled for message ${message.ID}`, verboseOnly: true});
      finished = true;
    } catch (error) {
      console.error(`Error handling message completion for ${message.ID}:`, error);
      this.cdr.detectChanges();
    } finally {
      // A switch away mid-reload must not consume the completion. The next load still has the replay entry.
      if (!finished && completionId) {
        this.handledCompletionIds?.delete(completionId);
      }
      // The row was loaded above whatever happened after; if it settled, it is no longer in flight.
      this.dropSettledFromInFlight();
    }
  }

  async OnAgentResponse(event: {message: MJConversationDetailEntity, agentResult: any}): Promise<void> {
    // Guard: ignore agent responses from background inputs for other conversations.
    // See onMessageSent() for the full explanation.
    if (!UUIDsEqual(event.message.ConversationID, this.ConversationId)) {
      if (event.message.ConversationID) {
        this.resetComponentState(event.message.ConversationID);
      }
      return;
    }
    if (!this.acceptRowForOpenView(event.message)) {
      return;
    }

    // Add the agent's response message to the conversation
    this.windowStore.ApplyLocalDetail(event.message);
    this.messages = [...this.messages, event.message];

    // Invalidate cache for this conversation since we have new messages
    if (this.ConversationId) {
      this.resetComponentState(this.ConversationId);
    }

    // Where the viewport goes when the agent responds
    this.followTranscript('new', event.message);

    // CRITICAL FIX: Always refresh the agent run data when agent completes
    // This ensures we get the final status and timestamps, replacing any stale data from when agent started
    // agentResult is ExecuteAgentResult which contains agentRun property
    if (event.agentResult?.agentRun?.ID) {
      await this.addAgentRunToMap(event.message.ConversationID, event.message.ID, event.agentResult.agentRun.ID, true);  // forceRefresh = true
      if (!this.isActiveConversation(event.message.ConversationID)) {
        return;
      }
    }

    // Snapshot the artifact population before reload so we can tell a NEW artifact from a new
    // VERSION of one already on screen (#529).
    const artifactBaseline = this.snapshotArtifactPanelBaseline();

    // Reload artifact mapping for this message to pick up newly created artifacts
    await this.reloadArtifactsForMessage(event.message.ID, event.message.ConversationID);
    if (!this.isActiveConversation(event.message.ConversationID)) {
      return;
    }

    // #529: open a newly created artifact even with the panel already open on another one, refresh
    // the shown artifact when it gained a version, and switch to a retargeted one.
    await this.decideAndApplyArtifactPanel(artifactBaseline, event.message.ConversationID);

    this.AgentMessageReceived?.emit({
      message: event.message,
      agentResult: event.agentResult as ExecuteAgentResult,
    });

    // Force change detection to update the UI
    this.cdr.detectChanges();
  }

  /** @deprecated Use {@link OnAgentResponse}. */
  async onAgentResponse(event: {message: MJConversationDetailEntity, agentResult: any}): Promise<void> {
    return this.OnAgentResponse(event);
  }

  /**
   * Reset component-level UI state so peripheral data reprocesses on next load.
   * Does NOT invalidate ConversationEngine cache — the engine is the single source of truth
   * and is kept warm via AddDetailToCache/UpdateDetailInCache.
   */
  private resetComponentState(conversationId: string): void {
    // Reset so loadPeripheralData re-runs on next conversation load
    if (this.lastLoadedConversationId === conversationId) {
      this.lastLoadedConversationId = null;
    }
  }

  /**
   * Add or update an agent run in the map
   * Called when a new agent run completes to keep the map in sync
   * @param forceRefresh If true, always reload from database even if already in map (used when status changes)
   */
  private async addAgentRunToMap(conversationId: string | null | undefined, conversationDetailId: string, agentRunId: string, forceRefresh: boolean = false): Promise<MJAIAgentRunEntityExtended> {
    try {
      const existingRun = this.AgentRunsByDetailId.get(conversationDetailId);
      // Always refresh if forced, or if not in map yet
      if (forceRefresh || !existingRun) {
        const md = this.ProviderToUse;
        const agentRun = await md.GetEntityObject<MJAIAgentRunEntityExtended>('MJ: AI Agent Runs', this.CurrentUser);
        if (await agentRun.Load(agentRunId)) {
          if (!this.isActiveConversation(conversationId)) {
            return agentRun;
          }

          if (!existingRun || ShouldReplaceDetailAgentRun(existingRun, agentRun)) {
            this.AgentRunsByDetailId.set(conversationDetailId, agentRun);

            // Also update ConversationEngine's cache for other consumers
            if (conversationId) {
              ConversationEngine.Instance.SetAgentRunForDetail(conversationId, conversationDetailId, agentRun);
            }
          } else if (forceRefresh && !UUIDsEqual(existingRun.ID, agentRun.ID)) {
            // A continuation synthesis run completed, but existingRun is the primary
            // root orchestrating run — reload existingRun so its final status/timestamps are fresh.
            await existingRun.Load(existingRun.ID);
            if (conversationId) {
              ConversationEngine.Instance.SetAgentRunForDetail(conversationId, conversationDetailId, existingRun);
            }
          }

          await this.loadHandoffStepsForRunIds([agentRunId], conversationId);
          if (!this.isActiveConversation(conversationId)) {
            return agentRun;
          }

          // Refresh the target message in place when already rendered; fall back to
          // shallow array copy only when the message is not yet mounted in the list.
          const targetMessage = this.messages.find(m => UUIDsEqual(m.ID, conversationDetailId));
          if (!targetMessage || !this.messageListComponent?.RefreshRenderedMessage(targetMessage, { markStreaming: false })) {
            this.messages = [...this.messages];
          }
          this.cdr.detectChanges();

        }
        return this.AgentRunsByDetailId.get(conversationDetailId) ?? agentRun;
      } 
      else {
        return existingRun;
      }
    } catch (error) {
      console.error('Failed to load agent run for map:', error);
      throw error;
    }
  }

  /**
   * Reload artifacts for a conversation, triggered by a specific message ID.
   * Processes ALL messages in the conversation (not just the trigger message)
   * so that artifacts from delegated sub-agent messages are also picked up.
   * Called after an artifact is created to update the UI immediately.
   * Invalidates and refreshes the conversation cache.
   */
  private async reloadArtifactsForMessage(source: string | MJConversationDetailEntity, expectedConversationId?: string | null, loadToken = this.conversationLoadToken): Promise<boolean> {
    const viewToken = this.viewReloadToken;
    const conversationDetailId = typeof source === 'string' ? source : source.ID;
    LogStatusEx({message: `🔄 Reloading artifacts for message ${conversationDetailId}`, verboseOnly: true});
    try {
      const detail = typeof source === 'string'
        ? await this.ProviderToUse.GetEntityObject<MJConversationDetailEntity>('MJ: Conversation Details', this.CurrentUser)
        : source;
      if (typeof source === 'string' && !(await detail.Load(conversationDetailId))) {
        console.error('Failed to load conversation detail');
        return false;
      }
      const detailConversationId = detail.ConversationID;
      const targetConversationId = expectedConversationId ?? detailConversationId;
      const isCurrent = () => viewToken === this.viewReloadToken && this.isCurrentConversationContext(targetConversationId, loadToken);
      if (!UUIDsEqual(detailConversationId, targetConversationId) || !isCurrent()) {
        return false;
      }

      // Refresh the newest window page — picks up artifacts written by the just-finished run
      // without re-querying the whole conversation.
      await this.windowStore.RefreshLatest(this.CurrentUser);
      if (!isCurrent()) {
        return false;
      }

      // Reprocess peripheral data from the refreshed window
      const snapshot = this.windowStore.GetSnapshot();
      if (snapshot.LoadFailed || !UUIDsEqual(snapshot.ConversationID, detailConversationId)) return false;
      this.lastLoadedConversationId = null;
      await this.loadPeripheralData(detailConversationId, snapshot, loadToken);
      return isCurrent() && UUIDsEqual(this.lastLoadedConversationId, detailConversationId);
    } catch (error) {
      console.error('Failed to reload artifacts for message:', error);
      return false;
    }
  }

  /** Currently assigned project entity for the active conversation (if loaded in engine). */
  public get ActiveProject(): MJProjectEntity | null {
    const pid = this.Conversation?.ProjectID;
    if (!pid) return null;
    return this.engine?.Projects?.find((p) => UUIDsEqual(p.ID, pid)) ?? null;
  }

  /** Project entity matching {@link PendingProjectId} while composing a new unsaved conversation. */
  public get PendingProject(): MJProjectEntity | null {
    if (!this.PendingProjectId) return null;
    return this.engine?.Projects?.find((p) => UUIDsEqual(p.ID, this.PendingProjectId)) ?? null;
  }

  /** Semantic color class for the active (or pending new-chat) project pill. */
  public get ActiveProjectColorClass(): string {
    return GetProjectColorClass(this.ActiveProject?.Color ?? this.PendingProject?.Color);
  }

  /** Normalized Font Awesome icon token for the active (or pending new-chat) project pill. */
  public get ActiveProjectIcon(): string {
    return NormalizeProjectIcon(this.ActiveProject?.Icon ?? this.PendingProject?.Icon, 'fa-folder');
  }

  /** True when the current user can assign or change this conversation's project. */
  public get CanAssignProject(): boolean {
    if (!this.Conversation || this.EffectiveReadOnly || !this.CurrentUser) {
      return false;
    }
    return this.engine?.CanMoveConversation?.(this.Conversation, this.CurrentUser.ID) ?? true;
  }

  OpenProjectSelector(): void {
    if (this.EffectiveReadOnly || !this.CanAssignProject) {
      return;
    }
    this.projectSelectorReturnFocusEl =
      typeof document !== 'undefined' ? (document.activeElement as HTMLElement | null) : null;
    this.ShowProjectSelector = true;
  }

  /** Closes the Assign to Project command palette and restores focus to the trigger element. */
  public CloseProjectSelector(): void {
    if (!this.ShowProjectSelector) return;
    this.ShowProjectSelector = false;
    const returnEl = this.projectSelectorReturnFocusEl;
    this.projectSelectorReturnFocusEl = null;
    queueMicrotask(() => returnEl?.focus?.());
  }

  /** @deprecated Use {@link OpenProjectSelector}. */
  openProjectSelector(): void {
    return this.OpenProjectSelector();
  }

  ToggleMembersModal(): void {
    this.ShowMembersModal = !this.ShowMembersModal;
  }

  /** @deprecated Use {@link ToggleMembersModal}. */
  toggleMembersModal(): void {
    return this.ToggleMembersModal();
  }

  ViewArtifacts(): void {
    this.ShowArtifactsModal = true;
  }

  /** @deprecated Use {@link ViewArtifacts}. */
  viewArtifacts(): void {
    return this.ViewArtifacts();
  }

  /**
   * Recompute the cached artifactCountDisplay from the effective artifacts map.
   * Must be called whenever artifactsByDetailId, systemArtifactsByDetailId,
   * or showSystemArtifacts changes, instead of using a getter that can produce
   * different values between Angular change-detection passes (NG0100).
   */
  private updateArtifactCountDisplay(): void {
    const uniqueArtifactIds = new Set<string>();
    for (const artifactList of this.EffectiveArtifactsMap.values()) {
      for (const info of artifactList) {
        uniqueArtifactIds.add(info.artifactId);
      }
    }
    this.ArtifactCountDisplay = uniqueArtifactIds.size;
  }

  /**
   * Calculate count of unique artifacts (not versions) - user-visible only
   * Used for initial artifact count (doesn't change with toggle)
   */
  private calculateUniqueArtifactCount(): number {
    const uniqueArtifactIds = new Set<string>();
    for (const artifactList of this.ArtifactsByDetailId.values()) {
      for (const info of artifactList) {
        uniqueArtifactIds.add(info.artifactId);
      }
    }
    return uniqueArtifactIds.size;
  }

  /**
   * Every (artifactId, versionNumber) pair currently known across all messages, with the version's
   * creation time so candidates can be ordered by recency rather than by whichever conversation
   * detail the map happened to iterate last.
   */
  private allArtifactRefs(): ArtifactVersionRef[] {
    const refs: ArtifactVersionRef[] = [];
    for (const artifactList of this.ArtifactsByDetailId.values()) {
      for (const info of artifactList) {
        refs.push({
          artifactId: info.artifactId,
          versionNumber: info.versionNumber,
          versionCreatedAt: info.versionCreatedAt,
        });
      }
    }
    return refs;
  }

  /**
   * Captures everything {@link decideAndApplyArtifactPanel} needs to judge, at the START of a turn,
   * whether the artifact population changed BECAUSE of that turn.
   *
   * The version map alone is not enough. `artifactsByDetailId` is rebuilt for reasons unrelated to
   * any run — `resetConversationScopedViewState` does not clear it on a conversation switch, so it
   * still holds the previous conversation's artifacts until `loadPeripheralData` lands, and the
   * missed-completion path in `loadMessages` runs BEFORE that rebuild. A snapshot taken there
   * describes a different conversation entirely, and every artifact of the conversation being
   * opened would read as newly created. So the baseline also records which conversation the map
   * was holding, the paging generation, and the user's selection epoch.
   */
  private snapshotArtifactPanelBaseline(): ArtifactPanelBaseline {
    return {
      Versions: SnapshotArtifactVersions(this.allArtifactRefs()),
      conversationId: this.ConversationId,
      MapConversationId: this.artifactMapConversationId ?? this.lastLoadedConversationId,
      MapGeneration: this.artifactMapGeneration,
      SelectionEpoch: this.artifactSelectionEpoch,
    };
  }

  /**
   * Diffs the current artifact population against a baseline and carries out the resulting panel
   * action. The single entry point for all three completion paths, which previously each carried
   * their own copy of the snapshot/decide/apply sequence.
   *
   * @param baseline - From {@link snapshotArtifactPanelBaseline}, taken before the turn's reloads.
   * @param conversationId - The conversation this turn belongs to.
   */
  private hostInterceptedArtifactId: string | null = null;

  private async decideAndApplyArtifactPanel(
    baseline: ArtifactPanelBaseline,
    conversationId: string | null | undefined
  ): Promise<void> {
    // The baseline is comparable only if the map was holding THIS conversation's artifacts when it
    // was taken, and nothing merged an older page in since.
    const baselineComparable =
      baseline.MapConversationId != null &&
      UUIDsEqual(baseline.MapConversationId, baseline.conversationId) &&
      this.artifactMapGeneration === baseline.MapGeneration;

    const hostIntercepted = !this.ShowArtifactPanel && this.hostInterceptedArtifactId != null;
    const action = DecideArtifactPanelAction({
      panelOpen: this.ShowArtifactPanel || hostIntercepted,
      selectedArtifactId: this.ShowArtifactPanel ? this.SelectedArtifactId : this.hostInterceptedArtifactId,
      before: baseline.Versions,
      after: this.allArtifactRefs(),
      baselineComparable,
      userChangedSelection: this.artifactSelectionEpoch !== baseline.SelectionEpoch,
    });

    if (!baselineComparable && action.kind === 'none') {
      LogStatusEx({
        message: `🎨 Skipping artifact panel decision: the before/after snapshots describe different artifact populations (map held ${baseline.MapConversationId ?? 'nothing'}, conversation was ${baseline.conversationId})`,
        verboseOnly: true
      });
    }
    await this.applyArtifactPanelAction(action, conversationId);
  }

  /**
   * Emits {@link BeforeArtifactPanelOpen} and returns `false` when a listener cancels it.
   */
  private emitBeforeArtifactPanelOpen(
    artifactId: string,
    versionNumber?: number,
    versionId?: string
  ): boolean {
    const beforeArgs = new BeforeArtifactPanelOpenEventArgs(artifactId, versionNumber, versionId);
    this.BeforeArtifactPanelOpen?.emit(beforeArgs);
    if (beforeArgs.Cancel) {
      this.hostInterceptedArtifactId = artifactId;
      return false;
    }
    this.hostInterceptedArtifactId = null;
    return true;
  }

  /**
   * Carry out the decision from {@link decideArtifactPanelAction}: open the panel on an artifact
   * version, refresh the already-open viewer, or do nothing.
   */
  private async applyArtifactPanelAction(action: ArtifactPanelAction, conversationId: string | null | undefined): Promise<void> {
    switch (action.kind) {
      case 'open':
        if (!this.emitBeforeArtifactPanelOpen(action.artifactId, action.versionNumber)) {
          return;
        }
        this.SelectedArtifactId = action.artifactId;
        this.SelectedVersionNumber = action.versionNumber;
        this.SelectedTaskGraphPanel = null;
        this.ShowRemoteBrowserPanel = false;
        this.ShowArtifactPanel = true;
        this.cdr?.markForCheck?.();
        this.AfterArtifactPanelOpen?.emit(
          new AfterArtifactPanelOpenEventArgs(action.artifactId, action.versionNumber)
        );
        await this.loadArtifactPermissions(action.artifactId, conversationId, action.artifactId);
        // The permission load is async: the user may have switched conversations or picked a
        // different artifact while it was in flight, so only narrate what is still on screen.
        if (!this.isActiveConversation(conversationId) || !UUIDsEqual(this.SelectedArtifactId, action.artifactId)) {
          return;
        }
        this.cdr?.detectChanges?.();
        LogStatusEx({
          message: `🎨 Opening artifact ${action.artifactId} v${action.versionNumber} after agent run (decided from the conversation-wide version diff, so no single detail id applies)`,
          verboseOnly: true
        });
        return;
      case 'refresh':
        if (!this.ShowArtifactPanel) {
          await this.applyArtifactPanelAction(
            { kind: 'open', artifactId: action.artifactId, versionNumber: action.versionNumber },
            conversationId
          );
          return;
        }
        // ONE channel, deliberately. Writing `selectedVersionNumber` as well would change the
        // viewer's `[versionNumber]` input in the same change-detection pass, and its `ngOnChanges`
        // would load the version a second time on top of the load this emission already starts —
        // and that second load runs without a cancellation token, so it can also land after a newer
        // one. The subject path is the one to keep: it reloads the version list too, which a
        // brand-new version needs, and it carries a load token.
        this.ArtifactViewerRefresh$.next({ artifactId: action.artifactId, versionNumber: action.versionNumber });
        return;
      case 'none':
        return;
    }
  }

  /**
   * Get the effective artifacts map based on showSystemArtifacts toggle
   * Combines user-visible and system artifacts when toggle is on
   * Uses caching to prevent infinite change detection loops
   */
  public get EffectiveArtifactsMap(): Map<string, LazyArtifactInfo[]> {
    if (!this.ShowSystemArtifacts) {
      // Only user-visible artifacts - no need to cache
      return this.ArtifactsByDetailId;
    }

    // Return cached combined map if available
    if (this._combinedArtifactsMap) {
      return this._combinedArtifactsMap;
    }

    // Combine both maps when showing system artifacts
    const combined = new Map<string, LazyArtifactInfo[]>();

    // Add all user-visible artifacts
    for (const [key, value] of this.ArtifactsByDetailId) {
      combined.set(key, [...value]);
    }

    // Add system artifacts
    for (const [key, value] of this.SystemArtifactsByDetailId) {
      if (combined.has(key)) {
        // Merge with existing artifacts for this detail
        combined.get(key)!.push(...value);
      } else {
        combined.set(key, [...value]);
      }
    }

    // Cache the result
    this._combinedArtifactsMap = combined;
    return combined;
  }

  /** @deprecated Use {@link EffectiveArtifactsMap}. */
  public get effectiveArtifactsMap(): Map<string, LazyArtifactInfo[]> {
    return this.EffectiveArtifactsMap;
  }

  /**
   * Toggles system artifacts visibility
   * Clears the cache so the map will be rebuilt on next access
   */
  public ToggleSystemArtifacts(): void {
    this.ShowSystemArtifacts = !this.ShowSystemArtifacts;
    this._combinedArtifactsMap = null; // Clear cache
    this.updateArtifactCountDisplay();
    this.cdr.detectChanges(); // Force update
  }

  /** @deprecated Use {@link ToggleSystemArtifacts}. */
  public toggleSystemArtifacts(): void {
    return this.ToggleSystemArtifacts();
  }

  /**
   * Check if there are any system artifacts in this conversation
   * Used to conditionally show/hide the "Show System" toggle button
   */
  public get HasSystemArtifacts(): boolean {
    return this.SystemArtifactsByDetailId.size > 0;
  }

  /** @deprecated Use {@link HasSystemArtifacts}. */
  public get hasSystemArtifacts(): boolean {
    return this.HasSystemArtifacts;
  }

  private _artifactsArrayCache: Array<{
    artifactId: string;
    versionId: string;
    name: string;
    versionCount: number;
    visibility: string;
    versions: Array<{versionId: string; versionNumber: number}>;
  }> = [];
  private _artifactsArrayKey = '';

  /**
   * Get unique artifacts grouped by artifact ID (not by conversation detail).
   * Returns the latest version info for each unique artifact with all versions.
   * Works with LazyArtifactInfo - uses display data without loading full entities.
   * Respects showSystemArtifacts toggle and memoizes the result across CD passes.
   */
  GetArtifactsArray(): Array<{
    artifactId: string;
    versionId: string;
    name: string;
    versionCount: number;
    visibility: string;
    versions: Array<{versionId: string; versionNumber: number}>
  }> {
    const effectiveMap = this.EffectiveArtifactsMap;
    let sig = `${this.ShowSystemArtifacts ? 1 : 0}|${effectiveMap.size}|`;
    for (const artifactList of effectiveMap.values()) {
      for (const info of artifactList) {
        sig += `${info.artifactVersionId}:${info.artifactName ?? ''};`;
      }
    }
    if (sig === this._artifactsArrayKey) {
      return this._artifactsArrayCache;
    }
    this._artifactsArrayKey = sig;

    const artifactMap = new Map<string, {
      artifactId: string;
      versionId: string;
      name: string;
      visibility: string;
      versions: Array<{versionId: string; versionNumber: number}>
    }>();

    // Group by artifactId, collecting all version details
    // Use effectiveArtifactsMap to respect showSystemArtifacts toggle
    for (const artifactList of effectiveMap.values()) {
      for (const info of artifactList) {
        const artifactId = info.artifactId;
        const versionId = info.artifactVersionId;
        const versionNumber = info.versionNumber || 1;
        const name = info.artifactName || 'Untitled';

        if (!artifactMap.has(artifactId)) {
          artifactMap.set(artifactId, {
            artifactId: artifactId,
            versionId: versionId, // Latest version ID
            name: name,
            visibility: info.visibility,
            versions: [{versionId: versionId, versionNumber: versionNumber}]
          });
        } else {
          // Add version if not already present
          const existing = artifactMap.get(artifactId)!;
          if (!existing.versions.some(v => v.versionId === versionId)) {
            existing.versions.push({versionId: versionId, versionNumber: versionNumber});
            // Update to latest version ID (assuming versions are added chronologically)
            existing.versionId = versionId;
          }
        }
      }
    }

    // Convert to array with version count, sorted by version number descending
    this._artifactsArrayCache = Array.from(artifactMap.values()).map(item => ({
      artifactId: item.artifactId,
      versionId: item.versionId,
      name: item.name,
      visibility: item.visibility,
      versionCount: item.versions.length,
      versions: item.versions.sort((a, b) => b.versionNumber - a.versionNumber)
    }));
    return this._artifactsArrayCache;
  }

  /** @deprecated Use {@link GetArtifactsArray}. */
  getArtifactsArray(): Array<{
    artifactId: string;
    versionId: string;
    name: string;
    versionCount: number;
    visibility: string;
    versions: Array<{versionId: string; versionNumber: number}>
  }> {
    return this.GetArtifactsArray();
  }

  ToggleArtifactExpansion(artifactId: string, event: Event): void {
    event.stopPropagation(); // Prevent opening artifact when clicking expand button
    this.ExpandedArtifactId = this.ExpandedArtifactId === artifactId ? null : artifactId;
  }

  /** @deprecated Use {@link ToggleArtifactExpansion}. */
  toggleArtifactExpansion(artifactId: string, event: Event): void {
    return this.ToggleArtifactExpansion(artifactId, event);
  }

  async OpenArtifactFromModal(artifactId: string, versionNumber?: number): Promise<void> {
    const conversationId = this.ConversationId;
    this.ShowArtifactsModal = false;
    if (!this.emitBeforeArtifactPanelOpen(artifactId, versionNumber)) {
      return;
    }
    this.artifactSelectionEpoch++;
    this.SelectedArtifactId = artifactId;
    this.SelectedVersionNumber = versionNumber;
    this.ShowArtifactPanel = true;
    this.AfterArtifactPanelOpen?.emit(
      new AfterArtifactPanelOpenEventArgs(artifactId, versionNumber)
    );

    // Load permissions for the selected artifact
    await this.loadArtifactPermissions(artifactId, conversationId, artifactId);
    if (!this.isActiveConversation(conversationId) || !UUIDsEqual(this.SelectedArtifactId, artifactId)) {
      return;
    }
    this.cdr.detectChanges();
  }

  /** @deprecated Use {@link OpenArtifactFromModal}. */
  async openArtifactFromModal(artifactId: string, versionNumber?: number): Promise<void> {
    return this.OpenArtifactFromModal(artifactId, versionNumber);
  }

  ExportConversation(): void {
    if (this.Conversation) {
      this.ShowExportModal = true;
    }
  }

  /** @deprecated Use {@link ExportConversation}. */
  exportConversation(): void {
    return this.ExportConversation();
  }

  OnExportModalCancelled(): void {
    this.ShowExportModal = false;
  }

  /** @deprecated Use {@link OnExportModalCancelled}. */
  onExportModalCancelled(): void {
    return this.OnExportModalCancelled();
  }

  OnExportModalComplete(): void {
    this.ShowExportModal = false;
  }

  /** @deprecated Use {@link OnExportModalComplete}. */
  onExportModalComplete(): void {
    return this.OnExportModalComplete();
  }

  async OnProjectSelected(project: any): Promise<void> {
    if (!this.Conversation) return;
    const projectId: string | null = project?.ID ?? null;
    // Only the owner moves a conversation (the server refuses anyone else), and a move of an inheriting
    // conversation into a Shared or Public folder shares it, so it asks first: the same rules as the list.
    if (!this.CurrentUser || !this.engine.CanMoveConversation(this.Conversation, this.CurrentUser.ID)) {
      await this.confirmDialog.alert('Cannot Move', "Only the conversation's owner can move it to another project.");
      return;
    }
    if (!(await ConfirmMoveIntoFolder(this.confirmDialog, this.engine, projectId, [this.Conversation]))) return;
    try {
      await this.engine.SaveConversation(this.Conversation.ID, { ProjectID: projectId }, this.CurrentUser);
      this.CloseProjectSelector();
    } catch (error) {
      console.error(projectId ? 'Failed to assign project:' : 'Failed to remove project:', error);
    }
  }

  /** @deprecated Use {@link OnProjectSelected}. */
  async onProjectSelected(project: any): Promise<void> {
    return this.OnProjectSelected(project);
  }

  ShareConversation(): void {
    if (!this.Conversation || !this.CanShareConversation) return;
    this.ShareContext = {
      ResourceID: this.Conversation.ID,
      ResourceName: this.Conversation.Name ?? 'Conversation',
      OwnerUserID: this.Conversation.UserID ?? null,
      OwnerDisplayName: this.Conversation.User ?? 'You',
      CurrentUserID: this.CurrentUser?.ID ?? null
    };
    this.ShowShareModal = true;
  }

  /** True when the open conversation is a child `ParentID` side thread. */
  public get IsSideThread(): boolean {
    return Boolean(this.Conversation?.ParentID);
  }

  /**
   * True when a `ParentID` side thread has been explicitly shared rather than remaining
   * private to the owner (side threads never inherit parent/folder access implicitly).
   */
  public get IsSideThreadExplicitlyShared(): boolean {
    if (!this.Conversation?.ParentID) {
      return false;
    }
    if (this.SharedByBadge !== null) {
      return true;
    }
    return this.engine?.IsConversationExplicitlyShared?.(this.Conversation.ID) ?? false;
  }

  /** @deprecated Use {@link ShareConversation}. */
  shareConversation(): void {
    return this.ShareConversation();
  }

  OnShareDialogResult(_result: { Action: 'save' | 'cancel' }): void {
    this.ShowShareModal = false;
  }

  /** @deprecated Use {@link OnShareDialogResult}. */
  onShareDialogResult(_result: { Action: 'save' | 'cancel' }): void {
    return this.OnShareDialogResult(_result);
  }

  /**
   * Display info for the header "Shared by {email}" badge. Returns `null`
   * when the current user owns the conversation or when the share has no
   * recorded grantor (legacy share pre-dating `SharedByUserID`).
   */
  public get SharedByBadge(): { display: string; fullTooltip: string } | null {
    if (!this.Conversation) return null;
    const info = this.engine.GetSharedByInfo(this.Conversation.ID);
    if (!info || !info.UserID) return null;
    const display = info.Email ?? info.Name ?? 'another user';
    const tooltip = info.Email && info.Name ? `${info.Name} <${info.Email}>` : display;
    return { display, fullTooltip: `Shared by ${tooltip}` };
  }

  /** @deprecated Use {@link SharedByBadge}. */
  public get sharedByBadge(): { display: string; fullTooltip: string } | null {
    return this.SharedByBadge;
  }

  /**
   * `true` when the current user only has `View` access to this conversation
   * (i.e., it was shared with them read-only). Gates the message input and
   * any other write-capable UI.
   */
  public get IsReadOnlyView(): boolean {
    if (!this.Conversation) return false;
    const info = this.engine.GetSharedByInfo(this.Conversation.ID);
    return info?.Level === 'View';
  }

  /** @deprecated Use {@link IsReadOnlyView}. */
  public get isReadOnlyView(): boolean {
    return this.IsReadOnlyView;
  }

  /** Read-only for any reason: the host said so, or the conversation is shared with View access. */
  public get EffectiveReadOnly(): boolean {
    return this.ReadOnly || this.IsReadOnlyView;
  }

  /**
   * True when this person may start forks in the open conversation: the host allows forking
   * ({@link AllowForking}), the person holds `Conversations: Fork`, has not switched forking off in My
   * Profile, and may write. When false, no fork action is offered and Edit and Regenerate change the
   * latest turn in place.
   */
  public get CanFork(): boolean {
    return this.AllowForking !== false && CanForkFrom({
      HoldsAuthorization: UserHoldsAuthorization(this.CurrentUser, CONVERSATIONS_FORK_AUTHORIZATION, this.ProviderToUse),
      SettingValue: this.forkingSettingValue(),
      MayWrite: !this.EffectiveReadOnly,
    });
  }

  /** The person's stored forking setting; undefined when there is none or the settings cannot be read. */
  private forkingSettingValue(): string | undefined {
    try {
      return UserInfoEngine.Instance.GetSetting(CONVERSATIONS_FORKING_SETTING_KEY);
    } catch {
      return undefined;
    }
  }

  /**
   * `true` when the current user is allowed to create new shares on this
   * conversation: the owner, or a user with an Owner-level grant. Uses the same
   * rule as the sidebar's Share action.
   */
  public get CanShareConversation(): boolean {
    if (!this.Conversation || !this.CurrentUser) return false;
    return this.engine.CanShareConversation(this.Conversation, this.CurrentUser.ID);
  }

  /** @deprecated Use {@link CanShareConversation}. */
  public get canShareConversation(): boolean {
    return this.CanShareConversation;
  }

  OnToggleAgentPanel(): void {
    this.ShowAgentPanel = !this.ShowAgentPanel;
    // The agent panel component handles its own visibility
    // This could be used to toggle a modal or different view
  }

  /** @deprecated Use {@link OnToggleAgentPanel}. */
  onToggleAgentPanel(): void {
    return this.OnToggleAgentPanel();
  }

  OnAgentSelected(agentRun: MJAIAgentRunEntity): void {
    // When an agent is clicked in the indicator, could show details
    LogStatusEx({message: 'Agent selected', verboseOnly: true, additionalArgs: [agentRun.ID]});
    // Could open a modal or navigate to agent details
  }

  /** @deprecated Use {@link OnAgentSelected}. */
  onAgentSelected(agentRun: MJAIAgentRunEntity): void {
    return this.OnAgentSelected(agentRun);
  }

  OnMessageEdited(message: MJConversationDetailEntity): void {
    // Message was edited and saved, trigger change detection
    LogStatusEx({message: 'Message edited', verboseOnly: true, additionalArgs: [message.ID]});
    // The entity was mutated in place, so the transcript already shows the new text. Replace
    // it in the window explicitly anyway: the store dedupes by ID on merge, and without this
    // a later RefreshLatest could fold a server copy over the edited one.
    this.windowStore.ApplyLocalDetail(message);
  }

  /** @deprecated Use {@link OnMessageEdited}. */
  onMessageEdited(message: MJConversationDetailEntity): void {
    return this.OnMessageEdited(message);
  }

  OnMessagePinToggled(message: MJConversationDetailEntity): void {
    // The entity object is already mutated by .Save(), and the window holds that same object
    // reference, so the transcript reflects the change with no cache write.
    //
    // The engine's RawData row-sync that used to live here is gone: the windowed path never
    // populates `_detailCache`, and a window carries no RawData (those JSON columns only
    // exist on the GetConversationComplete stored query).
    this.windowStore.ApplyLocalDetail(message);
    // The pins panel reads a separate set (it must show pins older than the window), so it
    // needs the toggle applied explicitly — but only once that set is REAL. Applying a pin
    // to a not-yet-hydrated (empty) set would leave one entry that looks like the whole set,
    // and opening the panel would show a single pin on a conversation with many.
    if (this.pinsHydrated) {
      this.windowStore.ApplyLocalPin(message);
    } else {
      this.windowStore.SetPinnedCount(this.PinnedMessageCount + (message.IsPinned ? 1 : -1));
    }

    // Auto-close the panel when the last pin is removed
    if (this.ShowPinsPanel && this.PinnedMessageCount === 0) {
      setTimeout(() => { this.ShowPinsPanel = false; this.cdr.detectChanges(); }, 600);
    }
    this.cdr.detectChanges();
  }

  /** @deprecated Use {@link OnMessagePinToggled}. */
  onMessagePinToggled(message: MJConversationDetailEntity): void {
    return this.OnMessagePinToggled(message);
  }

  /**
   * Scrolls the message list to the target message and plays the beacon animation.
   * Called when the user clicks "Jump to message" in the pins panel.
   */
  async OnJumpToMessage(messageId: string): Promise<void> {
    this.scrollToBottom = false;
    this.readerAtBottom = false;
    this.bottomFollowSuppressedUntil = Date.now() + 1500;
    this.cancelScheduledScrollToBottom();

    // Delegated to the list rather than queried here. A `[data-message-id]` lookup only finds
    // MOUNTED messages, and a pin is by definition often far above the viewport — exactly the
    // region the list unmounts into spacers — so this button silently did nothing for any pin
    // that wasn't already on screen. The list resolves through the timeline key, which a
    // spacer shares with the item it stands in for.
    if (this.scrollToMessageOrThreadRoot(messageId)) {
      return;
    }

    // Not in the loaded window. Pins are fetched by their own query precisely so the panel can
    // list pins older than the transcript, so this is the EXPECTED case for an old pin, not an
    // error — page back until it is loaded, the same way a date jump does.
    const conversationId = this.ConversationId;
    const loadToken = this.conversationLoadToken;
    const viewToken = this.viewReloadToken;
    const reached = (await this.loadUntilMessageIsWindowed(messageId)) && (await this.loadUntilThreadRootIsWindowed(messageId));
    if (!this.isCurrentViewContext(conversationId, viewToken, loadToken)) {
      return;
    }
    if (!reached) {
      MJNotificationService.Instance.CreateSimpleNotification(
        'Could not reach that message — it is further back than this jump loads.', 'info', 3000
      );
      return;
    }

    // The paging loop deliberately skipped the per-page peripheral rebuild — pay it once,
    // here, before asking the list for element positions.
    await this.refreshAfterPaging(conversationId!, loadToken, viewToken);
    if (!this.isCurrentViewContext(conversationId, viewToken, loadToken)) {
      return;
    }
    this.scrollToBottom = false;
    this.readerAtBottom = false;
    this.bottomFollowSuppressedUntil = Date.now() + 1500;
    this.cancelScheduledScrollToBottom();
    if (!this.scrollToMessageOrThreadRoot(messageId)) {
      MJNotificationService.Instance.CreateSimpleNotification('Could not find that message in this conversation', 'info', 3000);
    }
  }

  /** @deprecated Use {@link OnJumpToMessage}. */
  async onJumpToMessage(messageId: string): Promise<void> {
    return this.OnJumpToMessage(messageId);
  }

  /**
   * Opens a message, such as a search hit, in the active conversation: waits for the
   * conversation's load to end, opens the hit's fork (a Main hit opens Main) when it is not the
   * open view, pages older history until the window holds `sequence`, then scrolls to the row and
   * highlights it for 2 s.
   *
   * @param conversationId The conversation of the message. The caller activates it first.
   * @param branchId The message's fork; null is Main. Compared without case.
   * @param sequence The message's sequence in its conversation.
   * @returns true when the row was found and scrolled to; false when the conversation is not the
   *   active one, the view change was ignored or failed, or the row is not on the view's path.
   */
  public async OpenMessage(conversationId: string, branchId: string | null, sequence: number): Promise<boolean> {
    if (!this.isActiveConversation(conversationId) || !(await this.waitForConversationLoad(conversationId))) {
      return false;
    }
    const target: ConversationOpenView = branchId == null ? MAIN_OPEN_VIEW : { Kind: 'Fork', BranchID: branchId };
    if (!SameOpenView(this.OpenView, target) && !(await this.changeOpenView(target))) {
      return false;
    }
    if (!this.isActiveConversation(conversationId)) {
      return false;
    }
    const loadToken = this.conversationLoadToken;
    const viewToken = this.viewReloadToken;
    await this.loadUntilSequenceIsWindowed(sequence);
    if (!this.isCurrentViewContext(conversationId, viewToken, loadToken)) {
      return false;
    }
    const hit = this.windowStore.GetSnapshot().Details.find(m => m.Sequence === sequence && UUIDsEqual(m.BranchID ?? null, branchId));
    if (hit) {
      await this.loadUntilThreadRootIsWindowed(hit.ID);
    }
    if (!this.isCurrentViewContext(conversationId, viewToken, loadToken)) {
      return false;
    }
    await this.refreshAfterPaging(conversationId, loadToken, viewToken);
    if (!this.isCurrentViewContext(conversationId, viewToken, loadToken)) {
      return false;
    }
    const row = this.messages.find(m => m.Sequence === sequence && UUIDsEqual(m.BranchID ?? null, branchId));
    if (row) {
      // The bottom-follow of the load that just ended must not scroll away from the row.
      this.scrollToBottom = false;
      this.readerAtBottom = false;
      this.bottomFollowSuppressedUntil = Date.now() + 1500;
      this.cancelScheduledScrollToBottom();
    }
    if (!row || !this.scrollToMessageOrThreadRoot(row.ID, 'search-hit-highlight', 2000)) {
      MJNotificationService.Instance.CreateSimpleNotification('Could not find that message in this conversation', 'info', 3000);
      return false;
    }
    return true;
  }

  /**
   * Scrolls to `messageId`, or when {@link CollapseThreadReplies} hides `messageId` under a thread
   * root, scrolls to that root and emits {@link ThreadReplyRevealRequested} so the host can open
   * the thread. False when the row (or its root) is not loaded, so the caller can page back for it.
   */
  private scrollToMessageOrThreadRoot(
    messageId: string,
    cssClass: string = 'pin-beacon',
    durationMs: number = 1500,
  ): boolean {
    const rootId = this.CollapseThreadReplies
      ? this.displayState().ThreadReplyRoots.Get(messageId)
      : undefined;
    if (rootId) {
      if (!this.messageListComponent?.ScrollToMessage(rootId)) {
        return false;
      }
      this.beaconMessage(rootId, cssClass, durationMs);
      this.emitThreadReplyReveal(messageId, rootId);
      return true;
    }
    if (this.messageListComponent?.ScrollToMessage(messageId)) {
      this.beaconMessage(messageId, cssClass, durationMs);
      return true;
    }
    return false;
  }

  private emitThreadReplyReveal(replyId: string, rootId: string): void {
    const loadedReply = (this.messages ?? []).find(m => UUIDsEqual(m.ID, replyId));
    const loadedRoot = (this.messages ?? []).find(m => UUIDsEqual(m.ID, rootId));
    this.ThreadReplyRevealRequested.emit({
      ReplyID: loadedReply?.ID ?? replyId,
      RootID: loadedRoot?.ID ?? rootId,
    });
  }

  /**
   * Waits until the load of `conversationId` has ended. False when another conversation
   * becomes active first or the component is destroyed.
   */
  private async waitForConversationLoad(conversationId: string): Promise<boolean> {
    while (this.isActiveConversation(conversationId) && !UUIDsEqual(this.readyConversationId, conversationId)) {
      const ended = await firstValueFrom(
        this.conversationLoadEnded$.pipe(map(() => true), takeUntil(this.destroy$)),
        { defaultValue: false }
      );
      if (!ended) {
        return false;
      }
    }
    return this.isActiveConversation(conversationId);
  }

  /** Pages older history until the pinned message `messageId` falls inside the loaded window. */
  private async loadUntilMessageIsWindowed(messageId: string): Promise<boolean> {
    const target = this.PinnedMessages?.find(p => UUIDsEqual(p.ID, messageId));
    if (!target) {
      return false;   // not a loaded pin — nothing tells us how far back to page
    }
    return this.loadUntilSequenceIsWindowed(target.Sequence);
  }

  /**
   * With {@link CollapseThreadReplies} on, pages older history until the top-level root of the loaded
   * thread reply `messageId` is loaded too, since the jump lands on the root. True when nothing more is
   * needed (collapsing off, `messageId` not a loaded thread reply, or its root loaded).
   */
  private async loadUntilThreadRootIsWindowed(messageId: string): Promise<boolean> {
    if (!this.CollapseThreadReplies) {
      return true;
    }
    const conversationId = this.ConversationId;
    for (let page = 0; page < DATE_JUMP_MAX_PAGES; page++) {
      const snapshot = this.windowStore.GetSnapshot();
      // Recomputed per page: a loaded parent that is itself a reply moves the root further up.
      const rootId = GetThreadReplyRoots(snapshot.Details).Get(messageId);
      if (!rootId || new UUIDSet(snapshot.Details.map(m => m.ID)).Has(rootId)) {
        return true;
      }
      if (!snapshot.Cursor.HasMoreAbove) {
        return false;
      }
      await this.windowStore.LoadOlder(this.CurrentUser);
      if (!this.isActiveConversation(conversationId)) {
        return false;
      }
    }
    return false;
  }

  /**
   * Pages older history until the loaded window reaches back to `sequence`.
   *
   * Deterministic rather than heuristic: the target's `Sequence` is known, so the stop
   * condition is simply "the window now reaches at least that far back" — no equivalent of
   * the date jump's `NeedsOlder` probing is needed. Bounded by the same page cap, for the same
   * reason: an unbounded walk back is the thing windowing exists to avoid.
   */
  private async loadUntilSequenceIsWindowed(sequence: number): Promise<boolean> {
    const conversationId = this.ConversationId;
    for (let page = 0; page < DATE_JUMP_MAX_PAGES; page++) {
      const snapshot = this.windowStore.GetSnapshot();
      const oldest = snapshot.Cursor.OldestSequence;
      if (oldest !== null && oldest <= sequence) {
        return true;                        // the window now covers it
      }
      if (!snapshot.Cursor.HasMoreAbove) {
        return false;                       // ran out of conversation
      }

      // Store-level paging for the same reason as the date jump — the caller refreshes once.
      await this.windowStore.LoadOlder(this.CurrentUser);
      if (!this.isActiveConversation(conversationId)) {
        return false;                       // user switched away mid-jump
      }
    }
    return false;                           // hit the page cap
  }

  /**
   * Adds `cssClass` to a message for `durationMs` once its scroll has settled. Defaults to the
   * pin beacon.
   */
  private beaconMessage(messageId: string, cssClass: string = 'pin-beacon', durationMs: number = 1500): void {
    // Re-queried rather than captured: the target may have been a spacer when the scroll
    // started and been remounted as a real bubble by the time it lands.
    setTimeout(() => {
      const el = this.scrollContainer?.nativeElement?.querySelector(`[data-message-id="${messageId}"]`);
      if (!el) {
        return;
      }
      el.classList.add(cssClass);
      setTimeout(() => el.classList.remove(cssClass), durationMs);
    }, 350);
  }


  /**
   * Unpins a message from the pins panel — saves to DB and patches the cache.
   */
  async OnUnpinFromPanel(message: MJConversationDetailEntity): Promise<void> {
    if (this.EffectiveReadOnly) {
      return;
    }
    const previous = message.IsPinned;
    message.IsPinned = false;
    this.cdr.detectChanges();
    try {
      if (!(await SavePinState(this.ProviderToUse, message.ID, false))) {
        throw new Error(`the pin on message ${message.ID} could not be saved`);
      }
      this.OnMessagePinToggled(message);
    } catch (err) {
      console.error('Failed to unpin message from panel:', err);
      message.IsPinned = previous;
      this.cdr.detectChanges();
    }
  }

  /** @deprecated Use {@link OnUnpinFromPanel}. */
  async onUnpinFromPanel(message: MJConversationDetailEntity): Promise<void> {
    return this.OnUnpinFromPanel(message);
  }

  /**
   * Handle suggested response selection from user
   * Sends the selected response as a new user message WITHOUT modifying the visible input
   */
  async OnSuggestedResponseSelected(event: {text: string; customInput?: string}): Promise<void> {
    if (this.EffectiveReadOnly) {
      return;
    }
    const messageText = event.customInput || event.text;

    // Get the active message input for the current conversation
    // (we cache multiple instances, one per visited conversation)
    const activeInput = this.getActiveMessageInputComponent();

    // If we have an active conversation with message input available, use it
    if (activeInput && !this.IsNewConversation) {
      await activeInput.sendMessageWithText(messageText);
    } else if (!this.Conversation || this.IsNewConversation) {
      // If no conversation or in new unsaved state, route through empty state handler
      // This will create the conversation and send the message
      await this.OnEmptyStateMessageSent({ text: messageText, attachments: [] });
    } else {
      console.error('MessageInputComponent not available and not in a valid state to create conversation');
    }
  }

  /** @deprecated Use {@link OnSuggestedResponseSelected}. */
  async onSuggestedResponseSelected(event: {text: string; customInput?: string}): Promise<void> {
    return this.OnSuggestedResponseSelected(event);
  }

  async OnDeleteMessage(message: MJConversationDetailEntity): Promise<void> {
    if (!UUIDsEqual(this.Conversation?.UserID, this.CurrentUser?.ID)) return;
    const conversationId = this.ConversationId;
    if (!conversationId) return;

    // The delete cannot be undone, so the branch rows are read fresh: the list held since the
    // transcript loaded is empty when that read failed and misses forks made in another session.
    // When the rows cannot be read, nothing is deleted.
    let branches: ConversationBranchRow[];
    try {
      branches = await ConversationEngine.LoadBranchesFresh(conversationId, this.CurrentUser, this.ProviderToUse);
    } catch (error) {
      console.error(`Failed to load branches for conversation ${conversationId} before a delete:`, error);
      MJNotificationService.Instance.CreateSimpleNotification('Could not verify branches; the message was not deleted', 'error', 3000);
      return;
    }
    if (!this.isActiveConversation(conversationId)) return;
    this.setBranchRows(conversationId, branches);
    if (IsForkPointOrEarlier(message.Sequence, branches)) {
      MJNotificationService.Instance.CreateSimpleNotification('A fork depends on this message, so it cannot be deleted', 'error', 3000);
      return;
    }

    // Find this message and all messages after it sorted by Sequence
    const sortedMessages = [...this.messages].sort((a, b) => a.Sequence - b.Sequence);
    const toHide = this.rowsToDeleteFrom(sortedMessages, message.ID);
    if (toHide.length === 0) return;
    const count = toHide.length;

    const confirmed = await this.confirmDialog.confirm({
      title: 'Delete Messages',
      message: count === 1
        ? 'Delete this message? This cannot be undone.'
        : `Delete this message and the ${count - 1} message${count - 1 === 1 ? '' : 's'} after it? This cannot be undone.`,
      okText: 'Delete',
      cancelText: 'Cancel'
    });
    if (!confirmed) return;

    // Load all entities in parallel, then delete in parallel.
    // entity.Delete() calls spDeleteConversationDetail which handles all FK children:
    // hard-deletes junction tables (Artifact/Attachment/Rating), nullifies FKs on AI* records.
    const md = this.ProviderToUse;
    const loadResults = await Promise.all(
      toHide.map(async msg => {
        const entity = await md.GetEntityObject<MJConversationDetailEntity>('MJ: Conversation Details', this.CurrentUser);
        const loaded = await entity.Load(msg.ID);
        return loaded ? entity : null;
      })
    );
    const entities = loadResults.filter((e): e is MJConversationDetailEntity => e !== null);
    if (entities.length === 0) return;

    // Sequential deletes — parallel fires concurrent server-side transactions which race on
    // SQLServerDataProvider's singleton _transactionDepth counter and fail with SAVE TRANSACTION errors.
    for (const e of entities) {
      const ok = await e.Delete();
      if (!ok) {
        const last = e.ResultHistory[e.ResultHistory.length - 1];
        console.error(`Failed to delete ConversationDetail ${e.ID}: ${last?.Message ?? 'unknown error'}`, last?.Error ?? '');
      }
    }

    const hideIds = new UUIDSet(toHide.map(m => m.ID));
    // Drop them from the window too, or the next RefreshLatest merge reinstates them.
    for (const m of toHide) {
      this.windowStore.RemoveDetail(m.ID);
    }
    this.messages = this.messages.filter(m => !hideIds.Has(m.ID));
    this.resetComponentState(this.ConversationId!);
    this.cdr.detectChanges();
  }

  /**
   * The rows removed by "delete this and everything after": when thread replies are collapsed,
   * the target, every main-flow row after it, and any thread replies whose root is among those rows.
   * When the target is itself a thread reply, only the target and the replies under it.
   */
  private rowsToDeleteFrom(
    sortedMessages: MJConversationDetailEntity[],
    targetId: string,
  ): MJConversationDetailEntity[] {
    const targetIndex = sortedMessages.findIndex(m => UUIDsEqual(m.ID, targetId));
    if (targetIndex === -1) {
      return [];
    }
    if (!this.CollapseThreadReplies) {
      return sortedMessages.slice(targetIndex);
    }
    const roots = GetThreadReplyRoots(sortedMessages);
    if (roots.Has(targetId)) {
      // Sorted by Sequence, so a reply always follows its parent: one pass collects the subtree.
      const subtree = new UUIDSet([sortedMessages[targetIndex].ID]);
      for (let i = targetIndex + 1; i < sortedMessages.length; i++) {
        const parentId = sortedMessages[i].ParentID;
        if (parentId && subtree.Has(parentId)) {
          subtree.Add(sortedMessages[i].ID);
        }
      }
      return sortedMessages.filter(m => subtree.Has(m.ID));
    }
    const removedRoots = new UUIDSet();
    for (let i = targetIndex; i < sortedMessages.length; i++) {
      const id = sortedMessages[i].ID;
      if (!roots.Has(id) || i === targetIndex) {
        removedRoots.Add(id);
      }
    }
    return sortedMessages.filter(m => {
      const rootId = roots.Get(m.ID);
      return removedRoots.Has(m.ID) || (rootId !== undefined && removedRoots.Has(rootId));
    });
  }

  /** @deprecated Use {@link OnDeleteMessage}. */
  async onDeleteMessage(message: MJConversationDetailEntity): Promise<void> {
    return this.OnDeleteMessage(message);
  }

  /** @deprecated Use {@link OnRegenerateRequested}. */
  OnRetryMessage(message: MJConversationDetailEntity): void {
    void this.OnRegenerateRequested(message);
  }

  /** @deprecated Use {@link OnRegenerateRequested}. */
  onRetryMessage(message: MJConversationDetailEntity): void {
    return this.OnRetryMessage(message);
  }

  /**
   * Stop the agent run behind an in-progress AI reply. Uses the run already mapped to the
   * reply when there is one; otherwise looks it up by the reply's detail id, since the run row
   * appears a moment after the placeholder. The run's own completion event then flows through
   * the normal path and the message leaves In-Progress on its own.
   */
  async OnStopMessage(message: MJConversationDetailEntity): Promise<void> {
    const mappedRun = this.AgentRunsByDetailId.get(message.ID);
    const stopped = mappedRun
      ? await this.agentStateService.CancelAgent(mappedRun.ID)
      : await this.agentStateService.CancelAgentForDetail(message.ID);
    if (!stopped) {
      MJNotificationService.Instance.CreateSimpleNotification(
        'Could not stop the run. It may have already finished.',
        'warning',
        3000
      );
    }
    this.AfterStopClicked.emit(new AfterStopClickedEventArgs(message.ID, mappedRun?.ID ?? null, stopped));
  }

  /**
   * Handle attachment click - opens the image viewer for images
   */
  OnAttachmentClicked(attachment: MessageAttachment): void {
    if (attachment.type === 'Image' && attachment.contentUrl) {
      this.SelectedImageUrl = attachment.contentUrl;
      this.SelectedImageAlt = attachment.fileName || 'Image attachment';
      this.SelectedImageFileName = attachment.fileName || 'image';
      this.ShowImageViewer = true;
      return;
    }

    // Artifact-backed attachments open in the artifact viewer panel.
    if (attachment.source === 'artifact' && attachment.artifactId) {
      this.OnArtifactClicked({
        artifactId: attachment.artifactId,
        versionId: attachment.artifactVersionId
      });
      return;
    }

    // Plain uploads: trigger a browser download if we have a usable content URL.
    if (attachment.contentUrl) {
      const a = document.createElement('a');
      a.href = attachment.contentUrl;
      a.download = attachment.fileName || 'download';
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
    }
  }

  /** @deprecated Use {@link OnAttachmentClicked}. */
  onAttachmentClicked(attachment: MessageAttachment): void {
    return this.OnAttachmentClicked(attachment);
  }

  /**
   * Handle image viewer close
   */
  OnImageViewerClosed(): void {
    this.ShowImageViewer = false;
    this.SelectedImageUrl = '';
    this.SelectedImageAlt = '';
    this.SelectedImageFileName = '';
  }

  /** @deprecated Use {@link OnImageViewerClosed}. */
  onImageViewerClosed(): void {
    return this.OnImageViewerClosed();
  }

  /**
   * Handle upload state changes from message input component
   */
  OnUploadStateChanged(event: {isUploading: boolean; message: string}): void {
    this.IsUploadingAttachments = event.isUploading;
    this.UploadingMessage = event.message;
  }

  /** @deprecated Use {@link OnUploadStateChanged}. */
  onUploadStateChanged(event: {isUploading: boolean; message: string}): void {
    return this.OnUploadStateChanged(event);
  }

  async OnArtifactClicked(data: {artifactId: string; versionId?: string}): Promise<void> {
    const conversationId = this.ConversationId;

    // If versionId is provided, find the version number from display data (no lazy load needed)
    let resolvedVersionNumber: number | undefined;
    if (data.versionId) {
      for (const map of [this.ArtifactsByDetailId, this.SystemArtifactsByDetailId]) {
        if (!map) {
          continue;
        }
        for (const artifactList of map.values()) {
          for (const artifactInfo of artifactList) {
            if (UUIDsEqual(artifactInfo.artifactVersionId, data.versionId)) {
              resolvedVersionNumber = artifactInfo.versionNumber;
              break;
            }
          }
          if (resolvedVersionNumber !== undefined) {
            break;
          }
        }
        if (resolvedVersionNumber !== undefined) {
          break;
        }
      }
    }

    if (!this.emitBeforeArtifactPanelOpen(data.artifactId, resolvedVersionNumber, data.versionId)) {
      return;
    }
    if (resolvedVersionNumber !== undefined) {
      LogStatusEx({message: `📦 Opening artifact viewer for v${resolvedVersionNumber}`, verboseOnly: true});
    }

    this.artifactSelectionEpoch++;
    this.SelectedArtifactId = data.artifactId;
    this.SelectedVersionNumber = resolvedVersionNumber;

    this.SelectedTaskGraphPanel = null;
    this.ShowRemoteBrowserPanel = false;
    this.ShowArtifactPanel = true;
    this.AfterArtifactPanelOpen?.emit(
      new AfterArtifactPanelOpenEventArgs(data.artifactId, resolvedVersionNumber, data.versionId)
    );

    // Load permissions for the selected artifact
    await this.loadArtifactPermissions(data.artifactId, conversationId, data.artifactId);
    if (!this.isActiveConversation(conversationId) || !UUIDsEqual(this.SelectedArtifactId, data.artifactId)) {
      return;
    }

    // Trigger detectChanges after all state is settled (showArtifactPanel, permissions)
    // to prevent ExpressionChangedAfterItHasBeenCheckedError from zone-triggered CD
    // seeing partial state between the await boundaries
    this.cdr.detectChanges();
  }

  /** @deprecated Use {@link OnArtifactClicked}. */
  async onArtifactClicked(data: {artifactId: string; versionId?: string}): Promise<void> {
    return this.OnArtifactClicked(data);
  }

  public OnTaskGraphPanelRequested(data: { parentTaskId: string; workflowTitle?: string; workflowName?: string; isRunning?: boolean }): void {
    if (!data?.parentTaskId) {
      return;
    }
    if (this.SelectedTaskGraphPanel && UUIDsEqual(this.SelectedTaskGraphPanel.parentTaskId, data.parentTaskId)) {
      this.OnCloseTaskGraphPanel();
      return;
    }
    this.ShowArtifactPanel = false;
    this.ShowRemoteBrowserPanel = false;
    this.SelectedArtifactId = null;
    this.SelectedTaskGraphPanel = {
      parentTaskId: data.parentTaskId,
      workflowTitle: data.workflowTitle || data.workflowName || 'Task Graph',
    };
    this.cdr.detectChanges();
  }

  public IsSavingTaskGraphWorkflow: boolean = false;

  public OnCloseTaskGraphPanel(): void {
    this.SelectedTaskGraphPanel = null;
    this.resetArtifactPaneSizing();
    this.cdr.detectChanges();
  }

  public ToggleRemoteBrowserPanel(): void {
    if (this.ShowRemoteBrowserPanel) {
      this.HideRemoteBrowserPanel();
    } else {
      this.OpenRemoteBrowserPanel();
    }
  }

  public OpenRemoteBrowserPanel(): void {
    if (this.ShowRemoteBrowserPanel || !this.AllowRemoteBrowser || !this.ConversationId) {
      return;
    }
    // Open before the drawer renders: binding its surface starts the screencast for this conversation.
    this.ensureRemoteBrowser().Open(this.ConversationId);
    this.ShowArtifactPanel = false;
    this.SelectedTaskGraphPanel = null;
    this.SelectedArtifactId = null;
    this.ShowRemoteBrowserPanel = true;
    this.cdr.detectChanges();
  }

  /** Hides the browser drawer while keeping the current browser session and page alive. */
  public HideRemoteBrowserPanel(): void {
    if (!this.ShowRemoteBrowserPanel) {
      return;
    }
    this.ShowRemoteBrowserPanel = false;
    this.resetArtifactPaneSizing();
    this.cdr.detectChanges();
  }

  /** Closing the drawer ends the browser and returns the conversation to standby (hiding it does not). */
  public CloseRemoteBrowserPanel(): void {
    if (!this.ShowRemoteBrowserPanel) {
      return;
    }
    this.ShowRemoteBrowserPanel = false;
    this.resetArtifactPaneSizing();
    void this.remoteBrowser?.Close();
    this.standbyPreparedConversationId = null;
    this.prepareStandbyRemoteBrowser(this.ConversationId);
    this.cdr.detectChanges();
  }

  public async NavigateRemoteBrowserFromInput(): Promise<void> {
    const rawUrl = this.RemoteBrowserUrlInput?.trim();
    if (!rawUrl || this.IsRemoteBrowserNavigating) {
      return;
    }
    this.IsRemoteBrowserNavigating = true;
    this.cdr.detectChanges();
    try {
      const result = await this.remoteBrowser?.Navigate(rawUrl);
      // A refused session already said why (OnSessionRefused) and closed the browser.
      if (result && !result.Success && this.IsRemoteBrowserLive) {
        MJNotificationService.Instance.CreateSimpleNotification(result.ErrorMessage ?? 'The page could not be opened.', 'error', 5000);
      }
    } finally {
      this.IsRemoteBrowserNavigating = false;
      this.cdr.detectChanges();
    }
  }

  /**
   * Prepares the standby remote browser controller for a conversation outside of template checking
   * so `OnStateChange` (`cdr.detectChanges()`) never fires during change detection.
   */
  private prepareStandbyRemoteBrowser(conversationId: string | null): void {
    if (
      !this.AllowRemoteBrowser ||
      !conversationId ||
      !this.agentClientService ||
      UUIDsEqual(this.standbyPreparedConversationId, conversationId)
    ) {
      return;
    }
    this.standbyPreparedConversationId = conversationId;
    this.ensureRemoteBrowser().SetConversation(conversationId);
  }

  /**
   * `AppContext` plus the conversation's open browser (its URL, and the `browser_*` tools while this
   * chat area owns them). Pure & cached: it is bound to an input, so it never mutates state or fires CD.
   */
  public get EffectiveAppContext(): ConversationChatAreaComponent['AppContext'] {
    const controller = this.remoteBrowser;
    if (!controller) {
      return this.AppContext;
    }
    const owns = controller.OwnsTools;
    let memo = this.effectiveAppContextMemo;
    if (!memo || memo.Base !== this.AppContext || memo.Version !== controller.StateVersion || memo.Owns !== owns) {
      memo = { Base: this.AppContext, Version: controller.StateVersion, Owns: owns, Value: controller.WithBrowserContext(this.AppContext) };
      this.effectiveAppContextMemo = memo;
    }
    return memo.Value;
  }
  private standbyPreparedConversationId: string | null = null;
  private effectiveAppContextMemo: { Base: ConversationChatAreaComponent['AppContext']; Version: number; Owns: boolean; Value: ConversationChatAreaComponent['AppContext'] } | null = null;

  /**
   * Persists the currently displayed Task Graph in the chat side-panel as a reusable
   * Draft Flow Agent workflow via {@link WorkflowSaveOperation} and opens the new
   * `MJ: AI Agents` record.
   */
  public async OnSaveTaskGraphAsWorkflow(spec: TaskGraphSpec | null): Promise<void> {
    if (!spec?.tasks?.length || this.IsSavingTaskGraphWorkflow) {
      return;
    }
    this.IsSavingTaskGraphWorkflow = true;
    this.cdr.detectChanges();
    try {
      const name =
        spec.workflowName?.trim() ||
        this.SelectedTaskGraphPanel?.workflowTitle?.trim() ||
        'Saved Workflow';
      type SaveableTask = WorkflowSaveInput['spec']['graph']['tasks'][number];
      const saveableTasks: SaveableTask[] = [];
      for (const task of spec.tasks) {
        if (task.kind === 'Enqueue') {
          MJNotificationService.Instance.CreateSimpleNotification(
            'Workflows containing Enqueue steps cannot yet be saved from this panel.',
            'warning',
            5000,
          );
          return;
        }
        const kind: SaveableTask['kind'] = task.kind;
        saveableTasks.push({
          tempId: task.tempId,
          name: task.name,
          description: task.description,
          kind,
          configuration: task.configuration as SaveableTask['configuration'],
          dependsOn: task.dependsOn,
          policy: task.policy,
          layout: task.layout,
          inputPayload: task.inputPayload,
        });
      }
      const workflowSpec: WorkflowSaveInput['spec'] = {
        name,
        description: `Saved from Conversation ${this.Conversation?.Name || this.ConversationId || ''}`.trim(),
        status: 'Draft',
        graph: { ...spec, workflowName: name, tasks: saveableTasks },
        triggers: [],
      };
      const op = new WorkflowSaveOperation();
      const result = await op.Execute(
        { spec: workflowSpec },
        { provider: this.ProviderToUse, user: this.CurrentUser },
      );
      const output = result.Output;
      if (!result.Success || !output?.success || !output.agentID) {
        MJNotificationService.Instance.CreateSimpleNotification(
          output?.errorMessage ?? result.ErrorMessage ?? 'Could not save workflow.',
          'error',
          5000,
        );
        return;
      }
      MJNotificationService.Instance.CreateSimpleNotification(
        `Saved workflow "${name}". Opening Flow Agent record…`,
        'success',
        3500,
      );
      this.OpenEntityRecord.emit({
        entityName: 'MJ: AI Agents',
        compositeKey: CompositeKey.FromID(output.agentID),
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      MJNotificationService.Instance.CreateSimpleNotification(`Failed to save workflow: ${msg}`, 'error', 5000);
    } finally {
      this.IsSavingTaskGraphWorkflow = false;
      this.cdr.detectChanges();
    }
  }

  async OnArtifactCreated(data: {conversationId: string, conversationDetailId: string, artifactId: string; versionId: string; versionNumber: number; name: string}): Promise<void> {
    // Guard: ignore artifacts created by a background conversation's agent after a swap.
    // Without this, reloadArtifactsForMessage -> loadPeripheralData would CLEAR the active
    // conversation's artifact/agent-run/rating/attachment maps and rebuild them from the
    // background conversation's cache — wiping the displayed conversation's artifacts.
    // The background conversation's artifacts persist server-side and reload when the user
    // navigates back to it. See onMessageSent() for the broader pattern.
    if (!this.isActiveConversation(data.conversationId)) {
      return;
    }

    // Snapshot the artifact population across the conversation before reload so we can tell a NEW
    // artifact from a new VERSION of an existing one (the event itself carries placeholder ids).
    const artifactBaseline = this.snapshotArtifactPanelBaseline();

    // Reload artifacts to get full entities (processes ALL messages in the conversation)
    await this.reloadArtifactsForMessage(data.conversationDetailId, data.conversationId);
    if (!this.isActiveConversation(data.conversationId)) {
      return;
    }

    // #529: a new artifact opens even over an open panel (build); a bumped version of the shown
    // artifact refreshes; a bumped version of another artifact switches to it (retargeting).
    await this.decideAndApplyArtifactPanel(artifactBaseline, data.conversationId);

    // Force change detection to update the UI immediately
    this.cdr.detectChanges();
  }

  /** @deprecated Use {@link OnArtifactCreated}. */
  async onArtifactCreated(data: {conversationId: string, conversationDetailId: string, artifactId: string; versionId: string; versionNumber: number; name: string}): Promise<void> {
    return this.OnArtifactCreated(data);
  }

  OnCloseArtifactPanel(): void {
    this.artifactSelectionEpoch++;
    this.ShowArtifactPanel = false;
    this.SelectedArtifactId = null;
    // Clear permissions
    this.CanShareSelectedArtifact = false;
    this.CanEditSelectedArtifact = false;
    // Reset maximize state and width when closing so the next artifact opens at default size
    this.resetArtifactPaneSizing();
    this.cdr.detectChanges();
  }

  /** @deprecated Use {@link OnCloseArtifactPanel}. */
  onCloseArtifactPanel(): void {
    return this.OnCloseArtifactPanel();
  }

  ToggleMaximizeArtifactPane(): void {
    if (this.IsArtifactPaneMaximized) {
      // Restore to previous width
      this.ArtifactPaneWidth = this.artifactPaneWidthBeforeMaximize;
      this.IsArtifactPaneMaximized = false;
    } else {
      // Maximize - store current width and set to 100%
      this.artifactPaneWidthBeforeMaximize = this.ArtifactPaneWidth;
      this.ArtifactPaneWidth = 100;
      this.IsArtifactPaneMaximized = true;
    }
  }

  /** @deprecated Use {@link ToggleMaximizeArtifactPane}. */
  toggleMaximizeArtifactPane(): void {
    return this.ToggleMaximizeArtifactPane();
  }

  OnSaveToCollectionRequested(event: {artifactId: string; excludedCollectionIds: string[]}): void {
    this.CollectionPickerArtifactId = event.artifactId;
    this.CollectionPickerExcludedIds = event.excludedCollectionIds;
    // Snapshot version + name from the viewer so the picker's preview pane has real context
    const viewer = this.artifactViewerComponent;
    this.CollectionPickerVersionId = viewer?.artifactVersion?.ID ?? null;
    this.CollectionPickerArtifactName = viewer?.displayName ?? '';
    this.CollectionPickerVersionNumber = viewer?.selectedVersionNumber ?? null;
    this.ShowCollectionPicker = true;
  }

  /** @deprecated Use {@link OnSaveToCollectionRequested}. */
  onSaveToCollectionRequested(event: {artifactId: string; excludedCollectionIds: string[]}): void {
    return this.OnSaveToCollectionRequested(event);
  }

  async OnCollectionPickerCompleted(event: { successIds: string[]; failedIds: string[] }): Promise<void> {
    // Refresh the viewer's bookmark / "already saved" state if anything actually wrote
    if (event.successIds.length > 0 && this.artifactViewerComponent) {
      await this.artifactViewerComponent.ReloadCollectionAssociations();
    }
    this.closeCollectionPicker();

    if (event.failedIds.length === 0 && event.successIds.length > 0) {
      const n = event.successIds.length;
      MJNotificationService.Instance.CreateSimpleNotification(
        `Saved to ${n} ${n === 1 ? 'collection' : 'collections'}`,
        'success',
        2500
      );
    }
  }

  /** @deprecated Use {@link OnCollectionPickerCompleted}. */
  async onCollectionPickerCompleted(event: { successIds: string[]; failedIds: string[] }): Promise<void> {
    return this.OnCollectionPickerCompleted(event);
  }

  OnCollectionPickerCancelled(): void {
    this.closeCollectionPicker();
  }

  /** @deprecated Use {@link OnCollectionPickerCancelled}. */
  onCollectionPickerCancelled(): void {
    return this.OnCollectionPickerCancelled();
  }

  private closeCollectionPicker(): void {
    this.ShowCollectionPicker = false;
    this.CollectionPickerArtifactId = null;
    this.CollectionPickerExcludedIds = [];
    this.CollectionPickerVersionId = null;
    this.CollectionPickerArtifactName = '';
    this.CollectionPickerVersionNumber = null;
    this.cdr.detectChanges();
  }

  /**
   * Helper method to check if a conversation detail has an artifact
   * Used by message components to determine whether to show artifact card
   */
  public ConversationDetailHasArtifact(conversationDetailId: string): boolean {
    return this.ArtifactsByDetailId.has(conversationDetailId);
  }

  /** @deprecated Use {@link ConversationDetailHasArtifact}. */
  public conversationDetailHasArtifact(conversationDetailId: string): boolean {
    return this.ConversationDetailHasArtifact(conversationDetailId);
  }

  /**
   * Get artifact info for a conversation detail
   * Returns the LAST (most recent) artifact if multiple exist
   * Returns LazyArtifactInfo - caller can trigger lazy load if full entities needed
   */
  public GetArtifactInfo(conversationDetailId: string): LazyArtifactInfo | undefined {
    const artifactList = this.ArtifactsByDetailId.get(conversationDetailId);
    return artifactList && artifactList.length > 0
      ? artifactList[artifactList.length - 1]
      : undefined;
  }

  /** @deprecated Use {@link GetArtifactInfo}. */
  public getArtifactInfo(conversationDetailId: string): LazyArtifactInfo | undefined {
    return this.GetArtifactInfo(conversationDetailId);
  }

  /**
   * Get ALL artifacts for a conversation detail
   * Use this when you need to display all artifacts (e.g., in a list)
   * Returns LazyArtifactInfo array - caller can trigger lazy load if full entities needed
   */
  public GetAllArtifactsForDetail(conversationDetailId: string): LazyArtifactInfo[] {
    return this.ArtifactsByDetailId.get(conversationDetailId) || [];
  }

  /** @deprecated Use {@link GetAllArtifactsForDetail}. */
  public getAllArtifactsForDetail(conversationDetailId: string): LazyArtifactInfo[] {
    return this.GetAllArtifactsForDetail(conversationDetailId);
  }

  /**
   * Resize handle methods for artifact pane
   */
  OnResizeStart(event: MouseEvent): void {
    this.isResizing = true;
    this.startX = event.clientX;
    this.startWidth = this.ArtifactPaneWidth;
    event.preventDefault();
    document.body.style.cursor = 'col-resize';
    document.body.style.userSelect = 'none';
  }

  /** @deprecated Use {@link OnResizeStart}. */
  onResizeStart(event: MouseEvent): void {
    return this.OnResizeStart(event);
  }

  private onResizeMove(event: MouseEvent): void {
    if (!this.isResizing) return;

    const containerWidth = (event.currentTarget as Window).innerWidth;
    const deltaX = this.startX - event.clientX; // Reversed: drag left = wider artifact pane
    const deltaPercent = (deltaX / containerWidth) * 100;
    let newWidth = this.startWidth + deltaPercent;

    // Constrain between 20% and 70%
    newWidth = Math.max(20, Math.min(70, newWidth));
    this.ArtifactPaneWidth = newWidth;
  }

  private onResizeEnd(event: MouseEvent): void {
    if (this.isResizing) {
      this.isResizing = false;
      document.body.style.cursor = '';
      document.body.style.userSelect = '';

      // Save to localStorage
      this.saveArtifactPaneWidth();
    }
  }

  /**
   * Touch event handlers for mobile resize support
   */
  OnResizeTouchStart(event: TouchEvent): void {
    this.isResizing = true;
    const touch = event.touches[0];
    this.startX = touch.clientX;
    this.startWidth = this.ArtifactPaneWidth;
    event.preventDefault();
  }

  /** @deprecated Use {@link OnResizeTouchStart}. */
  onResizeTouchStart(event: TouchEvent): void {
    return this.OnResizeTouchStart(event);
  }

  private onResizeTouchMove(event: TouchEvent): void {
    if (!this.isResizing) return;

    const touch = event.touches[0];
    const containerWidth = window.innerWidth;
    const deltaX = this.startX - touch.clientX;
    const deltaPercent = (deltaX / containerWidth) * 100;
    let newWidth = this.startWidth + deltaPercent;

    newWidth = Math.max(20, Math.min(70, newWidth));
    this.ArtifactPaneWidth = newWidth;
  }

  private onResizeTouchEnd(event: TouchEvent): void {
    if (this.isResizing) {
      this.isResizing = false;
      this.saveArtifactPaneWidth();
    }
  }

  /**
   * UserInfoEngine persistence methods for artifact pane width
   */
  private loadArtifactPaneWidth(): void {
    try {
      const saved = UserInfoEngine.Instance?.GetSetting(this.ARTIFACT_PANE_WIDTH_KEY);
      if (saved) {
        const width = parseFloat(saved);
        if (!isNaN(width) && width >= 20 && width <= 70) {
          this.ArtifactPaneWidth = width;
        }
      }
    } catch (error) {
      console.warn('Failed to load artifact pane width from UserInfoEngine:', error);
    }
  }

  private saveArtifactPaneWidth(): void {
    try {
      UserInfoEngine.Instance?.SetSettingDebounced(
        this.ARTIFACT_PANE_WIDTH_KEY,
        this.ArtifactPaneWidth.toString()
      );
    } catch (error) {
      console.warn('Failed to save artifact pane width to UserInfoEngine:', error);
    }
  }

  OnConversationRenamed(event: {conversationId: string; name: string; description: string}): void {
    LogStatusEx({message: '🎉 Conversation renamed', verboseOnly: true, additionalArgs: [event]});
    if (event?.conversationId && event.name) {
      this.syncCachedMessageInputName(event.conversationId, event.name);
    }
    // Pass the event up to workspace component for animation
    this.ConversationRenamed.emit(event);
  }

  /** @deprecated Use {@link OnConversationRenamed}. */
  onConversationRenamed(event: {conversationId: string; name: string; description: string}): void {
    return this.OnConversationRenamed(event);
  }

  /**
   * Handle message sent from empty state component
   * Creates a new conversation and emits to parent to update selection
   */
  async OnEmptyStateMessageSent(event: {text: string; attachments: PendingAttachment[]}): Promise<void> {
    if (this.firstTurn?.Stage === 'sending' || this.EffectiveReadOnly) return;
    // The new-conversation draft became a message — remove the 'new' entry and
    // reset its restore snapshot so the NEXT new-conversation composer starts clean.
    this.draftStore.ClearDraft(null);
    this.initialDraftSnapshots.delete('new');
    const { text, attachments } = event;
    if (!text?.trim() && (!attachments || attachments.length === 0)) {
      return;
    }

    const turn: DisplayedSend = {
      AttemptID: 'creating', UserID: this.CurrentUser.ID, ConversationID: '', SubmittedAt: Date.now(),
      ExpectedAgentID: this.AgentTurnHandler ? undefined : ExpectedAgentID({
        Text: text.trim(), ReplyMode: this.AgentReplyMode, AllowedAgentIDs: this.AllowedAgentIDs,
        HostDefaultAgentId: this.DefaultAgentId, ConversationManagerAgentId: this.conversationManagerAgent?.ID ?? null
      }),
      Text: text.trim(), Attachments: [...(attachments ?? [])], Stage: 'sending'
    };
    this.firstTurn = turn;
    this.cdr.markForCheck();

    try {
      this.IsProcessing = true;

      // Create a new conversation using the engine. applicationScope +
      // applicationId let embedded surfaces (e.g. the Form Builder cockpit)
      // stamp their conversations as 'Application'-scoped so they don't
      // leak into the main chat list. defaultAgentId pins the routing
      // target for the first message — it's the same value forwarded to
      // <mj-message-input> as [defaultAgentId].
      //
      // Safety net: the DB CHECK constraint rejects ('Application' || 'Both')
      // without an ApplicationID. If the embedder hasn't resolved its app
      // ID yet (or it's missing from the Metadata cache), demote to
      // 'Global' so the save doesn't blow up. The conversation lands in
      // the main list — visible but not silently lost.
      const effectiveScope: 'Global' | 'Application' | 'Both' =
        (this.ApplicationScope !== 'Global' && !this.ApplicationId)
          ? 'Global'
          : this.ApplicationScope;
      // Linked-record stamping — both columns must be populated together
      // or both null (DB CHECK constraint CK_Conversation_LinkBinding).
      // We only forward the pair when BOTH inputs are supplied; if the
      // host bound one but not the other, treat as misconfiguration and
      // skip the linkage rather than failing the save.
      const hasLink = !!this.LinkedEntityId && !!this.LinkedRecordId;
      const newConversation = await this.engine.CreateConversation(
        NEW_CONVERSATION_TITLE, // Temporary name - will be auto-named after first message
        this.EnvironmentId,
        this.CurrentUser,
        undefined,
        this.PendingProjectId ?? undefined,
        {
          applicationScope: effectiveScope,
          applicationId: effectiveScope === 'Global' ? null : this.ApplicationId,
          defaultAgentId: this.DefaultAgentId,
          linkedEntityId: hasLink ? this.LinkedEntityId : null,
          linkedRecordId: hasLink ? this.LinkedRecordId : null,
        }
      );

      if (!newConversation) {
        throw new Error('Failed to create new conversation');
      }

      LogStatusEx({message: '✅ Created new conversation', verboseOnly: true, additionalArgs: [newConversation.ID]});

      // Pin the auto-send to THIS newly-created conversation, host-independent and immune to
      // conversation-swap timing. The pending message round-trips through the host (which sets
      // [pendingMessage]) and comes back as an @Input; the @for delivers it ONLY to the input
      // whose conversationId matches this target. Without this, a fast swap during the async
      // auto-send window lets the swapped-to conversation's input grab the pending message and
      // send it there instead (the cross-conversation bleed).
      turn.ConversationID = newConversation.ID;
      if (effectiveScope === 'Global' && !hasLink && !this.AgentTurnHandler) {
        this.freshlyCreatedId = newConversation.ID;
      }
      this._pendingMessageTargetId = newConversation.ID;

      // Emit to parent with the new conversation AND the pending message/attachments in a single event
      // This ensures atomic state update - workspace sets all state before Angular change detection
      // creates the new message-input component
      const pendingMessage = text?.trim() || '';
      const pendingAttachments = attachments || [];
      this.ConversationCreated.emit({
        conversation: newConversation,
        pendingMessage,
        pendingAttachments
      });

    } catch (error) {
      console.error('Error creating conversation from empty state:', error);
      turn.Stage = 'failed';
    } finally {
      this.IsProcessing = false;
      this.cdr.markForCheck();
    }
  }

  /** @deprecated Use {@link OnEmptyStateMessageSent}. */
  async onEmptyStateMessageSent(event: {text: string; attachments: PendingAttachment[]}): Promise<void> {
    return this.OnEmptyStateMessageSent(event);
  }

  OnOpenEntityRecord(event: {entityName: string; compositeKey: CompositeKey}): void {
    // Pass the event up to the parent component (workspace or explorer wrapper)
    this.OpenEntityRecord.emit(event);
  }

  /** @deprecated Use {@link OnOpenEntityRecord}. */
  onOpenEntityRecord(event: {entityName: string; compositeKey: CompositeKey}): void {
    return this.OnOpenEntityRecord(event);
  }

  /** Forwards inline App Navigation chip clicks up to the host application. */
  public OnOpenApp(event: OpenAppNavigationEvent): void {
    this.OpenApp.emit(event);
  }

  /** Forwards agent bindings configuration requests from inline `@Agent` hover preview cards. */
  public OnConfigureAgentBindings(event: AgentPreviewActionEvent): void {
    this.ConfigureAgentBindings.emit(event);
  }

  /** Opens the hover preview card for the active thread header agent chip (`.with-chip`). */
  public OnHeaderAgentPreviewEnter(event: MouseEvent | FocusEvent, immediate: boolean = false): void {
    const owner = this.CurrentOwnerAgent;
    const triggerEl = event.currentTarget as HTMLElement | null;
    if (!owner?.ID || !triggerEl || !this.agentPreviewPopover) {
      return;
    }
    this.agentPreviewPopover.RequestOpen({
      SourceID: `chat-header:${this.ConversationId ?? 'new'}:agent:${owner.ID}`,
      AgentID: owner.ID,
      AgentName: owner.Name,
      AnchorElement: triggerEl,
      CurrentUser: this.CurrentUser ?? null,
      Provider: this.Provider,
      HoverDelayMs: immediate ? AGENT_PREVIEW_FOCUS_OPEN_DELAY_MS : AGENT_PREVIEW_HOVER_OPEN_DELAY_MS,
      OnConfigureBindings: (actionEvent) => this.ConfigureAgentBindings.emit(actionEvent),
      OnOpenAgent: (actionEvent) => {
        const entityName = 'MJ: AI Agents';
        const compositeKey = CompositeKey.FromID(actionEvent.AgentID);
        this.OpenEntityRecord.emit({ entityName, compositeKey });
      },
    });
  }

  /** Starts the 250ms hover-close grace timer when leaving the header agent chip. */
  public OnHeaderAgentPreviewLeave(): void {
    const owner = this.CurrentOwnerAgent;
    if (!owner?.ID || !this.agentPreviewPopover) {
      return;
    }
    this.agentPreviewPopover.RequestClose(`chat-header:${this.ConversationId ?? 'new'}:agent:${owner.ID}`);
  }

  /**
   * Returns true when an `open:resource` command refers to a conversation artifact or generated file
   * (either explicitly via `resourceType: 'Artifact' | 'File'` or via `resourceType: 'Record'` with
   * an artifact/file entity name).
   */
  private isConversationArtifactCommand(command: OpenResourceCommand): boolean {
    const rt = (command.resourceType ?? '').trim().toLowerCase();
    if (rt === 'artifact' || rt === 'file') {
      return true;
    }
    if (rt === 'record' && command.entityName) {
      const normalizedEntity = command.entityName.trim().toLowerCase();
      return (
        normalizedEntity === 'mj: artifacts' ||
        normalizedEntity === 'artifacts' ||
        normalizedEntity === 'mj: artifact versions' ||
        normalizedEntity === 'artifact versions' ||
        normalizedEntity === 'mj: files' ||
        normalizedEntity === 'files'
      );
    }
    return false;
  }

  /**
   * Opens the matching (or most recent) artifact in the current conversation's artifact viewer panel.
   * Returns true if a conversation artifact was found and opened.
   */
  public OpenConversationArtifactForCommand(command: OpenResourceCommand): boolean {
    const rawTarget = String(command.resourceId ?? '').trim();
    const labelTarget = String(command.label ?? '').trim().toLowerCase();
    let latestArtifact: LazyArtifactInfo | null = null;
    let matchedArtifact: LazyArtifactInfo | null = null;

    for (const artifacts of this.ArtifactsByDetailId.values()) {
      for (const item of artifacts) {
        latestArtifact = item;
        if (rawTarget && (UUIDsEqual(item.ArtifactId, rawTarget) || UUIDsEqual(item.ArtifactVersionId, rawTarget))) {
          matchedArtifact = item;
        } else if (rawTarget && (item.ArtifactName?.toLowerCase() === rawTarget.toLowerCase() || item.VersionName?.toLowerCase() === rawTarget.toLowerCase())) {
          matchedArtifact = item;
        } else if (!matchedArtifact && labelTarget && item.ArtifactName && labelTarget.includes(item.ArtifactName.toLowerCase())) {
          matchedArtifact = item;
        }
      }
    }

    const chosen = matchedArtifact ?? latestArtifact;
    if (!chosen) {
      return false;
    }
    void this.OnArtifactClicked({
      artifactId: chosen.ArtifactId,
      versionId: chosen.ArtifactVersionId
    });
    return true;
  }

  /**
   * Handles non-Record `open:resource` commands when rendered inside the floating chat overlay
   * (`OverlayMode === true`), where `ChatConversationsResource` is not mounted.
   */
  private handleOverlayOpenResourceCommand(command: OpenResourceCommand): void {
    const rt = (command.resourceType ?? '').trim().toLowerCase();
    if (rt === 'report' || rt === 'dashboard') {
      if (!this.OpenConversationArtifactForCommand(command)) {
        MJNotificationService.Instance?.CreateSimpleNotification(
          'No artifact found in this conversation to open.',
          'info',
          3500
        );
      }
      return;
    }
    if (rt === 'app' || rt === 'navitem') {
      const appName = rt === 'app' ? command.resourceId : command.entityName;
      const navItemName = rt === 'navitem'
        ? (command.resourceId || command.entityName || '')
        : (command.entityName || command.resourceId || '');
      let queryParams: Record<string, string> | undefined;
      if (command.parameters && Object.keys(command.parameters).length > 0) {
        queryParams = {};
        for (const [k, v] of Object.entries(command.parameters)) {
          if (v != null) {
            queryParams[k] = String(v);
          }
        }
      }
      this.navigationRequest.emit({
        navItemName,
        appName,
        queryParams
      });
    }
  }

  /** Record `open:resource` buttons → same openEntityRecord chain as agent-run links. */
  private emitOpenResourceRecord(command: OpenResourceCommand): void {
    if (!command.entityName) return;
    const entity = this.ProviderToUse.EntityByName(command.entityName);
    if (!entity) {
      console.warn('open:resource: unknown entity', command.entityName);
      MJNotificationService.Instance?.CreateSimpleNotification(
        `Unable to open record: unknown entity "${command.entityName}".`,
        'info',
        4000
      );
      return;
    }
    const compositeKey = ConversationUtility.CompositeKeyFromOpenResource(
      command,
      entity.PrimaryKeys.map(pk => pk.Name)
    );
    if (!compositeKey) {
      console.warn('open:resource: incomplete primary key', command.entityName, command);
      MJNotificationService.Instance?.CreateSimpleNotification(
        `Unable to open ${command.entityName}: no record identifier was provided.`,
        'info',
        4000
      );
      return;
    }

    // Guard against LLM-emitted placeholder IDs (e.g., "<FileID from storage result>") or non-UUID strings
    // on uniqueidentifier primary keys so we don't navigate to a broken form URL.
    for (const kv of compositeKey.KeyValuePairs) {
      const rawVal = String(kv.Value ?? '').trim();
      const pkField = entity.PrimaryKeys.find(pk => pk.Name === kv.FieldName);
      const isUuidPk = pkField?.Type?.toLowerCase() === 'uniqueidentifier';
      const isPlaceholder = !rawVal || (rawVal.startsWith('<') && rawVal.endsWith('>'));
      if (isPlaceholder || (isUuidPk && !IsValidUUID(rawVal))) {
        if (this.OpenConversationArtifactForCommand(command)) {
          return;
        }
        console.warn('open:resource: invalid or placeholder primary key value', command.entityName, kv);
        MJNotificationService.Instance?.CreateSimpleNotification(
          `Unable to open ${command.entityName}: invalid record ID "${rawVal}".`,
          'info',
          4000
        );
        return;
      }
    }

    this.OpenEntityRecord.emit({ entityName: command.entityName, compositeKey });
  }

  OnNavigationRequest(event: NavigationRequest): void {
    // Pass the event up to the parent component for app-level navigation
    this.navigationRequest.emit(event);
  }

  /** @deprecated Use {@link OnNavigationRequest}. */
  onNavigationRequest(event: NavigationRequest): void {
    return this.OnNavigationRequest(event);
  }

  ViewTestRun(testRunId: string): void {
    // Open the test run record in the entity viewer
    this.OpenEntityRecord.emit({
      entityName: 'MJ: Test Runs',
      compositeKey: CompositeKey.FromID(testRunId)
    });
  }

  /** @deprecated Use {@link ViewTestRun}. */
  viewTestRun(testRunId: string): void {
    return this.ViewTestRun(testRunId);
  }

  /**
   * A gear-gated developer link in the live call overlay asked to open a record
   * (delegated agent run / agent session). The overlay has already minimized itself
   * (the call stays live behind the floating "on call" pill); re-emit on the SAME
   * `openEntityRecord` chain every other chat record-open uses, so the Explorer
   * wrapper routes it through `NavigationService.OpenEntityRecord`.
   */
  OnRealtimeNavigateRequest(event: RealtimeNavigateRequest): void {
    // The overlay can name any entity — resolve its key column(s) from metadata, not a hardcoded ID.
    this.OpenEntityRecord.emit({
      entityName: event.EntityName,
      compositeKey: CompositeKey.FromURLSegment(this.ProviderToUse.EntityByName(event.EntityName), event.RecordID)
    });
  }

  /** @deprecated Use {@link OnRealtimeNavigateRequest}. */
  onRealtimeNavigateRequest(event: RealtimeNavigateRequest): void {
    return this.OnRealtimeNavigateRequest(event);
  }

  /**
   * Session-START hook for a realtime session that CREATED its own conversation (started
   * without one). Folds that server-created conversation into the engine's reactive cache
   * directly — ONE single-row load, only when it isn't already cached — so the sidebar list
   * emits via `Conversations$` the moment the call starts, independent of the host's refresh
   * round-trip. Also emits {@link realtimeConversationReady} so the host can react (it
   * selects on close). No-op when the session joined an existing conversation. Fire-and-forget
   * on the load: a failed load just leaves the host's emit to fold it in.
   */
  private onRealtimeSessionStarted(): void {
    const created = this.RealtimeSession.SessionCreatedConversationId;
    if (!created) {
      return;
    }
    void this.engine.EnsureConversationLoaded(created, this.CurrentUser);
    this.RealtimeConversationReady.emit({ conversationId: created, select: false });
  }

  /**
   * Says why a call ended only when it ended over a failure. A `'deadline'` end (the runtime's time-limit auto-end) is
   * a normal end: the call surface closes on its own and the visitor needs no error toast.
   */
  private notifyIfCallFailed(reason: SessionEndReason): void {
    if (reason !== 'error') {
      return;
    }
    const notice = DescribeCallFailureNotice(this.RealtimeSession.LastStartError, this.RealtimeSession.LastSessionError);
    MJNotificationService.Instance.CreateSimpleNotification(notice, 'error', 6000);
  }

  /**
   * Post-call hook. Two responsibilities:
   *  1. Reload the ACTIVE conversation's timeline so the session that just ended — whose
   *     session-stamped `MJ: Conversation Details` were persisted server-side during the
   *     call — surfaces as a reviewable past-session block WITHOUT a manual refresh.
   *  2. For a session that CREATED its own conversation, kick the shared auto-naming
   *     helper (covered elsewhere on first utterance; this covers a silent call) and
   *     emit {@link realtimeConversationReady} so the host can refresh the list + select.
   */
  private onRealtimeSessionEnded(): void {
    // (1) Refresh the active conversation's timeline (cheap — single conversation).
    void this.reloadActiveConversationTimeline();

    // (2) New-conversation case: let the host fold + select it.
    const conversationId = this.RealtimeSession.SessionCreatedConversationId;
    if (!conversationId) {
      return;
    }
    // Naming normally fired at the first utterance; this covers a silent call's default.
    this.RealtimeConversationReady.emit({ conversationId, select: true });
  }

  /**
   * Surgically reloads the CURRENTLY-OPEN conversation's details so newly-persisted rows
   * (e.g. a just-ended realtime session's session-stamped caption turns) appear in the
   * timeline — and therefore in the "review past sessions" affordances — without a manual
   * browser refresh. Re-queries ONLY the active conversation (no broad reload), mirrors the
   * agent-completion refresh path, and no-ops when no conversation is open.
   */
  private async reloadActiveConversationTimeline(): Promise<void> {
    const conversationId = this.ConversationId;
    if (!conversationId) {
      return;
    }
    const loadToken = this.conversationLoadToken;
    const viewToken = this.viewReloadToken;
    try {
      await this.windowStore.RefreshLatest(this.CurrentUser);
      if (!this.isCurrentViewContext(conversationId, viewToken, loadToken)) {
        return;
      }

      // Re-read the refreshed window
      const refreshed = this.windowStore.GetSnapshot();
      this.messages = refreshed.Details;

      // Reprocess peripheral data + realtime session meta (drives the timeline's session cards)
      this.lastLoadedConversationId = null;
      await this.loadPeripheralData(conversationId, refreshed, loadToken);
      if (!this.isCurrentViewContext(conversationId, viewToken, loadToken)) {
        return;
      }

      this.cdr.detectChanges();
    } catch (error) {
      console.error('Failed to reload conversation timeline after the session ended:', error);
    }
  }

  /**
   * ENTRY API for SESSION REVIEW: opens the realtime overlay in review mode over this
   * conversation panel, rendering what went down in a PAST agent session (caption turns,
   * delegated-run cards, the saved read-only whiteboard). Intended for conversation
   * timeline affordances that reopen historical realtime sessions.
   *
   * @param agentSessionId The `MJ: AI Agent Sessions.ID` to review.
   * @returns `true` when the session loaded and the review opened; `false` when it
   *   couldn't be loaded (missing/unreadable session) or a live call is already active.
   */
  public async OpenRealtimeSessionReview(agentSessionId: string): Promise<boolean> {
    if (this.RealtimeSession.IsActive) {
      return false; // a live call owns the overlay — don't fight it with a review
    }
    const conversationAtRequest = this._conversationId;
    const review = await this.realtimeReviewService.LoadSessionReview(agentSessionId, this.ProviderToUse);
    if (!review) {
      return false;
    }
    if (this.RealtimeSession.IsActive) {
      return false; // a live call started while the review was loading — it wins
    }
    if (!this.canHostLoadedReview(conversationAtRequest, review.ConversationID)) {
      return false; // the active conversation changed mid-load and the review isn't its own — discard, don't go stale
    }
    this.RealtimeReview = review;
    this.cdr.detectChanges();
    return true;
  }

  /**
   * STALENESS GUARD for the async review load: hosting is allowed when the active
   * conversation hasn't changed since the request started, OR when it HAS changed but
   * the loaded review belongs to the now-active conversation (the deep-link case where
   * the conversation selection and the review open race each other). Anything else is
   * a stale review for a conversation the user already left — never host it.
   */
  private canHostLoadedReview(conversationAtRequest: string | null, reviewConversationId: string | null): boolean {
    const current = this._conversationId;
    if (conversationAtRequest === current) {
      return true;
    }
    return !!reviewConversationId && !!current && UUIDsEqual(reviewConversationId, current);
  }

  /**
   * Drops any hosted SESSION REVIEW so the overlay unhosts itself. Safe to call at any
   * time: a LIVE call's overlay is unaffected (it renders off `RealtimeSession.Active$`).
   * Called on every conversation change, on the overlay's Close, and available to hosts
   * that need to programmatically dismiss a review.
   */
  public ClearRealtimeSessionReview(): void {
    if (this.RealtimeReview) {
      this.RealtimeReview = null;
    }
  }

  /**
   * True when the session review may offer "Start live session": not while a draft fork is open,
   * the same rule as the composer's voice control (a session started there would run on the
   * draft's parent path).
   */
  public get CanStartVoiceFromReview(): boolean {
    return this.OpenView.Kind !== 'DraftFork';
  }

  /**
   * Review mode's "Start live session": RESUMES the reviewed session as a new live call
   * through the SAME start path the composer's mic uses, chaining `lastSessionId` so the
   * server restores saved channel states (e.g. the whiteboard) via `PriorChannelStatesJson`.
   * The start flips `Active$` synchronously, so clearing the review immediately after
   * never unhosts the overlay mid-transition. Starts nothing, and keeps the review, while
   * {@link CanStartVoiceFromReview} is false.
   */
  public async OnReviewStartLive(request: RealtimeStartLiveRequest): Promise<void> {
    if (!this.CanStartVoiceFromReview) {
      return;
    }
    const agentName = this.RealtimeReview?.AgentName ?? null;
    const preferredModelId = this.RealtimeReview?.ModelID ?? null;
    try {
      const start = this.RealtimeSession.StartRealtimeSession(
        request.TargetAgentId,
        request.ConversationId ?? this.ConversationId,
        request.LastSessionId,
        agentName,
        preferredModelId,
        null, // clientTools
        null, // coAgentId
        null, // configOverridesJson
        null, // recordingConsent
        null, // mediaCollectionId
        // App awareness — see message-input.startVoiceSession for the rationale.
        this.ApplicationId,
        this.AppContext as AppContextSnapshot | null,
        // The channels this UI brings to its calls (the camera and screen share), on the fork the view targets.
        { ...ConversationCallStartOptions(), ConversationBranchID: this.TargetBranchIdFor(request.ConversationId ?? this.ConversationId) }
      );
      this.RealtimeReview = null;
      await start;
    } catch (error) {
      console.error('Failed to resume the reviewed session as a live call:', error);
      MJNotificationService.Instance.CreateSimpleNotification('Could not start the live session.', 'error', 3000);
    }
  }

  /** @deprecated Use {@link OnReviewStartLive}. */
  public async onReviewStartLive(request: RealtimeStartLiveRequest): Promise<void> {
    return this.OnReviewStartLive(request);
  }

  /** Review mode's Close: drop the review state (the overlay unhosts itself). */
  public OnReviewClosed(): void {
    this.ClearRealtimeSessionReview();
  }

  /** @deprecated Use {@link OnReviewClosed}. */
  public onReviewClosed(): void {
    return this.OnReviewClosed();
  }

  /**
   * A message reports that its run has gone quiet (MJ #4222).
   *
   * The reconciliation triggers all fire on transport events — a socket retry, a tab regaining
   * focus. This one fires on the symptom itself: a run that simply stopped reporting, with no event
   * anywhere to notice it. Each pass covers every in-progress message, so the request goes through
   * the runtime's coalescing trigger: quiet rows asking at about the same time share one pass.
   */
  OnLivenessCheckRequested(messageId: string): void {
    LogStatusEx({ message: `🫀 Message ${messageId} reports no recent progress — reconciling`, verboseOnly: true });
    ConversationsRuntime.Instance.Liveness.Trigger('message-liveness');
  }

  /**
   * Handles Shift+Click on an AI message bubble.
   * Dumps a live snapshot of in-memory streaming and agent-run state to the browser
   * console so engineers can debug stuck/forever-spinning conversations without
   * needing to add any temporary code.
   *
   * Usage: Hold Shift and click any AI message bubble. Open DevTools Console to see the dump.
   */
  OnDiagnosticRequested(messageId: string): void {
    const streaming = this.streamingService.getDiagnosticSnapshot(messageId);
    const agentRun = this.AgentRunsByDetailId.get(messageId);
    const isInProgress = this.InProgressMessageIds.includes(messageId);

    console.group(`%c[MJ Diagnostic Dump] Message ${messageId}`, 'color: #0076b6; font-weight: bold');
    console.log('Timestamp:', new Date().toISOString());
    console.log('ConversationID:', this.ConversationId);
    console.log('isInProgress (UI):', isInProgress);
    console.log('All inProgressMessageIds:', [...this.InProgressMessageIds]);
    console.log('Streaming connection:', streaming.connectionStatus);
    console.log('Streaming callbacks registered:', streaming.callbackCount);
    if (streaming.recentCompletion) {
      console.log('Recent completion (not yet processed):', streaming.recentCompletion);
    }
    if (agentRun) {
      console.log('Agent run:', { id: agentRun.ID, status: agentRun.Status, name: agentRun.Agent });
    } else {
      console.log('Agent run: none loaded for this message');
    }
    console.groupEnd();
  }

  /** @deprecated Use {@link OnDiagnosticRequested}. */
  onDiagnosticRequested(messageId: string): void {
    return this.OnDiagnosticRequested(messageId);
  }

  OnTestFeedbackMessage(message: MJConversationDetailEntity): void {
    if (!message.TestRunID) {
      console.error('Cannot provide test feedback: message has no TestRunID');
      return;
    }

    this.TestFeedbackDialogData = {
      testRunId: message.TestRunID,
      conversationDetailId: message.ID,
      currentUser: this.CurrentUser
    };
    this.ShowTestFeedbackDialog = true;
  }

  /** @deprecated Use {@link OnTestFeedbackMessage}. */
  onTestFeedbackMessage(message: MJConversationDetailEntity): void {
    return this.OnTestFeedbackMessage(message);
  }

  OnTestFeedbackDialogClosed(result: TestFeedbackDialogResult): void {
    this.ShowTestFeedbackDialog = false;
    this.TestFeedbackDialogData = null;
    if (result.success) {
      console.log('Test feedback saved successfully:', result.feedbackId);
    }
  }

  /** @deprecated Use {@link OnTestFeedbackDialogClosed}. */
  onTestFeedbackDialogClosed(result: TestFeedbackDialogResult): void {
    return this.OnTestFeedbackDialogClosed(result);
  }

  OnTaskClicked(task: MJTaskEntity): void {
    // Pass task click up to workspace to navigate to Tasks tab
    this.TaskClicked.emit(task);
  }

  /** @deprecated Use {@link OnTaskClicked}. */
  onTaskClicked(task: MJTaskEntity): void {
    return this.OnTaskClicked(task);
  }

  OnNavigateToConversation(event: {conversationId: string; taskId: string}): void {
    // Navigate to the conversation with the active task - emit to parent
    // Parent will update its selection state
    // For now, we can't navigate to a different conversation from within chat area
    // This would require emitting an event to the parent
    console.log('Navigate to conversation requested:', event.conversationId);
  }

  /** @deprecated Use {@link OnNavigateToConversation}. */
  onNavigateToConversation(event: {conversationId: string; taskId: string}): void {
    return this.OnNavigateToConversation(event);
  }

  /**
   * Handle navigation request from artifact viewer Links tab
   */
  OnArtifactLinkNavigation(event: {type: 'conversation' | 'collection'; id: string}): void {
    LogStatusEx({message: '🔗 Chat area: Artifact link clicked', verboseOnly: true, additionalArgs: [event]});
    this.ArtifactLinkClicked.emit(event);
  }

  /** @deprecated Use {@link OnArtifactLinkNavigation}. */
  onArtifactLinkNavigation(event: {type: 'conversation' | 'collection'; id: string}): void {
    return this.OnArtifactLinkNavigation(event);
  }

  /**
   * Load permissions for the given artifact
   */
  private async loadArtifactPermissions(artifactId: string, expectedConversationId?: string | null, expectedSelectedArtifactId?: string | null): Promise<boolean> {
    const canApply = () => {
      const conversationOk = expectedConversationId === undefined || this.isActiveConversation(expectedConversationId);
      const artifactOk = !expectedSelectedArtifactId || UUIDsEqual(this.SelectedArtifactId, expectedSelectedArtifactId);
      return conversationOk && artifactOk;
    };

    // Guard against null/undefined
    if (!artifactId) {
      if (canApply()) {
        this.CanShareSelectedArtifact = false;
        this.CanEditSelectedArtifact = false;
      }
      return false;
    }

    try {
      const permissions = await this.artifactPermissionService.getUserPermissions(artifactId, this.CurrentUser);
      if (!canApply()) {
        return false;
      }
      this.CanShareSelectedArtifact = permissions.canShare;
      this.CanEditSelectedArtifact = permissions.canEdit;
      return true;
    } catch (error) {
      console.error('Failed to load artifact permissions:', error);
      if (canApply()) {
        this.CanShareSelectedArtifact = false;
        this.CanEditSelectedArtifact = false;
      }
      return false;
    }
  }

  /**
   * Handle share request from artifact viewer
   */
  async OnArtifactShareRequested(artifactId: string): Promise<void> {
    // Load the artifact entity to pass to the modal
    const md = this.ProviderToUse;
    const artifact = await md.GetEntityObject<MJArtifactEntity>('MJ: Artifacts');
    await artifact.Load(artifactId);

    if (artifact) {
      this.ArtifactToShare = artifact;
      this.IsArtifactShareModalOpen = true;
      this.cdr.detectChanges();
    }
  }

  /** @deprecated Use {@link OnArtifactShareRequested}. */
  async onArtifactShareRequested(artifactId: string): Promise<void> {
    return this.OnArtifactShareRequested(artifactId);
  }

  /**
   * Handle Analyze button click from the artifact viewer panel.
   * Creates a user message with the artifact attached as an input,
   * then routes through the normal agent flow so the agent can
   * explore the artifact via artifact tools.
   */
  /**
   * Handle Analyze button click from the artifact viewer panel.
   *
   * Persists the captured snapshot as a new Data Snapshot artifact and attaches
   * it to the user's in-progress message as a pending attachment chip (same UX
   * as image/file uploads). On send, the existing attachment pipeline creates
   * a `ConversationDetailArtifact` with Direction='Input'; AgentRunner then
   * picks it up via `gatherConversationArtifacts` and resolves the
   * DataSnapshotToolLibrary for tool calls.
   *
   * Falls back to plain message prefill if snapshot persistence fails — the
   * user can still ask questions about the artifact that's already attached
   * to the prior conversation turn.
   */
  async OnAnalyzeArtifact(event: { artifactId: string; snapshot: DataSnapshot }): Promise<PendingAttachment | null> {
    const conversationId = this.ConversationId;
    if (!conversationId || !this.CurrentUser) return null;

    const messageInput = this.getActiveMessageInputComponent();
    const snapshotTitle = event.snapshot.title || 'Untitled Snapshot';

    try {
      const result = await this.analyzeArtifactService.CreateSnapshotArtifact({
        snapshot: event.snapshot,
        currentUser: this.CurrentUser,
        environmentId: this.EnvironmentId,
      });
      if (!this.isActiveConversation(conversationId)) {
        return null;
      }

      if (messageInput) {
        const rowCount = (event.snapshot.tables ?? []).reduce(
          (sum, t) => sum + (t.rows?.length ?? 0),
          0,
        );
        const serialized = JSON.stringify(event.snapshot);
        const created = messageInput.inputBox?.mentionEditor?.AddArtifactAttachment({
          fileID: '',
          fileName: rowCount > 0
            ? `📸 ${result.title} · ${rowCount.toLocaleString()} rows`
            : `📸 ${result.title}`,
          mimeType: 'application/json',
          sizeBytes: serialized.length,
          artifactVersionId: result.artifactVersionId,
        });
        messageInput.messageText = `Analyze "${result.title}" — `;
        messageInput.inputBox?.focus();
        return created ?? null;
      }
    } catch (error) {
      LogStatusEx({
        message: `[OnAnalyzeArtifact] CreateSnapshotArtifact failed: ${error instanceof Error ? error.message : String(error)}`,
        verboseOnly: false,
      });
      if (!this.isActiveConversation(conversationId)) {
        return null;
      }
      if (messageInput) {
        messageInput.messageText = `Analyze "${snapshotTitle}" — `;
        messageInput.inputBox?.focus();
      }
    }
    return null;
  }

  /**
   * Handle a `client:capture-data-snapshot` actionable command emitted by an
   * analysis-class agent that needs the user's current view of an artifact to
   * answer accurately but has no Data Snapshot artifact attached.
   *
   * Flow:
   *  1. Resolve the target artifact — `command.artifactId` if provided,
   *     otherwise the most-recent output artifact on the conversation.
   *  2. Open the artifact viewer panel for it (mounts the viewer plugin if not
   *     already mounted).
   *  3. Poll until the viewer can produce a snapshot via
   *     `GetCurrentStateSnapshot()`, with a short timeout.
   *  4. Reuse the existing `OnAnalyzeArtifact` flow to persist the snapshot
   *     as a Data Snapshot artifact + attach it as a chip on the message input.
   *  5. If `command.followupMessage` is provided, replace the prefill and
   *     auto-send so the agent immediately re-runs with the snapshot attached.
   *     Otherwise, leave the chip + prefill in place for the user to send manually.
   *
   * Soft-fails — logs a warning and stops on any unrecoverable error rather
   * than throwing. The user's conversation state isn't disrupted.
   */
  private async handleCaptureDataSnapshotCommand(command: CaptureDataSnapshotCommand): Promise<void> {
    const conversationId = this.ConversationId;
    console.log('[client:capture-data-snapshot] Handler invoked', { command, conversationId });
    if (!conversationId || !this.CurrentUser) {
      console.warn('[client:capture-data-snapshot] No active conversation/user; ignoring');
      return;
    }

    let artifactId = command.artifactId;
    if (!artifactId) {
      artifactId = (await this.findMostRecentComponentArtifactId()) ?? undefined;
      if (!this.isActiveConversation(conversationId)) {
        return;
      }
      console.log('[client:capture-data-snapshot] Resolved artifactId via lookup:', artifactId);
    } else {
      console.log('[client:capture-data-snapshot] Using artifactId from command:', artifactId);
    }
    if (!artifactId) {
      console.warn('[client:capture-data-snapshot] No artifact found on this conversation; cannot capture');
      return;
    }

    const panelAlreadyOpen = UUIDsEqual(this.SelectedArtifactId, artifactId) && this.ShowArtifactPanel;
    console.log(
      '[client:capture-data-snapshot] Panel state — currentSelectedId=' +
        this.SelectedArtifactId +
        ' showPanel=' +
        this.ShowArtifactPanel +
        ' panelAlreadyOpen=' +
        panelAlreadyOpen,
    );

    // Open the artifact panel so the viewer mounts (if it isn't already).
    if (!panelAlreadyOpen) {
      if (!this.emitBeforeArtifactPanelOpen(artifactId, undefined)) {
        return;
      }
      this.artifactSelectionEpoch++;
      this.SelectedArtifactId = artifactId;
      this.SelectedVersionNumber = undefined;
      this.ShowArtifactPanel = true;
      this.AfterArtifactPanelOpen?.emit(
        new AfterArtifactPanelOpenEventArgs(artifactId, undefined)
      );
      try {
        await this.loadArtifactPermissions(artifactId, conversationId, artifactId);
      } catch {
        // Non-fatal — permissions are for UI affordances, not capture
      }
      if (!this.isActiveConversation(conversationId) || !UUIDsEqual(this.SelectedArtifactId, artifactId)) {
        return;
      }
      this.cdr.detectChanges();
      console.log('[client:capture-data-snapshot] Opened artifact panel; waiting for viewer mount + data load');
    }

    // Poll for the snapshot — interactive components need a few render cycles
    // before `getCurrentDataState()` registers via callbacks.RegisterMethod,
    // and query-backed / server-paged components need additional time to load
    // their rows (we now wait for rows, not just a registered table).
    const snapshot = await this.waitForViewerSnapshot(15000);
    if (!this.isActiveConversation(conversationId) || !UUIDsEqual(this.SelectedArtifactId, artifactId)) {
      return;
    }
    if (!snapshot) {
      console.warn('[client:capture-data-snapshot] Artifact viewer did not produce a snapshot within timeout');
      return;
    }

    // Persist + attach via the existing Analyze flow. Capture the created
    // PendingAttachment so we can pass it directly into sendMessageWithText
    // below — the mention-editor → message-input-box → message-input event
    // chain that normally syncs `pendingAttachments` is async (next-tick) and
    // hasn't propagated by the time we auto-send.
    const capturedAttachment = await this.OnAnalyzeArtifact({ artifactId, snapshot });
    if (!this.isActiveConversation(conversationId)) {
      return;
    }

    // Auto-send the followup so the agent re-runs immediately with the
    // captured snapshot now attached. Resolution order:
    //   1. command.followupMessage   — if the agent provided one
    //   2. most-recent User message  — re-sends the question that triggered
    //      this capture exchange (typical: "Looking at this dashboard, …")
    //      so the agent sees the same question with the artifact attached
    //   3. a generic re-prompt        — last resort if no user message found
    // OnAnalyzeArtifact prefilled messageText with 'Analyze "..." — '; we
    // overwrite that with the resolved followup before sending.
    // Read-only (host flag or a View share) must not auto-send the follow-up.
    if (this.EffectiveReadOnly) {
      return;
    }
    const messageInput = this.getActiveMessageInputComponent();
    if (messageInput) {
      let followup = command.followupMessage?.trim();
      if (!followup) {
        const lastUserMsg = [...this.messages]
          .reverse()
          .find((m) => m.Role === 'User' && m.Message && m.Message.trim().length > 0);
        followup = lastUserMsg?.Message?.trim();
      }
      if (!followup) {
        followup = 'Please answer my previous question using the captured snapshot.';
      }
      messageInput.messageText = '';
      try {
        await messageInput.sendMessageWithText(
          followup,
          capturedAttachment ? [capturedAttachment] : undefined,
        );
      } catch (error) {
        console.error('[client:capture-data-snapshot] Auto-send failed:', error);
      }
    }
  }

  /**
   * Poll `artifactViewerComponent.GetCurrentStateSnapshot()` for the LIVE
   * data snapshot. The React component inside the viewer plugin needs several
   * render cycles after `selectedArtifactId` changes before its inner data
   * fetches run and its `getCurrentDataState()` becomes callable via
   * `callbacks.RegisterMethod('getCurrentDataState', ...)`.
   *
   * `GetCurrentStateSnapshot()` returns three distinct shapes:
   *   - **Live**: a populated DataSnapshot with `tables[]` whose rows are filled.
   *   - **Fallback**: an empty placeholder with only `title` + `interpretation`
   *     ("No live data was captured — the component either has no data-fetching
   *     hooks or has not yet run its queries"). This fires when the React
   *     component hasn't yet registered `getCurrentDataState()`.
   *   - **Schema-only**: a structured snapshot with real `tables`/`columns` and
   *     metadata (e.g. `totalAvailableRowCount`) but `rows: []`. This is common
   *     for query-backed / server-paged components whose data load hasn't
   *     completed (or whose visible page is empty) at the moment of capture.
   *
   * We must accept ONLY a snapshot that actually carries rows — a schema-only
   * or placeholder snapshot defeats the point of the pipeline (the analysis
   * agent receives an empty table). So we key "live" on `rows.length`, not just
   * `tables.length`, and keep polling so async/paged data has time to load.
   * Only after timeout do we return the last available row-less snapshot (any
   * structure is better than nothing, but the user will see an empty table in
   * the resulting artifact).
   */
  private async waitForViewerSnapshot(timeoutMs: number): Promise<DataSnapshot | null> {
    const intervalMs = 200;
    const deadline = Date.now() + timeoutMs;
    let lastFallback: DataSnapshot | null = null;
    let tick = 0;
    const startTime = Date.now();
    console.log('[client:capture-data-snapshot] Polling for live snapshot, timeout=' + timeoutMs + 'ms');
    while (Date.now() < deadline) {
      tick++;
      const viewer = this.artifactViewerComponent;
      const snap = viewer?.GetCurrentStateSnapshot?.();
      if (snap) {
        const hasLiveData = Array.isArray(snap.tables) && snap.tables.some((t) => Array.isArray(t.rows) && t.rows.length > 0);
        const tableShape = Array.isArray(snap.tables)
          ? snap.tables.map((t) => `${t.name}:${(t.rows ?? []).length}rows`).join(', ')
          : 'no-tables';
        const elapsed = Date.now() - startTime;
        // Log every 5th tick to avoid spamming
        if (tick % 5 === 1 || hasLiveData) {
          console.log(
            `[client:capture-data-snapshot] tick=${tick} elapsed=${elapsed}ms viewer=${!!viewer} ` +
              `snap=${!!snap} hasLiveData=${hasLiveData} shape=[${tableShape}] ` +
              `keys=[${Object.keys(snap).join(',')}]`,
          );
        }
        if (hasLiveData) {
          return snap; // real snapshot — done
        }
        lastFallback = snap; // remember for timeout case
      } else if (tick % 5 === 1) {
        console.log(
          `[client:capture-data-snapshot] tick=${tick} viewer=${!!viewer} snap=null (viewer hasn't returned a snapshot yet)`,
        );
      }
      await new Promise((r) => setTimeout(r, intervalMs));
    }
    if (lastFallback) {
      console.warn(
        '[client:capture-data-snapshot] Timed out waiting for live data after ' +
          timeoutMs +
          'ms; falling back to placeholder snapshot. The component may not have registered ' +
          'getCurrentDataState() via callbacks.RegisterMethod, OR its data has not finished loading.',
      );
    } else {
      console.warn(
        '[client:capture-data-snapshot] Timed out after ' +
          timeoutMs +
          'ms — viewer never returned even a fallback snapshot. Artifact viewer may not have mounted.',
      );
    }
    return lastFallback;
  }

  /**
   * Find the most-recent Component artifact attached as `Output` to this
   * conversation. Used when a `client:capture-data-snapshot` command arrives
   * without an explicit `artifactId`.
   *
   * Filtering to Component-typed artifacts is intentional even though the
   * command type itself is artifact-generic: the downstream
   * `waitForViewerSnapshot` polling waits for `tables[]` to populate (the
   * shape Components produce via React `getCurrentDataState()`). Falling back
   * to a non-Component artifact would 10s-timeout to a placeholder snapshot.
   * When other artifact types need a usable fallback, generalize the polling
   * first, then drop the filter here.
   */
  private async findMostRecentComponentArtifactId(): Promise<string | null> {
    if (!this.ConversationId || !this.CurrentUser) return null;
    try {
      const rv = RunView.FromMetadataProvider(this.ProviderToUse);
      // Get the conversation detail IDs on the open view's path, newest first.
      const detailsResult = await rv.RunView<MJConversationDetailEntity>(
        {
          EntityName: 'MJ: Conversation Details',
          ExtraFilter: ConversationEngine.ScopeFilter(this.openViewScope(this.ConversationId)),
          Fields: ['ID'],
          OrderBy: '__mj_CreatedAt DESC',
          ResultType: 'simple',
        },
        this.CurrentUser,
      );
      if (!detailsResult.Success || !detailsResult.Results?.length) return null;
      const detailIds = detailsResult.Results.map((d) => `'${d.ID}'`).join(',');

      // Find the most recent Output artifact junction across those details.
      const junctionResult = await rv.RunView(
        {
          EntityName: 'MJ: Conversation Detail Artifacts',
          ExtraFilter: `ConversationDetailID IN (${detailIds}) AND Direction='Output'`,
          OrderBy: '__mj_CreatedAt DESC',
          ResultType: 'simple',
        },
        this.CurrentUser,
      );
      if (!junctionResult.Success || !junctionResult.Results?.length) return null;

      // Look up artifact IDs for each version and filter to Component type.
      const versionIds = Array.from(
        new Set((junctionResult.Results as Array<{ ArtifactVersionID: string }>).map((j) => j.ArtifactVersionID)),
      );
      if (versionIds.length === 0) return null;
      const versionFilter = versionIds.map((id) => `'${id}'`).join(',');
      const versionsResult = await rv.RunView(
        {
          EntityName: 'MJ: Artifact Versions',
          ExtraFilter: `ID IN (${versionFilter})`,
          Fields: ['ID', 'ArtifactID'],
          ResultType: 'simple',
        },
        this.CurrentUser,
      );
      if (!versionsResult.Success || !versionsResult.Results?.length) return null;

      const versionToArtifact = new Map<string, string>();
      for (const v of versionsResult.Results as Array<{ ID: string; ArtifactID: string }>) {
        versionToArtifact.set(v.ID, v.ArtifactID);
      }

      const artifactIds = Array.from(new Set([...versionToArtifact.values()]));
      const artifactFilter = artifactIds.map((id) => `'${id}'`).join(',');
      const artifactsResult = await rv.RunView<MJArtifactEntity>(
        {
          EntityName: 'MJ: Artifacts',
          ExtraFilter: `ID IN (${artifactFilter})`,
          ResultType: 'simple',
        },
        this.CurrentUser,
      );
      if (!artifactsResult.Success || !artifactsResult.Results?.length) return null;

      // Resolve the Component type ID from the metadata engine to filter to it.
      const componentType = ArtifactMetadataEngine.Instance.FindArtifactType('Component');
      if (!componentType) return null;

      const componentArtifactIds = new Set(
        (artifactsResult.Results as Array<{ ID: string; TypeID: string | null }>)
          .filter((a) => UUIDsEqual(a.TypeID, componentType.ID))
          .map((a) => a.ID),
      );
      if (componentArtifactIds.size === 0) return null;

      // Walk junctions in newest-first order; return the first whose artifact is Component.
      for (const junction of junctionResult.Results as Array<{ ArtifactVersionID: string }>) {
        const artifactId = versionToArtifact.get(junction.ArtifactVersionID);
        if (artifactId && componentArtifactIds.has(artifactId)) {
          return artifactId;
        }
      }
      return null;
    } catch (error) {
      console.error('[client:capture-data-snapshot] findMostRecentComponentArtifactId failed:', error);
      return null;
    }
  }

  /**
   * Handle close of artifact share modal
   */
  OnArtifactShareModalClose(): void {
    this.IsArtifactShareModalOpen = false;
    this.ArtifactToShare = null;
    this.cdr.detectChanges();
  }

  /** @deprecated Use {@link OnArtifactShareModalClose}. */
  onArtifactShareModalClose(): void {
    return this.OnArtifactShareModalClose();
  }

  /**
   * Handle successful share - refresh permissions
   */
  async OnArtifactShared(): Promise<void> {
    this.IsArtifactShareModalOpen = false;
    this.ArtifactToShare = null;

    // Refresh permissions for the active artifact
    if (this.SelectedArtifactId) {
      await this.loadArtifactPermissions(this.SelectedArtifactId);
    }
    this.cdr.detectChanges();
  }

  /** @deprecated Use {@link OnArtifactShared}. */
  async onArtifactShared(): Promise<void> {
    return this.OnArtifactShared();
  }

  // Scroll functionality (pattern from skip-chat)
  CheckScroll(): void {
    if (!this.scrollContainer) return;

    const element = this.scrollContainer.nativeElement;
    const buffer = 15; // Tolerance in pixels
    const scrollDifference = element.scrollHeight - (element.scrollTop + element.clientHeight);
    const hasScrollableContent = element.scrollHeight > element.clientHeight + 50;
    const atBottom = scrollDifference <= buffer;
    this.readerAtBottom = atBottom;

    const newValue = !atBottom && hasScrollableContent;

    // Only update if value changed to prevent unnecessary change detection
    if (this.ShowScrollToBottomIcon !== newValue) {
      this.ShowScrollToBottomIcon = newValue;
      this.cdr.detectChanges();
    }
  }

  /** @deprecated Use {@link CheckScroll}. */
  checkScroll(): void {
    return this.CheckScroll();
  }

  ScrollToBottomNow(retryCount: number = 0): void {
    this.scrollToBottomInternal(retryCount, false);
  }

  private scrollToBottomInternal(retryCount: number, respectSuppression: boolean): void {
    if (this.destroy$?.closed || (respectSuppression && Date.now() < (this.bottomFollowSuppressedUntil ?? 0))) {
      return;
    }
    if (this.scrollToBottomRetryHandle != null) {
      clearTimeout(this.scrollToBottomRetryHandle);
      this.scrollToBottomRetryHandle = null;
    }
    try {
      if (!this.scrollContainer) {
        if (retryCount < 10) {
          this.scrollToBottomRetryHandle = setTimeout(() => {
            this.scrollToBottomRetryHandle = null;
            this.scrollToBottomInternal(retryCount + 1, respectSuppression);
          }, 50);
        }
        return;
      }

      const element = this.scrollContainer.nativeElement;
      if (element.scrollHeight === 0 && retryCount < 10) {
        this.scrollToBottomRetryHandle = setTimeout(() => {
          this.scrollToBottomRetryHandle = null;
          this.scrollToBottomInternal(retryCount + 1, respectSuppression);
        }, 50);
      } else if (element.scrollHeight > 0) {
        element.scrollTop = element.scrollHeight;
        this.readerAtBottom = true;
      }
    } catch (err) {
      console.error('Error scrolling to bottom:', err);
    }
  }

  /** @deprecated Use {@link ScrollToBottomNow}. */
  scrollToBottomNow(retryCount: number = 0): void {
    return this.ScrollToBottomNow(retryCount);
  }

  ScrollToBottomAnimate(): void {
    if (this.scrollContainer) {
      const element = this.scrollContainer.nativeElement;
      element.scroll({ top: element.scrollHeight, behavior: 'smooth' });
    }
  }

  /** @deprecated Use {@link ScrollToBottomAnimate}. */
  scrollToBottomAnimate(): void {
    return this.ScrollToBottomAnimate();
  }

  /**
   * Decides where the viewport goes after the transcript changed.
   *
   * - `load`   — a conversation was opened: the bottom.
   * - `new`    — a message was appended: follow the tail, as before.
   * - `update` — a message already on screen changed in place (progress, status, streamed
   *              text). Never moves a reader who has scrolled away; keeps a reader who is
   *              at the bottom there as the bubble grows. (Before this, every progress
   *              update re-ran the send path's scroll — message-input re-emits
   *              `messageSent` per update — and yanked the reader to the bottom.)
   *
   * With `readReplyFromTop`, the reader's own message opens a turn — whether it arrives as
   * `new` or, on the auto-send path where the chat area already holds it, as `update` — and
   * every settled AI message of that turn (Complete or Error) lands the turn instead of
   * following, for a reader who was still following. EVERY settled message, not the first:
   * the refinement path emits a settled status line ("Continuing with X…") before the reply,
   * and a turn that landed on the status line alone must land again when the reply arrives
   * (re-landing is idempotent — the same target, or nothing once the reader has been moved
   * off the bottom). Completion is also emitted more than once for one message; none of those
   * emits may fall through to the bottom follow. A `load` does not forget the turn: creating
   * a conversation from the composer sends the first message while the initial load is still
   * in flight.
   */
  /** Cancels any queued rAF / 100ms settle / retry handles for bottom scrolling. */
  private cancelScheduledScrollToBottom(): void {
    this.scrollToBottomScheduled = false;
    this.scrollToBottomInitialPassDone = false;
    if (this.scrollToBottomRafHandle != null) {
      if (typeof cancelAnimationFrame === 'function') {
        cancelAnimationFrame(this.scrollToBottomRafHandle);
      }
      this.scrollToBottomRafHandle = null;
    }
    if (this.scrollToBottomSettleHandle != null) {
      clearTimeout(this.scrollToBottomSettleHandle);
      this.scrollToBottomSettleHandle = null;
    }
    if (this.scrollToBottomRetryHandle != null) {
      clearTimeout(this.scrollToBottomRetryHandle);
      this.scrollToBottomRetryHandle = null;
    }
  }

  /**
   * Schedules a next-frame + 100ms settle scroll to the bottom without waiting for an ancestor
   * change-detection pass (`ngAfterViewChecked` does not fire on this component when an `OnPush`
   * host is not dirty and `OnMessageSent` calls `this.cdr.detectChanges()`).
   * When `reschedule` is true (e.g. a new message arrives during the 100ms window), cancels any
   * pending passes and starts a fresh rAF + 100ms settle cycle.
   */
  private scheduleScrollToBottom(reschedule: boolean = false): void {
    if (this.scrollToBottomScheduled && !reschedule) {
      return;
    }
    this.cancelScheduledScrollToBottom();
    this.scrollToBottomScheduled = true;
    if (typeof requestAnimationFrame === 'function') {
      this.scrollToBottomRafHandle = requestAnimationFrame(() => {
        this.scrollToBottomRafHandle = null;
        if (this.destroy$?.closed || Date.now() < (this.bottomFollowSuppressedUntil ?? 0)) {
          return;
        }
        this.scrollToBottomInitialPassDone = true;
        this.scrollToBottomInternal(0, true);
        this.CheckScroll();
      });
    }
    this.scrollToBottomSettleHandle = setTimeout(() => {
      this.scrollToBottomSettleHandle = null;
      this.scrollToBottomScheduled = false;
      this.scrollToBottom = false;
      const initialPassDone = this.scrollToBottomInitialPassDone;
      this.scrollToBottomInitialPassDone = false;
      if (this.destroy$?.closed || Date.now() < (this.bottomFollowSuppressedUntil ?? 0)) {
        return;
      }
      // On the 100ms settle pass, only re-pin if the reader has not scrolled away since rAF.
      if (initialPassDone && !this.readerAtBottom) {
        return;
      }
      this.scrollToBottomInternal(0, true);
      this.CheckScroll();
    }, 100);
  }

  private followTranscript(change: 'load' | 'new' | 'update' | 'stream', message?: MJConversationDetailEntity): void {
    if (message && this.collapsedThreadRootId(message) !== null) {
      return;
    }
    if (change === 'load') {
      this.scrollToBottom = true;
      this.scheduleScrollToBottom(true);
      return;
    }
    if (change === 'stream') {
      this.followStream();
      return;
    }
    if (this.ReadReplyFromTop) {
      if (message?.Role === 'User' && message.ID && message.ID !== this.currentTurnStartMessageId) {
        this.currentTurnStartMessageId = message.ID;
        this.streamAnchor = null;
        this.streamPin = null;
      } else if (this.currentTurnStartMessageId && message?.Role === 'AI' && this.isSettled(message)) {
        if (this.streamAnchor !== null) {
          // The stream either pinned the turn's top or the reader took the viewport for this turn by
          // scrolling during it. Either way completion must not land it again; keep the post-landing
          // hold a normal landing gets so a status row right behind cannot yank the reader either.
          this.bottomFollowSuppressedUntil = Date.now() + POST_LANDING_FOLLOW_HOLD_MS;
          return;
        }
        if (this.readerAtBottom) {
          this.pendingTurnStartMessageId = this.currentTurnStartMessageId;
          this.scrollToBottom = false;
          this.bottomFollowSuppressedUntil = Date.now() + POST_LANDING_FOLLOW_HOLD_MS;
        }
        return;
      }
    }
    if (change === 'new' || this.readerAtBottom) {
      if (change === 'new' && message?.Role === 'User') {
        // The reader sending again right after a reply landed must not be swallowed by the
        // landing's suppression. Only THEIR message lifts it: an AI message arriving new
        // inside the window belongs to the turn that just landed and must not cancel it.
        this.bottomFollowSuppressedUntil = 0;
      }
      this.scrollToBottom = true;
      this.scheduleScrollToBottom(true);
    }
  }

  private isSettled(message: MJConversationDetailEntity): boolean {
    return message.Status === 'Complete' || message.Status === 'Error';
  }

  /**
   * Drops every in-flight ID whose loaded row has settled. A settled reply is never in flight:
   * the list drives the composer's Stop slot and its ticker, and every reconcile path scans the
   * rows for `In-Progress`, so an ID left behind after its row settled would never be looked at
   * again (the overlay's Stop button ticked for hours after Regenerate-as-fork this way). An ID
   * with no loaded row is kept; the row may simply not be on screen yet.
   */
  private dropSettledFromInFlight(): void {
    const ids = this.InProgressMessageIds;
    if (ids.length === 0) {
      return;
    }
    const byID = IndexByUUID(this.messages ?? []);
    const stillInFlight = ids.filter((id) => {
      const row = byID.Get(id);
      return !row || !this.isSettled(row);
    });
    if (stillInFlight.length !== ids.length) {
      this.InProgressMessageIds = stillInFlight;
    }
  }

  /**
   * Where the viewport goes on a streamed delta, in the same frame as the DOM change so growth and
   * scroll paint together. Without ReadReplyFromTop, or for a turn this component never saw open
   * (a reload mid-stream), a reader at the bottom is followed there. With it, the turn's top is
   * pinned as high as the content allows on every frame: the question rises to the top as the
   * reply grows beneath it, and once the reader scrolls away the pin is released for the turn.
   */
  private followStream(): void {
    const turnId = this.ReadReplyFromTop ? this.currentTurnStartMessageId : null;
    if (!turnId) {
      if (this.readerAtBottom) {
        this.scrollToBottomInternal(0, true);
      }
      return;
    }
    if (this.streamAnchor === 'declined') {
      return;
    }
    const container = this.scrollContainer?.nativeElement as HTMLElement | undefined;
    if (!container) {
      return;
    }
    const pin = this.resolveStreamPin(turnId, container);
    if (!pin) {
      return;
    }
    if (this.streamAnchor === null) {
      if (!this.readerAtBottom) {
        this.streamAnchor = 'declined';
        return;
      }
      this.cancelPendingLanding();
    } else if (Math.abs(container.scrollTop - this.streamAnchor) > STREAM_ANCHOR_TOLERANCE_PX) {
      this.streamAnchor = 'declined';
      return;
    }
    const turnTop = this.offsetWithinScroller(pin.target, container) - pin.clearance;
    container.scrollTop = Math.max(0, Math.min(turnTop, container.scrollHeight - container.clientHeight));
    // Read the position back: the browser clamps and rounds, and the next frame compares against
    // what it will actually read, not what was asked for.
    this.streamAnchor = container.scrollTop;
    this.scrollToBottom = false;
    this.bottomFollowSuppressedUntil = Date.now() + POST_LANDING_FOLLOW_HOLD_MS;
    // The pin moves the viewport without a scroll event once the turn's top is reached, so the
    // at-bottom state and the jump-to-bottom affordance would otherwise go stale for the stream.
    this.CheckScroll();
  }

  /** The stream pin's target and clearance for this turn, resolved once and kept while the node is in the DOM. */
  private resolveStreamPin(turnId: string, container: HTMLElement): { target: HTMLElement; clearance: number } | null {
    if (this.streamPin && this.streamPin.target.isConnected) {
      return this.streamPin;
    }
    const target = this.messageListComponent?.FindTimelineElement(turnId) ?? null;
    this.streamPin = target ? { target, clearance: this.turnTopClearance(container) } : null;
    return this.streamPin;
  }

  /**
   * readReplyFromTop: once the reply has rendered, scrolls the turn so its first message
   * sits at the top of the pane — but only if the turn is taller than the pane. A turn that
   * fits is already fully on screen at the bottom, and moving it would be motion for nothing.
   */
  private scrollTurnToTop(messageId: string, attempt: number = 0): void {
    if (!this.ReadReplyFromTop) {
      return;
    }
    const container = this.scrollContainer?.nativeElement as HTMLElement | undefined;
    // Resolved through the list's timeline, not a `[data-message-id]` query: a far-off item
    // is unmounted into a spacer and a session-stamped row folds into its session card, and
    // the list answers with the node that stands for the message in either case.
    const target = this.messageListComponent?.FindTimelineElement(messageId) ?? null;
    if (!container || !target) {
      // The reply's final render lands a tick or two after the array changes — the same
      // latency the bottom-follow path absorbs with its 100 ms timer.
      if (attempt < 20) {
        this.turnStartRetryHandle = setTimeout(() => this.scrollTurnToTop(messageId, attempt + 1), 50);
      }
      return;
    }
    this.turnStartRetryHandle = null;
    const turnTop = this.offsetWithinScroller(target, container) - this.turnTopClearance(container);
    const turnHeight = container.scrollHeight - turnTop; // the turn is the newest content
    if (turnHeight > container.clientHeight) {
      container.scroll({ top: turnTop, behavior: 'smooth' });
    } else {
      this.ScrollToBottomNow();
    }
    this.CheckScroll();
  }

  /**
   * How far below the pane's top edge the turn's first message lands: the standard gap, plus
   * room for the list's sticky date header when it is showing — it pins to this scroller's
   * top and would otherwise sit on the message's first line.
   */
  private turnTopClearance(container: HTMLElement): number {
    const stickyHeader = container.querySelector<HTMLElement>('.sticky-date-header');
    if (!stickyHeader || !stickyHeader.offsetParent) {
      return ConversationChatAreaComponent.TURN_TOP_GAP_PX;
    }
    // The header's CSS inset (`top: 12px`), NOT `offsetTop`: on a pinned sticky element
    // `offsetTop` reports the used position, which tracks the scroll offset.
    const inset = parseFloat(getComputedStyle(stickyHeader).top) || 0;
    return ConversationChatAreaComponent.TURN_TOP_GAP_PX + stickyHeader.offsetHeight + inset;
  }

  /** An element's top edge in the scroller's content coordinates — what scrollTop counts in. */
  private offsetWithinScroller(el: HTMLElement, container: HTMLElement): number {
    return el.getBoundingClientRect().top - container.getBoundingClientRect().top + container.scrollTop;
  }

  private clearTurnTracking(): void {
    this.currentTurnStartMessageId = null;
    this.streamAnchor = null;
    this.streamPin = null;
    this.bottomFollowSuppressedUntil = 0;
    this.cancelPendingLanding();
  }

  /**
   * Detect and reconcile agent run states against conversation detail statuses.
   * Called after loading a conversation to handle two scenarios:
   *
   * 1. **In-progress catch-up**: If an agent completed between page refresh and
   *    WebSocket reconnection, the completion PubSub event is lost. We catch this
   *    by comparing message status against the agent run status from the database.
   *
   * 2. **Stale error correction**: If the client previously marked a conversation
   *    detail as 'Error' (e.g., due to WebSocket timeout) but the server actually
   *    completed successfully, we detect the mismatch and correct it. This prevents
   *    the race condition where the client overwrites a server-completed record.
   */
  /**
   * Re-read the agent-run rows backing this conversation's in-progress messages, refreshing
   * {@link AgentRunsByDetailId} in place.
   *
   * REQUIRED BEFORE ANY ON-DEMAND RECONCILE. {@link reconnectInProgressRuns} compares against
   * the in-memory map and never reloads it; on the conversation-load path that is safe only
   * because `loadPeripheralData` ran moments earlier off a fresh fetch. Invoked from a socket
   * reconnect or a tab regaining focus there has been no such fetch, so the map still holds the
   * stale `Running` status the outage froze it at — and the reconcile silently finds nothing to
   * do, which is indistinguishable from working (MJ #4222).
   *
   * Deliberately narrow in rows: only the in-progress details, with `BypassCache` because the
   * server wrote these rows through a different provider. Cheaper than
   * `windowStore.RefreshLatest()`, and cheap enough to run on every trigger. Full entity rows are
   * read, not a few fields: each row replaces the run object the message renders from and that the
   * completion path reloads, so a partial row would blank the run's duration, tokens and cost.
   */
  private async refreshAgentRunsForInProgress(conversationId: string, loadToken: number): Promise<void> {
    const viewToken = this.viewReloadToken;
    const inProgressIds = this.messages
      .filter(m => m.Status === 'In-Progress' && m.Role === 'AI' && m.ID)
      .map(m => m.ID);

    if (inProgressIds.length === 0) {
      return;
    }

    const quoted = inProgressIds.map(id => `'${id}'`).join(',');
    const rv = RunView.FromMetadataProvider(this.ProviderToUse);
    const result = await rv.RunView<MJAIAgentRunEntityExtended>({
      EntityName: 'MJ: AI Agent Runs',
      ExtraFilter: `ConversationDetailID IN (${quoted})`,
      OrderBy: '__mj_CreatedAt DESC',
      ResultType: 'entity_object',
      BypassCache: true
    }, this.currentUser);

    if (!result.Success || viewToken !== this.viewReloadToken || !this.isActiveConversationLoad(conversationId, loadToken)) {
      return;
    }

    // Select the preferred root primary orchestrating run per detail in THIS pass
    // (prioritizing ParentRunID == null and ContinuationDepth == 0 over continuation
    // synthesis runs, and newest __mj_CreatedAt among ties so retried messages use their latest run).
    const chosenByDetailId = new Map<string, MJAIAgentRunEntityExtended>();
    const refreshedRunIds: string[] = [];
    for (const run of result.Results || []) {
      const detailId = run.ConversationDetailID;
      if (!detailId) {
        continue;
      }
      const existing = chosenByDetailId.get(detailId);
      if (ShouldReplaceDetailAgentRun(existing, run)) {
        chosenByDetailId.set(detailId, run);
      }
    }
    for (const [detailId, run] of chosenByDetailId.entries()) {
      this.AgentRunsByDetailId.set(detailId, run);
      if (run.ID) {
        refreshedRunIds.push(run.ID);
      }
    }
    // New map reference so OnPush children re-read it.
    this.AgentRunsByDetailId = new Map(this.AgentRunsByDetailId);
    await this.loadHandoffStepsForRunIds(refreshedRunIds, conversationId, loadToken);
  }

  /**
   * Reconcile in-progress messages against durable server state, on demand.
   *
   * This is the recovery path for the case the five close-event-driven mechanisms all miss: a
   * completion published while the client's transport was silently dead. Tier 0 makes the socket
   * close; this is what recovers the event that was dropped while it was down.
   *
   * Only one pass runs at a time. A request that arrives during a pass shares it and schedules one
   * follow-up pass, so every caller resolves after a pass that started after its request.
   *
   * @param reason What prompted it — carried only for logging.
   */
  public async ReconcileNow(reason: string): Promise<void> {
    if (ConversationChatAreaComponent.TRANSPORT_RECONNECT_REASONS.includes(reason)) {
      this.reconcileWindowRefreshPending = true;
    }
    if (this.reconcileInFlight) {
      this.reconcileRerunReason = reason;
      return this.reconcileInFlight;
    }
    this.reconcileInFlight = this.runReconcilePasses(reason);
    return this.reconcileInFlight;
  }

  /** Runs passes until no caller has asked for another. Clears the in-flight marker on exit. */
  private async runReconcilePasses(reason: string): Promise<void> {
    try {
      let next: string | null = reason;
      while (next) {
        this.reconcileRerunReason = null;
        await this.reconcileOnce(next);
        next = this.reconcileRerunReason;
      }
    } finally {
      this.reconcileInFlight = null;
    }
  }

  /**
   * Supervisor reasons that mean the transport itself was down, so anything published meanwhile
   * was dropped. Only these pay for {@link refreshNewestWindow}; the other triggers
   * (tab-visible, browser-online, message-liveness, completion-for-unloaded-message) keep the
   * narrow run-row refresh alone.
   */
  private static readonly TRANSPORT_RECONNECT_REASONS: readonly string[] = ['socket-reconnected', 'stream-reconnected'];

  /**
   * After a transport reconnect, re-read the newest window page before reconciling, when any AI
   * message is still unsettled.
   *
   * Two things {@link refreshAgentRunsForInProgress} alone does not cover:
   *
   * - **Error-status messages.** {@link correctStaleErrorMessages} can repair a message the client
   *   marked Error while the server went on to complete the run — but only against a fresh run
   *   row, and the narrow refresh reads runs for In-Progress messages only. Rebuilding the
   *   peripherals from the refreshed window gives it current runs for every message in view.
   * - **Rows written while the socket was down.** Their events were dropped, so only a re-read
   *   brings them into the window.
   *
   * Newest page only, the same choice the poll-completion path makes: a full-history refresh
   * would replace the loaded window with every row. Only called when
   * {@link hasUnsettledAgentReplies} is true, so a quiet conversation costs one array scan.
   *
   * @returns false when the conversation changed underneath, so the caller abandons the pass.
   */
  private async refreshNewestWindow(
    conversationId: string,
    loadToken: number,
    viewToken = this.viewReloadToken
  ): Promise<boolean> {
    await this.windowStore.RefreshLatest(this.currentUser);
    if (viewToken !== this.viewReloadToken || !this.isActiveConversationLoad(conversationId, loadToken)) {
      return false;
    }

    const refreshed = this.windowStore.GetSnapshot();
    this.messages = refreshed.Details;
    // loadPeripheralData short-circuits when it has already run for this conversation; clearing
    // the marker is what lets it rebuild the run map from the fresh window.
    this.lastLoadedConversationId = null;
    await this.loadPeripheralData(conversationId, refreshed, loadToken);
    return viewToken === this.viewReloadToken && this.isActiveConversationLoad(conversationId, loadToken);
  }

  /** Whether any agent reply is still In-Progress, or is Error and may have completed server-side. */
  private hasUnsettledAgentReplies(): boolean {
    return (this.messages ?? []).some(
      m => m.Role === 'AI' && (m.Status === 'In-Progress' || m.Status === 'Error')
    );
  }

  /** One reconcile pass over the in-progress messages of the active conversation. */
  private async reconcileOnce(reason: string): Promise<void> {
    const conversationId = this.conversationId;
    if (!conversationId || !this.currentUser) {
      return;
    }

    // READ the token, never `++` it. `conversationLoadToken` is a CANCELLATION token: every
    // in-flight conversation load checks it and bails when it changes, so incrementing here
    // would abort a load already running rather than merely tagging this work.
    const loadToken = this.conversationLoadToken;
    const viewToken = this.viewReloadToken;

    LogStatusEx({ message: `🔁 Reconciling in-progress runs (${reason})`, verboseOnly: true });
    try {
      if (this.reconcileWindowRefreshPending) {
        this.reconcileWindowRefreshPending = false;
        // Decided synchronously so a pass with nothing unsettled adds no await to next's path.
        if (this.hasUnsettledAgentReplies()) {
          const stillActive = await this.refreshNewestWindow(conversationId, loadToken, viewToken);
          if (!stillActive) {
            return;
          }
        }
      }
      await this.refreshAgentRunsForInProgress(conversationId, loadToken);
      if (viewToken !== this.viewReloadToken || !this.isActiveConversationLoad(conversationId, loadToken)) {
        return;
      }
      await this.detectAndReconcileAgentRuns(conversationId, loadToken);
    } catch (error) {
      // Recovery is best-effort: a failed reconcile must never surface as a user-facing error,
      // and the next trigger will try again.
      console.error('[ConversationChatArea] Reconciliation failed:', error);
    }
  }

  /**
   * Ask the durable read model whether a message we still show as in-progress has in fact finished.
   *
   * The last gap in the recovery chain. Everything else here reads `MJ: AI Agent Runs` through the
   * client's own provider; when that returns nothing the message simply waits. The tail query reads
   * the same truth server-side from a cursor, reports the conversation detail's own status, and runs
   * over HTTP — so it answers while the WebSocket is still down, which is the whole point.
   *
   * Completion is routed through the existing {@link handleMessageCompletion}, never written here:
   * four writers already move a message out of In-Progress and a fifth would race them.
   *
   * @returns true when the message was completed from durable state.
   */
  private async tryRecoverFromTail(
    message: MJConversationDetailEntity,
    conversationId: string,
    loadToken: number
  ): Promise<boolean> {
    const viewToken = this.viewReloadToken;
    const tail = ConversationsRuntime.Instance.Tail;
    const result = await tail.Tail(message.ID);

    if (viewToken !== this.viewReloadToken || !this.isActiveConversationLoad(conversationId, loadToken)) {
      return false;
    }
    if (!result.Success) {
      // An older server has no tail query, and a new client then gets a failure on every call.
      // Decide from the run list instead, as the client did before the tail existed.
      return this.recoverFromRunList(message, conversationId, loadToken);
    }

    // `IsInFlight` false means the server considers the run finished. A terminal `DetailStatus`
    // with no run at all covers the case where the detail was completed by something other than an
    // agent run. Either way the message must stop spinning.
    const detailIsTerminal = result.DetailStatus === 'Complete' || result.DetailStatus === 'Error';
    const runIsTerminal = result.RunID != null && !result.IsInFlight;

    if (!runIsTerminal && !detailIsTerminal) {
      return false;
    }

    // A terminal run beside a detail the server still reports as open is the orphan window, which
    // the server-side reconciler closes after its grace period. `handleMessageCompletion` re-reads
    // the detail rather than writing it, so completing here cannot settle the message; it would
    // reload the whole conversation on every trigger and leave it spinning regardless. Keep the
    // cursor and wait for the row to close.
    if (!detailIsTerminal && result.DetailStatus === 'In-Progress') {
      LogStatusEx({
        message: `📼 Tail reports run ${result.RunID} finished but detail ${message.ID} is still open — leaving it to the reconciler`,
        verboseOnly: true
      });
      return false;
    }

    LogStatusEx({
      message: `📼 Tail reports message ${message.ID} finished (run ${result.RunID ?? 'none'}, status ${result.RunStatus ?? result.DetailStatus}) — completing`,
      verboseOnly: true
    });
    await this.handleMessageCompletion(message, result.RunID ?? '', conversationId, loadToken);
    // The message is terminal, so its cursor will never advance again.
    tail.Forget(message.ID);
    return true;
  }

  /**
   * Complete a message from the run list alone. Used only when the tail call fails.
   *
   * Less precise than the tail: it cannot see the conversation detail's own status, so during the
   * orphan window it reloads the message without settling it. That was the behavior before the
   * tail existed, and it is better than leaving a finished message spinning.
   *
   * @returns true when the message was completed.
   */
  private async recoverFromRunList(
    message: MJConversationDetailEntity,
    conversationId: string,
    loadToken: number
  ): Promise<boolean> {
    const run = this.AgentRunsByDetailId.get(message.ID);
    if (!run || !RUN_LIST_TERMINAL_STATUSES.includes(run.Status)) {
      return false;
    }
    LogStatusEx({
      message: `📼 Tail unavailable; run ${run.ID} (${run.Status}) for message ${message.ID} is finished — completing from the run list`,
      verboseOnly: true
    });
    await this.handleMessageCompletion(message, run.ID, conversationId, loadToken);
    return true;
  }

  private async detectAndReconcileAgentRuns(conversationId: string, loadToken: number): Promise<void> {
    const viewToken = this.viewReloadToken;
    if (!this.isActiveConversationLoad(conversationId, loadToken)) {
      return;
    }
    await this.reconnectInProgressRuns(conversationId, loadToken);
    if (viewToken !== this.viewReloadToken || !this.isActiveConversationLoad(conversationId, loadToken)) {
      return;
    }
    await this.correctStaleErrorMessages(conversationId, loadToken);
  }

  /**
   * Reconnect to in-progress agent runs whose completion events were missed.
   */
  private async reconnectInProgressRuns(conversationId: string, loadToken: number): Promise<void> {
    const viewToken = this.viewReloadToken;
    // An ID whose row settled while its completion was missed would never be found by the scan below.
    this.dropSettledFromInFlight();
    const inProgressMessages = this.messages.filter(
      m => m.Status === 'In-Progress' && m.Role === 'AI'
    );

    if (inProgressMessages.length === 0) {
      return;
    }

    LogStatusEx({message: `🔄 Found ${inProgressMessages.length} in-progress messages, checking status...`, verboseOnly: true});

    for (const message of inProgressMessages) {
      if (viewToken !== this.viewReloadToken || !this.isActiveConversationLoad(conversationId, loadToken)) {
        return;
      }
      const agentRun = this.AgentRunsByDetailId.get(message.ID);

      // Ask durable state for every in-progress message, whatever the run map says. The run is not
      // the only thing that decides a message: the tail reports the conversation detail's own
      // status, which the run map does not carry at all. A finished run beside a detail that is
      // still open is the orphan window, and completing from the run alone would reload the whole
      // conversation on every trigger while the message kept spinning. The tail leaves that case
      // to the server-side reconciler, and completes a detail that was closed by anything.
      const recovered = await this.tryRecoverFromTail(message, conversationId, loadToken);
      if (!recovered) {
        LogStatusEx({
          message: agentRun
            ? `🔌 Agent run ${agentRun.ID} (${agentRun.Status}) for message ${message.ID}; durable state does not show the message finished`
            : `⏳ No agent run found for in-progress message ${message.ID}, waiting for server...`,
          verboseOnly: true
        });
      }
    }
  }

  /**
   * Detect conversation details marked as 'Error' by the client whose corresponding
   * agent run actually completed successfully on the server. This corrects the race
   * condition where the client overwrote a server-completed record with an error status.
   */
  private async correctStaleErrorMessages(conversationId: string, loadToken: number): Promise<void> {
    const viewToken = this.viewReloadToken;
    const errorMessages = this.messages.filter(
      m => m.Status === 'Error' && m.Role === 'AI'
    );

    if (errorMessages.length === 0) {
      return;
    }

    for (const message of errorMessages) {
      if (viewToken !== this.viewReloadToken || !this.isActiveConversationLoad(conversationId, loadToken)) {
        return;
      }
      const agentRun = this.AgentRunsByDetailId.get(message.ID);
      if (agentRun && agentRun.Status === 'Completed') {
        LogStatusEx({message: `🔧 Correcting stale error: message ${message.ID} shows Error but agent run ${agentRun.ID} completed successfully`, verboseOnly: true});
        await this.handleMessageCompletion(message, agentRun.ID, conversationId, loadToken);
      }
    }
  }

  /**
   * Handle pending artifact navigation from collection
   * Opens the artifact and scrolls to the message containing it
   */
  private async handlePendingArtifactNavigation(): Promise<void> {
    if (!this.PendingArtifactId) {
      return; // No pending navigation
    }
    const pendingTargetConversationId = this.PendingArtifactConversationId ?? this.ConversationId;
    if (!this.PendingArtifactId || !this.isActiveConversation(pendingTargetConversationId)) {
      return;
    }

    console.log('📦 Processing pending artifact navigation:', this.PendingArtifactId, 'v' + this.PendingArtifactVersionNumber);

    // Capture values before emitting consumed event
    const artifactIdToOpen = this.PendingArtifactId;
    const versionNumberToOpen = this.PendingArtifactVersionNumber;
    const conversationId = this.ConversationId;

    // Notify parent that we consumed the pending artifact
    this.PendingArtifactConsumed.emit();

    // Find the message containing this artifact version
    let messageIdWithArtifact: string | null = null;
    let resolvedVersionId: string | undefined;

    for (const [detailId, artifactList] of this.ArtifactsByDetailId.entries()) {
      for (const artifactInfo of artifactList) {
        if (UUIDsEqual(artifactInfo.artifactId, artifactIdToOpen)) {
          // Found the artifact - check if version matches (if specified)
          if (versionNumberToOpen == null || artifactInfo.versionNumber === versionNumberToOpen) {
            messageIdWithArtifact = detailId;
            if (versionNumberToOpen != null) {
              resolvedVersionId = artifactInfo.artifactVersionId;
            }
            console.log('✅ Found artifact in message:', detailId);
            break;
          }
        }
      }
      if (messageIdWithArtifact) break;
    }

    if (!messageIdWithArtifact) {
      console.warn('⚠️ Could not find message containing artifact:', artifactIdToOpen);
      return;
    }

    const resolvedVersionNumber = versionNumberToOpen ?? undefined;
    if (!this.emitBeforeArtifactPanelOpen(artifactIdToOpen, resolvedVersionNumber, resolvedVersionId)) {
      this.scrollToMessage(messageIdWithArtifact);
      return;
    }

    // Open the artifact panel
    this.artifactSelectionEpoch++;
    this.SelectedArtifactId = artifactIdToOpen;
    this.SelectedVersionNumber = resolvedVersionNumber;
    this.ShowArtifactPanel = true;
    this.AfterArtifactPanelOpen?.emit(
      new AfterArtifactPanelOpenEventArgs(artifactIdToOpen, resolvedVersionNumber, resolvedVersionId)
    );

    // Load permissions for the artifact
    await this.loadArtifactPermissions(artifactIdToOpen, conversationId, artifactIdToOpen);
    if (!this.isActiveConversation(conversationId) || !UUIDsEqual(this.SelectedArtifactId, artifactIdToOpen)) {
      return;
    }
    this.cdr.detectChanges();

    // Scroll to the message
    this.scrollToMessage(messageIdWithArtifact);

    console.log('✅ Opened artifact and scrolled to message:', messageIdWithArtifact);
  }

  /**
   * Scroll to a specific message in the conversation
   * @param messageId The conversation detail ID to scroll to
   */
  private scrollToMessage(messageId: string): void {
    // Wait for DOM to update, then scroll
    setTimeout(() => {
      if (this.scrollToMessageOrThreadRoot(messageId)) {
        return;
      }
      const messageElement = document.querySelector(`[data-message-id="${messageId}"]`);
      if (messageElement) {
        messageElement.scrollIntoView({ behavior: 'smooth', block: 'center' });
        console.log('📍 Scrolled to message:', messageId);
      } else {
        console.warn('⚠️ Message element not found for ID:', messageId);
      }
    }, 300); // Give time for artifact panel to open and DOM to render
  }

  /**
   * Handle intent check started - show temporary "Analyzing intent..." message
   */
  async OnIntentCheckStarted(event: {conversationId: string}): Promise<void> {
    // Guard: ignore intent-check UI from a background conversation's input after a swap,
    // so the "Analyzing..." placeholder isn't injected into the displayed conversation.
    if (!this.isActiveConversation(event.conversationId)) {
      return;
    }
    const md = this.ProviderToUse;
    const tempMessage = await md.GetEntityObject<MJConversationDetailEntity>('MJ: Conversation Details', this.CurrentUser);

    // Create a temporary message that looks like an AI response in-progress
    tempMessage.Message = '🔍 Analyzing your request to determine the best agent...';
    tempMessage.Role = 'AI';
    tempMessage.Status = 'In-Progress';
    // Set created date using LoadFromData to bypass read-only protection. The open view's branch
    // makes a fork view draw the row as one of the fork's own rows.
    tempMessage.LoadFromData({
      Message: tempMessage.Message,
      Role: tempMessage.Role,
      Status: tempMessage.Status,
      BranchID: this.OpenViewBranchId,
      __mj_CreatedAt: new Date()
    });
    // No ID means it's temporary (won't be saved)

    this.intentCheckMessage = tempMessage;
    this.messages = [...this.messages, tempMessage];
    this.followTranscript('new', tempMessage);
    this.cdr.detectChanges();
  }

  /** @deprecated Use {@link OnIntentCheckStarted}. */
  async onIntentCheckStarted(event: {conversationId: string}): Promise<void> {
    return this.OnIntentCheckStarted(event);
  }

  /**
   * Handle intent check completed - remove temporary message
   */
  OnIntentCheckCompleted(event: {conversationId: string}): void {
    // Guard (symmetric with onIntentCheckStarted): ignore a background conversation's
    // intent-check completion after a swap. Without this, a late completion from the
    // conversation the user just left would remove the ACTIVE conversation's own
    // "Analyzing..." placeholder (intentCheckMessage is a single shared field).
    if (!this.isActiveConversation(event.conversationId)) {
      return;
    }
    if (this.intentCheckMessage) {
      // Remove the temporary intent check message
      this.messages = this.messages.filter(m => m !== this.intentCheckMessage);
      this.intentCheckMessage = null;
      this.cdr.detectChanges();
    }
  }

  /** @deprecated Use {@link OnIntentCheckCompleted}. */
  onIntentCheckCompleted(event: {conversationId: string}): void {
    return this.OnIntentCheckCompleted(event);
  }
}
