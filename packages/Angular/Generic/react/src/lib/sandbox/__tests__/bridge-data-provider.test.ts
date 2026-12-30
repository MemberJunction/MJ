import { describe, it, expect, vi } from 'vitest';
import {
  BaseEntity,
  CompositeKey,
  EntityFieldTSType,
  EntityInfo,
  EntityPermissionType,
  FieldPermissionAccess,
  IEntityDataProvider,
  RunQueryResult,
  RunViewParams,
  RunViewResult,
  UserInfo,
  UserRoleInfo,
} from '@memberjunction/core';
import { ComponentDataRequirements, JsonObject } from '@memberjunction/interactive-component-types';
import {
  BridgeDataProvider,
  BridgeEntityMetadata,
  BridgeHostDispatcher,
  BridgeRunViewRow,
  CreateDefaultOperationExecutor,
  NormalizeBridgeRunQueryResult,
  NormalizeBridgeRunViewResult,
  SandboxHostMetadataProvider,
  SandboxHostRunQueryRunner,
  SandboxHostRunViewRunner,
} from '../bridge-data-provider';
import { ComponentAccessPolicy } from '../component-access-policy';
import { MessagePortSandboxTransport, WebViewBridgeEndpoint, WebViewSandboxTransport } from '../sandbox-protocol';

const SAMPLE_ENTITIES: BridgeEntityMetadata[] = [
  {
    Name: 'MJ: Tasks',
    Fields: [
      { Name: 'ID', Type: 'uniqueidentifier', TSType: EntityFieldTSType.String },
      { Name: 'Name', Type: 'nvarchar', TSType: EntityFieldTSType.String },
      { Name: 'DueAt', Type: 'datetimeoffset', TSType: EntityFieldTSType.Date },
      { Name: '__mj_CreatedAt', CodeName: 'CreatedAt', Type: 'datetime', TSType: EntityFieldTSType.Date },
      { Name: 'TargetDate', Type: 'date' },
    ],
  },
  {
    Name: 'MJ: Organizations',
    Fields: [
      { Name: 'ID', Type: 'uniqueidentifier', TSType: EntityFieldTSType.String },
      { Name: 'Name', Type: 'nvarchar', TSType: EntityFieldTSType.String },
      { Name: 'FoundedOn', Type: 'datetime', TSType: EntityFieldTSType.Date },
    ],
  },
];

const SAMPLE_REQUIREMENTS: ComponentDataRequirements = {
  mode: 'hybrid',
  entities: [
    {
      name: 'MJ: Tasks',
      displayFields: ['ID', 'Name', 'DueAt', '__mj_CreatedAt', 'TargetDate'],
      fieldMetadata: [],
      permissionLevelNeeded: ['read'],
    },
    {
      name: 'MJ: Organizations',
      displayFields: ['ID', 'Name', 'FoundedOn'],
      fieldMetadata: [],
      permissionLevelNeeded: ['read'],
    },
  ],
  queries: [
    {
      name: 'TaskCompletionMetrics',
      categoryPath: '/Workspace/Analytics',
      fields: [],
      entityNames: ['MJ: Tasks'],
    },
  ],
  operations: [
    {
      operationKey: 'Tasks.Reassign',
      executionMode: 'Sync',
    },
  ],
};

