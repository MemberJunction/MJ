import { CommonModule } from '@angular/common';
import {
    ChangeDetectionStrategy,
    ChangeDetectorRef,
    Component,
    ElementRef,
    EventEmitter,
    inject,
    Input,
    OnDestroy,
    OnInit,
    Output,
    ViewChild,
} from '@angular/core';
import { FormsModule } from '@angular/forms';
import { Subscription } from 'rxjs';
import type {
    MJAIAgentEntityExtended,
    RealtimeOpenAppEvent,
    RealtimeOpenEntityRecordEvent,
    RealtimeOpenUrlEvent,
    RealtimeRunProposedActionEvent,
} from '@memberjunction/ai-core-plus';
import { RunView } from '@memberjunction/core';
import {
    MJNotetakerNoteEntity,
    MJNotetakerSessionEntity,
    MJNotetakerTemplateEntity,
    MJTranscriptEntity,
    MJTranscriptSegmentEntity,
    ProjectHubEngine,
    ProjectRecordLinkSummary,
    UserInfoEngine,
} from '@memberjunction/core-entities';
import { EscapeSQLString, IndexByUUID, IsValidUUID, UUIDMap, UUIDsEqual } from '@memberjunction/global';
import { BaseAngularComponent } from '@memberjunction/ng-base-types';
import { MarkdownModule } from '@memberjunction/ng-markdown';
import { ProjectsModule } from '@memberjunction/ng-projects';
import { MJAlertComponent, MJButtonDirective, MJEmptyStateComponent } from '@memberjunction/ng-ui-components';
import {
    NotetakerBrowserCaptureSession,
    type IBrowserNotetakerMediaHost,
    type RealtimeCaption,
} from '@memberjunction/realtime-runtime';
import { RealtimeSessionService } from '../services/realtime-session.service';
import type {
    BrowserNotetakerActiveSpeakerState,
    BrowserNotetakerAudioTap,
} from './browser-notetaker-audio-tap';
import { BrowserNotetakerMediaHost } from './browser-notetaker-media-host';
import { GraphQLNotetakerTransport, NotetakerTransportError } from './graphql-notetaker-transport';
import {
    BuildLiveCallAgentConfigOverridesJson,
    BuildLiveCallAgentStartOptions,
    BuildPostCallDebriefStartOptions,
    IsNotetakerLiveCallAgentEnabledByOrg,
    NOTETAKER_APPLICATION_ID,
    ParseAgentSessionTargetAgentId,
    PersistNotetakerAutoJoinLiveAgent,
    PersistNotetakerSelectedLiveAgentIds,
    ResolveNotetakerLiveAgentState,
    type NotetakerDefaultAgentResolverLike,
} from './notetaker-live-agent-prefs';
import { NotetakerCallAgentTabComponent } from './notetaker-call-agent-tab.component';
import { NotetakerLiveAgentPickerComponent } from './notetaker-live-agent-picker.component';
import { NotetakerLiveAgentRailComponent } from './notetaker-live-agent-rail.component';
import {
    ClampNotetakerLeftRailWidth,
    ClampNotetakerScratchpadWidthPct,
    DEFAULT_NOTETAKER_AUDIO_SOURCE_MODE,
    DEFAULT_NOTETAKER_DISCLOSURE_METHOD,
    NOTETAKER_AUDIO_SOURCE_MODE_PREF_KEY,
    NOTETAKER_DISCLOSURE_METHOD_PREF_KEY,
    NOTETAKER_DISCLOSURE_NOTICE_TEXT_PREF_KEY,
    NOTETAKER_LAYOUT_PREF_KEY,
    NOTETAKER_LEFT_RAIL_DEFAULT_WIDTH_PX,
    NOTETAKER_LEFT_RAIL_KEYBOARD_STEP_PX,
    NOTETAKER_LEFT_RAIL_MAX_WIDTH_PX,
    NOTETAKER_LEFT_RAIL_MIN_WIDTH_PX,
    NOTETAKER_NOTE_TEMPLATE_ID_PREF_KEY,
    NOTETAKER_PREFER_LIVE_TRANSCRIPT_PREF_KEY,
    NOTETAKER_SCRATCHPAD_DEFAULT_WIDTH_PCT,
    NOTETAKER_SCRATCHPAD_KEYBOARD_STEP_PCT,
    NOTETAKER_SCRATCHPAD_MAX_WIDTH_PCT,
    NOTETAKER_SCRATCHPAD_MIN_WIDTH_PCT,
    ParseNotetakerAudioSourceMode,
    ParseNotetakerDisclosureMethod,
    ParseNotetakerDisclosureNoticeText,
    ParseNotetakerLayoutPrefs,
    ParseNotetakerNoteTemplateId,
    ParseNotetakerPreferLiveTranscript,
    SerializeNotetakerLayoutPrefs,
} from './notetaker-layout-prefs';
import {
    BuildScratchpadAnchorDisplays,
    DEFAULT_NOTETAKER_DISCLOSURE_NOTICE_BY_METHOD,
    FormatNotetakerDurationMs,
    FormatNotetakerTimestampMs,
    NOTETAKER_DISCLOSURE_METHODS,
    NOTETAKER_ENTITY_NAMES,
    NOTETAKER_NOTE_KINDS,
    NotetakerArtifactOpenRequestedEventArgs,
    NotetakerRecordingStateChangedEventArgs,
    NotetakerSessionSelectedEventArgs,
    NotetakerStudioStateChangedEventArgs,
    ResolveNotetakerStatusBadgeVariant,
    type NotetakerAudioLevelSample,
    type NotetakerAudioSourceMode,
    type NotetakerDisclosureMethod,
    type NotetakerLiveTranscriptTurn,
    type NotetakerPreSuppliedTranscriptSegment,
    type NotetakerRecordingLeftTab,
    type NotetakerScratchpadAnchorDisplay,
    type NotetakerStatusBadgeVariant,
    type NotetakerStudioDetailTab,
    type NotetakerStudioMode,
} from './notetaker-types';

/** Interval (ms) for updating the live recording elapsed timer display. */
const RECORDING_TIMER_TICK_MS = 1000;
/** Maximum recent sessions loaded into the left rail per query. */
const RECENT_SESSIONS_QUERY_LIMIT = 100;
/** Maximum transcript segments loaded into the detail transcript viewer. */
const TRANSCRIPT_SEGMENTS_QUERY_LIMIT = 5000;
/** Maximum visible session titles surfaced in the emitted studio state snapshot. */
const STATE_SNAPSHOT_TITLE_CAP = 25;
/** Distance (px) from the bottom of the live transcript container considered near-bottom for auto-scroll. */
const LIVE_TRANSCRIPT_AUTO_SCROLL_THRESHOLD_PX = 48;
/** Duration (ms) a newly added or updated live transcript turn remains highlighted before returning to rest. */
const LIVE_TRANSCRIPT_FRESH_HIGHLIGHT_MS = 2500;

/**
 * Reusable L2 Notetaker Studio composite component (`<mj-notetaker-studio>`).
 *
 * Provides full browser-based meeting capture (microphone + optional browser tab audio with
 * graceful mic-only fallback), mandatory disclosure confirmation, live timestamped scratchpad
 * anchoring, server transcription, template-driven AI note enhancement, and MJ Doc artifact
 * publishing — with zero Router or Explorer dependencies.
 *
 * All data access routes strictly through `this.ProviderToUse`. Navigation intents (such as
 * opening a published MJ Doc Artifact) are emitted via `@Output()` events for the host to handle.
 */
@Component({
    standalone: true,
    selector: 'mj-notetaker-studio',
    templateUrl: './notetaker-studio.component.html',
    styleUrls: ['./notetaker-studio.component.css'],
    changeDetection: ChangeDetectionStrategy.OnPush,
    imports: [
        CommonModule,
        FormsModule,
        MarkdownModule,
        ProjectsModule,
        MJButtonDirective,
        MJAlertComponent,
        MJEmptyStateComponent,
        NotetakerCallAgentTabComponent,
        NotetakerLiveAgentPickerComponent,
        NotetakerLiveAgentRailComponent,
    ],
})
export class NotetakerStudioComponent extends BaseAngularComponent implements OnInit, OnDestroy {
    private readonly cdr = inject(ChangeDetectorRef);
    private readonly realtimeSession = inject(RealtimeSessionService, { optional: true });

    // ── Inputs (getter/setter pattern; no ngOnChanges) ─────────────────────────
    private _selectedSessionID: string | null = null;
    private isInitialized = false;
    private isDestroyed = false;

    /** Externally requested session ID (e.g. from host query params or deep links). */
    @Input()
    public set SelectedSessionID(value: string | null) {
        const normalized = value?.trim() || null;
        if (normalized === this._selectedSessionID) {
            return;
        }
        this._selectedSessionID = normalized;
        if (this.isInitialized && !this.IsRecording) {
            void this.applySelectedSessionInput(normalized);
        }
    }
    public get SelectedSessionID(): string | null {
        return this._selectedSessionID;
    }

    /** Optional custom media-host factory (primarily for unit tests and custom hosts). */
    @Input() public MediaHostFactory: (() => IBrowserNotetakerMediaHost) | null = null;

    private _liveCallAgentEnabledOverride: boolean | null = null;

    /** Optional override for org-level `Notetaker.LiveCallAgent.Enabled` flag (primarily for Storybook/tests). */
    @Input()
    public set LiveCallAgentEnabledOverride(value: boolean | null) {
        if (value === this._liveCallAgentEnabledOverride) {
            return;
        }
        this._liveCallAgentEnabledOverride = value;
        if (this.isInitialized && this.IsLiveCallAgentEnabled && (this.RunnableLiveAgents?.length ?? 0) === 0) {
            void this.loadLiveCallAgentPreferences();
        }
        this.markForCheck();
    }
    public get LiveCallAgentEnabledOverride(): boolean | null {
        return this._liveCallAgentEnabledOverride ?? null;
    }

    /** Optional custom default-agent resolver override (primarily for unit tests). */
    @Input() public DefaultAgentResolverOverride: NotetakerDefaultAgentResolverLike | null = null;

    // ── Outputs (L2 -> L3 intent events) ───────────────────────────────────────
    /** Fired when the active selected session changes (or clears to setup mode). */
    @Output() public SessionSelected = new EventEmitter<NotetakerSessionSelectedEventArgs>();

    /** Fired when the user requests to open a published MJ Doc (`MJ: Artifacts`) record. */
    @Output() public ArtifactOpenRequested = new EventEmitter<NotetakerArtifactOpenRequestedEventArgs>();

    /** Fired whenever high-level studio state changes so hosts can sync agent context. */
    @Output() public StudioStateChanged = new EventEmitter<NotetakerStudioStateChangedEventArgs>();

    /** Fired whenever active browser recording starts or ends so hosts (e.g. Explorer header) can show a live indicator. */
    @Output() public RecordingStateChanged = new EventEmitter<NotetakerRecordingStateChangedEventArgs>();

    /** Router-free semantic event bubbled when a Live Call Agent card requests opening an entity record. */
    @Output() public OpenEntityRecord = new EventEmitter<RealtimeOpenEntityRecordEvent>();

    /** Router-free semantic event bubbled when a Live Call Agent card requests opening an application. */
    @Output() public OpenApp = new EventEmitter<RealtimeOpenAppEvent>();

    /** Router-free semantic event bubbled when a Live Call Agent card requests opening an external URL. */
    @Output() public OpenUrl = new EventEmitter<RealtimeOpenUrlEvent>();

    /** Router-free semantic event bubbled when a human clicks a proposed action on a Live Call Agent card. */
    @Output() public RunProposedAction = new EventEmitter<RealtimeRunProposedActionEvent>();

    // ── Static option catalogs for templates ───────────────────────────────────
    public readonly DisclosureMethods = NOTETAKER_DISCLOSURE_METHODS;
    public readonly NoteKinds = NOTETAKER_NOTE_KINDS;
    public readonly LeftRailMinWidthPx = NOTETAKER_LEFT_RAIL_MIN_WIDTH_PX;
    public readonly LeftRailMaxWidthPx = NOTETAKER_LEFT_RAIL_MAX_WIDTH_PX;
    public readonly ScratchpadMinWidthPct = NOTETAKER_SCRATCHPAD_MIN_WIDTH_PCT;
    public readonly ScratchpadMaxWidthPct = NOTETAKER_SCRATCHPAD_MAX_WIDTH_PCT;

    // ── User-adjustable layout state (persisted via UserInfoEngine) ────────────
    public LeftRailCollapsed = false;
    public LeftRailWidthPx = NOTETAKER_LEFT_RAIL_DEFAULT_WIDTH_PX;
    public ScratchpadWidthPct = NOTETAKER_SCRATCHPAD_DEFAULT_WIDTH_PCT;
    public ActiveResizeHandle: 'left-rail' | 'scratchpad' | null = null;

    @ViewChild('RecordingBodyContainer')
    public RecordingBodyContainer?: ElementRef<HTMLElement>;

