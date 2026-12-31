import { describe, it, expect, vi, beforeEach } from 'vitest';
import {
  BaseEntity,
  BaseEntityResult,
  CompositeKey,
  EntityFieldInfo,
  EntityInfo,
  EntityPermissionType,
  UserInfo,
} from '@memberjunction/core';
import type { ViewingFieldValue, ViewingRecord } from '../types/view-metadata.types.js';
import {
  AreViewingRecordKeysEqual,
  NormalizeViewingRecordKey,
} from '../utils/record.util.js';
import {
  ENTITY_BULK_UPDATE_FIELD_KEY,
  type BulkUpdateEntityFieldInput,
  type BulkUpdateEntityFieldOutput,
} from './bulk-update.operation.js';
import {
  BuildEntityFieldEditEligibilityCache,
  CanInlineEditField,
  DescribeFieldReadonlyReason,
  ExecuteBulkFieldEdit,
  GridEditSessionCore,
  IsEligibilityCacheValidFor,
  MAX_BULK_EDIT_RECORDS,
  ReloadLatestEntityRow,
  SaveInlineCellEdit,
  SaveInlineRecordPatch,
  type GridMutationProvider,
} from './grid-edit-session.util.js';

function createMockUser(id = 'user-1'): UserInfo {
  return { ID: id, Name: 'Test User' } as UserInfo;
}

function createField(overrides: Partial<EntityFieldInfo> & { Name: string }): EntityFieldInfo {
  return {
    DisplayName: overrides.Name,
    IsPrimaryKey: false,
    Encrypt: false,
    AutoIncrement: false,
    IsVirtual: false,
    AllowUpdateAPI: true,
    ReadOnly: false,
    Type: 'nvarchar',
    TSType: 'string',
    DeclaredColumnRecord: { Kind: 'None' },
    ...overrides,
  } as EntityFieldInfo;
}

function createMockEntity(opts: {
  id?: string;
  name?: string;
  allowUpdateAPI?: boolean;
  canUpdateRLS?: boolean;
  deniedRead?: string[];
  deniedUpdate?: string[];
  fields?: EntityFieldInfo[];
} = {}): EntityInfo {
  const fields = opts.fields ?? [
    createField({ Name: 'ID', IsPrimaryKey: true, Type: 'uniqueidentifier' }),
    createField({ Name: 'Name', AllowUpdateAPI: true }),
    createField({ Name: 'SecretNote', AllowUpdateAPI: true }),
    createField({ Name: 'ComputedTotal', IsVirtual: true }),
    createField({ Name: 'SecretHash', Encrypt: true }),
    createField({ Name: 'RowNum', AutoIncrement: true }),
    createField({ Name: 'LockedCol', AllowUpdateAPI: false }),
    createField({ Name: 'SystemStamp', ReadOnly: true }),
  ];

  const deniedRead = new Set((opts.deniedRead ?? []).map((s) => s.toLowerCase()));
  const deniedUpdate = new Set((opts.deniedUpdate ?? []).map((s) => s.toLowerCase()));

  const entity = new EntityInfo({
    ID: opts.id ?? 'ent-1',
    Name: opts.name ?? 'Test Accounts',
    AllowUpdateAPI: opts.allowUpdateAPI ?? true,
  });
  Object.defineProperty(entity, 'Fields', { value: fields, configurable: true });
  entity.UserExemptFromRowLevelSecurity = vi.fn().mockReturnValue(true);
  entity.GetUserRowLevelSecurityInfo = vi.fn().mockReturnValue([]);
  entity.GetUserPermisions = vi.fn().mockReturnValue({
    CanCreate: true,
    CanRead: true,
    CanUpdate: opts.canUpdateRLS ?? true,
    CanDelete: true,
  });
  entity.UserHasPermission = vi.fn().mockImplementation((_user: UserInfo, perm: EntityPermissionType) => {
    if (perm === EntityPermissionType.Update) return opts.canUpdateRLS ?? true;
    return true;
  });
  entity.GetDeniedReadFields = vi.fn().mockReturnValue(deniedRead);
  entity.GetEffectiveDeniedReadFields = vi.fn().mockReturnValue(deniedRead);
  entity.GetDeniedUpdateFields = vi.fn().mockReturnValue(deniedUpdate);
  return entity;
}

