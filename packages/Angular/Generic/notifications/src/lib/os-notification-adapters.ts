import {
    IOSNotificationHostAdapter,
    IsOSNotificationDeepLink,
    IsOSNotificationPayload,
    IsOSNotificationPermission,
    JsonObject,
    JsonValue,
    NormalizeBadgeCount,
    OSNotificationClickEvent,
    OSNotificationClickListener,
    OSNotificationDeepLink,
    OSNotificationDispatchResult,
    OSNotificationHostKind,
    OSNotificationPayload,
    OSNotificationPermission,
    OSNotificationUnsubscribe,
    RuntimeValue,
} from '@memberjunction/interactive-component-types';

/**
 * Structural subset of `window.mjDesktopBridge.Notifications` exposed by Electron's
 * frozen preload bridge (`@memberjunction/desktop-app`).
 */
export interface DesktopPreloadNotificationsApi {
    Show(payload: JsonObject): Promise<void>;
    SetBadgeCount(count: number): Promise<void>;
    OnActionClicked(listener: (payload: JsonValue | undefined) => void): () => void;
}

/**
 * Minimal structural contract of `window.mjDesktopBridge` inspected by
 * {@link DetectDesktopNotificationsBridge}.
 */
export interface DesktopBridgeGlobal {
    readonly Notifications?: DesktopPreloadNotificationsApi;
}

interface WindowWithDesktopBridge extends Window {
    mjDesktopBridge?: DesktopBridgeGlobal;
}

interface BadgeCapableNavigator {
    setAppBadge?: (count?: number) => Promise<void>;
    clearAppBadge?: () => Promise<void>;
    serviceWorker?: ServiceWorkerContainer;
}

interface ExtendedNotificationOptions extends NotificationOptions {
    actions?: Array<{ action: string; title: string }>;
}

interface ServiceWorkerClickMessage {
    type?: string;
    notificationId?: string;
    actionId?: string;
    deepLink?: RuntimeValue;
    payload?: RuntimeValue;
}

/**
 * Detects an Electron desktop preload notification bridge on the given `Document`'s window.
 */
export function DetectDesktopNotificationsBridge(doc: Document | null): DesktopPreloadNotificationsApi | null {
    const win = doc?.defaultView as WindowWithDesktopBridge | null | undefined;
    const notifications = win?.mjDesktopBridge?.Notifications;
    if (!notifications || typeof notifications !== 'object') {
        return null;
    }
    if (
        typeof notifications.Show !== 'function' ||
        typeof notifications.SetBadgeCount !== 'function' ||
        typeof notifications.OnActionClicked !== 'function'
    ) {
        return null;
    }
    return notifications;
}

/**
 * Auto-selects the appropriate {@link IOSNotificationHostAdapter} for the current runtime:
 * 1. {@link ElectronOSNotificationAdapter} when `window.mjDesktopBridge.Notifications` is present.
 * 2. {@link BrowserOSNotificationAdapter} when the Browser Web Notifications API is available.
 * 3. {@link UnsupportedOSNotificationAdapter} when running in SSR or an unsupported browser.
 */
export function CreateOSNotificationHostAdapter(doc: Document | null): IOSNotificationHostAdapter {
    const desktopBridge = DetectDesktopNotificationsBridge(doc);
    if (desktopBridge) {
        return new ElectronOSNotificationAdapter(desktopBridge, doc);
    }
    const win = doc?.defaultView;
    if (doc && win && typeof win.Notification === 'function') {
        return new BrowserOSNotificationAdapter(doc);
    }
    return new UnsupportedOSNotificationAdapter();
}

/**
 * No-op {@link IOSNotificationHostAdapter} used under SSR or browsers without Web Notifications.
 */
export class UnsupportedOSNotificationAdapter implements IOSNotificationHostAdapter {
    public readonly HostKind: OSNotificationHostKind = 'browser';

    public async GetPermissionState(): Promise<OSNotificationPermission> {
        return 'unsupported';
    }

    public async RequestPermission(): Promise<OSNotificationPermission> {
        return 'unsupported';
    }

    public async Show(_payload: OSNotificationPayload): Promise<OSNotificationDispatchResult> {
        return { Delivered: false, SuppressedReason: 'unsupported' };
    }

