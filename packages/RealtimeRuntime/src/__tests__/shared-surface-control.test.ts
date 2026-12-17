import { BoundSurfaceHost } from '../session/bound-surface-host';
import { BehaviorSubject } from 'rxjs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { SessionVideoSource } from '../session/capture-capabilities';
import { AppClientToolRegistry, type AppClientToolRegistration } from '../session/app-client-tool-registry';
import { REALTIME_CAPTURE_SOURCE_IDS, type RealtimeCaptureStates } from '../session/realtime-captures';
import {
    RealtimeSharedSurfaceControl, type SharedSurfaceControlHost, type SharedSurfaceControlState,
    type SharedSurfaceController, type SharedSurfaceTarget,
} from '../session/shared-surface-control';
import { stream } from './capture-test-helpers';

const tool = 'ControlSharedSurface';
const request = { operation: 'inspect' };
const source: SessionVideoSource = {
    SourceID: REALTIME_CAPTURE_SOURCE_IDS.screen, Label: 'Shared screen', Enabled: true, Active: true, FramesSent: 1,
};
const controls = new Set<RealtimeSharedSurfaceControl>();
afterEach(() => {
    for (const control of controls) control.Dispose();
    controls.clear();
});

function setup(scope: 'tab' | 'window' | 'screen' = 'tab', supported = true) {
    const registry = new AppClientToolRegistry();
    const captures: RealtimeCaptureStates = {
        Camera: { Status: 'off' }, Screen: { Status: 'on', Surface: scope, Stream: stream('original') },
    };
    const session = {
        ActiveToolPolicy: 'full' as 'full' | 'read-only',
        Active$: new BehaviorSubject(true),
        Captures$: new BehaviorSubject(captures),
        VideoSources$: new BehaviorSubject<readonly SessionVideoSource[]>([source]),
        CurrentAgentSessionId: 'first',
        RegisterAppClientTools: vi.fn((tools: readonly AppClientToolRegistration[], owner = '') => registry.Register(owner, tools)),
        UnregisterAppClientTools: vi.fn((owner: string) => registry.Unregister(owner)),
        SendContextNote: vi.fn(),
    };
    const Execute = vi.fn<SharedSurfaceController['Execute']>(() => ({ Success: true }));
    const target: SharedSurfaceTarget = {
        Scope: scope, Label: 'Fake ' + scope, Instructions: 'Inspect the fake ' + scope,
        IsCurrent: vi.fn(() => true),
        CreateController: vi.fn((_signal: AbortSignal) => ({ Execute })),
    };
    const Bind = vi.fn<SharedSurfaceControlHost['Bind']>(() => supported ? target : null);
    const control = new RealtimeSharedSurfaceControl(session, { Bind, UnavailableMessage: () => 'Unavailable' });
    controls.add(control);
    const states: SharedSurfaceControlState[] = [];
    const complete = vi.fn();
    control.State$.subscribe({ next: state => states.push(state), complete });
    const allow = () => {
        expect(control.Allow()).toBe(true);
        const registration = registry.Find(tool);
        if (!registration) throw new Error('Grant did not register control');
        return registration.Handler;
    };
    return { session, registry, captures, Execute, target, Bind, control, state: () => states.at(-1), complete, allow };
}

