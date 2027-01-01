import { LogError } from '@memberjunction/core';
import { NotificationEngine } from './NotificationEngine';

let missingUrlWarningLogged = false;

/**
 * Resolves the canonical public base URL for MemberJunction Explorer links in outbound
 * notifications (email CTAs, Teams/Slack DMs, SMS, and push metadata).
 *
 * Resolution order:
 * 1. Explicit `override` parameter (when provided and valid)
 * 2. `NotificationEngine.AppBaseUrl` (host configuration from `mj.config.cjs`)
 * 3. `process.env.APP_BASE_URL`
 * 4. `process.env.MJ_MAGIC_LINK_EXPLORER_URL`
 *
 * Never falls back to `http://localhost:*` — returns `null` when unconfigured so outbound
 * emails and chat messages omit broken links rather than sending dead localhost URLs.
 */
export function ResolveAppBaseUrl(override?: string | null): string | null {
    const candidates = [
        override,
        NotificationEngine.AppBaseUrl,
        process.env.APP_BASE_URL,
        process.env.MJ_MAGIC_LINK_EXPLORER_URL,
    ];
    for (const candidate of candidates) {
        const normalized = normalizeSafeHttpBaseUrl(candidate);
        if (normalized) {
            return normalized;
        }
    }
    return null;
}

/**
 * Returns true when a valid public base URL is configured for outbound notification links.
 */
export function IsAppBaseUrlConfigured(override?: string | null): boolean {
    return ResolveAppBaseUrl(override) !== null;
}

/**
 * Builds the canonical deep link to a specific notification inside Unified Inbox:
 * `${baseUrl}/app/inbox?notification=<id>`.
 *
 * Returns `null` when no valid base URL is configured or `notificationId` is empty.
 */
export function BuildNotificationInboxUrl(notificationId: string | null | undefined, baseUrlOverride?: string | null): string | null {
    const id = notificationId?.trim();
    if (!id) {
        return null;
    }
    const baseUrl = ResolveAppBaseUrl(baseUrlOverride);
    if (!baseUrl) {
        return null;
    }
    return `${baseUrl}/app/inbox?notification=${encodeURIComponent(id)}`;
}

/**
 * Builds the canonical deep link to the Notifications view inside Unified Inbox:
 * `${baseUrl}/app/inbox?view=notifications`.
 */
export function BuildNotificationsViewUrl(baseUrlOverride?: string | null): string | null {
    const baseUrl = ResolveAppBaseUrl(baseUrlOverride);
    if (!baseUrl) {
        return null;
    }
    return `${baseUrl}/app/inbox?view=notifications`;
}

/**
 * Emits a one-time startup warning when `APP_BASE_URL` (and fallback explorer URL settings)
 * are unset in non-test environments so administrators know email/Teams deep links will be omitted.
 */
export function WarnIfAppBaseUrlMissingInProduction(): boolean {
    if (ResolveAppBaseUrl() !== null) {
        return false;
    }
    if (process.env.NODE_ENV === 'test' || process.env.VITEST === 'true') {
        return false;
    }
    if (!missingUrlWarningLogged) {
        missingUrlWarningLogged = true;
        LogError(
            '[NotificationEngine] APP_BASE_URL is not configured (nor notifications.appBaseUrl / MJ_MAGIC_LINK_EXPLORER_URL). ' +
            'Outbound notification emails and Teams/Slack messages will omit "Open in Inbox" links until APP_BASE_URL is set.',
        );
    }
    return true;
}

/** Resets the one-time warning flag (for unit tests). */
export function ResetAppBaseUrlWarningForTests(): void {
    missingUrlWarningLogged = false;
}

function normalizeSafeHttpBaseUrl(raw: string | null | undefined): string | null {
    if (!raw || typeof raw !== 'string') {
        return null;
    }
    const trimmed = raw.trim();
    if (!trimmed) {
        return null;
    }
    try {
        const parsed = new URL(trimmed);
        if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
            return null;
        }
        if (parsed.username || parsed.password) {
            return null;
        }
        return `${parsed.origin}${parsed.pathname}`.replace(/\/+$/, '');
    } catch {
        return null;
    }
}
