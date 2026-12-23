/**
 * @vitest-environment jsdom
 */
import { describe, it, expect, vi, afterEach } from 'vitest';
import * as React from 'react';
import { flushSync } from 'react-dom';
import { createRoot, type Root } from 'react-dom/client';
import ts from 'typescript';
import {
  EntityInfo,
  QueryFieldInfo,
  QueryInfo,
  UserInfo,
} from '@memberjunction/core';
import { MJUserViewEntityExtended, UserViewEngine } from '@memberjunction/core-entities';
import { UUIDsEqual } from '@memberjunction/global';
import type { ComponentDataRequirements, JsonObject } from '@memberjunction/interactive-component-types';
import {
  ALL_DISPLAY_COMPONENT_NAMES,
  UI_PRIMITIVE_COMPONENT_NAMES,
} from '@memberjunction/react-runtime';
import {
  BuildHostDisplayRegistry,
  BuildHostPrimitiveRegistry,
  CreateHostUIBundle,
  GetInjectedDisplayNames,
  GetInjectedPrimitiveNames,
} from '../lib/displays/host-registries';
import {
  BridgeDataProvider,
  BridgeHostDispatcher,
  type SandboxHostMetadataProvider,
  type SandboxHostRunQueryRunner,
} from '../lib/sandbox/bridge-data-provider';
import { ComponentAccessPolicy } from '../lib/sandbox/component-access-policy';
import { BootstrapSandboxFrame } from '../lib/sandbox/sandbox-frame-bootstrap';
import {
  CreateInitMessage,
  WebViewSandboxTransport,
  type WebViewBridgeEndpoint,
} from '../lib/sandbox/sandbox-protocol';

function compileGenericTsxWrapper(slug: string, reactLib: typeof React): React.FunctionComponent<Record<string, unknown>> {
  const cwd = ts.sys.getCurrentDirectory().replace(/\\/g, '/');
  const filePath = `${cwd}/../../../../metadata/components/code/generic/${slug}.tsx`;
  const source = ts.sys.readFile(filePath, 'utf8');
  if (!source) {
    throw new Error(`Could not read generic TSX wrapper at ${filePath}`);
  }
  const transpiled = ts.transpileModule(source, {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2020,
      jsx: ts.JsxEmit.React,
    },
  });
  const fnNameMatch = /function\s+([A-Za-z0-9_]+)\s*\(/.exec(source);
  if (!fnNameMatch) {
    throw new Error(`Could not find component function name in ${slug}.tsx`);
  }
  const factory = new Function('React', `${transpiled.outputText}\nreturn ${fnNameMatch[1]};`);
  return factory(reactLib) as React.FunctionComponent<Record<string, unknown>>;
}

function createConnectedPair(channelId: string) {
  const hostListeners = new Set<(raw: string | JsonObject) => void>();
  const frameListeners = new Set<(raw: string | JsonObject) => void>();

  const hostEndpoint: WebViewBridgeEndpoint = {
    PostMessage: (json) => frameListeners.forEach((fn) => fn(json)),
    Subscribe: (fn) => {
      hostListeners.add(fn);
      return () => hostListeners.delete(fn);
    },
  };
  const frameEndpoint: WebViewBridgeEndpoint = {
    PostMessage: (json) => hostListeners.forEach((fn) => fn(json)),
    Subscribe: (fn) => {
      frameListeners.add(fn);
      return () => frameListeners.delete(fn);
    },
  };

  return {
    hostTransport: new WebViewSandboxTransport(hostEndpoint, channelId),
    frameTransport: new WebViewSandboxTransport(frameEndpoint, channelId),
  };
}

