/**
 * Boot-time push-notification registration AND notification tap deep-link routing.
 *
 * Installs the foreground notification handler on mount, registers this device's push token
 * into `MJ: User Push Devices` once the MJ provider is `ready` and the user has push enabled,
 * and subscribes to both warm-start (`addNotificationResponseReceivedListener`) and cold-start
 * (`getLastNotificationResponseAsync`) notification taps to route `OSNotificationDeepLink`
 * payloads to the matching Expo Router screen.
 */
import { useCallback, useEffect, useRef } from 'react';
import { router, type Href } from 'expo-router';
import * as Notifications from 'expo-notifications';
import { useMMKVBoolean } from 'react-native-mmkv';
import type { RuntimeValue } from '@memberjunction/interactive-component-types';
import { PrefsStorage, PrefKeys } from '@/data/preferences';
import { CountUnreadNotificationsFromMJ } from '@/data/services/inbox';
import { MobileInboxStore } from '@/inbox/inbox-store';
import { useMJ } from '@/providers/mj-provider';
import {
    ExtractDeepLinkFromNotificationData,
    ResolveMobileRouteFromDeepLink,
    type MobileDeepLinkTarget,
} from '@/data/services/notification-deep-link';
import { RegisterBackgroundNotificationSyncTask } from '@/data/services/background-notification-task';
import {
    ConfigureNotificationHandler,
    EnsureAndroidNotificationChannels,
    GetExpoPushToken,
    HandleSilentNotificationSync,
    RegisterDeviceToken,
    RegisterForPushNotifications,
    SetAppBadgeCount,
} from '@/data/services/notifications';

function navigateToDeepLinkTarget(target: MobileDeepLinkTarget): void {
    if (target.IsPluginRoute === true) {
        router.push(
            (target.Params && Object.keys(target.Params).length > 0
                ? { pathname: target.Pathname, params: { ...target.Params } }
                : { pathname: target.Pathname }) as Href,
        );
        return;
    }
    switch (target.Pathname) {
        case '/(tabs)/(inbox)/inbox': {
            const inboxParams: Record<string, string> = {};
            if (target.Params?.NotificationId) {
                inboxParams.notificationId = target.Params.NotificationId;
            }
            if (target.Params?.ThreadKey) {
                inboxParams.threadKey = target.Params.ThreadKey;
            }
            router.push(
                (Object.keys(inboxParams).length > 0
                    ? { pathname: '/(tabs)/(inbox)/inbox', params: inboxParams }
                    : { pathname: '/(tabs)/(inbox)/inbox' }) as Href,
            );
            break;
        }
        case '/chat/[id]':
            router.push({ pathname: '/chat/[id]', params: { id: target.Params.Id } });
            break;
        case '/explorer/dashboard/[id]':
            router.push({ pathname: '/explorer/dashboard/[id]', params: { id: target.Params.Id } });
            break;
        case '/explorer/record/[id]':
            router.push({
                pathname: '/explorer/record/[id]',
                params: target.Params.Entity
                    ? { id: target.Params.Id, entity: target.Params.Entity }
                    : { id: target.Params.Id },
            });
            break;
        case '/apps/[appId]':
            router.push({ pathname: '/apps/[appId]', params: { appId: target.Params.AppId } });
            break;
    }
}

/**
 * Effect-only hook that performs one-time push registration when the provider
 * is ready and wires warm-start + cold-start notification tap deep links.
 * Rendered via {@link PushNotificationsBoot}.
 */