    @ViewChild('ScratchpadDetailContainer')
    public ScratchpadDetailContainer?: ElementRef<HTMLElement>;

    @ViewChild('LiveTranscriptScroller')
    public LiveTranscriptScroller?: ElementRef<HTMLElement>;

    // ── Left rail / catalog state ──────────────────────────────────────────────
    public Sessions: MJNotetakerSessionEntity[] = [];
    public Templates: MJNotetakerTemplateEntity[] = [];
    public SessionSearchQuery = '';
    public IsLoadingSessions = false;
    public ErrorMessage: string | null = null;
    public StatusBannerMessage: string | null = null;

    // ── Active workspace mode & detail selection ───────────────────────────────
    public Mode: NotetakerStudioMode = 'setup';
    public ActiveDetailTab: NotetakerStudioDetailTab = 'notes';
    public SelectedSession: MJNotetakerSessionEntity | null = null;
    public SelectedTranscript: MJTranscriptEntity | null = null;
    public TranscriptSegments: MJTranscriptSegmentEntity[] = [];
    public TranscriptSearchQuery = '';
    public SessionNotes: MJNotetakerNoteEntity[] = [];
    public ActiveNoteID: string | null = null;
    public DetailAnchors: NotetakerScratchpadAnchorDisplay[] = [];
    public IsLoadingDetail = false;

    // ── Pre-capture setup form state ───────────────────────────────────────────
    public DraftTitle = '';
    public DraftTemplateID: string | null = null;
    private persistedTemplateIdPref: string | null = null;
    private noteTemplateUserModified = false;
    public DraftAudioSourceMode: NotetakerAudioSourceMode = DEFAULT_NOTETAKER_AUDIO_SOURCE_MODE;
    private audioSourceUserModified = false;
    public DraftDisclosureMethod: NotetakerDisclosureMethod = DEFAULT_NOTETAKER_DISCLOSURE_METHOD;
    private disclosureMethodUserModified = false;
    public DraftDisclosureNoticeText: string =
        DEFAULT_NOTETAKER_DISCLOSURE_NOTICE_BY_METHOD[DEFAULT_NOTETAKER_DISCLOSURE_METHOD];
    public DraftPreferLiveTranscript = false;
    private preferLiveTranscriptUserModified = false;
    public DisclosureConfirmed = false;
    private disclosureTextCustomized = false;
    private disclosureNoticeUserModified = false;

    // ── Live recording state ───────────────────────────────────────────────────
    public IsStartingRecording = false;
    public IsStoppingRecording = false;
    public IsTranscribing = false;
    public IsRecording = false;
    public ActiveRecordingSessionID: string | null = null;
    public ActiveRecordingTitle = '';
    public ActiveAudioModeLabel = 'Microphone Only';
    public TabFallbackNotice: string | null = null;
    public ElapsedMs = 0;
    public AudioLevelPercent = 0;
    public UploadedShardCount = 0;
    public LastShardError: string | null = null;
    public LiveScratchpadMarkdown = '';
    public QuickAnchorText = '';
    public IsPinningAnchor = false;
    public LiveAnchors: NotetakerScratchpadAnchorDisplay[] = [];
    public AnchorsStripExpanded = false;
    public ActiveRecordingLeftTab: NotetakerRecordingLeftTab = 'scratchpad';
    public LiveTranscriptTurns: NotetakerLiveTranscriptTurn[] = [];
    public ShowAgentLiveTranscriptTurns = false;
    public LivePreviewTranscriptTurns: NotetakerLiveTranscriptTurn[] = [];
    public IsRefiningLiveTranscript = false;
    public IsLiveTranscriptAutoScrollActive = true;
    private liveCaptionsSub: Subscription | null = null;
    private freshTranscriptTurnIds = new Set<string>();
    private freshTranscriptTimers = new Map<string, ReturnType<typeof setTimeout>>();
    private liveTranscriptTextById = new Map<string, string>();
    private liveTranscriptScrollFrameId: number | null = null;

    // ── Live Call Agent state (gated by Notetaker.LiveCallAgent.Enabled) ──────
    public RunnableLiveAgents: MJAIAgentEntityExtended[] = [];
    public DefaultLiveAgentId: string | null = null;
    public SelectedLiveAgentIds: string[] = [];
    public LiveAgentAutoJoin = false;
    public IsLiveAgentActive = false;
    public IsStartingLiveAgent = false;
    public LiveAgentError: string | null = null;
    public ActiveLiveAgentSessionID: string | null = null;
    public ActiveLiveSpeakerState: BrowserNotetakerActiveSpeakerState = 'silence';
    public ActiveAudioTap: BrowserNotetakerAudioTap | null = null;
    private activeSpeakerStateUnsub: (() => void) | null = null;
    private lastRecordedLiveAgentSessionByNotetakerId = new Map<string, string>();

    // ── Post-call interactive debrief state ────────────────────────────────────
    public IsDebriefActive = false;
    public IsStartingDebrief = false;
    public DebriefAgentName = 'Assistant';
    public DebriefError: string | null = null;
    public DebriefChainRefreshNonce = 0;
    public PreferredReviewAgentSessionID: string | null = null;
    private activeDebriefAgentSessionId: string | null = null;

    // ── Post-session enhancement & publish state ───────────────────────────────
    public EnhanceTemplateID: string | null = null;
    public EnhanceNoteKind: MJNotetakerNoteEntity['Kind'] = 'Enhanced';
    public IsGeneratingNotes = false;
    public IsPublishingArtifact = false;
    public IsEditingScratchpad = false;
    public EditableScratchpadDraft = '';
    public IsSavingScratchpad = false;
    public PublishedArtifactBanner: { ArtifactID: string; NoteID: string; Title: string } | null = null;

    // ── Private capture & layout plumbing ──────────────────────────────────────
    private activeTransport: GraphQLNotetakerTransport | null = null;
    private activeMediaHost: IBrowserNotetakerMediaHost | null = null;
    private captureSession: NotetakerBrowserCaptureSession | null = null;
    private recordingStartedAtMs: number | null = null;
    private elapsedTimer: ReturnType<typeof setInterval> | null = null;
    private layoutUserModified = false;
    private activeMouseMoveListener: ((event: MouseEvent) => void) | null = null;
    private activeMouseUpListener: (() => void) | null = null;
    private previousBodyUserSelect: string | null = null;
    private previousBodyCursor: string | null = null;

    // ── Computed getters for template bindings ─────────────────────────────────
    public get FilteredSessions(): MJNotetakerSessionEntity[] {
        const query = this.SessionSearchQuery.trim().toLowerCase();
        if (!query) {
            return this.Sessions;
        }
        return this.Sessions.filter((s) => {
            const title = (s.Title || 'Untitled Session').toLowerCase();
            const status = (s.Status || '').toLowerCase();
            return title.includes(query) || status.includes(query);
        });
    }

    public get FilteredTranscriptSegments(): MJTranscriptSegmentEntity[] {
        const query = this.TranscriptSearchQuery.trim().toLowerCase();
        if (!query) {
            return this.TranscriptSegments;
        }
        return this.TranscriptSegments.filter((seg) => {
            const speaker = (seg.SpeakerLabel || seg.SpeakerKey || seg.AudioChannel || '').toLowerCase();
            const text = (seg.Text || '').toLowerCase();
            return speaker.includes(query) || text.includes(query);
        });
    }

    /** Live transcript turns filtered by the "Show agent turns" toggle (user/meeting turns only by default). */
    public get VisibleLiveTranscriptTurns(): NotetakerLiveTranscriptTurn[] {
        const turns = this.LiveTranscriptTurns ?? [];
        if (this.ShowAgentLiveTranscriptTurns) {
            return turns;
        }
        return turns.filter((turn) => turn.Role === 'User');
    }

    /** Count of silent agent side-channel turns currently hidden or included in Live Transcript. */
    public get AgentLiveTranscriptTurnCount(): number {
        return (this.LiveTranscriptTurns ?? []).filter((turn) => turn.Role === 'Assistant').length;
    }

    /** True when the detail Transcript view should show captured live turns while batch transcription runs. */
    public get ShowLivePreviewTranscript(): boolean {
        return (
            (this.TranscriptSegments?.length ?? 0) === 0 &&
            (this.LivePreviewTranscriptTurns?.length ?? 0) > 0 &&
            (this.IsTranscribing || this.IsRefiningLiveTranscript)
        );
    }

    /** Search-filtered live preview turns shown immediately after stopping while batch STT refines them. */
    public get FilteredLivePreviewTurns(): NotetakerLiveTranscriptTurn[] {
        const turns = this.LivePreviewTranscriptTurns ?? [];
        const query = this.TranscriptSearchQuery.trim().toLowerCase();
        if (!query) {
            return turns;
        }
        return turns.filter((turn) => {
            const speaker = (turn.SpeakerLabel || '').toLowerCase();
            const text = (turn.Text || '').toLowerCase();
            return speaker.includes(query) || text.includes(query);
        });
    }

    public get CurrentNote(): MJNotetakerNoteEntity | null {
        if (this.SessionNotes.length === 0) {
            return null;
        }
        if (this.ActiveNoteID) {
            const match = this.SessionNotes.find((n) => UUIDsEqual(n.ID, this.ActiveNoteID));
            if (match) {
                return match;
            }
        }
        return this.SessionNotes.find((n) => n.IsCurrent) ?? this.SessionNotes[0];
    }

    public get CanStartRecording(): boolean {
        return (
            !this.IsStartingRecording &&
            !this.IsRecording &&
            this.DisclosureConfirmed &&
            this.DraftDisclosureNoticeText.trim().length > 0
        );
    }

    public get ElapsedLabel(): string {
        return FormatNotetakerTimestampMs(this.ElapsedMs);
    }

    public get SelectedTemplateDescription(): string | null {
        if (!this.DraftTemplateID) {
            return null;
        }
        const tpl = this.Templates.find((t) => UUIDsEqual(t.ID, this.DraftTemplateID));
        return tpl?.Description ?? null;
    }

    public get IsSelectedSessionOwner(): boolean {
        const currentUserId = this.ProviderToUse.CurrentUser?.ID;
        return Boolean(
            this.SelectedSession && currentUserId && UUIDsEqual(this.SelectedSession.OwnerUserID, currentUserId),
        );
    }

    public get CanGenerateNotesForSelected(): boolean {
        if (
            !this.SelectedSession ||
            !this.IsSelectedSessionOwner ||
            !this.SelectedSession.TranscriptID ||
            this.SelectedTranscript?.Status !== 'Ready' ||
            this.IsGeneratingNotes
        ) {
            return false;
        }
        return (
            this.SelectedSession.Status === 'Enhancing' ||
            this.SelectedSession.Status === 'Completed' ||
            this.SelectedSession.Status === 'Failed'
        );
    }

    public get CanRetryTranscriptionForSelected(): boolean {
        if (!this.SelectedSession || !this.IsSelectedSessionOwner || this.IsTranscribing) {
            return false;
        }
        return this.SelectedSession.Status === 'Failed' && !this.SelectedSession.TranscriptID;
    }

    public get CanPublishCurrentNote(): boolean {
        return Boolean(
            this.IsSelectedSessionOwner &&
                this.CurrentNote &&
                !this.CurrentNote.ArtifactID &&
                !this.IsPublishingArtifact,
        );
    }

    public get IsFinalizing(): boolean {
        return this.IsStoppingRecording || this.IsTranscribing;
    }

    public get CanEditSelectedScratchpad(): boolean {
        return Boolean(this.SelectedSession && this.IsSelectedSessionOwner);
    }

    /** True ONLY when `Notetaker.LiveCallAgent.Enabled` is explicitly enabled for this org (default `false`). */
    public get IsLiveCallAgentEnabled(): boolean {
        return IsNotetakerLiveCallAgentEnabledByOrg(this.ProviderToUse, this.LiveCallAgentEnabledOverride ?? null);
    }

    /** Linked `MJ: AI Agent Sessions` ID for the currently viewed Notetaker session, if any. */
    public get SelectedLiveAgentSessionID(): string | null {
        const session = this.SelectedSession;
        if (!session) {
            return null;
        }
        const persisted = session.LiveAgentSessionID?.trim() || null;
        if (persisted) {
            return persisted;
        }
        return this.resolveLinkedLiveAgentSessionId(session.ID);
    }

    /** True when the user has scrolled away from the latest live transcript entry and turns exist. */
    public get ShowJumpToLatestTranscript(): boolean {
        return !this.IsLiveTranscriptAutoScrollActive && this.VisibleLiveTranscriptTurns.length > 0;
    }

    /** Display name of the selected lead Live Call Agent (or `'Assistant'` fallback). */
    public get LeadLiveAgentName(): string {
        const ids = this.SelectedLiveAgentIds ?? [];
        const agents = this.RunnableLiveAgents ?? [];
        if (ids.length === 0) {
            return 'Assistant';
        }
        const lead = agents.find((a) => UUIDsEqual(a.ID, ids[0]));
        return lead?.Name?.trim() || 'Assistant';
    }

