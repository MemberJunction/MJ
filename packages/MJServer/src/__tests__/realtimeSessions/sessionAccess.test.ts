import { describe, it, expect, vi } from 'vitest';
import type { IMetadataProvider, UserInfo } from '@memberjunction/core';
import type { MJAIAgentSessionEntity } from '@memberjunction/core-entities';
import { AuthorizeSessionAccess, AuthorizeLoadedSession } from '../../realtimeSessions/sessionAccess.js';

const OWNER = 'AAAAAAAA-0000-4000-8000-000000000001';
const OTHER = 'AAAAAAAA-0000-4000-8000-000000000002';
const SESSION_ID = 'BBBBBBBB-0000-4000-8000-000000000001';
const CONVERSATION_ID = 'CCCCCCCC-0000-4000-8000-000000000001';

describe('AuthorizeSessionAccess', () => {
    it('allows the named owner', () => {
        expect(AuthorizeSessionAccess({ SessionUserID: OWNER, ConversationExternalID: null }, { ID: OWNER })).toEqual({ Allowed: true });
    });

    it('compares user ids case-insensitively (SQL Server uppercases, PostgreSQL lowercases)', () => {
        expect(AuthorizeSessionAccess({ SessionUserID: OWNER, ConversationExternalID: null }, { ID: OWNER.toLowerCase() })).toEqual({ Allowed: true });
    });

    it('refuses a non-owner', () => {
        expect(AuthorizeSessionAccess({ SessionUserID: OWNER, ConversationExternalID: null }, { ID: OTHER })).toEqual({ Allowed: false, Reason: 'not_owner' });
    });

    it('refuses a missing principal and a missing owner (fail closed)', () => {
        expect(AuthorizeSessionAccess({ SessionUserID: OWNER, ConversationExternalID: null }, null)).toEqual({ Allowed: false, Reason: 'not_owner' });
        expect(AuthorizeSessionAccess({ SessionUserID: OWNER, ConversationExternalID: null }, undefined)).toEqual({ Allowed: false, Reason: 'not_owner' });
        expect(AuthorizeSessionAccess({ SessionUserID: '', ConversationExternalID: null }, { ID: OWNER })).toEqual({ Allowed: false, Reason: 'not_owner' });
        expect(AuthorizeSessionAccess({ SessionUserID: OWNER, ConversationExternalID: null }, { ID: '' })).toEqual({ Allowed: false, Reason: 'not_owner' });
    });

    describe('anonymous visitors (one shared Anonymous user, per-visitor AnonymousVisitorID)', () => {
        const guest = (visitorId?: string, resourceScope?: string) => ({
            ID: OWNER,
            IsMagicLinkAnonymous: true,
            AnonymousVisitorID: visitorId,
            MagicLinkScope: resourceScope ? { ResourceID: resourceScope } : visitorId ? { ResourceID: visitorId } : undefined,
        });

        it('allows a visitor whose AnonymousVisitorID matches the conversation ExternalID', () => {
            expect(AuthorizeSessionAccess({ SessionUserID: OWNER, ConversationExternalID: 'scope-1' }, guest('scope-1'))).toEqual({ Allowed: true });
        });

        it('refuses a different widget guest (same Anonymous user id, different visitor id) — the cross-guest leak', () => {
            expect(AuthorizeSessionAccess({ SessionUserID: OWNER, ConversationExternalID: 'scope-1' }, guest('scope-2'))).toEqual({
                Allowed: false,
                Reason: 'scope_mismatch',
            });
        });

        it('refuses an anonymous principal with neither a resource scope nor an AnonymousVisitorID', () => {
            expect(AuthorizeSessionAccess({ SessionUserID: OWNER, ConversationExternalID: 'scope-1' }, guest(undefined))).toEqual({
                Allowed: false,
                Reason: 'scope_missing',
            });
        });

        describe('identity per token kind: MagicLinkScope.ResourceID when the token carries one, else mj_sid', () => {
            it('widget guest (ResourceID == mj_sid): matches its own sessionId', () => {
                expect(AuthorizeSessionAccess({ SessionUserID: OWNER, ConversationExternalID: 'sid-w' }, guest('sid-w', 'sid-w'))).toEqual({ Allowed: true });
            });

            it('anonymous invite WITH a ResourceID: identity is the ResourceID, not its per-redemption mj_sid', () => {
                const visitor = guest('sid-redemption-1', 'invite-scope-R');
                expect(AuthorizeSessionAccess({ SessionUserID: OWNER, ConversationExternalID: 'invite-scope-R' }, visitor)).toEqual({ Allowed: true });
                expect(AuthorizeSessionAccess({ SessionUserID: OWNER, ConversationExternalID: 'sid-redemption-1' }, visitor)).toEqual({
                    Allowed: false,
                    Reason: 'scope_mismatch',
                });
            });

            it('anonymous invite WITHOUT a ResourceID: identity is mj_sid, so two redemptions are told apart', () => {
                const first = { ID: OWNER, IsMagicLinkAnonymous: true, AnonymousVisitorID: 'sid-r1' };
                const second = { ID: OWNER, IsMagicLinkAnonymous: true, AnonymousVisitorID: 'sid-r2' };
                expect(AuthorizeSessionAccess({ SessionUserID: OWNER, ConversationExternalID: 'sid-r1' }, first)).toEqual({ Allowed: true });
                expect(AuthorizeSessionAccess({ SessionUserID: OWNER, ConversationExternalID: 'sid-r1' }, second)).toEqual({
                    Allowed: false,
                    Reason: 'scope_mismatch',
                });
            });
        });

        it('refuses when the conversation carries no scope id (unreadable or unscoped)', () => {
            expect(AuthorizeSessionAccess({ SessionUserID: OWNER, ConversationExternalID: null }, guest('scope-1'))).toEqual({ Allowed: false, Reason: 'scope_mismatch' });
            expect(AuthorizeSessionAccess({ SessionUserID: OWNER, ConversationExternalID: undefined }, guest('scope-1'))).toEqual({ Allowed: false, Reason: 'scope_mismatch' });
        });

        it('compares scope ids exactly — they are case-significant opaque strings, not UUIDs', () => {
            expect(AuthorizeSessionAccess({ SessionUserID: OWNER, ConversationExternalID: 'AbC' }, guest('abc'))).toEqual({ Allowed: false, Reason: 'scope_mismatch' });
        });

        it('still requires the owner to match', () => {
            expect(AuthorizeSessionAccess({ SessionUserID: OTHER, ConversationExternalID: 'scope-1' }, guest('scope-1'))).toEqual({ Allowed: false, Reason: 'not_owner' });
        });
    });

    it('requires a scope match for a NAMED principal that carries a resource scope', () => {
        const scoped = { ID: OWNER, MagicLinkScope: { ResourceID: 'share-1' } };
        expect(AuthorizeSessionAccess({ SessionUserID: OWNER, ConversationExternalID: 'share-1' }, scoped)).toEqual({ Allowed: true });
        expect(AuthorizeSessionAccess({ SessionUserID: OWNER, ConversationExternalID: 'other' }, scoped)).toEqual({ Allowed: false, Reason: 'scope_mismatch' });
    });

    describe('a NAMED principal with a resource scope on a conversation with no scope stamp', () => {
        const scoped = { ID: OWNER, MagicLinkScope: { ResourceID: 'share-1' } };

        it('is allowed when it could read the conversation (e.g. one started from the Conversations app)', () => {
            expect(AuthorizeSessionAccess({ SessionUserID: OWNER, ConversationExternalID: null, ConversationReadable: true }, scoped)).toEqual({ Allowed: true });
        });

        it('is refused when it could not read the conversation, or readability is unknown (fail closed)', () => {
            expect(AuthorizeSessionAccess({ SessionUserID: OWNER, ConversationExternalID: null, ConversationReadable: false }, scoped)).toEqual({ Allowed: false, Reason: 'scope_mismatch' });
            expect(AuthorizeSessionAccess({ SessionUserID: OWNER, ConversationExternalID: null }, scoped)).toEqual({ Allowed: false, Reason: 'scope_mismatch' });
        });

        it('still refuses a conversation stamped with another scope, readable or not', () => {
            expect(AuthorizeSessionAccess({ SessionUserID: OWNER, ConversationExternalID: 'share-2', ConversationReadable: true }, scoped)).toEqual({ Allowed: false, Reason: 'scope_mismatch' });
        });

        it('does not extend to an anonymous visitor, which an unstamped conversation cannot identify', () => {
            const visitor = { ID: OWNER, IsMagicLinkAnonymous: true, AnonymousVisitorID: 'sid-1' };
            expect(AuthorizeSessionAccess({ SessionUserID: OWNER, ConversationExternalID: null, ConversationReadable: true }, visitor)).toEqual({ Allowed: false, Reason: 'scope_mismatch' });
        });
    });

    it('does not require a scope of a named principal without one, whatever the conversation says', () => {
        expect(AuthorizeSessionAccess({ SessionUserID: OWNER, ConversationExternalID: 'scope-1' }, { ID: OWNER })).toEqual({ Allowed: true });
    });
});

