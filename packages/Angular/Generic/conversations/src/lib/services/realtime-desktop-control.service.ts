import { Injectable, OnDestroy } from '@angular/core';
import { BehaviorSubject, combineLatest, type Observable, Subscription } from 'rxjs';
import type { JSONObject } from '@memberjunction/ai';
import {
  IsDesktopGoalPromptProvider,
  RunDesktopControlGoal,
} from './desktop-control-goal-runner';
import { RealtimeSessionService } from './realtime-session.service';

const DESKTOP_CONTROL_NOTE =
  'This user is running inside the MemberJunction Desktop app, which supports opt-in OS desktop control. ' +
  'Always invoke ContextTool with action "ControlDesktop" (no target field — never target "ScreenShare#1") and always include params.operation ' +
  '(never pass empty params {}). Never call action "request_accessibility" directly; always pass { action: "ControlDesktop", params: { operation: "request_accessibility" } }. ' +
  'Never say you cannot control the desktop before calling ControlDesktop with { operation: "status" }. ' +
  'To operate the computer: (1) call status, (2) if screenShareActive is false, open channel "ScreenShare" so the user can share, ' +
  '(3) if accessibilityGranted is false, call ControlDesktop { operation: "request_accessibility" }, (4) re-check status: if ActiveLease.Status is ALREADY "active" ' +
  '(for example, because the user enabled control in the screen-share picker), do NOT call request_control again; otherwise call ' +
  'ControlDesktop { operation: "request_control", level: "ActSupervised", durationMinutes: 5, reason: "..." } ' +
  '(only the user can approve the consent dialog), and (5) once the lease is active, ALWAYS prefer ' +
  'ControlDesktop { operation: "run_goal", goal: "<clear goal description>" } so the vision planner takes one screenshot per step, ' +
  'executes accurately on the shared monitor, and verifies visually until done. NEVER narrate clicks or claim a task succeeded unless the tool result confirms it. ' +
  'If an action or run_goal reports the lease is paused, tell the user their mouse move paused control and wait for them to resume.';

const DESKTOP_CONTROL_OWNER = 'realtime.desktop-control';
const DESKTOP_CONTROL_TOOL = 'ControlDesktop';
const DEFAULT_LEASE_DURATION_MS = 300_000; // Default 5-minute opt-in lease duration matching ADR-6 consent modal
const MIN_LEASE_DURATION_MS = 60_000; // Minimum 1-minute selectable lease duration matching ADR-6 consent modal
const MAX_LEASE_DURATION_MS = 1_800_000; // Maximum 30-minute selectable lease duration matching ADR-6 consent modal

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
  'type_text',
  'key_press',
]);

