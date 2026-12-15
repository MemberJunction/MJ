import type { Type } from '@angular/core';
import type { Subscription } from 'rxjs';
import { RegisterClass, SafeJSONParse } from '@memberjunction/global';
import { CHANNEL_INBOUND_VIDEO_TRACK, JSONObject, JSONValue, RealtimeToolDefinition, RealtimeTrack, RealtimeTrackDescriptor } from '@memberjunction/ai';
import { ChannelInboundVideoBridge, IChannelFrameProvider } from '@memberjunction/ai-realtime-client';
import { REALTIME_CHANNEL_CONTRACT_VERSION, type RealtimeChannelDescriptor } from '@memberjunction/ai-core-plus';
import { BaseRealtimeChannelClient, BuildToolBackedVerbs, ChannelOnboardingDetails } from '@memberjunction/realtime-runtime';
import {
  IsSafeRasterImageDataUrl,
  RemoteBrowserHumanInputEvent,
  RemoteBrowserSnapshotView,
  RemoteBrowserSurfaceComponent,
  RemoteBrowserViewportSize,
  type RemoteBrowserHistoryEntry,
  type SerializedRemoteBrowserState,
} from './remote-browser-surface.component';
import { IsAllowedExternalMediaUrl } from '../media/media-channel-state';
import {
  MapToolToAction,
  REMOTE_BROWSER_TOOL_DEFINITIONS,
  REMOTE_BROWSER_TOOL_NAMES,
  REMOTE_BROWSER_TOOL_PREFIX,
  RemoteBrowserAction,
  RemoteBrowserToolArgError,
} from './remote-browser-tools';
import { MediaSourceAudioSink, RemoteBrowserAudioChunkInput, RemoteBrowserAudioPlayer } from './remote-browser-audio-player';

/**
 * GraphQL mutation that drives the SERVER-hosted browser. The channel awaits it for every
 * `browser_*` tool call and feeds the result back to the model.
 */
const EXECUTE_REMOTE_BROWSER_ACTION_MUTATION = `
  mutation ExecuteRemoteBrowserAction(
    $agentSessionID: String!, $kind: String!, $url: String, $selector: String,
    $x: Float, $y: Float, $text: String, $key: String,
    $deltaX: Float, $deltaY: Float, $ms: Float,
    $ref: String, $valuesJson: String
  ) {
    ExecuteRemoteBrowserAction(
      agentSessionID: $agentSessionID, kind: $kind, url: $url, selector: $selector,
      x: $x, y: $y, text: $text, key: $key,
      deltaX: $deltaX, deltaY: $deltaY, ms: $ms,
      ref: $ref, valuesJson: $valuesJson
    ) {
      Success
      CurrentUrl
      Detail
      ObservationJson
      FilledJson
    }
  }
`;

/** The narrow projection of the `ExecuteRemoteBrowserAction` mutation payload the channel reads. */
interface ExecuteRemoteBrowserActionResult {
  ExecuteRemoteBrowserAction: {
    Success: boolean;
    CurrentUrl: string | null;
    Detail: string | null;
    ObservationJson?: string | null;
    FilledJson?: string | null;
  } | null;
}

/**
 * GOAL mutation — hands a high-level goal to the server's autonomous browser agent (computer-use loop or
 * backend native AI) instead of relaying a granular action. The server plans + executes; we await the
 * terminal outcome. (Live per-step narration is a server-bridged concern; over this client-direct mutation
 * we get the final result.)
 */
const EXECUTE_REMOTE_BROWSER_GOAL_MUTATION = `
  mutation ExecuteRemoteBrowserGoal($agentSessionID: String!, $goal: String!, $startUrl: String) {
    ExecuteRemoteBrowserGoal(agentSessionID: $agentSessionID, goal: $goal, startUrl: $startUrl) {
      Success
      GoalRunID
      Strategy
      CurrentUrl
      Status
      StepCount
      Detail
    }
  }
`;

/**
 * POLL query for the async goal run. `ExecuteRemoteBrowserGoal` STARTS the (potentially multi-minute)
 * goal loop and returns a `GoalRunID` with `Status: 'Running'`; the channel polls this until the run
 * reports a terminal status — so no single request is held open for the whole loop (which would die at
 * a browser/proxy/janitor transport timeout and lose the result).
 */
const GET_REMOTE_BROWSER_GOAL_RESULT_QUERY = `
  query GetRemoteBrowserGoalResult($agentSessionID: String!, $goalRunID: String!) {
    GetRemoteBrowserGoalResult(agentSessionID: $agentSessionID, goalRunID: $goalRunID) {
      Success
      GoalRunID
      Strategy
      CurrentUrl
      Status
      StepCount
      Detail
    }
  }
`;

/** The narrow projection of a goal-result payload (shared by the start mutation + the poll query). */
interface RemoteBrowserGoalPayload {
  Success: boolean;
  GoalRunID: string | null;
  Strategy: string | null;
  CurrentUrl: string | null;
  Status: string | null;
  StepCount: number | null;
  Detail: string | null;
}

/** The narrow projection of the `ExecuteRemoteBrowserGoal` (start) mutation payload the channel reads. */
interface ExecuteRemoteBrowserGoalResult {
  ExecuteRemoteBrowserGoal: RemoteBrowserGoalPayload | null;
}

/** The narrow projection of the `GetRemoteBrowserGoalResult` (poll) query payload the channel reads. */
interface GetRemoteBrowserGoalResultPayload {
  GetRemoteBrowserGoalResult: RemoteBrowserGoalPayload | null;
}

/**
 * GraphQL mutation that asks the server to start PUSHING live CDP screencast frames for the session.
 * Returns `Streaming: true` when the backend supports `ScreenStreaming` and the stream started; the
 * channel then drives the surface's canvas. `Streaming: false` (capability absent / start failed) leaves
 * the surface on its 700ms snapshot poll fallback.
 */
const START_SCREENCAST_MUTATION = `
  mutation StartRemoteBrowserScreencast($agentSessionID: String!) {
    StartRemoteBrowserScreencast(agentSessionID: $agentSessionID) {
      Streaming
    }
  }
`;

/** GraphQL mutation that stops the server-pushed screencast (best-effort teardown). */
const STOP_SCREENCAST_MUTATION = `
  mutation StopRemoteBrowserScreencast($agentSessionID: String!) {
    StopRemoteBrowserScreencast(agentSessionID: $agentSessionID)
  }
`;

/**
 * GraphQL mutation that asks the server to start PUSHING live tab-audio chunks for the session — so a
 * co-agent demoing a video/audio site is HEARD. Returns `Streaming: true` when the backend can capture
 * audio (v1 gates by backend implementation) and the stream started; `Streaming: false` means no audio
 * (capability absent / start failed) and the client simply plays nothing.
 */
const START_AUDIO_STREAM_MUTATION = `
  mutation StartRemoteBrowserAudioStream($agentSessionID: String!) {
    StartRemoteBrowserAudioStream(agentSessionID: $agentSessionID) {
      Streaming
    }
  }
`;

/** GraphQL mutation that stops the server-pushed tab-audio stream (best-effort teardown). */
const STOP_AUDIO_STREAM_MUTATION = `
  mutation StopRemoteBrowserAudioStream($agentSessionID: String!) {
    StopRemoteBrowserAudioStream(agentSessionID: $agentSessionID)
  }
`;

/** The narrow projection of the `StartRemoteBrowserAudioStream` mutation payload the channel reads. */
interface StartRemoteBrowserAudioStreamResult {
  StartRemoteBrowserAudioStream: {
    Streaming: boolean;
  } | null;
}

