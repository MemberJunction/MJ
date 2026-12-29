/**
 * Unified OS Notification Host Adapter contract for Web (Browser `Notification` / Service Worker),
 * Desktop (Electron `DesktopNotificationManager`), and Mobile (React Native / Expo Notifications)
 * shells.
 *
 * Framework-free L0 contract and deterministic runtime validators — zero DOM, Electron, Angular,
 * or React Native imports.
 */

import {
    IsJsonObject,
    IsNonEmptyString,
    IsPlainObject,
    JsonObject,
    RuntimeValue,
} from './json-types';

/**
 * Supported host runtime kinds implementing {@link IOSNotificationHostAdapter}.
 */
export const OS_NOTIFICATION_HOST_KINDS = ['browser', 'electron', 'mobile'] as const;

/**
 * Host runtime kind union for {@link IOSNotificationHostAdapter}.
 */
export type OSNotificationHostKind = (typeof OS_NOTIFICATION_HOST_KINDS)[number];

/**
 * Canonical OS notification permission states across Web, Desktop, and Mobile hosts.
 */
export const OS_NOTIFICATION_PERMISSIONS = ['default', 'granted', 'denied', 'unsupported'] as const;

/**
 * OS notification permission union.
 */
export type OSNotificationPermission = (typeof OS_NOTIFICATION_PERMISSIONS)[number];

/**
 * Machine-readable reasons why {@link IOSNotificationHostAdapter.Show} did not display a banner.
 */
export const OS_NOTIFICATION_SUPPRESSION_REASONS = [
    'unsupported',
    'permission-denied',
    'permission-default',
    'do-not-disturb',
    'window-focused',
    'error',
] as const;

/**
 * Notification suppression reason union.
 */
export type OSNotificationSuppressionReason = (typeof OS_NOTIFICATION_SUPPRESSION_REASONS)[number];

/** Minimum valid OS unread badge count (0 clears the badge). */
export const MIN_OS_NOTIFICATION_BADGE_COUNT = 0; // Lower bound for normalized non-negative OS app-icon badge counts

/**
 * Structured navigation target attached to an OS notification or one of its action buttons.
 */
export interface OSNotificationDeepLink {
    /** Optional MJ Resource Type ID (e.g., Conversations, Dashboards, Records). */
    readonly ResourceTypeId?: string;
    /** Optional target record ID within the resource or entity. */
    readonly ResourceRecordId?: string;
    /** Optional MJ entity name (e.g., `'MJ: Conversations'`). */
    readonly EntityName?: string;
    /** Optional in-app route path (e.g., `'/chat/123'` or `'app/conversations/123'`). */
    readonly Route?: string;
    /** Optional validated deep-link URL (e.g., `'mj://chat/123'`). */
    readonly Url?: string;
    /** Optional structured navigation parameters (JSON-serializable). */
    readonly Config?: JsonObject;
}

/**
 * Interactive action button declared on an {@link OSNotificationPayload}.
 */
export interface OSNotificationAction {
    /** Stable machine identifier emitted on {@link OSNotificationClickEvent.ActionId}. */
    readonly Id: string;
    /** Short user-visible button label (e.g., `'Approve'`, `'Open'`). */
    readonly Title: string;
    /** Optional override deep link triggered when this specific action is clicked. */
    readonly DeepLink?: OSNotificationDeepLink;
}

/**
 * Cross-platform payload passed to {@link IOSNotificationHostAdapter.Show}.
 */
export interface OSNotificationPayload {
    /** Unique notification identifier (used for dismissal and click correlation). */
    readonly Id: string;
    /** Short notification title / heading. */
    readonly Title: string;
    /** Main notification body text. */
    readonly Body: string;
    /** Optional icon URL displayed alongside the notification. */
    readonly IconUrl?: string;
    /** Optional deduplication / replacement key (replaces prior notification sharing the tag). */
    readonly Tag?: string;
    /** When true, suppresses OS alert sound / vibration. */
    readonly Silent?: boolean;
    /** When true, requests that the notification stay visible until user interaction. */
    readonly RequireInteraction?: boolean;
    /** Marks the notification as high urgency (e.g., may break through DND when host allows). */
    readonly Urgent?: boolean;
    /** Optional arbitrary JSON-serializable metadata carried across host/click boundaries. */
    readonly Data?: JsonObject;
    /** Optional navigation target opened when the user clicks the notification body. */
    readonly DeepLink?: OSNotificationDeepLink;
    /** Optional interactive action buttons attached to the notification. */
    readonly Actions?: readonly OSNotificationAction[];
}

