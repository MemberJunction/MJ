import { afterNextRender, Injector, Component, ElementRef, EventEmitter, HostListener, Input, Output, OnDestroy, AfterViewInit, AfterViewChecked, ChangeDetectorRef, NgZone, TemplateRef, ViewChild, inject } from '@angular/core';
import { CommonModule } from '@angular/common';
import { Subscription } from 'rxjs';
import type { RealtimeOutputMode } from '@memberjunction/ai';
import type {
  RealtimeCardAppLink,
  RealtimeCardEntityLink,
  RealtimeOpenAppEvent,
  RealtimeOpenEntityRecordEvent,
  RealtimeOpenUrlEvent,
  RealtimeRunProposedActionEvent,
  RealtimeToolPolicy,
} from '@memberjunction/ai-core-plus';
import type { VideoSourceState } from '@memberjunction/ai-realtime-client';
import { UserInfo } from '@memberjunction/core';
import { UserInfoEngine } from '@memberjunction/core-entities';
import { BaseAngularComponent } from '@memberjunction/ng-base-types';
import { SharedGenericModule } from '@memberjunction/ng-shared-generic';
import { MJStorageMediaPlayerComponent, MediaTranscriptCue } from '@memberjunction/ng-media-player';
import {
  DescribeCallEnd,
  REALTIME_CAPTURES_OFF,
  REALTIME_CAPTURE_OFFERS_NONE,
  REALTIME_MICROPHONE_NONE,
  type RealtimeAvatarNotice,
  type RealtimeCaptureOffers,
  type RealtimeCaptureState,
  type RealtimeCaptureStates,
  type RealtimeConnectionState,
  type RealtimeMicrophoneState,
  type INotetakerAudioTap,
} from '@memberjunction/realtime-runtime';
import { MJAlertComponent, MJButtonDirective, MJMenuComponent, MJMenuItemComponent, MJMenuTriggerDirective } from '@memberjunction/ng-ui-components';
import { FLOATING_CALL_HOST } from '../overlay/floating-call-host';
import { RealtimeSessionService } from '../../services/realtime-session.service';
import { RealtimeDesktopControlService } from '../../services/realtime-desktop-control.service';
import { RealtimeTabControlService } from '../../services/realtime-tab-control.service';
import { ParsedDelegationArtifact } from '@memberjunction/realtime-runtime';
import { BuildReviewThreadItems, RealtimeSessionReview, RealtimeSessionReviewTurn } from '../../services/realtime-session-review.service';
import { RealtimeSessionState } from './realtime-session-state';
import { RealtimeAgentBannerComponent } from './realtime-agent-banner.component';
import { RealtimeSessionThreadComponent } from './realtime-session-thread.component';
import { RealtimePerceptionChipComponent, RealtimePerceptionToggle } from './realtime-perception-chip.component';
import { RealtimeComposerComponent } from './realtime-composer.component';
import { RealtimeSurfaceTabsComponent, RealtimeChannelSlot } from './realtime-surface-tabs.component';
import { RealtimeSurfaceStageModel } from './realtime-surface-stage.model';
import { AgentOrbStateFor, RealtimeAgentOrbComponent, type RealtimeAgentOrbState } from './realtime-agent-orb.component';
import { IsNarrowRealtimeViewport, REALTIME_SCREEN_SHARE_CHANNEL_NAME, RealtimeCaptureChannel, RealtimeScreenShareChannel } from './capture/realtime-capture-channel';
import { RealtimeCameraCheckCardComponent } from './capture/realtime-camera-check-card.component';
import { SURFACE_PIP_PREF_KEY, SURFACE_PLACEMENT_PREF_KEY } from './realtime-surface-placement-prefs';
import { RealtimeChannelPaneComponent } from './channels/realtime-channel-pane.component';
import {
  ClampSurfacePanelWidth, DefaultSurfacePanelWidth, IsSurfacePanelDrag, ParseSurfacePanelPref,
  SerializeSurfacePanelPref, SurfacePanelDragWidth,
  SURFACE_PANEL_COLLAPSED_WIDTH, SURFACE_PANEL_DEFAULT_WIDTH, SURFACE_PANEL_PREF_KEY
} from './realtime-surface-panel-prefs';
import { RealtimeDisclosureModel, RealtimeUxDensity, SerializeUxMilestones, REALTIME_UX_PREF_KEY } from './realtime-disclosure';
import {
  ResolveRealtimeUi, DEFAULT_REALTIME_UI_INPUTS, DEFAULT_REALTIME_UI_SIGNALS,
  RealtimeUiInputs, RealtimeUiSignals, ResolvedRealtimeUi,
  RealtimeChromeMode, RealtimeControlId, RealtimeUiConnectionState
} from './realtime-ui-config';
import { RealtimeAudioVisualFrame, RealtimeAudioVisualSmoother, RealtimeDirection } from './realtime-audio-visuals';
import { RealtimeChannelTabRegistration, ShouldRemoveReviewChannelTab } from './realtime-surface-tabs.model';
import { ChannelTabSortOrder, ShouldRegisterChannelTabUpFront } from './realtime-surface-tab-style';
import { BaseRealtimeChannelClient, CardsChannelStateEngine } from '@memberjunction/realtime-runtime';
import { SafeJSONParse } from '@memberjunction/global';
import { RealtimeWhiteboardBoardComponent, WhiteboardState } from '@memberjunction/ng-whiteboard';
import { ArtifactWorkspaceEngine } from './artifact-workspace/artifact-workspace-engine';
import { RealtimeArtifactWorkspaceSurfaceComponent } from './artifact-workspace/realtime-artifact-workspace-surface.component';
import { IsComponentArtifactDescriptor, type ArtifactWorkspaceOpenPayload } from './artifact-workspace/artifact-workspace-types';
import { RealtimeCardsChannel } from './cards/realtime-cards-channel';
import {
  RealtimeCardsSurfaceComponent,
  type RealtimeCardsWorkingState,
} from './cards/realtime-cards-surface.component';
import { IsAllowedExternalMediaUrl, MediaChannelState } from './media/media-channel-state';
import { RealtimeMediaSurfaceComponent } from './media/realtime-media-surface.component';
import {
  IsSafeRasterImageDataUrl,
  RemoteBrowserSurfaceComponent,
  type RemoteBrowserHistoryEntry,
  type SerializedRemoteBrowserState,
} from './remote-browser/remote-browser-surface.component';
import {
  AvatarNoticeText, MediaAudioMeterComponent, MediaControlsComponent, MediaMoveMenuComponent, MediaStageComponent,
  MediaStagePipActionsDirective, MediaStageSurfaceDirective, SharePanelDirective, SharePanelRegistry,
  type AvatarNoticeOverrides, type MediaAudioMeterSettings, type MediaMoveRequest, type MediaSharePanel,
  type MediaShareRequest, type MediaStagePipRectChange
} from '@memberjunction/ng-realtime-media';
import { MediaLayoutPrefs, RecordPipRect, type MediaDevice, type MediaDeviceSelection, type MediaPipRect } from '@memberjunction/ai-realtime-client/media';

/** How long the call's avatar notice stays before it hides itself (N5: it also has a dismiss button). */
const AVATAR_NOTICE_VISIBLE_MS = 10_000;

/** The tab a request to open the surface panel lands it on. */
type SurfacePanelLanding =
  | { Kind: 'first-tab' }
  | { Kind: 'channel'; Key: string }
  | { Kind: 'artifact'; Artifact: ParsedDelegationArtifact };

/** A panel opened with no particular tab asked for lands on its first tab: channels lead the strip. */
const FIRST_TAB_LANDING: SurfacePanelLanding = { Kind: 'first-tab' };

/**
 * What the call says while no microphone works, by why: a microphone the browser blocked must be allowed before a pick
 * can open it. `{Agent}` stands for the agent's name. The arrow is the device chevron on the microphone button.
 */
const MICROPHONE_NOTICE_TEXT = {
  Blocked: "{Agent} can't hear you: the browser blocked the microphone. Allow it for this site, then choose it from the arrow next to the microphone button.",
  Lost: "{Agent} can't hear you: no microphone is working. Connect one, or choose one from the arrow next to the microphone button.",
} as const;

/**
 * A request to open an entity record, emitted by the call overlay's gear-gated developer
 * links ("Open run" / "Open session"). The Generic host (chat area) converts it onto its
 * existing `openEntityRecord` output chain — the package never navigates itself (no Router).
 */
export interface RealtimeNavigateRequest {
  /** Entity to open (e.g. `MJ: AI Agent Runs`, `MJ: AI Agent Sessions`). */
  EntityName: string;
  /** ID of the record to open. */
  RecordID: string;
}

/**
 * A request to RESUME a reviewed session as a NEW live call, emitted by review mode's
 * "Start live session" button. The host (chat area) clears its review state and starts a
 * voice session through the same path the composer's mic uses, passing
 * {@link LastSessionId} so the server chains the new session to the reviewed one
 * (restoring saved channel states such as the whiteboard via `PriorChannelStatesJson`).
 */
export interface RealtimeStartLiveRequest {
  /** Agent the resumed session should front (review Config `targetAgentID`, else the session's `AgentID`). */
  TargetAgentId: string;
  /** Conversation the reviewed session was bound to, when any. */
  ConversationId: string | null;
  /** The reviewed session's id — chained as the new session's `lastSessionId`. */
  LastSessionId: string;
}

/** A caption as it runs over the agent's video: who said it (`null` for the agent, whose video it is) and what. */
export interface RealtimeAvatarCaption {
  Speaker: string | null;
  Text: string;
}


/**
 * The "call mode" overlay for a live real-time voice session. Hosted by the
 * conversation chat area (`<mj-conversation-chat-area>`) behind `Active$`, it fills the
 * conversation panel IN PLACE (`position:absolute; inset:0` over the panel — not a
 * fixed app-wide dialog), replacing the conversation view including the composer.
 *
 * Two-column layout:
 *  - MAIN column — {@link RealtimeAgentBannerComponent} (the unified APP-BAR: identity +
 *    turn-state + the disclosure-gated action cluster), the unified
 *    {@link RealtimeSessionThreadComponent} (or the level-0 pure-audio hero), the channel
 *    strip, and {@link RealtimeComposerComponent} (the bottom dock: phone-call strip ⇄
 *    fused minis+composer).
 *  - RIGHT PANEL — {@link RealtimeSurfaceTabsComponent}: the TABBED surface panel.
 *    Tab 1 "Activity" hosts the session activity rail; one tab opens per ARTIFACT a
 *    delegated run produces (auto-focused + flashed on arrival, viewed read-only via the
 *    standard artifact viewer); ONE TAB PER INTERACTIVE CHANNEL the session resolved from
 *    the `MJ: AI Agent Channels` registry. Collapsible to a slim strip at the panel level.
 *
 * INTERACTIVE CHANNELS ARE PLUGINS — this shell is channel-agnostic. It subscribes
 * {@link RealtimeSessionService.ActiveChannels$} and registers one surface tab per
 * {@link BaseRealtimeChannelClient} (key/title/icon from the plugin). Every plugin's surface
 * lives on ONE STAGE (`mj-media-stage`) over the whole overlay: created the first time it is
 * seen, laid over its tab's pane while that tab is active, and kept until its channel leaves
 * (see {@link RealtimeSurfaceStageModel}). The PLUGIN wires its own inputs/outputs.
 * Each surface starts where its channel's registry row places it (its tab unless the row says
 * otherwise). The user moves it with "Move to…" (beside its tab, in the call pill, or on a
 * picture-in-picture box): to the STAGE, a picture-in-picture box, its tab, or out of sight,
 * as far as its channel allows. The moves are saved per user and carry over to later
 * sessions. A surface on the stage is the FOCUS layout: the main call column collapses
 * (`.board-focus`), the surface fills the overlay and the floating call pill appears. A channel
 * may ask for it too (via its context's `SetFocusMode` → {@link RealtimeSessionService.ChannelFocus$}),
 * which moves its surface to the stage or back.
 *
 * Owns the shared {@link RealtimeSessionState} — the SINGLE merge of the service's
 * caption/delegation/narration streams — and passes it to both thread and rail via
 * inputs, so neither duplicates subscription logic.
 *
 * DEVELOPER MODE: the controls row's gear toggles {@link DevMode} (per-session, off by
 * default, never persisted), revealing "Open run" links on delegation cards / rail items
 * and an "Open session" link in the banner. Clicking one emits {@link NavigateRequest}
 * and MINIMIZES the call (via {@link RealtimeSessionService.SetMinimized}) — the session
 * stays live while the host navigates to the record.
 *
 * SESSION REVIEW MODE: when the host supplies {@link ReviewData} (a loaded
 * `RealtimeSessionReview`) and NO live session is active, the overlay renders what went
 * down in that PAST session instead of a live call: the banner shows a "Session review"
 * badge + lifecycle range + close-reason chip; the SAME thread/rail components render the
 * historical caption turns and delegated-run cards (via
 * {@link RealtimeSessionState.LoadHistoricalItems}); a read-only Whiteboard tab is
 * registered ONLY when the session saved a parseable Whiteboard channel state. Everything
 * live is DEAD in review — no mic, no captions stream, no composer, no channel strip; the
 * controls collapse to a single "Start live session" button ({@link StartLiveRequested},
 * which resumes by chaining `lastSessionId`) and a Close button ({@link ReviewClosed}).
 */
@Component({
  standalone: true,
  selector: 'mj-realtime-session-overlay',
  imports: [
    CommonModule,
    SharedGenericModule,
    RealtimeAgentBannerComponent,
    RealtimeAgentOrbComponent,
    RealtimeCameraCheckCardComponent,
    RealtimeSessionThreadComponent,
    RealtimePerceptionChipComponent,
    RealtimeComposerComponent,
    RealtimeSurfaceTabsComponent,
    RealtimeChannelPaneComponent,
    MediaAudioMeterComponent,
    MediaControlsComponent,
    MediaMoveMenuComponent,
    MediaStageComponent,
    MediaStageSurfaceDirective,
    MediaStagePipActionsDirective,
    SharePanelDirective,
    RealtimeWhiteboardBoardComponent,
    RealtimeArtifactWorkspaceSurfaceComponent,
    RealtimeCardsSurfaceComponent,
    RealtimeMediaSurfaceComponent,
    RemoteBrowserSurfaceComponent,
    MJStorageMediaPlayerComponent,
    MJAlertComponent,
    MJMenuComponent, MJMenuItemComponent, MJMenuTriggerDirective,
    MJButtonDirective
  ],
  templateUrl: './realtime-session-overlay.component.html',
  styleUrl: './realtime-session-overlay.component.css'
})
export class RealtimeSessionOverlayComponent extends BaseAngularComponent implements AfterViewInit, AfterViewChecked, OnDestroy {
  private _agentName = 'Assistant';

  /**
   * True while the call is MINIMIZED: the overlay hides itself (CSS, not destruction) so
   * the host can show its floating "on call" pill WITHOUT losing this shell's merged
   * session state (delegation cards ride non-replaying streams) or view state (dev mode,
   * expanded chips, scroll position). The host binds this from `Minimized$`.
   */
  @Input() Hidden = false;

  /** Display name of the agent the voice session fronts. */
  @Input()
  set AgentName(value: string) {
    this._agentName = value || 'Assistant';
    this.State.AgentName = this._agentName;
  }
  get AgentName(): string {
    return this._agentName;
  }

  /** The signed-in user, threaded to the surface panel's artifact viewer. */
  @Input() CurrentUser: UserInfo | null = null;

  /** The active environment id, threaded to the surface panel's artifact viewer. */
  @Input() EnvironmentID = '';

  /**
   * The host's own words for why the call shows no avatar, per reason (for example its product's name for "this app").
   * A reason it leaves out keeps the stock line from `ng-realtime-media` (`AVATAR_NOTICE_TEXT`). `unknown` words a reason
   * this version doesn't know, such as a newer server's, in place of `AVATAR_NOTICE_CALL_UNKNOWN_REASON_TEXT`.
   */
  @Input() AvatarNoticeLabels: AvatarNoticeOverrides | null = null;

  /**
   * Whether the top "Audio only: this voice model can't show an avatar" notice banner is shown when
   * an audio-only call connects. Default `false` so standard voice sessions stay calm and uncluttered
   * unless a host explicitly opts into showing avatar capability notices.
   */
  @Input() ShowAvatarNotice = false;

  /**
   * Whether the bottom "Agent can see" perception chip is always shown even when only background channel
   * bridges exist. Default `false`: the chip is only shown when the user actively captures their camera or
   * screen ({@link CameraOn} / {@link Sharing}), or when explicitly enabled via `[ShowPerceptionChip]="true"`.
   */
  @Input() ShowPerceptionChip = false;

  /** Whether inline markdown links in the session thread open in a new browser tab. Default true. */
  @Input() OpenLinksInNewTab = true;

  // ── Declarative UI configuration (host controls every aspect of the surface) ──
  //
  // Each input is a thin, PascalCase setter over a private slot in {@link _uiInputs}.
  // When a host binds it, that field wins over the {@link UiConfig} bag (individual
  // input precedence). Setting any of these recomputes the resolved view-model so the
  // change takes effect on the next CD pass. Every field is optional and defaults to
  // the historical behaviour via {@link DEFAULT_REALTIME_UI_INPUTS}, so existing call
  // sites that bind none of them behave exactly as before.
  //
  // See {@link RealtimeUiInputs} / the package README for the full contract + recipes.

  /**
   * The chrome the widget renders: the ambient `'orb'`, the structured `'console'`, the compact
   * horizontal `'bar'`, or `'auto'` (default) which starts as an orb and graduates to a console
   * once the container is wide enough AND the user has revealed text. Mirrors
   * {@link RealtimeUiInputs.chrome}.
   *
   * @example Force the rich console for a full-screen route:
   * ```html
   * <mj-realtime-session-overlay [Chrome]="'console'"></mj-realtime-session-overlay>
   * ```
   */
  @Input()
  set Chrome(value: RealtimeChromeMode | undefined) { this.setUiInput('chrome', value); }
  get Chrome(): RealtimeChromeMode | undefined { return this._uiInputs.chrome; }

