/**
 * @fileoverview Floating Chat Overlay Component
 *
 * A collapsible floating panel (bottom-right corner) that wraps the
 * conversation-chat-area component. Provides a persistent, minimizable chat
 * experience across the application.
 *
 * This component is GENERIC -- it does NOT know about NavigationService,
 * Knowledge Hub, or any Explorer-specific concepts. It raises events that
 * the consuming application handles.
 *
 * Coordinates with the full Conversations workspace view through
 * ConversationBridgeService so that switching between overlay and workspace
 * preserves conversation continuity.
 */

import {
    Component,
    EventEmitter,
    Input,
    OnDestroy,
    OnInit,
    Output,
    ChangeDetectorRef,
    forwardRef,
    inject
} from '@angular/core';
import { interval, Subject } from 'rxjs';
import { BaseAngularComponent } from '@memberjunction/ng-base-types';
import { map, startWith, takeUntil } from 'rxjs/operators';
import { UserInfo, CompositeKey } from '@memberjunction/core';
import { NormalizeUUID, UUIDsEqual } from '@memberjunction/global';
import {
    ConversationEngine,
    MJConversationDetailEntity,
    MJConversationEntity,
    MJTaskEntity,
    MJEnvironmentEntityExtended,
    UserInfoEngine
} from '@memberjunction/core-entities';
import type { ExecuteAgentResult } from '@memberjunction/ai-core-plus';
import { AgentClientService } from '@memberjunction/ng-agent-client';
import { ClientToolResultEvent } from '@memberjunction/ai-agent-client';
import type { AppContextSnapshot } from '@memberjunction/ai-core-plus';
import { FLOATING_CALL_HOST, type FloatingCallHost } from './floating-call-host';
import { RealtimeSessionService } from '../../services/realtime-session.service';
import { RealtimeTabControlService } from '../../services/realtime-tab-control.service';
import { ConversationBridgeService, ConversationSwitchEvent } from '../../services/conversation-bridge.service';
import {
    NavigationRequest,
    RegisterArtifactAiAssistantHandler,
    type ArtifactAskAiRequest
} from '@memberjunction/ng-artifacts';
import { PendingAttachment } from '@memberjunction/ng-composer';
import type { AgentPreviewActionEvent } from '../agent/agent-preview-popover.model';
import type { OpenAppNavigationEvent } from '../../models/app-navigation-event';

/** Visual state of the overlay panel */
export type ChatOverlayState = 'collapsed' | 'expanded' | 'maximized';

/** Event payload when the active conversation changes in the overlay */
export interface OverlayConversationSwitchedEvent {
    PreviousConversationID: string | null;
    NewConversationID: string | null;
}

/** JSON-compatible primitive for overlay app context values. */
export type OverlayContextPrimitive = string | number | boolean | null | undefined;

/** JSON-compatible value within overlay app context objects. */
export type OverlayContextValue =
    | OverlayContextPrimitive
    | OverlayContextValue[]
    | { [key: string]: OverlayContextValue };

/** Typed `AdditionalContext.Form.RecordState` payload from Explorer forms. */
export interface OverlayRecordStateContext {
    RecordDisplayName?: string | null;
    EditMode?: boolean;
    Dirty?: boolean;
    DirtyFieldNames?: string[];
    HasExternalUpdateConflict?: boolean;
    PreviewingHistoricalChangeID?: string | null;
    [key: string]: OverlayContextValue;
}

/** Typed `AdditionalContext.Form.Links` summary counts. */
export interface OverlayFormLinksContext {
    TotalCount?: number;
    OutgoingCount?: number;
    IncomingCount?: number;
    [key: string]: OverlayContextValue;
}

/** Typed `AdditionalContext.Form` payload exposed to the overlay. */
export interface OverlayFormContext {
    Entity?: string;
    RecordPrimaryKey?: string | null;
    RecordState?: OverlayRecordStateContext;
    Links?: OverlayFormLinksContext;
    [key: string]: OverlayContextValue | OverlayRecordStateContext | OverlayFormLinksContext;
}

/** Typed `AdditionalContext.ArtifactEditor` payload for inline artifact Ask AI requests. */
export interface OverlayArtifactEditorContext {
    ArtifactID?: string | null;
    ArtifactTitle?: string;
    ArtifactKind?: string;
    ContextLabel?: string;
    TargetSegmentID?: string | null;
    TargetSlideID?: string | null;
    TargetSheetID?: string | null;
    TargetCellRange?: string | null;
    SuggestingMode?: boolean;
}

/** Typed `AppContext.AdditionalContext` payload consumed by the chat overlay. */
export interface OverlayAdditionalContext {
    Form?: OverlayFormContext;
    ArtifactEditor?: OverlayArtifactEditorContext;
    [key: string]: OverlayContextValue | OverlayFormContext | OverlayArtifactEditorContext;
}

/** Typed application context snapshot passed into `<mj-chat-agents-overlay>`. */
export interface OverlayAppContext {
    AdditionalContext?: OverlayAdditionalContext;
    [key: string]: OverlayContextValue | OverlayAdditionalContext | object;
}

/** Summary of the active record context extracted from `AppContext.AdditionalContext.Form` */
export interface OverlayActiveRecordContextSummary {
    Entity: string;
    RecordPrimaryKey: string | null;
    RecordDisplayName: string | null;
    EditMode: boolean;
    Dirty: boolean;
    DirtyFieldNames: readonly string[];
    HasExternalUpdateConflict: boolean;
    PreviewingHistoricalChangeID: string | null;
    TotalLinksCount: number;
    OutgoingLinksCount: number;
    IncomingLinksCount: number;
}

/** Persisted overlay size and position preferences */
interface OverlayPrefs {
    width: number;
    height: number;
    /** Pixels the bubble has been dragged up from its default bottom position. Optional for back-compat with older saved prefs. */
    bubbleOffsetY?: number;
    /** When true, the bubble is hidden and only a thin sliver shows on the right edge. */
    bubbleHidden?: boolean;
}

