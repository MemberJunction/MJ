import {
  AfterViewChecked,
  ChangeDetectionStrategy,
  ChangeDetectorRef,
  Component,
  ContentChild,
  ElementRef,
  EventEmitter,
  HostListener,
  Input,
  NgZone,
  OnChanges,
  OnDestroy,
  OnInit,
  Output,
  ViewChild,
  SimpleChanges,
  inject,
  InjectionToken,
} from '@angular/core';
import {
  CreateMeetOverlayState,
  FormatMeetingElapsed,
  HasOpenMeetOverlay,
  ParseMeetingDate,
  ReduceMeetOverlayState,
  ResolveMeetAgentPresenceStatus,
  GetMeetAgentBehaviorPreset,
  type MeetAgentBehaviorMode,
  type MeetAgentPresenceStatus,
  type MeetDrawerTab,
  type MeetModal,
  type MeetOverlayAction,
  type MeetOverlayCoordinatorState,
  type MeetPopover,
  type MeetStageMode,
  DEFAULT_GALLERY_PAGE_SIZE,
  GALLERY_PAGE_SIZES,
  IsAgentStateTopic,
  IsChatTopic,
  IsReactionTopic,
  IsWhiteboardSyncReqTopic,
  IsWhiteboardTopic,
  LiveKitRoomController,
  MUTED_SPEECH_ALERT_MESSAGE,
  SortAndPaginateGalleryTiles,
  SortRaisedHandsFIFO,
  UpsertCaptionSegment,
  type GalleryPageSize,
  type GallerySortResult,
  type ILiveKitRoomController,
  type LiveKitActiveSpeakersEvent,
  type LiveKitBackgroundEffect,
  type LiveKitBeforeConnectEvent,
  type LiveKitBeforeDeviceSwitchEvent,
  type LiveKitBeforeDisconnectEvent,
  type LiveKitBeforeMediaToggleEvent,
  type LiveKitBeforeSendDataEvent,
  type LiveKitCaptionSegment,
  type LiveKitConnectionStats,
  type LiveKitDataMessage,
  type LiveKitDeviceHotSwapEvent,
  type LiveKitDisconnectedEvent,
  type LiveKitE2EEOptions,
  type LiveKitLocalMediaState,
  type LiveKitParticipantJoinedEvent,
  type LiveKitParticipantLeftEvent,
  type LiveKitParticipantView,
  type LiveKitRaisedHandEntry,
  type LiveKitReactionMessage,
  type LiveKitRoomError,
  type LiveKitRoomState,
  type LiveKitTextStreamEvent,
  ToLiveKitDeviceKind,
  ToMediaDevice,
  ToMediaParticipant,
} from '@memberjunction/livekit-room-core';
import { FormsModule } from '@angular/forms';
import { NgTemplateOutlet } from '@angular/common';
import type { Subscription } from 'rxjs';
import {
  CameraCheckComponent,
  LOCAL_MEDIA_CONTROLLER_FACTORY,
  MediaConnectionOverlayComponent,
  MediaDeviceMenuComponent,
  MediaMoveMenuComponent,
  MediaStageComponent,
  MediaStagePipActionsDirective,
  MediaStageSurfaceDirective,
  MediaTileComponent,
  MediaTilePlaceholderDirective,
  SelfViewComponent,
  SharePanelDirective,
  SharePanelRegistry,
  SharePreviewComponent,
  type MediaCameraCheckChoices,
  type MediaSharePanel,
  type MediaStagePipRectChange,
  type MediaStageSurface,
} from '@memberjunction/ng-realtime-media';
import {
  LayoutMediaStage,
  MediaPreview,
  ParticipantTileKey,
  ParticipantTileSurface,
  RecordPipRect,
  RecordPlacementMove,
  SelectDisplayParticipants,
  SelectScreenSharer,
  SelectSplitSpeaker,
  StageParticipantIdentity,
  WithoutStageMoves,
  type DisplayCaptureSurface,
  type MediaDevice,
  type MediaDeviceSelection,
  type MediaParticipant,
  type MediaPipRect,
  type MediaPlacement,
  type MediaPlacementMove,
  type MediaPreviewState,
  type MediaStageLayout,
  type MediaSurface,
  type MediaVideoSource,
} from '@memberjunction/ai-realtime-client/media';
import type { RoomOptions } from 'livekit-client';
import { LiveKitControlBarComponent } from './components/livekit-control-bar.component';
import { LiveKitChatPanelComponent } from './components/livekit-chat-panel.component';
import { LiveKitCaptionsPanelComponent } from './components/livekit-captions-panel.component';
import { LiveKitParticipantsPanelComponent } from './components/livekit-participants-panel.component';
import { LiveKitParticipantAudioComponent } from './components/livekit-participant-audio.component';
import type { LiveKitPreJoinChoices } from './components/livekit-prejoin.component';
import type { LiveKitAgentVisualState } from './components/livekit-agent-state.component';
import { WhiteboardState } from '@memberjunction/ng-whiteboard';
import { LiveKitWhiteboardSurfaceComponent } from './components/livekit-whiteboard-surface.component';
import { LiveKitDiagnosticsDrawerComponent } from './diagnostics/livekit-diagnostics-drawer.component';
import { LiveKitShortcutsOverlayComponent } from './shortcuts/livekit-shortcuts-overlay.component';
import { IsElementRendered, ResolveMeetingShortcut } from './shortcuts/meeting-shortcuts';
import { MJButtonDirective, MJEmptyStateComponent } from '@memberjunction/ng-ui-components';
import { LiveKitRoomTileDirective, type LiveKitTilePlace } from './livekit-room-tile.directive';
import { LiveKitDrawerMemoryDirective } from './livekit-room-slots';
import { DeriveAgentState, IsAgentVisualState, SelectAllParticipants } from './livekit-room-logic';
import {
  LIVEKIT_CHAT_TOPIC,
  LIVEKIT_AGENT_STATE_TOPIC,
  LIVEKIT_HAND_RAISED_TOPIC,
  LIVEKIT_WHITEBOARD_TOPIC,
  type LiveKitChatAttachment,
  type LiveKitChatComposeRequest,
  type LiveKitChatMessage,
  type LiveKitDeviceLists,
  type LiveKitDeviceSelection,
  type LiveKitWhiteboardArtifactSaveRequest,
  LIVEKIT_METER_SETTINGS,
} from './models';

/**
 * Factory token for the room's controller. Each `LiveKitRoomComponent` resolves this factory and invokes it to obtain
 * its **own** controller instance (the room is stateful per-instance, so this is a factory, not a shared singleton).
 * The default factory returns `new LiveKitRoomController()`. A host can return any {@link ILiveKitRoomController}
 * instead, and tests inject a fake one to drive the container's DOM, e.g.
 * `{ provide: LIVEKIT_ROOM_CONTROLLER_FACTORY, useValue: () => fakeController }`.
 */
export const LIVEKIT_ROOM_CONTROLLER_FACTORY = new InjectionToken<() => ILiveKitRoomController>('LIVEKIT_ROOM_CONTROLLER_FACTORY', {
  providedIn: 'root',
  factory: () => () => new LiveKitRoomController(),
});

/** Which side panel is open in the room, if any. */
type LiveKitSidePanel = 'none' | 'chat' | 'participants';

/**
 * The room layout mode:
 * - `grid` — gallery view, all tiles equal.
 * - `spotlight` — focus the active speaker (or pinned participant) large + a filmstrip.
 * - `split` — a resizable splitter between the active screen-share and the speaker.
 * - `audio-only` — compact avatar tiles, no video emphasis.
 */
export type LiveKitRoomLayout = 'grid' | 'spotlight' | 'split' | 'audio-only';

/** A layout option for the layout switcher. */
export interface LiveKitLayoutOption {
  /** The layout value. */
  Layout: LiveKitRoomLayout;
  /** The display label. */
  Label: string;
  /** A Font Awesome icon class. */
  Icon: string;
}

/**
 * `mj-livekit-room` — a full-featured, framework-portable LiveKit room UI. Owns a room controller
 * ({@link ILiveKitRoomController}; LiveKit's by default), renders a participant grid/spotlight, control bar, chat,
 * device picker, and participants roster, and re-surfaces the core's cancelable event model as `@Output()`s.
 *
 * Every feature is gated by an `@Input` so a host can compose exactly the experience it wants (voice-only
 * widget, full conferencing surface, embedded co-agent panel, …) without forking the component.
 *
 * Public class members are PascalCase (MJ convention); private/protected members are camelCase.
 */
@Component({
  selector: 'mj-livekit-room',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    FormsModule,
    NgTemplateOutlet,
    MediaTileComponent,
    MediaTilePlaceholderDirective,
    MediaMoveMenuComponent,
    MediaStageComponent,
    MediaStageSurfaceDirective,
    MediaStagePipActionsDirective,
    SelfViewComponent,
    SharePreviewComponent,
    SharePanelDirective,
    LiveKitRoomTileDirective,
    MJButtonDirective,
    MediaConnectionOverlayComponent,
    MediaDeviceMenuComponent,
    LiveKitParticipantAudioComponent,
    LiveKitControlBarComponent,
    LiveKitChatPanelComponent,
    LiveKitCaptionsPanelComponent,
    LiveKitParticipantsPanelComponent,
    CameraCheckComponent,
    LiveKitWhiteboardSurfaceComponent,
    LiveKitDiagnosticsDrawerComponent,
    LiveKitShortcutsOverlayComponent,
    MJEmptyStateComponent,
  ],
  templateUrl: './livekit-room.component.html',
  styleUrls: ['./livekit-room.component.css'],
})
export class LiveKitRoomComponent implements OnInit, OnChanges, OnDestroy, AfterViewChecked {
  private readonly zone = inject(NgZone);
  private readonly cdr = inject(ChangeDetectorRef);
  private readonly controller: ILiveKitRoomController = inject(LIVEKIT_ROOM_CONTROLLER_FACTORY)();
  private readonly mediaControllerFactory = inject(LOCAL_MEDIA_CONTROLLER_FACTORY);
  /** The app's shareable panels: what the Share menu offers under "This panel", and the panel a pick names. */
  private readonly sharePanelRegistry = inject(SharePanelRegistry);
  /** The room's own element: a panel that holds it is not offered (sharing it would show the room its own controls). */
  private readonly hostElement: Element = inject<ElementRef<Element>>(ElementRef).nativeElement;
  /** The key of the panel being shared, from the user's pick until the share ends; `null` otherwise. */
  private sharedPanelKey: string | null = null;
  private unsubscribers: Array<() => void> = [];
  private serverUrl: string | null = null;
  private token: string | null = null;
  private initialized = false;

  // ── Connection inputs ───────────────────────────────────────────────────────────
  /** The LiveKit server URL (e.g. `wss://livekit.myorg.com`). */
  @Input()
  public set ServerUrl(value: string | null) {
    this.serverUrl = value;
    this.maybeAutoConnect();
  }
  public get ServerUrl(): string | null {
    return this.serverUrl;
  }

  /** The signed access token authorizing this participant to join the room. */
  @Input()
  public set Token(value: string | null) {
    this.token = value;
    this.maybeAutoConnect();
  }
  public get Token(): string | null {
    return this.token;
  }

  /** The display name to publish for the local participant. */
  @Input() public DisplayName: string | null = null;
  /** Connect automatically once {@link ServerUrl} + {@link Token} are present. */
  @Input() public AutoConnect = true;
  /** Start with the microphone enabled. */
  @Input() public StartWithMicrophone = true;
  /** Start with the camera enabled. */
  @Input() public StartWithCamera = false;
  /** Preferred microphone device id applied on connect (e.g., from Green Room). */
  @Input() public PreferredMicrophoneDeviceId: string | null = null;
  /** Preferred camera device id applied on connect (e.g., from Green Room). */
  @Input() public PreferredCameraDeviceId: string | null = null;
  /** Preferred speaker (`audiooutput`) device id applied on connect (e.g., from Green Room). */
  @Input() public PreferredSpeakerDeviceId: string | null = null;
  /** Initial camera background effect applied on connect (e.g., from Green Room). */
  @Input() public InitialBackgroundEffect: LiveKitBackgroundEffect | null = null;

  // ── Layout & chrome gates ──────────────────────────────────────────────────────
  /** The stage layout mode. */
  @Input() public Layout: LiveKitRoomLayout = 'grid';
  /** Show the header bar. */
  @Input() public ShowHeader = true;
  /** The header title. */
  @Input() public Title: string | null = null;
  /** Show the participant count in the header. */
  @Input() public ShowParticipantCount = true;
  /** Show the local participant's self-view tile. */
  @Input() public ShowSelfView = true;
  /** Render the connecting/reconnecting/error overlay. */
  @Input() public ShowConnectionOverlay = true;
  /** Show per-tile audio meters. */
  @Input() public ShowAudioMeters = true;
  /** Highlight active speakers with a ring. */
  @Input() public ShowActiveSpeakerHighlight = true;
  /** Show per-tile connection-quality indicators. */
  @Input() public ShowConnectionQuality = true;
  /** Show participant name badges on tiles. */
  @Input() public ShowNameBadges = true;
  /** Optional avatar URL for the agent participant (matched by `agent` role). */
  @Input() public AgentAvatarUrl: string | null = null;