/**
 * HUMAN-TAKEOVER mutation — relays ONE pointer/keyboard input the user performed on the live canvas into the
 * server-hosted browser (Collaborative control). Best-effort: the server returns `false` when the backend
 * lacks `HumanTakeover` or no live browser exists; the channel doesn't act on the boolean.
 */
const RELAY_HUMAN_INPUT_MUTATION = `
  mutation RelayRemoteBrowserHumanInput(
    $agentSessionID: String!, $kind: String!, $x: Float, $y: Float, $button: String, $key: String,
    $text: String, $deltaX: Float, $deltaY: Float, $modifiers: String
  ) {
    RelayRemoteBrowserHumanInput(
      agentSessionID: $agentSessionID, kind: $kind, x: $x, y: $y, button: $button, key: $key,
      text: $text, deltaX: $deltaX, deltaY: $deltaY, modifiers: $modifiers
    )
  }
`;

/**
 * VIEWPORT-RESIZE mutation — resizes the already-open remote browser page in place to match the usable
 * drawer area below the toolbar, then pushes a fresh screencast frame without navigating or reloading.
 */
const RESIZE_VIEWPORT_MUTATION = `
  mutation ResizeRemoteBrowserViewport($agentSessionID: String!, $width: Int!, $height: Int!) {
    ResizeRemoteBrowserViewport(agentSessionID: $agentSessionID, width: $width, height: $height)
  }
`;

/**
 * COPY-OUT query — reads the remote page's current text selection so the surface can write it to the LOCAL
 * clipboard on a `copy` / Cmd+C (the mirror of the `'text'` paste-in path). Returns `''` when nothing is
 * selected, no live browser exists, or the backend lacks `HumanTakeover`.
 */
const GET_SELECTION_QUERY = `
  query GetRemoteBrowserSelection($agentSessionID: String!) {
    GetRemoteBrowserSelection(agentSessionID: $agentSessionID) {
      Text
    }
  }
`;

/** The narrow projection of the `GetRemoteBrowserSelection` query payload the channel reads. */
interface GetRemoteBrowserSelectionResult {
  GetRemoteBrowserSelection: {
    Text: string;
  } | null;
}

/** The narrow projection of the `StartRemoteBrowserScreencast` mutation payload the channel reads. */
interface StartRemoteBrowserScreencastResult {
  StartRemoteBrowserScreencast: {
    Streaming: boolean;
  } | null;
}

/** GraphQL query the surface fetcher runs — the live screenshot + URL of the server browser. */
const REMOTE_BROWSER_SNAPSHOT_QUERY = `
  query RemoteBrowserSnapshot($agentSessionID: String!) {
    RemoteBrowserSnapshot(agentSessionID: $agentSessionID) {
      ScreenshotBase64
      CurrentUrl
    }
  }
`;

/** The narrow projection of the `RemoteBrowserSnapshot` query payload the channel reads. */
interface RemoteBrowserSnapshotResult {
  RemoteBrowserSnapshot: RemoteBrowserSnapshotView | null;
}

/**
 * VISION-QUERY mutation (separate from {@link EXECUTE_REMOTE_BROWSER_ACTION_MUTATION} — this OBSERVES the page,
 * it does not drive it). The server captures the live screenshot and runs a fast vision model over it, so the
 * non-omnimodal voice agent can "see" the page: a text description and/or localized elements with pixel
 * centroids. Backs both `browser_DescribePage` (no target) and `browser_LocateElement` (a target description).
 */
const INTERPRET_PAGE_MUTATION = `
  mutation InterpretRemoteBrowserPage($agentSessionID: String!, $query: String) {
    InterpretRemoteBrowserPage(agentSessionID: $agentSessionID, query: $query) {
      Description
      Elements {
        Label
        X
        Y
        Confidence
      }
      Detail
    }
  }
`;

/** One element localized by the visual interpreter — label + pixel centroid + confidence. */
interface RemoteBrowserInterpretedElement {
  Label: string;
  X: number;
  Y: number;
  Confidence: number;
}

/** The narrow projection of the `InterpretRemoteBrowserPage` mutation payload the channel reads. */
interface InterpretRemoteBrowserPageResult {
  InterpretRemoteBrowserPage: {
    Description: string | null;
    Elements: RemoteBrowserInterpretedElement[];
    Detail: string | null;
  } | null;
}

/** The result payload (serialized to JSON) the channel returns to the model per tool call. */
interface RemoteBrowserToolResult {
  success: boolean;
  /** The page URL after the action, when the server reported one. */
  currentUrl?: string;
  /** Human-readable detail (e.g. extracted page text for `browser_GetPageText`, or an error). */
  detail?: string;
  /** Structured DOM observation when `browser_Inspect` succeeds. */
  observation?: JSONValue;
  /** Per-field fill verification results when `browser_Fill` succeeds. */
  filled?: JSONValue;
  /** Error description when `success` is false. */
  error?: string;
}

/**
 * The REMOTE BROWSER as a pluggable interactive channel — a {@link BaseRealtimeChannelClient}
 * resolved from the `MJ: AI Agent Channels` registry row whose `ClientPluginClass` is
 * `'RealtimeRemoteBrowserChannel'`. One instance per session (ClassFactory-created at session
 * start).
 *
 * Topology (CLIENT-DIRECT, like the whiteboard — the browser just happens to live on the
 * server):
 *  - **Action**: the `browser_*` client-executed tool set ({@link REMOTE_BROWSER_TOOL_DEFINITIONS}).
 *    {@link ApplyAgentTool} maps a tool call → a normalized {@link RemoteBrowserAction}
 *    ({@link MapToolToAction}) and awaits the `ExecuteRemoteBrowserAction` GraphQL mutation
 *    (via {@link RealtimeChannelContext.ExecuteServerAction}) to drive the server browser,
 *    returning a concise JSON result for the model. Never throws — argument and transport
 *    failures map to a `{ success: false, error }` payload.
 *  - **Perception**: after a successful action, a `[browser]` context note carries the new
 *    page URL so the agent perceives where the page went; the surface independently polls a
 *    live screenshot.
 *  - **Surface**: {@link RemoteBrowserSurfaceComponent}, created dynamically in the channel
 *    tab; the plugin hands it the session's provider + id in {@link BindSurface} so it can
 *    poll `RemoteBrowserSnapshot`. HUMAN TAKEOVER is enabled by default (Collaborative): the
 *    user can click/type into the live canvas and those events relay to the server browser via
 *    {@link RELAY_HUMAN_INPUT_MUTATION} (server-gated on the backend's `HumanTakeover` capability).
 *
 * The channel keeps NO client-side state of record — the browser's state lives entirely on
 * the server — so {@link SerializeState} / {@link RestoreState} use the base no-op behavior.
 */
@RegisterClass(BaseRealtimeChannelClient, 'RealtimeRemoteBrowserChannel')
export class RemoteBrowserChannel extends BaseRealtimeChannelClient<RemoteBrowserSurfaceComponent> implements IChannelFrameProvider {
  /** The live bound surface, when the channel tab's pane is instantiated. */
  private surface: RemoteBrowserSurfaceComponent | null = null;

  /** Shared video bridge streaming browser frames to the model when the model supports inbound video. */
  private videoBridge: ChannelInboundVideoBridge | null = null;

  /**
   * Sourced tracks: Remote Browser can source inbound video to the model when the model supports it.
   */
  public override GetSourcedTracks(): readonly RealtimeTrackDescriptor[] {
    return [CHANNEL_INBOUND_VIDEO_TRACK];
  }

