import { DOCUMENT } from '@angular/common';
import { Injectable, InjectionToken, OnDestroy, inject } from '@angular/core';
import { IMetadataProvider, LogError, Metadata, RunView } from '@memberjunction/core';
import { MJUserPushDeviceEntity, UserInfoEngine } from '@memberjunction/core-entities';
import { EscapeSQLString } from '@memberjunction/global';
import {
    IOSNotificationHostAdapter,
    OSNotificationClickEvent,
    OSNotificationClickListener,
    OSNotificationDispatchResult,
    OSNotificationHostKind,
    OSNotificationPayload,
    OSNotificationPermission,
    OSNotificationUnsubscribe,
} from '@memberjunction/interactive-component-types';
import { BehaviorSubject, Observable, Subject, Subscription, combineLatest } from 'rxjs';
import { map } from 'rxjs/operators';
import { CreateOSNotificationHostAdapter } from './os-notification-adapters';

/**
 * InjectionToken for the underlying {@link IOSNotificationHostAdapter} used by
 * {@link OSNotificationService}. Defaults to auto-detection via
 * {@link CreateOSNotificationHostAdapter} (Electron → Browser → Unsupported).
 */
export const OS_NOTIFICATION_HOST_ADAPTER = new InjectionToken<IOSNotificationHostAdapter>(
    'MJ_OS_NOTIFICATION_HOST_ADAPTER',
    {
        providedIn: 'root',
        factory: () => CreateOSNotificationHostAdapter(inject(DOCUMENT, { optional: true })),
    }
);

/**
 * Options controlling OS notification delivery in {@link OSNotificationService.Dispatch}.
 */
export interface OSNotificationDispatchOptions {
    /**
     * When true, fires the OS notification even when the browser tab/window is currently
     * visible and focused (e.g., for user-initiated "Send test notification" actions).
     * Defaults to `false` to prevent duplicate toast + OS banner spam while active.
     */
    readonly ForceOS?: boolean;
}

/**
 * Options for registering a Web Push subscription in `MJ: User Push Devices`.
 */
export interface WebPushSubscribeOptions {
    /** Optional non-default metadata provider for multi-provider clients. */
    readonly Provider?: IMetadataProvider;
    /** Optional human-readable device label saved to `DeviceName`. */
    readonly DeviceName?: string;
    /** Optional white-label application slug saved to `AppSlug`. */
    readonly AppSlug?: string;
    /** Optional stable per-installation identifier saved to `InstallationID`. */
    readonly InstallationID?: string;
}

/**
 * Outcome returned by {@link OSNotificationService.SubscribeWebPush}.
 */
export interface WebPushSubscribeResult {
    readonly Success: boolean;
    readonly Endpoint?: string;
    readonly DeviceId?: string;
    readonly ErrorMessage?: string;
}

interface StoredOSNotificationPrefs {
    BannerDismissed?: boolean;
    Enabled?: boolean;
}

const MAX_DEVICE_TOKEN_LENGTH = 400; // Matches MJ: User Push Devices DeviceToken nvarchar(400) schema limit
const BASE64_PADDING_MODULUS = 4; // RFC 4648 base64url padding block size (4 characters per 3-byte quantum)

/**
 * Generic Angular OS-level notification service implementing/wrapping the L0
 * {@link IOSNotificationHostAdapter} contract across Electron Desktop, Browser Web Notifications,
 * Service Worker notifications, and unsupported/SSR runtimes.
 *
 * Key guarantees:
 * - Never prompts for notification permission automatically on page load.
 * - Unfocused-only smart dispatch: suppresses OS banners while the tab/window is visible and
 *   focused unless `ForceOS: true`, preventing duplicate in-app toast + OS banner spam.
 * - Persists user opt-in/opt-out and banner dismissal via `UserInfoEngine.Instance`
 *   (`MJ: User Settings`) — never browser Web Storage.
 * - Bridges notification click events to `Click$` / `OnDeepLinkClick` after focusing the window.
 */
@Injectable({ providedIn: 'root' })
export class OSNotificationService implements IOSNotificationHostAdapter, OnDestroy {
    public static readonly USER_SETTING_KEY = 'mj.osNotifications.preferences.v1';