  // ── Control & feature gates ───────────────────────────────────────────────────
  /** Show the control bar at all. */
  @Input() public ShowControlBar = true;
  /** Allow toggling the microphone. */
  @Input() public EnableMicrophoneControl = true;
  /** Allow toggling the camera. */
  @Input() public EnableCameraControl = true;
  /** Allow screen sharing. */
  @Input() public EnableScreenShareControl = true;
  /** Allow opening the device-settings menu. */
  @Input() public EnableDeviceSettings = true;
  /** Allow leaving the room from the control bar. */
  @Input() public EnableLeaveControl = true;
  /**
   * Offer the "Let the agent see me" switch ("Let agents see me" with more than one agent) while an agent in the room
   * watches ({@link LiveKitRoomState.AgentWatching}).
   * The switch only asks: see {@link AgentVisionChange}.
   */
  @Input() public EnableAgentVisionControl = true;
  /**
   * Turns the leave button into a Zoom/Teams-style split offering **Leave** vs. **End meeting for everyone**.
   * Purely presentational here — this generic component has no notion of "ending for everyone"; it just emits
   * {@link EndForAll} so the host (e.g. the MJ binding) can tear down agents/the room. Default `false` (plain Leave).
   */
  @Input() public CanEndForAll = false;
  /** Enable the data-channel chat feature (toggle + panel). */
  @Input() public ShowChat = true;
  /** Enable the participants roster panel (toggle + panel). */
  @Input() public ShowParticipantsPanel = true;
  /** Allow pinning a participant to the spotlight (hover pin button on tiles). */
  @Input() public EnablePinning = true;
  /** Expose the noise-filter toggle in the settings menu (auto-selects Krisp on Cloud or RNNoise on self-hosted). */
  @Input() public EnableNoiseFilter = true;
  /** Expose the background-blur / virtual-background toggle in the settings menu. */
  @Input() public EnableBackgroundEffects = true;
  /** Render the E2EE disclosure warning banner in end-to-end encrypted rooms. */
  @Input() public ShowE2EEBanner = true;
  /** Show the collapsible WebRTC connection diagnostics drawer while connected. */
  @Input() public ShowDiagnostics = true;
  /** Enable focus-guarded meeting keyboard shortcuts (`M`, `V`, hold-`Space` PTT, `H`, `S`, `C`, `?`). */
  @Input() public EnableShortcuts = true;
  /**
   * Whether this room is the foreground meeting surface right now. A host that keeps the room mounted while it is
   * hidden (minimized to a PiP, a background Explorer tab) sets this `false`: every window-level shortcut is ignored
   * and an in-flight hold-`Space` push-to-talk is released at once, so typing elsewhere never opens the microphone.
   */
  @Input()
  public set ShortcutsActive(value: boolean) {
    this._shortcutsActive = value;
    if (!value) {
      this.ReleasePushToTalk();
    }
  }
  public get ShortcutsActive(): boolean {
    return this._shortcutsActive;
  }
  private _shortcutsActive = true;
  /**
   * Animate the agent's visual state (listening/thinking/speaking) on the top bar's AI presence pill. The pill is the
   * room's ONE AI presence indicator; this adds its live state dot rather than a second agent-state orb beside it.
   */
  @Input() public ShowAgentState = false;
  /** Enable the collaborative whiteboard surface (data-channel-synced; agent co-authoring supported). */
  @Input() public ShowWhiteboard = false;
  /** Show the recording toggle in the control bar (the host wires the actual egress call). */
  @Input() public ShowRecordingControl = false;
  /** Whether a recording is currently in progress (host-managed). */
  @Input() public IsRecording = false;
  /** Show the layout switcher (gallery / active speaker / split / audio-only). */
  @Input() public EnableLayoutSwitcher = true;
  /** Show the paginated gallery toolbar (9/16/25, Prev/Next, view filters) in grid layout. */
  @Input() public EnableGalleryToolbar = true;
  /** Gallery page size (`9`, `16`, or `25` tiles per page). */
  @Input() public GalleryPageSize: GalleryPageSize = DEFAULT_GALLERY_PAGE_SIZE;
  /** Zero-based gallery page index. */
  @Input() public GalleryPageIndex = 0;
  /** Hide participants without active video in the gallery grid. */
  @Input() public HideNonVideo = false;
  /** True when the local user is host/co-host and may pin Host Spotlight via `mj.roomState`. */
  @Input() public IsHost = false;
  /** Show a "Remove" control on AI agent rows in the participants panel (emits {@link RemoveAgent}). */
  @Input() public CanRemoveAgent = false;
  /** Show the live captions dock and control-bar button. */
  @Input() public ShowCaptions = true;
  /** Show floating emoji reaction tray in the control bar. */
  @Input() public ShowReactions = true;
  /** Show the dedicated Raise Hand toggle button in the control bar. */
  @Input() public ShowHandRaiseControl = true;
  /** Enable file drop/picker uploads in the chat panel. */
  @Input() public EnableFileUploads = false;
  /** Meeting-level chat policy enforced in the chat composer. */
  @Input() public ChatPolicy: 'Everyone' | 'HostOnly' | 'Disabled' = 'Everyone';
  /** Whether the local participant is currently allowed to compose messages. */
  @Input() public CanSendChat = true;
  /** Whether server-backed live captions are currently active. */
  @Input() public CaptionsEnabled = false;
  /** Whether captions WebVTT finalization is currently in progress. */
  @Input() public CaptionsFinalizing = false;
  /** Persisted `MJ: Transcripts` ID linked to this meeting when available. */
  @Input() public TranscriptID: string | null = null;
  /** Persisted WebVTT `MJ: Files` ID linked to this meeting when available. */
  @Input() public CaptionsFileID: string | null = null;
  /** True while the host saves a whiteboard snapshot as an MJ Artifact. */
  @Input() public SavingWhiteboardArtifact = false;
  /** Staged `MJ: Files` attachments queued for the next outbound chat message. */
  @Input() public PendingChatAttachments: LiveKitChatAttachment[] = [];

  // ── Behavior ──────────────────────────────────────────────────────────────────
  /** Open the chat panel by default on connect. */
  @Input() public ChatOpenByDefault = false;
  /** Show a device-preview PreJoin lobby before connecting (suppresses auto-connect until the user joins). */
  @Input() public ShowPreJoin = false;
  /** End-to-end-encryption passphrase. When set with {@link E2EEWorker}, the room connects with E2EE. */
  @Input() public E2EEPassphrase: string | null = null;
  /** The E2EE web worker (host-provided, bundler-specific). Required for {@link E2EEPassphrase}. */
  @Input() public E2EEWorker: Worker | null = null;
  /** Advanced livekit-client room options merged into the constructed Room (overrides speech defaults). */
  @Input() public RoomOptions?: RoomOptions;

  // ── Cancelable Before-event outputs (set `$event.Cancel = true` to veto) ─────────
  /** Fired before connecting. Cancelable. */
  @Output() public BeforeConnect = new EventEmitter<LiveKitBeforeConnectEvent>();
  /** Fired before disconnecting/leaving. Cancelable (e.g. confirm "leave call?"). */
  @Output() public BeforeDisconnect = new EventEmitter<LiveKitBeforeDisconnectEvent>();
  /** Fired before a local-media track is toggled. Cancelable. */
  @Output() public BeforeMediaToggle = new EventEmitter<LiveKitBeforeMediaToggleEvent>();
  /** Fired before a data-channel message is sent. Cancelable; `Text` is mutable. */
  @Output() public BeforeSendData = new EventEmitter<LiveKitBeforeSendDataEvent>();
  /** Fired before the active device is switched. Cancelable. */
  @Output() public BeforeDeviceSwitch = new EventEmitter<LiveKitBeforeDeviceSwitchEvent>();

  // ── Notification outputs ──────────────────────────────────────────────────────
  /** Fired when the room connects. */
  @Output() public Connected = new EventEmitter<LiveKitRoomState>();
  /** Fired when the room disconnects. */
  @Output() public Disconnected = new EventEmitter<LiveKitDisconnectedEvent>();
  /**
   * Fired when the user chooses "End meeting for everyone" from the split-leave menu (only reachable when
   * {@link CanEndForAll}). The host should tear down the meeting (e.g. stop all agents), then disconnect.
   */
  @Output() public EndForAll = new EventEmitter<void>();
  /**
   * The user asked to remove an AI agent participant from the meeting (the participants panel's "Remove" control, shown
   * when {@link CanRemoveAgent}). The host stops that agent's session; this component only reports the request.
   */
  @Output() public RemoveAgent = new EventEmitter<LiveKitParticipantView>();
  /**
   * The user asked to let agents see their camera and shared screen (`true`) or to stop (`false`). The room changes
   * nothing itself: the host records the choice (in a LiveKit room, the server sets the person's attribute), and the
   * room shows it once its controller reports it.
   */
  @Output() public AgentVisionChange = new EventEmitter<boolean>();
  /** Fired when reconnection begins. */
  @Output() public Reconnecting = new EventEmitter<void>();
  /** Fired when reconnection succeeds. */
  @Output() public Reconnected = new EventEmitter<LiveKitRoomState>();
  /** Fired when a participant joins. */
  @Output() public ParticipantJoined = new EventEmitter<LiveKitParticipantJoinedEvent>();
  /** Fired when a participant leaves. */
  @Output() public ParticipantLeft = new EventEmitter<LiveKitParticipantLeftEvent>();
  /** Fired when the active-speaker set changes. */
  @Output() public ActiveSpeakersChanged = new EventEmitter<LiveKitActiveSpeakersEvent>();
  /** Fired for every inbound data-channel message (all topics). */
  @Output() public DataReceived = new EventEmitter<LiveKitDataMessage>();
  /** Fired when the local-media toggle state changes. */
  @Output() public LocalMediaChanged = new EventEmitter<LiveKitLocalMediaState>();
  /** Fired on every normalized room state change. */
  @Output() public StateChanged = new EventEmitter<LiveKitRoomState>();
  /** Fired when a room error occurs. */
  @Output() public ErrorOccurred = new EventEmitter<LiveKitRoomError>();
  /**
   * Fired when a chat message (chat-topic data) is received, and when the user's own message has gone out. A message
   * that does not go out is not reported here: the chat marks it not sent, and the controller's failure, if any, comes
   * through {@link ErrorOccurred}.
   */
  @Output() public ChatMessage = new EventEmitter<LiveKitChatMessage>();
  /** Fired when the user toggles recording (the host performs the server-side egress call). */
  @Output() public ToggleRecording = new EventEmitter<void>();
  /** Fired when the user changes the layout via the layout switcher. */
  @Output() public LayoutChange = new EventEmitter<LiveKitRoomLayout>();
  /**
   * Fired when the user moves a participant's tile or resets the layout: the room's moves, oldest first, for the host
   * to save and give back through {@link TileMoves}.
   */
  @Output() public TileMovesChange = new EventEmitter<readonly MediaPlacementMove[]>();
  /**
   * Fired when the user moves or resizes a picture-in-picture box, or resets the layout: every box, by participant
   * identity, for the host to save and give back through {@link PipRects}.
   */
  @Output() public PipRectsChange = new EventEmitter<ReadonlyMap<string, MediaPipRect>>();
  /**
   * Fired when the user hides their self-view (`true`), or shows it again from the "Self-view hidden" chip or resets the
   * layout (`false`), for the host to save and give back through {@link SelfViewHidden}.
   */
  @Output() public SelfViewHiddenChange = new EventEmitter<boolean>();
  /** Fired when a Bluetooth/USB audio or video device hot-swaps and recovery completes. */
  @Output() public DeviceHotSwap = new EventEmitter<LiveKitDeviceHotSwapEvent>();
  /** Fired when the user toggles hand-raise via the `H` keyboard shortcut or room controls. */
  @Output() public HandRaiseToggled = new EventEmitter<boolean>();
  /** Fired when the gallery page size (`9 | 16 | 25`) changes. */
  @Output() public GalleryPageSizeChange = new EventEmitter<GalleryPageSize>();
  /** Fired when the gallery page index changes. */
  @Output() public GalleryPageIndexChange = new EventEmitter<number>();
  /** Fired when the Hide Non-Video gallery filter changes. */
  @Output() public HideNonVideoChange = new EventEmitter<boolean>();
  /** Fired when Host Spotlight (`mj.roomState`) changes. */
  @Output() public HostSpotlightChange = new EventEmitter<string | null>();
  /** Fired when the user toggles server-backed live captions on or off. */
  @Output() public CaptionsToggled = new EventEmitter<boolean>();
  /** Fired when a structured public/DM/reply/attachment chat message is composed. */
  @Output() public ChatComposed = new EventEmitter<LiveKitChatComposeRequest>();
  /** Fired when the user toggles an emoji reaction on a persisted chat message. */
  @Output() public ChatReact = new EventEmitter<{ Message: LiveKitChatMessage; Emoji: string }>();
  /** Fired when a user picks a file to upload into `MJ: Files` for persistent chat. */
  @Output() public ChatFileSelected = new EventEmitter<File>();
  /** Fired when a user requests opening/downloading a chat file attachment. */
  @Output() public ChatAttachmentDownload = new EventEmitter<LiveKitChatAttachment>();
  /** Fired when the user clicks Save to MJ Artifact on the whiteboard toolbar. */
  @Output() public SaveWhiteboardArtifact = new EventEmitter<LiveKitWhiteboardArtifactSaveRequest>();
  /**
   * The local board changed (a JSON snapshot; remote snapshots applied here never emit). A host that persists the
   * board (e.g. auto-save to the meeting's memory) debounces on this.
   */
  @Output() public WhiteboardDirty = new EventEmitter<string>();
  /**
   * Awaited by {@link Leave} (the dock's Leave included) AFTER pending whiteboard edits are flushed and BEFORE the room
   * disconnects, so a host can persist the last board revision while the call is still intact. A rejection is logged
   * and never blocks leaving.
   */
  @Input() public BeforeLeave: (() => Promise<void>) | null = null;
  /** Fired when a host lowers a participant's raised hand from the queue. */
  @Output() public HandLowered = new EventEmitter<string>();
  /** Fired when a host clears the entire FIFO raise-hand queue. */
  @Output() public AllHandsLowered = new EventEmitter<void>();
  /** Fired when an ephemeral emoji burst reaction is sent. */
  @Output() public ReactionSent = new EventEmitter<string>();
  /** Fired when an ephemeral `mj.vision.attachment` byte stream upload is sent for the AI agent. */
  @Output() public VisionAttachmentUploaded = new EventEmitter<File>();

  // ── MJ Meet 2.0 chrome: floating top bar, dock, coordinated overlays, AI presence ─────────────────────────────────
  /** Show the `← Explorer` pill at the top-left of the top bar (emits {@link ExplorerBackRequested}). */
  @Input() public ShowExplorerBack = false;
  /** The label of the top bar's back pill. */
  @Input() public ExplorerBackLabel = 'Explorer';
  /**
   * When the call started, for the top bar's elapsed timer. When `null` the timer counts from the moment this room
   * connected. Accepts a `Date` or an ISO string.
   */
  @Input() public CallStartedAt: Date | string | null = null;
  /** Show the `Invite` pill in the top bar (emits {@link InvitePeopleRequested} and opens the `invite` modal state). */
  @Input() public ShowInvite = false;
  /** Show the AI Memory tab in the right drawer and its dock button. */
  @Input() public ShowMemoryDrawerTab = true;
  /**
   * Whether the host projected AI Memory content (`[lkDrawerMemory]`). When neither this nor a detected
   * {@link LiveKitDrawerMemoryDirective} is present, the tab shows a built-in empty state.
   */
  @Input() public HasMemoryContent = false;
  /** Pending AI action proposals awaiting approval: shown on the top-bar AI pill and the dock's AI Memory button. */
  @Input() public MemoryProposalCount = 0;
  /**
   * Overrides the status segment of the top-bar AI presence pill (e.g. `Capturing notes`). When `null` the status is
   * derived with `ResolveMeetAgentPresenceStatus` from the agent's behavior mode, pause state and live state.
   */
  @Input() public AgentPresenceLabel: string | null = null;
  /**
   * Identities of agents whose voice the local user muted (their tile shows `Voice muted` and offers Unmute). Muting is
   * LOCAL: this room stops playing the agent's audio; the agent keeps listening and taking notes for everyone.
   */
  @Input() public PausedAgentIdentities: string[] = [];
  /**
   * Agents the host lists in its own People & AI roster (`[lkDrawerPeopleAi]`), by identity or name. The built-in
   * participants panel leaves them out so each AI participant appears once.
   */
  @Input() public ProjectedAgentKeys: readonly string[] = [];
  /** Each agent's behavior mode (`on_cue` / `silent_scribe` / `co_host`), keyed by participant identity. */
  @Input() public AgentBehaviorModes: Record<string, MeetAgentBehaviorMode> = {};
  /** Show the dock's More button and popover (secondary controls, keyboard shortcuts, host-projected controls). */
  @Input() public ShowMoreMenu = true;
  /** Show the Pause / Tune quick buttons on AI presence tiles. */
  @Input() public ShowAgentQuickActions = true;
  /**
   * The whiteboard Studio's auto-save badge text, or `null` to hide it (for a host that does not persist the board on
   * its own, so the badge never claims a save that does not happen).
   */
  @Input() public WhiteboardAutoSaveLabel: string | null = 'Auto-saved to Meeting Memory';

