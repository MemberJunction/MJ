import { Injectable, OnDestroy } from '@angular/core';
import { BehaviorSubject, combineLatest, type Observable, Subscription } from 'rxjs';
import type { JSONObject } from '@memberjunction/ai';
import type { IMetadataProvider } from '@memberjunction/core';
import {
  type DesktopGoalPromptProvider,
  IsDesktopGoalPromptProvider,
  RunDesktopControlGoal,
} from './desktop-control-goal-runner';
import { RealtimeSessionService } from './realtime-session.service';

/**
 * Minimal fallback sent only when the server did not supply `Realtime Co-Agent - Desktop Control Note`
 * from metadata (e.g. older server or DB-less unit test). Canonical wording lives in
 * `metadata/prompts/templates/realtime/desktop-control-session-note.template.md`.
 */
export const FALLBACK_DESKTOP_CONTROL_NOTE =
  'This user is running inside the MemberJunction Desktop app, which supports opt-in OS desktop control. ' +
  'Speak a brief natural acknowledgment FIRST or immediately upon starting any tool — never leave dead air waiting for a tool result. ' +
  'Always invoke ContextTool with action "ControlDesktop" (no target field) and params.operation (required, never pass empty {}): ' +
  'use the live Desktop state (ScreenShareActive, AccessibilityGranted, ActiveLease.Status) pushed on transitions instead of redundant pre-speech { operation: "status" } calls; ' +
  'open ScreenShare and request_accessibility if needed, call request_control only if ActiveLease.Status is not already "active", then prefer { operation: "run_goal", goal: "..." } when the user has asked for a specific desktop action. ' +
  'Do NOT guess unrequested actions: after control is approved, if the user has not yet specified what they want to change, confirm control is ready and ask what they would like to do (and respect it if the user asks to start fresh). ' +
  'run_goal starts asynchronously in the background and returns immediately: acknowledge briefly right away ("On it.") and do NOT claim success yet — wait for the completion notification + fresh screen frame, visually verify the screen, and if it does not yet match the goal or reports failure/needs_user, call run_goal again with visualGuidance describing exactly what you see on screen and what was off. ' +
  'Calling ControlDesktop { operation: "run_goal", goal: "<new goal>" } automatically cancels any in-flight desktop task and starts the new one immediately — NEVER say "let me wait for the previous command to finish"; if the user changes direction, corrects you, or asks for a new task while a prior task is still running, immediately call run_goal with the new goal (or call cancel_goal if the user simply says to stop). ' +
  'ALWAYS favor what is visibly live on the shared screen RIGHT NOW as your primary source of truth — never narrate a step as "clicking now" or "in progress" if the live screen already shows the result, and never recite stale tool-step plans that contradict the current screen. ' +
  'NEVER narrate actions you have not visibly seen happen on screen and never repeat filler phrases. ' +
  'NEVER say you stopped sharing your screen without FIRST calling ControlDesktop { operation: "stop_screen_share" } (or ContextTool { action: "StopScreenShare" }) — speech alone does NOT stop sharing! ' +
  'NEVER say goodbye or claim the call has ended without FIRST invoking ContextTool with { action: "EndVoiceCall" } (no target field) — speech alone does NOT hang up! Never tell the user you cannot hang up.';

/**
 * Adapts the session's metadata provider to the desktop goal runner's contract, answering whether the
 * current user may choose the planner model per call from their `MJ: AI Prompts` Update permission.
 */
function createDesktopGoalPromptProvider(provider: IMetadataProvider & DesktopGoalPromptProvider): DesktopGoalPromptProvider {
  return {
    ExecuteGQL: <T>(query: string, variables?: Record<string, unknown>): Promise<T> => provider.ExecuteGQL<T>(query, variables),
    CanOverridePromptModel: (): boolean => {
      const promptEntity = provider.EntityByName('MJ: AI Prompts');
      const user = provider.CurrentUser;
      return Boolean(promptEntity && user && promptEntity.GetUserPermisions(user).CanUpdate);
    },
  };
}

const DESKTOP_CONTROL_OWNER = 'realtime.desktop-control';
const DESKTOP_CONTROL_TOOL = 'ControlDesktop';
const DEFAULT_LEASE_DURATION_MS = 900_000; // Default 15-minute opt-in lease duration matching ADR-6 consent modal
const MIN_LEASE_DURATION_MS = 60_000; // Minimum 1-minute selectable lease duration matching ADR-6 consent modal
const MAX_LEASE_DURATION_MS = 1_800_000; // Maximum 30-minute selectable lease duration matching ADR-6 consent modal
const DUPLICATE_GOAL_DEDUP_WINDOW_MS = 8_000; // Suppress identical rapid repeat run_goal calls within 8s so in-flight drags/clicks are not cancelled mid-execution

type DesktopControlLevel = 'SeeOnly' | 'CoBrowseHighlight' | 'ActWithApproval' | 'ActSupervised';
type DesktopMouseButton = 'left' | 'right' | 'middle';

export interface DesktopControlUiState {
  Available: boolean;
  LeaseStatus: string | null;
  AccessibilityGranted: boolean;
  Pending: boolean;
}

/**
 * Minimal structural subset of Electron's `window.mjDesktopBridge.Control` API.
 * Strictly feature-detected at runtime so plain web browsers remain completely inert.
 */
export interface DesktopControlBridgeLike {
  GetState(): Promise<Record<string, unknown>>;
  RequestLease(payload: Record<string, unknown>): Promise<Record<string, unknown>>;
  Stop(reason?: string): Promise<Record<string, unknown>>;
  RequestAccessibility(): Promise<boolean>;
  ExecuteAction(payload: Record<string, unknown>): Promise<Record<string, unknown>>;
  SetScreenShareState(active: boolean): Promise<Record<string, unknown>>;
  OnStateChanged?(listener: (payload: Record<string, unknown>) => void): () => void;
}

interface DesktopBridgeWindowLike {
  mjDesktopBridge?: {
    Control?: DesktopControlBridgeLike;
  };
}

const VALID_LEVELS: ReadonlySet<string> = new Set<DesktopControlLevel>([
  'SeeOnly',
  'CoBrowseHighlight',
  'ActWithApproval',
  'ActSupervised',
]);

const VALID_BUTTONS: ReadonlySet<string> = new Set<DesktopMouseButton>(['left', 'right', 'middle']);

const INPUT_OPERATIONS: ReadonlySet<string> = new Set([
  'move_mouse',
  'click',
  'double_click',
  'drag',
  'scroll',
  'set_element_value',
  'type_text',
  'key_press',
]);

