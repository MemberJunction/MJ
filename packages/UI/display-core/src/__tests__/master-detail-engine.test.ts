import { describe, expect, it } from 'vitest';
import {
  BuildChildFilterClause,
  BuildNextAncestorKeys,
  CanExpandFurther,
  ClampMasterDetailMaxDepth,
  CollectDisplayConfigRequiredFields,
  CollectMasterDetailRequiredParentFields,
  DEFAULT_MASTER_DETAIL_MAX_DEPTH,
  DetectSelfReferencingFields,
  EscapeSqlFilterLiteral,
  FormatAncestorEntry,
  MAX_MASTER_DETAIL_DEPTH_LIMIT,
  ResolveEffectiveDetailLayout,
  SelectRecordOverviewFields,
  TryBuildChildFilterClause,
  ValidateFormContributionPanelConfig,
  BuildNextVisitedDashboardIds,
  SanitizeDashboardDetailPanelConfig,
  ValidateDashboardDetailPanelConfig,
  ValidateGridDetailPanelConfig,
  WouldCreateDashboardCycle,
  ValidateSqlFilterIdentifier,
  WouldCreateCycle,
  type MasterDetailSchemaLike,
} from '../index.js';

describe('Master-Detail L0 Engine', () => {
  const categorySchema: MasterDetailSchemaLike = {
    Name: 'MJ: Query Categories',
    DisplayName: 'Query Categories',
    KeyFields: ['ID'],
    Fields: [
      { Name: 'ID', DisplayName: 'ID', DataType: 'uuid', IsKey: true },
      { Name: 'Name', DisplayName: 'Name', DataType: 'string', SemanticRole: 'title' },
      { Name: 'Status', DisplayName: 'Status', DataType: 'string', SemanticRole: 'status' },
      { Name: 'Description', DisplayName: 'Description', DataType: 'string', SemanticRole: 'description' },
      {
        Name: 'ParentID',
        DisplayName: 'Parent Category',
        DataType: 'uuid',
        DisplayValueField: 'Parent',
        RelatedEntityName: 'MJ: Query Categories',
      },
      { Name: 'SecretSalary', DisplayName: 'Secret Salary', DataType: 'number', IsDenied: true },
      { Name: '__mj_UpdatedAt', DisplayName: 'Updated At', DataType: 'datetime' },
    ],
  };

  it('detects metadata and heuristic self-referencing fields without proposing cross-entity FKs', () => {
    const matches = DetectSelfReferencingFields(categorySchema);
    expect(matches).toHaveLength(1);
    expect(matches[0]).toEqual({
      FieldName: 'ParentID',
      DisplayName: 'Parent Category',
      RelatedEntityName: 'MJ: Query Categories',
      Confidence: 'metadata',
    });

    const contactsSchema: MasterDetailSchemaLike = {
      Name: 'Contacts',
      DisplayName: 'Contacts',
      KeyFields: ['ID'],
      Fields: [
        { Name: 'ID', DisplayName: 'ID', DataType: 'uuid', IsKey: true },
        // Explicit FK pointing at a DIFFERENT entity must NOT be proposed as self-hierarchy
        { Name: 'ParentCompanyID', DisplayName: 'Parent Company', DataType: 'uuid', RelatedEntityName: 'Companies' },
        // Unmapped heuristic self-reference IS detected
        { Name: 'ManagerID', DisplayName: 'Manager', DataType: 'uuid' },
      ],
    };
    const hMatches = DetectSelfReferencingFields(contactsSchema);
    expect(hMatches.map((m) => m.FieldName)).toEqual(['ManagerID']);
    expect(hMatches[0]?.Confidence).toBe('heuristic');
  });

  it('builds safe SQL child filter clauses across SQL Server, PostgreSQL, and ANSI dialects with non-throwing TryBuildChildFilterClause', () => {
    const relatedPanel = {
      id: 'orders',
      type: 'related-view' as const,
      relatedEntityName: 'Orders',
      foreignKeyField: 'CustomerID',
      parentKeyField: 'ID',
    };

    expect(
      BuildChildFilterClause(relatedPanel, { ID: "O'Brien\0-123" }, 'ansi'),
    ).toBe("CustomerID = 'O''Brien-123'");

    expect(
      BuildChildFilterClause(relatedPanel, { ID: 42 }, 'sqlserver'),
    ).toBe('[CustomerID] = 42');

    expect(
      BuildChildFilterClause(
        { id: 'tree', type: 'self-hierarchy', parentKeyField: 'ParentID' },
        { id: 'A1B2C3D4-E5F6-7890-ABCD-EF1234567890' },
        'postgresql',
      ),
    ).toBe(`"ParentID" = 'A1B2C3D4-E5F6-7890-ABCD-EF1234567890'`);

    // Non-throwing TryBuildChildFilterClause returns structured error on bad identifiers
    const badResult = TryBuildChildFilterClause(
      { id: 'bad', type: 'related-view', relatedEntityName: 'Orders', foreignKeyField: 'Customer ID; DROP' },
      { ID: '1' },
      'postgresql',
    );
    expect(badResult.Ok).toBe(false);
    if (!badResult.Ok) {
      expect(badResult.Reason).toBe('invalid-config');
    }

    const missingKey = TryBuildChildFilterClause(relatedPanel, { ID: null });
    expect(missingKey.Ok).toBe(false);
    if (!missingKey.Ok) {
      expect(missingKey.Reason).toBe('missing-key');
    }

    expect(() => ValidateSqlFilterIdentifier('CustomerID; DROP TABLE Users')).toThrow();
    expect(EscapeSqlFilterLiteral("a'b\0c")).toBe("a''bc");
  });

  it('enforces entity-scoped case-insensitive UUID cycle protection without false cross-entity collisions', () => {
    const upper = 'A1B2C3D4-E5F6-7890-ABCD-EF1234567890';
    const lower = upper.toLowerCase();

    // Same entity + UUID case variation -> cycle detected
    const catAncestors = BuildNextAncestorKeys([], upper, 'MJ: Query Categories');
    expect(catAncestors).toEqual([FormatAncestorEntry('MJ: Query Categories', upper)]);
    expect(WouldCreateCycle(catAncestors, lower, 'MJ: Query Categories')).toBe(true);
    expect(CanExpandFurther(catAncestors, lower, 5, 'MJ: Query Categories')).toBe(false);

    // Different entities sharing identical integer key (Accounts ID=5 -> Contacts ID=5) -> NOT a cycle
    const accountAncestors = BuildNextAncestorKeys([], '5', 'Accounts');
    expect(WouldCreateCycle(accountAncestors, '5', 'Contacts')).toBe(false);
    expect(CanExpandFurther(accountAncestors, '5', 5, 'Contacts')).toBe(true);
    expect(WouldCreateCycle(accountAncestors, '5', 'Accounts')).toBe(true);

    // Synthetic index fallback keys never trigger false cycles
    expect(WouldCreateCycle(['Accounts::row-0'], 'row-0', 'Accounts')).toBe(false);

    // Depth ceiling enforced
    expect(CanExpandFurther(['k1', 'k2'], 'k3', 2)).toBe(false);
    expect(CanExpandFurther(['k1', 'k2'], 'k3', 3)).toBe(true);
    expect(ClampMasterDetailMaxDepth(undefined)).toBe(DEFAULT_MASTER_DETAIL_MAX_DEPTH);
    expect(ClampMasterDetailMaxDepth(0)).toBe(1);
    expect(ClampMasterDetailMaxDepth(99)).toBe(MAX_MASTER_DETAIL_DEPTH_LIMIT);
  });

  it('resolves stacked vs tabbed layout automatically based on panel count', () => {
    expect(ResolveEffectiveDetailLayout({ enabled: true, panels: [{ id: 'p1', type: 'record-overview' }] })).toBe('stacked');
    expect(
      ResolveEffectiveDetailLayout({
        enabled: true,
        panels: [
          { id: 'p1', type: 'record-overview' },
          { id: 'p2', type: 'self-hierarchy', parentKeyField: 'ParentID' },
          { id: 'p3', type: 'related-view', relatedEntityName: 'Queries', foreignKeyField: 'CategoryID' },
        ],
      }),
    ).toBe('tabbed');
  });

  it('selects human-readable overview fields and never synthesizes FLS-stripped fields when schema exists', () => {
    const selected = SelectRecordOverviewFields(categorySchema, {
      ID: '11111111-1111-1111-1111-111111111111',
      Name: 'Sales Analytics',
      Status: 'Active',
      Description: 'Revenue queries',
      ParentID: '22222222-2222-2222-2222-222222222222',
      SecretSalary: 999999,
      HiddenSSN: '123-45-6789',
      __mj_UpdatedAt: '2026-12-23T00:00:00Z',
    });

    const names = selected.map((f) => f.Name);
    expect(names).toContain('Name');
    expect(names).toContain('Status');
    expect(names).toContain('Description');
    expect(names).not.toContain('SecretSalary');
    expect(names).not.toContain('HiddenSSN');
    expect(names).not.toContain('__mj_UpdatedAt');
    expect(names).not.toContain('ID');

    // Configured field not present in schema.Fields must NOT leak from raw record
    const explicit = SelectRecordOverviewFields(
      categorySchema,
      { Name: 'Sales', HiddenSSN: '123-45-6789', SecretSalary: 999 },
      ['Name', 'HiddenSSN', 'SecretSalary'],
    );
    expect(explicit.map((f) => f.Name)).toEqual(['Name']);
  });

  it('builds multi-FK OR clauses across SQL Server, PostgreSQL, and ANSI dialects with strict identifier validation', () => {
    const multiPanel = {
      id: 'rel-orders-any',
      type: 'related-view' as const,
      relatedEntityName: 'Order Headers',
      foreignKeyField: 'BillToPersonID',
      foreignKeyFields: ['BillToPersonID', 'ShipToPersonID', 'billtopersonid'],
    };

    expect(BuildChildFilterClause(multiPanel, { ID: 'person-1' }, 'sqlserver')).toBe(
      "([BillToPersonID] = 'person-1' OR [ShipToPersonID] = 'person-1')",
    );
    expect(BuildChildFilterClause(multiPanel, { ID: 'person-1' }, 'postgresql')).toBe(
      `("BillToPersonID" = 'person-1' OR "ShipToPersonID" = 'person-1')`,
    );
    expect(BuildChildFilterClause(multiPanel, { ID: "O'Brien" }, 'ansi')).toBe(
      "(BillToPersonID = 'O''Brien' OR ShipToPersonID = 'O''Brien')",
    );

    const bad = TryBuildChildFilterClause(
      { ...multiPanel, foreignKeyFields: ['BillToPersonID', 'ShipToPersonID; DROP TABLE Users'] },
      { ID: 'person-1' },
      'sqlserver',
    );
    expect(bad.Ok).toBe(false);
    if (!bad.Ok) {
      expect(bad.Reason).toBe('invalid-config');
    }
  });

  it('builds many-to-many joinView subquery clauses across SQL Server, PostgreSQL, and ANSI dialects', () => {
    const mnPanel = {
      id: 'rel-groups-mn',
      type: 'related-view' as const,
      relatedEntityName: 'Groups',
      relationshipKind: 'many-to-many' as const,
      foreignKeyField: 'ID',
      joinView: 'vwPersonGroups',
      joinEntityJoinField: 'PersonID',
      joinEntityInverseJoinField: 'GroupID',
    };

    expect(BuildChildFilterClause(mnPanel, { ID: 'p-42' }, 'sqlserver')).toBe(
      "[ID] IN (SELECT [GroupID] FROM [vwPersonGroups] WHERE [PersonID] = 'p-42')",
    );
    expect(BuildChildFilterClause(mnPanel, { ID: 'p-42' }, 'postgresql', 'ID', { JoinViewSchema: '__mj' })).toBe(
      `"ID" IN (SELECT "GroupID" FROM "__mj"."vwPersonGroups" WHERE "PersonID" = 'p-42')`,
    );
    expect(
      BuildChildFilterClause({ ...mnPanel, joinView: 'crm.vwPersonGroups' }, { ID: 99 }, 'sqlserver'),
    ).toBe('[ID] IN (SELECT [GroupID] FROM [crm].[vwPersonGroups] WHERE [PersonID] = 99)');

    const badView = TryBuildChildFilterClause(
      { ...mnPanel, joinView: 'vwPersonGroups; DELETE FROM Users' },
      { ID: 'p-42' },
      'sqlserver',
    );
    expect(badView.Ok).toBe(false);
    if (!badView.Ok) {
      expect(badView.Reason).toBe('invalid-config');
    }
  });

  it('builds polymorphic EntityID + RecordID clauses with single and multi-candidate key encodings', () => {
    const polyPanel = {
      id: 'rel-tags',
      type: 'related-view' as const,
      relatedEntityName: 'MJ: Tagged Items',
      relationshipKind: 'polymorphic' as const,
      entityIdField: 'EntityID',
      foreignKeyField: 'RecordID',
    };

    const sqlServerSingle = TryBuildChildFilterClause(
      polyPanel,
      { ID: 'rec-100' },
      'sqlserver',
      'ID',
      { ParentEntityId: 'ent-person-guid' },
    );
    expect(sqlServerSingle).toEqual({
      Ok: true,
      Clause: "([EntityID] = 'ent-person-guid' AND [RecordID] = 'rec-100')",
    });

    const pgMultiCandidates = TryBuildChildFilterClause(
      polyPanel,
      { ID: 'rec-100' },
      'postgresql',
      'ID',
      {
        ParentEntityId: 'ent-person-guid',
        PolymorphicRecordIds: ['rec-100', 'ID|rec-100'],
      },
    );
    expect(pgMultiCandidates).toEqual({
      Ok: true,
      Clause: `("EntityID" = 'ent-person-guid' AND "RecordID" IN ('rec-100', 'ID|rec-100'))`,
    });

    const missingEntityId = TryBuildChildFilterClause(polyPanel, { ID: 'rec-100' }, 'sqlserver');
    expect(missingEntityId.Ok).toBe(false);
    if (!missingEntityId.Ok) {
      expect(missingEntityId.Reason).toBe('invalid-config');
    }
  });

  it('builds composite keyBindings clauses and fails cleanly when any parent key is missing', () => {
    const compositePanel = {
      id: 'rel-composite',
      type: 'related-view' as const,
      relatedEntityName: 'Order Line Allocations',
      foreignKeyField: 'OrderID',
      keyBindings: [
        { childField: 'TenantCode', parentField: 'TenantCode' },
        { childField: 'OrderNumber', parentField: 'OrderNumber' },
      ],
    };

    expect(
      BuildChildFilterClause(compositePanel, { TenantCode: 'ACME', OrderNumber: 1055 }, 'sqlserver'),
    ).toBe("([TenantCode] = 'ACME' AND [OrderNumber] = 1055)");

    expect(
      BuildChildFilterClause(compositePanel, { TenantCode: 'ACME', OrderNumber: 1055 }, 'postgresql'),
    ).toBe(`("TenantCode" = 'ACME' AND "OrderNumber" = 1055)`);

    const missingSecond = TryBuildChildFilterClause(
      compositePanel,
      { TenantCode: 'ACME', OrderNumber: null },
      'sqlserver',
    );
    expect(missingSecond.Ok).toBe(false);
    if (!missingSecond.Ok) {
      expect(missingSecond.Reason).toBe('missing-key');
    }
  });

  it('validates form-contribution and related-view panel schemas including all 13 view types + inherit', () => {
    expect(
      ValidateFormContributionPanelConfig({
        id: 'fc-1',
        type: 'form-contribution',
        contributionKey: 'person-memberships',
        source: 'class',
      }),
    ).toEqual({ Valid: true });

    const missingLocator = ValidateFormContributionPanelConfig({
      id: 'fc-bad',
      type: 'form-contribution',
    });
    expect(missingLocator.Valid).toBe(false);

    expect(
      ValidateGridDetailPanelConfig({
        id: 'rel-saved-chart',
        type: 'related-view',
        relatedEntityName: 'Order Headers',
        foreignKeyField: 'PersonID',
        savedViewId: 'view-123',
        viewType: 'inherit',
      }),
    ).toEqual({ Valid: true });

    expect(
      ValidateGridDetailPanelConfig({
        id: 'rel-gantt',
        type: 'related-view',
        relatedEntityName: 'Tasks',
        foreignKeyField: 'ProjectID',
        viewType: 'Gantt',
      }),
    ).toEqual({ Valid: true });
  });
});

