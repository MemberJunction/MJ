/**
 * The shared CDP {@link IRemoteBrowserSession} implementation — implemented ONCE here and reused by all
 * 5 Remote Browser drivers via {@link import('./base-cdp-remote-browser-provider').BaseCdpRemoteBrowserProvider}.
 *
 * The session is a thin, strongly-typed adapter between the Base session contract and the enriched
 * `@memberjunction/computer-use` `PlaywrightBrowserAdapter`:
 * - Core methods translate Base actions to computer-use actions (see {@link mapRemoteBrowserAction})
 *   and run them through the already-connected adapter, mapping results back to the Base shape.
 * - Capability-gated methods (`StartScreencast`/`StopScreencast`, `RouteHumanInput`, `GetLiveViewUrl`,
 *   `InvokeNativeAIControl`) check the backend's feature flag first and throw
 *   {@link RemoteBrowserCapabilityNotSupportedError} when off; live-view and native-AI delegate to the
 *   driver-supplied {@link ICdpSessionBackend}.
 *
 * @see `packages/AI/RemoteBrowser/Base/src/remote-browser-session.ts` for the contract this implements.
 */

import { LogError } from '@memberjunction/core';
import {
  IRemoteBrowserProviderFeatures,
  IRemoteBrowserSession,
  RemoteBrowserAction,
  RemoteBrowserActionResult,
  RemoteBrowserAudioChunk,
  RemoteBrowserCapabilityNotSupportedError,
  RemoteBrowserClickAction,
  RemoteBrowserGoalResult,
  RemoteBrowserHumanInput,
  RemoteBrowserScreencastFrame,
  RunComputerUseGoalOptions,
} from '@memberjunction/remote-browser-base';
import { ActionExecutionResult, PlaywrightBrowserAdapter, RunComputerUseParams, ScreencastFrame, ScreencastOptions } from '@memberjunction/computer-use';
import { MapHumanInput, MapRemoteBrowserAction } from './map-action';
import { ActivatingKey, ClickTarget, FillPageFields, InspectPageDom, NormalizeNavigableUrl, ResolveClickTarget, ResolveKeyTarget } from './dom-inspection';
import { ICdpAudioCaptureHandle, ICdpSessionBackend } from './cdp-session-backend';
import { ComputerUseGoalEngineFactory, DefaultComputerUseGoalEngineFactory } from './computer-use-goal-engine';
import { WrapAdapterWithContext } from './context-injection';

/** Most page text a `getPageText` action returns (characters); a long article otherwise floods the agent's context. */
const PAGE_TEXT_MAX_CHARS = 20000;

/**
 * Caps a requested viewport size proportionally to fit within `maxWidth × maxHeight` (defaulting to
 * the CDP screencast stream's `1280 × 800` ceiling). Preserving the aspect ratio ensures a maximized
 * pane that exceeds the stream limit still fills the drawer edge-to-edge without letterboxing or distortion.
 *
 * Returns `null` when either dimension is non-positive or non-finite.
 */
export function ClampViewportToScreencastBounds(
  width: number,
  height: number,
  maxWidth: number = 1280,
  maxHeight: number = 800,
): { Width: number; Height: number } | null {
  const rawWidth = Math.floor(width);
  const rawHeight = Math.floor(height);
  if (!Number.isFinite(rawWidth) || !Number.isFinite(rawHeight) || rawWidth <= 0 || rawHeight <= 0) {
    return null;
  }
  const scale = Math.min(1, maxWidth / rawWidth, maxHeight / rawHeight);
  return {
    Width: Math.max(1, Math.round(rawWidth * scale)),
    Height: Math.max(1, Math.round(rawHeight * scale)),
  };
}

/**
 * The shared, CDP-backed live remote-browser session. Constructed by
 * {@link import('./base-cdp-remote-browser-provider').BaseCdpRemoteBrowserProvider.Connect} with an
 * already-launched (CDP-attached) {@link PlaywrightBrowserAdapter}, the CDP endpoint string, the
 * backend's capability flags, and the driver's {@link ICdpSessionBackend} hooks.
 */