const TOOL_DESCRIPTION =
  'Inspect and, only after explicit user consent via the Desktop Control modal, operate the user’s desktop OS while running inside the MemberJunction Desktop app. ' +
  'REQUIRED: Always pass params.operation (never call with empty {}!), e.g. {"operation":"request_accessibility"}, {"operation":"request_control","level":"ActSupervised","reason":"..."}, {"operation":"run_goal","goal":"..."}, {"operation":"cancel_goal"}, or {"operation":"status"}. Never set target, and rely on live desktop state updates when already provided. ' +
  'When control is approved, if the user has already asked for a specific desktop action, proceed with "run_goal"; if they have not yet specified what they want to change, confirm control is ready and ask what they would like to do rather than guessing unrequested actions (and respect it if the user asks to start fresh). ' +
  'If accessibilityGranted is false, call operation "request_accessibility" inside ControlDesktop (not as a separate ContextTool action). ' +
  'When the user wants you to make changes directly, call operation "request_control" with level "ActSupervised" (ActWithApproval has no per-click prompt). ' +
  'Prefer keyboard shortcuts, get_active_window, and get_accessibility_tree over blind (x, y) guesses across multi-monitor setups. ' +
  'To request control, call "request_control" with level ("ActSupervised" | "SeeOnly"), durationMinutes (1–30, default 15), and a short reason — you cannot approve it yourself; wait for the user to click Allow in the desktop consent dialog. ' +
  'Input operations (move_mouse, click, double_click, drag, scroll, set_element_value, type_text, key_press) require BOTH screenShareActive and an active approved lease, and are blocked on sensitive apps (password managers, OS auth prompts, keychains). ' +
  'Operation "run_goal" starts asynchronously in the background and returns immediately: acknowledge briefly right away ("On it.") without claiming completion yet, then wait for the completion notification and fresh screen frame before visually verifying the result. If the visible screen does not match the goal yet, call run_goal again with visualGuidance describing exactly what is on screen and what was off. ' +
  'Calling "run_goal" with a DIFFERENT goal or new visualGuidance while a previous desktop task is still running automatically cancels the previous task and starts the new one immediately — NEVER tell the user to wait for the previous command to finish; if the exact same goal is already running without new guidance, let it finish instead of re-sending it. ' +
  'Use operation "stop_screen_share" when the user asks to stop sharing or the task is complete. ' +
  'Coordinates are logical display pixels matching the primary screen.';

const TOOL_SCHEMA: JSONObject = {
  type: 'object',
  properties: {
    operation: {
      type: 'string',
      enum: [
        'status',
        'request_accessibility',
        'request_control',
        'run_goal',
        'cancel_goal',
        'snapshot',
        'get_active_window',
        'get_accessibility_tree',
        'move_mouse',
        'click',
        'double_click',
        'drag',
        'scroll',
        'set_element_value',
        'type_text',
        'key_press',
        'stop',
        'stop_screen_share',
      ],
      description:
        'REQUIRED desktop control operation (never omit or send empty {}). Examples: "request_accessibility", "request_control", "run_goal", "cancel_goal", "status", "set_element_value", "stop", "stop_screen_share".',
    },
    level: {
      type: 'string',
      enum: ['SeeOnly', 'CoBrowseHighlight', 'ActWithApproval', 'ActSupervised'],
      description: 'Requested permission tier for request_control (default ActSupervised).',
    },
    durationMinutes: {
      type: 'number',
      description: 'Requested lease duration in minutes (1–30, default 15) for request_control.',
    },
    reason: {
      type: 'string',
      description: 'Short user-facing reason shown in the desktop consent dialog.',
    },
    goal: {
      type: 'string',
      description: 'Clear task description for operation "run_goal" (executed step-by-step by the vision planner LLM).',
    },
    visualGuidance: {
      type: 'string',
      description:
        'Optional corrective guidance from your live screen observation for operation "run_goal" — describe what is visibly on screen and what went wrong on a prior attempt (e.g., clicks landed too far right) so the planner corrects course immediately.',
    },
    maxSteps: {
      type: 'number',
      description: 'Optional step limit for operation "run_goal" (default 12, max 25).',
    },
    preferredModels: {
      type: 'array',
      items: { type: 'string' },
      description: 'Optional preferred vision planner model names for "run_goal" (default ["Gemini Helium", "Gemini 3.5 Flash-Lite", "Gemini 4 Hydrogen"]).',
    },
    effortLevel: {
      type: 'string',
      description: 'Optional reasoning effort level for "run_goal" planner (default "low").',
    },
    x: { type: 'number', description: 'Logical X coordinate.' },
    y: { type: 'number', description: 'Logical Y coordinate.' },
    fromX: { type: 'number', description: 'Starting logical X coordinate for drag.' },
    fromY: { type: 'number', description: 'Starting logical Y coordinate for drag.' },
    toX: { type: 'number', description: 'Ending logical X coordinate for drag.' },
    toY: { type: 'number', description: 'Ending logical Y coordinate for drag.' },
    button: {
      type: 'string',
      enum: ['left', 'right', 'middle'],
      description: 'Mouse button (default left).',
    },
    deltaX: { type: 'number', description: 'Horizontal scroll delta.' },
    deltaY: { type: 'number', description: 'Vertical scroll delta (negative scrolls down).' },
    role: { type: 'string', description: 'AX element role for set_element_value (e.g. "AXSlider").' },
    name: { type: 'string', description: 'Optional AX element label/title for set_element_value (e.g. "Size").' },
    value: { type: 'number', description: 'Numeric target value for set_element_value (0..1 fraction when normalized=true, else raw value clamped to [min, max]).' },
    normalized: { type: 'boolean', description: 'When true, value is interpreted as a 0..1 fraction of the element range [min, max].' },
    text: { type: 'string', description: 'Text to type for type_text.' },
    key: { type: 'string', description: 'Key identifier for key_press (e.g. enter, tab, escape, c).' },
    modifiers: {
      type: 'array',
      items: { type: 'string' },
      description: 'Optional modifier keys (e.g. ["cmd"], ["shift"]).',
    },
    maxDepth: {
      type: 'number',
      description: 'Optional accessibility tree depth (default 4).',
    },
    coordinateSpace: {
      type: 'string',
      enum: ['shared-display', 'global'],
      description:
        'Use "shared-display" (recommended) so (x, y) are relative to the exact monitor being shared (0..Width, 0..Height), or "global" for multi-monitor desktop coordinates.',
    },
  },
  required: ['operation'],
};

/** Resolves `window.mjDesktopBridge.Control` when running inside Electron, or `null` in a plain browser. */
export function ResolveDesktopControlBridge(win?: object | null): DesktopControlBridgeLike | null {
  const candidate = (win ?? (typeof globalThis !== 'undefined' ? (globalThis as { window?: object }).window : undefined)) as
    | DesktopBridgeWindowLike
    | undefined;
  const control = candidate?.mjDesktopBridge?.Control;
  if (
    !control ||
    typeof control.GetState !== 'function' ||
    typeof control.RequestLease !== 'function' ||
    typeof control.ExecuteAction !== 'function' ||
    typeof control.Stop !== 'function' ||
    typeof control.RequestAccessibility !== 'function' ||
    typeof control.SetScreenShareState !== 'function'
  ) {
    return null;
  }
  return control;
}

