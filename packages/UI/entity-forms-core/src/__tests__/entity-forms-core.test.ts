import { describe, it, expect, vi } from 'vitest';
import {
  BaseEntity,
  EntityFieldInfo,
  EntityFieldTSType,
  EntityInfo,
  EntityPermissionType,
  EntityRelationshipInfo,
  RunView,
  type IMetadataProvider,
  type UserInfo,
} from '@memberjunction/core';
import { ValidationResult, ValidationErrorInfo, ValidationErrorType } from '@memberjunction/global';
import {
  BuildRelatedSectionFilter,
  BuildRelatedSectionViewParams,
  MJFieldController,
  MJFormChromeController,
  MJFormContributionEngine,
  MJFormController,
  MJFormSchemaAdapter,
} from '../index.js';
import type { DeclarativeFormContribution } from '@memberjunction/forms-core';

function makeMockField(overrides: Partial<EntityFieldInfo>): EntityFieldInfo {
  const base = {
    Name: 'Name',
    DisplayName: 'Name',
    DisplayNameOrName: overrides.DisplayName ?? overrides.Name ?? 'Name',
    Description: null,
    Category: 'General',
    Type: 'nvarchar',
    Length: 100,
    MaxLength: 100,
    Scale: 0,
    AllowsNull: true,
    IsPrimaryKey: false,
    IsNameField: false,
    IsVirtual: false,
    IsSpecialDateField: false,
    IsSpecialUserAuditField: false,
    AllowUpdateAPI: true,
    ReadOnly: false,
    DefaultInView: true,
    Sequence: 1,
    TSType: EntityFieldTSType.String,
    ExtendedType: null,
    CodeType: null,
    RelatedEntity: null,
    RelatedEntityFieldName: null,
    RelatedEntityNameFieldMap: null,
    RelatedEntityFilter: null,
    RelatedEntityOrderBy: null,
    EntityFieldValues: [],
    HasFieldPermissions: false,
    GetUserFieldPermissions: () => ({ CanRead: true, CanUpdate: true, CanCreate: true }),
    ...overrides,
  };
  return base as unknown as EntityFieldInfo;
}

function makeMockEntityInfo(): EntityInfo {
  const idField = makeMockField({
    Name: 'AccountKey',
    DisplayName: 'Account Key',
    IsPrimaryKey: true,
    AllowUpdateAPI: false,
    ReadOnly: true,
    Sequence: 1,
  });
  const nameField = makeMockField({
    Name: 'Name',
    DisplayName: 'Account Name',
    IsNameField: true,
    AllowsNull: false,
    Sequence: 2,
  });
  const totalField = makeMockField({
    Name: 'AnnualRevenue',
    DisplayName: 'Annual Revenue',
    Category: 'Financials',
    Type: 'money',
    TSType: EntityFieldTSType.Number,
    Scale: 2,
    Sequence: 3,
  });
  const statusField = makeMockField({
    Name: 'Status',
    DisplayName: 'Status',
    Category: 'General',
    EntityFieldValues: [
      { Value: 'Active', Code: 'Active', Sequence: 1 },
      { Value: 'Archived', Code: 'Archived', Sequence: 2 },
    ] as unknown as EntityFieldInfo['EntityFieldValues'],
    Sequence: 4,
  });
  const ownerField = makeMockField({
    Name: 'OwnerID',
    DisplayName: 'Owner',
    Category: 'General',
    RelatedEntity: 'Users',
    RelatedEntityFieldName: 'UserKey',
    RelatedEntityNameFieldMap: 'OwnerName',
    Sequence: 5,
  });
  const ownerJoinedField = makeMockField({
    Name: 'OwnerName',
    DisplayName: 'Owner Name',
    IsVirtual: true,
    AllowUpdateAPI: false,
    ReadOnly: true,
    Sequence: 6,
  });
  const secretField = makeMockField({
    Name: 'TaxID',
    DisplayName: 'Tax ID',
    Category: 'Financials',
    HasFieldPermissions: true,
    GetUserFieldPermissions: () => ({ CanRead: false, CanUpdate: false, CanCreate: false }),
    Sequence: 7,
  });
  const sysField = makeMockField({
    Name: '__mj_CreatedAt',
    DisplayName: 'Created At',
    IsSpecialDateField: true,
    AllowUpdateAPI: false,
    ReadOnly: true,
    TSType: EntityFieldTSType.Date,
    Type: 'datetimeoffset',
    Sequence: 99,
  });

  const relOrder = {
    RelatedEntity: 'Orders',
    RelatedEntityID: '11111111-1111-1111-1111-111111111111',
    RelatedEntityJoinField: 'AccountID',
    DisplayInForm: true,
    DisplayName: 'Orders',
    Sequence: 1,
    Configuration: null,
  } as unknown as EntityRelationshipInfo;

  return {
    ID: 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa',
    Name: 'Accounts',
    DisplayNameOrName: 'Accounts',
    Description: 'Customer accounts',
    Icon: 'fa-solid fa-building',
    EnableFieldLevelSecurity: true,
    EffectiveReadFieldSecurityApplies: true,
    IsReadRestrictable: (f: EntityFieldInfo) => f.HasFieldPermissions,
    IsFieldReadableByUser: (name: string) => name !== 'TaxID',
    AllowCreateAPI: true,
    AllowUpdateAPI: true,
    AllowDeleteAPI: true,
    Fields: [idField, nameField, totalField, statusField, ownerField, ownerJoinedField, secretField, sysField],
    PrimaryKeys: [idField],
    FirstPrimaryKey: idField,
    NameField: nameField,
    RelatedEntities: [relOrder],
  } as unknown as EntityInfo;
}