export class CdpRemoteBrowserSession implements IRemoteBrowserSession {
  /**
   * The computer-use goal-engine factory used by {@link CdpRemoteBrowserSession.RunComputerUseGoal}.
   * Defaults to the base `ComputerUseEngine` (requires a controller model); bind
   * `MJComputerUseEngine` here at startup for vision-model auto-selection, or a fake in tests.
   */
  private static goalEngineFactory: ComputerUseGoalEngineFactory = DefaultComputerUseGoalEngineFactory;

  /**
   * Overrides the computer-use goal-engine factory (the injection seam — production binds the MJ engine;
   * tests inject a fake).
   *
   * @param factory The factory that builds a goal engine per run.
   */
  public static SetGoalEngineFactory(factory: ComputerUseGoalEngineFactory): void {
    CdpRemoteBrowserSession.goalEngineFactory = factory;
  }

  /**
   * The connected computer-use adapter that performs all real CDP I/O. Held privately; subclasses /
   * backends reach perception via {@link CdpRemoteBrowserSession.Adapter}.
   */
  private readonly adapter: PlaywrightBrowserAdapter;

  /** The CDP endpoint this session is attached to (returned by {@link CdpRemoteBrowserSession.GetCdpEndpoint}). */
  private readonly cdpEndpoint: string;

  /** The backend's capability flags; gate every capability-gated method below. */
  private readonly features: IRemoteBrowserProviderFeatures;

  /** Driver-supplied hooks for the backend-specific session concerns (live-view, native-AI, release). */
  private readonly backend: ICdpSessionBackend;

  /** The backend display name, used only in capability-error messages. */
  private readonly providerName: string;

  /**
   * Idle-keyframe interval (ms). CDP's `Page.screencastFrame` only fires on a viewport REPAINT, so a
   * static page, an SPA that finished painting before/around stream start, or any missed repaint would
   * leave the live view frozen on a stale (often blank) frame. While streaming we force a fresh frame
   * whenever the stream has been quiet for this long, so the canvas always converges to the true page
   * within ~1s. During active interaction real repaint frames keep `lastFrameAt` fresh and the timer
   * never fires — so this adds no traffic when the page is genuinely animating.
   */
  private static readonly SCREENCAST_KEYFRAME_IDLE_MS = 1000;

  /**
   * Frame-sizing caps for the live view. WITHOUT these, CDP streams frames at the full viewport ×
   * the host's device-pixel-ratio (2× on Retina) at full quality — so a heavy, image-dense page
   * (Amazon, Gemini) produces multi-MB JPEG frames that choke / get dropped on the subscription
   * transport, while a light page (Wikipedia) squeaks through: the "works on some sites, blank on
   * others" bug. CDP scales frames down to fit MaxWidth/MaxHeight server-side, so this also slashes
   * bandwidth and the PushStatusUpdates flood. A live "watch the agent browse" view does not need
   * 1:1 fidelity. JPEG quality 60 is plenty for a thumbnail-scale stream.
   */
  private static readonly SCREENCAST_OPTIONS: ScreencastOptions = {
    Format: 'jpeg',
    Quality: 60,
    MaxWidth: 1280,
    MaxHeight: 800,
    EveryNthFrame: 1,
  };

  /** Active idle-keyframe timer while a screencast is running; `null` when not streaming. */
  private screencastKeyframeTimer: ReturnType<typeof setInterval> | null = null;

  /** Epoch ms of the last frame emitted on the active stream (repaint OR forced). 0 when not streaming. */
  private lastFrameAt = 0;

  /** Monotonic counter for structured page observations (`obs-1`, `obs-2`, ...). */
  private observationSequence = 0;

  /**
   * The active backend audio-capture handle while an audio stream is running; `null` when not streaming
   * audio. Held so {@link StopAudioStream} and {@link Close} can tear the capture down.
   */
  private audioCaptureHandle: ICdpAudioCaptureHandle | null = null;