    private readonly doc: Document | null = inject(DOCUMENT, { optional: true });
    private readonly adapter: IOSNotificationHostAdapter = inject(OS_NOTIFICATION_HOST_ADAPTER);

    private readonly permissionState$ = new BehaviorSubject<OSNotificationPermission>('default');
    private readonly bannerDismissed$ = new BehaviorSubject<boolean>(false);
    private readonly enabledPreference$ = new BehaviorSubject<boolean>(true);
    private readonly click$ = new Subject<OSNotificationClickEvent>();

    private readonly adapterClickUnsubscribe: OSNotificationUnsubscribe;
    private readonly cleanupDomListeners: Array<() => void> = [];
    private prefsLoaded = false;

    /**
     * Optional host callback invoked whenever the user clicks an OS notification or one of its
     * interactive actions (e.g., wired by Explorer to `NavigationService`).
     */
    public OnDeepLinkClick?: (event: OSNotificationClickEvent) => void;

    /** Observable stream of the current OS notification permission state. */
    public readonly PermissionState$: Observable<OSNotificationPermission> = this.permissionState$.asObservable();

    /** Observable stream indicating whether the user dismissed the permission banner. */
    public readonly BannerDismissed$: Observable<boolean> = this.bannerDismissed$.asObservable();

    /** Observable stream indicating whether the user has OS notifications enabled on this profile. */
    public readonly EnabledPreference$: Observable<boolean> = this.enabledPreference$.asObservable();

    /** Observable stream of OS notification click events (body or action buttons). */
    public readonly Click$: Observable<OSNotificationClickEvent> = this.click$.asObservable();

    /**
     * Emits `true` only when the permission banner should be offered inside the Notification Bell
     * popover: permission is `'default'` (not yet decided) and the user has not dismissed the banner.
     */
    public readonly ShouldShowPermissionBanner$: Observable<boolean> = combineLatest([
        this.permissionState$,
        this.bannerDismissed$,
    ]).pipe(map(([permission, dismissed]) => permission === 'default' && !dismissed));

    constructor() {
        this.loadPreferencesFromEngine();
        void this.RefreshPermissionState();

        this.adapterClickUnsubscribe = this.adapter.OnClick((event) => {
            this.click$.next(event);
            this.OnDeepLinkClick?.(event);
        });

        this.attachFocusRefreshListeners();
    }

    /** Host runtime backing the active adapter (`'browser' | 'electron' | 'mobile'`). */
    public get HostKind(): OSNotificationHostKind {
        return this.adapter.HostKind;
    }

    /** Synchronous snapshot of the latest known permission state. */
    public get CurrentPermissionState(): OSNotificationPermission {
        return this.permissionState$.value;
    }

    /** Synchronous snapshot of whether the permission banner was dismissed. */
    public get IsBannerDismissed(): boolean {
        return this.bannerDismissed$.value;
    }

    /** Synchronous snapshot of the user's OS notification enabled toggle. */
    public get IsEnabledPreference(): boolean {
        return this.enabledPreference$.value;
    }

    /** Queries the underlying host adapter for current OS permission state and updates `PermissionState$`. */
    public async GetPermissionState(): Promise<OSNotificationPermission> {
        const state = await this.adapter.GetPermissionState();
        if (this.permissionState$.value !== state) {
            this.permissionState$.next(state);
        }
        return state;
    }

    /** Refreshes `PermissionState$` and reloads persisted user settings from `UserInfoEngine`. */
    public async RefreshPermissionState(): Promise<OSNotificationPermission> {
        this.loadPreferencesFromEngine();
        return this.GetPermissionState();
    }

    /**
     * Prompts the user for OS notification permission (must be called from an explicit user gesture).
     * Automatically clears banner dismissal and enables preference when granted.
     */
    public async RequestPermission(): Promise<OSNotificationPermission> {
        const state = await this.adapter.RequestPermission();
        this.permissionState$.next(state);
        if (state === 'granted') {
            this.enabledPreference$.next(true);
            this.savePreferencesToEngine();
        }
        return state;
    }

    /**
     * Dispatches an OS-level notification honoring the unfocused-only smart dispatch rule.
     * Delegates to {@link Dispatch} with `{ ForceOS: false }`.
     */
    public async Show(payload: OSNotificationPayload): Promise<OSNotificationDispatchResult> {
        return this.Dispatch(payload, { ForceOS: false });
    }