function makeMockRecord(entityInfo: EntityInfo, initial: Record<string, unknown>, isSaved = true): BaseEntity {
  const values: Record<string, unknown> = { ...initial };
  const original: Record<string, unknown> = { ...initial };
  let savedFlag = isSaved;

  const record = {
    EntityInfo: entityInfo,
    get IsSaved() {
      return savedFlag;
    },
    get Dirty() {
      return Object.keys(values).some((k) => !Object.is(values[k], original[k]));
    },
    get Fields() {
      return entityInfo.Fields.map((f) => ({
        Name: f.Name,
        Dirty: !Object.is(values[f.Name], original[f.Name]),
        Value: values[f.Name],
      }));
    },
    Get(name: string) {
      return values[name];
    },
    Set(name: string, val: unknown) {
      values[name] = val;
    },
    CheckPermissions(type: EntityPermissionType) {
      return type !== EntityPermissionType.Delete ? true : true;
    },
    Validate() {
      const res = new ValidationResult();
      if (!values['Name'] || String(values['Name']).trim().length === 0) {
        res.Success = false;
        res.Errors.push(new ValidationErrorInfo('Name', 'Account Name is required', values['Name'], ValidationErrorType.Failure));
      } else {
        res.Success = true;
      }
      return res;
    },
    async Save() {
      savedFlag = true;
      for (const k of Object.keys(values)) {
        original[k] = values[k];
      }
      return true;
    },
    async Delete() {
      return true;
    },
    Revert() {
      for (const k of Object.keys(values)) {
        values[k] = original[k];
      }
    },
    NewRecord() {
      savedFlag = false;
    },
    LatestResult: null,
  };

  return record as unknown as BaseEntity;
}

