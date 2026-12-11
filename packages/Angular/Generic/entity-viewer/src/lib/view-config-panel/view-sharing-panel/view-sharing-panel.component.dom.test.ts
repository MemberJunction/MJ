import { describe, expect, it, vi, beforeEach } from 'vitest';
import { CommonModule } from '@angular/common';
import { Component, EventEmitter, Input, Output } from '@angular/core';
import { ComponentFixture } from '@angular/core/testing';
import { BaseEntity, EntityInfo, IMetadataProvider, UserInfo } from '@memberjunction/core';
import {
  MJResourcePermissionEntity,
  MJResourceTypeEntity,
  MJUserViewEntityExtended,
  ResourcePermissionEngine,
} from '@memberjunction/core-entities';
import { MJButtonDirective } from '@memberjunction/ng-ui-components';
import { Capture, CreateFakeProvider, Query, RenderComponentFixture, StubLoadingComponent } from '@memberjunction/ng-test-utils';
import {
  StagedViewPermissionGrant,
  ViewSharingPanelComponent,
} from './view-sharing-panel.component';

@Component({
  standalone: false,
  selector: 'mj-resource-permissions',
  template: '<div class="mock-resource-permissions" data-testid="mounted-resource-permissions"></div>',
})
class ResourcePermissionsStubComponent {
  @Input() Provider: IMetadataProvider | null = null;
  @Input() ResourceTypeID!: string;
  @Input() ResourceRecordID!: string;
  @Input() ShowSaveButton = false;
  @Input() AllowAddPermissions = true;
  @Input() AllowEditPermissions = true;
  @Input() AllowDeletePermissions = true;
  @Output() DirtyChange = new EventEmitter<boolean>();
  public ResourcePermissions: MJResourcePermissionEntity[] = [];
  public SavePermissions = vi.fn().mockResolvedValue(true);
}

const RESOURCE_PERM_ENTITY = new EntityInfo({
  ID: 'E-RP-1',
  Name: 'MJ: Resource Permissions',
  BaseTable: 'ResourcePermission',
  BaseView: 'vwResourcePermissions',
  Fields: [
    { ID: 'rp-id', Name: 'ID', Type: 'uniqueidentifier', IsPrimaryKey: true },
    { ID: 'rp-rtid', Name: 'ResourceTypeID', Type: 'uniqueidentifier', AllowUpdateAPI: true },
    { ID: 'rp-rrid', Name: 'ResourceRecordID', Type: 'nvarchar', AllowUpdateAPI: true },
    { ID: 'rp-type', Name: 'Type', Type: 'nvarchar', AllowUpdateAPI: true },
    { ID: 'rp-roleid', Name: 'RoleID', Type: 'uniqueidentifier', AllowUpdateAPI: true },
    { ID: 'rp-userid', Name: 'UserID', Type: 'uniqueidentifier', AllowUpdateAPI: true },
    { ID: 'rp-level', Name: 'PermissionLevel', Type: 'nvarchar', AllowUpdateAPI: true },
    { ID: 'rp-status', Name: 'Status', Type: 'nvarchar', AllowUpdateAPI: true },
  ],
});

class FakeResourcePermissionEntity extends MJResourcePermissionEntity {
  private readonly onSave: (entity: MJResourcePermissionEntity) => void;

  constructor(onSave: (entity: MJResourcePermissionEntity) => void) {
    super(RESOURCE_PERM_ENTITY);
    this.onSave = onSave;
  }

  public override async Save(): Promise<boolean> {
    this.onSave(this);
    return true;
  }
}

function makeFakeViewEntity(id: string | null): MJUserViewEntityExtended | null {
  if (!id) {
    return null;
  }
  return {
    ID: id,
    Name: 'Quarterly Pipeline',
    IsShared: false,
  } as MJUserViewEntityExtended;
}

function setupEngineMock(approvedPermissions: MJResourcePermissionEntity[] = []) {
  const engine = ResourcePermissionEngine.Instance;
  vi.spyOn(engine, 'Config').mockResolvedValue(undefined);
  const refreshMock = vi.spyOn(engine, 'RefreshAllItems').mockResolvedValue(undefined);
  vi.spyOn(engine, 'ResourceTypes', 'get').mockReturnValue([
    { ID: 'rt-user-views', Name: 'User Views' } as MJResourceTypeEntity,
  ]);
  vi.spyOn(engine, 'Permissions', 'get').mockReturnValue(approvedPermissions);
  vi.spyOn(ResourcePermissionEngine, 'GetProviderInstance').mockReturnValue(engine);
  return { engineStub: engine, refreshMock };
}

function makeProvider(savedEntities: MJResourcePermissionEntity[] = []): IMetadataProvider {
  const provider = CreateFakeProvider({
    roles: [{ ID: 'role-ui', Name: 'UI' }],
  });
  (provider as { CurrentUser: UserInfo }).CurrentUser = new UserInfo(undefined, {
    ID: 'user-owner',
    Name: 'Owner',
  });
  provider.GetEntityObject = async <T extends BaseEntity>(): Promise<T> => {
    const entity: BaseEntity = new FakeResourcePermissionEntity((saved) => savedEntities.push(saved));
    return entity as T;
  };
  return provider;
}