    // ── Lifecycle ──────────────────────────────────────────────────────────────
    public async ngOnInit(): Promise<void> {
        this.isInitialized = true;
        this.loadLayoutPrefsFromEngine();
        await this.LoadInitialData();
    }

    public ngOnDestroy(): void {
        const wasRecording = this.IsRecording;
        this.isDestroyed = true;
        this.IsRecording = false;
        this.stopElapsedTimer();
        this.stopActiveResize();
        this.unsubscribeLiveTranscript();
        this.clearFreshTranscriptHighlights();
        this.cancelPendingLiveTranscriptScroll();
        if (wasRecording) {
            this.emitRecordingStateChanged();
        }
        void this.teardownLiveCallAgent();
        void this.teardownPostCallDebrief();
        void this.disposeActiveMediaHost();
    }

    // ── Public Actions (templates & L3 host controls) ──────────────────────────
    public async LoadInitialData(): Promise<void> {
        await Promise.all([
            this.RefreshSessions(),
            this.loadTemplates(),
            this.ensureLayoutPrefsLoaded(),
            this.loadLiveCallAgentPreferences(),
        ]);
        if (this._selectedSessionID) {
            await this.applySelectedSessionInput(this._selectedSessionID);
        } else {
            this.emitStateChanged();
        }
    }

    public OnLiveAgentSelectionChanged(agentIds: string[]): void {
        this.SelectedLiveAgentIds = [...agentIds];
        PersistNotetakerSelectedLiveAgentIds(this.SelectedLiveAgentIds, this.ProviderToUse);
        this.markForCheck();
    }

    public OnLiveAgentAutoJoinChanged(autoJoin: boolean): void {
        this.LiveAgentAutoJoin = autoJoin;
        PersistNotetakerAutoJoinLiveAgent(autoJoin, this.ProviderToUse);
        this.markForCheck();
    }

    public async StartLiveCallAgent(): Promise<void> {
        if (!this.IsLiveCallAgentEnabled || !this.IsRecording || this.IsLiveAgentActive || this.IsStartingLiveAgent) {
            return;
        }
        if (!this.realtimeSession) {
            this.LiveAgentError = 'Realtime session runtime is unavailable.';
            this.markForCheck();
            return;
        }
        const selectedAgents = this.resolveSelectedLiveAgentEntities();
        if (selectedAgents.length === 0) {
            this.LiveAgentError = 'Select at least one runnable agent before starting Live Call Agent.';
            this.markForCheck();
            return;
        }

        this.IsStartingLiveAgent = true;
        this.LiveAgentError = null;
        this.markForCheck();

        try {
            const tap = this.createActiveAudioTap();
            const lead = selectedAgents[0];
            const configOverridesJson = BuildLiveCallAgentConfigOverridesJson(selectedAgents);
            const startOptions = BuildLiveCallAgentStartOptions(tap);

            await this.realtimeSession.StartRealtimeSession(
                lead.ID,
                null,
                null,
                lead.Name,
                null,
                null,
                null,
                configOverridesJson,
                false,
                null,
                NOTETAKER_APPLICATION_ID,
                null,
                startOptions,
            );

            if (this.isDestroyed || !this.IsRecording) {
                await this.teardownLiveCallAgent();
                return;
            }

            this.IsLiveAgentActive = true;
            this.subscribeLiveTranscript();
            const liveSessionId = this.realtimeSession.CurrentAgentSessionId ?? null;
            this.ActiveLiveAgentSessionID = liveSessionId;
            if (liveSessionId && this.ActiveRecordingSessionID) {
                this.recordLiveAgentSessionLink(this.ActiveRecordingSessionID, liveSessionId);
                void this.attachLiveAgentSessionToServer(this.ActiveRecordingSessionID, liveSessionId);
            }
        } catch (error) {
            this.disposeActiveAudioTap();
            this.IsLiveAgentActive = false;
            this.LiveAgentError = this.formatErrorMessage(error, 'Failed to start Live Call Agent.');
        } finally {
            this.IsStartingLiveAgent = false;
            this.markForCheck();
        }
    }

    public async StopLiveCallAgent(): Promise<void> {
        await this.teardownLiveCallAgent();
        this.markForCheck();
    }

    public OnLiveAgentSessionEnded(): void {
        this.disposeActiveAudioTap();
        this.IsLiveAgentActive = false;
        this.markForCheck();
    }

    public SubmitAskLiveAgent(prompt: string): void {
        const trimmed = prompt.trim();
        if (!trimmed || !this.IsLiveAgentActive || !this.realtimeSession) {
            return;
        }
        this.realtimeSession.SendText(trimmed);
    }

    /** Emits router-free `OpenEntityRecord` for the selected session's linked `MJ: AI Agent Sessions` record. */
    public RequestOpenLiveAgentSession(): void {
        const liveSessionId = this.SelectedLiveAgentSessionID;
        if (!liveSessionId) {
            return;
        }
        this.OpenEntityRecord.emit({
            EntityName: NOTETAKER_ENTITY_NAMES.AGENT_SESSIONS,
            RecordID: liveSessionId,
            SourceChannel: 'Notetaker',
        });
    }

    /**
     * Launches an interactive (non-listen-only, `'audio-and-text'`) realtime session resumed from
     * the latest session in the call's debrief chain (`resumeFromSessionId`, falling back to
     * `SelectedLiveAgentSessionID`) so context accumulates across follow-ups.
     */
    public async StartPostCallDebrief(resumeFromSessionId?: string | null): Promise<void> {
        const liveSessionId = resumeFromSessionId?.trim() || this.SelectedLiveAgentSessionID;
        if (!liveSessionId || this.IsRecording || this.IsDebriefActive || this.IsStartingDebrief) {
            return;
        }
        if (!this.realtimeSession) {
            this.DebriefError = 'Realtime session runtime is unavailable.';
            this.markForCheck();
            return;
        }

        this.IsStartingDebrief = true;
        this.DebriefError = null;
        this.markForCheck();

        try {
            const target = await this.resolveDebriefTargetAgent(liveSessionId);
            if (!target) {
                this.DebriefError = 'Unable to resolve the call agent for post-call debrief.';
                return;
            }
            const startOptions = BuildPostCallDebriefStartOptions();
            await this.realtimeSession.StartRealtimeSession(
                target.AgentID,
                null,
                liveSessionId,
                target.AgentName,
                null,
                null,
                null,
                null,
                false,
                null,
                NOTETAKER_APPLICATION_ID,
                null,
                startOptions,
            );
            if (this.isDestroyed) {
                await this.teardownPostCallDebrief();
                return;
            }
            this.activeDebriefAgentSessionId = this.realtimeSession.CurrentAgentSessionId ?? null;
            this.DebriefAgentName = target.AgentName;
            this.IsDebriefActive = true;
        } catch (error) {
            this.activeDebriefAgentSessionId = null;
            this.IsDebriefActive = false;
            this.DebriefError = this.formatErrorMessage(error, 'Failed to start post-call debrief.');
        } finally {
            this.IsStartingDebrief = false;
            this.markForCheck();
        }
    }

    /** Ends the active post-call interactive debrief session, refreshes the chain, and selects the completed debrief. */
    public async ClosePostCallDebrief(): Promise<void> {
        const completedId = this.realtimeSession?.CurrentAgentSessionId ?? this.activeDebriefAgentSessionId ?? null;
        this.activeDebriefAgentSessionId = null;
        await this.teardownPostCallDebrief();
        this.notifyDebriefChainUpdated(completedId);
        this.markForCheck();
    }

    /** Handles natural end of the embedded post-call debrief overlay and refreshes the debrief chain. */
    public OnDebriefEnded(): void {
        const completedId = this.realtimeSession?.CurrentAgentSessionId ?? this.activeDebriefAgentSessionId ?? null;
        this.activeDebriefAgentSessionId = null;
        this.IsDebriefActive = false;
        this.notifyDebriefChainUpdated(completedId);
        this.markForCheck();
    }

    // ── Layout Controls (Collapsible / Resizable Rail & Scratchpad) ────────────
    public ToggleLeftRail(): void {
        this.LeftRailCollapsed = !this.LeftRailCollapsed;
        this.layoutUserModified = true;
        if (this.LeftRailCollapsed && this.ActiveResizeHandle === 'left-rail') {
            this.stopActiveResize();
        }
        this.persistLayoutPrefs();
        this.markForCheck();
    }

    public SetLeftRailWidth(widthPx: number): void {
        const clamped = ClampNotetakerLeftRailWidth(widthPx);
        if (clamped === this.LeftRailWidthPx) {
            return;
        }
        this.LeftRailWidthPx = clamped;
        this.layoutUserModified = true;
        this.persistLayoutPrefs();
        this.markForCheck();
    }

    public ResetLeftRailWidth(): void {
        this.SetLeftRailWidth(NOTETAKER_LEFT_RAIL_DEFAULT_WIDTH_PX);
    }

    public SetScratchpadWidthPct(widthPct: number): void {
        const clamped = ClampNotetakerScratchpadWidthPct(widthPct);
        if (clamped === this.ScratchpadWidthPct) {
            return;
        }
        this.ScratchpadWidthPct = clamped;
        this.layoutUserModified = true;
        this.persistLayoutPrefs();
        this.markForCheck();
    }

    public ResetScratchpadWidth(): void {
        this.SetScratchpadWidthPct(NOTETAKER_SCRATCHPAD_DEFAULT_WIDTH_PCT);
    }

    public OnLeftRailResizeStart(event: MouseEvent): void {
        if (event.button !== 0 || this.LeftRailCollapsed) {
            return;
        }
        event.preventDefault();
        const startX = event.clientX;
        const startWidth = this.LeftRailWidthPx;
        this.beginDragResize('left-rail', (moveEvent) => {
            const deltaX = moveEvent.clientX - startX;
            this.SetLeftRailWidth(startWidth + deltaX);
        });
    }

    public OnLeftRailSplitterKeydown(event: KeyboardEvent): void {
        if (event.key === 'ArrowLeft') {
            event.preventDefault();
            this.SetLeftRailWidth(this.LeftRailWidthPx - NOTETAKER_LEFT_RAIL_KEYBOARD_STEP_PX);
        } else if (event.key === 'ArrowRight') {
            event.preventDefault();
            this.SetLeftRailWidth(this.LeftRailWidthPx + NOTETAKER_LEFT_RAIL_KEYBOARD_STEP_PX);
        } else if (event.key === 'Home') {
            event.preventDefault();
            this.SetLeftRailWidth(NOTETAKER_LEFT_RAIL_MIN_WIDTH_PX);
        } else if (event.key === 'End') {
            event.preventDefault();
            this.SetLeftRailWidth(NOTETAKER_LEFT_RAIL_MAX_WIDTH_PX);
        } else if (event.key === 'Enter' || event.key === ' ') {
            event.preventDefault();
            this.ResetLeftRailWidth();
        }
    }

    public OnScratchpadResizeStart(event: MouseEvent, surface: 'recording' | 'detail'): void {
        if (event.button !== 0) {
            return;
        }
        const containerWidth = this.resolveScratchpadContainerWidth(surface);
        if (containerWidth <= 0) {
            return;
        }
        event.preventDefault();
        const startX = event.clientX;
        const startPct = this.ScratchpadWidthPct;
        this.beginDragResize('scratchpad', (moveEvent) => {
            const deltaPct = ((moveEvent.clientX - startX) / containerWidth) * 100;
            this.SetScratchpadWidthPct(startPct + deltaPct);
        });
    }

    public OnScratchpadSplitterKeydown(event: KeyboardEvent): void {
        if (event.key === 'ArrowLeft') {
            event.preventDefault();
            this.SetScratchpadWidthPct(this.ScratchpadWidthPct - NOTETAKER_SCRATCHPAD_KEYBOARD_STEP_PCT);
        } else if (event.key === 'ArrowRight') {
            event.preventDefault();
            this.SetScratchpadWidthPct(this.ScratchpadWidthPct + NOTETAKER_SCRATCHPAD_KEYBOARD_STEP_PCT);
        } else if (event.key === 'Home') {
            event.preventDefault();
            this.SetScratchpadWidthPct(NOTETAKER_SCRATCHPAD_MIN_WIDTH_PCT);
        } else if (event.key === 'End') {
            event.preventDefault();
            this.SetScratchpadWidthPct(NOTETAKER_SCRATCHPAD_MAX_WIDTH_PCT);
        } else if (event.key === 'Enter' || event.key === ' ') {
            event.preventDefault();
            this.ResetScratchpadWidth();
        }
    }

