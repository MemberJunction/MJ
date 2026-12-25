/**
 * @fileoverview Pure server-bound dev-token serialization and host-matching helpers.
 *
 * Kept free of React/Expo imports so unit tests can verify token host-binding without
 * pulling in native runtime modules.
 */

import { AreSameMobileServerEndpoints, BuildMobileApiBaseUrl } from '@/brand/runtime-brand-hydration';

/** Server-bound stored dev-token record persisted in SecureStore. */
export interface StoredDevTokenRecord {
    readonly Token: string;
    readonly ServerUrl?: string;
}

/** Serializes a dev token with its bound normalized MJAPI server URL. */
export function SerializeStoredDevToken(token: string, serverUrl?: string): string {
    const normalizedServer = serverUrl ? BuildMobileApiBaseUrl(serverUrl) : '';
    return JSON.stringify(
        normalizedServer ? { token, serverUrl: normalizedServer } : { token },
    );
}

/** Parses either a server-bound JSON dev-token envelope or a legacy raw JWT string. */
export function ParseStoredDevToken(raw: string | null | undefined): StoredDevTokenRecord | null {
    const trimmed = raw?.trim() ?? '';
    if (!trimmed) return null;
    if (trimmed.startsWith('{')) {
        try {
            const parsed = JSON.parse(trimmed) as { token?: unknown; serverUrl?: unknown };
            if (typeof parsed.token === 'string' && parsed.token.trim().length > 0) {
                const serverUrl =
                    typeof parsed.serverUrl === 'string' && parsed.serverUrl.trim().length > 0
                        ? parsed.serverUrl.trim()
                        : undefined;
                return { Token: parsed.token.trim(), ...(serverUrl ? { ServerUrl: serverUrl } : {}) };
            }
            return null;
        } catch {
            return null;
        }
    }
    return { Token: trimmed };
}

/** Returns `true` when a stored dev token is valid for the active MJAPI server URL. */
export function DoesDevTokenMatchServer(
    record: StoredDevTokenRecord | null,
    activeServerUrl: string,
): boolean {
    if (!record) return false;
    if (!record.ServerUrl) return true;
    return AreSameMobileServerEndpoints(record.ServerUrl, activeServerUrl);
}