  /**
   * Constructs a {@link CdpRemoteBrowserSession}.
   *
   * @param adapter A {@link PlaywrightBrowserAdapter} already launched and attached to the backend's CDP endpoint.
   * @param cdpEndpoint The CDP connect endpoint URL the adapter is attached to.
   * @param features The backend's capability flags (drives capability gating).
   * @param backend The driver-supplied backend hooks for live-view / native-AI / release.
   * @param providerName Optional backend display name for capability-error messages.
   */
  constructor(
    adapter: PlaywrightBrowserAdapter,
    cdpEndpoint: string,
    features: IRemoteBrowserProviderFeatures,
    backend: ICdpSessionBackend,
    providerName: string = '',
  ) {
    this.adapter = adapter;
    this.cdpEndpoint = cdpEndpoint;
    this.features = features ?? {};
    this.backend = backend;
    this.providerName = providerName;
    // An agent drives this browser, so it opens only http(s) pages, however the navigation arrives.
    void adapter.RestrictNavigation(null);
  }

  /** @inheritdoc */
  public async RestrictPrivateNetwork(allowedHosts: string[]): Promise<void> {
    await this.adapter.RestrictNavigation(allowedHosts);
  }

  /**
   * The connected computer-use adapter, exposed to subclasses / backends that need raw perception
   * (`GetVisibleText`, `GetAccessibilitySnapshot`, `QueryElement`) beyond the Base session surface.
   * Protected: not part of the public {@link IRemoteBrowserSession} contract.
   */
  // case-violation-ok-legacy-back-compat: Legacy protected member (>14d) — renaming breaks existing subclasses
  protected get Adapter(): PlaywrightBrowserAdapter {
    return this.adapter;
  }

  // ── Core (universal CDP substrate) ──────────────────────────────────────────

  /**
   * @inheritdoc
   */
  public GetCdpEndpoint(): string {
    return this.cdpEndpoint;
  }

  /**
   * @inheritdoc
   */
  public async Navigate(url: string): Promise<RemoteBrowserActionResult> {
    try {
      // Bare domains become https:// URLs; any scheme but http(s) is refused.
      await this.adapter.Navigate(NormalizeNavigableUrl(url));
      // Force an immediate live-view frame: CDP only emits a screencast frame on a repaint, so the
      // first navigation can otherwise leave the user staring at a blank surface (best-effort).
      await this.pushImmediateFrame();
      return { Success: true, CurrentUrl: this.adapter.CurrentUrl };
    } catch (err) {
      return {
        Success: false,
        CurrentUrl: this.adapter.CurrentUrl,
        Detail: this.errorDetail(err),
      };
    }
  }

  /**
   * @inheritdoc
   */
  public async ExecuteAction(action: RemoteBrowserAction): Promise<RemoteBrowserActionResult> {
    // Inspect, fill and page text read or write the DOM directly; their failures throw to the caller,
    // which reports them (and recovers a dead browser) like any other action failure.
    if (action.Kind === 'inspect') {
      const observation = await InspectPageDom(this.adapter, this.nextObservationId());
      return {
        Success: true,
        CurrentUrl: observation.Url,
        Detail: `Inspected "${observation.Title || observation.Url}" (${observation.Fields.length} field(s), ${observation.Actions.length} action(s)).`,
        Observation: observation,
      };
    }
    if (action.Kind === 'fill') {
      const filled = await FillPageFields(this.adapter, action.Values, this.nextObservationId());
      if (filled.Filled?.length) {
        await this.pushImmediateFrame();
      }
      return filled;
    }
    if (action.Kind === 'getPageText') {
      const text = (await this.adapter.GetVisibleText()).slice(0, PAGE_TEXT_MAX_CHARS);
      return { Success: true, CurrentUrl: this.adapter.CurrentUrl, Detail: text };
    }
    if (action.Kind === 'click') {
      return this.guardedClick(action);
    }
    // Enter and Space activate the focused control (Enter also submits a form through its default
    // button), so each is checked the way a click on what it activates is.
    const keys = this.activatingKeys(action);
    if (keys.length > 0 && action.Kind === 'type' && action.Selector) {
      // Focus the target through the same locator the typing uses (an empty Type only focuses), so the
      // guard judges the element the keys reach, whatever selector syntax named it.
      const focused = await this.adapter.ExecuteAction(MapRemoteBrowserAction({ Kind: 'type', Text: '', Selector: action.Selector }));
      if (!focused.Success) {
        return this.toActionResult(focused);
      }
    }
    for (const key of keys) {
      const refusal = this.refusal(await ResolveKeyTarget(this.adapter, key));
      if (refusal) {
        return refusal;
      }
    }

    const result = await this.adapter.ExecuteAction(MapRemoteBrowserAction(action));
    // After a navigation-class action settles, force a fresh frame so the live view reflects the new
    // page immediately even if CDP hasn't fired a repaint frame yet (best-effort; the agent narrates
    // "I opened the page" and the user should SEE it without waiting for the next incidental repaint).
    if (result.Success && this.isNavigationAction(action)) {
      await this.pushImmediateFrame();
    }
    return this.toActionResult(result);
  }

