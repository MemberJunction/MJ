import { describe, it, expect } from 'vitest';
import { ENCRYPTED_SENTINEL } from '@memberjunction/global';
import { EntityInfo, FieldPermissionAccess } from '../generic/entityInfo';
import { UserInfo, UserRoleInfo } from '../generic/securityInfo';
import {
    RecordChangeFieldSecurityProjector,
    RecordChangesEntityName,
} from '../generic/recordChangeFieldSecurity';

const INTEGRATIONS_ENTITY_ID = 'E1000000-0000-0000-0000-000000000001';
const PROJECTS_ENTITY_ID = 'E1000000-0000-0000-0000-000000000002';
const RECORD_CHANGES_ENTITY_ID = 'E1000000-0000-0000-0000-000000000003';
const ADMIN_ROLE_ID = 'R1000000-0000-0000-0000-000000000001';
const VIEWER_ROLE_ID = 'R1000000-0000-0000-0000-000000000002';

function integrationsEntity(enableFLS = false): EntityInfo {
    const flsPerms = enableFLS
        ? [
            {
                ID: 'p-name-1',
                EntityFieldID: 'i-f-name',
                RoleID: ADMIN_ROLE_ID,
                ReadAccess: FieldPermissionAccess.Allow,
                UpdateAccess: FieldPermissionAccess.Allow,
                CreateAccess: FieldPermissionAccess.Allow,
            },
            {
                ID: 'p-name-2',
                EntityFieldID: 'i-f-name',
                RoleID: VIEWER_ROLE_ID,
                ReadAccess: FieldPermissionAccess.Allow,
                UpdateAccess: FieldPermissionAccess.Allow,
                CreateAccess: FieldPermissionAccess.Allow,
            },
        ]
        : undefined;
    const tokenPerms = enableFLS
        ? [
            {
                ID: 'p-tok-1',
                EntityFieldID: 'i-f-token',
                RoleID: ADMIN_ROLE_ID,
                ReadAccess: FieldPermissionAccess.Allow,
                UpdateAccess: FieldPermissionAccess.Allow,
                CreateAccess: FieldPermissionAccess.Allow,
            },
            {
                ID: 'p-tok-2',
                EntityFieldID: 'i-f-token',
                RoleID: VIEWER_ROLE_ID,
                ReadAccess: FieldPermissionAccess.Allow,
                UpdateAccess: FieldPermissionAccess.Allow,
                CreateAccess: FieldPermissionAccess.Allow,
            },
        ]
        : undefined;
    const internalNotesPerms = enableFLS
        ? [
            {
                ID: 'p-notes-1',
                EntityFieldID: 'i-f-notes',
                RoleID: ADMIN_ROLE_ID,
                ReadAccess: FieldPermissionAccess.Allow,
                UpdateAccess: FieldPermissionAccess.Allow,
                CreateAccess: FieldPermissionAccess.Allow,
            },
        ]
        : undefined;

    return new EntityInfo({
        ID: INTEGRATIONS_ENTITY_ID,
        Name: 'Integrations',
        SchemaName: 'dbo',
        BaseTable: 'Integration',
        BaseView: 'vwIntegrations',
        IncludeInAPI: true,
        EnableFieldLevelSecurity: enableFLS,
        Permissions: [],
        Fields: [
            {
                ID: 'i-f-id',
                EntityID: INTEGRATIONS_ENTITY_ID,
                Sequence: 1,
                Name: 'ID',
                Entity: 'Integrations',
                Type: 'uniqueidentifier',
                IsPrimaryKey: true,
            },
            {
                ID: 'i-f-name',
                EntityID: INTEGRATIONS_ENTITY_ID,
                Sequence: 2,
                Name: 'Name',
                Entity: 'Integrations',
                Type: 'nvarchar',
                EntityFieldPermissions: flsPerms,
            },
            {
                ID: 'i-f-token',
                EntityID: INTEGRATIONS_ENTITY_ID,
                Sequence: 3,
                Name: 'AccessToken',
                Entity: 'Integrations',
                Type: 'nvarchar',
                AllowsNull: true,
                Encrypt: true,
                EncryptionKeyID: 'key-1',
                EntityFieldPermissions: tokenPerms,
            },
            {
                ID: 'i-f-notes',
                EntityID: INTEGRATIONS_ENTITY_ID,
                Sequence: 4,
                Name: 'InternalNotes',
                Entity: 'Integrations',
                Type: 'nvarchar',
                AllowsNull: true,
                EntityFieldPermissions: internalNotesPerms,
            },
        ],
    });
}