/**
 * Outcome returned by {@link IOSNotificationHostAdapter.Show}.
 */
export interface OSNotificationDispatchResult {
    /** True when the host accepted and displayed the OS notification. */
    readonly Delivered: boolean;
    /** Notification identifier associated with the delivered banner, when available. */
    readonly NotificationId?: string;
    /** Machine-readable reason when `Delivered` is false. */
    readonly SuppressedReason?: OSNotificationSuppressionReason;
    /** Optional diagnostic message when `SuppressedReason` is `'error'`. */
    readonly ErrorMessage?: string;
}

/**
 * Event delivered to {@link IOSNotificationHostAdapter.OnClick} listeners when a user clicks a
 * notification banner or one of its interactive action buttons.
 */
export interface OSNotificationClickEvent {
    /** Original notification payload that was clicked. */
    readonly Payload: OSNotificationPayload;
    /** Action button {@link OSNotificationAction.Id} when an action button was clicked; omitted for body clicks. */
    readonly ActionId?: string;
    /** Resolved deep link (action-specific deep link if present, otherwise payload deep link). */
    readonly DeepLink?: OSNotificationDeepLink;
}

/**
 * Listener invoked when a user interacts with an OS notification.
 */
export type OSNotificationClickListener = (event: OSNotificationClickEvent) => void;

/**
 * Idempotent cleanup callback returned by {@link IOSNotificationHostAdapter.OnClick}.
 */
export type OSNotificationUnsubscribe = () => void;

/**
 * Unified L0 host contract for OS-level notifications across Browser, Electron Desktop, and Mobile.
 *
 * Host governance expectations:
 * - {@link RequestPermission} MUST only be called from an explicit user gesture (never on page load).
 * - {@link Show} should return `{ Delivered: false, SuppressedReason }` for expected suppression
 *   (denied permission, Do Not Disturb, unsupported host, focused window) rather than throwing.
 * - {@link SetBadgeCount} should normalize negative/non-finite counts via {@link NormalizeBadgeCount}
 *   and treat `0` as clearing the badge.
 * - {@link OnClick} must return an idempotent unsubscribe callback.
 */
export interface IOSNotificationHostAdapter {
    /** Host runtime backing this adapter (`'browser' | 'electron' | 'mobile'`). */
    readonly HostKind: OSNotificationHostKind;

    /** Queries the current OS notification permission state without prompting the user. */
    GetPermissionState(): Promise<OSNotificationPermission>;

    /** Prompts the user for OS notification permission (must be triggered by an explicit user gesture). */
    RequestPermission(): Promise<OSNotificationPermission>;

    /** Dispatches an OS-level notification and reports whether it was delivered or suppressed. */
    Show(payload: OSNotificationPayload): Promise<OSNotificationDispatchResult>;

    /** Dismisses / closes an active OS notification by its `Id` or `Tag`, when supported by the host. */
    Dismiss(idOrTag: string): Promise<void>;

    /** Updates the OS app-icon / dock / taskbar unread badge count (`0` clears the badge). */
    SetBadgeCount(count: number): Promise<void>;

    /** Subscribes to notification click and action-button events; returns an idempotent unsubscribe handle. */
    OnClick(listener: OSNotificationClickListener): OSNotificationUnsubscribe;
}

/**
 * Normalizes a numeric unread badge count to a non-negative integer (`>= 0`).
 * Non-finite and negative values normalize to `0`.
 */
export function NormalizeBadgeCount(count: number): number {
    if (!Number.isFinite(count) || count <= MIN_OS_NOTIFICATION_BADGE_COUNT) {
        return MIN_OS_NOTIFICATION_BADGE_COUNT;
    }
    return Math.floor(count);
}

