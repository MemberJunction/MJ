import { describe, it, expect, vi } from 'vitest';
import { MJCancellableEventArgs } from '@memberjunction/display-core';
import {
  ALL_DISPLAY_COMPONENT_NAMES,
  BeforeViewTypeChangeEventArgs,
  CreateMJDisplayRegistry,
  MJ_COMPOSITE_DISPLAY_NAMES,
  NormalizeDisplayTypeName,
  PURE_DISPLAY_COMPONENT_NAMES,
  UI_PRIMITIVE_COMPONENT_NAMES,
  type DisplayReactRuntime,
  type PureDisplayWidgetMap,
} from './mj-display-registry';

function createStubPureWidgets(): PureDisplayWidgetMap {
  const map: Record<string, (props: Record<string, unknown>) => object> = {};
  for (const name of PURE_DISPLAY_COMPONENT_NAMES) {
    map[name] = (props) => ({ type: name, props });
  }
  return map as unknown as PureDisplayWidgetMap;
}

function createStubReact(): DisplayReactRuntime {
  return {
    createElement: (type, props, ...children) => ({ type, props, children }),
    useState: (initial) => {
      const value = typeof initial === 'function' ? (initial as () => never)() : initial;
      return [value, vi.fn()];
    },
    useEffect: vi.fn(),
    useMemo: (factory) => factory(),
    useCallback: (cb) => cb,
  };
}

describe('MJ Display Registry (L2R + L3R)', () => {
  it('registers all 17 primitives, 15 pure L1R display widgets, and 3 MJ composites (DataViewer, UserViewViewer, QueryViewer)', () => {
    expect(UI_PRIMITIVE_COMPONENT_NAMES).toHaveLength(17);
    expect(PURE_DISPLAY_COMPONENT_NAMES).toHaveLength(15);
    expect(MJ_COMPOSITE_DISPLAY_NAMES).toEqual(['DataViewer', 'UserViewViewer', 'QueryViewer']);
    expect(ALL_DISPLAY_COMPONENT_NAMES).toHaveLength(18);

    const registry = CreateMJDisplayRegistry(createStubReact(), createStubPureWidgets());
    for (const name of ALL_DISPLAY_COMPONENT_NAMES) {
      expect(typeof registry[name]).toBe('function');
    }
  });

  it('normalizes legacy and lowercase modality names to canonical BuiltInViewTypeName values', () => {
    expect(NormalizeDisplayTypeName('grid')).toBe('Grid');
    expect(NormalizeDisplayTypeName('table')).toBe('Grid');
    expect(NormalizeDisplayTypeName('cards')).toBe('Cards');
    expect(NormalizeDisplayTypeName('kanban')).toBe('Kanban');
    expect(NormalizeDisplayTypeName('chart')).toBe('Chart');
    expect(NormalizeDisplayTypeName('pivot')).toBe('Pivot');
    expect(NormalizeDisplayTypeName('timeline')).toBe('Timeline');
    expect(NormalizeDisplayTypeName('gantt')).toBe('Gantt');
    expect(NormalizeDisplayTypeName('calendar')).toBe('Calendar');
    expect(NormalizeDisplayTypeName('map')).toBe('Map');
    expect(NormalizeDisplayTypeName('cluster')).toBe('Cluster');
    expect(NormalizeDisplayTypeName('tag_cloud')).toBe('TagCloud');
    expect(NormalizeDisplayTypeName('wordcloud')).toBe('TagCloud');
    expect(NormalizeDisplayTypeName('graph')).toBe('Graph');
    expect(NormalizeDisplayTypeName('hierarchy')).toBe('Hierarchy');
    expect(NormalizeDisplayTypeName('tree')).toBe('Hierarchy');
    expect(NormalizeDisplayTypeName('unknown')).toBe('Grid');
  });

  it('uses canonical L0 MJCancellableEventArgs for BeforeViewTypeChangeEventArgs', () => {
    const args = new BeforeViewTypeChangeEventArgs('DataViewer', 'Grid', 'Kanban');
    expect(args).toBeInstanceOf(MJCancellableEventArgs);
    expect(args.Cancel).toBe(false);
    expect(args.CurrentViewType).toBe('Grid');
    expect(args.NextViewType).toBe('Kanban');
    args.Cancel = true;
    expect(args.Cancel).toBe(true);
  });

  it('DataViewer delegates to the chosen pure L1R widget and omits FLS-denied fields from rows', () => {
    const registry = CreateMJDisplayRegistry(createStubReact(), createStubPureWidgets());
    const rendered = registry.DataViewer({
      Data: [{ ID: '1', Name: 'Alpha', Secret: 'hidden' }],
      Schema: {
        Name: 'Deals',
        SourceKind: 'query',
        DeniedFieldNames: ['Secret'],
        Fields: [
          { Name: 'ID', DisplayName: 'ID', DataType: 'string', IsKey: true },
          { Name: 'Name', DisplayName: 'Name', DataType: 'string' },
          { Name: 'Secret', DisplayName: 'Secret', DataType: 'string' },
        ],
      },
      ViewType: 'Kanban',
      DisplayConfiguration: {
        viewTypeConfigs: [{ viewTypeId: 'Kanban', config: { groupByField: 'Name' } }],
      },
    }) as { props: Record<string, unknown>; children: Array<{ type: unknown; props: Record<string, unknown> }> };

    expect(rendered.props['data-view-type']).toBe('Kanban');
    const widgetNode = rendered.children.at(-1);
    expect(widgetNode?.props['Config']).toEqual({ groupByField: 'Name' });
    expect(widgetNode?.props['Data']).toEqual([{ ID: '1', Name: 'Alpha' }]);
  });
});