describe('@memberjunction/entity-forms-core', () => {
  it('leaves out a declared column hidden from the user, with field security off on the entity', () => {
    const entityInfo = {
      ...makeMockEntityInfo(),
      EnableFieldLevelSecurity: false,
      IsReadRestrictable: (f: EntityFieldInfo) => f.Name === 'OwnerName',
      IsFieldReadableByUser: (name: string, u: UserInfo) => name !== 'OwnerName' || u.ID === 'allowed',
    } as unknown as EntityInfo;
    const ownerName = entityInfo.Fields.find((f) => f.Name === 'OwnerName')!;
    const canRead = (user: UserInfo | null) => MJFormSchemaAdapter.CanUserReadField(ownerName, entityInfo, user);

    expect(canRead({ ID: 'u-1' } as unknown as UserInfo)).toBe(false);
    expect(canRead(null)).toBe(false);
    expect(canRead({ ID: 'allowed' } as unknown as UserInfo)).toBe(true);
    expect(MJFormSchemaAdapter.CanUserReadField(entityInfo.NameField!, entityInfo, null)).toBe(true);
  });

  it('adapts EntityInfo to IFormLayoutSchema with FLS filtering, editor inference, and system grouping', () => {
    const entityInfo = makeMockEntityInfo();
    const user = { ID: 'u-1', Name: 'Test User' } as unknown as UserInfo;
    const schema = MJFormSchemaAdapter.BuildFromEntityInfo(entityInfo, { ContextUser: user });

    expect(schema.EntityName).toBe('Accounts');
    expect(schema.PrimaryKeyFields).toEqual(['AccountKey']);
    expect(schema.NameField).toBe('Name');

    const allFieldNames = schema.Sections.flatMap((s) => s.Fields.map((f) => f.Name));
    // FLS CanRead=false field omitted
    expect(allFieldNames).not.toContain('TaxID');
    // Redundant joined virtual FK name field omitted
    expect(allFieldNames).not.toContain('OwnerName');
    // System field moved to SystemSection
    expect(allFieldNames).not.toContain('__mj_CreatedAt');
    expect(schema.SystemSection?.Fields.map((f) => f.Name)).toEqual(['__mj_CreatedAt']);

    const generalSection = schema.Sections.find((s) => s.Name === 'General');
    const financialsSection = schema.Sections.find((s) => s.Name === 'Financials');
    expect(generalSection?.Fields.find((f) => f.Name === 'Status')?.EditorKind).toBe('dropdown');
    expect(generalSection?.Fields.find((f) => f.Name === 'OwnerID')?.EditorKind).toBe('fk-autocomplete');
    expect(financialsSection?.Fields.find((f) => f.Name === 'AnnualRevenue')?.EditorKind).toBe('currency');
    expect(schema.RelatedSections).toHaveLength(1);
    expect(schema.RelatedSections[0]?.RelatedEntityName).toBe('Orders');
  });

  it('manages record edit, validation, contribution validators, save, cancel, and cancellable events', async () => {
    const entityInfo = makeMockEntityInfo();
    const record = makeMockRecord(entityInfo, {
      AccountKey: 'acc-1',
      Name: 'Acme Corp',
      AnnualRevenue: 50000,
      Status: 'Active',
      OwnerID: 'usr-1',
      OwnerName: 'Jane Doe',
    });

    const mockProvider = {
      CurrentUser: { ID: 'u-1', Name: 'Tester' },
      EntityByName: (name: string) => (name === 'Accounts' ? entityInfo : undefined),
    } as unknown as IMetadataProvider;

    const controller = new MJFormController({ Provider: mockProvider });
    controller.BindRecord(record);

    expect(controller.GetSnapshot().EditMode).toBe(false);
    expect(controller.GetSnapshot().RecordDisplayName).toBe('Acme Corp');

    controller.SetEditMode(true);
    expect(controller.SetFieldValue('AnnualRevenue', '$75,500.25')).toBe(true);
    expect(controller.GetSnapshot().IsDirty).toBe(true);
    expect(record.Get('AnnualRevenue')).toBe(75500.25);

    // Cancel save via BeforeSave hook
    const unsubBefore = controller.On('BeforeSave', (args) => {
      args.Cancel = true;
      args.CancelReason = 'Blocked by test';
    });
    const canceledRes = await controller.Save();
    expect(canceledRes.Success).toBe(false);
    expect(canceledRes.ErrorMessage).toBe('Blocked by test');
    unsubBefore();

    // Contribution validator failure prevents save
    const unsubVal = controller.RegisterValidator('custom', () => ({
      Success: false,
      Errors: [{ Source: 'AnnualRevenue', Message: 'Too high', Type: 'Failure' }],
    }));
    const invalidRes = await controller.Save();
    expect(invalidRes.Success).toBe(false);
    expect(controller.GetSnapshot().ValidationErrors).toHaveLength(1);
    unsubVal();

    // Save succeeds cleanly
    const afterSpy = vi.fn();
    controller.On('AfterSave', afterSpy);
    const savedRes = await controller.Save();
    expect(savedRes.Success).toBe(true);
    expect(controller.GetSnapshot().IsDirty).toBe(false);
    expect(controller.GetSnapshot().EditMode).toBe(false);
    expect(afterSpy).toHaveBeenCalledOnce();

    // Cancel reverts dirty edits
    controller.SetEditMode(true);
    controller.SetFieldValue('Name', 'Changed Name');
    expect(controller.GetSnapshot().IsDirty).toBe(true);
    controller.Cancel();
    expect(record.Get('Name')).toBe('Acme Corp');
    expect(controller.GetSnapshot().EditMode).toBe(false);

    controller.Destroy();
  });

  it('computes field descriptors and performs FK search via RunView.FromMetadataProvider', async () => {
    const entityInfo = makeMockEntityInfo();
    const usersEntity = {
      ID: 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb',
      Name: 'Users',
      DisplayNameOrName: 'Users',
      FirstPrimaryKey: makeMockField({ Name: 'UserKey', IsPrimaryKey: true }),
      NameField: makeMockField({ Name: 'FullName', IsNameField: true, DefaultInView: true }),
      Fields: [
        makeMockField({ Name: 'UserKey', IsPrimaryKey: true }),
        makeMockField({ Name: 'FullName', IsNameField: true, DefaultInView: true }),
        makeMockField({ Name: 'Email', DefaultInView: true }),
      ],
    } as unknown as EntityInfo;

    const record = makeMockRecord(entityInfo, {
      AccountKey: 'acc-1',
      Name: 'Acme Corp',
      OwnerID: 'usr-1',
      OwnerName: 'Jane Doe',
    });

    const mockProvider = {
      CurrentUser: { ID: 'u-1', Name: 'Tester' },
      EntityByName: (name: string) => (name === 'Users' ? usersEntity : entityInfo),
    } as unknown as IMetadataProvider;

    const runViewSpy = vi.spyOn(RunView, 'FromMetadataProvider').mockReturnValue({
      RunView: vi.fn().mockResolvedValue({
        Success: true,
        Results: [{ UserKey: 'usr-2', FullName: 'John Smith', Email: 'john@example.com' }],
      }),
    } as unknown as RunView);

    const formCtrl = new MJFormController({ Provider: mockProvider });
    formCtrl.BindRecord(record, true);

    const fieldCtrl = new MJFieldController(formCtrl, 'OwnerID');
    const desc = fieldCtrl.GetDescriptor();
    expect(desc?.FormattedValue).toBe('Jane Doe');
    expect(desc?.ForeignKeyTarget?.EntityName).toBe('Users');

    const options = await fieldCtrl.SearchForeignKey('John');
    expect(options).toHaveLength(1);
    expect(options[0]?.DisplayText).toBe('John Smith');
    expect(options[0]?.Subtitle).toBe('john@example.com');

    fieldCtrl.SetValue('usr-2', 'John Smith');
    expect(fieldCtrl.GetDescriptor()?.FormattedValue).toBe('John Smith');

    fieldCtrl.Destroy();
    formCtrl.Destroy();
    runViewSpy.mockRestore();
  });

  it('handles chrome search, layout toggling, related count prefetch, and declarative contributions', async () => {
    const entityInfo = makeMockEntityInfo();
    const record = makeMockRecord(entityInfo, {
      AccountKey: 'acc-1',
      Name: 'Acme Corp',
      AnnualRevenue: 120000,
      Status: 'Active',
    });

    const ordersEntityMock = {
      ID: '11111111-1111-1111-1111-111111111111',
      Name: 'Orders',
      PrimaryKeys: [makeMockField({ Name: 'OrderKey', IsPrimaryKey: true })],
      Fields: [makeMockField({ Name: 'AccountID' })],
    } as unknown as EntityInfo;
    const mockProvider = {
      CurrentUser: { ID: 'u-1', Name: 'Tester' },
      EntityByName: (name: string) => (name === 'Orders' ? ordersEntityMock : entityInfo),
    } as unknown as IMetadataProvider;

    const runViewsSpy = vi.spyOn(RunView, 'FromMetadataProvider').mockReturnValue({
      RunViews: vi.fn().mockResolvedValue([{ Success: true, TotalRowCount: 14 }]),
    } as unknown as RunView);

    const formCtrl = new MJFormController({ Provider: mockProvider });
    formCtrl.BindRecord(record);

    const chromeCtrl = new MJFormChromeController(formCtrl, { PersistPreferences: false });
    expect(chromeCtrl.GetSnapshot().VisibleFieldSections).toHaveLength(2);

    chromeCtrl.SetSearchQuery('revenue');
    expect(chromeCtrl.GetSnapshot().VisibleFieldSections.map((s) => s.Name)).toEqual(['Financials']);
    chromeCtrl.SetSearchQuery('');

    chromeCtrl.SetLayoutMode('left-nav');
    expect(chromeCtrl.GetSnapshot().LayoutMode).toBe('left-nav');

    const counts = await chromeCtrl.PrefetchRelatedCounts();
    expect(Object.values(counts)).toContain(14);

    const contributions: DeclarativeFormContribution[] = [
      {
        Kind: 'kpi-strip',
        Key: 'acct-kpis',
        Title: 'Account Highlights',
        EntityNames: ['Accounts'],
        Slot: 'top-area',
        Items: [
          { Key: 'rev', Label: 'Annual Revenue', FieldName: 'AnnualRevenue', Tone: 'brand' },
          { Key: 'status', Label: 'Status', FieldName: 'Status' },
        ],
      },
    ];
    const candidates = MJFormContributionEngine.FromDeclarative(contributions);
    const winners = MJFormContributionEngine.ResolveWinners('Accounts', candidates);
    expect(winners).toHaveLength(1);

    const schema = formCtrl.GetSnapshot().Schema;
    expect(schema).not.toBeNull();
    const kpiItems = MJFormContributionEngine.EvaluateKpiStrip(
      contributions[0].Kind === 'kpi-strip' ? contributions[0].Items : [],
      record,
      schema!,
    );
    expect(kpiItems[0]?.DisplayValue).toContain('$');
    expect(kpiItems[1]?.DisplayValue).toBe('Active');

    chromeCtrl.Destroy();
    formCtrl.Destroy();
    // FLS denied field never leaks via KPI strip or ReadFormattedFieldValue
    const secretKpi = MJFormContributionEngine.EvaluateKpiStrip(
      [{ Key: 'sec', Label: 'Tax ID', FieldName: 'TaxID' }],
      record,
      schema!,
      mockProvider.CurrentUser as unknown as UserInfo,
    );
    expect(secretKpi[0]?.DisplayValue).toBe('—');
    expect(
      MJFormContributionEngine.ReadFormattedFieldValue('TaxID', record, schema!, mockProvider.CurrentUser as unknown as UserInfo),
    ).toBeNull();

    // BuildRelatedSectionFilter validates join column against related entity metadata
    const ordersEntity = {
      ID: '11111111-1111-1111-1111-111111111111',
      Name: 'Orders',
      PrimaryKeys: [makeMockField({ Name: 'OrderKey', IsPrimaryKey: true })],
      Fields: [makeMockField({ Name: 'AccountID' })],
    } as unknown as EntityInfo;
    const relProvider = {
      ...mockProvider,
      EntityByName: (n: string) => (n === 'Orders' ? ordersEntity : entityInfo),
    } as unknown as IMetadataProvider;

    expect(
      BuildRelatedSectionFilter(
        { RelatedEntityName: 'Orders', JoinField: 'AccountID', RelationshipType: 'OneToMany' },
        record,
        relProvider,
      ),
    ).toBe("[AccountID] = 'acc-1'");
    expect(
      BuildRelatedSectionFilter(
        { RelatedEntityName: 'Orders', JoinField: 'NonExistentColumn', RelationshipType: 'OneToMany' },
        record,
        relProvider,
      ),
    ).toBeNull();

    // Real MJ "Many To Many" (capital T) relationship detection and filter generation
    const m2mRel = {
      Type: 'Many To Many',
      RelatedEntity: 'Tags',
      RelatedEntityID: '22222222-2222-2222-2222-222222222222',
      RelatedEntityJoinField: 'TagKey',
      JoinView: 'vwAccountTags',
      JoinEntityJoinField: 'AccountID',
      JoinEntityInverseJoinField: 'TagID',
      DisplayInForm: true,
      DisplayName: 'Tags',
      Sequence: 2,
      Configuration: null,
    } as unknown as EntityRelationshipInfo;
    const entityWithM2M = {
      ...entityInfo,
      RelatedEntities: [...entityInfo.RelatedEntities, m2mRel],
    } as unknown as EntityInfo;
    const m2mSchema = MJFormSchemaAdapter.BuildFromEntityInfo(entityWithM2M);
    const tagRel = m2mSchema.RelatedSections.find((r) => r.RelatedEntityName === 'Tags');
    expect(tagRel?.RelationshipType).toBe('ManyToMany');

    const tagsEntity = {
      ID: '22222222-2222-2222-2222-222222222222',
      Name: 'Tags',
      PrimaryKeys: [makeMockField({ Name: 'TagKey', IsPrimaryKey: true })],
      FirstPrimaryKey: makeMockField({ Name: 'TagKey', IsPrimaryKey: true }),
      Fields: [makeMockField({ Name: 'TagKey', IsPrimaryKey: true })],
    } as unknown as EntityInfo;
    const m2mProvider = {
      ...relProvider,
      EntityByName: (n: string) => (n === 'Tags' ? tagsEntity : n === 'Orders' ? ordersEntity : entityWithM2M),
    } as unknown as IMetadataProvider;
    const m2mRecord = {
      ...record,
      EntityInfo: entityWithM2M,
      FirstPrimaryKey: { Name: 'AccountKey', Value: 'acc-1', NeedsQuotes: true },
    } as unknown as BaseEntity;
    const m2mParams = BuildRelatedSectionViewParams(tagRel!, m2mRecord, m2mProvider, 25);
    expect(m2mParams?.EntityName).toBe('Tags');
    expect(m2mParams?.ExtraFilter).toContain("SELECT [TagID] FROM [vwAccountTags] WHERE [AccountID] = 'acc-1'");

    // Schema-qualified M:N JoinView emits bracketed schema.view
    const qualifiedRel = { ...tagRel!, JoinView: '__mj.vwAccountTags' };
    const qualifiedFilter = BuildRelatedSectionFilter(qualifiedRel, m2mRecord, m2mProvider);
    expect(qualifiedFilter).toContain("FROM [__mj].[vwAccountTags] WHERE [AccountID] = 'acc-1'");

    runViewsSpy.mockRestore();
  });

  it('emits dialect-safe PlatformSQL (SQL Server LIKE + PostgreSQL ILIKE ESCAPE) for FK search', async () => {
    const fkField = makeMockField({
      Name: 'ParentAccountID',
      DisplayName: 'Parent Account',
      Type: 'uniqueidentifier',
      RelatedEntity: 'Accounts',
      RelatedEntityFieldName: 'ID',
      RelatedEntityNameFieldMap: 'ParentAccount',
      AllowsNull: true,
    });
    const relEntity = {
      ID: '33333333-3333-4333-8333-333333333333',
      Name: 'Accounts',
      NameField: makeMockField({ Name: 'Name', Type: 'nvarchar', TSType: EntityFieldTSType.String, DefaultInView: true }),
      PrimaryKeys: [makeMockField({ Name: 'ID', IsPrimaryKey: true })],
      FirstPrimaryKey: makeMockField({ Name: 'ID', IsPrimaryKey: true }),
      Fields: [
        makeMockField({ Name: 'ID', IsPrimaryKey: true }),
        makeMockField({ Name: 'Name', Type: 'nvarchar', TSType: EntityFieldTSType.String, DefaultInView: true }),
      ],
    } as unknown as EntityInfo;
    const baseEntity = makeMockEntityInfo();
    const mainEntity = { ...baseEntity, Fields: [...baseEntity.Fields, fkField] } as unknown as EntityInfo;
    const record = makeMockRecord(mainEntity, { ParentAccountID: null });
    const provider = {
      Entities: [mainEntity, relEntity],
      EntityByName: (n: string) => (n === 'Accounts' ? relEntity : mainEntity),
    } as unknown as IMetadataProvider;
    const capturedFilters: unknown[] = [];
    const runViewSpy = vi.spyOn(RunView, 'FromMetadataProvider').mockReturnValue({
      RunView: vi.fn().mockImplementation(async (params: { ExtraFilter?: unknown }) => {
        capturedFilters.push(params.ExtraFilter);
        return { Success: true, Results: [], ErrorMessage: '', TotalRowCount: 0, RowCount: 0 };
      }),
    } as unknown as RunView);

    const form = new MJFormController({ Provider: provider });
    form.BindRecord(record, true);
    const ctrl = new MJFieldController(form, 'ParentAccountID');
    await ctrl.SearchForeignKey("100%_a\\b");

    expect(capturedFilters.length).toBe(1);
    const filter = capturedFilters[0] as { default?: string; sqlserver?: string; postgresql?: string };
    expect(filter.sqlserver).toContain("[Name] LIKE N'%100[%][_]a\\b%'");
    expect(filter.postgresql).toContain(String.raw`"Name" ILIKE '%100\%\_a\\b%' ESCAPE '\'`);

    ctrl.Destroy();
    form.Destroy();
    runViewSpy.mockRestore();
  });
});
