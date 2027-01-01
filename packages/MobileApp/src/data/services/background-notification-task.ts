/**
 * @fileoverview Background notification task for silent cross-device badge & lock-screen dismissal
 * (`type: 'mj:notification-sync'`).
 *
 * Registers an `expo-task-manager` task at module scope via {@link DefineBackgroundNotificationSyncTask}
 * and binds it to `expo-notifications` via `Notifications.registerTaskAsync(...)` so silent pushes
 * delivered while MobileApp is backgrounded or terminated still dismiss read/completed notifications
 * from the lock screen and synchronize the launcher badge.
 *
 * Platform delivery semantics:
 * - **iOS:** Silent pushes (`_contentAvailable: true` -> APNs `content-available: 1`, priority 5)
 *   are **best-effort** and subject to iOS background throttling (Apple recommends no more than
 *   2-3 per hour; rapid bursts are coalesced server-side into one payload). Even when iOS defers
 *   waking JS in the background, APNs still applies `aps.badge` natively.
 * - **Android:** Omitting `title`, `body`, and `sound` causes Expo Push API to send a headless
 *   FCM data-only message (no `notification` block), which invokes this background task without
 *   rendering an empty notification banner.
 */
import * as Notifications from 'expo-notifications';
import * as TaskManager from 'expo-task-manager';
import {
    HandleSilentNotificationSync,
    SILENT_NOTIFICATION_SYNC_TYPE,
} from '@/data/services/notifications';

/** Stable `expo-task-manager` task name for background silent notification sync. */
export const BACKGROUND_NOTIFICATION_SYNC_TASK = 'MJ_BACKGROUND_NOTIFICATION_SYNC';

function isPlainRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function tryParseJsonObject(raw: unknown): Record<string, unknown> | null {
    if (typeof raw !== 'string') {
        return null;
    }
    const trimmed = raw.trim();
    if (!trimmed.startsWith('{')) {
        return null;
    }
    try {
        const parsed: unknown = JSON.parse(trimmed);
        return isPlainRecord(parsed) ? parsed : null;
    } catch {
        return null;
    }
}

/**
 * Extracts a `{ type: 'mj:notification-sync', ... }` payload from any of the platform-specific
 * `Notifications.NotificationTaskPayload` shapes emitted by `expo-notifications`:
 * - Direct sync object `{ type: 'mj:notification-sync', ... }`
 * - Android headless FCM data message `{ notification: null, data: { dataString: '{"type":"mj:notification-sync",...}' } }`
 * - iOS APNs background userInfo `{ data: { body: { type: 'mj:notification-sync', ... } } }` (or JSON string `body`)
 * - Nested `{ notification: { request: { content: { data: ... } } } }`
 *
 * Returns `null` for `NotificationResponse` tap events (`actionIdentifier` present) or non-sync payloads.
 */
export function ExtractSilentSyncDataFromBackgroundTaskPayload(
    payload: unknown,
): Record<string, unknown> | null {
    if (!isPlainRecord(payload)) {
        return null;
    }
    // Ignore notification response (user tap/action) payloads; those are routed by UsePushRegistration.
    if ('actionIdentifier' in payload) {
        return null;
    }
    if (payload.type === SILENT_NOTIFICATION_SYNC_TYPE) {
        return payload;
    }

    const candidates: unknown[] = [];
    const dataField = payload.data;
    if (isPlainRecord(dataField)) {
        candidates.push(dataField);
        if (typeof dataField.dataString === 'string') {
            candidates.push(tryParseJsonObject(dataField.dataString));
        }
        if (isPlainRecord(dataField.body)) {
            candidates.push(dataField.body);
        } else if (typeof dataField.body === 'string') {
            candidates.push(tryParseJsonObject(dataField.body));
        }
    } else if (typeof dataField === 'string') {
        candidates.push(tryParseJsonObject(dataField));
    }

    const notifField = payload.notification;
    if (isPlainRecord(notifField)) {
        const request = notifField.request;
        if (isPlainRecord(request) && isPlainRecord(request.content)) {
            candidates.push(request.content.data);
        }
    }

    for (const candidate of candidates) {
        if (isPlainRecord(candidate) && candidate.type === SILENT_NOTIFICATION_SYNC_TYPE) {
            return candidate;
        }
    }
    return null;
}

/**
 * Executes silent notification sync handling for a single background task invocation.
 * Exported for deterministic unit testing without native TaskManager runtime wiring.
 */
export async function HandleBackgroundNotificationTaskPayload(body: {
    readonly data?: unknown;
    readonly error?: unknown;
}): Promise<boolean> {
    if (body.error) {
        console.warn('[notifications] background notification task received error:', body.error);
        return false;
    }
    const syncData = ExtractSilentSyncDataFromBackgroundTaskPayload(body.data);
    if (!syncData) {
        return false;
    }
    return HandleSilentNotificationSync(syncData);
}

/**
 * Defines the background notification sync task with `expo-task-manager`.
 * Safe to invoke multiple times and safe in Node/web/simulator environments where native
 * TaskManager is unavailable.
 */
export function DefineBackgroundNotificationSyncTask(): void {
    if (typeof TaskManager.defineTask !== 'function') {
        return;
    }
    try {
        if (
            typeof TaskManager.isTaskDefined === 'function' &&
            TaskManager.isTaskDefined(BACKGROUND_NOTIFICATION_SYNC_TASK)
        ) {
            return;
        }
        TaskManager.defineTask<Notifications.NotificationTaskPayload>(
            BACKGROUND_NOTIFICATION_SYNC_TASK,
            async ({ data, error }) => {
                await HandleBackgroundNotificationTaskPayload({ data, error });
            },
        );
    } catch (error) {
        console.log('[notifications] TaskManager.defineTask no-op:', error);
    }
}

let registrationPromise: Promise<boolean> | null = null;

/**
 * Ensures the background notification sync task is both defined and registered with
 * `Notifications.registerTaskAsync`. Idempotent and simulator/web-safe.
 */
export async function RegisterBackgroundNotificationSyncTask(): Promise<boolean> {
    DefineBackgroundNotificationSyncTask();
    if (typeof Notifications.registerTaskAsync !== 'function') {
        return false;
    }
    if (registrationPromise) {
        return registrationPromise;
    }
    registrationPromise = (async () => {
        try {
            if (typeof TaskManager.isAvailableAsync === 'function') {
                const available = await TaskManager.isAvailableAsync();
                if (!available) {
                    return false;
                }
            }
            if (typeof TaskManager.isTaskRegisteredAsync === 'function') {
                const alreadyRegistered = await TaskManager.isTaskRegisteredAsync(
                    BACKGROUND_NOTIFICATION_SYNC_TASK,
                );
                if (alreadyRegistered) {
                    return true;
                }
            }
            await Notifications.registerTaskAsync(BACKGROUND_NOTIFICATION_SYNC_TASK);
            return true;
        } catch (error) {
            console.log('[notifications] registerTaskAsync no-op:', error);
            registrationPromise = null;
            return false;
        }
    })();
    return registrationPromise;
}

/** Resets cached registration promise (for isolated unit tests). */
export function ResetBackgroundNotificationSyncRegistrationForTests(): void {
    registrationPromise = null;
}

// Define at module scope so background/headless JS wakes always find the task registered
// before any React tree mounts (required by expo-task-manager + expo-notifications).
DefineBackgroundNotificationSyncTask();