  /**
   * Produces the latest browser screenshot as a base64-encoded frame for the video bridge.
   * Under active screencast streaming, returns null to avoid redundant server snapshot round-trips
   * and duplicate frame sourcing into the video bridge.
   */
  public async GetLatestFrame(): Promise<string | null> {
    this.ensureVideoBridge();
    if (this.streaming) {
      return null;
    }
    const snapshot = await this.fetchSnapshot();
    return snapshot?.ScreenshotBase64 ?? null;
  }

  /** Subscription to the bound surface's `HumanInput` output, torn down on unbind/dispose. */
  private humanInputSub: Subscription | null = null;

  /** Subscription to the bound surface's `ViewportResize` output, torn down on unbind/dispose. */
  private viewportResizeSub: Subscription | null = null;

  /**
   * Whether the server confirmed it is PUSHING screencast frames for this session (`ScreenStreaming`
   * supported). When `true` the surface renders pushed frames on its canvas and skips its poll, and
   * {@link OnScreencastFrame} forwards each pushed frame to it. When `false` the surface keeps polling.
   */
  private streaming = false;

  /**
   * Whether the server confirmed it is PUSHING tab-audio chunks for this session (the backend can capture
   * audio). When `true` {@link OnAudioChunk} feeds each pushed chunk to {@link audioPlayer}; when `false`
   * no audio plays.
   */
  private audioStreaming = false;

  /**
   * The last URL the agent was TOLD about, so an unchanged page is not re-announced (#3496). `null`
   * until the first sighting, which is deliberately announced as a plain "current page" rather than
   * as somebody else navigating — the first page of a session was nobody's takeover.
   */
  private lastNotedUrl: string | null = null;
  /** Sequential history of pages visited in this session (capped for compact persistence). */
  private visitedHistory: RemoteBrowserHistoryEntry[] = [];
  /** Latest bounded screenshot data URL captured for post-session review & resume. */
  private lastScreenshotDataUrl: string | null = null;
  /** Debounce timer for saving updated screenshots without hammering storage on 60fps streams. */
  private saveTimer: ReturnType<typeof setTimeout> | null = null;

  private static readonly MAX_HISTORY_ENTRIES = 50;
  private static readonly MAX_SAVED_SCREENSHOT_BYTES = 1_500_000;
  private static readonly SCREENSHOT_SAVE_DEBOUNCE_MS = 1500;

  /**
   * How many browser operations the AGENT itself has in flight right now (#3496).
   *
   * Attribution cannot be read off the feed a change arrives on. A pushed frame or a perception poll
   * only says the page moved; it is `> 0` here that says the agent is the one moving it. Two cases
   * make that necessary rather than tidy:
   *
   * - **an action's frames outrun its reply.** Under streaming, frames of the new page are pushed
   *   while `ExecuteRemoteBrowserAction` is still in flight, so the observation reliably lands BEFORE
   *   the mutation returns the URL — the agent's own navigation announced back to it as a takeover.
   * - **a goal drives for minutes.** `browser_AchieveGoal` runs an autonomous loop server-side and
   *   every page it opens is observed with nothing yet returned, so the whole run would narrate
   *   itself as somebody else.
   *
   * A counter, not a flag: goals and actions overlap, and the last one to finish must not clear a
   * window another still owns.
   */
  private agentDrivingDepth = 0;

  /** The client-side audio player fed pushed chunks while {@link audioStreaming}; `null` until started. */
  private audioPlayer: RemoteBrowserAudioPlayer | null = null;

  /** Subscription to the bound surface's `AudioMutedChange` output (the speaker toggle), torn down on unbind. */
  private audioMutedSub: Subscription | null = null;

  /**
   * Poll cadence + deadline for {@link pollGoalResult} (the async `browser_AchieveGoal` result poll).
   * Protected so tests can shrink them; production polls every 2.5s for up to 5 minutes (a goal loop
   * past 5 min keeps running server-side, the model just gets a "still running" note).
   */
  // case-violation-ok-legacy-back-compat: Legacy protected member (>14d) — renaming breaks existing subclasses
  protected GoalPollIntervalMs = 2500;
  // case-violation-ok-legacy-back-compat: Legacy protected member (>14d) — renaming breaks existing subclasses
  protected GoalPollTimeoutMs = 5 * 60 * 1000;

  public get ChannelName(): string {
    return 'Remote Browser';
  }

  public get ToolNamePrefix(): string {
    return REMOTE_BROWSER_TOOL_PREFIX;
  }

  public get TabTitle(): string {
    return 'Browser';
  }

  public get TabIcon(): string {
    return 'fa-solid fa-globe';
  }

  public GetToolDefinitions(): RealtimeToolDefinition[] {
    return REMOTE_BROWSER_TOOL_DEFINITIONS;
  }

  public override GetSurfaceComponent(): Type<RemoteBrowserSurfaceComponent> {
    return RemoteBrowserSurfaceComponent;
  }

  /**
   * The remote browser's self-description: a real, server-hosted web browser the user can watch, with
   * every `browser_*` tool as a verb (so a tool a subclass adds shows up here too). The model is shown
   * its pixels (page frames), so the exposure ceiling is `pixels`.
   */
  public override GetDescriptor(): RealtimeChannelDescriptor {
    return {
      Key: this.ChannelName,
      Version: REALTIME_CHANNEL_CONTRACT_VERSION,
      DisplayName: this.TabTitle,
      OwningPackage: '@memberjunction/ng-conversations',
      Instructions:
        'A live web browser you can drive while the user watches: open pages, click, type, scroll and ' +
        'read what is on screen. Narrate what you are doing; do not announce each tiny step.',
      Nouns: [
        {
          Name: 'page',
          Description: 'The page the browser is currently showing (its URL and title).',
          Schema: { type: 'object' }
        }
      ],
      // Reading the page is what exposure limits: its text is the page's state, and what the vision model makes of the
      // screenshot (or where it finds an element) is derived from its pixels. A goal's result reports what the browser found.
      Verbs: BuildToolBackedVerbs(this.GetToolDefinitions(), this.ToolNamePrefix, 'agent', {
        [REMOTE_BROWSER_TOOL_NAMES.Inspect]: 'state',
        [REMOTE_BROWSER_TOOL_NAMES.GetPageText]: 'state',
        [REMOTE_BROWSER_TOOL_NAMES.DescribePage]: 'pixels',
        [REMOTE_BROWSER_TOOL_NAMES.LocateElement]: 'pixels',
        [REMOTE_BROWSER_TOOL_NAMES.AchieveGoal]: 'state',
      }),
      DisplayPolicy: 'open-on-start',
      DefaultAvailability: 'all-sessions',
      MaxExposure: 'pixels'
    };
  }

  /** First-run intro shown the first time the user opens the Browser tab (once per user). */
  public override GetOnboardingDetails(): ChannelOnboardingDetails {
    return {
      Heading: 'Remote Browser',
      Description:
        'The agent drives a live web browser on the server and you can watch it work right here. ' +
        'You can also grab the wheel: click and type directly on the live page and the agent picks ' +
        'up right where you left off.',
      Tips: [
        'Ask the agent to look something up, open a site or fill in a form — it controls the page.',
        'Click on the live view to take over, then click and type to drive it yourself — the "You\'re driving" badge shows when takeover is active.',
        'The current page URL is shown so you always know where the agent has navigated.',
      ],
      IconClass: 'fa-solid fa-globe',
    };
  }

  /** Starts the video bridge streaming browser frames to the model when inbound video is supported. */
  protected override OnInitialize(): void {
    this.ensureVideoBridge();
  }

  public override OnSessionStarted(): void {
    this.ensureVideoBridge();
  }

