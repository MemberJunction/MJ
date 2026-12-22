/**
 * @vitest-environment jsdom
 */
import { describe, it, expect, vi, afterEach } from 'vitest';
import * as React from 'react';
import { flushSync } from 'react-dom';
import { createRoot, type Root } from 'react-dom/client';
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
} from '../lib/displays/host-registries';
import {
  BridgeDataProvider,
  BridgeHostDispatcher,
  type SandboxHostMetadataProvider,
  type SandboxHostRunQueryRunner,
} from '../lib/sandbox/bridge-data-provider';
import { ComponentAccessPolicy } from '../lib/sandbox/component-access-policy';
import {
  WebViewSandboxTransport,
  type WebViewBridgeEndpoint,
} from '../lib/sandbox/sandbox-protocol';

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

      // allowExecute: false fails closed
      const readOnlyExec = await utilities.queries!.ExecuteQuery({ queryId: readOnlyQuery.ID, queryName: 'ReadOnly Meta Query' });
      expect(readOnlyExec.RunQueryResult.Success).toBe(false);
      expect(readOnlyExec.RunQueryResult.ErrorMessage).toContain('allowExecute: false');

      // Undeclared query fails closed
      await expect(utilities.queries!.GetQuery({ queryId: hiddenQuery.ID, queryName: 'Undeclared Secret Query' })).rejects.toThrow();
    } finally {
      cfgSpy.mockRestore();
      allSpy.mockRestore();
      bridge.Dispose();
      dispatcher.Dispose();
    }
  });
});
