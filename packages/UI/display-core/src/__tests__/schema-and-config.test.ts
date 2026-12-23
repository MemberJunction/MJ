import { describe, expect, it } from 'vitest';
import {
  BUILT_IN_VIEW_TYPE_NAMES,
  EvaluateDisplayAvailability,
  InferDatasetSchema,
  ListAvailableViewTypes,
  NormalizeBuiltInViewTypeName,
  BuildSmartDisplayConfigForModality,
  FieldFormatterEngine,
  InferFieldSemanticRole,
  ResolveSmartDisplayDefaults,
  ValidateTypedDisplayConfig,
  type IDisplayConfiguration,
} from '../index.js';

describe('Schema Inference, Smart Defaults & Availability Matrix', () => {
  const richRows = [
    {
      ID: '11111111-1111-4111-8111-111111111111',
      Title: 'Launch Alpha',
      Status: 'Active',
      Category: 'Product',
      Amount: 12000,
      Progress: 65,
      StartDate: '2026-01-05',
      EndDate: '2026-01-20',
      BaselineStart: '2026-01-02',
      BaselineEnd: '2026-01-15',
      ParentID: null,
      Dependencies: 'task-0',
      Assignee: 'Alice',
      Latitude: 37.7749,
      Longitude: -122.4194,
      Country: 'USA',
      SourceID: 'node-a',
      TargetID: 'node-b',
      Embedding: [0.1, 0.2, 0.3, 0.4, 0.5, 0.6, 0.7, 0.8],
    },
    {
      ID: '22222222-2222-4222-8222-222222222222',
      Title: 'Launch Beta',
      Status: 'Planned',
      Category: 'Engineering',
      Amount: 25000,
      Progress: 20,
      StartDate: '2026-02-01',
      EndDate: '2026-02-18',
      BaselineStart: '2026-02-01',
      BaselineEnd: '2026-02-15',
      ParentID: '11111111-1111-4111-8111-111111111111',
      Dependencies: '11111111-1111-4111-8111-111111111111',
      Assignee: 'Bob',
      Latitude: 40.7128,
      Longitude: -74.006,
      Country: 'USA',
      SourceID: 'node-b',
      TargetID: 'node-c',
      Embedding: [0.8, 0.7, 0.6, 0.5, 0.4, 0.3, 0.2, 0.1],
    },
  ];

  it('infers all semantic roles and enables all 13 view types on a rich dataset', () => {
    const schema = InferDatasetSchema(richRows, 'Projects');
    expect(schema.HasSelfReference).toBe(true);
    expect(schema.HasGraphEdges).toBe(true);
    expect(schema.TitleField).toBe('Title');

    const byName = new Map(schema.Fields.map((f) => [f.Name, f]));
    expect(byName.get('Latitude')?.SemanticRole).toBe('latitude');
    expect(byName.get('Longitude')?.SemanticRole).toBe('longitude');
    expect(byName.get('StartDate')?.SemanticRole).toBe('start-date');
    expect(byName.get('EndDate')?.SemanticRole).toBe('end-date');
    expect(byName.get('BaselineStart')?.SemanticRole).toBe('baseline-start');
    expect(byName.get('BaselineEnd')?.SemanticRole).toBe('baseline-end');
    expect(byName.get('Progress')?.SemanticRole).toBe('progress');
    expect(byName.get('ParentID')?.SemanticRole).toBe('parent-key');
    expect(byName.get('Dependencies')?.SemanticRole).toBe('dependency-key');
    expect(byName.get('Assignee')?.SemanticRole).toBe('assignee');
    expect(byName.get('Status')?.SemanticRole).toBe('status');
    expect(byName.get('Amount')?.SemanticRole).toBe('currency');
    expect(byName.get('Category')?.SemanticRole).toBe('category');
    expect(byName.get('Embedding')?.SemanticRole).toBe('embedding-vector');

    const available = ListAvailableViewTypes(schema);
    expect(available).toEqual([...BUILT_IN_VIEW_TYPE_NAMES]);
  });

  it('gates specialized view types cleanly on a minimal text-only dataset', () => {
    const schema = InferDatasetSchema([{ ID: '1', Notes: 'hello' }], 'Minimal');
    const avail = EvaluateDisplayAvailability(schema);
    expect(avail.Grid.Available).toBe(true);
    expect(avail.Cards.Available).toBe(true);
    expect(avail.TagCloud.Available).toBe(true);
    expect(avail.Map.Available).toBe(false);
    expect(avail.Gantt.Available).toBe(false);
    expect(avail.Cluster.Available).toBe(false);
    expect(avail.Graph.Available).toBe(false);
    expect(avail.Hierarchy.Available).toBe(false);
  });

  it('resolves smart defaults honoring denied fields', () => {
    const schema = InferDatasetSchema(richRows, 'Projects');
    const defaults = ResolveSmartDisplayDefaults(schema, new Set(['Amount']));
    expect(defaults.ChartMeasureField).toBe('Progress');
    const noMeasures = ResolveSmartDisplayDefaults(schema, new Set(['Amount', 'Progress']));
    expect(noMeasures.ChartMeasureField).toBeNull();
    expect(defaults.KanbanGroupByField).toBe('Status');
    expect(defaults.StartDateField).toBe('StartDate');
    expect(defaults.EndDateField).toBe('EndDate');
    expect(defaults.ParentKeyField).toBe('ParentID');
    expect(defaults.LatitudeField).toBe('Latitude');
    expect(defaults.LongitudeField).toBe('Longitude');
  });

  it('preserves exact camelCase persisted IDisplayConfiguration keys on JSON round-trip', () => {
    const config: IDisplayConfiguration = {
      enabledViewTypeIds: ['grid-id', 'gantt-id', 'graph-id', 'hierarchy-id'],
      universalSettings: {
        searchText: 'alpha',
        clientFilter: {
          logic: 'and',
          filters: [{ field: 'Status', operator: 'eq', value: 'Active' }],
        },
        sort: [{ field: 'Amount', direction: 'desc' }],
        fieldOverrides: [
          {
            fieldName: 'Amount',
            displayName: 'Deal Value',
            semanticRole: 'currency',
            format: { kind: 'currency', currencyCode: 'EUR', decimals: 0 },
            hidden: false,
            width: 140,
            sequence: 2,
          },
        ],
      },
      viewTypeConfigs: [
        {
          viewTypeId: 'gantt-id',
          config: { startDateField: 'StartDate', endDateField: 'EndDate', showCriticalPath: true, zoomLevel: 'week' },
        },
      ],
    };

    const parsed = JSON.parse(JSON.stringify(config)) as IDisplayConfiguration;
    expect(parsed).toEqual(config);
    expect(Object.keys(parsed)).toEqual(['enabledViewTypeIds', 'universalSettings', 'viewTypeConfigs']);
  });

  it('validates all 13 view types strictly and catches invalid enums/bounds/fields', () => {
    const schema = InferDatasetSchema(richRows, 'Projects');
    for (const vt of BUILT_IN_VIEW_TYPE_NAMES) {
      expect(NormalizeBuiltInViewTypeName(vt)).toBe(vt);
      expect(ValidateTypedDisplayConfig(vt, {}, schema).Valid).toBe(true);
    }

    const ganttBad = ValidateTypedDisplayConfig('Gantt', { zoomLevel: 'century', startDateField: 'MissingField' }, schema);
    expect(ganttBad.Valid).toBe(false);
    expect(ganttBad.Errors.length).toBe(2);

    const ganttGood = ValidateTypedDisplayConfig(
      'Gantt',
      { startDateField: 'StartDate', endDateField: 'EndDate', zoomLevel: 'fit_all', showCriticalPath: true, workingDays: [1, 2, 3, 4, 5], holidays: ['2026-01-01'] },
      schema,
    );
    expect(ganttGood.Valid).toBe(true);

    const pivotLegacy = ValidateTypedDisplayConfig('Pivot', { heatmapMode: 'data_bars', values: [{ field: 'Amount', op: 'sum', currencyCode: 'USD' }] }, schema);
    expect(pivotLegacy.Valid).toBe(true);
    expect(pivotLegacy.Warnings.length).toBe(1);
    expect(pivotLegacy.NormalizedConfig['cellVisualization']).toBe('databars');
  });
});

