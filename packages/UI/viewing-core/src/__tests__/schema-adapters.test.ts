import { describe, it, expect } from 'vitest';
import {
  EntityFieldInfo,
  EntityInfo,
  EntityPermissionInfo,
  FieldPermissionAccess,
  IMetadataProvider,
  QueryFieldInfo,
  QueryInfo,
  QueryPermissionInfo,
  RunQueryResultFieldMetadata,
  UserInfo,
  type EntityFieldPermissionInfo,
} from '@memberjunction/core';
import {
  EntitySchemaAdapter,
  GetDeniedFieldSet,
  IsMJDatasetSchema,
  QuerySchemaAdapter,
  ResolveSmartDisplayDefaultsForSchema,
  RuntimeSchemaAdapter,
} from '../index.js';

function makeUser(roleId: string, roleName: string): UserInfo {
  return new UserInfo(undefined, {
    ID: '11111111-1111-4111-8111-111111111111',
    Name: 'Test User',
    Email: 'test@example.com',
    UserRoles: [{ ID: 'ur-1', UserID: '11111111-1111-4111-8111-111111111111', RoleID: roleId, Role: roleName }],
  });
}

function makeEntity(init: Record<string, unknown>): EntityInfo {
  return new EntityInfo(init);
}

function makeFieldPermission(
  fieldId: string,
  roleId: string,
  readAccess: FieldPermissionAccess,
  updateAccess: FieldPermissionAccess = FieldPermissionAccess.Allow,
): EntityFieldPermissionInfo {
  return {
    EntityFieldID: fieldId,
    RoleID: roleId,
    ReadAccess: readAccess,
    UpdateAccess: updateAccess,
    CreateAccess: FieldPermissionAccess.Allow,
  } as EntityFieldPermissionInfo;
}

