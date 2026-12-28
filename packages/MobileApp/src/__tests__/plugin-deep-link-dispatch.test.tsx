/**
 * @fileoverview Integration tests for single-owner plugin deep-link dispatch running
 * `app/+native-intent.tsx` (`redirectSystemPath`), `UsePluginDeepLinks`, and post-login
 * routing together so every warm-start, cold-start, and auth-interrupted deep link
 * results in EXACTLY ONE navigation (F-7 + F-4).
 */

import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

const routerPushSpy = vi.hoisted(() => vi.fn());
const routerReplaceSpy = vi.hoisted(() => vi.fn());
const mjMockState = vi.hoisted(() => ({
    status: 'loading' as 'loading' | 'no-token' | 'ready' | 'error',
    enabledModules: undefined as readonly string[] | undefined,
    tabs: undefined as readonly string[] | undefined,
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

vi.mock('expo-constants', () => ({
    default: {
        get expoConfig() {
            return {
                extra: {
                    mjBrand: {
                        slug: 'mj-test',
                        displayName: 'MJ Test',
                        capabilities: {
                            enabledModules: mjMockState.enabledModules,
                            tabs: mjMockState.tabs,
                        },
                    },
                },
            };
        },
    },
}));

vi.mock('@/host/registry', () => ({
    LoadHostedMobileResources: () => {
        /* plugins registered in beforeAll */
    },
}));

vi.mock('expo-router', () => ({
    router: { push: routerPushSpy, replace: routerReplaceSpy, back: vi.fn(), navigate: vi.fn() },
    useRouter: () => ({ push: routerPushSpy, replace: routerReplaceSpy, back: vi.fn(), navigate: vi.fn() }),
    useLocalSearchParams: () => ({}),
}));

vi.mock('@/providers/mj-provider', () => ({
    useMJ: () => ({
        status: mjMockState.status,
        stampedBrand: {
            Capabilities: {
                EnabledModules: mjMockState.enabledModules,
                Tabs: mjMockState.tabs,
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
import { MobileModulePluginRegistry } from '@/host/BaseMobileModulePlugin';
import {
    IsRootStackNavigatorReady,
    RunWhenRootStackReady,
    UsePluginDeepLinks,
    type RootStackNavigationRef,
} from '@/navigation/plugin-deep-link-dispatcher';
import {
    BuildExpoRouterHrefForPluginMatch,
    PluginDeepLinkCoordinator,
} from '@/navigation/plugin-deep-link-matcher';
import { ResolveInitialTabRoute, ResolveShellTabPlan } from '@/navigation/tab-resolver';
import { redirectSystemPath } from '../../app/+native-intent';

function runHookRender() {
    hookRuntime.cursor = 0;
    UsePluginDeepLinks();
    const effects = hookRuntime.pendingEffects.splice(0);
    for (const run of effects) run();
}

/** Mirrors `app/login.tsx`'s post-login effect so tests verify login + hook coordination together. */
function runLoginPostAuthNavigation() {
    const coordinator = PluginDeepLinkCoordinator.Instance;
    coordinator.SetSessionStatus('ready');
    const pendingDeepLink = coordinator.ConsumePendingAuthReplay();
    if (pendingDeepLink) {
        routerReplaceSpy(BuildExpoRouterHrefForPluginMatch(pendingDeepLink));
        return;
    }
    if (coordinator.WasReplayConsumedInCurrentSession()) {
        return;
    }
    const contributedTabs = MobileModulePluginRegistry.Instance.GetContributedTabs(
        mjMockState.enabledModules ?? null,
    );
    const plan = ResolveShellTabPlan({
        BrandTabs: mjMockState.tabs,
        EnabledModules: mjMockState.enabledModules ?? null,
        ContributedTabs: contributedTabs,
    });
    routerReplaceSpy(ResolveInitialTabRoute(plan));
}

beforeAll(() => {
    LoadMJInboxMobilePlugin();
    LoadMJApprovalsMobilePlugin();
    LoadReferenceEventsMobilePlugin();
});

beforeEach(() => {
    hookRuntime.reset();
    PluginDeepLinkCoordinator.Instance.Reset();
    routerPushSpy.mockReset();
    routerReplaceSpy.mockReset();
    linkingListeners.length = 0;
    mjMockState.status = 'loading';
    mjMockState.enabledModules = undefined;
    mjMockState.tabs = undefined;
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

describe('Plugin deep-link single-owner runtime coordination (+native-intent + UsePluginDeepLinks + login) (F-7)', () => {
    it('warm-start while signed in: +native-intent rewrites once and UsePluginDeepLinks does NOT push a second time', async () => {
        mjMockState.status = 'ready';
        runHookRender();
        await Promise.resolve();

        // Simulate OS delivering memberjunction://approval/req-42 to BOTH Expo Router +native-intent AND Linking listener
        const rewritten = redirectSystemPath({ path: 'memberjunction://approval/req-42', initial: false });
        expect(rewritten).toBe('/explorer/record/req-42?entity=MJ%3A%20AI%20Agent%20Requests');

        linkingListeners[0]?.({ url: 'memberjunction://approval/req-42' });

        // Expo Router handles the rewritten path once; hook MUST NOT push or replace a second time!
        expect(routerPushSpy).not.toHaveBeenCalled();
        expect(routerReplaceSpy).not.toHaveBeenCalled();
    });

    it('authenticated cold-start (loading -> ready without /login): +native-intent owns initial route with zero duplicate push', async () => {
        const url = 'memberjunction://approval/req-777';
        vi.mocked(Linking.getInitialURL).mockResolvedValue(url);
        mjMockState.status = 'loading';

        // 1. Expo Router calls +native-intent on cold start to resolve the initial route
        const initialRewritten = redirectSystemPath({ path: url, initial: true });
        expect(initialRewritten).toBe('/explorer/record/req-777?entity=MJ%3A%20AI%20Agent%20Requests');

        // 2. Hook mounts while loading and also observes getInitialURL()
        runHookRender();
        await Promise.resolve();
        expect(routerPushSpy).not.toHaveBeenCalled();
        expect(routerReplaceSpy).not.toHaveBeenCalled();

        // 3. Session restores directly to ready (never entered no-token / login)
        mjMockState.status = 'ready';
        runHookRender();

        // Expo Router is ALREADY on the initial rewritten route -> ZERO extra navigations!
        expect(routerPushSpy).not.toHaveBeenCalled();
        expect(routerReplaceSpy).not.toHaveBeenCalled();
    });

    it('unauthenticated cold-start interrupted by /login: replays ONCE after sign-in and login never overrides target', async () => {
        const url = 'memberjunction://approval/req-999';
        vi.mocked(Linking.getInitialURL).mockResolvedValue(url);
        mjMockState.status = 'loading';

        // 1. +native-intent rewrites cold-start URL
        const rewritten = redirectSystemPath({ path: url, initial: true });
        expect(rewritten).toBe('/explorer/record/req-999?entity=MJ%3A%20AI%20Agent%20Requests');

        runHookRender();
        await Promise.resolve();

        // 2. Boot finds no token -> BootGate redirects to /login
        mjMockState.status = 'no-token';
        runHookRender();
        expect(PluginDeepLinkCoordinator.Instance.HasPendingAuthReplay()).toBe(true);
        expect(routerPushSpy).not.toHaveBeenCalled();
        expect(routerReplaceSpy).not.toHaveBeenCalled();

        // 3. User signs in -> BOTH login effect and UsePluginDeepLinks run for status='ready'
        mjMockState.status = 'ready';
        runLoginPostAuthNavigation();
        runHookRender();

        // Exactly ONE navigation to the interrupted approval target, never overridden by /conversations or /
        expect(routerPushSpy).not.toHaveBeenCalled();
        expect(routerReplaceSpy).toHaveBeenCalledTimes(1);
        expect(routerReplaceSpy).toHaveBeenCalledWith({
            pathname: '/explorer/record/[id]',
            params: { id: 'req-999', entity: 'MJ: AI Agent Requests' },
        });
    });

    it('warm-start while on /login respects enabledModules gating and replays once after sign-in', async () => {
        mjMockState.status = 'no-token';
        mjMockState.enabledModules = undefined; // BizAppsEvents disabled
        runHookRender();
        await Promise.resolve();

        // Disabled BizAppsEvents URL is NOT rewritten and NOT queued
        expect(
            redirectSystemPath({ path: 'morecheese://events/session/icf-keynote-01', initial: false }),
        ).toBe('morecheese://events/session/icf-keynote-01');
        linkingListeners[0]?.({ url: 'morecheese://events/session/icf-keynote-01' });
        expect(PluginDeepLinkCoordinator.Instance.HasPendingAuthReplay()).toBe(false);

        // Enable BizAppsEvents -> link arriving while on /login replays ONCE on sign-in
        mjMockState.enabledModules = [BIZAPPS_EVENTS_MODULE_KEY];
        mjMockState.tabs = ['events-agenda', 'you'];
        runHookRender();

        const rewritten = redirectSystemPath({
            path: 'morecheese://events/session/icf-keynote-01',
            initial: false,
        });
        expect(rewritten).toBe('/plugin/events-agenda?sessionId=icf-keynote-01');
        linkingListeners[0]?.({ url: 'morecheese://events/session/icf-keynote-01' });

        mjMockState.status = 'ready';
        runLoginPostAuthNavigation();
        runHookRender();

        expect(routerReplaceSpy).toHaveBeenCalledTimes(1);
        expect(routerReplaceSpy).toHaveBeenCalledWith({
            pathname: '/plugin/[slug]',
            params: { slug: 'events-agenda', sessionId: 'icf-keynote-01' },
        });
    });

    it('normal sign-in without a pending deep link lands on OrderedTabs[0] rather than hardcoded /conversations (F-4)', () => {
        mjMockState.status = 'no-token';
        mjMockState.enabledModules = [BIZAPPS_EVENTS_MODULE_KEY];
        mjMockState.tabs = ['events-agenda', 'you'];
        runHookRender();

        mjMockState.status = 'ready';
        runLoginPostAuthNavigation();
        runHookRender();

        expect(routerReplaceSpy).toHaveBeenCalledTimes(1);
        expect(routerReplaceSpy).toHaveBeenCalledWith('/plugin/events-agenda');
    });

    it('cold-start deep link after sign-in does NOT loop when UsePluginDeepLinks unmounts/remounts with getInitialURL still returning launch URL (F-1)', async () => {
        const url = 'memberjunction://approval/req-loop-1';
        vi.mocked(Linking.getInitialURL).mockResolvedValue(url);
        mjMockState.status = 'loading';

        // 1. Cold start: +native-intent rewrites initial URL, hook mounts while loading
        const rewritten = redirectSystemPath({ path: url, initial: true });
        expect(rewritten).toBe('/explorer/record/req-loop-1?entity=MJ%3A%20AI%20Agent%20Requests');
        runHookRender();
        await Promise.resolve();

        // 2. Boot finds no token -> redirects to /login
        mjMockState.status = 'no-token';
        runHookRender();
        expect(PluginDeepLinkCoordinator.Instance.HasPendingAuthReplay()).toBe(true);

        // 3. User signs in: loading -> ready. Hook runs BEFORE login.tsx (real tree order).
        mjMockState.status = 'loading';
        runHookRender();
        mjMockState.status = 'ready';
        runHookRender();

        expect(routerReplaceSpy).toHaveBeenCalledTimes(1);
        expect(routerReplaceSpy).toHaveBeenCalledWith({
            pathname: '/explorer/record/[id]',
            params: { id: 'req-loop-1', entity: 'MJ: AI Agent Requests' },
        });

        // 4. Simulate provider/layout remount cycles with Linking.getInitialURL STILL returning launch URL
        for (let cycle = 0; cycle < 4; cycle += 1) {
            hookRuntime.reset();
            mjMockState.status = 'loading';
            runHookRender();
            await Promise.resolve();
            mjMockState.status = 'ready';
            runHookRender();
        }

        // Launch URL was processed once for the app process -> ZERO extra replace calls!
        expect(routerPushSpy).not.toHaveBeenCalled();
        expect(routerReplaceSpy).toHaveBeenCalledTimes(1);
    });

    it('cold-start while signed in -> sign out -> remount -> sign back in does NOT replay stale launch URL, while a genuine warm url event for the same link still replays (F-1)', async () => {
        const url = 'memberjunction://approval/req-signout-2';
        vi.mocked(Linking.getInitialURL).mockResolvedValue(url);
        mjMockState.status = 'loading';

        // 1. Authenticated cold start (loading -> ready without /login)
        redirectSystemPath({ path: url, initial: true });
        runHookRender();
        await Promise.resolve();
        mjMockState.status = 'ready';
        runHookRender();
        expect(routerReplaceSpy).not.toHaveBeenCalled();

        // 2. User signs out, layout/hook remounts, Linking.getInitialURL still returns the original launch URL
        hookRuntime.reset();
        mjMockState.status = 'no-token';
        runHookRender();
        await Promise.resolve();
        expect(PluginDeepLinkCoordinator.Instance.HasPendingAuthReplay()).toBe(false);

        // 3. User signs back in (loading -> ready) without any new deep link -> normal landing route, NOT stale approval
        mjMockState.status = 'loading';
        runHookRender();
        mjMockState.status = 'ready';
        runHookRender();
        expect(routerReplaceSpy).not.toHaveBeenCalled();
        runLoginPostAuthNavigation();
        expect(routerReplaceSpy).toHaveBeenCalledTimes(1);
        expect(routerReplaceSpy).toHaveBeenCalledWith('/');

        // 4. User signs out again and genuinely taps the SAME link while on /login (OS delivers 'url' event)
        routerReplaceSpy.mockClear();
        mjMockState.status = 'no-token';
        runHookRender();
        linkingListeners[0]?.({ url });
        expect(PluginDeepLinkCoordinator.Instance.HasPendingAuthReplay()).toBe(true);

        mjMockState.status = 'loading';
        runHookRender();
        mjMockState.status = 'ready';
        runHookRender();
        expect(routerReplaceSpy).toHaveBeenCalledTimes(1);
        expect(routerReplaceSpy).toHaveBeenCalledWith({
            pathname: '/explorer/record/[id]',
            params: { id: 'req-signout-2', entity: 'MJ: AI Agent Requests' },
        });
    });

    it('defers replay until nested Stack navigator state is registered and prevents login.tsx from overwriting an already-replayed deep link (F-1)', () => {
        // 1. RunWhenRootStackReady waits when __root has no nested Stack state yet (BootGate just remounted Stack)
        let nestedState: { type: string; routes: Array<{ name: string }> } | undefined;
        const stateListeners: Array<() => void> = [];
        const navRef: RootStackNavigationRef = {
            isReady: () => true,
            getRootState: () => ({ index: 0, routes: [{ state: nestedState }] }),
            addListener: (_event, listener) => {
                stateListeners.push(listener);
                return () => {
                    const idx = stateListeners.indexOf(listener);
                    if (idx >= 0) stateListeners.splice(idx, 1);
                };
            },
        };
        const dispatched = vi.fn();

        expect(IsRootStackNavigatorReady(navRef)).toBe(false);
        const cleanup = RunWhenRootStackReady(navRef, dispatched);
        expect(dispatched).not.toHaveBeenCalled();

        // Nested Stack mounts and emits state -> callback runs exactly once and unsubscribes
        nestedState = { type: 'stack', routes: [{ name: 'login' }] };
        for (const fn of [...stateListeners]) fn();
        expect(dispatched).toHaveBeenCalledTimes(1);
        expect(stateListeners).toHaveLength(0);
        cleanup?.();

        // 2. When UsePluginDeepLinks replays first, login.tsx MUST NOT overwrite it with postLoginRoute
        mjMockState.status = 'no-token';
        runHookRender();
        linkingListeners[0]?.({ url: 'memberjunction://approval/req-order-3' });

        mjMockState.status = 'ready';
        runHookRender();
        runLoginPostAuthNavigation();

        expect(routerReplaceSpy).toHaveBeenCalledTimes(1);
        expect(routerReplaceSpy).toHaveBeenCalledWith({
            pathname: '/explorer/record/[id]',
            params: { id: 'req-order-3', entity: 'MJ: AI Agent Requests' },
        });
    });
});