export function UsePushRegistration(): void {
    const { status, stampedBrand } = useMJ();
    const enabledModules = stampedBrand.Capabilities.EnabledModules ?? null;
    const [pushOn] = useMMKVBoolean(PrefKeys.pushNotifications, PrefsStorage);
    const registeredRef = useRef(false);
    const handledResponseIdsRef = useRef<Set<string>>(new Set());
    const pendingTargetRef = useRef<MobileDeepLinkTarget | null>(null);
    const statusRef = useRef(status);
    statusRef.current = status;
    const enabledModulesRef = useRef(enabledModules);
    enabledModulesRef.current = enabledModules;

    const handleNotificationResponse = useCallback(
        (response: Notifications.NotificationResponse | null | undefined) => {
            if (!response) return;
            try {
                const requestId = response.notification?.request?.identifier;
                if (requestId && handledResponseIdsRef.current.has(requestId)) {
                    return;
                }
                const rawData = response.notification?.request?.content?.data as RuntimeValue;
                const deepLink = ExtractDeepLinkFromNotificationData(rawData);
                const target = ResolveMobileRouteFromDeepLink(deepLink, enabledModulesRef.current);
                if (!target) return;

                if (requestId) {
                    handledResponseIdsRef.current.add(requestId);
                }
                if (statusRef.current === 'ready') {
                    navigateToDeepLinkTarget(target);
                } else {
                    pendingTargetRef.current = target;
                }
            } catch (error) {
                console.warn('[push] failed to handle notification response:', error);
            }
        },
        [],
    );

    // Foreground handler, Android priority channels, and background silent sync task should be active regardless of registration state.
    useEffect(() => {
        ConfigureNotificationHandler();
        void EnsureAndroidNotificationChannels();
        void RegisterBackgroundNotificationSyncTask();
    }, []);

    // Keep native iOS/Android app icon badge synchronized using the exact same authoritative
    // `UserID=... AND Unread=1` count_only query as NotificationEngine on the server so client
    // refreshes/mark-reads never disagree with server push badges.
    useEffect(() => {
        if (status !== 'ready') {
            return;
        }
        let cancelled = false;
        let lastObservedStoreKey: string | null = null;
        let lastAppliedBadge: number | null = null;
        let syncSeq = 0;

        const syncAuthoritativeBadge = (): void => {
            const seq = ++syncSeq;
            void CountUnreadNotificationsFromMJ().then((count) => {
                if (cancelled || seq !== syncSeq || count === null) {
                    return;
                }
                if (count !== lastAppliedBadge) {
                    lastAppliedBadge = count;
                    void SetAppBadgeCount(count);
                }
            });
        };

        const onStoreChange = (): void => {
            const snap = MobileInboxStore.Instance.GetSnapshot();
            const key = `${snap.Loaded}:${snap.NotificationsUnreadCount}`;
            if (key === lastObservedStoreKey) {
                return;
            }
            lastObservedStoreKey = key;
            if (snap.Loaded) {
                syncAuthoritativeBadge();
            }
        };

        syncAuthoritativeBadge();
        const unsubscribe = MobileInboxStore.Instance.Subscribe(onStoreChange);
        return () => {
            cancelled = true;
            unsubscribe();
        };
    }, [status]);

    // Incoming notification listener handles silent badge/dismissal sync pushes (`mj:notification-sync`).
    useEffect(() => {
        if (typeof Notifications.addNotificationReceivedListener !== 'function') {
            return;
        }
        const subscription = Notifications.addNotificationReceivedListener((notification) => {
            const rawData = notification?.request?.content?.data;
            void HandleSilentNotificationSync(rawData);
        });
        return () => {
            subscription?.remove?.();
        };
    }, []);

    // OS push token rotation listener: re-mint and persist the Expo push token when APNs/FCM rotates credentials.
    useEffect(() => {
        if (status !== 'ready' || !pushOn) {
            return;
        }
        if (typeof Notifications.addPushTokenListener !== 'function') {
            return;
        }
        const subscription = Notifications.addPushTokenListener(() => {
            void (async () => {
                const rotatedToken = await GetExpoPushToken();
                if (rotatedToken) {
                    await RegisterDeviceToken(rotatedToken);
                }
            })();
        });
        return () => {
            subscription?.remove?.();
        };
    }, [status, pushOn]);

    // Warm-start / background tap listener.
    useEffect(() => {
        if (typeof Notifications.addNotificationResponseReceivedListener !== 'function') {
            return;
        }
        const subscription = Notifications.addNotificationResponseReceivedListener((response) => {
            handleNotificationResponse(response);
        });
        return () => {
            subscription?.remove?.();
        };
    }, [handleNotificationResponse]);

    // Cold-start tap check + flush any tap queued while booting.
    useEffect(() => {
        if (status !== 'ready') return;
        if (pendingTargetRef.current) {
            const target = pendingTargetRef.current;
            pendingTargetRef.current = null;
            navigateToDeepLinkTarget(target);
            return;
        }
        if (typeof Notifications.getLastNotificationResponseAsync !== 'function') {
            return;
        }
        let cancelled = false;
        void Notifications.getLastNotificationResponseAsync()
            .then((response) => {
                if (!cancelled) {
                    handleNotificationResponse(response);
                }
            })
            .catch((error) => {
                console.warn('[push] getLastNotificationResponseAsync failed:', error);
            });
        return () => {
            cancelled = true;
        };
    }, [status, handleNotificationResponse]);

    // Re-arm registration whenever the preference is turned off or user signs out.
    useEffect(() => {
        if (!pushOn || status !== 'ready') {
            registeredRef.current = false;
        }
    }, [pushOn, status]);

    useEffect(() => {
        if (status !== 'ready' || !pushOn || registeredRef.current) return;
        registeredRef.current = true;
        void (async () => {
            const result = await RegisterForPushNotifications();
            console.log('[push] boot registration:', result);
        })();
    }, [status, pushOn]);
}

/** @deprecated Use {@link UsePushRegistration}. */
export function usePushRegistration(): void {
    return UsePushRegistration();
}

/**
 * Zero-render component that runs {@link UsePushRegistration}. Mount it inside
 * the MJ provider (so `useMJ()` is available) alongside the router stack.
 */
export function PushNotificationsBoot(): null {
    UsePushRegistration();
    return null;
}