function projectsEntity(): EntityInfo {
    return new EntityInfo({
        ID: PROJECTS_ENTITY_ID,
        Name: 'Projects',
        SchemaName: 'dbo',
        BaseTable: 'Project',
        BaseView: 'vwProjects',
        IncludeInAPI: true,
        EnableFieldLevelSecurity: false,
        Permissions: [],
        Fields: [
            {
                ID: 'p-f-id',
                EntityID: PROJECTS_ENTITY_ID,
                Sequence: 1,
                Name: 'ID',
                Entity: 'Projects',
                Type: 'uniqueidentifier',
                IsPrimaryKey: true,
            },
            {
                ID: 'p-f-title',
                EntityID: PROJECTS_ENTITY_ID,
                Sequence: 2,
                Name: 'Title',
                Entity: 'Projects',
                Type: 'nvarchar',
            },
        ],
    });
}

function recordChangesEntity(): EntityInfo {
    return new EntityInfo({
        ID: RECORD_CHANGES_ENTITY_ID,
        Name: RecordChangesEntityName,
        SchemaName: '__mj',
        BaseTable: 'RecordChange',
        BaseView: 'vwRecordChanges',
        IncludeInAPI: true,
        EnableFieldLevelSecurity: false,
        Permissions: [],
        Fields: [
            { ID: 'rc-id', EntityID: RECORD_CHANGES_ENTITY_ID, Sequence: 1, Name: 'ID', Entity: RecordChangesEntityName, Type: 'uniqueidentifier', IsPrimaryKey: true },
            { ID: 'rc-eid', EntityID: RECORD_CHANGES_ENTITY_ID, Sequence: 2, Name: 'EntityID', Entity: RecordChangesEntityName, Type: 'uniqueidentifier' },
            { ID: 'rc-cj', EntityID: RECORD_CHANGES_ENTITY_ID, Sequence: 3, Name: 'ChangesJSON', Entity: RecordChangesEntityName, Type: 'nvarchar' },
            { ID: 'rc-cd', EntityID: RECORD_CHANGES_ENTITY_ID, Sequence: 4, Name: 'ChangesDescription', Entity: RecordChangesEntityName, Type: 'nvarchar' },
            { ID: 'rc-fr', EntityID: RECORD_CHANGES_ENTITY_ID, Sequence: 5, Name: 'FullRecordJSON', Entity: RecordChangesEntityName, Type: 'nvarchar' },
        ],
    });
}

function makeUser(roleIds: string[] = [VIEWER_ROLE_ID]): UserInfo {
    const u = new UserInfo();
    u.ID = 'user-1';
    u.Name = 'Test User';
    u.Email = 'user-1@example.com';
    u.IsActive = true;
    (u as unknown as Record<string, unknown>)['_UserRoles'] =
        roleIds.map((rid) => new UserRoleInfo({ UserID: 'user-1', RoleID: rid, Role: `Role-${rid}` }));
    return u;
}

class CountingProvider {
    public EntityByIDCallCount = 0;
    constructor(public readonly Entities: EntityInfo[]) {}
    public EntityByID(id: string): EntityInfo | undefined {
        this.EntityByIDCallCount++;
        return this.Entities.find((e) => e.ID.toLowerCase() === id.toLowerCase());
    }
}

