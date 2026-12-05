import { timingSafeEqual } from 'crypto';
import type { MJUserWorkSurfacePreferenceEntity } from '@memberjunction/core-entities';
import { SafeJSONParse } from '@memberjunction/global';
import { ParseWorkSurfaceExclusionRules } from './work-surface-types';

/** Per-request HTTP timeout (15s) for external chat work-surface API calls. */
export const CHAT_HTTP_TIMEOUT_MS = 15000;
/** Default lookback window (24 hours) for initial chat sync passes. */
export const INITIAL_CHAT_LOOKBACK_HOURS = 24;
/** Maximum pagination hops followed per channel/chat in one sync pass. */
export const MAX_CHAT_SYNC_PAGES = 5;
/** Maximum DM/IM channels polled per pass to bound latency and API rate limits. */
export const MAX_DM_CONVERSATIONS_PER_SYNC = 10;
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

export interface ChatSurfaceCursorState {
    channels: Record<string, string>;
    dms: Record<string, string>;
}

export class ChatSurfaceHttpError extends Error {
    public readonly StatusCode: number;

    constructor(label: string, statusCode: number, detail: string) {
        super(`${label} failed (${statusCode}): ${detail.slice(0, CHAT_ERROR_DETAIL_MAX_CHARS)}`);
        this.name = 'ChatSurfaceHttpError';
        this.StatusCode = statusCode;
    }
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

export function ParseChatCursorState(raw: string | null | undefined): ChatSurfaceCursorState {
    if (!raw || !raw.trim()) {
        return { channels: {}, dms: {} };
    }
    const parsed = SafeJSONParse<Partial<ChatSurfaceCursorState>>(raw);
    if (!parsed || typeof parsed !== 'object') {
        return { channels: {}, dms: {} };
    }
    return {
        channels: parsed.channels && typeof parsed.channels === 'object' ? { ...parsed.channels } : {},
        dms: parsed.dms && typeof parsed.dms === 'object' ? { ...parsed.dms } : {},
    };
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
