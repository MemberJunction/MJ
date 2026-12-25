import { afterEach, describe, expect, it, vi } from 'vitest';
import type { EntityFieldInfo, EntityInfo, EntityRelationshipInfo, IMetadataProvider, QueryInfo, UserInfo } from '@memberjunction/core';
import { QueryEngine, UserInfoEngine, type MJQueryEntityExtended } from '@memberjunction/core-entities';
import type {
  DisplayRecord,
  GridDetailRelatedQueryPanelConfig,
  GridDetailRelatedViewPanelConfig,
} from '@memberjunction/display-core';
import { MJGlobal } from '@memberjunction/global';
import {
  AnalyzeDatasetGrain,
  BaseFormDetailContributionDriver,
  CompileQueryBindings,
  CompileViewFilterBindings,
  DiscoverDrilldownTargets,
  ResolveAccessibleQueryDetailConfig,
  FORM_DETAIL_CONTRIBUTION_DRIVER_KEY,
  GetIncludeNonApprovedDrilldownQueries,
  INCLUDE_NON_APPROVED_DRILLDOWN_QUERIES_KEY,
  SetIncludeNonApprovedDrilldownQueries,
  type IMJDatasetSchema,
  type TargetQueryParameterMeta,
} from '../index.js';

function makeUser(): UserInfo {
  return { ID: 'user-1', Name: 'Amith', UserRoles: [] } as unknown as UserInfo;
}

function makeEntityInfo(
  id: string,
  name: string,
  fields: Array<Partial<EntityFieldInfo>>,
  relatedEntities: Array<Partial<EntityRelationshipInfo>> = [],
): EntityInfo {
  const fullFields = fields as EntityFieldInfo[];
  const pks = fullFields.filter((f) => f.IsPrimaryKey);
  return {
    ID: id,
    Name: name,
    DisplayName: name,
    DisplayNameOrName: name,
    BaseView: `vw${name.replace(/[^a-zA-Z0-9]/g, '')}`,
    SchemaName: 'dbo',
    Fields: fullFields,
    PrimaryKeys: pks,
    FirstPrimaryKey: pks[0],
    RelatedEntities: relatedEntities as EntityRelationshipInfo[],
    GetUserPermisions: () => ({ CanRead: true, CanCreate: false, CanUpdate: false, CanDelete: false }),
  } as unknown as EntityInfo;
}

function makeMockProvider(entities: EntityInfo[], queries: QueryInfo[] = []): IMetadataProvider {
  const byLower = new Map(entities.map((e) => [e.Name.toLowerCase(), e]));
  return {
    Entities: entities,
    Queries: queries,
    CurrentUser: makeUser(),
    EntityByName: (name: string) => byLower.get(name.trim().toLowerCase()),
  } as unknown as IMetadataProvider;
}

