import { describe, expect, it } from 'vitest';
import {
  BuildChildFilterClause,
  BuildNextAncestorKeys,
  CanExpandFurther,
  ClampMasterDetailMaxDepth,
  DEFAULT_MASTER_DETAIL_MAX_DEPTH,
  DetectSelfReferencingFields,
  EscapeSqlFilterLiteral,
  FormatAncestorEntry,
  MAX_MASTER_DETAIL_DEPTH_LIMIT,
  ResolveEffectiveDetailLayout,
  SelectRecordOverviewFields,
  TryBuildChildFilterClause,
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
});