function makeOrdersEntity(options?: {
  enableFls?: boolean;
  canRead?: boolean;
  canUpdate?: boolean;
}): EntityInfo {
  const entId = 'AAAAAAAA-AAAA-4AAA-8AAA-AAAAAAAAAAAA';
  const roleId = 'BBBBBBBB-BBBB-4BBB-8BBB-BBBBBBBBBBBB';
  const allowReadPerm = (fieldId: string) =>
    makeFieldPermission(fieldId, roleId, FieldPermissionAccess.Allow, FieldPermissionAccess.Allow);

  const idField = new EntityFieldInfo({
    ID: 'f-id',
    Name: 'ID',
    Type: 'uniqueidentifier',
    IsPrimaryKey: true,
    Sequence: 1,
    FieldPermissions: options?.enableFls ? [allowReadPerm('f-id')] : [],
  });
  const nameField = new EntityFieldInfo({
    ID: 'f-name',
    Name: 'OrderNumber',
    DisplayName: 'Order #',
    Type: 'nvarchar',
    Length: 50,
    IsNameField: true,
    DefaultInView: true,
    Sequence: 2,
    FieldPermissions: options?.enableFls ? [allowReadPerm('f-name')] : [],
  });
  const statusField = new EntityFieldInfo({
    ID: 'f-status',
    Name: 'Status',
    Type: 'nvarchar',
    Length: 40,
    ValueListType: 'List',
    DefaultInView: true,
    Sequence: 3,
    EntityFieldValues: [
      { Value: 'Draft', Sequence: 1 },
      { Value: 'Approved', Sequence: 2 },
      { Value: 'Shipped', Sequence: 3 },
    ],
    FieldPermissions: options?.enableFls ? [allowReadPerm('f-status')] : [],
  });
  const totalField = new EntityFieldInfo({
    ID: 'f-total',
    Name: 'TotalAmount',
    Type: 'money',
    DefaultInView: true,
    Sequence: 4,
    FieldPermissions: options?.enableFls ? [allowReadPerm('f-total')] : [],
  });
  const secretField = new EntityFieldInfo({
    ID: 'f-secret',
    Name: 'SecretMargin',
    Type: 'decimal',
    SQLFullType: 'decimal(18,2)',
    Sequence: 5,
    FieldPermissions: options?.enableFls
      ? [makeFieldPermission('f-secret', roleId, FieldPermissionAccess.Deny, FieldPermissionAccess.Deny)]
      : [],
  });
  const orderDateField = new EntityFieldInfo({
    ID: 'f-date',
    Name: 'OrderDate',
    Type: 'date',
    DefaultInView: true,
    Sequence: 6,
    FieldPermissions: options?.enableFls ? [allowReadPerm('f-date')] : [],
  });
  const dueDateField = new EntityFieldInfo({
    ID: 'f-due',
    Name: 'DueDate',
    Type: 'date',
    DefaultInView: true,
    Sequence: 7,
    FieldPermissions: options?.enableFls ? [allowReadPerm('f-due')] : [],
  });
  const parentField = new EntityFieldInfo({
    ID: 'f-parent',
    Name: 'ParentOrderID',
    Type: 'uniqueidentifier',
    RelatedEntityID: entId.toLowerCase(), // intentional lowercase to test UUID-safe self-ref
    RelatedEntity: 'Orders',
    RelatedEntityNameFieldMap: 'ParentOrder',
    Sequence: 8,
    FieldPermissions: options?.enableFls ? [allowReadPerm('f-parent')] : [],
  });
  const parentVirtual = new EntityFieldInfo({
    ID: 'f-parent-name',
    Name: 'ParentOrder',
    Type: 'nvarchar',
    IsVirtual: true,
    Sequence: 9,
    FieldPermissions: options?.enableFls ? [allowReadPerm('f-parent-name')] : [],
  });
  const polyEntityIdField = new EntityFieldInfo({
    ID: 'f-poly-ent',
    Name: 'LinkedEntityID',
    Type: 'uniqueidentifier',
    RelatedEntityID: 'EEEEEEEE-EEEE-4EEE-8EEE-EEEEEEEEEEEE',
    RelatedEntity: 'MJ: Entities',
    Sequence: 10,
    FieldPermissions: options?.enableFls ? [allowReadPerm('f-poly-ent')] : [],
  });
  const polyRecordIdField = new EntityFieldInfo({
    ID: 'f-poly-rec',
    Name: 'LinkedRecordID',
    Type: 'nvarchar',
    Length: 200,
    EntityIDFieldName: 'LinkedEntityID',
    Sequence: 11,
    FieldPermissions: options?.enableFls ? [allowReadPerm('f-poly-rec')] : [],
  });
  const latField = new EntityFieldInfo({
    ID: 'f-lat',
    Name: 'ShipLat',
    Type: 'float',
    ExtendedType: 'GeoLatitude',
    Sequence: 12,
    FieldPermissions: options?.enableFls ? [allowReadPerm('f-lat')] : [],
  });
  const lngField = new EntityFieldInfo({
    ID: 'f-lng',
    Name: 'ShipLng',
    Type: 'float',
    ExtendedType: 'GeoLongitude',
    Sequence: 13,
    FieldPermissions: options?.enableFls ? [allowReadPerm('f-lng')] : [],
  });

  const permissions = [
    new EntityPermissionInfo({
      EntityID: entId,
      RoleID: roleId,
      Role: 'Sales',
      CanRead: options?.canRead ?? true,
      CanCreate: false,
      CanUpdate: options?.canUpdate ?? true,
      CanDelete: false,
    }),
  ];

  const entity = makeEntity({
    ID: entId,
    Name: 'Orders',
    DisplayName: 'Customer Orders',
    SchemaName: 'dbo',
    BaseTable: 'Orders',
    BaseView: 'vwOrders',
    AllowAllRowsAPI: true,
    AllowCreateAPI: false,
    AllowUpdateAPI: true,
    AllowDeleteAPI: false,
    EnableFieldLevelSecurity: Boolean(options?.enableFls),
    Fields: [
      idField,
      nameField,
      statusField,
      totalField,
      secretField,
      orderDateField,
      dueDateField,
      parentField,
      parentVirtual,
      polyEntityIdField,
      polyRecordIdField,
      latField,
      lngField,
    ],
    Permissions: permissions,
    Configuration: JSON.stringify({
      viewing: {
        defaultChartGroupBy: 'Status',
        defaultChartMeasure: 'TotalAmount',
      },
    }),
  });
  return entity;
}

function makeMockProvider(entities: EntityInfo[]): IMetadataProvider {
  return {
    Entities: entities,
    EntityByID: (id: string) =>
      entities.find((e) => e.ID.toLowerCase() === id.trim().toLowerCase()),
    EntityByName: (name: string) =>
      entities.find((e) => e.Name.trim().toLowerCase() === name.trim().toLowerCase()),
  } as unknown as IMetadataProvider;
}