  /**
   * In `'auto'` chrome, the container width (px) at/above which the widget may graduate
   * to a console (still gated on text being revealed). Default `560`. Mirrors
   * {@link RealtimeUiInputs.consoleBreakpointPx}.
   */
  @Input()
  set ConsoleBreakpointPx(value: number | undefined) { this.setUiInput('consoleBreakpointPx', value); }
  get ConsoleBreakpointPx(): number | undefined { return this._uiInputs.consoleBreakpointPx; }

  /**
   * Force dense spacing/typography regardless of width (useful for tight mobile sheets).
   * Default `false` — compactness is otherwise inferred from the container width.
   */
  @Input()
  set Compact(value: boolean | undefined) { this.setUiInput('compact', value); }
  get Compact(): boolean | undefined { return this._uiInputs.compact; }

  /**
   * @deprecated No-op since 6.2: the idle fade was never implemented. Kept so existing bindings compile.
   */
  @Input()
  set AutoHideControls(value: boolean | undefined) { void value; }
  get AutoHideControls(): boolean | undefined { return undefined; }

  /**
   * May the user reveal the transcript at all? `false` makes the widget a pure voice orb
   * with no path to text (and never graduates to a console in `'auto'`). Default `true`.
   */
  @Input()
  set AllowTextReveal(value: boolean | undefined) { this.setUiInput('allowTextReveal', value); }
  get AllowTextReveal(): boolean | undefined { return this._uiInputs.allowTextReveal; }

  /**
   * May the user type into the live session? Default `true`. Mirrors {@link RealtimeUiInputs.allowTyping}.
   *
   * Invariant: `false` removes every road to the composer (the strip's Type button, the lean sheet's Type
   * button, the type-to-compose hotkey, and a programmatic open) and nothing else. It does not touch the
   * transcript, captions, the surface panel or the channel strip. `AllowTextReveal=false` implies
   * `AllowTyping=false`. Turning it off while the dock is open closes the dock; the draft is kept.
   */
  @Input()
  set AllowTyping(value: boolean | undefined) { this.setUiInput('allowTyping', value); }
  get AllowTyping(): boolean | undefined { return this._uiInputs.allowTyping; }

  /** Show the captions toggle. Default `true`. */
  @Input()
  set ShowCaptionsControl(value: boolean | undefined) { this.setUiInput('showCaptionsControl', value); }
  get ShowCaptionsControl(): boolean | undefined { return this._uiInputs.showCaptionsControl; }

  /** @deprecated The call has one layout and the gear offers no densities; this no longer has any effect. */
  @Input()
  set ShowDensityPicker(value: boolean | undefined) { this.setUiInput('showDensityPicker', value); }
  get ShowDensityPicker(): boolean | undefined { return this._uiInputs.showDensityPicker; }

  /** Show the minimize control (collapse the call without ending it). Default `true`. */
  @Input()
  set ShowMinimize(value: boolean | undefined) { this.setUiInput('showMinimize', value); }
  get ShowMinimize(): boolean | undefined { return this._uiInputs.showMinimize; }

  /** Show the end-call control. Default `true` (hosts that own their own end button may hide it). */
  @Input()
  set ShowEnd(value: boolean | undefined) { this.setUiInput('showEnd', value); }
  get ShowEnd(): boolean | undefined { return this._uiInputs.showEnd; }

  /**
   * Show the right-hand surface panel (whiteboard / browser / interactive channels).
   * Default `true`; only renders in console chrome and once a panel is actually earned.
   */
  @Input()
  set ShowSurfacePanel(value: boolean | undefined) { this.setUiInput('showSurfacePanel', value); }
  get ShowSurfacePanel(): boolean | undefined { return this._uiInputs.showSurfacePanel; }

  /**
   * @deprecated The channel strip was removed (the surface panel's tabs list the live channels); this no longer has
   * any effect.
   */
  @Input()
  set ShowChannels(value: boolean | undefined) { this.setUiInput('showChannels', value); }
  get ShowChannels(): boolean | undefined { return this._uiInputs.showChannels; }

  /** Show the Activity rail/tab (delegations, artifacts timeline). Default `true`. */
  @Input()
  set ShowActivityRail(value: boolean | undefined) { this.setUiInput('showActivityRail', value); }
  get ShowActivityRail(): boolean | undefined { return this._uiInputs.showActivityRail; }

  /**
   * Show developer affordances ("open session / open run" links). Default `true`, but
   * still additionally gated by the per-session dev-mode toggle — a hard ceiling, not a
   * force-on.
   */
  @Input()
  set ShowDevLinks(value: boolean | undefined) { this.setUiInput('showDevLinks', value); }
  get ShowDevLinks(): boolean | undefined { return this._uiInputs.showDevLinks; }

  /** Allow drag-to-resize of the surface panel. Default `true`. */
  @Input()
  set AllowResize(value: boolean | undefined) { this.setUiInput('allowResize', value); }
  get AllowResize(): boolean | undefined { return this._uiInputs.allowResize; }

  /** Show the top agent banner header. Default `true`. */
  @Input()
  set ShowHeader(value: boolean | undefined) { this.setUiInput('showHeader', value); }
  get ShowHeader(): boolean | undefined { return this._uiInputs.showHeader; }

  /** Show the ambient pure-audio hero orb when no thread is visible. Default `true`. */
  @Input()
  set ShowOrb(value: boolean | undefined) { this.setUiInput('showOrb', value); }
  get ShowOrb(): boolean | undefined { return this._uiInputs.showOrb; }

  /** Show the conversation transcript thread. Default `true`. */
  @Input()
  set ShowTranscript(value: boolean | undefined) { this.setUiInput('showTranscript', value); }
  get ShowTranscript(): boolean | undefined { return this._uiInputs.showTranscript; }

  /** Show the bottom composer / call controls dock. Default `true`. */
  @Input()
  set ShowComposer(value: boolean | undefined) { this.setUiInput('showComposer', value); }
  get ShowComposer(): boolean | undefined { return this._uiInputs.showComposer; }

  /** Show the surface panel's tab strip header. Set `false` for single-channel edge-to-edge mode. Default `true`. */
  @Input()
  set ShowChannelTabs(value: boolean | undefined) { this.setUiInput('showChannelTabs', value); }
  get ShowChannelTabs(): boolean | undefined { return this._uiInputs.showChannelTabs; }

  // ── Session narrowing & host context inputs (pass-through metadata for embedded hosts) ──

  /** Optional output modality ceiling (`'audio-and-text'` or `'listen-only'`). */
  @Input() OutputMode: RealtimeOutputMode | null = null;

  /** Optional tool execution policy ceiling (`'full'` or `'read-only'`). */
  @Input() ToolPolicy: RealtimeToolPolicy | null = null;

  /** Optional channel allow-list narrowing (`Channels.Only`). */
  @Input() AllowedChannels: string[] | null = null;

  /** Optional channel block-list narrowing (`Channels.Exclude`). */
  @Input() ExcludedChannels: string[] | null = null;

  /** Optional external audio tap (e.g. Notetaker dual-track audio tap). */
  @Input() ExternalAudioTap: INotetakerAudioTap | null = null;

  /** Optional explicit realtime model ID preference. */
  @Input() PreferredModelId: string | null = null;

  /** Optional list of selected agent IDs (lead + colleagues). */
  @Input() AgentIds: string[] | null = null;

  /**
   * A programmatic override bag, merged UNDER the individual inputs — any field also set
   * via a dedicated `@Input()` wins over its entry here. Lets a host configure the whole
   * surface in one binding (e.g. a saved per-context preset) without enumerating a dozen
   * attributes.
   *
   * @example
   * ```html
   * <mj-realtime-session-overlay [UiConfig]="leanOverlayPreset"></mj-realtime-session-overlay>
   * ```
   */
  @Input()
  set UiConfig(value: RealtimeUiInputs | null | undefined) {
    this._uiConfigBag = value ?? null;
    this.recomputeUi();
  }
  get UiConfig(): RealtimeUiInputs | null | undefined { return this._uiConfigBag; }

  /**
   * SESSION REVIEW data: when set (and no live session is active) the overlay renders
   * the reviewed past session instead of a live call. Setting it populates the shared
   * {@link State} with the historical thread and prepares the read-only whiteboard tab;
   * clearing it returns the state to its live-merge baseline.
   */
  @Input()
  set ReviewData(value: RealtimeSessionReview | null) {
    if (value === this._reviewData) {
      return;
    }
    this._reviewData = value;
    if (value && !this.realtime.IsActive) {
      this.enterReview(value);
    } else if (!value) {
      this.exitReview();
    }
  }
  get ReviewData(): RealtimeSessionReview | null {
    return this._reviewData;
  }

  /** Whether to show the expand button in bar chrome (`Chrome="bar"`), letting a host offer a jump to full view. */
  @Input() public ShowExpandButton = false;

  /** Review mode: whether the "Start live session" action is offered. A host turns it off where
   * a voice session cannot start (the chat area does so while a draft fork is open).
   */
  @Input() AllowStartLive = true;

  /** Emitted when the user clicks the expand button in bar chrome (`Chrome="bar"`). */
  @Output() public ExpandRequested = new EventEmitter<void>();

  /** Emitted after the call ends so the host can react (visibility is driven by Active$). */
  @Output() Ended = new EventEmitter<void>();

  /**
   * Emitted when a gear-gated developer link asks to open an entity record. The host is
   * expected to bubble this through its standard record-open path (the chat area re-emits
   * it on `openEntityRecord`, which Explorer routes via `NavigationService`). The overlay
   * minimizes itself first so the live call survives the navigation.
   */
  @Output() NavigateRequest = new EventEmitter<RealtimeNavigateRequest>();

  /** Router-free semantic event emitted when a channel (e.g. Cards) or dev link asks to open an entity record. */
  @Output() OpenEntityRecord = new EventEmitter<RealtimeOpenEntityRecordEvent>();

  /** Router-free semantic event emitted when a channel (e.g. Cards) asks to navigate to an application/nav item. */
  @Output() OpenApp = new EventEmitter<RealtimeOpenAppEvent>();

  /** Router-free semantic event emitted when a channel (e.g. Cards) asks to open a validated http(s) URL. */
  @Output() OpenUrl = new EventEmitter<RealtimeOpenUrlEvent>();

  /** Router-free semantic event emitted when a human clicks a validated proposed action on a card. */
  @Output() RunProposedAction = new EventEmitter<RealtimeRunProposedActionEvent>();

  /**
   * Review mode's "Start live session": the host clears its review state and resumes the
   * reviewed session as a new live call (chaining `LastSessionId` to restore channel states).
   */
  @Output() StartLiveRequested = new EventEmitter<RealtimeStartLiveRequest>();

  /** Review mode's Close: the host clears its review state, returning to the conversation. */
  @Output() ReviewClosed = new EventEmitter<void>();

  // ── Declarative UI outputs (observe everything the surface does) ─────────────

  /** Emitted when the user minimizes the call view (the call stays live). */
  @Output() Minimized = new EventEmitter<void>();

  /** Emitted when the user reveals the transcript (opens text from the orb). */
  @Output() TextRevealed = new EventEmitter<void>();

  /** Emitted whenever the EFFECTIVE chrome flips between `'orb'`, `'console'`, and `'bar'`. */
  @Output() ChromeChanged = new EventEmitter<'orb' | 'console' | 'bar'>();

  /** Emitted when the connection lifecycle state changes (e.g. connecting → listening). */
  @Output() ConnectionStateChanged = new EventEmitter<RealtimeUiConnectionState>();

  /** Emitted when the mic mute is toggled; payload is the new muted state. */
  @Output() MuteChanged = new EventEmitter<boolean>();

  /** @deprecated The gear offers no densities, so this never emits. */
  @Output() DensityChanged = new EventEmitter<RealtimeUxDensity>();

  /** Emitted (px) when the user finishes resizing the surface panel. */
  @Output() SurfacePanelResized = new EventEmitter<number>();

  /**
   * A generic hook fired when ANY control is invoked — even one the host hid via inputs
   * and re-rendered itself. Lets a host observe/react to the full control surface from a
   * single binding. An open of the typing box that first reveals the conversation reports
   * `'captions'` and `'reveal-text'` before `'type'`.
   */
  @Output() ControlInvoked = new EventEmitter<RealtimeControlId>();

  private realtime = inject(RealtimeSessionService);
  /** Only the floating chat host uses the single-header call layout. */
  @Input() FloatingCall = false;
  public readonly FloatingHost = inject(FLOATING_CALL_HOST, { optional: true });
  public SmallOrb = false;
  public PreviewOpened = false;

  public readonly TabControl = inject(RealtimeTabControlService);
  public readonly DesktopControl = inject(RealtimeDesktopControlService);
  public EndingCall = false;
  private cdr = inject(ChangeDetectorRef);

  /**
   * The consumer's individually-bound UI inputs (each dedicated `@Input()` writes its own
   * slot here). Starts empty; only fields a host actually binds appear, so the resolver's
   * defaults fill the rest. Merged OVER {@link _uiConfigBag} (individual inputs win).
   */
  private _uiInputs: RealtimeUiInputs = {};

  /** The programmatic {@link UiConfig} override bag, merged UNDER the individual inputs. */
  private _uiConfigBag: RealtimeUiInputs | null = null;

  /**
   * The latest measured width (px) of the rendered overlay element, fed to the resolver as
   * {@link RealtimeUiSignals.ContainerWidthPx}. Maintained by a {@link ResizeObserver}; 0
   * until the first measurement (the resolver treats 0 as "narrow", i.e. an orb in auto).
   */
  private containerWidthPx = 0;

  /** Observes the rendered overlay element so chrome re-resolves as the host resizes. */
  private resizeObserver: ResizeObserver | null = null;

  /** The last connection state seen on {@link RealtimeSessionService.ConnectionState$}. */
  private currentConnectionState: RealtimeConnectionState = 'closed';

  /**
   * The resolved, render-ready view-model — the SINGLE source of truth the template binds
   * to (no `&&` chains in HTML). Rebuilt by {@link recomputeUi} whenever an input, the
   * disclosure model, the connection state, the container width, or the channel/activity
   * set changes. Read-only to consumers via the {@link Ui} getter.
   */
  // Seed from a dependency-free baseline — this runs as a field initializer, BEFORE the
  // disclosure model / session state / ResizeObserver exist. recomputeUi() produces the real
  // value once dependencies are ready (post-init + on every wired change source).
  private _ui: ResolvedRealtimeUi = ResolveRealtimeUi(DEFAULT_REALTIME_UI_INPUTS, DEFAULT_REALTIME_UI_SIGNALS);

  /**
   * The current resolved UI view-model. Every visibility/affordance decision the template
   * makes reads from this — bind to its boolean fields rather than composing logic inline.
   *
   * @example
   * ```ts
   * if (this.voice.Ui.chrome === 'console') { ... }
   * ```
   */
  public get Ui(): ResolvedRealtimeUi {
    return this._ui;
  }

  /** Local mic-muted state, the single source the resolver-independent controls reflect. */
  public Muted = false;

  private _reviewData: RealtimeSessionReview | null = null;

  /**
   * Set by {@link OnStartLive} just before emitting {@link StartLiveRequested}, so the
   * ReviewData→null transition that follows is recognized as a REVIEW→LIVE CONTINUATION
   * (keep the historical thread + append the "Resumed live session" divider) rather than
   * a plain review close (clear everything).
   */
  private pendingLiveContinuation = false;

  /**
   * The reviewed chain's history artifacts, surfaced inside the Activity tab's "Session
   * artifacts" group (no longer their own tabs). Bound into the surface panel via
   * {@link ReviewArtifacts}. Empty for a live session.
   */
  private reviewArtifacts: ParsedDelegationArtifact[] = [];

  /** The reviewed chain's history artifacts for the surface panel's Activity tab. */
  public get ReviewArtifacts(): ParsedDelegationArtifact[] {
    return this.reviewArtifacts;
  }

  /**
   * Keys of template-based review tabs currently registered on the surface panel
   * (`ArtifactWorkspace`, `Whiteboard`, `Media`, `Recording`). Drives cleanup when
   * switching reviewed sessions, closing review, or transitioning review → live.
   */
  private registeredReviewTabs = new Set<string>();

  /** True while the overlay renders a PAST session (review data set, no live call). */
  public get IsReviewing(): boolean {
    return this._reviewData !== null && !this.realtime.IsActive;
  }

  /**
   * The reviewed session's rehydrated Cards channel state, when it saved valid Cards items —
   * rendered read-only by the review Cards tab. Null = no tab.
   */
  public ReviewCardsEngine: CardsChannelStateEngine | null = null;

  /**
   * The reviewed session's rehydrated Docs workspace (`ArtifactWorkspace` state or deduplicated
   * non-component artifacts) — rendered read-only by the review Docs tab. Null = no tab.
   */
  public ReviewWorkspaceEngine: ArtifactWorkspaceEngine | null = null;

  /**
   * The reviewed session's rehydrated Media surface state, when it saved valid Media items.
   * Null = no tab.
   */
  public ReviewMedia: MediaChannelState | null = null;

  /**
   * The reviewed session's rehydrated Remote Browser snapshot + visited-page history (from
   * `ChannelStates` or `DirectActions` fallback). Null = no tab.
   */
  public ReviewBrowser: SerializedRemoteBrowserState | null = null;

  /**
   * The reviewed session's rehydrated whiteboard, when it saved a parseable Whiteboard
   * channel state — rendered read-only by the review whiteboard tab. Null = no tab.
   */
  public ReviewWhiteboard: WhiteboardState | null = null;

  /**
   * The `MJ: Files` id of the reviewed session's recording, or null when nothing was recorded.
   * Bound into the storage media player, which resolves the authenticated audio itself.
   */
  public get ReviewRecordingFileID(): string | null {
    return this._reviewData?.RecordingFileID ?? null;
  }

  /**
   * The reviewed session's transcript cues (built from its turns) for the recording player's
   * transcript panel. Empty outside review.
   */
  public ReviewCues: MediaTranscriptCue[] = [];

  /** True while the overlay renders a PAST session's recording tab (also tracked in {@link registeredReviewTabs}). */
  private get reviewRecordingTabRegistered(): boolean {
    return this.registeredReviewTabs.has('Recording');
  }

  /** Shared session state — single source for the thread AND the activity rail. */
  public readonly State = new RealtimeSessionState();