function renderSharingPanel(
  viewEntity: MJUserViewEntityExtended | null,
  isShared = false,
  provider = makeProvider()
): ComponentFixture<ViewSharingPanelComponent> {
  return RenderComponentFixture(ViewSharingPanelComponent, {
    imports: [CommonModule, MJButtonDirective, StubLoadingComponent],
    declarations: [ViewSharingPanelComponent, ResourcePermissionsStubComponent],
    setup: (_instance, ref) => {
      ref.setInput('Provider', provider);
      ref.setInput('ViewEntity', viewEntity);
      ref.setInput('IsShared', isShared);
      ref.setInput('CanEdit', true);
    },
  });
}

describe('ViewSharingPanelComponent (DOM)', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it('guards <mj-resource-permissions> when ViewEntity has no ID and supports staging UI role', async () => {
    setupEngineMock([]);
    const fixture = renderSharingPanel(null, false);
    const sharedChanges = Capture(fixture.componentInstance.IsSharedChange);
    const stagedChanges = Capture(fixture.componentInstance.StagedGrantsChange);

    await fixture.componentInstance.ngOnInit();
    fixture.detectChanges();

    // Must not mount <mj-resource-permissions> before ViewEntity.ID exists.
    expect(Query(fixture, '[data-testid="mounted-resource-permissions"]')).toBeNull();
    expect(Query(fixture, '[data-testid="sharing-presave-notice"]')).not.toBeNull();

    // Clicking 1-click UI role stages grant and enables IsShared = true.
    await fixture.componentInstance.ShareWithUiRole();
    fixture.detectChanges();

    expect(sharedChanges).toEqual([true]);
    expect((stagedChanges[0] as StagedViewPermissionGrant[])[0]?.RoleID).toBe('role-ui');
    expect(Query(fixture, '[data-testid="staged-grants-list"]')).not.toBeNull();
  });

  it('persists staged grants via ApplyStagedGrants once a view receives its ID', async () => {
    const savedGrants: MJResourcePermissionEntity[] = [];
    const provider = makeProvider(savedGrants);
    setupEngineMock([]);

    const fixture = renderSharingPanel(null, false, provider);
    await fixture.componentInstance.ngOnInit();
    await fixture.componentInstance.ShareWithUiRole();
    const ok = await fixture.componentInstance.ApplyStagedGrants('view-123');

    expect(ok).toBe(true);
    expect(savedGrants).toHaveLength(1);
    expect(savedGrants[0].ResourceTypeID).toBe('rt-user-views');
    expect(savedGrants[0].ResourceRecordID).toBe('view-123');
    expect(savedGrants[0].RoleID).toBe('role-ui');
    expect(savedGrants[0].Status).toBe('Approved');
    expect(fixture.componentInstance.StagedGrants).toHaveLength(0);
  });

  it('mounts <mj-resource-permissions> when saved ViewEntity.ID exists and syncs IsShared=true for Approved grants', async () => {
    const existingApproved = {
      ID: 'perm-1',
      ResourceTypeID: 'rt-user-views',
      ResourceRecordID: 'view-saved-1',
      Type: 'Role',
      RoleID: 'role-ui',
      Status: 'Approved',
      PermissionLevel: 'View',
    } as MJResourcePermissionEntity;
    setupEngineMock([existingApproved]);

    const fixture = renderSharingPanel(makeFakeViewEntity('view-saved-1'), false);
    const sharedChanges = Capture(fixture.componentInstance.IsSharedChange);

    await fixture.componentInstance.ngOnInit();
    fixture.detectChanges();

    expect(Query(fixture, '[data-testid="mounted-resource-permissions"]')).not.toBeNull();
    expect(fixture.componentInstance.ApprovedGrantCount).toBe(1);
    expect(fixture.componentInstance.HasUiRoleGrant).toBe(true);
    expect(sharedChanges).toEqual([true]);
  });

  it('clears StagedGrants when ViewEntity switches identity in ngOnChanges and reports HasPendingOrApprovedGrants synchronously (F8)', async () => {
    setupEngineMock([]);
    const fixture = renderSharingPanel(null, false);
    const comp = fixture.componentInstance;
    await comp.ngOnInit();
    await comp.ShareWithUiRole();
    expect(comp.StagedGrants).toHaveLength(1);
    expect(comp.HasPendingOrApprovedGrants()).toBe(true);

    // Switching ViewEntity to a different view ID must clear StagedGrants
    const nextView = makeFakeViewEntity('view-other-2');
    fixture.componentRef.setInput('ViewEntity', nextView);
    fixture.detectChanges();
    await Promise.resolve();

    expect(comp.StagedGrants).toHaveLength(0);
    expect(comp.HasPendingOrApprovedGrants()).toBe(false);
  });

  it('shows Apply Access Changes bar only when resource permissions report dirty state and hides it after save', async () => {
    setupEngineMock([]);
    const fixture = renderSharingPanel(makeFakeViewEntity('view-saved-2'), true);
    const comp = fixture.componentInstance;

    await comp.ngOnInit();
    fixture.detectChanges();

    // Clean state: no floating Apply Access Changes bar
    expect(Query(fixture, '[data-testid="save-sharing-permissions-btn"]')).toBeNull();

    // Mark dirty from child <mj-resource-permissions>
    comp.OnResourcePermissionsDirtyChange(true);
    fixture.detectChanges();
    expect(Query(fixture, '[data-testid="save-sharing-permissions-btn"]')).not.toBeNull();

    // Save resets dirty state and hides the bar cleanly
    const ok = await comp.SavePermissionsAndSync();
    fixture.detectChanges();
    expect(ok).toBe(true);
    expect(comp.HasPendingAccessChanges).toBe(false);
    expect(Query(fixture, '[data-testid="save-sharing-permissions-btn"]')).toBeNull();
  });
});