describe('RecordChangeFieldSecurityProjector read-time encrypted field masking', () => {
    it('keeps CallerCarriesAnyDenial false when no entity has FLS enabled, even when encrypted entities exist', () => {
        const provider = new CountingProvider([integrationsEntity(false), projectsEntity(), recordChangesEntity()]);
        const projector = new RecordChangeFieldSecurityProjector(provider, makeUser());
        expect(projector.CallerCarriesAnyDenial()).toBe(false);
    });

    it('masks pre-existing plaintext encrypted values in ChangesJSON and FullRecordJSON and withholds ChangesDescription when FLS is off', () => {
        const provider = new CountingProvider([integrationsEntity(false), projectsEntity(), recordChangesEntity()]);
        const projector = new RecordChangeFieldSecurityProjector(provider, makeUser());

        const row = Object.freeze({
            ID: 'rc-1',
            EntityID: INTEGRATIONS_ENTITY_ID,
            ChangesJSON: JSON.stringify({
                Name: { field: 'Name', oldValue: 'Alpha', newValue: 'Beta' },
                AccessToken: { field: 'AccessToken', oldValue: 'old-plain-token', newValue: 'new-plain-token' },
            }),
            ChangesDescription: 'Name changed from Alpha to Beta\nAccessToken changed from old-plain-token to new-plain-token',
            FullRecordJSON: JSON.stringify({
                ID: 'int-1',
                Name: 'Beta',
                AccessToken: 'new-plain-token',
            }),
        });

        const [projected] = projector.ProjectRows([row]);

        expect(projected).not.toBe(row);
        const changes = JSON.parse(projected.ChangesJSON as string);
        expect(changes.Name).toEqual({ field: 'Name', oldValue: 'Alpha', newValue: 'Beta' });
        expect(changes.AccessToken).toEqual({
            field: 'AccessToken',
            oldValue: ENCRYPTED_SENTINEL,
            newValue: ENCRYPTED_SENTINEL,
        });
        expect(JSON.parse(projected.FullRecordJSON as string)).toEqual({
            ID: 'int-1',
            Name: 'Beta',
            AccessToken: ENCRYPTED_SENTINEL,
        });
        expect('ChangesDescription' in projected).toBe(false);
        expect(JSON.stringify(projected)).not.toContain('old-plain-token');
        expect(JSON.stringify(projected)).not.toContain('new-plain-token');

        // Single-row ProjectRow produces the same protection
        const single = projector.ProjectRow(row);
        expect(JSON.parse(single.ChangesJSON as string).AccessToken.newValue).toBe(ENCRYPTED_SENTINEL);
        expect('ChangesDescription' in single).toBe(false);
    });

    it('preserves null/empty encrypted values while masking non-null plaintext values', () => {
        const provider = new CountingProvider([integrationsEntity(false), recordChangesEntity()]);
        const projector = new RecordChangeFieldSecurityProjector(provider, makeUser());

        const row = {
            ID: 'rc-2',
            EntityID: INTEGRATIONS_ENTITY_ID,
            ChangesJSON: JSON.stringify({
                AccessToken: { field: 'AccessToken', oldValue: null, newValue: 'first-plain-token' },
            }),
            ChangesDescription: 'AccessToken set to first-plain-token',
            FullRecordJSON: JSON.stringify({ ID: 'int-1', Name: 'Alpha', AccessToken: '' }),
        };

        const [projected] = projector.ProjectRows([row]);
        const changes = JSON.parse(projected.ChangesJSON as string);
        expect(changes.AccessToken).toEqual({
            field: 'AccessToken',
            oldValue: null,
            newValue: ENCRYPTED_SENTINEL,
        });
        expect(JSON.parse(projected.FullRecordJSON as string).AccessToken).toBe('');
        expect('ChangesDescription' in projected).toBe(false);
    });

    it('returns the original row and array by reference when encrypted fields are already sentinel-masked', () => {
        const provider = new CountingProvider([integrationsEntity(false), recordChangesEntity()]);
        const projector = new RecordChangeFieldSecurityProjector(provider, makeUser());

        const row = {
            ID: 'rc-3',
            EntityID: INTEGRATIONS_ENTITY_ID,
            ChangesJSON: JSON.stringify({
                AccessToken: { field: 'AccessToken', oldValue: ENCRYPTED_SENTINEL, newValue: ENCRYPTED_SENTINEL },
            }),
            ChangesDescription: `AccessToken changed from ${ENCRYPTED_SENTINEL} to ${ENCRYPTED_SENTINEL}`,
            FullRecordJSON: JSON.stringify({ ID: 'int-1', Name: 'Alpha', AccessToken: ENCRYPTED_SENTINEL }),
        };
        const rows = [row];

        const projected = projector.ProjectRows(rows);
        expect(projected).toBe(rows);
        expect(projected[0]).toBe(row);
        expect(projected[0].ChangesDescription).toBe(`AccessToken changed from ${ENCRYPTED_SENTINEL} to ${ENCRYPTED_SENTINEL}`);
    });

    it('keeps ChangesDescription when only a non-encrypted field changed and leaves non-encrypted entities untouched', () => {
        const provider = new CountingProvider([integrationsEntity(false), projectsEntity(), recordChangesEntity()]);
        const projector = new RecordChangeFieldSecurityProjector(provider, makeUser());

        const nonEncryptedFieldChange = {
            ID: 'rc-4',
            EntityID: INTEGRATIONS_ENTITY_ID,
            ChangesJSON: JSON.stringify({
                Name: { field: 'Name', oldValue: 'Alpha', newValue: 'Beta' },
            }),
            ChangesDescription: 'Name changed from Alpha to Beta',
            FullRecordJSON: JSON.stringify({ ID: 'int-1', Name: 'Beta', AccessToken: 'plain-in-snapshot' }),
        };
        const projectRow = {
            ID: 'rc-5',
            EntityID: PROJECTS_ENTITY_ID,
            ChangesJSON: JSON.stringify({ Title: { field: 'Title', oldValue: 'A', newValue: 'B' } }),
            ChangesDescription: 'Title changed from A to B',
            FullRecordJSON: JSON.stringify({ ID: 'p-1', Title: 'B' }),
        };

        const projected = projector.ProjectRows([nonEncryptedFieldChange, projectRow]);

        expect(projected[0].ChangesDescription).toBe('Name changed from Alpha to Beta');
        expect(JSON.parse(projected[0].FullRecordJSON as string).AccessToken).toBe(ENCRYPTED_SENTINEL);
        expect(projected[1]).toBe(projectRow);
    });

    it('combines FLS field omission with encrypted field masking and memoizes EntityByID once per distinct entity', () => {
        const provider = new CountingProvider([integrationsEntity(true), projectsEntity(), recordChangesEntity()]);
        const projector = new RecordChangeFieldSecurityProjector(provider, makeUser([VIEWER_ROLE_ID]));

        const row1 = {
            ID: 'rc-6',
            EntityID: INTEGRATIONS_ENTITY_ID,
            ChangesJSON: JSON.stringify({
                Name: { field: 'Name', oldValue: 'A', newValue: 'B' },
                AccessToken: { field: 'AccessToken', oldValue: 'old-tok', newValue: 'new-tok' },
                InternalNotes: { field: 'InternalNotes', oldValue: 'n1', newValue: 'n2' },
            }),
            ChangesDescription: 'InternalNotes changed from n1 to n2',
            FullRecordJSON: JSON.stringify({
                ID: 'int-1',
                Name: 'B',
                AccessToken: 'new-tok',
                InternalNotes: 'n2',
            }),
        };
        const row2 = { ...row1, ID: 'rc-7' };

        const projected = projector.ProjectRows([row1, row2]);

        expect(provider.EntityByIDCallCount).toBe(1);
        const changes = JSON.parse(projected[0].ChangesJSON as string);
        expect('InternalNotes' in changes).toBe(false);
        expect(changes.AccessToken).toEqual({
            field: 'AccessToken',
            oldValue: ENCRYPTED_SENTINEL,
            newValue: ENCRYPTED_SENTINEL,
        });
        expect(changes.Name).toEqual({ field: 'Name', oldValue: 'A', newValue: 'B' });
        const full = JSON.parse(projected[0].FullRecordJSON as string);
        expect('InternalNotes' in full).toBe(false);
        expect(full.AccessToken).toBe(ENCRYPTED_SENTINEL);
        expect('ChangesDescription' in projected[0]).toBe(false);
    });

    it('withholds ChangesDescription when caller omits ChangesJSON on an encrypted entity, except standard create/delete prose', () => {
        const provider = new CountingProvider([integrationsEntity(false), recordChangesEntity()]);
        const projector = new RecordChangeFieldSecurityProjector(provider, makeUser());

        const updateProseOnly = {
            ID: 'rc-8',
            EntityID: INTEGRATIONS_ENTITY_ID,
            ChangesDescription: 'AccessToken changed from old-plain to new-plain',
        };
        const createProseOnly = {
            ID: 'rc-9',
            EntityID: INTEGRATIONS_ENTITY_ID,
            ChangesDescription: 'Record Created',
        };

        const [projectedUpdate, projectedCreate] = projector.ProjectRows([updateProseOnly, createProseOnly]);
        expect('ChangesDescription' in projectedUpdate).toBe(false);
        expect(projectedCreate.ChangesDescription).toBe('Record Created');
    });

    it('fails closed when EntityID is omitted from a row on a deployment with encrypted entities', () => {
        const provider = new CountingProvider([integrationsEntity(false), recordChangesEntity()]);
        const projector = new RecordChangeFieldSecurityProjector(provider, makeUser());

        const [projected] = projector.ProjectRows([
            {
                ChangesJSON: JSON.stringify({
                    AccessToken: { field: 'AccessToken', oldValue: 'old-plain', newValue: 'new-plain' },
                }),
            },
        ]);

        expect('ChangesJSON' in projected).toBe(false);
    });
});
