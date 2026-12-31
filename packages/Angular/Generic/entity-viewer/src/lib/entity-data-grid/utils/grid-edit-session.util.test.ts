import { describe, it, expect, vi } from 'vitest';
import {
  BaseEntity,
  BaseEntityResult,
  EntityField,
  EntityFieldInfo,
  EntityInfo,
  EntityPermissionType,
  EntityUserPermissionInfo,
  TransactionGroupBase,
  UserInfo,
} from '@memberjunction/core';
import {
  BuildEntityFieldEditEligibilityCache,
  CanInlineEditField,
  ExecuteBulkFieldEdit,
  GridMutationProvider,
  IsEligibilityCacheValidFor,
  MAX_BULK_EDIT_RECORDS,
  ReloadLatestEntityRow,
  SaveInlineCellEdit,
} from '@memberjunction/viewing-core';

function makeField(overrides: Partial<EntityFieldInfo>): EntityFieldInfo {
  return {
    Name: 'Field',
    IsPrimaryKey: false,
    Encrypt: false,
    AutoIncrement: false,
    IsVirtual: false,
    AllowUpdateAPI: true,
    ReadOnly: false,
    ...overrides,
  } as EntityFieldInfo;
}

function makeEntityInfo(options: {
  id?: string;
  name?: string;
  allowUpdateAPI?: boolean;
  canUpdate?: boolean;
  deniedRead?: string[];
  deniedUpdate?: string[];
  fields?: EntityFieldInfo[];
  rlsExempt?: boolean;
}): EntityInfo {
  const fields = options.fields ?? [
    makeField({ Name: 'ID', IsPrimaryKey: true, AllowUpdateAPI: false }),
    makeField({ Name: 'Name', AllowUpdateAPI: true }),
    makeField({ Name: 'SSN', Encrypt: true, AllowUpdateAPI: true }),
    makeField({ Name: 'Salary', AllowUpdateAPI: true }),
    makeField({ Name: 'ComputedTotal', IsVirtual: true, AllowUpdateAPI: false }),
    makeField({ Name: 'IdentitySeq', AutoIncrement: true, AllowUpdateAPI: false }),
    makeField({ Name: 'ReadOnlyCode', ReadOnly: true, AllowUpdateAPI: true }),
  ];

  const deniedRead = new Set((options.deniedRead ?? []).map((f) => f.toLowerCase()));
  const deniedUpdate = new Set((options.deniedUpdate ?? []).map((f) => f.toLowerCase()));

  const getDeniedRead = vi.fn(() => deniedRead);
  const getDeniedUpdate = vi.fn(() => deniedUpdate);

  const entity = Object.create(EntityInfo.prototype) as EntityInfo;
  Object.defineProperties(entity, {
    ID: { value: options.id ?? '11111111-1111-1111-1111-111111111111', configurable: true },
    Name: { value: options.name ?? 'Contacts', configurable: true },
    AllowUpdateAPI: { value: options.allowUpdateAPI ?? true, configurable: true },
    Fields: { value: fields, configurable: true },
    PrimaryKeys: { value: fields.filter((f) => f.IsPrimaryKey), configurable: true },
    GetEffectiveDeniedReadFields: { value: getDeniedRead, configurable: true },
    GetDeniedUpdateFields: { value: getDeniedUpdate, configurable: true },
    GetUserPermisions: { value: vi.fn(() => ({ CanUpdate: options.canUpdate ?? true }) as EntityUserPermissionInfo), configurable: true },
    UserExemptFromRowLevelSecurity: { value: vi.fn(() => options.rlsExempt ?? true), configurable: true },
    GetUserRowLevelSecurityInfo: { value: vi.fn(() => []), configurable: true },
  });
  return entity;
}

function makeUser(id = '22222222-2222-2222-2222-222222222222'): UserInfo {
  return { ID: id, Name: 'Tester', Email: 'tester@example.com' } as UserInfo;
}