  private ensureVideoBridge(): ChannelInboundVideoBridge | null {
    if (!this.videoBridge && this.Context) {
      const descriptor = this.GetDescriptor();
      this.videoBridge = new ChannelInboundVideoBridge(() => this.Context?.Client, this, {
        SourceID: `${descriptor.Key}#${this.InstanceId}`,
        Label: descriptor.DisplayName,
        Kind: 'surface',
        ChannelKey: descriptor.Key,
      });
    }
    if (this.videoBridge && !this.videoBridge.IsActive && this.Context?.Client?.IsTrackEstablished('video', 'inbound')) {
      this.videoBridge.Start?.();
    }
    return this.videoBridge;
  }

  /**
   * Wires the dynamically-created surface: hands it a snapshot fetcher closing over the
   * channel context (session id + provider live there), so the surface stays transport-
   * agnostic. Set BEFORE the surface's first change detection (the pane binds synchronously),
   * so its `ngOnInit` poll has the fetcher.
   *
   * Also asks the server to start a live screencast. When the backend supports `ScreenStreaming` the
   * server starts PUSHING frames and reports `Streaming: true`; we flip the surface to canvas mode (its
   * poll is then skipped) and {@link OnScreencastFrame} paints each pushed frame. When the backend lacks
   * the capability (`Streaming: false`) the surface keeps the snapshot poll already running — graceful
   * fallback, no further action.
   *
   * HUMAN TAKEOVER is enabled BY DEFAULT (Collaborative): the surface is flipped `Interactive = true` and
   * its `HumanInput` output subscribed, forwarding each pointer/keyboard event to the server via
   * {@link RELAY_HUMAN_INPUT_MUTATION}. Takeover only takes effect on the canvas (screencast) path; the
   * `<img>` poll fallback stays view-only. The server gates the actual routing on the backend's
   * `HumanTakeover` capability, so this is safe to enable unconditionally.
   */
  public BindSurface(instance: RemoteBrowserSurfaceComponent): void {
    this.surface = instance;
    if (this.lastNotedUrl && !instance.CurrentUrl) {
      instance.CurrentUrl = this.lastNotedUrl;
    }
    if (this.lastScreenshotDataUrl && !instance.ScreenshotDataUrl) {
      instance.ScreenshotDataUrl = this.lastScreenshotDataUrl;
    }
    instance.Fetch = () => this.fetchSnapshot();
    // Copy-out: the surface reads the remote selection through this on a local `copy` and writes it locally.
    instance.FetchSelection = () => this.fetchSelection();
    instance.Interactive = true;
    this.ensureVideoBridge();
    this.humanInputSub = instance.HumanInput.subscribe((input) => this.relayHumanInput(input));
    this.viewportResizeSub = instance.ViewportResize?.subscribe((size) => this.relayViewportResize(size)) ?? null;
    this.audioMutedSub = instance.AudioMutedChange.subscribe((muted) => this.audioPlayer?.SetMuted(muted));
    void this.startScreencast(instance);
    void this.startAudioStream(instance);
  }

  /** Pauses the surface's snapshot poll while it is out of sight; the screencast and the audio keep running. */
  public override OnSurfaceVisibilityChange(visible: boolean): void {
    if (this.surface) {
      this.surface.Visible = visible;
    }
  }

  public override UnbindSurface(): void {
    this.flushSaveState();
    this.humanInputSub?.unsubscribe();
    this.humanInputSub = null;
    this.viewportResizeSub?.unsubscribe();
    this.viewportResizeSub = null;
    this.audioMutedSub?.unsubscribe();
    this.audioMutedSub = null;
    void this.stopScreencast();
    void this.stopAudioStream();
    this.surface = null;
  }

  public override Dispose(): void {
    this.flushSaveState();
    this.clearSaveTimer();
    this.clearScreencastTrailingTimer();
    this.pendingScreencastFrame = null;
    this.videoBridge?.Stop();
    this.videoBridge = null;
    this.humanInputSub?.unsubscribe();
    this.humanInputSub = null;
    this.viewportResizeSub?.unsubscribe();
    this.viewportResizeSub = null;
    this.audioMutedSub?.unsubscribe();
    this.audioMutedSub = null;
    void this.stopScreencast();
    void this.stopAudioStream();
    super.Dispose();
  }

  /** Timestamp of the last screencast frame pushed to the video bridge (paces pushes to negotiated cadence). */
  private lastScreencastPushTime = 0;

  /** Base64 content of the last frame pushed to the video bridge (for change-driven deduplication). */
  private lastPushedScreencastFrame: string | null = null;

  /** URL associated with the last frame pushed to the video bridge. */
  private lastPushedUrl: string | null = null;

  /** Minimum allowable screencast push cadence (250ms = 4 fps debounce limit during active bursts). */
  private static readonly SCREENCAST_MIN_CADENCE_MS = 250;

  /** Default screencast push cadence when not otherwise negotiated (1000ms = 1 fps ceiling for Gemini Live). */
  private static readonly SCREENCAST_DEFAULT_CADENCE_MS = 1000;

  /** Maximum interval (ms) between visual frame pushes on a static page (heartbeat to maintain track liveness). */
  private static readonly SCREENCAST_HEARTBEAT_MS = 15_000;

  /** Trailing timer to deliver the settled resting frame after a burst of rapid user activity. */
  private screencastTrailingTimer: ReturnType<typeof setTimeout> | null = null;

  /** Pending frame buffered during an active cooldown interval, waiting to settle. */
  private pendingScreencastFrame: { dataBase64: string; currentUrl?: string | null } | null = null;

  /** Cancels any active trailing-edge settle timer and clears the handle. */
  private clearScreencastTrailingTimer(): void {
    if (this.screencastTrailingTimer != null) {
      clearTimeout(this.screencastTrailingTimer);
      this.screencastTrailingTimer = null;
    }
  }

  /**
   * Pushes a frame to the video bridge, recording timestamp, frame content, and URL.
   */
  private pushScreencastFrame(dataBase64: string, currentUrl?: string | null): void {
    this.lastScreencastPushTime = Date.now();
    this.lastPushedScreencastFrame = dataBase64;
    this.lastPushedUrl = currentUrl ?? null;
    this.ensureVideoBridge()?.PushFrame(dataBase64);
  }

  /**
   * Resolves the effective push cadence in milliseconds based on the negotiated inbound video track.
   * Defaults to 1000ms (1 fps ceiling for Gemini Live), but clamps down to a minimum of 250ms (4 fps)
   * if the negotiated track specifies a higher `Rate`.
   */
  private getNegotiatedVideoCadenceMs(): number {
    const client = this.Context?.Client;
    if (!client) {
      return RemoteBrowserChannel.SCREENCAST_DEFAULT_CADENCE_MS;
    }
    const tracks: readonly RealtimeTrack[] = client.EstablishedTracks;
    const videoTrack = tracks.find(
      (t: RealtimeTrack) =>
        t.Descriptor.Modality === 'video' &&
        t.Descriptor.Direction === 'inbound'
    );
    const rate = videoTrack?.Descriptor.Rate;
    if (typeof rate === 'number' && rate > 0) {
      return Math.max(
        RemoteBrowserChannel.SCREENCAST_MIN_CADENCE_MS,
        Math.floor(1000 / rate)
      );
    }
    return RemoteBrowserChannel.SCREENCAST_DEFAULT_CADENCE_MS;
  }