@Component({
    standalone: false,
    selector: 'mj-chat-agents-overlay',
    providers: [{ provide: FLOATING_CALL_HOST, useExisting: forwardRef(() => ChatAgentsOverlayComponent) }],
    templateUrl: './chat-overlay.component.html',
    styleUrls: ['./chat-overlay.component.css']
})
export class ChatAgentsOverlayComponent extends BaseAngularComponent implements OnInit, OnDestroy, FloatingCallHost {
    private cdr = inject(ChangeDetectorRef);
    private bridge = inject(ConversationBridgeService);
    public readonly RealtimeSession = inject(RealtimeSessionService);
    public readonly TabControl = inject(RealtimeTabControlService);
    /** The pill and the floating header use the same session clock. Read it on each
     * tick so route changes and background-tab throttling cannot reset or skew the timer. */
    public readonly CallElapsed$ = interval(1000).pipe(
        startWith(0),
        map(() => {
            const seconds = Math.floor(this.RealtimeSession.ActiveSessionElapsedMs / 1000);
            const minutes = Math.floor(seconds / 60);
            return String(minutes).padStart(2, '0') + ':' + String(seconds % 60).padStart(2, '0');
        })
    );
    private agentClient = inject(AgentClientService);
    private destroy$ = new Subject<void>();

    // --- Settings persistence ---
    private static readonly SIZE_SETTING_KEY = 'ChatOverlay.Size';
    private static readonly DEFAULT_WIDTH = 420;
    private static readonly DEFAULT_HEIGHT = 600;
    /** A call needs one header, the orb, a sharing panel and the dock. Leave more room for the app behind it. */
    private static readonly CALL_HEIGHT = 500;
    private static readonly MIN_WIDTH = 320;
    private static readonly MIN_HEIGHT = 350;
    private static readonly MAX_WIDTH = 900;
    private static readonly MAX_HEIGHT = 1000;

    // --- Bubble drag constants ---
    /** Default `bottom` for both bubble and panel (matches CSS 1.5rem). */
    private static readonly BASE_BOTTOM_PX = 24;
    /** Floating bubble diameter in pixels (matches CSS 3.5rem). */
    private static readonly BUBBLE_SIZE_PX = 56;
    /** Minimum gap to keep between the overlay and the viewport top edge. */
    private static readonly VIEWPORT_TOP_PADDING_PX = 16;
    /** Mousedown-to-mousemove distance that promotes a click into a drag. */
    private static readonly BUBBLE_DRAG_THRESHOLD_PX = 5;

    // --- Inputs ---

    /** Controls external visibility (e.g., parent hides overlay on chat route) */
    private _isVisible = true;

    @Input()
    set IsVisible(value: boolean) {
        const prev = this._isVisible;
        this._isVisible = value;
        if (!value) this.callDrag = null;
        if (!value && prev && this.State !== 'collapsed') {
            this.Collapse();
        }
        this.cdr.detectChanges();
    }
    get IsVisible(): boolean {
        return this._isVisible;
    }

    /** Current user info, passed through to conversation-chat-area. Auto-resolved from Metadata if not provided. */
    @Input() CurrentUser!: UserInfo;

    /** Environment ID, passed through to conversation-chat-area. Auto-resolved from default if not provided. */
    @Input() EnvironmentId!: string;

    private _appContext: OverlayAppContext | null = null;

    /** Application context snapshot for AI agent awareness. Updated by the host app on navigation transitions. */
    @Input()
    set AppContext(value: AppContextSnapshot | OverlayAppContext | Record<string, unknown> | null) {
        const nextValue = value as OverlayAppContext | null;
        if (this._appContext === nextValue) {
            return;
        }
        this._appContext = nextValue;
        if (this.initialized) {
            void this.syncActiveRecordBinding();
        }
    }
    get AppContext(): OverlayAppContext | null {
        return this._appContext;
    }

    /** Greeting message shown in the empty state when no conversation is active */
    @Input() EmptyStateGreeting: string = 'How can I help you?';

    /**
     * Pixels reserved at the top of the viewport that the bubble and panel must not
     * cross. Set this from the host app to the height of any fixed top chrome (e.g.
     * Explorer's shell-header). Defaults to 0 — generic apps without top chrome
     * keep the full viewport available.
     */
    @Input() TopBoundaryPx: number = 0;

    /**
     * When true, suppresses the collapsed floating "Live call" pill (e.g. while a Guided Tour
     * card already docks `<mj-realtime-session-overlay Chrome="bar">`) without hiding the
     * expanded call panel when the user chooses to expand it.
     */
    @Input() SuppressLiveCallPill = false;

    // --- Outputs ---

    /** Emitted when the overlay visibility changes */
    @Output() VisibilityChanged = new EventEmitter<ChatOverlayState>();

    /** Emitted when a tool finishes executing in the agent client */
    @Output() ToolExecuted = new EventEmitter<ClientToolResultEvent>();

    /** Emitted when the active conversation changes in the overlay */
    @Output() ConversationSwitched = new EventEmitter<OverlayConversationSwitchedEvent>();

    /** Emitted when the user requests opening the full chat workspace */
    @Output() OpenFullChatWorkspace = new EventEmitter<string | null>();

    /** Emitted when navigation is requested (entity record, etc.) */
    @Output() NavigationRequested = new EventEmitter<NavigationRequest>();

    /** Emitted when an entity record open is requested */
    @Output() OpenEntityRecord = new EventEmitter<{entityName: string; compositeKey: CompositeKey}>();

    /** Emitted when an inline App Navigation chip is activated */
    @Output() OpenApp = new EventEmitter<OpenAppNavigationEvent>();

    /** Emitted when the user clicks "Configure Bindings" in an `@Agent` hover preview card. */
    @Output() ConfigureAgentBindings = new EventEmitter<AgentPreviewActionEvent>();

    /** @deprecated Use {@link ConfigureAgentBindings}. */
    @Output() configureAgentBindings = this.ConfigureAgentBindings;

    /** Emitted when a task is clicked */
    @Output() TaskClicked = new EventEmitter<MJTaskEntity>();

    // --- Component State ---

    public State: ChatOverlayState = 'collapsed';
    public UnreadCount = 0;

    /** Panel dimensions (persisted via UserInfoEngine) */
    public PanelWidth = ChatAgentsOverlayComponent.DEFAULT_WIDTH;
    public PanelHeight = ChatAgentsOverlayComponent.DEFAULT_HEIGHT;

    /** Resizing a live call should not change the user's saved chat layout. */
    private callSize: { Width: number; Height: number } | null = null;

