import { describe, it, expect, vi, beforeEach } from 'vitest';

/**
 * Who may save changes to an existing conversation through `MJConversationEntityServer.Save`.
 * The rule itself (`UserMayWriteConversation`) has its own tests in core-entities; these check that
 * Save asks it, and when.
 */

vi.mock('@memberjunction/global', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@memberjunction/global')>();
    return { ...actual, RegisterClass: () => (target: unknown) => target };
});

/** Stands in for the shared write rule; each test sets what it answers. */
const writeDecision = vi.hoisted(() => vi.fn());

vi.mock('@memberjunction/core-entities', async () => {
    const { IsInheritingFolderAccess, IsInheritingFolderAccessInSQL, CanonicalizeConversationAdditionalData } =
        await vi.importActual<typeof import('@memberjunction/core-entities')>('@memberjunction/core-entities');
    class StubConversationEntity {
        public ID = 'conv-1';
        public IsSaved = true;
        public AnchorType: string | null = null;
        public LinkedEntityID: string | null = null;
        public LinkedRecordID: string | null = null;
        public ContextCurrentUser: unknown = null;
        public ProviderToUse = { ProviderType: 'Database' };
        public Results: Array<{ Success: boolean; Message: string }> = [];
        public SuperSave = vi.fn().mockResolvedValue(true);
        public TransactionGroup: unknown = undefined;
        public Fields = new Map<string, { OldValue?: unknown }>();
        public GetFieldByName(name: string): unknown {
            return this.Fields.get(name) ?? null;
        }
        public async Save(): Promise<boolean> {
            return this.SuperSave();
        }
        public RegisterResultHistoryEntry(result: { Success: boolean; Message: string }): void {
            this.Results.push(result);
        }
    }
    return {
        MJConversationEntity: StubConversationEntity,
        IsInheritingFolderAccess,
        IsInheritingFolderAccessInSQL,
        CanonicalizeConversationAdditionalData,
        UserMayWriteConversation: writeDecision
    };
});

import { WellKnownUserSource } from '@memberjunction/core';
import { MJConversationEntityServer } from '../custom/MJConversationEntityServer.server';

type Stub = {
    IsSaved: boolean;
    AnchorType: string | null;
    LinkedEntityID: string | null;
    LinkedRecordID: string | null;
    ContextCurrentUser: unknown;
    SuperSave: ReturnType<typeof vi.fn>;
    Results: Array<{ Success: boolean; Message: string }>;
};

function savedBy(user: unknown, fields: Partial<Stub> = {}): MJConversationEntityServer & Stub {
    // The generated base is stubbed above, so the constructor needs no entity metadata.
    const entity = new (MJConversationEntityServer as unknown as new () => MJConversationEntityServer)() as MJConversationEntityServer & Stub;
    Object.assign(entity, { ContextCurrentUser: user }, fields);
    return entity;
}

const colleague = { ID: 'colleague-2', IsMagicLinkAnonymous: false };

describe('MJConversationEntityServer — saving changes to a conversation', () => {
    beforeEach(() => {
        writeDecision.mockReset();
        vi.spyOn(WellKnownUserSource.Instance, 'IsSystemUser').mockImplementation((u) => (u as { ID?: string } | null)?.ID === 'system');
    });

    it('refuses a caller the write rule refuses, records the reason, and does not save', async () => {
        writeDecision.mockResolvedValueOnce({ Allowed: false, Reason: 'You have view-only access to this conversation.' });
        const entity = savedBy(colleague);

        expect(await entity.Save()).toBe(false);

        expect(entity.SuperSave).not.toHaveBeenCalled();
        expect(entity.Results[0]).toMatchObject({ Success: false, Message: 'You have view-only access to this conversation.' });
        expect(writeDecision).toHaveBeenCalledWith({ ProviderType: 'Database' }, colleague, 'conv-1');
    });

    it('saves when the write rule allows (owner, Edit or Owner grantee)', async () => {
        writeDecision.mockResolvedValueOnce({ Allowed: true, Reason: null });
        const entity = savedBy(colleague);

        expect(await entity.Save()).toBe(true);
        expect(entity.SuperSave).toHaveBeenCalledOnce();
    });

    it("saves the owner's change without asking", async () => {
        const entity = savedBy(colleague);
        (entity as unknown as { Fields: Map<string, { OldValue?: unknown }> }).Fields.set('UserID', { OldValue: 'colleague-2' });

        expect(await entity.Save()).toBe(true);
        expect(writeDecision).not.toHaveBeenCalled();
    });

    it("refuses a change whose ID a transaction variable sets, from the owner too", async () => {
        const entity = savedBy(colleague);
        (entity as unknown as { Fields: Map<string, { OldValue?: unknown }> }).Fields.set('UserID', { OldValue: 'colleague-2' });
        Object.assign(entity, { TransactionGroup: { Variables: [{ EntityObject: entity, Type: 'Use', FieldName: 'ID' }] } });

        expect(await entity.Save()).toBe(false);
        expect(entity.SuperSave).not.toHaveBeenCalled();
    });

    it('does not ask for a new conversation, the system user, or an anonymous visitor', async () => {
        for (const entity of [
            savedBy(colleague, { IsSaved: false }),
            savedBy({ ID: 'system' }),
            savedBy({ ID: 'anon', IsMagicLinkAnonymous: true })
        ]) {
            expect(await entity.Save()).toBe(true);
        }
        expect(writeDecision).not.toHaveBeenCalled();
    });
});
