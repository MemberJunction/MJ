/**
 * L1 Vanilla DOM Controller #2: `MJInboxThreadDetailController`.
 * Renders thread header, provenance, connected record inspector, message turns (with strict sandboxed HTML
 * + inline T0 entity buttons), busy-chat collapse toggle, and mounts MJ's universal L0/L1
 * `MJRecordPreviewPopoverController` (`@memberjunction/record-preview-core/dom`) via
 * {@link InboxRecordPreviewHost}.
 */

import { ResolveInboxMentionDecoration } from '../engines/semantic-mention-decoration.engine.js';
import { ResolveInboxMentionRanges } from '../engines/semantic-mention-ranges.engine.js';
import { ApplyInboxTargetFeedback, BeginInboxMentionFeedback, IsInboxFeedbackSibling, type InboxMentionFeedback } from '../engines/semantic-mention-feedback.engine.js';
import { CreateSemanticMentionTrigger, PatchInboxMentionTriggers } from './semantic-mention-trigger.js';
import { SendSemanticFrameFeedback } from './semantic-email-frame-bridge.js';
import {
  IsChannelThreadedModel,
  IsChatConversationModel,
  ResolveThreadCapabilities,
} from '../engines/channel-capabilities.engine.js';
import { ResolveThreadChannelContext } from '../engines/channel-context.engine.js';
import {
  BuildInboxClientOpenContextFromThread,
  ResolveInboxClientOpenTarget,
  ResolvePrimaryInboxClientOpenUrl,
  ValidateSafeInboxClientOpenUrl,
  type InboxClientOpenTarget,
} from '../engines/client-open.engine.js';
import {
  BuildSafeImageDataUrl,
  ClassifyAttachmentForPreview,
  DEFAULT_AUTO_HYDRATE_VIDEO_BYTES,
  DEFAULT_MAX_CLIENT_IMAGE_THUMBNAIL_BYTES,
  DEFAULT_MAX_INLINE_AUDIO_BYTES,
  DEFAULT_MAX_INLINE_VIDEO_BYTES,
  InferAttachmentMimeType,
  InferAttachmentSourceLabel,
  IsAttachmentThumbnailEligible,
  IsSafeRasterImageMime,
  ResolveAttachmentFileTypeBadge,
  ValidateSafeHttpsUrl,
} from '../engines/attachment-preview.engine.js';
import {
  InboxMediaObjectUrlCache,
  InboxMediaPlaybackCoordinator,
} from '../engines/media-attachment-cache.engine.js';
import { HasVisibleHtmlContent } from '../engines/message-format.engine.js';
import { BuildInboxMessageProvenance } from '../engines/agent-inbox-provenance.engine.js';
import {
  CoalesceInboxConnectedRecords,
  CollectInboxRecordLinks,
  InboxRecordKey,
  SelectInboxRelatedMentions,
  type InboxCoalescedConnectedRecord,
} from '../engines/connected-records.engine.js';
import {
  CHAT_LOAD_EARLIER_PAGE_SIZE,
  DEFAULT_CHAT_INITIAL_VISIBLE_COUNT,
  IsChatMessageFromSelf,
} from '../engines/chat-stream.engine.js';
import {
  ComputeInboxMessageFingerprint,
  ComputeInboxThreadDetailFingerprint,
} from '../engines/fingerprint.engine.js';
import { IsChatChannelThread, IsUuidIdentifier } from '../engines/compose-reply.engine.js';
import {
  BuildSafeInlineImageDataUrl,
  EvaluateEmailImagePolicy,
  ExtractCidReferences,
  NormalizeContentId,
} from '../engines/email-html.engine.js';
import { SplitHtmlQuotedHistory } from '../engines/email-quote.engine.js';
import {
  ApplyOptimisticReactionToggle,
  NormalizeReactionEmoji,
} from '../engines/reactions.engine.js';
import {
  ApplyOptimisticMeetingRsvp,
  MapRsvpActionToResponseStatus,
  ShouldCheckMeetingInviteConflicts,
} from '../engines/meeting-invite.engine.js';
import { RenderChannelThreadView } from './channel-thread-renderer.js';
import { RenderChatStreamList } from './chat-stream-renderer.js';
import {
  DefaultInboxProviderRendererRegistry,
  NormalizeProviderDetailRenderResult,
  type InboxProviderDetailRenderer,
  type InboxProviderRendererRegistry,
} from './provider-renderer-registry.js';
import { InboxConnectedRecords } from './connected-records.js';
import {
  DecideSurface,
  IsRealInboxMessage,
  DEFAULT_BUSY_CHAT_COLLAPSE_THRESHOLD,
  GetLatestRealInboxMessage,
  ResolveThreadDisplaySenderName,
} from '../engines/stream-state.engine.js';
import {
  AfterLinkFeedbackEventArgs,
  AfterThreadActionEventArgs,
  BeforeLinkFeedbackEventArgs,
  BeforeThreadActionEventArgs,
  RecordOpenRequestedEventArgs,
} from '../events/inbox-events.js';
import type {
  InboxAttachmentContentResult,
  InboxAttachmentModel,
  InboxChannelTypeModel,
  InboxConfirmSenderCandidateRequest,
  InboxConfirmSenderCandidateResult,
  InboxCrossSystemDiscrepancyModel,
  InboxEntityLinkModel,
  InboxExecuteMessageActionResult,
  InboxSenderDisambiguationModel,
  InboxSenderFactStripModel,
  InboxExecuteProviderActionRequest,
  InboxExecuteProviderActionResult,
  InboxExplainThreadTriageResult,
  InboxHovercardModel,
  InboxHtmlEmailCanvasMode,
  InboxLinkFeedbackKind,
  InboxListMessageActionsResult,
  InboxMessageActionOfferModel,
  InboxMeetingInviteModel,
  InboxMeetingRsvpAction,
  InboxMessageModel,
  InboxMessageReactionModel,
  InboxParticipantModel,
  InboxRecommendedActionModel,
  InboxRecordPreviewSaveRequest,
  InboxRecordPreviewSaveResult,
  InboxRespondToMeetingInviteRequest,
  InboxRespondToMeetingInviteResult,
  InboxSetThreadTagsRequest,
  InboxSetThreadTagsResult,
  InboxThreadActionKind,
  InboxThreadModel,
  InboxThreadViewMode,
  InboxToggleReactionRequest,
  InboxToggleReactionResult,
  InboxTriageFollowUpModel,
  InboxTriageProvenanceModel,
  InboxTriageThreadResult,
} from '../types/inbox-models.js';
import {
  AttachLazyAvatarPhoto,
  BuildThreadAvatarElement,
  ClearEl,
  CreateBtn,
  CreateEl,
  CreateSandboxedHtmlFrame,
  CreateVendorChannelIcon,
  ExtractInitials,
  FormatAttachmentSize,
  FormatCleanQuotedText,
  FormatDiscrepancyConflictCountLabel,
  FormatDiscrepancyFieldNoteLabel,
  CreateInboxIconButton,
  FormatFriendlyThreadSourceLabel,
  FormatShortTime,
  InboxDomListenerBag,
  InboxIdsEqual,
  IsDocumentDarkTheme,
  IsEditableDomTarget,
  ResolveAvatarToneIndex,
  ResolveSafeThreadIconUrl,
  ResolveVendorIconKind,
  SanitizeEmailHtml,
  SplitPlainTextBodySegments,
} from './dom-helpers.js';
import { MJInboxAttachmentPreviewModalController } from './attachment-preview-modal.controller.js';
import {
  BuildInlineAudioAttachmentTile,
  BuildInlineVideoAttachmentTile,
  BuildVerifiedMediaPlaybackUrl,
  BuildVerifiedRasterThumbnailUrl,
  EstimateBase64ByteLength,
} from './media-attachment-tile.js';

/**
 * Maximum concurrent lazy attachment thumbnail/media fetches per detail controller so long threads
 * with many visible attachments never saturate browser connection pools or MJAPI.
 */
const MAX_CONCURRENT_MEDIA_HYDRATIONS = 4;
import { MJInboxMessageActionPopoverController } from './message-action-popover.controller.js';
import {
  AppendProviderQuickReactionButtons,
  BuildMessageReactionsBar,
} from './reaction-bar.js';
import { MJInboxEmojiPickerController } from './emoji-picker.controller.js';
import { MJInboxReactionHovercardController } from './reaction-hovercard.controller.js';
import { MJInboxPersonHovercardController } from './person-hovercard.controller.js';
import {
  BuildInboxPersonSeed,
  type InboxPersonIdentitySeed,
  type InboxPersonProfileModel,
} from '../engines/person-hovercard.engine.js';
import { BuildMeetingInviteCard } from './meeting-invite-card.js';
import type { CalendarConflictCheckResult, CalendarSuggestedTimeSlot } from '@memberjunction/calendar-core';
import { InboxRecordPreviewHost, type InboxLinkFeedbackExecutionResult } from './record-preview-host.js';

/** Configuration passed into {@link MJInboxThreadDetailController}. */
export interface InboxThreadDetailControllerOptions {
  Thread: InboxThreadModel | null;
  /** True while the selected thread's messages are loading over the network (never set for cached threads). */
  LoadingThread?: boolean;
  /** Optional authenticated user ID used to match the viewer accurately in reaction hover cards. */
  CurrentUserID?: string | null;
  CurrentUserAddress?: string | null;
  AccountAddress?: string | null;
  /** When viewing an Agent-owned inbox, display name of the owning AI Agent for provenance badges. */
  AgentAccountName?: string | null;
  /** Connected channel type metadata for provider-capability-driven rendering. */
  ChannelTypes?: ReadonlyArray<InboxChannelTypeModel>;
  /** Known tag names across workspace threads/categories powering instant search in the tag picker popover. */
  AvailableTags?: ReadonlyArray<string>;
  /** Org/internal email domains eligible for automatic external-image loading (unless forwarded). */
  InternalDomains?: ReadonlyArray<string>;
  /** User-saved trusted email senders/domains eligible for automatic external-image loading (unless forwarded). */
  TrustedImageSenders?: ReadonlyArray<string>;
  /** Persists a sender email into the user's trusted remote-image senders list (`UserInfoEngine`). */
  OnTrustImageSender?: (senderAddress: string) => void;
  /** Invoked when the user right-clicks a message card or chat bubble. */
  OnMessageContextMenu?: (
    thread: InboxThreadModel,
    message: InboxMessageModel,
    event: MouseEvent,
  ) => void;
  ThreadViewMode?: InboxThreadViewMode;
  HtmlEmailCanvasMode?: InboxHtmlEmailCanvasMode;
  OnThreadViewModeChange?: (mode: InboxThreadViewMode) => void;
  InspectorHost?: HTMLElement;
  InspectorCollapsed?: boolean;
  OnInspectorToggle?: (collapsed: boolean) => void;
  BusyChatCollapseThreshold?: number;
  OnBeforeThreadAction?: (args: BeforeThreadActionEventArgs) => void;
  OnAfterThreadAction?: (args: AfterThreadActionEventArgs) => void;
  OnThreadAction?: (threadID: string, action: InboxThreadActionKind) => Promise<boolean> | boolean;
  /** Optional unified action dispatcher supplied by workspace controller so button & keyboard paths are identical. */
  OnExecuteThreadAction?: (threadID: string, action: InboxThreadActionKind) => Promise<void> | void;
  /** Optional callback notified when the user explicitly activates interactive content inside a sandboxed email body (e.g. an inline entity mention). */
  OnDetailInteraction?: (threadID: string) => void;
  OnRetryHydrateThread?: (threadID: string) => Promise<void> | void;
  OnOpenAttachModal?: (thread: InboxThreadModel) => void;
  /** Opens the Cross-App Link-to-Project modal for the active thread. */
  OnLinkThreadToProject?: (thread: InboxThreadModel) => void;
  /** Opens the clicked Cross-App Project record or hub. */
  OnOpenProject?: (projectID: string) => void;
  /** Optional override invoked when the user clicks "Open in <Provider>" (native app or browser). */
  OnOpenInClient?: (
    target: InboxClientOpenTarget,
    url: string,
    mode: 'native' | 'web',
  ) => Promise<void> | void;
  /** Optional 1-click user-initiated AI Triage callback (`Inbox.TriageThread`). */
  OnTriageThread?: (threadID: string) => Promise<InboxTriageThreadResult>;
  /** Optional $0 instant triage provenance explanation callback (`Inbox.ExplainThreadTriage`). */
  OnExplainThreadTriage?: (threadID: string) => Promise<InboxExplainThreadTriageResult>;
  /** Optional principal-scoped provider action execution callback (`Inbox.ExecuteProviderAction`). */
  OnExecuteProviderAction?: (
    request: InboxExecuteProviderActionRequest,
  ) => Promise<InboxExecuteProviderActionResult>;
  /** Optional callback opening the Inbox Settings drawer to the AI & Categories / Workflows tab. */
  OnOpenTriageSettings?: () => void;
  /** Optional native thread tag add/remove/replace callback (`Inbox.SetThreadTags`, mirroring to source when enabled). */
  OnSetThreadTags?: (request: InboxSetThreadTagsRequest) => Promise<InboxSetThreadTagsResult>;
  /** Optional callback fetching attachment bytes on demand (`Inbox.GetAttachmentContent`). */
  OnGetAttachmentContent?: (
    messageID: string,
    attachmentID: string,
  ) => Promise<InboxAttachmentContentResult>;
  /** Optional callback fetching a lightweight attachment page-1 thumbnail image (`Inbox.GetAttachmentContent` with `Variant: 'thumbnail'`). */
  OnGetAttachmentThumbnail?: (
    messageID: string,
    attachmentID: string,
  ) => Promise<InboxAttachmentContentResult>;
  /** Lowercase `messageID:attachmentID` key currently open in the side-by-side Document Preview Pane. */
  ActivePreviewAttachmentKey?: string | null;
  /** Optional host callback opening the shared L1 Attachment Preview Pane/Modal when an attachment card is clicked. */
  OnPreviewAttachment?: (message: InboxMessageModel, attachment: InboxAttachmentModel) => void;
  /** Optional shared media playback coordinator so inline players pause when Preview Pane opens. */
  PlaybackCoordinator?: InboxMediaPlaybackCoordinator;
  /** Invoked when the user clicks inline Undo on a Queued message's status banner. */
  OnCancelQueuedMessage?: (messageID: string) => Promise<void> | void;
  /** Message IDs currently cancelling in-flight so inline Undo buttons stay disabled cleanly. */
  CancellingOutboxMessageIDs?: ReadonlyArray<string>;
  /** Message IDs whose text was restored into a composer/compose modal via Undo and should stay hidden. */
  HiddenUndoneMessageIDs?: ReadonlyArray<string>;
  /** Invoked when the user clicks Edit on a Cancelled ('Not sent') message card. */
  OnEditCancelledMessage?: (thread: InboxThreadModel, message: InboxMessageModel) => void;
  /** Invoked when the user clicks Discard on a Cancelled ('Not sent') message card. */
  OnDiscardCancelledMessage?: (
    thread: InboxThreadModel,
    message: InboxMessageModel,
  ) => Promise<boolean> | boolean;
  OnOpenSemanticDocumentPreview?: (link: InboxEntityLinkModel, hovercard?: InboxHovercardModel | null) => Promise<boolean> | boolean;
  OnResolveHovercard?: (link: InboxEntityLinkModel) => Promise<InboxHovercardModel>;
  /** Optional host handler persisting inline Quick Edit changes made in the universal record preview card. */
  OnSaveRecordPreview?: (
    request: InboxRecordPreviewSaveRequest,
  ) => Promise<InboxRecordPreviewSaveResult>;
  /** Optional hover intent open delay in ms (defaults to 220ms). */
  PreviewHoverDelayMs?: number;
  /** Optional hover intent close grace period in ms (defaults to 180ms). */
  PreviewCloseDelayMs?: number;
  /** Optional reaction hover card open delay in ms (defaults to 160ms; keyboard focus opens immediately). */
  ReactionHoverDelayMs?: number;
  /** Optional reaction hover card close grace period in ms (defaults to 180ms). */
  ReactionCloseDelayMs?: number;
  /** Optional async person profile + MJ linked records resolver for person hover cards. */
  OnResolvePersonProfile?: (seed: InboxPersonIdentitySeed) => Promise<InboxPersonProfileModel | null>;
  /** Invoked when the user clicks "Compose Email" inside a person hover card. */
  OnComposeToPerson?: (email: string, displayName?: string | null) => void;
  /** Optional person hover card open intent delay in ms (defaults to 280ms). */
  PersonHoverDelayMs?: number;
  /** Optional person hover card close grace period in ms (defaults to 200ms). */
  PersonCloseDelayMs?: number;
  OnBeforeLinkFeedback?: (args: BeforeLinkFeedbackEventArgs) => void;
  OnAfterLinkFeedback?: (args: AfterLinkFeedbackEventArgs) => void;
  OnSubmitLinkFeedback?: (linkID: string, feedback: InboxLinkFeedbackKind) => Promise<boolean> | boolean;
  OnRecordOpenRequested?: (args: RecordOpenRequestedEventArgs) => void;
  /** Toggle an emoji reaction on a message (optimistic UI + server persistence). */
  OnToggleMessageReaction?: (request: InboxToggleReactionRequest) => Promise<InboxToggleReactionResult>;
  /** Recently used reaction emojis persisted per user (MRU order, hydrated via `UserInfoEngine`). */
  RecentReactionEmojis?: ReadonlyArray<string>;
  /** Persists a newly reacted emoji into the user's recently-used strip via `UserInfoEngine`. */
  OnRecordRecentEmoji?: (emoji: string) => void;
  /** Submit a meeting invite RSVP (Accept / Tentative / Decline) with optimistic UI + rollback. */
  OnRespondToMeetingInvite?: (
    request: InboxRespondToMeetingInviteRequest,
  ) => Promise<InboxRespondToMeetingInviteResult>;
  /** Live cross-calendar conflict check for an incoming meeting invite card. */
  OnCheckInviteConflicts?: (
    messageID: string,
  ) => Promise<{ Result?: CalendarConflictCheckResult; CheckedSourceCount: number } | null>;
  /** Triggered when the user clicks "Propose New Time" on a conflicting meeting invite card. */
  OnProposeNewTime?: (message: InboxMessageModel, slots: CalendarSuggestedTimeSlot[]) => void;
  /** Monotonically incremented when calendar data changes so cached invite conflicts re-check cleanly. */
  CalendarDataVersion?: number;
  /** Lazily resolve a cached external user profile avatar URL for `(accountID, userIdentifier)`. */
  OnResolveParticipantAvatar?: (accountID: string, userIdentifier: string) => Promise<string | null>;
  /** Optional callback confirming a candidate in the inline sender disambiguation picker ("Which Maya Chen?"). */
  OnConfirmSenderCandidate?: (
    request: InboxConfirmSenderCandidateRequest,
  ) => Promise<InboxConfirmSenderCandidateResult>;
  /** Optional notification hook surfaced when a reaction toggle fails (e.g. missing ChatMessage.Send). */
  OnNotifyError?: (message: string) => void;
  /** Optional informational toast hook (e.g. copy confirmation in chat stream). */
  OnNotifyInfo?: (message: string) => void;
  /** Optional callback invoked when the user clicks Reply on a chat bubble hover pill. */
  OnReplyToMessage?: (message: InboxMessageModel) => void;
  /** Optional callback invoked when the user clicks Quote on a chat bubble hover pill. */
  OnQuoteMessage?: (message: InboxMessageModel, quoteSnippet: string) => void;
  /** Eligible Axis 5 contextual message actions evaluated server-side for the active thread. */
  MessageActionOffers?: ReadonlyArray<InboxMessageActionOfferModel>;
  /** True while Axis 5 contextual actions are refreshing for the active thread. */
  IsLoadingMessageActions?: boolean;
  /** `OfferID` of a contextual action currently executing (for inline spinner feedback). */
  ExecutingMessageActionOfferID?: string | null;
  /** Optional per-message contextual action discovery (`Inbox.ListMessageActions`) for multi-sender dropdowns. */
  OnListMessageActions?: (
    threadID: string,
    messageID?: string | null,
  ) => Promise<InboxListMessageActionsResult>;
  /** Optional per-provider detail preview renderer override registry (defaults to {@link DefaultInboxProviderRendererRegistry}). */
  ProviderRendererRegistry?: InboxProviderRendererRegistry | null;
  /** Optional workspace callback notified when a custom detail renderer requests hiding/showing the reply composer dock. */
  OnCustomDetailLayoutChange?: (hideComposer: boolean) => void;
  /** Execute an eligible Axis 5 contextual message action offer (1-click or with popover inputs). */
  OnExecuteMessageAction?: (
    threadID: string,
    offer: InboxMessageActionOfferModel,
    messageID?: string | null,
    inputs?: Record<string, unknown>,
  ) => Promise<InboxExecuteMessageActionResult>;
}

/** Standalone L1 Vanilla DOM Thread Detail controller backed by MJ's universal Record Preview popover. */
export class MJInboxThreadDetailController {
  private container: HTMLElement | null = null;
  private contentHostEl: HTMLElement | null = null;
  private readonly records = new InboxConnectedRecords();
  private readonly expandedHistory = new Set<string>();
  private links: InboxEntityLinkModel[] = [];
  private previewHost: InboxRecordPreviewHost | null = null;
  private standaloneAttachmentModal: MJInboxAttachmentPreviewModalController | null = null;
  private standaloneAttachmentModalHost: HTMLElement | null = null;
  private actionPopoverCtrl: MJInboxMessageActionPopoverController | null = null;
  private actionPopoverHost: HTMLElement | null = null;
  private reactionHovercardCtrl: MJInboxReactionHovercardController | null = null;
  private reactionHovercardHost: HTMLElement | null = null;
  private personHovercardCtrl: MJInboxPersonHovercardController | null = null;
  private personHovercardHost: HTMLElement | null = null;
  private emojiPickerCtrl: MJInboxEmojiPickerController | null = null;
  private emojiPickerHost: HTMLElement | null = null;
  private openEmojiPickerAnchorTestId: string | null = null;
  private openMessageActionsMenuId: string | null = null;
  private openOverflowMenuMsgId: string | null = null;
  private headerAttachmentsPopoverOpen = false;
  private openInClientMenuOpen = false;
  private tagPickerOpen = false;
  private tagPickerSearch = '';
  private readonly messageOffersByMsgId = new Map<string, InboxMessageActionOfferModel[]>();
  private readonly loadingMessageOfferKeys = new Set<string>();
  private loadingMessageOffersId: string | null = null;
  private messageOffersCacheSignature = '';
  private messageOffersRequestSeq = 0;
  private options: InboxThreadDetailControllerOptions;
  private readonly listeners = new InboxDomListenerBag();
  private isDestroyed = false;
  private expandedCollapsedThreads = new Set<string>();
  private openQuotedMessageIds = new Set<string>();
  /** Message IDs explicitly toggled by the user to Plain Text when `BodyHTML` is available (HTML is default). */
  private plainTextViewMessageIds = new Set<string>();
  /** Message IDs explicitly toggled by the user to white-paper light canvas while in Dark Mode. */
  private lightCanvasMessageIds = new Set<string>();
  /** Message IDs where the user explicitly clicked "Load images" to permit external `https:` images. */
  private allowedRemoteImagesMessageIds = new Set<string>();
  /** Message IDs where the user opened the raw message inspector via right-click "View Raw". */
  private rawViewMessageIds = new Set<string>();
  /** Message IDs where the user expanded all inline recipient chips via "+N more". */
  private expandedRecipientMessageIds = new Set<string>();
  /** Cached resolved inline `cid:` Content-ID -> safe raster `data:` URL maps per lowercase message ID. */
  private readonly resolvedCidByMessageId = new Map<string, Map<string, string>>();
  /** In-flight inline `cid:` fetches (`msgIdLower::cid`) preventing duplicate requests. */
  private readonly inFlightCidKeys = new Set<string>();
  /** Failed inline `cid:` fetches (`msgIdLower::cid`) preventing infinite retry loops. */
  private readonly failedCidKeys = new Set<string>();
  /** Monotonic generation counter invalidated on thread switch/destroy so stale cid fetches cannot corrupt state. */
  private cidFetchGeneration = 0;
  /** Coalesces multiple inline `cid:` image arrivals into a single detail re-render. */
  private cidRenderScheduled = false;
  /** Bounded LRU object-URL cache for attachment thumbnails & inline media clips with automatic revocation. */
  private readonly mediaUrlCache = new InboxMediaObjectUrlCache({
    RevokeUrl: (url) => {
      if (typeof URL !== 'undefined' && typeof URL.revokeObjectURL === 'function') {
        URL.revokeObjectURL(url);
      }
    },
    IsProtected: (key) => this.getPlaybackCoordinator().ActiveKey === key,
    OnEvict: (key) => {
      this.evictedMediaKeys.add(key);
      if (this.mountedAttachmentCards.has(key) && this.options.Thread?.ID) {
        this.scheduleAttachmentCardPatch(key, this.thumbFetchGeneration, this.options.Thread.ID);
      }
    },
  });
  /** Owned fallback playback coordinator used when the host does not pass a shared workspace coordinator. */
  private readonly ownedPlaybackCoordinator = new InboxMediaPlaybackCoordinator();
  /** Mounted attachment cards keyed by slot key for surgical in-place patching without interrupting sibling media playback. */
  private readonly mountedAttachmentCards = new Map<
    string,
    {
      El: HTMLElement;
      Listeners: InboxDomListenerBag;
      Disposer: (() => void) | null;
      MediaUrl: string | null;
      ContentRevision: string;
      IsActivePreview: boolean;
      Rebuild: () => {
        El: HTMLElement;
        Listeners: InboxDomListenerBag;
        Disposer: (() => void) | null;
        MediaUrl: string | null;
        ContentRevision: string;
        IsActivePreview: boolean;
      };
    }
  >();
  /** Stashed live hydrated media cards preserved across same-thread full Render() (e.g. CID hydration). */
  private preservedMediaSlotsForRender: Map<
    string,
    {
      El: HTMLElement;
      Listeners: InboxDomListenerBag;
      Disposer: (() => void) | null;
      MediaUrl: string | null;
      ContentRevision: string;
      IsActivePreview: boolean;
    }
  > | null = null;
  /** Lazy viewport observer preventing N+1 thumbnail/media fetch storms on long threads. */
  private mediaIntersectionObserver: IntersectionObserver | null = null;
  /** Maps observed tile elements to generation-scoped one-shot lazy hydration callbacks; cleared on disconnect. */
  private readonly observedMediaTriggers = new Map<Element, { Generation: number; Trigger: () => void }>();
  /** In-flight attachment thumbnail fetch keys preventing duplicate requests. */
  private readonly inFlightThumbKeys = new Set<string>();
  /** Thumbnail keys already attempted via automatic lazy hydration (prevents eviction re-fetch loops). */
  private readonly autoHydratedThumbKeys = new Set<string>();
  /** Failed/unavailable attachment thumbnail keys preventing repeated Graph calls on re-render. */
  private readonly failedThumbKeys = new Set<string>();
  /** In-flight inline video/audio media fetch keys. */
  private readonly inFlightMediaKeys = new Set<string>();
  /** Media keys already attempted via automatic lazy hydration (prevents eviction re-fetch loops). */
  private readonly autoHydratedMediaKeys = new Set<string>();
  /** Media/thumb keys evicted by cache pressure so mounted cards transition cleanly to deferred reloadable state. */
  private readonly evictedMediaKeys = new Set<string>();
  /** Media keys that failed browser decoding so embedded bytes are not automatically reconstructed on rebuild. */
  private readonly decodeFailedMediaKeys = new Set<string>();
  /** Last observed attachment content revision per slot key so updated attachments invalidate stale cached blobs. */
  private readonly attachmentRevisionByKey = new Map<string, string>();
  /** Failed inline video/audio media fetch error messages keyed by media key. */
  private readonly failedMediaErrors = new Map<string, string>();
  /** Safe provider ExternalUrls returned by OnGetAttachmentContent for URL-only cloud media references. */
  private readonly resolvedMediaExternalUrls = new Map<string, string>();
  /** Single active delayed-autoplay intent bound to the playback coordinator epoch so newer intents win. */
  private pendingAutoPlay: { Key: string; CoordinatorEpoch: number } | null = null;
  /** Count of running thumbnail/media hydration requests per fetch generation so obsolete threads never starve new ones. */
  private readonly activeMediaHydrationsByGen = new Map<number, number>();
  /** Bounded FIFO queue for lazy thumbnail/media fetches; explicit user clicks jump to front. */
  private readonly pendingMediaHydrationQueue: Array<{
    Key: string;
    Generation: number;
    Run: () => Promise<void>;
  }> = [];
  /** Slot keys queued for coalesced surgical in-place card patching. */
  private readonly pendingCardPatchKeys = new Set<string>();
  /** Monotonic generation counter invalidated on thread switch/destroy so stale fetches are dropped. */
  private thumbFetchGeneration = 0;
  /** Coalesces multiple attachment thumbnail/media arrivals into a single microtask patch pass. */
  private thumbRenderScheduled = false;
  /** Attachment keys (`messageID:attachmentID`) currently downloading bytes from the server. */
  private downloadingAttachmentKeys = new Set<string>();
  private confirmingSenderCandidateKey: string | null = null;
  /** Per-message expand/collapse overrides for multi-message threads (older messages auto-collapse by default). */
  private messageExpandedOverrides = new Map<string, boolean>();
  private triagingThreadIds = new Set<string>();
  private collapsedTriageSummaryThreads = new Set<string>();
  private readonly discardingMessageIds = new Set<string>();
  private participantsPopoverOpen = false;
  private provenancePopoverOpen = false;
  private provenanceLoading = false;
  private explainedThreadResult: InboxExplainThreadTriageResult | null = null;
  private explainRevocationEpoch = 0;
  private executingActionKey: string | null = null;
  private confirmingActionKey: string | null = null;
  private provenanceActionFeedback: { Text: string; IsError: boolean } | null = null;
  private isAddingTag = false;
  private tagInputDraft = '';
  private isSavingTags = false;
  /** Optimistic local overrides for message reactions keyed by lowercase message ID. */
  private readonly optimisticReactionsByMsgId = new Map<string, InboxMessageReactionModel[]>();
  private readonly pendingReactionKeys = new Set<string>();
  /** Inline rollback error notices keyed by lowercase message ID. */
  private readonly reactionErrorByMsgId = new Map<string, string>();
  /** Message ID whose unrestricted "+ more reactions" popover is currently open. */
  private openMoreReactionsMsgId: string | null = null;
  /** Optimistic local overrides for meeting invite RSVP state keyed by lowercase message ID. */
  private readonly optimisticMeetingInviteByMsgId = new Map<
    string,
    { Invite: InboxMeetingInviteModel; BaseFingerprint: string }
  >();
  /** Active in-flight RSVP action keyed by lowercase message ID. */
  private readonly pendingMeetingRsvpByMsgId = new Map<string, InboxMeetingRsvpAction>();
  /** Inline RSVP rollback error notices keyed by lowercase message ID. */
  private readonly meetingRsvpErrorByMsgId = new Map<string, string>();
  /** Polite screen-reader RSVP confirmation notices keyed by lowercase message ID. */
  private readonly meetingRsvpAnnouncementByMsgId = new Map<string, string>();
  /** Message IDs whose collapsible attendee list `<details>` is currently expanded. */
  private readonly expandedMeetingAttendeesMsgIds = new Set<string>();
  private readonly inviteConflictByMsgId = new Map<
    string,
    { Result: CalendarConflictCheckResult; CheckedSourceCount: number }
  >();
  private readonly inFlightInviteConflictChecks = new Set<string>();
  private isDetailDestroyed = false;
  private lastRenderedThreadId: string | null = null;
  private lastDetailRenderFingerprint: string | null = null;
  private lastInspectorHost: HTMLElement | null = null;
  private readonly chatVisibleCountByThread = new Map<string, number>();
  private readonly chatRawViewMessageIds = new Set<string>();
  private readonly expandedQuoteMessageIds = new Set<string>();
  private lastScrolledChatThreadId: string | null = null;
  private lastChatMessageCount = 0;
  private pendingInitialChatBottomSnap = false;
  private pendingChatPrependScrollAdjust: { PrevScrollTop: number; PrevScrollHeight: number } | null = null;
  private pendingFocusRestoreTestId: string | null = null;
  private pendingFocusRestoreFallbackTestId: string | null = null;
  private isAutoLoadingEarlier = false;
  private railDiscrepanciesExpanded = false;
  private isExpandingInspectorFromPill = false;
  private pendingFocusDiscrepanciesThreadId: string | null = null;
  private pendingFocusCancelCleanup: (() => void) | null = null;
  private readonly railDiscrepanciesPanelId = `mj-inbox-rail-discrepancies-${Math.random().toString(36).slice(2, 9)}`;
  private themeObserver: MutationObserver | null = null;
  private activeCustomDetailRenderer: InboxProviderDetailRenderer | null = null;
  private activeCustomDetailContainer: HTMLElement | null = null;
  private activeCustomDetailCleanup: (() => void) | null = null;
  private activeCustomDetailThreadId: string | null = null;
  private activeCustomDetailDriverClass: string | null = null;
  private activeCustomDetailUsedDefault = false;
  private lastCustomDetailHideComposer = false;

  constructor(options: InboxThreadDetailControllerOptions) {
    this.options = { ...options };
  }

  public Mount(container: HTMLElement): void {
    this.isDestroyed = false;
    this.container = container;
    ClearEl(container);

    const doc = container.ownerDocument;
    this.contentHostEl = CreateEl(doc, 'div');
    this.contentHostEl.style.display = 'contents';
    container.appendChild(this.contentHostEl);

    const resolvePreview = async (link: InboxEntityLinkModel): Promise<InboxHovercardModel> =>
      this.options.OnResolveHovercard
        ? this.options.OnResolveHovercard(link)
        : {
            Allowed: false,
            EntityID: link.EntityID,
            EntityName: link.EntityName,
            RecordID: link.RecordID,
            DisplayName: link.DisplayName,
            Fields: {},
            Reason: 'Preview unavailable.',
          };

    this.records.SetCallbacks({
      GetActiveThreadID: () => this.options.Thread?.ID ?? null,
      GetActiveAccountID: () => this.options.Thread?.AccountID ?? null,
      ResolvePreview: resolvePreview,
      ResolveParticipantAvatar: (accountID, userIdentifier) =>
        this.options.OnResolveParticipantAvatar
          ? this.options.OnResolveParticipantAvatar(accountID, userIdentifier)
          : Promise.resolve(null),
      GetSavePreview: () => this.options.OnSaveRecordPreview,
      OnRecordOpenRequested: (args) => this.options.OnRecordOpenRequested?.(args),
      OnSubmitLinkFeedback: (linkID, feedback) => this.SubmitLinkFeedback(linkID, feedback),
      HasSubmitLinkFeedback: () => Boolean(this.options.OnSubmitLinkFeedback),
    });

    this.previewHost = new InboxRecordPreviewHost({
      OnSummary: (link, summary, allowed) => this.records.ShowSummary(link, summary, allowed),
      GetActiveThreadID: () => this.options.Thread?.ID ?? null,
      GetActiveLinks: () => this.links,
      OnOpenSemanticDocumentPreview: (link, card) => this.options.OnOpenSemanticDocumentPreview?.(link, card) ?? false,
      GetHoverDelayMs: () => this.options.PreviewHoverDelayMs,
      GetCloseDelayMs: () => this.options.PreviewCloseDelayMs,
      ResolvePreview: resolvePreview,
      GetSavePreview: () => this.options.OnSaveRecordPreview,
      SubmitLinkFeedback: (linkID, feedback) => this.executeLinkFeedback(linkID, feedback),
      OnRecordOpenRequested: (args) => this.options.OnRecordOpenRequested?.(args),
    });
    this.previewHost.Mount(container);

    this.actionPopoverHost = CreateEl(doc, 'div');
    container.appendChild(this.actionPopoverHost);
    this.actionPopoverCtrl = new MJInboxMessageActionPopoverController({
      OnSubmit: (offer, threadID, messageID, inputs) =>
        this.invokeMessageAction(threadID, offer, messageID, inputs),
    });
    this.actionPopoverCtrl.Mount(this.actionPopoverHost);

    this.reactionHovercardHost = CreateEl(doc, 'div', 'mj-inbox-reaction-hovercard-host');
    this.reactionHovercardHost.style.display = 'contents';
    container.appendChild(this.reactionHovercardHost);
    this.reactionHovercardCtrl = new MJInboxReactionHovercardController({
      GetAccountID: () => this.options.Thread?.AccountID ?? null,
      GetViewerContext: () => ({
        CurrentUserID: this.options.CurrentUserID ?? null,
        CurrentUserAddress: this.options.CurrentUserAddress ?? null,
      }),
      ResolveParticipantAvatar: this.options.OnResolveParticipantAvatar,
      HoverDelayMs: this.options.ReactionHoverDelayMs,
      CloseDelayMs: this.options.ReactionCloseDelayMs,
    });
    this.reactionHovercardCtrl.Mount(this.reactionHovercardHost);

    this.personHovercardHost = CreateEl(doc, 'div', 'mj-inbox-person-hovercard-host');
    this.personHovercardHost.style.display = 'contents';
    container.appendChild(this.personHovercardHost);
    this.personHovercardCtrl = new MJInboxPersonHovercardController({
      ResolvePersonProfile: this.options.OnResolvePersonProfile,
      ResolveParticipantAvatar: this.options.OnResolveParticipantAvatar,
      OnComposeEmail: this.options.OnComposeToPerson,
      OnRecordOpenRequested: (args) => this.options.OnRecordOpenRequested?.(args),
      HoverDelayMs: this.options.PersonHoverDelayMs,
      CloseDelayMs: this.options.PersonCloseDelayMs,
    });
    this.personHovercardCtrl.Mount(this.personHovercardHost);

    this.emojiPickerHost = CreateEl(doc, 'div', 'mj-inbox-emoji-picker-host');
    this.emojiPickerHost.style.display = 'contents';
    container.appendChild(this.emojiPickerHost);
    this.emojiPickerCtrl = new MJInboxEmojiPickerController({
      RecentEmojis: this.options.RecentReactionEmojis ?? [],
    });
    this.emojiPickerCtrl.Mount(this.emojiPickerHost);

    this.attachThemeObserver(doc);
    this.Render();
  }

  public Update(next: Partial<InboxThreadDetailControllerOptions>): void {
    const prevId = this.options.Thread?.ID ?? null;
    const nextId = next.Thread !== undefined ? (next.Thread?.ID ?? null) : prevId;
    const sameThread = prevId === null && nextId === null ? true : InboxIdsEqual(prevId, nextId);
    this.options = { ...this.options, ...next };
    this.reactionHovercardCtrl?.Update({
      ResolveParticipantAvatar: this.options.OnResolveParticipantAvatar,
      HoverDelayMs: this.options.ReactionHoverDelayMs,
      CloseDelayMs: this.options.ReactionCloseDelayMs,
    });
    this.personHovercardCtrl?.Update({
      ResolvePersonProfile: this.options.OnResolvePersonProfile,
      ResolveParticipantAvatar: this.options.OnResolveParticipantAvatar,
      OnComposeEmail: this.options.OnComposeToPerson,
      OnRecordOpenRequested: (args) => this.options.OnRecordOpenRequested?.(args),
      HoverDelayMs: this.options.PersonHoverDelayMs,
      CloseDelayMs: this.options.PersonCloseDelayMs,
    });
    if (next.RecentReactionEmojis !== undefined) {
      this.emojiPickerCtrl?.Update({ RecentEmojis: next.RecentReactionEmojis });
    }
    if (sameThread && next.Thread && this.feedbackOverlay.size) {
      const active = CollectInboxRecordLinks(next.Thread);
      for (const [key, change] of this.feedbackOverlay) {
        if (change.Pending) continue;
        const siblings = active.filter(link => IsInboxFeedbackSibling(change.Link, link));
        const acknowledged = change.Feedback === 'Confirm'
          ? siblings.every(link => link.State === 'Confirmed') : !siblings.length;
        if (change.Link.SourceOrigin !== 'SemanticSpan' || acknowledged) this.feedbackOverlay.delete(key);
      }
    }
    let clearedExplainCache = false;
    if (sameThread && next.Thread !== undefined && next.Thread?.TriageProvenance === null) {
      // R2-H10: Explicit provenance clearing on the active thread invalidates any cached explanation immediately
      // and forces a DOM re-render even if the underlying thread fingerprint already had null provenance!
      clearedExplainCache = this.explainedThreadResult !== null || this.provenanceLoading;
      this.explainRevocationEpoch++;
      this.explainedThreadResult = null;
      this.provenanceLoading = false;
    }
    if (!sameThread) {
      this.feedbackOverlay.clear();
      // Trap 5 defense: switching or reopening a thread must NEVER serve stale cached record previews across permission revocations.
      this.explainRevocationEpoch++;
      this.records.ClearPreviewCache();
      this.confirmingSenderCandidateKey = null;
      this.participantsPopoverOpen = false;
      this.provenancePopoverOpen = false;
      this.provenanceLoading = false;
      this.explainedThreadResult = null;
      this.executingActionKey = null;
      this.confirmingActionKey = null;
      this.provenanceActionFeedback = null;
      this.isAddingTag = false;
      this.tagInputDraft = '';
      this.isSavingTags = false;
      this.tagPickerOpen = false;
      this.tagPickerSearch = '';
      this.headerAttachmentsPopoverOpen = false;
      this.openInClientMenuOpen = false;
      this.openMessageActionsMenuId = null;
      this.openOverflowMenuMsgId = null;
      this.chatRawViewMessageIds.clear();
      this.expandedQuoteMessageIds.clear();
      this.pendingChatPrependScrollAdjust = null;
      this.pendingFocusRestoreTestId = null;
      this.pendingFocusRestoreFallbackTestId = null;
      this.railDiscrepanciesExpanded = false;
      this.clearPendingDiscrepancyFocus();
      this.clearPerMessageOffersCache();
      this.actionPopoverCtrl?.Close(true);
      this.optimisticReactionsByMsgId.clear();
      this.reactionErrorByMsgId.clear();
      this.openMoreReactionsMsgId = null;
      this.openEmojiPickerAnchorTestId = null;
      this.emojiPickerCtrl?.Close(false);
      this.optimisticMeetingInviteByMsgId.clear();
      this.pendingMeetingRsvpByMsgId.clear();
      this.meetingRsvpErrorByMsgId.clear();
      this.meetingRsvpAnnouncementByMsgId.clear();
      this.expandedMeetingAttendeesMsgIds.clear();
      this.cidFetchGeneration++;
      this.cidRenderScheduled = false;
      this.resolvedCidByMessageId.clear();
      this.inFlightCidKeys.clear();
      this.failedCidKeys.clear();
      this.resetThreadMediaState();
    }
    const nextOffersCacheSig = this.computePerMessageOffersCacheSignature();
    if (nextOffersCacheSig !== this.messageOffersCacheSignature) {
      this.clearPerMessageOffersCache();
      this.messageOffersCacheSignature = nextOffersCacheSig;
      this.reloadOpenMessageMenu();
    }
    const nextFingerprint = this.computeDetailRenderFingerprint();
    const nextInspectorHost = this.options.InspectorHost ?? null;
    if (
      !clearedExplainCache &&
      sameThread &&
      this.contentHostEl &&
      this.lastDetailRenderFingerprint !== null &&
      this.lastDetailRenderFingerprint === nextFingerprint &&
      this.lastInspectorHost === nextInspectorHost
    ) {
      return;
    }
    if (!sameThread || next.InspectorCollapsed) {
      this.CloseHovercard();
    }
    this.Render();
  }

  private computeDetailRenderFingerprint(): string {
    const hiddenIds = (this.options.HiddenUndoneMessageIDs ?? [])
      .map((id) => id.trim().toLowerCase())
      .sort();
    const cancellingIds = (this.options.CancellingOutboxMessageIDs ?? [])
      .map((id) => id.trim().toLowerCase())
      .sort();
    const isDarkTheme = this.container ? IsDocumentDarkTheme(this.container.ownerDocument) : false;
    const localDayKey = new Date().toDateString();
    const projectedThread = this.projectedThread();
    const resolvedOpenInClientTarget = projectedThread
      ? this.resolveOpenInClientTarget(projectedThread)
      : null;
    return JSON.stringify([
      ComputeInboxThreadDetailFingerprint(projectedThread),
      resolvedOpenInClientTarget
        ? [
            resolvedOpenInClientTarget.NativeUrl ?? '',
            resolvedOpenInClientTarget.WebUrl ?? '',
            resolvedOpenInClientTarget.Label,
            resolvedOpenInClientTarget.PreferNative,
          ]
        : null,
      Boolean(this.options.LoadingThread),
      localDayKey,
      this.options.CurrentUserAddress ?? '',
      this.options.AccountAddress ?? '',
      (this.options.InternalDomains ?? []).map((d) => d.trim().toLowerCase()).sort(),
      (this.options.TrustedImageSenders ?? []).map((s) => s.trim().toLowerCase()).sort(),
      Boolean(this.options.OnTrustImageSender),
      Boolean(this.options.OnMessageContextMenu),
      this.options.ThreadViewMode ?? 'classic',
      this.options.HtmlEmailCanvasMode ?? 'match-theme',
      Boolean(this.options.InspectorHost),
      Boolean(this.options.InspectorCollapsed),
      this.options.BusyChatCollapseThreshold ?? DEFAULT_BUSY_CHAT_COLLAPSE_THRESHOLD,
      hiddenIds,
      Boolean(this.options.OnCancelQueuedMessage),
      cancellingIds,
      Boolean(this.options.OnTriageThread),
      Boolean(this.options.OnOpenAttachModal),
      Boolean(this.options.OnReplyToMessage),
      Boolean(this.options.OnQuoteMessage),
      Boolean(this.options.OnSetThreadTags),
      Boolean(this.options.OnGetAttachmentContent),
      Boolean(this.options.OnGetAttachmentThumbnail),
      this.options.ActivePreviewAttachmentKey ?? '',
      // Attachment thumbnail/media state updates patch individual cards in place without full re-render.
      Boolean(this.options.OnRetryHydrateThread),
      Boolean(this.options.OnOpenTriageSettings),
      Boolean(this.options.OnExecuteProviderAction),
      Boolean(this.options.OnResolveParticipantAvatar),
      Boolean(this.options.OnResolvePersonProfile),
      Boolean(this.options.OnComposeToPerson),
      Boolean(this.options.OnConfirmSenderCandidate),
      this.confirmingSenderCandidateKey ?? '',
      Boolean(this.options.OnExecuteMessageAction),
      Boolean(this.options.IsLoadingMessageActions),
      this.options.ExecutingMessageActionOfferID ?? '',
      (this.options.MessageActionOffers ?? []).map((o) => [
        o.ActionKey,
        o.OfferID,
        o.Label,
        o.Subtitle ?? '',
        o.AppName,
        o.Group,
        o.Priority,
        o.IconClass,
        (o.InputFields ?? []).map((f) => [
          f.Name,
          f.Label,
          f.Type,
          Boolean(f.Required),
          f.DefaultValue ?? null,
          (f.Options ?? []).map((opt) => [opt.Value, opt.Label, opt.Subtitle ?? '']),
        ]),
      ]),
      this.openMessageActionsMenuId ?? '',
      this.openOverflowMenuMsgId ?? '',
      this.headerAttachmentsPopoverOpen,
      this.openInClientMenuOpen,
      this.tagPickerOpen,
      Boolean(this.options.OnOpenInClient),
      (this.options.AvailableTags ?? []).join('|'),
      this.openMoreReactionsMsgId ?? '',
      [...this.reactionErrorByMsgId.entries()],
      Boolean(this.options.OnRespondToMeetingInvite),
      [...this.pendingMeetingRsvpByMsgId.entries()],
      [...this.meetingRsvpErrorByMsgId.entries()],
      [...this.expandedMeetingAttendeesMsgIds.values()].sort(),
      this.inviteConflictByMsgId.size,
      this.loadingMessageOffersId ?? '',
      this.messageOffersByMsgId.size,
      this.getProviderRendererRegistry().GetCacheKey(),
      isDarkTheme,
    ]);
  }

  private getProviderRendererRegistry(): InboxProviderRendererRegistry {
    return this.options.ProviderRendererRegistry ?? DefaultInboxProviderRendererRegistry;
  }

  /** Authoritative flag indicating whether an active custom provider detail renderer hides the reply composer dock. */
  public IsCustomDetailHidingComposer(): boolean {
    return this.lastCustomDetailHideComposer;
  }

  private teardownActiveCustomDetail(): void {
    const cleanup = this.activeCustomDetailCleanup;
    const renderer = this.activeCustomDetailRenderer;
    const container = this.activeCustomDetailContainer;
    this.activeCustomDetailCleanup = null;
    this.activeCustomDetailRenderer = null;
    this.activeCustomDetailContainer = null;
    this.activeCustomDetailThreadId = null;
    this.activeCustomDetailDriverClass = null;
    this.activeCustomDetailUsedDefault = false;
    if (cleanup) {
      try {
        cleanup();
      } catch {
        // Ignore third-party custom renderer cleanup errors.
      }
    }
    if (renderer?.Destroy && container) {
      try {
        renderer.Destroy(container);
      } catch {
        // Ignore third-party custom renderer Destroy errors.
      }
    }
  }

  private notifyCustomDetailHideComposer(hideComposer: boolean): void {
    this.lastCustomDetailHideComposer = hideComposer;
    this.options.OnCustomDetailLayoutChange?.(hideComposer);
  }

  /** Invalidate cached right-rail record previews (e.g. on refresh or `SpaceGrantRevoked`). */
  public InvalidatePreviewCache(recordKey?: string): void {
    // R2-H10: Increment revocation epoch and clear cached triage explanation so withdrawn reasoning NEVER survives!
    this.explainRevocationEpoch++;
    const hadMountedMediaState =
      !recordKey && (this.mountedAttachmentCards.size > 0 || this.mediaUrlCache.Size > 0);
    if (!recordKey) {
      this.resetThreadMediaState();
    }
    const hadExplainCache = this.explainedThreadResult !== null || this.provenancePopoverOpen;
    this.explainedThreadResult = null;
    this.provenanceLoading = false;
    const thread = this.options.Thread;
    const stripMatchingPreview = (link: InboxEntityLinkModel): InboxEntityLinkModel => {
      if (!link.Preview) return link;
      if (recordKey && recordKey.trim()) {
        const keyLower = `${link.EntityName}|${link.RecordID}`.toLowerCase();
        if (!keyLower.includes(recordKey.trim().toLowerCase())) {
          return link;
        }
      }
      const { Preview: _stripped, ...rest } = link;
      return rest;
    };

    const willReRender = Boolean(
      thread &&
        (hadExplainCache ||
          hadMountedMediaState ||
          (!recordKey ? thread.FrontDoorContext != null || thread.TriageProvenance != null : false)),
    );
    this.records.InvalidatePreviewCache(recordKey, !willReRender);
    this.personHovercardCtrl?.ClearCache();
    // Clear cached FrontDoorContext, TriageProvenance, and inline preloaded link previews immediately so
    // withdrawn facts/discrepancies/reasoning vanish before fresh server re-verification completes (R1-H20, R2-H10).
    if (thread) {
      if (!recordKey) {
        this.railDiscrepanciesExpanded = false;
        this.clearPendingDiscrepancyFocus();
      }
      const nextThread: InboxThreadModel = {
        ...thread,
        ...(!recordKey ? { FrontDoorContext: null, TriageProvenance: null } : {}),
        EntityLinks: thread.EntityLinks?.map(stripMatchingPreview),
        Messages: thread.Messages?.map((m) =>
          m.EntityLinks ? { ...m, EntityLinks: m.EntityLinks.map(stripMatchingPreview) } : m,
        ),
      };
      this.options = { ...this.options, Thread: nextThread };
      if (willReRender) {
        this.Render();
      }
    }
  }

  /** True when the Axis 5 typed-input action popover is currently open. */
  public IsActionPopoverOpen(): boolean {
    return this.actionPopoverCtrl?.GetIsOpen() ?? false;
  }

  /** Close the active universal record preview popover, reaction hover card, and person hover card. */
  public CloseHovercard(): void {
    this.previewHost?.Close();
    this.reactionHovercardCtrl?.Close(false);
    this.personHovercardCtrl?.Close(false);
  }

  /** Programmatically open the searchable tag picker popover (bound to `L` shortcut & context menu). */
  public OpenTagPicker(): void {
    if (!this.options.Thread || !this.options.OnSetThreadTags) return;
    this.headerAttachmentsPopoverOpen = false;
    this.participantsPopoverOpen = false;
    this.provenancePopoverOpen = false;
    this.tagPickerOpen = true;
    this.tagPickerSearch = '';
    this.isAddingTag = true;
    this.tagInputDraft = '';
    this.Render();
    const inputEl = this.contentHostEl?.querySelector<HTMLInputElement>(
      '[data-testid="inbox-thread-add-tag-input"]',
    );
    inputEl?.focus();
  }

  private isChatStreamMode(thread: InboxThreadModel | null | undefined): boolean {
    if (!thread) return false;
    return IsChatConversationModel(ResolveThreadCapabilities(thread, this.options.ChannelTypes));
  }

  private isChannelThreadedMode(thread: InboxThreadModel | null | undefined): boolean {
    if (!thread) return false;
    return IsChannelThreadedModel(ResolveThreadCapabilities(thread, this.options.ChannelTypes));
  }

  /** Toggle the inline raw message inspector for a specific message card. */
  public ToggleRawView(messageID: string): void {
    const key = messageID.trim().toLowerCase();
    if (!key) return;
    if (this.isChatStreamMode(this.options.Thread)) {
      if (this.chatRawViewMessageIds.has(key)) {
        this.chatRawViewMessageIds.delete(key);
      } else {
        this.chatRawViewMessageIds.add(key);
      }
    } else if (this.rawViewMessageIds.has(key)) {
      this.rawViewMessageIds.delete(key);
    } else {
      this.rawViewMessageIds.add(key);
    }
    this.Render();
  }

  /** Programmatically submit Confirm/Dismiss feedback for a linked entity on this thread. */
  public async SubmitLinkFeedback(
    linkID: string,
    feedback: InboxLinkFeedbackKind,
  ): Promise<boolean> {
    const res = await this.executeLinkFeedback(linkID, feedback);
    if (
      res.Success &&
      !this.isDestroyed &&
      InboxIdsEqual(this.previewHost?.GetActiveLinkID(), linkID)
    ) {
      this.CloseHovercard();
    }
    return res.Success;
  }

  /** Scoped to the current thread. The host may send a stale snapshot during or after a write. */
  private readonly feedbackOverlay = new Map<string, {
    Link: InboxEntityLinkModel; Feedback: InboxMentionFeedback; Pending: boolean;
  }>();
  private renderGeneration = 0;

  private projectedThread(): InboxThreadModel | null {
    let thread = this.options.Thread;
    if (!thread) return null;
    for (const { Link, Feedback } of this.feedbackOverlay.values()) {
      thread = ApplyInboxTargetFeedback(thread, Link, Feedback);
    }
    return thread;
  }

  private patchFeedback(root: HTMLElement, link: InboxEntityLinkModel, feedback: InboxMentionFeedback): () => void {
    const undo: Array<() => void> = [];
    const visited = new Set<string>();
    for (const sibling of this.links) {
      if (!IsInboxFeedbackSibling(link, sibling) || visited.has(sibling.ID.toLowerCase())) continue;
      visited.add(sibling.ID.toLowerCase());
      undo.push(PatchInboxMentionTriggers(root, BeginInboxMentionFeedback(sibling, feedback).Next));
      SendSemanticFrameFeedback(root, sibling.ID, feedback);
      undo.push(() => SendSemanticFrameFeedback(root, sibling.ID, 'Restore'));
      if (InboxIdsEqual(this.previewHost?.GetActiveLinkID(), sibling.ID) &&
          (feedback === 'Dismiss' || !InboxIdsEqual(sibling.ID, link.ID))) this.CloseHovercard();
    }
    return () => undo.forEach(restore => restore());
  }

  private async executeLinkFeedback(
    linkID: string,
    feedback: InboxLinkFeedbackKind,
  ): Promise<InboxLinkFeedbackExecutionResult> {
    const link = this.links.find(item => InboxIdsEqual(item.ID, linkID));
    const key = link?.SourceOrigin === 'SemanticSpan' ? InboxRecordKey(link) : linkID.toLowerCase();
    const prior = this.feedbackOverlay.get(key);
    if (prior?.Pending) return { Cancelled: true, Success: false };
    const before = new BeforeLinkFeedbackEventArgs(linkID, feedback);
    this.options.OnBeforeLinkFeedback?.(before);
    if (before.Cancel) return { Cancelled: true, Success: false };

    const root = this.contentHostEl;
    const generation = this.renderGeneration;
    const after = this.options.OnAfterLinkFeedback;
    const overlay = link && feedback !== 'Correct' ? { Link: link, Feedback: feedback, Pending: true } : null;
    let restore: (() => void) | undefined;
    if (overlay && root) {
      this.feedbackOverlay.set(key, overlay);
      restore = this.patchFeedback(root, overlay.Link, overlay.Feedback);
    }
    let ok = false;
    try {
      ok = this.options.OnSubmitLinkFeedback ? await this.options.OnSubmitLinkFeedback(linkID, feedback) : true;
    } catch {
      ok = false;
    }
    if (!this.isDestroyed && root === this.contentHostEl) {
      if (overlay && this.feedbackOverlay.get(key) === overlay) {
        if (ok) {
          overlay.Pending = false;
          this.commitMentionFeedback();
        } else {
          if (prior) this.feedbackOverlay.set(key, prior);
          else this.feedbackOverlay.delete(key);
          if (generation === this.renderGeneration) restore?.();
          else this.Render();
        }
      }
      after?.(new AfterLinkFeedbackEventArgs(linkID, feedback, ok));
    }
    return { Cancelled: false, Success: ok };
  }

  /** Reconcile the inspector separately so the next identical host update preserves the message DOM. */
  private commitMentionFeedback(): void {
    const thread = this.projectedThread();
    if (!thread) return;
    this.renderGeneration++;
    this.links = CollectInboxRecordLinks(thread);
    this.lastDetailRenderFingerprint = this.computeDetailRenderFingerprint();
    const host = this.options.InspectorHost ?? this.contentHostEl;
    if (!host) return;
    this.records.Clear();
    host.querySelector('.mj-inbox-records')?.remove();
    host.querySelector('.mj-inbox-related-mentions')?.remove();
    const records = CoalesceInboxConnectedRecords(this.links);
    const count = this.contentHostEl?.querySelector('.mj-inbox-record-toggle .mj-inbox-pill');
    if (count) count.textContent = String(records.length);
    this.renderInspector(host.ownerDocument, thread, records);
  }

  private getScrollContainer(): HTMLElement | null {
    if (!this.container) return null;
    return this.container.closest<HTMLElement>('.mj-inbox-reader-scroll') ?? this.container;
  }

  public Render(): void {
    if (!this.container || !this.contentHostEl) return;
    this.lastDetailRenderFingerprint = this.computeDetailRenderFingerprint();
    this.lastInspectorHost = this.options.InspectorHost ?? null;
    const scrollEl = this.getScrollContainer();
    const prevScrollTop = scrollEl ? scrollEl.scrollTop : 0;
    const prevScrollHeight = scrollEl ? scrollEl.scrollHeight : 0;
    const prevClientHeight = scrollEl ? scrollEl.clientHeight : 0;
    const chatBottomThresholdPx = 80; // consider user anchored at bottom when within 80px of scroll end
    // A chat that has not overflowed yet (`prevScrollHeight <= prevClientHeight`) is already at the bottom.
    const wasNearBottom =
      scrollEl !== null &&
      (prevScrollHeight <= prevClientHeight ||
        prevScrollHeight - (prevScrollTop + prevClientHeight) <= chatBottomThresholdPx);
    const nextThreadId = this.options.Thread?.ID ?? null;
    const threadChanged =
      this.lastRenderedThreadId !== null && !InboxIdsEqual(this.lastRenderedThreadId, nextThreadId);
    this.lastRenderedThreadId = nextThreadId;

    if (!threadChanged && nextThreadId !== null) {
      this.stashLiveMediaSlotsForSameThreadRender();
    } else {
      this.expandedRecipientMessageIds.clear();
      this.disposeRenderedMediaPlayers();
    }
    const doc = this.container.ownerDocument;
    this.renderGeneration++;
    const thread = this.projectedThread();
    this.links = thread ? CollectInboxRecordLinks(thread) : [];
    const records = CoalesceInboxConnectedRecords(this.links);
    const incomingCustomDetailRenderer = thread
      ? this.getProviderRendererRegistry().GetDetailRenderer(thread.ChannelDriverClass)
      : null;
    const canReuseActiveCustomDetail = Boolean(
      thread &&
        incomingCustomDetailRenderer &&
        !this.activeCustomDetailUsedDefault &&
        this.activeCustomDetailRenderer === incomingCustomDetailRenderer &&
        this.activeCustomDetailContainer &&
        this.contentHostEl.contains(this.activeCustomDetailContainer) &&
        InboxIdsEqual(this.activeCustomDetailThreadId, thread.ID) &&
        (this.activeCustomDetailDriverClass ?? '').toLowerCase() ===
          (thread.ChannelDriverClass ?? '').toLowerCase(),
    );

    this.disconnectMediaObserver();
    if (!canReuseActiveCustomDetail) {
      this.teardownActiveCustomDetail();
      ClearEl(this.contentHostEl);
    }
    this.listeners.Clear();
    this.previewHost?.ClearRegisteredTriggers();
    this.reactionHovercardCtrl?.ClearRegisteredTriggers();
    this.personHovercardCtrl?.ClearRegisteredTriggers();
    this.records.Clear();
    this.options.InspectorHost?.replaceChildren();

    if (this.options.InspectorHost) this.renderInspector(doc, thread, records);
    if (!thread) {
      this.notifyCustomDetailHideComposer(false);
      this.disposeUnconsumedPreservedMediaSlots();
      this.lastScrolledChatThreadId = null;
      this.lastChatMessageCount = 0;
      this.pendingInitialChatBottomSnap = false;
      const empty = CreateEl(doc, 'div', 'mj-inbox-onboarding');
      empty.dataset['testid'] = 'inbox-detail-empty';
      empty.append(
        CreateEl(doc, 'strong', undefined, 'Select a conversation'),
        CreateEl(
          doc,
          'span',
          'mj-inbox-modal-sub',
          'Choose a thread on the left or press c to compose a new message.',
        ),
      );
      if (this.options.InspectorHost) empty.prepend(this.buildRecordsToggle(doc, 0));
      this.contentHostEl.appendChild(empty);
      if (scrollEl) scrollEl.scrollTop = 0;
      return;
    }

    const threadCaps = ResolveThreadCapabilities(thread, this.options.ChannelTypes);
    const channelCtx = ResolveThreadChannelContext(thread, this.options.ChannelTypes);
    const isChatMode = IsChatConversationModel(threadCaps);
    const isChannelThread = IsChannelThreadedModel(threadCaps);
    const isDirectChatStream = isChatMode && !isChannelThread;

    const renderDefaultDetailInto = (targetHost: HTMLElement): void => {
      const wrapper = CreateEl(doc, 'div', 'mj-inbox-detail');
      wrapper.dataset['viewMode'] = this.options.ThreadViewMode ?? 'classic';
      wrapper.dataset['threadMode'] = isChannelThread
        ? 'channel-thread'
        : isChatMode
          ? 'chat'
          : 'email';
      wrapper.dataset['testid'] = 'inbox-thread-detail';
      wrapper.appendChild(this.buildHeader(doc, thread, records.length));
      wrapper.appendChild(this.buildMessagesSection(doc, thread));
      targetHost.appendChild(wrapper);
    };

    const customDetailRenderer = incomingCustomDetailRenderer;
    if (customDetailRenderer) {
      const customHost =
        canReuseActiveCustomDetail && this.activeCustomDetailContainer
          ? this.activeCustomDetailContainer
          : (() => {
              const host = CreateEl(doc, 'div', 'mj-inbox-custom-detail-host');
              host.dataset['testid'] = 'inbox-custom-provider-detail';
              host.dataset['driverClass'] = thread.ChannelDriverClass;
              this.contentHostEl!.appendChild(host);
              return host;
            })();
      let handled = false;
      let threw = false;
      let usedDefault = false;
      try {
        const rawResult = customDetailRenderer.RenderDetail({
          Document: doc,
          Container: customHost,
          Thread: thread,
          Capabilities: threadCaps,
          ChannelContext: channelCtx,
          ChannelTypes: this.options.ChannelTypes,
          CurrentUserID: this.options.CurrentUserID ?? null,
          CurrentUserAddress: this.options.CurrentUserAddress ?? null,
          AccountAddress: this.options.AccountAddress ?? null,
          IsLoadingThread: Boolean(this.options.LoadingThread),
          RenderDefaultDetail: () => {
            usedDefault = true;
            ClearEl(customHost);
            renderDefaultDetailInto(customHost);
          },
          OnExecuteThreadAction: this.options.OnExecuteThreadAction,
          OnOpenAttachModal: this.options.OnOpenAttachModal,
          OnRecordOpenRequested: this.options.OnRecordOpenRequested,
        });
        const outcome = NormalizeProviderDetailRenderResult(rawResult);
        if (outcome.Handled) {
          handled = true;
          // If an in-place update supplied a replacement Cleanup, release the previous Cleanup first.
          if (
            canReuseActiveCustomDetail &&
            this.activeCustomDetailCleanup &&
            outcome.Cleanup &&
            outcome.Cleanup !== this.activeCustomDetailCleanup
          ) {
            try {
              this.activeCustomDetailCleanup();
            } catch {
              // Ignore cleanup errors on in-place update.
            }
          }
          this.activeCustomDetailRenderer = customDetailRenderer;
          this.activeCustomDetailContainer = customHost;
          this.activeCustomDetailCleanup =
            outcome.Cleanup ?? (canReuseActiveCustomDetail ? this.activeCustomDetailCleanup : null);
          this.activeCustomDetailThreadId = thread.ID;
          this.activeCustomDetailDriverClass = thread.ChannelDriverClass;
          this.activeCustomDetailUsedDefault = usedDefault;
          this.notifyCustomDetailHideComposer(Boolean(outcome.HideComposer));
        }
      } catch {
        handled = false;
        threw = true;
      }

      if (handled) {
        this.disposeUnconsumedPreservedMediaSlots();
        if (!this.options.InspectorHost) {
          const prevInlineRecords = this.contentHostEl.querySelector('.mj-inbox-records');
          prevInlineRecords?.remove();
          const prevInlineRelated = this.contentHostEl.querySelector('.mj-inbox-related-mentions');
          prevInlineRelated?.remove();
          this.renderInspector(doc, thread, records);
        }
        if (scrollEl && threadChanged) scrollEl.scrollTop = 0;
        return;
      }

      // Fall back cleanly to default ConversationModel detail renderer if override declined or threw.
      if (canReuseActiveCustomDetail) {
        this.teardownActiveCustomDetail();
      } else if (threw && customDetailRenderer.Destroy) {
        try {
          customDetailRenderer.Destroy(customHost);
        } catch {
          // Ignore cleanup errors on failed override.
        }
      }
      ClearEl(this.contentHostEl);
    }

    this.notifyCustomDetailHideComposer(false);

    const visibleChatMessages = isChatMode
      ? thread.Messages.filter((m) => !this.isHiddenRestoredUndoMessage(m))
      : [];
    const visibleChatMessagesCount = visibleChatMessages.length;
    const latestChatMsg =
      visibleChatMessagesCount > 0 ? visibleChatMessages[visibleChatMessagesCount - 1]! : null;
    const latestChatIsFromSelf =
      latestChatMsg !== null &&
      IsChatMessageFromSelf(
        latestChatMsg,
        this.options.CurrentUserAddress,
        this.options.AccountAddress,
        thread.Participants,
      );

    // Pin the top of the loaded chat window when incoming messages from others arrive while the user
    // is reading history above the bottom, including when crossing the initial 20-message boundary.
    if (
      isDirectChatStream &&
      !threadChanged &&
      InboxIdsEqual(this.lastScrolledChatThreadId, thread.ID) &&
      !wasNearBottom &&
      !latestChatIsFromSelf &&
      this.lastChatMessageCount > 0 &&
      visibleChatMessagesCount > this.lastChatMessageCount
    ) {
      const threadKey = thread.ID.toLowerCase();
      const currentVisible =
        this.chatVisibleCountByThread.get(threadKey) ?? DEFAULT_CHAT_INITIAL_VISIBLE_COUNT;
      if (visibleChatMessagesCount > currentVisible) {
        const delta = visibleChatMessagesCount - this.lastChatMessageCount;
        const pinnedVisible = Math.max(
          currentVisible,
          Math.min(this.lastChatMessageCount, currentVisible) + delta,
        );
        this.chatVisibleCountByThread.set(threadKey, pinnedVisible);
      }
    }

    try {
      renderDefaultDetailInto(this.contentHostEl);
    } finally {
      this.disposeUnconsumedPreservedMediaSlots();
    }
    if (!this.options.InspectorHost) this.renderInspector(doc, thread, records);

    this.previewHost?.ReconcileActiveTrigger(this.links);
    this.reactionHovercardCtrl?.ReconcileActiveTrigger();
    this.personHovercardCtrl?.ReconcileActiveTrigger();
    this.applyPostRenderScroll(
      scrollEl,
      thread,
      isDirectChatStream,
      visibleChatMessagesCount,
      latestChatIsFromSelf,
      threadChanged,
      prevScrollTop,
      wasNearBottom,
    );
    // Reconcile floating emoji picker AFTER scroll restoration so anchor coordinates never jump a frame.
    this.reconcileOpenEmojiPicker();
    if (this.pendingFocusRestoreTestId || this.pendingFocusRestoreFallbackTestId) {
      const targetId = this.pendingFocusRestoreTestId;
      const fallbackId = this.pendingFocusRestoreFallbackTestId;
      this.pendingFocusRestoreTestId = null;
      this.pendingFocusRestoreFallbackTestId = null;
      const focusTarget =
        (targetId
          ? this.contentHostEl.querySelector<HTMLElement>(`[data-testid="${targetId}"]`)
          : null) ??
        (fallbackId
          ? this.contentHostEl.querySelector<HTMLElement>(`[data-testid="${fallbackId}"]`)
          : null);
      // Prevent scrolling to top when restoring focus on "Load earlier", which would jump reading position
      // and immediately fire the top scroll-up auto-loader for a second page.
      focusTarget?.focus({ preventScroll: true });
    }
    if (
      !this.isExpandingInspectorFromPill &&
      this.pendingFocusDiscrepanciesThreadId &&
      !this.options.InspectorCollapsed &&
      InboxIdsEqual(thread.ID, this.pendingFocusDiscrepanciesThreadId)
    ) {
      this.clearPendingDiscrepancyFocus();
      this.focusRailDiscrepanciesElement();
    }
  }

  /** Re-snap the active chat stream to its bottom after sibling layout (e.g. composer dock) mounts. */
  public EnsureChatAnchoredAtBottom(): void {
    if (!this.pendingInitialChatBottomSnap || this.isDestroyed) {
      return;
    }
    this.pendingInitialChatBottomSnap = false;
    const scrollEl = this.getScrollContainer();
    if (
      scrollEl &&
      this.isChatStreamMode(this.options.Thread) &&
      !this.isChannelThreadedMode(this.options.Thread)
    ) {
      scrollEl.scrollTop = scrollEl.scrollHeight;
    }
  }

  private applyPostRenderScroll(
    scrollEl: HTMLElement | null,
    thread: InboxThreadModel,
    isChatMode: boolean,
    visibleChatMessagesCount: number,
    latestChatIsFromSelf: boolean,
    threadChanged: boolean,
    prevScrollTop: number,
    wasNearBottom: boolean,
  ): void {
    if (!scrollEl) {
      return;
    }
    if (this.pendingChatPrependScrollAdjust) {
      const adj = this.pendingChatPrependScrollAdjust;
      this.pendingChatPrependScrollAdjust = null;
      const heightDelta = scrollEl.scrollHeight - adj.PrevScrollHeight;
      scrollEl.scrollTop = Math.max(0, adj.PrevScrollTop + heightDelta);
      this.lastScrolledChatThreadId = thread.ID;
      this.lastChatMessageCount = visibleChatMessagesCount;
      return;
    }
    if (isChatMode) {
      // Do NOT consume initial-open bottom snap while the thread is still unhydrated with 0 messages (H3).
      if (visibleChatMessagesCount === 0) {
        if (threadChanged) {
          this.lastScrolledChatThreadId = null;
          this.lastChatMessageCount = 0;
          scrollEl.scrollTop = 0;
        }
        return;
      }
      const isInitialChatOpen = !InboxIdsEqual(this.lastScrolledChatThreadId, thread.ID);
      const newMessagesArrived = visibleChatMessagesCount > this.lastChatMessageCount;
      this.lastScrolledChatThreadId = thread.ID;
      this.lastChatMessageCount = visibleChatMessagesCount;
      if (isInitialChatOpen || (newMessagesArrived && (wasNearBottom || latestChatIsFromSelf))) {
        scrollEl.scrollTop = scrollEl.scrollHeight;
        this.pendingInitialChatBottomSnap = true;
      } else {
        scrollEl.scrollTop = prevScrollTop;
        this.pendingInitialChatBottomSnap = false;
      }
      return;
    }
    this.lastScrolledChatThreadId = null;
    this.lastChatMessageCount = 0;
    this.pendingInitialChatBottomSnap = false;
    scrollEl.scrollTop = threadChanged ? 0 : prevScrollTop;
  }

  public Destroy(): void {
    this.isDetailDestroyed = true;
    this.isDestroyed = true;
    this.teardownActiveCustomDetail();
    this.notifyCustomDetailHideComposer(false);
    this.feedbackOverlay.clear();
    this.records.Destroy();
    this.options.InspectorHost?.replaceChildren();
    this.previewHost?.Destroy();
    this.previewHost = null;
    this.standaloneAttachmentModal?.Destroy();
    this.standaloneAttachmentModal = null;
    this.standaloneAttachmentModalHost?.remove();
    this.standaloneAttachmentModalHost = null;
    this.actionPopoverCtrl?.Destroy();
    this.actionPopoverCtrl = null;
    this.actionPopoverHost?.remove();
    this.actionPopoverHost = null;
    this.reactionHovercardCtrl?.Destroy();
    this.reactionHovercardCtrl = null;
    this.reactionHovercardHost?.remove();
    this.reactionHovercardHost = null;
    this.personHovercardCtrl?.Destroy();
    this.personHovercardCtrl = null;
    this.personHovercardHost?.remove();
    this.personHovercardHost = null;
    this.emojiPickerCtrl?.Destroy();
    this.emojiPickerCtrl = null;
    this.emojiPickerHost?.remove();
    this.emojiPickerHost = null;
    this.openEmojiPickerAnchorTestId = null;
    this.openMessageActionsMenuId = null;
    this.openMoreReactionsMsgId = null;
    this.reactionErrorByMsgId.clear();
    this.optimisticReactionsByMsgId.clear();
    this.pendingReactionKeys.clear();
    this.optimisticMeetingInviteByMsgId.clear();
    this.pendingMeetingRsvpByMsgId.clear();
    this.meetingRsvpErrorByMsgId.clear();
    this.meetingRsvpAnnouncementByMsgId.clear();
    this.expandedMeetingAttendeesMsgIds.clear();
    this.railDiscrepanciesExpanded = false;
    this.clearPendingDiscrepancyFocus();
    this.clearPerMessageOffersCache();
    this.listeners.Clear();
    this.discardingMessageIds.clear();
    this.downloadingAttachmentKeys.clear();
    this.allowedRemoteImagesMessageIds.clear();
    this.rawViewMessageIds.clear();
    this.resolvedCidByMessageId.clear();
    this.inFlightCidKeys.clear();
    this.failedCidKeys.clear();
    this.resetThreadMediaState();
    this.ownedPlaybackCoordinator.Clear();
    this.contentHostEl = null;
    this.lastDetailRenderFingerprint = null;
    this.lastInspectorHost = null;
    if (this.themeObserver) {
      this.themeObserver.disconnect();
      this.themeObserver = null;
    }
    if (this.container) {
      ClearEl(this.container);
      this.container = null;
    }
  }

  private attachThemeObserver(doc: Document): void {
    if (this.themeObserver) {
      this.themeObserver.disconnect();
      this.themeObserver = null;
    }
    if (typeof MutationObserver === 'undefined' || !doc.documentElement) {
      return;
    }
    this.themeObserver = new MutationObserver(() => {
      if (this.isDestroyed || !this.container) return;
      if (this.isChatStreamMode(this.options.Thread)) {
        return;
      }
      const hasVisibleHtmlFrame = this.options.Thread?.Messages.some((m) =>
        this.shouldRenderHtmlBody(m),
      );
      if (hasVisibleHtmlFrame) {
        this.Render();
      }
    });
    this.themeObserver.observe(doc.documentElement, {
      attributes: true,
      attributeFilter: ['data-theme', 'class'],
    });
    if (doc.body) {
      this.themeObserver.observe(doc.body, {
        attributes: true,
        attributeFilter: ['data-theme', 'class'],
      });
    }
  }

  private buildRecordsToggle(doc: Document, count: number): HTMLButtonElement {
    const button = CreateBtn(doc, 'mj-inbox-btn-subtle mj-inbox-record-toggle', 'Records', 'inbox-toggle-inspector');
    button.dataset['skipAutoMarkRead'] = 'true';
    button.appendChild(CreateEl(doc, 'span', 'mj-inbox-pill', String(count)));
    button.setAttribute('aria-expanded', String(!this.options.InspectorCollapsed));
    this.listeners.Add(button, 'click', () => {
      this.clearPendingDiscrepancyFocus();
      this.toggleInspector(!this.options.InspectorCollapsed);
    });
    return button;
  }

  private toggleInspector(collapsed: boolean): void {
    if (this.options.OnInspectorToggle) {
      this.options.OnInspectorToggle(collapsed);
    } else {
      this.Update({ InspectorCollapsed: collapsed });
    }
  }

  private buildAttach(doc: Document, thread: InboxThreadModel, empty: boolean): HTMLButtonElement {
    const button = CreateBtn(doc, 'mj-inbox-btn-subtle', empty ? '+ Link Record' : '+ Link',
      empty ? 'inbox-link-record-empty' : 'inbox-action-attach');
    button.setAttribute('aria-label', empty ? 'Link Record' : 'Attach to Record');
    button.disabled = !GetLatestRealInboxMessage(thread) || !this.options.OnOpenAttachModal;
    button.title = button.disabled ? 'Send or receive a message before attaching a record.' : 'Attach to Record';
    this.listeners.Add(button, 'click', () => this.options.OnOpenAttachModal?.(thread));
    return button;
  }

  private renderInspector(doc: Document, thread: InboxThreadModel | null, links: InboxCoalescedConnectedRecord[]): void {
    const host = this.options.InspectorHost ?? this.contentHostEl;
    if (!host || !this.previewHost || (!thread && !this.options.InspectorHost)) return;
    const section = CreateEl(doc, 'section', 'mj-inbox-records');
    section.dataset['testid'] = 'inbox-connected-records';
    section.hidden = Boolean(this.options.InspectorCollapsed);
    const head = CreateEl(doc, 'header', 'mj-inbox-records-heading');
    head.append(CreateEl(doc, 'h3', undefined, 'Connected Records'), CreateEl(doc, 'span', 'mj-inbox-pill', String(links.length)));
    if (thread) head.appendChild(this.buildAttach(doc, thread, false));
    const close = CreateInboxIconButton(doc, 'fa-solid fa-xmark', 'Close connected records', 'inbox-collapse-inspector');
    this.listeners.Add(close, 'click', () => {
      this.clearPendingDiscrepancyFocus();
      this.toggleInspector(true);
    });
    section.appendChild(head);
    head.appendChild(close);
    if (!links.length) {
      const empty = CreateEl(doc, 'div', 'mj-inbox-record-empty');
      empty.append(CreateEl(doc, 'i', 'fa-solid fa-link'), CreateEl(doc, 'span', undefined,
        thread ? 'No records linked yet' : 'Select a thread to see connected records.'));
      if (thread) empty.appendChild(this.buildAttach(doc, thread, true));
      section.appendChild(empty);
    } else if (!this.options.InspectorCollapsed) {
      const cardsWrap = CreateEl(doc, 'div', 'mj-inbox-record-list');
      for (const group of links) {
        cardsWrap.appendChild(this.records.BuildCard(doc, group.Primary, group.Secondary));
      }
      section.appendChild(cardsWrap);
    }
    const railDiscrepancies = thread?.FrontDoorContext?.Discrepancies ?? [];
    if (railDiscrepancies.length > 0 && !this.options.InspectorCollapsed) {
      section.appendChild(this.buildRailDiscrepancyDisclosure(doc, railDiscrepancies));
    }
    const offers = this.options.MessageActionOffers ?? [];
    if (thread && !this.options.InspectorCollapsed && offers.length > 0) {
      section.appendChild(this.buildSuggestedActionsSection(doc, offers));
    }
    host.appendChild(section);
    if (!this.options.InspectorCollapsed) this.renderRelatedMentions(doc, host);
  }

  /** These rows share the inline popover and occurrence feedback path, including document previews. */
  private renderRelatedMentions(doc: Document, host: HTMLElement): void {
    const suggestions = SelectInboxRelatedMentions(this.links);
    if (!suggestions.length) return;
    const section = CreateEl(doc, 'section', 'mj-inbox-related-mentions');
    section.dataset['testid'] = 'inbox-related-mentions';
    const head = CreateEl(doc, 'header', 'mj-inbox-records-heading');
    head.append(CreateEl(doc, 'h3', undefined, 'Related Context'), CreateEl(doc, 'span', 'mj-inbox-pill', String(suggestions.length)));
    section.append(head);
    for (const link of suggestions) {
      const style = ResolveInboxMentionDecoration(link);
      const row = CreateBtn(doc, 'mj-inbox-rail-row', '', `inbox-related-mention-${link.ID}`);
      row.dataset['category'] = style.Category;
      row.title = link.DisplayName || link.MatchedText;
      const text = CreateEl(doc, 'span');
      text.append(CreateEl(doc, 'strong', undefined, link.DisplayName || link.MatchedText),
        CreateEl(doc, 'small', undefined, [style.TargetTypeLabel, style.VerificationLabel].join(' · ')));
      row.append(CreateEl(doc, 'i', style.IconClass), text, CreateEl(doc, 'i', 'fa-solid fa-chevron-right'));
      this.previewHost?.BindTrigger(row, link, 'preview', this.listeners);
      section.append(row);
    }
    host.append(section);
  }

  private buildSuggestedActionsSection(
    doc: Document,
    offers: ReadonlyArray<InboxMessageActionOfferModel>,
  ): HTMLElement {
    const wrap = CreateEl(doc, 'section', 'mj-inbox-suggested-actions');
    wrap.dataset['testid'] = 'inbox-suggested-actions';
    wrap.setAttribute('aria-label', 'Suggested Actions');

    const head = CreateEl(doc, 'header', 'mj-inbox-suggested-actions-head');
    head.append(
      CreateEl(doc, 'h4', 'mj-inbox-suggested-actions-title', 'Suggested Actions'),
      CreateEl(doc, 'span', 'mj-inbox-pill', String(offers.length)),
    );
    wrap.appendChild(head);

    const list = CreateEl(doc, 'div', 'mj-inbox-suggested-actions-list');
    for (const offer of offers) {
      list.appendChild(this.buildSuggestedActionButton(doc, offer));
    }
    wrap.appendChild(list);
    return wrap;
  }

  private buildSuggestedActionButton(
    doc: Document,
    offer: InboxMessageActionOfferModel,
  ): HTMLButtonElement {
    const isExecuting = this.options.ExecutingMessageActionOfferID === offer.OfferID;
    const isBusy = Boolean(this.options.ExecutingMessageActionOfferID);
    const hasInputs = Boolean(offer.InputFields && offer.InputFields.length > 0);

    const btn = doc.createElement('button');
    btn.type = 'button';
    btn.className = 'mj-inbox-suggested-action-btn';
    btn.dataset['testid'] = `inbox-suggested-action-${offer.OfferID}`;
    btn.dataset['actionKey'] = offer.ActionKey;
    btn.dataset['actionGroup'] = offer.Group;
    btn.disabled = isBusy || !this.options.OnExecuteMessageAction;
    btn.title = offer.Subtitle ? `${offer.Label} — ${offer.Subtitle}` : offer.Label;

    const iconWrap = CreateEl(doc, 'span', 'mj-inbox-suggested-action-icon');
    const icon = CreateEl(
      doc,
      'i',
      isExecuting ? 'fa-solid fa-circle-notch fa-spin' : offer.IconClass || 'fa-solid fa-bolt',
    );
    icon.setAttribute('aria-hidden', 'true');
    iconWrap.appendChild(icon);

    const copy = CreateEl(doc, 'span', 'mj-inbox-suggested-action-copy');
    const topLine = CreateEl(doc, 'span', 'mj-inbox-suggested-action-top');
    topLine.appendChild(CreateEl(doc, 'span', 'mj-inbox-suggested-action-label', offer.Label));
    const appBadge = CreateEl(doc, 'span', 'mj-inbox-action-app-badge', offer.AppName);
    appBadge.dataset['testid'] = `inbox-suggested-action-app-${offer.OfferID}`;
    topLine.appendChild(appBadge);
    copy.appendChild(topLine);
    if (offer.Subtitle) {
      copy.appendChild(CreateEl(doc, 'span', 'mj-inbox-suggested-action-sub', offer.Subtitle));
    }

    const trailing = CreateEl(
      doc,
      'i',
      hasInputs ? 'fa-solid fa-sliders mj-inbox-suggested-action-caret' : 'fa-solid fa-arrow-right mj-inbox-suggested-action-caret',
    );
    trailing.setAttribute('aria-hidden', 'true');

    btn.append(iconWrap, copy, trailing);
    this.listeners.Add(btn, 'click', () => {
      this.triggerMessageActionOffer(offer, null);
    });
    return btn;
  }

  private buildMessageActionsDropdown(
    doc: Document,
    thread: InboxThreadModel,
    message: InboxMessageModel,
    threadOffers: ReadonlyArray<InboxMessageActionOfferModel>,
  ): HTMLElement {
    const isOpen = InboxIdsEqual(this.openMessageActionsMenuId, message.ID);
    const isBusy = Boolean(this.options.ExecutingMessageActionOfferID);
    const wrap = CreateEl(doc, 'div', 'mj-inbox-msg-actions-wrap');
    const resolvedOffers = this.resolveOffersForMessage(thread, message, threadOffers);

    const trigger = CreateBtn(
      doc,
      'mj-inbox-btn-subtle mj-inbox-msg-actions-trigger',
      '',
      `inbox-msg-actions-trigger-${message.ID}`,
    );
    trigger.setAttribute('aria-haspopup', 'menu');
    trigger.setAttribute('aria-expanded', String(isOpen));
    trigger.title = 'Contextual message actions';
    const boltIcon = CreateEl(doc, 'i', 'fa-solid fa-bolt');
    boltIcon.setAttribute('aria-hidden', 'true');
    const caretIcon = CreateEl(doc, 'i', 'fa-solid fa-chevron-down');
    caretIcon.setAttribute('aria-hidden', 'true');
    const actionCountLabel = resolvedOffers.length > 0 ? `Actions (${resolvedOffers.length})` : 'Actions';
    trigger.append(boltIcon, CreateEl(doc, 'span', undefined, actionCountLabel), caretIcon);
    this.listeners.Add(trigger, 'click', (evt) => {
      evt.stopPropagation();
      if (isOpen) {
        this.openMessageActionsMenuId = null;
        this.Render();
        return;
      }
      this.openMessageActionsMenuId = message.ID;
      this.ensurePerMessageOffersLoaded(thread, message);
      this.Render();
    });
    wrap.appendChild(trigger);

    if (isOpen) {
      const menu = CreateEl(doc, 'div', 'mj-inbox-msg-actions-menu');
      menu.setAttribute('role', 'menu');
      menu.dataset['testid'] = `inbox-msg-actions-menu-${message.ID}`;
      this.appendMessageActionMenuItems(doc, menu, message, resolvedOffers, isBusy);
      wrap.appendChild(menu);

      this.listeners.Add(doc, 'click', (evt) => {
        const target = evt.target as Node | null;
        if (target && !wrap.contains(target)) {
          this.openMessageActionsMenuId = null;
          this.Render();
        }
      });
      this.listeners.Add(doc, 'keydown', (evt) => {
        if ((evt as KeyboardEvent).key === 'Escape') {
          this.openMessageActionsMenuId = null;
          this.Render();
        }
      });
    }

    return wrap;
  }

  private appendMessageActionMenuItems(
    doc: Document,
    menu: HTMLElement,
    message: InboxMessageModel,
    resolvedOffers: ReadonlyArray<InboxMessageActionOfferModel>,
    isBusy: boolean,
  ): void {
    const isLoadingThisMsg = InboxIdsEqual(this.loadingMessageOffersId, message.ID);
    if (isLoadingThisMsg) {
      menu.appendChild(CreateEl(doc, 'div', 'mj-inbox-msg-actions-empty', 'Loading actions…'));
      return;
    }
    if (resolvedOffers.length === 0) {
      return;
    }
    for (const offer of resolvedOffers) {
      const item = doc.createElement('button');
      item.type = 'button';
      item.className = 'mj-inbox-msg-actions-item';
      item.setAttribute('role', 'menuitem');
      item.dataset['testid'] = `inbox-msg-action-${message.ID}-${offer.OfferID}`;
      item.disabled = isBusy || !this.options.OnExecuteMessageAction;

      const itemIcon = CreateEl(doc, 'i', offer.IconClass || 'fa-solid fa-bolt');
      itemIcon.setAttribute('aria-hidden', 'true');
      const textWrap = CreateEl(doc, 'span', 'mj-inbox-msg-actions-item-text');
      textWrap.appendChild(
        CreateEl(doc, 'span', 'mj-inbox-msg-actions-item-label', offer.Label),
      );
      if (offer.Subtitle) {
        textWrap.appendChild(
          CreateEl(doc, 'span', 'mj-inbox-msg-actions-item-sub', offer.Subtitle),
        );
      }
      const badge = CreateEl(doc, 'span', 'mj-inbox-action-app-badge', offer.AppName);
      item.append(itemIcon, textWrap, badge);

      this.listeners.Add(item, 'click', (evt) => {
        evt.stopPropagation();
        this.openMessageActionsMenuId = null;
        this.openOverflowMenuMsgId = null;
        this.Render();
        this.triggerMessageActionOffer(offer, message.ID);
      });
      menu.appendChild(item);
    }
  }

  private clearPerMessageOffersCache(): void {
    this.messageOffersRequestSeq += 1;
    this.messageOffersByMsgId.clear();
    this.loadingMessageOfferKeys.clear();
    this.loadingMessageOffersId = null;
  }

  private computePerMessageOffersCacheSignature(): string {
    const thread = this.options.Thread;
    if (!thread) return '';
    const linksSig = (thread.EntityLinks ?? [])
      .filter((l) => l.State !== 'Dismissed' && l.State !== 'Retracted')
      .map((l) => `${l.EntityName.toLowerCase()}:${l.RecordID.toLowerCase()}:${l.State}`)
      .sort()
      .join(',');
    return `${thread.ID.toLowerCase()}|${linksSig}`;
  }

  private getDefaultActionMessageId(thread: InboxThreadModel): string | null {
    const realMessages = thread.Messages.filter((m) => IsRealInboxMessage(m));
    const latestInbound = [...realMessages].reverse().find((m) => m.Direction === 'Inbound');
    const chosen = latestInbound ?? realMessages[realMessages.length - 1] ?? null;
    return chosen?.ID ?? null;
  }

  private resolveOffersForMessage(
    thread: InboxThreadModel,
    message: InboxMessageModel,
    threadOffers: ReadonlyArray<InboxMessageActionOfferModel>,
  ): ReadonlyArray<InboxMessageActionOfferModel> {
    const cacheKey = message.ID.trim().toLowerCase();
    const cached = this.messageOffersByMsgId.get(cacheKey);
    if (cached) {
      return cached;
    }
    const defaultMsgId = this.getDefaultActionMessageId(thread);
    if (!this.options.OnListMessageActions || InboxIdsEqual(defaultMsgId, message.ID)) {
      return threadOffers;
    }
    return [];
  }

  private ensurePerMessageOffersLoaded(
    thread: InboxThreadModel,
    message: InboxMessageModel,
  ): void {
    if (!this.options.OnListMessageActions) return;
    const defaultMsgId = this.getDefaultActionMessageId(thread);
    if (InboxIdsEqual(defaultMsgId, message.ID)) {
      return;
    }
    const cacheKey = message.ID.trim().toLowerCase();
    if (this.messageOffersByMsgId.has(cacheKey) || this.loadingMessageOfferKeys.has(cacheKey)) {
      return;
    }
    const epoch = this.messageOffersRequestSeq;
    const targetThreadId = thread.ID;
    const targetMessageId = message.ID;
    this.loadingMessageOfferKeys.add(cacheKey);
    this.loadingMessageOffersId = targetMessageId;

    void this.options
      .OnListMessageActions(targetThreadId, targetMessageId)
      .then((res) => {
        this.loadingMessageOfferKeys.delete(cacheKey);
        if (this.isDestroyed || epoch !== this.messageOffersRequestSeq) return;
        if (!InboxIdsEqual(this.options.Thread?.ID, targetThreadId)) return;
        if (res.Success && Array.isArray(res.Offers)) {
          this.messageOffersByMsgId.set(cacheKey, [...res.Offers]);
        } else {
          this.messageOffersByMsgId.set(cacheKey, []);
        }
        if (InboxIdsEqual(this.loadingMessageOffersId, targetMessageId)) {
          this.loadingMessageOffersId = null;
        }
        this.Render();
      })
      .catch(() => {
        this.loadingMessageOfferKeys.delete(cacheKey);
        if (this.isDestroyed || epoch !== this.messageOffersRequestSeq) return;
        if (InboxIdsEqual(this.loadingMessageOffersId, targetMessageId)) {
          this.loadingMessageOffersId = null;
        }
        this.Render();
      });
  }

  private triggerMessageActionOffer(
    offer: InboxMessageActionOfferModel,
    messageID: string | null,
  ): void {
    const threadID = this.options.Thread?.ID;
    if (!threadID || !this.options.OnExecuteMessageAction) return;
    if (offer.InputFields && offer.InputFields.length > 0) {
      this.actionPopoverCtrl?.Open(offer, threadID, messageID);
      return;
    }
    void this.invokeMessageAction(threadID, offer, messageID, undefined);
  }

  private reloadOpenMessageMenu(): void {
    if (!this.openMessageActionsMenuId || !this.options.Thread) return;
    const openMsg = this.options.Thread.Messages.find((m) =>
      InboxIdsEqual(m.ID, this.openMessageActionsMenuId),
    );
    if (openMsg) {
      this.ensurePerMessageOffersLoaded(this.options.Thread, openMsg);
    }
  }

  private async invokeMessageAction(
    threadID: string,
    offer: InboxMessageActionOfferModel,
    messageID: string | null,
    inputs?: Record<string, unknown>,
  ): Promise<InboxExecuteMessageActionResult> {
    if (!this.options.OnExecuteMessageAction) {
      return {
        Success: false,
        ActionKey: offer.ActionKey,
        OfferID: offer.OfferID,
        ErrorMessage: 'Message actions are unavailable.',
        RefreshConnectedRecords: false,
        CreatedLinks: [],
      };
    }
    const res = await this.options.OnExecuteMessageAction(threadID, offer, messageID, inputs);
    if (!this.isDestroyed && InboxIdsEqual(this.options.Thread?.ID, threadID)) {
      this.clearPerMessageOffersCache();
      this.reloadOpenMessageMenu();
      this.Render();
    }
    return res;
  }

  private buildHeader(doc: Document, thread: InboxThreadModel, count: number): HTMLElement {
    const caps = ResolveThreadCapabilities(thread, this.options.ChannelTypes);
    const isChannelThread = IsChannelThreadedModel(caps);
    const isChatThread = IsChatConversationModel(caps);
    const header = CreateEl(doc, 'div', 'mj-inbox-reader-header');
    header.dataset['channelKind'] = isChannelThread ? 'channel-thread' : isChatThread ? 'chat' : 'email';

    const visibleMessages = thread.Messages.filter((m) => !this.isHiddenRestoredUndoMessage(m));
    const threadAttachments = this.collectThreadAttachments(visibleMessages);
    const threadTags = (thread.Tags ?? []).map((t) => t.trim()).filter(Boolean);

    const actions = CreateEl(doc, 'div', 'mj-inbox-reader-actions');
    if (this.options.OnTriageThread) {
      const isTriaging = this.triagingThreadIds.has(thread.ID.toLowerCase());
      const triageBtn = CreateBtn(doc, 'mj-inbox-btn-subtle mj-inbox-triage-action', '', 'inbox-action-ai-triage');
      triageBtn.dataset['skipAutoMarkRead'] = 'true';
      const sparkIcon = CreateEl(doc, 'i', 'fa-solid fa-wand-magic-sparkles');
      sparkIcon.setAttribute('aria-hidden', 'true');
      triageBtn.append(sparkIcon, doc.createTextNode(isTriaging ? 'Triaging...' : 'AI Triage'));
      triageBtn.disabled = isTriaging;
      triageBtn.title = 'Summarize, categorize, and prioritize this thread with AI';
      this.listeners.Add(triageBtn, 'click', () => {
        void this.handleTriageThread(thread.ID);
      });
      actions.appendChild(triageBtn);
    }

    if (threadAttachments.length > 0) {
      actions.appendChild(this.buildHeaderAttachmentsPopoverControl(doc, threadAttachments));
    }

    // Cross-App Project pills + 1-click "Link to Project" action in right reading pane header
    const linkedProjects = thread.Projects ?? [];
    for (const proj of linkedProjects.slice(0, 3)) {
      const projBtn = CreateBtn(doc, 'mj-inbox-btn-subtle mj-inbox-project-pill', '', 'inbox-detail-project-pill');
      projBtn.title = `Open project: ${proj.ProjectName}`;
      const pIcon = CreateEl(doc, 'i', proj.ProjectIcon || 'fa-solid fa-layer-group');
      pIcon.setAttribute('aria-hidden', 'true');
      projBtn.append(pIcon, CreateEl(doc, 'span', undefined, proj.ProjectName));
      this.listeners.Add(projBtn, 'click', () => {
        this.options.OnOpenProject?.(proj.ProjectID);
      });
      actions.appendChild(projBtn);
    }

    if (this.options.OnLinkThreadToProject) {
      const linkProjBtn = CreateBtn(
        doc,
        'mj-inbox-btn-subtle mj-inbox-link-project-pill',
        '',
        'inbox-link-to-project-btn',
      );
      linkProjBtn.title = 'Link thread to a Cross-App Project';
      const lpIcon = CreateEl(doc, 'i', 'fa-solid fa-folder-plus');
      lpIcon.setAttribute('aria-hidden', 'true');
      linkProjBtn.append(lpIcon, CreateEl(doc, 'span', undefined, 'Link to Project'));
      this.listeners.Add(linkProjBtn, 'click', () => {
        this.options.OnLinkThreadToProject?.(thread);
      });
      actions.appendChild(linkProjBtn);
    }

    actions.appendChild(this.buildRecordsToggle(doc, count));

    // Zero-chrome smart Tag button in top-right action bar when the thread has no tags yet
    if (this.options.OnSetThreadTags && threadTags.length === 0) {
      actions.appendChild(this.buildHeaderTagButtonControl(doc, thread));
    }

    const openInClientTarget = this.resolveOpenInClientTarget(thread);
    if (openInClientTarget) {
      actions.appendChild(this.buildOpenInClientSplitButton(doc, openInClientTarget));
    }

    const quick = CreateEl(doc, 'div', 'mj-inbox-quick-actions');
    if (thread.Status === 'Trash') {
      if (caps.SupportsRestoreFromTrash) {
        quick.appendChild(
          this.makeActionBtn(doc, thread, 'Restore', 'Restore to Inbox', 'inbox-action-restore'),
        );
      }
      if (caps.SupportsDelete || caps.SupportsTrash) {
        const permDelBtn = this.makeActionBtn(
          doc,
          thread,
          'PermanentDelete',
          'Delete Permanently',
          'inbox-action-permanent-delete',
        );
        permDelBtn.classList.add('mj-inbox-icon-btn--danger');
        quick.appendChild(permDelBtn);
      }
    } else {
      quick.appendChild(
        this.makeActionBtn(
          doc,
          thread,
          thread.IsRead ? 'MarkUnread' : 'MarkRead',
          thread.IsRead ? 'Mark Unread' : 'Mark Read',
          'inbox-action-read',
        ),
      );
      if (caps.SupportsArchive) {
        quick.appendChild(
          this.makeActionBtn(
            doc,
            thread,
            thread.Status === 'Archived' ? 'Reopen' : 'Archive',
            thread.Status === 'Archived' ? 'Reopen' : 'Archive',
            'inbox-action-archive',
          ),
        );
      }
      if (caps.SupportsDelete) {
        const deleteBtn = this.makeActionBtn(doc, thread, 'Delete', 'Delete', 'inbox-action-delete');
        deleteBtn.classList.add('mj-inbox-icon-btn--danger');
        quick.appendChild(deleteBtn);
      }
      if (caps.SupportsSnooze) {
        quick.appendChild(this.makeActionBtn(doc, thread, 'Snooze', 'Snooze', 'inbox-action-snooze'));
      }
      if (caps.SupportsStar) {
        quick.appendChild(
          this.makeActionBtn(
            doc,
            thread,
            thread.IsStarred ? 'Unstar' : 'Star',
            thread.IsStarred ? 'Unstar' : 'Star',
            'inbox-action-star',
          ),
        );
      }
    }
    actions.appendChild(quick);

    if (isChannelThread) {
      this.populateChannelThreadHeader(doc, header, thread, actions, visibleMessages, threadTags);
    } else if (isChatThread) {
      const topRow = CreateEl(doc, 'div', 'mj-inbox-chat-header-top');
      const chatTitleGroup = CreateEl(doc, 'div', 'mj-inbox-chat-header-title-group');
      const headerAvatar = BuildThreadAvatarElement(doc, thread, this.options.OnResolveParticipantAvatar, {
        CurrentUserAddresses: [this.options.CurrentUserAddress, this.options.AccountAddress].filter(
          (a): a is string => Boolean(a && a.trim()),
        ),
        ChannelTypes: this.options.ChannelTypes,
        Size: 'header',
      });
      chatTitleGroup.append(headerAvatar, CreateEl(doc, 'h2', 'mj-inbox-reader-subject', thread.Subject));
      topRow.append(chatTitleGroup, actions);
      header.appendChild(topRow);
      const subRow = CreateEl(doc, 'div', 'mj-inbox-chat-header-sub');
      const participantStack = this.buildParticipantStack(doc, thread);
      if (participantStack) subRow.appendChild(participantStack);
      subRow.appendChild(this.buildMetadata(doc, thread, false));
      const tagBar = this.buildTagBar(doc, thread);
      if (tagBar) subRow.appendChild(tagBar);
      header.appendChild(subRow);
      const frontDoorSection = this.buildFrontDoorHeaderSection(doc, thread);
      if (frontDoorSection) {
        header.appendChild(frontDoorSection);
      }
    } else {
      // Email threads: crisp 2-line chrome (no redundant participant avatar strip or empty + Tag row).
      const topRow = CreateEl(doc, 'div', 'mj-inbox-reader-header-top');
      topRow.dataset['testid'] = 'inbox-email-header-line1';
      const titleGroup = CreateEl(doc, 'div', 'mj-inbox-reader-header-title-group');
      titleGroup.appendChild(CreateEl(doc, 'h2', 'mj-inbox-reader-subject', thread.Subject));
      if (thread.IsExternalAudience) {
        titleGroup.appendChild(CreateEl(doc, 'span', 'mj-inbox-chip mj-inbox-chip-ext', 'External'));
      }
      if (thread.PromotionState && thread.PromotionState !== 'None') {
        titleGroup.appendChild(CreateEl(doc, 'span', 'mj-inbox-chip mj-inbox-chip-link', thread.PromotionState));
      }
      if (threadTags.length > 0) {
        this.appendThreadTagPills(doc, titleGroup, thread);
        const inlineAdd = this.buildInlineAddTagControl(doc, thread);
        if (inlineAdd) titleGroup.appendChild(inlineAdd);
      }
      topRow.append(titleGroup, actions);
      header.appendChild(topRow);

      // Line 2: muted meta (`Outlook · N messages` — zero empty tag chrome).
      header.appendChild(this.buildMetadata(doc, thread, true));

      // Phase 1 Deterministic Front Door ($0, <150ms, 0px when unverified/resolved):
      const frontDoorSection = this.buildFrontDoorHeaderSection(doc, thread);
      if (frontDoorSection) {
        header.appendChild(frontDoorSection);
      }
    }

    // Strictly 0px when untriaged — only render triage strip once AI/rule triage metadata exists.
    if (
      thread.TriagePriority ||
      thread.TriageCategoryName ||
      thread.TriageSummary ||
      thread.TriageProvenance
    ) {
      if (!(thread.HydrationError && !thread.IsHydrated)) {
        header.appendChild(this.buildTriageStrip(doc, thread));
      }
    }

    return header;
  }

  private populateChannelThreadHeader(
    doc: Document,
    header: HTMLElement,
    thread: InboxThreadModel,
    actions: HTMLElement,
    visibleMessages: ReadonlyArray<InboxMessageModel>,
    threadTags: ReadonlyArray<string>,
  ): void {
    const channelCtx = ResolveThreadChannelContext(thread, this.options.ChannelTypes);
    const vendorKind = ResolveVendorIconKind(thread);

    // Line 1: Channel Breadcrumb Bar (`[Provider icon] Team/Workspace › #ChannelName` + `Open in <Provider> ↗`) + Actions
    const topBar = CreateEl(doc, 'div', 'mj-inbox-channel-header-top');
    const breadcrumb = CreateEl(doc, 'nav', 'mj-inbox-channel-breadcrumb-bar');
    breadcrumb.setAttribute('aria-label', 'Channel location');
    breadcrumb.dataset['testid'] = 'inbox-channel-breadcrumb';
    breadcrumb.dataset['vendor'] = vendorKind;

    const customChannelIconUrl = ResolveSafeThreadIconUrl(thread);
    breadcrumb.appendChild(CreateVendorChannelIcon(doc, vendorKind, 14));

    if (channelCtx.ContainerName) {
      const containerEl = CreateEl(
        doc,
        'span',
        'mj-inbox-channel-breadcrumb-container',
        channelCtx.ContainerName,
      );
      containerEl.dataset['testid'] = 'inbox-channel-breadcrumb-container';
      breadcrumb.appendChild(containerEl);
      if (channelCtx.ChannelHashtagLabel) {
        const sep = CreateEl(doc, 'span', 'mj-inbox-channel-breadcrumb-sep', '›');
        sep.setAttribute('aria-hidden', 'true');
        breadcrumb.appendChild(sep);
      }
    }

    if (channelCtx.ChannelHashtagLabel) {
      const chEl = CreateEl(
        doc,
        'span',
        'mj-inbox-channel-breadcrumb-channel',
        channelCtx.ChannelHashtagLabel,
      );
      chEl.dataset['testid'] = 'inbox-channel-breadcrumb-channel';
      breadcrumb.appendChild(chEl);
    } else if (!channelCtx.ContainerName) {
      const fallbackEl = CreateEl(
        doc,
        'span',
        'mj-inbox-channel-breadcrumb-channel',
        FormatFriendlyThreadSourceLabel(thread),
      );
      fallbackEl.dataset['testid'] = 'inbox-channel-breadcrumb-channel';
      breadcrumb.appendChild(fallbackEl);
    }

    topBar.append(breadcrumb, actions);
    header.appendChild(topBar);

    // Line 2: Clean post title (no trailing `(Team / #Channel)` clutter!) + custom channel logo + inline status/tag chips
    const titleRow = CreateEl(doc, 'div', 'mj-inbox-channel-header-title-row');
    const titleGroup = CreateEl(doc, 'div', 'mj-inbox-reader-header-title-group');
    if (customChannelIconUrl) {
      const headerChannelAvatar = BuildThreadAvatarElement(doc, thread, this.options.OnResolveParticipantAvatar, {
        CurrentUserAddresses: [this.options.CurrentUserAddress, this.options.AccountAddress].filter(
          (a): a is string => Boolean(a && a.trim()),
        ),
        ChannelTypes: this.options.ChannelTypes,
        Size: 'header',
      });
      titleGroup.appendChild(headerChannelAvatar);
    }
    const cleanTitleText =
      channelCtx.CleanSubject ||
      channelCtx.ChannelHashtagLabel ||
      thread.Subject ||
      'Channel discussion';
    const titleEl = CreateEl(
      doc,
      'h2',
      'mj-inbox-reader-subject mj-inbox-channel-reader-title',
      cleanTitleText,
    );
    titleEl.dataset['testid'] = 'inbox-channel-post-title';
    titleGroup.appendChild(titleEl);

    if (thread.IsExternalAudience) {
      titleGroup.appendChild(CreateEl(doc, 'span', 'mj-inbox-chip mj-inbox-chip-ext', 'External'));
    }
    if (thread.PromotionState && thread.PromotionState !== 'None') {
      titleGroup.appendChild(CreateEl(doc, 'span', 'mj-inbox-chip mj-inbox-chip-link', thread.PromotionState));
    }
    if (threadTags.length > 0) {
      this.appendThreadTagPills(doc, titleGroup, thread);
      const inlineAdd = this.buildInlineAddTagControl(doc, thread);
      if (inlineAdd) titleGroup.appendChild(inlineAdd);
    }
    titleRow.appendChild(titleGroup);
    header.appendChild(titleRow);

    // Line 3: Calm channel discussion meta (participant avatars + reply count — NEVER a 1:1 DM email subheader!)
    const totalCount = Math.max(visibleMessages.length, thread.MessageCount ?? 0);
    const replyCount = Math.max(0, totalCount - 1);
    const participantStack = this.buildParticipantStack(doc, thread);
    const metaRow = CreateEl(doc, 'div', 'mj-inbox-channel-header-meta');
    metaRow.dataset['testid'] = 'inbox-channel-header-meta';
    if (participantStack) {
      metaRow.appendChild(participantStack);
    }
    const replySummary =
      replyCount > 0 ? `${replyCount} ${replyCount === 1 ? 'reply' : 'replies'}` : 'Channel post';
    metaRow.appendChild(CreateEl(doc, 'span', 'mj-inbox-channel-header-reply-count', replySummary));
    header.appendChild(metaRow);

    const frontDoorSection = this.buildFrontDoorHeaderSection(doc, thread);
    if (frontDoorSection) {
      header.appendChild(frontDoorSection);
    }
  }

  private collectThreadAttachments(
    messages: ReadonlyArray<InboxMessageModel>,
  ): Array<{ Message: InboxMessageModel; Attachment: InboxAttachmentModel }> {
    const out: Array<{ Message: InboxMessageModel; Attachment: InboxAttachmentModel }> = [];
    for (const msg of messages) {
      for (const att of msg.Attachments ?? []) {
        if (att.IsInline === true) continue;
        out.push({ Message: msg, Attachment: att });
      }
    }
    return out;
  }

  private buildHeaderAttachmentsPopoverControl(
    doc: Document,
    entries: ReadonlyArray<{ Message: InboxMessageModel; Attachment: InboxAttachmentModel }>,
  ): HTMLElement {
    const wrap = CreateEl(doc, 'div', 'mj-inbox-header-popover-wrap');
    const isOpen = this.headerAttachmentsPopoverOpen;
    const btn = CreateBtn(
      doc,
      'mj-inbox-btn-subtle mj-inbox-header-att-btn',
      '',
      'inbox-header-attachments-btn',
    );
    btn.setAttribute('aria-haspopup', 'dialog');
    btn.setAttribute('aria-expanded', String(isOpen));
    btn.title = `${entries.length} attachment${entries.length === 1 ? '' : 's'} in this conversation`;
    const clipIcon = CreateEl(doc, 'i', 'fa-solid fa-paperclip');
    clipIcon.setAttribute('aria-hidden', 'true');
    const countPill = CreateEl(doc, 'span', 'mj-inbox-header-att-count', String(entries.length));
    btn.append(clipIcon, countPill);
    this.listeners.Add(btn, 'click', (evt) => {
      evt.stopPropagation();
      this.tagPickerOpen = false;
      this.openInClientMenuOpen = false;
      this.headerAttachmentsPopoverOpen = !this.headerAttachmentsPopoverOpen;
      this.Render();
    });
    wrap.appendChild(btn);

    if (isOpen) {
      const popover = CreateEl(doc, 'div', 'mj-inbox-header-att-popover');
      popover.setAttribute('role', 'dialog');
      popover.setAttribute('aria-label', `Thread attachments (${entries.length})`);
      popover.dataset['testid'] = 'inbox-header-attachments-popover';

      const head = CreateEl(doc, 'div', 'mj-inbox-header-att-popover-head');
      head.append(
        CreateEl(doc, 'strong', undefined, `Attachments (${entries.length})`),
      );
      popover.appendChild(head);

      const list = CreateEl(doc, 'div', 'mj-inbox-header-att-popover-list');
      for (const entry of entries) {
        const badge = ResolveAttachmentFileTypeBadge(entry.Attachment.FileName, entry.Attachment.ContentType);
        const safeExt = ValidateSafeHttpsUrl(entry.Attachment.ExternalUrl);
        const sourceLabel =
          entry.Attachment.SourceLabel ||
          (safeExt ? InferAttachmentSourceLabel(safeExt) : undefined) ||
          null;
        const sizeLabel = entry.Attachment.SizeBytes > 0 ? FormatAttachmentSize(entry.Attachment.SizeBytes) : null;
        const subParts = [sourceLabel, sizeLabel, entry.Message.SenderName].filter(Boolean);

        const rowBtn = CreateBtn(
          doc,
          'mj-inbox-header-att-row',
          '',
          `inbox-thread-attachment-${entry.Attachment.ID}`,
        );
        const badgeEl = CreateEl(doc, 'span', 'mj-inbox-att-type-badge', badge.Label);
        badgeEl.dataset['tone'] = badge.Tone;
        const info = CreateEl(doc, 'span', 'mj-inbox-header-att-row-info');
        info.append(
          CreateEl(doc, 'span', 'mj-inbox-header-att-row-name', entry.Attachment.FileName),
          CreateEl(doc, 'span', 'mj-inbox-header-att-row-meta', subParts.join(' · ')),
        );
        const previewIcon = CreateEl(doc, 'i', 'fa-solid fa-eye mj-inbox-header-att-row-icon');
        previewIcon.setAttribute('aria-hidden', 'true');
        rowBtn.append(badgeEl, info, previewIcon);
        this.listeners.Add(rowBtn, 'click', (evt) => {
          evt.stopPropagation();
          this.headerAttachmentsPopoverOpen = false;
          this.Render();
          this.handleOpenAttachment(doc, entry.Message, entry.Attachment);
        });
        list.appendChild(rowBtn);
      }
      popover.appendChild(list);
      wrap.appendChild(popover);
      this.alignHeaderPopover(popover);

      this.listeners.Add(doc, 'click', (evt) => {
        const target = evt.target as Node | null;
        if (target && !wrap.contains(target)) {
          this.headerAttachmentsPopoverOpen = false;
          this.Render();
        }
      });
      this.listeners.Add(doc, 'keydown', (evt) => {
        if ((evt as KeyboardEvent).key === 'Escape') {
          this.headerAttachmentsPopoverOpen = false;
          this.Render();
        }
      });
    }

    return wrap;
  }

  private resolveOpenInClientTarget(thread: InboxThreadModel): InboxClientOpenTarget | null {
    const context = BuildInboxClientOpenContextFromThread(
      thread,
      this.options.ChannelTypes,
      this.options.AccountAddress ?? this.options.CurrentUserAddress ?? null,
    );
    return ResolveInboxClientOpenTarget(context);
  }

  private buildOpenInClientSplitButton(
    doc: Document,
    target: InboxClientOpenTarget,
  ): HTMLElement {
    const wrap = CreateEl(doc, 'div', 'mj-inbox-header-popover-wrap mj-inbox-open-client-split');
    wrap.dataset['testid'] = 'inbox-open-in-client';
    // Opt the entire split-button control and dropdown menu out of capture-phase auto-mark-read
    // so secondary actions like "Copy Link" never silently mark an unread conversation as read.
    wrap.dataset['skipAutoMarkRead'] = 'true';

    const primaryUrl = ResolvePrimaryInboxClientOpenUrl(target);
    const primaryMode: 'native' | 'web' =
      target.PreferNative && target.NativeUrl ? 'native' : 'web';
    const labelText = `Open in ${target.Label}`;
    const firstMenuItemTestId = target.NativeUrl
      ? 'inbox-open-in-client-native'
      : target.WebUrl
        ? 'inbox-open-in-client-web'
        : 'inbox-open-in-client-copy';

    const primaryBtn = CreateBtn(
      doc,
      'mj-inbox-btn-subtle mj-inbox-open-client-primary',
      '',
      'inbox-open-in-client-btn',
    );
    primaryBtn.dataset['skipAutoMarkRead'] = 'true';
    primaryBtn.dataset['openMode'] = primaryMode;
    if (primaryUrl) {
      primaryBtn.dataset['openUrl'] = primaryUrl;
    }
    primaryBtn.title =
      primaryMode === 'native'
        ? `${labelText} App`
        : `${labelText} in Browser`;
    primaryBtn.setAttribute('aria-label', labelText);
    const extIcon = CreateEl(doc, 'i', 'fa-solid fa-arrow-up-right-from-square');
    extIcon.setAttribute('aria-hidden', 'true');
    primaryBtn.append(extIcon, CreateEl(doc, 'span', undefined, labelText));
    this.listeners.Add(primaryBtn, 'click', (evt) => {
      evt.stopPropagation();
      this.openInClientMenuOpen = false;
      if (primaryUrl) {
        void this.dispatchOpenInClient(doc, target, primaryUrl, primaryMode);
      }
      this.Render();
    });

    const caretBtn = CreateBtn(
      doc,
      'mj-inbox-btn-subtle mj-inbox-open-client-caret',
      '',
      'inbox-open-in-client-menu-btn',
    );
    caretBtn.dataset['skipAutoMarkRead'] = 'true';
    caretBtn.setAttribute('aria-haspopup', 'menu');
    caretBtn.setAttribute('aria-expanded', String(this.openInClientMenuOpen));
    caretBtn.setAttribute('aria-label', `More open options for ${target.Label}`);
    caretBtn.title = `More ${target.Label} open options`;
    const chevIcon = CreateEl(doc, 'i', 'fa-solid fa-chevron-down');
    chevIcon.setAttribute('aria-hidden', 'true');
    caretBtn.appendChild(chevIcon);
    this.listeners.Add(caretBtn, 'click', (evt) => {
      evt.stopPropagation();
      this.tagPickerOpen = false;
      this.headerAttachmentsPopoverOpen = false;
      const nextOpen = !this.openInClientMenuOpen;
      this.openInClientMenuOpen = nextOpen;
      this.pendingFocusRestoreTestId = nextOpen
        ? firstMenuItemTestId
        : 'inbox-open-in-client-menu-btn';
      this.pendingFocusRestoreFallbackTestId = 'inbox-open-in-client-menu-btn';
      this.Render();
    });
    this.listeners.Add(caretBtn, 'keydown', (evt) => {
      const key = (evt as KeyboardEvent).key;
      if ((key === 'ArrowDown' || key === 'ArrowUp') && !this.openInClientMenuOpen) {
        evt.preventDefault();
        evt.stopPropagation();
        this.tagPickerOpen = false;
        this.headerAttachmentsPopoverOpen = false;
        this.openInClientMenuOpen = true;
        this.pendingFocusRestoreTestId = firstMenuItemTestId;
        this.pendingFocusRestoreFallbackTestId = 'inbox-open-in-client-menu-btn';
        this.Render();
      }
    });

    const btnGroup = CreateEl(doc, 'div', 'mj-inbox-open-client-group');
    btnGroup.append(primaryBtn, caretBtn);
    wrap.appendChild(btnGroup);

    if (this.openInClientMenuOpen) {
      const menu = CreateEl(doc, 'div', 'mj-inbox-open-client-menu');
      menu.setAttribute('role', 'menu');
      menu.setAttribute('aria-label', `Open in ${target.Label} options`);
      menu.dataset['testid'] = 'inbox-open-in-client-menu';
      menu.dataset['skipAutoMarkRead'] = 'true';

      if (target.NativeUrl) {
        const nativeUrl = target.NativeUrl;
        const nativeItem = CreateBtn(
          doc,
          'mj-inbox-open-client-menu-item',
          '',
          'inbox-open-in-client-native',
        );
        nativeItem.setAttribute('role', 'menuitem');
        nativeItem.dataset['skipAutoMarkRead'] = 'true';
        nativeItem.dataset['openUrl'] = nativeUrl;
        const appIcon = CreateEl(doc, 'i', 'fa-solid fa-desktop');
        appIcon.setAttribute('aria-hidden', 'true');
        nativeItem.append(appIcon, CreateEl(doc, 'span', undefined, `Open in ${target.Label} App`));
        this.listeners.Add(nativeItem, 'click', (evt) => {
          evt.stopPropagation();
          this.openInClientMenuOpen = false;
          this.pendingFocusRestoreTestId = 'inbox-open-in-client-menu-btn';
          void this.dispatchOpenInClient(doc, target, nativeUrl, 'native');
          this.Render();
        });
        menu.appendChild(nativeItem);
      }

      if (target.WebUrl) {
        const webUrl = target.WebUrl;
        const webItem = CreateBtn(
          doc,
          'mj-inbox-open-client-menu-item',
          '',
          'inbox-open-in-client-web',
        );
        webItem.setAttribute('role', 'menuitem');
        webItem.dataset['skipAutoMarkRead'] = 'true';
        webItem.dataset['openUrl'] = webUrl;
        const globeIcon = CreateEl(doc, 'i', 'fa-solid fa-globe');
        globeIcon.setAttribute('aria-hidden', 'true');
        webItem.append(globeIcon, CreateEl(doc, 'span', undefined, 'Open in Browser'));
        this.listeners.Add(webItem, 'click', (evt) => {
          evt.stopPropagation();
          this.openInClientMenuOpen = false;
          this.pendingFocusRestoreTestId = 'inbox-open-in-client-menu-btn';
          void this.dispatchOpenInClient(doc, target, webUrl, 'web');
          this.Render();
        });
        menu.appendChild(webItem);
      }

      const sep = CreateEl(doc, 'div', 'mj-inbox-open-client-menu-sep');
      sep.setAttribute('role', 'separator');
      menu.appendChild(sep);

      const copyUrl = target.WebUrl ?? target.NativeUrl ?? '';
      const copyItem = CreateBtn(
        doc,
        'mj-inbox-open-client-menu-item',
        '',
        'inbox-open-in-client-copy',
      );
      copyItem.setAttribute('role', 'menuitem');
      copyItem.dataset['skipAutoMarkRead'] = 'true';
      const copyIcon = CreateEl(doc, 'i', 'fa-regular fa-copy');
      copyIcon.setAttribute('aria-hidden', 'true');
      copyItem.append(copyIcon, CreateEl(doc, 'span', undefined, 'Copy Link'));
      this.listeners.Add(copyItem, 'click', (evt) => {
        evt.stopPropagation();
        this.openInClientMenuOpen = false;
        this.pendingFocusRestoreTestId = 'inbox-open-in-client-menu-btn';
        void this.copyInboxClientLink(doc, target, copyUrl);
        this.Render();
      });
      menu.appendChild(copyItem);

      this.listeners.Add(menu, 'keydown', (evt) => {
        const keyEvt = evt as KeyboardEvent;
        const items = [...menu.querySelectorAll<HTMLButtonElement>('button[role="menuitem"]')];
        if (items.length === 0) return;
        const currentIdx = items.indexOf(doc.activeElement as HTMLButtonElement);
        if (keyEvt.key === 'ArrowDown') {
          keyEvt.preventDefault();
          keyEvt.stopPropagation();
          items[(currentIdx + 1 + items.length) % items.length]?.focus();
        } else if (keyEvt.key === 'ArrowUp') {
          keyEvt.preventDefault();
          keyEvt.stopPropagation();
          items[(currentIdx - 1 + items.length) % items.length]?.focus();
        } else if (keyEvt.key === 'Home') {
          keyEvt.preventDefault();
          keyEvt.stopPropagation();
          items[0]?.focus();
        } else if (keyEvt.key === 'End') {
          keyEvt.preventDefault();
          keyEvt.stopPropagation();
          items[items.length - 1]?.focus();
        }
      });

      wrap.appendChild(menu);
      this.alignHeaderPopover(menu);

      this.listeners.Add(doc, 'click', (evt) => {
        const eventTarget = evt.target as Node | null;
        if (eventTarget && !wrap.contains(eventTarget)) {
          this.openInClientMenuOpen = false;
          this.Render();
        }
      });
      this.listeners.Add(doc, 'keydown', (evt) => {
        const keyEvt = evt as KeyboardEvent;
        if (keyEvt.key === 'Escape') {
          keyEvt.preventDefault();
          keyEvt.stopPropagation();
          this.openInClientMenuOpen = false;
          this.pendingFocusRestoreTestId = 'inbox-open-in-client-menu-btn';
          this.Render();
        }
      });
    }

    return wrap;
  }

  private async dispatchOpenInClient(
    doc: Document,
    target: InboxClientOpenTarget,
    rawUrl: string,
    mode: 'native' | 'web',
  ): Promise<void> {
    const safeUrl = ValidateSafeInboxClientOpenUrl(rawUrl);
    if (!safeUrl) {
      return;
    }
    if (this.options.OnOpenInClient) {
      await this.options.OnOpenInClient(target, safeUrl, mode);
      return;
    }
    await this.launchInboxClientUrl(doc, safeUrl, mode);
  }

  private async launchInboxClientUrl(
    doc: Document,
    safeUrl: string,
    mode: 'native' | 'web',
  ): Promise<void> {
    interface DesktopBridgeWindow {
      mjDesktopBridge?: {
        DeepLinks?: {
          OpenExternal?: (url: string) => Promise<boolean>;
        };
      };
    }
    const win = doc.defaultView as (Window & DesktopBridgeWindow) | null;
    const electronOpenExternal = win?.mjDesktopBridge?.DeepLinks?.OpenExternal;
    if (typeof electronOpenExternal === 'function') {
      try {
        const opened = await electronOpenExternal(safeUrl);
        if (opened) {
          return;
        }
      } catch {
        // Fall through cleanly to browser launch below if bridge declines.
      }
    }
    if (!win) {
      return;
    }
    if (mode === 'web' || safeUrl.toLowerCase().startsWith('https:')) {
      win.open(safeUrl, '_blank', 'noopener,noreferrer');
      return;
    }
    // Native URI scheme in a browser tab: trigger protocol handler via a transient anchor click
    // without unloading the SPA or opening a blank popup tab.
    const anchor = doc.createElement('a');
    anchor.href = safeUrl;
    anchor.rel = 'noopener noreferrer';
    anchor.style.display = 'none';
    doc.body?.appendChild(anchor);
    anchor.click();
    anchor.remove();
  }

  private async copyInboxClientLink(
    doc: Document,
    target: InboxClientOpenTarget,
    rawUrl: string,
  ): Promise<void> {
    const safeUrl = ValidateSafeInboxClientOpenUrl(rawUrl);
    if (!safeUrl) {
      return;
    }
    const clipboard = doc.defaultView?.navigator?.clipboard;
    if (clipboard && typeof clipboard.writeText === 'function') {
      try {
        await clipboard.writeText(safeUrl);
        this.options.OnNotifyInfo?.(`Copied ${target.Label} link`);
        return;
      } catch {
        // Fall back to prompt-free failure below.
      }
    }
    this.options.OnNotifyInfo?.(`${target.Label} link ready`);
  }

  private buildHeaderTagButtonControl(doc: Document, thread: InboxThreadModel): HTMLElement {
    const wrap = CreateEl(doc, 'div', 'mj-inbox-header-popover-wrap');
    const btn = CreateInboxIconButton(
      doc,
      'fa-solid fa-tag',
      'Add tag (L)',
      'inbox-header-tag-btn',
    );
    btn.setAttribute('aria-haspopup', 'dialog');
    btn.setAttribute('aria-expanded', String(this.tagPickerOpen));
    btn.disabled = this.isSavingTags;
    this.listeners.Add(btn, 'click', (evt) => {
      evt.stopPropagation();
      this.headerAttachmentsPopoverOpen = false;
      this.tagPickerOpen = !this.tagPickerOpen;
      this.tagPickerSearch = '';
      this.isAddingTag = this.tagPickerOpen;
      this.tagInputDraft = '';
      this.Render();
      if (this.tagPickerOpen) {
        this.contentHostEl
          ?.querySelector<HTMLInputElement>('[data-testid="inbox-thread-add-tag-input"]')
          ?.focus();
      }
    });
    wrap.appendChild(btn);
    if (this.tagPickerOpen) {
      const pop = this.buildSearchableTagPickerPopover(doc, thread, wrap);
      wrap.appendChild(pop);
      this.alignHeaderPopover(pop);
    }
    return wrap;
  }

  private buildInlineAddTagControl(doc: Document, thread: InboxThreadModel): HTMLElement | null {
    if (!this.options.OnSetThreadTags) return null;
    const wrap = CreateEl(doc, 'div', 'mj-inbox-header-popover-wrap mj-inbox-inline-tag-add-wrap');
    const addBtn = CreateBtn(doc, 'mj-inbox-tag-plus-btn', '', 'inbox-thread-add-tag-btn');
    addBtn.title = 'Add or manage tags (L)';
    addBtn.setAttribute('aria-label', 'Add tag');
    addBtn.setAttribute('aria-haspopup', 'dialog');
    addBtn.setAttribute('aria-expanded', String(this.tagPickerOpen));
    addBtn.disabled = this.isSavingTags;
    const plusIcon = CreateEl(doc, 'i', 'fa-solid fa-plus');
    plusIcon.setAttribute('aria-hidden', 'true');
    addBtn.appendChild(plusIcon);
    this.listeners.Add(addBtn, 'click', (evt) => {
      evt.stopPropagation();
      this.headerAttachmentsPopoverOpen = false;
      this.tagPickerOpen = !this.tagPickerOpen;
      this.tagPickerSearch = '';
      this.isAddingTag = this.tagPickerOpen;
      this.tagInputDraft = '';
      this.Render();
      if (this.tagPickerOpen) {
        this.contentHostEl
          ?.querySelector<HTMLInputElement>('[data-testid="inbox-thread-add-tag-input"]')
          ?.focus();
      }
    });
    wrap.appendChild(addBtn);
    if (this.tagPickerOpen) {
      const pop = this.buildSearchableTagPickerPopover(doc, thread, wrap);
      wrap.appendChild(pop);
      this.alignHeaderPopover(pop);
    }
    return wrap;
  }

  private alignHeaderPopover(popover: HTMLElement): void {
    const adjust = (): void => {
      if (this.isDestroyed || !this.container || !popover.isConnected) return;
      const hostRect = this.container.getBoundingClientRect();
      const popRect = popover.getBoundingClientRect();
      if (hostRect.width <= 0 || popRect.width <= 0) return;
      if (popRect.left < hostRect.left + 8) {
        popover.classList.add('mj-inbox-header-popover--align-left');
      } else {
        popover.classList.remove('mj-inbox-header-popover--align-left');
      }
    };
    const win = this.container?.ownerDocument.defaultView;
    if (win && typeof win.requestAnimationFrame === 'function') {
      win.requestAnimationFrame(adjust);
    } else {
      adjust();
    }
  }

  private buildSearchableTagPickerPopover(
    doc: Document,
    thread: InboxThreadModel,
    anchorWrap: HTMLElement,
  ): HTMLElement {
    const popover = CreateEl(doc, 'div', 'mj-inbox-tag-picker-popover');
    popover.setAttribute('role', 'dialog');
    popover.setAttribute('aria-label', 'Manage thread tags');
    popover.dataset['testid'] = 'inbox-tag-picker-popover';

    const existingTags = (thread.Tags ?? []).map((t) => t.trim()).filter(Boolean);
    const existingLower = new Set(existingTags.map((t) => t.toLowerCase()));
    const knownTagSet = new Map<string, string>();
    for (const tag of [...existingTags, ...(this.options.AvailableTags ?? [])]) {
      const cleaned = tag.trim();
      if (cleaned && !knownTagSet.has(cleaned.toLowerCase())) {
        knownTagSet.set(cleaned.toLowerCase(), cleaned);
      }
    }
    const allKnownTags = [...knownTagSet.values()].sort((a, b) => a.localeCompare(b));

    const inputRow = CreateEl(doc, 'div', 'mj-inbox-tag-picker-input-row');
    const input = doc.createElement('input');
    input.type = 'text';
    input.className = 'mj-inbox-input mj-inbox-tag-picker-input';
    input.placeholder = 'Search or create tag…';
    input.value = this.tagPickerSearch;
    input.disabled = this.isSavingTags;
    input.dataset['testid'] = 'inbox-thread-add-tag-input';
    input.setAttribute('aria-label', 'Search or create tag');

    const listEl = CreateEl(doc, 'div', 'mj-inbox-tag-picker-list');

    const commitNewTag = (name: string): void => {
      const trimmed = name.trim();
      if (!trimmed) return;
      const mode: 'add' | 'remove' = existingLower.has(trimmed.toLowerCase()) ? 'remove' : 'add';
      this.tagPickerOpen = false;
      this.tagPickerSearch = '';
      this.isAddingTag = false;
      this.tagInputDraft = '';
      void this.handleSetThreadTags(thread.ID, [trimmed], mode);
    };

    const renderOptions = (): void => {
      ClearEl(listEl);
      const query = this.tagPickerSearch.trim();
      const queryLower = query.toLowerCase();
      const matches = queryLower
        ? allKnownTags.filter((t) => t.toLowerCase().includes(queryLower))
        : allKnownTags;

      for (const tag of matches) {
        const applied = existingLower.has(tag.toLowerCase());
        const optBtn = CreateBtn(doc, 'mj-inbox-tag-picker-option', '', `inbox-tag-picker-opt-${tag}`);
        optBtn.setAttribute('aria-pressed', String(applied));
        const checkIcon = CreateEl(
          doc,
          'i',
          applied ? 'fa-solid fa-check mj-inbox-tag-picker-check' : 'fa-solid fa-tag mj-inbox-tag-picker-icon',
        );
        checkIcon.setAttribute('aria-hidden', 'true');
        optBtn.append(checkIcon, CreateEl(doc, 'span', undefined, tag));
        optBtn.addEventListener('click', (evt) => {
          evt.stopPropagation();
          commitNewTag(tag);
        });
        listEl.appendChild(optBtn);
      }

      const exactExists = queryLower.length > 0 && knownTagSet.has(queryLower);
      if (query.length > 0 && !exactExists) {
        const createBtn = CreateBtn(
          doc,
          'mj-inbox-tag-picker-option mj-inbox-tag-picker-create',
          '',
          'inbox-thread-add-tag-submit',
        );
        const plusIc = CreateEl(doc, 'i', 'fa-solid fa-plus');
        plusIc.setAttribute('aria-hidden', 'true');
        createBtn.append(plusIc, CreateEl(doc, 'span', undefined, `Create tag "${query}"`));
        createBtn.addEventListener('click', (evt) => {
          evt.stopPropagation();
          commitNewTag(query);
        });
        listEl.appendChild(createBtn);
      } else if (matches.length === 0 && query.length === 0) {
        listEl.appendChild(
          CreateEl(doc, 'div', 'mj-inbox-tag-picker-empty', 'Type a tag name and press Enter'),
        );
      }
    };

    this.listeners.Add(input, 'input', () => {
      this.tagPickerSearch = input.value;
      this.tagInputDraft = input.value;
      renderOptions();
    });
    this.listeners.Add(input, 'keydown', (evt) => {
      const key = (evt as KeyboardEvent).key;
      if (key === 'Escape') {
        evt.preventDefault();
        evt.stopPropagation();
        this.tagPickerOpen = false;
        this.tagPickerSearch = '';
        this.isAddingTag = false;
        this.Render();
      } else if (key === 'Enter') {
        evt.preventDefault();
        evt.stopPropagation();
        const trimmed = input.value.trim();
        if (trimmed) {
          commitNewTag(trimmed);
        }
      }
    });

    inputRow.appendChild(input);
    renderOptions();
    popover.append(inputRow, listEl);

    this.listeners.Add(doc, 'click', (evt) => {
      const target = evt.target as Node | null;
      if (target && !anchorWrap.contains(target)) {
        this.tagPickerOpen = false;
        this.tagPickerSearch = '';
        this.isAddingTag = false;
        this.Render();
      }
    });
    this.listeners.Add(doc, 'keydown', (evt) => {
      if ((evt as KeyboardEvent).key === 'Escape') {
        this.tagPickerOpen = false;
        this.tagPickerSearch = '';
        this.isAddingTag = false;
        this.Render();
      }
    });

    return popover;
  }

  private collectUniqueParticipants(thread: InboxThreadModel): InboxParticipantModel[] {
    const entries: InboxParticipantModel[] = [];
    const indexByAddr = new Map<string, number>();
    const indexByUid = new Map<string, number>();

    const findMatchingIndex = (
      cleanAddrLower: string,
      cleanExtIdLower: string,
      cleanNameLower: string,
      isExternal: boolean,
      allowNameOnlyMerge: boolean,
    ): number | null => {
      if (cleanAddrLower && indexByAddr.has(cleanAddrLower)) {
        return indexByAddr.get(cleanAddrLower)!;
      }
      if (cleanExtIdLower && indexByUid.has(cleanExtIdLower)) {
        return indexByUid.get(cleanExtIdLower)!;
      }
      // R4-M9 + R5-M12: Never merge two independent participants from AudienceRecipients or
      // Participants solely by display name (an email-only participant and a UID-only participant
      // sharing a name must remain distinct). Only link a historical message sender's UID onto a
      // unique, non-contradictory existing participant lacking that UID.
      if (allowNameOnlyMerge && cleanNameLower) {
        const compatible: number[] = [];
        for (let i = 0; i < entries.length; i++) {
          const existing = entries[i]!;
          if ((existing.Name ?? '').trim().toLowerCase() !== cleanNameLower) continue;
          const existingAddrLower = (existing.Address ?? '').trim().toLowerCase();
          const existingUidLower = (existing.ExternalUserID ?? '').trim().toLowerCase();
          const addrContradicts = Boolean(
            cleanAddrLower && existingAddrLower && cleanAddrLower !== existingAddrLower,
          );
          const uidContradicts = Boolean(
            cleanExtIdLower && existingUidLower && cleanExtIdLower !== existingUidLower,
          );
          const externalContradicts = Boolean(existing.IsExternal) !== isExternal;
          if (!addrContradicts && !uidContradicts && !externalContradicts) {
            compatible.push(i);
          }
        }
        if (compatible.length === 1) {
          return compatible[0]!;
        }
      }
      return null;
    };

    const add = (p: InboxParticipantModel, allowNameOnlyMerge: boolean) => {
      if (p.Role === 'BCC') return;
      const cleanAddr = p.Address && !IsUuidIdentifier(p.Address) ? p.Address.trim() : '';
      const cleanExtId =
        (p.ExternalUserID ?? '').trim() || (IsUuidIdentifier(p.Address) ? p.Address.trim() : '');
      const cleanName = (p.Name && !IsUuidIdentifier(p.Name) ? p.Name.trim() : '') || cleanAddr;
      if (!cleanName && !cleanAddr && !cleanExtId) return;

      const cleanAddrLower = cleanAddr.toLowerCase();
      const cleanExtIdLower = cleanExtId.toLowerCase();
      const cleanNameLower = cleanName.toLowerCase();
      const isExternal = Boolean(p.IsExternal);
      const matchIdx = findMatchingIndex(
        cleanAddrLower,
        cleanExtIdLower,
        cleanNameLower,
        isExternal,
        allowNameOnlyMerge,
      );

      if (matchIdx === null) {
        const idx = entries.length;
        entries.push({
          ...p,
          Name: cleanName || cleanAddr || 'Participant',
          Address: cleanAddr,
          ExternalUserID: cleanExtId || null,
          IsExternal: isExternal,
        });
        if (cleanAddrLower) indexByAddr.set(cleanAddrLower, idx);
        if (cleanExtIdLower) indexByUid.set(cleanExtIdLower, idx);
      } else {
        const prev = entries[matchIdx]!;
        const mergedAddr = prev.Address || cleanAddr;
        const mergedExtId = prev.ExternalUserID || cleanExtId || null;
        entries[matchIdx] = {
          ...prev,
          Name: prev.Name || cleanName || mergedAddr || 'Participant',
          Address: mergedAddr,
          ExternalUserID: mergedExtId,
          IsExternal: Boolean(prev.IsExternal) || isExternal,
        };
        if (mergedAddr) indexByAddr.set(mergedAddr.toLowerCase(), matchIdx);
        if (mergedExtId) indexByUid.set(mergedExtId.toLowerCase(), matchIdx);
      }
    };
    if (Array.isArray(thread.AudienceRecipients) && thread.AudienceRecipients.length > 0) {
      for (const p of thread.AudienceRecipients) add(p, false);
    }
    for (const p of thread.Participants ?? []) add(p, false);
    for (const m of thread.Messages ?? []) {
      if (m.IsDraft || m.MessageKind === 'Draft') continue;
      if (m.OutboxState && m.OutboxState !== 'None' && m.OutboxState !== 'Sent') continue;
      if (m.SenderName || (m.SenderAddress && !IsUuidIdentifier(m.SenderAddress))) {
        add(
          {
            Name: m.SenderName || m.SenderAddress,
            Address: m.SenderAddress,
            ExternalUserID: m.SenderExternalUserID ?? null,
            IsExternal: Boolean(m.IsExternalAudience && m.SenderAddress && m.SenderAddress.includes('@')),
          },
          true,
        );
      }
      for (const r of m.Recipients ?? []) add(r, false);
    }
    return entries;
  }

  private buildParticipantStack(doc: Document, thread: InboxThreadModel): HTMLElement | null {
    const participants = this.collectUniqueParticipants(thread);
    if (participants.length === 0) return null;

    const wrap = CreateEl(doc, 'div', 'mj-inbox-participant-stack-wrap');
    wrap.dataset['testid'] = 'inbox-participants-bar';

    const trigger = doc.createElement('button');
    trigger.type = 'button';
    trigger.className = 'mj-inbox-participant-stack-btn';
    trigger.dataset['testid'] = 'inbox-participants-trigger';
    trigger.setAttribute('aria-expanded', String(this.participantsPopoverOpen));
    trigger.setAttribute('aria-haspopup', 'dialog');

    const avatarStack = CreateEl(doc, 'span', 'mj-inbox-avatar-stack');
    const maxAvatars = 4;
    for (const pt of participants.slice(0, maxAvatars)) {
      const mini = CreateEl(doc, 'span', 'mj-inbox-avatar mj-inbox-avatar-mini', ExtractInitials(pt.Name || pt.Address));
      mini.dataset['tone'] = String(ResolveAvatarToneIndex(pt.Address || pt.Name));
      mini.setAttribute('aria-hidden', 'true');
      const lookupId = (pt.Address && pt.Address.includes('@') ? pt.Address : pt.ExternalUserID) ?? null;
      AttachLazyAvatarPhoto(mini, thread.AccountID, lookupId, this.options.OnResolveParticipantAvatar, pt.Name);
      avatarStack.appendChild(mini);
    }

    const visibleNames = participants.slice(0, 3).map((pt) => pt.Name || pt.Address);
    const remaining = participants.length - visibleNames.length;
    const summaryText =
      remaining > 0
        ? `${visibleNames.join(', ')} + ${remaining} ${remaining === 1 ? 'other' : 'others'} ▾`
        : participants.length > 1
          ? `${visibleNames.join(', ')} ▾`
          : `${visibleNames[0]} ▾`;

    trigger.append(avatarStack, CreateEl(doc, 'span', 'mj-inbox-participant-summary', summaryText));
    this.listeners.Add(trigger, 'click', (evt) => {
      evt.stopPropagation();
      this.participantsPopoverOpen = !this.participantsPopoverOpen;
      this.Render();
    });
    wrap.appendChild(trigger);

    if (this.participantsPopoverOpen) {
      const popover = CreateEl(doc, 'div', 'mj-inbox-participants-popover');
      popover.setAttribute('role', 'dialog');
      popover.setAttribute('aria-label', `Participants (${participants.length})`);
      popover.dataset['testid'] = 'inbox-participants-popover';

      const popHead = CreateEl(doc, 'div', 'mj-inbox-participants-popover-head');
      popHead.append(
        CreateEl(doc, 'strong', undefined, `Participants (${participants.length})`),
      );
      const closeBtn = CreateInboxIconButton(doc, 'fa-solid fa-xmark', 'Close participants', 'inbox-participants-close');
      this.listeners.Add(closeBtn, 'click', () => {
        this.participantsPopoverOpen = false;
        this.Render();
      });
      popHead.appendChild(closeBtn);
      popover.appendChild(popHead);

      const list = CreateEl(doc, 'ul', 'mj-inbox-participants-list');
      for (let ptIdx = 0; ptIdx < participants.length; ptIdx++) {
        const pt = participants[ptIdx]!;
        const li = CreateEl(doc, 'li', 'mj-inbox-participant-row');
        li.tabIndex = 0;
        li.dataset['testid'] = `inbox-participant-row-${ptIdx}`;
        const av = CreateEl(doc, 'span', 'mj-inbox-avatar', ExtractInitials(pt.Name || pt.Address));
        av.dataset['size'] = 'sm';
        av.dataset['tone'] = String(ResolveAvatarToneIndex(pt.Address || pt.Name));
        const lookupId = (pt.Address && pt.Address.includes('@') ? pt.Address : pt.ExternalUserID) ?? null;
        AttachLazyAvatarPhoto(av, thread.AccountID, lookupId, this.options.OnResolveParticipantAvatar, pt.Name);

        const info = CreateEl(doc, 'div', 'mj-inbox-participant-info');
        info.appendChild(CreateEl(doc, 'div', 'mj-inbox-participant-name', pt.Name || pt.Address));
        if (pt.Address && !IsUuidIdentifier(pt.Address) && pt.Address.toLowerCase() !== pt.Name.toLowerCase()) {
          info.appendChild(CreateEl(doc, 'div', 'mj-inbox-participant-email', pt.Address));
        }
        const pill = CreateEl(
          doc,
          'span',
          pt.IsExternal ? 'mj-inbox-chip mj-inbox-chip-ext' : 'mj-inbox-chip mj-inbox-chip-internal',
          pt.IsExternal ? 'External' : 'Internal',
        );
        li.append(av, info, pill);
        this.bindPersonHoverTrigger(
          li,
          li,
          BuildInboxPersonSeed({
            Address: pt.Address,
            DisplayName: pt.Name || pt.Address,
            ExternalUserID: pt.ExternalUserID,
            AccountID: thread.AccountID,
            ProviderType: thread.ChannelDriverClass,
            IsExternal: pt.IsExternal,
            IsUuidAddress: Boolean(pt.Address && IsUuidIdentifier(pt.Address)),
          }),
          `participant-popover::${ptIdx}::${pt.Address || pt.Name}`,
          true,
        );
        list.appendChild(li);
      }
      popover.appendChild(list);
      wrap.appendChild(popover);
      this.alignHeaderPopover(popover);

      this.listeners.Add(doc, 'click', (evt) => {
        const target = evt.target as Node | null;
        if (
          target instanceof Element &&
          target.closest('.mj-inbox-person-hovercard')
        ) {
          return;
        }
        if (target && !wrap.contains(target)) {
          this.participantsPopoverOpen = false;
          this.Render();
        }
      });
      this.listeners.Add(doc, 'keydown', (evt) => {
        if ((evt as KeyboardEvent).key === 'Escape') {
          if (this.personHovercardCtrl?.GetIsOpen()) {
            return;
          }
          this.participantsPopoverOpen = false;
          this.Render();
        }
      });
    }

    return wrap;
  }

  private buildSenderFactStrip(doc: Document, strip: InboxSenderFactStripModel): HTMLElement {
    const bar = CreateEl(doc, 'div', 'mj-inbox-sender-fact-strip');
    bar.dataset['testid'] = 'inbox-sender-fact-strip';
    bar.dataset['verification'] = strip.VerificationState.toLowerCase();

    const icon = CreateEl(
      doc,
      'i',
      strip.VerificationState === 'Confirmed'
        ? 'fa-solid fa-circle-check mj-inbox-sender-fact-icon'
        : 'fa-solid fa-user-check mj-inbox-sender-fact-icon',
    );
    icon.setAttribute('aria-hidden', 'true');

    const linkBtn = CreateBtn(doc, 'mj-inbox-sender-fact-btn', '', 'inbox-sender-fact-open');
    linkBtn.title = `Open verified ${strip.EntityName} record`;
    linkBtn.append(icon, CreateEl(doc, 'span', 'mj-inbox-sender-fact-text', strip.SummaryLine));
    this.listeners.Add(linkBtn, 'click', (ev) => {
      const me = ev as MouseEvent;
      this.options.OnRecordOpenRequested?.(
        new RecordOpenRequestedEventArgs(
          strip.EntityName,
          strip.RecordID,
          strip.EntityID,
          Boolean(me.metaKey || me.ctrlKey),
        ),
      );
    });
    bar.appendChild(linkBtn);
    return bar;
  }

  private buildSenderDisambiguationPicker(
    doc: Document,
    thread: InboxThreadModel,
    disambiguation: InboxSenderDisambiguationModel,
  ): HTMLElement {
    const box = CreateEl(doc, 'div', 'mj-inbox-disambiguation');
    box.dataset['testid'] = 'inbox-sender-disambiguation';

    const titleRow = CreateEl(doc, 'div', 'mj-inbox-disambiguation-head');
    const icon = CreateEl(doc, 'i', 'fa-solid fa-users-viewfinder');
    icon.setAttribute('aria-hidden', 'true');
    titleRow.append(
      icon,
      CreateEl(doc, 'span', 'mj-inbox-disambiguation-prompt', disambiguation.Prompt),
      CreateEl(
        doc,
        'span',
        'mj-inbox-disambiguation-hint',
        disambiguation.Candidates.length === 1 ? 'Confirm sender match' : 'Pick once to confirm',
      ),
    );
    box.appendChild(titleRow);

    const chips = CreateEl(doc, 'div', 'mj-inbox-disambiguation-choices');
    for (const candidate of disambiguation.Candidates) {
      const candidateKey = `${candidate.EntityID}:${candidate.RecordID}`;
      const isBusy = this.confirmingSenderCandidateKey !== null;
      const chip = CreateBtn(
        doc,
        'mj-inbox-disambiguation-chip',
        '',
        `inbox-disambiguate-${candidate.RecordID}`,
      );
      chip.disabled = isBusy || !this.options.OnConfirmSenderCandidate;
      chip.append(
        CreateEl(doc, 'span', 'mj-inbox-disambiguation-name', candidate.DisplayName),
        CreateEl(
          doc,
          'span',
          'mj-inbox-disambiguation-sub',
          candidate.Subtitle ? `${candidate.Subtitle} · ${candidate.EntityName}` : candidate.EntityName,
        ),
      );
      this.listeners.Add(chip, 'click', () => {
        void this.handleConfirmSenderCandidate(thread.ID, disambiguation.MessageID, candidate.EntityID, candidate.RecordID, candidateKey);
      });
      chips.appendChild(chip);
    }
    box.appendChild(chips);
    return box;
  }

  private async handleConfirmSenderCandidate(
    threadId: string,
    messageId: string,
    entityId: string,
    recordId: string,
    candidateKey: string,
  ): Promise<void> {
    if (!this.options.OnConfirmSenderCandidate || this.confirmingSenderCandidateKey) return;
    this.confirmingSenderCandidateKey = candidateKey;
    this.Render();
    try {
      const res = await this.options.OnConfirmSenderCandidate({
        ThreadID: threadId,
        MessageID: messageId,
        EntityID: entityId,
        RecordID: recordId,
      });
      if (!res.Success) {
        this.options.OnNotifyError?.(res.ErrorMessage ?? 'Unable to confirm sender record.');
      } else if (res.FrontDoorContext && this.options.Thread && InboxIdsEqual(this.options.Thread.ID, threadId)) {
        this.options = {
          ...this.options,
          Thread: { ...this.options.Thread, FrontDoorContext: res.FrontDoorContext },
        };
        this.records.InvalidatePreviewCache();
      }
    } catch (err) {
      this.options.OnNotifyError?.(err instanceof Error ? err.message : String(err));
    } finally {
      this.confirmingSenderCandidateKey = null;
      if (!this.isDestroyed) this.Render();
    }
  }

  private buildFrontDoorHeaderSection(doc: Document, thread: InboxThreadModel): HTMLElement | null {
    const frontDoor = thread.FrontDoorContext;
    if (!frontDoor) return null;
    const hasDisambiguation = Boolean(
      frontDoor.SenderDisambiguation && frontDoor.SenderDisambiguation.Candidates.length >= 1,
    );
    const discrepancies = frontDoor.Discrepancies ?? [];
    if (!hasDisambiguation && !frontDoor.SenderFactStrip && discrepancies.length === 0) {
      return null;
    }

    if (hasDisambiguation) {
      const stack = CreateEl(doc, 'div', 'mj-inbox-front-door-stack');
      stack.appendChild(
        this.buildSenderDisambiguationPicker(doc, thread, frontDoor.SenderDisambiguation!),
      );
      if (discrepancies.length > 0) {
        const pillRow = CreateEl(doc, 'div', 'mj-inbox-front-door-row');
        pillRow.appendChild(this.buildDiscrepancySummaryPill(doc, discrepancies));
        stack.appendChild(pillRow);
      }
      return stack;
    }

    const row = CreateEl(doc, 'div', 'mj-inbox-front-door-row');
    if (frontDoor.SenderFactStrip) {
      row.appendChild(this.buildSenderFactStrip(doc, frontDoor.SenderFactStrip));
    }
    if (discrepancies.length > 0) {
      row.appendChild(this.buildDiscrepancySummaryPill(doc, discrepancies));
    }
    return row;
  }

  private buildDiscrepancySummaryPill(
    doc: Document,
    discrepancies: ReadonlyArray<InboxCrossSystemDiscrepancyModel>,
  ): HTMLButtonElement {
    const count = discrepancies.length;
    const label = FormatDiscrepancyConflictCountLabel(count);
    const pill = CreateBtn(doc, 'mj-inbox-discrepancy-pill', '', 'inbox-discrepancy-pill');
    pill.dataset['conflictCount'] = String(count);
    pill.setAttribute(
      'aria-label',
      `${label} — ${this.options.InspectorCollapsed ? 'open' : 'inspect in'} Connected Records`,
    );
    pill.title = `${label} — inspect in Connected Records`;

    const icon = CreateEl(doc, 'i', 'fa-solid fa-triangle-exclamation');
    icon.setAttribute('aria-hidden', 'true');
    const text = CreateEl(doc, 'span', 'mj-inbox-discrepancy-pill-label', label);
    const caret = CreateEl(doc, 'i', 'fa-solid fa-chevron-right mj-inbox-discrepancy-pill-caret');
    caret.setAttribute('aria-hidden', 'true');

    pill.append(icon, text, caret);
    this.listeners.Add(pill, 'click', () => {
      this.openAndFocusRailDiscrepancies();
    });
    return pill;
  }

  private buildRailDiscrepancyDisclosure(
    doc: Document,
    discrepancies: ReadonlyArray<InboxCrossSystemDiscrepancyModel>,
  ): HTMLElement {
    const disclosure = CreateEl(doc, 'div', 'mj-inbox-rail-discrepancies-disclosure');
    disclosure.dataset['testid'] = 'inbox-rail-discrepancies-disclosure';

    const label = FormatDiscrepancyFieldNoteLabel(discrepancies.length);
    const toggle = CreateBtn(
      doc,
      'mj-inbox-rail-discrepancies-toggle',
      '',
      'inbox-rail-discrepancies-toggle',
    );
    toggle.setAttribute('aria-controls', this.railDiscrepanciesPanelId);

    const warnIcon = CreateEl(doc, 'i', 'fa-solid fa-triangle-exclamation');
    warnIcon.setAttribute('aria-hidden', 'true');
    const text = CreateEl(doc, 'span', 'mj-inbox-rail-discrepancies-toggle-label', label);
    const caret = CreateEl(doc, 'i');
    caret.setAttribute('aria-hidden', 'true');
    toggle.append(warnIcon, text, caret);

    const panel = this.buildDiscrepancyBadges(doc, discrepancies, 'inbox-rail-discrepancies');
    panel.id = this.railDiscrepanciesPanelId;

    this.applyRailDiscrepancyDisclosureState(toggle, caret, panel, label);
    this.listeners.Add(toggle, 'click', () => {
      this.clearPendingDiscrepancyFocus();
      this.railDiscrepanciesExpanded = !this.railDiscrepanciesExpanded;
      this.applyRailDiscrepancyDisclosureState(toggle, caret, panel, label);
    });

    disclosure.append(toggle, panel);
    return disclosure;
  }

  private applyRailDiscrepancyDisclosureState(
    toggle: HTMLButtonElement,
    caret: HTMLElement | null,
    panel: HTMLElement,
    label: string,
  ): void {
    const expanded = this.railDiscrepanciesExpanded;
    toggle.setAttribute('aria-expanded', String(expanded));
    toggle.setAttribute(
      'aria-label',
      `${label} — ${expanded ? 'collapse' : 'expand'} cross-system discrepancies`,
    );
    if (caret) {
      caret.className = expanded
        ? 'fa-solid fa-caret-down mj-inbox-rail-discrepancies-toggle-caret'
        : 'fa-solid fa-caret-right mj-inbox-rail-discrepancies-toggle-caret';
    }
    panel.hidden = !expanded;
  }

  private syncRailDiscrepancyDisclosureDom(): void {
    const host = this.options.InspectorHost ?? this.contentHostEl;
    const toggle = host?.querySelector<HTMLButtonElement>('[data-testid="inbox-rail-discrepancies-toggle"]');
    const panel = host?.querySelector<HTMLElement>('[data-testid="inbox-rail-discrepancies"]');
    if (!toggle || !panel) return;
    const label = toggle.querySelector('.mj-inbox-rail-discrepancies-toggle-label')?.textContent ?? '';
    const caret = toggle.querySelector<HTMLElement>('.mj-inbox-rail-discrepancies-toggle-caret');
    this.applyRailDiscrepancyDisclosureState(toggle, caret, panel, label);
  }

  private armPendingDiscrepancyFocus(threadId: string): void {
    this.clearPendingDiscrepancyFocus();
    this.pendingFocusDiscrepanciesThreadId = threadId;
    const doc = this.container?.ownerDocument;
    if (!doc) return;
    const onFocusMove = (): void => {
      this.clearPendingDiscrepancyFocus();
    };
    doc.addEventListener('focusin', onFocusMove, { once: true });
    this.pendingFocusCancelCleanup = () => {
      doc.removeEventListener('focusin', onFocusMove);
    };
  }

  private clearPendingDiscrepancyFocus(): void {
    this.pendingFocusDiscrepanciesThreadId = null;
    if (this.pendingFocusCancelCleanup) {
      this.pendingFocusCancelCleanup();
      this.pendingFocusCancelCleanup = null;
    }
  }

  private openAndFocusRailDiscrepancies(): void {
    const originatingThreadId = this.options.Thread?.ID ?? null;
    if (!originatingThreadId) return;
    this.railDiscrepanciesExpanded = true;
    if (this.options.InspectorCollapsed) {
      // Arm cancellation BEFORE invoking host callback so synchronous focus moves or
      // thread switches inside OnInspectorToggle immediately invalidate pending focus.
      this.armPendingDiscrepancyFocus(originatingThreadId);
      this.isExpandingInspectorFromPill = true;
      try {
        this.toggleInspector(false);
      } finally {
        this.isExpandingInspectorFromPill = false;
      }
      if (
        this.isDestroyed ||
        !InboxIdsEqual(this.options.Thread?.ID, originatingThreadId) ||
        !InboxIdsEqual(this.pendingFocusDiscrepanciesThreadId, originatingThreadId)
      ) {
        this.clearPendingDiscrepancyFocus();
        return;
      }
      if (this.options.InspectorCollapsed) {
        // Host opens the inspector asynchronously; Render() will focus once uncollapsed for this thread.
        return;
      }
    }
    this.clearPendingDiscrepancyFocus();
    this.syncRailDiscrepancyDisclosureDom();
    this.focusRailDiscrepanciesElement();
  }

  private focusRailDiscrepanciesElement(): void {
    const host = this.options.InspectorHost ?? this.contentHostEl;
    const railDiscrepancies =
      host?.querySelector<HTMLElement>('[data-testid="inbox-rail-discrepancies"]') ?? null;
    if (!railDiscrepancies || railDiscrepancies.hidden) return;
    if (typeof railDiscrepancies.scrollIntoView === 'function') {
      railDiscrepancies.scrollIntoView({ block: 'nearest' });
    }
    railDiscrepancies.focus();
  }

  private buildDiscrepancyBadges(
    doc: Document,
    discrepancies: ReadonlyArray<InboxCrossSystemDiscrepancyModel>,
    testId: string,
  ): HTMLElement {
    const wrap = CreateEl(doc, 'div', 'mj-inbox-discrepancies');
    wrap.dataset['testid'] = testId;
    wrap.tabIndex = -1;
    wrap.setAttribute('role', 'region');
    wrap.setAttribute('aria-label', FormatDiscrepancyConflictCountLabel(discrepancies.length));
    for (const d of discrepancies) {
      const badge = CreateEl(doc, 'div', 'mj-inbox-discrepancy-badge');
      badge.dataset['testid'] = `inbox-discrepancy-${d.FieldKey}`;
      const icon = CreateEl(doc, 'i', 'fa-solid fa-triangle-exclamation');
      icon.setAttribute('aria-hidden', 'true');
      const label = CreateEl(doc, 'span', 'mj-inbox-discrepancy-label', d.Summary);
      badge.append(icon, label);
      const sourcesWrap = CreateEl(doc, 'span', 'mj-inbox-discrepancy-sources');
      for (const src of d.Sources) {
        const srcBtn = CreateBtn(
          doc,
          'mj-inbox-discrepancy-source-btn',
          `${src.EntityName}: ${src.Value}`,
          `inbox-discrepancy-src-${src.RecordID}`,
        );
        srcBtn.title = `Inspect ${src.DisplayName} in ${src.EntityName}`;
        this.listeners.Add(srcBtn, 'click', (ev) => {
          const me = ev as MouseEvent;
          this.options.OnRecordOpenRequested?.(
            new RecordOpenRequestedEventArgs(
              src.EntityName,
              src.RecordID,
              src.EntityID,
              Boolean(me.metaKey || me.ctrlKey),
            ),
          );
        });
        sourcesWrap.appendChild(srcBtn);
      }
      badge.appendChild(sourcesWrap);
      wrap.appendChild(badge);
    }
    return wrap;
  }

  private buildMetadata(doc: Document, thread: InboxThreadModel, compactEmailLine: boolean): HTMLElement {
    const meta = CreateEl(doc, 'div', 'mj-inbox-reader-meta');
    if (compactEmailLine) {
      meta.dataset['testid'] = 'inbox-email-header-line2';
    }
    const vendorIcon = CreateVendorChannelIcon(doc, ResolveVendorIconKind(thread), 14);
    const count = thread.MessageCount;
    const countLabel = `${count} ${count === 1 ? 'message' : 'messages'}`;
    const source = CreateEl(doc, 'span', 'mj-inbox-entity-strip');
    source.append(vendorIcon, doc.createTextNode(FormatFriendlyThreadSourceLabel(thread)));

    if (compactEmailLine) {
      meta.append(source, CreateEl(doc, 'span', undefined, `· ${countLabel}`));
      return meta;
    }

    const values = [this.options.AccountAddress, countLabel];
    meta.append(source, CreateEl(doc, 'span', undefined, '· ' + values.filter(Boolean).join(' · ')));
    if (thread.IsExternalAudience) meta.appendChild(CreateEl(doc, 'span', 'mj-inbox-chip mj-inbox-chip-ext', 'External'));
    if (thread.PromotionState && thread.PromotionState !== 'None') {
      meta.appendChild(CreateEl(doc, 'span', 'mj-inbox-chip mj-inbox-chip-link', thread.PromotionState));
    }
    return meta;
  }

  private appendThreadTagPills(doc: Document, host: HTMLElement, thread: InboxThreadModel): void {
    const tags = (thread.Tags ?? []).map((t) => t.trim()).filter(Boolean);
    const canEdit = Boolean(this.options.OnSetThreadTags);
    for (const tag of tags) {
      const pill = CreateEl(doc, 'span', 'mj-inbox-chip mj-inbox-chip-tag');
      pill.dataset['testid'] = 'inbox-thread-tag-pill';
      pill.dataset['tag'] = tag;
      const icon = CreateEl(doc, 'i', 'fa-solid fa-tag');
      icon.setAttribute('aria-hidden', 'true');
      pill.append(icon, CreateEl(doc, 'span', undefined, tag));
      if (canEdit) {
        const removeBtn = doc.createElement('button');
        removeBtn.type = 'button';
        removeBtn.className = 'mj-inbox-chip-tag-remove';
        removeBtn.textContent = '×';
        removeBtn.disabled = this.isSavingTags;
        removeBtn.setAttribute('aria-label', `Remove tag ${tag}`);
        removeBtn.dataset['testid'] = `inbox-thread-tag-remove-${tag}`;
        this.listeners.Add(removeBtn, 'click', () => {
          void this.handleSetThreadTags(thread.ID, [tag], 'remove');
        });
        pill.appendChild(removeBtn);
      }
      host.appendChild(pill);
    }
  }

  private buildTagBar(doc: Document, thread: InboxThreadModel): HTMLElement | null {
    const tags = (thread.Tags ?? []).map((t) => t.trim()).filter(Boolean);
    // Zero-chrome smart tag bar: completely hidden when thread has no tags (tag icon lives in top-right actions).
    if (tags.length === 0) {
      return null;
    }

    const bar = CreateEl(doc, 'div', 'mj-inbox-tag-bar');
    bar.dataset['testid'] = 'inbox-thread-tags-bar';
    this.appendThreadTagPills(doc, bar, thread);
    const addControl = this.buildInlineAddTagControl(doc, thread);
    if (addControl) {
      bar.appendChild(addControl);
    }
    return bar;
  }

  private async handleSetThreadTags(
    threadID: string,
    tags: string[],
    mode: 'add' | 'remove' | 'replace',
  ): Promise<void> {
    if (!this.options.OnSetThreadTags || this.isSavingTags) return;
    this.isSavingTags = true;
    this.Render();
    try {
      const res = await this.options.OnSetThreadTags({ ThreadID: threadID, Tags: tags, Mode: mode });
      if (res.Success) {
        if (mode === 'add') {
          this.isAddingTag = false;
          this.tagInputDraft = '';
        }
      } else if (res.ErrorMessage) {
        this.options.OnNotifyError?.(res.ErrorMessage);
      }
    } catch (err) {
      this.options.OnNotifyError?.(err instanceof Error ? err.message : 'Unable to update tags.');
    } finally {
      this.isSavingTags = false;
      if (!this.isDestroyed && this.container) {
        this.Render();
      }
    }
  }

  private buildTriageStrip(doc: Document, thread: InboxThreadModel): HTMLElement {
    const strip = CreateEl(doc, 'div', 'mj-inbox-triage-strip');
    strip.dataset['testid'] = 'inbox-thread-triage-strip';
    const threadKey = thread.ID.toLowerCase();
    const isCollapsed = this.collapsedTriageSummaryThreads.has(threadKey);
    const provenance = this.resolveActiveProvenance(thread);

    const head = CreateEl(doc, 'div', 'mj-inbox-triage-head');
    const chips = CreateEl(doc, 'div', 'mj-inbox-triage-chips');
    const isAiTriaged = Boolean(
      (thread.TriageSummary && thread.TriageSummary.trim()) ||
      (thread.TriagePromptRunID && thread.TriagePromptRunID.trim()) ||
      provenance?.PromptRunID,
    );
    const toggleProvenance = (evt: Event): void => {
      evt.stopPropagation();
      this.provenancePopoverOpen = !this.provenancePopoverOpen;
      this.confirmingActionKey = null;
      this.provenanceActionFeedback = null;
      this.Render();
      if (this.provenancePopoverOpen) {
        void this.ensureProvenanceLoaded(thread.ID);
      }
    };

    const sourceChip = CreateBtn(
      doc,
      isAiTriaged
        ? 'mj-inbox-chip mj-inbox-chip-ai mj-inbox-chip-interactive'
        : 'mj-inbox-chip mj-inbox-chip-rule mj-inbox-chip-interactive',
      isAiTriaged ? 'AI Triage' : 'Rule',
      'inbox-triage-source-chip',
    );
    sourceChip.setAttribute('aria-haspopup', 'dialog');
    sourceChip.setAttribute('aria-expanded', String(this.provenancePopoverOpen));
    sourceChip.title = 'Inspect why this thread was triaged and recommended actions';
    this.listeners.Add(sourceChip, 'click', toggleProvenance);
    chips.appendChild(sourceChip);

    if (thread.TriagePriority) {
      const prioClass =
        thread.TriagePriority === 'Urgent'
          ? 'mj-inbox-chip mj-inbox-chip-priority-urgent mj-inbox-chip-interactive'
          : thread.TriagePriority === 'High'
            ? 'mj-inbox-chip mj-inbox-chip-priority-high mj-inbox-chip-interactive'
            : 'mj-inbox-chip mj-inbox-chip-interactive';
      const prioChip = CreateBtn(doc, prioClass, thread.TriagePriority, 'inbox-triage-priority-chip');
      prioChip.setAttribute('aria-haspopup', 'dialog');
      prioChip.setAttribute('aria-expanded', String(this.provenancePopoverOpen));
      prioChip.title = 'Inspect triage reasoning and provenance';
      this.listeners.Add(prioChip, 'click', toggleProvenance);
      chips.appendChild(prioChip);
    }
    if (thread.TriageCategoryName) {
      chips.appendChild(CreateEl(doc, 'span', 'mj-inbox-chip', thread.TriageCategoryName));
    }
    if (provenance?.SmartOverrideApplied) {
      const smartChip = CreateEl(doc, 'span', 'mj-inbox-chip mj-inbox-chip-smart', 'Smart Override');
      smartChip.dataset['testid'] = 'inbox-triage-smart-override-chip';
      chips.appendChild(smartChip);
    }
    if (provenance?.FollowUp) {
      chips.appendChild(this.buildFollowUpPill(doc, provenance.FollowUp));
    }
    head.appendChild(chips);

    if (thread.TriageSummary) {
      const toggleBtn = CreateBtn(
        doc,
        'mj-inbox-link-btn',
        isCollapsed ? 'Show summary' : 'Hide summary',
        'inbox-triage-summary-toggle',
      );
      this.listeners.Add(toggleBtn, 'click', () => {
        if (this.collapsedTriageSummaryThreads.has(threadKey)) {
          this.collapsedTriageSummaryThreads.delete(threadKey);
        } else {
          this.collapsedTriageSummaryThreads.add(threadKey);
        }
        this.Render();
      });
      head.appendChild(toggleBtn);
    }

    strip.appendChild(head);
    if (thread.TriageSummary && !isCollapsed) {
      strip.appendChild(CreateEl(doc, 'div', 'mj-inbox-triage-summary', thread.TriageSummary));
    }

    if (this.provenancePopoverOpen) {
      strip.appendChild(this.buildTriageProvenancePopover(doc, thread, provenance));
      this.listeners.Add(doc, 'click', (evt) => {
        const target = evt.target as Node | null;
        if (target && !strip.contains(target)) {
          this.provenancePopoverOpen = false;
          this.confirmingActionKey = null;
          this.Render();
        }
      });
      this.listeners.Add(doc, 'keydown', (evt) => {
        if ((evt as KeyboardEvent).key === 'Escape') {
          this.provenancePopoverOpen = false;
          this.confirmingActionKey = null;
          this.Render();
        }
      });
    }

    return strip;
  }

  private resolveActiveProvenance(thread: InboxThreadModel): InboxTriageProvenanceModel | null {
    if (
      this.explainedThreadResult &&
      InboxIdsEqual(this.explainedThreadResult.ThreadID, thread.ID) &&
      this.explainedThreadResult.Provenance
    ) {
      return this.explainedThreadResult.Provenance;
    }
    return thread.TriageProvenance ?? null;
  }

  private buildFollowUpPill(doc: Document, followUp: InboxTriageFollowUpModel): HTMLElement {
    const pill = CreateEl(doc, 'span', 'mj-inbox-chip mj-inbox-chip-followup');
    pill.dataset['testid'] = 'inbox-triage-followup-pill';
    const icon = CreateEl(doc, 'i', 'fa-regular fa-clock');
    icon.setAttribute('aria-hidden', 'true');
    const duePart = followUp.DueAtIso ? ` · Due ${formatFollowUpDueDate(followUp.DueAtIso)}` : '';
    const label = `Follow-up (${followUp.Owner})${duePart}`;
    pill.title = followUp.CommitmentText?.trim() || label;
    pill.append(icon, doc.createTextNode(label));
    return pill;
  }

  private buildTriageProvenancePopover(
    doc: Document,
    thread: InboxThreadModel,
    provenance: InboxTriageProvenanceModel | null,
  ): HTMLElement {
    const popover = CreateEl(doc, 'div', 'mj-inbox-provenance-popover');
    popover.setAttribute('role', 'dialog');
    popover.setAttribute('aria-label', 'Triage Provenance');
    popover.dataset['testid'] = 'inbox-triage-provenance-popover';

    const popHead = CreateEl(doc, 'div', 'mj-inbox-provenance-head');
    const headLeft = CreateEl(doc, 'div', 'mj-inbox-provenance-head-left');
    headLeft.appendChild(CreateEl(doc, 'strong', undefined, 'Triage Provenance'));
    if (provenance?.SmartOverrideApplied) {
      headLeft.appendChild(CreateEl(doc, 'span', 'mj-inbox-chip mj-inbox-chip-smart', 'Smart Override'));
    }
    if (typeof provenance?.Confidence === 'number' && Number.isFinite(provenance.Confidence)) {
      const pct = Math.round(Math.max(0, Math.min(1, provenance.Confidence)) * 100);
      const confEl = CreateEl(doc, 'span', 'mj-inbox-chip', `${pct}% confidence`);
      confEl.dataset['testid'] = 'inbox-provenance-confidence';
      headLeft.appendChild(confEl);
    }
    const closeBtn = CreateInboxIconButton(doc, 'fa-solid fa-xmark', 'Close provenance', 'inbox-provenance-close');
    this.listeners.Add(closeBtn, 'click', (evt) => {
      evt.stopPropagation();
      this.provenancePopoverOpen = false;
      this.confirmingActionKey = null;
      this.Render();
    });
    popHead.append(headLeft, closeBtn);
    popover.appendChild(popHead);

    if (this.provenanceLoading && !provenance) {
      popover.appendChild(CreateEl(doc, 'div', 'mj-inbox-rail-item-sub', 'Loading triage details…'));
    } else if (provenance) {
      if (provenance.Reasoning) {
        const reasonBox = CreateEl(doc, 'div', 'mj-inbox-provenance-reasoning', provenance.Reasoning);
        reasonBox.dataset['testid'] = 'inbox-provenance-reasoning';
        popover.appendChild(reasonBox);
      }

      if (provenance.MatchedRuleNames.length > 0) {
        const rulesBlock = CreateEl(doc, 'div', 'mj-inbox-provenance-block');
        rulesBlock.appendChild(CreateEl(doc, 'span', 'mj-inbox-provenance-label', 'Matched Rules'));
        const rulesList = CreateEl(doc, 'div', 'mj-inbox-provenance-chips');
        rulesList.dataset['testid'] = 'inbox-provenance-rules';
        for (const name of provenance.MatchedRuleNames) {
          rulesList.appendChild(CreateEl(doc, 'span', 'mj-inbox-chip mj-inbox-chip-rule', name));
        }
        rulesBlock.appendChild(rulesList);
        popover.appendChild(rulesBlock);
      }

      if (provenance.FollowUp) {
        const fuBlock = CreateEl(doc, 'div', 'mj-inbox-provenance-block');
        fuBlock.appendChild(CreateEl(doc, 'span', 'mj-inbox-provenance-label', 'Follow-Up'));
        const fuText = [
          `Owner: ${provenance.FollowUp.Owner}`,
          provenance.FollowUp.DueAtIso ? `Due ${formatFollowUpDueDate(provenance.FollowUp.DueAtIso)}` : null,
          provenance.FollowUp.CommitmentText || null,
        ]
          .filter(Boolean)
          .join(' · ');
        const fuEl = CreateEl(doc, 'div', 'mj-inbox-provenance-followup-detail', fuText);
        fuEl.dataset['testid'] = 'inbox-provenance-followup';
        fuBlock.appendChild(fuEl);
        popover.appendChild(fuBlock);
      }

      if (provenance.RecommendedActions.length > 0) {
        const actBlock = CreateEl(doc, 'div', 'mj-inbox-provenance-block');
        actBlock.appendChild(CreateEl(doc, 'span', 'mj-inbox-provenance-label', 'Recommended Actions'));
        const actList = CreateEl(doc, 'div', 'mj-inbox-provenance-actions');
        actList.dataset['testid'] = 'inbox-provenance-recommended-actions';
        for (const action of provenance.RecommendedActions) {
          actList.appendChild(this.buildRecommendedActionItem(doc, thread, action));
        }
        actBlock.appendChild(actList);
        popover.appendChild(actBlock);
      }
    } else {
      popover.appendChild(
        CreateEl(
          doc,
          'div',
          'mj-inbox-rail-item-sub',
          'Classified from existing thread metadata. Run AI Triage to refresh detailed reasoning.',
        ),
      );
    }

    if (this.provenanceActionFeedback) {
      const fb = CreateEl(
        doc,
        'div',
        this.provenanceActionFeedback.IsError
          ? 'mj-inbox-provenance-feedback mj-inbox-provenance-feedback--error'
          : 'mj-inbox-provenance-feedback',
        this.provenanceActionFeedback.Text,
      );
      fb.dataset['testid'] = 'inbox-provenance-action-feedback';
      popover.appendChild(fb);
    }

    if (this.options.OnOpenTriageSettings) {
      const foot = CreateEl(doc, 'div', 'mj-inbox-provenance-footer');
      const tuneBtn = CreateBtn(
        doc,
        'mj-inbox-btn-subtle',
        'Tune in Settings',
        'inbox-provenance-tune-btn',
      );
      this.listeners.Add(tuneBtn, 'click', (evt) => {
        evt.stopPropagation();
        this.provenancePopoverOpen = false;
        this.Render();
        this.options.OnOpenTriageSettings?.();
      });
      foot.appendChild(tuneBtn);
      popover.appendChild(foot);
    }

    return popover;
  }

  private buildRecommendedActionItem(
    doc: Document,
    thread: InboxThreadModel,
    action: InboxRecommendedActionModel,
  ): HTMLElement {
    const wrap = CreateEl(doc, 'div', 'mj-inbox-recommended-action-wrap');
    const isConfirming = this.confirmingActionKey === action.Key;
    const isRunning = this.executingActionKey === action.Key;
    const displayLabel = action.Label?.trim() || action.Key;

    if (isConfirming) {
      const confirmRow = CreateEl(doc, 'div', 'mj-inbox-recommended-confirm');
      confirmRow.dataset['testid'] = `inbox-recommended-confirm-${action.Key}`;
      confirmRow.appendChild(
        CreateEl(doc, 'span', 'mj-inbox-rail-item-sub', `Confirm "${displayLabel}"?`),
      );
      const btns = CreateEl(doc, 'div', 'mj-inbox-recommended-confirm-btns');
      // MJ Convention: Primary Confirm LEFT, Cancel RIGHT
      const confirmBtn = CreateBtn(
        doc,
        'mj-inbox-btn-primary mj-inbox-btn-compact',
        isRunning ? 'Running…' : 'Confirm',
        `inbox-recommended-confirm-yes-${action.Key}`,
      );
      confirmBtn.disabled = isRunning;
      this.listeners.Add(confirmBtn, 'click', (evt) => {
        evt.stopPropagation();
        void this.executeRecommendedAction(thread, action, true);
      });
      const cancelBtn = CreateBtn(
        doc,
        'mj-inbox-btn-secondary mj-inbox-btn-compact',
        'Cancel',
        `inbox-recommended-confirm-no-${action.Key}`,
      );
      cancelBtn.disabled = isRunning;
      this.listeners.Add(cancelBtn, 'click', (evt) => {
        evt.stopPropagation();
        this.confirmingActionKey = null;
        this.Render();
      });
      btns.append(confirmBtn, cancelBtn);
      confirmRow.appendChild(btns);
      wrap.appendChild(confirmRow);
      return wrap;
    }

    const chip = CreateBtn(
      doc,
      'mj-inbox-chip mj-inbox-recommended-action-chip',
      isRunning ? `${displayLabel}…` : displayLabel,
      `inbox-recommended-action-${action.Key}`,
    );
    chip.disabled = Boolean(this.executingActionKey) || (action.Kind === 'ProviderAction' && !this.options.OnExecuteProviderAction);
    if (action.RequiresConfirmation) {
      chip.title = `${displayLabel} (requires confirmation)`;
    }
    this.listeners.Add(chip, 'click', (evt) => {
      evt.stopPropagation();
      if (action.RequiresConfirmation) {
        this.confirmingActionKey = action.Key;
        this.provenanceActionFeedback = null;
        this.Render();
      } else {
        void this.executeRecommendedAction(thread, action, false);
      }
    });
    wrap.appendChild(chip);
    return wrap;
  }

  private async ensureProvenanceLoaded(threadID: string): Promise<void> {
    if (!this.options.OnExplainThreadTriage || this.provenanceLoading) return;
    if (this.explainedThreadResult && InboxIdsEqual(this.explainedThreadResult.ThreadID, threadID)) {
      return;
    }
    const revEpoch = this.explainRevocationEpoch;
    this.provenanceLoading = true;
    this.Render();
    try {
      const res = await this.options.OnExplainThreadTriage(threadID);
      if (
        !this.isDestroyed &&
        revEpoch === this.explainRevocationEpoch &&
        InboxIdsEqual(this.options.Thread?.ID, threadID)
      ) {
        this.explainedThreadResult = res;
      }
    } catch {
      // Keep thread-level provenance visible if explain call fails transiently.
    } finally {
      if (revEpoch === this.explainRevocationEpoch) {
        this.provenanceLoading = false;
      }
      if (!this.isDestroyed && this.container) {
        this.Render();
      }
    }
  }

  private async executeRecommendedAction(
    thread: InboxThreadModel,
    action: InboxRecommendedActionModel,
    confirmedByHuman: boolean,
  ): Promise<void> {
    if (action.Kind !== 'ProviderAction') {
      this.confirmingActionKey = null;
      this.provenanceActionFeedback = {
        Text: `"${action.Label || action.Key}" is an agent/MJ workflow action — configure it in Settings → Rules.`,
        IsError: false,
      };
      this.Render();
      return;
    }
    if (!this.options.OnExecuteProviderAction || this.executingActionKey) return;
    this.executingActionKey = action.Key;
    this.provenanceActionFeedback = null;
    this.Render();
    try {
      const res = await this.options.OnExecuteProviderAction({
        ThreadID: thread.ID,
        ActionKey: action.Key,
        Params: action.Params,
        ConfirmedByHuman: confirmedByHuman,
      });
      if (res.Success) {
        this.confirmingActionKey = null;
        this.provenanceActionFeedback = {
          Text: `${action.Label || action.Key} completed${res.PropagatedToSource ? ' and synced to source' : ''}.`,
          IsError: false,
        };
      } else if (res.RequiresConfirmation && !confirmedByHuman) {
        this.confirmingActionKey = action.Key;
        this.provenanceActionFeedback = null;
      } else {
        this.confirmingActionKey = null;
        this.provenanceActionFeedback = {
          Text: res.ErrorMessage || `Unable to execute ${action.Label || action.Key}.`,
          IsError: true,
        };
      }
    } catch (err) {
      this.confirmingActionKey = null;
      this.provenanceActionFeedback = {
        Text: err instanceof Error ? err.message : 'Unable to execute provider action.',
        IsError: true,
      };
    } finally {
      this.executingActionKey = null;
      if (!this.isDestroyed && this.container) {
        this.Render();
      }
    }
  }

  private async handleTriageThread(threadID: string): Promise<void> {
    if (!this.options.OnTriageThread) return;
    const key = threadID.toLowerCase();
    if (this.triagingThreadIds.has(key)) return;
    this.triagingThreadIds.add(key);
    this.Render();
    try {
      await this.options.OnTriageThread(threadID);
    } finally {
      this.triagingThreadIds.delete(key);
      if (!this.isDestroyed && this.container) {
        this.Render();
      }
    }
  }

  private makeActionBtn(
    doc: Document,
    thread: InboxThreadModel,
    action: InboxThreadActionKind,
    label: string,
    testId: string,
  ): HTMLButtonElement {
    const icons: Record<InboxThreadActionKind, string> = {
      MarkRead: 'fa-regular fa-envelope-open', MarkUnread: 'fa-regular fa-envelope',
      Archive: 'fa-solid fa-box-archive', Reopen: 'fa-solid fa-box-open',
      Snooze: 'fa-regular fa-clock', Star: 'fa-regular fa-star', Unstar: 'fa-solid fa-star',
      Delete: 'fa-regular fa-trash-can', Restore: 'fa-solid fa-rotate-left', PermanentDelete: 'fa-solid fa-trash-can',
    };
    const btn = CreateInboxIconButton(doc, icons[action], label, testId);
    btn.dataset['skipAutoMarkRead'] = 'true';
    btn.dataset['action'] =
      action === 'MarkUnread'
        ? 'mark-unread'
        : action === 'MarkRead'
          ? 'mark-read'
          : action.toLowerCase();
    btn.appendChild(CreateEl(doc, 'span', 'mj-inbox-sr-only', label));
    this.listeners.Add(btn, 'click', () => {
      void this.triggerThreadAction(thread.ID, action);
    });
    return btn;
  }

  private async triggerThreadAction(threadID: string, action: InboxThreadActionKind): Promise<void> {
    if (this.options.OnExecuteThreadAction) {
      await this.options.OnExecuteThreadAction(threadID, action);
      return;
    }
    const before = new BeforeThreadActionEventArgs(threadID, action);
    this.options.OnBeforeThreadAction?.(before);
    if (before.Cancel) {
      return;
    }
    let ok = false;
    let errorMessage: string | null = null;
    try {
      ok = this.options.OnThreadAction ? await this.options.OnThreadAction(threadID, action) : true;
    } catch (err) {
      ok = false;
      errorMessage = err instanceof Error ? err.message : String(err);
    }
    this.options.OnAfterThreadAction?.(new AfterThreadActionEventArgs(threadID, action, ok, errorMessage));
  }

  private buildMessagesSection(doc: Document, thread: InboxThreadModel): HTMLElement {
    const visibleMessages = thread.Messages.filter((m) => !this.isHiddenRestoredUndoMessage(m));
    if (this.isChatStreamMode(thread)) {
      return this.buildChatStreamSection(doc, thread, visibleMessages);
    }

    const timeline = this.options.ThreadViewMode === 'timeline';
    const list = CreateEl(doc, 'div', timeline ? 'mj-inbox-turns mj-inbox-timeline' : 'mj-inbox-turns mj-inbox-classic');
    if (thread.HydrationError) {
      list.appendChild(this.buildHydrationErrorBanner(doc, thread));
      // Never render stale previously cached messages when live reauthorization/hydration failed (R2-H10).
      if (!thread.IsHydrated || thread.Messages.length === 0) {
        return list;
      }
    }
    if (this.shouldShowThreadLoadingSkeleton(thread, visibleMessages)) {
      list.appendChild(this.buildThreadLoadingSkeleton(doc, thread, false));
      return list;
    }
    const threshold = this.options.BusyChatCollapseThreshold ?? DEFAULT_BUSY_CHAT_COLLAPSE_THRESHOLD;
    const surface = DecideSurface(thread, threshold);
    const isExpanded = this.expandedCollapsedThreads.has(thread.ID);

    // Hide ONLY user-undone messages whose text has been restored; always show server-cancelled
    // (OutboxError) or unrestored cancelled messages so users never lose text or miss blocked sends.
    let messagesToRender = visibleMessages;
    if (surface.ShouldCollapse && !isExpanded && visibleMessages.length > surface.VisibleTailCount) {
      const banner = CreateEl(doc, 'div', 'mj-inbox-collapsed-banner');
      banner.dataset['testid'] = 'inbox-collapsed-banner';
      banner.appendChild(CreateEl(doc, 'span', undefined, surface.Reason ?? 'Busy conversation collapsed.'));
      const expandBtn = CreateBtn(doc, 'mj-inbox-btn-subtle', `Show all ${visibleMessages.length}`, 'inbox-expand-collapsed');
      this.listeners.Add(expandBtn, 'click', () => {
        this.expandedCollapsedThreads.add(thread.ID);
        this.Render();
      });
      banner.appendChild(expandBtn);
      list.appendChild(banner);
      messagesToRender = visibleMessages.slice(-surface.VisibleTailCount);
    }

    // Group older mail, but never hide draft or outbox actions behind a history disclosure.
    const earlier = messagesToRender.slice(0, -2);
    const grouped = !timeline && !surface.ShouldCollapse && earlier.length >= 2 && earlier.every(IsRealInboxMessage);
    if (grouped) {
      const expanded = this.expandedHistory.has(thread.ID);
      const history = CreateBtn(doc, 'mj-inbox-history', (expanded ? 'Hide ' : '') + earlier.length + ' earlier messages', 'inbox-earlier-messages');
      history.setAttribute('aria-expanded', String(expanded));
      this.listeners.Add(history, 'click', () => {
        if (expanded) this.expandedHistory.delete(thread.ID);
        else this.expandedHistory.add(thread.ID);
        this.Render();
      });
      list.appendChild(history);
      if (!expanded) messagesToRender = messagesToRender.slice(-2);
    }
    const lastIndex = messagesToRender.length - 1;
    for (let i = 0; i < messagesToRender.length; i++) {
      const message = messagesToRender[i]!;
      const isLatest = i === lastIndex;
      const forceExpanded =
        isLatest ||
        Boolean(message.IsDraft) ||
        message.TrustState === 'Quarantined' ||
        message.SanitizerStatus === 'Held' ||
        message.SanitizerStatus === 'Flagged' ||
        (message.OutboxState !== undefined && message.OutboxState !== 'None' && message.OutboxState !== 'Sent');
      const override = this.messageExpandedOverrides.get(message.ID.toLowerCase());
      const isExpanded = override ?? (forceExpanded || grouped || timeline);
      if (!isExpanded && messagesToRender.length > 1) {
        list.appendChild(this.buildCollapsedMessageBar(doc, thread, message));
      } else {
        list.appendChild(this.buildMessageCard(doc, thread, message, messagesToRender.length > 1 && !forceExpanded));
      }
    }
    return list;
  }

  private shouldShowThreadLoadingSkeleton(
    thread: InboxThreadModel,
    visibleMessages: ReadonlyArray<InboxMessageModel>,
  ): boolean {
    if (thread.HydrationError || visibleMessages.length > 0 || thread.IsHydrated === true) {
      return false;
    }
    return Boolean(this.options.LoadingThread) || thread.IsHydrated === false;
  }

  private buildThreadLoadingSkeleton(
    doc: Document,
    thread: InboxThreadModel,
    isChat: boolean,
  ): HTMLElement {
    const wrap = CreateEl(doc, 'div', 'mj-inbox-thread-skeleton');
    wrap.setAttribute('role', 'status');
    wrap.setAttribute('aria-busy', 'true');
    wrap.setAttribute('aria-live', 'polite');
    wrap.dataset['testid'] = 'inbox-thread-loading-skeleton';
    wrap.dataset['mode'] = isChat ? 'chat' : 'email';

    const statusBar = CreateEl(doc, 'div', 'mj-inbox-thread-skeleton-status');
    const spinner = CreateEl(doc, 'i', 'fa-solid fa-circle-notch fa-spin mj-inbox-thread-skeleton-spinner');
    spinner.setAttribute('aria-hidden', 'true');
    const expectedCount = thread.MessageCount > 1 ? thread.MessageCount : 0;
    const statusLabel = expectedCount > 1 ? `Loading ${expectedCount} messages...` : 'Loading conversation...';
    statusBar.append(spinner, CreateEl(doc, 'span', 'mj-inbox-thread-skeleton-label', statusLabel));

    const participantNames = this.collectOptimisticParticipantNames(thread);
    if (participantNames.length > 0) {
      const pWrap = CreateEl(
        doc,
        'span',
        'mj-inbox-thread-skeleton-participants',
        participantNames.join(', '),
      );
      pWrap.dataset['testid'] = 'inbox-thread-skeleton-participants';
      statusBar.appendChild(pWrap);
    }
    wrap.appendChild(statusBar);

    const cardCount = isChat
      ? 3
      : Math.min(3, Math.max(2, thread.MessageCount > 0 ? thread.MessageCount : 2));

    if (isChat) {
      for (let i = 0; i < cardCount; i++) {
        const isSelf = i === 1;
        const row = CreateEl(
          doc,
          'div',
          isSelf
            ? 'mj-inbox-chat-skeleton-row mj-inbox-chat-skeleton-row--self'
            : 'mj-inbox-chat-skeleton-row',
        );
        row.setAttribute('aria-hidden', 'true');
        if (!isSelf) {
          row.appendChild(CreateEl(doc, 'span', 'mj-inbox-skeleton-shimmer mj-inbox-skeleton-avatar'));
        }
        const bubble = CreateEl(doc, 'div', 'mj-inbox-chat-skeleton-bubble');
        bubble.append(
          CreateEl(doc, 'span', 'mj-inbox-skeleton-shimmer mj-inbox-skeleton-bar mj-inbox-skeleton-bar--meta'),
          CreateEl(doc, 'span', 'mj-inbox-skeleton-shimmer mj-inbox-skeleton-bar mj-inbox-skeleton-bar--long'),
          CreateEl(doc, 'span', 'mj-inbox-skeleton-shimmer mj-inbox-skeleton-bar mj-inbox-skeleton-bar--med'),
        );
        row.appendChild(bubble);
        wrap.appendChild(row);
      }
      return wrap;
    }

    for (let i = 0; i < cardCount; i++) {
      const card = CreateEl(doc, 'div', 'mj-inbox-msg-skeleton-card');
      card.setAttribute('aria-hidden', 'true');
      const head = CreateEl(doc, 'div', 'mj-inbox-msg-skeleton-head');
      head.appendChild(CreateEl(doc, 'span', 'mj-inbox-skeleton-shimmer mj-inbox-skeleton-avatar'));
      const headText = CreateEl(doc, 'div', 'mj-inbox-msg-skeleton-head-text');
      headText.append(
        CreateEl(doc, 'span', 'mj-inbox-skeleton-shimmer mj-inbox-skeleton-bar mj-inbox-skeleton-bar--sender'),
        CreateEl(doc, 'span', 'mj-inbox-skeleton-shimmer mj-inbox-skeleton-bar mj-inbox-skeleton-bar--meta'),
      );
      head.appendChild(headText);
      head.appendChild(CreateEl(doc, 'span', 'mj-inbox-skeleton-shimmer mj-inbox-skeleton-bar mj-inbox-skeleton-bar--time'));

      const body = CreateEl(doc, 'div', 'mj-inbox-msg-skeleton-body');
      body.append(
        CreateEl(doc, 'span', 'mj-inbox-skeleton-shimmer mj-inbox-skeleton-bar mj-inbox-skeleton-bar--full'),
        CreateEl(doc, 'span', 'mj-inbox-skeleton-shimmer mj-inbox-skeleton-bar mj-inbox-skeleton-bar--long'),
        CreateEl(
          doc,
          'span',
          i === cardCount - 1
            ? 'mj-inbox-skeleton-shimmer mj-inbox-skeleton-bar mj-inbox-skeleton-bar--med'
            : 'mj-inbox-skeleton-shimmer mj-inbox-skeleton-bar mj-inbox-skeleton-bar--short',
        ),
      );
      card.append(head, body);
      wrap.appendChild(card);
    }

    return wrap;
  }

  private collectOptimisticParticipantNames(thread: InboxThreadModel): string[] {
    const seen = new Set<string>();
    const names: string[] = [];
    const maxNames = 4; // cap optimistic participant preview list cleanly in the skeleton status row
    const add = (raw: string | null | undefined): void => {
      const clean = (raw ?? '').trim();
      if (!clean || names.length >= maxNames) return;
      const key = clean.toLowerCase();
      if (!seen.has(key)) {
        seen.add(key);
        names.push(clean);
      }
    };
    add(thread.SenderName || thread.SenderAddress);
    for (const p of thread.Participants ?? []) {
      add(p.Name || p.Address);
    }
    return names;
  }

  private buildHydrationErrorBanner(doc: Document, thread: InboxThreadModel): HTMLElement {
    const errBox = CreateEl(doc, 'div', 'mj-inbox-preflight');
    errBox.dataset['testid'] = 'inbox-hydration-error';
    errBox.dataset['severity'] = 'Blocking';
    const row = CreateEl(doc, 'div', 'mj-inbox-toast-row');
    row.appendChild(CreateEl(doc, 'span', undefined, `Unable to load messages: ${thread.HydrationError}`));
    if (this.options.OnRetryHydrateThread) {
      const retryBtn = CreateBtn(doc, 'mj-inbox-btn-secondary', 'Retry', 'inbox-hydration-retry-btn');
      this.listeners.Add(retryBtn, 'click', () => {
        void this.options.OnRetryHydrateThread?.(thread.ID);
      });
      row.appendChild(retryBtn);
    }
    errBox.appendChild(row);
    return errBox;
  }

  private buildChatStreamSection(
    doc: Document,
    thread: InboxThreadModel,
    visibleMessages: ReadonlyArray<InboxMessageModel>,
  ): HTMLElement {
    const container = CreateEl(doc, 'div', 'mj-inbox-chat-stream-shell');
    if (thread.HydrationError) {
      container.appendChild(this.buildHydrationErrorBanner(doc, thread));
      if (!thread.IsHydrated || thread.Messages.length === 0) {
        return container;
      }
    }
    if (this.shouldShowThreadLoadingSkeleton(thread, visibleMessages)) {
      container.appendChild(this.buildThreadLoadingSkeleton(doc, thread, true));
      return container;
    }

    const threadKey = thread.ID.toLowerCase();
    const visibleCount = this.chatVisibleCountByThread.get(threadKey) ?? DEFAULT_CHAT_INITIAL_VISIBLE_COUNT;
    const offers = this.options.MessageActionOffers ?? [];

    const loadEarlier = (preserveButtonFocus: boolean): void => {
      const scrollEl = this.getScrollContainer();
      if (scrollEl) {
        this.pendingChatPrependScrollAdjust = {
          PrevScrollTop: scrollEl.scrollTop,
          PrevScrollHeight: scrollEl.scrollHeight,
        };
      }
      const nextVisible = visibleCount + CHAT_LOAD_EARLIER_PAGE_SIZE;
      this.chatVisibleCountByThread.set(threadKey, nextVisible);
      if (preserveButtonFocus) {
        const remainingHidden = Math.max(0, visibleMessages.length - nextVisible);
        if (remainingHidden > 0) {
          this.pendingFocusRestoreTestId = 'inbox-chat-load-earlier';
        } else {
          const firstMsg = visibleMessages[0];
          this.pendingFocusRestoreTestId = firstMsg ? `inbox-chat-action-reply-${firstMsg.ID}` : null;
        }
      }
      this.Render();
    };

    const threadCaps = ResolveThreadCapabilities(thread, this.options.ChannelTypes);
    const isChannelThread = IsChannelThreadedModel(threadCaps);
    const streamRenderCtx = {
      Document: doc,
      Thread: thread,
      ChannelTypes: this.options.ChannelTypes,
      VisibleMessages: visibleMessages,
      VisibleCount: visibleCount,
      CurrentUserAddress: this.options.CurrentUserAddress,
      AccountAddress: this.options.AccountAddress,
      AllLinks: this.links,
      Listeners: this.listeners,
      RawViewMessageIds: this.chatRawViewMessageIds,
      ExpandedQuoteMessageIds: this.expandedQuoteMessageIds,
      OpenMessageActionsMenuId: this.openMessageActionsMenuId,
      OpenOverflowMenuMsgId: this.openOverflowMenuMsgId,
      OnToggleOverflowMenu: (messageID: string) => {
        const nextOpen = InboxIdsEqual(this.openOverflowMenuMsgId, messageID) ? null : messageID;
        this.openOverflowMenuMsgId = nextOpen;
        if (nextOpen) {
          const targetMsg = thread.Messages.find((m) => InboxIdsEqual(m.ID, nextOpen));
          if (targetMsg) {
            this.ensurePerMessageOffersLoaded(thread, targetMsg);
          }
        }
        this.Render();
      },
      MessageActionOffers: offers,
      CanShowMessageActions: (message: InboxMessageModel) => {
        const isNotSent = message.OutboxState === 'Cancelled' || message.OutboxState === 'Failed';
        const isPersistedDraft =
          Boolean(message.IsDraft) && (!message.OutboxState || message.OutboxState === 'None');
        if (!this.options.OnExecuteMessageAction || isPersistedDraft || isNotSent) {
          return false;
        }
        const resolved = this.resolveOffersForMessage(thread, message, offers);
        return resolved.length > 0;
      },
      BuildMessageActionsDropdown: (message: InboxMessageModel) =>
        this.buildMessageActionsDropdown(doc, thread, message, offers),
      AppendOverflowMessageActions: (menu: HTMLElement, message: InboxMessageModel) => {
        const resolved = this.resolveOffersForMessage(thread, message, offers);
        this.appendMessageActionMenuItems(
          doc,
          menu,
          message,
          resolved,
          Boolean(this.options.ExecutingMessageActionOfferID),
        );
      },
      SupportsQuoteReply: threadCaps.SupportsQuoteReply,
      IsReactionCapable: threadCaps.SupportsReactions,
      ReactionCapabilities: threadCaps.ReactionCapabilities,
      OpenMoreReactionsMsgId: this.openMoreReactionsMsgId,
      GetEffectiveReactions: (message: InboxMessageModel) => this.getEffectiveReactions(message),
      GetReactionError: (messageID: string) => this.reactionErrorByMsgId.get(messageID.toLowerCase()) ?? null,
      OnToggleReaction: (
        message: InboxMessageModel,
        reactionType: string,
        emoji: string,
        action: 'add' | 'remove',
      ) => {
        void this.handleToggleReaction(message, reactionType, emoji, action);
      },
      OnToggleMoreReactionsPicker: (messageID: string) => {
        this.openMoreReactionsMsgId = InboxIdsEqual(this.openMoreReactionsMsgId, messageID)
          ? null
          : messageID;
        this.Render();
      },
      OnOpenEmojiPicker: (message: InboxMessageModel, anchorEl: HTMLElement) => {
        this.openEmojiPickerForMessage(message, anchorEl);
      },
      OnDismissReactionError: (messageID: string) => {
        if (this.reactionErrorByMsgId.delete(messageID.toLowerCase())) {
          this.Render();
        }
      },
      OnBindReactionPillHover: (
        anchorEl: HTMLElement,
        hoverTargetEl: HTMLElement,
        message: InboxMessageModel,
        reaction: InboxMessageReactionModel,
        allReactions: ReadonlyArray<InboxMessageReactionModel>,
      ) => {
        this.bindReactionPillHovercard(anchorEl, hoverTargetEl, message, reaction, allReactions);
      },
      OnBindPersonHover: (
        anchorEl: HTMLElement,
        hoverTargetEl: HTMLElement,
        seed: InboxPersonIdentitySeed,
        key: string,
        pinOnClick?: boolean,
      ) => {
        this.bindPersonHoverTrigger(anchorEl, hoverTargetEl, seed, key, pinOnClick);
      },
      BindEntityTrigger: (btn: HTMLButtonElement, link: InboxEntityLinkModel) => {
        this.previewHost?.BindTrigger(btn, link, 'inline', this.listeners);
      },
      ResolveParticipantAvatar: this.options.OnResolveParticipantAvatar,
      BuildAttachmentsRow: (message: InboxMessageModel) => this.buildAttachmentsRow(doc, message),
      BuildSpecialStateBanner: (message: InboxMessageModel) => this.buildChatSpecialStateBanner(doc, thread, message),
      OnLoadEarlier: () => loadEarlier(true),
      OnToggleRawView: (messageID: string) => {
        const key = messageID.toLowerCase();
        if (this.chatRawViewMessageIds.has(key)) {
          this.chatRawViewMessageIds.delete(key);
        } else {
          this.chatRawViewMessageIds.add(key);
        }
        this.pendingFocusRestoreTestId = `inbox-chat-action-raw-${messageID}`;
        this.Render();
      },
      OnToggleExpandQuote: (messageID: string) => {
        const key = messageID.toLowerCase();
        if (this.expandedQuoteMessageIds.has(key)) {
          this.expandedQuoteMessageIds.delete(key);
        } else {
          this.expandedQuoteMessageIds.add(key);
        }
        this.pendingFocusRestoreTestId = `inbox-chat-quote-toggle-${messageID}`;
        this.Render();
      },
      OnReplyToMessage: this.options.OnReplyToMessage,
      OnQuoteMessage: this.options.OnQuoteMessage,
      OnCopyMessage: (_message: InboxMessageModel, plainText: string) =>
        this.handleCopyMessageText(doc, plainText),
      OnOpenAttachModal: this.options.OnOpenAttachModal,
      OnMessageContextMenu: this.options.OnMessageContextMenu,
    };

    if (isChannelThread) {
      const channelResult = RenderChannelThreadView(streamRenderCtx);
      container.appendChild(channelResult.Element);
      return container;
    }

    const result = RenderChatStreamList(streamRenderCtx);

    container.appendChild(result.Element);

    // Passive scroll-up lazy loading when earlier chat history exists above the fold.
    const scrollEl = this.getScrollContainer();
    if (scrollEl && result.Plan.HiddenEarlierCount > 0) {
      const topScrollThresholdPx = 48; // trigger earlier-page load when scrolled within 48px of top
      this.listeners.Add(
        scrollEl,
        'scroll',
        () => {
          if (this.isAutoLoadingEarlier || this.isDestroyed) return;
          if (scrollEl.scrollHeight <= scrollEl.clientHeight) return;
          if (scrollEl.scrollTop <= topScrollThresholdPx) {
            this.isAutoLoadingEarlier = true;
            try {
              loadEarlier(false);
            } finally {
              this.isAutoLoadingEarlier = false;
            }
          }
        },
        { passive: true },
      );
    }

    return container;
  }

  private buildChatSpecialStateBanner(
    doc: Document,
    thread: InboxThreadModel,
    message: InboxMessageModel,
  ): HTMLElement | null {
    const isCancelled = message.OutboxState === 'Cancelled';
    const isFailed = message.OutboxState === 'Failed';
    if (isCancelled || isFailed) {
      return this.buildNotSentBanner(doc, thread, message, isCancelled);
    }
    const isPersistedDraft =
      Boolean(message.IsDraft) && (!message.OutboxState || message.OutboxState === 'None');
    if (isPersistedDraft) {
      return this.buildDraftBanner(doc, thread, message);
    }
    if (
      message.OutboxState === 'Queued' ||
      message.OutboxState === 'Sending' ||
      message.OutboxState === 'Pending Approval'
    ) {
      return this.buildPendingStatusBanner(doc, message);
    }
    return this.buildMessageQuarantineBanner(doc, message);
  }

  private buildMessageQuarantineBanner(
    doc: Document,
    message: InboxMessageModel,
  ): HTMLElement | null {
    const provenance = BuildInboxMessageProvenance(message, this.options.AgentAccountName);
    if (!provenance.IsQuarantined || !provenance.QuarantineTitle) return null;
    const qBanner = CreateEl(doc, 'div', 'mj-inbox-quarantine-banner');
    qBanner.setAttribute('role', 'alert');
    qBanner.dataset['testid'] = 'inbox-msg-quarantine-banner';
    const qIcon = CreateEl(doc, 'i', 'fa-solid fa-shield-halved mj-inbox-quarantine-banner__icon');
    qIcon.setAttribute('aria-hidden', 'true');
    const qCopy = CreateEl(doc, 'div', 'mj-inbox-quarantine-banner__body');
    const qTitleEl = CreateEl(doc, 'strong', 'mj-inbox-quarantine-banner__title');
    qTitleEl.textContent = provenance.QuarantineTitle;
    qCopy.appendChild(qTitleEl);
    if (provenance.QuarantineDetail) {
      const qDetailEl = CreateEl(doc, 'span', 'mj-inbox-quarantine-banner__detail');
      qDetailEl.textContent = provenance.QuarantineDetail;
      qCopy.appendChild(qDetailEl);
    }
    qBanner.append(qIcon, qCopy);
    return qBanner;
  }

  private handleCopyMessageText(doc: Document, plainText: string): void {
    if (!plainText.trim()) return;
    const text = plainText;
    const clipboard = doc.defaultView?.navigator?.clipboard;
    if (clipboard && typeof clipboard.writeText === 'function') {
      void clipboard.writeText(text).then(
        () => this.options.OnNotifyInfo?.('Message copied to clipboard.'),
        () => this.options.OnNotifyError?.('Unable to copy message to clipboard.'),
      );
      return;
    }
    this.options.OnNotifyError?.('Clipboard access is unavailable in this browser.');
  }

  private buildCollapsedMessageBar(
    doc: Document,
    thread: InboxThreadModel,
    message: InboxMessageModel,
  ): HTMLButtonElement {
    const bar = doc.createElement('button');
    bar.type = 'button';
    bar.className = 'mj-inbox-msg-collapsed';
    bar.dataset['messageId'] = message.ID;
    bar.dataset['testid'] = `inbox-msg-collapsed-${message.ID}`;
    bar.setAttribute('aria-expanded', 'false');

    const left = CreateEl(doc, 'div', 'mj-inbox-msg-collapsed-left');
    const avatar = CreateEl(doc, 'div', 'mj-inbox-avatar', ExtractInitials(message.SenderName));
    avatar.dataset['size'] = 'sm';
    avatar.dataset['tone'] = String(ResolveAvatarToneIndex(message.SenderAddress || message.SenderName));

    const sender = CreateEl(doc, 'span', 'mj-inbox-thread-sender', message.SenderName);
    if (!message.IsDraft) {
      const collapsedSeed = BuildInboxPersonSeed({
        Address: message.SenderAddress,
        DisplayName: message.SenderName || message.SenderAddress,
        ExternalUserID: message.SenderExternalUserID,
        AccountID: thread.AccountID,
        ProviderType: thread.ChannelDriverClass,
        IsUuidAddress: Boolean(message.SenderAddress && IsUuidIdentifier(message.SenderAddress)),
      });
      this.bindPersonHoverTrigger(avatar, avatar, collapsedSeed, `collapsed-avatar::${message.ID}`, false);
      this.bindPersonHoverTrigger(sender, sender, collapsedSeed, `collapsed-sender::${message.ID}`, false);
    }
    const cleanPreview = SplitPlainTextBodySegments(message.BodyPlainText || '').MainBody.replace(/\s+/g, ' ').trim();
    const snippet = CreateEl(
      doc,
      'span',
      'mj-inbox-msg-collapsed-snippet',
      cleanPreview || message.Subject || '(No text preview)',
    );
    left.append(avatar, sender, snippet);

    const right = CreateEl(doc, 'div', 'mj-inbox-msg-collapsed-right');
    const attCount = (message.Attachments ?? []).filter((a) => a.IsInline !== true).length;
    if (attCount > 0) {
      const attBadge = CreateEl(doc, 'span', 'mj-inbox-chip mj-inbox-collapsed-att-chip');
      attBadge.dataset['testid'] = `inbox-msg-collapsed-att-${message.ID}`;
      const names = (message.Attachments ?? [])
        .filter((a) => a.IsInline !== true)
        .map((a) => `${a.FileName} (${FormatAttachmentSize(a.SizeBytes)})`)
        .join(', ');
      attBadge.title = names;
      const clipIcon = CreateEl(doc, 'i', 'fa-solid fa-paperclip');
      clipIcon.setAttribute('aria-hidden', 'true');
      attBadge.append(clipIcon, doc.createTextNode(String(attCount)));
      right.appendChild(attBadge);
    }
    right.appendChild(CreateEl(doc, 'span', 'mj-inbox-thread-time', FormatShortTime(message.SentOrReceivedAt)));
    const chev = CreateEl(doc, 'i', 'fa-solid fa-chevron-down');
    chev.setAttribute('aria-hidden', 'true');
    right.appendChild(chev);

    bar.append(left, right);
    this.listeners.Add(bar, 'click', () => {
      this.messageExpandedOverrides.set(message.ID.toLowerCase(), true);
      this.ensurePerMessageOffersLoaded(thread, message);
      this.Render();
    });
    return bar;
  }

  private isHiddenRestoredUndoMessage(message: InboxMessageModel): boolean {
    if (message.OutboxState !== 'Cancelled') {
      return false;
    }
    if (message.OutboxError && message.OutboxError.trim().length > 0) {
      return false;
    }
    const hiddenIds = this.options.HiddenUndoneMessageIDs;
    if (!hiddenIds || hiddenIds.length === 0) {
      return false;
    }
    return hiddenIds.some((id) => InboxIdsEqual(id, message.ID));
  }

  private buildMessageCard(
    doc: Document,
    thread: InboxThreadModel,
    message: InboxMessageModel,
    canCollapse = false,
  ): HTMLElement {
    const isCancelled = message.OutboxState === 'Cancelled';
    const isFailed = message.OutboxState === 'Failed';
    const isNotSent = isCancelled || isFailed;
    const isPersistedDraft =
      Boolean(message.IsDraft) && (!message.OutboxState || message.OutboxState === 'None');
    const isQueued = message.OutboxState === 'Queued';
    const isSending = message.OutboxState === 'Sending';
    const isPendingApproval = message.OutboxState === 'Pending Approval';

    const cardClass = isNotSent
      ? 'mj-inbox-msg-card mj-inbox-msg-card-not-sent'
      : isPersistedDraft
        ? 'mj-inbox-msg-card mj-inbox-msg-card-draft'
        : isPendingApproval
          ? 'mj-inbox-msg-card mj-inbox-msg-card-approval'
          : isQueued || isSending
            ? 'mj-inbox-msg-card mj-inbox-msg-card-pending'
            : 'mj-inbox-msg-card';

    const card = CreateEl(doc, 'article', cardClass);
    card.dataset['messageId'] = message.ID;
    card.dataset['testid'] = `inbox-msg-${message.ID}`;
    if (InboxIdsEqual(this.openMoreReactionsMsgId, message.ID)) {
      card.dataset['actionsOpen'] = 'true';
    }
    if (message.OutboxState && message.OutboxState !== 'None') {
      card.dataset['outboxState'] = message.OutboxState;
    }
    if (isPersistedDraft) {
      card.dataset['draft'] = 'true';
    }
    if (this.options.OnMessageContextMenu) {
      this.listeners.Add(card, 'contextmenu', (evt) => {
        if (IsEditableDomTarget(evt.target)) return;
        // Preserve native browser context menu when the user has highlighted text or right-clicked a hyperlink.
        if (evt.target instanceof Element && evt.target.closest('a[href]')) return;
        const selectedText = doc.getSelection?.()?.toString().trim() ?? '';
        if (selectedText.length > 0) return;
        evt.preventDefault();
        this.options.OnMessageContextMenu?.(thread, message, evt as MouseEvent);
      });
    }

    const displaySenderName =
      isPersistedDraft && (!message.SenderName || message.SenderName === 'Unknown')
        ? 'Draft'
        : ResolveThreadDisplaySenderName(
            message.SenderName,
            message.SenderAddress,
            message.Subject || thread.Subject,
          );
    const rawSub = isPersistedDraft && !message.SenderAddress ? 'Unsent draft' : (message.SenderAddress || '');
    const displaySenderSub =
      rawSub && !IsUuidIdentifier(rawSub) && rawSub.toLowerCase() !== displaySenderName.toLowerCase()
        ? rawSub
        : '';

    const head = CreateEl(doc, 'div', 'mj-inbox-msg-head');
    const author = CreateEl(doc, 'div', 'mj-inbox-msg-author');
    const avatar = CreateEl(doc, 'div', 'mj-inbox-avatar', ExtractInitials(displaySenderName));
    avatar.dataset['tone'] = String(ResolveAvatarToneIndex(message.SenderAddress || displaySenderName));
    const avatarLookupId =
      (message.SenderAddress && !IsUuidIdentifier(message.SenderAddress) && message.SenderAddress.includes('@')
        ? message.SenderAddress
        : null) ??
      message.SenderExternalUserID ??
      null;
    AttachLazyAvatarPhoto(avatar, thread.AccountID, avatarLookupId, this.options.OnResolveParticipantAvatar, displaySenderName);
    const senderSeed = BuildInboxPersonSeed({
      Address: message.SenderAddress,
      DisplayName: displaySenderName,
      ExternalUserID: message.SenderExternalUserID,
      AccountID: thread.AccountID,
      ProviderType: thread.ChannelDriverClass,
      IsUuidAddress: Boolean(message.SenderAddress && IsUuidIdentifier(message.SenderAddress)),
    });
    if (!isPersistedDraft) {
      avatar.tabIndex = 0;
      avatar.setAttribute('role', 'button');
      avatar.setAttribute('aria-label', `View profile for ${displaySenderName}`);
      avatar.dataset['testid'] = `inbox-sender-avatar-${message.ID}`;
      this.bindPersonHoverTrigger(avatar, avatar, senderSeed, `msg-avatar::${message.ID}`, true);
    }
    author.appendChild(avatar);

    const authorInfo = CreateEl(doc, 'div');
    authorInfo.style.minWidth = '0';
    const senderNameEl = CreateEl(doc, 'div', 'mj-inbox-thread-sender', displaySenderName);
    senderNameEl.dataset['testid'] = `inbox-sender-name-${message.ID}`;
    if (!isPersistedDraft) {
      senderNameEl.classList.add('mj-inbox-person-trigger-inline');
      senderNameEl.tabIndex = 0;
      senderNameEl.setAttribute('role', 'button');
      senderNameEl.setAttribute('aria-label', `View profile for ${displaySenderName}`);
      this.bindPersonHoverTrigger(senderNameEl, senderNameEl, senderSeed, `msg-sender::${message.ID}`, true);
    }
    authorInfo.appendChild(senderNameEl);
    if (displaySenderSub) {
      authorInfo.appendChild(CreateEl(doc, 'div', 'mj-inbox-rail-item-sub', displaySenderSub));
    }
    const isGroupChat = IsChatChannelThread(thread);
    const recipientsChips = isGroupChat ? null : this.buildRecipientChipsRow(doc, thread, message);
    if (recipientsChips) {
      authorInfo.appendChild(recipientsChips);
    }
    author.appendChild(authorInfo);

    const hasHtml = Boolean(message.BodyHTML && message.BodyHTML.trim());
    const hasPlain = Boolean(message.BodyPlainText && message.BodyPlainText.trim());
    const showHtml = this.shouldRenderHtmlBody(message);

    const headRight = CreateEl(doc, 'div', 'mj-inbox-msg-head-right');
    if (isNotSent) {
      const notSentBadge = CreateEl(doc, 'span', 'mj-inbox-chip mj-inbox-chip-not-sent', 'Not sent');
      notSentBadge.dataset['testid'] = `inbox-msg-not-sent-badge-${message.ID}`;
      headRight.appendChild(notSentBadge);
    } else if (isPersistedDraft) {
      const draftBadge = CreateEl(doc, 'span', 'mj-inbox-chip mj-inbox-chip-draft', 'Draft — not sent');
      draftBadge.dataset['testid'] = `inbox-msg-draft-badge-${message.ID}`;
      headRight.appendChild(draftBadge);
    } else if (isPendingApproval) {
      const approvalBadge = CreateEl(doc, 'span', 'mj-inbox-chip mj-inbox-chip-approval', 'Pending Approval');
      approvalBadge.dataset['testid'] = `inbox-msg-status-badge-${message.ID}`;
      headRight.appendChild(approvalBadge);
    } else if (isQueued) {
      const queuedBadge = CreateEl(doc, 'span', 'mj-inbox-chip mj-inbox-chip-pending', 'Queued');
      queuedBadge.dataset['testid'] = `inbox-msg-status-badge-${message.ID}`;
      headRight.appendChild(queuedBadge);
    } else if (isSending) {
      const sendingBadge = CreateEl(doc, 'span', 'mj-inbox-chip mj-inbox-chip-pending', 'Sending');
      sendingBadge.dataset['testid'] = `inbox-msg-status-badge-${message.ID}`;
      headRight.appendChild(sendingBadge);
    }
    const isDarkTheme = IsDocumentDarkTheme(doc);
    const defaultLightPaper = this.options.HtmlEmailCanvasMode === 'light-paper';
    const forceLightCanvas = defaultLightPaper
      ? !this.lightCanvasMessageIds.has(message.ID)
      : this.lightCanvasMessageIds.has(message.ID);
    if (showHtml && isDarkTheme) {
      const canvasBtn = CreateInboxIconButton(
        doc,
        forceLightCanvas ? 'fa-solid fa-moon' : 'fa-solid fa-sun',
        forceLightCanvas ? 'Dark background' : 'Light background',
        `inbox-msg-canvas-toggle-${message.ID}`,
      );
      canvasBtn.setAttribute('aria-pressed', String(forceLightCanvas));
      this.listeners.Add(canvasBtn, 'click', () => {
        if (this.lightCanvasMessageIds.has(message.ID)) {
          this.lightCanvasMessageIds.delete(message.ID);
        } else {
          this.lightCanvasMessageIds.add(message.ID);
        }
        this.Render();
      });
      headRight.appendChild(canvasBtn);
    }
    if (hasHtml && hasPlain) {
      const toggleHtmlBtn = CreateBtn(
        doc,
        'mj-inbox-btn-subtle',
        showHtml ? 'Plain Text' : 'Rich HTML',
        `inbox-msg-html-toggle-${message.ID}`,
      );
      toggleHtmlBtn.setAttribute('aria-pressed', String(!showHtml));
      this.listeners.Add(toggleHtmlBtn, 'click', () => {
        if (this.plainTextViewMessageIds.has(message.ID)) {
          this.plainTextViewMessageIds.delete(message.ID);
        } else {
          this.plainTextViewMessageIds.add(message.ID);
        }
        this.Render();
      });
      headRight.appendChild(toggleHtmlBtn);
    }
    if (canCollapse) {
      const collapseMsgBtn = CreateBtn(doc, 'mj-inbox-pane-collapse-btn', '', `inbox-msg-collapse-${message.ID}`);
      collapseMsgBtn.title = 'Collapse message';
      collapseMsgBtn.setAttribute('aria-label', 'Collapse message');
      const upIcon = CreateEl(doc, 'i', 'fa-solid fa-chevron-up');
      upIcon.setAttribute('aria-hidden', 'true');
      collapseMsgBtn.appendChild(upIcon);
      this.listeners.Add(collapseMsgBtn, 'click', () => {
        this.messageExpandedOverrides.set(message.ID.toLowerCase(), false);
        this.Render();
      });
      headRight.appendChild(collapseMsgBtn);
    }
    const offers = this.options.MessageActionOffers ?? [];
    if (this.options.OnExecuteMessageAction && !isPersistedDraft && !isNotSent) {
      this.ensurePerMessageOffersLoaded(thread, message);
    }
    const resolvedMsgOffers = this.resolveOffersForMessage(thread, message, offers);
    const canShowMsgActions =
      Boolean(this.options.OnExecuteMessageAction) &&
      !isPersistedDraft &&
      !isNotSent &&
      resolvedMsgOffers.length > 0;
    if (canShowMsgActions) {
      headRight.appendChild(this.buildMessageActionsDropdown(doc, thread, message, offers));
    }
    const time = CreateEl(doc, 'span', 'mj-inbox-thread-time', FormatShortTime(message.SentOrReceivedAt));
    time.title = message.SentOrReceivedAt;
    if (this.options.ThreadViewMode === 'timeline' && !Number.isNaN(Date.parse(message.SentOrReceivedAt))) {
      time.textContent = new Date(message.SentOrReceivedAt).toLocaleString(undefined, {
        month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit',
      });
    }
    headRight.appendChild(time);
    head.append(author, headRight);
    card.appendChild(head);

    const provenance = BuildInboxMessageProvenance(message, this.options.AgentAccountName);
    if (provenance.IsQuarantined && provenance.QuarantineTitle) {
      const qBanner = CreateEl(doc, 'div', 'mj-inbox-quarantine-banner');
      qBanner.setAttribute('role', 'alert');
      qBanner.dataset['testid'] = 'inbox-msg-quarantine-banner';
      const qIcon = CreateEl(doc, 'i', 'fa-solid fa-shield-halved mj-inbox-quarantine-banner__icon');
      qIcon.setAttribute('aria-hidden', 'true');
      const qCopy = CreateEl(doc, 'div', 'mj-inbox-quarantine-banner__body');
      const qTitleEl = CreateEl(doc, 'strong', 'mj-inbox-quarantine-banner__title');
      qTitleEl.textContent = provenance.QuarantineTitle;
      qCopy.appendChild(qTitleEl);
      if (provenance.QuarantineDetail) {
        const qDetailEl = CreateEl(doc, 'span', 'mj-inbox-quarantine-banner__detail');
        qDetailEl.textContent = provenance.QuarantineDetail;
        qCopy.appendChild(qDetailEl);
      }
      qBanner.append(qIcon, qCopy);
      card.appendChild(qBanner);
    }

    if (provenance.ShowProvenanceStrip) {
      const strip = CreateEl(doc, 'div', 'mj-inbox-provenance-strip');
      strip.dataset['testid'] = 'inbox-msg-provenance-strip';
      if (provenance.HandledSummary) {
        const handledChip = CreateEl(doc, 'span', 'mj-inbox-provenance-chip mj-inbox-provenance-chip--agent');
        handledChip.dataset['testid'] = 'inbox-msg-agent-handled';
        const botIcon = CreateEl(doc, 'i', 'fa-solid fa-robot');
        botIcon.setAttribute('aria-hidden', 'true');
        handledChip.append(botIcon, doc.createTextNode(` ${provenance.HandledSummary}`));
        strip.appendChild(handledChip);
      }
      if (provenance.RuleLabel) {
        const ruleChip = CreateEl(doc, 'span', 'mj-inbox-provenance-chip mj-inbox-provenance-chip--rule', provenance.RuleLabel);
        ruleChip.dataset['testid'] = 'inbox-msg-rule-label';
        strip.appendChild(ruleChip);
      }
      if (provenance.TrustBadge) {
        const trustChip = CreateEl(
          doc,
          'span',
          `mj-inbox-provenance-chip mj-inbox-provenance-chip--${provenance.TrustBadge.Tone}`,
          provenance.TrustBadge.Label,
        );
        trustChip.dataset['testid'] = 'inbox-msg-trust-badge';
        strip.appendChild(trustChip);
      }
      for (const note of provenance.SanitizerNotes) {
        strip.appendChild(CreateEl(doc, 'span', 'mj-inbox-provenance-chip mj-inbox-provenance-chip--warn', note));
      }
      card.appendChild(strip);
    }

    if (isNotSent) {
      card.appendChild(this.buildNotSentBanner(doc, thread, message, isCancelled));
    } else if (isPersistedDraft) {
      card.appendChild(this.buildDraftBanner(doc, thread, message));
    } else if (isQueued || isSending || isPendingApproval) {
      card.appendChild(this.buildPendingStatusBanner(doc, message));
    }

    const effectiveMeetingInvite = this.getEffectiveMeetingInvite(message);
    if (effectiveMeetingInvite) {
      card.appendChild(this.buildMeetingInviteCardElement(doc, message, effectiveMeetingInvite));
    }

    const activeLinks = this.links.filter(
      (l) =>
        l.State !== 'Dismissed' &&
        l.State !== 'Retracted' &&
        ((!l.MessageID && l.SourceOrigin !== 'SemanticSpan') || InboxIdsEqual(l.MessageID, message.ID)),
    );

    // Render rich sanitized HTML by default when BodyHTML has visible content, or clean typography +
    // inline smart entity links + auto-collapsed quoted replies when viewing plain text.
    const msgKey = message.ID.toLowerCase();
    let inlineQuotedText: string | null = null;
    let htmlQuotedSegment: string | null = null;
    let resolvedCidMapForAttachments: ReadonlyMap<string, string> | null = null;
    const hasVisibleHtml = Boolean(showHtml && message.BodyHTML && HasVisibleHtmlContent(message.BodyHTML));
    if (hasVisibleHtml && message.BodyHTML) {
      const userExplicitlyLoaded = this.allowedRemoteImagesMessageIds.has(msgKey);
      const imagePolicy = EvaluateEmailImagePolicy({
        SenderAddress: message.SenderAddress,
        AccountAddress: this.options.AccountAddress,
        InternalDomains: this.options.InternalDomains,
        TrustedImageSenders: this.options.TrustedImageSenders,
        Subject: message.Subject || thread.Subject,
        BodyHTML: message.BodyHTML,
        BodyPlainText: message.BodyPlainText,
        UserExplicitlyLoaded: userExplicitlyLoaded,
      });

      const sanitizedBody = SanitizeEmailHtml(message.BodyHTML);
      const htmlSplit = SplitHtmlQuotedHistory(sanitizedBody, { IsForwarded: imagePolicy.IsForwarded });
      htmlQuotedSegment = htmlSplit.QuotedHtml;
      const cidDataUrlMap = this.collectCidDataUrlMap(message);
      resolvedCidMapForAttachments = cidDataUrlMap;
      const referencedCids = ExtractCidReferences(
        htmlQuotedSegment ? `${htmlSplit.MainHtml}\n${htmlQuotedSegment}` : htmlSplit.MainHtml,
      );
      const missingCids = referencedCids.filter((cid) => !cidDataUrlMap.has(cid));
      if (missingCids.length > 0) {
        this.ensureInlineCidImagesLoaded(thread.ID, message, missingCids);
      }

      const primaryFrame = CreateSandboxedHtmlFrame(
        doc,
        htmlSplit.MainHtml,
        `Message from ${message.SenderName}`,
        {
          Mentions: {
            Text: message.BodyPlainText ?? '',
            Links: activeLinks,
            Listeners: this.listeners,
            OnIntent: (link, rect, intent, restoreFocus) => {
              if (intent === 'Escape') this.CloseHovercard();
              else if (intent === 'PointerLeave' || intent === 'Blur') this.previewHost?.LeaveVirtualAnchor(link);
              else {
                if (intent === 'Activate') {
                  this.options.OnDetailInteraction?.(thread.ID);
                }
                this.previewHost?.OpenVirtualAnchor(link, rect, intent !== 'PointerEnter', restoreFocus, intent === 'Activate');
              }
            },
            OnLinkActivate: () => {
              this.options.OnDetailInteraction?.(thread.ID);
            },
          },
          IsDarkTheme: isDarkTheme,
          ForceLightCanvas: forceLightCanvas,
          AllowExternalImages: imagePolicy.AllowExternalImages,
          CidDataUrlMap: cidDataUrlMap,
        },
      );

      let quotedFrame: HTMLIFrameElement | null = null;
      const isHtmlQuoteOpen = Boolean(htmlQuotedSegment && this.openQuotedMessageIds.has(message.ID));
      if (htmlQuotedSegment && isHtmlQuoteOpen) {
        // Quoted reply history often embeds third-party external content even when the outer sender
        // is internal/trusted — require explicit user consent before loading remote images inside quotes.
        quotedFrame = CreateSandboxedHtmlFrame(
          doc,
          htmlQuotedSegment,
          `Quoted message from ${message.SenderName}`,
          {
            IsDarkTheme: isDarkTheme,
            ForceLightCanvas: forceLightCanvas,
            AllowExternalImages: userExplicitlyLoaded,
            CidDataUrlMap: cidDataUrlMap,
          },
        );
        quotedFrame.dataset['testid'] = `inbox-msg-quoted-html-${message.ID}`;
      }

      const mainBlockedCount = Number(primaryFrame.dataset['blockedExternalImages'] ?? '0');
      const quotedBlockedCount = quotedFrame
        ? Number(quotedFrame.dataset['blockedExternalImages'] ?? '0')
        : 0;
      const hasBlockedPrimary = !imagePolicy.AllowExternalImages && mainBlockedCount > 0;
      const hasBlockedQuoted = !userExplicitlyLoaded && quotedBlockedCount > 0;
      if (hasBlockedPrimary || hasBlockedQuoted) {
        card.appendChild(
          this.buildImagePrivacyBanner(
            doc,
            message,
            imagePolicy.IsForwarded || (!hasBlockedPrimary && hasBlockedQuoted),
            hasBlockedPrimary && imagePolicy.CanAlwaysTrustSender ? imagePolicy.NormalizedSender : null,
          ),
        );
      }

      card.appendChild(primaryFrame);

      if (htmlQuotedSegment) {
        const quoteWrap = CreateEl(doc, 'div', 'mj-inbox-quote-wrap');
        const toggle = CreateBtn(
          doc,
          'mj-inbox-quote-pill',
          '•••',
          `inbox-msg-quote-toggle-${message.ID}`,
        );
        toggle.setAttribute('aria-expanded', String(isHtmlQuoteOpen));
        toggle.setAttribute('aria-label', isHtmlQuoteOpen ? 'Hide quoted message' : 'Show quoted message');
        toggle.title = isHtmlQuoteOpen ? 'Hide quoted message' : 'Show quoted message';
        this.listeners.Add(toggle, 'click', () => {
          if (this.openQuotedMessageIds.has(message.ID)) {
            this.openQuotedMessageIds.delete(message.ID);
          } else {
            this.openQuotedMessageIds.add(message.ID);
          }
          this.Render();
        });
        quoteWrap.appendChild(toggle);
        if (quotedFrame) {
          quoteWrap.appendChild(quotedFrame);
        }
        card.appendChild(quoteWrap);
      }
    } else {
      const segments = SplitPlainTextBodySegments((message.BodyPlainText || '').replace(/\r\n/g, '\n'));
      inlineQuotedText = segments.QuotedText;

      const hasVisibleAttachments = (message.Attachments ?? []).some((a) => a.IsInline !== true);
      if (segments.MainBody.trim().length > 0 || !hasVisibleAttachments) {
        const body = CreateEl(doc, 'div', 'mj-inbox-msg-body');
        this.appendBodyWithEntityLinks(doc, body, segments.MainBody, activeLinks, 0);
        card.appendChild(body);
      }

      if (segments.Signature) {
        const sigEl = CreateEl(doc, 'div', 'mj-inbox-msg-signature');
        this.appendBodyWithEntityLinks(doc, sigEl, segments.Signature,
          activeLinks.filter(link => link.SourceOrigin !== 'SemanticSpan' && !link.IsAIMatched), segments.SignatureStartOffset);
        card.appendChild(sigEl);
      }
    }

    const effectiveQuotedText = htmlQuotedSegment
      ? null
      : (message.QuotedText && message.QuotedText.trim()) ||
        (inlineQuotedText && inlineQuotedText.trim()) ||
        null;
    if (effectiveQuotedText) {
      const isOpen = this.openQuotedMessageIds.has(message.ID);
      const quoteWrap = CreateEl(doc, 'div', 'mj-inbox-quote-wrap');
      const toggle = CreateBtn(
        doc,
        'mj-inbox-quote-pill',
        '•••',
        `inbox-msg-quote-toggle-${message.ID}`,
      );
      toggle.setAttribute('aria-expanded', String(isOpen));
      toggle.setAttribute('aria-label', isOpen ? 'Hide quoted text' : 'Show quoted text');
      toggle.title = isOpen ? 'Hide quoted text' : 'Show quoted text';
      this.listeners.Add(toggle, 'click', () => {
        if (this.openQuotedMessageIds.has(message.ID)) {
          this.openQuotedMessageIds.delete(message.ID);
        } else {
          this.openQuotedMessageIds.add(message.ID);
        }
        this.Render();
      });
      quoteWrap.appendChild(toggle);
      if (isOpen) {
        quoteWrap.appendChild(
          CreateEl(doc, 'blockquote', 'mj-inbox-quoted-block', FormatCleanQuotedText(effectiveQuotedText)),
        );
      }
      card.appendChild(quoteWrap);
    }

    if (this.rawViewMessageIds.has(msgKey)) {
      card.appendChild(this.buildRawMessagePanel(doc, message));
    }

    // Hide an inline attachment from the download chip row ONLY when HTML rendering is active
    // and its inline `cid:` actually rendered (or is currently loading) inside the HTML body;
    // keep failed/non-raster inline parts (e.g. SVG/TIFF) and plain-text view attachments accessible.
    const visibleAttachments = (message.Attachments ?? []).filter((a) => {
      if (a.IsInline !== true) return true;
      if (!showHtml || !message.BodyHTML) return false;
      const normCid = NormalizeContentId(a.ContentID);
      if (!normCid) return false;
      if (resolvedCidMapForAttachments?.has(normCid)) return false;
      const fetchKey = `${msgKey}::${normCid}`;
      if (this.inFlightCidKeys.has(fetchKey)) return false;
      return true;
    });
    if (visibleAttachments.length > 0) {
      card.appendChild(this.buildAttachmentsRow(doc, message, visibleAttachments));
    }

    const cardCaps = ResolveThreadCapabilities(thread, this.options.ChannelTypes);
    if (cardCaps.SupportsReactions && !message.IsDraft) {
      const hoverPill = CreateEl(doc, 'div', 'mj-inbox-card-hover-pill');
      hoverPill.setAttribute('role', 'toolbar');
      hoverPill.setAttribute('aria-label', `Quick reactions for ${displaySenderName}`);
      hoverPill.dataset['testid'] = `inbox-msg-quick-react-${message.ID}`;
      hoverPill.dataset['restricted'] = String(cardCaps.ReactionCapabilities.AllowedEmojis !== null);
      AppendProviderQuickReactionButtons(hoverPill, {
        Document: doc,
        Listeners: this.listeners,
        Message: message,
        Capabilities: cardCaps.ReactionCapabilities,
        Reactions: this.getEffectiveReactions(message),
        IsMorePickerOpen: InboxIdsEqual(this.openMoreReactionsMsgId, message.ID),
        ButtonClassName: 'mj-inbox-chat-hover-btn mj-inbox-chat-hover-emoji mj-inbox-quick-react-btn',
        OnToggleReaction: (msg, reactionType, emoji, action) => {
          void this.handleToggleReaction(msg, reactionType, emoji, action);
        },
        OnToggleMorePicker: (messageID) => {
          this.openMoreReactionsMsgId = InboxIdsEqual(this.openMoreReactionsMsgId, messageID) ? null : messageID;
          this.Render();
        },
        OnOpenEmojiPicker: (msg, anchorEl) => {
          this.openEmojiPickerForMessage(msg, anchorEl);
        },
      });
      card.appendChild(hoverPill);
    }

    const reactionsRow = this.buildReactionsBar(doc, thread, message);
    if (reactionsRow) {
      card.appendChild(reactionsRow);
    }

    return card;
  }

  private getEffectiveReactions(message: InboxMessageModel): InboxMessageReactionModel[] {
    const override = this.optimisticReactionsByMsgId.get(message.ID.toLowerCase());
    if (override) return override;
    return message.Reactions ?? [];
  }

  private getEffectiveMeetingInvite(message: InboxMessageModel): InboxMeetingInviteModel | null {
    const key = message.ID.toLowerCase();
    const override = this.optimisticMeetingInviteByMsgId.get(key);
    if (override) {
      const currentFp = ComputeInboxMessageFingerprint(message);
      if (override.BaseFingerprint !== currentFp) {
        this.optimisticMeetingInviteByMsgId.delete(key);
      } else {
        return override.Invite;
      }
    }
    return message.MeetingInvite ?? null;
  }

  private buildMeetingInviteCardElement(
    doc: Document,
    message: InboxMessageModel,
    invite: InboxMeetingInviteModel,
  ): HTMLElement {
    const msgKey = message.ID.toLowerCase();
    const calVer = this.options.CalendarDataVersion ?? 0;
    const conflictCacheKey = `${msgKey}|${calVer}|${invite.StartISO ?? ''}|${invite.EndISO ?? ''}`;
    const activeThreadIdAtStart = this.options.Thread?.ID ?? null;
    const msgCtx = {
      Subject: message.Subject,
      SenderName: message.SenderName,
      SenderAddress: message.SenderAddress,
    };
    const canCheckConflicts = ShouldCheckMeetingInviteConflicts(invite, msgCtx);
    const cachedConflict = canCheckConflicts ? this.inviteConflictByMsgId.get(conflictCacheKey) : undefined;
    if (
      canCheckConflicts &&
      !cachedConflict &&
      this.options.OnCheckInviteConflicts &&
      !this.inFlightInviteConflictChecks.has(conflictCacheKey)
    ) {
      this.inFlightInviteConflictChecks.add(conflictCacheKey);
      void Promise.resolve(this.options.OnCheckInviteConflicts(message.ID))
        .catch(() => null)
        .then((res) => {
          this.inFlightInviteConflictChecks.delete(conflictCacheKey);
          if (this.isDetailDestroyed || !res?.Result) return;
          this.inviteConflictByMsgId.set(conflictCacheKey, {
            Result: res.Result,
            CheckedSourceCount: res.CheckedSourceCount,
          });
          if (activeThreadIdAtStart && InboxIdsEqual(this.options.Thread?.ID, activeThreadIdAtStart)) {
            this.Render();
          }
        });
    }
    return BuildMeetingInviteCard({
      Document: doc,
      Listeners: this.listeners,
      Message: message,
      Invite: invite,
      IsAttendeesExpanded: this.expandedMeetingAttendeesMsgIds.has(msgKey),
      PendingRsvpAction: this.pendingMeetingRsvpByMsgId.get(msgKey) ?? null,
      InlineErrorMessage: this.meetingRsvpErrorByMsgId.get(msgKey) ?? null,
      StatusAnnouncement: this.meetingRsvpAnnouncementByMsgId.get(msgKey) ?? null,
      ConflictCheck: canCheckConflicts ? (cachedConflict?.Result ?? null) : null,
      CheckedSourceCount: canCheckConflicts ? (cachedConflict?.CheckedSourceCount ?? 0) : 0,
      OnProposeNewTime:
        canCheckConflicts && this.options.OnProposeNewTime
          ? (slots) => this.options.OnProposeNewTime?.(message, slots)
          : undefined,
      OnRespond: this.options.OnRespondToMeetingInvite
        ? (msg, action) => {
            void this.handleMeetingRsvp(msg, action);
          }
        : undefined,
      OnToggleAttendees: (messageID, expanded) => {
        const key = messageID.toLowerCase();
        if (expanded) {
          this.expandedMeetingAttendeesMsgIds.add(key);
        } else {
          this.expandedMeetingAttendeesMsgIds.delete(key);
        }
      },
      OnDismissError: (messageID) => {
        if (this.meetingRsvpErrorByMsgId.delete(messageID.toLowerCase())) {
          this.Render();
        }
      },
    });
  }

  private async handleMeetingRsvp(
    message: InboxMessageModel,
    action: InboxMeetingRsvpAction,
  ): Promise<void> {
    const msgKey = message.ID.toLowerCase();
    if (this.pendingMeetingRsvpByMsgId.has(msgKey)) return;
    const prevInvite = this.getEffectiveMeetingInvite(message);
    if (
      !prevInvite ||
      !prevInvite.CanRespond ||
      !ShouldCheckMeetingInviteConflicts(prevInvite, {
        Subject: message.Subject,
        SenderName: message.SenderName,
        SenderAddress: message.SenderAddress,
      })
    ) {
      return;
    }

    const selfEmail = this.options.AccountAddress || this.options.CurrentUserAddress || null;
    const baseFingerprint = ComputeInboxMessageFingerprint(message);
    const prevOverride = this.optimisticMeetingInviteByMsgId.get(msgKey);
    const optimistic = ApplyOptimisticMeetingRsvp(prevInvite, action, selfEmail);
    this.optimisticMeetingInviteByMsgId.set(msgKey, {
      Invite: optimistic,
      BaseFingerprint: baseFingerprint,
    });
    this.pendingMeetingRsvpByMsgId.set(msgKey, action);
    this.meetingRsvpErrorByMsgId.delete(msgKey);
    this.Render();

    if (!this.options.OnRespondToMeetingInvite) {
      this.pendingMeetingRsvpByMsgId.delete(msgKey);
      this.meetingRsvpAnnouncementByMsgId.set(
        msgKey,
        `Meeting response updated to ${MapRsvpActionToResponseStatus(action)}.`,
      );
      this.Render();
      return;
    }

    try {
      const res = await this.options.OnRespondToMeetingInvite({
        MessageID: message.ID,
        Response: action,
      });
      if (this.isDestroyed) return;
      if (res.Success || res.PropagatedToSource) {
        const resolved = res.MeetingInvite ?? optimistic;
        this.optimisticMeetingInviteByMsgId.set(msgKey, {
          Invite: resolved,
          BaseFingerprint: baseFingerprint,
        });
        this.meetingRsvpErrorByMsgId.delete(msgKey);
        this.meetingRsvpAnnouncementByMsgId.set(
          msgKey,
          res.Warning || `Meeting response updated to ${resolved.MyResponseStatus}.`,
        );
      } else {
        const errMessage = res.ErrorMessage || 'Unable to send meeting response.';
        if (prevOverride) {
          this.optimisticMeetingInviteByMsgId.set(msgKey, prevOverride);
        } else {
          this.optimisticMeetingInviteByMsgId.delete(msgKey);
        }
        this.meetingRsvpErrorByMsgId.set(msgKey, errMessage);
        this.options.OnNotifyError?.(errMessage);
      }
    } catch (err) {
      if (!this.isDestroyed) {
        const errMessage = err instanceof Error ? err.message : String(err);
        if (prevOverride) {
          this.optimisticMeetingInviteByMsgId.set(msgKey, prevOverride);
        } else {
          this.optimisticMeetingInviteByMsgId.delete(msgKey);
        }
        this.meetingRsvpErrorByMsgId.set(msgKey, errMessage);
        this.options.OnNotifyError?.(errMessage);
      }
    } finally {
      this.pendingMeetingRsvpByMsgId.delete(msgKey);
      if (!this.isDestroyed && this.container) {
        this.Render();
      }
    }
  }

  private buildReactionsBar(
    doc: Document,
    thread: InboxThreadModel,
    message: InboxMessageModel,
  ): HTMLElement | null {
    const caps = ResolveThreadCapabilities(thread, this.options.ChannelTypes).ReactionCapabilities;
    const msgKey = message.ID.toLowerCase();
    return BuildMessageReactionsBar({
      Document: doc,
      Listeners: this.listeners,
      Message: message,
      Capabilities: caps,
      Reactions: this.getEffectiveReactions(message),
      IsMorePickerOpen: InboxIdsEqual(this.openMoreReactionsMsgId, message.ID),
      InlineErrorMessage: this.reactionErrorByMsgId.get(msgKey) ?? null,
      ShowQuickPicker: false,
      OnToggleReaction: (msg, reactionType, emoji, action) => {
        void this.handleToggleReaction(msg, reactionType, emoji, action);
      },
      OnToggleMorePicker: (messageID) => {
        this.openMoreReactionsMsgId = InboxIdsEqual(this.openMoreReactionsMsgId, messageID) ? null : messageID;
        this.Render();
      },
      OnOpenEmojiPicker: (msg, anchorEl) => {
        this.openEmojiPickerForMessage(msg, anchorEl);
      },
      OnDismissError: (messageID) => {
        if (this.reactionErrorByMsgId.delete(messageID.toLowerCase())) {
          this.Render();
        }
      },
      OnBindReactionPillHover: (anchorEl, hoverTargetEl, msg, reaction, allReactions) => {
        this.bindReactionPillHovercard(anchorEl, hoverTargetEl, msg, reaction, allReactions);
      },
    });
  }

  private bindReactionPillHovercard(
    anchorEl: HTMLElement,
    hoverTargetEl: HTMLElement,
    message: InboxMessageModel,
    reaction: InboxMessageReactionModel,
    allReactions: ReadonlyArray<InboxMessageReactionModel>,
  ): void {
    this.reactionHovercardCtrl?.BindTrigger({
      Key: `${message.ID}::${reaction.ReactionType}`,
      MessageID: message.ID,
      ReactionType: reaction.ReactionType,
      AllReactions: allReactions,
      AnchorEl: anchorEl,
      HoverTargetEl: hoverTargetEl,
      Listeners: this.listeners,
    });
  }

  private bindPersonHoverTrigger(
    anchorEl: HTMLElement,
    hoverTargetEl: HTMLElement,
    seed: InboxPersonIdentitySeed,
    key: string,
    pinOnClick = true,
  ): void {
    this.personHovercardCtrl?.BindTrigger({
      Key: key,
      Seed: seed,
      AnchorEl: anchorEl,
      HoverTargetEl: hoverTargetEl,
      Listeners: this.listeners,
      PinOnClick: pinOnClick,
    });
  }

  private buildRecipientChipsRow(
    doc: Document,
    thread: InboxThreadModel,
    message: InboxMessageModel,
  ): HTMLElement | null {
    if (!message.Recipients || message.Recipients.length === 0) return null;
    const toList = message.Recipients.filter((r) => !r.Role || r.Role === 'To');
    const ccList = message.Recipients.filter((r) => r.Role === 'CC');
    if (toList.length === 0 && ccList.length === 0) return null;

    const isExpanded = this.expandedRecipientMessageIds.has(message.ID);
    const maxInlineChips = 5; // bounds inline recipient buttons on large group emails; excess rolls into "+N more"
    const container = CreateEl(doc, 'div', 'mj-inbox-msg-recipients mj-inbox-recipient-chips');
    container.dataset['testid'] = `inbox-recipients-${message.ID}`;
    const summaryText = this.formatRecipientsSummary(message);
    if (summaryText) {
      container.title = summaryText;
    }

    let renderedCount = 0;
    let hiddenCount = 0;

    const appendGroup = (label: string, groupKey: string, list: ReadonlyArray<InboxParticipantModel>) => {
      if (list.length === 0) return;
      let groupHasVisibleChip = false;
      for (let i = 0; i < list.length; i++) {
        const recipient = list[i]!;
        const chipLabel = recipient.Name || recipient.Address;
        if (!chipLabel) continue;
        if (!isExpanded && renderedCount >= maxInlineChips) {
          hiddenCount++;
          continue;
        }
        if (!groupHasVisibleChip) {
          container.appendChild(CreateEl(doc, 'span', 'mj-inbox-recipient-group-label', label));
          groupHasVisibleChip = true;
        }
        const chip = doc.createElement('button');
        chip.type = 'button';
        chip.className = 'mj-inbox-recipient-chip';
        chip.textContent = chipLabel;
        chip.dataset['testid'] = `inbox-recipient-chip-${message.ID}-${groupKey}-${i}`;
        chip.setAttribute('aria-label', `${label} ${chipLabel}`);
        this.bindPersonHoverTrigger(
          chip,
          chip,
          BuildInboxPersonSeed({
            Address: recipient.Address,
            DisplayName: chipLabel,
            ExternalUserID: recipient.ExternalUserID,
            AccountID: thread.AccountID,
            ProviderType: thread.ChannelDriverClass,
            IsExternal: recipient.IsExternal,
            IsUuidAddress: Boolean(recipient.Address && IsUuidIdentifier(recipient.Address)),
          }),
          `recipient::${message.ID}::${groupKey}::${i}::${recipient.Address || chipLabel}`,
          true,
        );
        container.appendChild(chip);
        renderedCount++;
      }
    };

    appendGroup('To:', 'to', toList);
    appendGroup('CC:', 'cc', ccList);

    if (hiddenCount > 0) {
      const moreBtn = doc.createElement('button');
      moreBtn.type = 'button';
      moreBtn.className = 'mj-inbox-recipient-chip';
      moreBtn.dataset['testid'] = `inbox-recipient-more-${message.ID}`;
      moreBtn.textContent = `+${hiddenCount} more`;
      moreBtn.setAttribute('aria-label', `Show all ${renderedCount + hiddenCount} recipients`);
      this.listeners.Add(moreBtn, 'click', (evt) => {
        evt.stopPropagation();
        this.expandedRecipientMessageIds.add(message.ID);
        this.Render();
      });
      container.appendChild(moreBtn);
    } else if (isExpanded && renderedCount > maxInlineChips) {
      const lessBtn = doc.createElement('button');
      lessBtn.type = 'button';
      lessBtn.className = 'mj-inbox-recipient-chip';
      lessBtn.dataset['testid'] = `inbox-recipient-less-${message.ID}`;
      lessBtn.textContent = 'Show less';
      lessBtn.setAttribute('aria-label', 'Collapse recipient list');
      this.listeners.Add(lessBtn, 'click', (evt) => {
        evt.stopPropagation();
        this.expandedRecipientMessageIds.delete(message.ID);
        this.Render();
      });
      container.appendChild(lessBtn);
    }

    return container;
  }

  private resolveEmojiPickerAnchorEl(messageID: string): HTMLElement | null {
    if (!this.contentHostEl) return null;
    if (this.openEmojiPickerAnchorTestId) {
      const exact = this.contentHostEl.querySelector<HTMLElement>(
        `[data-testid="${this.openEmojiPickerAnchorTestId}"]`,
      );
      if (exact) return exact;
    }
    return (
      this.contentHostEl.querySelector<HTMLElement>(
        `[data-testid="inbox-reaction-add-btn-${messageID}"]`,
      ) ??
      this.contentHostEl.querySelector<HTMLElement>(
        `[data-testid="inbox-reaction-more-btn-${messageID}"]`,
      )
    );
  }

  private reconcileOpenEmojiPicker(): void {
    if (!this.emojiPickerCtrl || !this.emojiPickerCtrl.IsOpen()) return;
    const activeMsgId = this.emojiPickerCtrl.GetActiveMessageID();
    if (!activeMsgId) return;
    const liveMsg = this.options.Thread?.Messages.find((m) => InboxIdsEqual(m.ID, activeMsgId));
    if (!liveMsg || liveMsg.IsDraft) {
      this.emojiPickerCtrl.Close(false);
      return;
    }
    const caps = ResolveThreadCapabilities(
      this.options.Thread,
      this.options.ChannelTypes,
    ).ReactionCapabilities;
    this.emojiPickerCtrl.Reconcile({
      Capabilities: caps,
      CurrentReactions: this.getEffectiveReactions(liveMsg),
      RecentEmojis: this.options.RecentReactionEmojis ?? [],
      IsBusy: this.pendingReactionKeys.has(liveMsg.ID.toLowerCase()),
    });
  }

  private syncMessageRowPinState(messageID: string, pinned: boolean): void {
    if (!this.contentHostEl) return;
    const row = this.contentHostEl.querySelector<HTMLElement>(`[data-testid="inbox-msg-${messageID}"]`);
    if (row) {
      if (pinned) {
        row.dataset['actionsOpen'] = 'true';
      } else if (
        !InboxIdsEqual(this.openMessageActionsMenuId, messageID) &&
        !InboxIdsEqual(this.openOverflowMenuMsgId, messageID)
      ) {
        delete row.dataset['actionsOpen'];
      }
    }
    const addBtn = this.contentHostEl.querySelector<HTMLElement>(
      `[data-testid="inbox-reaction-add-btn-${messageID}"]`,
    );
    const moreBtn = this.contentHostEl.querySelector<HTMLElement>(
      `[data-testid="inbox-reaction-more-btn-${messageID}"]`,
    );
    if (addBtn) addBtn.setAttribute('aria-expanded', String(pinned));
    if (moreBtn) moreBtn.setAttribute('aria-expanded', String(pinned));
    if (this.lastDetailRenderFingerprint !== null) {
      this.lastDetailRenderFingerprint = this.computeDetailRenderFingerprint();
    }
  }

  private openEmojiPickerForMessage(message: InboxMessageModel, anchorEl: HTMLElement): void {
    if (!this.emojiPickerCtrl) return;
    if (
      this.emojiPickerCtrl.IsOpen() &&
      InboxIdsEqual(this.emojiPickerCtrl.GetActiveMessageID(), message.ID)
    ) {
      this.emojiPickerCtrl.Close(true);
      return;
    }

    const caps = ResolveThreadCapabilities(
      this.options.Thread,
      this.options.ChannelTypes,
    ).ReactionCapabilities;
    if (!caps.Supported || message.IsDraft) {
      return;
    }

    // Close any previously open picker on another message FIRST so its OnClose clears prior pins cleanly.
    if (this.emojiPickerCtrl.IsOpen()) {
      this.emojiPickerCtrl.Close(false);
    }

    this.reactionHovercardCtrl?.Close(false);
    this.personHovercardCtrl?.Close(false);
    const anchorTestId = anchorEl.dataset['testid'] ?? `inbox-reaction-more-btn-${message.ID}`;
    const fallbackAnchorTestId = `inbox-reaction-more-btn-${message.ID}`;
    this.openMoreReactionsMsgId = message.ID;
    this.openEmojiPickerAnchorTestId = anchorTestId;
    // Pin in place without tearing down the message list DOM (preserves pointerdown->click delivery on siblings).
    this.syncMessageRowPinState(message.ID, true);

    const liveAnchor = this.resolveEmojiPickerAnchorEl(message.ID) ?? anchorEl;
    if (!liveAnchor.isConnected) {
      this.openMoreReactionsMsgId = null;
      this.openEmojiPickerAnchorTestId = null;
      this.syncMessageRowPinState(message.ID, false);
      return;
    }

    this.emojiPickerCtrl.Open({
      AnchorEl: liveAnchor,
      GetAnchorEl: () => this.resolveEmojiPickerAnchorEl(message.ID),
      MessageID: message.ID,
      Capabilities: caps,
      CurrentReactions: this.getEffectiveReactions(message),
      RecentEmojis: this.options.RecentReactionEmojis ?? [],
      IsBusy: this.pendingReactionKeys.has(message.ID.toLowerCase()),
      OnSelectEmoji: (emoji, reactionType, action) => {
        const liveMsg =
          this.options.Thread?.Messages.find((m) => InboxIdsEqual(m.ID, message.ID)) ?? message;
        this.pendingFocusRestoreTestId = anchorTestId;
        this.pendingFocusRestoreFallbackTestId = fallbackAnchorTestId;
        void this.handleToggleReaction(liveMsg, reactionType, emoji, action);
      },
      OnClose: () => {
        if (InboxIdsEqual(this.openMoreReactionsMsgId, message.ID)) {
          this.openMoreReactionsMsgId = null;
          this.openEmojiPickerAnchorTestId = null;
          // Unpin the live message row in place (never full-redraw on pointerdown dismiss, which would swallow clicks).
          this.syncMessageRowPinState(message.ID, false);
        }
      },
    });
  }

  private async handleToggleReaction(
    message: InboxMessageModel,
    reactionType: string,
    emoji: string,
    action: 'add' | 'remove',
  ): Promise<void> {
    const caps = ResolveThreadCapabilities(
      this.options.Thread,
      this.options.ChannelTypes,
    ).ReactionCapabilities;
    if (!caps.Supported || (action === 'remove' && caps.SupportsRemove === false)) {
      return;
    }
    const msgKey = message.ID.toLowerCase();
    // Serialize per message (not per emoji) so rapid consecutive clicks cannot corrupt rollback snapshots (M2).
    if (this.pendingReactionKeys.has(msgKey)) return;

    if (this.options.Thread) {
      this.options.OnDetailInteraction?.(this.options.Thread.ID);
    }

    const prev = this.getEffectiveReactions(message);
    const optimistic = ApplyOptimisticReactionToggle(prev, reactionType, emoji, action, {
      MaxPerMessagePerUser: caps.MaxPerMessagePerUser,
      SelfEmail: this.options.CurrentUserAddress ?? null,
    });
    this.optimisticReactionsByMsgId.set(msgKey, optimistic);
    this.reactionErrorByMsgId.delete(msgKey);
    this.openMoreReactionsMsgId = null;
    this.emojiPickerCtrl?.Close(false);
    this.pendingReactionKeys.add(msgKey);
    this.Render();

    const canonicalEmoji = NormalizeReactionEmoji(emoji || reactionType) || emoji;
    if (!this.options.OnToggleMessageReaction) {
      this.pendingReactionKeys.delete(msgKey);
      if (action === 'add' && canonicalEmoji) {
        this.options.OnRecordRecentEmoji?.(canonicalEmoji);
      }
      return;
    }

    try {
      const res = await this.options.OnToggleMessageReaction({
        MessageID: message.ID,
        ReactionType: reactionType,
        Action: action,
      });
      if (this.isDestroyed) return;
      if (res.Success) {
        this.reactionErrorByMsgId.delete(msgKey);
        if (Array.isArray(res.Reactions)) {
          this.optimisticReactionsByMsgId.set(msgKey, res.Reactions);
        }
        if (action === 'add' && canonicalEmoji) {
          this.options.OnRecordRecentEmoji?.(canonicalEmoji);
        }
      } else {
        const errMessage = res.ErrorMessage || 'Unable to update reaction.';
        this.optimisticReactionsByMsgId.set(msgKey, [...prev]);
        this.reactionErrorByMsgId.set(msgKey, errMessage);
        this.options.OnNotifyError?.(errMessage);
      }
    } catch (err) {
      if (!this.isDestroyed) {
        const errMessage = err instanceof Error ? err.message : String(err);
        this.optimisticReactionsByMsgId.set(msgKey, [...prev]);
        this.reactionErrorByMsgId.set(msgKey, errMessage);
        this.options.OnNotifyError?.(errMessage);
      }
    } finally {
      this.pendingReactionKeys.delete(msgKey);
      if (!this.isDestroyed && this.container) {
        const activeEl = this.container.ownerDocument.activeElement as HTMLElement | null;
        if (
          !this.pendingFocusRestoreTestId &&
          activeEl &&
          this.contentHostEl?.contains(activeEl) &&
          activeEl.dataset['testid']
        ) {
          this.pendingFocusRestoreTestId = activeEl.dataset['testid'];
        }
        this.Render();
      }
    }
  }

  private buildImagePrivacyBanner(
    doc: Document,
    message: InboxMessageModel,
    isForwarded: boolean,
    trustableSenderAddress: string | null,
  ): HTMLElement {
    const bar = CreateEl(doc, 'div', 'mj-inbox-image-privacy-bar');
    bar.setAttribute('role', 'status');
    bar.dataset['testid'] = `inbox-image-privacy-bar-${message.ID}`;
    if (isForwarded) {
      bar.dataset['forwarded'] = 'true';
    }

    const icon = CreateEl(doc, 'i', 'fa-solid fa-shield-halved mj-inbox-image-privacy-icon');
    icon.setAttribute('aria-hidden', 'true');
    const copyText = isForwarded
      ? 'External images hidden on forwarded message to protect privacy'
      : 'External images hidden to protect privacy';
    bar.append(icon, CreateEl(doc, 'span', 'mj-inbox-image-privacy-text', copyText));

    const actions = CreateEl(doc, 'span', 'mj-inbox-image-privacy-actions');
    actions.appendChild(CreateEl(doc, 'span', 'mj-inbox-image-privacy-sep', '·'));

    const loadBtn = CreateBtn(
      doc,
      'mj-inbox-link-btn mj-inbox-image-privacy-btn',
      'Load images',
      `inbox-load-images-${message.ID}`,
    );
    this.listeners.Add(loadBtn, 'click', () => {
      this.allowedRemoteImagesMessageIds.add(message.ID.toLowerCase());
      this.Render();
    });
    actions.appendChild(loadBtn);

    if (trustableSenderAddress && this.options.OnTrustImageSender) {
      actions.appendChild(CreateEl(doc, 'span', 'mj-inbox-image-privacy-sep', '·'));
      const trustBtn = CreateBtn(
        doc,
        'mj-inbox-link-btn mj-inbox-image-privacy-btn',
        `Always trust ${trustableSenderAddress}`,
        `inbox-trust-sender-${message.ID}`,
      );
      this.listeners.Add(trustBtn, 'click', () => {
        this.allowedRemoteImagesMessageIds.add(message.ID.toLowerCase());
        this.options.OnTrustImageSender?.(trustableSenderAddress);
        this.Render();
      });
      actions.appendChild(trustBtn);
    }

    bar.appendChild(actions);
    return bar;
  }

  private buildRawMessagePanel(doc: Document, message: InboxMessageModel): HTMLElement {
    const panel = CreateEl(doc, 'div', 'mj-inbox-raw-panel');
    panel.dataset['testid'] = `inbox-msg-raw-${message.ID}`;

    const head = CreateEl(doc, 'div', 'mj-inbox-raw-panel-head');
    head.appendChild(CreateEl(doc, 'strong', undefined, 'Message Details & Raw Source'));
    const hideBtn = CreateBtn(doc, 'mj-inbox-link-btn', 'Hide raw', `inbox-msg-raw-close-${message.ID}`);
    this.listeners.Add(hideBtn, 'click', () => {
      this.rawViewMessageIds.delete(message.ID.toLowerCase());
      this.Render();
    });
    head.appendChild(hideBtn);

    const recipientsText = (message.Recipients ?? [])
      .map((r) => `${r.Role ?? 'To'}: ${r.Name ? `${r.Name} <${r.Address}>` : r.Address}`)
      .join('\n');
    const rawLines = [
      `Record-ID: ${message.ID}`,
      `From: ${message.SenderName ? `${message.SenderName} <${message.SenderAddress}>` : message.SenderAddress}`,
      ...(recipientsText ? [recipientsText] : []),
      `Date: ${message.SentOrReceivedAt}`,
      `Subject: ${message.Subject}`,
      '',
      message.BodyHTML && message.BodyHTML.trim() ? message.BodyHTML : message.BodyPlainText,
    ];
    const pre = CreateEl(doc, 'pre', 'mj-inbox-raw-view', rawLines.join('\n'));
    panel.append(head, pre);
    return panel;
  }

  private collectCidDataUrlMap(message: InboxMessageModel): Map<string, string> {
    const map = new Map<string, string>();
    const msgKey = message.ID.toLowerCase();
    const cached = this.resolvedCidByMessageId.get(msgKey);
    if (cached) {
      for (const [cid, dataUrl] of cached.entries()) {
        map.set(cid, dataUrl);
      }
    }
    for (const att of message.Attachments ?? []) {
      const normCid = NormalizeContentId(att.ContentID);
      if (!normCid || map.has(normCid) || !att.ContentBase64) continue;
      const safeUrl = BuildSafeInlineImageDataUrl(att.ContentBase64, att.ContentType);
      if (safeUrl) {
        map.set(normCid, safeUrl);
      }
    }
    return map;
  }

  private scheduleCoalescedCidRender(expectedGeneration: number, threadID: string): void {
    if (this.cidRenderScheduled || this.isDestroyed) return;
    this.cidRenderScheduled = true;
    queueMicrotask(() => {
      this.cidRenderScheduled = false;
      if (
        this.isDestroyed ||
        this.cidFetchGeneration !== expectedGeneration ||
        !InboxIdsEqual(this.options.Thread?.ID, threadID)
      ) {
        return;
      }
      this.Render();
    });
  }

  private ensureInlineCidImagesLoaded(
    threadID: string,
    message: InboxMessageModel,
    missingCids: ReadonlyArray<string>,
  ): void {
    const fetchAttachment = this.options.OnGetAttachmentContent;
    if (!fetchAttachment || missingCids.length === 0) {
      return;
    }
    const generation = this.cidFetchGeneration;
    const msgKey = message.ID.toLowerCase();
    const attachmentsByCid = new Map<string, InboxAttachmentModel>();
    for (const att of message.Attachments ?? []) {
      const normCid = NormalizeContentId(att.ContentID);
      if (normCid && !attachmentsByCid.has(normCid)) {
        attachmentsByCid.set(normCid, att);
      }
    }

    // Bound per-message inline CID fetches and process in bounded concurrency batches so an email
    // with hundreds of bogus cid: references cannot flood the server or trigger 20 full re-renders.
    const pendingCids: string[] = [];
    for (const cid of missingCids) {
      if (pendingCids.length >= 24) break;
      const fetchKey = `${msgKey}::${cid}`;
      if (this.inFlightCidKeys.has(fetchKey) || this.failedCidKeys.has(fetchKey)) {
        continue;
      }
      this.inFlightCidKeys.add(fetchKey);
      pendingCids.push(cid);
    }
    if (pendingCids.length === 0) {
      return;
    }

    const fetchOne = async (cid: string): Promise<boolean> => {
      const fetchKey = `${msgKey}::${cid}`;
      const matchedAtt = attachmentsByCid.get(cid);
      const attachmentLookupId = matchedAtt?.ID ? matchedAtt.ID : `cid:${cid}`;
      try {
        const res = await fetchAttachment(message.ID, attachmentLookupId);
        if (
          this.isDestroyed ||
          this.cidFetchGeneration !== generation ||
          !InboxIdsEqual(this.options.Thread?.ID, threadID)
        ) {
          return false;
        }
        const safeUrl = res.Success
          ? BuildSafeInlineImageDataUrl(res.Base64Content, res.ContentType ?? matchedAtt?.ContentType)
          : null;
        if (!safeUrl) {
          this.failedCidKeys.add(fetchKey);
          return false;
        }
        let perMsg = this.resolvedCidByMessageId.get(msgKey);
        if (!perMsg) {
          perMsg = new Map<string, string>();
          this.resolvedCidByMessageId.set(msgKey, perMsg);
        }
        perMsg.set(cid, safeUrl);
        return true;
      } catch {
        if (!this.isDestroyed && this.cidFetchGeneration === generation) {
          this.failedCidKeys.add(fetchKey);
        }
        return false;
      } finally {
        if (this.cidFetchGeneration === generation) {
          this.inFlightCidKeys.delete(fetchKey);
        }
      }
    };

    const concurrency = 4;
    void (async () => {
      for (let i = 0; i < pendingCids.length; i += concurrency) {
        if (this.isDestroyed || this.cidFetchGeneration !== generation) return;
        const batch = pendingCids.slice(i, i + concurrency);
        const settled = await Promise.all(batch.map((cid) => fetchOne(cid)));
        const hasMatchedFailure = batch.some((cid, idx) => !settled[idx] && attachmentsByCid.has(cid));
        if (settled.some(Boolean) || hasMatchedFailure) {
          this.scheduleCoalescedCidRender(generation, threadID);
        }
      }
    })();
  }

  private buildAttachmentsRow(
    doc: Document,
    message: InboxMessageModel,
    attachments?: ReadonlyArray<InboxAttachmentModel>,
  ): HTMLElement {
    const attRow = CreateEl(doc, 'div', 'mj-inbox-attachments-row');
    attRow.dataset['testid'] = `inbox-msg-attachments-${message.ID}`;
    const list = attachments ?? (message.Attachments ?? []).filter((a) => a.IsInline !== true);
    for (const att of list) {
      attRow.appendChild(
        this.buildAttachmentChip(doc, message, att, `inbox-msg-attachment-${att.ID}`),
      );
    }
    return attRow;
  }

  private getPlaybackCoordinator(): InboxMediaPlaybackCoordinator {
    return this.options.PlaybackCoordinator ?? this.ownedPlaybackCoordinator;
  }

  /** Preserve live hydrated inline media cards across same-thread full renders (e.g. CID hydration). */
  private stashLiveMediaSlotsForSameThreadRender(): void {
    this.disposeUnconsumedPreservedMediaSlots();
    const preserved = new Map<
      string,
      {
        El: HTMLElement;
        Listeners: InboxDomListenerBag;
        Disposer: (() => void) | null;
        MediaUrl: string | null;
        ContentRevision: string;
        IsActivePreview: boolean;
      }
    >();
    for (const [key, slot] of this.mountedAttachmentCards.entries()) {
      if (slot.MediaUrl && this.mediaUrlCache.Has(key) && !this.failedMediaErrors.has(key)) {
        preserved.set(key, {
          El: slot.El,
          Listeners: slot.Listeners,
          Disposer: slot.Disposer,
          MediaUrl: slot.MediaUrl,
          ContentRevision: slot.ContentRevision,
          IsActivePreview: slot.IsActivePreview,
        });
      } else {
        slot.Disposer?.();
        slot.Listeners.Clear();
      }
    }
    this.mountedAttachmentCards.clear();
    this.preservedMediaSlotsForRender = preserved.size > 0 ? preserved : null;
  }

  private disposeUnconsumedPreservedMediaSlots(): void {
    if (!this.preservedMediaSlotsForRender) return;
    for (const slot of this.preservedMediaSlotsForRender.values()) {
      slot.Disposer?.();
      slot.Listeners.Clear();
    }
    this.preservedMediaSlotsForRender.clear();
    this.preservedMediaSlotsForRender = null;
  }

  private disposeRenderedMediaPlayers(): void {
    this.disposeUnconsumedPreservedMediaSlots();
    for (const slot of this.mountedAttachmentCards.values()) {
      slot.Disposer?.();
      slot.Listeners.Clear();
    }
    this.mountedAttachmentCards.clear();
  }

  private disconnectMediaObserver(): void {
    if (this.mediaIntersectionObserver) {
      this.mediaIntersectionObserver.disconnect();
      this.mediaIntersectionObserver = null;
    }
    this.observedMediaTriggers.clear();
  }

  private clearPendingAutoPlay(onlyKey?: string): void {
    if (!onlyKey || this.pendingAutoPlay?.Key === onlyKey) {
      this.pendingAutoPlay = null;
    }
  }

  private isAutoPlayPendingForKey(mediaKey: string): boolean {
    if (!this.pendingAutoPlay || this.pendingAutoPlay.Key !== mediaKey) {
      return false;
    }
    if (this.pendingAutoPlay.CoordinatorEpoch !== this.getPlaybackCoordinator().GetEpoch()) {
      this.pendingAutoPlay = null;
      return false;
    }
    return true;
  }

  private resetThreadMediaState(): void {
    this.thumbFetchGeneration++;
    this.thumbRenderScheduled = false;
    this.pendingCardPatchKeys.clear();
    this.pendingMediaHydrationQueue.length = 0;
    this.clearPendingAutoPlay();
    this.getPlaybackCoordinator().PauseAll();
    this.disposeRenderedMediaPlayers();
    this.disconnectMediaObserver();
    this.mediaUrlCache.Clear();
    this.inFlightThumbKeys.clear();
    this.autoHydratedThumbKeys.clear();
    this.failedThumbKeys.clear();
    this.inFlightMediaKeys.clear();
    this.autoHydratedMediaKeys.clear();
    this.evictedMediaKeys.clear();
    this.decodeFailedMediaKeys.clear();
    this.attachmentRevisionByKey.clear();
    this.failedMediaErrors.clear();
    this.resolvedMediaExternalUrls.clear();
  }

  /** Full-content deterministic FNV-1a revision signature so updated attachments with the same ID always invalidate stale blobs. */
  private buildAttachmentContentRevision(att: InboxAttachmentModel): string {
    const b64 = att.ContentBase64 ?? '';
    let payloadSig = '';
    if (b64.length > 0) {
      let h1 = 0x811c9dc5;
      let h2 = 0x9e3779b9;
      for (let i = 0; i < b64.length; i++) {
        const ch = b64.charCodeAt(i);
        h1 = Math.imul(h1 ^ ch, 0x01000193);
        h2 = Math.imul(h2 ^ (ch + i), 0x85ebca6b);
      }
      payloadSig = `${b64.length}:${(h1 >>> 0).toString(16)}:${(h2 >>> 0).toString(16)}`;
    }
    return `${att.FileName}|${att.ContentType}|${att.SizeBytes}|${att.ExternalUrl ?? ''}|${payloadSig}`;
  }

  private syncAttachmentContentRevision(slotKey: string, att: InboxAttachmentModel): string {
    const nextRev = this.buildAttachmentContentRevision(att);
    const prevRev = this.attachmentRevisionByKey.get(slotKey);
    if (prevRev !== undefined && prevRev !== nextRev) {
      this.mediaUrlCache.Delete(slotKey);
      this.failedThumbKeys.delete(slotKey);
      this.autoHydratedThumbKeys.delete(slotKey);
      this.failedMediaErrors.delete(slotKey);
      this.autoHydratedMediaKeys.delete(slotKey);
      this.evictedMediaKeys.delete(slotKey);
      this.decodeFailedMediaKeys.delete(slotKey);
      this.resolvedMediaExternalUrls.delete(slotKey);
      this.clearPendingAutoPlay(slotKey);
    }
    this.attachmentRevisionByKey.set(slotKey, nextRev);
    return nextRev;
  }

  private observeElementForLazyHydration(el: HTMLElement, onVisible: () => void): void {
    const generation = this.thumbFetchGeneration;
    if (typeof IntersectionObserver !== 'function') {
      if (!this.isDestroyed && this.thumbFetchGeneration === generation) {
        onVisible();
      }
      return;
    }
    if (!this.mediaIntersectionObserver) {
      const observer = new IntersectionObserver(
        (entries) => {
          if (this.isDestroyed || this.mediaIntersectionObserver !== observer) {
            return;
          }
          for (const entry of entries) {
            if (!entry.isIntersecting) continue;
            const record = this.observedMediaTriggers.get(entry.target);
            observer.unobserve(entry.target);
            this.observedMediaTriggers.delete(entry.target);
            if (record && record.Generation === this.thumbFetchGeneration) {
              record.Trigger();
            }
          }
        },
        { rootMargin: '200px 0px' },
      );
      this.mediaIntersectionObserver = observer;
    }
    this.observedMediaTriggers.set(el, { Generation: generation, Trigger: onVisible });
    this.mediaIntersectionObserver.observe(el);
  }

  private promoteMediaHydration(key: string, generation: number): void {
    const idx = this.pendingMediaHydrationQueue.findIndex(
      (item) => item.Key === key && item.Generation === generation,
    );
    if (idx > 0) {
      const [item] = this.pendingMediaHydrationQueue.splice(idx, 1);
      if (item) {
        this.pendingMediaHydrationQueue.unshift(item);
      }
    }
  }

  private enqueueMediaHydration(
    key: string,
    generation: number,
    priority: boolean,
    run: () => Promise<void>,
  ): void {
    const existingIdx = this.pendingMediaHydrationQueue.findIndex(
      (item) => item.Key === key && item.Generation === generation,
    );
    if (existingIdx >= 0) {
      if (priority) {
        this.promoteMediaHydration(key, generation);
      }
      return;
    }
    const entry = { Key: key, Generation: generation, Run: run };
    if (priority) {
      this.pendingMediaHydrationQueue.unshift(entry);
    } else {
      this.pendingMediaHydrationQueue.push(entry);
    }
    this.drainMediaHydrationQueue();
  }

  private drainMediaHydrationQueue(): void {
    const currentGen = this.thumbFetchGeneration;
    while (
      (this.activeMediaHydrationsByGen.get(currentGen) ?? 0) < MAX_CONCURRENT_MEDIA_HYDRATIONS &&
      this.pendingMediaHydrationQueue.length > 0
    ) {
      const next = this.pendingMediaHydrationQueue.shift();
      if (!next) break;
      if (this.isDestroyed || next.Generation !== currentGen) {
        continue;
      }
      const gen = next.Generation;
      this.activeMediaHydrationsByGen.set(gen, (this.activeMediaHydrationsByGen.get(gen) ?? 0) + 1);
      void next.Run().finally(() => {
        const remaining = (this.activeMediaHydrationsByGen.get(gen) ?? 1) - 1;
        if (remaining <= 0) {
          this.activeMediaHydrationsByGen.delete(gen);
        } else {
          this.activeMediaHydrationsByGen.set(gen, remaining);
        }
        this.drainMediaHydrationQueue();
      });
    }
  }

  /** Build a case-preserving key for opaque provider attachment IDs scoped by account and message. */
  private buildAttachmentThumbKey(message: InboxMessageModel, att: InboxAttachmentModel): string {
    const accountId = (this.options.Thread?.AccountID ?? '').trim().toLowerCase();
    return `thumb::${accountId}::${message.ID.trim()}::${att.ID.trim()}`;
  }

  /** Build a case-preserving key for opaque provider media attachment IDs scoped by account and message. */
  private buildAttachmentMediaKey(message: InboxMessageModel, att: InboxAttachmentModel): string {
    const accountId = (this.options.Thread?.AccountID ?? '').trim().toLowerCase();
    return `media::${accountId}::${message.ID.trim()}::${att.ID.trim()}`;
  }

  private resolveInlineAttachmentThumbDataUrl(
    message: InboxMessageModel,
    att: InboxAttachmentModel,
  ): string | null {
    const thumbKey = this.buildAttachmentThumbKey(message, att);
    this.syncAttachmentContentRevision(thumbKey, att);
    const cached = this.mediaUrlCache.Get(thumbKey);
    if (cached) {
      return cached.Url;
    }
    if (this.evictedMediaKeys.has(thumbKey)) {
      return null;
    }
    if (att.ContentBase64) {
      const inferred = InferAttachmentMimeType(att.FileName, att.ContentType);
      if (inferred === 'image/svg+xml') {
        if (EstimateBase64ByteLength(att.ContentBase64) > DEFAULT_MAX_CLIENT_IMAGE_THUMBNAIL_BYTES) {
          return null;
        }
        // Strictly render SVG inside <img src="data:image/svg+xml;base64,..."> only — NEVER inline SVG DOM.
        return BuildSafeImageDataUrl(att.ContentBase64, 'image/svg+xml');
      }
      const verified = BuildVerifiedRasterThumbnailUrl(
        att.ContentBase64,
        inferred,
        DEFAULT_MAX_CLIENT_IMAGE_THUMBNAIL_BYTES,
      );
      if (verified && this.mediaUrlCache.Set(thumbKey, verified)) {
        return verified.Url;
      }
    }
    return null;
  }

  private resolveInlineMediaUrl(
    message: InboxMessageModel,
    att: InboxAttachmentModel,
    kind: 'video' | 'audio',
    normalizedContentType: string,
    maxBytes: number,
  ): string | null {
    const mediaKey = this.buildAttachmentMediaKey(message, att);
    if (this.decodeFailedMediaKeys.has(mediaKey)) {
      return null;
    }
    const cached = this.mediaUrlCache.Get(mediaKey);
    if (cached) {
      return cached.Url;
    }
    if (this.evictedMediaKeys.has(mediaKey)) {
      return null;
    }
    if (att.ContentBase64) {
      if (EstimateBase64ByteLength(att.ContentBase64) > maxBytes) {
        return null;
      }
      const built = BuildVerifiedMediaPlaybackUrl(att.ContentBase64, kind, normalizedContentType, maxBytes);
      if (built && this.mediaUrlCache.Set(mediaKey, built)) {
        return built.Url;
      }
    }
    return null;
  }

  private resolveThumbnailFetcher(
    att: InboxAttachmentModel,
  ): ((messageID: string, attachmentID: string) => Promise<InboxAttachmentContentResult>) | null {
    if (this.options.OnGetAttachmentThumbnail) {
      return this.options.OnGetAttachmentThumbnail;
    }
    if (!this.options.OnGetAttachmentContent) {
      return null;
    }
    const inferred = InferAttachmentMimeType(att.FileName, att.ContentType);
    const isRaster = IsSafeRasterImageMime(inferred) || att.AttachmentKind === 'HostedImage';
    const withinLimit = !att.SizeBytes || att.SizeBytes <= DEFAULT_MAX_CLIENT_IMAGE_THUMBNAIL_BYTES;
    return isRaster && withinLimit ? this.options.OnGetAttachmentContent : null;
  }

  /** Surgically patch only the attachment card(s) whose media/thumbnail state changed, preserving active sibling players. */
  private scheduleAttachmentCardPatch(slotKey: string, expectedGeneration: number, threadID: string): void {
    if (this.isDestroyed) return;
    this.pendingCardPatchKeys.add(slotKey);
    if (this.thumbRenderScheduled) return;
    this.thumbRenderScheduled = true;
    queueMicrotask(() => {
      this.thumbRenderScheduled = false;
      const keysToPatch = Array.from(this.pendingCardPatchKeys);
      this.pendingCardPatchKeys.clear();
      if (
        this.isDestroyed ||
        this.thumbFetchGeneration !== expectedGeneration ||
        !InboxIdsEqual(this.options.Thread?.ID, threadID)
      ) {
        return;
      }
      for (const key of keysToPatch) {
        const slot = this.mountedAttachmentCards.get(key);
        // Check containment inside controller's container rather than document isConnected so detached hosts still patch.
        if (!slot || !this.container || !this.container.contains(slot.El)) continue;
        slot.Disposer?.();
        slot.Listeners.Clear();
        const rebuilt = slot.Rebuild();
        slot.El.replaceWith(rebuilt.El);
        this.mountedAttachmentCards.set(key, {
          El: rebuilt.El,
          Listeners: rebuilt.Listeners,
          Disposer: rebuilt.Disposer,
          MediaUrl: rebuilt.MediaUrl,
          ContentRevision: rebuilt.ContentRevision,
          IsActivePreview: rebuilt.IsActivePreview,
          Rebuild: slot.Rebuild,
        });
      }
    });
  }

  private ensureAttachmentThumbnailLoaded(
    message: InboxMessageModel,
    att: InboxAttachmentModel,
  ): void {
    const fetcher = this.resolveThumbnailFetcher(att);
    const threadID = this.options.Thread?.ID;
    if (!fetcher || !threadID || !IsAttachmentThumbnailEligible(att)) {
      return;
    }
    const thumbKey = this.buildAttachmentThumbKey(message, att);
    this.autoHydratedThumbKeys.add(thumbKey);
    if (
      this.mediaUrlCache.Has(thumbKey) ||
      this.inFlightThumbKeys.has(thumbKey) ||
      this.failedThumbKeys.has(thumbKey)
    ) {
      return;
    }
    const generation = this.thumbFetchGeneration;
    const expectedRevision = this.buildAttachmentContentRevision(att);
    this.inFlightThumbKeys.add(thumbKey);
    this.enqueueMediaHydration(thumbKey, generation, false, async () => {
      if (this.isDestroyed || this.thumbFetchGeneration !== generation) {
        if (this.thumbFetchGeneration === generation) {
          this.inFlightThumbKeys.delete(thumbKey);
        }
        return;
      }
      try {
        const res = await fetcher(message.ID, att.ID);
        if (this.thumbFetchGeneration === generation) {
          this.inFlightThumbKeys.delete(thumbKey);
        }
        if (
          this.isDestroyed ||
          this.thumbFetchGeneration !== generation ||
          this.attachmentRevisionByKey.get(thumbKey) !== expectedRevision
        ) {
          return;
        }
        const verified = res.Success
          ? BuildVerifiedRasterThumbnailUrl(
              res.Base64Content,
              res.ContentType ?? 'image/jpeg',
              DEFAULT_MAX_CLIENT_IMAGE_THUMBNAIL_BYTES,
            )
          : null;
        if (verified && this.mediaUrlCache.Set(thumbKey, verified)) {
          this.evictedMediaKeys.delete(thumbKey);
        } else {
          this.failedThumbKeys.add(thumbKey);
        }
        this.scheduleAttachmentCardPatch(thumbKey, generation, threadID);
      } catch {
        if (this.thumbFetchGeneration === generation) {
          this.inFlightThumbKeys.delete(thumbKey);
        }
        if (!this.isDestroyed && this.thumbFetchGeneration === generation) {
          this.failedThumbKeys.add(thumbKey);
          this.scheduleAttachmentCardPatch(thumbKey, generation, threadID);
        }
      } finally {
        if (this.thumbFetchGeneration === generation) {
          this.inFlightThumbKeys.delete(thumbKey);
        }
      }
    });
  }

  private ensureInlineMediaLoaded(
    message: InboxMessageModel,
    att: InboxAttachmentModel,
    kind: 'video' | 'audio',
    normalizedContentType: string,
    autoPlayAfterLoad: boolean,
    isAutoHydration: boolean = false,
  ): void {
    const fetcher = this.options.OnGetAttachmentContent;
    const threadID = this.options.Thread?.ID;
    const maxBytes = kind === 'video' ? DEFAULT_MAX_INLINE_VIDEO_BYTES : DEFAULT_MAX_INLINE_AUDIO_BYTES;
    if (!threadID || (att.SizeBytes > 0 && att.SizeBytes > maxBytes)) {
      return;
    }
    const mediaKey = this.buildAttachmentMediaKey(message, att);
    const generation = this.thumbFetchGeneration;
    if (isAutoHydration) {
      this.autoHydratedMediaKeys.add(mediaKey);
    } else {
      // Explicit user interaction clears eviction state so evicted cards reload cleanly.
      this.evictedMediaKeys.delete(mediaKey);
    }
    const expectedRevision = this.buildAttachmentContentRevision(att);
    if (autoPlayAfterLoad) {
      // Release any previously active protected player before explicit admission so large videos can evict & load (R3-M1).
      if (this.getPlaybackCoordinator().ActiveKey && this.getPlaybackCoordinator().ActiveKey !== mediaKey) {
        this.getPlaybackCoordinator().PauseAll();
      }
      this.pendingAutoPlay = {
        Key: mediaKey,
        CoordinatorEpoch: this.getPlaybackCoordinator().GetEpoch(),
      };
    }

    // Re-hydrate evicted embedded-Base64 media locally when user explicitly clicks Play without a server fetcher.
    if (!isAutoHydration && !this.mediaUrlCache.Has(mediaKey) && att.ContentBase64 && !this.decodeFailedMediaKeys.has(mediaKey)) {
      const rebuilt = this.resolveInlineMediaUrl(message, att, kind, normalizedContentType, maxBytes);
      if (rebuilt) {
        this.failedMediaErrors.delete(mediaKey);
        this.scheduleAttachmentCardPatch(mediaKey, generation, threadID);
        return;
      }
      if (!fetcher) {
        this.clearPendingAutoPlay(mediaKey);
        this.failedMediaErrors.set(mediaKey, 'Media cannot fit in inline cache — open in Preview Pane.');
        this.scheduleAttachmentCardPatch(mediaKey, generation, threadID);
        return;
      }
    }

    if (!fetcher) {
      return;
    }

    if (this.inFlightMediaKeys.has(mediaKey)) {
      if (autoPlayAfterLoad) {
        this.promoteMediaHydration(mediaKey, generation);
      }
      return;
    }

    if (this.mediaUrlCache.Has(mediaKey) && !this.failedMediaErrors.has(mediaKey)) {
      // Cached already — patch card in case a detached mount or click missed the hydrated state.
      this.scheduleAttachmentCardPatch(mediaKey, generation, threadID);
      return;
    }

    // Keep decodeFailedMediaKeys armed until the replacement fetch commits so loading patches never reconstruct corrupt embedded bytes (R3-M6).
    if (!isAutoHydration) {
      this.mediaUrlCache.Delete(mediaKey);
    }
    this.failedMediaErrors.delete(mediaKey);
    this.inFlightMediaKeys.add(mediaKey);
    this.scheduleAttachmentCardPatch(mediaKey, generation, threadID);

    this.enqueueMediaHydration(mediaKey, generation, autoPlayAfterLoad, async () => {
      if (this.isDestroyed || this.thumbFetchGeneration !== generation) {
        if (this.thumbFetchGeneration === generation) {
          this.inFlightMediaKeys.delete(mediaKey);
        }
        return;
      }
      try {
        const res = await fetcher(message.ID, att.ID);
        if (this.thumbFetchGeneration === generation) {
          this.inFlightMediaKeys.delete(mediaKey);
        }
        if (
          this.isDestroyed ||
          this.thumbFetchGeneration !== generation ||
          this.attachmentRevisionByKey.get(mediaKey) !== expectedRevision
        ) {
          return;
        }

        // Preserve working external link fallback when a cloud reference returns ExternalUrl without bytes.
        if (res.Success && !res.Base64Content && res.ExternalUrl) {
          const safeExternal = ValidateSafeHttpsUrl(res.ExternalUrl);
          if (safeExternal) {
            this.resolvedMediaExternalUrls.set(mediaKey, safeExternal);
            this.decodeFailedMediaKeys.delete(mediaKey);
            this.clearPendingAutoPlay(mediaKey);
            this.failedMediaErrors.delete(mediaKey);
            this.scheduleAttachmentCardPatch(mediaKey, generation, threadID);
            return;
          }
        }

        // Preserve recognized original MIME metadata when provider returns generic octet-stream or empty MIME.
        const returnedMime = (res.ContentType ?? '').trim().toLowerCase().split(';')[0]?.trim() ?? '';
        const hasSpecificReturnedMime =
          returnedMime.length > 0 &&
          returnedMime !== 'application/octet-stream' &&
          returnedMime !== 'binary/octet-stream';
        const effectiveContentType = hasSpecificReturnedMime ? returnedMime : normalizedContentType;
        const resolvedMime = ClassifyAttachmentForPreview(
          res.Name?.trim() || att.FileName,
          effectiveContentType,
        ).NormalizedContentType;
        const built = res.Success
          ? BuildVerifiedMediaPlaybackUrl(res.Base64Content, kind, resolvedMime, maxBytes)
          : null;
        if (built && built.ByteLength <= maxBytes && this.mediaUrlCache.Set(mediaKey, built)) {
          this.decodeFailedMediaKeys.delete(mediaKey);
          this.evictedMediaKeys.delete(mediaKey);
        } else {
          if (built && !this.mediaUrlCache.Has(mediaKey) && built.IsObjectUrl && typeof URL !== 'undefined' && typeof URL.revokeObjectURL === 'function') {
            URL.revokeObjectURL(built.Url);
          }
          this.clearPendingAutoPlay(mediaKey);
          const exceedsCeiling =
            Boolean(res.Success && res.Base64Content) &&
            EstimateBase64ByteLength(res.Base64Content) > maxBytes;
          this.failedMediaErrors.set(
            mediaKey,
            exceedsCeiling
              ? 'Media file exceeds inline playback limit — open in Preview Pane.'
              : res.ErrorMessage || 'Media preview unavailable.',
          );
        }
        this.scheduleAttachmentCardPatch(mediaKey, generation, threadID);
      } catch (err) {
        if (this.thumbFetchGeneration === generation) {
          this.inFlightMediaKeys.delete(mediaKey);
        }
        if (!this.isDestroyed && this.thumbFetchGeneration === generation) {
          this.clearPendingAutoPlay(mediaKey);
          this.failedMediaErrors.set(mediaKey, err instanceof Error ? err.message : 'Media preview unavailable.');
          this.scheduleAttachmentCardPatch(mediaKey, generation, threadID);
        }
      } finally {
        if (this.thumbFetchGeneration === generation) {
          this.inFlightMediaKeys.delete(mediaKey);
        }
      }
    });
  }

  private buildAttachmentChip(
    doc: Document,
    message: InboxMessageModel,
    att: InboxAttachmentModel,
    testId: string,
  ): HTMLElement {
    const safeExternalUrl = ValidateSafeHttpsUrl(att.ExternalUrl);
    const hasInteractivePreview = Boolean(
      this.options.OnPreviewAttachment || this.options.OnGetAttachmentContent,
    );
    const badge = ResolveAttachmentFileTypeBadge(att.FileName, att.ContentType);
    const descriptor = ClassifyAttachmentForPreview(att.FileName, att.ContentType);
    const sourceLabel =
      (att.SourceLabel && att.SourceLabel.trim()) ||
      (safeExternalUrl ? InferAttachmentSourceLabel(safeExternalUrl) : undefined) ||
      null;
    const sizeText = att.SizeBytes > 0 ? FormatAttachmentSize(att.SizeBytes) : null;
    const metaText = [sourceLabel, sizeText, att.ScanStatus ?? null].filter(Boolean).join(' · ');

    if (
      (descriptor.Kind === 'video' || descriptor.Kind === 'audio') &&
      Boolean(att.ContentBase64 || this.options.OnGetAttachmentContent)
    ) {
      const mediaKey = this.buildAttachmentMediaKey(message, att);
      const contentRev = this.syncAttachmentContentRevision(mediaKey, att);
      const dlKey = `${message.ID.trim()}:${att.ID.trim()}`;
      const isActivePreview =
        Boolean(this.options.ActivePreviewAttachmentKey) &&
        this.options.ActivePreviewAttachmentKey === dlKey;

      const rebuild = (): {
        El: HTMLElement;
        Listeners: InboxDomListenerBag;
        Disposer: (() => void) | null;
        MediaUrl: string | null;
        ContentRevision: string;
        IsActivePreview: boolean;
      } =>
        this.buildInlineMediaAttachmentCard(
          doc,
          message,
          att,
          descriptor.Kind as 'video' | 'audio',
          descriptor.NormalizedContentType,
          badge,
          sourceLabel,
          metaText,
          testId,
        );

      const preserved = this.preservedMediaSlotsForRender?.get(mediaKey);
      const cachedUrl = this.mediaUrlCache.Get(mediaKey)?.Url ?? null;
      if (
        preserved &&
        preserved.MediaUrl !== null &&
        preserved.MediaUrl === cachedUrl &&
        preserved.ContentRevision === contentRev &&
        preserved.IsActivePreview === isActivePreview &&
        !this.failedMediaErrors.has(mediaKey) &&
        !this.decodeFailedMediaKeys.has(mediaKey)
      ) {
        this.preservedMediaSlotsForRender?.delete(mediaKey);
        this.mountedAttachmentCards.set(mediaKey, {
          El: preserved.El,
          Listeners: preserved.Listeners,
          Disposer: preserved.Disposer,
          MediaUrl: preserved.MediaUrl,
          ContentRevision: preserved.ContentRevision,
          IsActivePreview: preserved.IsActivePreview,
          Rebuild: rebuild,
        });
        return preserved.El;
      }

      const built = rebuild();
      this.mountedAttachmentCards.set(mediaKey, {
        El: built.El,
        Listeners: built.Listeners,
        Disposer: built.Disposer,
        MediaUrl: built.MediaUrl,
        ContentRevision: built.ContentRevision,
        IsActivePreview: built.IsActivePreview,
        Rebuild: rebuild,
      });
      return built.El;
    }

    const thumbKey = this.buildAttachmentThumbKey(message, att);
    const rebuildDocCard = (): {
      El: HTMLElement;
      Listeners: InboxDomListenerBag;
      Disposer: (() => void) | null;
      MediaUrl: string | null;
      ContentRevision: string;
      IsActivePreview: boolean;
    } => {
      const cardListeners = new InboxDomListenerBag();
      const contentRev = this.syncAttachmentContentRevision(thumbKey, att);
      const isExternalLinkOnly =
        Boolean(safeExternalUrl) &&
        !att.ContentBase64 &&
        att.AttachmentKind === 'Reference' &&
        !hasInteractivePreview;

      const thumbDataUrl = this.resolveInlineAttachmentThumbDataUrl(message, att);
      const isThumbLoading = !thumbDataUrl && this.inFlightThumbKeys.has(thumbKey);
      const needsLazyThumb =
        !thumbDataUrl &&
        !isThumbLoading &&
        !this.autoHydratedThumbKeys.has(thumbKey) &&
        !this.failedThumbKeys.has(thumbKey) &&
        IsAttachmentThumbnailEligible(att) &&
        Boolean(this.resolveThumbnailFetcher(att));

      if (isExternalLinkOnly && safeExternalUrl) {
        const linkCard = this.buildExternalReferenceAttachmentCard(
          doc,
          att,
          safeExternalUrl,
          badge,
          sourceLabel,
          metaText,
          thumbDataUrl,
          isThumbLoading || needsLazyThumb,
          testId,
        );
        if (needsLazyThumb) {
          this.observeElementForLazyHydration(linkCard, () => this.ensureAttachmentThumbnailLoaded(message, att));
        }
        return {
          El: linkCard,
          Listeners: cardListeners,
          Disposer: null,
          MediaUrl: null,
          ContentRevision: contentRev,
          IsActivePreview: false,
        };
      }

      const dlKey = `${message.ID.trim()}:${att.ID.trim()}`;
      const isDownloading = this.downloadingAttachmentKeys.has(dlKey);
      const isActivePreview =
        Boolean(this.options.ActivePreviewAttachmentKey) &&
        this.options.ActivePreviewAttachmentKey === dlKey;
      const canPreview = Boolean(att.ContentBase64 || hasInteractivePreview || safeExternalUrl);

      const card = CreateBtn(
        doc,
        'mj-inbox-attachment-chip mj-inbox-attachment-card mj-inbox-att-doc-card',
        '',
        testId,
      );
      card.dataset['attachmentKind'] = (att.AttachmentKind ?? 'File').toLowerCase();
      card.dataset['active'] = String(isActivePreview);
      card.disabled = !canPreview || isDownloading;
      const detailHint = metaText ? ` (${metaText})` : '';
      card.title = canPreview
        ? `Preview ${att.FileName}${detailHint} side by side`
        : `${att.FileName}${detailHint}`;

      this.populateAttachmentCardContent(
        doc,
        card,
        att,
        badge,
        sourceLabel,
        metaText,
        thumbDataUrl,
        isThumbLoading || needsLazyThumb,
        isDownloading,
        false,
      );

      if (needsLazyThumb) {
        this.observeElementForLazyHydration(card, () => this.ensureAttachmentThumbnailLoaded(message, att));
      }
      if (canPreview) {
        cardListeners.Add(card, 'click', () => {
          this.handleOpenAttachment(doc, message, att);
        });
      }
      return {
        El: card,
        Listeners: cardListeners,
        Disposer: null,
        MediaUrl: null,
        ContentRevision: contentRev,
        IsActivePreview: isActivePreview,
      };
    };

    const builtDoc = rebuildDocCard();
    this.mountedAttachmentCards.set(thumbKey, {
      El: builtDoc.El,
      Listeners: builtDoc.Listeners,
      Disposer: null,
      MediaUrl: null,
      ContentRevision: builtDoc.ContentRevision,
      IsActivePreview: builtDoc.IsActivePreview,
      Rebuild: rebuildDocCard,
    });
    return builtDoc.El;
  }

  private buildInlineMediaAttachmentCard(
    doc: Document,
    message: InboxMessageModel,
    att: InboxAttachmentModel,
    kind: 'video' | 'audio',
    normalizedContentType: string,
    badge: ReturnType<typeof ResolveAttachmentFileTypeBadge>,
    sourceLabel: string | null,
    metaText: string,
    testId: string,
  ): {
    El: HTMLElement;
    Listeners: InboxDomListenerBag;
    Disposer: (() => void) | null;
    MediaUrl: string | null;
    ContentRevision: string;
    IsActivePreview: boolean;
  } {
    const mediaKey = this.buildAttachmentMediaKey(message, att);
    const contentRev = this.syncAttachmentContentRevision(mediaKey, att);
    const maxBytes = kind === 'video' ? DEFAULT_MAX_INLINE_VIDEO_BYTES : DEFAULT_MAX_INLINE_AUDIO_BYTES;
    const estimatedInlineBytes = att.ContentBase64 ? EstimateBase64ByteLength(att.ContentBase64) : 0;
    const tooLargeForInline =
      (att.SizeBytes > 0 && att.SizeBytes > maxBytes) || estimatedInlineBytes > maxBytes;
    const mediaUrl = tooLargeForInline
      ? null
      : this.resolveInlineMediaUrl(message, att, kind, normalizedContentType, maxBytes);
    // Prefer newly validated provider ExternalUrl over the original attachment metadata URL (R2-L2).
    const resolvedExternalUrl =
      this.resolvedMediaExternalUrls.get(mediaKey) ?? ValidateSafeHttpsUrl(att.ExternalUrl) ?? null;
    const dlKey = `${message.ID.trim()}:${att.ID.trim()}`;
    const isActivePreview =
      Boolean(this.options.ActivePreviewAttachmentKey) &&
      this.options.ActivePreviewAttachmentKey === dlKey;

    const cardListeners = new InboxDomListenerBag();
    let cardDisposer: (() => void) | null = null;
    const threadID = this.options.Thread?.ID ?? '';
    const generation = this.thumbFetchGeneration;

    const tileCtx = {
      Document: doc,
      Listeners: cardListeners,
      Attachment: att,
      Badge: badge,
      SourceLabel: sourceLabel,
      MetaText: metaText,
      TestId: testId,
      MediaKey: mediaKey,
      MediaUrl: mediaUrl,
      ExternalUrl: resolvedExternalUrl,
      CanRetry: Boolean(this.options.OnGetAttachmentContent),
      IsLoading: !mediaUrl && this.inFlightMediaKeys.has(mediaKey),
      ErrorMessage: this.failedMediaErrors.get(mediaKey) ?? null,
      TooLargeForInline: tooLargeForInline,
      IsActivePreview: isActivePreview,
      AutoPlayPending: this.isAutoPlayPendingForKey(mediaKey),
      PlaybackCoordinator: this.getPlaybackCoordinator(),
      RegisterDisposer: (disposer: () => void) => {
        cardDisposer = disposer;
      },
      OnRequestMediaLoad: (autoPlayAfterLoad: boolean) => {
        this.ensureInlineMediaLoaded(message, att, kind, normalizedContentType, autoPlayAfterLoad, false);
      },
      OnExpandPreview: () => {
        this.handleOpenAttachment(doc, message, att);
      },
      OnClearAutoPlayPending: () => {
        this.clearPendingAutoPlay(mediaKey);
      },
      OnPlaybackStarted: () => {
        if (this.pendingAutoPlay && this.pendingAutoPlay.Key !== mediaKey) {
          this.clearPendingAutoPlay();
        }
      },
      OnPlaybackDecodeError: (errorMsg: string) => {
        this.clearPendingAutoPlay(mediaKey);
        this.decodeFailedMediaKeys.add(mediaKey);
        this.mediaUrlCache.Delete(mediaKey);
        this.failedMediaErrors.set(mediaKey, errorMsg);
        if (threadID) {
          this.scheduleAttachmentCardPatch(mediaKey, generation, threadID);
        }
      },
    };

    const card =
      kind === 'video'
        ? BuildInlineVideoAttachmentTile(tileCtx)
        : BuildInlineAudioAttachmentTile(tileCtx);

    const isReferenceLinkOnlyMedia =
      att.AttachmentKind === 'Reference' && Boolean(resolvedExternalUrl) && !att.ContentBase64;
    const withinAutoHydrateSize =
      kind === 'audio'
        ? att.SizeBytes > 0 && att.SizeBytes <= DEFAULT_MAX_INLINE_AUDIO_BYTES
        : att.SizeBytes > 0 && att.SizeBytes <= DEFAULT_AUTO_HYDRATE_VIDEO_BYTES;
    const shouldAutoHydrate =
      !mediaUrl &&
      !tooLargeForInline &&
      !isReferenceLinkOnlyMedia &&
      !this.inFlightMediaKeys.has(mediaKey) &&
      !this.autoHydratedMediaKeys.has(mediaKey) &&
      !this.evictedMediaKeys.has(mediaKey) &&
      !this.decodeFailedMediaKeys.has(mediaKey) &&
      !this.failedMediaErrors.has(mediaKey) &&
      Boolean(this.options.OnGetAttachmentContent) &&
      withinAutoHydrateSize;
    if (shouldAutoHydrate) {
      this.observeElementForLazyHydration(card, () => {
        this.ensureInlineMediaLoaded(message, att, kind, normalizedContentType, false, true);
      });
    }
    return {
      El: card,
      Listeners: cardListeners,
      Disposer: cardDisposer,
      MediaUrl: mediaUrl,
      ContentRevision: contentRev,
      IsActivePreview: isActivePreview,
    };
  }

  private buildExternalReferenceAttachmentCard(
    doc: Document,
    att: InboxAttachmentModel,
    safeExternalUrl: string,
    badge: ReturnType<typeof ResolveAttachmentFileTypeBadge>,
    sourceLabel: string | null,
    metaText: string,
    thumbDataUrl: string | null,
    isThumbLoading: boolean,
    testId: string,
  ): HTMLAnchorElement {
    const link = doc.createElement('a');
    link.className = 'mj-inbox-attachment-chip mj-inbox-attachment-card mj-inbox-att-doc-card';
    link.href = safeExternalUrl;
    link.target = '_blank';
    link.rel = 'noopener noreferrer';
    link.dataset['testid'] = testId;
    link.dataset['attachmentKind'] = 'reference';
    const openTarget = sourceLabel ? ` in ${sourceLabel}` : '';
    link.title = `Open ${att.FileName}${openTarget} (opens in new tab)`;
    link.setAttribute('aria-label', `Open ${att.FileName}${openTarget} (opens in new tab)`);
    this.populateAttachmentCardContent(
      doc,
      link,
      att,
      badge,
      sourceLabel,
      metaText || 'External file',
      thumbDataUrl,
      isThumbLoading,
      false,
      true,
    );
    return link;
  }

  private buildAttachmentPreviewStage(
    doc: Document,
    att: InboxAttachmentModel,
    badge: ReturnType<typeof ResolveAttachmentFileTypeBadge>,
    sourceLabel: string | null,
    thumbDataUrl: string | null,
    isThumbLoading: boolean,
  ): HTMLElement {
    const stage = CreateEl(doc, 'span', 'mj-inbox-att-card-stage');
    stage.dataset['fileTone'] = badge.Tone;
    if (thumbDataUrl) {
      stage.dataset['hasThumb'] = 'true';
      const img = doc.createElement('img');
      img.className = 'mj-inbox-att-card-thumb';
      img.dataset['testid'] = `inbox-attachment-thumb-${att.ID}`;
      if (badge.Tone === 'img') {
        img.dataset['mediaFit'] = 'photo';
      }
      img.src = thumbDataUrl;
      img.alt = '';
      img.decoding = 'async';
      img.loading = 'lazy';
      stage.appendChild(img);
    } else if (isThumbLoading) {
      stage.dataset['loading'] = 'true';
      stage.appendChild(CreateEl(doc, 'span', 'mj-inbox-att-card-skeleton'));
    } else {
      const sheet = CreateEl(doc, 'span', 'mj-inbox-att-card-sheet');
      sheet.setAttribute('aria-hidden', 'true');
      const iconWrap = CreateEl(doc, 'span', 'mj-inbox-att-card-sheet-icon');
      iconWrap.dataset['fileTone'] = badge.Tone;
      iconWrap.appendChild(CreateEl(doc, 'i', this.resolveAttachmentIcon(att)));
      const lines = CreateEl(doc, 'span', 'mj-inbox-att-card-sheet-lines');
      lines.append(
        CreateEl(doc, 'span', 'mj-inbox-att-card-sheet-line mj-inbox-att-card-sheet-line--title'),
        CreateEl(doc, 'span', 'mj-inbox-att-card-sheet-line'),
        CreateEl(doc, 'span', 'mj-inbox-att-card-sheet-line mj-inbox-att-card-sheet-line--short'),
      );
      sheet.append(iconWrap, lines);
      stage.appendChild(sheet);
    }

    const cornerLabel = sourceLabel || badge.Label;
    if (cornerLabel) {
      const cornerBadge = CreateEl(doc, 'span', 'mj-inbox-att-card-corner-badge', cornerLabel);
      cornerBadge.dataset['fileTone'] = badge.Tone;
      cornerBadge.setAttribute('aria-hidden', 'true');
      stage.appendChild(cornerBadge);
    }
    return stage;
  }

  private populateAttachmentCardContent(
    doc: Document,
    host: HTMLElement,
    att: InboxAttachmentModel,
    badge: ReturnType<typeof ResolveAttachmentFileTypeBadge>,
    sourceLabel: string | null,
    metaText: string,
    thumbDataUrl: string | null,
    isThumbLoading: boolean,
    isDownloading: boolean,
    isExternalOpen: boolean,
  ): void {
    const stage = this.buildAttachmentPreviewStage(
      doc,
      att,
      badge,
      sourceLabel,
      thumbDataUrl,
      isThumbLoading,
    );

    const footer = CreateEl(doc, 'span', 'mj-inbox-att-card-footer');
    const badgeEl = CreateEl(doc, 'span', 'mj-inbox-attachment-badge');
    badgeEl.dataset['fileTone'] = badge.Tone;
    badgeEl.dataset['testid'] = `inbox-attachment-badge-${att.ID}`;
    badgeEl.setAttribute('aria-hidden', 'true');
    if (isDownloading) {
      badgeEl.appendChild(CreateEl(doc, 'i', 'fa-solid fa-circle-notch fa-spin'));
    } else {
      badgeEl.textContent = badge.Label;
    }

    const infoEl = CreateEl(doc, 'span', 'mj-inbox-attachment-info');
    const nameSpan = CreateEl(doc, 'span', 'mj-inbox-attachment-name', att.FileName);
    infoEl.appendChild(nameSpan);
    if (metaText) {
      infoEl.appendChild(CreateEl(doc, 'span', 'mj-inbox-attachment-meta', metaText));
    }

    const actionEl = CreateEl(doc, 'span', 'mj-inbox-attachment-action');
    actionEl.setAttribute('aria-hidden', 'true');
    if (isExternalOpen) {
      actionEl.append(
        CreateEl(doc, 'span', 'mj-inbox-attachment-action-label', 'Open'),
        CreateEl(doc, 'i', 'fa-solid fa-arrow-up-right-from-square'),
      );
    } else {
      actionEl.appendChild(CreateEl(doc, 'i', 'fa-solid fa-table-columns'));
    }

    footer.append(badgeEl, infoEl, actionEl);
    host.append(stage, footer);
  }

  private resolveAttachmentIcon(att: InboxAttachmentModel): string {
    return ClassifyAttachmentForPreview(att.FileName, att.ContentType).IconClass;
  }

  private handleOpenAttachment(
    doc: Document,
    message: InboxMessageModel,
    att: InboxAttachmentModel,
  ): void {
    this.clearPendingAutoPlay();
    this.getPlaybackCoordinator().PauseAll();
    if (this.options.OnPreviewAttachment) {
      this.options.OnPreviewAttachment(message, att);
      return;
    }
    if (!this.standaloneAttachmentModal && this.container) {
      this.standaloneAttachmentModalHost = CreateEl(doc, 'div');
      this.container.appendChild(this.standaloneAttachmentModalHost);
      this.standaloneAttachmentModal = new MJInboxAttachmentPreviewModalController({
        IsOpen: false,
        PlaybackCoordinator: this.getPlaybackCoordinator(),
      });
      this.standaloneAttachmentModal.Mount(this.standaloneAttachmentModalHost);
    }
    this.standaloneAttachmentModal?.OpenAttachment(
      message,
      att,
      this.options.OnGetAttachmentContent,
    );
  }

  private buildNotSentBanner(
    doc: Document,
    thread: InboxThreadModel,
    message: InboxMessageModel,
    isCancelled: boolean,
  ): HTMLElement {
    const banner = CreateEl(doc, 'div', 'mj-inbox-not-sent-banner');
    banner.setAttribute('role', 'status');
    banner.dataset['testid'] = `inbox-msg-not-sent-${message.ID}`;

    const reasonText =
      message.OutboxError && message.OutboxError.trim().length > 0
        ? message.OutboxError.trim()
        : isCancelled
          ? 'Cancelled before dispatch — saved as draft.'
          : 'Message delivery failed.';

    const body = CreateEl(doc, 'div', 'mj-inbox-not-sent-body');
    body.append(
      CreateEl(doc, 'strong', undefined, 'Not sent'),
      CreateEl(doc, 'span', undefined, reasonText),
    );
    banner.appendChild(body);

    if (isCancelled) {
      banner.appendChild(this.buildUnsentDraftActions(doc, thread, message));
    }

    return banner;
  }

  private buildDraftBanner(
    doc: Document,
    thread: InboxThreadModel,
    message: InboxMessageModel,
  ): HTMLElement {
    const banner = CreateEl(doc, 'div', 'mj-inbox-draft-banner');
    banner.setAttribute('role', 'status');
    banner.dataset['testid'] = `inbox-msg-draft-${message.ID}`;

    const body = CreateEl(doc, 'div', 'mj-inbox-not-sent-body');
    body.append(
      CreateEl(doc, 'strong', undefined, 'Draft — not sent'),
      CreateEl(doc, 'span', undefined, 'Saved for human review — edit before sending or discard.'),
    );
    banner.append(body, this.buildUnsentDraftActions(doc, thread, message));
    return banner;
  }

  private buildPendingStatusBanner(
    doc: Document,
    message: InboxMessageModel,
  ): HTMLElement {
    const isApproval = message.OutboxState === 'Pending Approval';
    const isSending = message.OutboxState === 'Sending';
    const banner = CreateEl(
      doc,
      'div',
      isApproval ? 'mj-inbox-approval-banner' : 'mj-inbox-pending-banner',
    );
    banner.setAttribute('role', 'status');
    banner.dataset['testid'] = `inbox-msg-status-${message.ID}`;

    const title = isApproval ? 'Pending Approval' : isSending ? 'Sending' : 'Queued';
    const detail = isApproval
      ? message.OutboxError?.trim() || 'Waiting for human approval before sending.'
      : isSending
        ? 'Dispatching through your connected account...'
        : 'Scheduled to send after the Undo window — not sent yet.';

    const body = CreateEl(doc, 'div', 'mj-inbox-not-sent-body');
    body.append(CreateEl(doc, 'strong', undefined, title), CreateEl(doc, 'span', undefined, detail));
    banner.appendChild(body);

    const sendsAtMs = message.OutboxSendsAt ? Date.parse(message.OutboxSendsAt) : Number.NaN;
    const isWindowElapsed = Number.isFinite(sendsAtMs) && sendsAtMs <= Date.now();
    if (message.OutboxState === 'Queued' && !isWindowElapsed && this.options.OnCancelQueuedMessage) {
      const isCancelling = (this.options.CancellingOutboxMessageIDs ?? []).some((id) =>
        InboxIdsEqual(id, message.ID),
      );
      const actions = CreateEl(doc, 'div', 'mj-inbox-not-sent-actions');
      const undoBtn = CreateBtn(
        doc,
        'mj-inbox-btn-primary mj-inbox-pending-undo-btn',
        isCancelling ? 'Cancelling…' : 'Undo',
        `inbox-queued-undo-${message.ID}`,
      );
      undoBtn.disabled = isCancelling;
      this.listeners.Add(undoBtn, 'click', (evt) => {
        evt.stopPropagation();
        void this.options.OnCancelQueuedMessage?.(message.ID);
      });
      actions.appendChild(undoBtn);
      banner.appendChild(actions);
    }
    return banner;
  }

  private buildUnsentDraftActions(
    doc: Document,
    thread: InboxThreadModel,
    message: InboxMessageModel,
  ): HTMLElement {
    const msgKey = message.ID.toLowerCase();
    const isDiscarding = this.discardingMessageIds.has(msgKey);
    const actions = CreateEl(doc, 'div', 'mj-inbox-not-sent-actions');

    const editBtn = CreateBtn(
      doc,
      'mj-inbox-btn-secondary',
      'Edit',
      `inbox-msg-edit-${message.ID}`,
    );
    editBtn.disabled = isDiscarding;
    this.listeners.Add(editBtn, 'click', () => {
      this.options.OnEditCancelledMessage?.(thread, message);
    });

    const discardBtn = CreateBtn(
      doc,
      'mj-inbox-btn-subtle',
      isDiscarding ? 'Discarding...' : 'Discard',
      `inbox-msg-discard-${message.ID}`,
    );
    discardBtn.disabled = isDiscarding;
    this.listeners.Add(discardBtn, 'click', () => {
      void this.handleDiscardCancelledMessage(thread, message);
    });

    actions.append(editBtn, discardBtn);
    return actions;
  }

  private async handleDiscardCancelledMessage(
    thread: InboxThreadModel,
    message: InboxMessageModel,
  ): Promise<void> {
    const msgKey = message.ID.toLowerCase();
    if (this.discardingMessageIds.has(msgKey)) return;
    if (!this.options.OnDiscardCancelledMessage) return;

    this.discardingMessageIds.add(msgKey);
    this.Render();
    try {
      await this.options.OnDiscardCancelledMessage(thread, message);
    } finally {
      this.discardingMessageIds.delete(msgKey);
      if (!this.isDestroyed && this.container) {
        this.Render();
      }
    }
  }

  private formatRecipientsSummary(message: InboxMessageModel): string | null {
    if (!message.Recipients || message.Recipients.length === 0) return null;
    const toList = message.Recipients.filter((r) => !r.Role || r.Role === 'To')
      .map((r) => (r.Name && r.Name !== r.Address ? r.Name : r.Address))
      .filter(Boolean);
    const ccList = message.Recipients.filter((r) => r.Role === 'CC')
      .map((r) => (r.Name && r.Name !== r.Address ? r.Name : r.Address))
      .filter(Boolean);
    const parts: string[] = [];
    if (toList.length > 0) parts.push(`To: ${toList.join(', ')}`);
    if (ccList.length > 0) parts.push(`Cc: ${ccList.join(', ')}`);
    return parts.length > 0 ? parts.join(' · ') : null;
  }

  private shouldRenderHtmlBody(message: InboxMessageModel): boolean {
    const hasHtml = Boolean(message.BodyHTML && message.BodyHTML.trim());
    if (!hasHtml) return false;
    const hasPlain = Boolean(message.BodyPlainText && message.BodyPlainText.trim());
    if (!hasPlain) return true;
    return !this.plainTextViewMessageIds.has(message.ID);
  }

  private appendBodyWithEntityLinks(
    doc: Document,
    container: HTMLElement,
    text: string,
    links: ReadonlyArray<InboxEntityLinkModel>,
    segmentBaseOffset = 0,
  ): void {
    const ranges = ResolveInboxMentionRanges(text, links, segmentBaseOffset);
    let cursor = 0;
    for (const range of ranges) {
      if (range.Start < cursor || range.End <= range.Start || range.End > text.length) continue;
      const snippet = text.slice(range.Start, range.End);
      if (!snippet.trim()) continue;
      if (range.Start > cursor) {
        this.appendLinkifiedPlainText(doc, container, text.slice(cursor, range.Start));
      }
      const btn = CreateSemanticMentionTrigger(doc, snippet, range.Link);
      this.previewHost?.BindTrigger(btn, range.Link, 'inline', this.listeners);
      container.appendChild(btn);
      cursor = range.End;
    }

    if (cursor < text.length) {
      this.appendLinkifiedPlainText(doc, container, text.slice(cursor));
    }
  }

  private appendLinkifiedPlainText(doc: Document, container: HTMLElement, segment: string): void {
    const urlRe = /https?:\/\/[^\s<>()]+/gi;
    let lastIndex = 0;
    let match: RegExpExecArray | null = urlRe.exec(segment);
    while (match !== null) {
      const start = match.index;
      let rawUrl = match[0];
      // Trim trailing sentence punctuation so links like "https://example.com." stay valid.
      let trailing = '';
      while (/[.,;:!?)]$/.test(rawUrl)) {
        trailing = rawUrl.slice(-1) + trailing;
        rawUrl = rawUrl.slice(0, -1);
      }
      if (start > lastIndex) {
        container.appendChild(doc.createTextNode(segment.slice(lastIndex, start)));
      }
      if (rawUrl) {
        const anchor = doc.createElement('a');
        anchor.className = 'mj-inbox-plain-link';
        anchor.href = rawUrl;
        anchor.target = '_blank';
        anchor.rel = 'noopener noreferrer';
        anchor.textContent = rawUrl;
        container.appendChild(anchor);
      }
      if (trailing) {
        container.appendChild(doc.createTextNode(trailing));
      }
      lastIndex = start + match[0].length;
      match = urlRe.exec(segment);
    }
    if (lastIndex < segment.length) {
      container.appendChild(doc.createTextNode(segment.slice(lastIndex)));
    }
  }
}

function formatFollowUpDueDate(iso: string): string {
  const ms = Date.parse(iso);
  if (Number.isNaN(ms)) return iso;
  return new Date(ms).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
}