    /**
     * Dispatches an OS-level notification with smart focus gating:
     * - Suppresses (`'do-not-disturb'`) when the user toggled OS notifications off in Settings.
     * - Suppresses (`'window-focused'`) when the tab/window is visible and focused unless `ForceOS: true`.
     * - Delegates to the selected host adapter (Electron / Browser / Unsupported).
     */
    public async Dispatch(
        payload: OSNotificationPayload,
        options?: OSNotificationDispatchOptions
    ): Promise<OSNotificationDispatchResult> {
        this.loadPreferencesFromEngine();

        if (!this.enabledPreference$.value && !options?.ForceOS) {
            return { Delivered: false, SuppressedReason: 'do-not-disturb' };
        }

        const forceOS = options?.ForceOS === true;
        if (!forceOS && !this.IsWindowUnfocused()) {
            return { Delivered: false, SuppressedReason: 'window-focused' };
        }

        const result = await this.adapter.Show(payload);
        if (result.SuppressedReason === 'permission-denied') {
            this.permissionState$.next('denied');
        } else if (result.SuppressedReason === 'permission-default') {
            this.permissionState$.next('default');
        } else if (result.SuppressedReason === 'unsupported') {
            this.permissionState$.next('unsupported');
        }
        return result;
    }

    /** Dismisses an active OS notification by its `Id` or `Tag` when supported by the host. */
    public async Dismiss(idOrTag: string): Promise<void> {
        await this.adapter.Dismiss(idOrTag);
    }

    /** Updates the OS app-icon / dock / taskbar unread badge count (`0` clears the badge). */
    public async SetBadgeCount(count: number): Promise<void> {
        await this.adapter.SetBadgeCount(count);
    }

    /** Subscribes to OS notification click events; returns an idempotent unsubscribe handle. */
    public OnClick(listener: OSNotificationClickListener): OSNotificationUnsubscribe {
        const subscription = this.click$.subscribe(listener);
        let active = true;
        return () => {
            if (!active) {
                return;
            }
            active = false;
            subscription.unsubscribe();
        };
    }

    /**
     * Returns `true` when the browser tab is hidden (`document.hidden === true`) or the window
     * does not currently have OS focus (`document.hasFocus() === false`).
     */
    public IsWindowUnfocused(): boolean {
        if (!this.doc) {
            return true;
        }
        if (this.doc.hidden === true || this.doc.visibilityState === 'hidden') {
            return true;
        }
        if (typeof this.doc.hasFocus === 'function') {
            return !this.doc.hasFocus();
        }
        return false;
    }

    /** Persists dismissal of the permission prompt banner in `MJ: User Settings`. */
    public DismissBanner(): void {
        this.bannerDismissed$.next(true);
        this.savePreferencesToEngine();
    }

    /** Clears dismissal of the permission prompt banner so it can appear again. */
    public ResetBannerDismissal(): void {
        this.bannerDismissed$.next(false);
        this.savePreferencesToEngine();
    }

    /** Enables or pauses OS-level notification dispatch for this user and persists via `UserInfoEngine`. */
    public SetEnabledPreference(enabled: boolean): void {
        this.enabledPreference$.next(enabled);
        this.savePreferencesToEngine();
    }

    /**
     * Subscribes the OS app/dock badge count to an observable unread counter stream.
     */
    public BindUnreadCount(unreadCount$: Observable<number>): Subscription {
        return unreadCount$.subscribe((count) => {
            void this.SetBadgeCount(count);
        });
    }