    public async RefreshSessions(): Promise<void> {
        this.IsLoadingSessions = true;
        this.ErrorMessage = null;
        this.markForCheck();

        try {
            const rv = RunView.FromMetadataProvider(this.ProviderToUse);
            const result = await rv.RunView<MJNotetakerSessionEntity>(
                {
                    EntityName: NOTETAKER_ENTITY_NAMES.SESSIONS,
                    OrderBy: '__mj_CreatedAt DESC',
                    MaxRows: RECENT_SESSIONS_QUERY_LIMIT,
                    ResultType: 'entity_object',
                },
                this.ProviderToUse.CurrentUser,
            );
            if (!result.Success) {
                this.ErrorMessage = result.ErrorMessage || 'Failed to load notetaker sessions.';
            } else {
                this.Sessions = result.Results ?? [];
            }
        } catch (error) {
            this.ErrorMessage = this.formatErrorMessage(error, 'Failed to load notetaker sessions.');
        } finally {
            this.IsLoadingSessions = false;
            this.emitStateChanged();
            this.markForCheck();
        }
    }

    public StartNewSessionSetup(): void {
        if (this.IsRecording) {
            return;
        }
        void this.teardownPostCallDebrief();
        this.ErrorMessage = null;
        this.StatusBannerMessage = null;
        this.DebriefError = null;
        this.PublishedArtifactBanner = null;
        this.SelectedSession = null;
        this._selectedSessionID = null;
        this.PreferredReviewAgentSessionID = null;
        this.activeDebriefAgentSessionId = null;
        this.LivePreviewTranscriptTurns = [];
        this.IsRefiningLiveTranscript = false;
        this.Mode = 'setup';
        this.DisclosureConfirmed = false;
        this.SessionSelected.emit(new NotetakerSessionSelectedEventArgs(null, null));
        this.emitStateChanged();
        this.markForCheck();
    }

    public async SelectSessionByID(sessionId: string): Promise<void> {
        if (this.IsRecording) {
            return;
        }
        const trimmed = sessionId?.trim() || '';
        if (!IsValidUUID(trimmed)) {
            this.resetToSetupWithError(`Invalid Notetaker session ID "${trimmed}".`);
            return;
        }
        const existing = this.Sessions.find((s) => UUIDsEqual(s.ID, trimmed)) ?? null;
        if (existing) {
            await this.SelectSession(existing);
            return;
        }
        const loaded = await this.loadSingleSession(trimmed);
        if (loaded) {
            await this.SelectSession(loaded);
        } else {
            this.resetToSetupWithError(`Notetaker session "${trimmed}" was not found or is not accessible.`);
        }
    }

  public SelectedSessionProjects: ProjectRecordLinkSummary[] = [];
  public ShowSaveToProjectDialog = false;
  private sessionProjectsLoadSeq = 0;

  public async LoadSelectedSessionProjects(sessionId: string): Promise<void> {
    const provider = this.ProviderToUse;
    const user = provider?.CurrentUser;
    const seq = ++this.sessionProjectsLoadSeq;
    if (!provider || !user || !sessionId) {
      this.SelectedSessionProjects = [];
      return;
    }
    try {
      const map = await ProjectHubEngine.Instance.GetProjectsForRecords(
        'MJ: Notetaker Sessions',
        [sessionId],
        user,
        provider,
      );
      if (seq !== this.sessionProjectsLoadSeq || !UUIDsEqual(this.SelectedSession?.ID, sessionId)) {
        return;
      }
      this.SelectedSessionProjects = map.Get(sessionId) ?? [];
    } catch {
      if (seq === this.sessionProjectsLoadSeq && UUIDsEqual(this.SelectedSession?.ID, sessionId)) {
        this.SelectedSessionProjects = [];
      }
    } finally {
      if (seq === this.sessionProjectsLoadSeq) {
        this.markForCheck();
      }
    }
  }

    public OpenSaveRecapToProject(): void {
        if (!this.SelectedSession) {
            return;
        }
        this.ShowSaveToProjectDialog = true;
        this.markForCheck();
    }

    public async OnSessionLinkedToProject(ev: { ProjectID: string; ProjectName: string }): Promise<void> {
        const session = this.SelectedSession;
        const provider = this.ProviderToUse;
        const user = provider?.CurrentUser;
        if (session && provider && user) {
            // Also link any published recap/action-item MJ Doc artifact to the same project as Output
            const publishedArtifactId = this.SessionNotes.find((n) => n.ArtifactID)?.ArtifactID;
            if (publishedArtifactId) {
                await ProjectHubEngine.Instance.LinkRecordToProject(
                    {
                        ProjectID: ev.ProjectID,
                        EntityNameOrID: 'MJ: Artifacts',
                        RecordID: publishedArtifactId,
                        DisplayLabel: `${session.Title || 'Meeting'} — Recap & Action Items`,
                        ProjectLinkTypeName: 'Output',
                        Notes: 'Saved from Notetaker Studio meeting recap',
                    },
                    user,
                    provider,
                ).catch(() => undefined);
            }
            this.StatusBannerMessage = `Saved recap & action items to project "${ev.ProjectName}".`;
            await this.LoadSelectedSessionProjects(session.ID);
        }
    }

    public OnSessionUnlinkedFromProject(): void {
        if (this.SelectedSession) {
            void this.LoadSelectedSessionProjects(this.SelectedSession.ID);
        }
    }

    public OnOpenProjectPill(projectId: string): void {
        this.OpenEntityRecord.emit({
            EntityName: 'MJ: Projects',
            RecordID: projectId,
        } as RealtimeOpenEntityRecordEvent);
    }

    public async SelectSession(session: MJNotetakerSessionEntity): Promise<void> {
        if (this.IsRecording) {
            return;
        }
        await this.teardownPostCallDebrief();
        this.ErrorMessage = null;
        this.StatusBannerMessage = null;
        this.DebriefError = null;
        this.PublishedArtifactBanner = null;
        this.IsEditingScratchpad = false;
        this.SelectedSession = session;
        this._selectedSessionID = session.ID;
        this.PreferredReviewAgentSessionID = null;
        this.activeDebriefAgentSessionId = null;
        this.LivePreviewTranscriptTurns = [];
        this.IsRefiningLiveTranscript = false;
        this.EnhanceTemplateID = session.TemplateID ?? this.DraftTemplateID;
        this.Mode = 'detail';
        if (this.ActiveDetailTab === 'call-agent' && !this.SelectedLiveAgentSessionID) {
            this.ActiveDetailTab = 'notes';
        }
        this.SessionSelected.emit(new NotetakerSessionSelectedEventArgs(session.ID, session.Title));
        await Promise.all([
            this.loadSessionDetail(session),
            this.LoadSelectedSessionProjects(session.ID),
        ]);
        this.emitStateChanged();
        this.markForCheck();
    }

    public SetActiveDetailTab(tab: NotetakerStudioDetailTab): void {
        if (this.ActiveDetailTab === tab) {
            return;
        }
        this.ActiveDetailTab = tab;
        this.emitStateChanged();
        this.markForCheck();
    }

    public SetActiveRecordingLeftTab(tab: NotetakerRecordingLeftTab): void {
        if (this.ActiveRecordingLeftTab === tab) {
            return;
        }
        this.ActiveRecordingLeftTab = tab;
        if (tab === 'transcript' && this.IsLiveTranscriptAutoScrollActive) {
            this.scheduleLiveTranscriptScroll('auto');
        }
        this.markForCheck();
    }

    /** Updates auto-scroll engagement based on whether the user is near the bottom of the live transcript pane. */
    public OnLiveTranscriptScroll(): void {
        const scroller = this.LiveTranscriptScroller?.nativeElement;
        if (!scroller) {
            return;
        }
        const distanceFromBottom = scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight;
        const nearBottom = distanceFromBottom <= LIVE_TRANSCRIPT_AUTO_SCROLL_THRESHOLD_PX;
        if (nearBottom !== this.IsLiveTranscriptAutoScrollActive) {
            this.IsLiveTranscriptAutoScrollActive = nearBottom;
            this.markForCheck();
        }
    }

    /** Smoothly scrolls the live transcript pane to the latest entry and re-engages auto-scroll. */
    public JumpToLatestTranscript(): void {
        this.IsLiveTranscriptAutoScrollActive = true;
        this.scrollLiveTranscriptToBottom('smooth');
        this.markForCheck();
    }

    /** Returns true while a newly added or updated live transcript turn is in its temporary highlight window. */
    public IsLiveTranscriptTurnFresh(turnId: string): boolean {
        return Boolean(this.freshTranscriptTurnIds?.has(turnId));
    }

    /** Toggles whether silent Live Call Agent assistant turns are displayed inside Live Transcript. */
    public ToggleShowAgentLiveTranscriptTurns(show: boolean): void {
        this.ShowAgentLiveTranscriptTurns = Boolean(show);
        if (this.ActiveRecordingLeftTab === 'transcript' && this.IsLiveTranscriptAutoScrollActive) {
            this.scheduleLiveTranscriptScroll('smooth');
        }
        this.markForCheck();
    }

    /** Updates and persists the optional mic-only live transcript fast-path preference via `UserInfoEngine`. */
    public OnPreferLiveTranscriptChange(prefer: boolean): void {
        this.DraftPreferLiveTranscript = Boolean(prefer);
        this.preferLiveTranscriptUserModified = true;
        this.persistPreferLiveTranscriptPref(this.DraftPreferLiveTranscript);
        this.markForCheck();
    }

    public ToggleAnchorsStrip(): void {
        this.AnchorsStripExpanded = !this.AnchorsStripExpanded;
        this.markForCheck();
    }

    public SetSessionSearchQuery(query: string): void {
        this.SessionSearchQuery = query;
        this.markForCheck();
    }

    public SetTranscriptSearchQuery(query: string): void {
        this.TranscriptSearchQuery = query;
        this.markForCheck();
    }

    public OnDraftTemplateChange(templateId: string | null): void {
        this.DraftTemplateID = templateId;
        this.noteTemplateUserModified = true;
        this.persistNoteTemplateIdPref(templateId);
        this.markForCheck();
    }

    public OnDisclosureMethodChange(method: NotetakerDisclosureMethod): void {
        this.DraftDisclosureMethod = method;
        this.disclosureMethodUserModified = true;
        this.persistDisclosureMethodPref(method);
        if (!this.disclosureTextCustomized) {
            this.DraftDisclosureNoticeText = DEFAULT_NOTETAKER_DISCLOSURE_NOTICE_BY_METHOD[method];
        }
        this.markForCheck();
    }

    public OnDisclosureNoticeInput(text: string): void {
        this.DraftDisclosureNoticeText = text;
        this.disclosureNoticeUserModified = true;
        const defaultForMethod = DEFAULT_NOTETAKER_DISCLOSURE_NOTICE_BY_METHOD[this.DraftDisclosureMethod];
        const isCustom = text.trim().length > 0 && text.trim() !== defaultForMethod.trim();
        this.disclosureTextCustomized = isCustom;
        this.persistDisclosureNoticeTextPref(isCustom ? text : '');
    }

    public SelectAudioSourceMode(mode: NotetakerAudioSourceMode): void {
        this.DraftAudioSourceMode = mode;
        this.audioSourceUserModified = true;
        this.persistAudioSourceModePref(mode);
        this.markForCheck();
    }

    public async StartRecording(): Promise<void> {
        if (!this.CanStartRecording) {
            return;
        }
        this.ErrorMessage = null;
        this.StatusBannerMessage = null;
        this.LastShardError = null;
        this.TabFallbackNotice = null;
        this.persistCaptureSessionDefaults();
        this.IsStartingRecording = true;
        this.markForCheck();

        const title = this.DraftTitle.trim() || `Meeting Notes — ${this.formatShortDateTime(new Date())}`;
        const captureTab = this.DraftAudioSourceMode === 'mic-and-tab';

        try {
            const mediaHost = this.createMediaHost();
            const transport = this.createTransport();
            // Track activeMediaHost BEFORE awaiting so ngOnDestroy() can tear down pending streams/contexts.
            this.activeMediaHost = mediaHost;
            this.activeTransport = transport;

            const session = new NotetakerBrowserCaptureSession({
                MediaHost: mediaHost,
                Transport: transport,
            });

            const { SessionId } = await session.Start({
                Title: title,
                NotetakerTypeCode: 'Standard',
                TemplateId: this.DraftTemplateID,
                CaptureMic: true,
                CaptureTabAudio: captureTab,
                DisclosureMethod: this.DraftDisclosureMethod,
                DisclosureNoticeText: this.DraftDisclosureNoticeText.trim(),
                DisclosurePostedAt: new Date(),
                BotJoin: false,
            });

            if (this.isDestroyed) {
                await this.disposeActiveMediaHost();
                this.resetCaptureRuntime();
                return;
            }

            this.captureSession = session;
            this.ActiveRecordingSessionID = SessionId;
            this.ActiveRecordingTitle = title;
            this.UploadedShardCount = 0;
            this.LiveAnchors = [];
            this.AnchorsStripExpanded = false;
            this.ActiveRecordingLeftTab = 'scratchpad';
            this.LiveTranscriptTurns = [];
            this.LivePreviewTranscriptTurns = [];
            this.IsRefiningLiveTranscript = false;
            this.IsLiveTranscriptAutoScrollActive = true;
            this.clearFreshTranscriptHighlights();
            this.liveTranscriptTextById?.clear();
            this.QuickAnchorText = '';
            this.LiveScratchpadMarkdown = this.resolveTemplateScratchpadStarter(this.DraftTemplateID);
            this.IsRecording = true;
            this.Mode = 'recording';

            const browserHost = mediaHost instanceof BrowserNotetakerMediaHost ? mediaHost : null;
            this.TabFallbackNotice = browserHost?.TabFallbackReason ?? null;
            this.ActiveAudioModeLabel =
                captureTab && !this.TabFallbackNotice ? 'Mic + Tab Audio' : 'Microphone Only';

            this.startElapsedTimer();
            this.subscribeLiveTranscript();
            this._selectedSessionID = SessionId;
            this.SessionSelected.emit(new NotetakerSessionSelectedEventArgs(SessionId, title));
            this.emitStateChanged();
            this.emitRecordingStateChanged();

            if (this.IsLiveCallAgentEnabled && this.LiveAgentAutoJoin) {
                void this.StartLiveCallAgent();
            }
        } catch (error) {
            await this.disposeActiveMediaHost();
            this.resetCaptureRuntime();
            this.ErrorMessage = this.formatErrorMessage(error, 'Unable to start recording.');
        } finally {
            this.IsStartingRecording = false;
            this.markForCheck();
        }
    }