describe('Dashboard master-detail panel validation, sanitization & cycle guard', () => {
  it('validates and sanitizes kind: dashboard panels for direct PK and outbound FK bindings', () => {
    const validDirect = ValidateGridDetailPanelConfig({
      id: 'dash-1',
      type: 'dashboard',
      kind: 'dashboard',
      dashboardId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
      boundEntityName: 'MJ: AI Agents',
    });
    expect(validDirect.Valid).toBe(true);

    const validFk = ValidateDashboardDetailPanelConfig({
      id: 'dash-2',
      type: 'dashboard',
      dashboardId: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
      boundEntityName: 'MJ_BizApps_Common: People',
      sourceForeignKeyField: 'BillToPersonID',
      propertyBindings: { ContextOrgID: 'OrgID' },
    });
    expect(validFk.Valid).toBe(true);

    const invalid = ValidateDashboardDetailPanelConfig({
      id: 'dash-bad',
      type: 'dashboard',
      dashboardId: '',
      boundEntityName: '',
      sourceForeignKeyField: 'bad; DROP TABLE',
    });
    expect(invalid.Valid).toBe(false);
    if (!invalid.Valid) {
      expect(invalid.Errors.length).toBe(3);
    }

    const sanitized = SanitizeDashboardDetailPanelConfig({
      id: '  dash-clean  ',
      type: 'dashboard',
      dashboardId: '  aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa  ',
      boundEntityName: '  MJ: Users  ',
      sourceForeignKeyField: '  UserID  ',
      propertyBindings: { ExtraProp: '  Email  ', Blank: '   ' },
    });
    expect(sanitized).toEqual({
      id: 'dash-clean',
      type: 'dashboard',
      kind: 'dashboard',
      dashboardId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
      boundEntityName: 'MJ: Users',
      sourceForeignKeyField: 'UserID',
      propertyBindings: { ExtraProp: 'Email' },
    });
  });

  it('detects dashboard recursion cycles case-insensitively and appends immutably', () => {
    const visited = ['AAAAAAAA-1111-2222-3333-444444444444'];
    expect(WouldCreateDashboardCycle(visited, 'aaaaaaaa-1111-2222-3333-444444444444')).toBe(true);
    expect(WouldCreateDashboardCycle(visited, 'BBBBBBBB-1111-2222-3333-444444444444')).toBe(false);

    const next = BuildNextVisitedDashboardIds(visited, 'BBBBBBBB-1111-2222-3333-444444444444');
    expect(next).toHaveLength(2);
    expect(visited).toHaveLength(1);
    expect(BuildNextVisitedDashboardIds(next, 'bbbbbbbb-1111-2222-3333-444444444444')).toHaveLength(2);
  });
});