    public get Maximized(): boolean {
        return this.State === 'maximized';
    }

    public get ShowingCall(): boolean {
        return this.RealtimeSession.IsActive && !this.RealtimeSession.IsMinimized;
    }

    public get VisibleWidth(): number {
        return this.ShowingCall ? this.callSize?.Width ?? ChatAgentsOverlayComponent.DEFAULT_WIDTH : this.PanelWidth;
    }

    /** Apply the user's vertical drag to the compact layout as well as the full orb. */
    public get CallHeightDelta(): number {
        return this.VisibleHeight - ChatAgentsOverlayComponent.CALL_HEIGHT;
    }

    public get VisibleHeight(): number {
        return this.ShowingCall ? this.callSize?.Height ?? ChatAgentsOverlayComponent.CALL_HEIGHT : this.PanelHeight;
    }

    /**
     * Pixels the floating bubble has been dragged up from its default
     * bottom-right corner position. Always >= 0; clamping at render time
     * keeps the bubble on-screen even after a viewport resize.
     */
    public BubbleOffsetY = 0;

    /** True while the user is actively dragging the bubble; used to swap cursor + suppress click. */
    public IsBubbleDragging = false;

    /**
     * True from mousedown until mouseup on the bubble, regardless of whether the
     * gesture became a drag. Used to give immediate "I'm being held" feedback so
     * the user can see drag is possible even before crossing the move threshold.
     */
    public IsBubblePressed = false;

    /**
     * When true, the floating bubble is hidden and replaced by a thin sliver
     * flush with the right edge of the viewport. Persisted across sessions via
     * OverlayPrefs.bubbleHidden. Clicking the sliver restores the bubble.
     */
    public IsHidden = false;

    /** Active conversation ID managed locally */
    private _conversationId: string | null = null;
    public get ConversationId(): string | null {
        return this._conversationId;
    }

    /** Active conversation entity */
    public Conversation: MJConversationEntity | null = null;

    /** Whether a new unsaved conversation is in progress */
    public IsNewConversation = true;

    /** Pending message to send after conversation creation */
    public PendingMessage: string | null = null;
    /** The conversation {@link PendingMessage} is destined for — pins the auto-send to that
     *  conversation's input so a fast conversation-swap can't redirect it elsewhere. */
    public PendingMessageConversationId: string | null = null;

    /** Pending attachments to send after conversation creation */
    public PendingAttachments: PendingAttachment[] | null = null;

    /** Non-anchored AI conversations bound to the currently open record form */
    public RecordConversations: MJConversationEntity[] = [];

    /** Active Inline AI Assistant context dispatched from an open Doc, Slide Deck, or Sheet editor. */
    public ActiveArtifactAiRequest: ArtifactAskAiRequest | null = null;
    /** Whether proposed AI edits insert as non-destructive suggestions rather than direct overwrites. */
    public ArtifactAiSuggestingMode = true;
    /** Latest AI response message text eligible to apply back into the active artifact editor. */
    public ArtifactAiLatestProposal = '';
    /** True after the current AI proposal has been applied into the open editor. */
    public ArtifactAiProposalApplied = false;
    /** Pre-filled draft prompt routed to the chat composer when an Inline AI request arrives. */
    public ArtifactAiComposerDraft: string | null = null;
    /** Conversation ID that owns the current Inline AI artifact request (pins proposals strictly to that conversation). */
    public ArtifactAiConversationId: string | null = null;

    private initialized = false;
    private unregisterArtifactAiHandler: (() => void) | null = null;

    /** Tracks the `(entityId:recordId)` currently bound to the overlay */
    private currentBoundRecordKey: string | null = null;
    private recordBindingGeneration = 0;
    private stashedGeneralConversationId: string | null = null;

    /** Resize drag state */
    private isResizing = false;
    private resizeEdge: 'left' | 'top' | 'top-left' | null = null;
    private resizeStartX = 0;
    private resizeStartY = 0;
    private resizingCall = false;
    private resizeStartWidth = 0;
    private resizeStartHeight = 0;

    /** Bubble drag state */
    private bubbleDragStartMouseY = 0;
    private bubbleDragStartOffset = 0;
    /** True once the pointer has moved past BUBBLE_DRAG_THRESHOLD_PX; suppresses the implicit click. */
    private bubbleDragMoved = false;
    /** ID of the pointer currently driving the drag — guards against multi-touch confusion. */
    private activeBubblePointerId: number | null = null;
    /** Element that captured the pointer; needed to release capture on end/cancel. */
    private bubbleCaptureTarget: HTMLElement | null = null;

    /** Temporary viewport coordinates belong to this call, independent of the saved launcher. */
    public CallPosition: { Left: number; Top: number } | null = null;
    private callDrag: { PointerId: number; OffsetX: number; OffsetY: number } | null = null;

    // --- Lifecycle ---

    ngOnInit(): void {
        this.initialized = true;
        this.resolveDefaults();
        this.loadPreferences();
        this.RealtimeSession.Active$.pipe(takeUntil(this.destroy$)).subscribe(active => {
            if (!active) {
                this.CallPosition = null;
                this.callSize = null;
                this.callDrag = null;
            }
        });
        this.subscribeToBridgeEvents();
        this.subscribeToToolEvents();
        this.unregisterArtifactAiHandler = RegisterArtifactAiAssistantHandler((request) =>
            this.HandleArtifactAiRequest(request)
        );
        void this.syncActiveRecordBinding();
    }

    ngOnDestroy(): void {
        this.unregisterArtifactAiHandler?.();
        this.unregisterArtifactAiHandler = null;
        this.destroy$.next();
        this.destroy$.complete();
        this.removeResizeListeners();
        this.removeBubbleDragListeners();
    }

    // --- Public Methods ---

    /** Toggle between collapsed and expanded states */
    public Toggle(): void {
        if (this.State === 'collapsed') {
            this.Expand();
        } else {
            this.Collapse();
        }
    }

    /** Reveal the runtime's existing call, including when the in-chat call UI was minimized. */
    public OpenLiveCall(): void {
        if (!this.RealtimeSession.IsActive) return;
        this.RealtimeSession.SetMinimized(false);
        this.Expand();
    }

