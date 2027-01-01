import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { Component, Input } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import type { IMetadataProvider } from '@memberjunction/core';
import type { UserInfo } from '@memberjunction/core';
import { ConversationEngine, type MJProjectEntity } from '@memberjunction/core-entities';
import type { MJDialogRef } from '@memberjunction/ng-ui-components';
import { MJNotificationService } from '@memberjunction/ng-notifications';
import { renderComponentFixture } from '@memberjunction/ng-test-utils';
import { ProjectFormModalComponent } from './project-form-modal.component';

/**
 * DOM spec for <mj-project-form-modal>'s save failure reporting.
 *
 * BaseEntity.Save() returns false and records WHY in LatestResult — a server
 * refusal, an FK violation, a failed stored procedure. The modal must show that
 * reason; a generic "Failed to save project" leaves the user with nothing to act on.
 */
@Component({ standalone: false, selector: 'mj-dialog', template: '<ng-content></ng-content>' })
class StubDialogComponent {
  @Input() Title = '';
  @Input() Width = 0;
  @Input() MinWidth = 0;
  @Input() Visible = false;
}

@Component({ standalone: false, selector: 'mj-dialog-actions', template: '<ng-content></ng-content>' })
class StubDialogActionsComponent {}

const currentUser = { ID: 'u1', Name: 'Tester' } as unknown as UserInfo;

/** Folder metadata for a user whose folder writes are (exempt = true) or are not row-filtered. */
const folderEntity = (exempt: boolean) => ({ UserExemptFromRowLevelSecurity: () => exempt });

/** A project entity whose Save fails the way a server refusal does: false + a reason. */
const failingProject = (reason: string) =>
  ({
    ID: '',
    Name: '',
    Description: null,
    Color: null,
    Icon: null,
    EnvironmentID: '',
    ParentID: null,
    IsArchived: false,
    Save: vi.fn().mockResolvedValue(false),
    LatestResult: { Success: false, Message: reason, CompleteMessage: reason, Errors: [] }
  } as unknown as MJProjectEntity);

const render = (project: MJProjectEntity) => {
  const close = vi.fn();
  const provider = {
    GetEntityObject: vi.fn().mockResolvedValue(project),
    EntityByName: () => folderEntity(true)
  } as unknown as IMetadataProvider;

  const f = renderComponentFixture(ProjectFormModalComponent, {
    imports: [CommonModule, FormsModule],
    declarations: [ProjectFormModalComponent, StubDialogComponent, StubDialogActionsComponent],
    inputs: {
      environmentId: 'env1',
      currentUser,
      dialogRef: { Close: close } as unknown as MJDialogRef,
      Provider: provider
    },
  });
  f.componentInstance.formData.name = 'Budget';
  return { f, close };
};

function createNotificationSpy() {
  const notifySpy = vi.fn();
  const fakeNotif = Object.assign(
    Object.create(MJNotificationService.prototype) as MJNotificationService,
    { CreateSimpleNotification: notifySpy },
  );
  vi.spyOn(MJNotificationService, 'Instance', 'get').mockReturnValue(fakeNotif);
  return notifySpy;
}

describe('ProjectFormModalComponent (DOM) — save failure reporting', () => {
  let notifySpy: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    notifySpy = createNotificationSpy();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('shows the reason the save was refused, not a generic message', async () => {
    const { f } = render(failingProject('User Tester does NOT have permission to Create MJ: Projects records.'));

    await f.componentInstance.onSave();

    expect(notifySpy).toHaveBeenCalledTimes(1);
    expect(String(notifySpy.mock.calls[0][0])).toContain('does NOT have permission to Create');
  });

  it('keeps the dialog open and emits nothing when the save fails', async () => {
    const { f, close } = render(failingProject('FK constraint violated'));
    const saved = vi.fn();
    f.componentInstance.projectSaved.subscribe(saved);

    await f.componentInstance.onSave();

    expect(saved).not.toHaveBeenCalled();
    expect(close).not.toHaveBeenCalled();
  });

  it('still reports something when the entity carries no reason at all', async () => {
    const project = failingProject('');
    (project as { LatestResult: typeof project.LatestResult | null }).LatestResult = null;
    const { f } = render(project);

    await f.componentInstance.onSave();

    expect(notifySpy).toHaveBeenCalledTimes(1);
    expect(String(notifySpy.mock.calls[0][0]).length).toBeGreaterThan(0);
  });
});