    public async Dismiss(_idOrTag: string): Promise<void> {
        return;
    }

    public async SetBadgeCount(_count: number): Promise<void> {
        return;
    }

    public OnClick(_listener: OSNotificationClickListener): OSNotificationUnsubscribe {
        return () => undefined;
    }
}

/**
 * Electron desktop {@link IOSNotificationHostAdapter} delegating to `window.mjDesktopBridge.Notifications`
 * (`DesktopNotificationManager` IPC + OS dock/taskbar badge count).
 */
export class ElectronOSNotificationAdapter implements IOSNotificationHostAdapter {
    public readonly HostKind: OSNotificationHostKind = 'electron';
    private readonly listeners = new Set<OSNotificationClickListener>();
    private readonly payloadCache = new Map<string, OSNotificationPayload>();
    private bridgeUnsubscribe: (() => void) | null = null;

    constructor(
        private readonly bridge: DesktopPreloadNotificationsApi,
        private readonly doc: Document | null = null
    ) {}

    public async GetPermissionState(): Promise<OSNotificationPermission> {
        return 'granted';
    }

    public async RequestPermission(): Promise<OSNotificationPermission> {
        return 'granted';
    }

    public async Show(payload: OSNotificationPayload): Promise<OSNotificationDispatchResult> {
        if (!IsOSNotificationPayload(payload)) {
            return {
                Delivered: false,
                SuppressedReason: 'error',
                ErrorMessage: 'Invalid OS notification payload.',
            };
        }

        const cacheKey = payload.Tag ?? payload.Id;
        this.payloadCache.set(cacheKey, payload);

        try {
            await this.bridge.Show(serializeDesktopPayload(payload));
            return {
                Delivered: true,
                NotificationId: payload.Id,
            };
        } catch (error: unknown) {
            this.payloadCache.delete(cacheKey);
            return {
                Delivered: false,
                SuppressedReason: 'error',
                ErrorMessage: error instanceof Error ? error.message : String(error),
            };
        }
    }

    public async Dismiss(idOrTag: string): Promise<void> {
        if (!idOrTag) {
            return;
        }
        this.payloadCache.delete(idOrTag);
    }

    public async SetBadgeCount(count: number): Promise<void> {
        const normalized = NormalizeBadgeCount(count);
        await this.bridge.SetBadgeCount(normalized);
    }

    public OnClick(listener: OSNotificationClickListener): OSNotificationUnsubscribe {
        this.listeners.add(listener);
        this.ensureBridgeSubscription();
        let active = true;
        return () => {
            if (!active) {
                return;
            }
            active = false;
            this.listeners.delete(listener);
            if (this.listeners.size === 0 && this.bridgeUnsubscribe) {
                this.bridgeUnsubscribe();
                this.bridgeUnsubscribe = null;
            }
        };
    }

    private ensureBridgeSubscription(): void {
        if (this.bridgeUnsubscribe) {
            return;
        }
        this.bridgeUnsubscribe = this.bridge.OnActionClicked((rawEvent) => {
            this.handleBridgeActionEvent(rawEvent);
        });
    }

    private handleBridgeActionEvent(rawEvent: JsonValue | undefined): void {
        const clickEvent = this.buildClickEventFromDesktopPayload(rawEvent);
        if (!clickEvent) {
            return;
        }
        this.focusWindow();
        for (const listener of this.listeners) {
            listener(clickEvent);
        }
    }