describe('grid-edit-session.util', () => {
  it('precomputes GetEffectiveDeniedReadFields & GetDeniedUpdateFields once and enforces FLS, PK, Encrypt, Virtual, AutoIncrement, ReadOnly & AllowUpdateAPI', () => {
    const entityInfo = makeEntityInfo({
      deniedRead: ['Salary'],
      deniedUpdate: ['Status'],
      fields: [
        makeField({ Name: 'ID', IsPrimaryKey: true, AllowUpdateAPI: false }),
        makeField({ Name: 'Name', AllowUpdateAPI: true }),
        makeField({ Name: 'SSN', Encrypt: true, AllowUpdateAPI: true }),
        makeField({ Name: 'Salary', AllowUpdateAPI: true }),
        makeField({ Name: 'Status', AllowUpdateAPI: true }),
        makeField({ Name: 'Computed', IsVirtual: true, AllowUpdateAPI: false }),
        makeField({ Name: 'RowNum', AutoIncrement: true, AllowUpdateAPI: false }),
        makeField({ Name: 'Locked', ReadOnly: true, AllowUpdateAPI: true }),
        makeField({ Name: 'SystemTag', AllowUpdateAPI: false }),
      ],
    });
    const user = makeUser();

    const cache = BuildEntityFieldEditEligibilityCache(entityInfo, user);
    expect(entityInfo.GetEffectiveDeniedReadFields).toHaveBeenCalledTimes(1);
    expect(entityInfo.GetDeniedUpdateFields).toHaveBeenCalledTimes(1);
    expect(IsEligibilityCacheValidFor(cache, entityInfo, user)).toBe(true);

    // Repeated per-cell lookups hit O(1) cache without extra EntityInfo calls
    expect(CanInlineEditField(cache, 'Name')).toEqual({ editable: true, reason: null });
    expect(CanInlineEditField(cache, 'name')).toEqual({ editable: true, reason: null });
    expect(CanInlineEditField(cache, 'ID')).toEqual({ editable: false, reason: 'primary-key' });
    expect(CanInlineEditField(cache, 'SSN')).toEqual({ editable: false, reason: 'encrypted-field' });
    expect(CanInlineEditField(cache, 'Salary')).toEqual({ editable: false, reason: 'fls-read-denied' });
    expect(CanInlineEditField(cache, 'Status')).toEqual({ editable: false, reason: 'fls-update-denied' });
    expect(CanInlineEditField(cache, 'Computed')).toEqual({ editable: false, reason: 'virtual-field' });
    expect(CanInlineEditField(cache, 'RowNum')).toEqual({ editable: false, reason: 'auto-increment' });
    expect(CanInlineEditField(cache, 'Locked')).toEqual({ editable: false, reason: 'field-readonly' });
    expect(CanInlineEditField(cache, 'SystemTag')).toEqual({ editable: false, reason: 'field-disallows-update' });
    expect(entityInfo.GetEffectiveDeniedReadFields).toHaveBeenCalledTimes(1);
    expect(entityInfo.GetDeniedUpdateFields).toHaveBeenCalledTimes(1);
  });

  it('hydrates BaseEntity via LoadFromData + GetFieldByName and persists via Save()', async () => {
    const entityInfo = makeEntityInfo({});
    const user = makeUser();
    const fieldStub = { Name: 'Name', Value: 'Old Name' } as EntityField;
    const savedSnapshot = { ID: 'row-1', Name: 'New Name' };

    const mockEntity = Object.create(BaseEntity.prototype) as BaseEntity;
    Object.defineProperties(mockEntity, {
      LoadFromData: { value: vi.fn(async () => true), configurable: true },
      CheckPermissions: { value: vi.fn((type: EntityPermissionType) => type === EntityPermissionType.Update), configurable: true },
      GetFieldByName: { value: vi.fn((f: string) => (f === 'Name' ? fieldStub : null)), configurable: true },
      Save: { value: vi.fn(async () => true), configurable: true },
      GetAll: { value: vi.fn(() => savedSnapshot), configurable: true },
    });

    const mockProvider = {
      GetEntityObject: vi.fn(async () => mockEntity),
    } as Partial<GridMutationProvider> as GridMutationProvider;

    const result = await SaveInlineCellEdit({
      entityInfo,
      user,
      provider: mockProvider,
      rowSnapshot: { ID: 'row-1', Name: 'Old Name' },
      fieldName: 'Name',
      newValue: 'New Name',
      originalValue: 'Old Name',
    });

    expect(result.success).toBe(true);
    expect(result.code).toBe('SAVED');
    expect(fieldStub.Value).toBe('New Name');
    expect(result.updatedRowData).toEqual(savedSnapshot);
  });

  it('handles ConcurrencyConflict by returning rollback metadata and supports ReloadLatestEntityRow recovery', async () => {
    const entityInfo = makeEntityInfo({});
    const user = makeUser();
    const fieldStub = { Name: 'Name', Value: 'Stale Value' } as EntityField;
    const latestFromServer = { ID: 'row-1', Name: 'Concurrent Server Edit' };

    const conflictResult = new BaseEntityResult(false, 'Row updated by another user', 'update');
    conflictResult.ConcurrencyConflict = { ConflictingFields: ['Name'] };

    const conflictEntity = Object.create(BaseEntity.prototype) as BaseEntity;
    Object.defineProperties(conflictEntity, {
      LoadFromData: { value: vi.fn(async () => true), configurable: true },
      CheckPermissions: { value: vi.fn(() => true), configurable: true },
      GetFieldByName: { value: vi.fn(() => fieldStub), configurable: true },
      Save: { value: vi.fn(async () => false), configurable: true },
      InnerLoad: { value: vi.fn(async () => true), configurable: true },
      GetAll: { value: vi.fn(() => latestFromServer), configurable: true },
      LatestResult: { value: conflictResult, configurable: true },
    });

    const mockProvider = {
      GetEntityObject: vi.fn(async () => conflictEntity),
    } as Partial<GridMutationProvider> as GridMutationProvider;

    const saveOutcome = await SaveInlineCellEdit({
      entityInfo,
      user,
      provider: mockProvider,
      rowSnapshot: { ID: 'row-1', Name: 'Stale Value' },
      fieldName: 'Name',
      newValue: 'My Edit',
      originalValue: 'Stale Value',
    });

    expect(saveOutcome.success).toBe(false);
    expect(saveOutcome.code).toBe('CONCURRENCY_CONFLICT');
    expect(saveOutcome.rollbackValue).toBe('Stale Value');
    expect(saveOutcome.conflictingFields).toEqual(['Name']);

    const reloadOutcome = await ReloadLatestEntityRow(
      entityInfo,
      mockProvider,
      { ID: 'row-1', Name: 'Stale Value' },
      user
    );
    expect(reloadOutcome.success).toBe(true);
    expect(reloadOutcome.rowData).toEqual(latestFromServer);
  });

  it('executes Bulk Edit via CreateTransactionGroup in chunks <= MAX_BULK_EDIT_RECORDS (100)', async () => {
    const entityInfo = makeEntityInfo({});
    const user = makeUser();
    const rows = Array.from({ length: 125 }, (_, i) => ({ ID: `row-${i}`, Name: `Before ${i}` }));

    const submittedBatchSizes: number[] = [];
    const createTg = vi.fn(async () => {
      let enlisted = 0;
      const tg = {
        AddTransaction: vi.fn(),
        Submit: vi.fn(async () => {
          submittedBatchSizes.push(enlisted);
          return true;
        }),
        _inc: () => {
          enlisted++;
        },
      };
      return tg as Partial<TransactionGroupBase> as TransactionGroupBase & { _inc: () => void };
    });

    const mockProvider = {
      CreateTransactionGroup: createTg,
      GetEntityObject: vi.fn(async () => {
        const field = { Name: 'Name', Value: '' } as EntityField;
        let assignedTg: (TransactionGroupBase & { _inc?: () => void }) | undefined;
        const mockEntity = Object.create(BaseEntity.prototype) as BaseEntity;
        Object.defineProperties(mockEntity, {
          LoadFromData: { value: vi.fn(async () => true), configurable: true },
          CheckPermissions: { value: vi.fn(() => true), configurable: true },
          GetFieldByName: { value: vi.fn(() => field), configurable: true },
          TransactionGroup: {
            set(tg: TransactionGroupBase | undefined) {
              assignedTg = tg as TransactionGroupBase & { _inc?: () => void };
            },
            get() {
              return assignedTg;
            },
            configurable: true,
          },
          Save: {
            value: vi.fn(async () => {
              assignedTg?._inc?.();
              return true;
            }),
            configurable: true,
          },
        });
        return mockEntity;
      }),
    } as Partial<GridMutationProvider> as GridMutationProvider;

    const result = await ExecuteBulkFieldEdit({
      entityInfo,
      user,
      provider: mockProvider,
      rows,
      fieldName: 'Name',
      newValue: 'Updated Bulk',
    });

    expect(MAX_BULK_EDIT_RECORDS).toBe(100);
    expect(result.success).toBe(true);
    expect(result.totalAttempted).toBe(125);
    expect(result.updatedCount).toBe(125);
    expect(result.batchCount).toBe(2);
    expect(submittedBatchSizes).toEqual([100, 25]);
  });
});