/**
 * Bridges Electron's native opt-in OS desktop control (`window.mjDesktopBridge.Control`)
 * into live realtime voice sessions via the `ControlDesktop` app client tool.
 *
 * Strictly inert in plain web browsers (where `window.mjDesktopBridge.Control` is absent).
 * Inside Electron, syncs screen-share indicator state, lets the agent inspect status and
 * request a time-boxed consent lease (which only the user can approve in the native consent
 * dialog), gates OS input on active screen sharing + active lease, and revokes any active
 * lease automatically when the call ends.
 */
@Injectable({ providedIn: 'root' })
export class RealtimeDesktopControlService implements OnDestroy {
  private readonly bridge: DesktopControlBridgeLike | null;
  private readonly subscription: Subscription | null = null;
  private readonly stateSubscription: Subscription | null = null;
  private readonly bridgeUnsub: (() => void) | null = null;
  private readonly uiState$: BehaviorSubject<DesktopControlUiState>;
  private registered = false;
  private isListening = false;
  private screenShareActive = false;
  private lastSessionId: string | null = null;
  private announcedSessionId: string | null = null;
  private lastNotifiedApprovedLeaseId: string | null = null;
  private lastNotifiedDeniedLeaseId: string | null = null;
  private lastActiveLeaseId: string | null = null;
  private wasActive = false;
  private goalRunning = false;
  private goalGeneration = 0;
  private activeGoalId: string | null = null;
  private activeGoalNormalizedText: string | null = null;
  private activeGoalNormalizedGuidance: string | null = null;
  private activeGoalStartedAtMs = 0;
  private controlRequestInFlight = false;
  private activeGoalAbort: AbortController | null = null;
  private requestSeq = 0;

  /** Reactive UI state for rendering user-initiated desktop control affordances inside Electron. */
  public readonly State$: Observable<DesktopControlUiState>;

  constructor(private readonly session: RealtimeSessionService) {
    this.bridge = ResolveDesktopControlBridge();
    this.uiState$ = new BehaviorSubject<DesktopControlUiState>({
      Available: this.bridge !== null,
      LeaseStatus: null,
      AccessibilityGranted: false,
      Pending: false,
    });
    this.State$ = this.uiState$.asObservable();
    if (!this.bridge) {
      return;
    }
    if (typeof this.bridge.OnStateChanged === 'function') {
      this.bridgeUnsub = this.bridge.OnStateChanged((snapshot) => this.applyBridgeSnapshot(snapshot));
    }
    this.subscription = combineLatest([this.session.Active$, this.session.Captures$]).subscribe(([active, captures]) => {
      this.onSessionState(active, captures.Screen.Status === 'on');
    });
    this.stateSubscription = this.session.ConnectionState$.subscribe((state) => {
      this.isListening = state === 'listening' || state === 'speaking' || state === 'thinking';
      if (this.isListening) {
        this.announceIfNeeded();
      }
    });
  }

  /** Whether the Electron desktop control bridge is available in this host. */
  public get IsAvailable(): boolean {
    return this.bridge !== null;
  }

  /** User-initiated request to open the native Electron desktop control consent dialog. */
  public async RequestControl(reason = 'Assist with your desktop task.'): Promise<void> {
    const bridge = this.bridge;
    if (!bridge || this.uiState$.value.Pending) {
      return;
    }
    this.uiState$.next({ ...this.uiState$.value, Pending: true });
    try {
      const sessionId = this.session.CurrentAgentSessionId ?? `realtime-${Date.now()}`;
      const lease = await bridge.RequestLease({
        RequestId: this.nextRequestId(),
        SessionId: sessionId,
        RequesterName: this.session.CurrentAgentName || 'Assistant',
        RequesterKind: 'agent',
        RequestedLevel: 'ActSupervised',
        RequestedDurationMs: DEFAULT_LEASE_DURATION_MS,
        Reason: reason,
      });
      const status = typeof lease['Status'] === 'string' ? lease['Status'] : null;
      this.uiState$.next({ ...this.uiState$.value, LeaseStatus: status, Pending: false });
      void this.refreshBridgeState();
    } catch {
      this.uiState$.next({ ...this.uiState$.value, Pending: false });
    }
  }

  /** Immediately revokes any active desktop control lease on user request. */
  public async StopControl(): Promise<void> {
    this.cancelActiveGoal();
    const bridge = this.bridge;
    if (!bridge) {
      return;
    }
    try {
      const snap = await bridge.Stop('user-stop');
      this.applyBridgeSnapshot(snap);
      if (this.screenShareActive && this.registered) {
        this.session.SendContextNote(
          'Desktop control was stopped by the user, so you can no longer click or type on the OS. Screen sharing is still active, so you can still see the user\'s screen.',
          { StateKey: 'desktop-control-share' }
        );
      }
    } catch {
      this.uiState$.next({ ...this.uiState$.value, LeaseStatus: null });
    }
  }

  public ngOnDestroy(): void {
    this.cancelActiveGoal();
    this.subscription?.unsubscribe();
    this.stateSubscription?.unsubscribe();
    this.bridgeUnsub?.();
    this.unregister();
    if (this.bridge && this.wasActive) {
      void this.bridge.SetScreenShareState(false).catch(() => {});
      void this.bridge.Stop('session-ended').catch(() => {});
    }
  }

  private cancelActiveGoal(): boolean {
    const hadActive = this.goalRunning || this.activeGoalAbort !== null;
    this.goalGeneration += 1;
    if (this.activeGoalAbort) {
      this.activeGoalAbort.abort();
      this.activeGoalAbort = null;
    }
    this.activeGoalId = null;
    this.activeGoalNormalizedText = null;
    this.activeGoalNormalizedGuidance = null;
    this.activeGoalStartedAtMs = 0;
    this.goalRunning = false;
    return hadActive;
  }

  private nextRequestId(): string {
    return typeof globalThis.crypto?.randomUUID === 'function'
      ? globalThis.crypto.randomUUID()
      : `ctrl-${Date.now()}-${++this.requestSeq}`;
  }

  private async refreshBridgeState(): Promise<void> {
    if (!this.bridge) {
      return;
    }
    try {
      const snap = await this.bridge.GetState();
      this.applyBridgeSnapshot(snap);
    } catch {
      // Keep last known UI state on transient bridge read errors.
    }
  }