  /** The user clicked the top bar's `← Explorer` pill. */
  @Output() public ExplorerBackRequested = new EventEmitter<void>();
  /** The user clicked the top bar's `Invite` pill. The room also opens the coordinated `invite` modal state. */
  @Output() public InvitePeopleRequested = new EventEmitter<void>();
  /** The user paused (`Paused: true`) or resumed an agent from its AI presence tile. The host applies it. */
  @Output() public AgentPauseToggled = new EventEmitter<{ Identity: string; Paused: boolean }>();
  /** The user asked to tune an agent from its AI presence tile. The room also opens the People & AI drawer tab. */
  @Output() public AgentTuneRequested = new EventEmitter<{ Identity: string }>();
  /** The right drawer's tab changed through the room's own controls or {@link DispatchOverlay}. */
  @Output() public ActiveDrawerChange = new EventEmitter<MeetDrawerTab>();
  /** The open dock popover changed through the room's own controls or {@link DispatchOverlay}. */
  @Output() public ActivePopoverChange = new EventEmitter<MeetPopover>();
  /** The open modal changed through the room's own controls or {@link DispatchOverlay}. */
  @Output() public ActiveModalChange = new EventEmitter<MeetModal>();
  /** The stage mode (`video` / `whiteboard`) changed through the room's own controls or {@link DispatchOverlay}. */
  @Output() public StageModeChange = new EventEmitter<MeetStageMode>();

  /**
   * The open right-drawer tab (`none` / `memory` / `people` / `chat`). Setting it from the host applies it without
   * echoing {@link ActiveDrawerChange}; the room's own controls emit.
   */
  @Input()
  public set ActiveDrawer(tab: MeetDrawerTab) {
    this.applyHostOverlay({ ActiveDrawer: tab });
  }
  public get ActiveDrawer(): MeetDrawerTab {
    return this.overlay.ActiveDrawer;
  }

  /** The open dock popover (`none` / `devices` / `share` / `more` / `layout`). Host-set values apply without echo. */
  @Input()
  public set ActivePopover(popover: MeetPopover) {
    this.applyHostOverlay({ ActivePopover: popover });
  }
  public get ActivePopover(): MeetPopover {
    return this.overlay.ActivePopover;
  }

  /**
   * The open modal (`none` / `invite` / `schedule`). The room renders no modal itself: the host renders its modal for
   * this state and closes it with `DispatchOverlay({ Type: 'CloseModal' })`. Host-set values apply without echo.
   */
  @Input()
  public set ActiveModal(modal: MeetModal) {
    this.applyHostOverlay({ ActiveModal: modal });
  }
  public get ActiveModal(): MeetModal {
    return this.overlay.ActiveModal;
  }

  /** What the stage shows: `video` (participants) or `whiteboard` (the Studio). Host-set values apply without echo. */
  @Input()
  public set StageMode(mode: MeetStageMode) {
    this.applyHostOverlay({ StageMode: mode });
  }
  public get StageMode(): MeetStageMode {
    return this.overlay.StageMode;
  }

  /** The coordinated overlay state: the one drawer tab, popover, modal and stage mode. */
  public get OverlayState(): Readonly<MeetOverlayCoordinatorState> {
    return this.overlay;
  }

  /**
   * Advances the coordinated overlay state: opening a popover closes the others and any modal; opening a drawer tab
   * swaps the one right drawer's content; opening a modal closes every popover; `Escape` closes the top-most layer.
   * Emits the matching `*Change` output for each part that changed, and runs the side effects of what opened (device
   * lists load for Devices, the unread chat count clears for Chat, a late-joiner sync is requested for the whiteboard).
   */
  public DispatchOverlay(action: MeetOverlayAction): void {
    const previous = this.overlay;
    const next = ReduceMeetOverlayState(previous, action);
    if (next === previous) {
      return;
    }
    this.overlay = next;
    this.runOverlaySideEffects(previous, next);
    this.emitOverlayChanges(previous, next);
    this.cdr.markForCheck();
  }

  /** The coordinated overlay state (one drawer tab, one popover, one modal, the stage mode). */
  private overlay: MeetOverlayCoordinatorState = CreateMeetOverlayState();
  /** Host-projected AI Memory content, when the host imported {@link LiveKitDrawerMemoryDirective}. */
  @ContentChild(LiveKitDrawerMemoryDirective) private memoryContent?: LiveKitDrawerMemoryDirective;
  /** When this room connected (epoch ms), for the elapsed timer when the host gives no {@link CallStartedAt}. */
  private connectedAt: number | null = null;
  /** Ticks the elapsed timer once a second while connected. */
  private elapsedTimer: ReturnType<typeof setInterval> | null = null;
  /** The top bar's elapsed-time label (`MM:SS` / `H:MM:SS`), or `''` before the call starts. */
  public ElapsedLabel = '';
  private static readonly ELAPSED_TICK_MS = 1000; // The elapsed timer shows whole seconds, so it ticks once a second
  /**
   * Rooms with this many participants or fewer hide the permanent gallery toolbar: their view options live in the
   * dock's layout popover, so the stage keeps the height. Larger rooms keep it for paging and filters.
   */
  private static readonly SMALL_ROOM_MAX_PARTICIPANTS = 4; // MJ Meet 2.0 spec: ≤ 4 people fit one view with no paging

  /** Available gallery page sizes (`9 | 16 | 25`). */
  public readonly GalleryPageSizeOptions = GALLERY_PAGE_SIZES;

  /**
   * Where the user moved participants' tiles, as {@link TileMovesChange} gave them to the host: oldest first, one per
   * tile. Setting it replaces the room's moves. A move to the spotlight counts only while pinning is on, and a move to
   * `hidden`, a place the room does not offer, leaves the tile among the others.
   */
  @Input()
  public set TileMoves(moves: readonly MediaPlacementMove[]) {
    this.tileMoves = moves;
  }
  public get TileMoves(): readonly MediaPlacementMove[] {
    return this.tileMoves;
  }

  /** Where the user put picture-in-picture boxes, by participant identity, as {@link PipRectsChange} gave them to the host. */
  @Input() public PipRects: ReadonlyMap<string, MediaPipRect> = new Map();

  /**
   * Whether the user hid their self-view (Hide on their tile); the camera stays on, so others still see them. A host that
   * saves it gives it back here, as {@link SelfViewHiddenChange} gave it; otherwise it lasts for the session.
   */
  @Input() public SelfViewHidden = false;

  // ── View state (template-bound) ─────────────────────────────────────────────────
  /** The current normalized room state snapshot. */
  public State: LiveKitRoomState = this.controller.State;
  /**
   * The panels of the page the Share menu offers under "This panel", such as the room's whiteboard: those on screen, in
   * page order, leaving out any that holds this room. Empty where the browser cannot share a single panel.
   */
  public SharePanels: readonly MediaSharePanel[] = [];
  /** The accumulated chat messages. */
  public ChatMessages: LiveKitChatMessage[] = [];
  /**
   * Lower-cased client IDs of chat messages this participant sent. A reconciled message trades its client ID for the
   * persisted one, so an echo of the wire payload (which still carries the client ID) is recognised here and dropped.
   */
  private sentChatMessageIds = new Set<string>();
  /** The unread chat count (since the chat panel was last open). */
  public UnreadChatCount = 0;
  /**
   * Which legacy side panel is open, derived from the coordinated drawer ({@link ActiveDrawer}): `chat` for the Chat tab,
   * `participants` for People & AI, else `none` (the AI Memory tab included). Setting it opens that drawer tab, or
   * closes the drawer for `none`. Kept for backwards compatibility; new code uses {@link ActiveDrawer}.
   */
  public get SidePanel(): LiveKitSidePanel {
    switch (this.overlay.ActiveDrawer) {
      case 'chat':
        return 'chat';
      case 'people':
        return 'participants';
      default:
        return 'none';
    }
  }
  public set SidePanel(panel: LiveKitSidePanel) {
    if (panel === 'chat') {
      this.DispatchOverlay({ Type: 'OpenDrawer', Tab: 'chat' });
    } else if (panel === 'participants') {
      this.DispatchOverlay({ Type: 'OpenDrawer', Tab: 'people' });
    } else {
      this.DispatchOverlay({ Type: 'CloseDrawer' });
    }
  }
  /** Whether the Devices popover is open (the coordinated `devices` popover). Setting it opens or closes it. */
  public get DeviceMenuOpen(): boolean {
    return this.overlay.ActivePopover === 'devices';
  }
  public set DeviceMenuOpen(open: boolean) {
    this.setPopoverOpen('devices', open);
  }
  /** Whether the layout popover is open (the coordinated `layout` popover). Setting it opens or closes it. */
  public get LayoutMenuOpen(): boolean {
    return this.overlay.ActivePopover === 'layout';
  }
  public set LayoutMenuOpen(open: boolean) {
    this.setPopoverOpen('layout', open);
  }
  /** Whether the More popover is open (the coordinated `more` popover). */
  public get MoreMenuOpen(): boolean {
    return this.overlay.ActivePopover === 'more';
  }
  /**
   * Whether the whiteboard Studio is on stage ({@link StageMode} `'whiteboard'`; it replaces the participant stage with
   * a compact filmstrip above the board). Setting it switches the stage mode.
   */
  public get WhiteboardActive(): boolean {
    return this.overlay.StageMode === 'whiteboard';
  }
  public set WhiteboardActive(active: boolean) {
    this.DispatchOverlay({ Type: 'SetStageMode', Mode: active ? 'whiteboard' : 'video' });
  }
  /** A whiteboard snapshot received before the surface was rendered, applied once it mounts. */
  private pendingWhiteboardSnapshot: string | null = null;
  /**
   * The room's ONE board, owned here (not by the whiteboard surface) so switching Stage ↔ Whiteboard — which destroys
   * and recreates the surface — never loses the drawing, even for a participant alone in the room.
   */
  public readonly WhiteboardState = new WhiteboardState();

  /** The current board as a JSON snapshot (what a host saves on leave), or `null` when nothing was drawn or synced. */
  public GetWhiteboardSnapshot(): string | null {
    return this.lastWhiteboardSnapshot;
  }
  /** Most recent local or remote whiteboard snapshot, used to answer `mj.whiteboard.syncReq`. */
  private lastWhiteboardSnapshot: string | null = null;
  /** Active floating reaction removal timers cleared when unsubscribing. */
  private reactionTimers: Array<ReturnType<typeof setTimeout>> = [];
  /** Live caption segments streamed from `LiveKitRoomController.Captions$`. */
  public CaptionSegments: LiveKitCaptionSegment[] = [];
  /** Ephemeral floating emoji reaction bursts shown on stage. */
  public FloatingReactions: LiveKitReactionMessage[] = [];
  /** Whether the live captions panel dock is visible. */
  public CaptionsOpen = false;
  @ViewChild(LiveKitWhiteboardSurfaceComponent) private whiteboardSurface?: LiveKitWhiteboardSurfaceComponent;
  @ViewChild(LiveKitControlBarComponent) private controlBar?: LiveKitControlBarComponent;
  /** The split-view ratio (left/screen pane fraction, 0.2–0.8). */
  public SplitRatio = 0.62;
  private splitDragging = false;
  /** The available layout options for the switcher. */
  public readonly LayoutOptions: LiveKitLayoutOption[] = [
    { Layout: 'grid', Label: 'Gallery', Icon: 'fa-table-cells' },
    { Layout: 'spotlight', Label: 'Active speaker', Icon: 'fa-user-large' },
    { Layout: 'split', Label: 'Split view', Icon: 'fa-table-columns' },
    { Layout: 'audio-only', Label: 'Audio only', Icon: 'fa-headphones' },
  ];
  /** The device lists for the device menu. */
  public Devices: LiveKitDeviceLists = { Microphones: [], Cameras: [], Speakers: [] };
  /** {@link Devices} as one `/media` list, for the device menu. */
  public MediaDevices: MediaDevice[] = [];
  /** How the tiles' meters move: as LiveKit's meter always did. */
  public readonly MeterSettings = LIVEKIT_METER_SETTINGS;
  /** The active microphone `deviceId`, used to pre-select it in the device menu. */
  public SelectedMicrophoneId: string | null = null;
  /** The active camera `deviceId`, used to pre-select it in the device menu. */
  public SelectedCameraId: string | null = null;
  /** The active speaker `deviceId`, used to pre-select it in the device menu. */
  public SelectedSpeakerId: string | null = null;
  /** The last room error message, surfaced in the overlay. */
  public LastErrorMessage: string | null = null;
  /** Latest sampled WebRTC connection statistics for the diagnostics drawer. */
  public ConnectionStats: LiveKitConnectionStats | null = null;
  /** Whether the diagnostics drawer panel is currently expanded. */
  public DiagnosticsOpen = false;
  /** User-facing toast message surfaced after a BT/USB device hot-swap recovery. */
  public HotSwapToast: string | null = null;
  /** Whether the user dismissed the E2EE disclosure warning banner for this session. */
  public E2EEBannerDismissed = false;
  /** Whether the keyboard shortcuts overlay (`?`) is open. */
  public ShortcutHelpOpen = false;
  /** Whether the local participant's hand is raised via shortcut toggle. */
  public LocalHandRaised = false;
  /** True while hold-`Space` push-to-talk is actively unmuting the microphone. */
  public PushToTalkActive = false;
  /** Canonical muted-speech alert text shown when RMS energy is detected while muted. */
  public readonly MutedSpeechAlertMessage = MUTED_SPEECH_ALERT_MESSAGE;

  private hotSwapToastTimer: ReturnType<typeof setTimeout> | null = null;
  private diagnosticsPollTimer: ReturnType<typeof setInterval> | null = null;
  private static readonly DIAGNOSTICS_POLL_INTERVAL_MS = 2000; // Refresh WebRTC stats every 2s while diagnostics drawer is open
  private static readonly HOTSWAP_TOAST_DURATION_MS = 6000; // Auto-dismiss BT/USB device hot-swap notice after 6s
  private static readonly REACTION_BURST_TTL_MS = 4500; // Floating reaction burst lifetime on stage (ms)
  /**
   * The participant the user put in the spotlight (the pin), or `null`: their tile was moved to the stage
   * ({@link MoveTile}), pinning is on, and they are in the room. Setting it moves that participant's tile there; `null`
   * sends the pinned tile back to the strip.
   */
  public get PinnedIdentity(): string | null {
    const spotlight = this.stage.Layout.Stage;
    return spotlight?.Kind === 'surface' ? StageParticipantIdentity(spotlight) : null;
  }
  public set PinnedIdentity(identity: string | null) {
    if (identity) {
      this.recordTileMove(identity, 'stage');
    } else {
      this.tileMoves = WithoutStageMoves(this.tileMoves);
    }
  }

  /** The user's moves of participant tiles, each tile's latest only, oldest first. */
  private tileMoves: readonly MediaPlacementMove[] = [];
  /** Whether the user has passed the PreJoin lobby (or PreJoin is disabled). */
  public PreJoinComplete = false;
  /** The PreJoin choices, once confirmed. */
  public PreJoinChoices: LiveKitPreJoinChoices | null = null;
  /** The agent state explicitly signaled over the data channel, if any. */
  private agentStateSignal: LiveKitAgentVisualState | null = null;
  private agentStateTimer: ReturnType<typeof setTimeout> | null = null;

  /** The underlying controller — exposed for advanced/imperative host scenarios. */
  public get Controller(): ILiveKitRoomController {
    return this.controller;
  }

  public ngOnInit(): void {
    this.initialized = true;
    this.PreJoinComplete = !this.ShowPreJoin;
    if (!this.PreJoinComplete) {
      this.openLobby();
    }
    this.wireControllerEvents();
    this.maybeAutoConnect();
    if (this.ChatOpenByDefault && this.ShowChat) {
      this.SidePanel = 'chat';
    }
  }

  public ngOnChanges(_changes: SimpleChanges): void {
    // Inputs are read directly in the template / on demand; setters handle auto-connect triggers.
  }

  public ngAfterViewChecked(): void {
    // Flush a whiteboard snapshot that arrived before the surface had mounted.
    if (this.pendingWhiteboardSnapshot && this.whiteboardSurface) {
      const snapshot = this.pendingWhiteboardSnapshot;
      this.pendingWhiteboardSnapshot = null;
      this.whiteboardSurface.ApplyRemote(snapshot);
    }
  }