describe('ProjectFormModalComponent (DOM) — folder sharing failure reporting', () => {
  let notifySpy: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    notifySpy = createNotificationSpy();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('keeps the dialog open and shows the reason when a folder grant is refused', async () => {
    const project = { ...failingProject(''), ID: 'p1', Save: vi.fn().mockResolvedValue(true) } as unknown as MJProjectEntity;
    const refusedGrant = {
      ID: '',
      Save: vi.fn().mockResolvedValue(false),
      LatestResult: { Success: false, CompleteMessage: 'RoleID or UserID is required', Errors: [] }
    };
    const close = vi.fn();
    const provider = {
      GetEntityObject: vi.fn((name: string) => Promise.resolve(name === 'MJ: Projects' ? project : refusedGrant)),
      EntityByName: () => folderEntity(true)
    } as unknown as IMetadataProvider;
    const f = renderComponentFixture(ProjectFormModalComponent, {
      imports: [CommonModule, FormsModule],
      declarations: [ProjectFormModalComponent, StubDialogComponent, StubDialogActionsComponent],
      inputs: { environmentId: 'env1', currentUser, dialogRef: { Close: close } as unknown as MJDialogRef, Provider: provider },
    });
    f.componentInstance.formData.name = 'Budget';
    f.componentInstance.VisibilityTier = 'Shared';
    f.componentInstance.FolderPermissions = [{ permissionId: null, type: 'User', userId: 'u2', permissionLevel: 'View' }];
    const saved = vi.fn();
    f.componentInstance.projectSaved.subscribe(saved);

    await f.componentInstance.onSave();

    expect(refusedGrant.Save).toHaveBeenCalledTimes(1);
    expect(notifySpy).toHaveBeenCalledTimes(1);
    expect(String(notifySpy.mock.calls[0][0])).toContain('RoleID or UserID is required');
    expect(saved).not.toHaveBeenCalled();
    expect(close).not.toHaveBeenCalled();
  });
});