  private applyBridgeSnapshot(snapshot: Record<string, unknown>): void {
    const prevLeaseStatus = this.uiState$.value.LeaseStatus;
    const activeLease = snapshot['ActiveLease'] as Record<string, unknown> | null | undefined;
    const pendingLease = snapshot['PendingLease'] as Record<string, unknown> | null | undefined;
    const leaseStatus =
      typeof activeLease?.['Status'] === 'string'
        ? activeLease['Status']
        : typeof pendingLease?.['Status'] === 'string'
          ? pendingLease['Status']
          : null;
    const activeLeaseId = typeof activeLease?.['LeaseId'] === 'string' ? activeLease['LeaseId'] : null;
    const pendingLeaseId = typeof pendingLease?.['LeaseId'] === 'string' ? pendingLease['LeaseId'] : null;
    this.lastActiveLeaseId = leaseStatus === 'active' ? activeLeaseId : null;
    const accessibilityGranted =
      typeof snapshot['AccessibilityGranted'] === 'boolean'
        ? snapshot['AccessibilityGranted']
        : this.uiState$.value.AccessibilityGranted;
    this.uiState$.next({
      ...this.uiState$.value,
      LeaseStatus: leaseStatus,
      AccessibilityGranted: accessibilityGranted,
    });
    this.notifyLeaseTransitionIfNeeded(prevLeaseStatus, leaseStatus, activeLeaseId ?? pendingLeaseId);
  }

  private formatDesktopStateSummary(): string {
    const accessibility = this.uiState$.value.AccessibilityGranted;
    const leaseStatus = this.uiState$.value.LeaseStatus ?? 'none';
    return `Desktop state: ScreenShareActive=${this.screenShareActive}, AccessibilityGranted=${accessibility}, ActiveLease.Status=${leaseStatus}.`;
  }

  private notifyLeaseTransitionIfNeeded(
    prevLeaseStatus: string | null,
    leaseStatus: string | null,
    leaseId: string | null
  ): void {
    if (!this.registered || prevLeaseStatus !== 'pending') {
      return;
    }
    if (this.screenShareActive && leaseStatus === 'active') {
      const leaseKey = leaseId ?? '__active__';
      if (this.lastNotifiedApprovedLeaseId === leaseKey) {
        return;
      }
      this.lastNotifiedApprovedLeaseId = leaseKey;
      this.notifyLiveSession(
        `The user approved desktop control. ${this.formatDesktopStateSummary()} ` +
          'No need to call status. If the user has already asked for a specific desktop action, proceed with ContextTool action "ControlDesktop" and operation "run_goal" and acknowledge briefly right away; if they have not yet specified what they want to change, confirm control is ready and ask what they would like to do rather than guessing unrequested actions (and respect it if the user asks to start fresh).',
        'desktop-control-consent'
      );
      return;
    }
    if (leaseStatus === 'denied') {
      const leaseKey = leaseId ?? '__denied__';
      if (this.lastNotifiedDeniedLeaseId === leaseKey) {
        return;
      }
      this.lastNotifiedDeniedLeaseId = leaseKey;
      this.notifyLiveSession(
        `The user declined desktop control. ${this.formatDesktopStateSummary()} Acknowledge briefly and offer alternative guidance without attempting mouse or keyboard actions.`,
        'desktop-control-consent'
      );
    }
  }

  private async handleScreenShareStarted(): Promise<void> {
    const prevApprovedId = this.lastNotifiedApprovedLeaseId;
    await this.refreshBridgeState();
    if (!this.registered || !this.screenShareActive) {
      return;
    }
    // If refreshBridgeState() already triggered an approval wakeup for this transition, avoid double-firing.
    if (this.lastNotifiedApprovedLeaseId !== prevApprovedId) {
      return;
    }
    const leaseStatus = this.uiState$.value.LeaseStatus ?? 'none';
    const accessibilityGranted = this.uiState$.value.AccessibilityGranted;
    if (leaseStatus === 'active') {
      const leaseKey = this.lastActiveLeaseId ?? '__active__';
      if (this.lastNotifiedApprovedLeaseId === leaseKey) {
        return;
      }
      this.lastNotifiedApprovedLeaseId = leaseKey;
    }
    const nextStep = !accessibilityGranted
      ? 'Call ControlDesktop { operation: "request_accessibility" } directly (no status call needed).'
      : leaseStatus === 'active'
        ? 'If the user has already asked for a specific desktop action, proceed with ControlDesktop { operation: "run_goal", goal: "..." } (no status or request_control call needed); if they have not yet specified what they want to change, briefly confirm screen sharing and control are ready and ask what they would like to do rather than guessing unrequested actions (and respect it if the user asks to start fresh).'
        : 'Call ControlDesktop { operation: "request_control", level: "ActSupervised", reason: "..." } directly if the user wants you to act on their desktop (no status call needed).';
    this.notifyLiveSession(
      `Screen sharing is now active and you can see the user's screen. ${this.formatDesktopStateSummary()} ${nextStep}`,
      'desktop-control-share'
    );
  }

  private supportsMidSessionWakeups(): boolean {
    return this.session.SupportsTextInput !== false;
  }

  private notifyLiveSession(instructions: string, stateKey: string): void {
    if (!this.supportsMidSessionWakeups()) {
      return;
    }
    if (typeof this.session.RequestSpokenOpening === 'function' && this.session.RequestSpokenOpening(instructions)) {
      return;
    }
    this.session.SendContextNote(instructions, { StateKey: stateKey });
  }

  private announceIfNeeded(): void {
    if (!this.registered) {
      return;
    }
    const key = this.session.CurrentAgentSessionId ?? '__active__';
    if (this.announcedSessionId === key) {
      return;
    }
    this.announcedSessionId = key;
    if (this.session.DesktopControlNoteFoldedAtMint === true) {
      // Static desktop-control guidance was already folded into systemInstruction at mint — skip
      // emitting a startup SendContextNote so Turn 1 never sits behind openClientTurn=true.
      return;
    }
    const serverNote = this.session.DesktopControlNoteTemplate?.trim();
    const note = serverNote && serverNote.length > 0 ? serverNote : FALLBACK_DESKTOP_CONTROL_NOTE;
    this.session.SendContextNote(note, { StateKey: 'desktop-control' });
  }