  /**
   * PROGRESSIVE DISCLOSURE: the levels/milestones model behind the pure-audio-first UX
   * (see {@link RealtimeDisclosureModel}). Loaded from UserInfoEngine at construction;
   * content events ({@link onSessionStateChanged}, {@link onChannelActivity}) raise the
   * volatile session level; milestones ratchet + persist when the call ends. REVIEW mode
   * bypasses disclosure entirely — a past session always renders the full console.
   */
  public readonly Disclosure = new RealtimeDisclosureModel();

  /**
   * The strip's Details peek: shows the surface panel ON DEMAND while it isn't earned yet
   * (disclosure level < 2) — Activity and channel surfaces exist before their content
   * does. Cleared automatically once content earns the panel for real.
   */
  public DetailsPeek = false;

  /**
   * Whether the typed-input dock is open — a TWO-WAY user door (the strip's Type
   * control / the T hotkey open it; the dock's hide control closes it), volatile and
   * reset per session. Typing never becomes permanent chrome.
   */
  public ComposerOpen = false;

  /** Live turn-state from the session service — drives the banner + connecting screen. */
  public readonly ConnectionState$ = this.realtime.ConnectionState$;

  /** Server-reported realtime model name for the active session — shown subtly in the banner. */
  public readonly ModelName$ = this.realtime.ModelName$;

  /**
   * Whether the conversation renders as TEXT (the thread) or stays voice-first (the
   * orb hero). A PERSISTED per-user preference (`mj.realtimeVoice.captions.v1`) —
   * default OFF: voice-first, the orb owns the screen until the user opts into text.
   */
  public ShowCaptions = false;

  /**
   * Whether the user asked for the conversation itself (the hero's "Show the conversation", {@link RevealText}), not only
   * captions. While the agent's video presents in the hero, captions alone keep the hero and run over the video; this
   * opens the thread. Cleared when captions turn off.
   */
  private conversationShown = false;

  /** UserInfoEngine key for the persisted captions (text-vs-orb) preference. */
  private static readonly captionsPrefKey = 'mj.realtimeVoice.captions.v1';

  /**
   * Whether developer affordances (open-record links) are revealed. Per-session view
   * state on this shell — off by default, reset with the overlay, never persisted.
   */
  public DevMode = false;

  /** ID of the live server-side agent session record, for the banner's dev link. */
  public get SessionID(): string | null {
    return this.realtime.CurrentAgentSessionId;
  }

  /**
   * The tabbed surface panel (right panel) — channel registrations are forwarded to it.
   * A SETTER because the panel is disclosure-gated (`@if`): it can be created LATE (the
   * first delegation / channel activity reveals it mid-call), at which point any queued
   * channel registrations and a pending auto-reveal must flush to the fresh instance.
   */
  private surfaceTabs?: RealtimeSurfaceTabsComponent;
  @ViewChild(RealtimeSurfaceTabsComponent)
  private set surfaceTabsRef(ref: RealtimeSurfaceTabsComponent | undefined) {
    if (ref === this.surfaceTabs) {
      return;
    }
    this.surfaceTabs = ref;
    if (!ref) {
      // The panel went away with its slots. StageSlot reads null while it is away, so the bindings don't change.
      this.channelSlot = null;
      this.SurfaceStage.SetActiveTab(null);
      // The panel that comes back is a new one, which starts as PanelCollapsed says: expanded unless only the call's
      // width hid this one (#5387, #5433).
      this.resetPanelCollapseUnlessWaitingForRoom();
    } else {
      // A (re)created panel starts with a FRESH tab model. Re-register the live channel set
      // here (gated to whiteboard + already-used channels) so hiding the panel (pure-audio
      // return, Details off) never loses the Whiteboard or an already-used channel's tab.
      // Artifacts live in the Activity rail now (driven by session state), so there's
      // nothing artifact-specific to recover on the panel.
      this.registerChannelTabs([...this.realtime.ActiveChannels]);
      this.flushPendingChannelTabs();
      // Default for a fresh panel (live AND review): the marquee surface — channels lead the strip — NOT the Activity
      // rail; agent-run plumbing is opt-in only. (Review channel tabs register a beat later and take focus themselves.)
      const landing = this.pendingLanding ?? FIRST_TAB_LANDING;
      this.pendingLanding = null;
      const revealSeq = this.revealSequence;
      // Deferred: focus/expand feed the parent's width bindings (wide tier) — never
      // mutate those inside the change-detection pass that created the panel.
      setTimeout(() => {
        if (revealSeq !== this.revealSequence) {
          return; // a newer request already landed this panel where it wanted
        }
        this.applyLanding(ref, landing);
        // The panel reports its wide tier only when it flips, from a start that is not wide, so landing on Activity
        // reports nothing. PanelWide may still hold the tier of the panel before, whose focused channel left the call
        // while it was away, so it takes the tier of the tab this one landed on (#5433). Only a different tier moves
        // the width. A channel landing always ends on a channel's tab, which the panel reports itself.
        if (landing.Kind !== 'channel' && ref.IsWide !== this.PanelWide) {
          this.OnPanelWideChanged(ref.IsWide);
        }
      });
    }
  }

  /**
   * Opens the surface panel (the Details peek) onto `landing`. Every request that opens the panel onto something goes
   * through here, so a request made while the panel does not exist yet cannot lose to the fresh panel's default
   * first-tab focus (#6390): a hidden panel stores the landing for {@link surfaceTabsRef} to apply, and an existing
   * one takes it now. Each call bumps {@link revealSequence}, so the newest request wins over any deferred older one.
   *
   * @returns whether the panel was hidden and this call showed it.
   */
  private openPanelOn(landing: SurfacePanelLanding): boolean {
    this.revealSequence++;
    const wasHidden = !this.DetailsPeek;
    this.DetailsPeek = true;
    if (this.surfaceTabs) {
      this.pendingLanding = null;
      this.applyLanding(this.surfaceTabs, landing);
    } else {
      // The peek just asked for the panel; it renders in the next change-detection pass.
      this.pendingLanding = landing;
    }
    // DetailsPeek drives surfacePanelEarned — re-resolve (marks for check).
    this.recomputeUi();
    return wasHidden;
  }

  /** Focuses the tab `landing` names on `panel`. */
  private applyLanding(panel: RealtimeSurfaceTabsComponent, landing: SurfacePanelLanding): void {
    switch (landing.Kind) {
      case 'channel':
        panel.RevealChannel(landing.Key);
        break;
      case 'artifact':
        panel.FocusArtifact(landing.Artifact);
        break;
      case 'first-tab':
        panel.FocusFirstTab();
        break;
    }
  }

  /** The bottom dock — type-to-compose seeds + focuses its input. */
  @ViewChild(RealtimeComposerComponent) private composer?: RealtimeComposerComponent;

  /** Presenter channel keys already auto-revealed this session (avoid re-placing video on repeat frames). */
  private revealedPresenterKeys = new Set<string>();

  /** Interactive surface channel keys already surfaced in the live panel during this session. */
  private surfacedLiveChannelKeys = new Set<string>();

  /** Where the (disclosure-gated) panel lands once it renders, when a request to open it came before it existed. */
  private pendingLanding: SurfacePanelLanding | null = null;

  /** Monotonic sequence guarding a fresh panel's deferred landing against any newer open or hide request. */
  private revealSequence = 0;

  /** Previous Active$ value — edges drive disclosure session begin/ratchet. */
  private prevActive = false;

  /** Template hosting the read-only review Docs (`ArtifactWorkspace`) surface. */
  @ViewChild('reviewCardsTpl') private reviewCardsTpl?: TemplateRef<unknown>;
  @ViewChild('reviewDocsTpl') private reviewDocsTpl?: TemplateRef<unknown>;

  /** Template hosting the read-only review Media surface. */
  @ViewChild('reviewMediaTpl') private reviewMediaTpl?: TemplateRef<unknown>;

  /** Template hosting the read-only review Remote Browser surface. */
  @ViewChild('reviewBrowserTpl') private reviewBrowserTpl?: TemplateRef<unknown>;

  /** Template hosting the read-only review whiteboard (root-level, so always resolvable). */
  @ViewChild('reviewBoardTpl') private reviewBoardTpl?: TemplateRef<unknown>;

  /** Template hosting the review-mode recording player (root-level, so always resolvable). */
  @ViewChild('recordingTpl') private recordingTpl?: TemplateRef<unknown>;

  /** Channel registrations received before the surface panel rendered (flushed in ngAfterViewInit). */
  private pendingChannelTabs: RealtimeChannelTabRegistration[] = [];

  /** True once the view (and the review-board template ref) exists. */
  private viewReady = false;

  // ── Channel FOCUS layout (channel-generic — any plugin may request it) ─────

  /**
   * True while a channel's surface is on the stage (FOCUS mode): the main call column collapses
   * (`.board-focus` on the overlay) and a compact floating call pill (orb + state +
   * mute / show-thread / move / end) rides over the surface. A surface that presents the agent
   * ({@link PresenterOnStage}) takes the agent's place in the call instead, so it is not focus mode.
   */
  public get ChannelFocusMode(): boolean {
    return this.SurfaceStage.StageKey !== null && !this.PresenterOnStage;
  }

  /**
   * Whether the surface on the stage presents the agent: its channel shows the agent's video (the Avatar). It lies over
   * {@link PresenterSlot}, in the agent's place in the call (the hero, or above the thread in the console), rather than
   * filling the overlay.
   */
  public get PresenterOnStage(): boolean {
    return this.StagePlugin?.ShowsAgentVideo ?? false;
  }

  /** Whether captions run over the agent's video: they are on, and the video presents in the hero. */
  public get ShowAvatarCaptions(): boolean {
    return this._ui.allowTextReveal && this.ShowCaptions && this.ShowHero && this.PresenterOnStage;
  }

  /**
   * Whether the call body shows the connecting screen for `state`: while the call connects, outside review, unless the
   * agent's video presents in the hero. The hero then stays, so a resume on a new connection keeps the video in its place
   * with its last frame on screen, and the video's tile says the call is connecting. Taking the hero away would take the
   * video's place with it, and the stage would lay the video over the whole call until the hero came back.
   */
  public ShowConnectingScreen(state: RealtimeConnectionState): boolean {
    return !this.IsReviewing && state === 'connecting' && !(this.ShowHero && this.PresenterOnStage);
  }

  /** The newest caption, as the captions over the agent's video show it: the user's is marked "You". `null` before any. */
  public get AvatarCaption(): RealtimeAvatarCaption | null {
    const items = this.State.Items;
    for (let i = items.length - 1; i >= 0; i--) {
      const item = items[i];
      if (item.Kind === 'caption') {
        return { Speaker: item.Role === 'User' ? 'You' : null, Text: item.Text };
      }
    }
    return null;
  }

  /** The agent's place in the call, as last reported to the stage, or `null` while the call shows none. */
  public PresenterSlot: HTMLElement | null = null;

  /** The element the stage lays its stage surface over: the agent's place while it presents, else none (it fills the stage). */
  public get StageSurfaceSlot(): HTMLElement | null {
    return this.PresenterOnStage ? this.PresenterSlot : null;
  }

  /** The agent's place in the call: in the hero, or above the thread in the console. */
  @ViewChild('presenterSlot') private presenterSlotRef?: ElementRef<HTMLElement>;

  /** The presenter slot last reported through {@link PresenterSlot}. */
  private reportedPresenterSlot: HTMLElement | null = null;

  /** Mic-muted state reflected on the focus pill's mute button. */
  public FocusPillMuted = false;

  /** The channel whose surface is on the stage (the pill's exit routes back to it), or `null`. */
  public get StagePlugin(): BaseRealtimeChannelClient | null {
    const key = this.SurfaceStage.StageKey;
    return key ? this.SurfaceStage.PluginFor(key) : null;
  }

  // ── The stage: every channel surface, in one layer over the overlay ─────────

  /** Which channel surfaces the stage holds and where each shows. */
  public readonly SurfaceStage = new RealtimeSurfaceStageModel();

  /** The active channel tab's slot, as the panel last reported it. */
  private channelSlot: RealtimeChannelSlot | null = null;

  /** The slot the stage lays the active channel tab's surface over: none while the panel is away. */
  public get StageSlot(): RealtimeChannelSlot | null {
    return this.ShowPanelArea ? this.channelSlot : null;
  }

  /** The panel's active channel slot moved, or went away. */
  public OnChannelSlotChange(slot: RealtimeChannelSlot | null): void {
    this.channelSlot = slot;
    this.SurfaceStage.SetActiveTab(slot?.Key ?? null);
    this.cdr.markForCheck();
  }

  private subs: Subscription[] = [];
  private readonly cardsChannelSubs = new Map<RealtimeCardsChannel, Subscription>();
  private readonly captureChannelSubs = new Map<RealtimeCaptureChannel, Subscription>();
  private inFlightClientTools: readonly string[] = [];
  private thinkingStartedAtMs: number | null = null;

  constructor() {
    super();
    this.loadPlacementPref();
    this.loadPanelWidthPref();
    this.loadDisclosurePref();
    this.loadCaptionsPref();
    this.State.Attach(this.realtime);
    this.subs.push(
      // Re-render on merged-state changes; content arrival raises the disclosure level.
      this.State.Changed$.subscribe(() => this.onSessionStateChanged()),
      // Disclosure ratchet moved — re-resolve the view-model (thread/composer/gear gates).
      this.Disclosure.Changed$.subscribe(() => this.recomputeUi()),
      // One surface tab per registry-resolved channel plugin (replays the current set).
      this.realtime.ActiveChannels$.subscribe(channels => this.onActiveChannelsChanged(channels)),
      // Any channel may request the focus layout through its host context.
      this.realtime.ChannelFocus$.subscribe(event => this.onChannelFocus(event.Channel, event.Focused)),
      // The agent ACTED on a channel — auto-reveal its surface tab on first activity.
      this.realtime.ChannelActivity$.subscribe(plugin => this.onChannelActivity(plugin)),
      // What the agent can see (frames flowing from a whiteboard, browser, shared screen): feeds the
      // "agent can see" chip. Not gated by disclosure level — it is a privacy indicator, never earned.
      this.realtime.VideoSources$.subscribe(sources => { this.VideoSources = sources; this.cdr.markForCheck(); }),
      // The camera and screen share, and which of them the call offers: the composer's Camera and Share follow both.
      this.realtime.Captures$.subscribe(states => this.onCapturesChanged(states)),
      this.realtime.CaptureOffers$.subscribe(offers => { this.CaptureOffers = offers; this.recomputeUi(); }),
      // The call's microphone and the ones it can move to: the composer's device menu lists them.
      this.realtime.Microphone$.subscribe(microphone => this.onMicrophoneChanged(microphone)),
      // The minimized call bar can change mute while this panel is hidden or unmounted.
      this.realtime.MicrophoneMuted$.subscribe(muted => {
        this.Muted = muted;
        this.FocusPillMuted = muted;
        this.cdr.markForCheck();
      }),
      // The panels of the page on screen, which the Share menu offers under "This panel"; a shared one that goes away
      // ends its share.
      this.sharePanelRegistry.PanelsFor$(this.hostRef.nativeElement).subscribe(panels => {
        this.SharePanels = panels;
        this.cdr.markForCheck();
      }),
      this.sharePanelRegistry.Removed$.subscribe(key => this.onSharePanelRemoved(key)),
      // Live/idle flips: reset/ratchet disclosure + re-evaluate the review-vs-live branch.
      this.realtime.Active$.subscribe(active => this.onActiveChanged(active)),
      // Connection lifecycle drives chrome (the `connecting` loader) + the public output.
      this.realtime.ConnectionState$.subscribe(state => this.onConnectionStateChanged(state)),
      // Why the call shows no avatar its agent asked for: once per call, after it connects.
      this.realtime.AvatarNotice$.subscribe(notice => this.onAvatarNotice(notice))
    );
    if (this.realtime.InFlightClientTools$) {
      this.subs.push(
        this.realtime.InFlightClientTools$.subscribe(tools => {
          this.inFlightClientTools = tools;
          this.pushCardsWorkingState();
        })
      );
    }
  }

  /** The runtime's notice for this call (`null` when none). */
  private avatarNotice: RealtimeAvatarNotice | null = null;

  /** The notice the user dismissed or that hid itself; this call does not show it again. */
  private avatarNoticeDone: RealtimeAvatarNotice | null = null;

  /** Hides the notice {@link AVATAR_NOTICE_VISIBLE_MS} after it appears. */
  private avatarNoticeTimer: ReturnType<typeof setTimeout> | null = null;

  /**
   * Why this live call shows no avatar its agent asked for, while the notice shows: from the moment the call connects
   * until the user dismisses it or it hides itself. `null` otherwise, when {@link ShowAvatarNotice} is off, and always in review.
   */
  public get AvatarNotice(): RealtimeAvatarNotice | null {
    const notice = this.avatarNotice;
    return this.ShowAvatarNotice && notice && notice !== this.avatarNoticeDone && !this.IsReviewing ? notice : null;
  }

  /**
   * The notice's line, in the host's words when it gave some ({@link AvatarNoticeLabels}); a notice without a reason (one
   * this version doesn't know) reads the call's line for it.
   */
  public get AvatarNoticeMessage(): string {
    const notice = this.AvatarNotice;
    return notice ? AvatarNoticeText(notice.Reason ?? null, this.AvatarNoticeLabels, this.AgentName) : '';
  }

  /** The user dismissed the notice: it does not come back in this call. */
  public OnAvatarNoticeDismissed(): void {
    this.finishAvatarNotice();
  }

  /** A new notice starts its timer; a call's end (`null`) takes it away. */
  private onAvatarNotice(notice: RealtimeAvatarNotice | null): void {
    if (notice === this.avatarNotice) {
      return;
    }
    this.clearAvatarNoticeTimer();
    this.avatarNotice = notice;
    if (notice && notice !== this.avatarNoticeDone) {
      this.avatarNoticeTimer = setTimeout(() => this.ngZone.run(() => this.finishAvatarNotice()), AVATAR_NOTICE_VISIBLE_MS);
    }
    this.cdr.markForCheck();
  }

  /** Hides the current notice for the rest of its call. */
  private finishAvatarNotice(): void {
    this.clearAvatarNoticeTimer();
    this.avatarNoticeDone = this.avatarNotice;
    this.cdr.markForCheck();
  }