/**
 * Runtime type guard for {@link OSNotificationHostKind}.
 */
export function IsOSNotificationHostKind(value: RuntimeValue): value is OSNotificationHostKind {
    return typeof value === 'string' && (OS_NOTIFICATION_HOST_KINDS as readonly string[]).includes(value);
}

/**
 * Runtime type guard for {@link OSNotificationPermission}.
 */
export function IsOSNotificationPermission(value: RuntimeValue): value is OSNotificationPermission {
    return typeof value === 'string' && (OS_NOTIFICATION_PERMISSIONS as readonly string[]).includes(value);
}

/**
 * Runtime type guard for {@link OSNotificationSuppressionReason}.
 */
export function IsOSNotificationSuppressionReason(value: RuntimeValue): value is OSNotificationSuppressionReason {
    return typeof value === 'string' && (OS_NOTIFICATION_SUPPRESSION_REASONS as readonly string[]).includes(value);
}

/**
 * Runtime type guard for {@link OSNotificationDeepLink}.
 */
export function IsOSNotificationDeepLink(value: RuntimeValue): value is OSNotificationDeepLink {
    if (!IsPlainObject(value)) {
        return false;
    }
    const stringFields = ['ResourceTypeId', 'ResourceRecordId', 'EntityName'];
    for (const field of stringFields) {
        if (!isOptionalNonEmptyString(value, field)) {
            return false;
        }
    }
    if (!isOptionalField(value, 'Route', isSafeDeepLinkRoute)) {
        return false;
    }
    if (!isOptionalField(value, 'Url', isSafeDeepLinkUrl)) {
        return false;
    }
    const config = Reflect.get(value, 'Config');
    if (config !== undefined && !IsJsonObject(config)) {
        return false;
    }
    return true;
}

/**
 * Runtime type guard for {@link OSNotificationAction}.
 */
export function IsOSNotificationAction(value: RuntimeValue): value is OSNotificationAction {
    if (!IsPlainObject(value)) {
        return false;
    }
    if (!IsNonEmptyString(Reflect.get(value, 'Id')) || !IsNonEmptyString(Reflect.get(value, 'Title'))) {
        return false;
    }
    const deepLink = Reflect.get(value, 'DeepLink');
    if (deepLink !== undefined && !IsOSNotificationDeepLink(deepLink)) {
        return false;
    }
    return true;
}

/**
 * Runtime type guard for {@link OSNotificationPayload}.
 */
export function IsOSNotificationPayload(value: RuntimeValue): value is OSNotificationPayload {
    if (!IsPlainObject(value)) {
        return false;
    }
    if (!IsNonEmptyString(Reflect.get(value, 'Id')) || !IsNonEmptyString(Reflect.get(value, 'Title'))) {
        return false;
    }
    if (typeof Reflect.get(value, 'Body') !== 'string') {
        return false;
    }
    return validateOptionalPayloadFields(value);
}

/**
 * Runtime type guard for {@link OSNotificationDispatchResult}.
 */
export function IsOSNotificationDispatchResult(value: RuntimeValue): value is OSNotificationDispatchResult {
    if (!IsPlainObject(value)) {
        return false;
    }
    if (typeof Reflect.get(value, 'Delivered') !== 'boolean') {
        return false;
    }
    if (!isOptionalNonEmptyString(value, 'NotificationId') || !isOptionalNonEmptyString(value, 'ErrorMessage')) {
        return false;
    }
    const reason = Reflect.get(value, 'SuppressedReason');
    if (reason !== undefined && !IsOSNotificationSuppressionReason(reason)) {
        return false;
    }
    return true;
}

/**
 * Runtime type guard for {@link IOSNotificationHostAdapter}.
 */
export function IsOSNotificationHostAdapter(value: RuntimeValue): value is IOSNotificationHostAdapter {
    if (typeof value !== 'object' || value === null || Array.isArray(value)) {
        return false;
    }
    if (!IsOSNotificationHostKind(Reflect.get(value, 'HostKind'))) {
        return false;
    }
    const requiredMethods = [
        'GetPermissionState',
        'RequestPermission',
        'Show',
        'Dismiss',
        'SetBadgeCount',
        'OnClick',
    ];
    return requiredMethods.every((method) => typeof Reflect.get(value, method) === 'function');
}

