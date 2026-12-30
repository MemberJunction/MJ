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
        public Fields = new Map<string, { OldValue?: unknown; Value?: unknown; Dirty?: boolean }>();
        public GetFieldByName(name: string): unknown {
            return this.Fields.get(name) ?? null;
        }
        public Validate(): { Success: boolean; Errors: unknown[] } {
            return { Success: true, Errors: [] };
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
        UserMayWriteConversation: writeDecision,
        // Comment threads in these tests are attached to a record the caller can read.
        UserCanReadLinkedRecord: async () => ({ Allowed: true, EntityInfo: null }),
        IsConversationHiddenByFieldSecurity: () => false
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

type FieldState = { OldValue?: unknown; Value?: unknown; Dirty?: boolean };

function setFields(entity: MJConversationEntityServer, fields: Record<string, FieldState>): void {
    const map = (entity as unknown as { Fields: Map<string, FieldState> }).Fields;
    for (const [name, state] of Object.entries(fields)) {
        map.set(name, state);
    }
}

function useVariableFor(entity: MJConversationEntityServer, fieldName: string): void {
    Object.assign(entity, { TransactionGroup: { Variables: [{ EntityObject: entity, Type: 'Use', FieldName: fieldName }] } });
}

const storedThread: Record<string, FieldState> = {
    AnchorType: { OldValue: 'Record', Value: 'Record' },
    LinkedEntityID: { OldValue: 'entity-1', Value: 'entity-1' },
    LinkedRecordID: { OldValue: 'record-1', Value: 'record-1' },
};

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
        writeDecision.mockResolvedValueOnce({ Allowed: true, Reason: null, Loaded: true });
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

    it('refuses when the conversation could not be checked for the caller', async () => {
        writeDecision.mockResolvedValueOnce({ Allowed: true, Reason: null, Loaded: false });
        const notLoaded = savedBy(colleague);
        expect(await notLoaded.Save()).toBe(false);
        expect(notLoaded.SuperSave).not.toHaveBeenCalled();

        writeDecision.mockRejectedValueOnce(new Error('read failed'));
        const failed = savedBy(colleague);
        expect(await failed.Save()).toBe(false);
        expect(failed.SuperSave).not.toHaveBeenCalled();
    });

    it('asks the write rule when a conversation stored without an attachment is given one', async () => {
        writeDecision.mockResolvedValueOnce({ Allowed: false, Reason: 'You have view-only access to this conversation.', Loaded: true });
        const entity = savedBy(colleague, { AnchorType: 'Record', LinkedEntityID: 'entity-9', LinkedRecordID: 'record-9' });
        setFields(entity, {
            AnchorType: { OldValue: null, Value: 'Record', Dirty: true },
            LinkedEntityID: { OldValue: null, Value: 'entity-9', Dirty: true },
            LinkedRecordID: { OldValue: null, Value: 'record-9', Dirty: true },
        });

        expect(await entity.Save()).toBe(false);
        expect(writeDecision).toHaveBeenCalledOnce();
    });

    it('leaves a stored comment thread that stays attached to its own check', async () => {
        const entity = savedBy(colleague, { AnchorType: 'Record', LinkedEntityID: 'entity-1', LinkedRecordID: 'record-1' });
        setFields(entity, { ...storedThread, IsResolved: { OldValue: false, Value: true, Dirty: true } });

        expect(await entity.Save()).toBe(true);
        expect(writeDecision).not.toHaveBeenCalled();
    });

    it('refuses a comment thread change whose ID a transaction variable sets', async () => {
        const entity = savedBy(colleague, { AnchorType: 'Record', LinkedEntityID: 'entity-1', LinkedRecordID: 'record-1' });
        setFields(entity, { ...storedThread, UserID: { OldValue: 'colleague-2' } });
        useVariableFor(entity, 'ID');

        expect(await entity.Save()).toBe(false);
        expect(entity.SuperSave).not.toHaveBeenCalled();
    });
});

function validationFields(entity: MJConversationEntityServer): string[] {
    const result = entity.Validate() as unknown as { Errors: Array<{ Source: string }> };
    return result.Errors.map((e) => e.Source);
}