  private clearAvatarNoticeTimer(): void {
    if (this.avatarNoticeTimer !== null) {
      clearTimeout(this.avatarNoticeTimer);
      this.avatarNoticeTimer = null;
    }
  }

  /** The video sources the agent can or could see right now (see {@link RealtimeSessionService.VideoSources$}). */
  public VideoSources: readonly VideoSourceState[] = [];

  /**
   * The video sources surfaced to `<mj-realtime-perception-chip>`.
   * By default (`ShowPerceptionChip = false`), the chip only appears when the user has an active camera or
   * screen capture (`CameraOn`, `Sharing`, or an enabled `'camera'` / `'screen'` source), preventing
   * background channel bridges from cluttering pure-voice calls.
   */
  public get VisibleVideoSources(): readonly VideoSourceState[] {
    const hasUserCapture =
      this.CameraOn ||
      this.Sharing ||
      this.VideoSources.some((s) => (s.Kind === 'camera' || s.Kind === 'screen') && s.Enabled);
    if (!this.ShowPerceptionChip && !hasUserCapture) {
      return [];
    }
    return this.VideoSources;
  }

  /** The user's camera and screen share (see {@link RealtimeSessionService.Captures$}). */
  public CaptureStates: RealtimeCaptureStates = REALTIME_CAPTURES_OFF;

  /** Which captures the call offers (see {@link RealtimeSessionService.CaptureOffers$}); the composer shows Camera and Share from it. */
  public CaptureOffers: RealtimeCaptureOffers = REALTIME_CAPTURE_OFFERS_NONE;

  /** Whether the camera is on or starting: the composer's Camera button reads as on. */
  public get CameraOn(): boolean {
    return isCapturing(this.CaptureStates.Camera);
  }

  /** The camera while the user checks it, before the agent sees it; `null` otherwise. The camera check card shows it. */
  public get CameraCheck(): RealtimeCaptureState | null {
    return this.CaptureStates.Camera.Checking ? this.CaptureStates.Camera : null;
  }

  /** The camera check's "Turn on camera": the agent sees the camera from now on. */
  public OnCameraCheckConfirmed(): void {
    this.realtime.ConfirmCamera();
  }

  /** The camera check's "Not now": the camera turns off. */
  public OnCameraCheckDeclined(): void {
    this.realtime.StopCamera();
  }

  /** Moves the camera being checked to another device: the camera check's picker. */
  public readonly SwitchCheckedCamera = (deviceId: string): Promise<RealtimeCaptureState> => this.realtime.SwitchCamera(deviceId);

  /** Whether a share is on or starting: the composer's Share button reads as sharing. */
  public get Sharing(): boolean {
    return isCapturing(this.CaptureStates.Screen);
  }

  /**
   * True when any active capture channel (`ScreenShare` or `Camera`) has a standing user consent
   * prompt (`Status === 'asked'`), so a compact floating call card expands to show the PiP prompt.
   */
  public get HasPendingCapturePrompt(): boolean {
    if (this.IsReviewing || this.Ui.surfaceOnly) {
      return false;
    }
    for (const channel of this.captureChannelSubs.keys()) {
      if (channel.Model.View.Status === 'asked') {
        return true;
      }
    }
    return false;
  }

  /**
   * The composer's Camera button. The session starts or stops the camera; its channel's box shows it, or why it could not
   * start.
   */
  public OnCameraToggled(on: boolean): void {
    if (on) {
      void this.realtime.StartCamera();
    } else {
      this.realtime.StopCamera();
    }
    this.ControlInvoked.emit('camera');
  }

  /** The app's shareable panels: what the Share menu offers under "This panel", and the panel a pick names. */
  private readonly sharePanelRegistry = inject(SharePanelRegistry);

  /**
   * The panels of the page the Share menu offers under "This panel": those on screen, in page order, leaving out any that
   * holds this call. Empty where the browser cannot share a single panel.
   */
  public SharePanels: readonly MediaSharePanel[] = [];

  /** The key of the panel being shared, while a share of one panel starts or runs; `null` otherwise. */
  private sharedPanelKey: string | null = null;

  /**
   * The composer's Share button or menu: the session asks the browser's picker, offering the kind of surface picked first,
   * or this tab, to share the picked panel alone.
   */
  public OnShareRequested(request: MediaShareRequest): void {
    if (request.Kind === 'display') {
      void this.realtime.StartScreenShare(request.PreferredSurface ? { PreferredSurface: request.PreferredSurface } : undefined);
    } else {
      this.startPanelShare(request.PanelKey);
    }
    this.ControlInvoked.emit('share');
  }

  /** Only an active share in PiP has a compact alternative. A permission request must always remain visible. */
  public get ScreenSharePip(): RealtimeScreenShareChannel | null {
    if (this.IsReviewing || this.Ui.surfaceOnly || this.ChannelFocusMode || this.CaptureStates.Screen.Status !== 'on'
        || this.SurfaceStage.Placements.get(REALTIME_SCREEN_SHARE_CHANNEL_NAME) !== 'pip') return null;
    const channel = this.SurfaceStage.PluginFor(REALTIME_SCREEN_SHARE_CHANNEL_NAME);
    return channel instanceof RealtimeScreenShareChannel ? channel : null;
  }

  private readonly injector = inject(Injector);

  /** Both actions replace their button. Move focus to its counterpart after the stage has rendered. */
  public SetSharePreviewMinimized(minimized: boolean): void {
    const share = this.ScreenSharePip;
    if (!share) return;
    if (this.FloatingCall) {
      this.PreviewOpened = !minimized;
    } else {
      share.Model.PreviewMinimized = minimized;
    }
    afterNextRender(() => {
      const host: HTMLElement = this.hostRef.nativeElement;
      host.querySelector<HTMLButtonElement>(minimized ? '.share-preview-restore' : '.share-preview-minimize')?.focus({ preventScroll: true });
    }, { injector: this.injector });
  }

  /** Pending agent screen-share ask so compact/floating call bubbles always display it even if ScreenShare is in a tab. */
  public get PendingScreenShareAsk(): { Channel: RealtimeScreenShareChannel; Reason: string | null } | null {
    if (this.IsReviewing || this.Ui.surfaceOnly || this.CaptureStates.Screen.Status === 'on' || this.CaptureStates.Screen.Status === 'starting') {
      return null;
    }
    const channel = this.SurfaceStage.PluginFor(REALTIME_SCREEN_SHARE_CHANNEL_NAME);
    if (!(channel instanceof RealtimeScreenShareChannel) || channel.Model.View.Status !== 'asked') {
      return null;
    }
    return { Channel: channel, Reason: channel.Model.View.Reason };
  }

  /** User accepted the floating screen-share prompt. */
  public OnApproveScreenShareAsk(): void {
    this.OnShareRequested({ Kind: 'display' });
  }

  /** User dismissed the floating screen-share prompt. */
  public OnDeclineScreenShareAsk(): void {
    this.PendingScreenShareAsk?.Channel.Model.Decline();
    this.cdr.markForCheck();
  }

  /** Stop sharing from the source chip, minimized preview or composer. */
  public OnStopShareRequested(): void {
    this.TabControl.Revoke();
    this.realtime.StopScreenShare();
    this.ControlInvoked.emit('share');
  }

  /** Shares one panel of the page, named by its label. A panel that went away since the menu listed it shares nothing. */
  private startPanelShare(key: string): void {
    const panel = this.sharePanelRegistry.Get(key);
    if (!panel) {
      return;
    }
    this.sharedPanelKey = key;
    void this.realtime.StartScreenShare({ Panel: panel.Element, PanelLabel: panel.Label });
  }

  /**
   * A panel went away, such as the whiteboard when its channel leaves the call. When it is the one shared, the share ends:
   * no frame comes from an element that is gone. A panel that is only out of sight keeps its share.
   */
  private onSharePanelRemoved(key: string): void {
    if (key === this.sharedPanelKey) {
      this.sharedPanelKey = null;
      this.realtime.StopScreenShare();
    }
  }

  /** The captures changed: the composer follows them, and a share that is over no longer holds its panel. */
  private onCapturesChanged(states: RealtimeCaptureStates): void {
    if (states.Screen.Status !== 'on') this.PreviewOpened = false;
    this.CaptureStates = states;
    if (!isCapturing(states.Screen)) {
      this.sharedPanelKey = null;
    }
    this.refreshCallDevices();
    this.cdr.markForCheck();
  }

  /** The call's microphone (see {@link RealtimeSessionService.Microphone$}). */
  private microphone: RealtimeMicrophoneState = REALTIME_MICROPHONE_NONE;

  /** The microphone and the camera the user picked in the device menu, each while the call switches to it. */
  private switchingTo: { microphone: string | null; camera: string | null } = { microphone: null, camera: null };

  /**
   * The microphones and cameras the composer's device menu offers: the call's microphones, and its cameras while the
   * camera is open (a browser names cameras only once the user has allowed one).
   */
  public CallDevices: readonly MediaDevice[] = [];

  /** The microphone the device menu shows: the one being switched to, else the one in use. */
  public get SelectedMicrophoneID(): string | null {
    return this.switchingTo.microphone ?? this.microphone.DeviceID ?? null;
  }

  /** The camera the device menu shows: the one being switched to, else the one in use. */
  public get SelectedCameraID(): string | null {
    return this.switchingTo.camera ?? this.CaptureStates.Camera.DeviceID ?? null;
  }

  /**
   * What the call says while no microphone works: the call lost its microphone (the one in use failed and so did the
   * default, or the last one went away), so the agent hears nothing until the user picks one in the device menu. Shown
   * under the banner for as long as that lasts. `null` while the microphone works, outside a call, and always in review.
   */
  public get MicrophoneNotice(): string | null {
    const failure = this.microphone.Failure;
    if (!failure || this.IsReviewing) {
      return null;
    }
    const line = failure === 'denied' ? MICROPHONE_NOTICE_TEXT.Blocked : MICROPHONE_NOTICE_TEXT.Lost;
    return line.split('{Agent}').join(this.AgentName);
  }

  /**
   * A microphone or camera picked in the composer's device menu: the session switches to it. The menu shows the pick
   * while the switch runs, then the device in use: the new one, or the old one when the new one could not open. A pick of
   * the device in use changes nothing. While no microphone works, the session opens the picked microphone, and the menu
   * then shows it, or none when it could not open.
   */
  public async OnDeviceSelected(selection: MediaDeviceSelection): Promise<void> {
    if (selection.Kind !== 'microphone' && selection.Kind !== 'camera') {
      return;
    }
    const kind = selection.Kind;
    const inUse = kind === 'microphone' ? this.microphone.DeviceID : this.CaptureStates.Camera.DeviceID;
    if (selection.DeviceID === inUse && this.switchingTo[kind] === null) {
      return;
    }
    this.ControlInvoked.emit('devices');
    this.switchingTo = { ...this.switchingTo, [kind]: selection.DeviceID };
    this.cdr.markForCheck();
    try {
      if (kind === 'microphone') {
        await this.realtime.SwitchMicrophone(selection.DeviceID);
      } else {
        await this.realtime.SwitchCamera(selection.DeviceID);
      }
    } finally {
      if (this.switchingTo[kind] === selection.DeviceID) {
        this.switchingTo = { ...this.switchingTo, [kind]: null };
      }
      this.cdr.markForCheck();
    }
  }

  /** The microphone changed: the device menu follows it. */
  private onMicrophoneChanged(microphone: RealtimeMicrophoneState): void {
    this.microphone = microphone;
    this.refreshCallDevices();
    this.cdr.markForCheck();
  }

  /** Lists the call's microphones and its cameras for the device menu, as a new list only when one of them changed. */
  private refreshCallDevices(): void {
    const cameras = this.CaptureStates.Camera.Devices ?? [];
    const devices = [...this.microphone.Devices, ...cameras];
    const same = devices.length === this.CallDevices.length && devices.every((d, i) => d === this.CallDevices[i]);
    if (!same) {
      this.CallDevices = devices;
    }
  }

  /**
   * The user switched one of the agent's video sources on or off in the "agent can see" chip. The session
   * applies it (and remembers it per channel) and tells the agent.
   */
  public OnVideoSourceToggled(toggle: RealtimePerceptionToggle): void {
    this.realtime.SetVideoSourceEnabled(toggle.SourceID, toggle.Enabled);
  }

  /**
   * The user picked the video source the agent sees in the "agent can see" chip, or let the call choose again (`null`).
   * The session's arbiter applies it and tells the agent.
   */
  public OnVideoSourcePicked(sourceId: string | null): void {
    this.realtime.SelectVideoSource(sourceId);
  }

  /**
   * The user moved to another channel's tab (or to a tab that is not a channel). When the model can watch only one
   * video source, the channel the user is looking at is the one it sees.
   */
  public OnActiveChannelChange(channelKey: string | null): void {
    this.realtime.SetFocusedChannel(channelKey);
  }

  ngAfterViewChecked(): void {
    this.reportPresenterSlot();
  }

  /** Reports the agent's place in the call when the element changed (the chrome switched, or the call body changed). */
  private reportPresenterSlot(): void {
    const element = this.presenterSlotRef?.nativeElement ?? null;
    if (element === this.reportedPresenterSlot) {
      return;
    }
    this.reportedPresenterSlot = element;
    // The view was just checked and the stage binds the slot, so it hears about it in a fresh turn.
    queueMicrotask(() => {
      this.PresenterSlot = element;
      this.cdr.markForCheck();
    });
  }

  ngAfterViewInit(): void {
    this.viewReady = true;
    this.startResizeObserver();
    this.flushPendingChannelTabs();
    this.registerReviewTabs();
  }

  // ── Declarative UI config: inputs → signals → resolved view-model ────────────

  /**
   * Writes one individually-bound UI input into {@link _uiInputs} and re-resolves the
   * view-model. `undefined` clears the slot (so the {@link UiConfig} bag / default applies).
   * Called by every dedicated `@Input()` setter.
   *
   * @param key   the {@link RealtimeUiInputs} field to set
   * @param value the bound value, or `undefined` to clear the override
   */
  private setUiInput<K extends keyof RealtimeUiInputs>(key: K, value: RealtimeUiInputs[K] | undefined): void {
    if (value === undefined) {
      delete this._uiInputs[key];
    } else {
      this._uiInputs[key] = value;
    }
    this.recomputeUi();
  }

  /**
   * The effective consumer inputs: the {@link UiConfig} bag with the individually-bound
   * inputs layered ON TOP, so a dedicated `@Input()` always wins over its bag entry.
   */
  private get mergedUiInputs(): RealtimeUiInputs {
    const inputs = { ...(this._uiConfigBag ?? {}), ...this._uiInputs };
    return this.realtime?.SupportsTextInput === false ? { ...inputs, allowTyping: false } : inputs;
  }

  /**
   * Maps the runtime {@link RealtimeConnectionState} onto the resolver's
   * {@link RealtimeUiConnectionState}. `'closed'` (no live call) maps to `'idle'`; the
   * other states pass through 1:1.
   */
  private mapConnectionState(state: RealtimeConnectionState): RealtimeUiConnectionState {
    return state === 'closed' ? 'idle' : state;
  }

  /**
   * Builds the live {@link RealtimeUiSignals} the resolver consumes, reading current facts
   * from the disclosure model, the session/channel state, review mode, focus mode, and the
   * {@link ResizeObserver}-measured width. Pure read — no side effects.
   */
  private buildSignals(): RealtimeUiSignals {
    // Defensive: this can be reached before every dependency is wired (field-init / early
    // change-detection). Fall back to the dependency-free baseline rather than throw — the
    // next recompute, once everything exists, produces the real value.
    const disclosure = this.Disclosure;
    if (!disclosure) {
      return DEFAULT_REALTIME_UI_SIGNALS;
    }
    const reviewing = this.IsReviewing;
    return {
      ContainerWidthPx: this.containerWidthPx ?? 0,
      // Text intent = the user EXPLICITLY asked to see text this session — i.e. captions are on
      // (the captions toggle, the hero's "Show the conversation", RevealText(), and SetCaptions()
      // all route through ShowCaptions). NOT the disclosure ratchet: a power user still opens to
      // the calm orb until they ask for text, matching the historical ShowHero = !ShowCaptions.
      // While the agent's video presents, captions alone keep the hero (they run over the video);
      // only asking for the conversation opens the thread.
      TextRevealed: this.ShowCaptions && (this.conversationShown || !this.PresenterOnStage),
      DisclosureShowThread: disclosure.ShowThread,
      DisclosureShowPanel: disclosure.ShowPanel,
      DisclosureShowGear: disclosure.ShowGear,
      // A surface to populate: the on-demand Details peek, or review (always has a surface).
      SurfacePanelEarned: this.DetailsPeek || reviewing,
      hasChannels: (this.realtime?.ActiveChannels ?? []).some(c => c.HasSurface()),
      HasActivity: (this.State?.Cards?.length ?? 0) > 0,
      DevMode: this.DevMode,
      IsReviewing: reviewing,
      channelFocus: this.ChannelFocusMode,
      ConnectionState: this.mapConnectionState(this.currentConnectionState)
    };
  }

  /**
   * Re-resolves {@link Ui} from the merged inputs + current signals and emits the chrome /
   * connection-state outputs when they actually change. Safe to call on any of the wired
   * change sources (input write, disclosure ratchet, connection flip, resize, channel set);
   * the resolver is pure so redundant calls are cheap. Always marks for check.
   */
  private recomputeUi(): void {
    const next = ResolveRealtimeUi(this.mergedUiInputs, this.buildSignals());
    const prevChrome = this._ui.chrome;
    this._ui = next;
    // The host just took typing away: close an open dock (the composer keeps its draft).
    if (!next.allowTyping && this.ComposerOpen) {
      this.ComposerOpen = false;
    }
    if (next.chrome !== prevChrome) {
      this.ChromeChanged.emit(next.chrome);
    }
    // The panel's area may have just hidden, or, while it waited for room, been hidden for another reason too.
    this.resetPanelCollapseUnlessWaitingForRoom();
    this.cdr.markForCheck();
  }

  /** Connection lifecycle changed: store it, re-resolve chrome, and surface the public output. */
  private onConnectionStateChanged(state: RealtimeConnectionState): void {
    if (state === this.currentConnectionState) {
      return;
    }
    this.currentConnectionState = state;
    this.ConnectionStateChanged.emit(this.mapConnectionState(state));
    this.pushCardsWorkingState();
    this.recomputeUi();
  }