  /**
   * Forwards one PUSHED screencast frame to the bound surface's canvas. Called by the session service
   * when a `RemoteBrowserScreencastFrame` arrives on the push-status stream for THIS session. No-op when
   * the channel isn't streaming or has no bound surface (e.g. its tab has not been shown yet).
   *
   * Under streaming the surface's snapshot poll is stopped, so this is the ONLY thing that sees the
   * page while frames are being pushed — which is why the frame now carries the URL (#3496). Without
   * it, a user navigating during a screencast changed the picture and nothing else: the agent kept
   * describing the page it last opened, and the pixels proving otherwise were right there on screen.
   *
   * Pushes to the video bridge are CHANGE-DRIVEN with a TRAILING-EDGE SETTLE DEBOUNCE:
   * 1. The human user surface renders immediately at full 60fps responsiveness.
   * 2. When the page is static (same image and URL), pushes are deduplicated to avoid burning
   *    ~15k tokens/min of identical visual context.
   * 3. A frame is pushed immediately on the leading edge when visual content or URL changes after
   *    the negotiated cadence (default 1000ms, clamped to >= 250ms).
   * 4. During rapid bursts (scrolling, typing, clicking) within the cooldown window, subsequent frames
   *    are buffered; when the cooldown expires, a trailing timer delivers the settled resting frame
   *    so the model never misses the final user state.
   * 5. A 15-second heartbeat ensures visual track liveness even during extended idle periods.
   *
   * @param dataBase64 The frame image as raw base64 JPEG (no `data:` prefix).
   * @param currentUrl The browser's URL when the frame was captured; absent from older servers.
   */
  public OnScreencastFrame(dataBase64: string, currentUrl?: string | null): void {
    if (!this.streaming) {
      return;
    }

    this.surface?.RenderFrame(dataBase64);
    this.recordScreenshotFrame(`data:image/jpeg;base64,${dataBase64}`);

    const now = Date.now();
    const cadenceMs = this.getNegotiatedVideoCadenceMs();
    const elapsed = now - this.lastScreencastPushTime;

    if (elapsed >= cadenceMs) {
      // Cooldown has expired: leading edge push.
      this.clearScreencastTrailingTimer();
      this.pendingScreencastFrame = null;

      const frameChanged = dataBase64 !== this.lastPushedScreencastFrame;
      const urlChanged = currentUrl != null && currentUrl !== this.lastPushedUrl;
      const heartbeatElapsed = elapsed >= RemoteBrowserChannel.SCREENCAST_HEARTBEAT_MS;

      if (frameChanged || urlChanged || heartbeatElapsed) {
        this.pushScreencastFrame(dataBase64, currentUrl);
      }
    } else {
      // Within cooldown window: buffer latest frame and schedule trailing settle timer.
      this.pendingScreencastFrame = { dataBase64, currentUrl };
      if (!this.screencastTrailingTimer) {
        const delay = Math.max(0, cadenceMs - elapsed);
        this.screencastTrailingTimer = setTimeout(() => {
          this.screencastTrailingTimer = null;
          if (!this.streaming || !this.pendingScreencastFrame) {
            return;
          }
          const { dataBase64: pendingData, currentUrl: pendingUrl } = this.pendingScreencastFrame;
          this.pendingScreencastFrame = null;

          const frameChanged = pendingData !== this.lastPushedScreencastFrame;
          const urlChanged = pendingUrl != null && pendingUrl !== this.lastPushedUrl;
          const heartbeat = (Date.now() - this.lastScreencastPushTime) >= RemoteBrowserChannel.SCREENCAST_HEARTBEAT_MS;

          if (frameChanged || urlChanged || heartbeat) {
            this.pushScreencastFrame(pendingData, pendingUrl);
          }
        }, delay);
      }
    }

    // #3496: URL perception note runs AFTER the push so the visual image lands before/with the note.
    this.notePageChange(currentUrl, 'observed');
  }

  /**
   * Feeds one PUSHED tab-audio chunk to the client-side audio player. Called by the session service when a
   * `RemoteBrowserAudioChunk` arrives on the push-status stream for THIS session. No-op when the channel
   * isn't audio-streaming or the player has been torn down.
   *
   * @param chunk The pushed audio chunk (base64 webm-opus + codec/seq metadata).
   */
  public OnAudioChunk(chunk: RemoteBrowserAudioChunkInput): void {
    if (this.audioStreaming) {
      this.audioPlayer?.Enqueue(chunk);
    }
  }

  /**
   * Asks the server to start the live screencast and, on success, flips the surface to canvas mode so it
   * stops polling and starts painting pushed frames. Best-effort: a `null`/`Streaming: false` result
   * (capability absent or transport failure) leaves the surface on its poll fallback.
   */
  private async startScreencast(instance: RemoteBrowserSurfaceComponent): Promise<void> {
    const sessionId = this.Context?.AgentSessionID;
    if (!sessionId) {
      return;
    }
    const data = await this.Context?.ExecuteServerAction<StartRemoteBrowserScreencastResult>(START_SCREENCAST_MUTATION, { agentSessionID: sessionId });
    if (data?.StartRemoteBrowserScreencast?.Streaming === true) {
      this.streaming = true;
      instance.Streaming = true;
    }
  }

  /**
   * Asks the server to start the live tab-audio stream and, on success, spins up the client-side
   * {@link RemoteBrowserAudioPlayer} (speaker ON by default — the call is the activating user gesture) so
   * pushed chunks play. Best-effort: a `null`/`Streaming: false` result (no audio capability or transport
   * failure) leaves the channel silent with no player.
   *
   * @param instance The bound surface, flipped to show the speaker toggle when audio starts.
   */
  private async startAudioStream(instance: RemoteBrowserSurfaceComponent): Promise<void> {
    const sessionId = this.Context?.AgentSessionID;
    if (!sessionId) {
      return;
    }
    const data = await this.Context?.ExecuteServerAction<StartRemoteBrowserAudioStreamResult>(START_AUDIO_STREAM_MUTATION, { agentSessionID: sessionId });
    if (data?.StartRemoteBrowserAudioStream?.Streaming === true) {
      this.audioStreaming = true;
      this.audioPlayer = new RemoteBrowserAudioPlayer(new MediaSourceAudioSink());
      // Speaker defaults ON; reflect that on the surface so the toggle renders un-muted.
      instance.AudioAvailable = true;
      instance.AudioMuted = false;
    }
  }

  /** Asks the server to stop the tab-audio stream (best-effort), disposes the player, and clears state. */
  private async stopAudioStream(): Promise<void> {
    const wasStreaming = this.audioStreaming;
    this.audioStreaming = false;
    this.audioPlayer?.Dispose();
    this.audioPlayer = null;
    const sessionId = this.Context?.AgentSessionID;
    if (!wasStreaming || !sessionId) {
      return;
    }
    await this.Context?.ExecuteServerAction(STOP_AUDIO_STREAM_MUTATION, { agentSessionID: sessionId });
  }

  /**
   * Relays ONE human-takeover input from the surface to the server's {@link RELAY_HUMAN_INPUT_MUTATION}.
   * Best-effort and fire-and-forget: never throws, and the boolean result is ignored (the server already
   * gates routing on the backend's `HumanTakeover` capability). No-op when no live session id exists.
   *
   * @param input The flattened pointer/keyboard input the user performed on the live canvas.
   */
  private relayHumanInput(input: RemoteBrowserHumanInputEvent): void {
    const sessionId = this.Context?.AgentSessionID;
    if (!sessionId) {
      return;
    }
    void this.Context?.ExecuteServerAction(RELAY_HUMAN_INPUT_MUTATION, {
      agentSessionID: sessionId,
      kind: input.kind,
      x: input.x ?? null,
      y: input.y ?? null,
      button: input.button ?? null,
      key: input.key ?? null,
      // Paste-in: the `'text'` kind carries the local clipboard text the server inserts into the page.
      text: input.text ?? null,
      deltaX: input.deltaX ?? null,
      deltaY: input.deltaY ?? null,
      // Server expects a comma-separated modifier list (e.g. "Shift,Control"); null when none held.
      modifiers: input.modifiers && input.modifiers.length > 0 ? input.modifiers.join(',') : null,
    });
  }