  private onSessionState(active: boolean, screenOn: boolean): void {
    const bridge = this.bridge;
    if (!bridge) {
      return;
    }
    const sessionId = active ? this.session.CurrentAgentSessionId : null;
    if (this.wasActive && (!active || (this.lastSessionId && sessionId !== this.lastSessionId))) {
      this.cancelActiveGoal();
      this.screenShareActive = false;
      this.lastNotifiedApprovedLeaseId = null;
      this.lastNotifiedDeniedLeaseId = null;
      this.lastActiveLeaseId = null;
      void bridge.SetScreenShareState(false).catch(() => {});
      void bridge.Stop('session-ended').catch(() => {});
    }
    const effectiveScreenOn = active && screenOn;
    if (effectiveScreenOn !== this.screenShareActive) {
      this.screenShareActive = effectiveScreenOn;
      void bridge.SetScreenShareState(effectiveScreenOn).catch(() => {});
      if (effectiveScreenOn) {
        void this.handleScreenShareStarted();
      } else if (active) {
        this.cancelActiveGoal();
        void bridge.Stop('screen-share-stopped').catch(() => {});
      }
    }
    if (active && !this.registered) {
      this.register();
      if (this.isListening) {
        this.announceIfNeeded();
      }
    } else if (!active && this.registered) {
      this.isListening = false;
      this.announcedSessionId = null;
      this.lastNotifiedApprovedLeaseId = null;
      this.lastNotifiedDeniedLeaseId = null;
      this.lastActiveLeaseId = null;
      this.unregister();
    }
    this.wasActive = active;
    this.lastSessionId = sessionId;
  }

  private register(): void {
    this.registered = true;
    this.session.RegisterAppClientTools(
      [
        {
          Name: DESKTOP_CONTROL_TOOL,
          Description: TOOL_DESCRIPTION,
          InputSchema: TOOL_SCHEMA,
          IncludeInSurfaceSnapshot: true,
          Handler: (params) => this.execute(params),
        },
      ],
      DESKTOP_CONTROL_OWNER
    );
  }

  private unregister(): void {
    if (!this.registered) {
      return;
    }
    this.registered = false;
    this.session.UnregisterAppClientTools(DESKTOP_CONTROL_OWNER);
  }

  private async execute(params: Record<string, unknown>): Promise<Record<string, unknown>> {
    const bridge = this.bridge;
    if (!bridge) {
      return { Success: false, ErrorMessage: 'Desktop control is only available in the MemberJunction Desktop app.' };
    }
    const op = typeof params['operation'] === 'string' ? params['operation'].trim() : '';
    if (!op) {
      return { Success: false, ErrorMessage: 'operation is required.' };
    }

    try {
      if (op === 'status') {
        const state = await bridge.GetState();
        return { Success: true, ScreenShareActive: this.screenShareActive, State: state };
      }

      if (op === 'request_accessibility') {
        const granted = await bridge.RequestAccessibility();
        return {
          Success: true,
          AccessibilityGranted: granted,
          Message: granted
            ? 'Accessibility permission is granted.'
            : 'Ask the user to enable Accessibility permission for the app in System Settings > Privacy & Security > Accessibility.',
        };
      }

      if (op === 'request_control') {
        if (this.controlRequestInFlight) {
          return {
            Success: true,
            AlreadyPending: true,
            Message: 'A consent dialog is already open on the user’s desktop. Wait for them to approve it.',
          };
        }
        this.controlRequestInFlight = true;
        try {
          const currentState = await bridge.GetState();
          const existingLease = currentState['ActiveLease'] as Record<string, unknown> | null | undefined;
          if (existingLease?.['Status'] === 'active') {
            return {
              Success: true,
              AlreadyActive: true,
              Lease: existingLease,
              Message: 'Desktop control lease is already active on the shared display. Proceed directly with run_goal.',
            };
          }
          const pendingLease = currentState['PendingLease'] as Record<string, unknown> | null | undefined;
          if (pendingLease?.['Status'] === 'pending') {
            return {
              Success: true,
              AlreadyPending: true,
              Lease: pendingLease,
              Message: 'A consent dialog is already open on the user’s desktop. Wait for them to approve it.',
            };
          }
          const rawLevel = typeof params['level'] === 'string' ? params['level'] : 'ActSupervised';
          const level: DesktopControlLevel = VALID_LEVELS.has(rawLevel) ? (rawLevel as DesktopControlLevel) : 'ActSupervised';
          const durationMinutes =
            typeof params['durationMinutes'] === 'number' && Number.isFinite(params['durationMinutes'])
              ? params['durationMinutes']
              : DEFAULT_LEASE_DURATION_MS / 60_000;
          const durationMs = Math.min(MAX_LEASE_DURATION_MS, Math.max(MIN_LEASE_DURATION_MS, Math.round(durationMinutes * 60_000)));
          const reason =
            typeof params['reason'] === 'string' && params['reason'].trim().length > 0
              ? params['reason'].trim().slice(0, 240)
              : 'Assist with your desktop task.';
          const sessionId = this.session.CurrentAgentSessionId ?? `realtime-${Date.now()}`;
          const lease = await bridge.RequestLease({
            RequestId: this.nextRequestId(),
            SessionId: sessionId,
            RequesterName: this.session.CurrentAgentName || 'Assistant',
            RequesterKind: 'agent',
            RequestedLevel: level,
            RequestedDurationMs: durationMs,
            Reason: reason,
          });
          if (typeof lease['Status'] === 'string') {
            this.uiState$.next({ ...this.uiState$.value, LeaseStatus: lease['Status'] });
          }
          return {
            Success: true,
            Lease: lease,
            Message:
              lease['Status'] === 'pending'
                ? 'Consent dialog opened on the user’s desktop. Wait for the user to approve before running input actions.'
                : `Control request status: ${String(lease['Status'] ?? 'unknown')}`,
          };
        } finally {
          this.controlRequestInFlight = false;
        }
      }

      if (op === 'cancel_goal') {
        const cancelled = this.cancelActiveGoal();
        return {
          Success: true,
          Cancelled: cancelled,
          Message: cancelled ? 'Cancelled the running desktop control goal.' : 'No desktop control goal was running.',
        };
      }

      if (op === 'run_goal') {
        return this.startAsyncGoal(params, bridge);
      }

      if (op === 'stop') {
        this.cancelActiveGoal();
        const state = await bridge.Stop('user-stop');
        return { Success: true, State: state };
      }

      if (op === 'stop_screen_share') {
        this.cancelActiveGoal();
        this.screenShareActive = false;
        await bridge.Stop('screen-share-stopped').catch(() => {});
        if (typeof this.session.StopScreenShare === 'function') {
          this.session.StopScreenShare();
        }
        return {
          Success: true,
          ScreenShareActive: false,
          Message: 'Stopped screen sharing and revoked desktop control.',
        };
      }

      if (INPUT_OPERATIONS.has(op) && !this.screenShareActive) {
        return {
          Success: false,
          ErrorCode: 'screen_share_required',
          ErrorMessage: 'Start screen sharing before performing desktop mouse or keyboard actions.',
        };
      }

      const payload = buildActionPayload(op, params);
      if (!payload) {
        return { Success: false, ErrorMessage: `Invalid parameters for desktop operation "${op}".` };
      }
      const outcome = await bridge.ExecuteAction(payload);
      return sanitizeOutcome(op, outcome);
    } catch (error) {
      return {
        Success: false,
        ErrorMessage: error instanceof Error ? error.message : 'Desktop control action failed.',
      };
    }
  }