  // ── Container-width observation (drives the auto orb ↔ console graduation) ────

  /**
   * Starts observing the rendered overlay element's width so the resolver can graduate
   * `'auto'` chrome to a console when the host gives it room. Guards SSR / environments
   * without `ResizeObserver` (plain-node tests) — there the width simply stays 0 (an orb in
   * auto), which is the safe ambient default. Idempotent.
   */
  private startResizeObserver(): void {
    if (this.resizeObserver || typeof ResizeObserver !== 'function') {
      return;
    }
    const el = this.overlayElement() ?? (this.hostRef.nativeElement as HTMLElement);
    if (!el) {
      return;
    }
    // Seed an immediate measurement so the first resolve sees a real width. Deferred to a
    // microtask (same reasoning as OnPanelWideChanged above): ngAfterViewInit runs inside the
    // SAME change-detection pass that already checked bindings derived from Ui (e.g. the
    // template's `@if (ShowPanelArea)` and `[Compact]`) using the field-initializer's width-0
    // baseline. Recomputing synchronously here can flip chrome orb→console mid-pass and trip
    // ExpressionChangedAfterItHasBeenCheckedError (NG0100). Landing the seed measurement in a
    // fresh microtask lets it recompute in its own CD cycle instead.
    Promise.resolve().then(() => {
      this.applyContainerWidth(el.getBoundingClientRect ? el.getBoundingClientRect().width : 0);
    });
    this.resizeObserver = new ResizeObserver(entries => {
      const width = entries[0]?.contentRect?.width ?? 0;
      this.ngZone.run(() => Promise.resolve().then(() => this.applyContainerWidth(width)));
    });
    this.resizeObserver.observe(el);
  }

  /** Adopts a new measured width and re-resolves only when it actually changed. */
  private applyContainerWidth(width: number): void {
    const rounded = Math.round(width);
    if (rounded === this.containerWidthPx) {
      return;
    }
    this.containerWidthPx = rounded;
    this.recomputeUi();
  }

  /** Disconnects the container-width observer. */
  private stopResizeObserver(): void {
    this.resizeObserver?.disconnect();
    this.resizeObserver = null;
  }

  // ── Surface-panel sizing (flex layout + pointer-drag handle; width persisted per-user) ──
  //
  // The panel width is a PLAIN FIELD rendered via [style.width.px] — there is no split
  // library with its own internal size state to fight. The resize handle uses the same
  // mechanics as ui-components' slide-panel (`MjSlidePanelComponent`): mousedown →
  // document mousemove/mouseup registered OUTSIDE Angular, live clamp while dragging,
  // adopt + persist on release. A bare CLICK cannot move the panel by construction
  // (width follows the pointer delta) and the click-vs-drag guard keeps it from being
  // adopted or persisted.

  /**
   * Whether the surface panel is collapsed to its slim strip, as the panel reports it. A panel created again starts this
   * way (the overlay binds the panel's `Collapsed`). Back to `false` while the panel's area is hidden for any reason but
   * room, so the panel comes back expanded after Details, a channel on the stage or a review turning into a live call,
   * and as the user left it when only the call's width hid it.
   */
  public PanelCollapsed = false;
  /**
   * Wide tier active (a content tab is focused) — drives the DEFAULT width only. The panel reports it when it flips; a
   * panel created again also sets it from the tab it lands on.
   */
  public PanelWide = false;
  /** The user's explicit dragged width (persisted); null = follow the default tiers. */
  private userPanelWidth: number | null = null;
  /** Current expanded panel width in px (rendered as the panel's inline width). */
  public PanelWidthPx = SURFACE_PANEL_DEFAULT_WIDTH;
  /** True while the resize handle is mid-drag (brand-tints the handle). */
  public IsPanelResizing = false;
  private panelResizeStartX = 0;
  private panelResizeStartWidth = 0;
  private boundPanelResizeMove = this.onPanelResizeMove.bind(this);
  private boundPanelResizeEnd = this.onPanelResizeEnd.bind(this);
  private hostRef = inject(ElementRef);
  private ngZone = inject(NgZone);

  /** The panel's rendered width: slim strip when collapsed, otherwise the current width. */
  public get PanelAreaSize(): number {
    return this.PanelCollapsed ? SURFACE_PANEL_COLLAPSED_WIDTH : this.PanelWidthPx;
  }

  /**
   * Resizing is meaningless while collapsed or when the surface fills (focus mode), and a
   * host may hard-disable it via `[AllowResize]="false"`. The resolver has no resize output,
   * so this reads the host flag directly (defaulting to the historical `true`), which keeps
   * drag available in review too.
   */
  public get PanelResizeDisabled(): boolean {
    const hostAllows = this.mergedUiInputs.allowResize ?? DEFAULT_REALTIME_UI_INPUTS.allowResize;
    return this.PanelCollapsed || this.ChannelFocusMode || this._ui.surfaceOnly || !hostAllows;
  }

  /**
   * The host's ceiling on developer links (`[ShowDevLinks]` / the bag), for the banner's gear toggle. Not the
   * resolved `Ui.showDevLinks`: that one is already ANDed with {@link DevMode}, which the toggle itself sets, so
   * binding it would hide the toggle until it was on.
   */
  public get AllowDevLinks(): boolean {
    return this.mergedUiInputs.showDevLinks ?? DEFAULT_REALTIME_UI_INPUTS.showDevLinks;
  }

  public OnPanelCollapsedChange(collapsed: boolean): void {
    this.PanelCollapsed = collapsed;
    this.cdr.markForCheck();
  }

  /**
   * Resets {@link PanelCollapsed} while the panel's area is hidden for any reason but room. Details, a channel taking the
   * stage and a reviewed session turning into a live call hide the panel on purpose, and what brings it back asks to see
   * it, so it comes back expanded (#5387). A call that only got too narrow asked for nothing, so the panel comes back as
   * the user left it (#5433). Runs when the panel goes away and on every re-resolve, so a panel that waits for room and
   * is then hidden on purpose (Details closed meanwhile) comes back expanded too. No binding reads PanelCollapsed while
   * the area is hidden, so a change here trips no NG0100 check.
   */
  private resetPanelCollapseUnlessWaitingForRoom(): void {
    if (!this.ShowPanelArea && !this._ui.SurfacePanelWaitsForRoom) {
      this.PanelCollapsed = false;
    }
  }

  /** Wide-tier flips only move the DEFAULT width — an explicit user width always wins. */
  public OnPanelWideChanged(wide: boolean): void {
    this.PanelWide = wide;
    if (this.userPanelWidth === null) {
      // This can fire synchronously from the surface-tabs child during the FIRST change-detection
      // pass, while hostWidth() transitions 0 → real across that same pass — setting the bound width
      // inline then trips ExpressionChangedAfterItHasBeenCheckedError (380 → 308). Defer to a
      // microtask so the recompute lands in a fresh CD cycle. (Drag/reset handlers stay synchronous —
      // those run on real user events, not during CD.)
      Promise.resolve().then(() => {
        if (this.userPanelWidth === null) {
          this.PanelWidthPx = DefaultSurfacePanelWidth(this.PanelWide, this.hostWidth());
          this.cdr.markForCheck();
        }
      });
      return;
    }
    this.cdr.markForCheck();
  }

  /** Mousedown on the resize handle: capture the start state and track the pointer document-wide. */
  public OnPanelResizeStart(event: MouseEvent): void {
    if (this.PanelResizeDisabled) {
      return;
    }
    event.preventDefault();
    this.IsPanelResizing = true;
    this.panelResizeStartX = event.clientX;
    this.panelResizeStartWidth = this.PanelWidthPx;
    document.body.style.cursor = 'col-resize';
    document.body.style.userSelect = 'none';
    this.ngZone.runOutsideAngular(() => {
      document.addEventListener('mousemove', this.boundPanelResizeMove);
      document.addEventListener('mouseup', this.boundPanelResizeEnd);
    });
    this.cdr.markForCheck();
  }

  /** Live drag: panel width follows the pointer delta, clamped to [min, 70% of the overlay]. */
  private onPanelResizeMove(event: MouseEvent): void {
    if (!this.IsPanelResizing) {
      return;
    }
    this.PanelWidthPx = SurfacePanelDragWidth(
      this.panelResizeStartWidth, this.panelResizeStartX, event.clientX, this.hostWidth()
    );
    this.ngZone.run(() => this.cdr.markForCheck());
  }

  /**
   * Release: a genuine DRAG adopts the width as the user's explicit preference and
   * persists it (debounced); a bare CLICK (movement under the tolerance) restores the
   * start width and persists nothing — the handle never snaps on a click.
   */
  private onPanelResizeEnd(event: MouseEvent): void {
    if (!this.IsPanelResizing) {
      return;
    }
    this.teardownPanelResize();
    let resizedTo: number | null = null;
    if (IsSurfacePanelDrag(this.panelResizeStartX, event.clientX)) {
      this.userPanelWidth = this.PanelWidthPx;
      this.persistPanelWidth(this.PanelWidthPx);
      resizedTo = this.PanelWidthPx;
    } else {
      this.PanelWidthPx = this.panelResizeStartWidth;
    }
    this.ngZone.run(() => {
      this.IsPanelResizing = false;
      // Surface the new width to the host only on a genuine drag (not a bare click).
      if (resizedTo !== null) {
        this.SurfacePanelResized.emit(resizedTo);
      }
      this.cdr.markForCheck();
    });
  }

  /** Double-click the handle: back to the default tier width; persist the reset. */
  public OnPanelResizeReset(): void {
    this.userPanelWidth = null;
    this.PanelWidthPx = DefaultSurfacePanelWidth(this.PanelWide, this.hostWidth());
    this.persistPanelWidth(null);
    this.cdr.markForCheck();
  }

  /** Removes the document-wide drag listeners and restores the body cursor/selection. */
  private teardownPanelResize(): void {
    document.removeEventListener('mousemove', this.boundPanelResizeMove);
    document.removeEventListener('mouseup', this.boundPanelResizeEnd);
    document.body.style.cursor = '';
    document.body.style.userSelect = '';
  }

  /**
   * The overlay's measurable width for clamping. The component host is
   * `display: contents` (zero rect) — measure the rendered `.call-overlay` div instead.
   */
  private hostWidth(): number {
    const host = this.hostRef.nativeElement as HTMLElement;
    const el = (host.firstElementChild as HTMLElement | null) ?? host;
    return el.getBoundingClientRect ? el.getBoundingClientRect().width : 0;
  }

  /** Reads the persisted width once per overlay instance (no-op when the engine isn't configured). */
  private loadPanelWidthPref(): void {
    try {
      const pref = ParseSurfacePanelPref(UserInfoEngine.Instance.GetSetting(SURFACE_PANEL_PREF_KEY));
      if (pref) {
        this.userPanelWidth = pref.Width;
        // hostWidth() is 0 before first layout — the clamp then enforces only the
        // minimum, and the 70% cap re-applies on the next real drag.
        this.PanelWidthPx = ClampSurfacePanelWidth(pref.Width, this.hostWidth());
        this.cdr.markForCheck();
      }
    } catch {
      // UserInfoEngine not configured (plain-node tests / early bootstrap) — default tiers apply.
    }
  }

  /** Persists the width preference server-side (debounced); reset serializes {"width":null}. */
  private persistPanelWidth(width: number | null): void {
    try {
      UserInfoEngine.Instance.SetSettingDebounced(SURFACE_PANEL_PREF_KEY, SerializeSurfacePanelPref(width));
    } catch {
      // engine unavailable — width still applies for this session
    }
  }

  // ── Progressive disclosure (the console that grows with you) ────────────────

  /**
   * True while the PURE-AUDIO hero (the orb) owns the main column. Now reads from the
   * resolved view-model ({@link Ui}): the resolver decides hero-vs-thread from the
   * effective chrome + text intent + review, so host inputs (`[Chrome]`,
   * `[AllowTextReveal]`, the breakpoint) gate it. Review still always shows the thread.
   */
  public get ShowHero(): boolean {
    return this._ui.showHero;
  }

  /**
   * Whether the surface-panel area renders. Driven by the resolved {@link Ui.showSurfacePanel}
   * (console + earned + host's `[ShowSurfacePanel]`) OR review mode, which always carries the
   * panel. The Details toggle still earns the panel on demand (it flips `surfacePanelEarned`).
   */
  public get ShowPanelArea(): boolean {
    return this._ui.showSurfacePanel || this.IsReviewing;
  }

  /**
   * The Details (tabs) toggle is offered while live — it's the panel's one door — unless the host turned the surface
   * panel off. Reads the host ceiling, not the resolved {@link Ui.showSurfacePanel}: that one also needs the panel to be
   * earned, and Details is what earns it (same shape as {@link AllowDevLinks}).
   */
  public get ShowDetailsControl(): boolean {
    return !this.IsReviewing && !IsNarrowRealtimeViewport() && (this.mergedUiInputs.showSurfacePanel ?? DEFAULT_REALTIME_UI_INPUTS.showSurfacePanel);
  }

  /**
   * @deprecated The overlay no longer renders the active-channels strip: the surface panel's tabs list the same
   * channels. Always `false`.
   */
  public get ChannelStripVisible(): boolean {
    return false;
  }

  /**
   * Whether the surface panel's Activity tab should be shown. Reads the resolved
   * {@link Ui.showActivityTab} (host's `[ShowActivityRail]` AND activity/review AND console)
   * OR review mode — a past session's activity is always relevant even before the resolver's
   * console gate would otherwise allow it.
   */
  public get ShowActivityTab(): boolean {
    return this._ui.showActivityTab || this.IsReviewing;
  }

  /** Reads the persisted disclosure milestones (tolerant; defaults to day one). */
  private loadDisclosurePref(): void {
    try {
      this.Disclosure.Load(UserInfoEngine.Instance.GetSetting(REALTIME_UX_PREF_KEY));
    } catch {
      // UserInfoEngine not configured (plain-node tests / early bootstrap) — day-one defaults.
      this.Disclosure.Load(null);
    }
  }

  /** Reads the persisted text-vs-orb preference (tolerant; default = voice-first OFF). */
  private loadCaptionsPref(): void {
    try {
      this.ShowCaptions = UserInfoEngine.Instance.GetSetting(RealtimeSessionOverlayComponent.captionsPrefKey) === 'true';
    } catch {
      // UserInfoEngine not configured — voice-first default applies.
    }
  }

  /** Persists the text-vs-orb preference (debounced, best-effort). */
  private persistCaptionsPref(): void {
    try {
      UserInfoEngine.Instance.SetSettingDebounced(RealtimeSessionOverlayComponent.captionsPrefKey, String(this.ShowCaptions));
    } catch {
      // engine unavailable — the preference still applies for this session
    }
  }

  /** Persists the disclosure milestones server-side (debounced, best-effort). */
  private persistDisclosure(serialized: string): void {
    try {
      UserInfoEngine.Instance.SetSettingDebounced(REALTIME_UX_PREF_KEY, serialized);
    } catch {
      // engine unavailable — the ratchet still applies for this browser session
    }
  }

  /**
   * Merged-state change: re-render only. DELIBERATELY no disclosure raise — per product
   * direction, content never flips the console open: a running delegation is narrated
   * aloud, a finished artifact lands as a GLOWING (unfocused) tab, and the ONLY thing
   * that auto-reveals is a channel's first agent activity (the whiteboard demands eyes).
   * A pure-audio user stays in pure audio until THEY ask for more.
   */
  private onSessionStateChanged(): void {
    // State.Cards drives the resolver's hasActivity signal — re-resolve (also marks for check).
    this.pushCardsWorkingState();
    this.recomputeUi();
  }

  /**
   * The agent ACTED on a channel (a native channel tool call, ContextTool dispatch, or
   * accepted delegation artifact). Auto-reveals and switches to that channel's surface tab
   * whenever the agent switches resources or the panel is hidden/collapsed, while leaving
   * the user alone if they are already viewing that exact expanded channel tab.
   * Headless channels (no surface) never open the panel, and presenter video is placed once.
   */
  private onChannelActivity(plugin: BaseRealtimeChannelClient): void {
    if (this.IsReviewing) {
      return;
    }
    if (plugin.ShowsAgentVideo) {
      if (this.revealedPresenterKeys.has(plugin.ChannelName)) {
        return;
      }
      this.revealedPresenterKeys.add(plugin.ChannelName);
      this.revealPresenter(plugin);
      return;
    }
    if (!plugin.HasSurface()) {
      return;
    }

    const hadPanel = this.DetailsPeek && Boolean(this.surfaceTabs);
    const alreadyViewing =
      hadPanel &&
      !this.surfaceTabs!.Collapsed &&
      this.surfaceTabs!.ActiveTab.Key === plugin.ChannelName;

    if (!this.hasChannelTab(plugin)) {
      this.registerPluginChannelTab(plugin);
    }

    if (alreadyViewing) {
      return;
    }

    // The panel shows via the same on-demand mechanism Details uses. A stream handler (a tool call), not a
    // change-detection pass, so an existing panel reveals at once; any microtask-deferred RegisterChannelTab above is
    // ordered before that RevealChannel.
    this.openPanelOn({ Kind: 'channel', Key: plugin.ChannelName });
  }

  /** Whether the channel's tab and current plugin instance are already registered. */
  private hasChannelTab(plugin: BaseRealtimeChannelClient): boolean {
    if (this.SurfaceStage.PluginFor(plugin.ChannelName) !== plugin) {
      return false;
    }
    if (this.surfaceTabs) {
      return this.surfaceTabs.Model.Tabs.some(t => t.Key === plugin.ChannelName);
    }
    return this.pendingChannelTabs.some(t => t.Key === plugin.ChannelName);
  }

  /**
   * The agent's video arrived: its channel's surface goes where its row places it (the stage is the agent's place in the
   * call) and gets its tab, where it can be moved from, without opening the panel: the video shows in the call itself.
   */
  private revealPresenter(plugin: BaseRealtimeChannelClient): void {
    if (plugin.HasSurface()) {
      this.registerPluginChannelTab(plugin);
    }
    this.recomputeUi();
  }