    private buildClickEventFromDesktopPayload(rawEvent: JsonValue | undefined): OSNotificationClickEvent | null {
        if (!isJsonObject(rawEvent)) {
            return null;
        }
        const tag = readNonEmptyString(rawEvent, 'Tag');
        const actionItem = isJsonObject(rawEvent['ActionItem']) ? rawEvent['ActionItem'] : null;
        const actionId = actionItem ? readNonEmptyString(actionItem, 'ActionId') : undefined;
        const rawDeepLinkUrl = readNonEmptyString(rawEvent, 'DeepLinkUrl')
            ?? (actionItem ? readNonEmptyString(actionItem, 'DeepLinkUrl') : undefined);

        const cached = tag ? this.payloadCache.get(tag) : undefined;
        if (tag) {
            this.payloadCache.delete(tag);
        }

        const matchedAction = cached?.Actions?.find((a) => a.Id === actionId);
        const resolvedDeepLink = this.resolveDesktopDeepLink(matchedAction?.DeepLink ?? cached?.DeepLink, rawDeepLinkUrl);
        const payload: OSNotificationPayload = cached ?? {
            Id: tag ?? 'desktop-notification',
            Title: 'Notification',
            Body: '',
            ...(tag ? { Tag: tag } : {}),
            ...(resolvedDeepLink ? { DeepLink: resolvedDeepLink } : {}),
        };

        return {
            Payload: payload,
            ...(actionId ? { ActionId: actionId } : {}),
            ...(resolvedDeepLink ? { DeepLink: resolvedDeepLink } : {}),
        };
    }

    private resolveDesktopDeepLink(
        fallback: OSNotificationDeepLink | undefined,
        rawDeepLinkUrl: string | undefined
    ): OSNotificationDeepLink | undefined {
        if (rawDeepLinkUrl) {
            const candidate: OSNotificationDeepLink = fallback
                ? { ...fallback, Url: rawDeepLinkUrl }
                : { Url: rawDeepLinkUrl };
            if (IsOSNotificationDeepLink(candidate)) {
                return candidate;
            }
        }
        return fallback;
    }

    private focusWindow(): void {
        try {
            this.doc?.defaultView?.focus?.();
        } catch {
            // Best-effort window focus; Electron main process also raises the window.
        }
    }
}

/**
 * Browser Web Notifications API + optional Service Worker `showNotification` + App Badging API
 * implementation of {@link IOSNotificationHostAdapter}, scoped to an injected `Document`.
 */
export class BrowserOSNotificationAdapter implements IOSNotificationHostAdapter {
    public readonly HostKind: OSNotificationHostKind = 'browser';
    private readonly listeners = new Set<OSNotificationClickListener>();
    private readonly activeNotifications = new Map<string, Notification>();
    private swMessageHandler: ((event: MessageEvent<ServiceWorkerClickMessage>) => void) | null = null;

    constructor(private readonly doc: Document) {}

    public async GetPermissionState(): Promise<OSNotificationPermission> {
        const win = this.doc.defaultView;
        if (!win || typeof win.Notification !== 'function') {
            return 'unsupported';
        }
        const permission: RuntimeValue = win.Notification.permission;
        return IsOSNotificationPermission(permission) ? permission : 'default';
    }

    public async RequestPermission(): Promise<OSNotificationPermission> {
        const win = this.doc.defaultView;
        if (!win || typeof win.Notification !== 'function') {
            return 'unsupported';
        }
        if (typeof win.Notification.requestPermission !== 'function') {
            return this.GetPermissionState();
        }
        const result: RuntimeValue = await win.Notification.requestPermission();
        return IsOSNotificationPermission(result) ? result : 'default';
    }

    public async Show(payload: OSNotificationPayload): Promise<OSNotificationDispatchResult> {
        if (!IsOSNotificationPayload(payload)) {
            return {
                Delivered: false,
                SuppressedReason: 'error',
                ErrorMessage: 'Invalid OS notification payload.',
            };
        }

        const permission = await this.GetPermissionState();
        if (permission === 'unsupported') {
            return { Delivered: false, SuppressedReason: 'unsupported' };
        }
        if (permission === 'denied') {
            return { Delivered: false, SuppressedReason: 'permission-denied' };
        }
        if (permission !== 'granted') {
            return { Delivered: false, SuppressedReason: 'permission-default' };
        }

        const swRegistration = await this.getActiveServiceWorkerRegistration();
        if (swRegistration && typeof swRegistration.showNotification === 'function') {
            return this.showViaServiceWorker(swRegistration, payload);
        }
        return this.showViaWindowNotification(payload);
    }

    public async Dismiss(idOrTag: string): Promise<void> {
        if (!idOrTag) {
            return;
        }
        const active = this.activeNotifications.get(idOrTag);
        if (active) {
            active.close();
            this.activeNotifications.delete(idOrTag);
        }

        const swRegistration = await this.getActiveServiceWorkerRegistration();
        if (swRegistration && typeof swRegistration.getNotifications === 'function') {
            try {
                const notifications = await swRegistration.getNotifications({ tag: idOrTag });
                for (const item of notifications) {
                    item.close();
                }
            } catch {
                // Ignore SW notification lookup failures during best-effort dismiss.
            }
        }
    }