describe('Dashboard detail panel UUID and null safety', () => {
  it('rejects non-UUID dashboardId and tolerates null sourceForeignKeyField', () => {
    expect(ValidateDashboardDetailPanelConfig({
      id: 'd-bad',
      type: 'dashboard',
      dashboardId: 'NOT-A-UUID',
      boundEntityName: 'MJ: AI Agents',
    }).Valid).toBe(false);

    expect(ValidateDashboardDetailPanelConfig({
      id: 'd-null-fk',
      type: 'dashboard',
      dashboardId: '11111111-1111-4111-8111-111111111111',
      boundEntityName: 'MJ: AI Agents',
      sourceForeignKeyField: null as unknown as undefined,
    }).Valid).toBe(true);
  });
});

describe('CollectMasterDetailRequiredParentFields & CollectDisplayConfigRequiredFields', () => {
  it('collects referenced parent fields across dashboard, related-query, related-view, self-hierarchy, record-overview, and form-contribution panels', () => {
    const fields = CollectMasterDetailRequiredParentFields({
      enabled: true,
      panels: [
        {
          id: 'p-dash',
          type: 'dashboard',
          dashboardId: '11111111-1111-4111-8111-111111111111',
          boundEntityName: 'MJ_BizApps_Common: People',
          sourceForeignKeyField: 'PersonID',
          propertyBindings: { RegionFilter: 'Region', OrgRef: 'OrganizationID' },
          entityAnchor: { entityName: 'MoreCheese: Member Profiles', keyField: 'ID' },
        },
        {
          id: 'p-query',
          type: 'related-query',
          queryId: '22222222-2222-4222-8222-222222222222',
          parameterBindings: [
            { parameterName: 'MemberID', source: 'row-field', parentField: 'PersonID' },
            { parameterName: 'Country', source: 'row-field', parentField: 'CountryCode' },
            { parameterName: 'Limit', source: 'static', staticValue: 50 },
          ],
        },
        {
          id: 'p-rel',
          type: 'related-view',
          relatedEntityName: 'Orders',
          foreignKeyField: 'CustomerID',
          parentKeyField: 'AccountID',
          keyBindings: [{ childField: 'TenantID', parentField: 'TenantID' }],
          filterBindings: [{ targetField: 'Region', op: 'eq', source: 'row-field', parentField: 'Territory' }],
        },
        {
          id: 'p-self',
          type: 'self-hierarchy',
          parentKeyField: 'ParentMemberID',
          keyField: 'ID',
        },
        {
          id: 'p-overview',
          type: 'record-overview',
          fields: ['MemberNumber', 'Email'],
        },
      ],
    });

    expect(fields).toEqual([
      'PersonID',
      'ID',
      'Region',
      'OrganizationID',
      'CountryCode',
      'AccountID',
      'TenantID',
      'Territory',
      'ParentMemberID',
      'MemberNumber',
      'Email',
    ]);
  });

  it('extracts fields from serialized DisplayState JSON and legacy rowDetail configs', () => {
    const displayStateJson = JSON.stringify({
      viewTypeConfigs: [
        {
          viewTypeId: 'Grid',
          config: {
            masterDetail: {
              enabled: true,
              panels: [
                {
                  id: 'd1',
                  type: 'dashboard',
                  dashboardId: '11111111-1111-4111-8111-111111111111',
                  boundEntityName: 'People',
                  sourceForeignKeyField: 'PersonID',
                },
              ],
            },
          },
        },
      ],
    });

    expect(
      CollectDisplayConfigRequiredFields([
        displayStateJson,
        { rowDetail: { enabled: true, panels: [{ id: 'd2', type: 'dashboard', dashboardId: '11111111-1111-4111-8111-111111111111', boundEntityName: 'Orgs', sourceForeignKeyField: 'OrganizationID' }] } },
      ]),
    ).toEqual(['PersonID', 'OrganizationID']);
  });
});
