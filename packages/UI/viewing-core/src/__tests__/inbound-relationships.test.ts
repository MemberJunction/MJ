import { describe, expect, it, vi, afterEach } from 'vitest';
import {
  EntityFieldInfo,
  EntityInfo,
  EntityRelationshipInfo,
  type IMetadataProvider,
  type UserInfo,
} from '@memberjunction/core';
import { UserViewEngine, type MJUserViewEntityExtended } from '@memberjunction/core-entities';
import {
  BuildInstanceCodeFilterClause,
  BuildInstanceCodePlatformSQL,
  BuildPolymorphicRecordIdCandidates,
  ComposePlatformSQLAnd,
  DiscoverInboundRelationships,
  ListAccessibleSavedViewsForEntity,
  ResolveSavedViewDetailConfig,
} from '../index.js';
import { ViewTypeRegistryCore } from '../registry/view-type-registry.core.js';

interface EntityFixtureOptions {
  ID: string;
  Name: string;
  DisplayName?: string;
  SchemaName?: string;
  BaseView?: string;
  CanRead?: boolean;
  Fields: Array<Record<string, unknown>>;
  RelatedEntities?: Array<Record<string, unknown>>;
}

function makeEntity(opts: EntityFixtureOptions): EntityInfo {
  const entity = new EntityInfo({
    ID: opts.ID,
    Name: opts.Name,
    DisplayName: opts.DisplayName ?? opts.Name,
    SchemaName: opts.SchemaName ?? 'dbo',
    BaseView: opts.BaseView ?? `vw${opts.Name.replace(/[^A-Za-z0-9]/g, '')}`,
    EntityFields: opts.Fields,
    EntityRelationships: opts.RelatedEntities ?? [],
  });
  const canRead = opts.CanRead ?? true;
  Object.defineProperty(entity, 'GetUserPermisions', {
    value: () => ({ CanRead: canRead, CanCreate: false, CanUpdate: false, CanDelete: false }),
    configurable: true,
  });
  return entity;
}

function makeProvider(entities: EntityInfo[], user?: UserInfo): IMetadataProvider {
  return {
    Entities: entities,
    CurrentUser: user ?? ({ ID: 'user-1', Name: 'Test User' } as UserInfo),
    EntityByName: (name: string) =>
      entities.find((e) => e.Name.toLowerCase() === name.toLowerCase()) as EntityInfo,
    EntityByID: (id: string) =>
      entities.find((e) => e.ID.toLowerCase() === id.toLowerCase()) as EntityInfo,
  } as unknown as IMetadataProvider;
}

