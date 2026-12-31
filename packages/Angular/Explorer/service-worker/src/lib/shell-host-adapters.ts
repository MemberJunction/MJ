import { DOCUMENT } from '@angular/common';
import { Injectable, InjectionToken, inject } from '@angular/core';
import {
    IOSNotificationHostAdapter,
    NormalizeBadgeCount,
    UpdatePlatform,
} from '@memberjunction/interactive-component-types';

/**
 * Options passed to {@link ShellNotificationHostAdapter.Notify}.
 */
export interface ShellNotificationOptions {
    /** Short notification heading. */
    Title: string;
    /** Notification body text. */
    Body: string;
    /** Optional deduplication tag. */
    Tag?: string;
    /** Marks the notification as high priority / requiring attention. */
    Urgent?: boolean;
}

/**
 * Permission state returned by {@link ShellNotificationHostAdapter.RequestPermission}.
 */
export type ShellNotificationPermission = 'granted' | 'denied' | 'default';

/**
 * Target mode for {@link ShellDeepLinkHostAdapter.OpenExternalUrl}.
 */
export type ShellDeepLinkTarget = '_blank' | '_self';

/**
 * Host abstraction for OS / shell-level notifications and app-icon badges.
 * Desktop (Electron) and Mobile (Expo/React Native) shells provide custom
 * implementations via {@link SHELL_NOTIFICATION_HOST_ADAPTER}.
 */
export interface ShellNotificationHostAdapter {
    readonly Platform: UpdatePlatform;
    Notify(options: ShellNotificationOptions): Promise<void>;
    RequestPermission?(): Promise<ShellNotificationPermission>;
    SetBadgeCount?(count: number): Promise<void>;
}

/**
 * Host abstraction for opening external URLs (release notes, app stores) and
 * observing incoming deep links across Web, Desktop, and Mobile shells.
 */
export interface ShellDeepLinkHostAdapter {
    readonly Platform: UpdatePlatform;
    OpenExternalUrl(url: string, target?: ShellDeepLinkTarget): Promise<boolean>;
    GetCurrentUrl(): string;
    SubscribeDeepLinks?(listener: (url: string) => void): () => void;
}

/**
 * Host abstraction for window visibility, focus, and reload operations.
 * Implementations are scoped per window via Angular's injected `DOCUMENT`
 * rather than bare globals so multi-window shells remain isolated.
 */
export interface ShellWindowHostAdapter {
    readonly Platform: UpdatePlatform;
    IsVisible(): boolean;
    ObserveVisibilityChange(listener: (visible: boolean) => void): () => void;
    Reload(): void;
    Focus(): void;
}

interface BadgeCapableNavigator {
    setAppBadge?: (count?: number) => Promise<void>;
    clearAppBadge?: () => Promise<void>;
}

function getBadgeNavigator(win: Window | null): BadgeCapableNavigator | null {
    if (!win || !win.navigator) {
        return null;
    }
    return win.navigator as BadgeCapableNavigator;
}

function isSafeNavigationUrl(rawUrl: string): boolean {
    const trimmed = rawUrl.trim();
    if (!trimmed) {
        return false;
    }
    if (trimmed.startsWith('/') && !trimmed.startsWith('//')) {
        return true;
    }
    try {
        const parsed = new URL(trimmed);
        return parsed.protocol === 'https:' || parsed.protocol === 'http:';
    } catch {
        return false;
    }
}

/**
 * Multi-window-safe browser implementation of {@link ShellNotificationHostAdapter}
 * backed by `inject(DOCUMENT)`.
 */
@Injectable({ providedIn: 'root' })
export class BrowserShellNotificationHostAdapter implements ShellNotificationHostAdapter {
    public readonly Platform: UpdatePlatform = 'web';
    private readonly doc = inject(DOCUMENT);

    public async Notify(options: ShellNotificationOptions): Promise<void> {
        const win = this.doc.defaultView;
        if (!win || typeof win.Notification !== 'function') {
            return;
        }
        if (win.Notification.permission !== 'granted') {
            return;
        }
        new win.Notification(options.Title, {
            body: options.Body,
            tag: options.Tag,
        });
    }

    public async RequestPermission(): Promise<ShellNotificationPermission> {
        const win = this.doc.defaultView;
        if (!win || typeof win.Notification !== 'function' || typeof win.Notification.requestPermission !== 'function') {
            return 'default';
        }
        return win.Notification.requestPermission();
    }

    public async SetBadgeCount(count: number): Promise<void> {
        const nav = getBadgeNavigator(this.doc.defaultView);
        if (!nav) {
            return;
        }
        const normalized = NormalizeBadgeCount(count);
        if (normalized > 0 && typeof nav.setAppBadge === 'function') {
            await nav.setAppBadge(normalized);
        } else if (normalized === 0 && typeof nav.clearAppBadge === 'function') {
            await nav.clearAppBadge();
        }
    }
}

/**
 * Adapts a unified L0 {@link IOSNotificationHostAdapter} (such as `OSNotificationService`)
 * to the legacy {@link ShellNotificationHostAdapter} interface used by update notifications.
 */