const ASCII_CONTROL_CHAR_PATTERN = /[\u0000-\u001F\u007F]/;
const URI_SCHEME_PREFIX_PATTERN = /^([a-zA-Z][a-zA-Z0-9+.-]*):/;
const URI_AUTHORITY_SCHEME_PATTERN = /^([a-zA-Z][a-zA-Z0-9+.-]*):\/\/\S/;
const HTTP_SCHEME_PATTERN = /^https?:\/\/\S/i;
const DISALLOWED_DEEP_LINK_SCHEMES: ReadonlySet<string> = new Set([
    'javascript',
    'data',
    'vbscript',
    'file',
    'blob',
]);

function hasUnsafePrefix(trimmed: string): boolean {
    return trimmed.startsWith('//') || trimmed.startsWith('/\\') || trimmed.startsWith('\\');
}

function isSafeDeepLinkUrl(value: RuntimeValue): boolean {
    if (!IsNonEmptyString(value) || ASCII_CONTROL_CHAR_PATTERN.test(value)) {
        return false;
    }
    const trimmed = value.trim();
    if (hasUnsafePrefix(trimmed)) {
        return false;
    }
    if (trimmed.startsWith('/')) {
        return true;
    }
    const schemeMatch = URI_AUTHORITY_SCHEME_PATTERN.exec(trimmed);
    if (!schemeMatch) {
        return false;
    }
    return !DISALLOWED_DEEP_LINK_SCHEMES.has(schemeMatch[1].toLowerCase());
}

function isSafeDeepLinkRoute(value: RuntimeValue): boolean {
    if (!IsNonEmptyString(value) || ASCII_CONTROL_CHAR_PATTERN.test(value)) {
        return false;
    }
    const trimmed = value.trim();
    if (hasUnsafePrefix(trimmed)) {
        return false;
    }
    return !URI_SCHEME_PREFIX_PATTERN.test(trimmed);
}

function isSafeIconUrl(value: RuntimeValue): boolean {
    if (!IsNonEmptyString(value) || ASCII_CONTROL_CHAR_PATTERN.test(value)) {
        return false;
    }
    const trimmed = value.trim();
    if (hasUnsafePrefix(trimmed)) {
        return false;
    }
    if (HTTP_SCHEME_PATTERN.test(trimmed)) {
        return true;
    }
    return !URI_SCHEME_PREFIX_PATTERN.test(trimmed);
}

function isOptionalField(obj: object, key: string, predicate: (value: RuntimeValue) => boolean): boolean {
    if (!(key in obj)) {
        return true;
    }
    const val = Reflect.get(obj, key);
    return val === undefined || predicate(val);
}

function isOptionalNonEmptyString(obj: object, key: string): boolean {
    return isOptionalField(obj, key, IsNonEmptyString);
}

function isOptionalBoolean(obj: object, key: string): boolean {
    return isOptionalField(obj, key, (val) => typeof val === 'boolean');
}

function validateOptionalPayloadFields(value: object): boolean {
    if (!isOptionalField(value, 'IconUrl', isSafeIconUrl) || !isOptionalNonEmptyString(value, 'Tag')) {
        return false;
    }
    if (
        !isOptionalBoolean(value, 'Silent') ||
        !isOptionalBoolean(value, 'RequireInteraction') ||
        !isOptionalBoolean(value, 'Urgent')
    ) {
        return false;
    }
    const data = Reflect.get(value, 'Data');
    if (data !== undefined && !IsJsonObject(data)) {
        return false;
    }
    const deepLink = Reflect.get(value, 'DeepLink');
    if (deepLink !== undefined && !IsOSNotificationDeepLink(deepLink)) {
        return false;
    }
    const actions = Reflect.get(value, 'Actions');
    if (actions !== undefined) {
        if (!Array.isArray(actions) || !actions.every((item) => IsOSNotificationAction(item))) {
            return false;
        }
    }
    return true;
}
