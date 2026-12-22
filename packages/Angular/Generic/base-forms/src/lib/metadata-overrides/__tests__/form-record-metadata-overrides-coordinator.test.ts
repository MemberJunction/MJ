import { describe, expect, it, vi, afterEach } from 'vitest';
import {
  BaseEntity,
  CompositeKey,
  EntityInfo,
  EntityPermissionType,
  IMetadataProvider,
  RunView,
  UserInfo,
} from '@memberjunction/core';
import { MJMetadataOverrideEntity } from '@memberjunction/core-entities';
import { FormRecordMetadataOverridesCoordinatorService } from '../form-record-metadata-overrides-coordinator.service';

const ENTITY_ID = 'E0000001-0000-0000-0000-000000000001';
const REC_A_ID = 'A0000001-0000-0000-0000-000000000001';
const REC_B_ID = 'B0000002-0000-0000-0000-000000000002';

function makeEntityInfo(allowOverrides = true): EntityInfo {
  return {
    ID: ENTITY_ID,
    Name: 'MJ: AI Agents',
    AllowMetadataOverrides: allowOverrides,
    Fields: [
      { Name: 'ID', IsPrimaryKey: true, DisplayNameOrName: 'ID' },
      { Name: 'Description', IsPrimaryKey: false, DisplayNameOrName: 'Description' },
    ],
  } as unknown as EntityInfo;
}

function makeRecord(entityInfo: EntityInfo, id: string, isSaved = true): BaseEntity {
  const pk = new CompositeKey([{ FieldName: 'ID', Value: id }]);
  return {
    IsSaved: isSaved,
    EntityInfo: entityInfo,
    PrimaryKey: pk,
    Fields: [
      { Name: 'ID', Value: id, Dirty: false },
      { Name: 'Description', Value: 'Value', Dirty: false },
    ],
  } as unknown as BaseEntity;
}

function makeProvider(canRead = true): IMetadataProvider {
  const user = { ID: 'U0000001-0000-0000-0000-000000000001', Name: 'Admin' } as unknown as UserInfo;
  const overrideEntityInfo = {
    Name: 'MJ: Metadata Overrides',
    GetUserPermisions: () => ({
      CanRead: canRead,
      CanCreate: canRead,
      CanUpdate: canRead,
      CanDelete: canRead,
    }),
  };
  return {
    CurrentUser: user,
    Entities: [overrideEntityInfo],
    EntityByName: (name: string) => (name === 'MJ: Metadata Overrides' ? overrideEntityInfo : undefined),
    Authorizations: [],
  } as unknown as IMetadataProvider;
}

function makeOverride(id: string, recordId: string, fieldName: string, overrideValue: string): MJMetadataOverrideEntity {
  return {
    ID: id,
    ParentID: null,
    ApplicationID: null,
    Application: null,
    EntityID: ENTITY_ID,
    EntityName: 'MJ: AI Agents',
    RecordID: `ID|${recordId}`,
    FieldName: fieldName,
    StoredCoreValue: 'Core',
    OverrideValue: overrideValue,
    Status: 'Active',
    Reason: 'Custom',
    ValidationErrorMessage: null,
    __mj_CreatedAt: new Date('2026-01-01T00:00:00Z'),
    __mj_UpdatedAt: new Date('2026-01-01T00:00:00Z'),
    __mj_CreatedByUser: 'Admin',
    __mj_UpdatedByUser: 'Admin',
  } as unknown as MJMetadataOverrideEntity;
}

