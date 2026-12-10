// type-graphql decorators in the resolver graph need the Reflect.metadata polyfill at import time.
import 'reflect-metadata';
/**
 * Share-permission rows (`MJ: Artifact Permissions`, `MJ: Collection Permissions`,
 * `MJ: Dashboard Permissions`) go through `ResolverBase.UpdateRecord`. Their entity classes let a
 * row's grantor update it without role-level update rights, deciding from the stored grantor. The
 * update must therefore start from the stored row, not from `OldValues___` the client supplies.
 *
 * The resolver base and the entity class are real. The provider hands out real entity objects,
 * loads a fixed stored row, and records each save instead of writing it.
 */
import { describe, it, expect } from 'vitest';
import { EntityInfo, UserInfo, UserRoleInfo } from '@memberjunction/core';
import type { BaseEntity, DatabaseProviderBase, IEntityDataProvider } from '@memberjunction/core';
import { MJArtifactPermissionEntityExtended } from '@memberjunction/core-entities';
import type { PubSubEngine } from 'type-graphql';
import { ResolverBase } from '../generic/ResolverBase.js';
import type { UserPayload } from '../types.js';

const ENTITY_ID = 'E0000000-0000-4000-8000-0000000000A1';
const UI_ROLE_ID = 'E1000000-0000-4000-8000-000000000001';
const PERM_ID = 'C0000000-0000-4000-8000-000000000001';
const ARTIFACT_ID = 'B0000000-0000-4000-8000-000000000001';
const GRANTEE_ID = 'A0000000-0000-4000-8000-000000000003';
const REAL_GRANTOR_ID = 'A0000000-0000-4000-8000-000000000004';

/** A UI-role user who neither granted the row nor holds update rights on the entity. */
const UI_USER = new UserInfo(null, {
    ID: 'A0000000-0000-4000-8000-000000000002',
    Email: 'ui-user@example.com',
    Type: 'User',
    UserRoles: [new UserRoleInfo({ UserID: 'A0000000-0000-4000-8000-000000000002', RoleID: UI_ROLE_ID })],
});

const STORED_ROW = {
    ID: PERM_ID, ArtifactID: ARTIFACT_ID, UserID: GRANTEE_ID, SharedByUserID: REAL_GRANTOR_ID,
    CanRead: true, CanEdit: false, CanDelete: false, CanShare: false,
};

/** `MJ: Artifact Permissions` as the database describes it: no record-change tracking, UI role may read and create only. */
const PERMISSION_ENTITY = new EntityInfo({
    ID: ENTITY_ID,
    Name: 'MJ: Artifact Permissions',
    SchemaName: '__mj',
    BaseTable: 'ArtifactPermission',
    BaseView: 'vwArtifactPermissions',
    Status: 'Active',
    IncludeInAPI: true,
    AllowCreateAPI: true,
    AllowUpdateAPI: true,
    AllowDeleteAPI: true,
    TrackRecordChanges: false,
    EnableFieldLevelSecurity: false,
    EntityPermissions: [{
        ID: 'P0000000-0000-4000-8000-000000000001', EntityID: ENTITY_ID, RoleID: UI_ROLE_ID,
        CanCreate: true, CanRead: true, CanUpdate: false, CanDelete: false,
    }],
    EntityFields: [
        { Name: 'ID', Type: 'uniqueidentifier', AllowsNull: false, IsPrimaryKey: true },
        { Name: 'ArtifactID', Type: 'uniqueidentifier', AllowsNull: false },
        { Name: 'UserID', Type: 'uniqueidentifier', AllowsNull: false },
        { Name: 'SharedByUserID', Type: 'uniqueidentifier', AllowsNull: true },
        { Name: 'CanRead', Type: 'bit', AllowsNull: false },
        { Name: 'CanEdit', Type: 'bit', AllowsNull: false },
        { Name: 'CanDelete', Type: 'bit', AllowsNull: false },
        { Name: 'CanShare', Type: 'bit', AllowsNull: false },
    ].map((c, i) => ({
        ID: `F0000000-0000-4000-8000-00000000000${i}`,
        EntityID: ENTITY_ID,
        Sequence: i + 1,
        Length: 0,
        Precision: 0,
        Scale: 0,
        AllowUpdateAPI: true,
        ...c,
    })),
});

const PAYLOAD: UserPayload = { email: UI_USER.Email, userRecord: UI_USER, sessionId: 'test-session' };
const PUB_SUB = { publish: async (): Promise<void> => undefined } as unknown as PubSubEngine;

/** A database provider whose load returns the stored row, and which records each save it receives. */
function recordingDatabase(): { Saves: string[]; Loads: number[]; Provider: DatabaseProviderBase } {
    const saves: string[] = [];
    const loads: number[] = [];
    const entityData = {
        async Load(): Promise<Record<string, unknown>> {
            loads.push(1);
            return { ...STORED_ROW };
        },
        async Save(entity: BaseEntity): Promise<Record<string, unknown>> {
            saves.push(String(entity.Get('ID')));
            return entity.GetAll();
        },
    } as unknown as IEntityDataProvider;
    const database = {
        async GetEntityObject(_entityName: string, user: UserInfo): Promise<MJArtifactPermissionEntityExtended> {
            const perm = new MJArtifactPermissionEntityExtended(PERMISSION_ENTITY, entityData);
            perm.ContextCurrentUser = user;
            return perm;
        },
    } as unknown as DatabaseProviderBase;
    return { Saves: saves, Loads: loads, Provider: database };
}

class UpdateHarness extends ResolverBase {
    public async Update(input: Record<string, unknown>, provider: DatabaseProviderBase): Promise<string> {
        try {
            await this.UpdateRecord('MJ: Artifact Permissions', input, provider, PAYLOAD, PUB_SUB);
            return 'saved';
        } catch (e) {
            return e instanceof Error ? e.message : String(e);
        }
    }
}

describe('Share permission update — starts from the stored row', () => {
    it('refuses a caller who claims in OldValues___ to be the row\'s grantor', async () => {
        const db = recordingDatabase();
        const claimed = { ...STORED_ROW, SharedByUserID: UI_USER.ID };
        const input = {
            ...claimed,
            CanShare: true,
            OldValues___: Object.entries(claimed).map(([Key, Value]) => ({ Key, Value: String(Value) })),
        };

        const outcome = await new UpdateHarness().Update(input, db.Provider);

        expect(db.Loads.length).toBe(1);
        expect(db.Saves).toEqual([]);
        expect(outcome).not.toBe('saved');
    });
});
