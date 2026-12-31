/**
 * Declared columns at the read decisions of the inbox promotion picker. A declared column is hidden from a user
 * who may not read something it is made from, though the entity's own field security is off.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { EntityInfo, FieldPermissionAccess, UserInfo, RunView, type IMetadataProvider, type RunViewParams } from '@memberjunction/core';
import { UUIDsEqual } from '@memberjunction/global';
import { InboxRemoteDataAdapter } from './inbox-remote-adapter';

const READER_ROLE = 'b1000000-0000-4000-8000-000000000002';
const reader = new UserInfo(undefined, {
  ID: 'c1000000-0000-4000-8000-000000000001', Name: 'Reader', Email: 'reader@example.com', Type: 'User', IsActive: true,
  UserRoles: [{ UserID: 'c1000000-0000-4000-8000-000000000001', RoleID: READER_ROLE, Role: 'Reader' }],
});

/**
 * An entity whose own field security is off, with a declared column that reads `Vault.Secret`. Only
 * `Vault` closes that field to the reader, so only the effective members hide the declared column.
 */
function declaredWorld(name: string, columns: Array<Record<string, unknown> & { Name: string }>, declared: string): { Provider: IMetadataProvider; Entity: EntityInfo } {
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
          ReadAccess: f.Name === 'Secret' ? FieldPermissionAccess.Deny : FieldPermissionAccess.Allow,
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

afterEach(() => vi.restoreAllMocks());

describe('SearchPromotionTargets', () => {
  const search = async (declared: string) => {
    const { Provider } = declaredWorld('Contacts', [{ Name: 'Label', IsNameField: true }, { Name: 'Email' }, { Name: 'Title' }], declared);
    const run = vi.fn(async (_params: RunViewParams) => ({ Success: true, Results: [{ ID: 'r1', Label: 'Ann', Email: 'ann@acme.org' }] }));
    vi.spyOn(RunView, 'FromMetadataProvider').mockReturnValue({ RunView: run } as unknown as RunView);
    const targets = await new InboxRemoteDataAdapter(Provider).SearchPromotionTargets('ann');
    return { Params: run.mock.calls[0]?.[0], Names: targets.map((t) => t.DisplayName) };
  };

  it('searches, sorts and shows the name field', async () => {
    const { Params, Names } = await search('Title');
    expect(Params).toMatchObject({ Fields: ['ID', 'Label'], OrderBy: 'Label ASC' });
    expect(Names).toEqual(['Ann']);
  });

  it('uses another readable label when the name is a declared column hidden from the user', async () => {
    const { Params, Names } = await search('Label');
    expect(Params).toMatchObject({ Fields: ['ID', 'Email'], OrderBy: 'Email ASC', ExtraFilter: "Email LIKE '%ann%'" });
    expect(Names).toEqual(['ann@acme.org']);
  });

  it('offers nothing from an entity with no readable label', async () => {
    expect(await search('Email')).toMatchObject({ Names: ['Ann'] });
    const { Provider } = declaredWorld('Contacts', [{ Name: 'Name', IsNameField: true }], 'Name');
    const run = vi.fn();
    vi.spyOn(RunView, 'FromMetadataProvider').mockReturnValue({ RunView: run } as unknown as RunView);
    expect(await new InboxRemoteDataAdapter(Provider).SearchPromotionTargets('ann')).toEqual([]);
    expect(run).not.toHaveBeenCalled();
  });
});
