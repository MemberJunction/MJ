// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest';
import {
  EntityFieldInfo,
  EntityFieldTSType,
  EntityInfo,
  RunView,
  type AuthorizationInfo,
  type IMetadataProvider,
  type UserInfo,
} from '@memberjunction/core';
import { BULK_EDIT_AUTH_NAMES } from '@memberjunction/core';
import {
  ENTITY_BULK_EXECUTE_FIELD_RULES_KEY,
  type GridMutationProvider,
} from '@memberjunction/viewing-core';
import { GridBulkEditStudioComponent } from './grid-bulk-edit-studio.component';

function makeAuth(id: string, name: string, allowed: boolean, parentId: string | null = null): AuthorizationInfo {
  return {
    ID: id,
    Name: name,
    ParentID: parentId,
    IsActive: true,
    UserCanExecute: () => allowed,
  } as unknown as AuthorizationInfo;
}

function makeEntity(): EntityInfo {
  const fields = [
    { Name: 'ID', DisplayName: 'ID', DisplayNameOrName: 'ID', CodeName: 'ID', IsPrimaryKey: true, ReadOnly: false, Encrypt: false, AutoIncrement: false, IsVirtual: false, AllowUpdateAPI: true, AllowsNull: false, Length: 36, Type: 'uniqueidentifier', TSType: EntityFieldTSType.String, EntityFieldValues: [] },
    { Name: 'Status', DisplayName: 'Status', DisplayNameOrName: 'Status', CodeName: 'Status', IsPrimaryKey: false, ReadOnly: false, Encrypt: false, AutoIncrement: false, IsVirtual: false, AllowUpdateAPI: true, AllowsNull: false, Length: 50, Type: 'nvarchar', TSType: EntityFieldTSType.String, EntityFieldValues: [{ Value: 'Lead' }, { Value: 'Active' }] },
    { Name: 'LastName', DisplayName: 'Last Name', DisplayNameOrName: 'Last Name', CodeName: 'LastName', IsPrimaryKey: false, ReadOnly: false, Encrypt: false, AutoIncrement: false, IsVirtual: false, AllowUpdateAPI: true, AllowsNull: true, Length: 100, Type: 'nvarchar', TSType: EntityFieldTSType.String, EntityFieldValues: [] },
  ].map((field) => ({ ...field, DeclaredColumnRecord: { Kind: 'None' } })) as unknown as EntityFieldInfo[];

  const entity = new EntityInfo({ ID: 'ent-contacts', Name: 'Contacts', AllowUpdateAPI: true });
  Object.defineProperty(entity, 'Fields', { value: fields, configurable: true });
  entity.GetUserPermisions = vi.fn().mockReturnValue({ CanCreate: true, CanRead: true, CanUpdate: true, CanDelete: false });
  entity.GetDeniedReadFields = vi.fn().mockReturnValue(new Set<string>());
  entity.GetDeniedUpdateFields = vi.fn().mockReturnValue(new Set<string>());
  return entity;
}

describe('GridBulkEditStudioComponent (Angular L2/L3 wrapper over L1 DOM + L2 Session)', () => {
  it('mounts MJBulkEditStudioController, runs preview + apply via provider RouteOperation, and emits Completed/Cancelled', async () => {
    const entity = makeEntity();
    const user = { ID: 'u-1', Name: 'Analyst', IsActive: true, UserRoles: [{ RoleID: 'r-1' }] } as unknown as UserInfo;
    const routeOp = vi.fn(async (key: string, input: Record<string, unknown>) => {
      if (key === ENTITY_BULK_EXECUTE_FIELD_RULES_KEY && input['Mode'] === 'apply') {
        return {
          Success: true,
          Output: {
            Success: true,
            Mode: 'apply',
            ProcessRunID: 'run-ng-1',
            TotalAttempted: 2,
            ChangedRecordCount: 2,
            UpdatedCount: 2,
            SkippedCount: 0,
            FailedCount: 0,
            FailedRecordKeys: [],
            Diffs: [],
            ValidationErrors: [],
            Warnings: [],
          },
        };
      }
      return { Success: false, ErrorMessage: 'Unexpected op' };
    });

    const provider = {
      Authorizations: [
        makeAuth('a-root', BULK_EDIT_AUTH_NAMES.Root, true),
        makeAuth('a-quick', BULK_EDIT_AUTH_NAMES.Quick, true, 'a-root'),
      ],
      Entities: [entity],
      EntityByName: (name: string) => (name.toLowerCase() === 'contacts' ? entity : undefined),
      RouteOperation: routeOp,
      GetEntityObject: vi.fn(),
    } as unknown as GridMutationProvider & IMetadataProvider;

    const rvSpy = vi.spyOn(RunView, 'FromMetadataProvider').mockReturnValue({
      RunView: vi.fn().mockResolvedValue({ Success: true, Results: [] }),
    } as unknown as RunView);

    const host = document.createElement('div');
    document.body.appendChild(host);

    const cmp = new GridBulkEditStudioComponent();
    (cmp as unknown as { studioHostRef: { nativeElement: HTMLDivElement } }).studioHostRef = { nativeElement: host };
    cmp.Entity = entity;
    cmp.CurrentUser = user;
    cmp.Provider = provider;
    cmp.SelectedRows = [
      { ID: '1', LastName: 'Chen', Status: 'Lead' },
      { ID: '2', LastName: 'Kim', Status: 'Lead' },
    ];
    cmp.IsOpen = true;

    const completedSpy = vi.fn();
    const cancelledSpy = vi.fn();
    cmp.Completed.subscribe(completedSpy);
    cmp.Cancelled.subscribe(cancelledSpy);

    cmp.ngAfterViewInit();
    expect(host.querySelector('[role="dialog"]')).not.toBeNull();
    expect(host.textContent).toContain('2 Selected Contacts');

    // Trigger apply via primary button
    const applyBtn = host.querySelector('.mj-bes-action--primary') as HTMLButtonElement;
    applyBtn.click();
    await new Promise((r) => setTimeout(r, 10));

    expect(routeOp).toHaveBeenCalledWith(
      ENTITY_BULK_EXECUTE_FIELD_RULES_KEY,
      expect.objectContaining({ Mode: 'apply' }),
      expect.anything(),
    );
    expect(completedSpy).toHaveBeenCalledWith(expect.objectContaining({ UpdatedCount: 2, ProcessRunID: 'run-ng-1' }));

    // Trigger cancel
    const cancelBtn = Array.from(host.querySelectorAll('button')).find((b) => b.textContent === 'Cancel');
    cancelBtn?.click();
    expect(cancelledSpy).toHaveBeenCalledTimes(1);

    cmp.ngOnDestroy();
    expect(host.innerHTML).toBe('');
    rvSpy.mockRestore();
  });
});