  /** Active$ edges: session start resets the volatile level; session end ratchets + persists. */
  private onActiveChanged(active: boolean): void {
    if (active && !this.prevActive) {
      this.Disclosure.BeginSession();
      this.DetailsPeek = false;
      this.ComposerOpen = false; // typing is opt-in per session (voice-first)
      this.revealedPresenterKeys.clear();
      this.surfacedLiveChannelKeys.clear();
      this.pendingLanding = null;
      this.revealSequence++;
      this.startAudioVisualLoop();
    } else if (!active && this.prevActive) {
      this.persistDisclosure(this.Disclosure.RatchetOnSessionEnd());
      this.stopAudioVisualLoop();
    }
    this.prevActive = active;
    this.cdr.markForCheck();
  }

  // ── Audio-reactive visuals (the orb that vibrates like a speaker cone) ──────
  //
  // A requestAnimationFrame loop OUTSIDE Angular samples the client's audio meters
  // (RealtimeSessionService.GetAudioActivity → driver AnalyserNodes), runs the frame through
  // the smoothing state machine, and writes CSS custom properties + data attributes
  // straight onto the rendered overlay element — zero change detection per frame. CSS
  // gates on [data-audio-live]: with real metering the orb/EQ follow the waveform; when
  // the driver attached no meters the attribute stays 'false' and the turn-state-driven
  // keyframe animations keep working unchanged.

  /** Per-frame smoothing state (attack/decay envelopes + direction hysteresis). */
  private readonly audioSmoother = new RealtimeAudioVisualSmoother();
  private audioRafHandle: number | null = null;
  /** Last attribute values written (attributes are only touched on change). */
  private lastAudioLive: boolean | null = null;
  private lastDirection: RealtimeDirection | null = null;

  /** Starts the sampling loop (idempotent). Runs outside Angular — no CD per frame. */
  private startAudioVisualLoop(): void {
    if (this.audioRafHandle !== null || typeof requestAnimationFrame !== 'function') {
      return;
    }
    this.audioSmoother.Reset();
    this.ngZone.runOutsideAngular(() => {
      const tick = (): void => {
        this.audioRafHandle = requestAnimationFrame(tick);
        if (this.Hidden) {
          return; // minimized — skip the work, keep the loop armed
        }
        const frame = this.audioSmoother.Next(this.realtime.GetAudioActivity(), performance.now());
        this.applyAudioVisualFrame(frame);
      };
      this.audioRafHandle = requestAnimationFrame(tick);
    });
  }

  /** Audio meter configuration for compact bar chrome: 7 bars (matches MediaAudioMeterComponent default). */
  public readonly BarMeterSettings: MediaAudioMeterSettings = { BarCount: 7 };

  /** Live smoothed output/input audio level (`0..1`) polled at 60fps by `<mj-audio-meter>` in bar chrome. */
  private lastAudioLevel = 0;

  /** Callback passed to `<mj-audio-meter [Level]>` in bar chrome; returns the latest smoothed level `0..1`. */
  public readonly BarAudioLevel = (): number => this.lastAudioLevel;

  /** Returns the latest active caption text from `State` if non-empty, otherwise `HeroStateLabel(state)`. */
  public BarCaptionOrStatus(state: RealtimeConnectionState): string {
    const items = this.State.Items;
    for (let i = items.length - 1; i >= 0; i--) {
      const item = items[i];
      if (item.Kind === 'caption') {
        const text = item.Text.trim();
        if (text.length > 0) {
          return text;
        }
      }
    }
    return this.HeroStateLabel(state);
  }

  /** Bar-chrome microphone toggle: syncs mute state with `MediaControlsComponent`'s `MicrophoneOn` output. */
  public OnBarMicrophoneToggled(microphoneOn: boolean): void {
    this.SetMuted(!microphoneOn);
  }

  /** Stops the loop and returns the overlay to turn-state-driven animation. */
  private stopAudioVisualLoop(): void {
    if (this.audioRafHandle !== null) {
      cancelAnimationFrame(this.audioRafHandle);
      this.audioRafHandle = null;
    }
    this.audioSmoother.Reset();
    this.lastAudioLive = null;
    this.lastDirection = null;
    this.lastAudioLevel = 0;
    this.overlayElement()?.setAttribute('data-audio-live', 'false');
  }

  /** The rendered `.call-overlay` element (the :host is display:contents). */
  private overlayElement(): HTMLElement | null {
    const host = this.hostRef.nativeElement as HTMLElement;
    return (host.firstElementChild as HTMLElement | null) ?? null;
  }

  /** Writes one smoothed frame as CSS vars/attributes (attributes only on change). */
  private applyAudioVisualFrame(frame: RealtimeAudioVisualFrame | null): void {
    const el = this.overlayElement();
    if (!el) {
      return;
    }
    const live = frame !== null;
    if (live !== this.lastAudioLive) {
      this.lastAudioLive = live;
      el.setAttribute('data-audio-live', String(live));
    }
    if (!frame) {
      this.lastAudioLevel = 0;
      return;
    }
    this.lastAudioLevel = Math.max(frame.OutputLevel, frame.InputLevel);
    el.style.setProperty('--voice-out', frame.OutputLevel.toFixed(3));
    el.style.setProperty('--voice-in', frame.InputLevel.toFixed(3));
    for (let i = 0; i < frame.Bins.length; i++) {
      el.style.setProperty(`--eq-${i + 1}`, frame.Bins[i].toFixed(3));
    }
    if (frame.Direction !== this.lastDirection) {
      this.lastDirection = frame.Direction;
      el.setAttribute('data-voice-dir', frame.Direction);
    }
  }

  /** The strip's Details control: peek at (or hide) the surface panel on demand. */
  public OnDetailsToggled(): void {
    if (this.DetailsPeek) {
      this.hidePanel();
    } else {
      // Land on the marquee surface (channels lead the strip; Activity is pinned last).
      this.openPanelOn(FIRST_TAB_LANDING);
    }
    this.ControlInvoked.emit('surface');
  }

  /**
   * Hides the surface panel (ends the Details peek). A landing still waiting for the panel, or deferred on it, is
   * dropped with it: the next open says where it lands.
   */
  private hidePanel(): void {
    this.DetailsPeek = false;
    this.pendingLanding = null;
    this.revealSequence++;
    // DetailsPeek drives surfacePanelEarned — re-resolve (marks for check).
    this.recomputeUi();
  }

  /**
   * @deprecated The gear no longer offers densities and nothing in the overlay calls this; kept for hosts that do.
   * The gear popover picked an interface density — apply + persist + emit. `Simple` IS the
   * "pure audio" surface (the standalone headphones control was folded into the gear here): it
   * returns to the orb-only view AND makes it stick across refresh/next call, so picking it also
   * closes any open Details peek so the surface is genuinely orb-only — matching the old app-bar
   * "Pure audio" button exactly. In-session reveals ("Show the conversation", T-to-type, Details)
   * stay available and ephemeral; switching density back to Standard/Pro/Auto restores the console.
   */
  public OnDensityChanged(density: RealtimeUxDensity): void {
    this.Disclosure.SetDensity(density);
    this.persistDisclosure(SerializeUxMilestones(this.Disclosure.Milestones));
    if (density === 'simple') {
      this.hidePanel(); // Simple = pure audio: collapse the surface peek back to the bare orb.
    }
    this.DensityChanged.emit(density);
    this.ControlInvoked.emit('density');
    // Density (and possibly DetailsPeek) changed — re-resolve (marks for check).
    this.recomputeUi();
  }

  /** The hero's "Show the conversation" affordance — turns the text preference on, and opens the thread even over the agent's video. */
  public OnTextReveal(): void {
    if (!this._ui.allowTextReveal) {
      return;
    }
    this.conversationShown = true;
    this.OnCaptionsToggled(true);
    this.TextRevealed.emit();
    this.ControlInvoked.emit('reveal-text');
  }

  /** App-bar Minimize: hide the call view (CSS) — the call stays fully live. */
  public OnMinimize(): void {
    if (this.FloatingCall && this.FloatingHost) {
      this.FloatingHost.Collapse();
    } else {
      this.realtime.SetMinimized(true);
    }
    this.Minimized.emit();
    this.ControlInvoked.emit('minimize');
  }

  /** App-bar / strip End: tear the session down, then notify the host. */
  public async OnEndCall(): Promise<void> {
    if (this.EndingCall) {
      return;
    }
    this.EndingCall = true;
    this.cdr.markForCheck();
    this.ControlInvoked.emit('end');
    try {
      await this.realtime.EndRealtimeSession();
      this.Ended.emit();
    } finally {
      this.EndingCall = false;
      this.cdr.markForCheck();
    }
  }

  /** Maps the realtime state onto the hero orb's `data-state` (active turn-states only). */
  public HeroOrbState(state: RealtimeConnectionState): RealtimeAgentOrbState {
    return AgentOrbStateFor(state);
  }

  /**
   * Why the call ended, when its client said so (a relayed call that reached its time limit): the label the banner and the
   * hero show in the `'error'` state in place of "Connection error"; `null` otherwise.
   */
  public get CallEndLabel(): string | null {
    return DescribeCallEnd(this.realtime.LastSessionError)?.Label ?? null;
  }

  /** Short first-person status line for the pure-audio hero. */
  public HeroStateLabel(state: RealtimeConnectionState): string {
    switch (state) {
      case 'speaking': return this.FloatingCall ? 'Speaking' : `${this.AgentName} is speaking…`;
      case 'thinking': return this.FloatingCall ? 'Working' : `${this.AgentName} is working…`;
      case 'listening': return 'Listening';
      case 'connecting': return 'Connecting…';
      case 'error': return this.CallEndLabel ?? 'Connection error';
      default: return 'On call';
    }
  }

  /**
   * TYPE-TO-COMPOSE: during a live call, pressing any single printable character (with nothing
   * focused) reveals the composer, raises disclosure to the engaged level, AND seeds that very
   * character into the draft — the user just starts typing and their first key is captured (the
   * old dedicated "T" key is gone; "t"/"T" now types like any other letter, and the visible
   * "press T to type" hint was removed in favour of this natural behaviour). Ignored while
   * review/minimized/inactive, with Ctrl/Cmd/Alt modifiers (don't hijack shortcuts), for
   * non-printable named keys (Enter/Tab/Arrow/Escape/F-keys → `key.length > 1`), for a bare
   * Space (ambiguous — no message starts with a space), or when an editable element / a
   * keyboard-capturing surface (the remote-browser canvas) already holds focus.
   */
  @HostListener('document:keydown', ['$event'])
  public OnDocumentKeydown(event: KeyboardEvent): void {
    if (this.Hidden || this.IsReviewing || this._ui.chrome === 'bar' || !this.realtime.IsActive || !this._ui.allowTyping) {
      return;
    }
    if (event.metaKey || event.ctrlKey || event.altKey) {
      return;
    }
    if (event.key.length !== 1 || event.key === ' ') {
      return;
    }
    if (this.isEditableTarget(event.target) || this.isKeyboardCapturingSurfaceFocused()) {
      return;
    }
    event.preventDefault();
    const typedChar = event.key;
    this.OnComposerOpenChanged(true);
    // The dock may have just been created — seed the typed character + focus after this CD pass.
    setTimeout(() => {
      this.composer?.AppendAndFocus(typedChar);
      this.cdr.markForCheck();
    });
  }