    public async PinScratchpadAnchor(): Promise<void> {
        const line = this.QuickAnchorText.trim();
        if (!line || !this.captureSession || !this.ActiveRecordingSessionID || this.IsPinningAnchor) {
            return;
        }
        this.IsPinningAnchor = true;
        this.ErrorMessage = null;
        this.markForCheck();

        try {
            // Sync any freeform live scratchpad edits to the server FIRST so AppendScratchpadAnchor
            // computes `charOffset` against the true current markdown without offset drift on stop.
            await this.persistOwnerScratchpadIfModified(
                this.ActiveRecordingSessionID,
                this.LiveScratchpadMarkdown,
            );
            await this.captureSession.AddScratchpadAnchor(line);
            const prefix =
                this.LiveScratchpadMarkdown.length > 0 && !this.LiveScratchpadMarkdown.endsWith('\n')
                    ? '\n'
                    : '';
            this.LiveScratchpadMarkdown = `${this.LiveScratchpadMarkdown}${prefix}${line}`;
            this.QuickAnchorText = '';
        } catch (error) {
            this.ErrorMessage = this.formatErrorMessage(error, 'Failed to pin timestamp anchor.');
        } finally {
            this.IsPinningAnchor = false;
            this.markForCheck();
        }
    }

    public OnQuickAnchorKeydown(event: KeyboardEvent): void {
        if ((event.metaKey || event.ctrlKey) && event.key === 'Enter') {
            event.preventDefault();
            void this.PinScratchpadAnchor();
        }
    }

    public async StopAndTranscribe(): Promise<void> {
        if (!this.IsRecording || !this.captureSession || !this.ActiveRecordingSessionID || this.IsStoppingRecording) {
            return;
        }
        const sessionId = this.ActiveRecordingSessionID;
        const transport = this.activeTransport ?? this.createTransport();
        const capturedUserTurns = (this.LiveTranscriptTurns ?? []).filter(
            (turn) => turn.Role === 'User' && turn.Text.trim().length > 0,
        );
        const recordedElapsedMs = Math.max(0, this.ElapsedMs ?? 0);
        const wasMicOnlyRecording = this.ActiveAudioModeLabel === 'Microphone Only';
        const useLiveTranscriptFastPath = Boolean(
            this.DraftPreferLiveTranscript &&
                this.IsLiveCallAgentEnabled &&
                wasMicOnlyRecording &&
                capturedUserTurns.length > 0,
        );

        this.IsStoppingRecording = true;
        this.ErrorMessage = null;
        this.StatusBannerMessage = 'Flushing final audio shards…';
        this.stopElapsedTimer();
        await this.teardownLiveCallAgent();
        this.markForCheck();

        try {
            await this.captureSession.Stop();
            await this.persistOwnerScratchpadIfModified(sessionId, this.LiveScratchpadMarkdown);
            if (this.LastShardError) {
                throw new Error(
                    `Audio upload incomplete (${this.LastShardError}). Transcription was skipped to preserve uploaded shards.`,
                );
            }
            this.resetCaptureRuntime();

            this.IsTranscribing = true;
            this.StatusBannerMessage = useLiveTranscriptFastPath
                ? 'Finalizing session with live transcript…'
                : 'Transcribing recorded audio…';

            // Instant live preview: show captured user turns immediately in the session's Transcript view
            // while batch transcription refines them in the background.
            if (capturedUserTurns.length > 0 && !useLiveTranscriptFastPath) {
                this.LivePreviewTranscriptTurns = capturedUserTurns;
                this.IsRefiningLiveTranscript = true;
                const previewSession = await this.loadSingleSession(sessionId);
                if (previewSession) {
                    this.SelectedSession = previewSession;
                    this.EnhanceTemplateID = previewSession.TemplateID ?? this.DraftTemplateID;
                    this.TranscriptSegments = [];
                    this.Mode = 'detail';
                    this.ActiveDetailTab = 'transcript';
                }
            }
            this.markForCheck();

            const finalizeOptions = useLiveTranscriptFastPath
                ? { PreSuppliedSegments: this.buildPreSuppliedSegmentsFromTurns(capturedUserTurns, recordedElapsedMs) }
                : undefined;
            const transcribeRes = await transport.FinalizeAndTranscribe(sessionId, finalizeOptions);
            this.StatusBannerMessage = useLiveTranscriptFastPath
                ? `Finalized ${transcribeRes.SegmentCount} live transcript segments (${transcribeRes.WordCount} words).`
                : `Transcribed ${transcribeRes.SegmentCount} segments (${transcribeRes.WordCount} words).`;

            await this.RefreshSessions();
            const refreshed = await this.loadSingleSession(sessionId);
            this.LivePreviewTranscriptTurns = [];
            this.IsRefiningLiveTranscript = false;
            if (refreshed) {
                this.SelectedSession = refreshed;
                this.EnhanceTemplateID = refreshed.TemplateID ?? this.DraftTemplateID;
                this.Mode = 'detail';
                this.ActiveDetailTab = 'transcript';
                await this.loadSessionDetail(refreshed);
            } else {
                this.SelectedSession = null;
                this._selectedSessionID = null;
                this.Mode = 'setup';
                this.SessionSelected.emit(new NotetakerSessionSelectedEventArgs(null, null));
            }
        } catch (error) {
            const stopErrorMessage = this.formatErrorMessage(
                error,
                'Failed to finalize and transcribe session.',
            );
            await this.disposeActiveMediaHost().catch(() => undefined);
            this.resetCaptureRuntime();
            // Clear finalizing/status state immediately so the UI is never stuck on
            // "Finalizing…" or "Flushing final audio shards…" even if post-failure refresh fails.
            this.IsStoppingRecording = false;
            this.IsTranscribing = false;
            this.LivePreviewTranscriptTurns = [];
            this.IsRefiningLiveTranscript = false;
            this.StatusBannerMessage = null;
            this.ErrorMessage = stopErrorMessage;
            this.markForCheck();

            await this.recoverFromFailedStop(sessionId, stopErrorMessage);
        } finally {
            this.IsStoppingRecording = false;
            this.IsTranscribing = false;
            this.IsRefiningLiveTranscript = false;
            this.emitStateChanged();
            this.markForCheck();
        }
    }

    public async CancelActiveRecording(): Promise<void> {
        if (!this.IsRecording || !this.ActiveRecordingSessionID || this.IsStoppingRecording) {
            return;
        }
        const sessionId = this.ActiveRecordingSessionID;
        this.IsStoppingRecording = true;
        this.ErrorMessage = null;
        this.StatusBannerMessage = null;
        this.stopElapsedTimer();
        await this.teardownLiveCallAgent();
        this.markForCheck();

        try {
            await this.disposeActiveMediaHost().catch(() => undefined);
            this.resetCaptureRuntime();
            await this.markSessionCancelled(sessionId);
            await this.RefreshSessions();
            this.SelectedSession = null;
            this._selectedSessionID = null;
            this.Mode = 'setup';
            this.StatusBannerMessage = 'Recording cancelled.';
            this.SessionSelected.emit(new NotetakerSessionSelectedEventArgs(null, null));
        } catch (error) {
            this.SelectedSession = null;
            this._selectedSessionID = null;
            this.Mode = 'setup';
            this.ErrorMessage = this.formatErrorMessage(error, 'Failed to cancel recording session.');
        } finally {
            this.IsStoppingRecording = false;
            this.emitStateChanged();
            this.markForCheck();
        }
    }

    public async RetryTranscription(): Promise<void> {
        if (!this.SelectedSession || !this.CanRetryTranscriptionForSelected) {
            return;
        }
        const sessionId = this.SelectedSession.ID;
        this.IsTranscribing = true;
        this.ErrorMessage = null;
        this.StatusBannerMessage = 'Retrying transcription…';
        this.markForCheck();

        try {
            const transport = this.createTransport();
            const res = await transport.FinalizeAndTranscribe(sessionId);
            this.StatusBannerMessage = `Transcribed ${res.SegmentCount} segments (${res.WordCount} words).`;
            await this.RefreshSessions();
            const refreshed = await this.loadSingleSession(sessionId);
            if (refreshed) {
                this.SelectedSession = refreshed;
                await this.loadSessionDetail(refreshed);
            }
        } catch (error) {
            this.ErrorMessage = this.formatErrorMessage(error, 'Transcription retry failed.');
        } finally {
            this.IsTranscribing = false;
            this.emitStateChanged();
            this.markForCheck();
        }
    }

    public async GenerateEnhancedNotes(): Promise<void> {
        if (!this.SelectedSession || !this.CanGenerateNotesForSelected) {
            return;
        }
        const sessionId = this.SelectedSession.ID;
        this.IsGeneratingNotes = true;
        this.ErrorMessage = null;
        this.StatusBannerMessage = 'Generating enhanced meeting notes…';
        this.PublishedArtifactBanner = null;
        this.markForCheck();

        try {
            const transport = this.createTransport();
            const linkedLiveSessionId = this.resolveLinkedLiveAgentSessionId(sessionId);
            const res = await transport.GenerateEnhancedNotes({
                SessionID: sessionId,
                TemplateID: this.EnhanceTemplateID,
                Kind: this.EnhanceNoteKind,
                Title: this.SelectedSession.Title,
                ...(linkedLiveSessionId ? { LiveAgentSessionID: linkedLiveSessionId } : {}),
            });
            this.ActiveNoteID = res.NoteID;
            this.ActiveDetailTab = 'notes';
            this.StatusBannerMessage = res.TranscriptTruncated
                ? `Generated note v${res.VersionNumber} (long transcript was truncated to fit context).`
                : `Generated enhanced note v${res.VersionNumber}.`;

            await this.RefreshSessions();
            const refreshed = await this.loadSingleSession(sessionId);
            if (refreshed) {
                this.SelectedSession = refreshed;
                await this.loadSessionDetail(refreshed);
            }
        } catch (error) {
            this.ErrorMessage = this.formatErrorMessage(error, 'Failed to generate enhanced notes.');
        } finally {
            this.IsGeneratingNotes = false;
            this.emitStateChanged();
            this.markForCheck();
        }
    }

    public async PublishCurrentNoteToArtifact(): Promise<void> {
        const note = this.CurrentNote;
        if (!note || !this.IsSelectedSessionOwner || this.IsPublishingArtifact) {
            return;
        }
        this.IsPublishingArtifact = true;
        this.ErrorMessage = null;
        this.StatusBannerMessage = null;
        this.markForCheck();

        try {
            const transport = this.createTransport();
            const res = await transport.PublishNoteToArtifact(note.ID);
            this.PublishedArtifactBanner = {
                ArtifactID: res.ArtifactID,
                NoteID: res.NoteID,
                Title: note.Title || this.SelectedSession?.Title || 'Meeting Notes',
            };
            this.StatusBannerMessage = 'Published note as an MJ Doc Artifact.';
            if (this.SelectedSession) {
                await this.loadSessionNotes(this.SelectedSession.ID);
            }
        } catch (error) {
            this.ErrorMessage = this.formatErrorMessage(error, 'Failed to publish note as MJ Doc.');
        } finally {
            this.IsPublishingArtifact = false;
            this.markForCheck();
        }
    }

    public SelectNoteVersion(noteId: string): void {
        this.ActiveNoteID = noteId;
        this.PublishedArtifactBanner = null;
        this.markForCheck();
    }

    public RequestOpenPublishedArtifact(artifactId: string, noteId: string, title: string | null): void {
        this.ArtifactOpenRequested.emit(new NotetakerArtifactOpenRequestedEventArgs(artifactId, noteId, title));
    }

