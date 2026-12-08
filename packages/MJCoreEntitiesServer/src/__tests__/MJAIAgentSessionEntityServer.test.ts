/**
 * Unit tests for the anonymous-ownership-key guard on `MJ: AI Agent Sessions` (backport of MJ #5997).
 * `ConversationID` is how an anonymous visitor's realtime session is owned; an anonymous caller must not
 * re-point an existing session at another conversation. The generated base is mocked to a settable stub.
 */
import { describe, it, expect, vi } from 'vitest';

vi.mock('@memberjunction/global', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@memberjunction/global')>();
    return { ...actual, RegisterClass: () => (target: unknown) => target };
});

vi.mock('@memberjunction/core-entities', () => {
    class StubSessionEntity {
        public IsSaved = true;
        public ContextCurrentUser: unknown = null;
        public Fields = new Map<string, { Dirty: boolean }>();
        public Validate(): { Success: boolean; Errors: unknown[] } {
            return { Success: true, Errors: [] };
        }
        public GetFieldByName(name: string): unknown {
            return this.Fields.get(name) ?? null;
        }
    }
    return { MJAIAgentSessionEntity: StubSessionEntity };
});

import { MJAIAgentSessionEntityServer } from '../custom/MJAIAgentSessionEntityServer.server';

type Stub = { IsSaved: boolean; ContextCurrentUser: unknown; Fields: Map<string, { Dirty: boolean }>; TransactionGroup?: unknown };

function session(opts: { saved: boolean; conversationIdDirty: boolean; anonymous: boolean }): MJAIAgentSessionEntityServer {
    const entity = new MJAIAgentSessionEntityServer();
    const stub = entity as unknown as Stub;
    stub.IsSaved = opts.saved;
    stub.ContextCurrentUser = { ID: 'anon-user', IsMagicLinkAnonymous: opts.anonymous };
    stub.Fields.set('ConversationID', { Dirty: opts.conversationIdDirty });
    return entity;
}

describe('MJAIAgentSessionEntityServer.Validate — ConversationID is not rewritable by an anonymous caller', () => {
    it('refuses an anonymous caller re-pointing an existing session at another conversation', () => {
        const result = session({ saved: true, conversationIdDirty: true, anonymous: true }).Validate();
        expect(result.Success).toBe(false);
        expect(JSON.stringify(result.Errors)).toContain('ConversationID');
    });

    it('allows an anonymous caller to set ConversationID when it creates the session', () => {
        expect(session({ saved: false, conversationIdDirty: true, anonymous: true }).Validate().Success).toBe(true);
    });

    it('allows an anonymous caller saving other fields (heartbeat, close)', () => {
        expect(session({ saved: true, conversationIdDirty: false, anonymous: true }).Validate().Success).toBe(true);
    });

    it('allows a named caller changing ConversationID', () => {
        expect(session({ saved: true, conversationIdDirty: true, anonymous: false }).Validate().Success).toBe(true);
    });

    it("refuses an anonymous caller whose 'Use' transaction variable will set ConversationID or ID at submit", () => {
        for (const field of ['ConversationID', 'id']) {
            const entity = session({ saved: true, conversationIdDirty: false, anonymous: true });
            (entity as unknown as Stub).TransactionGroup = { Variables: [{ EntityObject: entity, Type: 'Use', FieldName: field }] };
            expect(entity.Validate().Success).toBe(false);
        }
    });

    it("allows a 'Use' variable that targets another row", () => {
        const entity = session({ saved: true, conversationIdDirty: false, anonymous: true });
        (entity as unknown as Stub).TransactionGroup = { Variables: [{ EntityObject: {}, Type: 'Use', FieldName: 'ConversationID' }] };
        expect(entity.Validate().Success).toBe(true);
    });
});