  /**
   * Validates prerequisites (`screenShareActive`, `AccessibilityGranted`, active lease, non-empty goal),
   * automatically preempts any in-flight goal via {@link goalGeneration}, pauses ambient screen frames,
   * kicks off {@link RunDesktopControlGoal} asynchronously in the background, and returns immediately (~10ms)
   * so the realtime voice model acknowledges right away instead of sitting in dead air or waiting for a prior goal.
   */
  private async startAsyncGoal(
    params: Record<string, unknown>,
    bridge: DesktopControlBridgeLike
  ): Promise<Record<string, unknown>> {
    if (!this.screenShareActive) {
      return {
        Success: false,
        ErrorCode: 'screen_share_required',
        ErrorMessage: 'Start screen sharing before running desktop control goals.',
      };
    }
    const goal = typeof params['goal'] === 'string' ? params['goal'].trim() : '';
    if (!goal) {
      return { Success: false, ErrorMessage: 'goal is required for operation "run_goal".' };
    }
    const rawProvider = this.session.Provider;
    if (!IsDesktopGoalPromptProvider(rawProvider)) {
      return { Success: false, ErrorMessage: 'GraphQL AI provider is unavailable for desktop control planning.' };
    }
    const goalProvider = createDesktopGoalPromptProvider(rawProvider);

    const visualGuidance = typeof params['visualGuidance'] === 'string' ? params['visualGuidance'].trim() : undefined;
    const normalizedGoal = normalizeGoalKey(goal);
    const normalizedGuidance = visualGuidance ? normalizeGoalKey(visualGuidance) : '';
    const withinDedupWindow =
      this.activeGoalStartedAtMs > 0 && Date.now() - this.activeGoalStartedAtMs <= DUPLICATE_GOAL_DEDUP_WINDOW_MS;
    const isDuplicateInFlight =
      this.goalRunning &&
      this.activeGoalId !== null &&
      withinDedupWindow &&
      this.activeGoalNormalizedText === normalizedGoal &&
      (normalizedGuidance.length === 0 || normalizedGuidance === this.activeGoalNormalizedGuidance);
    if (isDuplicateInFlight) {
      return {
        Success: true,
        AlreadyRunning: true,
        GoalId: this.activeGoalId,
        Message:
          'This exact desktop goal is already actively running — let it complete; you will be notified as soon as it finishes.',
      };
    }

    // Auto-preempt any in-flight goal immediately so the user's new request or guidance never waits behind a prior flow.
    const replacedPriorGoal = this.cancelActiveGoal();
    const generation = ++this.goalGeneration;

    const bridgeState = await bridge.GetState();
    this.applyBridgeSnapshot(bridgeState);
    if (generation !== this.goalGeneration) {
      return {
        Success: false,
        Superseded: true,
        ErrorMessage: 'Superseded by a newer desktop control goal.',
      };
    }
    if (bridgeState['AccessibilityGranted'] === false) {
      return {
        Success: false,
        ErrorCode: 'accessibility_required',
        ErrorMessage: 'Accessibility permission is not granted. Call ControlDesktop { operation: "request_accessibility" } first.',
      };
    }
    const activeLease = bridgeState['ActiveLease'] as Record<string, unknown> | null | undefined;
    if (activeLease?.['Status'] !== 'active') {
      const pendingLease = bridgeState['PendingLease'] as Record<string, unknown> | null | undefined;
      return {
        Success: false,
        ErrorCode: 'lease_required',
        LeaseStatus: typeof activeLease?.['Status'] === 'string'
          ? activeLease['Status']
          : typeof pendingLease?.['Status'] === 'string'
            ? pendingLease['Status']
            : 'none',
        ErrorMessage: 'Desktop control lease is not active. Call ControlDesktop { operation: "request_control", level: "ActSupervised", reason: "..." } and wait for user approval.',
      };
    }

    const rawMaxSteps = typeof params['maxSteps'] === 'number' && Number.isFinite(params['maxSteps']) ? params['maxSteps'] : undefined;
    const rawEffort = typeof params['effortLevel'] === 'string' ? params['effortLevel'] : undefined;
    const rawModels = Array.isArray(params['preferredModels'])
      ? params['preferredModels'].filter((m): m is string => typeof m === 'string' && m.trim().length > 0)
      : undefined;

    const goalId = this.nextRequestId();
    const controller = new AbortController();
    this.activeGoalAbort = controller;
    this.activeGoalId = goalId;
    this.activeGoalNormalizedText = normalizedGoal;
    this.activeGoalNormalizedGuidance = normalizedGuidance;
    this.activeGoalStartedAtMs = Date.now();
    this.goalRunning = true;

    const guardedBridge: DesktopControlBridgeLike = {
      ...bridge,
      ExecuteAction: async (payload: Record<string, unknown>) => {
        if (controller.signal.aborted || generation !== this.goalGeneration) {
          return {
            Allowed: false,
            Executed: false,
            ErrorCode: 'goal_cancelled',
            Reason: 'Desktop control goal cancelled.',
          };
        }
        return bridge.ExecuteAction(payload);
      },
    };

    if (!this.supportsMidSessionWakeups()) {
      return this.runGoalInFlight({
        Generation: generation,
        GoalId: goalId,
        Goal: goal,
        VisualGuidance: visualGuidance,
        Bridge: guardedBridge,
        Provider: goalProvider,
        MaxSteps: rawMaxSteps,
        EffortLevel: rawEffort,
        PreferredModels: rawModels,
        Controller: controller,
        ReplacedPriorGoal: replacedPriorGoal,
      });
    }

    void this.runGoalInBackground({
      Generation: generation,
      GoalId: goalId,
      Goal: goal,
      VisualGuidance: visualGuidance,
      Bridge: guardedBridge,
      Provider: goalProvider,
      MaxSteps: rawMaxSteps,
      EffortLevel: rawEffort,
      PreferredModels: rawModels,
      Controller: controller,
    });

    return {
      Success: true,
      Started: true,
      ...(replacedPriorGoal ? { ReplacedPriorGoal: true } : {}),
      GoalId: goalId,
      Message: replacedPriorGoal
        ? 'Cancelled the previous desktop task and started the new goal immediately. Acknowledge briefly to the user right now in one short sentence; do not claim completion yet — you will be notified as soon as it finishes.'
        : 'Goal started in background. Acknowledge briefly to the user right now in one short sentence; do not claim completion yet — you will be notified as soon as it finishes.',
    };
  }