    public async SetBadgeCount(count: number): Promise<void> {
        const nav = this.getBadgeNavigator();
        if (!nav) {
            return;
        }
        const normalized = NormalizeBadgeCount(count);
        try {
            if (normalized > 0 && typeof nav.setAppBadge === 'function') {
                await nav.setAppBadge(normalized);
            } else if (normalized === 0 && typeof nav.clearAppBadge === 'function') {
                await nav.clearAppBadge();
            }
        } catch {
            // App Badging API is best-effort and may reject on unsupported/uninstalled contexts.
        }
    }

    public OnClick(listener: OSNotificationClickListener): OSNotificationUnsubscribe {
        this.listeners.add(listener);
        this.ensureServiceWorkerMessageListener();
        let active = true;
        return () => {
            if (!active) {
                return;
            }
            active = false;
            this.listeners.delete(listener);
            if (this.listeners.size === 0) {
                this.detachServiceWorkerMessageListener();
            }
        };
    }

    private async showViaServiceWorker(
        registration: ServiceWorkerRegistration,
        payload: OSNotificationPayload
    ): Promise<OSNotificationDispatchResult> {
        try {
            const options = this.buildBrowserNotificationOptions(payload, true);
            await registration.showNotification(payload.Title, options);
            return {
                Delivered: true,
                NotificationId: payload.Id,
            };
        } catch (error: unknown) {
            // Fall back to direct window Notification if SW showNotification rejects
            const fallbackResult = this.showViaWindowNotification(payload);
            if (fallbackResult.Delivered) {
                return fallbackResult;
            }
            return {
                Delivered: false,
                SuppressedReason: 'error',
                ErrorMessage: error instanceof Error ? error.message : String(error),
            };
        }
    }

    private showViaWindowNotification(payload: OSNotificationPayload): OSNotificationDispatchResult {
        const win = this.doc.defaultView;
        if (!win || typeof win.Notification !== 'function') {
            return { Delivered: false, SuppressedReason: 'unsupported' };
        }
        try {
            const options = this.buildBrowserNotificationOptions(payload, false);
            const instance = new win.Notification(payload.Title, options);
            const trackKey = payload.Tag ?? payload.Id;
            this.activeNotifications.set(trackKey, instance);

            instance.onclick = () => {
                win.focus?.();
                instance.close();
                this.activeNotifications.delete(trackKey);
                this.emitClick({
                    Payload: payload,
                    ...(payload.DeepLink ? { DeepLink: payload.DeepLink } : {}),
                });
            };
            instance.onclose = () => {
                if (this.activeNotifications.get(trackKey) === instance) {
                    this.activeNotifications.delete(trackKey);
                }
            };

            return {
                Delivered: true,
                NotificationId: payload.Id,
            };
        } catch (error: unknown) {
            return {
                Delivered: false,
                SuppressedReason: 'error',
                ErrorMessage: error instanceof Error ? error.message : String(error),
            };
        }
    }

    private buildBrowserNotificationOptions(
        payload: OSNotificationPayload,
        includeActions: boolean
    ): ExtendedNotificationOptions {
        const options: ExtendedNotificationOptions = {
            body: payload.Body,
            tag: payload.Tag ?? payload.Id,
            ...(payload.IconUrl ? { icon: payload.IconUrl } : {}),
            ...(payload.Silent !== undefined ? { silent: payload.Silent } : {}),
            ...(payload.RequireInteraction !== undefined ? { requireInteraction: payload.RequireInteraction } : {}),
            data: {
                NotificationId: payload.Id,
                ...(payload.DeepLink ? { DeepLink: payload.DeepLink } : {}),
                ...(payload.Data ? { Data: payload.Data } : {}),
                Payload: payload,
            },
        };
        if (includeActions && payload.Actions && payload.Actions.length > 0) {
            options.actions = payload.Actions.map((action) => ({
                action: action.Id,
                title: action.Title,
            }));
        }
        return options;
    }