  /**
   * Relays the surface's measured usable viewport size (`{ Width, Height }`) to the server's
   * {@link RESIZE_VIEWPORT_MUTATION}, which resizes the already-open Playwright page in place and pushes a
   * fresh screencast frame without navigating or reloading. Best-effort and fire-and-forget.
   *
   * @param size The usable drawer viewport dimensions in CSS pixels.
   */
  private relayViewportResize(size: RemoteBrowserViewportSize): void {
    const sessionId = this.Context?.AgentSessionID;
    if (!sessionId || size.Width <= 0 || size.Height <= 0) {
      return;
    }
    void this.Context?.ExecuteServerAction(RESIZE_VIEWPORT_MUTATION, {
      agentSessionID: sessionId,
      width: Math.floor(size.Width),
      height: Math.floor(size.Height),
    });
  }

  /**
   * Reads the remote page's current selection for COPY-OUT — backs the surface's `FetchSelection`. Awaits
   * the `GetRemoteBrowserSelection` query and returns its text. Best-effort by contract
   * ({@link RemoteBrowserSelectionFetcher}): returns `''` when no session is live or the query fails, so a
   * best-effort copy never throws.
   */
  private async fetchSelection(): Promise<string> {
    const sessionId = this.Context?.AgentSessionID;
    if (!sessionId) {
      return '';
    }
    const data = await this.Context?.ExecuteServerAction<GetRemoteBrowserSelectionResult>(GET_SELECTION_QUERY, { agentSessionID: sessionId });
    return data?.GetRemoteBrowserSelection?.Text ?? '';
  }

  /** Asks the server to stop the screencast (best-effort) and clears the streaming flag. */
  private async stopScreencast(): Promise<void> {
    const wasStreaming = this.streaming;
    this.streaming = false;
    this.clearScreencastTrailingTimer();
    this.pendingScreencastFrame = null;
    this.lastPushedScreencastFrame = null;
    this.lastPushedUrl = null;
    this.lastScreencastPushTime = 0;
    const sessionId = this.Context?.AgentSessionID;
    if (!wasStreaming || !sessionId) {
      return;
    }
    await this.Context?.ExecuteServerAction(STOP_SCREENCAST_MUTATION, { agentSessionID: sessionId });
  }

  /**
   * Fetches one live snapshot of the server browser for the surface — the PERCEPTION poll.
   * Best-effort by contract ({@link RemoteBrowserSnapshotFetcher}): returns `null` when no
   * session is live or the query fails (the surface keeps its last good frame).
   *
   * Also the channel's chance to NOTICE a page change it did not cause (#3496): the poll already
   * carries the URL, and until now only the surface read it.
   */
  private async fetchSnapshot(): Promise<RemoteBrowserSnapshotView | null> {
    const sessionId = this.Context?.AgentSessionID;
    if (!sessionId) {
      return null;
    }
    const data = await this.Context?.ExecuteServerAction<RemoteBrowserSnapshotResult>(REMOTE_BROWSER_SNAPSHOT_QUERY, { agentSessionID: sessionId });
    const snapshot = data?.RemoteBrowserSnapshot ?? null;
    if (snapshot?.ScreenshotBase64) {
      this.recordScreenshotFrame(`data:image/png;base64,${snapshot.ScreenshotBase64}`);
    }
    this.notePageChange(snapshot?.CurrentUrl ?? null, 'observed');
    return snapshot;
  }

  /** Returns a compact summary of the active remote browser URL and navigation history for surface notes and peek calls. */
  public override GetState(): JSONObject {
    return {
      currentUrl: this.lastNotedUrl ?? null,
      historyCount: this.visitedHistory.length,
      recentUrls: this.visitedHistory.slice(-5).map((h) => h.Url),
    };
  }

  /** Serializes the visited page history and latest bounded screenshot for review / resume. */
  public override SerializeState(): string | null {
    if (!this.lastNotedUrl && this.visitedHistory.length === 0 && !this.lastScreenshotDataUrl) {
      return null;
    }
    const payload: SerializedRemoteBrowserState = {
      V: 1,
      CurrentUrl: this.lastNotedUrl,
      History: this.visitedHistory,
      ...(this.lastScreenshotDataUrl ? { ScreenshotDataUrl: this.lastScreenshotDataUrl } : {}),
    };
    return JSON.stringify(payload);
  }

  /** Restores saved URL history and screenshot metadata from a prior session leg. */
  public override RestoreState(stateJson: string): boolean {
    const parsed = SafeJSONParse<Partial<SerializedRemoteBrowserState>>(stateJson);
    if (!parsed || typeof parsed !== 'object') {
      return false;
    }
    const safeUrl =
      typeof parsed.CurrentUrl === 'string' && IsAllowedExternalMediaUrl(parsed.CurrentUrl)
        ? parsed.CurrentUrl.trim()
        : null;
    const history = Array.isArray(parsed.History)
      ? parsed.History
          .filter(
            (h): h is RemoteBrowserHistoryEntry =>
              h != null &&
              typeof h === 'object' &&
              typeof h.Url === 'string' &&
              IsAllowedExternalMediaUrl(h.Url),
          )
          .slice(-RemoteBrowserChannel.MAX_HISTORY_ENTRIES)
      : [];
    const screenshot =
      typeof parsed.ScreenshotDataUrl === 'string' &&
      IsSafeRasterImageDataUrl(parsed.ScreenshotDataUrl) &&
      parsed.ScreenshotDataUrl.length <= RemoteBrowserChannel.MAX_SAVED_SCREENSHOT_BYTES
        ? parsed.ScreenshotDataUrl
        : null;
    if (!safeUrl && history.length === 0 && !screenshot) {
      return false;
    }
    this.lastNotedUrl = safeUrl;
    this.visitedHistory = history;
    this.lastScreenshotDataUrl = screenshot;
    return true;
  }

  private recordScreenshotFrame(dataUrl: string): void {
    if (!IsSafeRasterImageDataUrl(dataUrl) || dataUrl.length > RemoteBrowserChannel.MAX_SAVED_SCREENSHOT_BYTES) {
      return;
    }
    this.lastScreenshotDataUrl = dataUrl;
    this.scheduleSaveState();
  }

  private scheduleSaveState(): void {
    if (this.saveTimer !== null || !this.Context) {
      return;
    }
    this.saveTimer = setTimeout(() => {
      this.saveTimer = null;
      this.flushSaveState();
    }, RemoteBrowserChannel.SCREENSHOT_SAVE_DEBOUNCE_MS);
  }

  private clearSaveTimer(): void {
    if (this.saveTimer !== null) {
      clearTimeout(this.saveTimer);
      this.saveTimer = null;
    }
  }

  private flushSaveState(): void {
    this.clearSaveTimer();
    const serialized = this.SerializeState();
    if (serialized) {
      this.Context?.RequestSave(serialized);
    }
  }