class MockEditableEntity extends BaseEntity {
  private readonly canUpdateValue: boolean;
  private readonly saveResultValue: boolean;
  private readonly mockLatestResult: BaseEntityResult;
  private readonly mockRecord: ViewingRecord;
  public readonly SaveSpy = vi.fn<() => Promise<boolean>>();
  public readonly LoadFromDataSpy = vi.fn<(data: ViewingRecord) => Promise<boolean>>();

  constructor(
    entityInfo: EntityInfo,
    opts: {
      initialName?: string;
      canUpdate?: boolean;
      saveResult?: boolean;
      concurrencyConflictFields?: string[];
      freshRecord?: ViewingRecord;
    } = {}
  ) {
    super(entityInfo);
    this.canUpdateValue = opts.canUpdate ?? true;
    this.saveResultValue = opts.saveResult ?? true;
    this.mockRecord = { ...(opts.freshRecord ?? { ID: 'row-1', Name: opts.initialName ?? 'Acme' }) };
    const result = new BaseEntityResult(
      this.saveResultValue,
      opts.concurrencyConflictFields
        ? `Concurrency conflict on ${opts.concurrencyConflictFields.join(', ')}`
        : ''
    );
    if (opts.concurrencyConflictFields) {
      result.ConcurrencyConflict = {
        ConflictingFields: opts.concurrencyConflictFields,
      };
    }
    this.mockLatestResult = result;
  }

  public override get LatestResult(): BaseEntityResult {
    return this.mockLatestResult;
  }

  public override async LoadFromData(data: ViewingRecord): Promise<boolean> {
    await this.LoadFromDataSpy(data);
    Object.assign(this.mockRecord, data);
    return true;
  }

  public override async InnerLoad(_key: CompositeKey): Promise<boolean> {
    return true;
  }

  public override CheckPermissions(): boolean {
    return this.canUpdateValue;
  }

  public override GetAll(): ViewingRecord {
    return { ...this.mockRecord };
  }

  public override async Save(): Promise<boolean> {
    await this.SaveSpy();
    return this.saveResultValue;
  }

  public override GetFieldByName(name: string) {
    const field = super.GetFieldByName(name);
    if (!field) {
      return null;
    }
    Object.defineProperty(field, 'Value', {
      get: () => this.mockRecord[name],
      set: (v: ViewingFieldValue) => {
        this.mockRecord[name] = v;
      },
      configurable: true,
    });
    return field;
  }
}

function createHydratedBaseEntity(opts: {
  entityInfo?: EntityInfo;
  initialName?: string;
  canUpdate?: boolean;
  saveResult?: boolean;
  concurrencyConflictFields?: string[];
} = {}): BaseEntity {
  return new MockEditableEntity(opts.entityInfo ?? createMockEntity(), opts);
}