  /**
   * For voice drivers that do not support mid-session text wakeups (e.g. Gemini Live Duplex 1),
   * executes `run_goal` in-flight and returns the actual verified outcome directly as the tool response,
   * eliminating dropped completion wakeups and hallucinated play-by-play while keeping preemption intact.
   */
  private async runGoalInFlight(args: {
    Generation: number;
    GoalId: string;
    Goal: string;
    VisualGuidance?: string;
    Bridge: DesktopControlBridgeLike;
    Provider: Parameters<typeof RunDesktopControlGoal>[0]['Provider'];
    MaxSteps?: number;
    EffortLevel?: string;
    PreferredModels?: string[];
    Controller: AbortController;
    ReplacedPriorGoal: boolean;
  }): Promise<Record<string, unknown>> {
    try {
      const goalResult = await RunDesktopControlGoal({
        Goal: args.Goal,
        ...(args.VisualGuidance ? { VisualGuidance: args.VisualGuidance } : {}),
        Bridge: args.Bridge,
        Provider: args.Provider,
        MaxSteps: args.MaxSteps,
        EffortLevel: args.EffortLevel,
        PreferredModels: args.PreferredModels,
        Signal: args.Controller.signal,
        OnStepExecuted: () => {
          if (args.Generation === this.goalGeneration && !args.Controller.signal.aborted && typeof this.session.ForceSendScreenFrame === 'function') {
            this.session.ForceSendScreenFrame();
          }
        },
      });
      if (args.Generation !== this.goalGeneration || args.Controller.signal.aborted) {
        return {
          Success: false,
          Superseded: true,
          GoalId: args.GoalId,
          ErrorMessage: 'Superseded or cancelled by a newer desktop control goal.',
        };
      }
      if (typeof this.session.ForceSendScreenFrame === 'function') {
        this.session.ForceSendScreenFrame();
      }
      const windowSummary = formatActiveWindowLabel(goalResult.LastActiveWindow);
      const windowPart = windowSummary ? ` LastActiveWindow="${windowSummary}".` : '';
      return {
        Success: goalResult.Success,
        Started: false,
        Status: goalResult.Status,
        GoalId: args.GoalId,
        StepsExecuted: goalResult.StepsExecuted,
        ...(args.ReplacedPriorGoal ? { ReplacedPriorGoal: true } : {}),
        ...(goalResult.LastActiveWindow ? { LastActiveWindow: goalResult.LastActiveWindow } : {}),
        Summary: goalResult.Summary,
        Steps: goalResult.Steps,
        Message:
          `Desktop control goal finished: Status=${goalResult.Status}, Success=${goalResult.Success}, StepsExecuted=${goalResult.StepsExecuted}.${windowPart} ` +
          `${goalResult.Summary} Verify the fresh screen frame before telling the user it is complete; ` +
          'if the screen does NOT match the goal yet and does not require manual user input, call run_goal again with visualGuidance.',
      };
    } catch (error) {
      if (args.Generation !== this.goalGeneration || args.Controller.signal.aborted) {
        return {
          Success: false,
          Superseded: true,
          GoalId: args.GoalId,
          ErrorMessage: 'Superseded or cancelled by a newer desktop control goal.',
        };
      }
      return {
        Success: false,
        Started: false,
        Status: 'error',
        GoalId: args.GoalId,
        StepsExecuted: 0,
        ErrorMessage: error instanceof Error ? error.message : String(error),
      };
    } finally {
      if (args.Generation === this.goalGeneration) {
        if (this.activeGoalAbort === args.Controller) {
          this.activeGoalAbort = null;
        }
        if (this.activeGoalId === args.GoalId) {
          this.activeGoalId = null;
        }
        this.activeGoalNormalizedText = null;
        this.activeGoalNormalizedGuidance = null;
        this.activeGoalStartedAtMs = 0;
        this.goalRunning = false;
      }
    }
  }

  /** Executes a desktop control goal in the background, then flushes a fresh screen frame and wakes the live session. */
  private async runGoalInBackground(args: {
    Generation: number;
    GoalId: string;
    Goal: string;
    VisualGuidance?: string;
    Bridge: DesktopControlBridgeLike;
    Provider: Parameters<typeof RunDesktopControlGoal>[0]['Provider'];
    MaxSteps?: number;
    EffortLevel?: string;
    PreferredModels?: string[];
    Controller: AbortController;
  }): Promise<void> {
    let wakeInstructions: string | null = null;
    try {
      const goalResult = await RunDesktopControlGoal({
        Goal: args.Goal,
        ...(args.VisualGuidance ? { VisualGuidance: args.VisualGuidance } : {}),
        Bridge: args.Bridge,
        Provider: args.Provider,
        MaxSteps: args.MaxSteps,
        EffortLevel: args.EffortLevel,
        PreferredModels: args.PreferredModels,
        Signal: args.Controller.signal,
        OnStepExecuted: () => {
          if (args.Generation === this.goalGeneration && !args.Controller.signal.aborted && typeof this.session.ForceSendScreenFrame === 'function') {
            this.session.ForceSendScreenFrame();
          }
        },
      });
      if (args.Generation !== this.goalGeneration || args.Controller.signal.aborted || !this.registered) {
        return;
      }
      const windowSummary = formatActiveWindowLabel(goalResult.LastActiveWindow);
      const windowPart = windowSummary ? ` LastActiveWindow="${windowSummary}".` : '';
      wakeInstructions =
        `Desktop control goal finished (GoalId=${args.GoalId}): Status=${goalResult.Status}, ` +
        `Success=${goalResult.Success}, StepsExecuted=${goalResult.StepsExecuted}.${windowPart} ` +
        `Summary: ${goalResult.Summary} ` +
        'A fresh screen frame was just sent — visually verify the current screen now. ' +
        'If what you see confirms the goal is complete, briefly tell the user it is done; ' +
        'if the screen does NOT match the goal yet or the goal failed/needs adjustment (and does not require manual user permission/input), ' +
        'do NOT claim completion — immediately call ControlDesktop { operation: "run_goal", goal: "...", visualGuidance: "<exact visual discrepancy you see>" }.';
    } catch (error) {
      if (args.Generation !== this.goalGeneration || args.Controller.signal.aborted || !this.registered) {
        return;
      }
      const msg = error instanceof Error ? error.message : String(error);
      wakeInstructions =
        `Desktop control goal failed (GoalId=${args.GoalId}): Status=error, Success=false, StepsExecuted=0. ` +
        `Summary: ${msg}. A fresh screen frame was just sent — visually inspect the screen and inform the user briefly or retry with visualGuidance if appropriate.`;
    } finally {
      if (args.Generation !== this.goalGeneration) {
        return;
      }
      if (this.activeGoalAbort === args.Controller) {
        this.activeGoalAbort = null;
      }
      if (this.activeGoalId === args.GoalId) {
        this.activeGoalId = null;
      }
      this.activeGoalNormalizedText = null;
      this.activeGoalNormalizedGuidance = null;
      this.activeGoalStartedAtMs = 0;
      this.goalRunning = false;
    }

    if (args.Generation !== this.goalGeneration || !wakeInstructions || !this.registered) {
      return;
    }
    if (typeof this.session.ForceSendScreenFrame === 'function') {
      this.session.ForceSendScreenFrame();
    }
    this.notifyLiveSession(wakeInstructions, 'desktop-control-goal-result');
  }
}

