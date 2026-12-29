import { afterEach, describe, expect, it, vi } from 'vitest';
import { CreateSanitizedControlAuditEntry, SensitiveTargetGuard } from '@memberjunction/ai-control-security-core';
import { GraphQLDesktopControlAuditSink } from '../control/desktop-control-audit-sink.js';

describe('GraphQLDesktopControlAuditSink', () => {
    afterEach(() => {
        vi.unstubAllGlobals();
        vi.restoreAllMocks();
    });

    it('returns false when the server does not answer within the time limit', async () => {
        const limit = new AbortController();
        vi.spyOn(AbortSignal, 'timeout').mockReturnValue(limit.signal);
        vi.stubGlobal(
            'fetch',
            vi.fn(
                (_url: string, init: RequestInit) =>
                    new Promise<Response>((_resolve, reject) => {
                        init.signal?.addEventListener('abort', () => reject(new Error('TimeoutError')));
                    })
            )
        );
        const sink = new GraphQLDesktopControlAuditSink({
            AuthAdapter: {
                GetSession: async () => ({
                    AccessToken: 'token',
                    ExpiresAtEpochMs: Date.now() + 60_000,
                    Provider: 'oidc',
                    ServerUrl: 'https://api.example.com',
                    UserId: 'user-1',
                }),
            },
            DefaultAuditLogTypeId: 'type-1',
        });
        const entry = CreateSanitizedControlAuditEntry(
            {
                AuditId: 'a1',
                SessionId: 's',
                LeaseId: null,
                Actor: 'User',
                ActorKind: 'user',
                PermissionTier: 'Disabled',
                ActionVerb: 'denyControlLease',
                Outcome: 'denied',
                TimestampIso: '2026-01-01T00:00:00.000Z',
            },
            new SensitiveTargetGuard()
        );

        const emitted = sink.Emit(entry);
        await vi.waitFor(() => expect(fetch).toHaveBeenCalled());
        limit.abort();

        expect(await Promise.race([emitted, new Promise((r) => setTimeout(() => r('no answer'), 200))])).toBe(false);
    });
});
