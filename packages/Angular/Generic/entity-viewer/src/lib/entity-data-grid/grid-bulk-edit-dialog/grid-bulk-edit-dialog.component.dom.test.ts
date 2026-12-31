import { describe, it, expect, afterEach, vi } from 'vitest';
import {
  BaseEntity,
  BaseEntityResult,
  EntityField,
  EntityFieldInfo,
  EntityInfo,
  EntityUserPermissionInfo,
  IMetadataProvider,
  TransactionGroupBase,
  UserInfo,
} from '@memberjunction/core';
import { renderComponentFixture, query, queryAll, capture } from '@memberjunction/ng-test-utils';
import { GridMutationProvider } from '@memberjunction/viewing-core';
import { GridBulkEditDialogComponent } from './grid-bulk-edit-dialog.component';

function makeField(overrides: Partial<EntityFieldInfo>): EntityFieldInfo {
  return {
    Name: 'Field',
    DisplayNameOrName: overrides.Name ?? 'Field',
    Type: 'nvarchar',
    AllowsNull: true,
    IsPrimaryKey: false,
    Encrypt: false,
    AutoIncrement: false,
    IsVirtual: false,
    AllowUpdateAPI: true,
    ReadOnly: false,
    EntityFieldValues: [],
    ...overrides,
  } as EntityFieldInfo;
}

function makeEntity(): EntityInfo {
  const fields = [
    makeField({ Name: 'ID', IsPrimaryKey: true, AllowUpdateAPI: false }),
    makeField({ Name: 'Status', AllowUpdateAPI: true, EntityFieldValues: [{ Value: 'Open' }, { Value: 'Closed' }] as EntityInfo['Fields'][number]['EntityFieldValues'] }),
    makeField({ Name: 'SecretSSN', Encrypt: true, AllowUpdateAPI: true }),
    makeField({ Name: 'PrivateSalary', AllowUpdateAPI: true }),
  ];

  const entity = Object.create(EntityInfo.prototype) as EntityInfo;
  Object.defineProperties(entity, {
    ID: { value: '11111111-1111-1111-1111-111111111111', configurable: true },
    Name: { value: 'Cases', configurable: true },
    AllowUpdateAPI: { value: true, configurable: true },
    Fields: { value: fields, configurable: true },
    PrimaryKeys: { value: [fields[0]], configurable: true },
    GetEffectiveDeniedReadFields: { value: vi.fn(() => new Set<string>()), configurable: true },
    GetDeniedUpdateFields: { value: vi.fn(() => new Set(['privatesalary'])), configurable: true },
    GetUserPermisions: { value: vi.fn(() => ({ CanUpdate: true }) as EntityUserPermissionInfo), configurable: true },
    UserExemptFromRowLevelSecurity: { value: vi.fn(() => true), configurable: true },
    GetUserRowLevelSecurityInfo: { value: vi.fn(() => []), configurable: true },
  });
  return entity;
}

function makeUser(): UserInfo {
  return { ID: '22222222-2222-2222-2222-222222222222', Name: 'Editor' } as UserInfo;
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe('GridBulkEditDialogComponent (DOM)', () => {
  it('filters out PK, Encrypted, and FLS-denied fields from the field selector', () => {
    const f = renderComponentFixture(GridBulkEditDialogComponent, {
      imports: [GridBulkEditDialogComponent],
      inputs: {
        IsOpen: true,
        Entity: makeEntity(),
        CurrentUser: makeUser(),
        SelectedRows: [{ ID: '1', Status: 'Open' }],
      },
    });

    const options = queryAll(f, '#mj-bulk-edit-field-select option').map((o) =>
      o.getAttribute('value')
    );
    expect(options).toEqual(['Status']);
    expect(options).not.toContain('ID');
    expect(options).not.toContain('SecretSSN');
    expect(options).not.toContain('PrivateSalary');
  });

  it('orders Primary action button LEFT of Cancel button and emits Cancelled on Cancel', () => {
    const f = renderComponentFixture(GridBulkEditDialogComponent, {
      imports: [GridBulkEditDialogComponent],
      inputs: {
        IsOpen: true,
        Entity: makeEntity(),
        CurrentUser: makeUser(),
        SelectedRows: [{ ID: '1', Status: 'Open' }],
      },
    });
    const comp = f.componentInstance as GridBulkEditDialogComponent;
    const cancelled = capture(comp.Cancelled);

    const footerButtons = queryAll(f, '.bulk-edit-footer button');
    expect(footerButtons.length).toBe(2);
    expect(footerButtons[0].getAttribute('data-bulk-dialog')).toBe('apply');
    expect(footerButtons[1].getAttribute('data-bulk-dialog')).toBe('cancel');

    (footerButtons[1] as HTMLButtonElement).click();
    expect(cancelled.length).toBe(1);
  });

  it('submits selected edits atomically via TransactionGroup when clicking Apply Bulk Edit', async () => {
    const entity = makeEntity();
    const user = makeUser();
    const submitSpy = vi.fn(async () => true);

    const mockProvider: GridMutationProvider = {
      CreateTransactionGroup: vi.fn(async () => ({ Submit: submitSpy }) as Partial<TransactionGroupBase> as TransactionGroupBase),
      GetEntityObject: vi.fn(async () => {
        const field = { Name: 'Status', Value: 'Open' } as EntityField;
        const mockEntity = Object.create(BaseEntity.prototype) as BaseEntity;
        Object.defineProperties(mockEntity, {
          LoadFromData: { value: vi.fn(async () => true), configurable: true },
          CheckPermissions: { value: vi.fn(() => true), configurable: true },
          GetFieldByName: { value: vi.fn(() => field), configurable: true },
          TransactionGroup: { value: undefined, writable: true, configurable: true },
          Save: { value: vi.fn(async () => true), configurable: true },
        });
        return mockEntity;
      }),
    } as Partial<GridMutationProvider> as GridMutationProvider;

    const f = renderComponentFixture(GridBulkEditDialogComponent, {
      imports: [GridBulkEditDialogComponent],
      inputs: {
        IsOpen: true,
        Entity: entity,
        CurrentUser: user,
        Provider: mockProvider,
        SelectedRows: [
          { ID: '1', Status: 'Open' },
          { ID: '2', Status: 'Open' },
          { ID: '3', Status: 'Open' },
        ],
      },
    });

    const comp = f.componentInstance as GridBulkEditDialogComponent;
    comp.PendingValue = 'Closed';
    const completed = capture(comp.Completed);

    (query(f, '[data-bulk-dialog="apply"]') as HTMLButtonElement).click();
    await new Promise((r) => setTimeout(r, 10));
    f.detectChanges(false);

    expect(submitSpy).toHaveBeenCalledTimes(1);
    expect(completed.length).toBe(1);
    expect(completed[0]).toMatchObject({ success: true, totalAttempted: 3, updatedCount: 3, batchCount: 1 });
  });
});