describe('MJConversationEntityServer — validating a conversation change', () => {
    beforeEach(() => {
        vi.spyOn(WellKnownUserSource.Instance, 'IsSystemUser').mockImplementation((u) => (u as { ID?: string } | null)?.ID === 'system');
    });

    it('refuses a saved conversation whose ID a transaction variable sets, from the owner too', () => {
        const entity = savedBy(colleague);
        setFields(entity, { UserID: { OldValue: 'colleague-2' } });
        useVariableFor(entity, 'ID');

        expect(validationFields(entity)).toContain('ID');
    });

    it("lets only the owner change what a comment thread is attached to", () => {
        const byOther = savedBy(colleague);
        setFields(byOther, { ...storedThread, UserID: { OldValue: 'owner-1' }, LinkedRecordID: { OldValue: 'record-1', Value: 'record-2', Dirty: true } });
        expect(validationFields(byOther)).toContain('AnchorType');

        const madeThread = savedBy(colleague);
        setFields(madeThread, { UserID: { OldValue: 'owner-1' }, AnchorType: { OldValue: null, Value: 'Record', Dirty: true } });
        expect(validationFields(madeThread)).toContain('AnchorType');

        const byOwner = savedBy(colleague);
        setFields(byOwner, { ...storedThread, UserID: { OldValue: 'colleague-2' }, LinkedRecordID: { OldValue: 'record-1', Value: 'record-2', Dirty: true } });
        expect(validationFields(byOwner)).not.toContain('AnchorType');
    });

    it("lets only the owner change a comment thread's anchor key", () => {
        const entity = savedBy(colleague);
        setFields(entity, { ...storedThread, UserID: { OldValue: 'owner-1' }, AnchorKey: { OldValue: 'Title', Value: 'Salary', Dirty: true } });

        expect(validationFields(entity)).toContain('AnchorType');
    });

    it("lets only the owner set what a comment thread is attached to from a transaction variable", () => {
        const entity = savedBy(colleague);
        setFields(entity, { ...storedThread, UserID: { OldValue: 'owner-1' } });
        useVariableFor(entity, 'LinkedRecordID');

        expect(validationFields(entity)).toContain('AnchorType');
    });

    it('does not apply the attachment rule to conversations that are not comment threads', () => {
        const entity = savedBy(colleague);
        setFields(entity, {
            UserID: { OldValue: 'owner-1' },
            LinkedEntityID: { OldValue: null, Value: 'entity-1', Dirty: true },
            LinkedRecordID: { OldValue: null, Value: 'record-1', Dirty: true },
        });

        expect(validationFields(entity)).not.toContain('AnchorType');
    });

    it('lets only the server create a meeting room conversation', () => {
        const byUser = savedBy(colleague, { IsSaved: false });
        setFields(byUser, { Type: { Value: 'Meeting Room', Dirty: true } });
        expect(validationFields(byUser)).toContain('Type');

        const bySystem = savedBy({ ID: 'system' }, { IsSaved: false });
        setFields(bySystem, { Type: { Value: 'Meeting Room', Dirty: true } });
        expect(validationFields(bySystem)).toEqual([]);
    });

    it("lets only the server change a meeting room's type, room or recording", () => {
        for (const field of ['ExternalID', 'EgressID', 'RecordingFileID']) {
            const entity = savedBy(colleague);
            setFields(entity, { UserID: { OldValue: 'colleague-2' }, Type: { OldValue: 'Meeting Room', Value: 'Meeting Room' }, [field]: { OldValue: 'a', Value: 'b', Dirty: true } });
            expect(validationFields(entity)).toContain('Type');
        }

        const madeRoom = savedBy(colleague);
        setFields(madeRoom, { UserID: { OldValue: 'colleague-2' }, Type: { OldValue: null, Value: 'Meeting Room', Dirty: true } });
        expect(validationFields(madeRoom)).toContain('Type');

        const viaVariable = savedBy(colleague);
        setFields(viaVariable, { UserID: { OldValue: 'colleague-2' }, Type: { OldValue: 'Meeting Room', Value: 'Meeting Room' } });
        useVariableFor(viaVariable, 'ExternalID');
        expect(validationFields(viaVariable)).toContain('Type');
    });

    it('lets only the server change a meeting room into another type', () => {
        const entity = savedBy(colleague);
        setFields(entity, { UserID: { OldValue: 'colleague-2' }, Type: { OldValue: 'Meeting Room', Value: 'Chat', Dirty: true } });

        expect(validationFields(entity)).toContain('Type');
    });

    it("lets only the server set a conversation's type from a transaction variable", () => {
        const entity = savedBy(colleague);
        setFields(entity, { UserID: { OldValue: 'colleague-2' }, Type: { OldValue: 'Chat', Value: 'Chat' } });
        useVariableFor(entity, 'Type');

        expect(validationFields(entity)).toContain('Type');
    });

    it("lets a meeting room's owner rename it", () => {
        const entity = savedBy(colleague);
        setFields(entity, { UserID: { OldValue: 'colleague-2' }, Type: { OldValue: 'Meeting Room', Value: 'Meeting Room' }, Name: { OldValue: 'a', Value: 'b', Dirty: true } });

        expect(validationFields(entity)).toEqual([]);
    });
});