    public BeginEditScratchpad(): void {
        if (!this.SelectedSession || !this.IsSelectedSessionOwner) {
            return;
        }
        this.EditableScratchpadDraft = this.SelectedSession.ScratchpadMarkdown ?? '';
        this.IsEditingScratchpad = true;
        this.markForCheck();
    }

    public CancelEditScratchpad(): void {
        this.IsEditingScratchpad = false;
        this.markForCheck();
    }

    public async SaveEditedScratchpad(): Promise<void> {
        if (!this.SelectedSession || !this.IsSelectedSessionOwner || this.IsSavingScratchpad) {
            return;
        }
        this.IsSavingScratchpad = true;
        this.ErrorMessage = null;
        this.markForCheck();

        try {
            await this.persistOwnerScratchpadIfModified(this.SelectedSession.ID, this.EditableScratchpadDraft);
            const refreshed = await this.loadSingleSession(this.SelectedSession.ID);
            if (refreshed) {
                this.SelectedSession = refreshed;
                this.DetailAnchors = BuildScratchpadAnchorDisplays(
                    refreshed.ScratchpadMarkdown,
                    refreshed.ScratchpadAnchorsJSONObject,
                );
            }
            this.IsEditingScratchpad = false;
            this.StatusBannerMessage = 'Scratchpad saved.';
        } catch (error) {
            this.ErrorMessage = this.formatErrorMessage(error, 'Failed to save scratchpad.');
        } finally {
            this.IsSavingScratchpad = false;
            this.markForCheck();
        }
    }

    // ── Template Formatting Helpers ────────────────────────────────────────────
    public IsSessionSelected(session: MJNotetakerSessionEntity): boolean {
        return Boolean(this._selectedSessionID && UUIDsEqual(session.ID, this._selectedSessionID));
    }

    public IsNoteSelected(note: MJNotetakerNoteEntity): boolean {
        return Boolean(this.CurrentNote && UUIDsEqual(note.ID, this.CurrentNote.ID));
    }

    public FormatDuration(ms: number | null | undefined): string {
        return FormatNotetakerDurationMs(ms);
    }

    public FormatTimestamp(ms: number | null | undefined): string {
        return FormatNotetakerTimestampMs(ms);
    }

    public FormatDate(date: Date | string | null | undefined): string {
        if (!date) {
            return '—';
        }
        const parsed = date instanceof Date ? date : new Date(date);
        if (Number.isNaN(parsed.getTime())) {
            return '—';
        }
        return this.formatShortDateTime(parsed);
    }

    public StatusBadgeVariant(status: MJNotetakerSessionEntity['Status'] | null | undefined): NotetakerStatusBadgeVariant {
        return ResolveNotetakerStatusBadgeVariant(status);
    }

    public SpeakerDisplayLabel(segment: MJTranscriptSegmentEntity): string {
        if (segment.SpeakerLabel?.trim()) {
            return segment.SpeakerLabel.trim();
        }
        if (segment.SpeakerKey?.trim()) {
            return segment.SpeakerKey.trim();
        }
        return segment.AudioChannel === 'Mic' ? 'You (Mic)' : 'Meeting Audio';
    }

    // ── Private Helpers ────────────────────────────────────────────────────────
    private createTransport(): GraphQLNotetakerTransport {
        return new GraphQLNotetakerTransport(this.ProviderToUse, {
            OnShardUploaded: () => {
                this.UploadedShardCount += 1;
                this.LastShardError = null;
                this.emitStateChanged();
                this.markForCheck();
            },
            OnAnchorAppended: (anchor, noteLine) => {
                this.LiveAnchors = [
                    ...this.LiveAnchors,
                    {
                        AnchorID: anchor.anchorId,
                        TimestampMs: anchor.timestampMs,
                        TimestampLabel: FormatNotetakerTimestampMs(anchor.timestampMs),
                        NoteLine: noteLine,
                        TranscriptSegmentID: anchor.transcriptSegmentId ?? null,
                    },
                ];
                this.AnchorsStripExpanded = true;
                this.markForCheck();
            },
        });
    }

    private createMediaHost(): IBrowserNotetakerMediaHost {
        if (this.MediaHostFactory) {
            return this.MediaHostFactory();
        }
        return new BrowserNotetakerMediaHost({
            OnAudioLevel: (sample: NotetakerAudioLevelSample) => {
                this.AudioLevelPercent = Math.round(sample.CombinedLevel * 100);
                this.markForCheck();
            },
            OnShardError: (err: Error) => {
                this.LastShardError = err.message;
                this.markForCheck();
            },
            OnTabTrackEnded: () => {
                this.TabFallbackNotice = 'Browser tab sharing stopped; continuing with microphone audio only.';
                this.ActiveAudioModeLabel = 'Microphone Only';
                this.markForCheck();
            },
        });
    }

    private async applySelectedSessionInput(sessionId: string | null): Promise<void> {
        if (!sessionId) {
            this.Mode = 'setup';
            this.SelectedSession = null;
            this.emitStateChanged();
            this.markForCheck();
            return;
        }
        await this.SelectSessionByID(sessionId);
    }

    private async loadTemplates(): Promise<void> {
        try {
            const rv = RunView.FromMetadataProvider(this.ProviderToUse);
            const result = await rv.RunView<MJNotetakerTemplateEntity>(
                {
                    EntityName: NOTETAKER_ENTITY_NAMES.TEMPLATES,
                    ExtraFilter: 'IsActive = 1',
                    OrderBy: 'IsDefault DESC, Name ASC',
                    ResultType: 'entity_object',
                },
                this.ProviderToUse.CurrentUser,
            );
            if (result.Success) {
                this.Templates = result.Results ?? [];
                this.applyDraftTemplateSelection();
                this.markForCheck();
            }
        } catch {
            // Templates are optional; capture and enhancement still work with default structure.
        }
    }

    private async loadSingleSession(sessionId: string): Promise<MJNotetakerSessionEntity | null> {
        if (!IsValidUUID(sessionId)) {
            return null;
        }
        try {
            const provider = this.ProviderToUse;
            const entity = await provider.GetEntityObject<MJNotetakerSessionEntity>(
                NOTETAKER_ENTITY_NAMES.SESSIONS,
                provider.CurrentUser,
            );
            const loaded = await entity.Load(sessionId);
            return loaded ? entity : null;
        } catch {
            return null;
        }
    }

    private resetToSetupWithError(message: string): void {
        this.SelectedSession = null;
        this._selectedSessionID = null;
        this.PreferredReviewAgentSessionID = null;
        this.activeDebriefAgentSessionId = null;
        this.LivePreviewTranscriptTurns = [];
        this.IsRefiningLiveTranscript = false;
        this.Mode = 'setup';
        this.ErrorMessage = message;
        this.SessionSelected.emit(new NotetakerSessionSelectedEventArgs(null, null));
        this.emitStateChanged();
        this.markForCheck();
    }

    private async loadSessionDetail(session: MJNotetakerSessionEntity): Promise<void> {
        this.IsLoadingDetail = true;
        this.SelectedTranscript = null;
        this.TranscriptSegments = [];
        this.SessionNotes = [];
        this.ActiveNoteID = null;
        this.DetailAnchors = BuildScratchpadAnchorDisplays(
            session.ScratchpadMarkdown,
            session.ScratchpadAnchorsJSONObject,
        );
        this.markForCheck();

        try {
            await Promise.all([
                this.loadSessionNotes(session.ID),
                session.TranscriptID ? this.loadTranscriptAndSegments(session.TranscriptID) : Promise.resolve(),
            ]);
            if (this.SessionNotes.length === 0 && this.TranscriptSegments.length > 0 && this.ActiveDetailTab === 'notes') {
                this.ActiveDetailTab = 'transcript';
            }
        } catch (error) {
            this.ErrorMessage = this.formatErrorMessage(error, 'Failed to load session details.');
        } finally {
            this.IsLoadingDetail = false;
            this.markForCheck();
        }
    }

    private async loadSessionNotes(sessionId: string): Promise<void> {
        const rv = RunView.FromMetadataProvider(this.ProviderToUse);
        const notesRes = await rv.RunView<MJNotetakerNoteEntity>(
            {
                EntityName: NOTETAKER_ENTITY_NAMES.NOTES,
                ExtraFilter: `NotetakerSessionID = '${EscapeSQLString(sessionId)}'`,
                OrderBy: 'IsCurrent DESC, VersionNumber DESC, __mj_CreatedAt DESC',
                ResultType: 'entity_object',
            },
            this.ProviderToUse.CurrentUser,
        );
        if (!notesRes.Success) {
            this.ErrorMessage = notesRes.ErrorMessage || 'Failed to load enhanced notes for this session.';
            return;
        }
        this.SessionNotes = notesRes.Results ?? [];
        if (!this.ActiveNoteID && this.SessionNotes.length > 0) {
            const current = this.SessionNotes.find((n) => n.IsCurrent) ?? this.SessionNotes[0];
            this.ActiveNoteID = current.ID;
        }
    }

    private async loadTranscriptAndSegments(transcriptId: string): Promise<void> {
        const provider = this.ProviderToUse;
        const transcript = await provider.GetEntityObject<MJTranscriptEntity>(
            NOTETAKER_ENTITY_NAMES.TRANSCRIPTS,
            provider.CurrentUser,
        );
        if (!(await transcript.Load(transcriptId))) {
            return;
        }
        this.SelectedTranscript = transcript;

        const rv = RunView.FromMetadataProvider(provider);
        const filter = transcript.ActiveTranscriptionRunID
            ? `TranscriptionRunID = '${EscapeSQLString(transcript.ActiveTranscriptionRunID)}'`
            : `TranscriptID = '${EscapeSQLString(transcriptId)}'`;
        const segRes = await rv.RunView<MJTranscriptSegmentEntity>(
            {
                EntityName: NOTETAKER_ENTITY_NAMES.TRANSCRIPT_SEGMENTS,
                ExtraFilter: filter,
                OrderBy: 'Sequence ASC',
                MaxRows: TRANSCRIPT_SEGMENTS_QUERY_LIMIT,
                ResultType: 'entity_object',
            },
            provider.CurrentUser,
        );
        if (!segRes.Success) {
            this.ErrorMessage = segRes.ErrorMessage || 'Failed to load transcript segments for this session.';
            return;
        }
        this.TranscriptSegments = segRes.Results ?? [];
    }

    /**
     * Persists ONLY the owner-writable `ScratchpadMarkdown` field on `MJ: Notetaker Sessions`
     * (never touches any field in `BROWSER_FORBIDDEN_NOTETAKER_CLIENT_FIELDS`).
     * Allows intentionally clearing `ScratchpadMarkdown` to `''`.
     */
    private async persistOwnerScratchpadIfModified(sessionId: string, markdown: string): Promise<void> {
        const session = await this.loadSingleSession(sessionId);
        if (!session) {
            return;
        }
        const existing = session.ScratchpadMarkdown ?? '';
        if (existing === markdown) {
            return;
        }
        session.ScratchpadMarkdown = markdown;
        const saved = await session.Save();
        if (!saved) {
            throw new Error(session.LatestResult?.CompleteMessage || 'Failed to save scratchpad.');
        }
    }

    /** Marks a session `Cancelled` via owner-permitted status transition. */
    private async markSessionCancelled(sessionId: string): Promise<void> {
        const session = await this.loadSingleSession(sessionId);
        if (!session) {
            return;
        }
        session.Status = 'Cancelled';
        const saved = await session.Save();
        if (!saved) {
            throw new Error(session.LatestResult?.CompleteMessage || 'Failed to cancel session.');
        }
    }

    private resolveTemplateScratchpadStarter(templateId: string | null): string {
        if (!templateId) {
            return '';
        }
        const tpl = this.Templates.find((t) => UUIDsEqual(t.ID, templateId));
        return tpl?.ScratchpadPlaceholderMarkdown ?? '';
    }

    private startElapsedTimer(): void {
        this.stopElapsedTimer();
        this.recordingStartedAtMs = Date.now();
        this.ElapsedMs = 0;
        this.elapsedTimer = setInterval(() => {
            if (this.recordingStartedAtMs != null) {
                this.ElapsedMs = Math.max(0, Date.now() - this.recordingStartedAtMs);
                this.markForCheck();
            }
        }, RECORDING_TIMER_TICK_MS);
    }

    private stopElapsedTimer(): void {
        if (this.elapsedTimer !== null) {
            clearInterval(this.elapsedTimer);
            this.elapsedTimer = null;
        }
        this.recordingStartedAtMs = null;
    }

    private resetCaptureRuntime(): void {
        const wasRecording = this.IsRecording;
        this.IsRecording = false;
        this.ActiveRecordingSessionID = null;
        this.AudioLevelPercent = 0;
        this.captureSession = null;
        this.activeMediaHost = null;
        this.activeTransport = null;
        this.unsubscribeLiveTranscript();
        if (wasRecording) {
            this.emitRecordingStateChanged();
        }
    }