describe('ProjectFormModalComponent (DOM) — visibility hint on a new project', () => {
  const SHARING_IS_ONE_WAY = "Once public, a project can't be made private again.";

  /** Renders a new-project dialog with the visibility already chosen, before the first paint. */
  const renderWithVisibility = (isPersonal: boolean): string => {
    const f = renderComponentFixture(ProjectFormModalComponent, {
      imports: [CommonModule, FormsModule],
      declarations: [ProjectFormModalComponent, StubDialogComponent, StubDialogActionsComponent],
      inputs: {
        environmentId: 'env1',
        currentUser,
        dialogRef: { Close: vi.fn() } as unknown as MJDialogRef,
        Provider: { EntityByName: () => folderEntity(true) } as unknown as IMetadataProvider
      },
      setup: (instance) => {
        instance.formData.isPersonal = isPersonal;
      },
    });
    return (f.nativeElement as HTMLElement).querySelector('#projectVisibilityHint')?.textContent ?? '';
  };

  it('warns that public sharing cannot be undone when Everyone is selected', () => {
    expect(renderWithVisibility(false)).toContain(SHARING_IS_ONE_WAY);
  });

  it('does not show the warning when Private is selected', () => {
    const hint = renderWithVisibility(true);
    expect(hint).toContain('This project appears only in your list.');
    expect(hint).not.toContain(SHARING_IS_ONE_WAY);
  });

  it('shows the ACL panel and saves User & Role ResourcePermission records when Shared tier is selected', async () => {
    const createdPermissions: Array<Record<string, unknown>> = [];
    const savedProject = {
      ID: 'proj-new-shared',
      Name: '',
      Description: null,
      Color: null,
      Icon: null,
      OwnerUserID: null as string | null,
      EnvironmentID: '',
      ParentID: null,
      IsArchived: false,
      Save: vi.fn().mockResolvedValue(true),
      LatestResult: { Success: true, Message: '', CompleteMessage: '', Errors: [] }
    } as unknown as MJProjectEntity;

    const provider = {
      GetEntityObject: vi.fn().mockImplementation(async (entityName: string) => {
        if (entityName === 'MJ: Projects') {
          return savedProject;
        }
        const perm: Record<string, unknown> = {
          ID: `perm-${createdPermissions.length + 1}`,
          Save: vi.fn().mockImplementation(async () => {
            createdPermissions.push(perm);
            return true;
          }),
          Load: vi.fn().mockResolvedValue(true),
          Delete: vi.fn().mockResolvedValue(true)
        };
        return perm;
      }),
      EntityByName: () => folderEntity(true)
    } as unknown as IMetadataProvider;

    const close = vi.fn();
    const saved = vi.fn();
    const f = renderComponentFixture(ProjectFormModalComponent, {
      imports: [CommonModule, FormsModule],
      declarations: [ProjectFormModalComponent, StubDialogComponent, StubDialogActionsComponent],
      inputs: {
        environmentId: 'env1',
        currentUser,
        dialogRef: { Close: close } as unknown as MJDialogRef,
        Provider: provider
      },
      setup: (instance) => {
        instance.formData.name = 'Team Roadmap';
        instance.SelectVisibility('Shared');
        instance.AvailableRoles = [{ ID: 'role-1', Name: 'Leadership' }];
        instance.FolderPermissions = [
          {
            permissionId: null,
            type: 'User',
            userId: 'u2',
            userEmail: 'colleague@example.com',
            userName: 'Colleague',
            permissionLevel: 'Edit'
          }
        ];
        instance.SelectedRoleId = 'role-1';
        instance.NewShareLevel = 'View';
        instance.OnAddFolderRole();
      }
    });
    f.componentInstance.projectSaved.subscribe(saved);

    const el = f.nativeElement as HTMLElement;
    expect(el.querySelector('#projectVisibilityHint')?.textContent).toContain(
      'People and roles you grant access below see this project'
    );
    expect(el.querySelector('.folder-acl-panel')).not.toBeNull();
    expect(el.querySelectorAll('[data-testid="project-acl-row"]').length).toBe(2);

    await f.componentInstance.onSave();

    expect(savedProject.OwnerUserID).toBe('u1');
    expect(createdPermissions).toHaveLength(2);
    expect(createdPermissions[0]['ResourceRecordID']).toBe('proj-new-shared');
    expect(createdPermissions[0]['Type']).toBe('User');
    expect(createdPermissions[0]['UserID']).toBe('u2');
    expect(createdPermissions[0]['PermissionLevel']).toBe('Edit');
    expect(createdPermissions[1]['Type']).toBe('Role');
    expect(createdPermissions[1]['RoleID']).toBe('role-1');
    expect(createdPermissions[1]['PermissionLevel']).toBe('View');
    expect(saved).toHaveBeenCalledWith(savedProject);
    expect(close).toHaveBeenCalledTimes(1);
  });
});

