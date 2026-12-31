// type-graphql decorators in the resolver graph need the Reflect.metadata polyfill at import time.
import 'reflect-metadata';
/**
 * The delete mutation and transaction groups send the record back to the caller. Those values
 * go out with the encrypted-field rule: a field the API may not decrypt comes back masked.
 */
import { describe, expect, it, vi } from 'vitest';
vi.mock('../config.js', () => ({ configInfo: { multiTenancy: { enabled: false, contextSource: 'header' } } }));
import { BaseEntity, CompositeKey, EntityInfo, UserInfo, UserRoleInfo } from '@memberjunction/core';
import type { IEntityDataProvider } from '@memberjunction/core';
import { ENCRYPTED_SENTINEL } from '@memberjunction/global';
import { ResolverBase } from '../generic/ResolverBase.js';
import { TransactionOperationType, TransactionResolver } from '../resolvers/TransactionGroupResolver.js';
import type { AppContext } from '../types.js';

const ENTITY_NAME = 'Sealed Notes';
const ENTITY_ID = 'E0000000-0000-4000-8000-0000000000F1';
const ROLE_ID = 'E1000000-0000-4000-8000-0000000000F2';
const STORED_SECRET = 'stored-secret-value';

const NOTE_ENTITY = new EntityInfo({
    ID: ENTITY_ID,
    Name: ENTITY_NAME,
    SchemaName: '__mj',
    BaseTable: 'SealedNote',
    BaseView: 'vwSealedNotes',
    Status: 'Active',
    IncludeInAPI: true,
    AllowCreateAPI: true,
    AllowUpdateAPI: true,
    AllowDeleteAPI: true,
    TrackRecordChanges: false,
    EnableFieldLevelSecurity: false,
    EntityPermissions: [{
        ID: 'P0000000-0000-4000-8000-0000000000F1', EntityID: ENTITY_ID, RoleID: ROLE_ID,
        CanCreate: true, CanRead: true, CanUpdate: true, CanDelete: true,
    }],
    EntityFields: [
        { Name: 'ID', Type: 'nvarchar', AllowsNull: false, IsPrimaryKey: true, AllowUpdateAPI: true, ReadOnly: false },
        { Name: 'Body', Type: 'nvarchar', AllowsNull: true, AllowUpdateAPI: true, ReadOnly: false },
        {
            Name: 'Secret', Type: 'nvarchar', AllowsNull: true, AllowUpdateAPI: true, ReadOnly: false,
            Encrypt: true, EncryptionKeyID: 'k-1', AllowDecryptInAPI: false, SendEncryptedValue: false,
        },
    ].map((c, i) => ({
        ID: `F0000000-0000-4000-8000-0000000000F${i}`,
        EntityID: ENTITY_ID,
        Sequence: i + 1,
        Length: 0,
        Precision: 0,
        Scale: 0,
        ...c,
    })),
});

const USER = new UserInfo(null, {
    ID: 'A0000000-0000-4000-8000-0000000000F3',
    Email: 'note-user@example.com',
    Type: 'User',
    UserRoles: [new UserRoleInfo({ UserID: 'A0000000-0000-4000-8000-0000000000F3', RoleID: ROLE_ID })],
});

class SealedNoteEntity extends BaseEntity {}

/** A data provider that loads a stored row holding the field's value and accepts every write. */
const entityData = {
    async Load(): Promise<Record<string, unknown>> {
        return { ID: 'note-1', Body: 'body', Secret: STORED_SECRET };
    },
    async Save(entity: BaseEntity): Promise<Record<string, unknown>> {
        return entity.GetAll();
    },
    async Delete(): Promise<boolean> {
        return true;
    },
} as unknown as IEntityDataProvider;

function provider() {
    return {
        Entities: [NOTE_ENTITY],
        EntityByID: (id: string) => (id === ENTITY_ID ? NOTE_ENTITY : undefined),
        CreateTransactionGroup: async () => ({ AddVariable: () => undefined, AddTransaction: () => undefined, Submit: async () => true }),
        GetEntityObject: async (_name: string, user: UserInfo) => {
            const note = new SealedNoteEntity(NOTE_ENTITY, entityData);
            note.ContextCurrentUser = user;
            return note;
        },
    };
}

/** Drives the real `ResolverBase.DeleteRecord`, with the scope check, hooks and listener stubbed. */
async function deleteNote(): Promise<Record<string, unknown>> {
    const resolver = Object.create(ResolverBase.prototype) as Record<string, unknown> & {
        DeleteRecord: (...args: unknown[]) => Promise<Record<string, unknown>>;
    };
    resolver.CheckAPIKeyScopeAuthorization = async () => undefined;
    resolver.BeforeDelete = async () => true;
    resolver.AfterDelete = async () => undefined;
    resolver.ListenForEntityMessages = () => undefined;
    resolver.GetUserFromPayload = () => USER;
    return resolver.DeleteRecord(
        ENTITY_NAME,
        CompositeKey.FromKeyValuePair('ID', 'note-1'),
        {},
        provider(),
        { email: USER.Email, userRecord: USER },
        { publish: async () => undefined },
    );
}

describe('write responses for an encrypted field the API may not decrypt', () => {
    it('masks the field in the delete mutation response', async () => {
        const returned = await deleteNote();

        expect(returned.ID).toBe('note-1');
        expect(returned.Secret).toBe(ENCRYPTED_SENTINEL);
    });

    it('returns the deleted record with the field masked in a transaction group Delete result', async () => {
        const context = {
            providers: [{ type: 'Read-Write', provider: provider() }],
            userPayload: { email: USER.Email, userRecord: USER },
        } as unknown as AppContext;
        const group = {
            Items: [{
                EntityName: ENTITY_NAME,
                EntityObjectJSON: JSON.stringify({ ID: 'note-1' }),
                OperationType: TransactionOperationType.Delete,
            }],
            Variables: [],
        };

        const result = await new TransactionResolver().ExecuteTransactionGroup(group, context);

        expect(result.Success).toBe(true);
        const deleted = JSON.parse(result.ResultsJSON[0]);
        expect(deleted.Body).toBe('body');
        expect(deleted.Secret).toBe(ENCRYPTED_SENTINEL);
        expect(result.ResultsJSON.join('')).not.toContain(STORED_SECRET);
    });

    it('masks the field in a transaction group Update result', async () => {
        const context = {
            providers: [{ type: 'Read-Write', provider: provider() }],
            userPayload: { email: USER.Email, userRecord: USER },
        } as unknown as AppContext;
        const group = {
            Items: [{
                EntityName: ENTITY_NAME,
                EntityObjectJSON: JSON.stringify({ ID: 'note-1', Body: 'changed' }),
                OperationType: TransactionOperationType.Update,
            }],
            Variables: [],
        };

        const result = await new TransactionResolver().ExecuteTransactionGroup(group, context);

        expect(result.Success).toBe(true);
        const saved = JSON.parse(result.ResultsJSON[0]);
        expect(saved.Body).toBe('changed');
        expect(saved.Secret).toBe(ENCRYPTED_SENTINEL);
        expect(result.ResultsJSON.join('')).not.toContain(STORED_SECRET);
    });
});