  /**
   * True when the event target is a native text-editing element (an input, textarea, or contentEditable),
   * where a bare letter should type into that element — not trigger type-to-compose.
   *
   * @param eventTarget The keydown event's target.
   * @returns Whether the target is an editable element.
   */
  private isEditableTarget(eventTarget: EventTarget | null): boolean {
    const target = eventTarget as HTMLElement | null;
    return !!target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.isContentEditable);
  }

  /**
   * True when a surface that opts into capturing keyboard input currently holds focus — notably the Remote
   * Browser live canvas, which marks itself with `data-mj-capture-keys` while the user is driving it. When it
   * has focus, the overlay's global shortcuts (T-to-type) must stand down so the user's keystrokes land in the
   * remote browser, not the local composer. Decoupled by an attribute contract so the overlay needs no direct
   * reference to the surface component.
   *
   * @returns Whether a keyboard-capturing surface is focused.
   */
  private isKeyboardCapturingSurfaceFocused(): boolean {
    const active = (typeof document !== 'undefined' ? document.activeElement : null) as HTMLElement | null;
    return !!active && active.hasAttribute('data-mj-capture-keys');
  }

  /**
   * The composer dock opened (strip Type control / type-to-compose keystroke) or closed (the
   * dock's hide control). Opening raises the 'engaged' milestone for the cross-session ratchet —
   * but the dock itself stays a per-session, user-owned toggle either way.
   *
   * Invariant: the typing box is open only while the conversation is readable — a participant must
   * see what they type (Caliber). Readable = the thread is shown AND captions are on: a console keeps
   * the thread with captions off, but the thread then hides every caption turn. (While the agent's
   * video presents in the hero, captions run over the video instead, and the thread waits for an
   * explicit reveal.) So an open while the conversation is unreadable reveals it first, through the
   * same path as the hero's "Show the conversation" ({@link OnTextReveal}: captions on and persisted,
   * {@link TextRevealed} emitted). Every road to the box (Type buttons, the hotkey, a programmatic
   * open) funnels through here; {@link OnCaptionsToggled} holds the other half.
   */
  public OnComposerOpenChanged(open: boolean): void {
    // The host disallows typing: refuse any open (closing is always allowed). Checked before the reveal,
    // so a refused open reveals nothing.
    if (open && !this._ui.allowTyping) {
      return;
    }
    if (open && !(this._ui.showThread && this.ShowCaptions)) {
      this.OnTextReveal();
    }
    this.ComposerOpen = open;
    if (open) {
      // Opening the box asks for the conversation, like "Show the conversation": pin the thread, so the agent's video
      // arriving later (which keeps the hero for captions alone) does not hide it under an open box.
      this.conversationShown = true;
      this.Disclosure.Raise('engaged'); // emits Changed$ → recomputeUi()
      this.ControlInvoked.emit('type');
      setTimeout(() => this.composer?.FocusInput());
    }
    this.cdr.markForCheck();
  }

  ngOnDestroy(): void {
    this.stopAudioVisualLoop();
    this.stopResizeObserver();
    this.clearAvatarNoticeTimer();
    if (this.IsPanelResizing) {
      this.teardownPanelResize();
      this.IsPanelResizing = false;
    }
    for (const sub of this.subs) {
      sub.unsubscribe();
    }
    this.subs = [];
    for (const sub of this.cardsChannelSubs.values()) {
      sub.unsubscribe();
    }
    this.cardsChannelSubs.clear();
    for (const sub of this.captureChannelSubs.values()) {
      sub.unsubscribe();
    }
    this.captureChannelSubs.clear();
    this.disposeReviewModels();
    this.State.Detach();
  }

  /**
   * Registers (or updates) an INTERACTIVE-CHANNEL tab on the surface panel. The overlay
   * calls it for every registry-resolved plugin; hosts may also call it for bespoke
   * template-based panes. Until a registration supplies a plugin / template, the tab
   * renders the "coming online…" placeholder (re-register the same `Key` to upgrade).
   * Safe to call before the panel has rendered — registrations are queued and flushed.
   */
  public RegisterChannelTab(registration: RealtimeChannelTabRegistration): void {
    if (this.surfaceTabs) {
      this.surfaceTabs.RegisterChannelTab(registration);
    } else {
      this.pendingChannelTabs.push(registration);
    }
  }

  /**
   * A done delegation card / rail entry asked to view a produced artifact's tab — an
   * EXPLICIT user request, so it may open the (otherwise Details-controlled) panel.
   */
  public OnOpenArtifactRequested(artifact: ParsedDelegationArtifact): void {
    this.openPanelOn({ Kind: 'artifact', Artifact: artifact });
  }

  /**
   * Registers a surface tab per active channel plugin THAT HAS A SURFACE — but ONLY for
   * channels already in play: the WHITEBOARD tabs immediately (a user may be the first to
   * draw), every OTHER channel stays tab-less until the agent first USES it (its first
   * {@link onChannelActivity}). This keeps the strip decluttered to surfaces actually in
   * play instead of pre-listing every registry-resolved channel.
   *
   * Server-only channels ({@link BaseRealtimeChannelClient.HasSurface} === `false`) render no
   * tab — their tools + perception are wired by the session service regardless.
   */
  private registerChannelTabs(channels: BaseRealtimeChannelClient[]): void {
    this.cleanupStaleReviewChannelTabs(channels);
    const ordered = [...channels].sort(
      (a, b) => ChannelTabSortOrder(a.ChannelName) - ChannelTabSortOrder(b.ChannelName)
    );
    let newlyUsedSurface = false;
    let firstSurfacedKey: string | null = null;
    for (const plugin of ordered) {
      if (!plugin.HasSurface()) {
        continue; // server-only channel — no surface to tab.
      }
      if (!this._ui.surfaceOnly && !ShouldRegisterChannelTabUpFront(plugin.ChannelName, this.realtime.HasChannelBeenUsed(plugin.ChannelName))) {
        continue; // not yet used — it earns its tab on first activity (unless in surface-only mode).
      }
      if (!firstSurfacedKey) {
        firstSurfacedKey = plugin.ChannelName;
      }
      if (!this.surfacedLiveChannelKeys.has(plugin.ChannelName)) {
        this.surfacedLiveChannelKeys.add(plugin.ChannelName);
        newlyUsedSurface = true;
      }
      this.registerPluginChannelTab(plugin);
    }
    // Resuming a prior session restores used channels before live tools fire; auto-open the
    // surface panel once per newly-surfaced channel so restored tabs (Workspace/Whiteboard/Browser/Media)
    // keep their canonical order and pick up visibly where the previous session left off.
    if (newlyUsedSurface && firstSurfacedKey && this.realtime.IsActive && !this.IsReviewing && !this.DetailsPeek) {
      this.openPanelOn({ Kind: 'channel', Key: firstSurfacedKey });
    }
    this.cdr.markForCheck();
  }

  /**
   * The session's channel set changed: surfaces whose channel left are dropped (focus ends with a surface that leaves
   * the stage this way, while the user's move stays saved) and the channels in play get their tabs.
   */
  private onActiveChannelsChanged(channels: BaseRealtimeChannelClient[]): void {
    this.SurfaceStage.KeepOnly(channels);
    this.syncCardsChannelSubscriptions(channels);
    this.syncCaptureChannelSubscriptions(channels);
    this.recomputeUi();
    this.registerChannelTabs(channels);
  }

  /** Subscribes to capture-channel view status transitions so consent prompts expand/collapse compact calls promptly. */
  private syncCaptureChannelSubscriptions(channels: BaseRealtimeChannelClient[]): void {
    const liveCaptureChannels = new Set<RealtimeCaptureChannel>();
    for (const ch of channels) {
      if (ch instanceof RealtimeCaptureChannel) {
        liveCaptureChannels.add(ch);
        if (!this.captureChannelSubs.has(ch)) {
          let previousStatus = ch.Model.View.Status;
          this.captureChannelSubs.set(
            ch,
            ch.Model.View$.subscribe((view) => {
              if (view.Status === previousStatus) {
                return;
              }
              previousStatus = view.Status;
              this.ngZone.run(() => this.cdr.markForCheck());
            })
          );
        }
      }
    }
    for (const [ch, sub] of this.captureChannelSubs) {
      if (!liveCaptureChannels.has(ch)) {
        sub.unsubscribe();
        this.captureChannelSubs.delete(ch);
      }
    }
  }

  /** Subscribes to router-free card navigation/action events from any active `RealtimeCardsChannel`. */
  private syncCardsChannelSubscriptions(channels: BaseRealtimeChannelClient[]): void {
    const liveCardsChannels = new Set<RealtimeCardsChannel>();
    for (const ch of channels) {
      if (ch instanceof RealtimeCardsChannel) {
        liveCardsChannels.add(ch);
        if (!this.cardsChannelSubs.has(ch)) {
          const sub = new Subscription();
          sub.add(ch.OpenEntityRecord$.subscribe((e) => this.OpenEntityRecord.emit(e)));
          sub.add(ch.OpenApp$.subscribe((e) => this.OpenApp.emit(e)));
          sub.add(ch.OpenUrl$.subscribe((e) => this.OpenUrl.emit(e)));
          sub.add(ch.RunProposedAction$.subscribe((e) => this.RunProposedAction.emit(e)));
          this.cardsChannelSubs.set(ch, sub);
        }
      }
    }
    for (const [ch, sub] of this.cardsChannelSubs) {
      if (!liveCardsChannels.has(ch)) {
        sub.unsubscribe();
        this.cardsChannelSubs.delete(ch);
      }
    }
    this.pushCardsWorkingState();
  }

  /** Pushes live thinking/delegation status into every mounted `RealtimeCardsChannel` surface. */
  private pushCardsWorkingState(): void {
    if (this.cardsChannelSubs.size === 0) {
      return;
    }
    const next = this.computeCardsWorkingState();
    for (const ch of this.cardsChannelSubs.keys()) {
      ch.SetWorkingState(next);
    }
  }

  private computeCardsWorkingState(): RealtimeCardsWorkingState | null {
    if (this.IsReviewing) {
      this.thinkingStartedAtMs = null;
      return null;
    }
    const running = this.State.Cards.filter((c) => !c.Done && c.Kind !== 'narration');
    const isThinking = this.currentConnectionState === 'thinking';
    const hasInFlightClientTools = this.inFlightClientTools.length > 0;
    if (!isThinking && running.length === 0 && !hasInFlightClientTools) {
      this.thinkingStartedAtMs = null;
      return null;
    }
    if (this.thinkingStartedAtMs === null) {
      this.thinkingStartedAtMs = Date.now();
    }
    // Preserve oldest-first order for display labels so concurrent delegations don't jump around.
    const activeLabels: string[] = [];
    const seen = new Set<string>();
    let earliestStartedAt: number | null = null;
    for (let i = running.length - 1; i >= 0; i--) {
      const card = running[i];
      const label = card.AgentName?.trim();
      if (label && !seen.has(label)) {
        seen.add(label);
        activeLabels.push(label);
      }
      if (typeof card.StartedAt === 'number' && (earliestStartedAt === null || card.StartedAt < earliestStartedAt)) {
        earliestStartedAt = card.StartedAt;
      }
    }
    const latestDetail = running[0]?.LatestMessage?.trim() || null;
    return {
      IsWorking: true,
      ActiveLabels: activeLabels,
      StartedAtMs: earliestStartedAt ?? this.thinkingStartedAtMs,
      DetailText: latestDetail,
    };
  }

  // ── Moving surfaces: "Move to…", saved per user ────────────────────────────

  /** The user moved a channel's surface ("Move to…", "Bring it here"). */
  public OnMoveRequested(move: MediaMoveRequest): void {
    this.moveSurface(move);
  }

  /** The user put every surface back where its channel places it (and every picture-in-picture box back in its corner). */
  public OnResetLayout(): void {
    this.SurfaceStage.ResetLayout();
    this.PipRects = new Map();
    this.layoutPrefs.SaveMoves(this.SurfaceStage.Moves);
    this.layoutPrefs.SavePipRects(this.PipRects);
    this.recomputeUi();
  }

  /** Where the user put each picture-in-picture box, by channel key, as fractions of the stage. */
  public PipRects: ReadonlyMap<string, MediaPipRect> = new Map();

  /** The user's saved layout of the call's surfaces, per user, under the call's own keys. */
  private readonly layoutPrefs = new MediaLayoutPrefs(() => UserInfoEngine.Instance, {
    Moves: SURFACE_PLACEMENT_PREF_KEY,
    PipRects: SURFACE_PIP_PREF_KEY,
  });

  /** The user moved or resized a picture-in-picture box: keep it and save it. */
  public OnPipRectChange(change: MediaStagePipRectChange): void {
    this.PipRects = RecordPipRect(this.PipRects, change.Key, change.Rect);
    this.layoutPrefs.SavePipRects(this.PipRects);
  }

  /** Moves a surface, saves the layout, and re-resolves the UI (a surface on the stage is the focus layout). */
  private moveSurface(move: MediaMoveRequest): void {
    if (!this.SurfaceStage.Move(move.Key, move.Placement)) {
      return;
    }
    this.layoutPrefs.SaveMoves(this.SurfaceStage.Moves);
    this.recomputeUi();
  }

  /**
   * Starts from the user's saved layout and picture-in-picture boxes. While `UserInfoEngine` is not configured (plain
   * node tests, early bootstrap), nothing is saved and every surface starts where its channel places it.
   */
  private loadPlacementPref(): void {
    this.SurfaceStage.LoadMoves(this.layoutPrefs.LoadMoves());
    this.PipRects = this.layoutPrefs.LoadPipRects();
  }

  /** Registers (or upgrades) one channel plugin's surface tab on the panel, and its surface on the stage. */
  private registerPluginChannelTab(plugin: BaseRealtimeChannelClient): void {
    this.SurfaceStage.Register(plugin);
    this.RegisterChannelTab({
      Key: plugin.ChannelName,
      Title: plugin.TabTitle,
      Icon: plugin.TabIcon,
      Color: plugin.TabColor,
      Plugin: plugin
    });
  }

  /**
   * REVIEW→LIVE continuation edge: when the resumed live session resolves its channel set
   * WITHOUT a matching up-front live channel, remove any stale read-only review template tab
   * (`ArtifactWorkspace`, `Media`, `Whiteboard`) so dead/empty review panes never linger.
   * Up-front live channels (`Whiteboard`) upgrade the matching tab key in place.
   */
  private cleanupStaleReviewChannelTabs(channels: BaseRealtimeChannelClient[]): void {
    for (const key of [...this.registeredReviewTabs]) {
      if (key === 'Recording') {
        continue;
      }
      const hasLiveUpFront =
        this.realtime.IsActive &&
        channels.some(c => c.ChannelName.trim().toLowerCase() === key.toLowerCase()) &&
        ShouldRegisterChannelTabUpFront(key, this.realtime.HasChannelBeenUsed(key));
      if (ShouldRemoveReviewChannelTab(this.realtime.IsActive, true, key, channels) || (this.realtime.IsActive && !hasLiveUpFront)) {
        this.removeReviewTab(key);
      } else if (hasLiveUpFront) {
        this.registeredReviewTabs.delete(key); // live plugin owns the tab now (upgraded in place)
      }
    }
  }

  /** Forwards channel registrations that arrived before the panel existed. */
  private flushPendingChannelTabs(): void {
    if (this.surfaceTabs && this.pendingChannelTabs.length > 0) {
      for (const reg of this.pendingChannelTabs) {
        this.surfaceTabs.RegisterChannelTab(reg);
      }
      this.pendingChannelTabs = [];
    }
  }

  /**
   * The captions toggle = the persisted text-vs-orb switch: on → the thread renders
   * (raising the text disclosure milestone); off → the orb hero owns the screen again,
   * at any level. Persisted per-user so the choice survives refresh and devices.
   *
   * Invariant: the typing box is open only while the conversation is readable (thread shown AND
   * captions on) — a participant must see what they type (Caliber). So turning captions off closes an
   * open box, in a console too, where the thread stays but hides its caption turns; the composer instance
   * is kept, so its draft survives and comes back with the next open. Every captions road (the CC
   * buttons, {@link SetCaptions}, {@link ToggleCaptions}) funnels through here;
   * {@link OnComposerOpenChanged} holds the other half.
   */
  public OnCaptionsToggled(on: boolean): void {
    // The host disallows text: refuse turning captions on (nothing persisted or emitted). Off is always allowed.
    if (on && !this._ui.allowTextReveal) {
      return;
    }
    this.ShowCaptions = on;
    if (on) {
      this.Disclosure.Raise('text'); // emits Changed$ → recomputeUi()
    } else {
      this.conversationShown = false;
      this.ComposerOpen = false;
    }
    this.persistCaptionsPref();
    this.ControlInvoked.emit('captions');
    // ShowCaptions feeds the resolver's `textRevealed` signal (buildSignals), so BOTH directions must
    // re-resolve the view-model. Turning ON already recomputes via Disclosure.Raise → Changed$, but
    // turning OFF raises nothing — a bare markForCheck() would re-render against a STALE _ui (still
    // showThread=true / showHero=false), so the hero orb wouldn't return until the next unrelated
    // interaction recomputed. recomputeUi() rebuilds _ui from the current ShowCaptions and marks for
    // check itself; it's pure/idempotent, so the redundant call in the ON case is harmless.
    this.recomputeUi();
  }

  /** Reflect the gear toggle from the controls into the dev affordances. */
  public OnDevModeToggled(on: boolean): void {
    this.DevMode = on;
    this.ControlInvoked.emit('gear');
    // devMode drives the resolver's showDevLinks signal — re-resolve (marks for check).
    this.recomputeUi();
  }

  /** A dev link asked to open a delegated agent run record. */
  public OnOpenRunRequested(runId: string): void {
    this.requestNavigate('MJ: AI Agent Runs', runId);
  }

  /** The banner's dev link asked to open the live agent session record. */
  public OnOpenSessionRequested(sessionId: string): void {
    this.requestNavigate('MJ: AI Agent Sessions', sessionId);
  }

  // ── Session review mode ────────────────────────────────────────────────────

  /** Review banner convenience accessors (null-safe against the review data). */
  public get ReviewStartedAt(): Date | null {
    return this._reviewData?.StartedAt ?? null;
  }
  public get ReviewClosedAt(): Date | null {
    return this._reviewData?.ClosedAt ?? null;
  }
  public get ReviewCloseReason(): string | null {
    return this._reviewData?.CloseReason ?? null;
  }

  /** The reviewed session record's id — feeds the banner's dev "Open session" link. */
  public get ReviewSessionID(): string | null {
    return this._reviewData?.SessionID ?? null;
  }

  /**
   * Review controls: resume the reviewed session as a NEW live call (host handles the
   * start). Flags the upcoming ReviewData→null transition as a CONTINUATION so the
   * historical thread is kept (divider appended) instead of cleared.
   */
  public OnStartLive(): void {
    const review = this._reviewData;
    if (!review || !this.AllowStartLive) {
      return;
    }
    this.pendingLiveContinuation = true;
    this.StartLiveRequested.emit({
      TargetAgentId: review.TargetAgentID,
      ConversationId: review.ConversationID,
      LastSessionId: review.SessionID
    });
  }

  /** Review controls: close the review (host clears its review state). */
  public OnReviewClose(): void {
    this.ReviewClosed.emit();
  }

  /**
   * Enters review: clears any prior review tabs, populates the thread with historical items,
   * rehydrates saved workspace channels (`Docs` / `ArtifactWorkspace`, `Whiteboard`, `Media`)
   * plus the recording and `Activity` rail, and registers their read-only surface tabs.
   */
  private enterReview(review: RealtimeSessionReview): void {
    this.clearReviewSurfaceTabs();
    this.disposeReviewModels();
    this.State.AgentName = review.AgentName;
    this.State.LoadHistoricalItems(BuildReviewThreadItems(review));
    this.ReviewCardsEngine = this.parseReviewCards(review);
    this.ReviewWorkspaceEngine = this.parseReviewDocsWorkspace(review);
    this.ReviewWhiteboard = this.parseReviewWhiteboard(review);
    this.ReviewMedia = this.parseReviewMedia(review);
    this.ReviewBrowser = this.parseReviewBrowser(review);
    this.reviewArtifacts = review.Artifacts ?? [];
    this.ReviewCues = this.buildReviewCues(review);
    if (this.viewReady) {
      // Let this CD pass create/refresh the surface panel before registering the tabs.
      // ngZone.run is REQUIRED: review often opens through the deep-link/query-param
      // path (a plain RxJS stream outside Angular's zone) — without re-entering the
      // zone, the registration's markForCheck never gets a change-detection pass and
      // the review tabs stay invisible until the user's next click.
      setTimeout(() => this.ngZone.run(() => {
        this.registerReviewTabs();
      }), 0);
    }
    // isReviewing flipped on — review always wants the console (marks for check).
    this.recomputeUi();
  }

  /**
   * Builds time-aligned {@link MediaTranscriptCue}s from the reviewed session's turns, for the
   * storage media player's transcript panel. Skips turns with no text; derives each cue's start from
   * `UtteranceStartMs`, falling back to (turn-created − recording-start) ms, else 0. Sorts by start.
   */
  private buildReviewCues(review: RealtimeSessionReview): MediaTranscriptCue[] {
    const startedAt = review.RecordingStartedAt;
    const cues: MediaTranscriptCue[] = [];
    (review.Turns ?? []).forEach((turn, index) => {
      const text = (turn.Text ?? turn.Message ?? '').trim();
      if (text.length === 0) {
        return;
      }
      cues.push({
        Id: turn.ID || `turn-${index}`,
        StartMs: this.reviewCueStartMs(turn, startedAt),
        EndMs: turn.UtteranceEndMs ?? undefined,
        SpeakerLabel: turn.Role === 'User' ? 'You' : review.AgentName,
        Text: text
      });
    });
    cues.sort((a, b) => a.StartMs - b.StartMs);
    return cues;
  }

  /** A review turn's media-relative start (ms): precise offset, else derived from t0, else 0. */
  private reviewCueStartMs(turn: RealtimeSessionReviewTurn, startedAt: Date | null): number {
    if (turn.UtteranceStartMs != null) {
      return turn.UtteranceStartMs;
    }
    if (startedAt && turn.__mj_CreatedAt) {
      return Math.max(0, turn.__mj_CreatedAt.getTime() - startedAt.getTime());
    }
    return 0;
  }

  /**
   * Leaves review. Two distinct exits:
   *  - REVIEW→LIVE CONTINUATION ({@link OnStartLive} was clicked): KEEP the historical
   *    thread and append the "Resumed live session" divider so the new live items read
   *    as a new section of the same conversation. Artifact tabs are left in place — the
   *    chain's artifacts carry into the live session.
   *  - plain CLOSE: clear everything so the conversation view returns clean.
   */
  private exitReview(): void {
    this.disposeReviewModels();
    if (this.reviewRecordingTabRegistered) {
      this.removeReviewTab('Recording');
    }
    if (this.pendingLiveContinuation) {
      this.pendingLiveContinuation = false;
      this.State.StartLiveContinuation();
    } else {
      this.clearReviewSurfaceTabs();
      this.reviewArtifacts = [];
      this.State.Clear();
    }
    // isReviewing flipped off — re-resolve the chrome/gates (marks for check).
    this.recomputeUi();
  }

  /** Removes a single review-registered template tab (both live strip and pending queue). */
  private removeReviewTab(key: string): void {
    this.surfaceTabs?.RemoveTab(key);
    this.pendingChannelTabs = this.pendingChannelTabs.filter(
      r => !(r.Key.trim().toLowerCase() === key.toLowerCase() && r.Content)
    );
    this.registeredReviewTabs.delete(key);
  }

  /** Removes all review-registered template tabs. */
  private clearReviewSurfaceTabs(): void {
    for (const key of [...this.registeredReviewTabs]) {
      this.removeReviewTab(key);
    }
  }

  /** Disposes / clears all rehydrated review models. */
  private disposeReviewModels(): void {
    this.ReviewCardsEngine?.Dispose();
    this.ReviewCardsEngine = null;
    this.ReviewWorkspaceEngine?.Dispose();
    this.ReviewWorkspaceEngine = null;
    this.ReviewMedia = null;
    this.ReviewBrowser = null;
    this.ReviewWhiteboard = null;
    this.ReviewCues = [];
  }

  /**
   * Registers all review-mode surface tabs in live-call order (`Workspace`, `Whiteboard`,
   * `Browser`, `Media`, `Recording`, plus `Activity` on the right) and focuses the primary
   * workspace tab so past sessions open with the same tabbed workspace layout as live calls.
   */
  private registerReviewTabs(): void {
    const focusKey = this.ReviewCardsEngine
      ? 'Cards'
      : this.ReviewWorkspaceEngine
        ? 'ArtifactWorkspace'
        : this.ReviewWhiteboard
          ? 'Whiteboard'
          : this.ReviewBrowser
            ? 'Remote Browser'
            : this.ReviewMedia
              ? 'Media'
              : null;

    if (this.ReviewCardsEngine && this.reviewCardsTpl) {
      this.registerReviewTemplateTab({
        Key: 'Cards',
        Title: 'Cards',
        Icon: 'fa-solid fa-layer-group',
        Content: this.reviewCardsTpl,
        Focus: focusKey === 'Cards'
      });
    }
    if (this.ReviewWorkspaceEngine && this.reviewDocsTpl) {
      this.registerReviewTemplateTab({
        Key: 'ArtifactWorkspace',
        Title: 'Workspace',
        Icon: 'fa-solid fa-file-lines',
        Content: this.reviewDocsTpl,
        Focus: focusKey === 'ArtifactWorkspace'
      });
    }
    if (this.ReviewWhiteboard && this.reviewBoardTpl) {
      this.registerReviewTemplateTab({
        Key: 'Whiteboard',
        Title: 'Whiteboard',
        Icon: 'fa-solid fa-chalkboard',
        Content: this.reviewBoardTpl,
        Focus: focusKey === 'Whiteboard'
      });
    }
    if (this.ReviewBrowser && this.reviewBrowserTpl) {
      this.registerReviewTemplateTab({
        Key: 'Remote Browser',
        Title: 'Browser',
        Icon: 'fa-solid fa-globe',
        Content: this.reviewBrowserTpl,
        Focus: focusKey === 'Remote Browser'
      });
    }
    if (this.ReviewMedia && this.reviewMediaTpl) {
      this.registerReviewTemplateTab({
        Key: 'Media',
        Title: 'Media',
        Icon: 'fa-solid fa-images',
        Content: this.reviewMediaTpl,
        Focus: focusKey === 'Media'
      });
    }
    this.registerReviewArtifactTabs();
    this.registerReviewRecordingTab();
  }

  /** Shared registration helper for read-only review template tabs. */
  private registerReviewTemplateTab(registration: RealtimeChannelTabRegistration): void {
    this.RegisterChannelTab(registration);
    this.registeredReviewTabs.add(registration.Key);
    this.cdr.markForCheck();
  }

  /**
   * Surfaces the reviewed chain's history artifacts inside the Activity tab. In the redesign
   * there are no per-artifact tabs — the artifacts ride the {@link ReviewArtifacts} input into
   * the rail's "Session artifacts" group, so this only needs to ensure the Activity tab is
   * shown (it carries the carryover artifacts). Idempotent; no-op without any review artifacts.
   */
  private registerReviewArtifactTabs(): void {
    if (!this.surfaceTabs || this.reviewArtifacts.length === 0) {
      return;
    }
    // Show the Activity tab (where the carryover artifacts now live); RegisterArtifactTab
    // flips the gate on without opening any tab of its own.
    this.surfaceTabs.RegisterArtifactTab(this.reviewArtifacts[0], false);
    this.cdr.markForCheck();
  }

  /** Emits router-free entity link navigation from read-only review Cards. */
  public OnReviewCardEntityLink(event: { CardID: string; Link: RealtimeCardEntityLink }): void {
    if (!event.Link.Verified) {
      return;
    }
    this.OpenEntityRecord.emit({
      EntityName: event.Link.EntityName,
      RecordID: event.Link.RecordID,
      CardID: event.CardID,
      SourceChannel: 'Cards',
    });
  }

  /** Emits router-free app navigation from read-only review Cards. */
  public OnReviewCardAppLink(event: { CardID: string; Link: RealtimeCardAppLink }): void {
    const rawParams = event.Link.Params;
    let routeParams: Record<string, string> | undefined;
    if (rawParams && typeof rawParams === 'object') {
      const entries: Record<string, string> = {};
      for (const [k, v] of Object.entries(rawParams)) {
        if (typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean') {
          entries[k] = String(v);
        }
      }
      if (Object.keys(entries).length > 0) {
        routeParams = entries;
      }
    }
    this.OpenApp.emit({
      AppNameOrID: event.Link.AppNameOrID,
      NavItemName: event.Link.NavItemName,
      ...(routeParams ? { RouteParams: routeParams } : {}),
      CardID: event.CardID,
      SourceChannel: 'Cards',
    });
  }

  /** Rehydrates a read-only `CardsChannelStateEngine` from `review.ChannelStates` when saved Cards exist. */
  private parseReviewCards(review: RealtimeSessionReview): CardsChannelStateEngine | null {
    const channel = review.ChannelStates.find(c => c.ChannelName.trim().toLowerCase() === 'cards');
    if (!channel?.StateJson) {
      return null;
    }
    const engine = new CardsChannelStateEngine();
    if (!engine.Restore(channel.StateJson) || engine.ActiveCards.length === 0) {
      engine.Dispose();
      return null;
    }
    return engine;
  }

  /**
   * Rehydrates the reviewed session's saved `ArtifactWorkspace` (`Docs`) state from
   * `review.ChannelStates`, falling back to deduplicated non-component artifacts from
   * `review.Artifacts` when an older session has no saved `ArtifactWorkspace` channel row.
   */
  private parseReviewDocsWorkspace(review: RealtimeSessionReview): ArtifactWorkspaceEngine | null {
    const channel = review.ChannelStates.find(c => c.ChannelName.trim().toLowerCase() === 'artifactworkspace');
    if (channel?.StateJson) {
      const parsed = SafeJSONParse<{
        activeArtifactId?: string | null;
        instances?: ArtifactWorkspaceOpenPayload[];
      }>(channel.StateJson);
      if (parsed && Array.isArray(parsed.instances) && parsed.instances.length > 0) {
        const validItems = parsed.instances.filter(
          item =>
            item != null &&
            typeof item === 'object' &&
            Boolean(item.ArtifactID) &&
            !IsComponentArtifactDescriptor(item.ArtifactTypeName, item.DriverClass)
        );
        if (validItems.length > 0) {
          const engine = new ArtifactWorkspaceEngine(Math.min(Math.max(validItems.length, 6), 12));
          for (const item of validItems) {
            engine.AddOrFocus({ ...item, CanEdit: false });
          }
          if (parsed.activeArtifactId) {
            const active = engine.FindByArtifact(parsed.activeArtifactId);
            if (active) {
              engine.SetActive(active.InstanceID);
            }
          }
          return engine;
        }
      }
    }

    const fallback = (review.Artifacts ?? []).filter(
      a => Boolean(a.ArtifactID) && !IsComponentArtifactDescriptor(a.ArtifactTypeName, a.DriverClass)
    );
    if (fallback.length === 0) {
      return null;
    }
    const uniqueCount = new Set(fallback.map(a => a.ArtifactID.trim().toLowerCase())).size;
    const engine = new ArtifactWorkspaceEngine(Math.min(Math.max(uniqueCount, 6), 12));
    for (const artifact of fallback) {
      engine.AddOrFocus({
        ArtifactID: artifact.ArtifactID,
        ArtifactVersionID: artifact.ArtifactVersionID,
        Name: artifact.Name,
        ArtifactTypeName: artifact.ArtifactTypeName,
        DriverClass: artifact.DriverClass,
        CanEdit: false
      });
    }
    return engine;
  }

  /**
   * Rehydrates the reviewed session's saved Media channel state. TOLERANT: missing,
   * empty, or malformed state returns null so review skips the Media tab cleanly.
   */
  private parseReviewMedia(review: RealtimeSessionReview): MediaChannelState | null {
    const channel = review.ChannelStates.find(c => c.ChannelName.trim().toLowerCase() === 'media');
    if (!channel?.StateJson) {
      return null;
    }
    const state = new MediaChannelState();
    return state.LoadFromJSON(channel.StateJson) && state.Items.length > 0 ? state : null;
  }

  /**
   * Rehydrates the reviewed session's Remote Browser snapshot & visited-page history from
   * saved `ChannelStates` and/or recorded `browser_*` `DirectActions` (fallback for sessions
   * before client-side browser persistence existed).
   */
  private parseReviewBrowser(review: RealtimeSessionReview): SerializedRemoteBrowserState | null {
    const channel = review.ChannelStates.find(c => c.ChannelName.trim().toLowerCase() === 'remote browser');
    const saved = channel?.StateJson
      ? SafeJSONParse<Partial<SerializedRemoteBrowserState>>(channel.StateJson)
      : null;

    let currentUrl =
      saved && typeof saved.CurrentUrl === 'string' && IsAllowedExternalMediaUrl(saved.CurrentUrl)
        ? saved.CurrentUrl.trim()
        : null;
    const savedHistory: RemoteBrowserHistoryEntry[] =
      saved && Array.isArray(saved.History)
        ? saved.History.filter(
            (h): h is RemoteBrowserHistoryEntry =>
              h != null && typeof h === 'object' && typeof h.Url === 'string' && IsAllowedExternalMediaUrl(h.Url)
          )
        : [];
    const screenshot =
      saved && typeof saved.ScreenshotDataUrl === 'string' && IsSafeRasterImageDataUrl(saved.ScreenshotDataUrl)
        ? saved.ScreenshotDataUrl
        : null;

    const actionHistory: RemoteBrowserHistoryEntry[] = [];
    for (const action of review.DirectActions ?? []) {
      if (!action.ToolName.startsWith('browser_')) {
        continue;
      }
      const parsedResult = action.ResultJson
        ? SafeJSONParse<{ currentUrl?: string; detail?: string }>(action.ResultJson)
        : null;
      const parsedArgs = action.ArgsJson
        ? SafeJSONParse<{ url?: string }>(action.ArgsJson)
        : null;
      const candidateUrl =
        typeof parsedResult?.currentUrl === 'string' && IsAllowedExternalMediaUrl(parsedResult.currentUrl)
          ? parsedResult.currentUrl.trim()
          : typeof parsedArgs?.url === 'string' && IsAllowedExternalMediaUrl(parsedArgs.url)
            ? parsedArgs.url.trim()
            : null;
      if (!candidateUrl) {
        continue;
      }
      currentUrl = candidateUrl;
      const actionLabel = action.ToolName.replace(/^browser_/, '');
      const detail = typeof parsedResult?.detail === 'string' ? parsedResult.detail : undefined;
      const prev = actionHistory[actionHistory.length - 1];
      if (!prev || prev.Url !== candidateUrl || detail) {
        actionHistory.push({
          Url: candidateUrl,
          ActionLabel: actionLabel,
          ...(detail ? { Detail: detail } : {}),
          ...(action.At ? { VisitedAt: action.At.toISOString() } : {}),
        });
      }
    }

    const history = actionHistory.length > 0 ? actionHistory : savedHistory;
    if (!currentUrl && history.length > 0) {
      currentUrl = history[history.length - 1].Url;
    }
    if (!currentUrl && history.length === 0 && !screenshot) {
      return null;
    }
    return {
      V: 1,
      CurrentUrl: currentUrl,
      History: history,
      ...(screenshot ? { ScreenshotDataUrl: screenshot } : {}),
    };
  }

  /**
   * Rehydrates the reviewed session's saved Whiteboard channel state. TOLERANT: a missing
   * or malformed state returns null — review simply shows no whiteboard tab.
   */
  private parseReviewWhiteboard(review: RealtimeSessionReview): WhiteboardState | null {
    const channel = review.ChannelStates.find(c => c.ChannelName.toLowerCase() === 'whiteboard');
    if (!channel?.StateJson) {
      return null;
    }
    try {
      return WhiteboardState.FromJSON(channel.StateJson);
    } catch {
      console.warn('[RealtimeSessionReview] Saved whiteboard state was malformed — skipping the board tab.');
      return null;
    }
  }

  /**
   * Registers the read-only review RECORDING tab (the time-aligned storage media player) — ONLY when
   * the reviewed session carried a `RecordingFileID`. Idempotent (re-registering the same key updates
   * it in place). The player resolves the authenticated audio itself from the `RecordingFileID` and
   * shows its own no-access / loading states; the click-to-seek transcript is usable immediately.
   * NOT focused — the channel surface / Activity rail keeps the default focus.
   */
  private registerReviewRecordingTab(): void {
    if (!this._reviewData?.RecordingFileID || !this.recordingTpl) {
      return;
    }
    this.registerReviewTemplateTab({
      Key: 'Recording',
      Title: 'Recording',
      Icon: 'fa-solid fa-circle-play',
      Content: this.recordingTpl
    });
  }

  /**
   * A working delegation card's ✕ asked to cancel that delegated run — EXPLICIT user
   * intent (barge-in never cancels work, by deliberate policy). The service calls the
   * server cancel channel and flips the card to a failed "Cancelled by user" result.
   */
  public OnCancelDelegation(callId: string): void {
    void this.realtime.CancelDelegation(callId);
  }

  /** Minimizes the live call (it stays running) and asks the host to open the record. */
  private requestNavigate(entityName: string, recordId: string): void {
    this.realtime.SetMinimized(true);
    this.NavigateRequest.emit({ EntityName: entityName, RecordID: recordId });
    this.OpenEntityRecord.emit({ EntityName: entityName, RecordID: recordId, SourceChannel: 'Overlay' });
  }

  // ── Focus layout + pill ────────────────────────────────────────────────────

  /**
   * A channel asked for the focus layout via its host context (the whiteboard's "Move to stage"): its surface moves to
   * the stage, or, when released, back where its channel places it.
   */
  private onChannelFocus(channel: BaseRealtimeChannelClient, focused: boolean): void {
    const key = channel.ChannelName;
    if (focused) {
      this.moveSurface({ Key: key, Placement: 'stage' });
    } else if (this.SurfaceStage.StageKey === key) {
      this.moveSurface({ Key: key, Placement: this.SurfaceStage.OffStagePlacement(key) });
    }
  }

  /** Focus pill: toggle the mic mute (routes through the overlay's single mute path). */
  public OnFocusPillMute(): void {
    this.ToggleMute();
  }

  /** Focus pill: leave focus mode: the surface on the stage goes back where its channel places it (show the thread column again). */
  public OnFocusPillExit(): void {
    const key = this.SurfaceStage.StageKey;
    // Route through the channel on the stage so ITS surface toggle stays in sync — it may
    // re-emit SetFocusMode(false) → onChannelFocus. Move it here too (idempotent), covering
    // channels that don't.
    this.StagePlugin?.RequestFocusExit();
    if (key) {
      this.moveSurface({ Key: key, Placement: this.SurfaceStage.OffStagePlacement(key) });
    }
  }

  /** Focus pill: end the call (mirrors the controls row's End button). */
  public async OnFocusPillEnd(): Promise<void> {
    await this.realtime.EndRealtimeSession();
    this.Ended.emit();
  }

  /** Short status line for the focus pill (first person — the co-agent owns the work). */
  public FocusStateLabel(state: RealtimeConnectionState): string {
    switch (state) {
      case 'speaking': return `${this.AgentName} is speaking…`;
      case 'thinking': return `${this.AgentName} is working…`;
      case 'listening': return 'Listening';
      case 'connecting': return 'Connecting…';
      default: return '';
    }
  }

  /**
   * Report the local action to the host. The session publishes mute state to all controls.
   */
  public OnComposerMuteChanged(muted: boolean): void {
    this.MuteChanged.emit(muted);
    this.ControlInvoked.emit('mute');
  }

  // ── Imperative API — drive the surface from a host via @ViewChild ────────────
  //
  // Each method maps to an existing internal handler/service so behaviour matches the
  // user clicking the corresponding control. See the package README's "Methods" table.

  /**
   * Override the chrome at runtime (equivalent to binding `[Chrome]`). Pass `'auto'` to
   * return to the size/intent-driven default.
   *
   * @param mode the chrome to force.
   * @example `voice.SetChrome('console');`
   */
  public SetChrome(mode: RealtimeChromeMode): void {
    this.setUiInput('chrome', mode);
  }

  /**
   * Reveal the transcript programmatically — the imperative twin of the orb's "Show the
   * conversation" affordance. Raises the text disclosure level, turns captions on, and
   * emits {@link TextRevealed}. Does nothing when the host disallows text (`AllowTextReveal=false`).
   */
  public RevealText(): void {
    this.OnTextReveal();
  }

  /**
   * Set the mic mute to an explicit state (no-op when already there). Drives the session
   * service, syncs every mute affordance, and emits {@link MuteChanged}.
   *
   * @param muted the desired muted state.
   */
  public SetMuted(muted: boolean): void {
    if (muted === this.Muted) {
      return;
    }
    this.ToggleMute();
  }

  /**
   * Toggle the mic mute. Drives the session service, syncs the overlay's {@link Muted}
   * source + the composer/focus-pill affordances, and emits {@link MuteChanged} +
   * {@link ControlInvoked}.
   */
  public ToggleMute(): void {
    this.OnComposerMuteChanged(this.realtime.ToggleMute());
  }

  /**
   * Set captions (the text-vs-orb preference) to an explicit state. Persisted per-user;
   * turning them on also raises the text disclosure level. Turning them on does nothing when
   * the host disallows text (`AllowTextReveal=false`); turning them off is always allowed.
   *
   * @param on whether captions/text should be shown.
   */
  public SetCaptions(on: boolean): void {
    if (on === this.ShowCaptions) {
      return;
    }
    this.OnCaptionsToggled(on);
  }

  /** Toggle captions (the text-vs-orb preference). */
  public ToggleCaptions(): void {
    this.OnCaptionsToggled(!this.ShowCaptions);
  }

  /**
   * Set the UX interface density (the gear's escape hatch). Applied + persisted immediately;
   * emits {@link DensityChanged}.
   *
   * @param density the density to apply.
   */
  public SetDensity(density: RealtimeUxDensity): void {
    this.OnDensityChanged(density);
  }

  /**
   * Open the surface panel (the on-demand Details peek), optionally focusing a specific
   * channel's tab. Equivalent to the strip's Details control plus a channel reveal.
   *
   * @param channelId when supplied, the channel tab to reveal once the panel is shown.
   */
  public OpenSurfacePanel(channelId?: string): void {
    const shown = this.openPanelOn(channelId ? { Kind: 'channel', Key: channelId } : FIRST_TAB_LANDING);
    if (shown) {
      this.ControlInvoked.emit('surface');
    }
  }

  /** Collapse the surface panel (hide the Details peek). No-op in review (always shown). */
  public CollapseSurfacePanel(): void {
    if (this.IsReviewing || !this.DetailsPeek) {
      return;
    }
    this.hidePanel();
    this.ControlInvoked.emit('surface');
  }

  /** Minimize the call (it stays live) — the imperative twin of the app-bar Minimize. */
  public Minimize(): void {
    this.OnMinimize();
  }

  /** End the session (tear down the call) — the imperative twin of the End control. */
  public EndSession(): void {
    void this.OnEndCall();
  }
}

/** Whether a capture is on or on its way, as the composer's buttons show it. */
function isCapturing(capture: RealtimeCaptureState): boolean {
  return capture.Status === 'on' || capture.Status === 'starting';
}