  public ngOnDestroy(): void {
    this.ReleasePushToTalk();
    this.closeLobby();
    this.stopDiagnosticsPolling();
    this.stopElapsedTimer();
    if (this.hotSwapToastTimer) {
      clearTimeout(this.hotSwapToastTimer);
      this.hotSwapToastTimer = null;
    }
    this.unsubscribers.forEach((u) => u());
    this.unsubscribers = [];
    if (this.agentStateTimer) {
      clearTimeout(this.agentStateTimer);
    }
    this.controller.Dispose();
  }

  // ── Imperative API ────────────────────────────────────────────────────────────

  /** Connects to the room using the current inputs. Safe to call repeatedly. */
  public async Connect(): Promise<void> {
    if (!this.serverUrl || !this.token) {
      return;
    }
    if (this.State.Status === 'connected' || this.State.Status === 'connecting') {
      return;
    }
    const choices = this.PreJoinChoices;
    await this.controller.Connect(this.serverUrl, this.token, {
      DisplayName: choices?.DisplayName ?? this.DisplayName ?? undefined,
      EnableMicrophone: choices?.MicrophoneEnabled ?? this.StartWithMicrophone,
      EnableCamera: choices?.CameraEnabled ?? this.StartWithCamera,
      MicrophoneDeviceId: choices?.MicrophoneDeviceId ?? this.PreferredMicrophoneDeviceId ?? undefined,
      CameraDeviceId: choices?.CameraDeviceId ?? this.PreferredCameraDeviceId ?? undefined,
      SpeakerDeviceId: this.PreferredSpeakerDeviceId ?? undefined,
      NoiseFilterEnabled: this.EnableNoiseFilter,
      BackgroundEffect: this.InitialBackgroundEffect ?? undefined,
      E2EE: this.buildE2EEOptions(),
      RoomOptions: this.RoomOptions,
    });
  }

  // ── The lobby ─────────────────────────────────────────────────────────────────
  /** The lobby's camera and microphone, while it shows (the shared `MediaPreview`, which owns its devices). */
  private lobby: MediaPreview | null = null;
  private lobbyWatch: Subscription | null = null;
  /** What the lobby shows: the camera, the devices and the user's choices; `null` outside the lobby. */
  public LobbyState: MediaPreviewState | null = null;
  /** Reads the lobby microphone's level, for the camera check's meter; `null` outside the lobby. */
  public LobbyMicrophoneLevel: (() => number) | null = null;

  /** The user turned the lobby's microphone on or off. */
  public OnLobbyMicrophoneToggled(on: boolean): void {
    void this.lobby?.SetMicrophoneOn(on);
  }

  /** The user turned the lobby's camera on or off. */
  public OnLobbyCameraToggled(on: boolean): void {
    void this.lobby?.SetCameraOn(on);
  }

  /** The user picked a microphone or camera in the lobby. */
  public OnLobbyDeviceSelected(selection: MediaDeviceSelection): void {
    void this.lobby?.SelectDevice(selection);
  }

  /**
   * The user joined from the lobby: the lobby frees its devices first, so the room can open them, then the room
   * connects with the name from the check and the devices the lobby chose.
   */
  public OnLobbyConfirmed(checked: MediaCameraCheckChoices): void {
    const chosen = this.LobbyState?.Choices;
    this.closeLobby();
    this.OnPreJoinJoin({
      DisplayName: checked.DisplayName.trim(),
      MicrophoneEnabled: chosen?.MicrophoneOn ?? checked.MicrophoneOn,
      CameraEnabled: chosen?.CameraOn ?? checked.CameraOn,
      MicrophoneDeviceId: chosen?.MicrophoneDeviceID ?? undefined,
      CameraDeviceId: chosen?.CameraDeviceID ?? undefined,
    });
  }

  /** Starts the lobby's preview: the microphone and camera as the room starts with them. */
  private openLobby(): void {
    const lobby = new MediaPreview(this.mediaControllerFactory(), { MicrophoneOn: this.StartWithMicrophone, CameraOn: this.StartWithCamera });
    this.lobby = lobby;
    this.LobbyMicrophoneLevel = lobby.ReadMicrophoneLevel;
    this.lobbyWatch = lobby.State$.subscribe((state) => {
      this.LobbyState = state;
      this.cdr.markForCheck();
    });
    void lobby.Start();
  }

  /** Releases the lobby's devices. */
  private closeLobby(): void {
    this.lobbyWatch?.unsubscribe();
    this.lobbyWatch = null;
    this.lobby?.Dispose();
    this.lobby = null;
    this.LobbyMicrophoneLevel = null;
  }

  /** Handles PreJoin completion: stores the choices, marks PreJoin complete, and connects. */
  public OnPreJoinJoin(choices: LiveKitPreJoinChoices): void {
    this.PreJoinChoices = choices;
    this.PreJoinComplete = true;
    if (choices.DisplayName) {
      this.DisplayName = choices.DisplayName;
    }
    void this.Connect();
  }

  /** @deprecated Use {@link OnPreJoinJoin}. */
  public onPreJoinJoin(choices: LiveKitPreJoinChoices): void {
    return this.OnPreJoinJoin(choices);
  }

  /** Resumes audio playback after a browser autoplay block (must run from a user gesture). */
  public OnEnableSound(): void {
    void this.controller.StartAudio();
  }

  /** @deprecated Use {@link OnEnableSound}. */
  public onEnableSound(): void {
    return this.OnEnableSound();
  }

  /** Builds the E2EE connect options when a passphrase + worker are both supplied. */
  private buildE2EEOptions(): LiveKitE2EEOptions | undefined {
    if (this.E2EEPassphrase && this.E2EEWorker) {
      return { Passphrase: this.E2EEPassphrase, Worker: this.E2EEWorker };
    }
    return undefined;
  }

  /**
   * Leaves the room: flushes whiteboard edits still inside the sync debounce (so they reach {@link WhiteboardDirty}),
   * awaits the host's {@link BeforeLeave} (e.g. saving the board), then disconnects.
   */
  public async Leave(): Promise<void> {
    this.FlushWhiteboardSync();
    if (this.BeforeLeave) {
      try {
        await this.BeforeLeave();
      } catch (err) {
        // Never block leaving: report the failure (e.g. the board save) as a recoverable data error.
        const message = err instanceof Error ? err.message : String(err);
        this.ErrorOccurred.emit({ Kind: 'data', Message: `Saving before leaving failed: ${message}`, Cause: err instanceof Error ? err : message });
      }
    }
    await this.controller.Disconnect(true);
  }

  /**
   * Emits whiteboard edits still waiting on the sync debounce right now (broadcast + {@link WhiteboardDirty}); returns
   * that snapshot, or `null` when nothing was pending or no board is mounted.
   */
  public FlushWhiteboardSync(): string | null {
    return this.whiteboardSurface?.FlushPendingChanges() ?? null;
  }

  /** True when a hold-music bot participant (`hold-*`) is present in the room. */
  public get IsRoomOnHold(): boolean {
    return this.State.Remote.some((p) => p.Identity.startsWith('hold-'));
  }

  // ── Control-bar intent handlers ─────────────────────────────────────────────────

  /** Toggles the microphone. */
  public OnToggleMicrophone(): void {
    void this.controller.ToggleMicrophone();
  }

  /** @deprecated Use {@link OnToggleMicrophone}. */
  public onToggleMicrophone(): void {
    return this.OnToggleMicrophone();
  }
  /** Toggles the camera. */
  public OnToggleCamera(): void {
    void this.controller.ToggleCamera();
  }

  /** @deprecated Use {@link OnToggleCamera}. */
  public onToggleCamera(): void {
    return this.OnToggleCamera();
  }
  /** Toggles screen sharing. */
  public OnToggleScreenShare(): void {
    void this.controller.ToggleScreenShare();
  }

  /** @deprecated Use {@link OnToggleScreenShare}. */
  public onToggleScreenShare(): void {
    return this.OnToggleScreenShare();
  }
  /** Starts screen sharing with the kind of surface the user picked from the Share menu offered first. */
  public OnScreenShareRequested(surface: DisplayCaptureSurface): void {
    void this.controller.SetScreenShareEnabled(true, surface);
  }
  /**
   * Shares one panel of the page alone, picked under "This panel" in the Share menu: the browser's picker offers this
   * tab, and the share shows only the panel (Chrome and Edge). A panel that went away since the menu listed it shares
   * nothing.
   */
  public OnPanelShareRequested(key: string): void {
    const panel = this.sharePanelRegistry.Get(key);
    if (!panel) {
      return;
    }
    this.sharedPanelKey = key;
    void this.controller.SetScreenShareEnabled(true, { Panel: panel.Element, PanelLabel: panel.Label }).then(() => {
      // A closed picker or a refused share leaves nothing shared, so nothing for the panel's removal to stop.
      if (this.sharedPanelKey === key && !this.controller.State.LocalMedia.ScreenShareEnabled) {
        this.sharedPanelKey = null;
      }
    });
  }
  /** Stops the user's screen share, from its preview. */
  public OnStopShare(): void {
    void this.controller.SetScreenShareEnabled(false);
  }
  /** Shares something else, from the preview's Change: the browser's picker opens again. */
  public OnChangeShare(): void {
    void this.controller.ChangeScreenShare();
  }
  /** Hides the user's self-view, and tells the host ({@link SelfViewHiddenChange}); the camera stays on. */
  public OnHideSelfView(): void {
    this.SelfViewHidden = true;
    this.SelfViewHiddenChange.emit(true);
  }
  /** Shows the user's self-view again, from the "Self-view hidden" chip or Reset layout, and tells the host. */
  public OnShowSelfView(): void {
    this.SelfViewHidden = false;
    this.SelfViewHiddenChange.emit(false);
  }
  /** Toggles the drawer's Chat tab (clearing the unread count when it opens). */
  public OnToggleChat(): void {
    this.DispatchOverlay({ Type: 'ToggleDrawer', Tab: 'chat' });
  }

  /** @deprecated Use {@link OnToggleChat}. */
  public onToggleChat(): void {
    return this.OnToggleChat();
  }
  /** Toggles the drawer's People & AI tab. */
  public OnToggleParticipants(): void {
    this.DispatchOverlay({ Type: 'ToggleDrawer', Tab: 'people' });
  }

  /** Toggles the drawer's AI Memory tab. */
  public OnToggleMemory(): void {
    this.DispatchOverlay({ Type: 'ToggleDrawer', Tab: 'memory' });
  }

  /** Switches the open drawer to a tab (the drawer's tab strip). */
  public OnSelectDrawerTab(tab: Exclude<MeetDrawerTab, 'none'>): void {
    this.DispatchOverlay({ Type: 'OpenDrawer', Tab: tab });
  }

  /** Closes the right drawer. */
  public OnCloseDrawer(): void {
    this.DispatchOverlay({ Type: 'CloseDrawer' });
  }

  /** Toggles the dock's More popover. */
  public OnToggleMoreMenu(): void {
    this.DispatchOverlay({ Type: 'TogglePopover', Popover: 'more' });
  }

  /** Closes whichever dock popover is open (a popover's outside-click backdrop). */
  public OnClosePopover(): void {
    this.DispatchOverlay({ Type: 'ClosePopover' });
  }

  /** The top bar's `Invite` pill: opens the coordinated `invite` modal state and tells the host. */
  public OnInviteRequested(): void {
    this.DispatchOverlay({ Type: 'OpenModal', Modal: 'invite' });
    this.InvitePeopleRequested.emit();
  }

  /** The top bar's `← Explorer` pill. */
  public OnExplorerBack(): void {
    this.ExplorerBackRequested.emit();
  }

  /** The top bar's `Stage | Whiteboard` switcher. */
  public OnSetStageMode(mode: MeetStageMode): void {
    this.DispatchOverlay({ Type: 'SetStageMode', Mode: mode });
  }

  /** The top bar's AI presence pill: opens the AI Memory drawer tab (or People & AI when the Memory tab is off). */
  public OnAgentPresencePillClicked(): void {
    this.DispatchOverlay({ Type: 'OpenDrawer', Tab: this.ShowMemoryDrawerTab ? 'memory' : 'people' });
  }

  /** An AI tile's Pause / Resume: tells the host the agent's new pause state. */
  public OnToggleAgentPause(identity: string): void {
    this.AgentPauseToggled.emit({ Identity: identity, Paused: !this.IsAgentPaused(identity) });
  }

  /** An AI tile's Tune: tells the host, and opens the People & AI drawer tab where agents are tuned. */
  public OnTuneAgent(identity: string): void {
    this.AgentTuneRequested.emit({ Identity: identity });
    if (this.ShowParticipantsPanel) {
      this.DispatchOverlay({ Type: 'OpenDrawer', Tab: 'people' });
    }
  }

  /** @deprecated Use {@link OnToggleParticipants}. */
  public onToggleParticipants(): void {
    return this.OnToggleParticipants();
  }
  /** Toggles the Devices popover (closing any other popover or modal); device lists (re)load when it opens. */
  public async OnOpenDeviceSettings(): Promise<void> {
    this.DispatchOverlay({ Type: 'TogglePopover', Popover: 'devices' });
    if (this.DeviceMenuOpen) {
      await this.devicesLoading;
    }
  }

  /** @deprecated Use {@link OnOpenDeviceSettings}. */
  public async onOpenDeviceSettings(): Promise<void> {
    return this.OnOpenDeviceSettings();
  }
  /** Closes the device menu. */
  public OnCloseDeviceMenu(): void {
    this.DeviceMenuOpen = false;
  }

  /** The device lists' load started by the latest opening of the Devices popover. */
  private devicesLoading: Promise<void> = Promise.resolve();

  /** @deprecated Use {@link OnCloseDeviceMenu}. */
  public onCloseDeviceMenu(): void {
    return this.OnCloseDeviceMenu();
  }
  /** Switches a device. */
  public OnDeviceSelected(selection: LiveKitDeviceSelection): void {
    // Optimistically reflect the user's choice immediately, then reconcile with the
    // controller's actual active device once the async switch resolves.
    this.applySelectedDeviceId(selection.Kind, selection.DeviceId);
    void this.controller.SwitchDevice(selection.Kind, selection.DeviceId).then(() => {
      this.runInZone(() => this.refreshSelectedDeviceIds());
    });
  }

  /** @deprecated Use {@link OnDeviceSelected}. */
  public onDeviceSelected(selection: LiveKitDeviceSelection): void {
    return this.OnDeviceSelected(selection);
  }

  /** Switches the device picked in the device menu. */
  public OnMediaDeviceSelected(selection: MediaDeviceSelection): void {
    this.OnDeviceSelected({ Kind: ToLiveKitDeviceKind(selection.Kind), DeviceId: selection.DeviceID });
  }

  /** Updates the locally-tracked selected device id for a kind. */
  private applySelectedDeviceId(kind: LiveKitDeviceSelection['Kind'], deviceId: string): void {
    if (kind === 'audioinput') {
      this.SelectedMicrophoneId = deviceId;
    } else if (kind === 'videoinput') {
      this.SelectedCameraId = deviceId;
    } else {
      this.SelectedSpeakerId = deviceId;
    }
  }
  /** Toggles the Krisp noise filter. */
  public OnNoiseFilterToggled(enabled: boolean): void {
    void this.controller.SetNoiseFilterEnabled(enabled);
  }

