import { describe, it, expect } from 'vitest';
import { BUILT_IN_VIEW_TYPE_NAMES, type IDatasetSchema } from '@memberjunction/display-core';
import {
  BUILTIN_DATA_VIEW_DESCRIPTORS,
  DataViewTypeRegistry,
  LoadDataViewTypeDescriptors,
} from '../lib/registry/data-view-type.registry';

function createRichSchema(): IDatasetSchema {
  return {
    Name: 'Projects',
    DisplayName: 'Projects',
    KeyFields: ['ID'],
    TitleField: 'Name',
    HasSelfReference: true,
    HasGraphEdges: true,
    Fields: [
      { Name: 'ID', DisplayName: 'ID', DataType: 'uuid', IsKey: true },
      { Name: 'Name', DisplayName: 'Name', DataType: 'string', SemanticRole: 'title' },
      { Name: 'Status', DisplayName: 'Status', DataType: 'string', SemanticRole: 'status', AllowedValues: ['Open', 'Done'] },
      { Name: 'Category', DisplayName: 'Category', DataType: 'string', SemanticRole: 'category' },
      { Name: 'Tags', DisplayName: 'Tags', DataType: 'string', SemanticRole: 'tags' },
      { Name: 'Budget', DisplayName: 'Budget', DataType: 'number', SemanticRole: 'currency' },
      { Name: 'Score', DisplayName: 'Score', DataType: 'number' },
      { Name: 'StartDate', DisplayName: 'Start', DataType: 'date', IsDateOnly: true, SemanticRole: 'start-date' },
      { Name: 'EndDate', DisplayName: 'End', DataType: 'date', IsDateOnly: true, SemanticRole: 'end-date' },
      { Name: 'ParentID', DisplayName: 'Parent', DataType: 'uuid', SemanticRole: 'parent-key' },
      { Name: 'SourceID', DisplayName: 'Source', DataType: 'uuid', SemanticRole: 'source-key' },
      { Name: 'TargetID', DisplayName: 'Target', DataType: 'uuid', SemanticRole: 'target-key' },
      { Name: 'Latitude', DisplayName: 'Lat', DataType: 'number', SemanticRole: 'latitude' },
      { Name: 'Longitude', DisplayName: 'Lng', DataType: 'number', SemanticRole: 'longitude' },
      { Name: 'Embedding', DisplayName: 'Embedding', DataType: 'vector', SemanticRole: 'embedding-vector' },
    ],
  };
}

describe('DataViewTypeRegistry', () => {
  it('registers all 13 built-in PascalCase IDataRenderer descriptors', () => {
    LoadDataViewTypeDescriptors();
    expect(BUILTIN_DATA_VIEW_DESCRIPTORS).toHaveLength(13);

    const names = BUILTIN_DATA_VIEW_DESCRIPTORS.map((d) => d.ViewTypeName);
    for (const expected of BUILT_IN_VIEW_TYPE_NAMES) {
      expect(names).toContain(expected);
      const desc = DataViewTypeRegistry.GetDescriptor(expected);
      expect(desc).not.toBeNull();
      expect(desc?.RendererComponent).toBeDefined();
    }

    expect(DataViewTypeRegistry.GetDescriptor('GanttViewType')?.ViewTypeName).toBe('Gantt');
    expect(DataViewTypeRegistry.GetDescriptor('GraphViewType')?.ViewTypeName).toBe('Graph');
    expect(DataViewTypeRegistry.GetDescriptor('HierarchyViewType')?.ViewTypeName).toBe('Hierarchy');
  });

  it('evaluates schema availability and respects enabledViewTypeIds', () => {
    const schema = createRichSchema();
    const all = DataViewTypeRegistry.GetAvailableOptions(schema);
    expect(all.map((o) => o.ViewTypeName)).toContain('Grid');
    expect(all.map((o) => o.ViewTypeName)).toContain('Gantt');
    expect(all.map((o) => o.ViewTypeName)).toContain('Graph');
    expect(all.map((o) => o.ViewTypeName)).toContain('Hierarchy');

    const restricted = DataViewTypeRegistry.GetAvailableOptions(schema, {
      EnabledViewTypeIds: ['Grid', 'Gantt', 'Hierarchy'],
    });
    expect(restricted.map((o) => o.ViewTypeName)).toEqual(['Grid', 'Gantt', 'Hierarchy']);
  });
});
