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
});