function createWebViewTransportPair(channelId: string): {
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

function createMockMetadataProvider(): SandboxHostMetadataProvider {
  return {
    Entities: [],
    CurrentUser: new UserInfo(undefined, { ID: 'user-1', Name: 'Alex Morgan', Email: 'alex@example.com' }),
    EntityByName: () => undefined,
    GetEntityObject: async () => {
      throw new Error('GetEntityObject not stubbed in unit test');
    },
  };
}

describe('BridgeDataProvider & BridgeHostDispatcher', () => {
  describe('P11 RunView vs RunQuery date normalization', () => {
    it('deserializes RunView simple-mode date/datetime fields into Date instances and preserves nulls/invalid strings', () => {
      const rawResult: RunViewResult<BridgeRunViewRow> = {
        Success: true,
        RowCount: 2,
        TotalRowCount: 2,
        ExecutionTime: 5,
        ErrorMessage: '',
        Results: [
          {
            ID: 'task-1',
            Name: 'Prepare Q4 Audit',
            DueAt: '2026-11-28T15:30:00.000Z',
            __mj_CreatedAt: '2026-11-01T08:00:00.000Z',
            CreatedAt: '2026-11-01T08:00:00.000Z',
            TargetDate: '2026-12-15',
          },
          {
            ID: 'task-2',
            Name: 'Unscheduled Task',
            DueAt: null,
            __mj_CreatedAt: '',
            TargetDate: 'not-a-valid-date',
          },
        ],
      };

      const normalized = NormalizeBridgeRunViewResult({ EntityName: 'MJ: Tasks', ResultType: 'simple' }, rawResult, SAMPLE_ENTITIES);

      expect(normalized.Results[0]['DueAt']).toBeInstanceOf(Date);
      expect((normalized.Results[0]['DueAt'] as Date).toISOString()).toBe('2026-11-28T15:30:00.000Z');
      expect(normalized.Results[0]['__mj_CreatedAt']).toBeInstanceOf(Date);
      expect(normalized.Results[0]['CreatedAt']).toBeInstanceOf(Date);
      expect(normalized.Results[0]['TargetDate']).toBeInstanceOf(Date);

      // NULL, empty string, and unparseable values remain untouched (never epoch-1970 or Invalid Date)
      expect(normalized.Results[1]['DueAt']).toBeNull();
      expect(normalized.Results[1]['__mj_CreatedAt']).toBe('');
      expect(normalized.Results[1]['TargetDate']).toBe('not-a-valid-date');
      expect(typeof normalized.Results[0]['Name']).toBe('string');
    });

    it('skips simple-mode date conversion when ResultType is entity_object or count_only', () => {
      const entityObjectResult: RunViewResult<BridgeRunViewRow> = {
        Success: true,
        RowCount: 1,
        TotalRowCount: 1,
        ExecutionTime: 2,
        ErrorMessage: '',
        Results: [{ ID: 'task-1', DueAt: '2026-11-28T15:30:00.000Z' }],
      };
      const unchanged = NormalizeBridgeRunViewResult({ EntityName: 'MJ: Tasks', ResultType: 'entity_object' }, entityObjectResult, SAMPLE_ENTITIES);
      expect(typeof unchanged.Results[0]['DueAt']).toBe('string');
    });

    it('keeps RunQuery date values as ISO strings even if host returned Date objects (P11)', () => {
      const queryResult: RunQueryResult = {
        QueryID: 'q-1',
        QueryName: 'TaskCompletionMetrics',
        Success: true,
        RowCount: 1,
        TotalRowCount: 1,
        ExecutionTime: 8,
        ErrorMessage: '',
        Results: [
          {
            BucketDate: '2026-11-28T00:00:00.000Z',
            GeneratedAt: new Date('2026-11-28T12:00:00.000Z'),
            CompletedCount: 14,
          },
        ],
      };

      const normalized = NormalizeBridgeRunQueryResult(queryResult);
      expect(typeof normalized.Results[0]['BucketDate']).toBe('string');
      expect(normalized.Results[0]['BucketDate']).toBe('2026-11-28T00:00:00.000Z');
      expect(typeof normalized.Results[0]['GeneratedAt']).toBe('string');
      expect(normalized.Results[0]['GeneratedAt']).toBe('2026-11-28T12:00:00.000Z');
    });
  });

  describe('Cross-transport RPC & fail-closed ComponentAccessPolicy', () => {
    it('executes allowed RunView, RunViews, RunQuery, and utilities.ops.Execute identically over MessagePort and WebView', async () => {
      const channel = new MessageChannel();
      const portPair = {
        hostTransport: new MessagePortSandboxTransport(channel.port1, 'mp-1'),
        frameTransport: new MessagePortSandboxTransport(channel.port2, 'mp-1'),
      };
      const webViewPair = createWebViewTransportPair('wv-1');

      for (const pair of [portPair, webViewPair]) {
        const runViewRunner: SandboxHostRunViewRunner = {
          RunView: vi.fn(async (params: RunViewParams) => ({
            Success: true,
            Results: [
              {
                ID: 't-100',
                Name: `Row for ${params.EntityName}`,
                DueAt: new Date('2026-12-01T10:15:00.000Z'),
                __mj_CreatedAt: '2026-11-20T09:00:00.000Z',
                TargetDate: '2026-12-05',
              },
            ],
            RowCount: 1,
            TotalRowCount: 1,
            ExecutionTime: 3,
            ErrorMessage: '',
          })),
          RunViews: vi.fn(async (paramsList: RunViewParams[]) =>
            paramsList.map((params) => ({
              Success: true,
              Results: [
                params.EntityName === 'MJ: Organizations'
                  ? { ID: 'org-1', Name: 'Acme Corp', FoundedOn: '2020-01-15T00:00:00.000Z' }
                  : { ID: 't-100', Name: 'Task 1', DueAt: '2026-12-01T10:15:00.000Z' },
              ],
              RowCount: 1,
              TotalRowCount: 1,
              ExecutionTime: 2,
              ErrorMessage: '',
            })),
          ),
        };

        const runQueryRunner: SandboxHostRunQueryRunner = {
          RunQuery: vi.fn(async () => ({
            QueryID: 'q-metrics',
            QueryName: 'TaskCompletionMetrics',
            Success: true,
            Results: [
              {
                WindowStart: '2026-11-01T00:00:00.000Z',
                ComputedAt: new Date('2026-11-28T20:00:00.000Z'),
                Total: 42,
              },
            ],
            RowCount: 1,
            TotalRowCount: 1,
            ExecutionTime: 4,
            ErrorMessage: '',
          })),
        };

        const opExecutor = vi.fn(async (operationKey: string, input: JsonObject) => ({
          Success: true,
          ResultCode: 'SUCCESS',
          Output: { Reassigned: true, Key: operationKey, AssigneeId: input['assigneeId'] ?? null },
        }));

        const policy = new ComponentAccessPolicy(SAMPLE_REQUIREMENTS);
        const dispatcher = new BridgeHostDispatcher(pair.hostTransport, policy, {
          Provider: createMockMetadataProvider(),
          RunViewRunner: runViewRunner,
          RunQueryRunner: runQueryRunner,
          OperationExecutor: opExecutor,
        });
        const bridge = new BridgeDataProvider(pair.frameTransport, {
          Entities: SAMPLE_ENTITIES,
        });
        const utilities = bridge.CreateUtilities();

        // 1. RunView simple mode -> Date instances
        const viewRes = await utilities.rv.RunView({ EntityName: 'MJ: Tasks' });
        expect(viewRes.Success).toBe(true);
        expect(viewRes.Results[0]['DueAt']).toBeInstanceOf(Date);
        expect(viewRes.Results[0]['__mj_CreatedAt']).toBeInstanceOf(Date);
        expect(viewRes.Results[0]['TargetDate']).toBeInstanceOf(Date);

        // 2. RunViews batch -> each entity normalized by its metadata
        const batchRes = await utilities.rv.RunViews([{ EntityName: 'MJ: Tasks' }, { EntityName: 'MJ: Organizations' }]);
        expect(batchRes).toHaveLength(2);
        expect(batchRes[0].Results[0]['DueAt']).toBeInstanceOf(Date);
        expect(batchRes[1].Results[0]['FoundedOn']).toBeInstanceOf(Date);

        // 3. RunQuery -> ISO strings preserved (P11)
        const queryRes = await utilities.rq.RunQuery({
          QueryName: 'TaskCompletionMetrics',
          CategoryPath: '/Workspace/Analytics',
        });
        expect(queryRes.Success).toBe(true);
        expect(typeof queryRes.Results[0]['WindowStart']).toBe('string');
        expect(queryRes.Results[0]['WindowStart']).toBe('2026-11-01T00:00:00.000Z');
        expect(typeof queryRes.Results[0]['ComputedAt']).toBe('string');
        expect(queryRes.Results[0]['ComputedAt']).toBe('2026-11-28T20:00:00.000Z');

        // 4. utilities.ops.Execute -> allowlisted key succeeds
        const opRes = await utilities.ops.Execute('Tasks.Reassign', { taskId: 't-100', assigneeId: 'user-2' });
        expect(opRes.Success).toBe(true);
        expect(opRes.ResultCode).toBe('SUCCESS');
        expect(opExecutor).toHaveBeenCalledWith('Tasks.Reassign', { taskId: 't-100', assigneeId: 'user-2' });

        bridge.Dispose();
        dispatcher.Dispose();
        pair.hostTransport.Close();
        pair.frameTransport.Close();
      }
    });

    it('fails closed on host dispatcher BEFORE touching runners for undeclared entities, queries, writes, or ops', async () => {
      const channel = new MessageChannel();
      const hostTransport = new MessagePortSandboxTransport(channel.port1, 'sec-1');
      const frameTransport = new MessagePortSandboxTransport(channel.port2, 'sec-1');

      const runViewRunner: SandboxHostRunViewRunner = {
        RunView: vi.fn(),
        RunViews: vi.fn(),
      };
      const runQueryRunner: SandboxHostRunQueryRunner = {
        RunQuery: vi.fn(),
      };
      const opExecutor = vi.fn();
      const onPolicyDenied = vi.fn();

      const policy = new ComponentAccessPolicy(SAMPLE_REQUIREMENTS);
      const dispatcher = new BridgeHostDispatcher(hostTransport, policy, {
        Provider: createMockMetadataProvider(),
        RunViewRunner: runViewRunner,
        RunQueryRunner: runQueryRunner,
        OperationExecutor: opExecutor,
        OnPolicyDenied: onPolicyDenied,
      });

      // Frame provider WITHOUT preflight AccessPolicy simulates a compromised iframe sending raw RPCs
      const compromisedFrameBridge = new BridgeDataProvider(frameTransport, {
        Entities: SAMPLE_ENTITIES,
      });

      const deniedEntity = await compromisedFrameBridge.RunView({ EntityName: 'MJ: API Keys' });
      expect(deniedEntity.Success).toBe(false);
      expect(deniedEntity.ErrorMessage).toContain('MJ: API Keys');
      expect(runViewRunner.RunView).not.toHaveBeenCalled();

      const deniedViewIdOnly = await compromisedFrameBridge.RunView({ ViewID: 'some-view-id' });
      expect(deniedViewIdOnly.Success).toBe(false);
      expect(runViewRunner.RunView).not.toHaveBeenCalled();

      const deniedBatch = await compromisedFrameBridge.RunViews([{ EntityName: 'MJ: Tasks' }, { EntityName: 'MJ: Users' }]);
      expect(deniedBatch[0].Success).toBe(false);
      expect(runViewRunner.RunViews).not.toHaveBeenCalled();

      const deniedWrite = await compromisedFrameBridge.SaveEntity('MJ: Tasks', { Name: 'Tamper' }, true);
      expect(deniedWrite.Success).toBe(false);
      expect(deniedWrite.ErrorMessage).toContain('create');

      const deniedDelete = await compromisedFrameBridge.DeleteEntity('MJ: Tasks', { ID: 't-100' });
      expect(deniedDelete.Success).toBe(false);
      expect(deniedDelete.ErrorMessage).toContain('delete');

      const deniedQuery = await compromisedFrameBridge.RunQuery({ QueryName: 'SecretPayroll' });
      expect(deniedQuery.Success).toBe(false);
      expect(runQueryRunner.RunQuery).not.toHaveBeenCalled();

      const deniedOp = await compromisedFrameBridge.ExecuteOperation('Admin.ResetTenant', { force: true });
      expect(deniedOp.Success).toBe(false);
      expect(opExecutor).not.toHaveBeenCalled();

      const invalidWildcardOp = await compromisedFrameBridge.ExecuteOperation('Tasks.*', {});
      expect(invalidWildcardOp.Success).toBe(false);
      expect(invalidWildcardOp.ResultCode).toBe('OPERATION_INVALID_KEY');
      expect(opExecutor).not.toHaveBeenCalled();

      expect(onPolicyDenied).toHaveBeenCalledTimes(7);

      compromisedFrameBridge.Dispose();
      dispatcher.Dispose();
      hostTransport.Close();
      frameTransport.Close();
    });

    it('rejects pending RPC promises deterministically when Dispose() is called', async () => {
      const channel = new MessageChannel();
      const frameTransport = new MessagePortSandboxTransport(channel.port2, 'dispose-1');
      const bridge = new BridgeDataProvider(frameTransport, { TimeoutMs: 5_000 });

      const pending = bridge.RunView({ EntityName: 'MJ: Tasks' });
      bridge.Dispose();

      const res = await pending;
      expect(res.Success).toBe(false);
      expect(res.ErrorMessage).toContain('disposed');

      frameTransport.Close();
      channel.port1.close();
    });

    it('enforces field-level security via AssertClientInputWritableForUser, Update-Deny checks, and OldValues___ pin rejection in SaveEntity (CR-1)', async () => {
      const hrRoleId = 'A0000000-0000-0000-0000-000000000001';
      const internRoleId = 'A0000000-0000-0000-0000-000000000003';
      const entityId = 'ent-fls-employees';
      const rowId = '11111111-0000-0000-0000-000000000001';

      const openPerms = (fieldId: string, roles: string[] = [hrRoleId, internRoleId]) =>
        roles.map((roleId, idx) => ({
          ID: `${fieldId}-open-${idx}`,
          EntityFieldID: fieldId,
          RoleID: roleId,
          ReadAccess: FieldPermissionAccess.Allow,
          UpdateAccess: FieldPermissionAccess.Allow,
          CreateAccess: FieldPermissionAccess.Allow,
        }));

      const flsEntityInfo = new EntityInfo({
        ID: entityId,
        Name: 'Employees',
        SchemaName: 'dbo',
        BaseTable: 'Employee',
        BaseView: 'vwEmployees',
        IncludeInAPI: true,
        AllowCreateAPI: true,
        AllowUpdateAPI: true,
        AllowDeleteAPI: true,
        EnableFieldLevelSecurity: true,
        Permissions: [
          { EntityID: entityId, RoleID: hrRoleId, CanCreate: true, CanRead: true, CanUpdate: true, CanDelete: true },
          { EntityID: entityId, RoleID: internRoleId, CanCreate: true, CanRead: true, CanUpdate: true, CanDelete: true },
        ],
        Fields: [
          {
            ID: 'f-id',
            EntityID: entityId,
            Sequence: 1,
            Name: 'ID',
            Entity: 'Employees',
            Type: 'uniqueidentifier',
            IsPrimaryKey: true,
            AllowsNull: false,
            AllowUpdateAPI: true,
          },
          {
            ID: 'f-name',
            EntityID: entityId,
            Sequence: 2,
            Name: 'Name',
            Entity: 'Employees',
            Type: 'nvarchar',
            AllowsNull: true,
            AllowUpdateAPI: true,
            EntityFieldPermissions: openPerms('f-name'),
          },
          {
            ID: 'f-salary',
            EntityID: entityId,
            Sequence: 3,
            Name: 'Salary',
            Entity: 'Employees',
            Type: 'money',
            AllowsNull: true,
            AllowUpdateAPI: true,
            EntityFieldPermissions: openPerms('f-salary', [hrRoleId]),
          },
          {
            ID: 'f-bonus',
            EntityID: entityId,
            Sequence: 4,
            Name: 'Bonus',
            Entity: 'Employees',
            Type: 'money',
            AllowsNull: true,
            AllowUpdateAPI: true,
            EntityFieldPermissions: [
              ...openPerms('f-bonus', [hrRoleId]),
              {
                ID: 'f-bonus-intern',
                EntityFieldID: 'f-bonus',
                RoleID: internRoleId,
                ReadAccess: FieldPermissionAccess.Allow,
                UpdateAccess: FieldPermissionAccess.Deny,
                CreateAccess: FieldPermissionAccess.Deny,
              },
            ],
          },
          {
            ID: 'f-notes',
            EntityID: entityId,
            Sequence: 5,
            Name: 'Notes',
            Entity: 'Employees',
            Type: 'nvarchar',
            AllowsNull: true,
            AllowUpdateAPI: true,
            EntityFieldPermissions: openPerms('f-notes'),
          },
        ],
      });

      const internUser = new UserInfo(undefined, {
        ID: 'user-intern',
        Name: 'Intern User',
        Email: 'intern@example.com',
        IsActive: true,
        UserRoles: [new UserRoleInfo({ UserID: 'user-intern', RoleID: internRoleId, Role: 'Intern' })],
      });

      const storedRow: Record<string, string | number> = {
        ID: rowId,
        Name: 'Ada Lovelace',
        Salary: 250000,
        Bonus: 100,
        Notes: 'original',
      };

      const saveSpy = vi.fn(async (entity: BaseEntity) => {
        const own = entity.GetAll() as Record<string, string | number>;
        Object.assign(storedRow, own);
        return { ...storedRow };
      });

      const dataProvider: IEntityDataProvider = {
        Config: async () => true,
        Load: async (_entity: BaseEntity, key: CompositeKey) => {
          const idVal = String(key.KeyValuePairs[0]?.Value ?? '');
          return idVal === rowId ? { ...storedRow } : {};
        },
        Save: saveSpy,
        Delete: async () => true,
        GetRecordChanges: async () => [],
      };

      class FlsTestEntity extends BaseEntity {
        public override CheckPermissions(_type: EntityPermissionType, _throwError: boolean): boolean {
          return true;
        }
      }

      const setManySpy = vi.spyOn(FlsTestEntity.prototype, 'SetMany');
      const metadataProvider: SandboxHostMetadataProvider = {
        Entities: [flsEntityInfo],
        CurrentUser: internUser,
        EntityByName: (name: string) => (name === 'Employees' ? flsEntityInfo : undefined),
        GetEntityObject: async <T extends BaseEntity>(_entityName: string, contextUserOrKey?: UserInfo | CompositeKey, maybeUser?: UserInfo): Promise<T> => {
          const entity = new FlsTestEntity(flsEntityInfo, dataProvider);
          const resolvedUser = contextUserOrKey instanceof UserInfo ? contextUserOrKey : maybeUser;
          if (resolvedUser) {
            entity.ContextCurrentUser = resolvedUser;
          }
          return entity as T;
        },
      };
      const getEntityObjectSpy = vi.spyOn(metadataProvider, 'GetEntityObject');

      const policy = new ComponentAccessPolicy({
        mode: 'views',
        entities: [
          {
            name: 'Employees',
            displayFields: ['ID', 'Name', 'Bonus', 'Notes'],
            fieldMetadata: [],
            permissionLevelNeeded: ['read', 'create', 'update'],
          },
        ],
        queries: [],
        operations: [],
      });

      const { hostTransport, frameTransport } = createWebViewTransportPair('fls-save-1');
      const dispatcher = new BridgeHostDispatcher(hostTransport, policy, {
        Provider: metadataProvider,
      });
      const bridge = new BridgeDataProvider(frameTransport, {
        Entities: [
          {
            Name: 'Employees',
            Fields: [
              { Name: 'ID', Type: 'uniqueidentifier', TSType: EntityFieldTSType.String },
              { Name: 'Name', Type: 'nvarchar', TSType: EntityFieldTSType.String },
              { Name: 'Bonus', Type: 'money', TSType: EntityFieldTSType.Number },
              { Name: 'Notes', Type: 'nvarchar', TSType: EntityFieldTSType.String },
            ],
          },
        ],
      });

      // 1. Read-Denied field and unknown field both fail in AssertClientInputWritableForUser BEFORE GetEntityObject/SetMany/Save
      const readDeniedAttempt = await bridge.SaveEntity('Employees', { ID: rowId, Salary: 999999 }, false);
      const unknownFieldAttempt = await bridge.SaveEntity('Employees', { ID: rowId, BogusColumn: 999999 }, false);
      expect(readDeniedAttempt.Success).toBe(false);
      expect(unknownFieldAttempt.Success).toBe(false);
      expect(readDeniedAttempt.ErrorMessage).toBe("Field 'Salary' cannot be written on entity 'Employees'.");
      expect(unknownFieldAttempt.ErrorMessage).toBe("Field 'BogusColumn' cannot be written on entity 'Employees'.");
      expect(getEntityObjectSpy).not.toHaveBeenCalled();
      expect(setManySpy).not.toHaveBeenCalled();
      expect(saveSpy).not.toHaveBeenCalled();

      // 2. Read-Allow + Update-Deny field (Bonus) is rejected by CheckFieldLevelUpdatePermissions on Save
      const updateDeniedAttempt = await bridge.SaveEntity('Employees', { ID: rowId, Bonus: 50000 }, false);
      expect(updateDeniedAttempt.Success).toBe(false);
      expect(updateDeniedAttempt.ErrorMessage).toContain('Bonus');
      expect(saveSpy).not.toHaveBeenCalled();
      expect(storedRow['Bonus']).toBe(100);

      // 3. OldValues___ pin attempt targeting Update-Deny field (Bonus) and Read-Deny field (Salary) cannot overwrite stored values
      const oldValuesReadDenyAttempt = await bridge.SaveEntity(
        'Employees',
        {
          ID: rowId,
          Notes: 'edited',
          OldValues___: [
            { Key: 'ID', Value: rowId },
            { Key: 'Notes', Value: 'original' },
            { Key: 'Salary', Value: 999999 },
          ],
        },
        false,
      );
      expect(oldValuesReadDenyAttempt.Success).toBe(false);
      expect(oldValuesReadDenyAttempt.ErrorMessage).toBe("Field 'Salary' cannot be written on entity 'Employees'.");

      const oldValuesUpdateDenyPinAttempt = await bridge.SaveEntity(
        'Employees',
        {
          ID: rowId,
          Notes: 'edited',
          OldValues___: [
            { Key: 'ID', Value: rowId },
            { Key: 'Notes', Value: 'original' },
            { Key: 'Bonus', Value: 999999 },
          ],
        },
        false,
      );
      expect(oldValuesUpdateDenyPinAttempt.Success).toBe(false);
      expect(saveSpy).not.toHaveBeenCalled();
      expect(storedRow['Bonus']).toBe(100);
      expect(storedRow['Salary']).toBe(250000);
      expect(storedRow['Notes']).toBe('original');

      // 4. Permitted field edit succeeds and returned Record never exposes Read-Denied Salary
      const validSave = await bridge.SaveEntity('Employees', { ID: rowId, Notes: 'updated-notes' }, false);
      expect(validSave.Success).toBe(true);
      expect(saveSpy).toHaveBeenCalledTimes(1);
      expect(storedRow['Notes']).toBe('updated-notes');
      expect(storedRow['Bonus']).toBe(100);
      expect(storedRow['Salary']).toBe(250000);
      expect(validSave.Record?.['Notes']).toBe('updated-notes');
      expect('Salary' in (validSave.Record ?? {})).toBe(false);

      setManySpy.mockRestore();
      bridge.Dispose();
      dispatcher.Dispose();
      hostTransport.Close();
      frameTransport.Close();
    });

    it('CreateDefaultOperationExecutor falls back to IRemoteOperationProvider.RouteOperation for server-registered operations', async () => {
      const routeOperation = vi.fn().mockResolvedValue({
        Success: true,
        ResultCode: 'SUCCESS',
        Output: { WeeklyFan: [{ weekEnding: '2026-12-04', p50: 705775.19 }] },
      });
      const remoteHost = {
        CurrentUser: { ID: 'u-1', Name: 'Claire', Email: 'claire@morecheese.org' } as unknown as UserInfo,
        Entities: [],
        RouteOperation: routeOperation,
      } as unknown as SandboxHostMetadataProvider;

      const executor = CreateDefaultOperationExecutor(remoteHost);
      const res = await executor('FPNA.RunCashMonteCarlo', { CompanyID: 'co-1' });
      expect(res.Success).toBe(true);
      expect(routeOperation).toHaveBeenCalledWith(
        'FPNA.RunCashMonteCarlo',
        { CompanyID: 'co-1' },
        expect.objectContaining({ user: remoteHost.CurrentUser }),
      );
      expect((res.Output as { WeeklyFan?: unknown[] })?.WeeklyFan).toHaveLength(1);

      // Without RouteOperation, unregistered operations still fail closed as UNKNOWN_OPERATION
      const localOnly = {
        CurrentUser: remoteHost.CurrentUser,
        Entities: [],
      } as unknown as SandboxHostMetadataProvider;
      const failRes = await CreateDefaultOperationExecutor(localOnly)('FPNA.UnregisteredOp', {});
      expect(failRes.Success).toBe(false);
      expect(failRes.ResultCode).toBe('UNKNOWN_OPERATION');
    });

    it('forwards malformed RunQuery OrderBy entries faithfully across the sandbox bridge instead of silently dropping them', async () => {
      const channel = new MessageChannel();
      const hostTransport = new MessagePortSandboxTransport(channel.port1, 'ord-1');
      const frameTransport = new MessagePortSandboxTransport(channel.port2, 'ord-1');

      const receivedParams: Array<{ OrderBy?: Array<{ Field: string; Direction: string }> }> = [];
      const runQueryRunner: SandboxHostRunQueryRunner = {
        RunQuery: vi.fn().mockImplementation(async (params: { OrderBy?: Array<{ Field: string; Direction: string }> }) => {
          receivedParams.push(params);
          return {
            Success: false,
            Results: [],
            RowCount: 0,
            TotalRowCount: 0,
            ExecutionTime: 1,
            ErrorMessage: 'Invalid OrderBy entry',
          };
        }),
      };

      const policy = new ComponentAccessPolicy(SAMPLE_REQUIREMENTS);
      const dispatcher = new BridgeHostDispatcher(hostTransport, policy, {
        Provider: createMockMetadataProvider(),
        RunViewRunner: { RunView: vi.fn(), RunViews: vi.fn() },
        RunQueryRunner: runQueryRunner,
      });
      const bridge = new BridgeDataProvider(frameTransport, {
        AccessPolicy: policy,
        Entities: SAMPLE_ENTITIES,
      });

      const malformedOrderBy = [
        { Field: 'ValidCol', Direction: 'ASC' },
        { Field: '', Direction: 'BOGUS' },
      ] as unknown as Array<{ Field: string; Direction: 'ASC' | 'DESC' }>;

      const res = await bridge.RunQuery({
        QueryName: 'TaskCompletionMetrics',
        CategoryPath: '/Workspace/Analytics',
        OrderBy: malformedOrderBy,
      });
      expect(res.Success).toBe(false);
      expect(receivedParams).toHaveLength(1);
      // Both valid AND malformed entries must reach host RunQuery intact so host validation rejects them
      expect(receivedParams[0].OrderBy).toEqual([
        { Field: 'ValidCol', Direction: 'ASC' },
        { Field: '', Direction: 'BOGUS' },
      ]);

      bridge.Dispose();
      dispatcher.Dispose();
      hostTransport.Close();
      frameTransport.Close();
    });
  });
});