function normalizeGoalKey(raw: string): string {
  return raw.trim().toLowerCase().replace(/\s+/g, ' ');
}

function formatActiveWindowLabel(win: Record<string, unknown> | undefined): string {
  if (!win) {
    return '';
  }
  const app = typeof win['AppName'] === 'string' ? win['AppName'].trim() : '';
  const title = typeof win['WindowTitle'] === 'string' ? win['WindowTitle'].trim() : '';
  if (app && title && title !== app) {
    return `${app} — ${title}`;
  }
  return app || title || JSON.stringify(win);
}

function finiteNumber(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

function mouseButton(value: unknown): DesktopMouseButton | undefined {
  return typeof value === 'string' && VALID_BUTTONS.has(value) ? (value as DesktopMouseButton) : undefined;
}

function coordinateSpace(value: unknown): 'shared-display' | 'global' | undefined {
  return value === 'shared-display' || value === 'global' ? value : undefined;
}

function buildActionPayload(op: string, params: Record<string, unknown>): Record<string, unknown> | null {
  const space = coordinateSpace(params['coordinateSpace']);
  switch (op) {
    case 'snapshot':
      return { Kind: 'snapshot' };
    case 'get_active_window':
      return { Kind: 'getActiveWindowInfo' };
    case 'get_accessibility_tree': {
      const maxDepth = finiteNumber(params['maxDepth']);
      return maxDepth !== null && maxDepth > 0
        ? { Kind: 'getAccessibilityTree', MaxDepth: Math.min(8, Math.floor(maxDepth)) }
        : { Kind: 'getAccessibilityTree' };
    }
    case 'move_mouse': {
      const x = finiteNumber(params['x']);
      const y = finiteNumber(params['y']);
      return x !== null && y !== null ? { Kind: 'moveMouse', X: x, Y: y, ...(space ? { CoordinateSpace: space } : {}) } : null;
    }
    case 'click':
    case 'double_click': {
      const x = finiteNumber(params['x']);
      const y = finiteNumber(params['y']);
      if (x === null || y === null) {
        return null;
      }
      const button = mouseButton(params['button']);
      return {
        Kind: op === 'click' ? 'click' : 'doubleClick',
        X: x,
        Y: y,
        ...(button ? { Button: button } : {}),
        ...(space ? { CoordinateSpace: space } : {}),
      };
    }
    case 'drag': {
      const fromX = finiteNumber(params['fromX']);
      const fromY = finiteNumber(params['fromY']);
      const toX = finiteNumber(params['toX']);
      const toY = finiteNumber(params['toY']);
      if (fromX === null || fromY === null || toX === null || toY === null) {
        return null;
      }
      const button = mouseButton(params['button']);
      return {
        Kind: 'drag',
        FromX: fromX,
        FromY: fromY,
        ToX: toX,
        ToY: toY,
        ...(button ? { Button: button } : {}),
        ...(space ? { CoordinateSpace: space } : {}),
      };
    }
    case 'scroll': {
      const deltaX = finiteNumber(params['deltaX']) ?? 0;
      const deltaY = finiteNumber(params['deltaY']);
      if (deltaY === null) {
        return null;
      }
      const x = finiteNumber(params['x']);
      const y = finiteNumber(params['y']);
      return {
        Kind: 'scroll',
        DeltaX: deltaX,
        DeltaY: deltaY,
        ...(x !== null && y !== null ? { X: x, Y: y } : {}),
        ...(space ? { CoordinateSpace: space } : {}),
      };
    }
    case 'type_text': {
      const text = params['text'];
      return typeof text === 'string' && text.length > 0 ? { Kind: 'typeText', Text: text } : null;
    }
    case 'key_press': {
      const key = params['key'];
      if (typeof key !== 'string' || !key.trim()) {
        return null;
      }
      const rawMods = params['modifiers'];
      const modifiers = Array.isArray(rawMods)
        ? rawMods.filter((m): m is string => typeof m === 'string' && m.trim().length > 0)
        : undefined;
      return { Kind: 'keyPress', Key: key.trim(), ...(modifiers && modifiers.length > 0 ? { Modifiers: modifiers } : {}) };
    }
    case 'set_element_value': {
      const role = typeof params['role'] === 'string' ? params['role'].trim() : '';
      const value = finiteNumber(params['value']);
      if (!role || value === null) {
        return null;
      }
      const name = typeof params['name'] === 'string' && params['name'].trim() ? params['name'].trim() : undefined;
      return {
        Kind: 'setElementValue',
        Role: role,
        Value: value,
        ...(name ? { Name: name } : {}),
        ...(params['normalized'] === true ? { Normalized: true } : {}),
        ...(space ? { CoordinateSpace: space } : {}),
      };
    }
    default:
      return null;
  }
}

function sanitizeOutcome(op: string, outcome: Record<string, unknown>): Record<string, unknown> {
  const allowed = outcome['Allowed'] === true;
  const executed = outcome['Executed'] === true;
  const base: Record<string, unknown> = {
    Success: allowed && executed,
    Allowed: allowed,
    Executed: executed,
    AuditId: outcome['AuditId'],
  };
  if (outcome['ErrorCode']) {
    base['ErrorCode'] = outcome['ErrorCode'];
  }
  if (outcome['Reason']) {
    base['ErrorMessage'] = outcome['Reason'];
  }
  if (outcome['ActiveWindow']) {
    base['ActiveWindow'] = outcome['ActiveWindow'];
  }
  if (outcome['SharedDisplayBounds']) {
    base['SharedDisplayBounds'] = outcome['SharedDisplayBounds'];
  }
  if (outcome['ValueUpdated'] !== undefined) {
    base['ValueUpdated'] = outcome['ValueUpdated'];
  }
  if (outcome['AppliedValue'] !== undefined) {
    base['AppliedValue'] = outcome['AppliedValue'];
  }
  if (op === 'get_accessibility_tree' && 'AccessibilityTree' in outcome) {
    base['AccessibilityTree'] = outcome['AccessibilityTree'];
  }
  // Never stuff raw full-resolution base64 screenshots into a realtime WebRTC tool reply;
  // the agent already receives live video frames via the screen-share track.
  if (op === 'snapshot' && typeof outcome['ScreenshotBase64'] === 'string') {
    base['HasScreenshot'] = true;
    base['ScreenshotBytes'] = outcome['ScreenshotBase64'].length;
    base['Note'] =
      'Raw screenshot bytes are omitted from this tool reply; use the live screen-share video stream, get_active_window, and get_accessibility_tree instead of guessing (x, y) coordinates.';
  }
  return base;
}