describe('IMJDatasetSchema & 3 Canonical Schema Adapters', () => {
  describe('EntitySchemaAdapter', () => {
    it('translates EntityInfo metadata, value lists, formats, polymorphic FKs, self-ref, and hints', () => {
      const orders = makeOrdersEntity();
      const schema = EntitySchemaAdapter.FromEntity(orders);

      expect(IsMJDatasetSchema(schema)).toBe(true);
      expect(schema.SourceKind).toBe('entity');
      expect(schema.EntityInfo).toBe(orders);
      expect(schema.DisplayName).toBe('Customer Orders');
      expect(schema.TitleField).toBe('OrderNumber');
      expect(schema.KeyFields).toEqual(['ID']);
      expect(schema.HasSelfReference).toBe(true);
      expect(schema.Hints?.DefaultChartCategoryField).toBe('Status');
      expect(schema.Hints?.DefaultChartMeasureField).toBe('TotalAmount');

      const status = schema.Fields.find((f) => f.Name === 'Status')!;
      expect(status.AllowedValues).toEqual(['Draft', 'Approved', 'Shipped']);
      expect(status.SemanticRole).toBe('status');

      const total = schema.Fields.find((f) => f.Name === 'TotalAmount')!;
      expect(total.DataType).toBe('number');
      expect(total.Format?.Kind).toBe('currency');
      expect(total.MJ?.SQLBaseType).toBe('money');

      const orderDate = schema.Fields.find((f) => f.Name === 'OrderDate')!;
      expect(orderDate.DataType).toBe('date');
      expect(orderDate.IsDateOnly).toBe(true);

      const parent = schema.Fields.find((f) => f.Name === 'ParentOrderID')!;
      expect(parent.SemanticRole).toBe('parent-key');
      expect(parent.IsLinkable).toBe(true);
      expect(parent.DisplayValueField).toBe('ParentOrder');
      expect(parent.MJ?.RelatedEntityName).toBe('Orders');

      const poly = schema.Fields.find((f) => f.Name === 'LinkedRecordID')!;
      expect(poly.IsLinkable).toBe(true);
      expect(poly.MJ?.EntityIDFieldName).toBe('LinkedEntityID');

      const lat = schema.Fields.find((f) => f.Name === 'ShipLat')!;
      const lng = schema.Fields.find((f) => f.Name === 'ShipLng')!;
      expect(lat.SemanticRole).toBe('latitude');
      expect(lng.SemanticRole).toBe('longitude');
    });

    it('enforces entity permissions and FLS read/update denials', () => {
      const user = makeUser('BBBBBBBB-BBBB-4BBB-8BBB-BBBBBBBBBBBB', 'Sales');
      const orders = makeOrdersEntity({ enableFls: true, canRead: true, canUpdate: true });
      const schema = EntitySchemaAdapter.FromEntity(orders, { User: user });

      expect(schema.CanRead).toBe(true);
      expect(schema.CanUpdate).toBe(true);
      expect(schema.CanCreate).toBe(false);
      expect(schema.DeniedFieldNames).toContain('SecretMargin');
      expect(GetDeniedFieldSet(schema).has('secretmargin')).toBe(true);

      const secret = schema.Fields.find((f) => f.Name === 'SecretMargin')!;
      expect(secret.MJ?.IsDeniedByFLS).toBe(true);
      expect(secret.IsEditable).toBe(false);
      expect(secret.IsLinkable).toBe(false);
      expect(secret.Capabilities?.Sortable).toBe(false);
      expect(secret.Capabilities?.Filterable).toBe(false);

      const readOnlyOrders = makeOrdersEntity({ canRead: true, canUpdate: false });
      const readOnlySchema = EntitySchemaAdapter.FromEntity(readOnlyOrders, { User: user });
      expect(readOnlySchema.Fields.find((f) => f.Name === 'OrderNumber')!.IsEditable).toBe(false);

      const noReadOrders = makeOrdersEntity({ canRead: false });
      const noReadSchema = EntitySchemaAdapter.FromEntity(noReadOrders, { User: user });
      expect(noReadSchema.CanRead).toBe(false);
      expect(noReadSchema.Fields.every((f) => f.MJ?.IsDeniedByFLS === true)).toBe(true);
    });
  });

  describe('QuerySchemaAdapter', () => {
    it('inherits FK links, polymorphic FK, value lists, formats, and FLS denials from MJ: Query Fields lineage', () => {
      const orders = makeOrdersEntity({ enableFls: true, canRead: true });
      const provider = makeMockProvider([orders]);
      const user = makeUser('BBBBBBBB-BBBB-4BBB-8BBB-BBBBBBBBBBBB', 'Sales');

      const query = new QueryInfo(
        {
          ID: 'q-orders-summary',
          Name: 'Orders Summary',
          Fields: [
            new QueryFieldInfo({
              ID: 'qf1',
              QueryID: 'q-orders-summary',
              Name: 'OrderID',
              SourceEntityID: orders.ID,
              SourceFieldName: 'ID',
              SQLBaseType: 'uniqueidentifier',
              Sequence: 1,
            }),
            new QueryFieldInfo({
              ID: 'qf2',
              QueryID: 'q-orders-summary',
              Name: 'OrderStatus',
              SourceEntityID: orders.ID,
              SourceFieldName: 'Status',
              SQLBaseType: 'nvarchar',
              Sequence: 2,
            }),
            new QueryFieldInfo({
              ID: 'qf3',
              QueryID: 'q-orders-summary',
              Name: 'TotalRevenue',
              SourceEntityID: orders.ID,
              SourceFieldName: 'TotalAmount',
              SQLBaseType: 'money',
              IsSummary: true,
              Sequence: 3,
            }),
            new QueryFieldInfo({
              ID: 'qf4',
              QueryID: 'q-orders-summary',
              Name: 'MarginLeak',
              SourceEntityID: orders.ID,
              SourceFieldName: 'SecretMargin',
              SQLBaseType: 'decimal',
              Sequence: 4,
            }),
            new QueryFieldInfo({
              ID: 'qf5',
              QueryID: 'q-orders-summary',
              Name: 'TargetRecordID',
              SourceEntityID: orders.ID,
              SourceFieldName: 'LinkedRecordID',
              SQLBaseType: 'nvarchar',
              Sequence: 5,
            }),
            new QueryFieldInfo({
              ID: 'qf6',
              QueryID: 'q-orders-summary',
              Name: 'ParentOrderID',
              SourceEntityID: orders.ID,
              SourceFieldName: 'ParentOrderID',
              SQLBaseType: 'uniqueidentifier',
              Sequence: 6,
            }),
            new QueryFieldInfo({
              ID: 'qf7',
              QueryID: 'q-orders-summary',
              Name: 'OrderDate',
              SourceEntityID: orders.ID,
              SourceFieldName: 'OrderDate',
              SQLBaseType: 'date',
              Sequence: 7,
            }),
          ],
          Permissions: [new QueryPermissionInfo({ QueryID: 'q-orders-summary', RoleID: 'r1', Role: 'Sales' })],
        },
        provider,
      );

      const schema = QuerySchemaAdapter.FromQuery(query, { Provider: provider, User: user });
      expect(schema.SourceKind).toBe('query');
      expect(schema.CanRead).toBe(true);
      expect(schema.CanCreate).toBe(false);
      expect(schema.CanUpdate).toBe(false);
      expect(schema.CanDelete).toBe(false);
      expect(schema.HasSelfReference).toBe(true);

      const orderId = schema.Fields.find((f) => f.Name === 'OrderID')!;
      expect(orderId.IsKey).toBe(true);
      expect(orderId.IsLinkable).toBe(true);
      expect(orderId.MJ?.SourceEntityName).toBe('Orders');
      expect(orderId.MJ?.SourceFieldName).toBe('ID');

      const status = schema.Fields.find((f) => f.Name === 'OrderStatus')!;
      expect(status.AllowedValues).toEqual(['Draft', 'Approved', 'Shipped']);
      expect(status.SemanticRole).toBe('status');

      const revenue = schema.Fields.find((f) => f.Name === 'TotalRevenue')!;
      expect(revenue.IsAggregate).toBe(true);
      expect(revenue.IsLinkable).toBe(false);
      expect(revenue.Format?.Kind).toBe('currency');
      expect(revenue.MJ?.IsSummary).toBe(true);

      const margin = schema.Fields.find((f) => f.Name === 'MarginLeak')!;
      expect(margin.MJ?.IsDeniedByFLS).toBe(true);
      expect(margin.IsLinkable).toBe(false);
      expect(schema.DeniedFieldNames).toContain('MarginLeak');

      const target = schema.Fields.find((f) => f.Name === 'TargetRecordID')!;
      expect(target.IsLinkable).toBe(true);
      expect(target.MJ?.EntityIDFieldName).toBe('LinkedEntityID');

      const defaults = ResolveSmartDisplayDefaultsForSchema(schema);
      expect(defaults.ChartCategoryField).toBe('OrderStatus');
      expect(defaults.ChartMeasureField).toBe('TotalRevenue');
      expect(defaults.ParentKeyField).toBe('ParentOrderID');
      expect(defaults.StartDateField).toBe('OrderDate');
    });

    it('merges server-inferred RunQueryResult.Fields fallback and falls back to SampleRows when metadata is empty', () => {
      const orders = makeOrdersEntity();
      const provider = makeMockProvider([orders]);
      const resultFields: RunQueryResultFieldMetadata[] = [
        {
          Name: 'OrderNumber',
          SQLBaseType: 'nvarchar',
          SourceEntityID: orders.ID,
          SourceFieldName: 'OrderNumber',
          Sequence: 1,
        },
        {
          Name: 'TotalAmount',
          SQLBaseType: 'money',
          IsSummary: true,
          Sequence: 2,
        },
      ];

      const fromFields = QuerySchemaAdapter.FromResultFields('Inferred Query', resultFields, {
        Provider: provider,
      });
      expect(fromFields.SourceKind).toBe('query');
      expect(fromFields.TitleField).toBe('OrderNumber');
      expect(fromFields.Fields.find((f) => f.Name === 'TotalAmount')?.Format?.Kind).toBe('currency');

      const emptyQuery = new QueryInfo({ ID: 'q-empty', Name: 'Dynamic Query', Fields: [] }, provider);
      const fromSample = QuerySchemaAdapter.FromQuery(emptyQuery, {
        Provider: provider,
        SampleRows: [
          { StartDate: '2026-01-01', EndDate: '2026-01-10', Status: 'Open', Amount: 250 },
          { StartDate: '2026-01-05', EndDate: '2026-01-15', Status: 'Closed', Amount: 500 },
        ],
      });
      expect(fromSample.Fields.length).toBe(4);
      expect(fromSample.Fields.find((f) => f.Name === 'StartDate')?.SemanticRole).toBe('start-date');
      expect(fromSample.Fields.find((f) => f.Name === 'EndDate')?.SemanticRole).toBe('end-date');
    });
  });

  describe('RuntimeSchemaAdapter', () => {
    it('infers rich schema from arbitrary Record<string, unknown>[] and applies overrides/hints/FLS denials', () => {
      const rows: Record<string, unknown>[] = [
        {
          ID: '1',
          Title: 'Task A',
          ParentID: null,
          SourceID: 'n1',
          TargetID: 'n2',
          StartDate: '2026-03-01',
          EndDate: '2026-03-10',
          Lat: 30.26,
          Lng: -97.74,
          Status: 'Open',
          Secret: 'classified',
        },
        {
          ID: '2',
          Title: 'Task B',
          ParentID: '1',
          SourceID: 'n2',
          TargetID: 'n3',
          StartDate: '2026-03-05',
          EndDate: '2026-03-15',
          Lat: 37.77,
          Lng: -122.42,
          Status: 'Done',
          Secret: 'restricted',
        },
      ];

      const schema = RuntimeSchemaAdapter.FromRecords(rows, {
        Name: 'RuntimeTasks',
        DisplayName: 'Runtime Tasks',
        KeyFields: ['ID'],
        TitleField: 'Title',
        DeniedFieldNames: ['Secret'],
        FieldOverrides: [{ Name: 'Status', Description: 'Task workflow status' }],
      });

      expect(schema.SourceKind).toBe('runtime');
      expect(schema.RowCount).toBe(2);
      expect(schema.HasSelfReference).toBe(true);
      expect(schema.HasGraphEdges).toBe(true);
      expect(schema.Fields.find((f) => f.Name === 'Status')?.Description).toBe('Task workflow status');
      expect(schema.Fields.find((f) => f.Name === 'Secret')?.MJ?.IsDeniedByFLS).toBe(true);
      expect(schema.Fields.find((f) => f.Name === 'Secret')?.IsEditable).toBe(false);
    });
  });
});
