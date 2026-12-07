import { timingSafeEqual } from 'crypto';
import type { MJUserWorkSurfacePreferenceEntity } from '@memberjunction/core-entities';
import { ExtractSafeHttpErrorCode, ParseWorkSurfaceExclusionRules } from './work-surface-types';

/** Per-request HTTP timeout (15s) for external chat work-surface API calls. */
export const CHAT_HTTP_TIMEOUT_MS = 15000;
/** Default lookback window (24 hours) for initial chat sync passes. */
export const INITIAL_CHAT_LOOKBACK_HOURS = 24;
/** Maximum pagination hops followed per channel/chat in one sync pass. */
export const MAX_CHAT_SYNC_PAGES = 5;
/** Maximum pagination hops for full channel-membership verification before failing closed. */
export const MAX_CHANNEL_MEMBER_PAGES = 20;
/** Maximum DM/IM channels polled per pass to bound latency and API rate limits. */
export const MAX_DM_CONVERSATIONS_PER_SYNC = 25;
/** Microsoft Graph Teams messages endpoint maximum `$top` page size. */
export const MAX_GRAPH_TEAMS_TOP = 50;
/** Maximum characters retained from an upstream API error response. */
export const CHAT_ERROR_DETAIL_MAX_CHARS = 300;
/** Maximum characters retained for a derived subject/title preview line. */
export const MAX_CHAT_TITLE_CHARS = 120;

/** Normalized member identity returned by `ListChannelMemberIdentities` (used by Collaboration D6/U3). */
export interface ChatChannelMemberIdentity {
    PlatformUserID: string;
    Email: string | null;
    DisplayName: string | null;
    IsBot: boolean;
}

/**
 * Compact bounded cursor state (always well within `UserWorkSurfacePreference.SyncCursor NVARCHAR(1000)`):
 * - Steady state: `<prefix>:<watermark>`
 * - Mid-backlog drain / transient-retry state:
 *   `<prefix>:<watermark>|drain:<passEnd>|<encodedTargetKey>|<beforeCursor>`
 *
 * Freezing `passEnd` at pass start eliminates the cross-channel race window (`ADV-12`),
 * keying drains by stable sorted `TargetKey` (instead of ordinal list position) survives
 * channel/DM list churn between passes (`ADV-16`), and saving the checkpoint on transient
 * errors ensures rate-limited/5xx channels are retried rather than skipped (`ADV-15`).
 */
export interface CompactDrainCursorState {
    Watermark: string | null;
    Drain?: {
        PassEnd: string;
        TargetKey: string;
        Before: string | null;
    };
}

export class ChatSurfaceHttpError extends Error {
    public readonly StatusCode: number;

    constructor(label: string, statusCode: number, detail: string) {
        // F13: never embed raw upstream response bodies in error messages; extract at most a safe error code.
        const safeCode = ExtractSafeHttpErrorCode(detail);
        super(safeCode ? `${label} failed (HTTP ${statusCode}: ${safeCode})` : `${label} failed (HTTP ${statusCode})`);
        this.name = 'ChatSurfaceHttpError';
        this.StatusCode = statusCode;
    }
}

/**
 * Thrown fail-closed by `ListChannelMemberIdentities` when a channel's membership roster
 * exceeds the bounded pagination ceiling, so Collaboration D6/U3 suspends the binding rather
 * than verifying only a truncated slice of members.
 */
export class ChannelMembershipTruncatedError extends Error {
    constructor(surface: string, channelRef: string, fetchedCount: number) {
        super(
            `${surface} channel '${channelRef}' membership exceeded pagination cap (${fetchedCount} members fetched with more pages remaining); refusing partial roster.`
        );
        this.name = 'ChannelMembershipTruncatedError';
    }
}

/** Permanent Slack API error codes where skipping the single channel is safe and avoids freezing healthy channels. */
const PERMANENT_SLACK_ERRORS = new Set([
    'channel_not_found',
    'not_in_channel',
    'is_archived',
    'missing_scope',
    'invalid_channel',
    'access_denied',
]);

/**
 * Locale-independent UTF-16 code-unit comparator matching `<` / `>` / `===` operators used
 * during `TargetKey` drain resumption (`ADV-16`), ensuring identical ordering across all hosts
 * and mixed-case platform IDs (e.g. Teams `19:Bbb` vs `19:aaa`).
 */
export function CompareTargetKeys(a: string, b: string): number {
    if (a < b) {
        return -1;
    }
    if (a > b) {
        return 1;
    }
    return 0;
}

/**
 * Distinguishes permanent per-target failures (e.g. 403/404/410, archived/removed channel) from
 * transient or request errors (400, 429, 5xx, timeouts, network errors, Slack `ratelimited`).
 * HTTP 400 is deliberately NOT treated as a silent skip so malformed requests remain visible.
 */