    /**
     * Subscribes the active Service Worker to Web Push using the given VAPID public key and
     * persists the subscription into `MJ: User Push Devices` (`Platform = 'Web'`, `Provider = 'WebPush'`).
     */
    public async SubscribeWebPush(
        vapidPublicKey: string,
        options?: WebPushSubscribeOptions
    ): Promise<WebPushSubscribeResult> {
        const trimmedKey = typeof vapidPublicKey === 'string' ? vapidPublicKey.trim() : '';
        if (!trimmedKey) {
            return { Success: false, ErrorMessage: 'VAPID public key is required.' };
        }

        const swContainer = this.doc?.defaultView?.navigator?.serviceWorker;
        if (!swContainer || typeof swContainer.getRegistration !== 'function') {
            return { Success: false, ErrorMessage: 'Service Worker is not supported in this browser.' };
        }

        const permission = await this.GetPermissionState();
        const effectivePermission = permission === 'default' ? await this.RequestPermission() : permission;
        if (effectivePermission !== 'granted') {
            return { Success: false, ErrorMessage: `Notification permission is ${effectivePermission}.` };
        }

        try {
            const registration = await swContainer.getRegistration();
            if (!registration || !registration.pushManager) {
                return { Success: false, ErrorMessage: 'No active Service Worker with PushManager found.' };
            }

            const expectedKeyBytes = decodeBase64UrlToUint8Array(trimmedKey);
            let existing = await registration.pushManager.getSubscription();
            if (existing && !isMatchingApplicationServerKey(existing.options?.applicationServerKey, expectedKeyBytes)) {
                await existing.unsubscribe();
                existing = null;
            }
            const subscription = existing ?? await registration.pushManager.subscribe({
                userVisibleOnly: true,
                applicationServerKey: expectedKeyBytes,
            });

            return await this.saveWebPushSubscription(subscription, options);
        } catch (error: unknown) {
            const message = error instanceof Error ? error.message : String(error);
            LogError(`[OSNotificationService] Web Push subscription failed: ${message}`);
            return { Success: false, ErrorMessage: message };
        }
    }

    public ngOnDestroy(): void {
        this.adapterClickUnsubscribe();
        for (const cleanup of this.cleanupDomListeners) {
            cleanup();
        }
        this.cleanupDomListeners.length = 0;
        this.click$.complete();
    }

    private async saveWebPushSubscription(
        subscription: PushSubscription,
        options?: WebPushSubscribeOptions
    ): Promise<WebPushSubscribeResult> {
        const endpoint = subscription.endpoint?.trim() ?? '';
        if (!endpoint) {
            return { Success: false, ErrorMessage: 'PushSubscription returned an empty endpoint.' };
        }
        if (endpoint.length > MAX_DEVICE_TOKEN_LENGTH) {
            return {
                Success: false,
                ErrorMessage: `Push endpoint exceeds maximum DeviceToken length (${MAX_DEVICE_TOKEN_LENGTH}).`,
            };
        }

        const provider = options?.Provider ?? Metadata.Provider;
        const currentUser = provider?.CurrentUser;
        if (!provider || !currentUser?.ID) {
            return { Success: false, ErrorMessage: 'No authenticated user available to register push device.' };
        }

        const device = await this.findOrCreateWebPushDevice(provider, currentUser.ID, endpoint, options?.InstallationID);
        if (!device) {
            return { Success: false, ErrorMessage: 'Unable to initialize MJ: User Push Devices record.' };
        }

        device.UserID = currentUser.ID;
        device.Platform = 'Web';
        device.Provider = 'WebPush';
        device.DeviceToken = endpoint;
        device.SubscriptionData = JSON.stringify(subscription.toJSON());
        device.IsActive = true;
        device.LastSeenAt = new Date();
        device.LastError = null;
        device.LastErrorAt = null;
        if (options?.DeviceName) {
            device.DeviceName = options.DeviceName;
        }
        if (options?.AppSlug) {
            device.AppSlug = options.AppSlug;
        }
        if (options?.InstallationID) {
            device.InstallationID = options.InstallationID;
        }

        const saved = await device.Save();
        if (!saved) {
            const errorDetail = device.LatestResult?.CompleteMessage ?? 'Unknown save error';
            LogError(`[OSNotificationService] Failed to save WebPush device: ${errorDetail}`);
            return { Success: false, ErrorMessage: errorDetail };
        }

        return {
            Success: true,
            Endpoint: endpoint,
            DeviceId: device.ID,
        };
    }

