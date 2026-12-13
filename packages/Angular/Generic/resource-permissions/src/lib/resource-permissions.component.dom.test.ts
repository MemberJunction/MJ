import { describe, it, expect, vi, afterEach } from 'vitest';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { BaseEntity, IMetadataProvider, RoleInfo, RunView, TransactionGroupBase, UserInfo } from '@memberjunction/core';
import { MJResourcePermissionEntity, ResourcePermissionEngine } from '@memberjunction/core-entities';
import { MJButtonDirective, MJDropdownComponent } from '@memberjunction/ng-ui-components';
import { renderComponentFixture, createFakeProvider, query, capture, StubLoadingComponent } from '@memberjunction/ng-test-utils';
import { ResourcePermissionsComponent } from './resource-permissions.component';

function makePermissionRecord(overrides: Partial<Record<string, unknown>> = {}): MJResourcePermissionEntity {
  const fields: Record<string, unknown> = {
    ID: 'perm-1',
    Type: 'Role',
    RoleID: 'role-dev',
    Role: 'Developer',
    UserID: null,
    User: null,
    PermissionLevel: 'View',
    Status: 'Approved',
    IsSaved: true,
    LatestResult: { CompleteMessage: 'validation error' },
    TransactionGroup: null,
    Set(field: string, value: unknown) {
      fields[field] = value;
    },
    Save: vi.fn().mockResolvedValue(true),
    Delete: vi.fn().mockResolvedValue(true),
    ...overrides,
  };
  return fields as unknown as MJResourcePermissionEntity;
}

function setupProvider(options: {
  roles?: RoleInfo[];
  saveResult?: boolean;
  submitResult?: boolean;
  throwOnSubmit?: boolean;
} = {}) {
  const provider = createFakeProvider({
    roles: (options.roles ?? [{ ID: 'role-dev', Name: 'Developer' } as RoleInfo]).map((r) => ({
      ID: r.ID,
      Name: r.Name,
    })),
  }) as IMetadataProvider & {
    CurrentUser: UserInfo;
    GetEntityObject: <T extends BaseEntity>(name: string) => Promise<T>;
    CreateTransactionGroup: () => Promise<TransactionGroupBase>;
  };

  provider.CurrentUser = new UserInfo(undefined, { ID: 'user-1', Name: 'Demo User' });
  provider.GetEntityObject = vi.fn().mockImplementation(async () =>
    makePermissionRecord({
      IsSaved: false,
      Save: vi.fn().mockResolvedValue(options.saveResult ?? true),
    })
  ) as unknown as typeof provider.GetEntityObject;

  const submitFn = options.throwOnSubmit
    ? vi.fn().mockRejectedValue(new Error('network failure'))
    : vi.fn().mockResolvedValue(options.submitResult ?? true);
  provider.CreateTransactionGroup = vi.fn().mockResolvedValue({
    Submit: submitFn,
  } as unknown as TransactionGroupBase);

  const engine = ResourcePermissionEngine.Instance;
  vi.spyOn(engine, 'Config').mockResolvedValue(undefined);
  vi.spyOn(engine, 'GetResourcePermissions').mockReturnValue([]);
  vi.spyOn(engine, 'RefreshAllItems').mockResolvedValue(undefined);
  vi.spyOn(ResourcePermissionEngine, 'GetProviderInstance').mockReturnValue(engine);

  vi.spyOn(RunView, 'FromMetadataProvider').mockReturnValue({
    RunView: vi.fn().mockResolvedValue({ Success: true, Results: [] }),
  } as unknown as RunView);

  return { provider, submitFn };
}

afterEach(() => vi.restoreAllMocks());

describe('ResourcePermissionsComponent (DOM)', () => {
  it('renders horizontal add-permission bar and polished empty state when no permissions exist', async () => {
    const { provider } = setupProvider();
    const fixture = renderComponentFixture(ResourcePermissionsComponent, {
      imports: [CommonModule, FormsModule, MJButtonDirective, MJDropdownComponent, StubLoadingComponent],
      declarations: [ResourcePermissionsComponent],
      inputs: {
        Provider: provider,
        ResourceTypeID: 'rt-views',
        ResourceRecordID: 'view-1',
        AllowAddPermissions: true,
      },
    });

    await fixture.componentInstance.ngAfterViewInit();
    fixture.detectChanges();

    expect(query(fixture, '[data-testid="add-permission-bar"]')).not.toBeNull();
    expect(query(fixture, '[data-testid="rp-empty-state"]')).not.toBeNull();
    expect(query(fixture, '.resource-table')).toBeNull();
  });

  it('emits DirtyChange when adding or removing a permission and renders the permissions table', async () => {
    const { provider } = setupProvider();
    const fixture = renderComponentFixture(ResourcePermissionsComponent, {
      imports: [CommonModule, FormsModule, MJButtonDirective, MJDropdownComponent, StubLoadingComponent],
      declarations: [ResourcePermissionsComponent],
      inputs: {
        Provider: provider,
        ResourceTypeID: 'rt-views',
        ResourceRecordID: 'view-1',
        AllowAddPermissions: true,
      },
    });
    const comp = fixture.componentInstance;
    const dirtyEvents = capture<boolean>(comp.DirtyChange);

    await comp.ngAfterViewInit();
    fixture.detectChanges();

    await comp.AddPermission();
    fixture.detectChanges();

    expect(comp.ResourcePermissions).toHaveLength(1);
    expect(comp.HasUnsavedChanges).toBe(true);
    expect(dirtyEvents).toEqual([true]);
    expect(query(fixture, '.resource-table')).not.toBeNull();
    expect(query(fixture, '[data-testid="rp-empty-state"]')).toBeNull();
  });

  it('always resets Loading to false in SavePermissions() via try/finally on validation failure', async () => {
    const { provider: failProvider } = setupProvider({ saveResult: false });
    const failFixture = renderComponentFixture(ResourcePermissionsComponent, {
      imports: [CommonModule, FormsModule, MJButtonDirective, MJDropdownComponent, StubLoadingComponent],
      declarations: [ResourcePermissionsComponent],
      inputs: {
        Provider: failProvider,
        ResourceTypeID: 'rt-views',
        ResourceRecordID: 'view-2',
      },
    });
    const failComp = failFixture.componentInstance;
    await failComp.ngAfterViewInit();
    await failComp.AddPermission();

    const savedOk = await failComp.SavePermissions();
    expect(savedOk).toBe(false);
    expect(failComp.Loading).toBe(false);
  });

  it('always resets Loading to false in SavePermissions() via try/finally on thrown exception', async () => {
    const { provider: throwProvider } = setupProvider({ throwOnSubmit: true });
    const throwFixture = renderComponentFixture(ResourcePermissionsComponent, {
      imports: [CommonModule, FormsModule, MJButtonDirective, MJDropdownComponent, StubLoadingComponent],
      declarations: [ResourcePermissionsComponent],
      inputs: {
        Provider: throwProvider,
        ResourceTypeID: 'rt-views',
        ResourceRecordID: 'view-3',
      },
    });
    const throwComp = throwFixture.componentInstance;
    await throwComp.ngAfterViewInit();
    await throwComp.AddPermission();

    await expect(throwComp.SavePermissions()).rejects.toThrow('network failure');
    expect(throwComp.Loading).toBe(false);
  });
});