const TOOL_DESCRIPTION =
  'Inspect and, only after explicit user consent via the Desktop Control modal, operate the user’s desktop OS while running inside the MemberJunction Desktop app. ' +
  'Always include params.operation (never empty {}), never set target, and call operation "status" first to inspect screenShareActive, accessibilityGranted, and activeLease. ' +
  'If accessibilityGranted is false, call operation "request_accessibility" inside ControlDesktop (not as a separate ContextTool action). ' +
  'When the user wants you to make changes directly, call operation "request_control" with level "ActSupervised" (ActWithApproval has no per-click prompt). ' +
  'Prefer keyboard shortcuts, get_active_window, and get_accessibility_tree over blind (x, y) guesses across multi-monitor setups. ' +
  'To request control, call "request_control" with level ("ActSupervised" | "SeeOnly"), durationMinutes (1–30, default 5), and a short reason — you cannot approve it yourself; wait for the user to click Allow in the desktop consent dialog. ' +
  'Input operations (move_mouse, click, double_click, drag, scroll, type_text, key_press) require BOTH screenShareActive and an active approved lease, and are blocked on sensitive apps (password managers, OS auth prompts, keychains). ' +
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
        'type_text',
        'key_press',
        'stop',
      ],
      description: 'Desktop control operation to execute.',
    },
    level: {
      type: 'string',
      enum: ['SeeOnly', 'CoBrowseHighlight', 'ActWithApproval', 'ActSupervised'],
      description: 'Requested permission tier for request_control (default ActSupervised).',
    },
    durationMinutes: {
      type: 'number',
      description: 'Requested lease duration in minutes (1–30, default 5) for request_control.',
    },
    reason: {
      type: 'string',
      description: 'Short user-facing reason shown in the desktop consent dialog.',
    },
    goal: {
      type: 'string',
      description: 'Clear task description for operation "run_goal" (executed step-by-step by the vision planner LLM).',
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
  private wasActive = false;
  private goalRunning = false;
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
    if (!this.activeGoalAbort) {
      return false;
    }
    this.activeGoalAbort.abort();
    this.activeGoalAbort = null;
    return true;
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
    const activeLease = snapshot['ActiveLease'] as Record<string, unknown> | null | undefined;
    const pendingLease = snapshot['PendingLease'] as Record<string, unknown> | null | undefined;
    const leaseStatus =
      typeof activeLease?.['Status'] === 'string'
        ? activeLease['Status']
        : typeof pendingLease?.['Status'] === 'string'
          ? pendingLease['Status']
          : null;
    const accessibilityGranted =
      typeof snapshot['AccessibilityGranted'] === 'boolean'
        ? snapshot['AccessibilityGranted']
        : this.uiState$.value.AccessibilityGranted;
    this.uiState$.next({
      ...this.uiState$.value,
      LeaseStatus: leaseStatus,
      AccessibilityGranted: accessibilityGranted,
    });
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
    this.session.SendContextNote(DESKTOP_CONTROL_NOTE, { StateKey: 'desktop-control' });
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
      void bridge.SetScreenShareState(false).catch(() => {});
      void bridge.Stop('session-ended').catch(() => {});
    }
    const effectiveScreenOn = active && screenOn;
    if (effectiveScreenOn !== this.screenShareActive) {
      this.screenShareActive = effectiveScreenOn;
      void bridge.SetScreenShareState(effectiveScreenOn).catch(() => {});
      if (effectiveScreenOn) {
        void this.refreshBridgeState();
        if (this.registered) {
          this.session.SendContextNote(
            'Screen sharing is now active. You may use ContextTool action "ControlDesktop" to check status, request control consent, and perform approved desktop actions.',
            { StateKey: 'desktop-control-share' }
          );
        }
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
        return {
          Success: true,
          Lease: lease,
          Message:
            lease['Status'] === 'pending'
              ? 'Consent dialog opened on the user’s desktop. Wait for the user to approve before running input actions.'
              : `Control request status: ${String(lease['Status'] ?? 'unknown')}`,
        };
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
        if (this.goalRunning) {
          return {
            Success: false,
            AlreadyRunning: true,
            ErrorMessage: 'A desktop control goal is already running. Call cancel_goal first if the user changed their request.',
          };
        }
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
        const rawMaxSteps = typeof params['maxSteps'] === 'number' && Number.isFinite(params['maxSteps']) ? params['maxSteps'] : undefined;
        const rawEffort = typeof params['effortLevel'] === 'string' ? params['effortLevel'] : undefined;
        const rawModels = Array.isArray(params['preferredModels'])
          ? params['preferredModels'].filter((m): m is string => typeof m === 'string' && m.trim().length > 0)
          : undefined;
        const controller = new AbortController();
        this.activeGoalAbort = controller;
        this.goalRunning = true;
        try {
          const goalResult = await RunDesktopControlGoal({
            Goal: goal,
            Bridge: bridge,
            Provider: rawProvider,
            MaxSteps: rawMaxSteps,
            EffortLevel: rawEffort,
            PreferredModels: rawModels,
            Signal: controller.signal,
          });
          const trace = goalResult.Steps.length > 0 ? ` Trace: ${goalResult.Steps.join(' | ')}` : '';
          return {
            Success: goalResult.Success,
            Status: goalResult.Status,
            StepsExecuted: goalResult.StepsExecuted,
            ModelName: goalResult.ModelName,
            Summary: goalResult.Summary,
            ...(!goalResult.Success ? { ErrorMessage: `${goalResult.Summary}${trace}` } : {}),
            ...(goalResult.LastActiveWindow ? { LastActiveWindow: goalResult.LastActiveWindow } : {}),
            Steps: goalResult.Steps,
          };
        } finally {
          if (this.activeGoalAbort === controller) {
            this.activeGoalAbort = null;
          }
          this.goalRunning = false;
        }
      }

      if (op === 'stop') {
        this.cancelActiveGoal();
        const state = await bridge.Stop('user-stop');
        return { Success: true, State: state };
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
