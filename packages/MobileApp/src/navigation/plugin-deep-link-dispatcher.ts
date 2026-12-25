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

import { useCallback, useEffect, useRef } from 'react';
import { Linking } from 'react-native';
import { router, type Href } from 'expo-router';
import type { MobileDeepLinkMatch } from '@/host/BaseMobileModulePlugin';
import {
    BuildExpoRouterHrefForPluginMatch,
    MatchPluginDeepLinkUrl,
    PluginDeepLinkCoordinator,
} from '@/navigation/plugin-deep-link-matcher';
import { useMJ } from '@/providers/mj-provider';

/**
 * Dispatches a matched plugin deep link via Expo Router (`router.replace` by default for
 * post-auth replay so Back does not return to `/login`).
 */
export function DispatchPluginDeepLinkMatch(
    match: MobileDeepLinkMatch,
    navigateFn: (href: Href) => void = (href) => router.replace(href),
): void {
    const href = BuildExpoRouterHrefForPluginMatch(match);
    navigateFn(href as Href);
}

/**
 * Effect-only hook coordinating {@link PluginDeepLinkCoordinator} with `useMJ().status` and
 * replaying any plugin deep link that sign-in interrupted exactly once when `status === 'ready'`.
 */
export function UsePluginDeepLinks(): void {
    const { status, stampedBrand } = useMJ();
    const enabledModules = stampedBrand.Capabilities.EnabledModules ?? null;
    const statusRef = useRef(status);
    statusRef.current = status;
    const enabledModulesRef = useRef(enabledModules);
    enabledModulesRef.current = enabledModules;

    const recordIncomingUrl = useCallback((url: string | null | undefined) => {
        if (!url || !url.trim()) return;
        // Ready-state warm links are owned exclusively by app/+native-intent.tsx + Expo Router.
        if (statusRef.current === 'ready') return;
        const match = MatchPluginDeepLinkUrl(url, enabledModulesRef.current);
        if (!match) return;
        PluginDeepLinkCoordinator.Instance.RecordLinkingUrl(url, match);
    }, []);

    // Cold-start initial URL check (only queues if sign-in interrupts or +native-intent did not run).
    useEffect(() => {
        if (typeof Linking.getInitialURL !== 'function') {
            return undefined;
        }
        let cancelled = false;
        void Linking.getInitialURL()
            .then((url) => {
                if (!cancelled && url) {
                    recordIncomingUrl(url);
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
                recordIncomingUrl(event.url);
            }
        });
        return () => {
            subscription?.remove?.();
        };
    }, [recordIncomingUrl]);

    // Synchronize session status and replay any auth-interrupted deep link once on ready.
    useEffect(() => {
        const coordinator = PluginDeepLinkCoordinator.Instance;
        coordinator.SetSessionStatus(status);
        if (status !== 'ready') return;
        const pendingReplay = coordinator.ConsumePendingAuthReplay();
        if (pendingReplay) {
            DispatchPluginDeepLinkMatch(pendingReplay);
        }
    }, [status]);
}

/** Zero-render boot component mounting {@link UsePluginDeepLinks} inside `<MJProviderRoot>`. */
export function PluginDeepLinksBoot(): null {
    UsePluginDeepLinks();
    return null;
}