  /**
   * @inheritdoc
   */
  public async CaptureScreenshot(): Promise<string> {
    return this.adapter.CaptureScreenshot();
  }

  /**
   * @inheritdoc
   */
  public GetCurrentUrl(): string {
    return this.adapter.CurrentUrl;
  }

  /**
   * @inheritdoc
   */
  public async Close(): Promise<void> {
    // Stop the idle-keyframe timer first so no forced frame fires against a tearing-down adapter.
    this.stopKeyframeTimer();
    // Tear down any active audio capture before closing the adapter it taps (best-effort).
    await this.teardownAudioCapture();
    // Close the browser adapter first, then release the backend resources. Both are best-effort:
    // a failure in one must not prevent the other from running, so teardown is always complete.
    try {
      await this.adapter.Close();
    } catch (err) {
      LogError(`CdpRemoteBrowserSession.Close: adapter.Close failed: ${this.errorDetail(err)}`);
    }
    try {
      await this.backend.Release();
    } catch (err) {
      LogError(`CdpRemoteBrowserSession.Close: backend.Release failed: ${this.errorDetail(err)}`);
    }
  }

  // ── Capability-gated (engine checks SupportedFeatures first; we re-check defensively) ──

  /**
   * @inheritdoc
   */
  public async StartScreencast(onFrame: (frame: RemoteBrowserScreencastFrame) => void): Promise<void> {
    this.requireFeature('ScreenStreaming');
    this.lastFrameAt = 0;
    // Stamp lastFrameAt on EVERY frame (repaint frames flow through here) so the idle-keyframe timer
    // only fires when the stream has actually gone quiet.
    await this.adapter.StartScreencast((frame) => {
      this.lastFrameAt = Date.now();
      onFrame(this.mapScreencastFrame(frame));
    }, CdpRemoteBrowserSession.SCREENCAST_OPTIONS);
    // Push an immediate first frame so the user sees the current page the moment the stream starts,
    // rather than a blank surface until the page next repaints (CDP only emits frames on a repaint).
    await this.pushImmediateFrame();
    this.startKeyframeTimer();
  }

  /**
   * @inheritdoc
   */
  public async StopScreencast(): Promise<void> {
    this.requireFeature('ScreenStreaming');
    this.stopKeyframeTimer();
    await this.adapter.StopScreencast();
  }

