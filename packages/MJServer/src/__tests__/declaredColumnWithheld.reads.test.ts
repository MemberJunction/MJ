/**
 * Declared columns at the read decisions of diagrams and published artifacts. A declared column is hidden from a user
 * who may not read something it is made from, though the entity's own field security is off.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { EntityInfo, FieldPermissionAccess, UserInfo, RunView, type IMetadataProvider } from '@memberjunction/core';
import { UUIDsEqual } from '@memberjunction/global';
import type { DynamicDataGroupBinding } from '@memberjunction/diagram-core';
import { ProjectSource, PublicFields, ResolveQueryEntities } from '../artifactHosting/SourceProjection.js';
import { DiagramLiveDataService } from '../services/DiagramLiveDataService.js';

const READER_ROLE = 'b1000000-0000-4000-8000-000000000002';
const reader = new UserInfo(null, {
    ID: 'c1000000-0000-4000-8000-000000000001', Name: 'Reader', Email: 'reader@example.com', Type: 'User', IsActive: true,
    UserRoles: [{ UserID: 'c1000000-0000-4000-8000-000000000001', RoleID: READER_ROLE, Role: 'Reader' }],
});

/**
 * An entity whose own field security is off, with a declared column that reads `Vault.Secret`. Only
 * `Vault` closes that field to the reader, so only the effective members hide the declared column.
 */
function declaredWorld(name: string, columns: Array<Record<string, unknown> & { Name: string }>, declared: string, secret = FieldPermissionAccess.Deny): { Provider: IMetadataProvider; Entity: EntityInfo } {
    const entities: EntityInfo[] = [];
    const provider = {
        Entities: entities, CurrentUser: reader,
        EntityByName: (n: string) => entities.find(e => e.Name.toLowerCase() === n.trim().toLowerCase()),
        EntityByID: (id: string) => entities.find(e => UUIDsEqual(e.ID, id)),
    } as unknown as IMetadataProvider;
    const add = (ID: string, Name: string, secured: boolean, fields: Array<Record<string, unknown> & { Name: string }>) => {
        entities.push(new EntityInfo({
            ID, Name, SchemaName: 'x', BaseTable: Name, BaseView: `vw${Name}`, Status: 'Active', IncludeInAPI: true, EnableFieldLevelSecurity: secured,
            Permissions: [{ ID: `${ID}-p`, EntityID: ID, RoleID: READER_ROLE, CanRead: true, CanCreate: true, CanUpdate: true, Type: 'Allow' }],
            Fields: [{ Name: 'ID', Type: 'uniqueidentifier', IsPrimaryKey: true }, ...fields].map((f, i) => ({
                ID: `${ID.slice(0, -2)}${10 + i}`, EntityID: ID, Sequence: i + 1, Type: 'nvarchar', CodeName: f.Name, ...f,
                EntityFieldPermissions: secured ? [{
                    ID: `${ID}-fp${i}`, EntityFieldID: `${ID.slice(0, -2)}${10 + i}`, RoleID: READER_ROLE,
                    ReadAccess: f.Name === 'Secret' ? secret : FieldPermissionAccess.Allow,
                    UpdateAccess: FieldPermissionAccess.NoAccess, CreateAccess: FieldPermissionAccess.NoAccess,
                }] : [],
            })),
        }, provider));
    };
    const Configuration = JSON.stringify({ DeclaredColumn: { DeclaredIn: 'Metadata', Sources: [{ Entity: 'Vault', Field: 'Secret' }] } });
    add('a1000000-0000-4000-8000-000000000100', name, false, columns.map(c => (c.Name === declared ? { ...c, IsVirtual: true, Configuration } : c)));
    add('a1000000-0000-4000-8000-000000000200', 'Vault', true, [{ Name: 'Secret' }]);
    return { Provider: provider, Entity: entities[0] };
}

const people = (declared: string, secret?: FieldPermissionAccess) => declaredWorld('People', [{ Name: 'FullName', IsNameField: true }, { Name: 'Band' }, { Name: 'BossID', Type: 'uniqueidentifier', RelatedEntityID: 'a1000000-0000-4000-8000-000000000100' }], declared, secret);

afterEach(() => vi.restoreAllMocks());

describe('declared columns in diagrams and published artifacts', () => {
    it('a schema snapshot leaves out a hidden one', () => {
        const { Provider, Entity } = people('Band');
        const snapshot = new DiagramLiveDataService().ResolveErdMetadataSnapshot(Provider, reader, [Entity.ID]);
        expect(snapshot.Entities[0].Fields.map(f => f.Name)).toEqual(['ID', 'FullName', 'BossID']);
    });

    it('live data shows a hidden one as restricted, and refuses to sort by it', async () => {
        const { Provider } = people('Band');
        vi.spyOn(RunView, 'FromMetadataProvider').mockReturnValue({
            RunView: async () => ({ Success: true, Results: [{ ID: 'r1', FullName: 'Ann', Band: 'HIDDEN_BAND' }], TotalRowCount: 1 }),
        } as unknown as RunView);
        const resolve = (sort: string) => new DiagramLiveDataService().ResolveLiveBinding(Provider, reader, {
            Kind: 'DynamicDataGroup',
            Source: { Kind: 'RunView', EntityName: 'People', OrderBy: [{ Field: sort, Direction: 'ASC' }] },
            RelationRule: { Kind: 'SelfForeignKey', Field: 'BossID' }, LayoutMode: 'org-tree', TemplateSpec: { TitleField: 'FullName', KpiFields: ['Band'] }, RefreshMode: { Kind: 'on-open' },
        } as unknown as DynamicDataGroupBinding);
        const shown = await resolve('FullName');
        expect(shown.Status).toBe('ok');
        expect(shown.Members[0].Cells['Kpi_0']).toEqual({ Kind: 'restricted' });
        expect(JSON.stringify(shown)).not.toContain('HIDDEN_BAND');
        expect((await resolve('Band')).Status).not.toBe('ok');
    });

    it('a published artifact never carries one', () => {
        // Not even for a publisher who may read it: PublicFields also drops every restrictable field.
        expect(PublicFields(people('Band').Entity, reader, ['FullName', 'Band'])).toEqual(['FullName']);
    });

    it('an approval lapses when the publisher may no longer read one', async () => {
        const digest = async (secret: FieldPermissionAccess) => (await ProjectSource(people('Band', secret).Provider, reader,
            { BlockID: 'b', Kind: 'EntityView', Mode: 'Live', EntityName: 'People' }, 'b', ['FullName'], false, false)).Source.AuthorizationDigest;
        expect(await digest(FieldPermissionAccess.Allow)).toBe(await digest(FieldPermissionAccess.Allow));
        expect(await digest(FieldPermissionAccess.Allow)).not.toBe(await digest(FieldPermissionAccess.Deny));
    });

    it('a saved query over an entity with one is refused: its result does not name the columns it read', () => {
        const { Provider, Entity } = people('Band');
        expect(() => ResolveQueryEntities(Provider, [Entity.ID])).toThrow('Unapproved query source.');
    });
});
