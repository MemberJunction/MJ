import { describe, it, expect, vi } from 'vitest';
import {
  CompositeKey,
  EntityFieldInfo,
  EntityInfo,
  UserInfo,
  type CompositeFilterDescriptor,
} from '@memberjunction/core';
import { MJUserViewEntityExtended } from '@memberjunction/core-entities';
import type { ExtendedCompositeFilterDescriptor } from '../filters/filter-pill.adapter.js';
import { ViewerQueryPlanner } from './viewer-query-planner.js';

function makeEntity(options?: {
  compositePk?: boolean;
  pkType?: string;
  deniedRead?: string[];
  hasBinary?: boolean;
}): EntityInfo {
  const pkFields = options?.compositePk
    ? [
        new EntityFieldInfo({ ID: 'PK1', Name: 'TenantID', Type: 'uniqueidentifier', IsPrimaryKey: true }),
        new EntityFieldInfo({ ID: 'PK2', Name: 'RecordID', Type: 'uniqueidentifier', IsPrimaryKey: true }),
      ]
    : [
        new EntityFieldInfo({
          ID: 'PK1',
          Name: 'ID',
          Type: options?.pkType ?? 'uniqueidentifier',
          SQLFullType: options?.pkType ?? 'uniqueidentifier',
          IsPrimaryKey: true,
        }),
      ];

  const fields = [
    ...pkFields,
    new EntityFieldInfo({ ID: 'F2', Name: 'Name', Type: 'nvarchar', IsNameField: true, DefaultInView: true }),
    new EntityFieldInfo({ ID: 'F3', Name: 'Status', Type: 'nvarchar', DefaultInView: true }),
    new EntityFieldInfo({ ID: 'F4', Name: 'Salary', Type: 'decimal', DefaultInView: true }),
    ...(options?.hasBinary
      ? [new EntityFieldInfo({ ID: 'F5', Name: 'Photo', Type: 'varbinary', SQLFullType: 'varbinary(max)' })]
      : []),
  ];

  const entity = new EntityInfo({
    ID: 'E-PLAN-1',
    Name: 'Contacts',
    BaseTable: 'Contact',
    BaseView: 'vwContacts',
  });
  Object.defineProperty(entity, 'Fields', { value: fields, configurable: true });
  const denied = new Set((options?.deniedRead ?? []).map((f) => f.toLowerCase()));
  entity.EnableFieldLevelSecurity = true;
  entity.GetDeniedReadFields = vi.fn(() => denied);
  return entity;
}

function makeFakeView(
  overrides: {
    ID?: string;
    Name?: string;
    WhereClause?: string;
    OrderByClause?: string;
    CustomWhereClause?: boolean;
    SmartFilterEnabled?: boolean;
    PropertiesObject?: MJUserViewEntityExtended['PropertiesObject'];
    FilterStateObject?: MJUserViewEntityExtended['FilterStateObject'];
    FilterState?: string;
    AlternateBaseView?: string | null;
  } = {}
): MJUserViewEntityExtended {
  const uvEntity = new EntityInfo({ ID: 'uv-ent', Name: 'MJ: User Views' });
  Object.defineProperty(uvEntity, 'Fields', {
    value: [
      new EntityFieldInfo({ ID: 'u1', Name: 'ID', Type: 'uniqueidentifier', IsPrimaryKey: true }),
      new EntityFieldInfo({ ID: 'u2', Name: 'Name', Type: 'nvarchar' }),
      new EntityFieldInfo({ ID: 'u3', Name: 'WhereClause', Type: 'nvarchar' }),
      new EntityFieldInfo({ ID: 'u4', Name: 'SortState', Type: 'nvarchar' }),
      new EntityFieldInfo({ ID: 'u5', Name: 'CustomWhereClause', Type: 'bit' }),
      new EntityFieldInfo({ ID: 'u6', Name: 'SmartFilterEnabled', Type: 'bit' }),
      new EntityFieldInfo({ ID: 'u7', Name: 'FilterState', Type: 'nvarchar' }),
      new EntityFieldInfo({ ID: 'u8', Name: 'Properties', Type: 'nvarchar' }),
      new EntityFieldInfo({ ID: 'u9', Name: 'DisplayState', Type: 'nvarchar' }),
    ],
    configurable: true,
  });
  const view = new MJUserViewEntityExtended(uvEntity);
  view.ID = overrides.ID ?? 'VIEW-100';
  view.Name = overrides.Name ?? 'Active Contacts';
  view.WhereClause = overrides.WhereClause ?? "Status = 'Active'";
  if (overrides.OrderByClause) {
    Object.defineProperty(view, 'OrderByClause', {
      value: overrides.OrderByClause,
      configurable: true,
    });
  }
  view.CustomWhereClause = overrides.CustomWhereClause ?? false;
  view.SmartFilterEnabled = overrides.SmartFilterEnabled ?? false;
  view.PropertiesObject = overrides.PropertiesObject ?? null;
  if (overrides.FilterState !== undefined) {
    view.FilterState = overrides.FilterState;
  } else {
    view.FilterStateObject = overrides.FilterStateObject ?? {
      logic: 'and',
      filters: [{ field: 'Status', operator: 'eq', value: 'Active' }],
    };
  }
  view.AlternateBaseView = overrides.AlternateBaseView ?? null;
  return view;
}