export function AdaptOSNotificationHostToShell(
    adapter: IOSNotificationHostAdapter
): ShellNotificationHostAdapter {
    const platform: UpdatePlatform = adapter.HostKind === 'electron'
        ? 'desktop'
        : adapter.HostKind === 'mobile'
            ? 'mobile'
            : 'web';

    return {
        Platform: platform,
        Notify: async (options: ShellNotificationOptions): Promise<void> => {
            await adapter.Show({
                Id: options.Tag ?? `shell-${Date.now()}`,
                Title: options.Title,
                Body: options.Body,
                ...(options.Tag ? { Tag: options.Tag } : {}),
                ...(options.Urgent !== undefined ? { Urgent: options.Urgent } : {}),
            });
        },
        RequestPermission: async (): Promise<ShellNotificationPermission> => {
            const state = await adapter.RequestPermission();
            return state === 'unsupported' ? 'default' : state;
        },
        SetBadgeCount: async (count: number): Promise<void> => {
            await adapter.SetBadgeCount(NormalizeBadgeCount(count));
        },
    };
}

/**
 * Multi-window-safe browser implementation of {@link ShellDeepLinkHostAdapter}
 * backed by `inject(DOCUMENT)`.
 */
@Injectable({ providedIn: 'root' })
export class BrowserShellDeepLinkHostAdapter implements ShellDeepLinkHostAdapter {
    public readonly Platform: UpdatePlatform = 'web';
    private readonly doc = inject(DOCUMENT);

    public async OpenExternalUrl(url: string, target: ShellDeepLinkTarget = '_blank'): Promise<boolean> {
        if (!isSafeNavigationUrl(url)) {
            return false;
        }
        const win = this.doc.defaultView;
        if (!win || typeof win.open !== 'function') {
            return false;
        }
        const features = target === '_blank' ? 'noopener,noreferrer' : undefined;
        win.open(url, target, features);
        return true;
    }

    public GetCurrentUrl(): string {
        return this.doc.defaultView?.location?.href ?? this.doc.location?.href ?? '';
    }

    public SubscribeDeepLinks(listener: (url: string) => void): () => void {
        const win = this.doc.defaultView;
        if (!win) {
            return () => undefined;
        }
        let active = true;
        const onNavigate = (): void => {
            if (active) {
                listener(this.GetCurrentUrl());
            }
        };
        win.addEventListener('hashchange', onNavigate);
        win.addEventListener('popstate', onNavigate);
        return () => {
            if (!active) {
                return;
            }
            active = false;
            win.removeEventListener('hashchange', onNavigate);
            win.removeEventListener('popstate', onNavigate);
        };
    }
}

/**
 * Multi-window-safe browser implementation of {@link ShellWindowHostAdapter}
 * backed by `inject(DOCUMENT)`.
 */
@Injectable({ providedIn: 'root' })
export class BrowserShellWindowHostAdapter implements ShellWindowHostAdapter {
    public readonly Platform: UpdatePlatform = 'web';
    private readonly doc = inject(DOCUMENT);

    public IsVisible(): boolean {
        return !this.doc.hidden && this.doc.visibilityState !== 'hidden';
    }

    public ObserveVisibilityChange(listener: (visible: boolean) => void): () => void {
        let active = true;
        const onVisibilityChange = (): void => {
            if (active) {
                listener(this.IsVisible());
            }
        };
        this.doc.addEventListener('visibilitychange', onVisibilityChange);
        return () => {
            if (!active) {
                return;
            }
            active = false;
            this.doc.removeEventListener('visibilitychange', onVisibilityChange);
        };
    }

    public Reload(): void {
        const reload = this.doc.defaultView?.location?.reload;
        if (typeof reload === 'function') {
            reload.call(this.doc.defaultView?.location);
            return;
        }
        this.doc.location?.reload();
    }

    public Focus(): void {
        this.doc.defaultView?.focus();
    }
}

/**
 * InjectionToken for {@link ShellNotificationHostAdapter}. Defaults to
 * {@link BrowserShellNotificationHostAdapter}.
 */
export const SHELL_NOTIFICATION_HOST_ADAPTER = new InjectionToken<ShellNotificationHostAdapter>(
    'MJ_SHELL_NOTIFICATION_HOST_ADAPTER',
    {
        providedIn: 'root',
        factory: () => inject(BrowserShellNotificationHostAdapter),
    }
);

/**
 * InjectionToken for {@link ShellDeepLinkHostAdapter}. Defaults to
 * {@link BrowserShellDeepLinkHostAdapter}.
 */
export const SHELL_DEEP_LINK_HOST_ADAPTER = new InjectionToken<ShellDeepLinkHostAdapter>(
    'MJ_SHELL_DEEP_LINK_HOST_ADAPTER',
    {
        providedIn: 'root',
        factory: () => inject(BrowserShellDeepLinkHostAdapter),
    }
);

/**
 * InjectionToken for {@link ShellWindowHostAdapter}. Defaults to
 * {@link BrowserShellWindowHostAdapter}.
 */
export const SHELL_WINDOW_HOST_ADAPTER = new InjectionToken<ShellWindowHostAdapter>(
    'MJ_SHELL_WINDOW_HOST_ADAPTER',
    {
        providedIn: 'root',
        factory: () => inject(BrowserShellWindowHostAdapter),
    }
);
