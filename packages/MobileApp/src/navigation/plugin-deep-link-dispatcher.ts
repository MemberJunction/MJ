/**
 * @fileoverview Single-owner runtime plugin deep-link replay hook.
 *
 * Ownership split with `app/+native-intent.tsx`:
 * - When the MJ session is `ready` (warm-start) or restores directly (`loading -> ready`
 *   without sign-in interruption), `app/+native-intent.tsx` rewrites the incoming URL and
 *   Expo Router navigates ONCE. This hook does NOT push a duplicate route.
 * - When sign-in interrupts a deep link (`no-token` -> `/login`), this hook and
 *   {@link PluginDeepLinkCoordinator} hold the target and replay it ONCE when `status === 'ready'`
 *   (coordinated with `app/login.tsx` so post-login routing never overrides the deep link).
 */

import { useCallback, useEffect, useMemo, useRef } from 'react';
import { Linking } from 'react-native';
import * as ExpoRouter from 'expo-router';
import type { Href } from 'expo-router';
import {
    MobileModulePluginRegistry,
    type MobileDeepLinkMatch,
} from '@/host/BaseMobileModulePlugin';
import {
    BuildExpoRouterHrefForPluginMatch,
    MatchPluginDeepLinkUrl,
    PluginDeepLinkCoordinator,
    type PluginDeepLinkSource,
} from '@/navigation/plugin-deep-link-matcher';
import { ResolveInitialTabRoute, ResolveShellTabPlan } from '@/navigation/tab-resolver';
import { useMJ } from '@/providers/mj-provider';

/** Structural subset of React Navigation's container ref used to verify nested Stack readiness. */
export interface RootStackNavigationRef {
    // case-violation-ok-legacy-back-compat: @react-navigation/native NavigationContainerRef method name
    isReady?: () => boolean;
    // case-violation-ok-legacy-back-compat: @react-navigation/native NavigationContainerRef method name
    getRootState?: () => { index?: number; routes?: ReadonlyArray<{ state?: unknown }> } | undefined;
    // case-violation-ok-legacy-back-compat: @react-navigation/native NavigationContainerRef method name
    addListener?: (event: 'state', listener: () => void) => () => void;
}

/**
 * Returns `true` when Expo Router's root `<Stack />` has registered its nested navigator state.
 * Calling `router.replace()` before nested state is present targets `__root` and remounts
 * `app/_layout.tsx` + `<MJProviderRoot>`. When `navRef` is unavailable (e.g., mocked unit tests),
 * returns `true` so callers proceed immediately.
 */
export function IsRootStackNavigatorReady(navRef: RootStackNavigationRef | null | undefined): boolean {
    if (!navRef || typeof navRef.getRootState !== 'function') {
        return true;
    }
    if (typeof navRef.isReady === 'function' && !navRef.isReady()) {
        return false;
    }
    const rootState = navRef.getRootState();
    if (!rootState || !Array.isArray(rootState.routes) || rootState.routes.length === 0) {
        return false;
    }
    const activeRoute = rootState.routes[rootState.index ?? 0];
    return Boolean(activeRoute && activeRoute.state);
}

/**
 * Safely invokes `useNavigationContainerRef()` when exported by `expo-router`, returning `null`
 * in stripped unit-test mocks that only stub `router`.
 */
export function UseOptionalNavigationContainerRef(): RootStackNavigationRef | null {
    let hook: (() => RootStackNavigationRef | null) | undefined;
    try {
        if ('useNavigationContainerRef' in ExpoRouter) {
            const candidate = (
                ExpoRouter as { readonly useNavigationContainerRef?: () => RootStackNavigationRef | null }
            ).useNavigationContainerRef;
            if (typeof candidate === 'function') {
                hook = candidate;
            }
        }
    } catch {
        hook = undefined;
    }
    return hook ? hook() : null;
}

/**
 * Runs `callback` immediately when the root `<Stack />` navigator state is registered, or
 * defers it until the container emits its next `'state'` update with nested Stack state present.
 */
export function RunWhenRootStackReady(
    navRef: RootStackNavigationRef | null | undefined,
    callback: () => void,
): (() => void) | undefined {
    if (IsRootStackNavigatorReady(navRef)) {
        callback();
        return undefined;
    }
    let settled = false;
    let unsubscribe: (() => void) | undefined;
    const tryFlush = () => {
        if (settled || !IsRootStackNavigatorReady(navRef)) {
            return;
        }
        settled = true;
        unsubscribe?.();
        callback();
    };
    unsubscribe =
        typeof navRef?.addListener === 'function' ? navRef.addListener('state', tryFlush) : undefined;
    tryFlush();
    return () => {
        settled = true;
        unsubscribe?.();
    };
}

/**
 * Dispatches a matched plugin deep link via Expo Router (`router.replace` by default for
 * post-auth replay so Back does not return to `/login`).
 */
export function DispatchPluginDeepLinkMatch(
    match: MobileDeepLinkMatch,
    navigateFn: (href: Href) => void = (href) => ExpoRouter.router.replace(href),
): void {
    const href = BuildExpoRouterHrefForPluginMatch(match);
    navigateFn(href as Href);
}

/** Options controlling {@link UsePluginDeepLinks}. */
export interface UsePluginDeepLinksOptions {
    /**
     * When `true`, this hook records incoming URLs and updates session status but leaves the
     * actual `router.replace()` replay to `<PluginDeepLinkReplayBoot />` mounted inside `<BootGate>`
     * right after `<Stack />`, guaranteeing the Stack is mounted before replay fires.
     */
    readonly DeferReplay?: boolean;
}

