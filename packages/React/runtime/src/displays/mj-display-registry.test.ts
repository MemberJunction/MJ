/**
 * @vitest-environment jsdom
 */
import { describe, it, expect, vi, afterEach } from 'vitest';
import * as React from 'react';
import { flushSync } from 'react-dom';
import { createRoot, type Root } from 'react-dom/client';
import { MJCancellableEventArgs } from '@memberjunction/display-core';
import type { ComponentUtilities, SimpleUserViewInfo } from '@memberjunction/interactive-component-types';
import {
  ALL_DISPLAY_COMPONENT_NAMES,
  BeforeViewTypeChangeEventArgs,
  CANONICAL_VIEW_TYPE_IDS,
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

  it('resolves canonical MJ: View Types UUIDs (case-insensitive) via FindViewTypeConfigEntry (F-4)', () => {
    expect(NormalizeDisplayTypeName(CANONICAL_VIEW_TYPE_IDS.Kanban)).toBe('Kanban');
    expect(NormalizeDisplayTypeName(CANONICAL_VIEW_TYPE_IDS.Kanban.toLowerCase())).toBe('Kanban');
    expect(NormalizeDisplayTypeName(CANONICAL_VIEW_TYPE_IDS.Chart)).toBe('Chart');

    const registry = CreateMJDisplayRegistry(createStubReact(), createStubPureWidgets());
    const rendered = registry.DataViewer({
      Data: [{ ID: '1', Name: 'Alpha', Status: 'Open' }],
      ViewType: CANONICAL_VIEW_TYPE_IDS.Kanban.toLowerCase(),
      DisplayConfiguration: {
        viewTypeConfigs: [
          {
            viewTypeId: CANONICAL_VIEW_TYPE_IDS.Kanban,
            config: { groupByField: 'Status', titleField: 'Name' },
          },
        ],
      },
    }) as { props: Record<string, unknown>; children: Array<{ type: unknown; props: Record<string, unknown> }> };

    expect(rendered.props['data-view-type']).toBe('Kanban');
    expect(rendered.children.at(-1)?.props['Config']).toEqual({
      groupByField: 'Status',
      titleField: 'Name',
    });
  });

  describe('DOM behavior — filter isolation, pill refetch, listEntity, and async ViewTypeID sync (F-2, F-4)', () => {
    const roots: Root[] = [];
    const containers: HTMLElement[] = [];

    afterEach(() => {
      for (const root of roots.splice(0)) root.unmount();
      for (const el of containers.splice(0)) el.remove();
    });

    function mount(element: React.ReactElement): { container: HTMLElement; root: Root } {
      const container = document.createElement('div');
      document.body.appendChild(container);
      containers.push(container);
      const root = createRoot(container);
      roots.push(root);
      flushSync(() => root.render(element));
      return { container, root };
    }

    /** Waits for a result instead of a fixed time, so a busy CI machine can't fail the test. */
    function waitForResult<T>(check: () => T): Promise<T> {
      return vi.waitFor(check, { timeout: 10_000, interval: 5 });
    }

    it('UserViewViewer isolates draftFilter per view, refetches on pill removal, derives listEntity from result.View.Entity, and honors async ViewTypeID (F-2, F-4)', async () => {
      const filterA = { logic: 'and' as const, filters: [{ field: 'Status', operator: 'eq' as const, value: 'Open' }] };
      const filterB = { logic: 'and' as const, filters: [{ field: 'Region', operator: 'eq' as const, value: 'West' }] };

      const viewA: SimpleUserViewInfo = {
        ID: 'view-a',
        Name: 'Open Deals',
        EntityID: 'ent-1',
        Entity: 'Deals',
        IsShared: true,
        IsDefault: false,
        UserID: 'u1',
        UserCanView: true,
        UserCanEdit: false,
        UserCanDelete: false,
        FilterState: filterA,
        ViewTypeID: CANONICAL_VIEW_TYPE_IDS.Kanban,
        DisplayState: {
          viewTypeConfigs: [{ viewTypeId: CANONICAL_VIEW_TYPE_IDS.Kanban, config: { groupByField: 'Status' } }],
        },
      };
      const viewB: SimpleUserViewInfo = {
        ID: 'view-b',
        Name: 'West Deals',
        EntityID: 'ent-1',
        Entity: 'Deals',
        IsShared: true,
        IsDefault: false,
        UserID: 'u1',
        UserCanView: true,
        UserCanEdit: false,
        UserCanDelete: false,
        FilterState: filterB,
        ViewTypeID: CANONICAL_VIEW_TYPE_IDS.Grid,
      };

      const executeCalls: Array<Record<string, unknown>> = [];
      const listViewsForEntity = vi.fn(async () => [viewA, viewB]);

      const mockUtilities = {
        views: {
          ExecuteView: vi.fn(async (params: Record<string, unknown>) => {
            executeCalls.push({ ...params });
            const chosen = params['viewId'] === 'view-b' ? viewB : viewA;
            return {
              View: chosen,
              RunViewResult: {
                Success: true,
                Results: [{ ID: '1', Name: 'Deal 1', Status: 'Open', Region: 'West' }],
                RowCount: 1,
                TotalRowCount: 1,
                ExecutionTime: 1,
                ErrorMessage: '',
              },
              TotalRowCount: 1,
            };
          }),
          ListViewsForEntity: listViewsForEntity,
          BuildFilterPills: (filter: { filters?: Array<{ field?: string; operator?: string; value?: unknown }> } | null) =>
            (filter?.filters ?? []).map((f, idx) => ({
              Id: `pill-${idx}`,
              Path: [idx],
              Field: String(f.field ?? ''),
              Operator: String(f.operator ?? 'eq'),
              Label: `${f.field} = ${String(f.value)}`,
              Removable: true,
            })),
          RemoveFilterPill: () => null,
        },
      } as unknown as ComponentUtilities;

      const domPureWidgets: Record<string, (props: Record<string, unknown>) => React.ReactElement> = {};
      for (const name of PURE_DISPLAY_COMPONENT_NAMES) {
        domPureWidgets[name] = () => React.createElement('div', { 'data-widget': name }, name);
      }
      const registry = CreateMJDisplayRegistry(
        React as unknown as DisplayReactRuntime,
        domPureWidgets as unknown as PureDisplayWidgetMap,
      );

      // Mount with ONLY ViewID (no EntityName, no ViewType prop)
      const { container } = mount(
        React.createElement(registry.UserViewViewer as unknown as React.FunctionComponent<Record<string, unknown>>, {
          ViewID: 'view-a',
          Utilities: mockUtilities,
          ShowViewSwitcher: true,
          ShowFilterPills: true,
        }),
      );

      // DataViewer shows Grid until the loaded view's type reaches it
      const viewType = () => container.querySelector('[data-testid="mj-data-viewer"]')?.getAttribute('data-view-type');

      // ListViewsForEntity resolved from result.View.Entity ('Deals')
      await waitForResult(() => expect(listViewsForEntity).toHaveBeenCalledWith('Deals'));
      // Async loaded ViewTypeID (Kanban UUID) drove DataViewer modality
      await waitForResult(() => expect(viewType()).toBe('Kanban'));
      // Initial ExecuteView sent null draftFilter
      expect(executeCalls[0]?.['draftFilter']).toBeNull();

      // Remove the filter pill on view A -> must refetch immediately with replaceViewWhereClause: true
      const removeBtn = await waitForResult(() => {
        const button = container.querySelector<HTMLButtonElement>('button[aria-label*="Remove filter Status"]');
        expect(button).toBeTruthy();
        return button;
      });
      flushSync(() => removeBtn!.click());
      await waitForResult(() => expect(executeCalls.length).toBeGreaterThanOrEqual(2));
      const lastRefetch = executeCalls[executeCalls.length - 1];
      expect(lastRefetch?.['viewId']).toBe('view-a');
      expect(lastRefetch?.['draftFilter']).toBeNull();
      expect(lastRefetch?.['replaceViewWhereClause']).toBe(true);

      // Switch to view B -> must NOT send view A's draft filter or replaceViewWhereClause
      const select = await waitForResult(() => {
        const element = container.querySelector<HTMLSelectElement>('select[aria-label="Select Saved View"]');
        expect(element).toBeTruthy();
        return element;
      });
      flushSync(() => {
        select!.value = 'view-b';
        select!.dispatchEvent(new Event('change', { bubbles: true }));
      });
      await waitForResult(() => expect(viewType()).toBe('Grid'));

      const viewBCall = executeCalls.find((c) => c['viewId'] === 'view-b');
      expect(viewBCall).toBeDefined();
      expect(viewBCall?.['draftFilter']).toBeNull();
      expect(viewBCall?.['replaceViewWhereClause']).toBeUndefined();
      expect(container.querySelector('[data-testid="mj-data-viewer"]')?.getAttribute('data-view-type')).toBe('Grid');
    }, 30_000);

    it('forwards PageSize into UserViewViewer DataGrid Config.pageSize while allowing explicit Config.pageSize to override', async () => {
      const capturedGridConfigs: Array<Record<string, unknown> | undefined> = [];
      const mockUtilities = {
        views: {
          ExecuteView: async () => ({
            View: { ID: 'v-page', Name: 'Paged View', Entity: 'Deals', ViewTypeID: CANONICAL_VIEW_TYPE_IDS.Grid },
            RunViewResult: { Success: true, Results: [{ ID: '1', Name: 'Alpha' }] },
            TotalRowCount: 1,
            EffectiveFilter: null,
          }),
          ListViewsForEntity: async () => [],
          BuildFilterPills: () => [],
          RemoveFilterPill: () => null,
        },
      } as unknown as ComponentUtilities;

      const domPureWidgets: Record<string, (props: Record<string, unknown>) => React.ReactElement> = {};
      for (const name of PURE_DISPLAY_COMPONENT_NAMES) {
        domPureWidgets[name] = (props: Record<string, unknown>) => {
          if (name === 'DataGrid') {
            capturedGridConfigs.push(props['Config'] as Record<string, unknown> | undefined);
          }
          return React.createElement('div', { 'data-widget': name }, name);
        };
      }
      const registry = CreateMJDisplayRegistry(
        React as unknown as DisplayReactRuntime,
        domPureWidgets as unknown as PureDisplayWidgetMap,
      );

      mount(
        React.createElement(registry.UserViewViewer as unknown as React.FunctionComponent<Record<string, unknown>>, {
          ViewID: 'v-page',
          PageSize: 40,
          Utilities: mockUtilities,
        }),
      );
      await waitForResult(() => expect(capturedGridConfigs.at(-1)?.['pageSize']).toBe(40));

      // Explicit Config.pageSize wins over top-level PageSize
      mount(
        React.createElement(registry.UserViewViewer as unknown as React.FunctionComponent<Record<string, unknown>>, {
          ViewID: 'v-page',
          PageSize: 40,
          Config: { pageSize: 15 },
          Utilities: mockUtilities,
        }),
      );
      await waitForResult(() => expect(capturedGridConfigs.at(-1)?.['pageSize']).toBe(15));
    });
  });
});