function createDeferred<T>() {
  let resolve!: (val: T) => void;
  let reject!: (err: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

describe('FormRecordMetadataOverridesCoordinatorService async state safety', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('ignores stale in-flight LoadForRecord after short-circuit switch to an unsaved record', async () => {
    const entityInfo = makeEntityInfo(true);
    const recordA = makeRecord(entityInfo, REC_A_ID, true);
    const unsavedRecord = makeRecord(entityInfo, '', false);
    const provider = makeProvider(true);

    const deferredA = createDeferred<{
      Success: boolean;
      Results: MJMetadataOverrideEntity[];
      RowCount: number;
      TotalRowCount: number;
      ExecutionTime: number;
      ErrorMessage: string;
    }>();

    vi.spyOn(RunView, 'FromMetadataProvider').mockReturnValue({
      RunView: vi.fn(() => deferredA.promise),
    } as unknown as RunView);

    const coordinator = new FormRecordMetadataOverridesCoordinatorService();
    const loadA = coordinator.LoadForRecord(recordA, provider);
    expect(coordinator.IsLoading).toBe(true);

    // Switch to an unsaved record (short-circuit path) while recordA is in flight
    await coordinator.LoadForRecord(unsavedRecord, provider);
    expect(coordinator.IsLoading).toBe(false);
    expect(coordinator.GetFieldSummary('Description')).toBeNull();

    // Now stale recordA response resolves
    deferredA.resolve({
      Success: true,
      Results: [makeOverride('O1', REC_A_ID, 'Description', 'Override A')],
      RowCount: 1,
      TotalRowCount: 1,
      ExecutionTime: 1,
      ErrorMessage: '',
    });
    await loadA;

    expect(coordinator.GetFieldSummary('Description')).toBeNull();
    expect(coordinator.SummariesByField.size).toBe(0);
    expect(coordinator.IsLoading).toBe(false);
  });

  it('ignores stale in-flight LoadForRecord after switching back to a previously cached record and clears IsLoading', async () => {
    const entityInfo = makeEntityInfo(true);
    const recordA = makeRecord(entityInfo, REC_A_ID, true);
    const recordB = makeRecord(entityInfo, REC_B_ID, true);
    const provider = makeProvider(true);

    const overrideA = makeOverride('OA', REC_A_ID, 'Description', 'Override A');
    const overrideB = makeOverride('OB', REC_B_ID, 'Description', 'Override B');

    const deferredB = createDeferred<{
      Success: boolean;
      Results: MJMetadataOverrideEntity[];
      RowCount: number;
      TotalRowCount: number;
      ExecutionTime: number;
      ErrorMessage: string;
    }>();

    const runViewMock = vi
      .fn()
      .mockResolvedValueOnce({
        Success: true,
        Results: [overrideA],
        RowCount: 1,
        TotalRowCount: 1,
        ExecutionTime: 1,
        ErrorMessage: '',
      })
      .mockImplementationOnce(() => deferredB.promise)
      .mockResolvedValueOnce({
        Success: true,
        Results: [overrideA],
        RowCount: 1,
        TotalRowCount: 1,
        ExecutionTime: 1,
        ErrorMessage: '',
      });

    vi.spyOn(RunView, 'FromMetadataProvider').mockReturnValue({
      RunView: runViewMock,
    } as unknown as RunView);

    const coordinator = new FormRecordMetadataOverridesCoordinatorService();
    await coordinator.LoadForRecord(recordA, provider);
    expect(coordinator.GetFieldSummary('Description')?.LiveOverrideValue).toBe('Override A');

    // Start loading B (remains in flight)
    const loadB = coordinator.LoadForRecord(recordB, provider);
    expect(coordinator.IsLoading).toBe(true);

    // Switch back to A before B finishes
    await coordinator.LoadForRecord(recordA, provider);
    expect(coordinator.IsLoading).toBe(false);
    expect(coordinator.GetFieldSummary('Description')?.LiveOverrideValue).toBe('Override A');

    // Now stale B resolves — must NOT overwrite A's summaries
    deferredB.resolve({
      Success: true,
      Results: [overrideB],
      RowCount: 1,
      TotalRowCount: 1,
      ExecutionTime: 1,
      ErrorMessage: '',
    });
    await loadB;

    expect(coordinator.GetFieldSummary('Description')?.LiveOverrideValue).toBe('Override A');
    expect(coordinator.IsLoading).toBe(false);
  });

  it('clears cache state on failed LoadForRecord (Success=false and thrown error) so returning to prior record refetches overrides', async () => {
    const entityInfo = makeEntityInfo(true);
    const recordA = makeRecord(entityInfo, REC_A_ID, true);
    const recordB = makeRecord(entityInfo, REC_B_ID, true);
    const provider = makeProvider(true);
    const overrideA = makeOverride('OA', REC_A_ID, 'Description', 'Override A');

    const runViewMock = vi
      .fn()
      // 1. Load A succeeds
      .mockResolvedValueOnce({
        Success: true,
        Results: [overrideA],
        RowCount: 1,
        TotalRowCount: 1,
        ExecutionTime: 1,
        ErrorMessage: '',
      })
      // 2. Load B fails with Success=false
      .mockResolvedValueOnce({
        Success: false,
        Results: [],
        RowCount: 0,
        TotalRowCount: 0,
        ExecutionTime: 1,
        ErrorMessage: 'Network error',
      })
      // 3. Returning to A must refetch and restore Override A
      .mockResolvedValueOnce({
        Success: true,
        Results: [overrideA],
        RowCount: 1,
        TotalRowCount: 1,
        ExecutionTime: 1,
        ErrorMessage: '',
      })
      // 4. Load B throws an exception
      .mockRejectedValueOnce(new Error('Transport timeout'))
      // 5. Returning to A must refetch again and restore Override A
      .mockResolvedValueOnce({
        Success: true,
        Results: [overrideA],
        RowCount: 1,
        TotalRowCount: 1,
        ExecutionTime: 1,
        ErrorMessage: '',
      });

    vi.spyOn(RunView, 'FromMetadataProvider').mockReturnValue({
      RunView: runViewMock,
    } as unknown as RunView);

    const coordinator = new FormRecordMetadataOverridesCoordinatorService();

    // Load A -> cached
    await coordinator.LoadForRecord(recordA, provider);
    expect(coordinator.GetFieldSummary('Description')?.LiveOverrideValue).toBe('Override A');

    // Load B -> fails (Success=false)
    await coordinator.LoadForRecord(recordB, provider);
    expect(coordinator.SummariesByField.size).toBe(0);
    expect(coordinator.IsLoaded).toBe(false);

    // Switch back to A -> must NOT return early with poisoned empty cache
    await coordinator.LoadForRecord(recordA, provider);
    expect(coordinator.GetFieldSummary('Description')?.LiveOverrideValue).toBe('Override A');

    // Load B -> throws
    await coordinator.LoadForRecord(recordB, provider);
    expect(coordinator.SummariesByField.size).toBe(0);
    expect(coordinator.IsLoaded).toBe(false);

    // Switch back to A -> must refetch and restore Override A
    await coordinator.LoadForRecord(recordA, provider);
    expect(coordinator.GetFieldSummary('Description')?.LiveOverrideValue).toBe('Override A');
    expect(runViewMock).toHaveBeenCalledTimes(5);
  });
});