    private emitRecordingStateChanged(): void {
        this.RecordingStateChanged?.emit(
            new NotetakerRecordingStateChangedEventArgs(
                this.IsRecording,
                this.IsRecording ? this.ActiveRecordingSessionID : null,
                this.IsRecording ? this.ActiveRecordingTitle : null,
                this.IsRecording ? this.recordingStartedAtMs : null,
                this.IsRecording ? this.ElapsedMs : 0,
            ),
        );
    }

    private subscribeLiveTranscript(): void {
        this.unsubscribeLiveTranscript();
        const captions$ = this.realtimeSession?.Captions$;
        if (!captions$) {
            return;
        }
        const timestampByIndex = new Map<number, string>();
        const startMsByIndex = new Map<number, number>();
        this.liveCaptionsSub = captions$.subscribe((captions: RealtimeCaption[]) => {
            this.applyLiveTranscriptCaptions(captions, timestampByIndex, startMsByIndex);
        });
    }

    private applyLiveTranscriptCaptions(
        captions: RealtimeCaption[],
        timestampByIndex: Map<number, string>,
        startMsByIndex: Map<number, number>,
    ): void {
        const startedAt = this.recordingStartedAtMs;
        const nextTurns: NotetakerLiveTranscriptTurn[] = captions
            .filter((c) => Boolean(c.Text?.trim()))
            .map((c, idx) => {
                let startMs = startMsByIndex.get(idx);
                if (startMs === undefined) {
                    startMs = startedAt != null ? Math.max(0, Date.now() - startedAt) : Math.max(0, this.ElapsedMs ?? 0);
                    startMsByIndex.set(idx, startMs);
                }
                let timestampLabel = timestampByIndex.get(idx);
                if (timestampLabel === undefined) {
                    timestampLabel = FormatNotetakerTimestampMs(startMs);
                    timestampByIndex.set(idx, timestampLabel);
                }
                return {
                    ID: `${c.Role}-${idx}`,
                    Role: c.Role,
                    SpeakerLabel: c.Role === 'User' ? 'Conversation' : this.LeadLiveAgentName,
                    Text: c.Text.trim(),
                    TimestampLabel: timestampLabel,
                    StartMs: startMs,
                    IsFinal: true,
                };
            });

        const hasVisibleChanges = this.trackFreshTranscriptChanges(nextTurns);
        this.LiveTranscriptTurns = nextTurns;
        this.markForCheck();

        if (hasVisibleChanges && this.ActiveRecordingLeftTab === 'transcript' && this.IsLiveTranscriptAutoScrollActive) {
            this.scheduleLiveTranscriptScroll('smooth');
        }
    }

    private trackFreshTranscriptChanges(nextTurns: ReadonlyArray<NotetakerLiveTranscriptTurn>): boolean {
        this.ensureLiveTranscriptTrackingState();
        const nextIds = new Set<string>();
        let hasVisibleChanges = false;
        for (const turn of nextTurns) {
            nextIds.add(turn.ID);
            const prevText = this.liveTranscriptTextById.get(turn.ID);
            if (prevText !== turn.Text) {
                this.liveTranscriptTextById.set(turn.ID, turn.Text);
                this.markLiveTranscriptTurnFresh(turn.ID);
                if (this.ShowAgentLiveTranscriptTurns || turn.Role === 'User') {
                    hasVisibleChanges = true;
                }
            }
        }
        for (const existingId of this.liveTranscriptTextById.keys()) {
            if (!nextIds.has(existingId)) {
                this.liveTranscriptTextById.delete(existingId);
            }
        }
        return hasVisibleChanges;
    }

    private buildPreSuppliedSegmentsFromTurns(
        turns: ReadonlyArray<NotetakerLiveTranscriptTurn>,
        totalDurationMs: number,
    ): NotetakerPreSuppliedTranscriptSegment[] {
        return turns.map((turn, idx) => {
            const startMs = Math.max(0, Math.floor(turn.StartMs ?? 0));
            const nextStart = turns[idx + 1]?.StartMs;
            const endMs =
                nextStart !== undefined && nextStart >= startMs
                    ? Math.floor(nextStart)
                    : Math.max(startMs, Math.floor(totalDurationMs));
            return {
                StartMs: startMs,
                EndMs: endMs,
                Text: turn.Text.trim(),
                SpeakerLabel: turn.SpeakerLabel,
            };
        });
    }

    private notifyDebriefChainUpdated(completedSessionId: string | null): void {
        this.PreferredReviewAgentSessionID = completedSessionId?.trim() || null;
        this.DebriefChainRefreshNonce = (this.DebriefChainRefreshNonce ?? 0) + 1;
    }

    private markLiveTranscriptTurnFresh(turnId: string): void {
        this.ensureLiveTranscriptTrackingState();
        this.freshTranscriptTurnIds.add(turnId);
        const existingTimer = this.freshTranscriptTimers.get(turnId);
        if (existingTimer !== undefined) {
            clearTimeout(existingTimer);
        }
        const timer = setTimeout(() => {
            this.freshTranscriptTimers.delete(turnId);
            this.freshTranscriptTurnIds.delete(turnId);
            this.markForCheck();
        }, LIVE_TRANSCRIPT_FRESH_HIGHLIGHT_MS);
        this.freshTranscriptTimers.set(turnId, timer);
    }

    private clearFreshTranscriptHighlights(): void {
        if (this.freshTranscriptTimers) {
            for (const timer of this.freshTranscriptTimers.values()) {
                clearTimeout(timer);
            }
            this.freshTranscriptTimers.clear();
        }
        this.freshTranscriptTurnIds?.clear();
    }

    private ensureLiveTranscriptTrackingState(): void {
        if (!this.freshTranscriptTurnIds) {
            this.freshTranscriptTurnIds = new Set<string>();
        }
        if (!this.freshTranscriptTimers) {
            this.freshTranscriptTimers = new Map<string, ReturnType<typeof setTimeout>>();
        }
        if (!this.liveTranscriptTextById) {
            this.liveTranscriptTextById = new Map<string, string>();
        }
    }

    private scheduleLiveTranscriptScroll(behavior: ScrollBehavior): void {
        this.cancelPendingLiveTranscriptScroll();
        if (typeof requestAnimationFrame === 'function') {
            this.liveTranscriptScrollFrameId = requestAnimationFrame(() => {
                this.liveTranscriptScrollFrameId = null;
                if (!this.isDestroyed && this.ActiveRecordingLeftTab === 'transcript' && this.IsLiveTranscriptAutoScrollActive) {
                    this.scrollLiveTranscriptToBottom(behavior);
                }
            });
            return;
        }
        this.scrollLiveTranscriptToBottom(behavior);
    }

    private cancelPendingLiveTranscriptScroll(): void {
        if (this.liveTranscriptScrollFrameId !== null && typeof cancelAnimationFrame === 'function') {
            cancelAnimationFrame(this.liveTranscriptScrollFrameId);
        }
        this.liveTranscriptScrollFrameId = null;
    }

    private scrollLiveTranscriptToBottom(behavior: ScrollBehavior): void {
        const scroller = this.LiveTranscriptScroller?.nativeElement;
        if (!scroller) {
            return;
        }
        if (typeof scroller.scrollTo === 'function') {
            scroller.scrollTo({ top: scroller.scrollHeight, behavior });
        } else {
            scroller.scrollTop = scroller.scrollHeight;
        }
    }

    private unsubscribeLiveTranscript(): void {
        if (this.liveCaptionsSub) {
            this.liveCaptionsSub.unsubscribe();
            this.liveCaptionsSub = null;
        }
        this.cancelPendingLiveTranscriptScroll();
        this.clearFreshTranscriptHighlights();
        this.liveTranscriptTextById?.clear();
    }

    private async disposeActiveMediaHost(): Promise<void> {
        const host = this.activeMediaHost;
        this.activeMediaHost = null;
        if (!host) {
            return;
        }
        if (host instanceof BrowserNotetakerMediaHost) {
            await host.Dispose();
        } else {
            await host.Stop().catch(() => undefined);
        }
    }

    private emitStateChanged(): void {
        const visibleTitles = this.FilteredSessions.slice(0, STATE_SNAPSHOT_TITLE_CAP).map(
            (s) => s.Title || 'Untitled Session',
        );
        this.StudioStateChanged.emit(
            new NotetakerStudioStateChangedEventArgs(
                this.Mode,
                this.SelectedSession?.ID ?? this.ActiveRecordingSessionID,
                this.SelectedSession?.Title ?? (this.IsRecording ? this.ActiveRecordingTitle : null),
                this.SelectedSession?.Status ?? (this.IsRecording ? 'Recording' : null),
                this.ActiveDetailTab,
                this.Sessions.length,
                this.IsRecording,
                this.UploadedShardCount,
                visibleTitles,
            ),
        );
    }

    private formatShortDateTime(date: Date): string {
        return date.toLocaleString(undefined, {
            month: 'short',
            day: 'numeric',
            hour: 'numeric',
            minute: '2-digit',
        });
    }

    private formatErrorMessage(error: unknown, fallback: string): string {
        if (error instanceof NotetakerTransportError) {
            return error.message;
        }
        if (error instanceof Error && error.message.trim()) {
            return error.message;
        }
        return fallback;
    }

    private async recoverFromFailedStop(sessionId: string, stopErrorMessage: string): Promise<void> {
        try {
            await this.RefreshSessions();
            const failed = await this.loadSingleSession(sessionId);
            if (failed) {
                this.SelectedSession = failed;
                this.Mode = 'detail';
                await this.loadSessionDetail(failed);
            } else {
                this.SelectedSession = null;
                this._selectedSessionID = null;
                this.Mode = 'setup';
                this.SessionSelected.emit(new NotetakerSessionSelectedEventArgs(null, null));
            }
        } catch {
            this.SelectedSession = null;
            this._selectedSessionID = null;
            this.Mode = 'setup';
            this.SessionSelected.emit(new NotetakerSessionSelectedEventArgs(null, null));
        }
        // Always keep the stop failure banner visible and status banner cleared after recovery.
        this.StatusBannerMessage = null;
        this.ErrorMessage = stopErrorMessage;
    }

    private loadLayoutPrefsFromEngine(): void {
        try {
            const raw = UserInfoEngine.Instance.GetSetting(NOTETAKER_LAYOUT_PREF_KEY);
            const prefs = ParseNotetakerLayoutPrefs(raw);
            this.LeftRailCollapsed = prefs.LeftRailCollapsed;
            this.LeftRailWidthPx = prefs.LeftRailWidthPx;
            this.ScratchpadWidthPct = prefs.ScratchpadWidthPct;
        } catch {
            // Engine not configured yet or unavailable in unit test; keep defaults.
        }
        this.loadCaptureDefaultsFromEngine();
    }

    private loadCaptureDefaultsFromEngine(): void {
        if (!this.audioSourceUserModified) {
            this.loadAudioSourceModeFromEngine();
        }
        if (!this.noteTemplateUserModified) {
            this.loadNoteTemplatePrefFromEngine();
        }
        if (!this.disclosureMethodUserModified) {
            this.loadDisclosureMethodPrefFromEngine();
        }
        if (!this.disclosureNoticeUserModified) {
            this.loadDisclosureNoticeTextPrefFromEngine();
        }
        if (!this.preferLiveTranscriptUserModified) {
            this.loadPreferLiveTranscriptPrefFromEngine();
        }
    }

    private loadAudioSourceModeFromEngine(): void {
        try {
            const raw = UserInfoEngine.Instance.GetSetting(NOTETAKER_AUDIO_SOURCE_MODE_PREF_KEY);
            this.DraftAudioSourceMode = ParseNotetakerAudioSourceMode(raw);
        } catch {
            // Keep default ('mic-only') when UserInfoEngine is unavailable.
        }
    }

    private loadNoteTemplatePrefFromEngine(): void {
        try {
            const raw = UserInfoEngine.Instance.GetSetting(NOTETAKER_NOTE_TEMPLATE_ID_PREF_KEY);
            this.persistedTemplateIdPref = ParseNotetakerNoteTemplateId(raw);
            this.applyDraftTemplateSelection();
        } catch {
            // Keep default template selection when UserInfoEngine is unavailable.
        }
    }

    private applyDraftTemplateSelection(): void {
        if (this.noteTemplateUserModified || this.Templates.length === 0) {
            return;
        }
        if (this.persistedTemplateIdPref) {
            const matched = this.Templates.find((t) => UUIDsEqual(t.ID, this.persistedTemplateIdPref!));
            if (matched) {
                this.DraftTemplateID = matched.ID;
                return;
            }
        }
        const fallback = this.Templates.find((t) => t.IsDefault) ?? this.Templates[0];
        this.DraftTemplateID = fallback.ID;
    }

    private loadDisclosureMethodPrefFromEngine(): void {
        try {
            const raw = UserInfoEngine.Instance.GetSetting(NOTETAKER_DISCLOSURE_METHOD_PREF_KEY);
            const method = ParseNotetakerDisclosureMethod(raw);
            if (method) {
                this.DraftDisclosureMethod = method;
                if (!this.disclosureTextCustomized) {
                    this.DraftDisclosureNoticeText = DEFAULT_NOTETAKER_DISCLOSURE_NOTICE_BY_METHOD[method];
                }
            }
        } catch {
            // Keep default disclosure method when UserInfoEngine is unavailable.
        }
    }