  /**
   * @inheritdoc
   *
   * Caps the requested viewport proportionally to {@link SCREENCAST_OPTIONS} (`1280 × 800`), resizes the
   * open Playwright page in place without navigating or reloading, and pushes an immediate screencast frame
   * so the reflowed page appears right away.
   */
  public async ResizeViewport(width: number, height: number): Promise<void> {
    const maxWidth = CdpRemoteBrowserSession.SCREENCAST_OPTIONS.MaxWidth ?? 1280;
    const maxHeight = CdpRemoteBrowserSession.SCREENCAST_OPTIONS.MaxHeight ?? 800;
    const clamped = ClampViewportToScreencastBounds(width, height, maxWidth, maxHeight);
    if (!clamped) {
      return;
    }
    await this.adapter.SetViewportSize?.(clamped.Width, clamped.Height);
    await this.pushImmediateFrame();
  }

  /**
   * @inheritdoc
   *
   * Gated by BACKEND IMPLEMENTATION (v1): if the driver's {@link ICdpSessionBackend} provides no
   * `StartAudioCapture` hook, this throws {@link RemoteBrowserCapabilityNotSupportedError} — the same
   * shape as a non-streaming backend rejecting {@link StartScreencast}. Otherwise it delegates to the
   * backend (handing it the connected adapter), retaining the returned handle for teardown. Idempotent:
   * a re-call while already streaming audio is a no-op.
   */
  public async StartAudioStream(onChunk: (chunk: RemoteBrowserAudioChunk) => void): Promise<void> {
    if (!this.backend.StartAudioCapture) {
      throw new RemoteBrowserCapabilityNotSupportedError('AudioStreaming', this.providerName || 'CdpRemoteBrowserSession');
    }
    if (this.audioCaptureHandle) {
      return; // already capturing — don't stack a second capture on the one browser
    }
    this.audioCaptureHandle = await this.backend.StartAudioCapture(this.adapter, onChunk);
  }

  /**
   * @inheritdoc
   *
   * Gated by BACKEND IMPLEMENTATION (v1): throws {@link RemoteBrowserCapabilityNotSupportedError} on a
   * backend with no `StartAudioCapture` hook. Best-effort otherwise: stops the active capture (if any)
   * and clears the handle.
   */
  public async StopAudioStream(): Promise<void> {
    if (!this.backend.StartAudioCapture) {
      throw new RemoteBrowserCapabilityNotSupportedError('AudioStreaming', this.providerName || 'CdpRemoteBrowserSession');
    }
    await this.teardownAudioCapture();
  }

  /**
   * @inheritdoc
   *
   * Fire-and-forget by contract (the Base signature returns `void`): the human-takeover input is
   * mapped to a computer-use action and dispatched on the adapter, but we do not await it. Any
   * rejection is logged and swallowed so a single dropped pointer/key event never tears down the
   * takeover stream.
   */
  public RouteHumanInput(input: RemoteBrowserHumanInput): void {
    this.requireFeature('HumanTakeover');
    void this.adapter.ExecuteAction(MapHumanInput(input)).catch((err: unknown) => {
      LogError(`CdpRemoteBrowserSession.RouteHumanInput failed: ${this.errorDetail(err)}`);
    });
  }

  /**
   * @inheritdoc
   *
   * Copy-out: reads the live page's current selection via the adapter's `GetSelectionText` (which runs
   * `window.getSelection().toString()` in the page). Gated by `HumanTakeover` like {@link RouteHumanInput} —
   * copy-out is part of the human-control path. Best-effort: an adapter read failure is logged and mapped to
   * `''` so a best-effort copy never throws past the gate (and a page with nothing selected yields `''`).
   */
  public async GetSelectionText(): Promise<string> {
    this.requireFeature('HumanTakeover');
    try {
      return await this.adapter.GetSelectionText();
    } catch (err) {
      LogError(`CdpRemoteBrowserSession.GetSelectionText failed: ${this.errorDetail(err)}`);
      return '';
    }
  }

  /**
   * @inheritdoc
   */
  public async GetLiveViewUrl(): Promise<string> {
    this.requireFeature('LiveView');
    return this.backend.GetLiveViewUrl();
  }

  /**
   * @inheritdoc
   */
  public async InvokeNativeAIControl(intent: string): Promise<RemoteBrowserActionResult> {
    this.requireFeature('NativeAIControl');
    return this.backend.InvokeNativeAIControl(intent);
  }

