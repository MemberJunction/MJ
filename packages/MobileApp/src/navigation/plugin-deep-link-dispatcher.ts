/**
 * @fileoverview Runtime plugin deep-link dispatcher connecting OS cold-start / warm-start
 * URLs (`Linking.getInitialURL`, `Linking.addEventListener('url', ...)`) to
 * {@link MobileModulePluginRegistry.MatchDeepLink}.
 *
 * Defers navigation until the MJ session is `ready` so deep links arriving during cold boot
 * or authentication never race the router or bypass `BootGate`.
 */

import { useCallback, useEffect, useRef } from 'react';
import { Linking } from 'react-native';
import { router, type Href } from 'expo-router';
import type { MobileDeepLinkMatch } from '@/host/BaseMobileModulePlugin';
import {
    BuildExpoRouterHrefForPluginMatch,
    MatchPluginDeepLinkUrl,
} from '@/navigation/plugin-deep-link-matcher';
import { useMJ } from '@/providers/mj-provider';

/**
 * Dispatches a matched plugin deep link via Expo Router `router.push(...)`.
 */
export function DispatchPluginDeepLinkMatch(
    match: MobileDeepLinkMatch,
    pushFn: (href: Href) => void = (href) => router.push(href),
): void {
    const href = BuildExpoRouterHrefForPluginMatch(match);
    pushFn(href as Href);
}

/**
 * Effect-only hook wiring cold-start (`Linking.getInitialURL`) and warm-start
 * (`Linking.addEventListener('url', ...)`) deep links into {@link MobileModulePluginRegistry},
 * passing `stampedBrand.Capabilities.EnabledModules` and deferring dispatch until `status === 'ready'`.
 */
export function UsePluginDeepLinks(): void {
    const { status, stampedBrand } = useMJ();
    const enabledModules = stampedBrand.Capabilities.EnabledModules ?? null;
    const statusRef = useRef(status);
    statusRef.current = status;
    const enabledModulesRef = useRef(enabledModules);
    enabledModulesRef.current = enabledModules;
    const pendingMatchRef = useRef<MobileDeepLinkMatch | null>(null);
    const lastDispatchedUrlRef = useRef<string | null>(null);

    const handleIncomingUrl = useCallback((url: string | null | undefined) => {
        if (!url || !url.trim()) return;
        const match = MatchPluginDeepLinkUrl(url, enabledModulesRef.current);
        if (!match) return;
        if (lastDispatchedUrlRef.current === url) return;
        if (statusRef.current === 'ready') {
            lastDispatchedUrlRef.current = url;
            DispatchPluginDeepLinkMatch(match);
        } else {
            pendingMatchRef.current = match;
        }
    }, []);

    // Cold-start initial URL check
    useEffect(() => {
        if (typeof Linking.getInitialURL !== 'function') {
            return undefined;
        }
        let cancelled = false;
        void Linking.getInitialURL()
            .then((url) => {
                if (!cancelled && url) {
                    handleIncomingUrl(url);
                }
            })
            .catch(() => undefined);
        return () => {
            cancelled = true;
        };
    }, [handleIncomingUrl]);

    // Warm-start URL event listener
    useEffect(() => {
        if (typeof Linking.addEventListener !== 'function') {
            return undefined;
        }
        const subscription = Linking.addEventListener('url', (event: { url?: string }) => {
            if (event?.url) {
                lastDispatchedUrlRef.current = null;
                handleIncomingUrl(event.url);
            }
        });
        return () => {
            subscription?.remove?.();
        };
    }, [handleIncomingUrl]);

    // Flush any queued cold-start/pre-auth plugin deep link once the MJ session is ready
    useEffect(() => {
        if (status !== 'ready') return;
        if (!pendingMatchRef.current) return;
        const match = pendingMatchRef.current;
        pendingMatchRef.current = null;
        DispatchPluginDeepLinkMatch(match);
    }, [status]);
}

/** Zero-render boot component mounting {@link UsePluginDeepLinks} inside `<MJProviderRoot>`. */
export function PluginDeepLinksBoot(): null {
    UsePluginDeepLinks();
    return null;
}