    private async getActiveServiceWorkerRegistration(): Promise<ServiceWorkerRegistration | null> {
        const sw = this.getBadgeNavigator()?.serviceWorker;
        if (!sw || typeof sw.getRegistration !== 'function') {
            return null;
        }
        try {
            const registration = await sw.getRegistration();
            return registration?.active ? registration : null;
        } catch {
            return null;
        }
    }

    private getBadgeNavigator(): BadgeCapableNavigator | null {
        const nav = this.doc.defaultView?.navigator;
        return nav ? (nav as BadgeCapableNavigator) : null;
    }

    private ensureServiceWorkerMessageListener(): void {
        if (this.swMessageHandler) {
            return;
        }
        const sw = this.getBadgeNavigator()?.serviceWorker;
        if (!sw || typeof sw.addEventListener !== 'function') {
            return;
        }
        this.swMessageHandler = (event: MessageEvent<ServiceWorkerClickMessage>) => {
            const data = event.data;
            if (!data || data.type !== 'mj:os-notification-click') {
                return;
            }
            const clickEvent = parseServiceWorkerClickEvent(data);
            if (!clickEvent) {
                return;
            }
            this.doc.defaultView?.focus?.();
            this.emitClick(clickEvent);
        };
        sw.addEventListener('message', this.swMessageHandler as EventListener);
    }

    private detachServiceWorkerMessageListener(): void {
        if (!this.swMessageHandler) {
            return;
        }
        const sw = this.getBadgeNavigator()?.serviceWorker;
        if (sw && typeof sw.removeEventListener === 'function') {
            sw.removeEventListener('message', this.swMessageHandler as EventListener);
        }
        this.swMessageHandler = null;
    }

    private emitClick(event: OSNotificationClickEvent): void {
        for (const listener of this.listeners) {
            listener(event);
        }
    }
}

function serializeDesktopPayload(payload: OSNotificationPayload): JsonObject {
    const serialized: JsonObject = {
        Title: payload.Title,
        Body: payload.Body,
        Tag: payload.Tag ?? payload.Id,
    };
    if (payload.Silent !== undefined) {
        serialized['Silent'] = payload.Silent;
    }
    if (payload.Urgent !== undefined) {
        serialized['Urgent'] = payload.Urgent;
    }
    const clickDeepLink = payload.DeepLink?.Url ?? payload.DeepLink?.Route;
    if (clickDeepLink) {
        serialized['ClickDeepLinkUrl'] = clickDeepLink;
    }
    if (payload.Actions && payload.Actions.length > 0) {
        serialized['Actions'] = payload.Actions.map((action) => {
            const actionObj: JsonObject = {
                Label: action.Title,
                ActionId: action.Id,
            };
            const actionUrl = action.DeepLink?.Url ?? action.DeepLink?.Route;
            if (actionUrl) {
                actionObj['DeepLinkUrl'] = actionUrl;
            }
            return actionObj;
        });
    }
    return serialized;
}

function parseServiceWorkerClickEvent(message: ServiceWorkerClickMessage): OSNotificationClickEvent | null {
    const payload = IsOSNotificationPayload(message.payload)
        ? message.payload
        : {
            Id: typeof message.notificationId === 'string' && message.notificationId.trim().length > 0
                ? message.notificationId.trim()
                : 'sw-notification',
            Title: 'Notification',
            Body: '',
        };
    const deepLink = IsOSNotificationDeepLink(message.deepLink)
        ? message.deepLink
        : payload.DeepLink;
    const actionId = typeof message.actionId === 'string' && message.actionId.trim().length > 0
        ? message.actionId.trim()
        : undefined;

    return {
        Payload: payload,
        ...(actionId ? { ActionId: actionId } : {}),
        ...(deepLink ? { DeepLink: deepLink } : {}),
    };
}

function isJsonObject(value: JsonValue | undefined): value is JsonObject {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function readNonEmptyString(obj: JsonObject, key: string): string | undefined {
    const raw = obj[key];
    if (typeof raw !== 'string') {
        return undefined;
    }
    const trimmed = raw.trim();
    return trimmed.length > 0 ? trimmed : undefined;
}