/**
 * Effect-only hook coordinating {@link PluginDeepLinkCoordinator} with `useMJ().status` and
 * replaying any plugin deep link that sign-in interrupted exactly once when `status === 'ready'`.
 */
export function UsePluginDeepLinks(options?: UsePluginDeepLinksOptions): void {
    const deferReplay = options?.DeferReplay === true;
    const { status, stampedBrand } = useMJ();
    const navRef = UseOptionalNavigationContainerRef();
    const enabledModules = stampedBrand.Capabilities.EnabledModules ?? null;
    const statusRef = useRef(status);
    statusRef.current = status;
    const enabledModulesRef = useRef(enabledModules);
    enabledModulesRef.current = enabledModules;

    const recordIncomingUrl = useCallback(
        (url: string | null | undefined, source: PluginDeepLinkSource) => {
            if (!url || !url.trim()) return;
            const match = MatchPluginDeepLinkUrl(url, enabledModulesRef.current);
            if (source === 'initial') {
                if (!match) {
                    PluginDeepLinkCoordinator.Instance.MarkInitialUrlProcessed(url);
                    return;
                }
                PluginDeepLinkCoordinator.Instance.RecordLinkingUrl(url, match, 'initial');
                return;
            }
            // Ready-state warm links are owned exclusively by app/+native-intent.tsx + Expo Router.
            if (statusRef.current === 'ready') return;
            if (!match) return;
            PluginDeepLinkCoordinator.Instance.RecordLinkingUrl(url, match, 'event');
        },
        [],
    );

    // Cold-start initial URL check (evaluated at most once per app process via coordinator).
    useEffect(() => {
        if (typeof Linking.getInitialURL !== 'function') {
            return undefined;
        }
        let cancelled = false;
        void Linking.getInitialURL()
            .then((url) => {
                if (!cancelled && url) {
                    recordIncomingUrl(url, 'initial');
                }
            })
            .catch(() => undefined);
        return () => {
            cancelled = true;
        };
    }, [recordIncomingUrl]);

    // Warm-start URL event listener (only captures links arriving while unauthenticated / booting).
    useEffect(() => {
        if (typeof Linking.addEventListener !== 'function') {
            return undefined;
        }
        const subscription = Linking.addEventListener('url', (event: { url?: string }) => {
            if (event?.url) {
                recordIncomingUrl(event.url, 'event');
            }
        });
        return () => {
            subscription?.remove?.();
        };
    }, [recordIncomingUrl]);

    // Synchronize session status and (unless deferred to PluginDeepLinkReplayBoot) replay once on ready.
    useEffect(() => {
        const coordinator = PluginDeepLinkCoordinator.Instance;
        coordinator.SetSessionStatus(status);
        if (status !== 'ready' || deferReplay) return undefined;
        return RunWhenRootStackReady(navRef, () => {
            const pendingReplay = coordinator.ConsumePendingAuthReplay();
            if (pendingReplay) {
                DispatchPluginDeepLinkMatch(pendingReplay);
            }
        });
    }, [status, deferReplay, navRef]);
}

/**
 * Resolves the post-login landing route from the active brand manifest and enabled plugins
 * (always the first visible entry in `ResolveShellTabPlan(...).OrderedTabs`).
 */
export function ResolvePostLoginLandingRoute(params: {
    readonly BrandTabs?: readonly string[] | null;
    readonly EnabledModules?: readonly string[] | null;
}): string {
    const enabledModules = params.EnabledModules ?? null;
    const contributedTabs = MobileModulePluginRegistry.Instance.GetContributedTabs(enabledModules);
    const tabPlan = ResolveShellTabPlan({
        BrandTabs: params.BrandTabs,
        EnabledModules: enabledModules,
        ContributedTabs: contributedTabs,
    });
    return ResolveInitialTabRoute(tabPlan);
}

/**
 * Replays any auth-interrupted plugin deep link (or executes the one-shot post-login landing
 * route to `OrderedTabs[0]`) once `<Stack />` has mounted inside `<BootGate>` and registered
 * its nested navigator state.
 *
 * Keeping post-login landing here instead of in `app/login.tsx` guarantees it runs reliably
 * even when `BootGate` unmounts `login.tsx` during the `no-token -> loading -> ready` transition.
 */
export function PluginDeepLinkReplayBoot(): null {
    const { status, stampedBrand } = useMJ();
    const navRef = UseOptionalNavigationContainerRef();
    const postLoginRoute = useMemo(
        () =>
            ResolvePostLoginLandingRoute({
                BrandTabs: stampedBrand.Capabilities.Tabs,
                EnabledModules: stampedBrand.Capabilities.EnabledModules ?? null,
            }),
        [stampedBrand.Capabilities.Tabs, stampedBrand.Capabilities.EnabledModules],
    );

    useEffect(() => {
        if (status !== 'ready') return undefined;
        return RunWhenRootStackReady(navRef, () => {
            const coordinator = PluginDeepLinkCoordinator.Instance;
            coordinator.SetSessionStatus('ready');
            const pendingReplay = coordinator.ConsumePendingAuthReplay();
            if (pendingReplay) {
                DispatchPluginDeepLinkMatch(pendingReplay);
                return;
            }
            if (coordinator.ConsumePendingPostLoginLanding()) {
                ExpoRouter.router.replace(postLoginRoute as Href);
            }
        });
    }, [status, postLoginRoute, navRef]);

    return null;
}

/** Zero-render boot component mounting {@link UsePluginDeepLinks} inside `<MJProviderRoot>`. */
export function PluginDeepLinksBoot(props?: UsePluginDeepLinksOptions): null {
    UsePluginDeepLinks(props);
    return null;
}