    /** Expand the overlay to show the chat panel */
    public Expand(): void {
        // Opening a temporary call control must leave the user's dock preference intact.
        if (this.IsHidden && !this.RealtimeSession.IsActive) {
            this.IsHidden = false;
            this.savePreferences();
        }
        void this.syncActiveRecordBinding();
        this.callDrag = null;
        this.State = 'expanded';
        this.UnreadCount = 0;
        this.bridge.NotifyOverlayActive(true);
        this.VisibilityChanged.emit(this.State);
        this.cdr.detectChanges();
    }

    /** Collapse the overlay to the floating button */
    public Collapse(): void {
        this.State = 'collapsed';
        this.bridge.NotifyOverlayActive(false);
        this.VisibilityChanged.emit(this.State);
        this.cdr.detectChanges();
    }

    /** Toggle between expanded and maximized states */
    public ToggleMaximize(): void {
        if (this.State === 'maximized') {
            this.State = 'expanded';
        } else {
            this.State = 'maximized';
        }
        this.bridge.NotifyOverlayActive(true);
        this.VisibilityChanged.emit(this.State);
        this.cdr.detectChanges();
    }

    /** Handle the user requesting to open full chat workspace */
    public OnOpenFullChatWorkspace(): void {
        const id = this.RealtimeSession.ActiveConversationId ?? this._conversationId;
        this.OpenFullChatWorkspace.emit(id);
        this.bridge.SwitchToWorkspace(id);
        this.Collapse();
    }

    /** Handle conversation creation from the chat area */
    public OnConversationCreated(event: {
        conversation: MJConversationEntity;
        pendingMessage?: string;
        pendingAttachments?: PendingAttachment[];
    }): void {
        // Set ALL state atomically before Angular change detection runs
        this.PendingMessage = event.pendingMessage || null;
        this.PendingAttachments = event.pendingAttachments || null;
        this.PendingMessageConversationId = event.conversation.ID;
        const prevId = this._conversationId;
        this._conversationId = event.conversation.ID;
        this.Conversation = event.conversation;
        this.IsNewConversation = false;
        if (this.ActiveArtifactAiRequest && !this.ArtifactAiConversationId) {
            this.ArtifactAiConversationId = event.conversation.ID;
        }

        const isRecordBound = Boolean(
            event.conversation.LinkedEntityID ||
            (this.ActiveRecordEntityId && this.ActiveLinkedRecordId)
        );
        if (isRecordBound) {
            if (!this.RecordConversations.some((c) => UUIDsEqual(c.ID, event.conversation.ID))) {
                this.RecordConversations = [event.conversation, ...this.RecordConversations];
            }
            // Keep record-bound conversations off the global workspace bridge so navigating
            // to the general-purpose Chat app does not hijack the workspace with a record chat.
            this.bridge.SetActiveFromOverlay(null);
        } else {
            this.bridge.SetActiveFromOverlay(event.conversation.ID);
        }
        this.emitConversationSwitched(prevId, event.conversation.ID);
    }

    /** Switch between existing AI conversations bound to the currently open record */
    public OnSelectRecordConversation(conversationId: string): void {
        if (!conversationId || UUIDsEqual(conversationId, this._conversationId)) {
            return;
        }
        const match = this.RecordConversations.find((c) => UUIDsEqual(c.ID, conversationId)) ?? null;
        const prevId = this._conversationId;
        this._conversationId = conversationId;
        this.Conversation = match;
        this.IsNewConversation = false;
        this.bridge.SetActiveFromOverlay(null);
        this.emitConversationSwitched(prevId, conversationId);
        this.cdr.detectChanges();
    }

    public OnSelectRecordConversationChange(event: Event): void {
        const selectEl = event.target as HTMLSelectElement | null;
        if (selectEl?.value) {
            this.OnSelectRecordConversation(selectEl.value);
        }
    }

    /** Handle pending message consumed by chat area */
    public OnPendingMessageConsumed(): void {
        this.PendingMessage = null;
        this.PendingAttachments = null;
        this.PendingMessageConversationId = null;
    }

    /**
     * Opens the slide-in AI Assistant widget with active artifact selection context
     * triggered by `/ai` or "Ask AI" inside Docs, Slides, or Sheets.
     */
    public HandleArtifactAiRequest(request: ArtifactAskAiRequest): void {
        this.ActiveArtifactAiRequest = request;
        this.ArtifactAiConversationId = this.ConversationId ?? null;
        this.ArtifactAiSuggestingMode = request.SuggestingModeDefault;
        this.ArtifactAiLatestProposal = '';
        this.ArtifactAiProposalApplied = false;

        const snippet = request.SelectedContent?.trim();
        const truncatedSnippet = snippet ? snippet.slice(0, 2000) : '';
        const basePrompt = request.InitialPrompt?.trim()
            ? request.InitialPrompt.trim()
            : `Help me revise "${request.ArtifactTitle}" (${request.ContextLabel}).`;
        this.ArtifactAiComposerDraft = truncatedSnippet
            ? `${basePrompt}\n\nSelected context (${request.ContextLabel}):\n\`\`\`\n${truncatedSnippet}\n\`\`\``
            : basePrompt;

        if (this.State === 'collapsed') {
            this.Expand();
        } else {
            this.cdr.detectChanges();
        }
    }

    public OnArtifactAiComposerDraftConsumed(): void {
        this.ArtifactAiComposerDraft = null;
    }

    public OnToggleArtifactAiSuggestingMode(event: Event): void {
        const input = event.target as HTMLInputElement | null;
        this.ArtifactAiSuggestingMode = Boolean(input?.checked);
        this.cdr.detectChanges();
    }

    public OnAgentMessageReceived(event: {
        message: MJConversationDetailEntity;
        agentResult?: ExecuteAgentResult;
    }): void {
        if (!this.ActiveArtifactAiRequest) {
            return;
        }
        const msgConversationId = event.message?.ConversationID ?? null;
        if (
            this.ArtifactAiConversationId &&
            msgConversationId &&
            !UUIDsEqual(this.ArtifactAiConversationId, msgConversationId)
        ) {
            return;
        }
        if (!this.ArtifactAiConversationId && msgConversationId) {
            if (this.ConversationId && !UUIDsEqual(this.ConversationId, msgConversationId)) {
                return;
            }
            this.ArtifactAiConversationId = msgConversationId;
        }
        const messageText = typeof event.message?.Message === 'string' ? event.message.Message.trim() : '';
        const payloadText =
            typeof event.agentResult?.payload === 'string' ? event.agentResult.payload.trim() : '';
        const proposal = messageText || payloadText;
        if (!proposal) {
            return;
        }
        this.ArtifactAiLatestProposal = proposal;
        this.ArtifactAiProposalApplied = false;
        this.cdr.detectChanges();
    }

