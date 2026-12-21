/**
 * Unit tests for the anonymous-ownership-key guard on `MJ: Conversations` (#4931).
 *
 * `Conversation.ExternalID` is the scope identity an anonymous visitor's realtime session is keyed on
 * (`AuthorizeSessionAccess`). Every anonymous visitor shares one Anonymous user, so under a role whose
 * RLS filters by `UserID` (the stock `UI` role) one visitor can load another visitor's conversation; this
 * guard is what stops it from rewriting `ExternalID` to its own identity and passing the ownership gate.
 *
 * The generated base (`MJConversationEntity`) is mocked to a settable stub, matching
 * MJAIAgentSessionEntityServer.test.ts.
 */
import { describe, it, expect, vi, afterEach } from 'vitest';
import { SetSystemUserLookup } from '@memberjunction/core';

vi.mock('@memberjunction/global', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@memberjunction/global')>();
    return { ...actual, RegisterClass: () => (target: unknown) => target };
});

/** Stands in for the shared delete rule; each test sets what it answers. */
const deleteDecision = vi.hoisted(() => vi.fn());

vi.mock('@memberjunction/core-entities', () => {
    /** Minimal stand-in for the generated MJConversationEntity. */
    class StubConversationEntity {
        public IsSaved = true;
        public ContextCurrentUser: unknown = null;
        public Fields = new Map<string, { Dirty: boolean; OldValue?: unknown; Value?: unknown }>();
        public Validate(): { Success: boolean; Errors: unknown[] } {
            return { Success: true, Errors: [] };
        }
        public GetFieldByName(name: string): unknown {
            return this.Fields.get(name) ?? null;
        }
        public ID = 'conv-1';
        public UserID: string | null = 'owner';
        public ProviderToUse = { ProviderType: 'Database' };
        public Results: Array<{ Success: boolean; Message: string; Type: string }> = [];
        public SuperDelete = vi.fn().mockResolvedValue(true);
        public async Delete(): Promise<boolean> {
            return this.SuperDelete();
        }
        public RegisterResultHistoryEntry(result: { Success: boolean; Message: string; Type: string }): void {
            this.Results.push(result);
        }
    }
    return { MJConversationEntity: StubConversationEntity, UserMayDeleteConversation: deleteDecision };
});


import { MJConversationEntityServer } from '../custom/MJConversationEntityServer.server';

type Field = { Dirty: boolean; OldValue?: unknown; Value?: unknown };
type Stub = { IsSaved: boolean; ContextCurrentUser: unknown; Fields: Map<string, Field>; TransactionGroup?: unknown };

function conversation(opts: { saved: boolean; externalIdDirty: boolean; anonymous: boolean }): MJConversationEntityServer {
    const entity = new MJConversationEntityServer();
    const stub = entity as unknown as Stub;
    stub.IsSaved = opts.saved;
    stub.ContextCurrentUser = { ID: 'anon-user', IsMagicLinkAnonymous: opts.anonymous };
    stub.Fields.set('ExternalID', { Dirty: opts.externalIdDirty });
    return entity;
}

describe('MJConversationEntityServer — ExternalID is not rewritable by an anonymous caller', () => {
    it('refuses an anonymous caller changing ExternalID on an existing conversation', () => {
        const result = conversation({ saved: true, externalIdDirty: true, anonymous: true }).Validate();
        expect(result.Success).toBe(false);
        expect(JSON.stringify(result.Errors)).toContain('ExternalID');
    });

    it('allows an anonymous caller to set ExternalID when it creates the conversation (the session/widget create path)', () => {
        expect(conversation({ saved: false, externalIdDirty: true, anonymous: true }).Validate().Success).toBe(true);
    });

    it('allows an anonymous caller saving other fields of its conversation', () => {
        expect(conversation({ saved: true, externalIdDirty: false, anonymous: true }).Validate().Success).toBe(true);
    });

    it('allows a named caller changing ExternalID', () => {
        expect(conversation({ saved: true, externalIdDirty: true, anonymous: false }).Validate().Success).toBe(true);
    });
});