  /** @deprecated Use {@link OnNoiseFilterToggled}. */
  public onNoiseFilterToggled(enabled: boolean): void {
    return this.OnNoiseFilterToggled(enabled);
  }
  /** Toggles camera background blur. */
  public OnBackgroundBlurToggled(enabled: boolean): void {
    void this.controller.SetBackgroundEffect(enabled ? { Kind: 'blur', Radius: 12 } : { Kind: 'none' });
  }

  /** @deprecated Use {@link OnBackgroundBlurToggled}. */
  public onBackgroundBlurToggled(enabled: boolean): void {
    return this.OnBackgroundBlurToggled(enabled);
  }
  /** Pins/unpins a participant to the spotlight (toggles off if already pinned): a move to the spotlight and back. */
  public OnTogglePin(identity: string): void {
    this.MoveTile(identity, this.PinnedIdentity === identity ? ROOM_STRIP : 'stage');
  }

  /**
   * Moves a participant's tile: to the spotlight (`stage`), back among the others (`tab`, the filmstrip or the grid), or
   * into a picture-in-picture box (`pip`), and tells the host ({@link TileMovesChange}). One participant holds the
   * spotlight: a newer move there sends the last one back. The grid has no spotlight, so a move there switches the room
   * to the Active speaker layout. Moving to the spotlight needs {@link EnablePinning}.
   */
  public MoveTile(identity: string, placement: MediaPlacement): void {
    if (!TILE_PLACEMENTS.includes(placement) || (placement === 'stage' && !this.EnablePinning)) {
      return;
    }
    this.recordTileMove(identity, placement);
    this.TileMovesChange.emit(this.tileMoves);
    if (placement === 'stage' && this.Layout === 'grid') {
      this.OnSelectLayout('spotlight');
    }
  }

  /** The user moved or resized a picture-in-picture box: keep it, and tell the host ({@link PipRectsChange}). */
  public OnPipRectChange(change: MediaStagePipRectChange): void {
    this.PipRects = RecordPipRect(this.PipRects, change.Key, change.Rect);
    this.PipRectsChange.emit(this.PipRects);
  }

  /**
   * Where a participant's tile may go from where it shows, for its "Move to…" menu, or `null` for no menu. The participant
   * the call put in the spotlight may be pinned there or boxed, but not sent to the strip, where the call would not keep
   * them while they speak. Without pinning the spotlight is not offered. The screen-share pane has no menu, and a
   * picture-in-picture box has its menu on its bar ({@link PipMoves}).
   */
  public TileMovesFor(identity: string, place: LiveKitTilePlace): readonly MediaPlacement[] | null {
    if (place === 'split-share' || place === 'pip') {
      return null;
    }
    const callsPick = place === 'spotlight' && this.PinnedIdentity !== identity;
    if (this.EnablePinning) {
      return callsPick ? CALLS_PICK_MOVES : TILE_PLACEMENTS;
    }
    return callsPick ? UNPINNED_CALLS_PICK_MOVES : UNPINNED_TILE_MOVES;
  }

  /** Where a picture-in-picture box's participant may go, for the "Move to…" menu on its bar. */
  public get PipMoves(): readonly MediaPlacement[] {
    return this.EnablePinning ? TILE_PLACEMENTS : UNPINNED_TILE_MOVES;
  }

  /** The participants the user moved into picture-in-picture boxes, for `mj-media-stage`, keyed by identity. */
  public get PipSurfaces(): readonly MediaStageSurface[] {
    return this.stage.PipSurfaces;
  }

  /** The participant in a picture-in-picture box, by the box's key (their identity). */
  public PipParticipant(identity: string): LiveKitParticipantView {
    return this.stage.ViewOf(identity);
  }

  /** Where a participant's tile is, for its "Move to…" menu: the spotlight when the user put it there, else the strip. */
  public TilePlacementOf(identity: string): MediaPlacement {
    return this.PinnedIdentity === identity ? 'stage' : ROOM_STRIP;
  }

  /** What the "Move to…" menu calls the room's places: the strip is the gallery in Gallery, else the filmstrip. */
  public get TileMoveLabels(): Partial<Readonly<Record<MediaPlacement, string>>> {
    return this.Layout === 'grid' ? GALLERY_LABELS : FILMSTRIP_LABELS;
  }

  /**
   * "Reset layout": every tile goes back where the call places it, so the pin and the boxes are cleared, every box's
   * position is forgotten, and a hidden self-view shows again, as the realtime call's reset brings back a hidden camera
   * box. The host hears all three, the self-view's on every reset, hidden or not.
   */
  public OnResetLayout(): void {
    this.tileMoves = [];
    this.PipRects = new Map();
    this.TileMovesChange.emit(this.tileMoves);
    this.PipRectsChange.emit(this.PipRects);
    this.OnShowSelfView();
  }

  /**
   * Records a tile's move, replacing its earlier one. A move to the spotlight also sends the last pin back to the strip,
   * so a later unpin gives the spotlight back to the call, not to an earlier pin.
   */
  private recordTileMove(identity: string, placement: MediaPlacement): void {
    const kept = placement === 'stage' ? WithoutStageMoves(this.tileMoves) : this.tileMoves;
    this.tileMoves = RecordPlacementMove(kept, { SurfaceKey: ParticipantTileKey(identity), Placement: placement });
  }

  /** @deprecated Use {@link OnTogglePin}. */
  public onTogglePin(identity: string): void {
    return this.OnTogglePin(identity);
  }
  /** Toggles the layout popover (layouts, plus the gallery's view options). */
  public OnToggleLayoutMenu(): void {
    this.DispatchOverlay({ Type: 'TogglePopover', Popover: 'layout' });
  }

  /** @deprecated Use {@link OnToggleLayoutMenu}. */
  public onToggleLayoutMenu(): void {
    return this.OnToggleLayoutMenu();
  }
  /** Selects a layout and emits {@link LayoutChange}. */
  public OnSelectLayout(layout: LiveKitRoomLayout): void {
    this.Layout = layout;
    this.LayoutMenuOpen = false;
    this.LayoutChange.emit(layout);
  }

  /** @deprecated Use {@link OnSelectLayout}. */
  public onSelectLayout(layout: LiveKitRoomLayout): void {
    return this.OnSelectLayout(layout);
  }
  /** Toggles recording intent (the host performs the actual server-side egress call). */
  public OnToggleRecording(): void {
    this.ToggleRecording.emit();
  }

  /** @deprecated Use {@link OnToggleRecording}. */
  public onToggleRecording(): void {
    return this.OnToggleRecording();
  }
  /** Toggles the whiteboard Studio stage mode; opening it requests a late-joiner sync via `mj.whiteboard.syncReq`. */
  public OnToggleWhiteboard(): void {
    this.WhiteboardActive = !this.WhiteboardActive;
  }

  /** Toggles the local participant's raised hand (`H` shortcut or control bar) via chronological FIFO queue. */
  public OnToggleHandRaise(): void {
    this.LocalHandRaised = !this.LocalHandRaised;
    this.HandRaiseToggled.emit(this.LocalHandRaised);
    if (this.LocalHandRaised && this.controller.RaiseHand) {
      void this.controller.RaiseHand();
      return;
    }
    if (!this.LocalHandRaised && this.controller.LowerHand) {
      void this.controller.LowerHand(this.State.Local?.Identity);
      return;
    }
    const local = this.State.Local;
    if (local) {
      const payload = JSON.stringify({
        participantId: local.Identity,
        displayName: local.DisplayName,
        raised: this.LocalHandRaised,
        raisedAt: Date.now(),
      });
      void this.controller.SendData(payload, LIVEKIT_HAND_RAISED_TOPIC);
    }
  }

  /** Chronological FIFO raised-hand entries for the Participants panel and control badge. */
  public get RaisedHandsQueue(): LiveKitRaisedHandEntry[] {
    return SortRaisedHandsFIFO(this.State.RaisedHands ?? []);
  }

  /** Host or participant lowers a single raised hand from the FIFO queue. */
  public OnLowerHand(identity: string): void {
    if (this.State.Local?.Identity === identity) {
      this.LocalHandRaised = false;
    }
    void this.controller.LowerHand?.(identity);
    this.HandLowered.emit(identity);
  }

  /** Host clears every entry in the FIFO raise-hand queue. */
  public OnLowerAllHands(): void {
    this.LocalHandRaised = false;
    void this.controller.LowerAllHands?.();
    this.AllHandsLowered.emit();
  }

  /** Broadcasts an ephemeral emoji burst over `mj.reaction` and renders it locally. */
  public OnSendReaction(emoji: string): void {
    void this.controller.SendReaction?.(emoji);
    this.ReactionSent.emit(emoji);
    const localIdentity = this.State.Local?.Identity ?? 'local';
    this.pushFloatingReaction({
      Kind: 'mj.reaction',
      EventId: `${localIdentity}-${Date.now()}`,
      Emoji: emoji,
      SenderIdentity: localIdentity,
      SenderDisplayName: this.DisplayName ?? this.State.Local?.DisplayName ?? localIdentity,
      SentAt: Date.now(),
    });
  }

  /** Requests starting or stopping server-backed live captions. */
  public OnToggleCaptions(enabled: boolean): void {
    this.CaptionsEnabled = enabled;
    if (enabled) {
      this.CaptionsOpen = true;
    }
    this.CaptionsToggled.emit(enabled);
    this.cdr.markForCheck();
  }

  /** Hydrates or replaces chat history from persisted DB records. */
  public SetArchivedChatMessages(messages: LiveKitChatMessage[]): void {
    const byKey = new Map<string, LiveKitChatMessage>();
    for (const msg of [...messages, ...this.ChatMessages]) {
      // IDs compare case-insensitively: SQL Server returns UUIDs upper-case, PostgreSQL and the browser lower-case.
      const key = msg.ID?.toLowerCase() ?? `${msg.SenderIdentity ?? msg.Sender}:${msg.Timestamp}:${msg.Text}`;
      const prev = byKey.get(key);
      byKey.set(key, prev ? { ...prev, ...msg } : msg);
    }
    this.ChatMessages = Array.from(byKey.values()).sort((a, b) => a.Timestamp - b.Timestamp);
    this.cdr.markForCheck();
  }

  /**
   * Replaces the optimistic message appended by {@link OnSendComposedChat} (client ID `clientMessageId`) with its
   * persisted record, in place, so the message renders once. When the optimistic entry is gone, or the persisted ID is
   * already present (archive hydration or an echo raced the save), the saved record is merged without duplicating it.
   */
  public ReconcileSentChatMessage(clientMessageId: string, saved: LiveKitChatMessage): void {
    const savedId = saved.ID?.toLowerCase();
    const clientId = clientMessageId.toLowerCase();
    const optimistic = this.ChatMessages.find((m) => m.ID?.toLowerCase() === clientId);
    const alreadySaved = savedId != null && this.ChatMessages.some((m) => m.ID?.toLowerCase() === savedId);
    if (optimistic && !alreadySaved) {
      this.ChatMessages = this.ChatMessages.map((m) => (m === optimistic ? { ...optimistic, ...saved, NotSent: optimistic.NotSent } : m));
    } else {
      const withoutOptimistic = this.ChatMessages.filter((m) => m !== optimistic);
      this.ChatMessages = savedId
        ? withoutOptimistic.map((m) => (m.ID?.toLowerCase() === savedId ? { ...m, ...saved } : m))
        : withoutOptimistic;
      if (!alreadySaved) {
        this.ChatMessages = [...this.ChatMessages, saved].sort((a, b) => a.Timestamp - b.Timestamp);
      }
    }
    this.cdr.markForCheck();
  }