describe('ViewerQueryPlanner', () => {
  it('passes Filter as a CompositeFilterDescriptor object (never JSON.stringify, never ExtraFilter) for dynamic drafts', () => {
    const entity = makeEntity();
    const view = makeFakeView();
    const draftFilter: ExtendedCompositeFilterDescriptor = {
      logic: 'and',
      filters: [
        { field: 'Name', operator: 'contains', value: 'Ada' },
        { list: { listId: 'LIST-999' }, quantifier: 'any' },
        { field: '__mj_CreatedAt', operator: 'gte', value: { relative: 'last', amount: 30, unit: 'days' } },
      ],
    };

    const plan = ViewerQueryPlanner.Plan({
      EntityInfo: entity,
      ViewEntity: view,
      DraftFilter: draftFilter,
      HasDraftChanges: true,
      MaxRows: 50,
    });

    // Catch #2: drop ViewID & ViewEntity when !CustomWhereClause && !SmartFilterEnabled && !ViewHasProperties && HasDraftChanges
    expect(plan.DataParams.ViewID).toBeUndefined();
    expect(plan.DataParams.ViewEntity).toBeUndefined();
    expect(plan.DataParams.EntityName).toBe('Contacts');
    expect(typeof plan.DataParams.Filter).toBe('object');
    expect(plan.DataParams.Filter).toEqual(draftFilter);
    expect(plan.DataParams.ExtraFilter).toBeUndefined();
    expect(plan.WireFormat).toBe('columnar');
  });

  it('keeps ViewID, ViewEntity, and Properties when ViewHasProperties, CustomWhereClause, or SmartFilterEnabled is true and passes draft Filter additively', () => {
    const entity = makeEntity();
    const draftFilter: CompositeFilterDescriptor = {
      logic: 'and',
      filters: [{ field: 'Name', operator: 'startswith', value: 'A' }],
    };

    // 1. ViewHasProperties
    const propsView = makeFakeView({
      PropertiesObject: [
        { Name: 'Region', Type: 'string', AllowOverride: true, Target: { Field: 'Name', Operator: '=' } },
      ],
    });
    const propsPlan = ViewerQueryPlanner.Plan({
      EntityInfo: entity,
      ViewEntity: propsView,
      Properties: { Region: 'West' },
      DraftFilter: draftFilter,
      HasDraftChanges: true,
    });
    expect(propsPlan.DataParams.ViewID).toBe('VIEW-100');
    expect(propsPlan.DataParams.ViewEntity).toBe(propsView);
    expect(propsPlan.DataParams.Properties).toEqual({ Region: 'West' });
    expect(propsPlan.DataParams.Filter).toEqual(draftFilter);

    // 2. CustomWhereClause
    const customView = makeFakeView({ CustomWhereClause: true, WhereClause: '1 = 1' });
    const customPlan = ViewerQueryPlanner.Plan({
      EntityInfo: entity,
      ViewEntity: customView,
      DraftFilter: draftFilter,
      HasDraftChanges: true,
    });
    expect(customPlan.DataParams.ViewID).toBe('VIEW-100');
    expect(customPlan.DataParams.ViewEntity).toBe(customView);
    expect(customPlan.DataParams.Filter).toEqual(draftFilter);

    // 3. SmartFilterEnabled
    const smartView = makeFakeView({ SmartFilterEnabled: true });
    const smartPlan = ViewerQueryPlanner.Plan({
      EntityInfo: entity,
      ViewEntity: smartView,
      DraftFilter: draftFilter,
      HasDraftChanges: true,
      UserSearchString: 'ignored when smart filter active',
    });
    expect(smartPlan.DataParams.ViewID).toBe('VIEW-100');
    expect(smartPlan.DataParams.Filter).toEqual(draftFilter);
    expect(smartPlan.DataParams.UserSearchString).toBeUndefined();
  });

  it('runs saved views carrying PR #7481 runtime-compiled AST nodes via ViewID without legacy WhereClause fallback', () => {
    const entity = makeEntity();
    const viewWith7481 = makeFakeView({
      FilterState: JSON.stringify({
        logic: 'and',
        filters: [
          {
            related: { kind: 'forward', relatedEntity: 'Accounts', field: 'AccountID' },
            quantifier: 'any',
          },
        ],
      }),
    });

    const plan = ViewerQueryPlanner.Plan({
      EntityInfo: entity,
      ViewEntity: viewWith7481,
      HasDraftChanges: false,
    });

    expect(plan.DataParams.ViewID).toBe('VIEW-100');
    expect(plan.DataParams.ViewEntity).toBe(viewWith7481);
    expect(plan.DataParams.ExtraFilter).toBeUndefined();
  });

  it('omits FLS read-denied fields and binary fields from DataParams.Fields', () => {
    const entity = makeEntity({ deniedRead: ['Salary'], hasBinary: true });
    const user = new UserInfo({ ID: 'U1', Name: 'Reader', Email: 'reader@test.com' });

    const plan = ViewerQueryPlanner.Plan({
      EntityInfo: entity,
      User: user,
    });

    expect(plan.DataParams.Fields).toContain('Name');
    expect(plan.DataParams.Fields).toContain('Status');
    expect(plan.DataParams.Fields).not.toContain('Salary');
    expect(plan.DataParams.Fields).not.toContain('Photo');
    expect(plan.OmittedFields).toContain('Salary');
  });

  it('uses PK-only AfterKey keyset cursor when eligible and falls back to StartRow on non-PK sort or composite PK', () => {
    const singlePkEntity = makeEntity();
    const cursor = CompositeKey.FromID('00000000-0000-0000-0000-000000000001');

    // Eligible: single PK + PK OrderBy
    const keysetPlan = ViewerQueryPlanner.Plan({
      EntityInfo: singlePkEntity,
      AfterKey: cursor,
      OrderBy: 'ID ASC',
      MaxRows: 100,
    });
    expect(keysetPlan.PaginationMode).toBe('keyset');
    expect(keysetPlan.DataParams.AfterKey).toBe(cursor);
    expect(keysetPlan.DataParams.StartRow).toBeUndefined();

    // Fallback 1: non-PK OrderBy
    const nonPkSortPlan = ViewerQueryPlanner.Plan({
      EntityInfo: singlePkEntity,
      AfterKey: cursor,
      OrderBy: 'Name ASC',
      MaxRows: 100,
    });
    expect(nonPkSortPlan.PaginationMode).toBe('offset');
    expect(nonPkSortPlan.DataParams.AfterKey).toBeUndefined();
    expect(nonPkSortPlan.DataParams.StartRow).toBe(0);

    // Fallback 2: composite PK
    const compositeEntity = makeEntity({ compositePk: true });
    const compositePlan = ViewerQueryPlanner.Plan({
      EntityInfo: compositeEntity,
      AfterKey: cursor,
      MaxRows: 100,
    });
    expect(compositePlan.PaginationMode).toBe('offset');
    expect(compositePlan.DataParams.AfterKey).toBeUndefined();

    // Fallback 3: non-orderable PK type (varbinary) and multi-column OrderBy
    const binaryPkEntity = makeEntity({ pkType: 'varbinary' });
    expect(ViewerQueryPlanner.IsAfterKeyPaginationEligible(binaryPkEntity, 'ID ASC')).toBe(false);
    expect(ViewerQueryPlanner.IsAfterKeyPaginationEligible(singlePkEntity, 'ID ASC, Name ASC')).toBe(false);
  });

  it('memoizes total row count across page and sort changes and invalidates on filter changes', () => {
    const entity = makeEntity();
    const filter: CompositeFilterDescriptor = {
      logic: 'and',
      filters: [{ field: 'Status', operator: 'eq', value: 'Active' }],
    };

    const page1 = ViewerQueryPlanner.Plan({
      EntityInfo: entity,
      DraftFilter: filter,
      HasDraftChanges: true,
      StartRow: 0,
      MaxRows: 50,
    });
    expect(page1.CountParams).not.toBeNull();
    expect(page1.DataParams.SkipTotalRowCount).toBe(true);
    expect(page1.ReusedCachedCount).toBe(false);

    // Page 2 with different sort -> same CountFingerprint -> CountParams omitted!
    const page2 = ViewerQueryPlanner.Plan({
      EntityInfo: entity,
      DraftFilter: filter,
      HasDraftChanges: true,
      StartRow: 50,
      MaxRows: 50,
      OrderBy: 'Name DESC',
      PreviousCountFingerprint: page1.CountFingerprint,
      PreviousTotalRowCount: 240,
    });
    expect(page2.CountFingerprint).toBe(page1.CountFingerprint);
    expect(page2.CountParams).toBeNull();
    expect(page2.ReusedCachedCount).toBe(true);
    expect(page2.DataParams.SkipTotalRowCount).toBe(true);

    // Filter changes -> fingerprint invalidates -> CountParams emitted again
    const filtered = ViewerQueryPlanner.Plan({
      EntityInfo: entity,
      DraftFilter: { logic: 'and', filters: [{ field: 'Status', operator: 'eq', value: 'Closed' }] },
      HasDraftChanges: true,
      StartRow: 0,
      MaxRows: 50,
      PreviousCountFingerprint: page1.CountFingerprint,
      PreviousTotalRowCount: 240,
    });
    expect(filtered.CountFingerprint).not.toBe(page1.CountFingerprint);
    expect(filtered.CountParams).not.toBeNull();
    expect(filtered.ReusedCachedCount).toBe(false);
  });

  it('BuildAggregateParams propagates ViewID, ViewEntity, Properties, Filter, ExtraFilter, UserSearchString, and AlternateBaseView with MaxRows: 0', () => {
    const entity = makeEntity();
    const view = makeFakeView({
      PropertiesObject: [
        { Name: 'Region', Type: 'string', AllowOverride: true, Target: { Field: 'Name', Operator: '=' } },
      ],
    });
    const filter: CompositeFilterDescriptor = {
      logic: 'and',
      filters: [{ field: 'Salary', operator: 'gt', value: 50000 }],
    };

    const aggParams = ViewerQueryPlanner.BuildAggregateParams({
      EntityInfo: entity,
      ViewEntity: view,
      Properties: { Region: 'EMEA' },
      AlternateBaseView: 'ActiveContacts',
      Filter: filter,
      ExtraFilter: '1 = 1',
      UserSearchString: 'smith',
      HasDraftChanges: true,
      Aggregates: [{ expression: 'SUM(Salary)', alias: 'TotalSalary' }],
    });

    expect(aggParams).toMatchObject({
      EntityName: 'Contacts',
      ViewID: 'VIEW-100',
      ViewEntity: view,
      Properties: { Region: 'EMEA' },
      AlternateBaseView: 'ActiveContacts',
      Filter: filter,
      ExtraFilter: '1 = 1',
      UserSearchString: 'smith',
      MaxRows: 0,
      SkipTotalRowCount: true,
      Aggregates: [{ expression: 'SUM(Salary)', alias: 'TotalSalary' }],
    });
  });

  it('ANDs additive ExtraFilter onto saved view.WhereClause instead of replacing it (F3)', () => {
    const entity = makeEntity();
    const view = makeFakeView({ WhereClause: "Status = 'Active'" });

    const cleanPlan = ViewerQueryPlanner.Plan({
      EntityInfo: entity,
      ViewEntity: view,
      ExtraFilter: 'Salary > 1000',
    });
    expect(cleanPlan.DataParams.ViewID).toBeUndefined();
    expect(cleanPlan.DataParams.ExtraFilter).toBe("(Status = 'Active') AND (Salary > 1000)");

    // Legacy SQL-only saved view (empty FilterState) with HasDraftChanges: true and no DraftFilter
    // still preserves view.WhereClause additively when ReplaceViewWhereClause is not true.
    const legacySqlView = makeFakeView({
      WhereClause: "Status = 'Open'",
      FilterState: '',
    });
    const legacyPlan = ViewerQueryPlanner.Plan({
      EntityInfo: entity,
      ViewEntity: legacySqlView,
      ExtraFilter: 'Salary > 50000',
      HasDraftChanges: true,
    });
    expect(legacyPlan.DataParams.ExtraFilter).toBe("(Status = 'Open') AND (Salary > 50000)");
  });

  it('drops ViewID and saved WhereClause when ReplaceViewWhereClause is true on Smart Filter or Custom SQL views (F5)', () => {
    const entity = makeEntity();
    const smartView = makeFakeView({
      SmartFilterEnabled: true,
      WhereClause: "Status = 'Active'",
    });
    const customView = makeFakeView({
      CustomWhereClause: true,
      WhereClause: "Status = 'Enterprise'",
    });

    // Clearing Smart Filter runs unfiltered and re-enables UserSearchString
    const clearedSmart = ViewerQueryPlanner.Plan({
      EntityInfo: entity,
      ViewEntity: smartView,
      ExtraFilter: '',
      ReplaceViewWhereClause: true,
      UserSearchString: 'ada',
    });
    expect(clearedSmart.DataParams.ViewID).toBeUndefined();
    expect(clearedSmart.DataParams.ViewEntity).toBeUndefined();
    expect(clearedSmart.DataParams.ExtraFilter).toBeUndefined();
    expect(clearedSmart.DataParams.UserSearchString).toBe('ada');

    // Switching Custom SQL view to Rule-Builder pills drops ViewID and applies only DraftFilter
    const ruleFilter: CompositeFilterDescriptor = {
      logic: 'and',
      filters: [{ field: 'Name', operator: 'startswith', value: 'A' }],
    };
    const ruleReplaced = ViewerQueryPlanner.Plan({
      EntityInfo: entity,
      ViewEntity: customView,
      DraftFilter: ruleFilter,
      ReplaceViewWhereClause: true,
    });
    expect(ruleReplaced.DataParams.ViewID).toBeUndefined();
    expect(ruleReplaced.DataParams.ViewEntity).toBeUndefined();
    expect(ruleReplaced.DataParams.Filter).toEqual(ruleFilter);
    expect(ruleReplaced.DataParams.ExtraFilter).toBeUndefined();

    // BuildAggregateParams honors ReplaceViewWhereClause on Smart Filter views
    const aggReplaced = ViewerQueryPlanner.BuildAggregateParams({
      EntityInfo: entity,
      ViewEntity: smartView,
      Filter: ruleFilter,
      ReplaceViewWhereClause: true,
      Aggregates: [{ expression: 'SUM(Salary)', alias: 'TotalSalary' }],
    });
    expect(aggReplaced.ViewID).toBeUndefined();
    expect(aggReplaced.Filter).toEqual(ruleFilter);
    expect(aggReplaced.ExtraFilter).toBeUndefined();
  });

  it('narrows DataParams.Fields strictly when ExplicitFields is supplied without expanding DefaultInView columns', () => {
    const entity = makeEntity({ deniedRead: ['Salary'], hasBinary: true });
    const user = new UserInfo({ ID: 'U1', Name: 'Reader', Email: 'reader@test.com' });

    const plan = ViewerQueryPlanner.Plan({
      EntityInfo: entity,
      User: user,
      ExplicitFields: ['Status', 'Salary', 'Photo', 'NonExistent'],
    });

    // Strictly PK + valid non-denied non-binary explicit fields (Name is DefaultInView but NOT requested!)
    expect(plan.DataParams.Fields).toEqual(['ID', 'Status']);
    expect(plan.DataParams.Fields).not.toContain('Name');
    expect(plan.OmittedFields).toEqual(expect.arrayContaining(['Salary', 'Photo']));
  });
});
