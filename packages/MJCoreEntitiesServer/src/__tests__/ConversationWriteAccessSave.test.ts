import { describe, it, expect, vi, beforeEach } from 'vitest';

/**
 * Who may save changes to an existing conversation through `MJConversationEntityServer.Save`, and the rules
 * `Validate` applies to every change.
 */

vi.mock('@memberjunction/global', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@memberjunction/global')>();
    return { ...actual, RegisterClass: () => (target: unknown) => target };
});

/** Stands in for the caller's grant level on the conversation; each test sets what it answers. */
const grantLevel = vi.hoisted(() => vi.fn());

vi.mock('@memberjunction/core-entities', () => {
    class StubConversationEntity {
        public ID = 'conv-1';
        public IsSaved = true;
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
    const engine = { Config: vi.fn().mockResolvedValue(undefined), GetUserResourcePermissionLevel: grantLevel };
    return {
        MJConversationEntity: StubConversationEntity,
        UserMayDeleteConversation: vi.fn(),
        ResourcePermissionEngine: { GetProviderInstance: () => engine }
    };
});

import { WellKnownUserSource } from '@memberjunction/core';
import { MJConversationEntityServer } from '../custom/MJConversationEntityServer.server';

type FieldState = { OldValue?: unknown; Value?: unknown; Dirty?: boolean };
type Stub = { SuperSave: ReturnType<typeof vi.fn>; Results: Array<{ Success: boolean; Message: string }> };

function changedBy(user: unknown, fields: Record<string, FieldState> = {}, saved = true): MJConversationEntityServer & Stub {
    // The generated base is stubbed above, so the constructor needs no entity metadata.
    const entity = new (MJConversationEntityServer as unknown as new () => MJConversationEntityServer)() as MJConversationEntityServer & Stub;
    Object.assign(entity, { ContextCurrentUser: user, IsSaved: saved });
    const map = (entity as unknown as { Fields: Map<string, FieldState> }).Fields;
    for (const [name, state] of Object.entries(fields)) {
        map.set(name, state);
    }
    return entity;
}

function useVariableFor(entity: MJConversationEntityServer, fieldName: string): void {
    Object.assign(entity, { TransactionGroup: { Variables: [{ EntityObject: entity, Type: 'Use', FieldName: fieldName }] } });
}

function validationFields(entity: MJConversationEntityServer): string[] {
    const result = entity.Validate() as unknown as { Errors: Array<{ Source: string }> };
    return result.Errors.map((e) => e.Source);
}

const colleague = { ID: 'colleague-2', IsMagicLinkAnonymous: false, UserRoles: [] };
const ownedByOther = { UserID: { OldValue: 'owner-1' } };

describe('MJConversationEntityServer — saving changes to a conversation', () => {
    beforeEach(() => {
        grantLevel.mockReset();
        vi.spyOn(WellKnownUserSource.Instance, 'IsSystemUser').mockImplementation((u) => (u as { ID?: string } | null)?.ID === 'system');
    });

    it('refuses a caller with view-only or no access, records the reason, and does not save', async () => {
        for (const level of ['View', null]) {
            grantLevel.mockReturnValueOnce(level);
            const entity = changedBy(colleague, ownedByOther);

            expect(await entity.Save()).toBe(false);
            expect(entity.SuperSave).not.toHaveBeenCalled();
            expect(entity.Results[0]).toMatchObject({ Success: false });
        }
        expect(grantLevel).toHaveBeenCalledWith('81D4BC3D-9FEB-EF11-B01A-286B35C04427', 'conv-1', colleague);
    });

    it('saves for an Edit or Owner grantee', async () => {
        for (const level of ['Edit', 'Owner']) {
            grantLevel.mockReturnValueOnce(level);
            expect(await changedBy(colleague, ownedByOther).Save()).toBe(true);
        }
    });

    it("saves the owner's change without asking", async () => {
        expect(await changedBy(colleague, { UserID: { OldValue: 'colleague-2' } }).Save()).toBe(true);
        expect(grantLevel).not.toHaveBeenCalled();
    });

    it('refuses when the access check cannot finish', async () => {
        grantLevel.mockImplementationOnce(() => {
            throw new Error('read failed');
        });
        vi.spyOn(console, 'error').mockImplementation(() => undefined);
        const entity = changedBy(colleague, ownedByOther);

        expect(await entity.Save()).toBe(false);
        expect(entity.SuperSave).not.toHaveBeenCalled();
    });

    it('refuses a change whose ID a transaction variable sets, from the owner too', async () => {
        const entity = changedBy(colleague, { UserID: { OldValue: 'colleague-2' } });
        useVariableFor(entity, 'ID');

        expect(await entity.Save()).toBe(false);
        expect(entity.SuperSave).not.toHaveBeenCalled();
    });

    it('does not ask for a new conversation, the system user, or an anonymous visitor', async () => {
        for (const entity of [
            changedBy(colleague, ownedByOther, false),
            changedBy({ ID: 'system' }, ownedByOther),
            changedBy({ ID: 'anon', IsMagicLinkAnonymous: true }, ownedByOther)
        ]) {
            expect(await entity.Save()).toBe(true);
        }
        expect(grantLevel).not.toHaveBeenCalled();
    });
});

describe('MJConversationEntityServer — validating a conversation change', () => {
    beforeEach(() => {
        vi.spyOn(WellKnownUserSource.Instance, 'IsSystemUser').mockImplementation((u) => (u as { ID?: string } | null)?.ID === 'system');
    });

    it('refuses a saved conversation whose ID a transaction variable sets, from the owner too', () => {
        const entity = changedBy(colleague, { UserID: { OldValue: 'colleague-2' } });
        useVariableFor(entity, 'ID');

        expect(validationFields(entity)).toContain('ID');
    });

    it('lets only the server create a meeting room conversation', () => {
        expect(validationFields(changedBy(colleague, { Type: { Value: 'Meeting Room', Dirty: true } }, false))).toContain('Type');
        expect(validationFields(changedBy({ ID: 'system' }, { Type: { Value: 'Meeting Room', Dirty: true } }, false))).toEqual([]);
    });

    it("lets only the server change a meeting room's type, room or recording", () => {
        const room = { UserID: { OldValue: 'colleague-2' }, Type: { OldValue: 'Meeting Room', Value: 'Meeting Room' } };
        for (const field of ['ExternalID', 'EgressID', 'RecordingFileID']) {
            expect(validationFields(changedBy(colleague, { ...room, [field]: { OldValue: 'a', Value: 'b', Dirty: true } }))).toContain('Type');
        }
        expect(validationFields(changedBy(colleague, { UserID: { OldValue: 'colleague-2' }, Type: { OldValue: null, Value: 'Meeting Room', Dirty: true } }))).toContain('Type');

        const viaVariable = changedBy(colleague, room);
        useVariableFor(viaVariable, 'ExternalID');
        expect(validationFields(viaVariable)).toContain('Type');
    });

    it("lets a meeting room's owner rename it", () => {
        const entity = changedBy(colleague, {
            UserID: { OldValue: 'colleague-2' },
            Type: { OldValue: 'Meeting Room', Value: 'Meeting Room' },
            Name: { OldValue: 'a', Value: 'b', Dirty: true }
        });

        expect(validationFields(entity)).toEqual([]);
    });
});
