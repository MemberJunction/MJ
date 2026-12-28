import { describe, expect, it } from 'vitest';
import type { DisplayRecord, IDatasetSchema } from '@memberjunction/display-core';
import {
  ApplyFieldOverridesToSchema,
  ApplySmartDefaultsToAllViewTypes,
  ApplyUniversalSettingsToRows,
  CreateDefaultDisplayConfiguration,
  GetViewTypeConfig,
  ParseDisplayConfigurationJson,
  UpdateUniversalSettings,
  UpdateViewTypeConfigProperty,
  UpsertFieldOverride,
} from '../lib/display-config-state.js';

const SAMPLE_SCHEMA: IDatasetSchema = {
  Name: 'Tasks',
  DisplayName: 'Tasks',
  TitleField: 'Name',
  KeyFields: ['ID'],
  Fields: [
    { Name: 'ID', DisplayName: 'ID', DataType: 'uuid', IsKey: true },
    { Name: 'Name', DisplayName: 'Name', DataType: 'string', SemanticRole: 'title' },
    { Name: 'Status', DisplayName: 'Status', DataType: 'string', SemanticRole: 'status', AllowedValues: ['Open', 'Done'] },
    { Name: 'Amount', DisplayName: 'Amount', DataType: 'number', SemanticRole: 'currency' },
    { Name: 'StartDate', DisplayName: 'Start Date', DataType: 'date', SemanticRole: 'start-date' },
    { Name: 'EndDate', DisplayName: 'End Date', DataType: 'date', SemanticRole: 'end-date' },
    { Name: 'ParentID', DisplayName: 'Parent ID', DataType: 'uuid', SemanticRole: 'parent-key' },
  ],
};

const SAMPLE_ROWS: DisplayRecord[] = [
  { ID: '1', Name: 'Beta task', Status: 'Open', Amount: 200 },
  { ID: '2', Name: 'Alpha task', Status: 'Done', Amount: 500 },
  { ID: '3', Name: 'Gamma item', Status: 'Open', Amount: 100 },
];

