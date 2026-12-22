import { afterEach, describe, expect, it, vi } from 'vitest';
import { TestBed } from '@angular/core/testing';
import { BehaviorSubject, Subject } from 'rxjs';
import { ActiveTasksService } from './active-tasks.service';
import { ConversationsRuntimeBootstrap } from './conversations-runtime-bootstrap.service';
import { RealtimeSessionService } from './realtime-session.service';

describe('ConversationsRuntimeBootstrap EndVoiceCall tool', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('registers EndVoiceCall on active voice sessions, waits for goodbye audio drain, then ends the call', async () => {
    vi.useFakeTimers();
    const registered: {
      tool: { Name: string; IncludeInSurfaceSnapshot?: boolean; Handler: (p?: Record<string, unknown>) => Record<string, unknown> } | null;
    } = { tool: null };
    const active$ = new BehaviorSubject(false);
    const connectionState$ = new BehaviorSubject<string>('listening');
    const endSession = vi.fn(async () => undefined);
    const unregister = vi.fn();
    const register = vi.fn((tools: ReadonlyArray<{ Name: string; IncludeInSurfaceSnapshot?: boolean; Handler: (p?: Record<string, unknown>) => Record<string, unknown> }>) => {
      registered.tool = tools[0] ?? null;
    });

    TestBed.resetTestingModule();
    TestBed.configureTestingModule({
      providers: [
        ConversationsRuntimeBootstrap,
        { provide: ActiveTasksService, useValue: { removeByAgentRunId: vi.fn() } },
        {
          provide: RealtimeSessionService,
          useValue: {
            Active$: active$.asObservable(),
            ConnectionState$: connectionState$.asObservable(),
            SessionStarted$: new Subject().asObservable(),
            ActiveChannels$: new BehaviorSubject([]).asObservable(),
            SessionEnded$: new Subject().asObservable(),
            RegisterAppClientTools: register,
            UnregisterAppClientTools: unregister,
            EndRealtimeSession: endSession,
          },
        },
      ],
    });
    TestBed.inject(ConversationsRuntimeBootstrap);

    active$.next(true);
    expect(register).toHaveBeenCalledTimes(1);
    expect(registered.tool?.Name).toBe('EndVoiceCall');
    expect(registered.tool?.IncludeInSurfaceSnapshot).toBe(true);

    const res = registered.tool!.Handler(undefined);
    expect(res['Success']).toBe(true);
    expect(res['EndingCall']).toBe(true);
    expect(endSession).not.toHaveBeenCalled();

    // Agent speaks goodbye, then returns to listening -> hangs up after short drain grace
    connectionState$.next('speaking');
    await vi.advanceTimersByTimeAsync(200);
    expect(endSession).not.toHaveBeenCalled();

    connectionState$.next('listening');
    await vi.advanceTimersByTimeAsync(400);
    expect(endSession).toHaveBeenCalledWith('explicit');

    // Unregisters on session end
    active$.next(false);
    expect(unregister).toHaveBeenCalledWith('realtime.voice-call');
  });
});
