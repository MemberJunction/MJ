import { describe, expect, it, vi, beforeEach } from 'vitest';
import { CommonModule } from '@angular/common';
import { Component, Input } from '@angular/core';
import { ComponentFixture } from '@angular/core/testing';
import { IMetadataProvider, UserInfo } from '@memberjunction/core';
import {
  MJResourcePermissionEntity,
  MJUserViewEntityExtended,
  ResourcePermissionEngine,
} from '@memberjunction/core-entities';
import { MJButtonDirective } from '@memberjunction/ng-ui-components';
import { Capture, Query, RenderComponentFixture, StubLoadingComponent } from '@memberjunction/ng-test-utils';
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
  public ResourcePermissions: MJResourcePermissionEntity[] = [];
  public SavePermissions = vi.fn().mockResolvedValue(true);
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
  const refreshMock = vi.fn().mockResolvedValue(undefined);
  const engineStub = {
    Config: vi.fn().mockResolvedValue(undefined),
    RefreshAllItems: refreshMock,
    ResourceTypes: [{ ID: 'rt-user-views', Name: 'User Views' }],
    Permissions: approvedPermissions,
  } as unknown as ResourcePermissionEngine;

  vi.spyOn(ResourcePermissionEngine, 'GetProviderInstance').mockReturnValue(engineStub);
  return { engineStub, refreshMock };
}

function makeProvider(savedEntities: Array<Record<string, unknown>> = []): IMetadataProvider {
  return {
    CurrentUser: { ID: 'user-owner', Name: 'Owner' } as UserInfo,
    Roles: [{ ID: 'role-ui', Name: 'UI' }],
    GetEntityObject: vi.fn().mockImplementation(async () => {
      const entityRecord: Record<string, unknown> = {
        Save: vi.fn().mockImplementation(async () => {
          savedEntities.push(entityRecord);
          return true;
        }),
      };
      return entityRecord;
    }),
  } as unknown as IMetadataProvider;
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
    const savedGrants: Array<Record<string, unknown>> = [];
    const provider = makeProvider(savedGrants);
    setupEngineMock([]);

    const fixture = renderSharingPanel(null, false, provider);
    await fixture.componentInstance.ngOnInit();
    await fixture.componentInstance.ShareWithUiRole();
    const ok = await fixture.componentInstance.ApplyStagedGrants('view-123');

    expect(ok).toBe(true);
    expect(savedGrants).toHaveLength(1);
    expect(savedGrants[0]['ResourceTypeID']).toBe('rt-user-views');
    expect(savedGrants[0]['ResourceRecordID']).toBe('view-123');
    expect(savedGrants[0]['RoleID']).toBe('role-ui');
    expect(savedGrants[0]['Status']).toBe('Approved');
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
});
