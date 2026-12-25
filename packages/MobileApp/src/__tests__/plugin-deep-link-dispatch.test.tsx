/**
 * @fileoverview Integration tests for cold-start, warm-start, deferred-until-session-ready,
 * and `+native-intent` plugin deep-link dispatch (F-6).
 */

import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

const routerPushSpy = vi.hoisted(() => vi.fn());
const mjMockState = vi.hoisted(() => ({
    status: 'loading' as 'loading' | 'no-token' | 'ready' | 'error',
    enabledModules: undefined as readonly string[] | undefined,
}));
const linkingListeners = vi.hoisted(() => [] as Array<(event: { url: string }) => void>);
const hookRuntime = vi.hoisted(() => ({
    slots: [] as unknown[],
    cursor: 0,
    pendingEffects: [] as Array<() => void>,
    cleanups: [] as Array<() => void>,
    reset() {
        for (const c of this.cleanups) c();
        this.slots = [];
        this.cursor = 0;
        this.pendingEffects = [];
        this.cleanups = [];
    },
}));

vi.mock('react-native-svg', () => ({
    default: 'Svg',
    Svg: 'Svg',
    Circle: 'Circle',
    Path: 'Path',
    Polyline: 'Polyline',
    Rect: 'Rect',
}));

vi.mock('expo-router', () => ({
    router: { push: routerPushSpy, replace: vi.fn(), back: vi.fn(), navigate: vi.fn() },
    useRouter: () => ({ push: routerPushSpy, replace: vi.fn(), back: vi.fn(), navigate: vi.fn() }),
    useLocalSearchParams: () => ({}),
}));

vi.mock('@/providers/mj-provider', () => ({
    useMJ: () => ({
        status: mjMockState.status,
        stampedBrand: {
            Capabilities: {
                EnabledModules: mjMockState.enabledModules,
            },
        },
    }),
}));

vi.mock('react', async (importOriginal) => {
    const actual = await importOriginal<typeof import('react')>();
    return {
        ...actual,
        useRef<T>(initial: T) {
            const idx = hookRuntime.cursor++;
            if (!(idx in hookRuntime.slots)) {
                hookRuntime.slots[idx] = { current: initial };
            }
            return hookRuntime.slots[idx] as { current: T };
        },
        useCallback<T extends (...args: never[]) => unknown>(fn: T) {
            return fn;
        },
        useEffect(effect: () => void | (() => void), deps?: readonly unknown[]) {
            const idx = hookRuntime.cursor++;
            const prev = hookRuntime.slots[idx] as { deps?: readonly unknown[]; cleanup?: () => void } | undefined;
            const changed =
                !prev ||
                !deps ||
                !prev.deps ||
                deps.length !== prev.deps.length ||
                deps.some((d, i) => !Object.is(d, prev.deps![i]));
            if (changed) {
                hookRuntime.pendingEffects.push(() => {
                    prev?.cleanup?.();
                    const cleanup = effect();
                    const entry = { deps, cleanup: typeof cleanup === 'function' ? cleanup : undefined };
                    hookRuntime.slots[idx] = entry;
                    if (entry.cleanup) hookRuntime.cleanups.push(entry.cleanup);
                });
            }
        },
    };
});

import { Linking } from 'react-native';
import { LoadMJApprovalsMobilePlugin } from '@/host/plugins/MJApprovalsMobilePlugin';
import { LoadMJInboxMobilePlugin } from '@/host/plugins/MJInboxMobilePlugin';
import {
    BIZAPPS_EVENTS_MODULE_KEY,
    LoadReferenceEventsMobilePlugin,
} from '@/host/plugins/ReferenceEventsMobilePlugin';
import { UsePluginDeepLinks } from '@/navigation/plugin-deep-link-dispatcher';

function runHookRender() {
    hookRuntime.cursor = 0;
    UsePluginDeepLinks();
    const effects = hookRuntime.pendingEffects.splice(0);
    for (const run of effects) run();
}

beforeAll(() => {
    LoadMJInboxMobilePlugin();
    LoadMJApprovalsMobilePlugin();
    LoadReferenceEventsMobilePlugin();
});

beforeEach(() => {
    hookRuntime.reset();
    routerPushSpy.mockReset();
    linkingListeners.length = 0;
    mjMockState.status = 'loading';
    mjMockState.enabledModules = undefined;
    vi.mocked(Linking.getInitialURL).mockResolvedValue(null);
    vi.mocked(Linking.addEventListener).mockImplementation(((_event: string, cb: (e: { url: string }) => void) => {
        linkingListeners.push(cb);
        return {
            remove: () => {
                const idx = linkingListeners.indexOf(cb);
                if (idx >= 0) linkingListeners.splice(idx, 1);
            },
        };
    }) as typeof Linking.addEventListener);
});

describe('Plugin deep-link runtime dispatcher (F-6)', () => {
    it('defers cold-start plugin URL until MJ session becomes ready, then dispatches to real entity route', async () => {
        vi.mocked(Linking.getInitialURL).mockResolvedValue('memberjunction://approval/req-777');
        mjMockState.status = 'loading';

        runHookRender();
        await Promise.resolve();
        // Must NOT navigate while still booting/unauthenticated
        expect(routerPushSpy).not.toHaveBeenCalled();

        // Once session becomes ready, queued deep link flushes immediately to real MJ: AI Agent Requests entity
        mjMockState.status = 'ready';
        runHookRender();
        expect(routerPushSpy).toHaveBeenCalledWith({
            pathname: '/explorer/record/[id]',
            params: { id: 'req-777', entity: 'MJ: AI Agent Requests' },
        });
    });

    it('dispatches warm-start inbox/:threadKey URLs and enforces enabledModules gating for BizAppsEvents', async () => {
        mjMockState.status = 'ready';
        mjMockState.enabledModules = undefined; // Companion defaults (BizAppsEvents disabled)
        runHookRender();
        await Promise.resolve();

        // Warm-start inbox deep link dispatches immediately
        linkingListeners[0]?.({ url: 'memberjunction://inbox/notif-88' });
        expect(routerPushSpy).toHaveBeenCalledWith({
            pathname: '/inbox',
            params: { threadKey: 'notif-88' },
        });

        routerPushSpy.mockReset();
        // BizAppsEvents deep link is IGNORED when BizAppsEvents is not enabled
        linkingListeners[0]?.({ url: 'morecheese://events/session/icf-keynote-01' });
        expect(routerPushSpy).not.toHaveBeenCalled();

        // Enable BizAppsEvents -> deep link dispatches cleanly
        mjMockState.enabledModules = [BIZAPPS_EVENTS_MODULE_KEY];
        runHookRender();
        linkingListeners[0]?.({ url: 'morecheese://events/session/icf-keynote-01' });
        expect(routerPushSpy).toHaveBeenCalledWith({
            pathname: '/plugin/[slug]',
            params: { slug: 'events-agenda', sessionId: 'icf-keynote-01' },
        });
    });
});