describe('display-config-state', () => {
  it('initializes canonical camelCase IDisplayConfiguration for all 13 modalities', () => {
    const config = CreateDefaultDisplayConfiguration();
    expect(config.enabledViewTypeIds).toHaveLength(13);
    expect(config.viewTypeConfigs).toHaveLength(13);
    expect(config.universalSettings).toBeDefined();
    expect(config.universalSettings?.searchText).toBe('');
  });

  it('updates individual modality configs without clobbering sibling modalities', () => {
    const initial = CreateDefaultDisplayConfiguration();
    const next = UpdateViewTypeConfigProperty(initial, 'Chart', 'chartType', 'donut');

    expect(GetViewTypeConfig(next, 'Chart')['chartType']).toBe('donut');
    expect(GetViewTypeConfig(initial, 'Chart')['chartType']).not.toBe('donut');
    expect(GetViewTypeConfig(next, 'Grid')['density']).toBe(GetViewTypeConfig(initial, 'Grid')['density']);
  });

  it('applies smart defaults across Chart, Kanban, Gantt, and Hierarchy from IDatasetSchema', () => {
    const config = ApplySmartDefaultsToAllViewTypes(CreateDefaultDisplayConfiguration(), SAMPLE_SCHEMA);

    expect(GetViewTypeConfig(config, 'Kanban')['groupByField']).toBe('Status');
    expect(GetViewTypeConfig(config, 'Chart')['categoryField']).toBe('Status');
    expect(GetViewTypeConfig(config, 'Gantt')['startDateField']).toBe('StartDate');
    expect(GetViewTypeConfig(config, 'Gantt')['endDateField']).toBe('EndDate');
    expect(GetViewTypeConfig(config, 'Hierarchy')['parentField']).toBe('ParentID');
  });

  it('applies universal searchText, sort, and fieldOverrides cleanly', () => {
    let config = CreateDefaultDisplayConfiguration();
    config = UpdateUniversalSettings(config, {
      searchText: 'task',
      sort: [{ field: 'Amount', direction: 'desc' }],
    });
    config = UpsertFieldOverride(config, 'Status', { hidden: true });
    config = UpsertFieldOverride(config, 'Amount', {
      displayName: 'Contract Value',
      format: { kind: 'currency', currencyCode: 'USD' },
    });

    const filteredRows = ApplyUniversalSettingsToRows(SAMPLE_ROWS, config.universalSettings);
    expect(filteredRows.map((r) => r['ID'])).toEqual(['2', '1']);

    const overriddenSchema = ApplyFieldOverridesToSchema(SAMPLE_SCHEMA, config.universalSettings);
    expect(overriddenSchema.Fields.some((f) => f.Name === 'Status')).toBe(false);
    expect(overriddenSchema.Fields.find((f) => f.Name === 'Amount')?.DisplayName).toBe('Contract Value');
    expect(overriddenSchema.Fields.find((f) => f.Name === 'Amount')?.Format?.Kind).toBe('currency');
  });

  it('validates canonical JSON round-trip and rejects malformed structures', () => {
    const original = UpdateViewTypeConfigProperty(CreateDefaultDisplayConfiguration(), 'Gantt', 'showCriticalPath', true);
    const parsed = ParseDisplayConfigurationJson(JSON.stringify(original));
    expect(parsed.Error).toBeNull();
    expect(GetViewTypeConfig(parsed.Config!, 'Gantt')['showCriticalPath']).toBe(true);

    expect(ParseDisplayConfigurationJson('[]').Error).toMatch(/object/i);
    expect(ParseDisplayConfigurationJson('{"viewTypeConfigs":{}}').Error).toMatch(/array/i);
    expect(ParseDisplayConfigurationJson('{bad json').Error).toBeTruthy();
  });

  it("resets stale modality fields when switching from Entity A (Access Control Rules) to Entity B (MJ: Queries)", () => {
    const aclSchema: IDatasetSchema = {
      Name: "MJ: Access Control Rules",
      DisplayName: "Access Control Rules",
      KeyFields: ["ID"],
      Fields: [
        { Name: "ID", DisplayName: "ID", DataType: "uuid", IsKey: true },
        { Name: "GranteeType", DisplayName: "Grantee Type", DataType: "string", AllowedValues: ["Role", "User"] },
        { Name: "CanRead", DisplayName: "Can Read", DataType: "boolean" },
      ],
    };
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
    const queryRows: DisplayRecord[] = [
      { ID: "23F8423E-0001-4000-8000-000000000001", Name: "Server Installed Version History", CategoryID: "17AFCCEC-0000-4000-8000-000000000001", Category: "Admin", Status: "Approved", ExecutionCostRank: 3 },
      { ID: "23F8423E-0002-4000-8000-000000000002", Name: "AIUsageByModel", CategoryID: "17AFCCEC-0000-4000-8000-000000000002", Category: "AI", Status: "Approved", ExecutionCostRank: 5 },
      { ID: "23F8423E-0003-4000-8000-000000000003", Name: "Predictive Studio: Schema Column Fingerprint", CategoryID: "17AFCCEC-0000-4000-8000-000000000003", Category: "Predictive Studio", Status: "Pending", ExecutionCostRank: 2 },
      { ID: "23F8423E-0004-4000-8000-000000000004", Name: "GetConversationArtifactsForAgent", CategoryID: "17AFCCEC-0000-4000-8000-000000000004", Category: "Conversations", Status: "Approved", ExecutionCostRank: 4 },
      { ID: "23F8423E-0005-4000-8000-000000000005", Name: "AIUsageDaily", CategoryID: "17AFCCEC-0000-4000-8000-000000000002", Category: "AI", Status: "Approved", ExecutionCostRank: 3 },
      { ID: "23F8423E-0006-4000-8000-000000000006", Name: "Predictive Studio: Lock Agent Session", CategoryID: "17AFCCEC-0000-4000-8000-000000000003", Category: "Predictive Studio", Status: "Approved", ExecutionCostRank: 2 },
    ];

    let config = ApplySmartDefaultsToAllViewTypes(CreateDefaultDisplayConfiguration(), aclSchema, []);
    expect(GetViewTypeConfig(config, "Pivot")["rowFields"]).toEqual(["GranteeType"]);

    // Switch to MJ: Queries — zero stale GranteeType / CanRead fields may remain
    config = ApplySmartDefaultsToAllViewTypes(config, queriesSchema, queryRows);
    expect(GetViewTypeConfig(config, "Pivot")["rowFields"]).toEqual(["Category"]);
    expect(GetViewTypeConfig(config, "Pivot")["columnFields"]).toEqual(["Status"]);
    expect(GetViewTypeConfig(config, "Kanban")["groupByField"]).toBe("Category");
    expect(GetViewTypeConfig(config, "Kanban")["titleField"]).toBe("Name");
    expect(GetViewTypeConfig(config, "Cards")["titleField"]).toBe("Name");
    expect(GetViewTypeConfig(config, "Chart")["categoryField"]).toBe("Category");
  });
});