  /** Sends a composed public/DM/reply/file chat message over `mj.chat` Text Streams (plus DB via `ChatComposed`). */
  public OnSendComposedChat(req: LiveKitChatComposeRequest): void {
    const trimmed = req.Text.trim();
    const attachments = req.Attachments ?? [];
    if (!trimmed && attachments.length === 0) {
      return;
    }
    const id = typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
      ? crypto.randomUUID()
      : `msg-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    const localIdentity = this.State.Local?.Identity;
    const message: LiveKitChatMessage = {
      ID: id,
      Sender: this.DisplayName ?? this.State.Local?.DisplayName ?? 'You',
      SenderIdentity: localIdentity,
      Text: trimmed || `Shared ${attachments.length} file(s)`,
      Timestamp: Date.now(),
      IsLocal: true,
      Scope: req.Scope,
      RecipientIdentity: req.RecipientIdentity,
      ParentMessageID: req.ParentMessageID,
      Attachments: attachments,
      Reactions: [],
    };
    this.ChatMessages = [...this.ChatMessages, message];
    this.sentChatMessageIds.add(id.toLowerCase());
    this.cdr.markForCheck();
    this.ChatComposed.emit({ ...req, ClientMessageID: id });

    // Broadcast non-DM chat over chunk-free LiveKit Text Streams; target DM explicitly when recipient identity is set
    const wirePayload = JSON.stringify({
      Kind: 'mj.chat',
      ID: id,
      Scope: req.Scope,
      RecipientIdentity: req.RecipientIdentity,
      ParentMessageID: req.ParentMessageID,
      Text: message.Text,
      Attachments: attachments,
    });
    const destinationIdentities = req.Scope === 'DM' && req.RecipientIdentity ? [req.RecipientIdentity] : undefined;
    const isSimplePublicText = (!req.Scope || req.Scope === 'Everyone') && !req.ParentMessageID && attachments.length === 0;
    if (!isSimplePublicText && typeof this.controller.SendText === 'function') {
      void this.controller
        .SendText(wirePayload, {
          Topic: LIVEKIT_CHAT_TOPIC,
          DestinationIdentities: destinationIdentities,
        })
        .then((sent: boolean) => {
          this.runInZone(() => {
            if (sent) {
              this.ChatMessage.emit(message);
            } else if (req.Scope !== 'DM') {
              this.markChatMessageNotSent(message);
            }
          });
        });
    } else if (req.Scope !== 'DM') {
      void this.sendChatMessage(message);
    }
  }

  /** Emits a message reaction toggle upward for persistent DB storage. */
  public OnChatReact(evt: { Message: LiveKitChatMessage; Emoji: string }): void {
    this.ChatReact.emit(evt);
  }

  /** Sends an ephemeral image/document byte stream over `mj.vision.attachment` to the room's AI agents. */
  public OnUploadVisionAttachment(file: File): void {
    this.VisionAttachmentUploaded.emit(file);
    void this.controller.SendVisionAttachment?.(file, { FileName: file.name, MimeType: file.type });
  }

  /** Opens or collapses the WebRTC diagnostics drawer and starts/stops live stats polling. */
  public OnDiagnosticsExpandedChange(expanded: boolean): void {
    this.DiagnosticsOpen = expanded;
    if (expanded) {
      void this.RefreshConnectionStats();
      this.startDiagnosticsPolling();
    } else {
      this.stopDiagnosticsPolling();
    }
  }

  /** Samples WebRTC connection stats from the controller immediately. */
  public async RefreshConnectionStats(): Promise<void> {
    const stats = await this.controller.GetConnectionStats();
    this.runInZone(() => {
      this.ConnectionStats = stats;
    });
  }

  /** Dismisses the BT/USB hot-swap recovery toast notification. */
  public OnDismissHotSwapToast(): void {
    this.HotSwapToast = null;
    if (this.hotSwapToastTimer) {
      clearTimeout(this.hotSwapToastTimer);
      this.hotSwapToastTimer = null;
    }
  }

  /** Dismisses the local muted-speech RMS alert banner. */
  public OnDismissMutedSpeechAlert(): void {
    this.controller.DismissMutedSpeechAlert?.();
  }

  /**
   * Toggles the keyboard shortcuts overlay (`?`). It is one more coordinated surface: opening it closes the open
   * drawer, popover (including the Share menu) or modal, and opening any of those closes it.
   */
  public OnToggleShortcutsHelp(): void {
    const opening = !this.ShortcutHelpOpen;
    if (opening) {
      this.controlBar?.CloseShareMenu();
      this.DispatchOverlay({ Type: 'CloseAll' });
    }
    this.ShortcutHelpOpen = opening;
    this.cdr.markForCheck();
  }

  /** The dock's Share menu opened: it is the active popover (closing the shortcuts overlay and any other surface). */
  public OnShareMenuOpened(): void {
    this.ShortcutHelpOpen = false;
    this.DispatchOverlay({ Type: 'OpenPopover', Popover: 'share' });
  }

  /** The dock's Share menu closed. */
  public OnShareMenuClosed(): void {
    if (this.overlay.ActivePopover === 'share') {
      this.DispatchOverlay({ Type: 'ClosePopover' });
    }
  }

  /** Handles focus-guarded meeting keyboard shortcuts (`M`, `V`, hold-`Space` PTT, `H`, `S`, `C`, `?`). */
  @HostListener('window:keydown', ['$event'])
  public OnWindowKeyDown(event: KeyboardEvent): void {
    if (!this.CanHandleWindowShortcuts()) {
      // Hidden or background: never act on keys typed elsewhere, and never leave push-to-talk open.
      this.ReleasePushToTalk();
      return;
    }
    if (event.defaultPrevented) {
      return; // a control, dialog or overlay already handled this key
    }
    if (event.key === 'Escape' && this.handleEscape()) {
      return;
    }
    if (!this.EnableShortcuts) {
      return;
    }
    // Only keys aimed at the page or at this room's surface — never a focused button, link, field or foreign overlay.
    const action = ResolveMeetingShortcut(event, this.hostElement);
    if (!action) {
      return;
    }
    if (action === 'push-to-talk') {
      this.handlePushToTalkKeyDown(event);
      return;
    }
    event.preventDefault();
    this.executeShortcutAction(action);
  }

  /** Releases hold-`Space` push-to-talk when `Space` is released. */
  @HostListener('window:keyup', ['$event'])
  public OnWindowKeyUp(event: KeyboardEvent): void {
    if (!this.CanHandleWindowShortcuts() || event.code === 'Space' || event.key === ' ') {
      this.ReleasePushToTalk();
    }
  }

  /** Releases hold-`Space` push-to-talk if the window loses focus so the microphone does not stay open. */
  @HostListener('window:blur')
  public OnWindowBlur(): void {
    this.ReleasePushToTalk();
  }

  /** Releases push-to-talk when the browser tab is hidden (switching tabs never leaves the microphone open). */
  @HostListener('document:visibilitychange')
  public OnDocumentVisibilityChange(): void {
    if (typeof document !== 'undefined' && document.visibilityState === 'hidden') {
      this.ReleasePushToTalk();
    }
  }

  /** Ends an in-flight hold-`Space` push-to-talk (no-op when none is active). */
  public ReleasePushToTalk(): void {
    if (this.PushToTalkActive) {
      this.releasePushToTalk();
    }
  }

  /**
   * Whether window-level shortcuts may act: the host says the room is in the foreground (`ShortcutsActive`) and the
   * room is actually rendered (no `display: none` / `visibility: hidden` on it or an ancestor, and still attached).
   */
  public CanHandleWindowShortcuts(): boolean {
    return this._shortcutsActive && IsElementRendered(this.hostElement);
  }

  /**
   * Escape closes the top-most layer only: the shortcuts overlay, then (through the coordinator) a modal, a popover,
   * and last the drawer. Returns whether anything closed.
   */
  private handleEscape(): boolean {
    if (this.ShortcutHelpOpen) {
      this.ShortcutHelpOpen = false;
      this.cdr.markForCheck();
      return true;
    }
    if (!HasOpenMeetOverlay(this.overlay)) {
      return false;
    }
    this.DispatchOverlay({ Type: 'Escape' });
    return true;
  }

  private executeShortcutAction(action: 'toggle-mic' | 'toggle-camera' | 'toggle-hand' | 'toggle-screen-share' | 'toggle-chat' | 'toggle-help'): void {
    switch (action) {
      case 'toggle-mic':
        this.OnToggleMicrophone();
        break;
      case 'toggle-camera':
        this.OnToggleCamera();
        break;
      case 'toggle-hand':
        this.OnToggleHandRaise();
        break;
      case 'toggle-screen-share':
        this.OnToggleScreenShare();
        break;
      case 'toggle-chat':
        if (this.ShowChat) {
          this.OnToggleChat();
        }
        break;
      case 'toggle-help':
        this.OnToggleShortcutsHelp();
        break;
    }
    this.cdr.markForCheck();
  }

  private handlePushToTalkKeyDown(event: KeyboardEvent): void {
    if (event.repeat || !this.IsConnected || this.State.LocalMedia.MicrophoneEnabled) {
      return;
    }
    event.preventDefault();
    this.PushToTalkActive = true;
    void this.controller.SetMicrophoneEnabled(true);
    this.cdr.markForCheck();
  }

  private releasePushToTalk(): void {
    this.PushToTalkActive = false;
    void this.controller.SetMicrophoneEnabled(false);
    this.cdr.markForCheck();
  }

  private startDiagnosticsPolling(): void {
    this.stopDiagnosticsPolling();
    this.diagnosticsPollTimer = setInterval(() => {
      if (this.DiagnosticsOpen && this.IsConnected) {
        void this.RefreshConnectionStats();
      }
    }, LiveKitRoomComponent.DIAGNOSTICS_POLL_INTERVAL_MS);
  }

  private stopDiagnosticsPolling(): void {
    if (this.diagnosticsPollTimer) {
      clearInterval(this.diagnosticsPollTimer);
      this.diagnosticsPollTimer = null;
    }
  }

  /** @deprecated Use {@link OnToggleWhiteboard}. */
  public onToggleWhiteboard(): void {
    return this.OnToggleWhiteboard();
  }
  /** Broadcasts a full whiteboard snapshot without manual chunking over `mj.whiteboard` Text Streams. */
  public OnWhiteboardChanged(json: string): void {
    this.lastWhiteboardSnapshot = json;
    this.WhiteboardDirty.emit(json);
    if (this.controller.SendWhiteboardSnapshot) {
      void this.controller.SendWhiteboardSnapshot(json);
    } else {
      void this.controller.SendData(json, LIVEKIT_WHITEBOARD_TOPIC);
    }
  }

  /** @deprecated Use {@link OnWhiteboardChanged}. */
  public onWhiteboardChanged(json: string): void {
    return this.OnWhiteboardChanged(json);
  }

  /** Begins dragging the split-view divider. */
  public OnSplitDragStart(event: PointerEvent): void {
    this.splitDragging = true;
    (event.target as HTMLElement).setPointerCapture?.(event.pointerId);
    event.preventDefault();
  }

  /** @deprecated Use {@link OnSplitDragStart}. */
  public onSplitDragStart(event: PointerEvent): void {
    return this.OnSplitDragStart(event);
  }
  /** Updates the split ratio while dragging the divider, clamped to 20–80%. */
  public OnSplitDragMove(event: PointerEvent, container: HTMLElement): void {
    if (!this.splitDragging) {
      return;
    }
    const rect = container.getBoundingClientRect();
    const ratio = (event.clientX - rect.left) / rect.width;
    this.SplitRatio = Math.max(0.2, Math.min(0.8, ratio));
  }

  /** @deprecated Use {@link OnSplitDragMove}. */
  public onSplitDragMove(event: PointerEvent, container: HTMLElement): void {
    return this.OnSplitDragMove(event, container);
  }
  /** Ends the split-view drag. */
  public OnSplitDragEnd(): void {
    this.splitDragging = false;
  }

  /** @deprecated Use {@link OnSplitDragEnd}. */
  public onSplitDragEnd(): void {
    return this.OnSplitDragEnd();
  }
  /**
   * Sends a chat message on the chat topic and shows it in the chat at once. Once it has gone out it is reported on
   * {@link ChatMessage}; one that does not go out is marked not sent ({@link LiveKitChatMessage.NotSent}), with a Retry
   * ({@link OnRetryChat}).
   */
  public OnSendChat(text: string): void {
    const message: LiveKitChatMessage = {
      Sender: this.DisplayName ?? 'You',
      SenderIdentity: this.State.Local?.Identity,
      Text: text,
      Timestamp: Date.now(),
      IsLocal: true,
    };
    this.ChatMessages = [...this.ChatMessages, message];
    this.cdr.markForCheck();
    void this.sendChatMessage(message);
  }

  /**
   * Sends a message marked not sent again, from its Retry: the marked message goes, and the text is sent as a new
   * message at the end of the chat, where the others will see it. Does nothing for a message that is not marked not
   * sent or is no longer in the chat.
   */
  public OnRetryChat(message: LiveKitChatMessage): void {
    if (!message.NotSent || !this.ChatMessages.includes(message)) {
      return;
    }
    this.ChatMessages = this.ChatMessages.filter((m) => m !== message);
    this.OnSendChat(message.Text);
  }

  /** @deprecated Use {@link OnSendChat}. */
  public onSendChat(text: string): void {
    return this.OnSendChat(text);
  }

  // ── Layout helpers (template-bound) ─────────────────────────────────────────────

  /** The participants to render on the stage (local included unless the host or the user turned the self-view off). */
  public get DisplayParticipants(): LiveKitParticipantView[] {
    const stage = this.stage;
    return stage.Shown.map((p) => stage.ViewOf(p.Identity));
  }

  /** Resolved paginated & speaker-bubbled gallery state for `Layout === 'grid'`. */
  public get GalleryResult(): GallerySortResult<LiveKitParticipantView> {
    return SortAndPaginateGalleryTiles({
      Participants: this.DisplayParticipants,
      ActiveSpeakerIdentities: this.State.ActiveSpeakerIdentities,
      LastSpokeAtByIdentity: this.State.LastSpokeAtByIdentity,
      HostSpotlightIdentity: this.State.HostSpotlightIdentity ?? null,
      LocalPinnedIdentity: this.PinnedIdentity,
      HideSelfView: !this.ShowSelfView || this.SelfViewHidden,
      HideNonVideo: this.HideNonVideo,
      PageSize: this.GalleryPageSize,
      PageIndex: this.GalleryPageIndex,
    });
  }

  /** Participants visible on the current paginated gallery page. */
  public get PaginatedGridParticipants(): LiveKitParticipantView[] {
    const displayed = this.DisplayParticipants;
    const spotlightActive = Boolean(this.State.HostSpotlightIdentity ?? this.PinnedIdentity);
    if (
      displayed.length <= this.GalleryPageSize &&
      !this.HideNonVideo &&
      !spotlightActive &&
      this.GalleryPageIndex === 0
    ) {
      return displayed;
    }
    return this.GalleryResult.PageItems;
  }

  /** Updates gallery page size (`9 | 16 | 25`) and resets to page 0. */
  public OnGalleryPageSizeChange(size: GalleryPageSize): void {
    this.GalleryPageSize = size;
    this.GalleryPageIndex = 0;
    this.GalleryPageSizeChange.emit(size);
    this.GalleryPageIndexChange.emit(0);
    this.cdr.markForCheck();
  }

  /** Navigates to the previous gallery page. */
  public OnGalleryPrevPage(): void {
    const res = this.GalleryResult;
    if (!res.HasPrev) {
      return;
    }
    this.GalleryPageIndex = res.PageIndex - 1;
    this.GalleryPageIndexChange.emit(this.GalleryPageIndex);
    this.cdr.markForCheck();
  }

  /** Navigates to the next gallery page. */
  public OnGalleryNextPage(): void {
    const res = this.GalleryResult;
    if (!res.HasNext) {
      return;
    }
    this.GalleryPageIndex = res.PageIndex + 1;
    this.GalleryPageIndexChange.emit(this.GalleryPageIndex);
    this.cdr.markForCheck();
  }

  /** Toggles Hide Non-Video gallery filter and resets to page 0. */
  public OnToggleHideNonVideo(): void {
    this.HideNonVideo = !this.HideNonVideo;
    this.GalleryPageIndex = 0;
    this.HideNonVideoChange.emit(this.HideNonVideo);
    this.GalleryPageIndexChange.emit(0);
    this.cdr.markForCheck();
  }

  /** Sets or clears Host Spotlight via `mj.roomState` when permitted. */
  public async OnSetHostSpotlight(identity: string | null): Promise<void> {
    if (!this.IsHost) {
      return;
    }
    await this.controller.SetHostSpotlight?.(identity);
    this.HostSpotlightChange.emit(identity);
    this.cdr.markForCheck();
  }

  /** Whether the "Self-view hidden" chip shows: the host allows a self-view and the user hid theirs. */
  public get ShowSelfViewChip(): boolean {
    return this.ShowSelfView && this.SelfViewHidden && this.State.Local !== undefined;
  }

  /** The user's own screen share as a video source, while they share. */
  public get LocalScreenSource(): MediaVideoSource | null {
    const local = this.State.Local;
    return local ? (this.MediaParticipantFor(local).Video.screen ?? null) : null;
  }

  /** All participants (local + remote) for the roster panel. */
  public get AllParticipants(): LiveKitParticipantView[] {
    return SelectAllParticipants(this.State);
  }

  /** The participant featured in spotlight layout (pinned → active speaker → agent → first remote → local). */
  public get SpotlightParticipant(): LiveKitParticipantView | null {
    const stage = this.stage;
    const identity = StageParticipantIdentity(stage.Layout.Stage);
    return identity ? stage.ViewOf(identity) : null;
  }

  /**
   * The agent participant whose name/state the agent indicator shows. In a MULTI-agent room this prefers the
   * agent that is currently speaking (so the indicator reads e.g. "Marketing Agent · speaking", not whichever
   * agent merely joined first), falling back to the first agent when none is speaking.
   */
  public get AgentParticipant(): LiveKitParticipantView | null {
    const agents = this.agents;
    return agents.find((p) => p.IsSpeaking) ?? agents[0] ?? null;
  }

  /**
   * The number of agents in the room. The agent-vision words (the tiles' chips, the self-view and the "Let the agent see
   * me" control) are plural only when there is more than one.
   */
  public get AgentCount(): number {
    return this.agents.length;
  }

  /** The room's agents (participants whose role is `'agent'`). */
  private get agents(): LiveKitParticipantView[] {
    return this.State.Remote.filter((p) => p.Role === 'agent');
  }

  /** The participant currently sharing their screen (for split view), if any. */
  public get ScreenShareParticipant(): LiveKitParticipantView | null {
    const stage = this.stage;
    return stage.Sharer ? stage.ViewOf(stage.Sharer.Identity) : null;
  }

  /** The "speaker" pane participant for split view (active speaker → agent → first remote → local). */
  public get SplitSpeakerParticipant(): LiveKitParticipantView | null {
    const stage = this.stage;
    return stage.SplitSpeaker ? stage.ViewOf(stage.SplitSpeaker.Identity) : null;
  }

  /** The agent's visual state: an explicit data-channel signal wins, else derived from speaking activity. */
  public get AgentState(): LiveKitAgentVisualState {
    return DeriveAgentState(this.State, this.agentStateSignal);
  }

  /** The non-spotlight participants for the spotlight-layout filmstrip. */
  public get FilmstripParticipants(): LiveKitParticipantView[] {
    const stage = this.stage;
    return stage.Layout.Others.map((p) => stage.ViewOf(p.Identity));
  }

  /**
   * The room laid out by the shared media stage (`LayoutMediaStage`), as the realtime call is: the spotlight and
   * the participants beside it, with what split view and the grid show. Each participant's tile is a surface the
   * user can move; a move to the spotlight counts only while pinning is on. Worked out once per room state, set of
   * moves, pinning and self-view setting.
   */
  private get stage(): RoomStage {
    const moves = this.tileMoves;
    const pinning = this.EnablePinning;
    const showSelf = this.ShowSelfView && !this.SelfViewHidden;
    const memo = this.stageMemo;
    if (memo && memo.State === this.State && memo.Moves === moves && memo.Pinning === pinning && memo.ShowSelf === showSelf) {
      return memo.Stage;
    }
    const counted = pinning ? moves : WithoutStageMoves(moves);
    const stage = layOutRoom(this.State, (view) => this.MediaParticipantFor(view), counted, showSelf);
    this.stageMemo = { State: this.State, Moves: moves, Pinning: pinning, ShowSelf: showSelf, Stage: stage };
    return stage;
  }

  /** The last {@link stage}, and what it was worked out from. */
  private stageMemo: {
    State: LiveKitRoomState;
    Moves: readonly MediaPlacementMove[];
    Pinning: boolean;
    ShowSelf: boolean;
    Stage: RoomStage;
  } | null = null;

  /** Whether the room is connected. */
  public get IsConnected(): boolean {
    return this.State.Status === 'connected';
  }

  /** Whether the bar offers the "Let the agent see me" switch: the host allows it, and an agent in the room watches. */
  public get ShowAgentVisionControl(): boolean {
    return this.EnableAgentVisionControl && this.State.AgentWatching === true;
  }

  /** Whether the connection overlay should be visible. */
  public get ShowOverlay(): boolean {
    return this.ShowConnectionOverlay && this.State.Status !== 'connected';
  }

  /** Per-tile avatar URL for a participant (agent gets the configured agent avatar). */
  public AvatarFor(p: LiveKitParticipantView): string | null {
    return p.Role === 'agent' ? this.AgentAvatarUrl : null;
  }

  /** @deprecated Use {@link AvatarFor}. */
  public avatarFor(p: LiveKitParticipantView): string | null {
    return this.AvatarFor(p);
  }

  /** A participant as the tiles render it: the same view always gives the same participant, so a tile never reattaches. */
  public MediaParticipantFor(p: LiveKitParticipantView): MediaParticipant {
    return ToMediaParticipant(p);
  }

  // ── MJ Meet 2.0 chrome helpers (template-bound) ────────────────────────────────────

  /** The title the top bar shows: the host's title, else the room's name. */
  public get MeetingTitle(): string {
    return this.Title || this.State.RoomName || 'Live Room';
  }

  /** Whether the right drawer is open on a tab this room offers. */
  public get DrawerOpen(): boolean {
    switch (this.overlay.ActiveDrawer) {
      case 'memory':
        return this.ShowMemoryDrawerTab;
      case 'people':
        return this.ShowParticipantsPanel;
      case 'chat':
        return this.ShowChat;
      default:
        return false;
    }
  }

  /** The open drawer's heading. */
  public get DrawerTitle(): string {
    switch (this.overlay.ActiveDrawer) {
      case 'memory':
        return 'Meeting Memory';
      case 'people':
        return 'People & AI';
      default:
        return 'Chat';
    }
  }

  /** Whether the AI Memory tab shows its built-in empty state (the host projected no memory content). */
  public get ShowMemoryEmptyState(): boolean {
    return !this.HasMemoryContent && !this.memoryContent;
  }

  /**
   * Whether the permanent gallery toolbar shows: only in the grid of a larger room (more than
   * {@link SMALL_ROOM_MAX_PARTICIPANTS} people) or when the gallery has more than one page. Smaller rooms find the same
   * view options in the dock's layout popover, so the stage keeps its height.
   */
  public get ShowGalleryToolbar(): boolean {
    if (!this.EnableGalleryToolbar || this.Layout !== 'grid' || this.AllParticipants.length === 0) {
      return false;
    }
    return this.AllParticipants.length > LiveKitRoomComponent.SMALL_ROOM_MAX_PARTICIPANTS || this.GalleryResult.TotalPages > 1;
  }

  /** Whether the layout popover carries the gallery's view options (gallery size, self-view, non-video filter). */
  public get ShowGalleryOptionsInPopover(): boolean {
    return this.EnableGalleryToolbar && this.Layout === 'grid' && !this.ShowGalleryToolbar;
  }

  /** Whether the dock offers its layout button: the layout switcher, or the gallery's view options. */
  public get ShowLayoutButton(): boolean {
    return this.EnableLayoutSwitcher || this.ShowGalleryOptionsInPopover;
  }

  /** Whether the room has an agent to show the top bar's AI presence pill for. */
  public get ShowAgentPresencePill(): boolean {
    return this.AgentParticipant !== null;
  }

  /** The top bar's AI presence pill: `<Agent> · <status>` plus ` · N proposals` while any wait for approval. */
  public get AgentPresencePillText(): string {
    const agent = this.AgentParticipant;
    if (!agent) {
      return '';
    }
    const status = this.AgentPresenceLabel || this.AgentPresenceStatusFor(agent);
    const proposals = this.MemoryProposalCount > 0
      ? ` · ${this.MemoryProposalCount} proposal${this.MemoryProposalCount === 1 ? '' : 's'}`
      : '';
    return `${agent.DisplayName} · ${status}${proposals}`;
  }

  /** Whether the host has paused the agent with this identity (identities compare case-insensitively). */
  public IsAgentPaused(identity: string): boolean {
    const wanted = identity.trim().toLowerCase();
    return this.PausedAgentIdentities.some((id) => id.trim().toLowerCase() === wanted);
  }

  /** The host-supplied behavior mode for an agent identity (exact key first, then case-insensitive). */
  private agentBehaviorModeFor(identity: string): MeetAgentBehaviorMode | undefined {
    const exact = this.AgentBehaviorModes[identity];
    if (exact) {
      return exact;
    }
    const wanted = identity.trim().toLowerCase();
    const key = Object.keys(this.AgentBehaviorModes).find((k) => k.trim().toLowerCase() === wanted);
    return key ? this.AgentBehaviorModes[key] : undefined;
  }

  /**
   * Whether this room plays an agent's voice muted: the user muted it, or it runs as a Silent Scribe (whose preset
   * mutes voice output). Only agents are ever muted here, and only in this user's room.
   */
  public IsAgentAudioMuted(p: LiveKitParticipantView): boolean {
    if (p.Role !== 'agent' && !p.Identity.toLowerCase().startsWith('agent-')) {
      return false;
    }
    if (this.IsAgentPaused(p.Identity)) {
      return true;
    }
    const mode = this.agentBehaviorModeFor(p.Identity);
    return Boolean(mode) && GetMeetAgentBehaviorPreset(mode).VoiceOutput === 'Muted';
  }

  /** An agent's live presence status for its AI tile and the top bar (`On Cue`, `Listening`, `Speaking`, `Paused`…). */
  public AgentPresenceStatusFor(p: LiveKitParticipantView): MeetAgentPresenceStatus {
    return ResolveMeetAgentPresenceStatus(this.agentBehaviorModeFor(p.Identity), this.IsAgentPaused(p.Identity), this.agentLiveState(p));
  }

  /** Whether a participant is shown as an AI presence tile. */
  public IsAgentTile(p: LiveKitParticipantView): boolean {
    return p.Role === 'agent';
  }

  /** A participant's initials, for the Studio filmstrip. */
  public InitialsFor(p: LiveKitParticipantView): string {
    const parts = (p.DisplayName || p.Identity).trim().split(/\s+/).filter(Boolean);
    if (parts.length === 0) {
      return '?';
    }
    return (parts[0][0] + (parts.length > 1 ? parts[parts.length - 1][0] : '')).toUpperCase();
  }

  /** A participant's one-word status in the Studio filmstrip. */
  public StudioStatusFor(p: LiveKitParticipantView): string {
    if (this.IsAgentTile(p)) {
      return this.AgentPresenceStatusFor(p);
    }
    if (p.IsSpeaking) {
      return 'Speaking';
    }
    if (p.IsScreenSharing) {
      return 'Sharing';
    }
    return p.HasAudio ? 'Viewing board' : 'Muted';
  }

  /** The raw live state of an agent for the presence status: its own speech, else the room's agent signal. */
  private agentLiveState(p: LiveKitParticipantView): string {
    if (p.IsSpeaking) {
      return 'speaking';
    }
    return this.AgentParticipant?.Identity === p.Identity ? this.AgentState : 'listening';
  }

  // ── overlay coordination internals ──────────────────────────────────────────────

  /** Applies host-set overlay inputs without echoing their `*Change` outputs, keeping the exclusion invariants. */
  private applyHostOverlay(changes: Partial<MeetOverlayCoordinatorState>): void {
    const previous = this.overlay;
    const next = CreateMeetOverlayState({ ...previous, ...changes });
    if (
      next.ActiveDrawer === previous.ActiveDrawer &&
      next.ActivePopover === previous.ActivePopover &&
      next.ActiveModal === previous.ActiveModal &&
      next.StageMode === previous.StageMode
    ) {
      return;
    }
    this.overlay = next;
    this.runOverlaySideEffects(previous, next);
    this.cdr.markForCheck();
  }

  /** Opens or closes one popover, leaving a different open popover alone when asked to close this one. */
  private setPopoverOpen(popover: Exclude<MeetPopover, 'none'>, open: boolean): void {
    if (open) {
      this.DispatchOverlay({ Type: 'OpenPopover', Popover: popover });
    } else if (this.overlay.ActivePopover === popover) {
      this.DispatchOverlay({ Type: 'ClosePopover' });
    }
  }

  /** What opening a layer does beyond showing it. */
  private runOverlaySideEffects(previous: MeetOverlayCoordinatorState, next: MeetOverlayCoordinatorState): void {
    if (HasOpenMeetOverlay(next)) {
      this.ShortcutHelpOpen = false; // one coordinated surface at a time
    }
    if (previous.ActivePopover === 'share' && next.ActivePopover !== 'share') {
      this.controlBar?.CloseShareMenu();
    }
    if (next.ActivePopover === 'devices' && previous.ActivePopover !== 'devices') {
      this.devicesLoading = this.loadDevices();
    }
    if (next.ActiveDrawer === 'chat') {
      this.UnreadChatCount = 0;
    }
    if (next.StageMode === 'whiteboard' && previous.StageMode !== 'whiteboard') {
      void this.controller.RequestWhiteboardSync?.();
    }
  }

  /** Emits the `*Change` output of each overlay part that changed. */
  private emitOverlayChanges(previous: MeetOverlayCoordinatorState, next: MeetOverlayCoordinatorState): void {
    if (next.ActiveDrawer !== previous.ActiveDrawer) {
      this.ActiveDrawerChange.emit(next.ActiveDrawer);
    }
    if (next.ActivePopover !== previous.ActivePopover) {
      this.ActivePopoverChange.emit(next.ActivePopover);
    }
    if (next.ActiveModal !== previous.ActiveModal) {
      this.ActiveModalChange.emit(next.ActiveModal);
    }
    if (next.StageMode !== previous.StageMode) {
      this.StageModeChange.emit(next.StageMode);
    }
  }

  // ── elapsed timer ───────────────────────────────────────────────────────────────

  /** Starts the top bar's elapsed timer when the room connects, and stops it when the room leaves `connected`. */
  private syncElapsedTimer(state: LiveKitRoomState): void {
    if (state.Status === 'connected') {
      this.connectedAt ??= Date.now();
      if (!this.elapsedTimer) {
        this.elapsedTimer = setInterval(() => this.runInZone(() => this.refreshElapsedLabel()), LiveKitRoomComponent.ELAPSED_TICK_MS);
      }
      this.refreshElapsedLabel();
    } else {
      this.stopElapsedTimer();
    }
  }

  /** Recomputes {@link ElapsedLabel} from {@link CallStartedAt}, else from when this room connected. */
  private refreshElapsedLabel(): void {
    const started = ParseMeetingDate(this.CallStartedAt)?.getTime() ?? this.connectedAt;
    this.ElapsedLabel = started == null ? '' : FormatMeetingElapsed(Math.max(0, Date.now() - started));
  }

  private stopElapsedTimer(): void {
    if (this.elapsedTimer) {
      clearInterval(this.elapsedTimer);
      this.elapsedTimer = null;
    }
  }

  // ── internals ────────────────────────────────────────────────────────────────────

  /** Connects automatically once initialized and both connection inputs are present. */
  private maybeAutoConnect(): void {
    if (this.initialized && this.AutoConnect && this.PreJoinComplete && this.serverUrl && this.token && this.State.Status === 'idle') {
      void this.Connect();
    }
  }

  /** Subscribes to the controller's event bus and re-surfaces every event as an `@Output`. */
  private wireControllerEvents(): void {
    const e = this.controller.Events;
    // Cancelable before-events — re-emit synchronously so host handlers can set Cancel before the action.
    this.unsubscribers.push(e.On('beforeConnect', (evt) => this.BeforeConnect.emit(evt)));
    this.unsubscribers.push(e.On('beforeDisconnect', (evt) => this.BeforeDisconnect.emit(evt)));
    this.unsubscribers.push(e.On('beforeMediaToggle', (evt) => this.BeforeMediaToggle.emit(evt)));
    this.unsubscribers.push(e.On('beforeSendData', (evt) => this.BeforeSendData.emit(evt)));
    this.unsubscribers.push(e.On('beforeDeviceSwitch', (evt) => this.BeforeDeviceSwitch.emit(evt)));
    // Notifications — wrapped in the Angular zone since LiveKit callbacks fire outside it.
    this.unsubscribers.push(e.On('stateChanged', (s) => this.applyState(s)));
    this.unsubscribers.push(e.On('connected', (evt) => this.runInZone(() => this.Connected.emit(evt.State))));
    this.unsubscribers.push(e.On('disconnected', (evt) => this.runInZone(() => this.Disconnected.emit(evt))));
    this.unsubscribers.push(e.On('reconnecting', () => this.runInZone(() => this.Reconnecting.emit())));
    this.unsubscribers.push(e.On('reconnected', (evt) => this.runInZone(() => this.Reconnected.emit(evt.State))));
    this.unsubscribers.push(e.On('participantJoined', (evt) => this.runInZone(() => this.ParticipantJoined.emit(evt))));
    this.unsubscribers.push(e.On('participantLeft', (evt) => this.runInZone(() => this.ParticipantLeft.emit(evt))));
    this.unsubscribers.push(e.On('activeSpeakersChanged', (evt) => this.runInZone(() => this.ActiveSpeakersChanged.emit(evt))));
    this.unsubscribers.push(e.On('localMediaChanged', (m) => this.runInZone(() => this.LocalMediaChanged.emit(m))));
    this.unsubscribers.push(e.On('dataReceived', (msg) => this.handleData(msg)));
    this.unsubscribers.push(e.On('deviceHotSwap', (evt) => this.handleDeviceHotSwap(evt)));
    this.unsubscribers.push(e.On('error', (err) => this.handleError(err)));
    if (this.controller.TextStreams$) {
      const textSub = this.controller.TextStreams$.subscribe((ev) => this.handleInboundTextStream(ev));
      this.unsubscribers.push(() => textSub.unsubscribe());
    }
    if (this.controller.Captions$) {
      const capSub = this.controller.Captions$.subscribe((seg) => {
        this.runInZone(() => {
          this.CaptionSegments = UpsertCaptionSegment(this.CaptionSegments, seg);
          if (this.ShowCaptions) {
            this.CaptionsOpen = true;
          }
        });
      });
      this.unsubscribers.push(() => capSub.unsubscribe());
    }
    if (this.controller.Reactions$) {
      const rxSub = this.controller.Reactions$.subscribe((rx) => {
        this.runInZone(() => this.pushFloatingReaction(rx));
      });
      this.unsubscribers.push(() => rxSub.unsubscribe());
    }
    this.unsubscribers.push(() => this.clearReactionTimers());
    this.wireSharePanels();
  }

  /**
   * Follows the panels of the page the Share menu offers under "This panel", and ends a share of a panel that goes away
   * (no frame comes from an element that is gone). A panel only out of sight keeps its share.
   */
  private wireSharePanels(): void {
    const panels = this.sharePanelRegistry
      .PanelsFor$(this.hostElement)
      .subscribe((list) => this.runInZone(() => (this.SharePanels = list)));
    const removed = this.sharePanelRegistry.Removed$.subscribe((key) => {
      if (key === this.sharedPanelKey) {
        this.sharedPanelKey = null;
        void this.controller.SetScreenShareEnabled(false);
      }
    });
    this.unsubscribers.push(
      () => panels.unsubscribe(),
      () => removed.unsubscribe()
    );
  }

  /** Applies a new state snapshot and triggers change detection in the Angular zone. A share that ended frees its panel. */
  private applyState(state: LiveKitRoomState): void {
    this.runInZone(() => {
      if (this.State.LocalMedia.ScreenShareEnabled && !state.LocalMedia.ScreenShareEnabled) {
        this.sharedPanelKey = null;
      }
      if (state.Status !== 'connected') {
        this.stopDiagnosticsPolling();
        if (this.PushToTalkActive) {
          this.PushToTalkActive = false;
        }
      }
      this.State = state;
      this.syncElapsedTimer(state);
      this.StateChanged.emit(state);
    });
  }

  private handleDeviceHotSwap(evt: LiveKitDeviceHotSwapEvent): void {
    this.runInZone(() => {
      this.HotSwapToast = evt.Message;
      this.DeviceHotSwap.emit(evt);
      if (this.hotSwapToastTimer) {
        clearTimeout(this.hotSwapToastTimer);
      }
      this.hotSwapToastTimer = setTimeout(() => {
        this.runInZone(() => {
          this.HotSwapToast = null;
        });
      }, LiveKitRoomComponent.HOTSWAP_TOAST_DURATION_MS);
      if (this.DeviceMenuOpen) {
        void this.loadDevices();
      }
    });
  }

  /** Routes an inbound data message: chat-topic messages render in the chat panel; all are re-emitted. */
  private handleData(msg: LiveKitDataMessage): void {
    this.runInZone(() => {
      this.DataReceived.emit(msg);
      if (IsAgentStateTopic(msg.Topic)) {
        this.applyAgentStateSignal(msg.Text);
        return;
      }
      if (IsWhiteboardTopic(msg.Topic)) {
        this.lastWhiteboardSnapshot = msg.Text;
        this.applyWhiteboardSnapshot(msg.Text);
        return;
      }
      if (IsChatTopic(msg.Topic)) {
        this.addChatMessage(this.parseInboundChatPayload(msg.Text, msg.FromDisplayName ?? msg.FromIdentity ?? 'Participant', msg.FromIdentity, msg.ReceivedAt));
      }
    });
  }

  private handleInboundTextStream(ev: LiveKitTextStreamEvent): void {
    this.runInZone(() => {
      if (IsWhiteboardSyncReqTopic(ev.Topic)) {
        if (this.lastWhiteboardSnapshot && this.controller.SendWhiteboardSnapshot) {
          void this.controller.SendWhiteboardSnapshot(this.lastWhiteboardSnapshot);
        }
        return;
      }
      if (IsWhiteboardTopic(ev.Topic)) {
        this.lastWhiteboardSnapshot = ev.Text;
        this.applyWhiteboardSnapshot(ev.Text);
        return;
      }
      if (IsChatTopic(ev.Topic)) {
        this.addChatMessage(this.parseInboundChatPayload(ev.Text, ev.FromIdentity || 'Participant', ev.FromIdentity, ev.ReceivedAt));
        return;
      }
      if (IsReactionTopic(ev.Topic)) {
        try {
          const parsed = JSON.parse(ev.Text) as Partial<LiveKitReactionMessage>;
          if (parsed && typeof parsed.Emoji === 'string') {
            this.pushFloatingReaction({
              Kind: 'mj.reaction',
              EventId: parsed.EventId ?? `${ev.FromIdentity}-${ev.ReceivedAt}`,
              Emoji: parsed.Emoji,
              SenderIdentity: parsed.SenderIdentity ?? (ev.FromIdentity || 'remote'),
              SenderDisplayName: parsed.SenderDisplayName ?? ev.FromIdentity,
              SentAt: parsed.SentAt ?? ev.ReceivedAt,
            });
          }
        } catch {
          // Ignore malformed reaction stream payloads
        }
      }
    });
  }

  private parseInboundChatPayload(rawText: string, sender: string, senderIdentity: string | undefined, timestamp: number): LiveKitChatMessage {
    try {
      const parsed = JSON.parse(rawText) as Partial<{
        Kind: string;
        ID: string;
        Scope: 'Everyone' | 'DM';
        RecipientIdentity: string;
        ParentMessageID: string;
        Text: string;
        Attachments: LiveKitChatAttachment[];
      }>;
      if (parsed && parsed.Kind === 'mj.chat' && typeof parsed.Text === 'string') {
        return {
          ID: parsed.ID,
          Sender: sender,
          SenderIdentity: senderIdentity,
          Text: parsed.Text,
          Timestamp: timestamp,
          IsLocal: false,
          Scope: parsed.Scope ?? 'Everyone',
          RecipientIdentity: parsed.RecipientIdentity,
          ParentMessageID: parsed.ParentMessageID,
          Attachments: Array.isArray(parsed.Attachments) ? parsed.Attachments : undefined,
        };
      }
    } catch {
      // Plain-text legacy lk-chat or simple mj.chat payload
    }
    return {
      Sender: sender,
      SenderIdentity: senderIdentity,
      Text: rawText,
      Timestamp: timestamp,
      IsLocal: false,
    };
  }

  private pushFloatingReaction(rx: LiveKitReactionMessage): void {
    this.FloatingReactions = [...this.FloatingReactions.filter((item) => item.EventId !== rx.EventId), rx];
    const timer = setTimeout(() => {
      this.runInZone(() => {
        this.FloatingReactions = this.FloatingReactions.filter((item) => item.EventId !== rx.EventId);
      });
    }, LiveKitRoomComponent.REACTION_BURST_TTL_MS);
    this.reactionTimers.push(timer);
    this.cdr.markForCheck();
  }

  private clearReactionTimers(): void {
    for (const timer of this.reactionTimers) {
      clearTimeout(timer);
    }
    this.reactionTimers = [];
  }

  /** Applies an inbound whiteboard snapshot — auto-opens the surface, applying once it has mounted. */
  private applyWhiteboardSnapshot(json: string): void {
    if (!this.ShowWhiteboard) {
      return;
    }
    this.WhiteboardActive = true;
    if (this.whiteboardSurface) {
      this.whiteboardSurface.ApplyRemote(json);
    } else {
      this.pendingWhiteboardSnapshot = json; // surface not mounted yet — apply in ngAfterViewChecked
    }
  }

  /** Applies an explicit agent-state signal from the data channel, auto-clearing after a short idle. */
  private applyAgentStateSignal(raw: string): void {
    const trimmed = raw.trim();
    const mapped = trimmed === 'initializing' ? 'idle' : trimmed;
    if (!IsAgentVisualState(mapped)) {
      return;
    }
    this.agentStateSignal = mapped;
    if (this.agentStateTimer) {
      clearTimeout(this.agentStateTimer);
    }
    // Fall back to heuristic state if no further signal arrives (avoids a stuck "thinking…").
    this.agentStateTimer = setTimeout(() => {
      this.agentStateSignal = null;
      this.cdr.markForCheck();
    }, 8000);
  }

  /** Records a room error and surfaces it on the overlay. */
  private handleError(err: LiveKitRoomError): void {
    this.runInZone(() => {
      this.LastErrorMessage = err.Message;
      this.ErrorOccurred.emit(err);
    });
  }

  /**
   * Publishes the user's chat message, then reports it on {@link ChatMessage}, or marks it not sent when it did not go
   * out (a controller that throws instead of resolving `false` included).
   */
  private async sendChatMessage(message: LiveKitChatMessage): Promise<void> {
    let sent = false;
    try {
      sent = await this.controller.SendData(message.Text, LIVEKIT_CHAT_TOPIC);
    } finally {
      this.runInZone(() => {
        if (sent) {
          this.ChatMessage.emit(message);
        } else {
          this.markChatMessageNotSent(message);
        }
      });
    }
  }

  /**
   * Marks the user's message not sent, where it is in the chat. With the chat panel closed, the chat button's badge counts
   * it, so the failure shows without the panel.
   */
  private markChatMessageNotSent(message: LiveKitChatMessage): void {
    if (!this.ChatMessages.includes(message)) {
      return;
    }
    this.ChatMessages = this.ChatMessages.map((m) => (m === message ? { ...m, NotSent: true } : m));
    if (this.SidePanel !== 'chat') {
      this.UnreadChatCount++;
    }
  }

  /** True when an inbound chat message is this participant's own `mj.chat` payload echoed back (already rendered locally). */
  private isOwnChatEcho(message: LiveKitChatMessage): boolean {
    if (message.ID && this.sentChatMessageIds.has(message.ID.toLowerCase())) {
      return true;
    }
    const localIdentity = this.State.Local?.Identity;
    return message.ID != null && localIdentity != null && message.SenderIdentity === localIdentity;
  }

  /** Appends a received chat message (deduped by ID), bumps unread count when closed, and emits {@link ChatMessage}. */
  private addChatMessage(message: LiveKitChatMessage): void {
    if (this.isOwnChatEcho(message)) {
      return;
    }
    if (message.ID) {
      const existingIds = new Set(
        this.ChatMessages.map((m) => m.ID?.toLowerCase()).filter((id): id is string => Boolean(id)),
      );
      if (existingIds.has(message.ID.toLowerCase())) {
        return;
      }
    }
    this.ChatMessages = [...this.ChatMessages, message];
    if (this.SidePanel !== 'chat') {
      this.UnreadChatCount++;
    }
    this.ChatMessage.emit(message);
    this.cdr.markForCheck();
  }

  /** Loads available media devices for the device menu. */
  private async loadDevices(): Promise<void> {
    const [mics, cams, speakers] = await Promise.all([
      this.controller.ListDevices('audioinput'),
      this.controller.ListDevices('videoinput'),
      this.controller.ListDevices('audiooutput'),
    ]);
    this.runInZone(() => {
      this.Devices = { Microphones: mics, Cameras: cams, Speakers: speakers };
      this.MediaDevices = [...mics, ...cams, ...speakers].map(ToMediaDevice);
      this.refreshSelectedDeviceIds();
    });
  }

  /** Reads the active device ids from the controller so the menu pre-selects them. */
  private refreshSelectedDeviceIds(): void {
    this.SelectedMicrophoneId = this.controller.GetActiveDeviceId('audioinput');
    this.SelectedCameraId = this.controller.GetActiveDeviceId('videoinput');
    this.SelectedSpeakerId = this.controller.GetActiveDeviceId('audiooutput');
  }

  /** Runs a function inside the Angular zone and marks the view for check (LiveKit fires outside the zone). */
  private runInZone(fn: () => void): void {
    this.zone.run(() => {
      fn();
      this.cdr.markForCheck();
    });
  }
}

/** A room laid out by the shared media stage, with the way back from each participant to its LiveKit view. */
interface RoomStage {
  /** The spotlight and the participants beside it. */
  Layout: MediaStageLayout;
  /** Everyone the grid shows: the user first, unless the self-view is off. */
  Shown: MediaParticipant[];
  /** The first participant sharing a screen. */
  Sharer: MediaParticipant | null;
  /** Split view's speaker pane, which shows a speaker even while nobody shares. */
  SplitSpeaker: MediaParticipant | null;
  /** The participants in picture-in-picture boxes, newest first, as `mj-media-stage` surfaces keyed by identity. */
  PipSurfaces: MediaStageSurface[];
  /** The LiveKit view of a participant in the room, by identity. */
  ViewOf(identity: string): LiveKitParticipantView;
}

/**
 * Where a participant's tile is when nobody moved it: among the others, in the filmstrip or the grid. It is the default
 * placement `ParticipantTileSurface` gives every tile.
 */
const ROOM_STRIP: MediaPlacement = 'tab';

/** Where the user may move a participant's tile: the spotlight, back among the others, or a picture-in-picture box. */
const TILE_PLACEMENTS: readonly MediaPlacement[] = ['stage', ROOM_STRIP, 'pip'];

/** Where the user may move the participant the call put in the spotlight: pin them there, or box them. */
const CALLS_PICK_MOVES: readonly MediaPlacement[] = ['stage', 'pip'];

/** The same two while pinning is off: everything but the spotlight. */
const UNPINNED_TILE_MOVES: readonly MediaPlacement[] = [ROOM_STRIP, 'pip'];
const UNPINNED_CALLS_PICK_MOVES: readonly MediaPlacement[] = ['pip'];

/** The room's names for its places in the "Move to…" menu, in Gallery and in the other layouts. */
const GALLERY_LABELS: Partial<Readonly<Record<MediaPlacement, string>>> = { stage: 'Spotlight', [ROOM_STRIP]: 'Gallery' };
const FILMSTRIP_LABELS: Partial<Readonly<Record<MediaPlacement, string>>> = { stage: 'Spotlight', [ROOM_STRIP]: 'Filmstrip' };

/** Lays out a room's participants with the shared media stage, their tiles where the user moved them. */
function layOutRoom(
  state: LiveKitRoomState,
  toMedia: (view: LiveKitParticipantView) => MediaParticipant,
  moves: readonly MediaPlacementMove[],
  showSelf: boolean
): RoomStage {
  const views = SelectAllParticipants(state);
  const byIdentity = new Map(views.map((view) => [view.Identity, view]));
  const participants = views.map(toMedia);
  const activeSpeakers = state.ActiveSpeakerIdentities;
  const layout = LayoutMediaStage({
    Participants: participants,
    ActiveSpeakers: activeSpeakers,
    // The user's own tile is no surface while their self-view is off, so it cannot stay in a box.
    Surfaces: participants.filter((p) => showSelf || p.Role !== 'self').map((p) => ParticipantTileSurface(p)),
    Moves: moves,
    ShowSelfView: showSelf,
  });
  const boxes = layout.Pips.flatMap(pipBox);
  // Someone in a box is not shown again in the grid or the speaker pane; their shared screen still shows.
  const boxed = new Set(boxes.map((box) => box.Key));
  const free = participants.filter((p) => !boxed.has(p.Identity));
  return {
    Layout: layout,
    Shown: SelectDisplayParticipants(free, showSelf),
    Sharer: SelectScreenSharer(participants),
    SplitSpeaker: SelectSplitSpeaker(free, activeSpeakers),
    PipSurfaces: boxes,
    ViewOf: (identity) => byIdentity.get(identity)!,
  };
}

/** A participant's tile in a picture-in-picture box, as an `mj-media-stage` surface keyed by their identity. */
function pipBox(surface: MediaSurface, index: number): MediaStageSurface[] {
  return surface.Video ? [{ Key: surface.Video.ParticipantIdentity, Placement: 'pip', Label: surface.Label, PipIndex: index }] : [];
}
