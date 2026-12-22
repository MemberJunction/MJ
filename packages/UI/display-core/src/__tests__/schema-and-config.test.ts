import { describe, expect, it } from 'vitest';
import {
  BUILT_IN_VIEW_TYPE_NAMES,
  EvaluateDisplayAvailability,
  InferDatasetSchema,
  ListAvailableViewTypes,
  NormalizeBuiltInViewTypeName,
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