describe('MJConversationEntityServer — a transaction variable cannot set ExternalID after the check (#4931)', () => {
    /** An anonymous caller's untouched, saved conversation enrolled in a group with these variables. */
    function inGroup(variables: (self: unknown) => Array<{ EntityObject: unknown; Type: 'Define' | 'Use'; FieldName: string }>): MJConversationEntityServer {
        const entity = conversation({ saved: true, externalIdDirty: false, anonymous: true });
        (entity as unknown as Stub).TransactionGroup = { Variables: variables(entity) };
        return entity;
    }

    it("refuses when a 'Use' variable will set ExternalID at submit (a Validate-time Dirty check cannot see it)", () => {
        const result = inGroup((self) => [{ EntityObject: self, Type: 'Use', FieldName: 'externalid' }]).Validate();
        expect(result.Success).toBe(false);
        expect(JSON.stringify(result.Errors)).toContain('ExternalID');
    });

    it("refuses when a 'Use' variable will set ID, which re-points the update at another row", () => {
        expect(inGroup((self) => [{ EntityObject: self, Type: 'Use', FieldName: 'ID' }]).Validate().Success).toBe(false);
    });

    it("allows a 'Define' variable on this row, and a 'Use' variable on another row", () => {
        expect(inGroup((self) => [{ EntityObject: self, Type: 'Define', FieldName: 'ExternalID' }]).Validate().Success).toBe(true);
        expect(inGroup(() => [{ EntityObject: {}, Type: 'Use', FieldName: 'ExternalID' }]).Validate().Success).toBe(true);
    });
});

describe('MJConversationEntityServer — Delete needs ownership, an Owner grant, or a privileged role', () => {
    type DeleteStub = { SuperDelete: ReturnType<typeof vi.fn>; Results: Array<{ Success: boolean; Message: string; Type: string }> };

    function deletable(): MJConversationEntityServer {
        const entity = new MJConversationEntityServer();
        (entity as unknown as Stub).ContextCurrentUser = { ID: 'grantee' };
        return entity;
    }

    it('refuses a caller the rule refuses (a View or Edit grantee), records the reason, and does not delete', async () => {
        deleteDecision.mockResolvedValueOnce({ Allowed: false, Reason: 'Only the owner, or someone with Owner access, can delete a conversation.' });
        const entity = deletable();

        expect(await entity.Delete()).toBe(false);

        const stub = entity as unknown as DeleteStub;
        expect(stub.SuperDelete).not.toHaveBeenCalled();
        expect(stub.Results).toHaveLength(1);
        expect(stub.Results[0]).toMatchObject({ Success: false, Type: 'delete' });
        expect(stub.Results[0].Message).toContain('Owner access');
    });

    it('asks the rule about this conversation and this caller', async () => {
        deleteDecision.mockResolvedValueOnce({ Allowed: true, Reason: null });
        const entity = deletable();

        await entity.Delete();

        expect(deleteDecision).toHaveBeenLastCalledWith(
            { ProviderType: 'Database' },
            { ID: 'grantee' },
            { ID: 'conv-1', UserID: 'owner' }
        );
    });

    it('deletes when the rule allows (owner, Owner grantee, Developer)', async () => {
        deleteDecision.mockResolvedValueOnce({ Allowed: true, Reason: null });
        const entity = deletable();

        expect(await entity.Delete()).toBe(true);
        expect((entity as unknown as DeleteStub).SuperDelete).toHaveBeenCalledOnce();
    });

    it('refuses when the permission check itself fails', async () => {
        deleteDecision.mockRejectedValueOnce(new Error('lookup failed'));
        const entity = deletable();

        expect(await entity.Delete()).toBe(false);
        expect((entity as unknown as DeleteStub).SuperDelete).not.toHaveBeenCalled();
        expect((entity as unknown as DeleteStub).Results[0].Message).toMatch(/Unable to verify/);
    });
});

