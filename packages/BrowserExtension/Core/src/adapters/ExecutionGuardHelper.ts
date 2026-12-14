/**
 * @fileoverview Shared execution-identity guard verification helpers for browser control adapters.
 *
 * Ensures that both CDP (`ChromeDebuggerBrowserAdapter`) and Content Script
 * (`ContentScriptBrowserAdapter`) dispatch paths validate `IsCancelled`, `ExpectedTabId`,
 * and normalized `ExpectedUrl` before dispatching browser operations, failing closed whenever
 * required tab or page identity cannot be established.
 *
 * @module @memberjunction/browser-extension-core
 */

import type { BrowserExecutionGuard } from '../types/extension-types.js';

/**
 * Normalizes a URL string using the standard WHATWG URL parser for consistent
 * page-identity comparisons across adapters and host listeners.
 */
export function NormalizeExecutionIdentityUrl(rawUrl: string | null | undefined): string | null {
    if (typeof rawUrl !== 'string' || !rawUrl.trim()) {
        return null;
    }
    try {
        return new URL(rawUrl.trim()).href;
    } catch {
        return rawUrl.trim();
    }
}

/**
 * Verifies whether a {@link BrowserExecutionGuard} blocks dispatch based on cancellation,
 * active tab identity (`ExpectedTabId`), or live normalized page URL (`ExpectedUrl`).
 * Fails closed (`true`) whenever a required tab or page identity cannot be verified.
 */
export async function IsExecutionIdentityBlocked(params: {
    TabId: number | null;
    Guard?: BrowserExecutionGuard;
    GetActiveTabId?: () => Promise<number>;
    GetActiveTabMetadata?: (tabId: number) => Promise<{ Url: string; Title: string }>;
}): Promise<boolean> {
    const { Guard } = params;
    if (!Guard) {
        return false;
    }
    if (Guard.IsCancelled?.()) {
        return true;
    }

    let resolvedTabId = params.TabId;
    if (Guard.ExpectedTabId !== undefined) {
        if (resolvedTabId === null) {
            if (!params.GetActiveTabId) {
                return true;
            }
            try {
                resolvedTabId = await params.GetActiveTabId();
            } catch {
                return true;
            }
        }
        if (resolvedTabId !== Guard.ExpectedTabId) {
            return true;
        }
    }

    if (Guard.ExpectedUrl !== undefined) {
        const expectedUrl = NormalizeExecutionIdentityUrl(Guard.ExpectedUrl);
        if (!expectedUrl) {
            return true;
        }
        let tabIdForMeta = resolvedTabId;
        if (tabIdForMeta === null) {
            if (!params.GetActiveTabId) {
                return true;
            }
            try {
                tabIdForMeta = await params.GetActiveTabId();
            } catch {
                return true;
            }
        }
        if (Guard.ExpectedTabId !== undefined && tabIdForMeta !== Guard.ExpectedTabId) {
            return true;
        }
        if (!params.GetActiveTabMetadata) {
            return true;
        }
        try {
            const meta = await params.GetActiveTabMetadata(tabIdForMeta);
            if (Guard.IsCancelled?.()) {
                return true;
            }
            const liveUrl = NormalizeExecutionIdentityUrl(meta?.Url);
            if (!liveUrl || liveUrl !== expectedUrl) {
                return true;
            }
        } catch {
            return true;
        }
    }

    return Boolean(Guard.IsCancelled?.());
}
