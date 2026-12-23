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
});