    public ApplyArtifactAiProposal(): boolean {
        const req = this.ActiveArtifactAiRequest;
        const text = this.ArtifactAiLatestProposal.trim();
        if (!req?.ApplySuggestion || !text) {
            return false;
        }
        req.ApplySuggestion(this.ArtifactAiLatestProposal, this.ArtifactAiSuggestingMode);
        this.ArtifactAiProposalApplied = true;
        this.cdr.detectChanges();
        return true;
    }

    public DismissArtifactAiContext(): void {
        this.ActiveArtifactAiRequest = null;
        this.ArtifactAiConversationId = null;
        this.ArtifactAiLatestProposal = '';
        this.ArtifactAiProposalApplied = false;
        this.ArtifactAiComposerDraft = null;
        this.cdr.detectChanges();
    }

    /** Handle conversation rename from chat area */
    public OnConversationRenamed(_event: {conversationId: string; name: string; description: string}): void {
        // The overlay doesn't need to do anything specific here;
        // the conversation entity is updated in-place by the chat area.
    }

    /** Handle entity record open requests */
    public OnOpenEntityRecord(event: {entityName: string; compositeKey: CompositeKey}): void {
        this.OpenEntityRecord.emit(event);
    }

    /** Handle inline App Navigation chip activation */
    public OnOpenApp(event: OpenAppNavigationEvent): void {
        this.OpenApp.emit(event);
    }

    /** Handle configure bindings requests from inline `@Agent` hover preview cards */
    public OnConfigureAgentBindings(event: AgentPreviewActionEvent): void {
        this.ConfigureAgentBindings.emit(event);
    }

    /** Handle navigation requests from the chat area */
    public OnNavigationRequest(event: NavigationRequest): void {
        this.NavigationRequested.emit(event);
    }

    /** Handle task clicks from the chat area */
    public OnTaskClicked(task: MJTaskEntity): void {
        this.TaskClicked.emit(task);
    }

    /** Start a new conversation in the overlay */
    public StartNewConversation(): void {
        const prevId = this._conversationId;
        this._conversationId = null;
        this.Conversation = null;
        // Force Angular change detection by toggling off then on
        // so the setter fires even if already in new-conversation state
        this.IsNewConversation = false;
        this.cdr.detectChanges();
        this.IsNewConversation = true;
        this.bridge.SetActiveFromOverlay(null);
        this.emitConversationSwitched(prevId, null);
        this.cdr.detectChanges();
    }

    /**
     * Hide the floating bubble — leaves a thin sliver on the right edge as the
     * only affordance to bring it back. Invoked from the small "×" pill that
     * appears on hover. Stops propagation so the bubble's own click handler
     * doesn't fire and toggle the panel open.
     */
    public Hide(event: Event): void {
        event.stopPropagation();
        event.preventDefault();
        if (this.IsHidden) return;
        this.IsHidden = true;
        this.savePreferences();
        this.cdr.detectChanges();
    }

    /** Restore the floating bubble after it was hidden. Triggered by clicking the sliver. */
    public Show(): void {
        if (!this.IsHidden) return;
        this.IsHidden = false;
        this.savePreferences();
        this.cdr.detectChanges();
    }

    /** Increment unread badge (called externally when messages arrive while collapsed) */
    public IncrementUnread(): void {
        if (this.State === 'collapsed') {
            this.UnreadCount++;
            this.cdr.detectChanges();
        }
    }

    // --- Resize Methods ---

    /** Start resizing from an edge or corner */
    public OnResizeStart(event: MouseEvent, edge: 'left' | 'top' | 'top-left'): void {
        event.preventDefault();
        event.stopPropagation();
        this.isResizing = true;
        this.resizeEdge = edge;
        this.resizeStartX = event.clientX;
        this.resizeStartY = event.clientY;
        this.resizingCall = this.ShowingCall;
        this.resizeStartWidth = this.VisibleWidth;
        this.resizeStartHeight = this.VisibleHeight;
        if (this.resizingCall) {
            this.callSize = { Width: this.resizeStartWidth, Height: this.resizeStartHeight };
        }

        document.addEventListener('mousemove', this.onResizeMove);
        document.addEventListener('mouseup', this.onResizeEnd);
    }

    private onResizeMove = (event: MouseEvent): void => {
        if (!this.isResizing || !this.resizeEdge || this.resizingCall !== this.ShowingCall) return;

        const deltaX = this.resizeStartX - event.clientX; // Inverted: dragging left increases width
        const deltaY = this.resizeStartY - event.clientY; // Inverted: dragging up increases height

        if (this.resizeEdge === 'left' || this.resizeEdge === 'top-left') {
            const width = this.clampWidth(this.resizeStartWidth + deltaX);
            if (this.ShowingCall && this.callSize) this.callSize.Width = width;
            else this.PanelWidth = width;
        }
        if (this.resizeEdge === 'top' || this.resizeEdge === 'top-left') {
            const height = this.clampHeight(this.resizeStartHeight + deltaY);
            if (this.ShowingCall && this.callSize) this.callSize.Height = height;
            else this.PanelHeight = height;
        }
        this.cdr.detectChanges();
    };

    private onResizeEnd = (): void => {
        if (!this.isResizing) return;
        this.isResizing = false;
        this.resizeEdge = null;
        this.removeResizeListeners();
        if (!this.resizingCall) this.savePreferences();
    };

    private removeResizeListeners(): void {
        document.removeEventListener('mousemove', this.onResizeMove);
        document.removeEventListener('mouseup', this.onResizeEnd);
    }

    private clampWidth(value: number): number {
        return Math.max(ChatAgentsOverlayComponent.MIN_WIDTH, Math.min(ChatAgentsOverlayComponent.MAX_WIDTH, value));
    }

    private clampHeight(value: number): number {
        return Math.max(ChatAgentsOverlayComponent.MIN_HEIGHT, Math.min(ChatAgentsOverlayComponent.MAX_HEIGHT, value));
    }

