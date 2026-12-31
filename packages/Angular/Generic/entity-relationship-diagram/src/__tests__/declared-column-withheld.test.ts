/**
 * Declared columns at the read decisions of the entity diagram. A declared column is hidden from a user
 * who may not read something it is made from, though the entity's own field security is off.
 */
import { describe, expect, it } from 'vitest';
import { EntityInfo, FieldPermissionAccess, UserInfo, type IMetadataProvider } from '@memberjunction/core';
import { UUIDsEqual } from '@memberjunction/global';
import { DeriveDeniedFieldsByEntityId, LookupDeniedFieldSet } from '../lib/utils/entity-to-erd-adapter';
import { BuildAuthorizedErdCaptureScope } from '../lib/utils/erd-editable-capture';

const READER_ROLE = 'b1000000-0000-4000-8000-000000000002';
const reader = new UserInfo(null, {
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

describe('entity diagram: hidden declared columns', () => {
  const { Entity } = declaredWorld('People', [{ Name: 'FullName' }, { Name: 'Band' }], 'Band');

  it('are among the fields the diagram leaves out', () => {
    const denied = LookupDeniedFieldSet(Entity.ID, DeriveDeniedFieldsByEntityId([Entity], reader));
    expect([...(denied ?? [])]).toEqual(['band']);
  });

  it('are left out of a saved editable diagram', () => {
    const saved = JSON.stringify(BuildAuthorizedErdCaptureScope([Entity], [Entity], reader));
    expect(saved).toContain('FullName');
    expect(saved).not.toContain('Band');
  });
});