describe('RealtimeSharedSurfaceControl', () => {
    it('will not grant or keep control under a read-only session policy', async () => {
        const { session, control, allow, Execute, registry } = setup();
        const handler = allow();
        session.ActiveToolPolicy = 'read-only';
        expect(await handler(request)).toMatchObject({ Success: false });
        expect(Execute).not.toHaveBeenCalled();
        expect(control.Allow()).toBe(false);
        expect(registry.Find(tool)).toBeUndefined();
    });

    it('binds bridge calls to the original opaque identity and abort signal', async () => {
        const identity = Symbol('picker selection');
        const execute = vi.fn(async () => ({ Success: true }));
        const host = new BoundSurfaceHost({
            Resolve: () => ({ Identity: identity, Scope: 'window' }),
            IsCurrent: selected => selected === identity,
            Execute: execute,
        });
        const binding = new AbortController();
        const grant = new AbortController();
        const target = host.Bind({ Status: 'on', Surface: 'window' }, vi.fn(), binding.signal);
        const controller = target?.CreateController(grant.signal);
        await controller?.Execute({ operation: 'inspect' });
        expect(execute).toHaveBeenCalledWith(identity, grant.signal, request);
        binding.abort();
        expect(await controller?.Execute({ operation: 'inspect' })).toEqual({ Success: false });
        expect(execute).toHaveBeenCalledOnce();
    });

    it('offers no grant action and exposes exactly one controller per explicit grant', async () => {
        const f = setup();
        expect(f.state()).toMatchObject({ Available: true, Enabled: false });
        expect(f.registry.Names()).toEqual([]);
        expect(f.target.CreateController).not.toHaveBeenCalled();
        const handler = f.allow();
        f.session.Captures$.next({ ...f.captures, Screen: { ...f.captures.Screen } });
        f.session.VideoSources$.next([{ ...source, FramesSent: 2 }]);
        expect(f.allow()).toBe(handler);
        expect(f.registry.Names()).toEqual([tool]);
        expect(f.registry.Find(tool)).toMatchObject({ Description: f.target.Instructions, IncludeInSurfaceSnapshot: true });
        expect(f.session.RegisterAppClientTools).toHaveBeenCalledTimes(1);
        expect(f.Bind).toHaveBeenCalledTimes(1);
        expect(await handler(request)).toEqual({ Success: true });
        expect(f.Execute).toHaveBeenCalledWith(request);
        f.control.Revoke();
        f.control.Revoke();
        expect(f.session.UnregisterAppClientTools).toHaveBeenCalledTimes(1);
        expect(f.registry.Names()).toEqual([]);
        expect(await handler({ operation: 'allow' })).toMatchObject({ Success: false });
        expect(f.state()).toMatchObject({ Enabled: false });
        const renewed = f.allow();
        expect(f.target.CreateController).toHaveBeenCalledTimes(2);
        expect(await handler(request)).toMatchObject({ Success: false });
        expect(await renewed(request)).toMatchObject({ Success: true });
        expect(f.Execute).toHaveBeenCalledTimes(2);
    });

    it('never exposes a control when the host cannot verify the source', () => {
        const f = setup('tab', false);
        expect(f.control.Allow()).toBe(false);
        expect(f.state()).toMatchObject({ Available: false, Enabled: false });
        expect(f.registry.Names()).toEqual([]);
    });

    it('revokes on share stop and never reuses permission on restart', async () => {
        const f = setup();
        const handler = f.allow();
        f.session.Captures$.next({ ...f.captures, Screen: { Status: 'off' } });
        expect(f.Bind.mock.calls[0][2].aborted).toBe(true);
        expect(f.control.Allow()).toBe(false);
        f.session.Captures$.next(f.captures);
        expect(f.state()).toMatchObject({ Available: true, Enabled: false });
        expect(await handler(request)).toMatchObject({ Success: false });
        expect(f.Execute).not.toHaveBeenCalled();
    });

    it('binds the replacement stream and ignores a late event from the retired listener', async () => {
        const f = setup();
        const old = f.allow();
        const [, invalidate, signal] = f.Bind.mock.calls[0];
        f.session.Captures$.next({ ...f.captures, Screen: { ...f.captures.Screen, Stream: stream('new') } });
        expect(signal.aborted).toBe(true);
        expect(f.registry.Names()).toEqual([]);
        const current = f.allow();
        invalidate();
        expect(await old(request)).toMatchObject({ Success: false });
        expect(await current(request)).toMatchObject({ Success: true });
    });

    it('revokes on a host identity event even when the stream object survives', async () => {
        const f = setup();
        const handler = f.allow();
        f.Bind.mock.calls[0][1]();
        expect(f.registry.Names()).toEqual([]);
        expect(await handler(request)).toMatchObject({ Success: false });
        expect(f.Execute).not.toHaveBeenCalled();
        f.allow();
        f.session.Captures$.next({ ...f.captures, Screen: { ...f.captures.Screen, Surface: 'window' } });
        expect(f.registry.Names()).toEqual([]);
    });

    it('checks identity again at dispatch without waiting for a listener', async () => {
        const f = setup();
        const handler = f.allow();
        vi.mocked(f.target.IsCurrent).mockReturnValue(false);
        expect(await handler(request)).toMatchObject({ Success: false });
        expect(f.control.Allow()).toBe(false);
        expect(f.registry.Names()).toEqual([]);
        expect(f.Execute).not.toHaveBeenCalled();
    });

    it.each([{ Active: false }, { Enabled: false }, { SourceID: REALTIME_CAPTURE_SOURCE_IDS.camera }])(
        'needs the actual active, enabled shared source, losing it revokes access (%o)', async change => {
            const f = setup();
            const handler = f.allow();
            f.session.VideoSources$.next([{ ...source, ...change }]);
            expect(f.control.Allow()).toBe(false);
            f.session.VideoSources$.next([source]);
            expect(f.state()).toMatchObject({ Available: true, Enabled: false });
            expect(await handler(request)).toMatchObject({ Success: false });
            expect(f.Execute).not.toHaveBeenCalled();
        },
    );

    it('revokes on a stall, stays revoked after recovery and never sends a note per frame', async () => {
        const f = setup();
        const previous = f.allow();
        f.session.VideoSources$.next([{ ...source, Delivery: 'transmitting', FramesSent: 2 }]);
        f.session.VideoSources$.next([{ ...source, Delivery: 'transmitting', FramesSent: 3 }]);
        expect(f.session.SendContextNote).toHaveBeenCalledOnce();
        f.session.VideoSources$.next([{ ...source, Delivery: 'stalled', FramesSent: 3 }]);
        expect(f.state()).toMatchObject({ Available: false, Enabled: false });
        expect(f.registry.Names()).toEqual([]);
        f.session.VideoSources$.next([{ ...source, Delivery: 'transmitting', FramesSent: 4 }]);
        expect(f.state()).toMatchObject({ Available: true, Enabled: false });
        expect(await previous(request)).toMatchObject({ Success: false });
        expect(f.Execute).not.toHaveBeenCalled();
        expect(f.session.SendContextNote).toHaveBeenCalledTimes(2);
    });

    it('never transfers a grant to a different call or past hangup', async () => {
        const f = setup();
        const first = f.allow();
        f.session.CurrentAgentSessionId = 'next';
        expect(await first(request)).toMatchObject({ Success: false });
        f.session.VideoSources$.next([source]);
        expect(f.registry.Names()).toEqual([]);
        const next = f.allow();
        f.session.Active$.next(false);
        expect(f.control.Allow()).toBe(false);
        expect(await next(request)).toMatchObject({ Success: false });
        expect(f.Execute).not.toHaveBeenCalled();
    });

    it('aborts in-flight work and suppresses a late result even after re-grant', async () => {
        const f = setup();
        const handler = f.allow();
        const signal = vi.mocked(f.target.CreateController).mock.calls[0][0];
        f.Execute.mockImplementationOnce(() => new Promise(resolve => {
            signal.addEventListener('abort', () => resolve({ Success: true, Data: { Controls: [], Total: 0, NextOffset: null } }));
        }));
        const pending = handler(request);
        expect(f.Execute).toHaveBeenCalledOnce();
        f.control.Revoke();
        expect(signal.aborted).toBe(true);
        f.allow();
        expect(await pending).toEqual({ Success: false, ErrorMessage: expect.any(String) });
    });

    it('serializes input, rechecks identity on completion and refuses queued work', async () => {
        const f = setup();
        const handler = f.allow();
        const barrier = Promise.withResolvers<{ Success: boolean }>();
        f.Execute.mockReturnValueOnce(barrier.promise);
        const first = handler(request);
        const next = handler({ operation: 'click', target: 'opaque' });
        expect(f.Execute).toHaveBeenCalledOnce();
        vi.mocked(f.target.IsCurrent).mockReturnValue(false);
        barrier.resolve({ Success: true });
        expect(await first).toMatchObject({ Success: false });
        expect(await next).toMatchObject({ Success: false });
        expect(f.Execute).toHaveBeenCalledOnce();
        expect(f.registry.Names()).toEqual([]);
    });

    it('rejects extra authority, redacts failures and audits only operation and outcome', async () => {
        const f = setup();
        const audit = vi.fn();
        f.control.Audit$.subscribe(audit);
        const handler = f.allow();
        expect(await handler({ operation: 'inspect', selector: '#sensitive' })).toMatchObject({ Success: false });
        expect(f.Execute).not.toHaveBeenCalled();
        f.Execute.mockRejectedValueOnce(new Error('sensitive'));
        const result = await handler({ operation: 'type', text: 'sensitive', target: 'sensitive' });
        expect(JSON.stringify([result, audit.mock.calls])).not.toContain('sensitive');
        expect(audit).toHaveBeenCalledWith({ Operation: 'type', Outcome: 'failed' });
    });

    it('disposes listeners and grants permanently', async () => {
        const f = setup();
        const handler = f.allow();
        f.control.Dispose();
        controls.delete(f.control);
        expect(f.complete).toHaveBeenCalledOnce();
        expect(f.Bind.mock.calls[0][2].aborted).toBe(true);
        expect(f.registry.Names()).toEqual([]);
        f.session.Captures$.next(f.captures);
        expect(f.control.Allow()).toBe(false);
        expect(await handler(request)).toMatchObject({ Success: false });
        expect(f.Execute).not.toHaveBeenCalled();
    });

    it('rejects a broader host target than the user shared', () => {
        const f = setup('screen');
        f.session.Captures$.next({ ...f.captures, Screen: { ...f.captures.Screen, Surface: 'tab' } });
        expect(f.control.Allow()).toBe(false);
        expect(f.registry.Names()).toEqual([]);
        expect(f.Bind.mock.calls.at(-1)?.[2].aborted).toBe(true);
    });

    it.each(['window', 'screen'] as const)('binds only the fake %s selected by the host', async scope => {
        const f = setup(scope);
        expect(f.Bind.mock.calls[0][0]).toBe(f.captures.Screen);
        expect(f.state()).toMatchObject({ Scope: scope, Label: f.target.Label, Enabled: false });
        expect(await f.allow()(request)).toMatchObject({ Success: true });
        expect(f.Execute).toHaveBeenCalledWith(request);
    });
});