    // --- Bubble Drag Methods (Pointer Events — unified mouse / touch / pen) ---

    /**
     * Start tracking a potential bubble drag. We don't enter drag mode until
     * the pointer moves past BUBBLE_DRAG_THRESHOLD_PX — releasing before that
     * threshold is treated as a normal click/tap and opens the chat (via Toggle()).
     *
     * Pointer Events (not mousedown) so the same code path serves desktop mouse,
     * touch on phones/tablets, and pen input. setPointerCapture keeps the gesture
     * tied to this element even if the finger or cursor strays off the bubble.
     */
    public OnBubblePointerDown(event: PointerEvent): void {
        // Mouse: respect primary-button only. Touch/pen: button is always 0, so this passes naturally.
        if (event.pointerType === 'mouse' && event.button !== 0) return;
        // Don't start a second drag while one is in flight (e.g. second finger on touch).
        if (this.activeBubblePointerId !== null) return;
        event.preventDefault();

        const target = event.currentTarget as HTMLElement;
        target.setPointerCapture(event.pointerId);
        this.bubbleCaptureTarget = target;

        this.activeBubblePointerId = event.pointerId;
        this.bubbleDragStartMouseY = event.clientY;
        this.bubbleDragStartOffset = this.BubbleOffsetY;
        this.bubbleDragMoved = false;
        this.IsBubblePressed = true;
        this.cdr.detectChanges();

        document.addEventListener('pointermove', this.onBubbleDragMove);
        document.addEventListener('pointerup', this.onBubbleDragEnd);
        document.addEventListener('pointercancel', this.onBubbleDragEnd);
    }

    private onBubbleDragMove = (event: PointerEvent): void => {
        if (event.pointerId !== this.activeBubblePointerId) return;
        const deltaY = this.bubbleDragStartMouseY - event.clientY; // dragging up = positive
        if (!this.bubbleDragMoved) {
            if (Math.abs(deltaY) < ChatAgentsOverlayComponent.BUBBLE_DRAG_THRESHOLD_PX) return;
            this.bubbleDragMoved = true;
            this.IsBubbleDragging = true;
        }
        this.BubbleOffsetY = this.clampBubbleOffsetY(this.bubbleDragStartOffset + deltaY);
        this.cdr.detectChanges();
    };

    private onBubbleDragEnd = (event: PointerEvent): void => {
        if (event.pointerId !== this.activeBubblePointerId) return;
        this.removeBubbleDragListeners();

        if (this.bubbleCaptureTarget) {
            // Browser may have implicitly released capture on pointerup already (per the
            // Pointer Events spec). releasePointerCapture throws in that race; safe to ignore.
            try { this.bubbleCaptureTarget.releasePointerCapture(event.pointerId); } catch { /* noop */ }
        }
        this.bubbleCaptureTarget = null;
        this.activeBubblePointerId = null;

        const wasDragged = this.bubbleDragMoved;
        const wasCancelled = event.type === 'pointercancel';
        this.bubbleDragMoved = false;
        this.IsBubbleDragging = false;
        this.IsBubblePressed = false;
        if (wasDragged) {
            this.savePreferences();
            this.cdr.detectChanges();
        } else if (!wasCancelled) {
            this.Toggle();
        } else {
            this.cdr.detectChanges();
        }
    };

    private removeBubbleDragListeners(): void {
        document.removeEventListener('pointermove', this.onBubbleDragMove);
        document.removeEventListener('pointerup', this.onBubbleDragEnd);
        document.removeEventListener('pointercancel', this.onBubbleDragEnd);
    }

    /**
     * Reserved space at the top of the viewport — host-supplied chrome plus
     * the padding gap we always keep above the bubble/panel.
     */
    private get topReservedPx(): number {
        return Math.max(0, this.TopBoundaryPx) + ChatAgentsOverlayComponent.VIEWPORT_TOP_PADDING_PX;
    }

    /** Clamp the offset so the bubble stays fully visible below the top boundary. */
    private clampBubbleOffsetY(value: number): number {
        const maxOffset = window.innerHeight
            - ChatAgentsOverlayComponent.BUBBLE_SIZE_PX
            - ChatAgentsOverlayComponent.BASE_BOTTOM_PX
            - this.topReservedPx;
        return Math.max(0, Math.min(Math.max(0, maxOffset), value));
    }

    // --- Render Position Getters ---

    /** Keep the toolbar clear on first display. Dragging can use the full space below the header. */
    public get LiveCallTopPx(): number {
        return this.topReservedPx + 60;
    }

    public StartCallDrag(event: PointerEvent, pill: HTMLElement, grip: HTMLButtonElement): void {
        if (event.button !== 0 || this.callDrag) return;
        const bounds = pill.getBoundingClientRect();
        grip.setPointerCapture(event.pointerId);
        this.callDrag = {
            PointerId: event.pointerId,
            OffsetX: event.clientX - bounds.left,
            OffsetY: event.clientY - bounds.top
        };
    }

    public MoveCallDrag(event: PointerEvent, pill: HTMLElement): void {
        if (this.callDrag?.PointerId !== event.pointerId) return;
        this.positionCall(pill, event.clientX - this.callDrag.OffsetX, event.clientY - this.callDrag.OffsetY);
    }

    /** Pointer up and cancellation implicitly release native pointer capture. */
    public EndCallDrag(event: PointerEvent): void {
        if (this.callDrag?.PointerId === event.pointerId) this.callDrag = null;
    }

    public MoveCallByKey(event: KeyboardEvent, pill: HTMLElement): void {
        const step = event.shiftKey ? 40 : 10;
        const dx = event.key === 'ArrowLeft' ? -step : event.key === 'ArrowRight' ? step : 0;
        const dy = event.key === 'ArrowUp' ? -step : event.key === 'ArrowDown' ? step : 0;
        if (!dx && !dy) return;
        event.preventDefault();
        const bounds = pill.getBoundingClientRect();
        this.positionCall(pill, bounds.left + dx, bounds.top + dy);
    }

    private positionCall(pill: HTMLElement, left: number, top: number): void {
        const bounds = pill.getBoundingClientRect();
        const gap = 8; // Allow room for the keyboard focus outline on every edge.
        this.CallPosition = {
            Left: Math.max(gap, Math.min(left, window.innerWidth - bounds.width - gap)),
            Top: Math.max(Math.max(0, this.TopBoundaryPx) + gap, Math.min(top, window.innerHeight - bounds.height - gap))
        };
    }