describe('L2 View <-> Query Interoperability (viewing-core)', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  describe('AnalyzeDatasetGrain (G1a, G1b, G2, G3)', () => {
    it('classifies Entity Views as G1a single-entity with entity-pk identity', () => {
      const peopleEntity = makeEntityInfo('ent-people', 'People', [
        { Name: 'ID', IsPrimaryKey: true },
        { Name: 'Name' },
      ]);
      const schema: IMJDatasetSchema = {
        Name: 'People',
        SourceKind: 'entity',
        EntityInfo: peopleEntity,
        KeyFields: ['ID'],
        Fields: [
          { Name: 'ID', DisplayName: 'ID', DataType: 'uuid', IsKey: true, MJ: { SourceEntityName: 'People', SourceEntityID: 'ent-people' } },
          { Name: 'Name', DisplayName: 'Name', DataType: 'string', MJ: { SourceEntityName: 'People', SourceEntityID: 'ent-people' } },
        ],
      };
      const result = AnalyzeDatasetGrain(schema);
      expect(result.Grain).toBe('single-entity');
      expect(result.IdentityStrategy).toBe('entity-pk');
      expect(result.Anchors).toHaveLength(1);
      expect(result.Anchors[0]).toMatchObject({ EntityName: 'People', KeyField: 'ID', Kind: 'primary-key' });
    });

    it('classifies Entity-Keyed GROUP BY Query (Course Enrollment Summary) as G1a single-entity', () => {
      const schema: IMJDatasetSchema = {
        Name: 'Course Enrollment Summary',
        SourceKind: 'query',
        KeyFields: ['CourseID'],
        Fields: [
          { Name: 'CourseID', DisplayName: 'Course ID', DataType: 'uuid', IsKey: true, MJ: { SourceEntityName: 'Courses', SourceEntityID: 'ent-courses', IsSummary: false, IsComputed: false } },
          { Name: 'CourseName', DisplayName: 'Course Name', DataType: 'string', MJ: { SourceEntityName: 'Courses', SourceEntityID: 'ent-courses', SourceFieldName: 'Name' } },
          { Name: 'Enrollments', DisplayName: 'Enrollments', DataType: 'number', IsAggregate: true, MJ: { IsSummary: true } },
        ],
      };
      const rows: DisplayRecord[] = [
        { CourseID: 'c-1', CourseName: 'Cheese 101', Enrollments: 42 },
        { CourseID: 'c-2', CourseName: 'Affineur Pro', Enrollments: 19 },
      ];
      const result = AnalyzeDatasetGrain(schema, rows);
      expect(result.Grain).toBe('single-entity');
      expect(result.IdentityStrategy).toBe('query-unique-pk');
      expect(result.SummaryFieldNames).toEqual(['Enrollments']);
      expect(result.Anchors[0]).toMatchObject({ EntityName: 'Courses', KeyField: 'CourseID', IsUniquePerRow: true });
    });

    it('classifies Multi-Entity Join Query as G1b multi-entity-join with multiple anchors and content-hash identity', () => {
      const schema: IMJDatasetSchema = {
        Name: 'Order and Captured Payment Summary',
        SourceKind: 'query',
        KeyFields: ['OrderHeaderID'],
        Fields: [
          { Name: 'OrderHeaderID', DisplayName: 'Order ID', DataType: 'uuid', IsKey: true, MJ: { SourceEntityName: 'Orders', SourceEntityID: 'ent-orders' } },
          { Name: 'PersonID', DisplayName: 'Person ID', DataType: 'uuid', MJ: { RelatedEntityName: 'People', RelatedEntityID: 'ent-people' } },
          { Name: 'PaymentAmount', DisplayName: 'Payment Amount', DataType: 'number', MJ: { IsSummary: false } },
        ],
      };
      const rows: DisplayRecord[] = [
        { OrderHeaderID: 'o-1', PersonID: 'p-1', PaymentAmount: 50 },
        { OrderHeaderID: 'o-1', PersonID: 'p-1', PaymentAmount: 75 },
      ];
      const result = AnalyzeDatasetGrain(schema, rows);
      expect(result.Grain).toBe('multi-entity-join');
      expect(result.IdentityStrategy).toBe('content-hash');
      expect(result.Anchors.map((a) => a.EntityName)).toEqual(['Orders', 'People']);
    });

    it('classifies Time-Bucket Aggregation Query as G2 dimension-aggregation with DetectedDateBucket', () => {
      const schema: IMJDatasetSchema = {
        Name: 'Monthly Revenue and Order Summary',
        SourceKind: 'query',
        KeyFields: [],
        Fields: [
          { Name: 'OrderMonth', DisplayName: 'Order Month', DataType: 'string', MJ: { SourceEntityName: 'Orders', SourceEntityID: 'ent-orders', SourceFieldName: 'OrderDate', IsSummary: false } },
          { Name: 'TotalRevenue', DisplayName: 'Total Revenue', DataType: 'number', IsAggregate: true, MJ: { IsSummary: true } },
        ],
      };
      const rows: DisplayRecord[] = [
        { OrderMonth: '2025-10', TotalRevenue: 45000 },
        { OrderMonth: '2025-11', TotalRevenue: 52000 },
      ];
      const result = AnalyzeDatasetGrain(schema, rows);
      expect(result.Grain).toBe('dimension-aggregation');
      expect(result.Dimensions[0]).toMatchObject({ FieldName: 'OrderMonth', DetectedDateBucket: 'month', Provenance: 'date-bucket-range' });
    });

    it('classifies pure computed/opaque projection as G3 computed-projection', () => {
      const schema: IMJDatasetSchema = {
        Name: 'Risk Band Projection',
        SourceKind: 'query',
        KeyFields: [],
        Fields: [
          { Name: 'RiskTier', DisplayName: 'Risk Tier', DataType: 'string', MJ: { IsComputed: true } },
          { Name: 'ScoreBand', DisplayName: 'Score Band', DataType: 'string', MJ: { IsComputed: true } },
        ],
      };
      const result = AnalyzeDatasetGrain(schema);
      expect(result.Grain).toBe('computed-projection');
    });
  });

  describe('DiscoverDrilldownTargets & UserInfoEngine Draft/Pending Opt-In', () => {
    it('defaults to Approved queries only, persists opt-in via UserInfoEngine (zero localStorage), respects UserCanRun, and suggests parent-param pass-through', async () => {
      const store = new Map<string, string>();
      const mockUserEngine = Object.create(UserInfoEngine.prototype) as UserInfoEngine;
      mockUserEngine.GetSetting = vi.fn((k: string) => store.get(k));
      mockUserEngine.SetSetting = vi.fn(async (k: string, v: string) => {
        store.set(k, v);
        return true;
      });
      vi.spyOn(UserInfoEngine, 'Instance', 'get').mockReturnValue(mockUserEngine);

      const ordersEntity = makeEntityInfo('ent-orders', 'Orders', [
        { Name: 'ID', IsPrimaryKey: true },
        { Name: 'OrderDate' },
        { Name: 'PersonID', RelatedEntity: 'People', RelatedEntityID: 'ent-people' },
      ]);
      const peopleEntity = makeEntityInfo('ent-people', 'People', [
        { Name: 'ID', IsPrimaryKey: true },
        { Name: 'Name' },
      ]);

      const approvedQuery = {
        ID: 'q-approved',
        Name: 'Cohort Category Breakdown',
        Status: 'Approved',
        Category: 'Analytics',
        ViewTypeID: 'Chart',
        DisplayState: null,
        QueryParameters: [
          { Name: 'CohortYear', Type: 'number', IsRequired: true, IsServerSet: false },
          { Name: 'Region', Type: 'string', IsRequired: false, IsServerSet: false },
          { Name: 'TenantID', Type: 'string', IsRequired: true, IsServerSet: true },
        ],
        QueryEntities: [{ EntityID: 'ent-orders' }],
        UserCanRun: () => ({ canRun: true, deniedEntities: [] }),
      } as unknown as MJQueryEntityExtended;

      const draftQuery = {
        ID: 'q-draft',
        Name: 'Draft Cohort Ledger',
        Status: 'Pending',
        Category: 'Analytics',
        ViewTypeID: 'Grid',
        DisplayState: null,
        QueryParameters: [
          { Name: 'CohortYear', Type: 'number', IsRequired: true, IsServerSet: false },
        ],
        QueryEntities: [{ EntityID: 'ent-orders' }],
        UserCanRun: () => ({ canRun: true, deniedEntities: [] }),
      } as unknown as MJQueryEntityExtended;

      const deniedQuery = {
        ID: 'q-denied',
        Name: 'Restricted Payroll',
        Status: 'Approved',
        Category: 'HR',
        ViewTypeID: 'Grid',
        DisplayState: null,
        QueryParameters: [{ Name: 'CohortYear', Type: 'number', IsRequired: true, IsServerSet: false }],
        QueryEntities: [],
        UserCanRun: () => ({ canRun: false, deniedEntities: ['Payroll'] }),
      } as unknown as MJQueryEntityExtended;

      const provider = makeMockProvider([peopleEntity, ordersEntity]);
      const mockQueryEngine = Object.create(QueryEngine.prototype) as QueryEngine;
      Object.defineProperty(mockQueryEngine, 'Loaded', { get: () => true });
      Object.defineProperty(mockQueryEngine, 'Queries', { get: () => [approvedQuery, draftQuery, deniedQuery] });
      Object.defineProperty(mockQueryEngine, 'ProviderToUse', { get: () => provider });
      vi.spyOn(QueryEngine, 'Instance', 'get').mockReturnValue(mockQueryEngine);

      const sourceSchema: IMJDatasetSchema = {
        Name: 'Member LTV by Cohort Year',
        SourceKind: 'query',
        KeyFields: [],
        Fields: [
          { Name: 'CohortYear', DisplayName: 'Cohort Year', DataType: 'number', MJ: { SourceEntityName: 'Orders', SourceEntityID: 'ent-orders', SourceFieldName: 'OrderDate' } },
          { Name: 'LTV', DisplayName: 'LTV', DataType: 'number', IsAggregate: true, MJ: { IsSummary: true } },
        ],
      };

      expect(GetIncludeNonApprovedDrilldownQueries()).toBe(false);
      const defaultRes = await DiscoverDrilldownTargets(sourceSchema, provider, provider.CurrentUser, {
        ParentQueryParameters: [{ Name: 'Region', Type: 'string' }],
      });
      // Only Approved + runnable query appears; Pending & Denied are filtered out; IsServerSet TenantID is excluded!
      expect(defaultRes.AccessibleQueries.map((q) => q.QueryID)).toEqual(['q-approved']);
      expect(defaultRes.AccessibleQueries[0]!.Parameters.map((p) => p.Name)).toEqual(['CohortYear', 'Region']);
      expect(defaultRes.RelatedQueries[0]!.SuggestedBindings).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ parameterName: 'CohortYear', source: 'row-field', parentField: 'CohortYear' }),
          expect.objectContaining({ parameterName: 'Region', source: 'parent-param', parentParam: 'Region' }),
        ]),
      );

      // Opt-in via UserInfoEngine preference -> Draft/Pending queries now appear!
      await SetIncludeNonApprovedDrilldownQueries(true);
      expect(mockUserEngine.SetSetting).toHaveBeenCalledWith(INCLUDE_NON_APPROVED_DRILLDOWN_QUERIES_KEY, 'true');
      expect(GetIncludeNonApprovedDrilldownQueries()).toBe(true);

      const withDrafts = await DiscoverDrilldownTargets(sourceSchema, provider, provider.CurrentUser, {
        ParentQueryParameters: [{ Name: 'Region', Type: 'string' }],
      });
      expect(withDrafts.AccessibleQueries.map((q) => q.QueryID).sort()).toEqual(['q-approved', 'q-draft']);
    });

    it('discovers Form Contributions with explicit entityAnchor for Query rows', async () => {
      const peopleEntity = makeEntityInfo('ent-people', 'People', [{ Name: 'ID', IsPrimaryKey: true }]);
      const provider = makeMockProvider([peopleEntity]);

      const mockDriver = {
        ListContributionsForEntity: vi.fn().mockResolvedValue([
          {
            ContributionKey: 'PersonMembershipPanel',
            RegistrationKey: 'PersonMembershipPanel',
            Source: 'class',
            Title: 'Memberships',
            Icon: 'fa-solid fa-id-badge',
            Slot: 'main',
            CategoryBadge: 'BizApps Panel',
            DetailEligible: true,
            IsWildcard: false,
          },
        ]),
      };
      vi.spyOn(MJGlobal.Instance.ClassFactory, 'CreateInstance').mockImplementation((baseClass, key) => {
        if (baseClass === BaseFormDetailContributionDriver && key === FORM_DETAIL_CONTRIBUTION_DRIVER_KEY) {
          return mockDriver as unknown as BaseFormDetailContributionDriver;
        }
        return null;
      });

      const querySchema: IMJDatasetSchema = {
        Name: 'Member Engagement Score Summary',
        SourceKind: 'query',
        KeyFields: ['CanonicalPersonID'],
        Fields: [
          { Name: 'CanonicalPersonID', DisplayName: 'Person', DataType: 'uuid', IsKey: true, MJ: { SourceEntityName: 'People', SourceEntityID: 'ent-people' } },
          { Name: 'EngagementScore', DisplayName: 'Score', DataType: 'number', IsAggregate: true, MJ: { IsSummary: true } },
        ],
      };

      const res = await DiscoverDrilldownTargets(querySchema, provider, provider.CurrentUser);
      expect(res.FormContributions).toHaveLength(1);
      expect(res.FormContributions[0]!.SuggestedPanel.entityAnchor).toEqual({
        entityName: 'People',
        keyField: 'CanonicalPersonID',
      });
    });
  });

  describe('CompileQueryBindings', () => {
    const targetParams: TargetQueryParameterMeta[] = [
      { Name: 'StartDate', Type: 'date', IsRequired: true },
      { Name: 'EndDate', Type: 'date', IsRequired: true },
      { Name: 'EndDateInclusive', Type: 'date', IsRequired: false },
      { Name: 'Region', Type: 'string', IsRequired: false },
      { Name: 'Statuses', Type: 'array', IsRequired: false },
      { Name: 'YearNum', Type: 'number', IsRequired: false },
      { Name: 'ServerTenantID', Type: 'string', IsRequired: false, IsServerSet: true },
    ];

    it('compiles row-field, parent-param, static, and date-bucket transforms cleanly', () => {
      const panel: GridDetailRelatedQueryPanelConfig = {
        id: 'rq-monthly',
        type: 'related-query',
        queryId: 'q-lines',
        parameterBindings: [
          { parameterName: 'StartDate', source: 'row-field', parentField: 'OrderMonth', transform: 'date-bucket-start' },
          { parameterName: 'EndDate', source: 'row-field', parentField: 'OrderMonth', transform: 'date-bucket-end-exclusive' },
          { parameterName: 'EndDateInclusive', source: 'row-field', parentField: 'OrderMonth', transform: 'date-bucket-end-inclusive' },
          { parameterName: 'Region', source: 'parent-param', parentParam: 'Region' },
          { parameterName: 'Statuses', source: 'static', staticValue: 'Confirmed', transform: 'as-array' },
          { parameterName: 'YearNum', source: 'row-field', parentField: 'OrderMonth', transform: 'as-year' },
        ],
      };
      const compiled = CompileQueryBindings(panel, { OrderMonth: '2025-10' }, targetParams, {
        ParentQueryParameters: { Region: 'Midwest' },
      });
      expect(compiled.Ok).toBe(true);
      if (compiled.Ok) {
        expect(compiled.Parameters).toEqual({
          StartDate: '2025-10-01',
          EndDate: '2025-11-01',
          EndDateInclusive: '2025-10-31',
          Region: 'Midwest',
          Statuses: ['Confirmed'],
          YearNum: 2025,
        });
        expect(compiled.BindingFingerprint).toMatch(/^[0-9a-f]{16}$/);
      }
    });

    it('strictly refuses IsServerSet parameters and FLS-denied fields, and returns missing-key on empty required param', () => {
      const serverSetPanel: GridDetailRelatedQueryPanelConfig = {
        id: 'rq-bad',
        type: 'related-query',
        queryId: 'q-1',
        parameterBindings: [
          { parameterName: 'ServerTenantID', source: 'static', staticValue: 'hacked' },
        ],
      };
      const r1 = CompileQueryBindings(serverSetPanel, {}, targetParams);
      expect(r1.Ok).toBe(false);
      if (!r1.Ok) expect(r1.Reason).toBe('invalid-config');

      const flsPanel: GridDetailRelatedQueryPanelConfig = {
        id: 'rq-fls',
        type: 'related-query',
        queryId: 'q-1',
        parameterBindings: [
          { parameterName: 'StartDate', source: 'row-field', parentField: 'RestrictedDate' },
          { parameterName: 'EndDate', source: 'static', staticValue: '2025-11-01' },
        ],
      };
      const r2 = CompileQueryBindings(flsPanel, { RestrictedDate: '2025-10-01' }, targetParams, {
        DeniedFieldNames: new Set(['RestrictedDate']),
      });
      expect(r2.Ok).toBe(false);
      if (!r2.Ok) expect(r2.Reason).toBe('fls-denied');

      const missingPanel: GridDetailRelatedQueryPanelConfig = {
        id: 'rq-miss',
        type: 'related-query',
        queryId: 'q-1',
        parameterBindings: [
          { parameterName: 'StartDate', source: 'row-field', parentField: 'OrderMonth', required: true },
          { parameterName: 'EndDate', source: 'static', staticValue: '2025-11-01' },
        ],
      };
      const r3 = CompileQueryBindings(missingPanel, { OrderMonth: null }, targetParams);
      expect(r3.Ok).toBe(false);
      if (!r3.Ok) expect(r3.Reason).toBe('missing-key');
    });
  });

  describe('CompileViewFilterBindings', () => {
    it('compiles generalized filterBindings into dual-dialect PlatformSQL with InstanceCode composition', () => {
      const panel: GridDetailRelatedViewPanelConfig = {
        id: 'rv-orders',
        type: 'related-view',
        relatedEntityName: 'Orders',
        foreignKeyField: '',
        filterBindings: [
          { targetField: 'OrderDate', op: 'date-bucket', source: 'row-field', parentField: 'OrderMonth' },
          { targetField: 'Segment', op: 'eq', source: 'row-field', parentField: 'Segment', matchNullAsIsNull: true },
        ],
      };
      const res = CompileViewFilterBindings(
        panel,
        { OrderMonth: '2025-10', Segment: null },
        { InstanceCode: 'PROD-US' },
      );
      expect(res.Ok).toBe(true);
      if (res.Ok) {
        expect(res.Filter.sqlserver).toContain("([OrderDate] >= '2025-10-01' AND [OrderDate] < '2025-11-01')");
        expect(res.Filter.sqlserver).toContain('[Segment] IS NULL');
        expect(res.Filter.sqlserver).toContain("[__mj_integration_InstanceCode] = 'PROD-US'");
        expect(res.Filter.postgresql).toContain('("OrderDate" >= \'2025-10-01\' AND "OrderDate" < \'2025-11-01\')');
        expect(res.Filter.postgresql).toContain('"Segment" IS NULL');
        expect(res.Filter.postgresql).toContain('"__mj_integration_InstanceCode" = \'PROD-US\'');
      }
    });
  });

  it('M1: ResolveAccessibleQueryDetailConfig enforces Approved status at runtime unless user opts in', async () => {
    const provider = {
      CurrentUser: { ID: 'u-1', Name: 'Viewer', UserRoles: [] },
      Entities: [],
      Queries: [
        {
          ID: 'q-pending-rt',
          Name: 'Draft Revenue',
          Status: 'Pending',
          Parameters: [],
          Fields: [],
          Entities: [],
          UserCanRun: () => true,
        },
      ],
      EntityByName: () => undefined,
    } as unknown as IMetadataProvider;

    let blockedReason: string | null = null;
    const blocked = await ResolveAccessibleQueryDetailConfig('q-pending-rt', provider, provider.CurrentUser, {
      IncludeNonApprovedQueries: false,
      OnBlocked: (r) => {
        blockedReason = r;
      },
    });
    expect(blocked).toBeNull();
    expect(blockedReason).toBe('not-approved');

    const allowed = await ResolveAccessibleQueryDetailConfig('q-pending-rt', provider, provider.CurrentUser, {
      IncludeNonApprovedQueries: true,
    });
    expect(allowed?.QueryID).toBe('q-pending-rt');
  });

  it('M2: CompileQueryBindings strictly refuses undeclared parameter names and empty target metadata', () => {
    const panel: GridDetailRelatedQueryPanelConfig = {
      id: 'rq-undeclared',
      type: 'related-query',
      queryId: 'q-1',
      parameterBindings: [{ parameterName: 'TenantID', source: 'row-field', parentField: 'ID' }],
    };
    const emptyMetaRes = CompileQueryBindings(panel, { ID: '123' }, []);
    expect(emptyMetaRes.Ok).toBe(false);
    if (!emptyMetaRes.Ok) expect(emptyMetaRes.Reason).toBe('invalid-config');

    const staticUndeclared = CompileQueryBindings(
      { id: 'rq-static', type: 'related-query', queryId: 'q-1', parameterBindings: [], staticParameters: { SecretParam: 'x' } },
      { ID: '123' },
      [{ Name: 'Region', Type: 'string', IsRequired: false, IsServerSet: false }],
    );
    expect(staticUndeclared.Ok).toBe(false);
    if (!staticUndeclared.Ok) expect(staticUndeclared.Reason).toBe('invalid-config');
  });

  it('rejects non-existent targetField in CompileViewFilterBindings when RelatedEntity metadata is supplied', () => {
    const relatedEntity = {
      ID: 'ent-orders',
      Name: 'Orders',
      Fields: [{ Name: 'OrderDate' }, { Name: 'Region' }],
    } as unknown as EntityInfo;
    const res = CompileViewFilterBindings(
      {
        id: 'rv-bad-col',
        type: 'related-view',
        relatedEntityName: 'Orders',
        filterBindings: [{ targetField: 'NonExistentCol', source: 'row-field', parentField: 'Region', op: 'eq' }],
      },
      { Region: 'Midwest' },
      { RelatedEntity: relatedEntity },
    );
    expect(res.Ok).toBe(false);
    if (!res.Ok) expect(res.Reason).toBe('invalid-config');
  });

});