describe('GridEditSessionCore & grid-edit-session.util', () => {
  let user: UserInfo;

  beforeEach(() => {
    user = createMockUser('user-42');
  });

  it('builds eligibility cache once per session and detects entity/user mismatch', () => {
    const entity = createMockEntity({
      deniedRead: ['SecretNote'],
      deniedUpdate: ['Name'],
    });
    const cache = GridEditSessionCore.BuildEligibilityCache(entity, user);

    expect(cache.canUpdateEntity).toBe(true);
    expect(cache.editableFields.has('name')).toBe(false);
    expect(cache.readonlyReasons.get('id')).toBe('primary-key');
    expect(cache.readonlyReasons.get('computedtotal')).toBe('virtual-field');
    expect(cache.readonlyReasons.get('secrethash')).toBe('encrypted-field');
    expect(cache.readonlyReasons.get('rownum')).toBe('auto-increment');
    expect(cache.readonlyReasons.get('lockedcol')).toBe('field-disallows-update');
    expect(cache.readonlyReasons.get('systemstamp')).toBe('field-readonly');
    expect(cache.readonlyReasons.get('secretnote')).toBe('fls-read-denied');
    expect(cache.readonlyReasons.get('name')).toBe('fls-update-denied');

    expect(IsEligibilityCacheValidFor(cache, entity, user)).toBe(true);
    expect(IsEligibilityCacheValidFor(cache, entity, createMockUser('user-99'))).toBe(false);
    expect(IsEligibilityCacheValidFor(cache, createMockEntity({ id: 'ent-2' }), user)).toBe(false);
  });

  it('marks all fields non-editable when entity disallows UpdateAPI or user lacks Update RLS', () => {
    const apiBlocked = BuildEntityFieldEditEligibilityCache(
      createMockEntity({ allowUpdateAPI: false }),
      user
    );
    expect(apiBlocked.entityAllowsUpdateAPI).toBe(false);
    expect(CanInlineEditField(apiBlocked, 'Name')).toEqual({
      editable: false,
      reason: 'entity-disallows-update',
    });
    expect(DescribeFieldReadonlyReason('Name', 'entity-disallows-update')).toContain('Update');

    const rlsBlocked = BuildEntityFieldEditEligibilityCache(
      createMockEntity({ canUpdateRLS: false }),
      user
    );
    expect(rlsBlocked.canUpdateEntity).toBe(false);
    expect(CanInlineEditField(rlsBlocked, 'Name')).toEqual({
      editable: false,
      reason: 'user-lacks-update-permission',
    });
    expect(DescribeFieldReadonlyReason('MissingField', 'unknown-field')).toContain('MissingField');
  });

  it('short-circuits SaveInlineCellEdit with NO_CHANGE when value is unchanged', async () => {
    const entity = createMockEntity();
    const result = await GridEditSessionCore.SaveInlineCellEdit({
      entityInfo: entity,
      user,
      rowSnapshot: { ID: 'row-1', Name: 'Acme' },
      fieldName: 'Name',
      newValue: 'Acme',
      originalValue: 'Acme',
    });

    expect(result.success).toBe(true);
    expect(result.code).toBe('NO_CHANGE');
    expect(result.rollbackValue).toBe('Acme');
  });

  it('rejects SaveInlineCellEdit when FLS or permissions disallow editing the field', async () => {
    const entity = createMockEntity({ deniedUpdate: ['Name'] });
    const getEntitySpy = vi.fn();
    const provider: GridMutationProvider = {
      CurrentUser: user,
      GetEntityObject: getEntitySpy,
    };

    const result = await SaveInlineCellEdit({
      entityInfo: entity,
      user,
      provider,
      rowSnapshot: { ID: 'row-1', Name: 'Acme' },
      fieldName: 'Name',
      newValue: 'Beta',
      originalValue: 'Acme',
    });

    expect(result.success).toBe(false);
    expect(result.code).toBe('PERMISSION_DENIED');
    expect(result.rollbackValue).toBe('Acme');
    expect(getEntitySpy).not.toHaveBeenCalled();
  });

  it('saves valid inline cell edits via BaseEntity Save and returns updated row data', async () => {
    const entity = createMockEntity();
    const mockRecord = createHydratedBaseEntity({ initialName: 'Acme', saveResult: true });

    const provider: GridMutationProvider = {
      CurrentUser: user,
      GetEntityObject: vi.fn().mockResolvedValue(mockRecord),
    };

    const result = await GridEditSessionCore.SaveInlineCellEdit({
      entityInfo: entity,
      user,
      provider,
      rowSnapshot: { ID: 'row-1', Name: 'Acme' },
      fieldName: 'Name',
      newValue: 'Acme Corp',
      originalValue: 'Acme',
    });

    expect(result.success).toBe(true);
    expect(result.code).toBe('SAVED');
    expect(result.updatedRowData).toEqual({ ID: 'row-1', Name: 'Acme Corp' });
  });

  it('propagates CONCURRENCY_CONFLICT from LatestResult with conflicting field list', async () => {
    const entity = createMockEntity();
    const mockRecord = createHydratedBaseEntity({
      initialName: 'Acme',
      saveResult: false,
      concurrencyConflictFields: ['Name'],
    });

    const provider: GridMutationProvider = {
      CurrentUser: user,
      GetEntityObject: vi.fn().mockResolvedValue(mockRecord),
    };

    const result = await SaveInlineCellEdit({
      entityInfo: entity,
      user,
      provider,
      rowSnapshot: { ID: 'row-1', Name: 'Acme' },
      fieldName: 'Name',
      newValue: 'My Edit',
      originalValue: 'Acme',
    });

    expect(result.success).toBe(false);
    expect(result.code).toBe('CONCURRENCY_CONFLICT');
    expect(result.rollbackValue).toBe('Acme');
    expect(result.conflictingFields).toEqual(['Name']);
  });

  it('reloads latest entity row cleanly via ReloadLatestEntityRow', async () => {
    const entity = createMockEntity();
    const mockRecord = new MockEditableEntity(entity, {
      freshRecord: { ID: 'row-1', Name: 'Fresh Value' },
    });

    const provider: GridMutationProvider = {
      CurrentUser: user,
      GetEntityObject: vi.fn().mockResolvedValue(mockRecord),
    };

    const reload = await ReloadLatestEntityRow(entity, provider, { ID: 'row-1' }, user);
    expect(reload.success).toBe(true);
    expect(reload.rowData).toEqual({ ID: 'row-1', Name: 'Fresh Value' });
  });

  it('chunks bulk edits cleanly across TransactionGroup batches using MAX_BULK_EDIT_RECORDS ceiling', async () => {
    expect(MAX_BULK_EDIT_RECORDS).toBe(100);
    const entity = createMockEntity();

    const submitMock = vi.fn().mockResolvedValue(true);
    const createTxGroup = vi.fn().mockImplementation(async () => ({
      Submit: submitMock,
    }));

    const hydratedEntities: BaseEntity[] = [];
    const provider: GridMutationProvider = {
      CurrentUser: user,
      GetEntityObject: vi.fn().mockImplementation(async () => {
        const mockEntity = createHydratedBaseEntity();
        hydratedEntities.push(mockEntity);
        return mockEntity;
      }),
      CreateTransactionGroup: createTxGroup,
    };

    const rows = Array.from({ length: 5 }, (_, idx) => ({ ID: `row-${idx}`, Name: `Old ${idx}` }));
    const res = await ExecuteBulkFieldEdit({
      entityInfo: entity,
      user,
      provider,
      rows,
      fieldName: 'Name',
      newValue: 'Bulk Updated',
      maxBatchSize: 2,
    });

    expect(res.success).toBe(true);
    expect(res.totalAttempted).toBe(5);
    expect(res.updatedCount).toBe(5);
    expect(res.batchCount).toBe(3);
    expect(res.failedBatchIndices).toEqual([]);
    expect(createTxGroup).toHaveBeenCalledTimes(3);
    expect(submitMock).toHaveBeenCalledTimes(3);
    expect(hydratedEntities).toHaveLength(5);
    expect(hydratedEntities.every((item) => item.TransactionGroup != null)).toBe(true);
  });

  describe('P0 #4: SaveInlineRecordPatch atomic multi-field updates', () => {
    it('hydrates from unmutated original record, applies all patched fields, and calls Save() ONCE', async () => {
      const entity = createMockEntity({
        fields: [
          createField({ Name: 'ID', IsPrimaryKey: true, Type: 'uniqueidentifier' }),
          createField({ Name: 'Status', AllowUpdateAPI: true }),
          createField({ Name: 'Owner', AllowUpdateAPI: true }),
        ],
      });
      const mockRecord = new MockEditableEntity(entity, {
        freshRecord: { ID: 'card-1', Status: 'Pending', Owner: 'Bob' },
      });
      const getEntitySpy = vi.fn().mockResolvedValue(mockRecord);
      const provider: GridMutationProvider = {
        CurrentUser: user,
        GetEntityObject: getEntitySpy,
      };

      const originalSnapshot: ViewingRecord = { ID: 'card-1', Status: 'Pending', Owner: 'Bob' };
      const res = await GridEditSessionCore.SaveInlineRecordPatch({
        EntityInfo: entity,
        Record: originalSnapshot,
        Patch: { Status: 'Shipped', Owner: 'Alice' },
        Provider: provider,
        ContextUser: user,
      });

      expect(res.Success).toBe(true);
      expect(res.Code).toBe('SAVED');
      expect(getEntitySpy).toHaveBeenCalledTimes(1);
      expect(mockRecord.SaveSpy).toHaveBeenCalledTimes(1);
      expect(res.UpdatedRecord).toEqual({ ID: 'card-1', Status: 'Shipped', Owner: 'Alice' });
      // Original snapshot remains untouched
      expect(originalSnapshot).toEqual({ ID: 'card-1', Status: 'Pending', Owner: 'Bob' });
    });

    it('preflights ALL fields atomically and aborts BEFORE loading or saving when ANY field fails FLS/eligibility', async () => {
      const entity = createMockEntity({
        fields: [
          createField({ Name: 'ID', IsPrimaryKey: true, Type: 'uniqueidentifier' }),
          createField({ Name: 'Status', AllowUpdateAPI: true }),
          createField({ Name: 'Owner', AllowUpdateAPI: true }),
        ],
        deniedUpdate: ['Owner'],
      });
      const getEntitySpy = vi.fn();
      const provider: GridMutationProvider = {
        CurrentUser: user,
        GetEntityObject: getEntitySpy,
      };

      const res = await SaveInlineRecordPatch({
        EntityInfo: entity,
        Record: { ID: 'card-1', Status: 'Pending', Owner: 'Bob' },
        Patch: { Status: 'Shipped', Owner: 'Alice' },
        Provider: provider,
        ContextUser: user,
      });

      expect(res.Success).toBe(false);
      expect(res.Code).toBe('PERMISSION_DENIED');
      expect(res.FailedFieldName).toBe('Owner');
      expect(res.ErrorMessage).toContain('Owner');
      // Neither Status nor Owner was loaded or persisted
      expect(getEntitySpy).not.toHaveBeenCalled();
    });

    it('propagates concurrency conflicts and short-circuits empty patches cleanly', async () => {
      const entity = createMockEntity();
      const emptyRes = await SaveInlineRecordPatch({
        EntityInfo: entity,
        Record: { ID: 'row-1', Name: 'Acme' },
        Patch: {},
        ContextUser: user,
      });
      expect(emptyRes).toEqual({ Success: true, Code: 'NO_CHANGE' });

      const conflictEntity = new MockEditableEntity(entity, {
        saveResult: false,
        concurrencyConflictFields: ['Name'],
      });
      const provider: GridMutationProvider = {
        CurrentUser: user,
        GetEntityObject: vi.fn().mockResolvedValue(conflictEntity),
      };
      const conflictRes = await SaveInlineRecordPatch({
        EntityInfo: entity,
        Record: { ID: 'row-1', Name: 'Acme' },
        Patch: { Name: 'Updated' },
        Provider: provider,
        ContextUser: user,
      });
      expect(conflictRes.Success).toBe(false);
      expect(conflictRes.Code).toBe('CONCURRENCY_CONFLICT');
      expect(conflictRes.ConcurrencyConflict).toBe(true);
      expect(conflictRes.ConflictingFields).toEqual(['Name']);
    });

    it('P1-D: catches rejected GetEntityObject, Load, and Save promises and returns structured SAVE_FAILED results', async () => {
      const entity = createMockEntity();

      const getEntityRejectProvider: GridMutationProvider = {
        CurrentUser: user,
        GetEntityObject: vi.fn().mockRejectedValue(new Error('Network offline')),
      };
      const getObjRes = await SaveInlineRecordPatch({
        EntityInfo: entity,
        Record: { ID: 'row-1', Name: 'Acme' },
        Patch: { Name: 'Beta' },
        Provider: getEntityRejectProvider,
        ContextUser: user,
      });
      expect(getObjRes.Success).toBe(false);
      expect(getObjRes.Code).toBe('SAVE_FAILED');
      expect(getObjRes.ErrorMessage).toContain('Network offline');

      const rejectingSaveEntity = new MockEditableEntity(entity);
      rejectingSaveEntity.Save = vi.fn().mockRejectedValue(new Error('SQL deadlock'));
      const saveRejectProvider: GridMutationProvider = {
        CurrentUser: user,
        GetEntityObject: vi.fn().mockResolvedValue(rejectingSaveEntity),
      };
      const saveRes = await SaveInlineRecordPatch({
        EntityInfo: entity,
        Record: { ID: 'row-1', Name: 'Acme' },
        Patch: { Name: 'Beta' },
        Provider: saveRejectProvider,
        ContextUser: user,
      });
      expect(saveRes.Success).toBe(false);
      expect(saveRes.Code).toBe('SAVE_FAILED');
      expect(saveRes.ErrorMessage).toContain('SQL deadlock');

      const rejectingLoadEntity = new MockEditableEntity(entity);
      rejectingLoadEntity.LoadFromData = vi.fn().mockRejectedValue(new Error('Hydration crashed'));
      const loadRejectProvider: GridMutationProvider = {
        CurrentUser: user,
        GetEntityObject: vi.fn().mockResolvedValue(rejectingLoadEntity),
      };
      const loadRes = await SaveInlineRecordPatch({
        EntityInfo: entity,
        Record: { ID: 'row-1', Name: 'Acme' },
        Patch: { Name: 'Beta' },
        Provider: loadRejectProvider,
        ContextUser: user,
      });
      expect(loadRes.Success).toBe(false);
      expect(loadRes.Code).toBe('SAVE_FAILED');
      expect(loadRes.ErrorMessage).toContain('Hydration crashed');
    });

    it('P1-D: rejects missing or empty primary keys upfront so Save() is NEVER called', async () => {
      const entity = createMockEntity();
      const mockRecord = new MockEditableEntity(entity);
      const getEntitySpy = vi.fn().mockResolvedValue(mockRecord);
      const provider: GridMutationProvider = {
        CurrentUser: user,
        GetEntityObject: getEntitySpy,
      };

      for (const badRecord of [
        { Name: 'Acme' },
        { ID: null, Name: 'Acme' },
        { ID: '', Name: 'Acme' },
        { ID: '   ', Name: 'Acme' },
      ] as ViewingRecord[]) {
        const res = await SaveInlineRecordPatch({
          EntityInfo: entity,
          Record: badRecord,
          Patch: { Name: 'Updated' },
          Provider: provider,
          ContextUser: user,
        });
        expect(res.Success).toBe(false);
        expect(res.Code).toBe('SAVE_FAILED');
        expect(res.ErrorMessage).toMatch(/primary key/i);
      }

      expect(getEntitySpy).not.toHaveBeenCalled();
      expect(mockRecord.SaveSpy).not.toHaveBeenCalled();
    });

    it('P1-D: NormalizeViewingRecordKey & AreViewingRecordKeysEqual preserve case on non-UUID PKs while folding RFC-4122 UUIDs', () => {
      const upperUuid = 'AAAAAAAA-BBBB-CCCC-DDDD-EEEEEEEEEEEE';
      const lowerUuid = 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee';

      expect(NormalizeViewingRecordKey(upperUuid)).toBe(lowerUuid);
      expect(NormalizeViewingRecordKey(lowerUuid)).toBe(lowerUuid);
      expect(AreViewingRecordKeysEqual(upperUuid, lowerUuid)).toBe(true);
      expect(NormalizeViewingRecordKey(`ID|${upperUuid}`)).toBe(`ID|${lowerUuid}`);
      expect(AreViewingRecordKeysEqual(`ID|${upperUuid}`, `ID|${lowerUuid}`)).toBe(true);

      // Non-UUID string PKs remain strictly case-sensitive
      expect(NormalizeViewingRecordKey('A')).toBe('A');
      expect(NormalizeViewingRecordKey('a')).toBe('a');
      expect(AreViewingRecordKeysEqual('A', 'a')).toBe(false);
      expect(AreViewingRecordKeysEqual('abc', 'ABC')).toBe(false);
      expect(AreViewingRecordKeysEqual('Code|abc', 'Code|ABC')).toBe(false);
      expect(AreViewingRecordKeysEqual('abc', 'abc')).toBe(true);
    });

    it('routes ExecuteBulkFieldEdit through Entity.BulkUpdateField Remote Operation when RouteOperation is available', async () => {
      const entity = createMockEntity({ name: 'MJ_BizApps_Common: People' });
      const user = createMockUser();
      const rows: ViewingRecord[] = [
        { ID: '11111111-1111-4111-8111-111111111111', Name: 'Dubois' },
        { ID: '22222222-2222-4222-8222-222222222222', Name: 'Dubois' },
        { ID: '33333333-3333-4333-8333-333333333333', Name: 'Dubois' },
      ];

      const routeSpy = vi.fn().mockImplementation(async (opKey: string, input: BulkUpdateEntityFieldInput) => {
        expect(opKey).toBe(ENTITY_BULK_UPDATE_FIELD_KEY);
        expect(input.EntityName).toBe('MJ_BizApps_Common: People');
        expect(input.FieldName).toBe('Name');
        expect(input.NewValue).toBe('Dubois-y');
        expect(input.RecordKeys).toEqual([
          'ID|11111111-1111-4111-8111-111111111111',
          'ID|22222222-2222-4222-8222-222222222222',
          'ID|33333333-3333-4333-8333-333333333333',
        ]);
        const output: BulkUpdateEntityFieldOutput = {
          Success: true,
          TotalAttempted: 3,
          UpdatedCount: 3,
          BatchCount: 1,
          FailedBatchIndices: [],
          FailedRecordKeys: [],
        };
        return { Success: true, ResultCode: 'SUCCESS', Output: output };
      });
      const createTgSpy = vi.fn();

      const provider: GridMutationProvider = {
        CurrentUser: user,
        GetEntityObject: vi.fn(),
        CreateTransactionGroup: createTgSpy,
        RouteOperation: routeSpy,
      };

      const res = await ExecuteBulkFieldEdit({
        entityInfo: entity,
        user,
        provider,
        rows,
        fieldName: 'Name',
        newValue: 'Dubois-y',
      });

      expect(res.success).toBe(true);
      expect(res.executedRemotely).toBe(true);
      expect(res.totalAttempted).toBe(3);
      expect(res.updatedCount).toBe(3);
      expect(routeSpy).toHaveBeenCalledTimes(1);
      expect(createTgSpy).not.toHaveBeenCalled();
    });

    it('falls back seamlessly to chunked TransactionGroup when server reports UNKNOWN_OPERATION and fails loudly if Save() returns false', async () => {
      const entity = createMockEntity({ name: 'MJ_BizApps_Common: People' });
      const user = createMockUser();
      const rows: ViewingRecord[] = [
        { ID: '11111111-1111-4111-8111-111111111111', Name: 'Dubois' },
        { ID: '22222222-2222-4222-8222-222222222222', Name: 'Dubois' },
        { ID: '33333333-3333-4333-8333-333333333333', Name: 'Dubois' },
      ];

      const submitSpy = vi.fn().mockResolvedValue(true);
      const savedEntities: MockEditableEntity[] = [];
      const provider: GridMutationProvider = {
        CurrentUser: user,
        RouteOperation: vi.fn().mockResolvedValue({
          Success: false,
          ResultCode: 'UNKNOWN_OPERATION',
          ErrorMessage: 'Not registered',
        }),
        CreateTransactionGroup: vi.fn().mockResolvedValue({ Submit: submitSpy }),
        GetEntityObject: vi.fn().mockImplementation(async () => {
          const mock = new MockEditableEntity(entity, { initialName: 'Dubois', saveResult: true });
          savedEntities.push(mock);
          return mock;
        }),
      };

      const fallbackRes = await ExecuteBulkFieldEdit({
        entityInfo: entity,
        user,
        provider,
        rows,
        fieldName: 'Name',
        newValue: 'Dubois-y',
      });

      expect(fallbackRes.success).toBe(true);
      expect(fallbackRes.executedRemotely).toBe(false);
      expect(fallbackRes.updatedCount).toBe(3);
      expect(savedEntities.length).toBe(3);
      expect(submitSpy).toHaveBeenCalledTimes(1);

      // Verify Save() returning false fails the batch instead of silently reporting success
      const failingProvider: GridMutationProvider = {
        CurrentUser: user,
        CreateTransactionGroup: vi.fn().mockResolvedValue({ Submit: vi.fn().mockResolvedValue(true) }),
        GetEntityObject: vi.fn().mockImplementation(async () => new MockEditableEntity(entity, { initialName: 'Dubois', saveResult: false })),
      };
      const failRes = await ExecuteBulkFieldEdit({
        entityInfo: entity,
        user,
        provider: failingProvider,
        rows,
        fieldName: 'Name',
        newValue: 'Dubois-y',
      });
      expect(failRes.success).toBe(false);
      expect(failRes.updatedCount).toBe(0);
      expect(failRes.failedBatchIndices).toEqual([0]);
    });
  });
});
