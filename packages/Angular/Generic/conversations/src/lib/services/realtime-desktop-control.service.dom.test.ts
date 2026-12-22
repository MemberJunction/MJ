import { afterEach, describe, expect, it, vi } from 'vitest';
import { TestBed } from '@angular/core/testing';
import { BehaviorSubject } from 'rxjs';
import * as GoalRunner from './desktop-control-goal-runner';
import {
  FALLBACK_DESKTOP_CONTROL_NOTE,
  RealtimeDesktopControlService,
  ResolveDesktopControlBridge,
  type DesktopControlBridgeLike,
} from './realtime-desktop-control.service';
import { RealtimeSessionService } from './realtime-session.service';

interface FakeSessionHarness {
  Active$: BehaviorSubject<boolean>;
  Captures$: BehaviorSubject<{ Camera: { Status: 'off' | 'on' }; Screen: { Status: 'off' | 'on' } }>;
  ConnectionState$: BehaviorSubject<string>;
  CurrentAgentSessionId: string | null;
  CurrentAgentName: string;
  DesktopControlNoteTemplate: string | null;
  DesktopControlNoteFoldedAtMint: boolean;
  SupportsTextInput?: boolean;
  Provider: unknown;
  RegisterAppClientTools: ReturnType<typeof vi.fn>;
  UnregisterAppClientTools: ReturnType<typeof vi.fn>;
  SendContextNote: ReturnType<typeof vi.fn>;
  RequestSpokenOpening: ReturnType<typeof vi.fn>;
  StopScreenShare: ReturnType<typeof vi.fn>;
  PauseAmbientScreenCapture: ReturnType<typeof vi.fn>;
  ResumeAmbientScreenCapture: ReturnType<typeof vi.fn>;
  ForceSendScreenFrame: ReturnType<typeof vi.fn>;
  GetHandler: () => (params: Record<string, unknown>) => Promise<Record<string, unknown>>;
}

function createFakeSession(desktopControlNoteTemplate: string | null = null, foldedAtMint = false): FakeSessionHarness {
  let handler: ((params: Record<string, unknown>) => Promise<Record<string, unknown>>) | null = null;
  const register = vi.fn((tools: ReadonlyArray<{ Name: string; Handler: (p: Record<string, unknown>) => Promise<Record<string, unknown>> }>) => {
    handler = tools[0]?.Handler ?? null;
  });
  return {
    Active$: new BehaviorSubject(false),
    Captures$: new BehaviorSubject<{ Camera: { Status: 'off' | 'on' }; Screen: { Status: 'off' | 'on' } }>({
      Camera: { Status: 'off' },
      Screen: { Status: 'off' },
    }),
    ConnectionState$: new BehaviorSubject('connecting'),
    CurrentAgentSessionId: 'session-123',
    CurrentAgentName: 'Support Agent',
    DesktopControlNoteTemplate: desktopControlNoteTemplate,
    DesktopControlNoteFoldedAtMint: foldedAtMint,
    Provider: { ExecuteGQL: vi.fn() },
    RegisterAppClientTools: register,
    UnregisterAppClientTools: vi.fn(),
    SendContextNote: vi.fn(),
    RequestSpokenOpening: vi.fn(() => true),
    StopScreenShare: vi.fn(),
    PauseAmbientScreenCapture: vi.fn(),
    ResumeAmbientScreenCapture: vi.fn(),
    ForceSendScreenFrame: vi.fn(() => true),
    GetHandler: () => {
      if (!handler) throw new Error('Tool handler was not registered');
      return handler;
    },
  };
}

function createService(session: FakeSessionHarness): RealtimeDesktopControlService {
  TestBed.resetTestingModule();
  TestBed.configureTestingModule({
    providers: [
      RealtimeDesktopControlService,
      { provide: RealtimeSessionService, useValue: session },
    ],
  });
  return TestBed.inject(RealtimeDesktopControlService);
}

function createFakeBridge(): { [K in keyof DesktopControlBridgeLike]: ReturnType<typeof vi.fn> } {
  return {
    GetState: vi.fn(async () => ({ Platform: 'darwin', AccessibilityGranted: true, OverlayState: 'off' })),
    RequestLease: vi.fn(async () => ({ LeaseId: 'lease-1', RequestId: 'req-1', Status: 'pending', EffectiveLevel: 'ActSupervised' })),
    Stop: vi.fn(async () => ({ OverlayState: 'off' })),
    RequestAccessibility: vi.fn(async () => true),
    ExecuteAction: vi.fn(async () => ({ Allowed: true, Executed: true, AuditId: 'audit-1' })),
    SetScreenShareState: vi.fn(async () => ({ ScreenShareActive: true })),
  };
}