export function IsPermanentChatTargetError(err: unknown): boolean {
    if (err instanceof ChatSurfaceHttpError) {
        return err.StatusCode === 403 || err.StatusCode === 404 || err.StatusCode === 410;
    }
    if (err instanceof Error) {
        const lower = err.message.toLowerCase();
        for (const code of PERMANENT_SLACK_ERRORS) {
            if (lower.includes(code)) {
                return true;
            }
        }
    }
    return false;
}

export function ConstantTimeEqual(a: string, b: string): boolean {
    const bufA = Buffer.from(a, 'utf8');
    const bufB = Buffer.from(b, 'utf8');
    if (bufA.length !== bufB.length) {
        return false;
    }
    return timingSafeEqual(bufA, bufB);
}

export function AssertTrustedHttpsUrl(rawUrl: string, allowedHosts: readonly string[]): string {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== 'https:') {
        throw new Error(`Refusing non-HTTPS chat-surface URL '${parsed.protocol}'.`);
    }
    const host = parsed.hostname.toLowerCase();
    const ok = allowedHosts.some((allowed) => host === allowed || host.endsWith(`.${allowed}`));
    if (!ok) {
        throw new Error(`Refusing to send OAuth credentials to untrusted host '${parsed.hostname}'.`);
    }
    return parsed.toString();
}

export async function FetchChatJson<T>(
    url: string,
    accessToken: string,
    allowedHosts: readonly string[],
    label: string
): Promise<T> {
    const trusted = AssertTrustedHttpsUrl(url, allowedHosts);
    const resp = await fetch(trusted, {
        method: 'GET',
        headers: {
            Authorization: `Bearer ${accessToken}`,
            Accept: 'application/json',
        },
        signal: AbortSignal.timeout(CHAT_HTTP_TIMEOUT_MS),
    });
    if (!resp.ok) {
        const detail = await resp.text();
        throw new ChatSurfaceHttpError(label, resp.status, detail);
    }
    return (await resp.json()) as T;
}

export function ParseCompactDrainCursor(
    raw: string | null | undefined,
    prefix: string
): CompactDrainCursorState {
    if (!raw) {
        return { Watermark: null };
    }
    const trimmed = raw.trim();
    const token = `${prefix}:`;
    if (!trimmed.startsWith(token)) {
        return { Watermark: null };
    }
    const body = trimmed.slice(token.length);
    const drainSep = body.indexOf('|drain:');
    if (drainSep < 0) {
        const wm = body.trim();
        return { Watermark: wm.length > 0 ? wm : null };
    }
    const wm = body.slice(0, drainSep).trim() || null;
    const drainParts = body.slice(drainSep + '|drain:'.length).split('|');
    const passEnd = drainParts[0]?.trim() ?? '';
    const encodedTargetKey = drainParts[1]?.trim() ?? '';
    const before = drainParts.slice(2).join('|').trim() || null;
    if (!passEnd || !encodedTargetKey) {
        return { Watermark: wm };
    }
    let targetKey: string;
    try {
        targetKey = decodeURIComponent(encodedTargetKey);
    } catch {
        return { Watermark: wm };
    }
    return {
        Watermark: wm,
        Drain: {
            PassEnd: passEnd,
            TargetKey: targetKey,
            Before: before,
        },
    };
}

export function FormatCompactDrainCursor(
    prefix: string,
    state: CompactDrainCursorState
): string | null {
    const wm = state.Watermark?.trim() ?? '';
    if (state.Drain) {
        const before = state.Drain.Before?.trim() ?? '';
        const encodedKey = encodeURIComponent(state.Drain.TargetKey);
        return `${prefix}:${wm}|drain:${state.Drain.PassEnd.trim()}|${encodedKey}|${before}`;
    }
    return wm ? `${prefix}:${wm}` : null;
}

/**
 * Linear-time `O(n)` HTML tag stripper for chat message bodies without backtracking regexes.
 */
export function StripHtmlTagsLinear(input: string): string {
    let out = '';
    let inTag = false;
    for (let i = 0; i < input.length; i++) {
        const ch = input[i];
        if (ch === '<') {
            inTag = true;
            out += ' ';
        } else if (ch === '>') {
            inTag = false;
        } else if (!inTag) {
            out += ch;
        }
    }
    return out.replace(/\s+/g, ' ').trim();
}

export function BuildExcludedChannelSet(preference: MJUserWorkSurfacePreferenceEntity): Set<string> {
    const rules = ParseWorkSurfaceExclusionRules(preference.ExclusionsJSON);
    const out = new Set<string>();
    for (const c of rules.channels ?? []) {
        const clean = c.trim().toLowerCase();
        if (clean) {
            out.add(clean);
        }
    }
    return out;
}

export function GetHeaderCaseInsensitive(
    headers: Readonly<Record<string, string | undefined>>,
    targetName: string
): string {
    const lower = targetName.toLowerCase();
    for (const [k, v] of Object.entries(headers)) {
        if (k.toLowerCase() === lower && typeof v === 'string') {
            return v;
        }
    }
    return '';
}