describe('DiscoverInboundRelationships (4-channel discovery + CanRead gating)', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('discovers 1:N (even DisplayInForm=false), M:N, physical inbound FKs, multi-FK OR groups, and polymorphic FKs while enforcing CanRead', () => {
    const personId = '11111111-1111-1111-1111-111111111111';
    const orderId = '22222222-2222-2222-2222-222222222222';
    const groupId = '33333333-3333-3333-3333-333333333333';
    const noteId = '44444444-4444-4444-4444-444444444444';
    const secretId = '55555555-5555-5555-5555-555555555555';
    const tagItemId = '66666666-6666-6666-6666-666666666666';

    const orders = makeEntity({
      ID: orderId,
      Name: 'Order Headers',
      DisplayName: 'Order Headers',
      Fields: [
        { ID: 'o-pk', Name: 'ID', IsPrimaryKey: true, Type: 'uniqueidentifier' },
        { ID: 'o-fk1', Name: 'BillToPersonID', DisplayName: 'Bill To Person', RelatedEntityID: personId, RelatedEntity: 'Persons', Type: 'uniqueidentifier' },
        { ID: 'o-fk2', Name: 'ShipToPersonID', DisplayName: 'Ship To Person', RelatedEntityID: personId, RelatedEntity: 'Persons', Type: 'uniqueidentifier' },
      ],
    });

    const groups = makeEntity({
      ID: groupId,
      Name: 'Groups',
      DisplayName: 'Groups',
      SchemaName: 'crm',
      Fields: [{ ID: 'g-pk', Name: 'ID', IsPrimaryKey: true, Type: 'uniqueidentifier' }],
    });

    const rlsJoin = makeEntity({
      ID: '99999999-9999-9999-9999-999999999999',
      Name: 'RLS Group Links',
      SchemaName: 'crm',
      BaseView: 'vwRlsGroupLinks',
      Fields: [
        { ID: 'rg-p', Name: 'PersonID', Type: 'uniqueidentifier' },
        { ID: 'rg-g', Name: 'GroupID', Type: 'uniqueidentifier' },
      ],
    });
    Object.defineProperty(rlsJoin, 'GetUserRowLevelSecurityInfo', {
      value: () => [{ ID: 'rls-1', Name: 'Tenant Only' }],
      configurable: true,
    });

    const personGroupsJoin = makeEntity({
      ID: '33333333-4444-5555-6666-777777777777',
      Name: 'Person Groups',
      SchemaName: 'crm',
      BaseView: 'vwPersonGroups',
      Fields: [
        { ID: 'pg-pk', Name: 'ID', IsPrimaryKey: true, Type: 'uniqueidentifier' },
        { ID: 'pg-p', Name: 'PersonID', Type: 'uniqueidentifier' },
        { ID: 'pg-g', Name: 'GroupID', Type: 'uniqueidentifier' },
      ],
    });

    const secretJoin = makeEntity({
      ID: '88888888-8888-8888-8888-888888888888',
      Name: 'Secret Group Links',
      SchemaName: 'crm',
      BaseView: 'vwSecretGroupLinks',
      CanRead: false,
      Fields: [
        { ID: 'sg-p', Name: 'PersonID', Type: 'uniqueidentifier' },
        { ID: 'sg-g', Name: 'GroupID', Type: 'uniqueidentifier' },
      ],
    });

    const notes = makeEntity({
      ID: noteId,
      Name: 'Person Notes',
      DisplayName: 'Person Notes',
      Fields: [
        { ID: 'n-pk', Name: 'ID', IsPrimaryKey: true, Type: 'uniqueidentifier' },
        { ID: 'n-fk', Name: 'PersonID', RelatedEntityID: personId, RelatedEntity: 'Persons', Type: 'uniqueidentifier' },
      ],
    });

    const secretPayroll = makeEntity({
      ID: secretId,
      Name: 'Secret Payroll',
      CanRead: false,
      Fields: [
        { ID: 's-pk', Name: 'ID', IsPrimaryKey: true, Type: 'uniqueidentifier' },
        { ID: 's-fk', Name: 'PersonID', RelatedEntityID: personId, RelatedEntity: 'Persons', Type: 'uniqueidentifier' },
      ],
    });

    const taggedItems = makeEntity({
      ID: tagItemId,
      Name: 'MJ: Tagged Items',
      DisplayName: 'Tagged Items',
      Fields: [
        { ID: 't-pk', Name: 'ID', IsPrimaryKey: true, Type: 'uniqueidentifier' },
        { ID: 't-ent', Name: 'EntityID', Type: 'uniqueidentifier' },
        { ID: 't-rec', Name: 'RecordID', EntityIDFieldName: 'EntityID', Type: 'nvarchar' },
      ],
    });

    const person = makeEntity({
      ID: personId,
      Name: 'Persons',
      DisplayName: 'Persons',
      Fields: [{ ID: 'p-pk', Name: 'ID', IsPrimaryKey: true, Type: 'uniqueidentifier' }],
      RelatedEntities: [
        // Channel 1: 1:N with DisplayInForm = false must still be discovered
        {
          ID: 'rel-1',
          EntityID: personId,
          RelatedEntityID: orderId,
          RelatedEntity: 'Order Headers',
          RelatedEntityJoinField: 'BillToPersonID',
          Type: 'One to Many',
          DisplayInForm: false,
          DisplayName: 'Orders (Bill To)',
          DisplayUserViewID: 'view-orders-active',
        },
        // Channel 1: M:N
        {
          ID: 'rel-2',
          EntityID: personId,
          RelatedEntityID: groupId,
          RelatedEntity: 'Groups',
          RelatedEntityJoinField: 'ID',
          Type: 'Many to Many',
          JoinView: 'vwPersonGroups',
          JoinEntityJoinField: 'PersonID',
          JoinEntityInverseJoinField: 'GroupID',
          DisplayInForm: false,
          DisplayName: 'Member Groups',
        },
        // M:N with RLS-restricted join entity must be filtered out (M-3)
        {
          ID: 'rel-mn-rls-join',
          EntityID: personId,
          RelatedEntityID: groupId,
          RelatedEntity: 'Groups',
          RelatedEntityJoinField: 'ID',
          Type: 'Many to Many',
          JoinView: 'vwRlsGroupLinks',
          JoinEntityJoinField: 'PersonID',
          JoinEntityInverseJoinField: 'GroupID',
          DisplayInForm: true,
          DisplayName: 'RLS Groups',
        },
        // M:N with unreadable join entity must be filtered out (H2/M8)
        {
          ID: 'rel-mn-secret-join',
          EntityID: personId,
          RelatedEntityID: groupId,
          RelatedEntity: 'Groups',
          RelatedEntityJoinField: 'ID',
          Type: 'Many to Many',
          JoinView: 'vwSecretGroupLinks',
          JoinEntityJoinField: 'PersonID',
          JoinEntityInverseJoinField: 'GroupID',
          DisplayInForm: true,
          DisplayName: 'Secret Groups',
        },
        // Unreadable entity in RelatedEntities must be filtered out
        {
          ID: 'rel-secret',
          EntityID: personId,
          RelatedEntityID: secretId,
          RelatedEntity: 'Secret Payroll',
          RelatedEntityJoinField: 'PersonID',
          Type: 'One to Many',
          DisplayInForm: true,
        },
      ],
    });

    const provider = makeProvider([person, orders, groups, personGroupsJoin, secretJoin, rlsJoin, notes, secretPayroll, taggedItems]);
    const discovered = DiscoverInboundRelationships(person, provider);

    // 1. Channel 1 declared 1:N (even DisplayInForm=false) preserved with DefaultSavedViewID
    const billTo = discovered.find((d) => d.RelatedEntityName === 'Order Headers' && d.ForeignKeyField === 'BillToPersonID' && d.KindBadge === '1:N');
    expect(billTo).toBeDefined();
    expect(billTo?.DefaultSavedViewID).toBe('view-orders-active');

    // 2. Channel 2 physical inbound FKs: ShipToPersonID on Order Headers + PersonID on Person Notes
    const shipTo = discovered.find((d) => d.RelatedEntityName === 'Order Headers' && d.ForeignKeyField === 'ShipToPersonID' && d.KindBadge === '1:N');
    expect(shipTo).toBeDefined();
    expect(shipTo?.Source).toBe('inbound-fk');

    const personNotes = discovered.find((d) => d.RelatedEntityName === 'Person Notes');
    expect(personNotes).toBeDefined();
    expect(personNotes?.KindBadge).toBe('1:N');

    // 3. Channel 3 multi-FK OR group synthesized for Order Headers (BillToPersonID OR ShipToPersonID)
    const anyOrders = discovered.find((d) => d.RelatedEntityName === 'Order Headers' && d.KindBadge === 'Multi-FK (Any)');
    expect(anyOrders).toBeDefined();
    expect(anyOrders?.ForeignKeyFields).toEqual(['BillToPersonID', 'ShipToPersonID']);
    expect(anyOrders?.DisplayLabel).toContain('Any:');

    // 4. Channel 1 M:N relationship preserved
    const memberGroups = discovered.find((d) => d.RelatedEntityName === 'Groups' && d.Kind === 'many-to-many');
    expect(memberGroups).toBeDefined();
    expect(memberGroups?.KindBadge).toBe('M:N');
    expect(memberGroups?.JoinView).toBe('vwPersonGroups');
    expect(memberGroups?.JoinEntityJoinField).toBe('PersonID');
    expect(memberGroups?.JoinEntityInverseJoinField).toBe('GroupID');

    // 5. Channel 4 polymorphic relationship discovered
    const tags = discovered.find((d) => d.RelatedEntityName === 'MJ: Tagged Items' && d.Kind === 'polymorphic');
    expect(tags).toBeDefined();
    expect(tags?.KindBadge).toBe('Polymorphic');
    expect(tags?.EntityIDFieldName).toBe('EntityID');
    expect(tags?.ForeignKeyField).toBe('RecordID');
    expect(tags?.ParentEntityID).toBe(personId);

    // 6. Permission gate excludes unreadable entities AND unreadable M:N join entities across ALL channels
    expect(discovered.some((d) => d.RelatedEntityName === 'Secret Payroll')).toBe(false);
    expect(discovered.some((d) => d.JoinView === 'vwSecretGroupLinks')).toBe(false);
    expect(discovered.some((d) => d.JoinView === 'vwRlsGroupLinks')).toBe(false);

    // 7. Fail-closed when user context is absent (M-2)
    const noUserProvider = { ...provider, CurrentUser: undefined } as unknown as IMetadataProvider;
    expect(DiscoverInboundRelationships(person, noUserProvider)).toEqual([]);
  });

  it('respects explicit EntityRelationship.Configuration.UI.join.fields without duplicating the multi-FK group', () => {
    const personId = '11111111-1111-1111-1111-111111111111';
    const orderId = '22222222-2222-2222-2222-222222222222';
    const orders = makeEntity({
      ID: orderId,
      Name: 'Order Headers',
      Fields: [
        { ID: 'o-pk', Name: 'ID', IsPrimaryKey: true, Type: 'uniqueidentifier' },
        { ID: 'o-fk1', Name: 'BillToPersonID', RelatedEntityID: personId, Type: 'uniqueidentifier' },
        { ID: 'o-fk2', Name: 'ShipToPersonID', RelatedEntityID: personId, Type: 'uniqueidentifier' },
      ],
    });
    const person = makeEntity({
      ID: personId,
      Name: 'Persons',
      Fields: [{ ID: 'p-pk', Name: 'ID', IsPrimaryKey: true, Type: 'uniqueidentifier' }],
      RelatedEntities: [
        {
          ID: 'rel-cfg-multi',
          EntityID: personId,
          RelatedEntityID: orderId,
          RelatedEntity: 'Order Headers',
          RelatedEntityJoinField: 'BillToPersonID',
          Type: 'One to Many',
          DisplayName: 'All Person Orders',
          Configuration: JSON.stringify({ UI: { join: { fields: ['BillToPersonID', 'ShipToPersonID'] } } }),
        },
      ],
    });

    const provider = makeProvider([person, orders]);
    const discovered = DiscoverInboundRelationships(person, provider);
    const multiGroups = discovered.filter((d) => d.KindBadge === 'Multi-FK (Any)' && d.RelatedEntityName === 'Order Headers');
    expect(multiGroups).toHaveLength(1);
    expect(multiGroups[0]?.DisplayLabel).toBe('All Person Orders');
    expect(multiGroups[0]?.ForeignKeyFields).toEqual(['BillToPersonID', 'ShipToPersonID']);
  });

  it('builds __mj_integration_InstanceCode PlatformSQL and composes AND clauses cleanly', () => {
    const parent = makeEntity({
      ID: 'e-parent',
      Name: 'CRM Contacts',
      Fields: [
        { ID: 'f1', Name: 'ID', IsPrimaryKey: true, Type: 'uniqueidentifier' },
        { ID: 'f2', Name: '__mj_integration_InstanceCode', IsVirtual: false, Type: 'nvarchar' },
      ],
    });
    const child = makeEntity({
      ID: 'e-child',
      Name: 'CRM Activities',
      Fields: [
        { ID: 'f3', Name: 'ID', IsPrimaryKey: true, Type: 'uniqueidentifier' },
        { ID: 'f4', Name: '__mj_integration_InstanceCode', IsVirtual: false, Type: 'nvarchar' },
      ],
    });

    expect(
      BuildInstanceCodeFilterClause(parent, { ID: 'c1', __mj_integration_InstanceCode: 'prod-us' }, child, 'sqlserver'),
    ).toBe("[__mj_integration_InstanceCode] = 'prod-us'");

    const instanceSql = BuildInstanceCodePlatformSQL(
      parent,
      { ID: 'c1', __mj_integration_InstanceCode: 'prod-us' },
      child,
    );
    expect(instanceSql).toEqual({
      default: "[__mj_integration_InstanceCode] = 'prod-us'",
      sqlserver: "[__mj_integration_InstanceCode] = 'prod-us'",
      postgresql: '"__mj_integration_InstanceCode" = \'prod-us\'',
    });

    const combined = ComposePlatformSQLAnd(
      { default: "[ContactID] = 'c1'", sqlserver: "[ContactID] = 'c1'", postgresql: '"ContactID" = \'c1\'' },
      instanceSql,
    );
    expect(combined.sqlserver).toBe("([ContactID] = 'c1') AND ([__mj_integration_InstanceCode] = 'prod-us')");
    expect(combined.postgresql).toBe('("ContactID" = \'c1\') AND ("__mj_integration_InstanceCode" = \'prod-us\')');

    const polyCandidates = BuildPolymorphicRecordIdCandidates(parent, { ID: 'abc-123' }, 'ID');
    expect(polyCandidates).toEqual(['abc-123', 'ID|abc-123']);
  });

  it('resolves saved user view detail config and lists accessible views with resolved ViewType names', async () => {
    const entityId = '22222222-2222-2222-2222-222222222222';
    const chartTypeId = 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa';
    const userId = 'user-1';

    const mockView = {
      ID: 'view-chart-1',
      Name: 'Revenue by Month',
      EntityID: entityId,
      UserID: userId,
      IsShared: true,
      UserCanView: true,
      ViewTypeID: chartTypeId,
      DisplayState: JSON.stringify({
        viewTypeConfigs: [{ viewTypeId: 'Chart', config: { chartType: 'bar' } }],
      }),
    } as unknown as MJUserViewEntityExtended;

    const fakeUvEngine = {
      Loaded: true,
      GetViewById: vi.fn((id: string) => (id === 'view-chart-1' ? mockView : undefined)),
      GetAccessibleViewsForEntity: vi.fn((id: string) => (id === entityId ? [mockView] : [])),
    };
    const fakeVtRegistry = {
      ViewTypes: [{ ID: chartTypeId, Name: 'Chart', DriverClass: 'ChartViewType' }],
    };

    vi.spyOn(UserViewEngine, 'Instance', 'get').mockReturnValue(fakeUvEngine as unknown as UserViewEngine);
    vi.spyOn(ViewTypeRegistryCore, 'Instance', 'get').mockReturnValue(fakeVtRegistry as unknown as ViewTypeRegistryCore);

    const provider = makeProvider([], { ID: userId, Name: 'Test User' } as UserInfo);
    const resolved = await ResolveSavedViewDetailConfig('view-chart-1', provider);
    expect(resolved).not.toBeNull();
    expect(resolved?.ViewName).toBe('Revenue by Month');
    expect(resolved?.ViewTypeName).toBe('Chart');
    expect(resolved?.DisplayConfiguration?.viewTypeConfigs).toHaveLength(1);

    const listed = await ListAccessibleSavedViewsForEntity(entityId, provider);
    expect(listed).toEqual([
      {
        ID: 'view-chart-1',
        Name: 'Revenue by Month',
        ViewTypeID: chartTypeId,
        ViewTypeName: 'Chart',
        IsShared: true,
        IsOwned: true,
      },
    ]);
  });
});