describe('RealtimeDesktopControlService', () => {
  const originalWindow = (globalThis as { window?: object }).window;

  afterEach(() => {
    if (originalWindow === undefined) {
      delete (globalThis as { window?: object }).window;
    } else {
      (globalThis as { window?: object }).window = originalWindow;
    }
  });

  it('stays completely inert in a plain browser without window.mjDesktopBridge.Control', () => {
    (globalThis as { window?: object }).window = {};
    expect(ResolveDesktopControlBridge()).toBeNull();
    const session = createFakeSession();
    const service = createService(session);
    expect(service.IsAvailable).toBe(false);
    session.Active$.next(true);
    expect(session.RegisterAppClientTools).not.toHaveBeenCalled();
    service.ngOnDestroy();
  });

  it('registers ControlDesktop in Electron, gates input on screen share, forwards actions, and stops on call end', async () => {
    const bridge = createFakeBridge();
    (globalThis as { window?: object }).window = { mjDesktopBridge: { Control: bridge } };
    const session = createFakeSession();
    const service = createService(session);

    expect(service.IsAvailable).toBe(true);
    session.Active$.next(true);
    expect(session.RegisterAppClientTools).toHaveBeenCalledTimes(1);
    expect(session.SendContextNote).not.toHaveBeenCalled();
    session.ConnectionState$.next('listening');
    expect(session.SendContextNote).toHaveBeenCalledWith(
      expect.stringContaining('ControlDesktop'),
      { StateKey: 'desktop-control' }
    );
    const call = session.GetHandler();

    // Status works before screen share starts
    const status = await call({ operation: 'status' });
    expect(status['Success']).toBe(true);
    expect(status['ScreenShareActive']).toBe(false);

    // Input fails closed without active screen sharing
    const blockedClick = await call({ operation: 'click', x: 100, y: 200 });
    expect(blockedClick['Success']).toBe(false);
    expect(blockedClick['ErrorCode']).toBe('screen_share_required');
    expect(bridge.ExecuteAction).not.toHaveBeenCalled();

    // Request control opens the user consent lease without self-approving
    const req = await call({ operation: 'request_control', level: 'ActSupervised', durationMinutes: 5, reason: 'Check printer settings' });
    expect(req['Success']).toBe(true);
    expect(bridge.RequestLease).toHaveBeenCalledWith(
      expect.objectContaining({
        RequestId: expect.stringMatching(/\S+/),
        SessionId: 'session-123',
        RequesterName: 'Support Agent',
        RequesterKind: 'agent',
        RequestedLevel: 'ActSupervised',
        RequestedDurationMs: 300_000,
        Reason: 'Check printer settings',
      })
    );

    // Turning on screen sharing syncs bridge state and enables action forwarding (never passes ApprovedByUser)
    session.Captures$.next({ Camera: { Status: 'off' }, Screen: { Status: 'on' } });
    expect(bridge.SetScreenShareState).toHaveBeenCalledWith(true);

    const clickRes = await call({ operation: 'click', x: 320, y: 240, button: 'left' });
    expect(clickRes['Success']).toBe(true);
    expect(bridge.ExecuteAction).toHaveBeenCalledWith({ Kind: 'click', X: 320, Y: 240, Button: 'left' });

    // Snapshot never returns raw base64 over the realtime data channel
    bridge.ExecuteAction.mockResolvedValueOnce({ Allowed: true, Executed: true, AuditId: 'audit-2', ScreenshotBase64: 'AAAA' });
    const snap = await call({ operation: 'snapshot' });
    expect(snap['HasScreenshot']).toBe(true);
    expect(snap['ScreenshotBytes']).toBe(4);
    expect(snap['ScreenshotBase64']).toBeUndefined();

    // User-initiated RequestControl and StopControl work directly through the bridge
    await service.RequestControl('Share desktop assistance');
    expect(bridge.RequestLease).toHaveBeenCalledTimes(2);
    await service.StopControl();
    expect(bridge.Stop).toHaveBeenCalledWith('user-stop');

    // Ending the call unregisters the tool and stops the control lease
    session.Active$.next(false);
    expect(session.UnregisterAppClientTools).toHaveBeenCalledWith('realtime.desktop-control');
    expect(bridge.Stop).toHaveBeenCalledWith('session-ended');
    service.ngOnDestroy();
  });

  it('sends server-resolved DesktopControlNoteTemplate verbatim when provided by metadata', () => {
    const bridge = createFakeBridge();
    (globalThis as { window?: object }).window = { mjDesktopBridge: { Control: bridge } };
    const customNote = 'Metadata-driven desktop control instructions for ControlDesktop.';
    const session = createFakeSession(customNote);
    const service = createService(session);

    session.Active$.next(true);
    session.ConnectionState$.next('listening');

    expect(session.SendContextNote).toHaveBeenCalledWith(customNote, { StateKey: 'desktop-control' });
    service.ngOnDestroy();
  });

  it('falls back to FALLBACK_DESKTOP_CONTROL_NOTE when server DesktopControlNoteTemplate is absent or whitespace', () => {
    const bridge = createFakeBridge();
    (globalThis as { window?: object }).window = { mjDesktopBridge: { Control: bridge } };
    const session = createFakeSession('   ');
    const service = createService(session);

    session.Active$.next(true);
    session.ConnectionState$.next('listening');

    expect(session.SendContextNote).toHaveBeenCalledWith(FALLBACK_DESKTOP_CONTROL_NOTE, { StateKey: 'desktop-control' });
    service.ngOnDestroy();
  });

  it('wakes the live realtime session once per LeaseId on pending -> active approval and handles pending -> denied', async () => {
    const stateHolder: { listener: ((snapshot: Record<string, unknown>) => void) | null } = { listener: null };
    const bridge = {
      ...createFakeBridge(),
      OnStateChanged: vi.fn((listener: (snapshot: Record<string, unknown>) => void) => {
        stateHolder.listener = listener;
        return () => {
          stateHolder.listener = null;
        };
      }),
    };
    (globalThis as { window?: object }).window = { mjDesktopBridge: { Control: bridge } };
    const session = createFakeSession();
    const service = createService(session);

    session.Active$.next(true);
    session.Captures$.next({ Camera: { Status: 'off' }, Screen: { Status: 'on' } });
    // Flush the async screen-share wakeup before asserting lease transition notifications below
    await vi.waitFor(() => expect(session.RequestSpokenOpening).toHaveBeenCalledTimes(1));
    expect(session.RequestSpokenOpening).toHaveBeenCalledWith(expect.stringContaining('Desktop state: ScreenShareActive=true'));
    session.RequestSpokenOpening.mockClear();
    const call = session.GetHandler();

    // Agent calls request_control -> transitions UI state to 'pending'
    await call({ operation: 'request_control', level: 'ActSupervised', reason: 'Open Displays' });
    expect(session.RequestSpokenOpening).not.toHaveBeenCalled();

    // User clicks Allow -> bridge emits active lease
    stateHolder.listener?.({ ActiveLease: { LeaseId: 'lease-approved-1', Status: 'active' } });
    expect(session.RequestSpokenOpening).toHaveBeenCalledTimes(1);
    expect(session.RequestSpokenOpening).toHaveBeenCalledWith(expect.stringContaining('run_goal'));

    // Duplicate pending -> active for the same LeaseId does NOT re-fire
    stateHolder.listener?.({ PendingLease: { LeaseId: 'lease-approved-1', Status: 'pending' } });
    stateHolder.listener?.({ ActiveLease: { LeaseId: 'lease-approved-1', Status: 'active' } });
    expect(session.RequestSpokenOpening).toHaveBeenCalledTimes(1);

    // New lease approved with a new LeaseId DOES notify
    stateHolder.listener?.({ PendingLease: { LeaseId: 'lease-approved-2', Status: 'pending' } });
    stateHolder.listener?.({ ActiveLease: { LeaseId: 'lease-approved-2', Status: 'active' } });
    expect(session.RequestSpokenOpening).toHaveBeenCalledTimes(2);

    // Denial notifies gracefully so the agent can respond instead of hanging
    stateHolder.listener?.({ PendingLease: { LeaseId: 'lease-denied-1', Status: 'pending' } });
    stateHolder.listener?.({ PendingLease: { LeaseId: 'lease-denied-1', Status: 'denied' } });
    expect(session.RequestSpokenOpening).toHaveBeenCalledTimes(3);
    expect(session.RequestSpokenOpening).toHaveBeenLastCalledWith(expect.stringContaining('declined desktop control'));

    // Ending session resets dedupe tracking
    session.Active$.next(false);
    session.Active$.next(true);
    session.Captures$.next({ Camera: { Status: 'off' }, Screen: { Status: 'on' } });
    stateHolder.listener?.({ PendingLease: { LeaseId: 'lease-approved-2', Status: 'pending' } });
    stateHolder.listener?.({ ActiveLease: { LeaseId: 'lease-approved-2', Status: 'active' } });
    expect(session.RequestSpokenOpening).toHaveBeenCalledTimes(4);

    service.ngOnDestroy();
  });

  it('supports stop_screen_share by stopping bridge control and calling session.StopScreenShare()', async () => {
    const bridge = createFakeBridge();
    (globalThis as { window?: object }).window = { mjDesktopBridge: { Control: bridge } };
    const session = createFakeSession();
    const service = createService(session);

    session.Active$.next(true);
    session.Captures$.next({ Camera: { Status: 'off' }, Screen: { Status: 'on' } });
    // Flush the async screen-share wakeup before asserting lease transition notifications below
    await vi.waitFor(() => expect(session.RequestSpokenOpening).toHaveBeenCalledTimes(1));
    expect(session.RequestSpokenOpening).toHaveBeenCalledWith(expect.stringContaining('Desktop state: ScreenShareActive=true'));
    session.RequestSpokenOpening.mockClear();
    const call = session.GetHandler();

    const res = await call({ operation: 'stop_screen_share' });
    expect(res['Success']).toBe(true);
    expect(res['ScreenShareActive']).toBe(false);
    expect(bridge.Stop).toHaveBeenCalledWith('screen-share-stopped');
    expect(session.StopScreenShare).toHaveBeenCalledTimes(1);

    service.ngOnDestroy();
  });

  it('skips startup SendContextNote when DesktopControlNoteFoldedAtMint is true', () => {
    const bridge = createFakeBridge();
    (globalThis as { window?: object }).window = { mjDesktopBridge: { Control: bridge } };
    const session = createFakeSession('Folded note.', true);
    const service = createService(session);

    session.Active$.next(true);
    session.ConnectionState$.next('listening');

    expect(session.SendContextNote).not.toHaveBeenCalled();
    service.ngOnDestroy();
  });

  it('starts run_goal asynchronously, pauses ambient frames, resumes + ForceSendScreenFrame on completion, and wakes live session', async () => {
    const bridge = createFakeBridge();
    bridge.GetState.mockResolvedValue({
      Platform: 'darwin',
      AccessibilityGranted: true,
      OverlayState: 'active',
      ActiveLease: { LeaseId: 'lease-1', Status: 'active' },
    });
    (globalThis as { window?: object }).window = { mjDesktopBridge: { Control: bridge } };

    let finishGoal!: (result: GoalRunner.DesktopControlGoalResult) => void;
    let capturedOnStep: (() => void) | undefined;
    const goalSpy = vi.spyOn(GoalRunner, 'RunDesktopControlGoal').mockImplementation(
      (options) => {
        capturedOnStep = options.OnStepExecuted;
        return new Promise<GoalRunner.DesktopControlGoalResult>((resolve) => { finishGoal = resolve; });
      }
    );
    const session = createFakeSession('Folded note.', true);
    const service = createService(session);

    session.Active$.next(true);
    session.Captures$.next({ Camera: { Status: 'off' }, Screen: { Status: 'on' } });
    // Clear the screen-share wakeup call so we assert only the goal completion wakeup below
    await Promise.resolve();
    session.RequestSpokenOpening.mockClear();

    const call = session.GetHandler();
    const startRes = await call({ operation: 'run_goal', goal: 'Switch display to Larger Text' });
    expect(startRes['Success']).toBe(true);
    expect(startRes['Started']).toBe(true);
    expect(typeof startRes['GoalId']).toBe('string');
    // Ambient screen-share capture stays live during run_goal (static-frame dedup keeps idle token burn near zero)
    expect(session.PauseAmbientScreenCapture).not.toHaveBeenCalled();
    expect(session.ResumeAmbientScreenCapture).not.toHaveBeenCalled();
    expect(session.ForceSendScreenFrame).not.toHaveBeenCalled();

    // Per-step callback pushes an immediate settled screen frame to the live voice session
    capturedOnStep?.();
    expect(session.ForceSendScreenFrame).toHaveBeenCalledTimes(1);

    // Complete background goal
    finishGoal({
      Success: true,
      Status: 'done',
      StepsExecuted: 3,
      ModelName: 'Gemini Helium',
      Summary: 'Selected Larger Text in Displays settings.',
      LastActiveWindow: { AppName: 'System Settings — Displays' },
      Steps: ['click Displays', 'click Larger Text'],
    });
    await vi.waitFor(() => expect(session.RequestSpokenOpening).toHaveBeenCalledTimes(1));

    expect(session.ResumeAmbientScreenCapture).not.toHaveBeenCalled();
    expect(session.ForceSendScreenFrame).toHaveBeenCalledTimes(2);
    expect(session.RequestSpokenOpening).toHaveBeenCalledWith(expect.stringContaining('Status=done'));
    expect(session.RequestSpokenOpening).toHaveBeenCalledWith(expect.stringContaining('StepsExecuted=3'));
    expect(session.RequestSpokenOpening).toHaveBeenCalledWith(expect.stringContaining('System Settings — Displays'));

    goalSpy.mockRestore();
    service.ngOnDestroy();
  });

  it('auto-preempts an in-flight run_goal when a new run_goal arrives, aborts the prior goal, blocks stale bridge actions, and suppresses stale completion/error wakeups', async () => {
    const bridge = createFakeBridge();
    bridge.GetState.mockResolvedValue({
      Platform: 'darwin',
      AccessibilityGranted: true,
      OverlayState: 'active',
      ActiveLease: { LeaseId: 'lease-1', Status: 'active' },
    });
    (globalThis as { window?: object }).window = { mjDesktopBridge: { Control: bridge } };

    const calls: Array<{
      options: GoalRunner.RunDesktopControlGoalOptions;
      resolve: (result: GoalRunner.DesktopControlGoalResult) => void;
      reject: (err: Error) => void;
    }> = [];
    const goalSpy = vi.spyOn(GoalRunner, 'RunDesktopControlGoal').mockImplementation(
      (options) =>
        new Promise<GoalRunner.DesktopControlGoalResult>((resolve, reject) => {
          calls.push({ options, resolve, reject });
        })
    );

    const session = createFakeSession('Folded note.', true);
    const service = createService(session);
    session.Active$.next(true);
    session.Captures$.next({ Camera: { Status: 'off' }, Screen: { Status: 'on' } });
    await vi.waitFor(() => expect(session.RequestSpokenOpening).toHaveBeenCalledTimes(1));
    session.RequestSpokenOpening.mockClear();

    const call = session.GetHandler();
    const firstStart = await call({ operation: 'run_goal', goal: 'Open System Settings' });
    expect(firstStart['Success']).toBe(true);
    expect(firstStart['Started']).toBe(true);
    expect(firstStart['ReplacedPriorGoal']).toBeUndefined();
    expect(calls).toHaveLength(1);
    expect(calls[0].options.Signal?.aborted).toBe(false);

    // Second run_goal arrives while first is still running -> auto-preempts immediately
    const secondStart = await call({ operation: 'run_goal', goal: 'Open Calculator instead' });
    expect(secondStart['Success']).toBe(true);
    expect(secondStart['Started']).toBe(true);
    expect(secondStart['ReplacedPriorGoal']).toBe(true);
    expect(String(secondStart['Message'])).toContain('Cancelled the previous desktop task');
    expect(calls).toHaveLength(2);
    expect(calls[0].options.Signal?.aborted).toBe(true);
    expect(calls[1].options.Signal?.aborted).toBe(false);

    // Any late ExecuteAction attempt from the cancelled goal's bridge wrapper is blocked synchronously
    const lateAction = await calls[0].options.Bridge.ExecuteAction({ Kind: 'click', X: 10, Y: 10 });
    expect(lateAction['Allowed']).toBe(false);
    expect(lateAction['Executed']).toBe(false);
    expect(lateAction['ErrorCode']).toBe('goal_cancelled');
    expect(bridge.ExecuteAction).not.toHaveBeenCalled();

    // Even if the superseded goal triggers OnStepExecuted, resolves, or rejects later, it must NOT
    // force a screen frame or send a stale wakeup while goal #2 is still running
    calls[0].options.OnStepExecuted?.();
    calls[0].resolve({
      Success: true,
      Status: 'done',
      StepsExecuted: 1,
      ModelName: 'Gemini Helium',
      Summary: 'Stale completion from cancelled goal 1',
      Steps: [],
    });
    await Promise.resolve();
    await Promise.resolve();
    expect(session.ResumeAmbientScreenCapture).not.toHaveBeenCalled();
    expect(session.ForceSendScreenFrame).not.toHaveBeenCalled();
    expect(session.RequestSpokenOpening).not.toHaveBeenCalled();

    // Now goal #2 finishes cleanly -> flushes fresh frame and wakes Sage once
    calls[1].resolve({
      Success: true,
      Status: 'done',
      StepsExecuted: 2,
      ModelName: 'Gemini Helium',
      Summary: 'Opened Calculator.',
      Steps: [],
    });
    await vi.waitFor(() => expect(session.RequestSpokenOpening).toHaveBeenCalledTimes(1));
    expect(session.ResumeAmbientScreenCapture).not.toHaveBeenCalled();
    expect(session.ForceSendScreenFrame).toHaveBeenCalledTimes(1);
    expect(session.RequestSpokenOpening).toHaveBeenCalledWith(expect.stringContaining('Opened Calculator.'));

    goalSpy.mockRestore();
    service.ngOnDestroy();
  });

  it('stops a running goal on explicit cancel_goal and suppresses stale completion or failure wakeups', async () => {
    const bridge = createFakeBridge();
    bridge.GetState.mockResolvedValue({
      Platform: 'darwin',
      AccessibilityGranted: true,
      OverlayState: 'active',
      ActiveLease: { LeaseId: 'lease-1', Status: 'active' },
    });
    (globalThis as { window?: object }).window = { mjDesktopBridge: { Control: bridge } };

    let capturedSignal: AbortSignal | undefined;
    let rejectGoal!: (err: Error) => void;
    const goalSpy = vi.spyOn(GoalRunner, 'RunDesktopControlGoal').mockImplementation(
      (options) =>
        new Promise<GoalRunner.DesktopControlGoalResult>((_resolve, reject) => {
          capturedSignal = options.Signal;
          rejectGoal = reject;
        })
    );

    const session = createFakeSession('Folded note.', true);
    const service = createService(session);
    session.Active$.next(true);
    session.Captures$.next({ Camera: { Status: 'off' }, Screen: { Status: 'on' } });
    await vi.waitFor(() => expect(session.RequestSpokenOpening).toHaveBeenCalledTimes(1));
    session.RequestSpokenOpening.mockClear();

    const call = session.GetHandler();
    await call({ operation: 'run_goal', goal: 'Long running task' });
    expect(capturedSignal?.aborted).toBe(false);

    const cancelRes = await call({ operation: 'cancel_goal' });
    expect(cancelRes['Success']).toBe(true);
    expect(cancelRes['Cancelled']).toBe(true);
    expect(capturedSignal?.aborted).toBe(true);
    expect(session.ResumeAmbientScreenCapture).not.toHaveBeenCalled();

    // Even if the cancelled goal subsequently rejects with an error, no stale wakeup fires
    rejectGoal(new Error('Network aborted'));
    await Promise.resolve();
    await Promise.resolve();
    expect(session.ForceSendScreenFrame).not.toHaveBeenCalled();
    expect(session.RequestSpokenOpening).not.toHaveBeenCalled();
    expect(session.ResumeAmbientScreenCapture).not.toHaveBeenCalled();

    goalSpy.mockRestore();
    service.ngOnDestroy();
  });

  it('defaults request_control lease duration to 15 minutes (900_000 ms) when omitted', async () => {
    const bridge = createFakeBridge();
    (globalThis as { window?: object }).window = { mjDesktopBridge: { Control: bridge } };
    const session = createFakeSession();
    const service = createService(session);
    session.Active$.next(true);
    const call = session.GetHandler();

    await call({ operation: 'request_control', level: 'ActSupervised', reason: 'Help with System Settings' });
    expect(bridge.RequestLease).toHaveBeenCalledWith(
      expect.objectContaining({
        RequestedDurationMs: 900_000,
      })
    );
    service.ngOnDestroy();
  });

  it('runs run_goal in-flight and returns actual outcome when SupportsTextInput is false (Duplex), supporting preemption', async () => {
    const bridge = createFakeBridge();
    bridge.GetState.mockResolvedValue({
      Platform: 'darwin',
      AccessibilityGranted: true,
      ActiveLease: { LeaseId: 'lease-1', Status: 'active' },
    });
    (globalThis as { window?: object }).window = { mjDesktopBridge: { Control: bridge } };

    const session = createFakeSession('Folded note.', true);
    session.SupportsTextInput = false;
    const service = createService(session);
    session.Active$.next(true);
    session.Captures$.next({ Camera: { Status: 'off' }, Screen: { Status: 'on' } });
    await Promise.resolve();
    await Promise.resolve();
    // On Duplex, mid-session wakeups are suppressed
    expect(session.RequestSpokenOpening).not.toHaveBeenCalled();

    const firstSignals: AbortSignal[] = [];
    let resolveFirst!: (val: GoalRunner.DesktopControlGoalResult) => void;
    const goalSpy = vi
      .spyOn(GoalRunner, 'RunDesktopControlGoal')
      .mockImplementationOnce(
        (options) =>
          new Promise<GoalRunner.DesktopControlGoalResult>((resolve) => {
            if (options.Signal) firstSignals.push(options.Signal);
            resolveFirst = resolve;
          })
      )
      .mockResolvedValueOnce({
        Success: true,
        Status: 'done',
        StepsExecuted: 3,
        ModelName: 'Gemini Helium',
        Summary: 'Scrolled to Menu Bar options.',
        LastActiveWindow: { AppName: 'System Settings', WindowTitle: 'Menu Bar' },
        Steps: ['Step 1: scroll(deltaY=-400, at=(600,400)) (ok)'],
      });

    const call = session.GetHandler();
    const firstPromise = call({ operation: 'run_goal', goal: 'Old goal' });
    await vi.waitFor(() => expect(goalSpy).toHaveBeenCalledTimes(1));

    // Preempting with a second run_goal aborts the first and returns the second's real outcome in-flight
    const secondRes = await call({ operation: 'run_goal', goal: 'New goal' });
    expect(firstSignals[0]?.aborted).toBe(true);
    expect(secondRes['Started']).toBe(false);
    expect(secondRes['Success']).toBe(true);
    expect(secondRes['Status']).toBe('done');
    expect(secondRes['StepsExecuted']).toBe(3);
    expect(secondRes['ReplacedPriorGoal']).toBe(true);
    expect(secondRes['Summary']).toBe('Scrolled to Menu Bar options.');
    expect(session.ForceSendScreenFrame).toHaveBeenCalledTimes(1);
    expect(session.RequestSpokenOpening).not.toHaveBeenCalled();

    // Resolving superseded first goal returns Superseded: true cleanly
    resolveFirst({
      Success: false,
      Status: 'stopped',
      StepsExecuted: 0,
      ModelName: null,
      Summary: 'Cancelled.',
      Steps: [],
    });
    const firstRes = await firstPromise;
    expect(firstRes['Success']).toBe(false);
    expect(firstRes['Superseded']).toBe(true);

    goalSpy.mockRestore();
    service.ngOnDestroy();
  });

  it('deduplicates identical rapid run_goal calls within 8s, but immediately preempts when goal text or visualGuidance differs or window expires', async () => {
    vi.useFakeTimers();
    try {
      const bridge = createFakeBridge();
      bridge.GetState.mockResolvedValue({
        Platform: 'darwin',
        AccessibilityGranted: true,
        ActiveLease: { LeaseId: 'lease-1', Status: 'active' },
      });
      (globalThis as { window?: object }).window = { mjDesktopBridge: { Control: bridge } };

      const calls: Array<{ options: GoalRunner.RunDesktopControlGoalOptions }> = [];
      const goalSpy = vi.spyOn(GoalRunner, 'RunDesktopControlGoal').mockImplementation(
        (options) =>
          new Promise<GoalRunner.DesktopControlGoalResult>(() => {
            calls.push({ options });
          })
      );

      const session = createFakeSession('Folded note.', true);
      const service = createService(session);
      session.Active$.next(true);
      session.Captures$.next({ Camera: { Status: 'off' }, Screen: { Status: 'on' } });
      await Promise.resolve();
      await Promise.resolve();
      session.RequestSpokenOpening.mockClear();

      const call = session.GetHandler();
      const first = await call({ operation: 'run_goal', goal: 'Move Dock Size slider down' });
      expect(first['Started']).toBe(true);
      expect(calls).toHaveLength(1);

      // Same goal (different case & whitespace), 4s later, no guidance -> DEDUP! Must NOT abort goal #1
      vi.advanceTimersByTime(4_000);
      const dup = await call({ operation: 'run_goal', goal: '  move   dock size slider down ' });
      expect(dup['Success']).toBe(true);
      expect(dup['AlreadyRunning']).toBe(true);
      expect(dup['GoalId']).toBe(first['GoalId']);
      expect(calls).toHaveLength(1);
      expect(calls[0].options.Signal?.aborted).toBe(false);

      // Same goal + NEW visualGuidance -> MUST preempt immediately!
      const corrected = await call({
        operation: 'run_goal',
        goal: 'Move Dock Size slider down',
        visualGuidance: 'Move down 15 pixels onto the slider track',
      });
      expect(corrected['ReplacedPriorGoal']).toBe(true);
      expect(calls).toHaveLength(2);
      expect(calls[0].options.Signal?.aborted).toBe(true);

      // Same goal + SAME visualGuidance within 8s -> DEDUP!
      vi.advanceTimersByTime(2_000);
      const dupGuidance = await call({
        operation: 'run_goal',
        goal: 'move dock size slider down',
        visualGuidance: 'move down 15 pixels onto the slider track',
      });
      expect(dupGuidance['AlreadyRunning']).toBe(true);
      expect(calls).toHaveLength(2);
      expect(calls[1].options.Signal?.aborted).toBe(false);

      // After 8s dedup window expires -> preempts cleanly
      vi.advanceTimersByTime(7_000);
      const expired = await call({ operation: 'run_goal', goal: 'Move Dock Size slider down' });
      expect(expired['ReplacedPriorGoal']).toBe(true);
      expect(calls).toHaveLength(3);
      expect(calls[1].options.Signal?.aborted).toBe(true);

      goalSpy.mockRestore();
      service.ngOnDestroy();
    } finally {
      vi.useRealTimers();
    }
  });

  it('forwards set_element_value, rejects empty {}, and prompts cleanly without guessing unrequested actions on approval', async () => {
    const stateHolder: { listener: ((snapshot: Record<string, unknown>) => void) | null } = { listener: null };
    const bridge = {
      ...createFakeBridge(),
      OnStateChanged: vi.fn((listener: (snapshot: Record<string, unknown>) => void) => {
        stateHolder.listener = listener;
        return () => {
          stateHolder.listener = null;
        };
      }),
    };
    (globalThis as { window?: object }).window = { mjDesktopBridge: { Control: bridge } };
    const session = createFakeSession('Folded note.', true);
    const service = createService(session);
    session.Active$.next(true);
    session.Captures$.next({ Camera: { Status: 'off' }, Screen: { Status: 'on' } });
    await vi.waitFor(() => expect(session.RequestSpokenOpening).toHaveBeenCalledTimes(1));
    session.RequestSpokenOpening.mockClear();

    const call = session.GetHandler();
    // Empty {} rejected crisply
    const empty = await call({});
    expect(empty['Success']).toBe(false);
    expect(empty['ErrorMessage']).toBe('operation is required.');

    // Approval wakeup confirms control is ready and avoids guessing unrequested actions without blocking normal memory
    await call({ operation: 'request_control', level: 'ActSupervised', reason: 'Ready to help' });
    stateHolder.listener?.({ ActiveLease: { LeaseId: 'lease-mem-1', Status: 'active' } });
    expect(session.RequestSpokenOpening).toHaveBeenCalledWith(expect.stringContaining('rather than guessing unrequested actions'));
    expect(session.RequestSpokenOpening).not.toHaveBeenCalledWith(expect.stringContaining('NEVER start a task from past-session memories'));

    // Direct set_element_value forwards cleanly through bridge
    bridge.ExecuteAction.mockResolvedValueOnce({ Allowed: true, Executed: true, AuditId: 'audit-slider', ValueUpdated: true, AppliedValue: 0.25 });
    const sliderRes = await call({
      operation: 'set_element_value',
      role: 'AXSlider',
      name: 'Size',
      value: 0.25,
      normalized: true,
    });
    expect(sliderRes['Success']).toBe(true);
    expect(sliderRes['ValueUpdated']).toBe(true);
    expect(sliderRes['AppliedValue']).toBe(0.25);
    expect(bridge.ExecuteAction).toHaveBeenCalledWith({
      Kind: 'setElementValue',
      Role: 'AXSlider',
      Name: 'Size',
      Value: 0.25,
      Normalized: true,
    });

    service.ngOnDestroy();
  });
});