    private async findOrCreateWebPushDevice(
        provider: IMetadataProvider,
        userId: string,
        endpoint: string,
        installationId?: string
    ): Promise<MJUserPushDeviceEntity | null> {
        const rv = RunView.FromMetadataProvider(provider);
        const escapedUserId = EscapeSQLString(userId);
        const filterParts = [`UserID = '${escapedUserId}'`, `Provider = 'WebPush'`];
        if (installationId) {
            filterParts.push(`(InstallationID = '${EscapeSQLString(installationId)}' OR DeviceToken = '${EscapeSQLString(endpoint)}')`);
        } else {
            filterParts.push(`DeviceToken = '${EscapeSQLString(endpoint)}'`);
        }

        const existingResult = await rv.RunView<MJUserPushDeviceEntity>({
            EntityName: 'MJ: User Push Devices',
            ExtraFilter: filterParts.join(' AND '),
            ResultType: 'entity_object',
        });
        if (existingResult.Success && existingResult.Results.length > 0) {
            return existingResult.Results[0];
        }

        return provider.GetEntityObject<MJUserPushDeviceEntity>('MJ: User Push Devices', provider.CurrentUser);
    }

    private loadPreferencesFromEngine(): void {
        try {
            const raw = UserInfoEngine.Instance.GetSetting(OSNotificationService.USER_SETTING_KEY);
            if (!raw) {
                return;
            }
            const parsed = JSON.parse(raw) as StoredOSNotificationPrefs;
            if (typeof parsed.BannerDismissed === 'boolean') {
                this.bannerDismissed$.next(parsed.BannerDismissed);
            }
            if (typeof parsed.Enabled === 'boolean') {
                this.enabledPreference$.next(parsed.Enabled);
            }
            this.prefsLoaded = true;
        } catch {
            // UserInfoEngine may not be configured yet pre-auth or in isolated unit tests.
        }
    }

    private savePreferencesToEngine(): void {
        try {
            const payload: StoredOSNotificationPrefs = {
                BannerDismissed: this.bannerDismissed$.value,
                Enabled: this.enabledPreference$.value,
            };
            UserInfoEngine.Instance.SetSettingDebounced(
                OSNotificationService.USER_SETTING_KEY,
                JSON.stringify(payload)
            );
            this.prefsLoaded = true;
        } catch {
            // Best-effort persistence when UserInfoEngine is unavailable in tests.
        }
    }

    private attachFocusRefreshListeners(): void {
        const doc = this.doc;
        const win = doc?.defaultView;
        if (!doc || !win) {
            return;
        }
        const onRefresh = (): void => {
            if (!this.prefsLoaded) {
                this.loadPreferencesFromEngine();
            }
            void this.GetPermissionState();
        };
        if (typeof win.addEventListener === 'function') {
            win.addEventListener('focus', onRefresh);
            this.cleanupDomListeners.push(() => win.removeEventListener('focus', onRefresh));
        }
        if (typeof doc.addEventListener === 'function') {
            doc.addEventListener('visibilitychange', onRefresh);
            this.cleanupDomListeners.push(() => doc.removeEventListener('visibilitychange', onRefresh));
        }
    }
}

function isMatchingApplicationServerKey(
    existingKey: ArrayBuffer | ArrayBufferView | null | undefined,
    expectedBytes: Uint8Array
): boolean {
    if (!existingKey) {
        return true;
    }
    const existingBytes = existingKey instanceof ArrayBuffer
        ? new Uint8Array(existingKey)
        : ArrayBuffer.isView(existingKey)
            ? new Uint8Array(existingKey.buffer, existingKey.byteOffset, existingKey.byteLength)
            : null;
    if (!existingBytes) {
        return true;
    }
    if (existingBytes.length !== expectedBytes.length) {
        return false;
    }
    for (let i = 0; i < expectedBytes.length; i++) {
        if (existingBytes[i] !== expectedBytes[i]) {
            return false;
        }
    }
    return true;
}

function decodeBase64UrlToUint8Array(base64Url: string): Uint8Array<ArrayBuffer> {
    const padding = '='.repeat((BASE64_PADDING_MODULUS - (base64Url.length % BASE64_PADDING_MODULUS)) % BASE64_PADDING_MODULUS);
    const normalized = (base64Url + padding).replace(/-/g, '+').replace(/_/g, '/');
    const binary = globalThis.atob(normalized);
    const buffer = new ArrayBuffer(binary.length);
    const bytes = new Uint8Array(buffer);
    for (let i = 0; i < binary.length; i++) {
        bytes[i] = binary.charCodeAt(i);
    }
    return bytes;
}