describe('Unified L0 Smart Display Defaults (Phase 4B parity)', () => {
  const queriesSchema: IDatasetSchema = {
    Name: 'MJ: Queries',
    DisplayName: 'Queries',
    KeyFields: ['ID'],
    TitleField: 'Name',
    Fields: [
      { Name: 'ID', DisplayName: 'ID', DataType: 'uuid', IsKey: true },
      { Name: 'Name', DisplayName: 'Name', DataType: 'string', SemanticRole: 'title' },
      { Name: 'CategoryID', DisplayName: 'Category ID', DataType: 'uuid', DisplayValueField: 'Category' },
      { Name: 'Category', DisplayName: 'Category', DataType: 'string', SemanticRole: 'category' },
      { Name: 'Status', DisplayName: 'Status', DataType: 'string', SemanticRole: 'status', AllowedValues: ['Approved', 'Pending'] },
      { Name: 'SQLDialect', DisplayName: 'SQL Dialect', DataType: 'string' },
    ],
  };

  const queryRows: DisplayRecord[] = [
    { ID: '1', Name: 'Q1', CategoryID: '17AFCCEC-6A37-EF11-86D4-000D3A4E707E', Category: 'Admin', Status: 'Approved', SQLDialect: 'T-SQL' },
    { ID: '2', Name: 'Q2', CategoryID: '17AFCCEC-6A37-EF11-86D4-000D3A4E707E', Category: 'Admin', Status: 'Pending', SQLDialect: 'T-SQL' },
    { ID: '3', Name: 'Q3', CategoryID: '1FCA9C31-3AD9-4725-A001-000D3A4E707E', Category: 'Predictive Studio', Status: 'Approved', SQLDialect: 'T-SQL' },
    { ID: '4', Name: 'Q4', CategoryID: '1FCA9C31-3AD9-4725-A001-000D3A4E707E', Category: 'Predictive Studio', Status: 'Approved', SQLDialect: 'T-SQL' },
    { ID: '5', Name: 'Q5', CategoryID: '5FB6FAFF-8904-490D-9001-000D3A4E707E', Category: 'Conversations', Status: 'Approved', SQLDialect: 'T-SQL' },
    { ID: '6', Name: 'Q6', CategoryID: '6C8C5BA5-D9D1-47A1-8001-000D3A4E707E', Category: 'AI', Status: 'Approved', SQLDialect: 'T-SQL' },
  ];

  it('auto-populates Pivot (Category x Status heatmap), Kanban (Category, never CategoryID UUID), Chart (Category, never unique Name), and TagCloud', () => {
    const pivotCfg = BuildSmartDisplayConfigForModality('Pivot', queriesSchema, queryRows, {});
    expect(pivotCfg['rowFields']).toEqual(['Category']);
    expect(pivotCfg['columnFields']).toEqual(['Status']);
    expect(pivotCfg['cellVisualization']).toBe('heatmap');
    expect(Array.isArray(pivotCfg['values']) && (pivotCfg['values'] as unknown[]).length).toBeGreaterThan(0);

    const kanbanCfg = BuildSmartDisplayConfigForModality('Kanban', queriesSchema, queryRows, {});
    expect(kanbanCfg['groupByField']).toBe('Category');

    const chartCfg = BuildSmartDisplayConfigForModality('Chart', queriesSchema, queryRows, {});
    expect(chartCfg['categoryField']).toBe('Category');

    const tagCfg = BuildSmartDisplayConfigForModality('TagCloud', queriesSchema, queryRows, {});
    expect(tagCfg['fieldName']).toBe('Category');
  });

  it('skips single-value trivial columns for TagCloud and nullable version for TitleField on query result sets', () => {
    const versionSchema: IDatasetSchema = {
      Name: 'Server Installed Version History',
      DisplayName: 'Server Installed Version History',
      KeyFields: [],
      TitleField: 'version',
      Fields: [
        { Name: 'type', DisplayName: 'Type', DataType: 'string' },
        { Name: 'version', DisplayName: 'Version', DataType: 'string' },
        { Name: 'description', DisplayName: 'Description', DataType: 'string' },
        { Name: 'installed_on', DisplayName: 'Installed On', DataType: 'datetime' },
      ],
    };
    const rows: DisplayRecord[] = [
      { type: 'SQL', version: null, description: 'RefreshMetadata', installed_on: '2026-12-22T14:00:00Z' },
      { type: 'SQL', version: null, description: 'SeedViewTypes', installed_on: '2026-12-22T14:05:00Z' },
      { type: 'SQL', version: '202612221503', description: 'UserView Category ViewType Names', installed_on: '2026-12-22T14:10:00Z' },
      { type: 'SQL', version: '202612221429', description: 'Query ViewTypeID And DisplayState', installed_on: '2026-12-22T14:15:00Z' },
    ];
    const defaults = ResolveSmartDisplayDefaults(versionSchema, null, rows);
    expect(defaults.TitleField).toBe('description');
    expect(defaults.TagCloudField).toBe('description');
  });

  it("never formats *Rank / *Score / *Count fields as currency and drops stale entity fields in BuildSmartDisplayConfigForModality", () => {
    expect(FieldFormatterEngine.IsCurrencyFieldName("ExecutionCostRank")).toBe(false);
    expect(FieldFormatterEngine.IsCurrencyFieldName("RiskScore")).toBe(false);
    expect(FieldFormatterEngine.IsCurrencyFieldName("ItemCount")).toBe(false);
    expect(FieldFormatterEngine.FormatCompactNumber(3, "ExecutionCostRank")).toBe("3");
    expect(InferFieldSemanticRole("ExecutionCostRank", "number")).toBeUndefined();
    expect(FieldFormatterEngine.IsCurrencyFieldName("TotalCost")).toBe(true);

    const queriesSchema: IDatasetSchema = {
      Name: "MJ: Queries",
      DisplayName: "Queries",
      KeyFields: ["ID"],
      TitleField: "Name",
      Fields: [
        { Name: "ID", DisplayName: "ID", DataType: "uuid", IsKey: true },
        { Name: "Name", DisplayName: "Name", DataType: "string", SemanticRole: "title" },
        { Name: "CategoryID", DisplayName: "Category ID", DataType: "uuid", DisplayValueField: "Category" },
        { Name: "Category", DisplayName: "Category", DataType: "string", SemanticRole: "category" },
        { Name: "Status", DisplayName: "Status", DataType: "string", SemanticRole: "status", AllowedValues: ["Approved", "Pending"] },
        { Name: "ExecutionCostRank", DisplayName: "Execution Cost Rank", DataType: "number" },
      ],
    };
    const rows: DisplayRecord[] = [
      { ID: "1", Name: "Q1", CategoryID: "c1", Category: "Admin", Status: "Approved", ExecutionCostRank: 3 },
      { ID: "2", Name: "Q2", CategoryID: "c2", Category: "AI", Status: "Approved", ExecutionCostRank: 5 },
      { ID: "3", Name: "Q3", CategoryID: "c3", Category: "Predictive Studio", Status: "Pending", ExecutionCostRank: 2 },
      { ID: "4", Name: "Q4", CategoryID: "c4", Category: "Conversations", Status: "Approved", ExecutionCostRank: 4 },
      { ID: "5", Name: "Q5", CategoryID: "c2", Category: "AI", Status: "Approved", ExecutionCostRank: 3 },
      { ID: "6", Name: "Q6", CategoryID: "c3", Category: "Predictive Studio", Status: "Approved", ExecutionCostRank: 1 },
    ];
    const stalePivot = BuildSmartDisplayConfigForModality("Pivot", queriesSchema, rows, {
      rowFields: ["GranteeType"],
      columnFields: ["CanRead"],
      values: [{ field: "GranteeID", op: "count" }],
    });
    expect(stalePivot["rowFields"]).toEqual(["Category"]);
    expect(stalePivot["columnFields"]).toEqual(["Status"]);

    const staleKanban = BuildSmartDisplayConfigForModality("Kanban", queriesSchema, rows, {
      groupByField: "GranteeType",
      titleField: "GranteeID",
    });
    expect(staleKanban["groupByField"]).toBe("Category");
    expect(staleKanban["titleField"]).toBe("Name");

    const staleChart = BuildSmartDisplayConfigForModality("Chart", queriesSchema, rows, {
      categoryField: "GranteeType",
    });
    expect(staleChart["categoryField"]).toBe("Category");
  });
});