    /** Effective `bottom` (px) for the floating bubble, clamped to the current viewport. */
    public get BubbleBottomPx(): number {
        const ideal = ChatAgentsOverlayComponent.BASE_BOTTOM_PX + this.BubbleOffsetY;
        const max = window.innerHeight
            - ChatAgentsOverlayComponent.BUBBLE_SIZE_PX
            - this.topReservedPx;
        return Math.max(
            ChatAgentsOverlayComponent.BASE_BOTTOM_PX,
            Math.min(ideal, Math.max(ChatAgentsOverlayComponent.BASE_BOTTOM_PX, max))
        );
    }

    /**
     * Effective `bottom` (px) for the expanded panel. Anchors to the bubble's
     * current bottom edge so the panel grows up from where the user parked the
     * bubble, but clamps downward whenever the panel would otherwise extend
     * past the viewport's top boundary — that's the "reposition lower so the
     * chat interface stays visible" behavior.
     */
    public get PanelBottomPx(): number {
        const ideal = ChatAgentsOverlayComponent.BASE_BOTTOM_PX + this.BubbleOffsetY;
        const maxBottomForVisibility = window.innerHeight
            - this.VisibleHeight
            - this.topReservedPx;
        return Math.max(
            ChatAgentsOverlayComponent.BASE_BOTTOM_PX,
            Math.min(ideal, maxBottomForVisibility)
        );
    }

    /**
     * Merges host `AppContext` with active Inline AI artifact context when an editor
     * request is open so backend agents receive structured selection/range metadata.
     */
    public get EffectiveAppContext(): OverlayAppContext | null {
        const req = this.ActiveArtifactAiRequest;
        if (!req) {
            return this.AppContext;
        }
        const existingAdditional: OverlayAdditionalContext = this.AppContext?.AdditionalContext ?? {};
        return {
            ...(this.AppContext ?? {}),
            AdditionalContext: {
                ...existingAdditional,
                ArtifactEditor: {
                    ArtifactID: req.ArtifactID ?? null,
                    ArtifactTitle: req.ArtifactTitle,
                    ArtifactKind: req.ArtifactKind,
                    ContextLabel: req.ContextLabel,
                    TargetSegmentID: req.TargetSegmentID ?? null,
                    TargetSlideID: req.TargetSlideID ?? null,
                    TargetSheetID: req.TargetSheetID ?? null,
                    TargetCellRange: req.TargetCellRange ?? null,
                    SuggestingMode: this.ArtifactAiSuggestingMode,
                },
            },
        };
    }

    /**
     * Extracts a structured summary of the currently open record form from
     * `AppContext.AdditionalContext.Form` when the user is viewing a record.
     */
    public get ActiveRecordContext(): OverlayActiveRecordContextSummary | null {
        const additional = this.AppContext?.AdditionalContext;
        const form = additional?.Form;
        if (!form || typeof form.Entity !== 'string' || !form.Entity) {
            return null;
        }
        const recordState = form.RecordState;
        const links = form.Links;
        const dirtyFieldNames = Array.isArray(recordState?.DirtyFieldNames)
            ? recordState.DirtyFieldNames.filter((f): f is string => typeof f === 'string')
            : [];
        return {
            Entity: form.Entity,
            RecordPrimaryKey: typeof form.RecordPrimaryKey === 'string' ? form.RecordPrimaryKey : null,
            RecordDisplayName: typeof recordState?.RecordDisplayName === 'string' ? recordState.RecordDisplayName : null,
            EditMode: recordState?.EditMode === true,
            Dirty: recordState?.Dirty === true,
            DirtyFieldNames: dirtyFieldNames,
            HasExternalUpdateConflict: recordState?.HasExternalUpdateConflict === true,
            PreviewingHistoricalChangeID: typeof recordState?.PreviewingHistoricalChangeID === 'string'
                ? recordState.PreviewingHistoricalChangeID
                : null,
            TotalLinksCount: typeof links?.TotalCount === 'number' ? links.TotalCount : 0,
            OutgoingLinksCount: typeof links?.OutgoingCount === 'number' ? links.OutgoingCount : 0,
            IncomingLinksCount: typeof links?.IncomingCount === 'number' ? links.IncomingCount : 0,
        };
    }

    /**
     * Resolves the `MJ: Entities` ID for the currently active record form (`ActiveRecordContext.Entity`),
     * or `null` when no saved record form is active.
     */
    public get ActiveRecordEntityId(): string | null {
        const ctx = this.ActiveRecordContext;
        if (!ctx?.Entity || !ctx.RecordPrimaryKey) {
            return null;
        }
        const md = this.ProviderToUse;
        const entityNameLower = ctx.Entity.trim().toLowerCase();
        const entityInfo = md?.Entities?.find((e) => e.Name.trim().toLowerCase() === entityNameLower);
        return entityInfo?.ID ?? null;
    }

    /**
     * Normalizes `ActiveRecordContext.RecordPrimaryKey` into the `LinkedRecordID` value stored
     * on `MJ: Conversations` (stripping a single-key `"ID|"` prefix while preserving multi-key segments).
     */
    public get ActiveLinkedRecordId(): string | null {
        const rawKey = this.ActiveRecordContext?.RecordPrimaryKey?.trim();
        if (!rawKey) {
            return null;
        }
        if (!rawKey.includes('||') && rawKey.includes('|')) {
            const pipeIdx = rawKey.indexOf('|');
            const val = rawKey.slice(pipeIdx + 1).trim();
            if (val) {
                return val;
            }
        }
        return rawKey;
    }

    // --- Private Methods ---

