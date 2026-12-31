import { describe, it, expect, vi } from 'vitest';
import {
  EntityFieldTSType,
  EntityInfo,
  RunViewParams,
  UserInfo,
} from '@memberjunction/core';
import { MJUserViewEntityExtended, UserViewEngine } from '@memberjunction/core-entities';
import { UUIDsEqual } from '@memberjunction/global';
import { ComponentDataRequirements, JsonObject } from '@memberjunction/interactive-component-types';
import {
  BridgeDataProvider,
  BridgeHostDispatcher,
  SandboxHostMetadataProvider,
  SandboxHostRunViewRunner,
  SerializeEntityMetadata,
} from './bridge-data-provider';
import { ComponentAccessPolicy } from './component-access-policy';
import {
  CreateInitMessage,
  ValidateSandboxMessage,
  WebViewBridgeEndpoint,
  WebViewSandboxTransport,
} from './sandbox-protocol';

function createConnectedPair(channelId: string): {
  hostTransport: WebViewSandboxTransport;
  frameTransport: WebViewSandboxTransport;
} {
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

/** Which mechanism withholds `InternalMarginPct` from the restricted user. */
type DenialKind = 'field-security' | 'declared-column';

function buildFlsFixture(kind: DenialKind = 'field-security'): {
  dealsEntity: EntityInfo;
  payrollEntity: EntityInfo;
  restrictedUser: UserInfo;
  provider: SandboxHostMetadataProvider;
} {
  const adminRoleId = '11111111-aaaa-aaaa-aaaa-000000000001';
  const repRoleId = '11111111-aaaa-aaaa-aaaa-000000000002';

  const restrictedUser = new UserInfo(undefined, {
    ID: '22222222-bbbb-bbbb-bbbb-000000000001',
    Name: 'Sales Rep',
    Email: 'rep@example.com',
    UserRoles: [{ UserID: '22222222-bbbb-bbbb-bbbb-000000000001', RoleID: repRoleId, Role: 'SalesRep' }],
  });

  const dealsEntity = new EntityInfo({
    ID: '33333333-cccc-cccc-cccc-000000000001',
    Name: 'Deals',
    DisplayName: 'CRM Deals',
    Description: 'Active revenue opportunities',
    BaseView: 'vwDeals',
    BaseTable: 'Deal',
    SchemaName: 'crm',
    EnableFieldLevelSecurity: kind === 'field-security',
    Fields: [
      {
        ID: '44444444-0000-0000-0000-000000000001',
        EntityID: '33333333-cccc-cccc-cccc-000000000001',
        Name: 'ID',
        DisplayName: 'Deal ID',
        Type: 'uniqueidentifier',
        IsPrimaryKey: true,
        AllowsNull: false,
        Sequence: 1,
        DefaultInView: false,
      },
      {
        ID: '44444444-0000-0000-0000-000000000002',
        EntityID: '33333333-cccc-cccc-cccc-000000000001',
        Name: 'Name',
        DisplayName: 'Deal Name',
        Description: 'Customer deal title',
        Type: 'nvarchar',
        IsNameField: true,
        AllowsNull: false,
        Sequence: 2,
        DefaultInView: true,
      },
      {
        ID: '44444444-0000-0000-0000-000000000003',
        EntityID: '33333333-cccc-cccc-cccc-000000000001',
        Name: 'Stage',
        DisplayName: 'Pipeline Stage',
        Type: 'nvarchar',
        Sequence: 3,
        DefaultInView: true,
        ValueListType: 'List',
        EntityFieldValues: [
          { Value: 'Qualified', Code: 'QUAL', Sequence: 1 },
          { Value: 'Proposal', Code: 'PROP', Sequence: 2 },
        ],
      },
      {
        ID: '44444444-0000-0000-0000-000000000004',
        EntityID: '33333333-cccc-cccc-cccc-000000000001',
        Name: 'Amount',
        DisplayName: 'Deal Value',
        Type: 'decimal',
        Sequence: 4,
        DefaultInView: true,
      },
      {
        ID: '44444444-0000-0000-0000-000000000005',
        EntityID: '33333333-cccc-cccc-cccc-000000000001',
        Name: 'InternalMarginPct',
        DisplayName: 'Internal Margin %',
        Type: 'decimal',
        Sequence: 5,
        DefaultInView: false,
      },
    ],
    Permissions: [
      { RoleID: adminRoleId, CanRead: true, CanCreate: true, CanUpdate: true, CanDelete: true },
      { RoleID: repRoleId, CanRead: true, CanCreate: false, CanUpdate: false, CanDelete: false },
    ],
  });

  const deniedFor = (user: UserInfo): Set<string> =>
    UUIDsEqual(user.ID, restrictedUser.ID) ? new Set(['internalmarginpct']) : new Set<string>();
  if (kind === 'field-security') {
    dealsEntity.GetDeniedReadFields = vi.fn(deniedFor);
  } else {
    // A declared column withheld from the user: field-level security stays off,
    // so only the effective read-denial members name the column.
    Object.defineProperty(dealsEntity, 'HasDeclaredColumns', { get: () => true, configurable: true });
    dealsEntity.GetDeclaredColumnWithheldFields = vi.fn(deniedFor);
  }

  const payrollEntity = new EntityInfo({
    ID: '33333333-cccc-cccc-cccc-000000000002',
    Name: 'Payroll',
    DisplayName: 'Employee Payroll',
    BaseView: 'vwPayroll',
    BaseTable: 'Payroll',
    SchemaName: 'hr',
    Fields: [
      {
        ID: '44444444-0000-0000-0000-000000000010',
        EntityID: '33333333-cccc-cccc-cccc-000000000002',
        Name: 'ID',
        DisplayName: 'Payroll ID',
        Type: 'uniqueidentifier',
        IsPrimaryKey: true,
        AllowsNull: false,
        Sequence: 1,
      },
    ],
    Permissions: [
      { RoleID: adminRoleId, CanRead: true, CanCreate: true, CanUpdate: true, CanDelete: true },
      { RoleID: repRoleId, CanRead: false, CanCreate: false, CanUpdate: false, CanDelete: false },
    ],
  });

  const provider: SandboxHostMetadataProvider = {
    CurrentUser: restrictedUser,
    Entities: [dealsEntity, payrollEntity],
    EntityByName: (name: string) => [dealsEntity, payrollEntity].find((e) => e.Name === name),
    GetEntityObject: async () => {
      throw new Error('Not used in sandbox bridge test');
    },
  };

  return { dealsEntity, payrollEntity, restrictedUser, provider };
}

describe('Sandbox bridge User Views, FLS stripping, and OpenUserView', () => {
  it('enforces default-deny view allowlists and wildcard rejection in ComponentAccessPolicy', () => {
    const emptyPolicy = new ComponentAccessPolicy(null);
    expect(emptyPolicy.CheckViewAccess({ entityName: 'Deals' })).toMatchObject({
      Allowed: false,
      Code: 'POLICY_UNDECLARED_REQUIREMENTS',
    });

    const noViewsPolicy = new ComponentAccessPolicy({
      mode: 'views',
      entities: [{ name: 'Deals', displayFields: ['ID', 'Name'], fieldMetadata: [], permissionLevelNeeded: ['read'] }],
      queries: [],
    });
    expect(noViewsPolicy.CheckViewAccess({ viewName: 'Open Deals', entityName: 'Deals' })).toMatchObject({
      Allowed: false,
      Code: 'VIEW_NOT_DECLARED',
    });

    const policy = new ComponentAccessPolicy({
      mode: 'views',
      entities: [{ name: 'Deals', displayFields: ['ID', 'Name'], fieldMetadata: [], permissionLevelNeeded: ['read'] }],
      queries: [],
      views: [
        { viewId: 'aaaaaaaa-1111-1111-1111-111111111111', entityName: 'Deals' },
        { viewName: 'Executive ReadOnly', entityName: 'Deals', allowExecute: false },
      ],
    });

    expect(policy.CheckViewAccess({ viewName: '*', entityName: 'Deals' })).toMatchObject({
      Allowed: false,
      Code: 'VIEW_INVALID_SELECTOR',
    });
    expect(policy.CheckViewAccess({ viewId: 'aaaaaaaa-1111-1111-1111-111111111111', entityName: 'Deals', requireExecute: true }).Allowed).toBe(true);
    expect(policy.CheckViewAccess({ viewName: 'Executive ReadOnly', entityName: 'Deals' }).Allowed).toBe(true);
    expect(policy.CheckViewAccess({ viewName: 'Executive ReadOnly', entityName: 'Deals', requireExecute: true })).toMatchObject({
      Allowed: false,
      Code: 'VIEW_EXECUTE_DENIED',
    });
    expect(policy.CheckViewAccess({ viewName: 'Undeclared View', entityName: 'Deals' }).Allowed).toBe(false);
  });

  it.each<DenialKind>(['field-security', 'declared-column'])('strips %s-denied fields from serialized entity metadata, RunView, RunViews, GetView, and ExecuteView host-side before MessagePort', async (kind) => {
    const { dealsEntity, restrictedUser, provider } = buildFlsFixture(kind);
    const { hostTransport, frameTransport } = createConnectedPair('chan-fls-views');

    const serializedMeta = SerializeEntityMetadata([dealsEntity], restrictedUser);
    expect(serializedMeta).toHaveLength(1);
    expect(serializedMeta[0].DisplayName).toBe('CRM Deals');
    expect(serializedMeta[0].Fields.map((f) => f.Name)).toEqual(['ID', 'Name', 'Stage', 'Amount']);
    const stageField = serializedMeta[0].Fields.find((f) => f.Name === 'Stage');
    expect(stageField?.DefaultInView).toBe(true);
    expect(stageField?.PossibleValues).toEqual([
      { Value: 'Qualified', Code: 'QUAL', Sequence: 1 },
      { Value: 'Proposal', Code: 'PROP', Sequence: 2 },
    ]);

    const visibleView = {
      ID: 'aaaaaaaa-1111-1111-1111-111111111111',
      Name: 'Open Pipeline',
      Description: 'Rep accessible pipeline',
      EntityID: dealsEntity.ID,
      Entity: 'Deals',
      CategoryID: null,
      IsShared: true,
      IsDefault: true,
      UserID: restrictedUser.ID,
      UserCanView: true,
      UserCanEdit: false,
      UserCanDelete: false,
      FilterState: JSON.stringify({
        logic: 'and',
        filters: [
          { field: 'InternalMarginPct', operator: 'gt', value: 20 },
          { field: 'Stage', operator: 'eq', value: 'Qualified' },
        ],
      }),
      WhereClause: "InternalMarginPct > 20 AND Stage = 'Qualified'",
      OrderByClause: 'Name ASC',
      GridState: JSON.stringify({
        columnSettings: [{ Name: 'Name' }, { Name: 'Stage' }, { Name: 'InternalMarginPct' }],
        sortSettings: [{ field: 'InternalMarginPct', dir: 'desc' }, { field: 'Amount', dir: 'desc' }],
      }),
      DisplayState: JSON.stringify({ defaultMode: 'grid' }),
      ViewTypeID: 'bbbbbbbb-2222-2222-2222-222222222222',
      SortState: null,
      AlternateBaseView: null,
    } as MJUserViewEntityExtended;

    const deniedView = {
      ...visibleView,
      ID: 'aaaaaaaa-1111-1111-1111-111111111112',
      Name: 'CFO Private Margins',
      UserCanView: false,
    } as MJUserViewEntityExtended;

    const engineConfigSpy = vi.spyOn(UserViewEngine.Instance, 'Config').mockResolvedValue();
    const allViewsSpy = vi.spyOn(UserViewEngine.Instance, 'AllViews', 'get').mockReturnValue([visibleView, deniedView]);
    const accessibleSpy = vi
      .spyOn(UserViewEngine.Instance, 'GetAccessibleViewsForEntity')
      .mockReturnValue([visibleView, deniedView]);

    const policyDeniedSpy = vi.fn();
    const openUserViewSpy = vi.fn();

    const requirements: ComponentDataRequirements = {
      mode: 'views',
      entities: [
        {
          name: 'Deals',
          displayFields: ['ID', 'Name', 'Stage', 'Amount'],
          fieldMetadata: [],
          permissionLevelNeeded: ['read'],
        },
        {
          name: 'Payroll',
          displayFields: ['ID'],
          fieldMetadata: [],
          permissionLevelNeeded: ['read'],
        },
      ],
      queries: [],
      views: [
        { viewId: visibleView.ID, entityName: 'Deals' },
        { viewId: deniedView.ID, entityName: 'Deals' },
      ],
    };
    const policy = new ComponentAccessPolicy(requirements);

    // Host runner returns a sensitive InternalMarginPct column on every row to verify dispatcher scrubbing
    const capturedParams: RunViewParams[] = [];
    const runViewRunner: SandboxHostRunViewRunner = {
      RunView: vi.fn(async (p) => {
        capturedParams.push(p);
        return {
          Success: true,
          Results: [
            {
              ID: 'deal-1',
              Name: 'Northstar Deal',
              Stage: 'Qualified',
              Amount: 84000,
              InternalMarginPct: 68.5,
            },
          ],
          RowCount: 1,
          TotalRowCount: 1,
          ExecutionTime: 3,
          ErrorMessage: '',
        };
      }),
      RunViews: vi.fn(async (paramsList) =>
        paramsList.map(() => ({
          Success: true,
          Results: [
            {
              ID: 'deal-1',
              Name: 'Northstar Deal',
              Stage: 'Qualified',
              Amount: 84000,
              InternalMarginPct: 68.5,
            },
          ],
          RowCount: 1,
          TotalRowCount: 1,
          ExecutionTime: 2,
          ErrorMessage: '',
        })),
      ),
    };

    const dispatcher = new BridgeHostDispatcher(hostTransport, policy, {
      Provider: provider,
      RunViewRunner: runViewRunner,
      OnPolicyDenied: policyDeniedSpy,
      OnOpenUserView: openUserViewSpy,
    });

    const bridge = new BridgeDataProvider(frameTransport, {
      Entities: dispatcher.SerializePermittedEntityMetadata(),
      AccessPolicy: policy,
    });

    try {
      const utilities = bridge.CreateUtilities();
      const callbacks = bridge.CreateCallbacks();

      // 1. Payroll is CanRead=false for SalesRep, so SerializePermittedEntityMetadata excludes it
      expect(utilities.md.Entities.map((e) => e.Name)).toEqual(['Deals']);
      expect(utilities.md.Entities[0].Fields.some((f) => f.Name === 'InternalMarginPct')).toBe(false);

      // 2. Host-side RunView strips denied column from Fields request AND from returned row before MessagePort
      const rvRes = await utilities.rv.RunView({
        EntityName: 'Deals',
        Fields: ['ID', 'Name', 'InternalMarginPct'],
      });
      expect(rvRes.Success).toBe(true);
      expect(capturedParams[0].Fields).toEqual(['ID', 'Name']);
      expect('InternalMarginPct' in rvRes.Results[0]).toBe(false);

      // 3. Host-side RunViews strips denied column from batched results too
      const batchRes = await utilities.rv.RunViews([{ EntityName: 'Deals' }]);
      expect('InternalMarginPct' in batchRes[0].Results[0]).toBe(false);

      // 4. Payroll entity RunView fails host-side Entity CanRead gate
      const payrollRes = await bridge.RunView({ EntityName: 'Payroll' });
      expect(payrollRes.Success).toBe(false);

      // 5. utilities.views.GetView returns FLS-scrubbed view metadata and null for UserCanView=false
      const fetchedView = await utilities.views!.GetView({ viewId: visibleView.ID, entityName: 'Deals' });
      expect(fetchedView).not.toBeNull();
      expect(fetchedView?.WhereClause).toBeNull();
      expect(fetchedView?.FilterState?.filters).toHaveLength(1);
      expect(fetchedView?.GridState?.columnSettings?.map((c) => c.Name)).toEqual(['Name', 'Stage']);
      expect(fetchedView?.ViewTypeID).toBe('bbbbbbbb-2222-2222-2222-222222222222');
      expect(await utilities.views!.GetView({ viewId: deniedView.ID, entityName: 'Deals' })).toBeNull();

      // 6. utilities.views.ListViewsForEntity respects UserCanView
      const list = await utilities.views!.ListViewsForEntity('Deals');
      expect(list.map((v) => v.ID)).toEqual([visibleView.ID]);
      expect(list[0].GridState?.columnSettings?.map((c) => c.Name)).toEqual(['Name', 'Stage']);

      // 7. utilities.views.ExecuteView plans query, runs on host, and strips InternalMarginPct before MessagePort
      const execView = await utilities.views!.ExecuteView({ viewId: visibleView.ID, entityName: 'Deals' });
      expect(execView.RunViewResult.Success).toBe(true);
      expect('InternalMarginPct' in execView.RunViewResult.Results[0]).toBe(false);
      expect(execView.View?.GridState?.columnSettings?.map((c) => c.Name)).toEqual(['Name', 'Stage']);

      // 8. Pure viewing-core helpers work inside sandbox utilities.views
      const pills = utilities.views!.BuildFilterPills(fetchedView?.FilterState ?? null);
      expect(pills).toHaveLength(1);
      const kanban = utilities.views!.GroupForKanban(
        execView.RunViewResult.Results,
        { GroupByField: 'Stage' },
        utilities.md.Entities[0],
      );
      expect(kanban.TotalRecords).toBe(1);

      // 9. Undeclared view request without AccessPolicy pre-check is rejected by host dispatcher
      const unguardedFrameBridge = new BridgeDataProvider(frameTransport);
      await expect(unguardedFrameBridge.GetView({ viewName: 'Undeclared', entityName: 'Deals' })).rejects.toThrow();
      expect(policyDeniedSpy).toHaveBeenCalled();

      // 10. callbacks.OpenUserView marshals to dispatcher OnOpenUserView
      callbacks.OpenUserView?.({ viewId: visibleView.ID, entityName: 'Deals', openInNewTab: true });
      await new Promise((resolve) => setTimeout(resolve, 10));
      expect(openUserViewSpy).toHaveBeenCalledWith({
        viewId: visibleView.ID,
        entityName: 'Deals',
        openInNewTab: true,
      });

      // 11. SandboxProtocol accepts language: 'ts'
      const tsInit = CreateInitMessage('chan-fls-views', {
        ComponentName: 'ViewingQueryHelpers',
        Code: 'export function countRows(n: number): number { return n; }',
        Language: 'ts',
      });
      expect(ValidateSandboxMessage(tsInit).Valid).toBe(true);
      expect(EntityFieldTSType.String).toBe('string');

      unguardedFrameBridge.Dispose();
    } finally {
      bridge.Dispose();
      dispatcher.Dispose();
      engineConfigSpy.mockRestore();
      allViewsSpy.mockRestore();
      accessibleSpy.mockRestore();
    }
  });
});