  /**
   * @inheritdoc
   *
   * Runs computer-use against THIS session's already-attached adapter (same instance the human watches —
   * no second CDP attach). Wires per-step progress + barge-in (`options.Signal` → engine `Stop()`), then
   * maps the rich {@link ComputerUseResult} onto the transport-neutral {@link RemoteBrowserGoalResult}.
   */
  public async RunComputerUseGoal(goal: string, options?: RunComputerUseGoalOptions): Promise<RemoteBrowserGoalResult> {
    const engine = CdpRemoteBrowserSession.goalEngineFactory();
    // Model-blind credential/context injection: when a Context is supplied, drive a proxy adapter that
    // resolves `{{label}}` tokens to real values at the CDP boundary — neither model ever sees the value.
    const adapter = options?.Context ? WrapAdapterWithContext(this.adapter, options.Context) : this.adapter;
    engine.SetBrowserAdapter(adapter);
    if (options?.OnProgress) {
      engine.OnProgress = (p) => options.OnProgress?.({ Step: p.Step, Message: p.Message, Url: p.Url });
    }
    // Forward the acting user so an MJ-aware engine runs its prompts under it (no-op for the base engine).
    if (options?.ContextUser) {
      engine.ContextUser = options.ContextUser;
    }
    // Forward the parent agent run + step so an MJ-aware engine nests this goal's prompt runs under them.
    if (options?.AgentRunID) {
      engine.AgentRunID = options.AgentRunID;
    }
    if (options?.AgentRunStepID) {
      engine.AgentRunStepID = options.AgentRunStepID;
    }
    const onAbort = (): void => engine.Stop();
    options?.Signal?.addEventListener('abort', onAbort, { once: true });
    try {
      // Build via the class so defaulted required fields (e.g. MaxSteps) are present; override only what we have.
      const params = Object.assign(new RunComputerUseParams(), { Goal: goal });
      if (options?.StartUrl) {
        params.StartUrl = options.StartUrl;
      }
      if (options?.MaxSteps != null) {
        params.MaxSteps = options.MaxSteps;
      }
      const result = await engine.Run(params);
      return {
        Success: result.Success,
        Strategy: 'ComputerUse',
        CurrentUrl: result.FinalUrl || this.adapter.CurrentUrl,
        Status: result.Status,
        StepCount: result.TotalSteps,
        Detail: result.Error?.Message ?? result.FinalJudgeVerdict?.Reason,
      };
    } catch (err) {
      return {
        Success: false,
        Strategy: 'ComputerUse',
        CurrentUrl: this.adapter.CurrentUrl,
        Status: 'Error',
        Detail: this.errorDetail(err),
      };
    } finally {
      options?.Signal?.removeEventListener('abort', onAbort);
    }
  }

  // ── Internal helpers ────────────────────────────────────────────────────────

  /**
   * Best-effort: ask the adapter to capture and push ONE on-demand screencast frame through the active
   * stream. Used right after the stream starts and after a navigation settles so the live view refreshes
   * immediately, working around CDP's "frames only on repaint" behavior. A no-op on the adapter when no
   * screencast is running; any failure is logged and swallowed so a missed frame never breaks an action.
   */
  private async pushImmediateFrame(): Promise<void> {
    try {
      await this.adapter.CaptureScreencastFrame();
      // A forced frame counts as activity — reset the idle clock so the timer doesn't double-fire.
      this.lastFrameAt = Date.now();
    } catch (err) {
      LogError(`CdpRemoteBrowserSession.pushImmediateFrame failed (non-fatal): ${this.errorDetail(err)}`);
    }
  }