describe('MJConversationEntityServer — only the owner changes who owns a conversation', () => {
    const OWNER = 'owner-1';
    /** A conversation owned by OWNER, saved by `savedBy`, with these fields changed. */
    function owned(savedBy: unknown, fields: Record<string, Field> = {}, saved = true): MJConversationEntityServer {
        const entity = new MJConversationEntityServer();
        const stub = entity as unknown as Stub;
        stub.IsSaved = saved;
        stub.ContextCurrentUser = savedBy;
        stub.Fields.set('UserID', { Dirty: false, OldValue: OWNER, Value: OWNER });
        for (const [name, field] of Object.entries(fields)) stub.Fields.set(name, field);
        return entity;
    }
    const colleague = { ID: 'colleague-2', IsMagicLinkAnonymous: false };
    const reOwn = { UserID: { Dirty: true, OldValue: OWNER, Value: 'someone-else' } };

    it('refuses a non-owner changing the owner', () => {
        const entity = owned(colleague);
        (entity as unknown as Stub).Fields.set('UserID', { Dirty: true, OldValue: OWNER, Value: colleague.ID });
        const result = entity.Validate();
        expect(result.Success).toBe(false);
        expect(JSON.stringify(result.Errors)).toContain('UserID');
    });

    it.each(['UserID', ' userid ', 'ID'])('refuses a non-owner whose transaction variable will set %s at submit', (fieldName) => {
        const entity = owned(colleague);
        (entity as unknown as Stub).TransactionGroup = { Variables: [{ EntityObject: entity, Type: 'Use', FieldName: fieldName }] };
        expect(entity.Validate().Success).toBe(false);
    });

    it('allows a non-owner moving the conversation to another folder, directly or through a transaction variable', () => {
        expect(owned(colleague, { ProjectID: { Dirty: true, OldValue: 'p1', Value: 'p2' } }).Validate().Success).toBe(true);
        const entity = owned(colleague);
        (entity as unknown as Stub).TransactionGroup = { Variables: [{ EntityObject: entity, Type: 'Use', FieldName: 'ProjectID' }] };
        expect(entity.Validate().Success).toBe(true);
    });

    it('allows a non-owner changing other fields', () => {
        expect(owned(colleague, { Name: { Dirty: true, OldValue: 'a', Value: 'b' } }).Validate().Success).toBe(true);
    });

    it('allows the owner to move and re-own, in any case of their ID', () => {
        const fields = { ProjectID: { Dirty: true, OldValue: 'p1', Value: 'p2' }, ...reOwn };
        expect(owned({ ID: OWNER.toUpperCase() }, fields).Validate().Success).toBe(true);
    });

    it('allows the server itself (no context user), a new conversation, and one with no owner on record', () => {
        expect(owned(null, reOwn).Validate().Success).toBe(true);
        expect(owned(colleague, reOwn, false).Validate().Success).toBe(true);
        const unowned = owned(colleague);
        (unowned as unknown as Stub).Fields.set('UserID', { Dirty: true, OldValue: null, Value: colleague.ID });
        expect(unowned.Validate().Success).toBe(true);
    });

    describe('the system user', () => {
        afterEach(() => SetSystemUserLookup(null));

        it('allows the system user', () => {
            SetSystemUserLookup(() => ({ ID: 'system' }) as never);
            expect(owned({ ID: 'system' }, reOwn).Validate().Success).toBe(true);
        });

        it('still refuses someone else while a lookup is registered', () => {
            SetSystemUserLookup(() => ({ ID: 'system' }) as never);
            expect(owned(colleague, reOwn).Validate().Success).toBe(false);
        });

        it('treats the caller as a regular user when the lookup answers with a promise', () => {
            SetSystemUserLookup(() => Promise.resolve({ ID: 'system' }) as never);
            expect(owned({ ID: 'system' }, reOwn).Validate().Success).toBe(false);
        });

        it('treats the caller as a regular user when the lookup answers with no user', () => {
            SetSystemUserLookup(() => null as never);
            expect(owned({ ID: 'system' }, reOwn).Validate().Success).toBe(false);
        });
    });
});