describe('ProjectFormModalComponent (DOM) — live preview, prefill, and inline delete confirmation', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('updates live preview chip with InitialName, semantic color, icon, and AssignOnSave CTA', () => {
    const f = renderComponentFixture(ProjectFormModalComponent, {
      imports: [CommonModule, FormsModule],
      declarations: [ProjectFormModalComponent, StubDialogComponent, StubDialogActionsComponent],
      inputs: {
        environmentId: 'env1',
        currentUser,
        InitialName: 'Q2 Product Launch',
        AssignOnSave: true,
        dialogRef: { Close: vi.fn() } as unknown as MJDialogRef,
        Provider: { EntityByName: () => folderEntity(true) } as unknown as IMetadataProvider
      },
    });
    const el = f.nativeElement as HTMLElement;
    const chip = el.querySelector('[data-testid="project-live-preview-chip"]') as HTMLElement;
    expect(chip.textContent).toContain('Q2 Product Launch');
    expect(chip.classList.contains('mj-proj-color-blue')).toBe(true);
    expect(el.querySelector('[data-testid="project-save-btn"]')?.textContent?.trim()).toBe('Create & Assign');

    f.componentInstance.SelectColorKey('violet');
    f.componentInstance.SelectIcon('fa-flask');
    f.detectChanges();

    expect(chip.classList.contains('mj-proj-color-violet')).toBe(true);
    expect(chip.querySelector('.fa-flask')).not.toBeNull();
  });

  it('prevents premature horizontal/vertical clipping of project names in live preview chip and name input', () => {
    const longProjectName = 'Global Enterprise Architecture & Q2 Planning';
    const f = renderComponentFixture(ProjectFormModalComponent, {
      imports: [CommonModule, FormsModule],
      declarations: [ProjectFormModalComponent, StubDialogComponent, StubDialogActionsComponent],
      inputs: {
        environmentId: 'env1',
        currentUser,
        InitialName: longProjectName,
        dialogRef: { Close: vi.fn() } as unknown as MJDialogRef,
        Provider: { EntityByName: () => folderEntity(true) } as unknown as IMetadataProvider
      },
    });
    const el = f.nativeElement as HTMLElement;
    const chip = el.querySelector('[data-testid="project-live-preview-chip"]') as HTMLElement;
    const previewName = chip.querySelector('.preview-name') as HTMLElement;
    const nameInput = el.querySelector('#projectName') as HTMLInputElement;

    expect(previewName.textContent?.trim()).toBe(longProjectName);
    expect(previewName.getAttribute('title')).toBe(longProjectName);

    const chipStyles = getComputedStyle(chip);
    const previewNameStyles = getComputedStyle(previewName);
    const inputStyles = getComputedStyle(nameInput);

    expect(chipStyles.maxWidth).toBe('100%');
    expect(['0', '0px']).toContain(chipStyles.minWidth);
    expect(chipStyles.lineHeight).toBe('1.4');
    expect(['0', '0px']).toContain(previewNameStyles.minWidth);
    expect(previewNameStyles.lineHeight).toBe('1.4');
    expect(previewNameStyles.textOverflow).toBe('ellipsis');
    expect(inputStyles.boxSizing).toBe('border-box');
    expect(inputStyles.lineHeight).toBe('1.45');
  });

  it('confirms inline deletion in Edit mode, calls ConversationEngine.DeleteProject, and emits ProjectDeleted', async () => {
    const deleteSpy = vi.fn().mockResolvedValue(true);
    vi.spyOn(ConversationEngine, 'Instance', 'get').mockReturnValue({
      DeleteProject: deleteSpy,
      CanManageProject: () => true,
      CanWriteAnyProject: () => true,
      GetProjectVisibilityTier: () => 'Private',
    } as unknown as ConversationEngine);

    const existing = {
      ID: 'proj-del-1',
      Name: 'Old Initiative',
      Description: 'Desc',
      Color: '#0076B6',
      Icon: 'fa-rocket',
      OwnerUserID: 'u1',
      EnvironmentID: 'env1',
      IsArchived: false,
    } as unknown as MJProjectEntity;

    const close = vi.fn();
    const deleted = vi.fn();
    const f = renderComponentFixture(ProjectFormModalComponent, {
      imports: [CommonModule, FormsModule],
      declarations: [ProjectFormModalComponent, StubDialogComponent, StubDialogActionsComponent],
      inputs: {
        environmentId: 'env1',
        currentUser,
        Project: existing,
        dialogRef: { Close: close } as unknown as MJDialogRef,
        Provider: { EntityByName: () => folderEntity(true) } as unknown as IMetadataProvider
      },
    });
    f.componentInstance.ProjectDeleted.subscribe(deleted);

    const el = f.nativeElement as HTMLElement;
    const delBtn = el.querySelector('[data-testid="project-delete-btn"]') as HTMLButtonElement;
    expect(delBtn).not.toBeNull();
    delBtn.click();
    f.detectChanges();

    expect(el.querySelector('[data-testid="project-inline-delete-confirm"]')).not.toBeNull();
    const confirmBtn = el.querySelector('[data-testid="project-confirm-delete-btn"]') as HTMLButtonElement;
    confirmBtn.click();
    for (let i = 0; i < 4; i++) await Promise.resolve();

    expect(deleteSpy).toHaveBeenCalledWith('proj-del-1', currentUser);
    expect(deleted).toHaveBeenCalledWith('proj-del-1');
    expect(close).toHaveBeenCalledTimes(1);
  });

  it('surfaces ExplainProjectDeleteFailure notification and keeps dialog open when delete fails', async () => {
    const notifySpy = createNotificationSpy();
    vi.spyOn(ConversationEngine, 'Instance', 'get').mockReturnValue({
      DeleteProject: vi.fn().mockRejectedValue(
        new Error('The DELETE statement conflicted with the REFERENCE constraint "FK_Conversation_Project".')
      ),
      CanManageProject: () => true,
      CanWriteAnyProject: () => true,
      GetProjectVisibilityTier: () => 'Private',
    } as unknown as ConversationEngine);

    const existing = {
      ID: 'proj-del-2',
      Name: 'Locked Project',
      Description: null,
      Color: '#0076B6',
      Icon: 'fa-shield-halved',
      OwnerUserID: 'u1',
      EnvironmentID: 'env1',
      IsArchived: false,
    } as unknown as MJProjectEntity;

    const close = vi.fn();
    const f = renderComponentFixture(ProjectFormModalComponent, {
      imports: [CommonModule, FormsModule],
      declarations: [ProjectFormModalComponent, StubDialogComponent, StubDialogActionsComponent],
      inputs: {
        environmentId: 'env1',
        currentUser,
        Project: existing,
        dialogRef: { Close: close } as unknown as MJDialogRef,
        Provider: { EntityByName: () => folderEntity(true) } as unknown as IMetadataProvider
      },
    });

    f.componentInstance.OnStartDeleteConfirm();
    await f.componentInstance.OnConfirmDeleteProject();

    expect(notifySpy).toHaveBeenCalledTimes(1);
    expect(String(notifySpy.mock.calls[0][0])).toContain('Failed to delete project:');
    expect(close).not.toHaveBeenCalled();
  });

  it('moves focus into the inline delete alertdialog and restores focus on Keep Project', () => {
    vi.spyOn(ConversationEngine, 'Instance', 'get').mockReturnValue({
      CanManageProject: () => true,
      CanWriteAnyProject: () => true,
      GetProjectVisibilityTier: () => 'Private',
    } as unknown as ConversationEngine);

    const existing = {
      ID: 'proj-focus-1',
      Name: 'Focus Check',
      Description: null,
      Color: '#0076B6',
      Icon: 'fa-rocket',
      OwnerUserID: 'u1',
      EnvironmentID: 'env1',
      IsArchived: false,
    } as unknown as MJProjectEntity;

    const f = renderComponentFixture(ProjectFormModalComponent, {
      imports: [CommonModule, FormsModule],
      declarations: [ProjectFormModalComponent, StubDialogComponent, StubDialogActionsComponent],
      inputs: {
        environmentId: 'env1',
        currentUser,
        Project: existing,
        dialogRef: { Close: vi.fn() } as unknown as MJDialogRef,
        Provider: { EntityByName: () => folderEntity(true) } as unknown as IMetadataProvider
      },
    });
    const el = f.nativeElement as HTMLElement;
    document.body.appendChild(el);
    try {
      const delBtn = el.querySelector('[data-testid="project-delete-btn"]') as HTMLButtonElement;
      delBtn.focus();
      delBtn.click();
      f.detectChanges();

      const keepBtn = el.querySelector('.inline-delete-cancel') as HTMLButtonElement;
      expect(document.activeElement).toBe(keepBtn);

      keepBtn.click();
      f.detectChanges();

      const restoredDelBtn = el.querySelector('[data-testid="project-delete-btn"]') as HTMLButtonElement;
      expect(document.activeElement).toBe(restoredDelBtn);
    } finally {
      el.remove();
    }
  });

  it('guards concurrent OnSave calls and avoids creating duplicate projects when permission sync fails and is retried', async () => {
    createNotificationSpy();
    let projectCreateCalls = 0;
    const createdProject = {
      ID: 'proj-once',
      Name: '',
      Description: null,
      Color: null,
      Icon: null,
      OwnerUserID: null as string | null,
      EnvironmentID: '',
      ParentID: null,
      IsArchived: false,
      Save: vi.fn().mockResolvedValue(true),
      LatestResult: { Success: true, Message: '', CompleteMessage: '', Errors: [] }
    } as unknown as MJProjectEntity;

    let grantAttempts = 0;
    const provider = {
      GetEntityObject: vi.fn().mockImplementation(async (entityName: string) => {
        if (entityName === 'MJ: Projects') {
          projectCreateCalls++;
          return createdProject;
        }
        grantAttempts++;
        return {
          ID: `perm-${grantAttempts}`,
          Save: vi.fn().mockResolvedValue(grantAttempts > 1),
          LatestResult: { Success: grantAttempts > 1, CompleteMessage: 'Transient grant failure', Errors: [] }
        };
      }),
      EntityByName: () => folderEntity(true)
    } as unknown as IMetadataProvider;

    const close = vi.fn();
    const f = renderComponentFixture(ProjectFormModalComponent, {
      imports: [CommonModule, FormsModule],
      declarations: [ProjectFormModalComponent, StubDialogComponent, StubDialogActionsComponent],
      inputs: {
        environmentId: 'env1',
        currentUser,
        dialogRef: { Close: close } as unknown as MJDialogRef,
        Provider: provider
      },
    });
    f.componentInstance.FormData.name = 'No Dupes';
    f.componentInstance.SelectVisibility('Shared');
    f.componentInstance.FolderPermissions = [{ permissionId: null, type: 'User', userId: 'u2', permissionLevel: 'Edit' }];

    // Concurrent double-Enter only runs one save
    const first = f.componentInstance.OnSave();
    const concurrent = f.componentInstance.OnSave();
    await Promise.all([first, concurrent]);
    expect(projectCreateCalls).toBe(1);
    expect(close).not.toHaveBeenCalled();

    // Retrying after permission sync failure reuses createdProject (edit mode) instead of creating a duplicate
    await f.componentInstance.OnSave();
    expect(projectCreateCalls).toBe(1);
    expect(f.componentInstance.IsEditMode).toBe(true);
    expect(close).toHaveBeenCalledTimes(1);
  });

  it('restores cached project entity fields when Edit save fails', async () => {
    createNotificationSpy();
    const existing = {
      ID: 'proj-edit-fail',
      Name: 'Original Name',
      Description: 'Original Desc',
      Color: '#0076B6',
      Icon: 'fa-rocket',
      OwnerUserID: 'u1',
      EnvironmentID: 'env1',
      IsArchived: false,
      Save: vi.fn().mockResolvedValue(false),
      LatestResult: { Success: false, CompleteMessage: 'Write denied', Errors: [] }
    } as unknown as MJProjectEntity;

    const f = renderComponentFixture(ProjectFormModalComponent, {
      imports: [CommonModule, FormsModule],
      declarations: [ProjectFormModalComponent, StubDialogComponent, StubDialogActionsComponent],
      inputs: {
        environmentId: 'env1',
        currentUser,
        Project: existing,
        dialogRef: { Close: vi.fn() } as unknown as MJDialogRef,
        Provider: { EntityByName: () => folderEntity(true) } as unknown as IMetadataProvider
      },
    });

    f.componentInstance.FormData.name = 'Mutated Name';
    f.componentInstance.SelectVisibility('Public');
    await f.componentInstance.OnSave();

    expect(existing.Name).toBe('Original Name');
    expect(existing.OwnerUserID).toBe('u1');
  });
});