  /**
   * The ONE place the agent is told where the page is (#3496).
   *
   * Before this, the `[browser] current page:` note was pushed from exactly two call sites, both
   * immediately after a server action the MODEL itself initiated. That placement — not any caching —
   * was the bug: **a surface change the agent did not cause was invisible to it.** A user taking over
   * and navigating produced no note, so the agent went on confidently describing the previous page,
   * and only corrected when told to look again. Human takeover is on by default for `Collaborative`
   * providers, so the default configuration was the broken one.
   *
   * Routing every observation through here makes the rule "the agent hears about the page whenever it
   * MOVES, whoever moved it" — a property of this method rather than of where callers happen to be.
   *
   * `cause` is what the agent could never work out for itself. An `'agent'` change is one this
   * channel just performed; anything spotted by the perception poll or a pushed frame is
   * `'observed'` — someone else is driving, and saying so is the difference between the agent
   * knowing the page moved and knowing it is no longer the one moving it.
   *
   * Silent when the URL has not changed, which is not an optimisation but a requirement: the
   * perception poll runs every ~700ms and an unconditional note would bury the conversation in
   * hundreds of identical lines.
   */
  private notePageChange(url: string | null | undefined, cause: 'agent' | 'observed'): void {
    const next = (url ?? '').trim();
    if (next.length === 0) {
      return;
    }
    // The live-view bar is refreshed even when the URL is unchanged: it is idempotent, and in
    // streaming mode it is the only thing keeping the bar off "No page loaded yet".
    this.surface?.SetCurrentUrl(next);
    if (next === this.lastNotedUrl) {
      return;
    }
    const firstSighting = this.lastNotedUrl === null;
    this.lastNotedUrl = next;
    if (IsAllowedExternalMediaUrl(next)) {
      const lastEntry = this.visitedHistory[this.visitedHistory.length - 1];
      if (!lastEntry || lastEntry.Url !== next) {
        this.visitedHistory = [
          ...this.visitedHistory.slice(-(RemoteBrowserChannel.MAX_HISTORY_ENTRIES - 1)),
          { Url: next, VisitedAt: new Date().toISOString() },
        ];
      }
      this.flushSaveState();
    }
    // A change seen WHILE the agent is driving is the agent's own, whichever feed spotted it first.
    const byAgent = cause === 'agent' || this.agentDrivingDepth > 0;
    this.RecordChange({ Author: byAgent ? 'agent' : 'user', Perceive: false });
    this.Context?.SendContextNote(
      byAgent || firstSighting
        ? `[browser] current page: ${next}`
        : `[browser] the page changed to: ${next} — you did not navigate here, so someone else is driving. `
          + `Describe THIS page, not the one you last opened.`,
    );
  }

  /**
   * Runs one agent-initiated browser operation with {@link agentDrivingDepth} raised, so any page
   * change observed while it runs is attributed to the agent rather than to a phantom third party.
   *
   * `finally` and not a trailing decrement: the window must close on a thrown transport error too,
   * or one failed tool call would leave the channel permanently unable to report a real takeover.
   */
  private async whileAgentDrives<T>(work: () => Promise<T>): Promise<T> {
    this.agentDrivingDepth++;
    try {
      return await work();
    } finally {
      this.agentDrivingDepth--;
    }
  }

  /**
   * Executes ONE `browser_*` tool call: maps it to a server action and awaits the
   * `ExecuteRemoteBrowserAction` mutation, then returns a concise JSON result the model reads.
   * On success it also feeds the new page URL to the agent as a `[browser]` context note. Never
   * throws — bad arguments, no live session, and server failures all become a failed-result
   * payload so the model can narrate the problem.
   */
  public async ApplyAgentTool(toolName: string, argsJson: string): Promise<string> {
    // VISION-QUERY branch: the two interpreter tools OBSERVE the page (run a vision model over a screenshot)
    // rather than drive it, so they route to the separate interpret mutation, not MapToolToAction.
    if (toolName === REMOTE_BROWSER_TOOL_NAMES.DescribePage) {
      return this.interpretPage(undefined);
    }
    if (toolName === REMOTE_BROWSER_TOOL_NAMES.AchieveGoal) {
      return this.achieveGoal(argsJson);
    }
    if (toolName === REMOTE_BROWSER_TOOL_NAMES.LocateElement) {
      const description = this.asArgString(this.parseArgs(argsJson)['description']);
      if (!description) {
        return this.fail('browser_LocateElement requires a "description" of the element to find.');
      }
      return this.interpretPage(description);
    }

    let action: RemoteBrowserAction;
    try {
      action = MapToolToAction(toolName, this.parseArgs(argsJson));
    } catch (error) {
      const message = error instanceof RemoteBrowserToolArgError ? error.message : 'Invalid Remote Browser tool arguments.';
      return this.fail(message);
    }

    // Briefly WAIT for the session id rather than failing instantly: the model can fire a tool the
    // first beat it connects, before mintSession binds the id (the "session id missing" race).
    const sessionId = await this.ResolveAgentSessionId();
    if (!sessionId) {
      // Diagnostic: distinguishes "channel never Initialized (no Context)" from "session id never
      // resolved within the wait window" — the two distinct causes of a null id at tool-execution time.
      console.warn('[RemoteBrowser] browser tool invoked but AgentSessionID is null', {
        tool: toolName,
        hasContext: !!this.Context,
        agentSessionID: this.Context?.AgentSessionID ?? null,
      });
      return this.fail('No live browser session is available yet — the realtime session may still be connecting; try again in a moment.');
    }

    return this.whileAgentDrives(async () => {
      const data = await this.Context?.ExecuteServerAction<ExecuteRemoteBrowserActionResult>(
        EXECUTE_REMOTE_BROWSER_ACTION_MUTATION,
        this.buildVariables(sessionId, action),
      );
      const result = data?.ExecuteRemoteBrowserAction ?? null;
      if (!result) {
        return this.fail('The browser action could not be executed (no response from the server).');
      }
      if (!result.Success) {
        return this.fail(result.Detail ?? 'The browser action failed.');
      }

      // PERCEPTION: tell the agent where the page is now (background — no spoken reply), and refresh
      // the live-view bar, which in streaming mode has no poll feeding it.
      this.notePageChange(result.CurrentUrl, 'agent');
      return this.ok(result.CurrentUrl, result.Detail, result.ObservationJson, result.FilledJson);
    });
  }

  /** Builds the flat mutation variables from a normalized action (omitted fields ride as null). */
  private buildVariables(sessionId: string, action: RemoteBrowserAction): Record<string, JSONValue> {
    return {
      agentSessionID: sessionId,
      kind: action.Kind,
      url: action.Url ?? null,
      selector: action.Selector ?? null,
      x: action.X ?? null,
      y: action.Y ?? null,
      text: action.Text ?? null,
      key: action.Key ?? null,
      deltaX: action.DeltaX ?? null,
      deltaY: action.DeltaY ?? null,
      ms: action.Ms ?? null,
      ...(action.Ref !== undefined ? { ref: action.Ref } : {}),
      ...(action.ValuesJson !== undefined ? { valuesJson: action.ValuesJson } : {}),
    };
  }