describe('ng-react host registries (props.primitives + props.displays) & bridged utilities.queries / SearchViews', () => {
  const roots: Root[] = [];
  const containers: HTMLElement[] = [];

  afterEach(() => {
    for (const root of roots.splice(0)) root.unmount();
    for (const el of containers.splice(0)) el.remove();
  });

  function renderIntoDom(element: React.ReactElement): HTMLElement {
    const container = document.createElement('div');
    document.body.appendChild(container);
    containers.push(container);
    const root = createRoot(container);
    roots.push(root);
    flushSync(() => root.render(element));
    return container;
  }

  it('auto-injects all 17 primitives and all 18 display components (13 pure + RecordCard + TreeView + DataViewer + UserViewViewer + QueryViewer)', () => {
    const primitives = BuildHostPrimitiveRegistry();
    const displays = BuildHostDisplayRegistry(React);
    const bundle = CreateHostUIBundle(React);

    for (const name of UI_PRIMITIVE_COMPONENT_NAMES) {
      expect(typeof primitives[name]).toBe('function');
      expect(typeof bundle.primitives[name]).toBe('function');
    }
    for (const name of ALL_DISPLAY_COMPONENT_NAMES) {
      expect(displays[name], `displays.${name}`).toBeDefined();
      expect(bundle.displays[name], `bundle.displays.${name}`).toBeDefined();
    }

    // Smoke-render DataViewer with real DisplayReact KanbanBoard
    const container = renderIntoDom(
      React.createElement(displays.DataViewer as unknown as React.FunctionComponent<Record<string, unknown>>, {
        Data: [
          { ID: '1', Name: 'Alpha', Status: 'Open' },
          { ID: '2', Name: 'Beta', Status: 'Done' },
        ],
        ViewType: 'Kanban',
        Config: { groupByField: 'Status', titleField: 'Name' },
      }),
    );
    expect(container.querySelector('[data-testid="mj-data-viewer"]')?.getAttribute('data-view-type')).toBe('Kanban');
    expect(container.textContent).toContain('Alpha');
    expect(container.textContent).toContain('Beta');
  });

  it('bridges utilities.queries (GetQuery, ListQueries, SearchQueries, ExecuteQuery) and utilities.views.SearchViews with policy + FLS', async () => {
    const repRoleId = '11111111-aaaa-0000-0000-000000000002';
    const restrictedUser = new UserInfo(undefined, {
      ID: '22222222-bbbb-0000-0000-000000000001',
      Name: 'Sales Rep',
      Email: 'rep@example.com',
      UserRoles: [{ UserID: '22222222-bbbb-0000-0000-000000000001', RoleID: repRoleId, Role: 'SalesRep' }],
    });

    const dealsEntity = new EntityInfo({
      ID: '33333333-cccc-0000-0000-000000000001',
      Name: 'Deals',
      BaseView: 'vwDeals',
      BaseTable: 'Deal',
      SchemaName: 'crm',
      EnableFieldLevelSecurity: true,
      Fields: [
        { ID: '44444444-0000-0000-0000-000000000001', EntityID: '33333333-cccc-0000-0000-000000000001', Name: 'ID', Type: 'uniqueidentifier', IsPrimaryKey: true, Sequence: 1 },
        { ID: '44444444-0000-0000-0000-000000000002', EntityID: '33333333-cccc-0000-0000-000000000001', Name: 'Stage', Type: 'nvarchar', Sequence: 2 },
        { ID: '44444444-0000-0000-0000-000000000003', EntityID: '33333333-cccc-0000-0000-000000000001', Name: 'Amount', Type: 'decimal', Sequence: 3 },
        { ID: '44444444-0000-0000-0000-000000000004', EntityID: '33333333-cccc-0000-0000-000000000001', Name: 'SecretMargin', Type: 'decimal', Sequence: 4 },
      ],
      Permissions: [{ RoleID: repRoleId, CanRead: true, CanCreate: false, CanUpdate: false, CanDelete: false }],
    });
    dealsEntity.GetDeniedReadFields = vi.fn(() => new Set(['secretmargin']));

    const allowedQuery = {
      ID: '55555555-0000-0000-0000-000000000001',
      Name: 'Pipeline Summary',
      Description: 'Deals by stage',
      CategoryID: '66666666-0000-0000-0000-000000000001',
      CategoryPath: 'Sales',
      Status: 'Approved',
      ViewTypeID: 'vt-chart',
      DisplayState: JSON.stringify({
        viewTypeConfigs: [{ viewTypeId: 'vt-chart', config: { chartType: 'bar', categoryField: 'Stage', valueField: 'Amount', seriesField: 'SecretMargin' } }],
      }),
      Fields: [
        { Name: 'Stage', SQLBaseType: 'nvarchar', SourceEntityID: dealsEntity.ID, SourceEntity: 'Deals', SourceFieldName: 'Stage', Sequence: 1 } as QueryFieldInfo,
        { Name: 'Amount', SQLBaseType: 'decimal', SourceEntityID: dealsEntity.ID, SourceEntity: 'Deals', SourceFieldName: 'Amount', IsSummary: true, Sequence: 2 } as QueryFieldInfo,
        { Name: 'SecretMargin', SQLBaseType: 'decimal', SourceEntityID: dealsEntity.ID, SourceEntity: 'Deals', SourceFieldName: 'SecretMargin', Sequence: 3 } as QueryFieldInfo,
      ],
      Parameters: [],
      UserHasRunPermissions: vi.fn(() => true),
    } as unknown as QueryInfo;

    const readOnlyQuery = {
      ...allowedQuery,
      ID: '55555555-0000-0000-0000-000000000002',
      Name: 'ReadOnly Meta Query',
    } as unknown as QueryInfo;

    const hiddenQuery = {
      ...allowedQuery,
      ID: '55555555-0000-0000-0000-000000000003',
      Name: 'Undeclared Secret Query',
    } as unknown as QueryInfo;

    const provider: SandboxHostMetadataProvider = {
      CurrentUser: restrictedUser,
      Entities: [dealsEntity],
      Queries: [allowedQuery, readOnlyQuery, hiddenQuery],
      EntityByName: (name) => (name === 'Deals' ? dealsEntity : undefined),
      EntityByID: (id) => (UUIDsEqual(id, dealsEntity.ID) ? dealsEntity : undefined),
      GetEntityObject: async () => {
        throw new Error('Unused');
      },
    };

    const runQueryRunner: SandboxHostRunQueryRunner = {
      RunQuery: vi.fn(async (p) => ({
        QueryID: p.QueryID ?? '',
        QueryName: p.QueryName ?? '',
        Success: true,
        Results: [{ Stage: 'Won', Amount: 99000, SecretMargin: 72 }],
        RowCount: 1,
        TotalRowCount: 1,
        ExecutionTime: 4,
        ErrorMessage: '',
      })),
    };

    const requirements: ComponentDataRequirements = {
      mode: 'hybrid',
      entities: [{ name: 'Deals', displayFields: ['ID', 'Stage', 'Amount'], fieldMetadata: [], permissionLevelNeeded: ['read'] }],
      queries: [
        { queryId: allowedQuery.ID, name: 'Pipeline Summary', categoryPath: 'Sales', fields: [], entityNames: ['Deals'] },
        { queryId: readOnlyQuery.ID, name: 'ReadOnly Meta Query', categoryPath: 'Sales', fields: [], entityNames: ['Deals'], allowExecute: false },
      ],
      views: [{ viewId: 'aaaaaaaa-0000-0000-0000-000000000001', entityName: 'Deals' }],
    };

    const policy = new ComponentAccessPolicy(requirements);
    const { hostTransport, frameTransport } = createConnectedPair('chan-queries-s11');
    const dispatcher = new BridgeHostDispatcher(hostTransport, policy, {
      Provider: provider,
      RunQueryRunner: runQueryRunner,
    });
    const bridge = new BridgeDataProvider(frameTransport, {
      Entities: dispatcher.SerializePermittedEntityMetadata(),
      AccessPolicy: policy,
    });

    const visibleView = {
      ID: 'aaaaaaaa-0000-0000-0000-000000000001',
      Name: 'Pipeline Deals',
      Description: 'Open pipeline',
      EntityID: dealsEntity.ID,
      Entity: 'Deals',
      IsShared: true,
      IsDefault: false,
      UserID: restrictedUser.ID,
      UserCanView: true,
      UserCanEdit: false,
      UserCanDelete: false,
      ViewTypeID: 'vt-kanban',
    } as MJUserViewEntityExtended;

    const cfgSpy = vi.spyOn(UserViewEngine.Instance, 'Config').mockResolvedValue();
    const allSpy = vi.spyOn(UserViewEngine.Instance, 'AllViews', 'get').mockReturnValue([visibleView]);

    try {
      const utilities = bridge.CreateUtilities();

      // SearchViews
      const viewMatches = await utilities.views!.SearchViews({ searchText: 'pipeline', entityName: 'Deals' });
      expect(viewMatches.map((v) => v.ID)).toEqual([visibleView.ID]);

      // ListQueries & SearchQueries return only policy-declared queries, with FLS scrubbed
      const listed = await utilities.queries!.ListQueries();
      expect(listed.map((q) => q.ID).sort()).toEqual([allowedQuery.ID, readOnlyQuery.ID].sort());

      const searched = await utilities.queries!.SearchQueries('pipeline');
      expect(searched.map((q) => q.ID)).toEqual([allowedQuery.ID]);
      expect(searched[0].Fields.map((f) => f.Name)).not.toContain('SecretMargin');

      // ExecuteQuery returns rows + Schema + DisplayConfiguration with SecretMargin scrubbed
      const exec = await utilities.queries!.ExecuteQuery({ queryId: allowedQuery.ID, queryName: 'Pipeline Summary' });
      expect(exec.RunQueryResult.Success).toBe(true);
      expect(exec.RunQueryResult.Results).toEqual([{ Stage: 'Won', Amount: 99000 }]);
      expect(exec.Schema?.DeniedFieldNames).toEqual(['SecretMargin']);
      expect(exec.DisplayConfiguration?.viewTypeConfigs?.[0].config).toEqual({
        chartType: 'bar',
        categoryField: 'Stage',
        valueField: 'Amount',
      });

      // allowExecute: false fails closed via ExecuteQuery AND via rq.RunQuery (F-6)
      const readOnlyExec = await utilities.queries!.ExecuteQuery({ queryId: readOnlyQuery.ID, queryName: 'ReadOnly Meta Query' });
      expect(readOnlyExec.RunQueryResult.Success).toBe(false);
      expect(readOnlyExec.RunQueryResult.ErrorMessage).toContain('allowExecute: false');

      const deniedByName = await utilities.rq!.RunQuery({ QueryName: 'ReadOnly Meta Query', CategoryPath: 'Sales' });
      expect(deniedByName.Success).toBe(false);
      expect(deniedByName.ErrorMessage).toContain('allowExecute: false');

      const deniedByIdOnly = await utilities.rq!.RunQuery({ QueryID: readOnlyQuery.ID });
      expect(deniedByIdOnly.Success).toBe(false);
      expect(deniedByIdOnly.ErrorMessage).toContain('allowExecute: false');
      expect(runQueryRunner.RunQuery).toHaveBeenCalledTimes(1); // Only allowedQuery ever ran

      // Undeclared query fails closed
      await expect(utilities.queries!.GetQuery({ queryId: hiddenQuery.ID, queryName: 'Undeclared Secret Query' })).rejects.toThrow();
    } finally {
      cfgSpy.mockRestore();
      allSpy.mockRestore();
      bridge.Dispose();
      dispatcher.Dispose();
    }
  });

  it('caches host registries per React instance so re-renders preserve DataViewer state (F-5)', () => {
    const firstDisplays = BuildHostDisplayRegistry(React);
    const secondDisplays = BuildHostDisplayRegistry(React);
    const firstPrimitives = BuildHostPrimitiveRegistry();
    const secondPrimitives = BuildHostPrimitiveRegistry();

    expect(secondDisplays).toBe(firstDisplays);
    expect(secondPrimitives).toBe(firstPrimitives);

    const otherReact = { ...React };
    expect(BuildHostDisplayRegistry(otherReact)).not.toBe(firstDisplays);

    const container = document.createElement('div');
    document.body.appendChild(container);
    containers.push(container);
    const root = createRoot(container);
    roots.push(root);

    const rows = [
      { ID: '1', Name: 'Alpha', Status: 'Open', Amount: 10 },
      { ID: '2', Name: 'Beta', Status: 'Done', Amount: 20 },
    ];

    const renderWithProps = (savedSettings: Record<string, unknown>) => {
      const displays = BuildHostDisplayRegistry(React);
      flushSync(() =>
        root.render(
          React.createElement(displays.DataViewer as unknown as React.FunctionComponent<Record<string, unknown>>, {
            Data: rows,
            SavedUserSettings: savedSettings,
            Config: { groupByField: 'Status', titleField: 'Name' },
          }),
        ),
      );
    };

    renderWithProps({ theme: 'light' });
    const kanbanTab = container.querySelector<HTMLButtonElement>('[data-testid="mj-data-viewer-tab-kanban"]');
    expect(kanbanTab).toBeTruthy();
    flushSync(() => kanbanTab!.click());
    expect(container.querySelector('[data-testid="mj-data-viewer"]')?.getAttribute('data-view-type')).toBe('Kanban');

    // Re-render with updated props -> state must remain 'Kanban' (no remount)
    renderWithProps({ theme: 'dark' });
    expect(container.querySelector('[data-testid="mj-data-viewer"]')?.getAttribute('data-view-type')).toBe('Kanban');
  });

  it('renders EntityDataGrid in kanban and pivot mode with injected displays and fails safely when absent (F-1)', async () => {
    const KanbanWrapper = compileGenericTsxWrapper('kanban-board', React);
    const PivotWrapper = compileGenericTsxWrapper('pivot-matrix', React);
    const UserViewWrapper = compileGenericTsxWrapper('user-view-viewer', React);
    const EntityDataGridComp = compileGenericTsxWrapper('entity-data-grid', React);

    // Without displays, thin wrappers render safe fallback alerts instead of throwing TypeError
    const noDisplayKanban = renderIntoDom(React.createElement(KanbanWrapper, { records: [] }));
    expect(noDisplayKanban.querySelector('[data-testid="mj-kanban-board-unavailable"]')).toBeTruthy();
    const noDisplayPivot = renderIntoDom(React.createElement(PivotWrapper, { records: [] }));
    expect(noDisplayPivot.querySelector('[data-testid="mj-pivot-matrix-unavailable"]')).toBeTruthy();
    const noDisplayViewer = renderIntoDom(React.createElement(UserViewWrapper, {}));
    expect(noDisplayViewer.querySelector('[data-testid="mj-user-view-viewer-unavailable"]')).toBeTruthy();

    const displays = BuildHostDisplayRegistry(React);
    const primitives = BuildHostPrimitiveRegistry();
    const sampleRows = [
      { ID: '1', Name: 'Alpha', Status: 'Open', Amount: 100 },
      { ID: '2', Name: 'Beta', Status: 'Won', Amount: 250 },
    ];
    const mockUtilities = {
      md: {
        Entities: [
          {
            ID: 'ent-deals',
            Name: 'Deals',
            Fields: [
              { Name: 'ID', IsPrimaryKey: true },
              { Name: 'Name', IsNameField: true },
              { Name: 'Status', Type: 'nvarchar' },
              { Name: 'Amount', Type: 'decimal' },
            ],
          },
        ],
      },
      rv: {
        RunView: vi.fn(async () => ({
          Success: true,
          Results: sampleRows,
          RowCount: 2,
          TotalRowCount: 2,
          ExecutionTime: 1,
          ErrorMessage: '',
        })),
      },
    };

    const kanbanContainer = renderIntoDom(
      React.createElement(EntityDataGridComp, {
        entityName: 'Deals',
        viewMode: 'kanban',
        kanbanGroupByField: 'Status',
        utilities: mockUtilities,
        primitives,
        displays,
        components: { KanbanBoard: KanbanWrapper, PivotMatrix: PivotWrapper },
      }),
    );
    await new Promise((r) => setTimeout(r, 10));
    flushSync(() => {});
    await new Promise((r) => setTimeout(r, 10));
    flushSync(() => {});
    expect(kanbanContainer.querySelector('[data-testid="mj-kanban-board"]')).toBeTruthy();
    expect(kanbanContainer.textContent).toContain('Alpha');

    const pivotContainer = renderIntoDom(
      React.createElement(EntityDataGridComp, {
        entityName: 'Deals',
        viewMode: 'pivot',
        pivotConfig: { rowFields: ['Status'], columnFields: [] },
        utilities: mockUtilities,
        primitives,
        displays,
        components: { KanbanBoard: KanbanWrapper, PivotMatrix: PivotWrapper },
      }),
    );
    await new Promise((r) => setTimeout(r, 10));
    flushSync(() => {});
    await new Promise((r) => setTimeout(r, 10));
    flushSync(() => {});
    expect(pivotContainer.querySelector('[data-testid="mj-pivot-matrix"]')).toBeTruthy();
  });

  it('bootstraps iframe sandbox frame props.primitives & props.displays from init payload (F-7)', async () => {
    const { hostTransport, frameTransport } = createConnectedPair('chan-frame-boot-s11');
    const policy = new ComponentAccessPolicy({
      mode: 'views',
      entities: [{ name: 'Deals', displayFields: ['ID', 'Name', 'Status'], fieldMetadata: [], permissionLevelNeeded: ['read'] }],
      queries: [],
    });
    const dispatcher = new BridgeHostDispatcher(hostTransport, policy, {});
    const initMsg = CreateInitMessage('chan-frame-boot-s11', {
      ComponentName: 'SandboxedDisplay',
      Code: 'export default () => null;',
      Language: 'tsx',
      ComponentProps: { title: 'Hello', displays: 'shadow-attempt' },
      InjectedPrimitives: [...GetInjectedPrimitiveNames()],
      InjectedDisplays: [...GetInjectedDisplayNames()],
    });

    const frameCtx = BootstrapSandboxFrame(initMsg.Payload, frameTransport, React, { AccessPolicy: policy });
    try {
      // Host-isolated registries cannot be shadowed by ComponentProps
      expect(frameCtx.Props['title']).toBe('Hello');
      expect(typeof (frameCtx.Displays as Record<string, unknown>)['DataViewer']).toBe('function');
      expect(frameCtx.Props['displays']).toBe(frameCtx.Displays);
      expect(frameCtx.Props['primitives']).toBe(frameCtx.Primitives);

      const DataViewer = frameCtx.Displays.DataViewer as unknown as React.FunctionComponent<Record<string, unknown>>;
      const container = renderIntoDom(
        React.createElement(DataViewer, {
          Data: [{ ID: '1', Name: 'Framed Alpha', Status: 'Open' }],
          ViewType: 'Kanban',
          Config: { groupByField: 'Status', titleField: 'Name' },
          Utilities: frameCtx.Utilities,
        }),
      );
      expect(container.querySelector('[data-testid="mj-data-viewer"]')?.getAttribute('data-view-type')).toBe('Kanban');
      expect(container.textContent).toContain('Framed Alpha');
    } finally {
      frameCtx.Dispose();
      dispatcher.Dispose();
    }
  });
});
