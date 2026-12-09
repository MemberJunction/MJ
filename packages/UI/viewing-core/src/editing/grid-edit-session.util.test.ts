import { describe, it, expect, vi, beforeEach } from 'vitest';
import {
  BaseEntity,
  EntityFieldInfo,
  EntityInfo,
  EntityPermissionType,
  UserInfo,
} from '@memberjunction/core';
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

  return {
    ID: opts.id ?? 'ent-1',
    Name: opts.name ?? 'Test Accounts',
    AllowUpdateAPI: opts.allowUpdateAPI ?? true,
    PrimaryKeys: fields.filter((f) => f.IsPrimaryKey),
    Fields: fields,
    UserExemptFromRowLevelSecurity: vi.fn().mockReturnValue(true),
    GetUserRowLevelSecurityInfo: vi.fn().mockReturnValue([]),
    GetUserPermisions: vi.fn().mockReturnValue({
      CanCreate: true,
      CanRead: true,
      CanUpdate: opts.canUpdateRLS ?? true,
      CanDelete: true,
    }),
    UserHasPermission: vi.fn().mockImplementation((_user: UserInfo, perm: EntityPermissionType) => {
      if (perm === EntityPermissionType.Update) return opts.canUpdateRLS ?? true;
      return true;
    }),
    GetDeniedReadFields: vi.fn().mockReturnValue(deniedRead),
    GetDeniedUpdateFields: vi.fn().mockReturnValue(deniedUpdate),
  } as unknown as EntityInfo;
}

function createHydratedBaseEntity(opts: {
  initialName?: string;
  canUpdate?: boolean;
  saveResult?: boolean;
  concurrencyConflictFields?: string[];
} = {}): BaseEntity {
  const fieldState = { Value: opts.initialName ?? 'Acme' };
  const record: Record<string, unknown> = { ID: 'row-1', Name: fieldState.Value };

  return {
    LoadFromData: vi.fn().mockResolvedValue(true),
    InnerLoad: vi.fn().mockResolvedValue(true),
    CheckPermissions: vi.fn().mockReturnValue(opts.canUpdate ?? true),
    GetFieldByName: vi.fn().mockImplementation((name: string) => {
      if (name === 'Name') {
        return {
          get Value() {
            return fieldState.Value;
          },
          set Value(v: unknown) {
            fieldState.Value = String(v);
            record.Name = v;
          },
        };
      }
      return null;
    }),
    Save: vi.fn().mockResolvedValue(opts.saveResult ?? true),
    GetAll: vi.fn().mockImplementation(() => ({ ...record })),
    LatestResult: opts.concurrencyConflictFields
      ? {
          CompleteMessage: `Concurrency conflict on ${opts.concurrencyConflictFields.join(', ')}`,
          ConcurrencyConflict: {
            ConflictingFields: opts.concurrencyConflictFields,
          },
        }
      : null,
  } as unknown as BaseEntity;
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
    const mockRecord = {
      InnerLoad: vi.fn().mockResolvedValue(true),
      GetAll: vi.fn().mockReturnValue({ ID: 'row-1', Name: 'Fresh Value' }),
    } as unknown as BaseEntity;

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
});