    /**
     * Synchronizes the overlay's active conversation when the user opens, switches between,
     * or leaves an entity record form so "Ask AI" chats stay bound to their record.
     */
    private async syncActiveRecordBinding(): Promise<void> {
        const entityId = this.ActiveRecordEntityId;
        const recordId = this.ActiveLinkedRecordId;
        const nextRecordKey = entityId && recordId ? `${NormalizeUUID(entityId)}:${recordId}` : null;

        if (nextRecordKey === this.currentBoundRecordKey) {
            return;
        }
        const previousRecordKey = this.currentBoundRecordKey;
        this.currentBoundRecordKey = nextRecordKey;
        const generation = ++this.recordBindingGeneration;

        if (nextRecordKey && entityId && recordId) {
            // Entering a record from a non-record view: stash any active general conversation ID
            if (!previousRecordKey && !this.Conversation?.LinkedEntityID) {
                this.stashedGeneralConversationId = this._conversationId;
            }
            // Clear the global bridge so record chats never leak into the general Chat workspace on route changes
            this.bridge.SetActiveFromOverlay(null);

            this.resolveDefaults();
            if (!this.CurrentUser) {
                return;
            }

            const recordConvos = await ConversationEngine.Instance.LoadRecordConversations(
                entityId,
                recordId,
                this.CurrentUser,
                this.EnvironmentId,
                this.ProviderToUse
            );
            if (generation !== this.recordBindingGeneration) {
                return;
            }

            this.RecordConversations = recordConvos;
            const prevId = this._conversationId;
            if (recordConvos.length > 0) {
                const latest = recordConvos[0];
                this._conversationId = latest.ID;
                this.Conversation = latest;
                this.IsNewConversation = false;
                this.emitConversationSwitched(prevId, latest.ID);
            } else {
                this._conversationId = null;
                this.Conversation = null;
                this.IsNewConversation = true;
                this.emitConversationSwitched(prevId, null);
            }
            this.cdr.detectChanges();
            return;
        }

        // Leaving a record view back to a non-record screen
        this.RecordConversations = [];
        if (previousRecordKey) {
            const prevId = this._conversationId;
            const restoredId = this.stashedGeneralConversationId;
            this.stashedGeneralConversationId = null;
            this._conversationId = restoredId;
            this.Conversation = restoredId ? (ConversationEngine.Instance.GetConversation(restoredId) ?? null) : null;
            this.IsNewConversation = restoredId === null;
            this.bridge.SetActiveFromOverlay(restoredId);
            this.emitConversationSwitched(prevId, restoredId);
            this.cdr.detectChanges();
        }
    }

    /** Auto-resolve CurrentUser and EnvironmentId from Metadata when not provided as inputs */
    private resolveDefaults(): void {
        if (!this.CurrentUser) {
            const md = this.ProviderToUse;
            this.CurrentUser = md.CurrentUser;
        }
        if (!this.EnvironmentId) {
            this.EnvironmentId = MJEnvironmentEntityExtended.DefaultEnvironmentID;
        }
    }

    /** Load saved panel size and bubble position from UserInfoEngine */
    private loadPreferences(): void {
        try {
            const engine = UserInfoEngine.Instance;
            const raw = engine.GetSetting(ChatAgentsOverlayComponent.SIZE_SETTING_KEY);
            if (raw) {
                const prefs: OverlayPrefs = JSON.parse(raw);
                this.PanelWidth = this.clampWidth(prefs.width);
                this.PanelHeight = this.clampHeight(prefs.height);
                if (typeof prefs.bubbleOffsetY === 'number') {
                    this.BubbleOffsetY = Math.max(0, prefs.bubbleOffsetY);
                }
                if (typeof prefs.bubbleHidden === 'boolean') {
                    this.IsHidden = prefs.bubbleHidden;
                }
            }
        } catch {
            // Use defaults on error
        }
    }

    /** Persist panel size and bubble position to UserInfoEngine (debounced) */
    private savePreferences(): void {
        const prefs: OverlayPrefs = {
            width: this.PanelWidth,
            height: this.PanelHeight,
            bubbleOffsetY: this.BubbleOffsetY,
            bubbleHidden: this.IsHidden
        };
        UserInfoEngine.Instance.SetSettingDebounced(
            ChatAgentsOverlayComponent.SIZE_SETTING_KEY,
            JSON.stringify(prefs)
        );
    }

    /** Subscribe to bridge events for cross-view coordination */
    private subscribeToBridgeEvents(): void {
        this.bridge.SwitchEvent$
            .pipe(takeUntil(this.destroy$))
            .subscribe((event: ConversationSwitchEvent) => {
                if (event.Target === 'overlay') {
                    this.handleSwitchToOverlay(event);
                }
            });

        // Allow arbitrary callers (Form Builder cockpit, etc.) to ask the
        // overlay to expand. Idempotent if we're already expanded —
        // Expand() is safe to call in any state.
        this.bridge.ExpandOverlayRequested$
            .pipe(takeUntil(this.destroy$))
            .subscribe(() => {
                if (this.IsVisible && this.State === 'collapsed') {
                    this.Expand();
                }
            });

        this.bridge.ActiveConversationID$
            .pipe(takeUntil(this.destroy$))
            .subscribe((id: string | null) => {
                // Only update if the change came from outside (workspace)
                if (id !== this._conversationId && this.bridge.WorkspaceActive$.value) {
                    const prevId = this._conversationId;
                    this._conversationId = id;
                    this.IsNewConversation = id === null;
                    this.Conversation = null; // Will be loaded by chat area
                    this.emitConversationSwitched(prevId, id);
                    this.cdr.detectChanges();
                }
            });
    }

    /** Subscribe to agent client tool execution events */
    private subscribeToToolEvents(): void {
        this.agentClient.ToolExecuted$
            .pipe(takeUntil(this.destroy$))
            .subscribe((event: ClientToolResultEvent) => {
                this.ToolExecuted.emit(event);
            });
    }

    /** Handle request to switch conversation to the overlay */
    private handleSwitchToOverlay(event: ConversationSwitchEvent): void {
        const prevId = this._conversationId;
        this._conversationId = event.ConversationID;
        this.IsNewConversation = event.ConversationID === null;
        this.Conversation = null; // Will be reloaded by chat area
        // Explorer hands off the conversation before leaving Chat. While on a call, leave
        // the destination unobstructed and let the user bring the call back with the pill.
        if (!this.RealtimeSession.IsActive) this.Expand();
        this.emitConversationSwitched(prevId, event.ConversationID);
    }

    /** Emit a conversation switched event */
    private emitConversationSwitched(prevId: string | null, newId: string | null): void {
        this.ConversationSwitched.emit({
            PreviousConversationID: prevId,
            NewConversationID: newId
        });
    }
}