  /**
   * GOAL path for the `browser_AchieveGoal` tool: hands a high-level goal to the server's autonomous
   * browser agent (computer-use loop / native AI) via {@link EXECUTE_REMOTE_BROWSER_GOAL_MUTATION} and
   * returns a concise result for the model. Never throws — failures map to a `{ success: false }` string.
   *
   * @param argsJson The raw tool-call arguments (`{ goal, startUrl? }`).
   * @returns The model-readable result string.
   */
  private async achieveGoal(argsJson: string): Promise<string> {
    // Wait briefly for the session id (mint/reconnect race) before giving up — see ResolveAgentSessionId.
    const sessionId = await this.ResolveAgentSessionId();
    if (!sessionId) {
      return this.fail('No live browser session is available yet — the realtime session may still be connecting; try again in a moment.');
    }
    const args = this.parseArgs(argsJson);
    const goal = this.asArgString(args['goal']);
    if (!goal) {
      return this.fail('browser_AchieveGoal requires a "goal" describing what to accomplish.');
    }
    const startUrl = this.asArgString(args['startUrl']) ?? null;

    // START the goal (returns immediately with a GoalRunID) then POLL — a goal loop can run for
    // minutes, far longer than any single request survives, so we never hold one open for the loop.
    // The whole span is agent-driven: every page the loop opens is observed with nothing returned
    // yet, so without the window the agent would narrate its own goal as somebody else's takeover.
    return this.whileAgentDrives(async () => {
      const startData = await this.Context?.ExecuteServerAction<ExecuteRemoteBrowserGoalResult>(EXECUTE_REMOTE_BROWSER_GOAL_MUTATION, {
        agentSessionID: sessionId,
        goal,
        startUrl,
      });
      const started = startData?.ExecuteRemoteBrowserGoal ?? null;
      if (!started) {
        return this.fail('The browser goal could not be started (no response from the server).');
      }
      // Defensive: if the server ever returns a terminal status synchronously, use it directly.
      const result = started.Status === 'Running' && started.GoalRunID
        ? await this.pollGoalResult(sessionId, started.GoalRunID)
        : started;
      if (!result) {
        return this.fail('The browser goal is taking longer than expected and could not be confirmed. It may still be running.');
      }
      this.notePageChange(result.CurrentUrl, 'agent');
      if (!result.Success) {
        return this.fail(result.Detail ?? `The goal could not be completed (${result.Status ?? 'unknown'}).`);
      }
      return this.ok(result.CurrentUrl, result.Detail ?? `Goal completed (${result.Status ?? 'Completed'}, ${result.StepCount ?? 0} steps).`);
    });
  }

  /**
   * Polls {@link GET_REMOTE_BROWSER_GOAL_RESULT_QUERY} for a started goal run until it reports a
   * terminal status (anything other than `Running`), then returns that terminal payload. Each poll is
   * a short request, so no transport boundary times out while a long goal loop runs server-side.
   *
   * Returns `null` if the goal is still `Running` after {@link GoalPollTimeoutMs} (the loop keeps
   * running server-side; the caller maps this to a "still running" message), the session went away, or
   * the run id is no longer known (`Unknown` — expired/superseded).
   */
  private async pollGoalResult(sessionId: string, goalRunID: string): Promise<RemoteBrowserGoalPayload | null> {
    const interval = Math.max(1, this.GoalPollIntervalMs);
    for (let waited = 0; waited < this.GoalPollTimeoutMs; waited += interval) {
      await new Promise<void>((resolve) => setTimeout(resolve, interval));
      // The session ended mid-goal — stop polling (the live browser is gone).
      if (!this.Context?.AgentSessionID) {
        return null;
      }
      const data = await this.Context.ExecuteServerAction<GetRemoteBrowserGoalResultPayload>(GET_REMOTE_BROWSER_GOAL_RESULT_QUERY, {
        agentSessionID: sessionId,
        goalRunID,
      });
      const payload = data?.GetRemoteBrowserGoalResult ?? null;
      // A transient null (one failed poll) shouldn't abort — keep polling until the deadline.
      if (payload && payload.Status !== 'Running') {
        return payload;
      }
    }
    return null;
  }

  /**
   * Runs the VISION-QUERY path for the `browser_DescribePage` / `browser_LocateElement` tools: awaits the
   * `InterpretRemoteBrowserPage` mutation (server captures a screenshot + runs a fast vision model) and returns
   * a concise JSON string the model reads. For a describe (no `query`) it returns `{ description }`; for a locate
   * it returns `{ found, element, all }` so the agent can `browser_Click` the centroid. Never throws — a null
   * session, no response, or a server detail-only result all map to a result string the model can narrate.
   *
   * @param query The visual target to locate, or `undefined` for a plain page description.
   * @returns A JSON string describing the interpretation for the model.
   */
  private async interpretPage(query: string | undefined): Promise<string> {
    // Wait briefly for the session id (mint/reconnect race) before giving up — see ResolveAgentSessionId.
    const sessionId = await this.ResolveAgentSessionId();
    if (!sessionId) {
      console.warn('[RemoteBrowser] interpret tool invoked but AgentSessionID is null', {
        hasContext: !!this.Context,
        agentSessionID: this.Context?.AgentSessionID ?? null,
      });
      return this.fail('No live browser session is available yet — the realtime session may still be connecting; try again in a moment.');
    }

    const data = await this.Context?.ExecuteServerAction<InterpretRemoteBrowserPageResult>(INTERPRET_PAGE_MUTATION, {
      agentSessionID: sessionId,
      query: query ?? null,
    });
    const result = data?.InterpretRemoteBrowserPage ?? null;
    if (!result) {
      return this.fail('The page could not be interpreted (no response from the server).');
    }

    if (query === undefined) {
      // DescribePage — hand back the description (or the server's detail note when nothing was interpreted).
      return JSON.stringify({ description: result.Description ?? result.Detail ?? null });
    }

    // LocateElement — surface whether anything matched, the best match, and all candidates.
    const elements = result.Elements ?? [];
    const best = elements[0];
    return JSON.stringify({
      found: elements.length > 0,
      element: best ? { label: best.Label, x: best.X, y: best.Y } : null,
      all: elements,
      ...(result.Detail ? { detail: result.Detail } : {}),
    });
  }

  /** Coerces a parsed tool-arg to a non-empty string, or `undefined` when absent / wrong-typed. */
  private asArgString(value: JSONValue | undefined): string | undefined {
    return typeof value === 'string' && value.trim().length > 0 ? value.trim() : undefined;
  }

  /** Parses the tool-args JSON into a plain object; returns `{}` for empty/malformed input. */
  private parseArgs(argsJson: string): Record<string, JSONValue> {
    const trimmed = argsJson?.trim();
    if (!trimmed) {
      return {};
    }
    try {
      const parsed: unknown = JSON.parse(trimmed);
      return parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed) ? (parsed as Record<string, JSONValue>) : {};
    } catch {
      return {};
    }
  }

  /** Builds a successful tool-result JSON string for the model. */
  private ok(
    currentUrl: string | null,
    detail: string | null,
    observationJson?: string | null,
    filledJson?: string | null,
  ): string {
    const result: RemoteBrowserToolResult = { success: true };
    if (currentUrl) {
      result.currentUrl = currentUrl;
    }
    if (detail) {
      result.detail = detail;
    }
    if (observationJson) {
      try {
        result.observation = JSON.parse(observationJson) as JSONValue;
      } catch {
        // Ignore malformed observation JSON
      }
    }
    if (filledJson) {
      try {
        result.filled = JSON.parse(filledJson) as JSONValue;
      } catch {
        // Ignore malformed filled JSON
      }
    }
    return JSON.stringify(result);
  }

  /** Builds a failed tool-result JSON string for the model. */
  private fail(error: string): string {
    const result: RemoteBrowserToolResult = { success: false, error };
    return JSON.stringify(result);
  }
}

/**
 * Tree-shaking prevention: the Remote Browser channel is resolved dynamically through the
 * ClassFactory (by the registry row's `ClientPluginClass` key), so this static call is what
 * keeps its `@RegisterClass` side effect from being eliminated by the bundler. Called from
 * `conversations.module.ts` alongside {@link LoadRealtimeWhiteboardChannel}.
 */
export function LoadRealtimeRemoteBrowserChannel(): void {
  // intentional no-op — the import side effect performs the registration
}