describe('ProjectFormModalComponent (DOM) — Public is offered only to users whose folder writes are unfiltered', () => {
  const renderWithExemption = (exempt: boolean) => {
    const f = renderComponentFixture(ProjectFormModalComponent, {
      imports: [CommonModule, FormsModule],
      declarations: [ProjectFormModalComponent, StubDialogComponent, StubDialogActionsComponent],
      inputs: {
        environmentId: 'env1',
        currentUser,
        dialogRef: { Close: vi.fn() } as unknown as MJDialogRef,
        Provider: { EntityByName: () => folderEntity(exempt) } as unknown as IMetadataProvider
      },
    });
    // Switch to Shared so the sharing panel (where the Public switch lives) renders
    f.componentInstance.SelectVisibility('Shared');
    f.detectChanges();
    return f.nativeElement as HTMLElement;
  };

  it('offers Private and Shared (without Public workspace toggle) to a user whose folder writes are row-filtered', () => {
    const el = renderWithExemption(false);
    expect(el.querySelector('[data-testid="project-vis-private"]')).not.toBeNull();
    expect(el.querySelector('[data-testid="project-vis-shared"]')).not.toBeNull();
    expect(el.querySelector('[data-testid="project-public-switch"]')).toBeNull();
    expect(el.querySelector('input[name="projectVisibility"]')).toBeNull();
  });

  it('offers the Public workspace toggle too to a user with an unfiltered folder grant', () => {
    const el = renderWithExemption(true);
    expect(el.querySelector('[data-testid="project-vis-private"]')).not.toBeNull();
    expect(el.querySelector('[data-testid="project-vis-shared"]')).not.toBeNull();
    expect(el.querySelector('[data-testid="project-public-switch"]')).not.toBeNull();
  });
});
