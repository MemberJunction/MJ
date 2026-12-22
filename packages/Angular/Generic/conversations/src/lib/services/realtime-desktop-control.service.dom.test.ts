import { afterEach, describe, expect, it, vi } from 'vitest';
import { TestBed } from '@angular/core/testing';
import { BehaviorSubject } from 'rxjs';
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
  RegisterAppClientTools: ReturnType<typeof vi.fn>;
  UnregisterAppClientTools: ReturnType<typeof vi.fn>;
  SendContextNote: ReturnType<typeof vi.fn>;
  RequestSpokenOpening: ReturnType<typeof vi.fn>;
  StopScreenShare: ReturnType<typeof vi.fn>;
  GetHandler: () => (params: Record<string, unknown>) => Promise<Record<string, unknown>>;
}

function createFakeSession(desktopControlNoteTemplate: string | null = null): FakeSessionHarness {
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
    RegisterAppClientTools: register,
    UnregisterAppClientTools: vi.fn(),
    SendContextNote: vi.fn(),
    RequestSpokenOpening: vi.fn(() => true),
    StopScreenShare: vi.fn(),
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
    const listenerRef: { fn: ((snapshot: Record<string, unknown>) => void) | null } = { fn: null };
    const bridge = {
      ...createFakeBridge(),
      OnStateChanged: vi.fn((listener: (snapshot: Record<string, unknown>) => void) => {
        listenerRef.fn = listener;
        return () => {
          listenerRef.fn = null;
        };
      }),
    };
    (globalThis as { window?: object }).window = { mjDesktopBridge: { Control: bridge } };
    const session = createFakeSession();
    const service = createService(session);

    session.Active$.next(true);
    session.Captures$.next({ Camera: { Status: 'off' }, Screen: { Status: 'on' } });
    await Promise.resolve();
    await Promise.resolve();
    expect(session.RequestSpokenOpening).toHaveBeenCalledTimes(1);
    session.RequestSpokenOpening.mockClear();
    const call = session.GetHandler();

    // Agent calls request_control -> transitions UI state to 'pending'
    await call({ operation: 'request_control', level: 'ActSupervised', reason: 'Open Displays' });
    expect(session.RequestSpokenOpening).not.toHaveBeenCalled();

    // User clicks Allow -> bridge emits active lease
    listenerRef.fn?.({ ActiveLease: { LeaseId: 'lease-approved-1', Status: 'active' } });
    expect(session.RequestSpokenOpening).toHaveBeenCalledTimes(1);
    expect(session.RequestSpokenOpening).toHaveBeenCalledWith(expect.stringContaining('run_goal'));

    // Duplicate pending -> active for the same LeaseId does NOT re-fire
    listenerRef.fn?.({ PendingLease: { LeaseId: 'lease-approved-1', Status: 'pending' } });
    listenerRef.fn?.({ ActiveLease: { LeaseId: 'lease-approved-1', Status: 'active' } });
    expect(session.RequestSpokenOpening).toHaveBeenCalledTimes(1);

    // New lease approved with a new LeaseId DOES notify
    listenerRef.fn?.({ PendingLease: { LeaseId: 'lease-approved-2', Status: 'pending' } });
    listenerRef.fn?.({ ActiveLease: { LeaseId: 'lease-approved-2', Status: 'active' } });
    expect(session.RequestSpokenOpening).toHaveBeenCalledTimes(2);

    // Denial notifies gracefully so the agent can respond instead of hanging
    listenerRef.fn?.({ PendingLease: { LeaseId: 'lease-denied-1', Status: 'pending' } });
    listenerRef.fn?.({ PendingLease: { LeaseId: 'lease-denied-1', Status: 'denied' } });
    expect(session.RequestSpokenOpening).toHaveBeenCalledTimes(3);
    expect(session.RequestSpokenOpening).toHaveBeenLastCalledWith(expect.stringContaining('declined desktop control'));

    // Ending session resets dedupe tracking
    session.Active$.next(false);
    session.Active$.next(true);
    session.Captures$.next({ Camera: { Status: 'off' }, Screen: { Status: 'on' } });
    listenerRef.fn?.({ PendingLease: { LeaseId: 'lease-approved-2', Status: 'pending' } });
    listenerRef.fn?.({ ActiveLease: { LeaseId: 'lease-approved-2', Status: 'active' } });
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
    await Promise.resolve();
    await Promise.resolve();
    expect(session.RequestSpokenOpening).toHaveBeenCalledTimes(1);
    session.RequestSpokenOpening.mockClear();
    const call = session.GetHandler();

    const res = await call({ operation: 'stop_screen_share' });
    expect(res['Success']).toBe(true);
    expect(res['ScreenShareActive']).toBe(false);
    expect(bridge.Stop).toHaveBeenCalledWith('screen-share-stopped');
    expect(session.StopScreenShare).toHaveBeenCalledTimes(1);

    service.ngOnDestroy();
  });

  it('wakes the live session when screen share starts and avoids double-firing when lease is already active from picker', async () => {
    const listenerRef: { fn: ((snapshot: Record<string, unknown>) => void) | null } = { fn: null };
    const bridge = {
      ...createFakeBridge(),
      GetState: vi.fn(async () => ({
        Platform: 'darwin',
        AccessibilityGranted: true,
        ActiveLease: { LeaseId: 'lease-picker-1', Status: 'active' },
      })),
      OnStateChanged: vi.fn((listener: (snapshot: Record<string, unknown>) => void) => {
        listenerRef.fn = listener;
        return () => {
          listenerRef.fn = null;
        };
      }),
    };
    (globalThis as { window?: object }).window = { mjDesktopBridge: { Control: bridge } };
    const session = createFakeSession();
    const service = createService(session);

    session.Active$.next(true);
    session.Captures$.next({ Camera: { Status: 'off' }, Screen: { Status: 'on' } });
    await Promise.resolve();
    await Promise.resolve();

    expect(session.RequestSpokenOpening).toHaveBeenCalledTimes(1);
    expect(session.RequestSpokenOpening).toHaveBeenCalledWith(expect.stringContaining('Screen sharing is now active'));

    // A subsequent pending -> active echo for the exact same picker LeaseId must NOT double-fire
    listenerRef.fn?.({ PendingLease: { LeaseId: 'lease-picker-1', Status: 'pending' } });
    listenerRef.fn?.({ ActiveLease: { LeaseId: 'lease-picker-1', Status: 'active' } });
    expect(session.RequestSpokenOpening).toHaveBeenCalledTimes(1);

    service.ngOnDestroy();
  });

  it('deduplicates concurrent and already-pending request_control calls with AlreadyPending: true', async () => {
    const bridge = {
      ...createFakeBridge(),
      GetState: vi.fn(async () => ({
        Platform: 'darwin',
        AccessibilityGranted: true,
        PendingLease: { LeaseId: 'lease-pending-1', Status: 'pending' },
      })),
    };
    (globalThis as { window?: object }).window = { mjDesktopBridge: { Control: bridge } };
    const session = createFakeSession();
    const service = createService(session);

    session.Active$.next(true);
    const call = session.GetHandler();

    // Two overlapping calls in the same tick -> second short-circuits synchronously
    const [first, second] = await Promise.all([
      call({ operation: 'request_control', reason: 'First' }),
      call({ operation: 'request_control', reason: 'Second' }),
    ]);
    expect(first['Success']).toBe(true);
    expect(first['AlreadyPending']).toBe(true);
    expect(second['Success']).toBe(true);
    expect(second['AlreadyPending']).toBe(true);
    expect(bridge.RequestLease).not.toHaveBeenCalled();

    service.ngOnDestroy();
  });
});