/** Builds a fake provider whose conversation entity loads from the given row. */
function fakeProvider(conversation: Record<string, unknown> | null, throws = false): IMetadataProvider {
    return {
        GetEntityObject: vi.fn(async (name: string) => {
            if (name !== 'MJ: Conversations') throw new Error(`unexpected entity ${name}`);
            return {
                ...(conversation ?? {}),
                Load: vi.fn(async () => {
                    if (throws) throw new Error('db down');
                    return conversation != null;
                }),
            };
        }),
    } as unknown as IMetadataProvider;
}

const session = (conversationID: string | null) => ({ ID: SESSION_ID, UserID: OWNER, ConversationID: conversationID }) as unknown as MJAIAgentSessionEntity;
const visitor = (sid: string) => ({ ID: OWNER, IsMagicLinkAnonymous: true, AnonymousVisitorID: sid }) as unknown as UserInfo;

describe('AuthorizeLoadedSession', () => {
    it("allows the visitor whose scope identity is stamped on the session's conversation", async () => {
        expect((await AuthorizeLoadedSession(session(CONVERSATION_ID), visitor('sid-a'), fakeProvider({ ExternalID: 'sid-a' }))).Allowed).toBe(true);
    });

    it("refuses another visitor sharing the Anonymous user", async () => {
        const decision = await AuthorizeLoadedSession(session(CONVERSATION_ID), visitor('sid-b'), fakeProvider({ ExternalID: 'sid-a' }));
        expect(decision).toEqual({ Allowed: false, Reason: 'scope_mismatch' });
    });

    it('refuses an anonymous visitor when the session has no conversation, or it is unreadable or the read fails', async () => {
        expect((await AuthorizeLoadedSession(session(null), visitor('sid-a'), fakeProvider(null))).Allowed).toBe(false);
        expect((await AuthorizeLoadedSession(session(CONVERSATION_ID), visitor('sid-a'), fakeProvider(null))).Allowed).toBe(false);
        expect((await AuthorizeLoadedSession(session(CONVERSATION_ID), visitor('sid-a'), fakeProvider({ ExternalID: 'sid-a' }, true))).Allowed).toBe(false);
    });

    it('allows a named owner without a scope whatever the conversation says', async () => {
        expect((await AuthorizeLoadedSession(session(CONVERSATION_ID), { ID: OWNER } as UserInfo, fakeProvider({ ExternalID: 'x' }))).Allowed).toBe(true);
    });
});