  /**
   * Starts the idle-keyframe timer (replacing any prior). Each tick forces a fresh frame ONLY when the
   * stream has been quiet for {@link SCREENCAST_KEYFRAME_IDLE_MS} — so static / SPA pages still refresh
   * while genuinely animating pages (whose repaint frames keep the clock fresh) incur no extra traffic.
   * `unref`'d so it never keeps a Node process alive on its own.
   */
  private startKeyframeTimer(): void {
    this.stopKeyframeTimer();
    const timer = setInterval(() => {
      if (Date.now() - this.lastFrameAt >= CdpRemoteBrowserSession.SCREENCAST_KEYFRAME_IDLE_MS) {
        void this.pushImmediateFrame();
      }
    }, CdpRemoteBrowserSession.SCREENCAST_KEYFRAME_IDLE_MS);
    (timer as { unref?: () => void }).unref?.();
    this.screencastKeyframeTimer = timer;
  }

  /** Stops + clears the idle-keyframe timer if running. Safe to call when no timer exists. */
  private stopKeyframeTimer(): void {
    if (this.screencastKeyframeTimer) {
      clearInterval(this.screencastKeyframeTimer);
      this.screencastKeyframeTimer = null;
    }
  }

  /**
   * Stops the active backend audio capture (if any) and clears the handle. Best-effort: a backend
   * `Stop` rejection is logged and swallowed so teardown (which runs from both {@link StopAudioStream}
   * and {@link Close}) always completes. No-op when no capture is running.
   */
  private async teardownAudioCapture(): Promise<void> {
    const handle = this.audioCaptureHandle;
    if (!handle) {
      return;
    }
    this.audioCaptureHandle = null;
    try {
      await handle.Stop();
    } catch (err) {
      LogError(`CdpRemoteBrowserSession.teardownAudioCapture: handle.Stop failed: ${this.errorDetail(err)}`);
    }
  }

  /**
   * True when an action changes the page such that the live view should be force-refreshed: navigation,
   * history back/forward. Clicks/typing/scrolls repaint on their own and don't need the forced frame.
   *
   * @param action The Base action just executed.
   * @returns Whether to push an immediate post-action frame.
   */
  private isNavigationAction(action: RemoteBrowserAction): boolean {
    return action.Kind === 'navigate' || action.Kind === 'back' || action.Kind === 'forward';
  }

  /**
   * Maps a computer-use {@link ActionExecutionResult} to the Base {@link RemoteBrowserActionResult}.
   * `CurrentUrl` is read from the adapter (the freshest value post-action); `Detail` carries the
   * adapter's error string on failure.
   *
   * @param result The computer-use execution result.
   * @returns The equivalent Base action result.
   */
  private toActionResult(result: ActionExecutionResult): RemoteBrowserActionResult {
    return {
      Success: result.Success,
      CurrentUrl: this.adapter.CurrentUrl,
      Detail: result.Error,
    };
  }

  /**
   * Maps a computer-use {@link ScreencastFrame} to the Base {@link RemoteBrowserScreencastFrame}. The
   * two shapes are identical (DataBase64 / Width / Height / SequenceNumber); this keeps the Base
   * package free of any computer-use dependency.
   *
   * @param frame The computer-use screencast frame.
   * @returns The equivalent Base screencast frame.
   */
  private mapScreencastFrame(frame: ScreencastFrame): RemoteBrowserScreencastFrame {
    return {
      DataBase64: frame.DataBase64,
      Width: frame.Width,
      Height: frame.Height,
      SequenceNumber: frame.SequenceNumber,
    };
  }

  /**
   * Defense-in-depth capability gate: throws {@link RemoteBrowserCapabilityNotSupportedError} when the
   * named feature flag is not enabled. Mirrors the driver's `RequireFeature` so a metadata flag that
   * lied — or a caller that bypassed the engine's gate — fails loudly here.
   *
   * @param featureName The capability flag to require.
   * @throws {RemoteBrowserCapabilityNotSupportedError} when the flag is not `true`.
   */
  private requireFeature(featureName: keyof IRemoteBrowserProviderFeatures): void {
    if (this.features[featureName] !== true) {
      throw new RemoteBrowserCapabilityNotSupportedError(String(featureName), this.providerName || 'CdpRemoteBrowserSession');
    }
  }

