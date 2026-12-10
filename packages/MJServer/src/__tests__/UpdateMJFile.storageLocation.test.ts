// type-graphql decorators in the resolver graph need the Reflect.metadata polyfill at import time.
import 'reflect-metadata';
/**
 * `MJ: Files` updates through `ResolverBase.UpdateRecord`. Once a row exists, the storage location it names
 * (`ProviderID`, `ProviderKey`) is server-owned: every file-ID route, and any capability already issued for the row,
 * acts on the object those fields name. A client update must not be able to re-point an existing row, whether or not
 * the entity tracks record changes, and whatever the client claims in `OldValues___`.
 *
 * The resolver base and the server entity class are real. The provider hands out real entity objects, loads a fixed
 * stored row, and records each save instead of writing it.
 */
import { describe, it, expect } from 'vitest';
import { EntityInfo, UserInfo, UserRoleInfo } from '@memberjunction/core';
import type { BaseEntity, DatabaseProviderBase, IEntityDataProvider } from '@memberjunction/core';
import { MJFileEntityServer } from '@memberjunction/core-entities-server';
import type { PubSubEngine } from 'type-graphql';
import { ResolverBase } from '../generic/ResolverBase.js';
import type { UserPayload } from '../types.js';

const ENTITY_ID = 'E0000000-0000-4000-8000-0000000000F1';
const UI_ROLE_ID = 'E1000000-0000-4000-8000-000000000001';
const FILE_ID = 'C0000000-0000-4000-8000-0000000000F1';
const OPEN_PROVIDER_ID = 'D0000000-0000-4000-8000-000000000001';
const OTHER_PROVIDER_ID = 'D0000000-0000-4000-8000-000000000002';

/** A UI-role user who may update `MJ: Files` rows. */
const UI_USER = new UserInfo(null, {
    ID: 'A0000000-0000-4000-8000-000000000002',
    Email: 'ui-user@example.com',
    Type: 'User',
    UserRoles: [new UserRoleInfo({ UserID: 'A0000000-0000-4000-8000-000000000002', RoleID: UI_ROLE_ID })],
});

const STORED_ROW = {
    ID: FILE_ID, Name: 'mine.pdf', Description: 'before', ContentType: 'application/pdf', Status: 'Uploaded',
    ProviderID: OPEN_PROVIDER_ID, ProviderKey: 'me/mine.pdf',
};

/** `MJ: Files` as the database describes it, with record-change tracking set per test. */
function filesEntity(trackRecordChanges: boolean): EntityInfo {
    return new EntityInfo({
        ID: ENTITY_ID,
        Name: 'MJ: Files',
        SchemaName: '__mj',
        BaseTable: 'File',
        BaseView: 'vwFiles',
        Status: 'Active',
        IncludeInAPI: true,
        AllowCreateAPI: true,
        AllowUpdateAPI: true,
        AllowDeleteAPI: true,
        TrackRecordChanges: trackRecordChanges,
        EnableFieldLevelSecurity: false,
        EntityPermissions: [{
            ID: 'P0000000-0000-4000-8000-0000000000F1', EntityID: ENTITY_ID, RoleID: UI_ROLE_ID,
            CanCreate: true, CanRead: true, CanUpdate: true, CanDelete: true,
        }],
        EntityFields: [
            { Name: 'ID', Type: 'uniqueidentifier', AllowsNull: false, IsPrimaryKey: true },
            { Name: 'Name', Type: 'nvarchar', AllowsNull: false },
            { Name: 'Description', Type: 'nvarchar', AllowsNull: true },
            { Name: 'ContentType', Type: 'nvarchar', AllowsNull: true },
            { Name: 'Status', Type: 'nvarchar', AllowsNull: false },
            { Name: 'ProviderID', Type: 'uniqueidentifier', AllowsNull: false },
            { Name: 'ProviderKey', Type: 'nvarchar', AllowsNull: true },
        ].map((c, i) => ({
            ID: `F0000000-0000-4000-8000-0000000000${10 + i}`,
            EntityID: ENTITY_ID,
            Sequence: i + 1,
            Length: 0,
            Precision: 0,
            Scale: 0,
            AllowUpdateAPI: true,
            ...c,
        })),
    });
}