    private loadDisclosureNoticeTextPrefFromEngine(): void {
        try {
            const raw = UserInfoEngine.Instance.GetSetting(NOTETAKER_DISCLOSURE_NOTICE_TEXT_PREF_KEY);
            const savedNotice = ParseNotetakerDisclosureNoticeText(raw);
            if (savedNotice !== null) {
                const defaultForMethod = DEFAULT_NOTETAKER_DISCLOSURE_NOTICE_BY_METHOD[this.DraftDisclosureMethod];
                if (savedNotice.trim() !== defaultForMethod.trim()) {
                    this.DraftDisclosureNoticeText = savedNotice;
                    this.disclosureTextCustomized = true;
                }
            }
        } catch {
            // Keep default disclosure notice text when UserInfoEngine is unavailable.
        }
    }

    private persistAudioSourceModePref(mode: NotetakerAudioSourceMode): void {
        try {
            UserInfoEngine.Instance.SetSettingDebounced(NOTETAKER_AUDIO_SOURCE_MODE_PREF_KEY, mode);
        } catch {
            // Non-fatal: never block UI interaction if settings persistence fails.
        }
    }

    private persistNoteTemplateIdPref(templateId: string | null): void {
        try {
            UserInfoEngine.Instance.SetSettingDebounced(NOTETAKER_NOTE_TEMPLATE_ID_PREF_KEY, templateId ?? '');
        } catch {
            // Non-fatal: never block UI interaction if settings persistence fails.
        }
    }

    private persistDisclosureMethodPref(method: NotetakerDisclosureMethod): void {
        try {
            UserInfoEngine.Instance.SetSettingDebounced(NOTETAKER_DISCLOSURE_METHOD_PREF_KEY, method);
        } catch {
            // Non-fatal: never block UI interaction if settings persistence fails.
        }
    }

    private persistDisclosureNoticeTextPref(text: string): void {
        try {
            UserInfoEngine.Instance.SetSettingDebounced(NOTETAKER_DISCLOSURE_NOTICE_TEXT_PREF_KEY, text);
        } catch {
            // Non-fatal: never block UI interaction if settings persistence fails.
        }
    }

    private loadPreferLiveTranscriptPrefFromEngine(): void {
        try {
            const raw = UserInfoEngine.Instance.GetSetting(NOTETAKER_PREFER_LIVE_TRANSCRIPT_PREF_KEY);
            this.DraftPreferLiveTranscript = ParseNotetakerPreferLiveTranscript(raw);
        } catch {
            // Keep default (false) when UserInfoEngine is unavailable.
        }
    }

    private persistPreferLiveTranscriptPref(prefer: boolean): void {
        try {
            UserInfoEngine.Instance.SetSettingDebounced(NOTETAKER_PREFER_LIVE_TRANSCRIPT_PREF_KEY, String(prefer));
        } catch {
            // Non-fatal: never block UI interaction if settings persistence fails.
        }
    }

    private persistCaptureSessionDefaults(): void {
        this.persistNoteTemplateIdPref(this.DraftTemplateID);
        this.persistDisclosureMethodPref(this.DraftDisclosureMethod);
        if (this.disclosureTextCustomized && this.DraftDisclosureNoticeText.trim().length > 0) {
            this.persistDisclosureNoticeTextPref(this.DraftDisclosureNoticeText);
        }
    }

    private async ensureLayoutPrefsLoaded(): Promise<void> {
        try {
            const engine = UserInfoEngine.Instance;
            if (!engine.Loaded) {
                await engine.Config(false, this.ProviderToUse.CurrentUser, this.ProviderToUse);
            }
            if (!this.layoutUserModified) {
                this.loadLayoutPrefsFromEngine();
                this.markForCheck();
            } else {
                this.loadCaptureDefaultsFromEngine();
                this.markForCheck();
            }
        } catch {
            // Non-fatal: layout works with in-memory defaults even if settings engine is unavailable.
        }
    }

    private persistLayoutPrefs(): void {
        try {
            const serialized = SerializeNotetakerLayoutPrefs({
                LeftRailCollapsed: this.LeftRailCollapsed,
                LeftRailWidthPx: this.LeftRailWidthPx,
                ScratchpadWidthPct: this.ScratchpadWidthPct,
            });
            UserInfoEngine.Instance.SetSettingDebounced(NOTETAKER_LAYOUT_PREF_KEY, serialized);
        } catch {
            // Non-fatal: never block UI interaction if settings persistence fails.
        }
    }

    private beginDragResize(handle: 'left-rail' | 'scratchpad', onMove: (event: MouseEvent) => void): void {
        this.stopActiveResize();
        this.ActiveResizeHandle = handle;

        if (typeof document !== 'undefined' && document.body) {
            this.previousBodyUserSelect = document.body.style.userSelect;
            this.previousBodyCursor = document.body.style.cursor;
            document.body.style.userSelect = 'none';
            document.body.style.cursor = 'col-resize';
        }

        if (typeof window !== 'undefined') {
            this.activeMouseMoveListener = (moveEvent: MouseEvent) => {
                onMove(moveEvent);
            };
            this.activeMouseUpListener = () => {
                this.stopActiveResize();
            };
            window.addEventListener('mousemove', this.activeMouseMoveListener);
            window.addEventListener('mouseup', this.activeMouseUpListener);
        }

        this.markForCheck();
    }

    private stopActiveResize(): void {
        if (typeof window !== 'undefined') {
            if (this.activeMouseMoveListener) {
                window.removeEventListener('mousemove', this.activeMouseMoveListener);
                this.activeMouseMoveListener = null;
            }
            if (this.activeMouseUpListener) {
                window.removeEventListener('mouseup', this.activeMouseUpListener);
                this.activeMouseUpListener = null;
            }
        }
        if (typeof document !== 'undefined' && document.body) {
            if (this.previousBodyUserSelect !== null) {
                document.body.style.userSelect = this.previousBodyUserSelect;
                this.previousBodyUserSelect = null;
            }
            if (this.previousBodyCursor !== null) {
                document.body.style.cursor = this.previousBodyCursor;
                this.previousBodyCursor = null;
            }
        }
        if (this.ActiveResizeHandle !== null) {
            this.ActiveResizeHandle = null;
            this.markForCheck();
        }
    }

    private resolveScratchpadContainerWidth(surface: 'recording' | 'detail'): number {
        const ref = surface === 'recording' ? this.RecordingBodyContainer : this.ScratchpadDetailContainer;
        return ref?.nativeElement?.getBoundingClientRect().width ?? 0;
    }

    private markForCheck(): void {
        if (!this.isDestroyed) {
            this.cdr.markForCheck();
        }
    }

    private async loadLiveCallAgentPreferences(): Promise<void> {
        if (!this.IsLiveCallAgentEnabled) {
            return;
        }
        try {
            const resolved = await ResolveNotetakerLiveAgentState({
                Provider: this.ProviderToUse,
                ContextUser: this.ProviderToUse?.CurrentUser,
                Resolver: this.DefaultAgentResolverOverride ?? undefined,
            });
            this.RunnableLiveAgents = resolved.RunnableAgents;
            this.DefaultLiveAgentId = resolved.DefaultAgentId;
            this.SelectedLiveAgentIds = resolved.SelectedAgentIds;
            this.LiveAgentAutoJoin = resolved.AutoJoin;
            this.markForCheck();
        } catch {
            // Non-fatal: studio remains fully usable for standard recording even if agent discovery fails.
        }
    }

    private resolveSelectedLiveAgentEntities(): MJAIAgentEntityExtended[] {
        const ids = this.SelectedLiveAgentIds ?? [];
        const byId = IndexByUUID(this.RunnableLiveAgents ?? []);
        const selected: MJAIAgentEntityExtended[] = [];
        for (const id of ids) {
            const match = byId.Get(id);
            if (match) {
                selected.push(match);
            }
        }
        return selected;
    }

    private createActiveAudioTap(): BrowserNotetakerAudioTap | null {
        this.disposeActiveAudioTap();
        const host = this.activeMediaHost;
        if (!(host instanceof BrowserNotetakerMediaHost)) {
            return null;
        }
        const tap = host.CreateRealtimeAudioTap();
        this.ActiveAudioTap = tap;
        this.ActiveLiveSpeakerState = tap.ActiveSpeakerState;
        this.activeSpeakerStateUnsub = tap.SubscribeActiveSpeakerState((state) => {
            this.ActiveLiveSpeakerState = state;
            this.markForCheck();
        });
        return tap;
    }

    private disposeActiveAudioTap(): void {
        if (this.activeSpeakerStateUnsub) {
            this.activeSpeakerStateUnsub();
            this.activeSpeakerStateUnsub = null;
        }
        if (this.ActiveAudioTap) {
            this.ActiveAudioTap.Dispose();
            this.ActiveAudioTap = null;
        }
        this.ActiveLiveSpeakerState = 'silence';
    }

    private async teardownLiveCallAgent(): Promise<void> {
        const wasActive = Boolean(this.IsLiveAgentActive);
        this.IsLiveAgentActive = false;
        this.IsStartingLiveAgent = false;
        this.disposeActiveAudioTap();
        if (wasActive && this.realtimeSession?.IsActive) {
            await this.realtimeSession.EndRealtimeSession('explicit').catch(() => undefined);
        }
    }

    private recordLiveAgentSessionLink(notetakerSessionId: string, liveAgentSessionId: string): void {
        if (!this.lastRecordedLiveAgentSessionByNotetakerId) {
            this.lastRecordedLiveAgentSessionByNotetakerId = new Map<string, string>();
        }
        this.lastRecordedLiveAgentSessionByNotetakerId.set(notetakerSessionId.toLowerCase(), liveAgentSessionId);
    }

    private resolveLinkedLiveAgentSessionId(notetakerSessionId: string): string | null {
        const fromSession =
            this.SelectedSession && UUIDsEqual(this.SelectedSession.ID, notetakerSessionId)
                ? this.SelectedSession.LiveAgentSessionID?.trim() || null
                : null;
        return fromSession ?? this.lastRecordedLiveAgentSessionByNotetakerId?.get(notetakerSessionId.toLowerCase()) ?? null;
    }

    private async teardownPostCallDebrief(): Promise<void> {
        const wasActive = Boolean(this.IsDebriefActive);
        this.IsDebriefActive = false;
        this.IsStartingDebrief = false;
        if (wasActive && this.realtimeSession?.IsActive) {
            await this.realtimeSession.EndRealtimeSession('explicit').catch(() => undefined);
        }
    }

    private async resolveDebriefTargetAgent(
        liveAgentSessionId: string,
    ): Promise<{ AgentID: string; AgentName: string } | null> {
        let sessionAgentId: string | null = null;
        let sessionAgentName: string | null = null;

        try {
            const rv = RunView.FromMetadataProvider(this.ProviderToUse);
            const result = await rv.RunView<{
                ID: string;
                AgentID: string | null;
                Agent: string | null;
                Config: string | null;
            }>(
                {
                    EntityName: NOTETAKER_ENTITY_NAMES.AGENT_SESSIONS,
                    ExtraFilter: `ID = '${EscapeSQLString(liveAgentSessionId)}'`,
                    Fields: ['ID', 'AgentID', 'Agent', 'Config'],
                    MaxRows: 1,
                    ResultType: 'simple',
                },
                this.ProviderToUse.CurrentUser,
            );
            const row = result.Success ? result.Results?.[0] : undefined;
            if (row) {
                sessionAgentId = ParseAgentSessionTargetAgentId(row.Config, row.AgentID);
                sessionAgentName = row.Agent?.trim() || null;
            }
        } catch {
            // Fall back to loaded runnable/selected lead agent below.
        }

        const fallbackAgentId =
            this.SelectedLiveAgentIds?.[0] ??
            this.DefaultLiveAgentId ??
            this.RunnableLiveAgents?.[0]?.ID ??
            null;
        const resolvedId = sessionAgentId ?? fallbackAgentId;
        if (!resolvedId) {
            return null;
        }
        const matched = (this.RunnableLiveAgents ?? []).find((a) => UUIDsEqual(a.ID, resolvedId));
        const resolvedName = matched?.Name?.trim() || sessionAgentName || this.LeadLiveAgentName || 'Assistant';
        return { AgentID: resolvedId, AgentName: resolvedName };
    }

    private async attachLiveAgentSessionToServer(
        notetakerSessionId: string,
        liveAgentSessionId: string,
    ): Promise<void> {
        try {
            const transport = this.activeTransport ?? this.createTransport();
            await transport.AttachLiveAgentSession(notetakerSessionId, liveAgentSessionId);
        } catch {
            // Best-effort live attachment: LiveAgentSessionID is also passed explicitly on GenerateEnhancedNotes.
        }
    }
}