  /**
   * Clicks after checking what the click would hit: a control labelled to submit, pay, place an order,
   * delete or sign in is refused on EVERY path (ref, text, every match of a selector, the element at a
   * point) so a person clicks it. A ref or text target is clicked through its ref selector, a selector
   * or point as given, so the click itself is always the adapter's real Playwright click.
   */
  private async guardedClick(action: RemoteBrowserClickAction): Promise<RemoteBrowserActionResult> {
    const byInspect = Boolean(action.Ref || action.Text);
    const query = byInspect ? { Ref: action.Ref, Text: action.Text } : action.Selector ? { Selector: action.Selector } : { X: action.X, Y: action.Y };
    const target = await ResolveClickTarget(this.adapter, query);
    if ((byInspect || action.Selector) && !target.Found && !target.InvalidSelector) {
      const what = action.Ref ? `ref "${action.Ref}"` : action.Text ? `text "${action.Text}"` : `selector "${action.Selector}"`;
      return { Success: false, CurrentUrl: this.adapter.CurrentUrl, Detail: `No clickable element matches ${what}; inspect again for fresh refs.` };
    }
    const refusal = this.refusal(target);
    if (refusal) {
      return refusal;
    }
    const click: RemoteBrowserClickAction = target.Ref ? { Kind: 'click', Ref: target.Ref } : action;
    const result = await this.adapter.ExecuteAction(MapRemoteBrowserAction(click));
    if (!result.Success || !byInspect) {
      return this.toActionResult(result);
    }
    // Clicking by ref or text is the inspect-driven flow, so hand back the page as it now is.
    await this.adapter.WaitForLoadState('domcontentloaded').catch(() => undefined);
    await this.pushImmediateFrame();
    const observation = await InspectPageDom(this.adapter, this.nextObservationId());
    return { Success: true, CurrentUrl: observation.Url, Detail: `Clicked "${target.Label}".`, Observation: observation };
  }

  /** The activating keys an action presses: Enter (a newline is Enter) and Space, as keys or typed. */
  private activatingKeys(action: RemoteBrowserAction): ActivatingKey[] {
    if (action.Kind === 'key') {
      const key = action.Key;
      if (/^[\r\n]+$/.test(key) || /(^|\+)(numpad)?enter$/i.test(key.trim())) {
        return ['enter'];
      }
      return key === ' ' || /(^|\+)space$/i.test(key.trim()) ? ['space'] : [];
    }
    if (action.Kind !== 'type') {
      return [];
    }
    const keys: ActivatingKey[] = [];
    if (/[\r\n]/.test(action.Text)) {
      keys.push('enter');
    }
    if (action.Text.includes(' ')) {
      keys.push('space');
    }
    return keys;
  }

  /** The failed result that stops an action the guard cannot check or must leave to a person; `null` to go ahead. */
  private refusal(target: ClickTarget): RemoteBrowserActionResult | null {
    if (target.InvalidSelector) {
      return { Success: false, CurrentUrl: this.adapter.CurrentUrl, Detail: `"${target.Label}" is not a plain CSS selector, so it cannot be checked; use a ref from browser_Inspect or a CSS selector.` };
    }
    if (target.Destructive) {
      return {
        Success: false,
        CurrentUrl: this.adapter.CurrentUrl,
        Detail: `Refusing to activate "${target.Label}": it is labelled to submit, pay, place an order, confirm a payment, transfer, delete or sign in. Leave the page ready and ask the user to do it.`,
      };
    }
    return null;
  }

  /**
   * Returns the next monotonic observation identifier (`obs-1`, `obs-2`, ...) for this session.
   */
  private nextObservationId(): string {
    this.observationSequence += 1;
    return `obs-${this.observationSequence}`;
  }

  /**
   * Extracts a human-readable detail string from an unknown thrown value.
   *
   * @param err The caught value.
   * @returns The error message when `err` is an `Error`, otherwise its string form.
   */
  private errorDetail(err: unknown): string {
    return err instanceof Error ? err.message : String(err);
  }
}