const PAYLOAD: UserPayload = { email: UI_USER.Email, userRecord: UI_USER, sessionId: 'test-session' };
const PUB_SUB = { publish: async (): Promise<void> => undefined } as unknown as PubSubEngine;

/** A database provider whose load returns the stored row, and which records each save it receives. */
function recordingDatabase(trackRecordChanges: boolean): { Saves: Array<Record<string, unknown>>; Loads: number[]; Provider: DatabaseProviderBase } {
    const saves: Array<Record<string, unknown>> = [];
    const loads: number[] = [];
    const info = filesEntity(trackRecordChanges);
    const entityData = {
        SetCachedRecordName(): void {
            // lts/5's BaseEntity caches the saved record's name on its provider; nothing to cache here.
        },
        async Load(): Promise<Record<string, unknown>> {
            loads.push(1);
            return { ...STORED_ROW };
        },
        async Save(entity: BaseEntity): Promise<Record<string, unknown>> {
            saves.push(entity.GetAll());
            return entity.GetAll();
        },
    } as unknown as IEntityDataProvider;
    const database = {
        async GetEntityObject(_entityName: string, user: UserInfo): Promise<MJFileEntityServer> {
            const file = new MJFileEntityServer(info, entityData);
            file.ContextCurrentUser = user;
            return file;
        },
    } as unknown as DatabaseProviderBase;
    return { Saves: saves, Loads: loads, Provider: database };
}

class UpdateHarness extends ResolverBase {
    public async Update(input: Record<string, unknown>, provider: DatabaseProviderBase): Promise<string> {
        try {
            await this.UpdateRecord('MJ: Files', input, provider, PAYLOAD, PUB_SUB);
            return 'saved';
        } catch (e) {
            return e instanceof Error ? e.message : String(e);
        }
    }
}

/** An update input whose `OldValues___` reports `claimedOld` as the row's prior state. */
function updateInput(newValues: Record<string, unknown>, claimedOld: Record<string, unknown>): Record<string, unknown> {
    return {
        ...newValues,
        OldValues___: Object.entries(claimedOld).map(([Key, Value]) => ({ Key, Value: String(Value) })),
    };
}

describe('MJ: Files update — the storage location of an existing row cannot be re-pointed by a client', () => {
    it('refuses a new ProviderKey and ProviderID with the Name unchanged (record changes tracked)', async () => {
        const db = recordingDatabase(true);
        const repointed = { ...STORED_ROW, ProviderID: OTHER_PROVIDER_ID, ProviderKey: 'someone-else/theirs.pdf' };

        const outcome = await new UpdateHarness().Update(updateInput(repointed, STORED_ROW), db.Provider);

        expect(db.Saves).toEqual([]);
        expect(outcome).not.toBe('saved');
    });

    it('refuses a re-point whose OldValues___ claim the new location, when record changes are not tracked', async () => {
        const db = recordingDatabase(false);
        const repointed = { ...STORED_ROW, ProviderID: OTHER_PROVIDER_ID, ProviderKey: 'someone-else/theirs.pdf' };

        const outcome = await new UpdateHarness().Update(updateInput(repointed, repointed), db.Provider);

        expect(db.Loads.length).toBe(1);
        expect(db.Saves).toEqual([]);
        expect(outcome).not.toBe('saved');
    });

    it('still saves an edit that leaves the storage location alone', async () => {
        const db = recordingDatabase(false);
        const edited = { ...STORED_ROW, Description: 'after' };

        // The write is what matters here; mapping the saved row back out needs global metadata this harness lacks.
        await new UpdateHarness().Update(updateInput(edited, STORED_ROW), db.Provider);

        expect(db.Saves.length).toBe(1);
        expect(db.Saves[0].Description).toBe('after');
        expect(db.Saves[0].ProviderKey).toBe(STORED_ROW.ProviderKey);
    });
});
