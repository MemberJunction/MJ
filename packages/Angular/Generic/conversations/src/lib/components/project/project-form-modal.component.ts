import { Component, Input, Output, EventEmitter, OnInit, ChangeDetectorRef, ViewChild, ElementRef } from '@angular/core';
import { BaseAngularComponent } from '@memberjunction/ng-base-types';
import { MJDialogRef } from '@memberjunction/ng-ui-components';
import {
  ConversationEngine,
  ExplainProjectDeleteFailure,
  MJProjectEntity,
  MJResourcePermissionEntity,
  MJRoleEntity,
  MJUserEntity,
  PROJECTS_RESOURCE_TYPE_ID,
  ProjectVisibilityTier,
  ResourcePermissionEngine
} from '@memberjunction/core-entities';
import { UserInfo, RunView, EntityPermissionType } from '@memberjunction/core';
import { MJNotificationService } from '@memberjunction/ng-notifications';
import {
  DEFAULT_PROJECT_COLOR_KEY,
  DEFAULT_PROJECT_ICON,
  GetMemberInitials,
  GetProjectColorClass,
  GetProjectColorHex,
  IsValidShareEmail,
  NormalizeProjectIcon,
  PROJECT_CURATED_ICONS,
  PROJECT_PERMISSION_LEVELS,
  PROJECT_SEMANTIC_COLORS,
  ResolveProjectColorKey,
  type ProjectColorKey,
  type ProjectPermissionLevel,
  type ProjectPrincipalType
} from '../../utils/project-ux-core';

export interface FolderSharePermission {
  permissionId: string | null;
  type: ProjectPrincipalType;
  userId?: string | null;
  userEmail?: string;
  userName?: string;
  roleId?: string | null;
  roleName?: string;
  permissionLevel: ProjectPermissionLevel;
}

export interface ProjectFormData {
  name: string;
  description: string;
  color: string;
  icon: string;
  /** true = owned project (Private or Shared ACL); false = Public (everyone in the environment). */
  isPersonal: boolean;
  /** Three-tier project visibility ('Private' | 'Shared' | 'Public'). */
  visibility?: ProjectVisibilityTier;
}

export interface ProjectRoleOption {
  ID: string;
  Name: string;
}

const DEFAULT_PROJECT_COLORS = PROJECT_SEMANTIC_COLORS.map((c) => c.CanonicalHex);
const DEFAULT_PROJECT_ICONS = [...PROJECT_CURATED_ICONS];

@Component({
  standalone: false,
  selector: 'mj-project-form-modal',
  template: `
    <mj-dialog
      [Title]="isEditMode ? 'Edit Project' : 'Create Project'"
      Width="min(94vw, 560px)"
      [Visible]="true"
      (Close)="onCancel()">

      <div class="project-form" (keydown)="OnModalKeydown($event)">
        <!-- Sticky Live Preview Chip Header -->
        <div class="pm-preview-bar">
          <span class="pm-preview-label">Preview</span>
          <div
            class="live-preview-chip"
            [ngClass]="SelectedColorClass"
            data-testid="project-live-preview-chip"
            title="Live preview of how this Project appears across MJ">
            <i class="fa-solid {{ NormalizedIcon }} preview-icon" aria-hidden="true"></i>
            <span class="preview-name" [title]="formData.name.trim() || 'Untitled Project'">{{ formData.name.trim() || 'Untitled Project' }}</span>
            <i class="fa-solid {{ PreviewVisibilityIcon }} preview-vis" aria-hidden="true"></i>
          </div>
        </div>

        <!-- Project Name Input -->
        <div class="form-field">
          <div class="form-label-row">
            <label for="projectName" class="required">Project Name</label>
            <span class="form-sublabel">Shown across Chat, Docs &amp; Artifacts</span>
          </div>
          <input
            id="projectName"
            type="text"
            [(ngModel)]="formData.name"
            placeholder="e.g. Q2 Product Launch, Enterprise Migration..."
            class="mj-input full-width pm-input"
            maxlength="100"
            data-autofocus
            (keydown.enter)="onSave()" />
          @if (showNameError) {
            <div class="error-message" role="alert">Project name is required</div>
          }
        </div>

        <!-- Curated Semantic Color & FA 6 Free Icon Picker Card -->
        <div class="form-field">
          <label>Icon &amp; Accent Color</label>
          <div class="appearance-card">
            <div class="picker-row">
              <span class="picker-caption">Accent Color</span>
              <div class="color-swatches" role="radiogroup" aria-label="Project Accent Color">
                @for (swatch of SemanticColors; track swatch.Key) {
                  <button
                    type="button"
                    class="color-swatch"
                    [ngClass]="swatch.CssClass"
                    [class.selected]="SelectedColorKey === swatch.Key"
                    role="radio"
                    [attr.aria-checked]="SelectedColorKey === swatch.Key"
                    [title]="swatch.Label"
                    [attr.aria-label]="swatch.Label"
                    (click)="SelectColorKey(swatch.Key)">
                    <i class="fa-solid fa-check" aria-hidden="true"></i>
                  </button>
                }
              </div>
            </div>

            <div class="picker-row picker-row--icons">
              <span class="picker-caption picker-caption--icons">Project Icon</span>
              <div class="icon-grid" role="radiogroup" aria-label="Project Icon">
                @for (icon of availableIcons; track icon) {
                  <button
                    type="button"
                    class="icon-choice"
                    [ngClass]="NormalizedIcon === icon ? SelectedColorClass : ''"
                    [class.selected]="NormalizedIcon === icon"
                    role="radio"
                    [attr.aria-checked]="NormalizedIcon === icon"
                    (click)="selectIcon(icon)"
                    [title]="icon.replace('fa-', '')"
                    [attr.aria-label]="'Icon ' + icon.replace('fa-', '')">
                    <i class="fa-solid {{ icon }}" aria-hidden="true"></i>
                  </button>
                }
              </div>
            </div>
          </div>
        </div>

        <!-- Description Input -->
        <div class="form-field">
          <div class="form-label-row">
            <label for="projectDescription">Description</label>
            <span class="form-sublabel">Shown in project picker &amp; tooltips</span>
          </div>
          <textarea
            id="projectDescription"
            [(ngModel)]="formData.description"
            placeholder="Short summary of this project's goal or domain (optional)..."
            class="mj-textarea full-width pm-textarea"
            rows="2"></textarea>
        </div>

        <!-- Visibility & Sharing (Real MJ: Resource Permissions — User + Role with View / Edit / Owner) -->
        <div class="form-field">
          @if (VisibilityIsLocked) {
            <fieldset class="visibility-set" aria-describedby="projectVisibilityHint">
              <legend>Visibility &amp; Sharing</legend>
              <div class="visibility-locked-card">
                <span class="ws-share-ico">
                  <i class="fa-solid fa-globe" aria-hidden="true"></i>
                </span>
                <div>
                  <div class="ws-share-title">Public — Everyone in workspace</div>
                  <p class="visibility-hint" id="projectVisibilityHint">
                    A public project stays shared with the workspace. To keep something private, create a new private project and move it there.
                  </p>
                </div>
              </div>
            </fieldset>
          } @else {
            <fieldset class="visibility-set" aria-describedby="projectVisibilityHint">
              <legend>Visibility &amp; Sharing</legend>

              <!-- Segmented Private vs Shared Control -->
              <div class="segmented-control" role="radiogroup" aria-label="Project Visibility">
                <button
                  type="button"
                  class="seg-option"
                  [class.active]="VisibilityTier === 'Private'"
                  role="radio"
                  [attr.aria-checked]="VisibilityTier === 'Private'"
                  data-testid="project-vis-private"
                  (click)="SelectVisibility('Private')">
                  <i class="fa-solid fa-lock" aria-hidden="true"></i>
                  <span>Private to me</span>
                </button>
                <button
                  type="button"
                  class="seg-option"
                  [class.active]="VisibilityTier === 'Shared' || VisibilityTier === 'Public'"
                  role="radio"
                  [attr.aria-checked]="VisibilityTier === 'Shared' || VisibilityTier === 'Public'"
                  data-testid="project-vis-shared"
                  (click)="SelectSharedMode()">
                  <i class="fa-solid fa-users" aria-hidden="true"></i>
                  <span>Shared with team</span>
                </button>
              </div>

              <p class="visibility-hint" id="projectVisibilityHint">
                {{ VisibilityHint }}
              </p>
            </fieldset>

            @if (VisibilityTier === 'Shared' || VisibilityTier === 'Public') {
              <div class="folder-acl-panel" data-testid="project-sharing-panel">
                <!-- Optional Everyone in Workspace (Public) toggle when user has unfiltered write permission -->
                @if (CanMakePublic) {
                  <div class="workspace-share-row">
                    <div class="ws-share-info">
                      <span class="ws-share-ico">
                        <i class="fa-solid fa-building" aria-hidden="true"></i>
                      </span>
                      <div>
                        <div class="ws-share-title">Everyone in workspace (Public)</div>
                        <div class="ws-share-sub">All workspace members can view &amp; organize conversations in this project</div>
                      </div>
                    </div>
                    <button
                      type="button"
                      class="mj-switch"
                      [class.on]="VisibilityTier === 'Public'"
                      role="switch"
                      [attr.aria-checked]="VisibilityTier === 'Public'"
                      aria-label="Share with everyone in workspace"
                      data-testid="project-public-switch"
                      (click)="TogglePublicWorkspaceAccess()">
                    </button>
                  </div>
                }

                <!-- Specific People & Roles ACLs (MJ: Resource Permissions) -->
                @if (VisibilityTier === 'Shared') {
                  <div class="acl-grant-controls">
                    <div class="acl-principal-tabs" role="tablist" aria-label="Grant type">
                      <button
                        type="button"
                        role="tab"
                        class="acl-tab"
                        [class.active]="SharePrincipalType === 'User'"
                        [attr.aria-selected]="SharePrincipalType === 'User'"
                        data-testid="project-share-tab-user"
                        (click)="SetSharePrincipalType('User')">
                        <i class="fa-solid fa-user" aria-hidden="true"></i>
                        <span>User</span>
                      </button>
                      <button
                        type="button"
                        role="tab"
                        class="acl-tab"
                        [class.active]="SharePrincipalType === 'Role'"
                        [attr.aria-selected]="SharePrincipalType === 'Role'"
                        data-testid="project-share-tab-role"
                        (click)="SetSharePrincipalType('Role')">
                        <i class="fa-solid fa-user-shield" aria-hidden="true"></i>
                        <span>Role</span>
                      </button>
                    </div>

                    @if (SharePrincipalType === 'User') {
                      <div class="folder-acl-add">
                        <input
                          type="email"
                          [(ngModel)]="NewShareEmail"
                          placeholder="Add teammate by email..."
                          class="mj-input folder-acl-email"
                          data-testid="project-share-email-input"
                          (keydown.enter)="$event.preventDefault(); OnAddFolderUser()" />
                        <select [(ngModel)]="NewShareLevel" class="mj-select folder-acl-level" aria-label="Permission level">
                          @for (level of PermissionLevels; track level.Value) {
                            <option [value]="level.Value">{{ level.Label }}</option>
                          }
                        </select>
                        <button
                          type="button"
                          mjButton
                          variant="flat"
                          size="sm"
                          data-testid="project-share-add-user-btn"
                          (click)="OnAddFolderUser()">
                          <i class="fa-solid fa-user-plus" aria-hidden="true"></i>
                          <span>Add</span>
                        </button>
                      </div>
                    } @else {
                      <div class="folder-acl-add">
                        <select
                          [(ngModel)]="SelectedRoleId"
                          class="mj-select folder-acl-email"
                          data-testid="project-share-role-select"
                          aria-label="Select a role to grant access">
                          <option value="">{{ IsLoadingRoles ? 'Loading roles...' : 'Select a role...' }}</option>
                          @for (role of AvailableRoles; track role.ID) {
                            <option [value]="role.ID">{{ role.Name }}</option>
                          }
                        </select>
                        <select [(ngModel)]="NewShareLevel" class="mj-select folder-acl-level" aria-label="Permission level">
                          @for (level of PermissionLevels; track level.Value) {
                            <option [value]="level.Value">{{ level.Label }}</option>
                          }
                        </select>
                        <button
                          type="button"
                          mjButton
                          variant="flat"
                          size="sm"
                          data-testid="project-share-add-role-btn"
                          [disabled]="!SelectedRoleId"
                          (click)="OnAddFolderRole()">
                          <i class="fa-solid fa-plus" aria-hidden="true"></i>
                          <span>Add</span>
                        </button>
                      </div>
                    }

                    @if (ShareError) {
                      <div class="error-message" role="alert">{{ ShareError }}</div>
                    }

                    @if (FolderPermissions.length > 0) {
                      <div class="folder-acl-list" data-testid="project-acl-list">
                        @for (perm of FolderPermissions; track perm) {
                          <div class="folder-acl-row" data-testid="project-acl-row">
                            <span class="acl-avatar" [class.acl-avatar--role]="perm.type === 'Role'">
                              @if (perm.type === 'Role') {
                                <i class="fa-solid fa-user-shield" aria-hidden="true"></i>
                              } @else {
                                {{ GetInitials(perm.userName || perm.userEmail) }}
                              }
                            </span>
                            <div class="folder-acl-identity">
                              <div class="folder-acl-name-row">
                                <span class="folder-acl-name">{{ perm.userName || perm.roleName || perm.userEmail }}</span>
                                <span class="acl-type-badge">{{ perm.type }}</span>
                              </div>
                              @if (perm.userEmail && perm.userName && perm.userName !== perm.userEmail) {
                                <span class="folder-acl-sub">{{ perm.userEmail }}</span>
                              }
                            </div>
                            <div class="folder-acl-actions">
                              <select
                                [ngModel]="perm.permissionLevel"
                                (ngModelChange)="OnFolderPermissionLevelChange(perm, $event)"
                                class="mj-select folder-acl-level-inline"
                                [attr.aria-label]="'Permission level for ' + (perm.userName || perm.roleName || perm.userEmail)">
                                @for (level of PermissionLevels; track level.Value) {
                                  <option [value]="level.Value">{{ level.ShortLabel }}</option>
                                }
                              </select>
                              <button
                                type="button"
                                class="folder-acl-remove"
                                (click)="OnRemoveFolderPermission(perm)"
                                title="Remove access"
                                aria-label="Remove access">
                                <i class="fa-solid fa-xmark" aria-hidden="true"></i>
                              </button>
                            </div>
                          </div>
                        }
                      </div>
                    } @else {
                      <div class="acl-empty-hint">
                        No people or roles added yet. Add a user or role above with View, Edit, or Owner access.
                      </div>
                    }
                  </div>
                }
              </div>
            }
          }
        </div>
      </div>

      <!-- Sticky Footer with Safe Inline Delete Confirmation in Edit Mode -->
      <mj-dialog-actions>
        <div class="pm-footer" [class.confirming-delete]="IsConfirmingDelete">
          <div class="pm-footer-left">
            @if (IsEditMode && CanDeleteProject && !IsConfirmingDelete) {
              <button
                #deleteTriggerBtn
                type="button"
                class="pm-delete-trigger"
                data-testid="project-delete-btn"
                [disabled]="IsSaving || IsDeleting"
                (click)="OnStartDeleteConfirm()">
                <i class="fa-regular fa-trash-can" aria-hidden="true"></i>
                <span>Delete Project</span>
              </button>
            }

            @if (IsConfirmingDelete) {
              <div class="inline-delete-confirm" role="alertdialog" aria-label="Confirm project deletion" data-testid="project-inline-delete-confirm">
                <span class="inline-delete-msg">
                  Delete <strong>&ldquo;{{ Project?.Name }}&rdquo;</strong>? Conversations remain safely in Recent.
                </span>
                <div class="inline-delete-actions">
                  <button
                    #keepProjectBtn
                    type="button"
                    class="inline-delete-cancel"
                    [disabled]="IsDeleting"
                    (click)="OnCancelDeleteConfirm()">
                    Keep Project
                  </button>
                  <button
                    type="button"
                    mjButton
                    variant="danger"
                    size="sm"
                    data-testid="project-confirm-delete-btn"
                    [disabled]="IsDeleting"
                    (click)="OnConfirmDeleteProject()">
                    {{ IsDeleting ? 'Deleting...' : 'Delete Project' }}
                  </button>
                </div>
              </div>
            }
          </div>

          @if (!IsConfirmingDelete) {
            <div class="pm-footer-right">
              <button type="button" mjButton [disabled]="IsSaving" (click)="onCancel()">Cancel</button>
              <button
                type="button"
                mjButton
                variant="primary"
                data-testid="project-save-btn"
                [disabled]="IsSaving || !formData.name.trim()"
                (click)="onSave()">
                {{ SaveButtonLabel }}
              </button>
            </div>
          }
        </div>
      </mj-dialog-actions>
    </mj-dialog>
  `,
  styles: [`
    :host {
      --mj-chat-font-sans: var(--mj-inbox-font-sans, -apple-system, BlinkMacSystemFont, 'Segoe UI', Inter, Roboto, 'Helvetica Neue', Arial, sans-serif);
      font-family: var(--mj-chat-font-sans);
      -webkit-font-smoothing: antialiased;
      -moz-osx-font-smoothing: grayscale;
      text-rendering: optimizeLegibility;
    }

    .project-form {
      display: flex;
      flex-direction: column;
      gap: 12px;
      font-family: var(--mj-chat-font-sans);
    }

    .project-form button,
    .project-form input,
    .project-form textarea,
    .project-form select {
      font-family: inherit;
    }

    .sr-only {
      position: absolute;
      width: 1px;
      height: 1px;
      padding: 0;
      margin: -1px;
      overflow: hidden;
      clip: rect(0, 0, 0, 0);
      white-space: nowrap;
      border: 0;
    }

    /* Live Preview Chip Header (sits directly under mj-dialog's sticky titlebar) */
    .pm-preview-bar {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 12px;
      padding: 8px 12px;
      border-radius: var(--mj-radius-md);
      background: var(--mj-bg-surface-card);
      border: 1px solid var(--mj-border-subtle);
      min-width: 0;
    }

    .pm-preview-label {
      font-size: 11px;
      font-weight: 700;
      text-transform: uppercase;
      letter-spacing: 0.06em;
      color: var(--mj-text-muted);
      flex-shrink: 0;
    }

    .live-preview-chip {
      display: inline-flex;
      align-items: center;
      gap: 7px;
      padding: 5px 12px 5px 10px;
      border-radius: var(--mj-radius-full);
      border: 1px solid var(--proj-bd, var(--mj-border-default));
      background: var(--proj-bg, var(--mj-bg-surface-sunken));
      color: var(--proj-fg, var(--mj-brand-primary));
      font-size: 12.5px;
      font-weight: 600;
      line-height: 1.4;
      flex: 0 1 auto;
      min-width: 0;
      max-width: 100%;
      transition: background 140ms ease, border-color 140ms ease, color 140ms ease;
    }

    .live-preview-chip .preview-icon {
      flex-shrink: 0;
    }

    .live-preview-chip .preview-name {
      flex: 0 1 auto;
      min-width: 0;
      line-height: 1.4;
      padding: 1px 0;
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
    }

    .live-preview-chip .preview-vis {
      font-size: 10px;
      opacity: 0.78;
      flex-shrink: 0;
    }

    /* Semantic Project Color Tokens (100% MJ semantic tokens — zero hardcoded hex/rgb) */
    .mj-proj-color-blue {
      --proj-fg: var(--mj-status-info-text);
      --proj-bg: color-mix(in srgb, var(--mj-status-info) 15%, var(--mj-bg-surface));
      --proj-bd: color-mix(in srgb, var(--mj-status-info) 36%, var(--mj-border-default));
      --proj-solid: var(--mj-status-info);
    }
    .mj-proj-color-indigo {
      --proj-fg: var(--mj-agent-accent-indigo);
      --proj-bg: color-mix(in srgb, var(--mj-agent-accent-indigo) 15%, var(--mj-bg-surface));
      --proj-bd: color-mix(in srgb, var(--mj-agent-accent-indigo) 36%, var(--mj-border-default));
      --proj-solid: var(--mj-agent-accent-indigo);
    }
    .mj-proj-color-violet {
      --proj-fg: var(--mj-agent-accent-violet);
      --proj-bg: color-mix(in srgb, var(--mj-agent-accent-violet) 15%, var(--mj-bg-surface));
      --proj-bd: color-mix(in srgb, var(--mj-agent-accent-violet) 36%, var(--mj-border-default));
      --proj-solid: var(--mj-agent-accent-violet);
    }
    .mj-proj-color-emerald {
      --proj-fg: var(--mj-status-success-text);
      --proj-bg: color-mix(in srgb, var(--mj-status-success) 15%, var(--mj-bg-surface));
      --proj-bd: color-mix(in srgb, var(--mj-status-success) 36%, var(--mj-border-default));
      --proj-solid: var(--mj-status-success);
    }
    .mj-proj-color-teal {
      --proj-fg: var(--mj-brand-tertiary);
      --proj-bg: color-mix(in srgb, var(--mj-brand-tertiary) 15%, var(--mj-bg-surface));
      --proj-bd: color-mix(in srgb, var(--mj-brand-tertiary) 36%, var(--mj-border-default));
      --proj-solid: var(--mj-brand-tertiary);
    }
    .mj-proj-color-amber {
      --proj-fg: var(--mj-status-warning-text);
      --proj-bg: color-mix(in srgb, var(--mj-status-warning) 16%, var(--mj-bg-surface));
      --proj-bd: color-mix(in srgb, var(--mj-status-warning) 36%, var(--mj-border-default));
      --proj-solid: var(--mj-status-warning);
    }
    .mj-proj-color-rose {
      --proj-fg: var(--mj-status-error-text);
      --proj-bg: color-mix(in srgb, var(--mj-status-error) 15%, var(--mj-bg-surface));
      --proj-bd: color-mix(in srgb, var(--mj-status-error) 36%, var(--mj-border-default));
      --proj-solid: var(--mj-status-error);
    }
    .mj-proj-color-slate {
      --proj-fg: var(--mj-text-secondary);
      --proj-bg: color-mix(in srgb, var(--mj-text-muted) 15%, var(--mj-bg-surface));
      --proj-bd: color-mix(in srgb, var(--mj-text-muted) 34%, var(--mj-border-default));
      --proj-solid: var(--mj-text-muted);
    }

    .form-field {
      display: flex;
      flex-direction: column;
      gap: 7px;
    }

    .form-label-row {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
    }

    .form-field label {
      font-weight: 600;
      font-size: 12.5px;
      color: var(--mj-text-primary);
    }

    .form-field label.required::after {
      content: '*';
      color: var(--mj-status-error);
      margin-left: 3px;
    }

    .form-sublabel {
      font-size: 11.5px;
      color: var(--mj-text-muted);
    }

    .full-width { width: 100%; }

    .pm-input,
    .pm-textarea {
      box-sizing: border-box;
      width: 100%;
      line-height: 1.45;
    }

    .error-message {
      color: var(--mj-status-error-text);
      font-size: 12px;
      font-weight: 500;
    }

    .pm-textarea {
      min-height: 48px;
      resize: vertical;
    }

    .appearance-card {
      padding: 10px 12px;
      border-radius: var(--mj-radius-md);
      background: var(--mj-bg-surface-card);
      border: 1px solid var(--mj-border-subtle);
      display: flex;
      flex-direction: column;
      gap: 10px;
    }

    .picker-row {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 12px;
      flex-wrap: wrap;
    }

    .picker-row--icons {
      align-items: flex-start;
    }

    .picker-caption {
      font-size: 11.5px;
      font-weight: 600;
      color: var(--mj-text-muted);
      min-width: 82px;
    }

    .picker-caption--icons {
      padding-top: 7px;
    }

    .color-swatches {
      display: flex;
      align-items: center;
      gap: 9px;
      flex-wrap: wrap;
      flex: 1;
    }

    .color-swatch {
      width: 26px;
      height: 26px;
      border-radius: var(--mj-radius-full);
      border: 2px solid transparent;
      background: var(--proj-solid, var(--mj-brand-primary));
      color: var(--mj-status-on-info);
      display: inline-flex;
      align-items: center;
      justify-content: center;
      font-size: 10.5px;
      cursor: pointer;
      padding: 0;
      transition: transform 130ms ease, box-shadow 130ms ease;
    }

    .color-swatch:hover {
      transform: scale(1.12);
    }

    .color-swatch.selected {
      box-shadow: 0 0 0 2px var(--mj-bg-surface-card), 0 0 0 4px var(--mj-brand-primary);
    }

    .color-swatch i {
      opacity: 0;
      transition: opacity 130ms ease;
    }

    .color-swatch.selected i {
      opacity: 1;
    }

    .icon-grid {
      display: grid;
      grid-template-columns: repeat(8, 1fr);
      gap: 6px;
      flex: 1;
    }

    .icon-choice {
      height: 32px;
      border-radius: var(--mj-radius-sm);
      border: 1px solid var(--mj-border-subtle);
      background: var(--mj-bg-surface);
      color: var(--mj-text-muted);
      font-size: 13px;
      display: inline-flex;
      align-items: center;
      justify-content: center;
      cursor: pointer;
      transition: border-color 140ms ease, background 140ms ease, color 140ms ease, box-shadow 140ms ease;
    }

    .icon-choice:hover {
      border-color: var(--mj-border-strong);
      color: var(--mj-text-primary);
      background: var(--mj-bg-surface-hover);
    }

    .icon-choice.selected {
      color: var(--proj-fg, var(--mj-brand-primary));
      background: var(--proj-bg, color-mix(in srgb, var(--mj-brand-primary) 14%, var(--mj-bg-surface)));
      border-color: var(--proj-bd, var(--mj-brand-primary));
      box-shadow: 0 0 0 1px var(--proj-fg, var(--mj-brand-primary));
    }

    /* Visibility & Sharing */
    .visibility-set {
      border: none;
      margin: 0;
      padding: 0;
      display: flex;
      flex-direction: column;
      gap: 7px;
    }

    .visibility-set legend {
      padding: 0;
      margin-bottom: 2px;
      font-weight: 600;
      font-size: 12.5px;
      color: var(--mj-text-primary);
    }

    .segmented-control {
      display: grid;
      grid-template-columns: 1fr 1fr;
      gap: 4px;
      padding: 4px;
      border-radius: var(--mj-radius-md);
      background: var(--mj-bg-surface-card);
      border: 1px solid var(--mj-border-subtle);
    }

    .seg-option {
      display: inline-flex;
      align-items: center;
      justify-content: center;
      gap: 8px;
      padding: 8px 12px;
      border-radius: var(--mj-radius-sm);
      border: 1px solid transparent;
      background: transparent;
      font-size: 12.5px;
      font-weight: 600;
      color: var(--mj-text-muted);
      cursor: pointer;
      transition: background 140ms ease, color 140ms ease, border-color 140ms ease, box-shadow 140ms ease;
    }

    .seg-option:hover {
      color: var(--mj-text-primary);
    }

    .seg-option.active {
      background: var(--mj-bg-surface-elevated);
      color: var(--mj-text-primary);
      border-color: var(--mj-border-default);
      box-shadow: var(--mj-shadow-sm);
    }

    .seg-option.active i {
      color: var(--mj-brand-primary);
    }

    .visibility-hint {
      margin: 0;
      font-size: 12px;
      line-height: 1.45;
      color: var(--mj-text-muted);
    }

    .visibility-locked-card {
      display: flex;
      align-items: flex-start;
      gap: 10px;
      padding: 11px 13px;
      border-radius: var(--mj-radius-md);
      background: var(--mj-bg-surface-card);
      border: 1px solid var(--mj-border-subtle);
    }

    .folder-acl-panel {
      display: flex;
      flex-direction: column;
      gap: 11px;
      margin-top: 4px;
      padding: 12px 13px;
      border: 1px solid var(--mj-border-subtle);
      border-radius: var(--mj-radius-md);
      background: var(--mj-bg-surface-card);
    }

    .workspace-share-row {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 12px;
      padding-bottom: 10px;
      border-bottom: 1px solid var(--mj-border-subtle);
    }

    .ws-share-info {
      display: flex;
      align-items: center;
      gap: 9px;
      min-width: 0;
    }

    .ws-share-ico {
      width: 30px;
      height: 30px;
      border-radius: 8px;
      background: color-mix(in srgb, var(--mj-brand-primary) 14%, var(--mj-bg-surface));
      color: var(--mj-brand-primary);
      display: inline-flex;
      align-items: center;
      justify-content: center;
      font-size: 12.5px;
      flex-shrink: 0;
    }

    .ws-share-title {
      font-size: 12.5px;
      font-weight: 600;
      color: var(--mj-text-primary);
    }

    .ws-share-sub {
      font-size: 11.5px;
      color: var(--mj-text-muted);
    }

    .mj-switch {
      position: relative;
      display: inline-block;
      width: 38px;
      min-width: 38px;
      max-width: 38px;
      height: 22px;
      min-height: 22px;
      max-height: 22px;
      line-height: 22px;
      box-sizing: border-box;
      border-radius: var(--mj-radius-full);
      border: none;
      background: var(--mj-border-strong);
      cursor: pointer;
      transition: background 140ms ease;
      flex-shrink: 0;
      padding: 0;
    }

    .mj-switch::after {
      content: '';
      position: absolute;
      top: 3px;
      left: 3px;
      width: 16px;
      height: 16px;
      border-radius: var(--mj-radius-full);
      background: var(--mj-bg-surface);
      box-shadow: var(--mj-shadow-sm);
      transition: transform 140ms ease;
    }

    .mj-switch.on {
      background: var(--mj-brand-primary);
    }

    .mj-switch.on::after {
      transform: translateX(16px);
    }

    .acl-grant-controls {
      display: flex;
      flex-direction: column;
      gap: 9px;
    }

    .acl-principal-tabs {
      display: inline-flex;
      align-self: flex-start;
      gap: 4px;
      padding: 3px;
      border-radius: var(--mj-radius-sm);
      background: var(--mj-bg-surface-sunken);
      border: 1px solid var(--mj-border-subtle);
    }

    .acl-tab {
      display: inline-flex;
      align-items: center;
      gap: 5px;
      padding: 4px 10px;
      border-radius: var(--mj-radius-sm);
      border: none;
      background: transparent;
      color: var(--mj-text-muted);
      font-size: 11.5px;
      font-weight: 600;
      cursor: pointer;
      transition: background 130ms ease, color 130ms ease;
    }

    .acl-tab:hover {
      color: var(--mj-text-primary);
    }

    .acl-tab.active {
      background: var(--mj-bg-surface);
      color: var(--mj-brand-primary);
      box-shadow: var(--mj-shadow-sm);
    }

    .folder-acl-add {
      display: flex;
      gap: 7px;
      align-items: center;
    }

    .folder-acl-email {
      flex: 1;
      min-width: 0;
    }

    .folder-acl-level {
      width: 174px;
      flex-shrink: 0;
    }

    .folder-acl-list {
      display: flex;
      flex-direction: column;
      border-top: 1px solid var(--mj-border-subtle);
      padding-top: 8px;
      gap: 6px;
      max-height: 170px;
      overflow-y: auto;
    }

    .folder-acl-row {
      display: flex;
      align-items: center;
      gap: 9px;
      padding: 6px 8px;
      border-radius: var(--mj-radius-sm);
      background: var(--mj-bg-surface);
      border: 1px solid var(--mj-border-subtle);
    }

    .acl-avatar {
      width: 26px;
      height: 26px;
      border-radius: var(--mj-radius-full);
      background: color-mix(in srgb, var(--mj-brand-primary) 16%, var(--mj-bg-surface));
      color: var(--mj-brand-primary);
      font-size: 10.5px;
      font-weight: 700;
      display: inline-flex;
      align-items: center;
      justify-content: center;
      flex-shrink: 0;
    }

    .acl-avatar--role {
      background: color-mix(in srgb, var(--mj-agent-accent-violet) 16%, var(--mj-bg-surface));
      color: var(--mj-agent-accent-violet);
    }

    .folder-acl-identity {
      display: flex;
      flex-direction: column;
      min-width: 0;
      flex: 1;
    }

    .folder-acl-name-row {
      display: flex;
      align-items: center;
      gap: 6px;
      min-width: 0;
    }

    .folder-acl-name {
      font-size: 12.5px;
      font-weight: 600;
      line-height: 1.4;
      padding: 1px 0;
      color: var(--mj-text-primary);
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }

    .acl-type-badge {
      font-size: 10px;
      font-weight: 600;
      padding: 1px 6px;
      border-radius: var(--mj-radius-full);
      background: var(--mj-bg-surface-sunken);
      color: var(--mj-text-muted);
      flex-shrink: 0;
    }

    .folder-acl-sub {
      font-size: 11px;
      line-height: 1.4;
      padding: 1px 0;
      color: var(--mj-text-muted);
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }

    .folder-acl-actions {
      display: flex;
      align-items: center;
      gap: 6px;
      flex-shrink: 0;
    }

    .folder-acl-level-inline {
      width: 92px;
      font-size: 12px;
    }

    .folder-acl-remove {
      width: 24px;
      height: 24px;
      border: none;
      background: transparent;
      cursor: pointer;
      color: var(--mj-text-muted);
      border-radius: var(--mj-radius-sm);
      display: inline-flex;
      align-items: center;
      justify-content: center;
    }

    .folder-acl-remove:hover {
      background: var(--mj-status-error-bg);
      color: var(--mj-status-error-text);
    }

    .acl-empty-hint {
      font-size: 11.5px;
      color: var(--mj-text-muted);
      padding: 4px 2px 0;
    }

    /* Sticky Footer with Inline Delete Confirmation */
    .pm-footer {
      width: 100%;
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 12px;
    }

    .pm-footer-left {
      display: flex;
      align-items: center;
      gap: 8px;
      min-width: 0;
    }

    .pm-footer.confirming-delete .pm-footer-left {
      flex: 1;
    }

    .pm-footer-right {
      display: flex;
      align-items: center;
      gap: 8px;
      margin-left: auto;
      flex-shrink: 0;
    }

    .pm-delete-trigger {
      display: inline-flex;
      align-items: center;
      gap: 6px;
      height: 34px;
      padding: 0 10px;
      border: none;
      border-radius: var(--mj-radius-sm);
      background: transparent;
      color: var(--mj-status-error-text);
      font-size: 12.5px;
      font-weight: 600;
      cursor: pointer;
      transition: background 140ms ease;
    }

    .pm-delete-trigger:hover:not(:disabled) {
      background: var(--mj-status-error-bg);
    }

    .pm-delete-trigger:disabled {
      opacity: 0.45;
      cursor: not-allowed;
    }

    .inline-delete-confirm {
      width: 100%;
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 10px;
      padding: 6px 8px 6px 12px;
      border-radius: var(--mj-radius-md);
      background: var(--mj-status-error-bg);
      border: 1px solid color-mix(in srgb, var(--mj-status-error) 36%, var(--mj-border-default));
      font-size: 12px;
      color: var(--mj-status-error-text);
    }

    .inline-delete-msg {
      min-width: 0;
      line-height: 1.4;
      overflow-wrap: anywhere;
    }

    .inline-delete-actions {
      display: flex;
      align-items: center;
      gap: 6px;
      flex-shrink: 0;
    }

    .inline-delete-cancel {
      border: none;
      background: transparent;
      color: var(--mj-text-secondary);
      font-size: 12px;
      font-weight: 600;
      padding: 4px 8px;
      border-radius: var(--mj-radius-sm);
      cursor: pointer;
    }

    .inline-delete-cancel:hover {
      background: var(--mj-bg-surface-hover);
      color: var(--mj-text-primary);
    }

    @media (max-width: 640px) {
      .pm-preview-bar {
        flex-wrap: wrap;
        gap: 8px;
      }
      .form-label-row {
        flex-wrap: wrap;
      }
      .icon-grid {
        grid-template-columns: repeat(6, 1fr);
      }
      .icon-choice {
        height: 36px;
      }
      .segmented-control {
        grid-template-columns: 1fr;
      }
      .folder-acl-add {
        flex-wrap: wrap;
      }
      .folder-acl-level {
        width: 100%;
      }
      .folder-acl-row {
        flex-wrap: wrap;
      }
      .folder-acl-actions {
        width: 100%;
        justify-content: flex-end;
      }
      .pm-footer {
        flex-wrap: wrap;
      }
      .pm-footer-right {
        width: 100%;
        justify-content: flex-end;
      }
      .inline-delete-confirm {
        flex-direction: column;
        align-items: flex-start;
      }
    }
  `]
})
export class ProjectFormModalComponent extends BaseAngularComponent implements OnInit {
  @Input() DialogRef!: MJDialogRef;
  /** @deprecated Use {@link DialogRef}. */
  @Input() set dialogRef(value: MJDialogRef) {
    this.DialogRef = value;
  }
  /** @deprecated Use {@link DialogRef}. */
  get dialogRef(): MJDialogRef {
    return this.DialogRef;
  }

  @Input() Project: MJProjectEntity | null = null;
  /** @deprecated Use {@link Project}. */
  @Input() set project(value: MJProjectEntity | null) {
    this.Project = value;
  }
  /** @deprecated Use {@link Project}. */
  get project(): MJProjectEntity | null {
    return this.Project;
  }

  @Input() EnvironmentId!: string;
  /** @deprecated Use {@link EnvironmentId}. */
  @Input() set environmentId(value: string) {
    this.EnvironmentId = value;
  }
  /** @deprecated Use {@link EnvironmentId}. */
  get environmentId(): string {
    return this.EnvironmentId;
  }

  @Input() CurrentUser!: UserInfo;
  /** @deprecated Use {@link CurrentUser}. */
  @Input() set currentUser(value: UserInfo) {
    this.CurrentUser = value;
  }
  /** @deprecated Use {@link CurrentUser}. */
  get currentUser(): UserInfo {
    return this.CurrentUser;
  }

  /** When creating a new project, the parent project ID for nesting (null = top level). */
  @Input() ParentId: string | null = null;
  /** @deprecated Use {@link ParentId}. */
  @Input() set parentId(value: string | null) {
    this.ParentId = value;
  }
  /** @deprecated Use {@link ParentId}. */
  get parentId(): string | null {
    return this.ParentId;
  }

  @ViewChild('deleteTriggerBtn') private deleteTriggerBtn?: ElementRef<HTMLButtonElement>;
  @ViewChild('keepProjectBtn') private keepProjectBtn?: ElementRef<HTMLButtonElement>;

  /** Optional pre-filled project name (e.g., from Assign to Project's "+ Create '<query>'" CTA). */
  @Input() InitialName: string = '';

  /** When true in Create mode, primary CTA displays "Create & Assign". */
  @Input() AssignOnSave: boolean = false;

  @Output() ProjectSaved = new EventEmitter<MJProjectEntity>();
  /** @deprecated Use {@link ProjectSaved}. */
  @Output() projectSaved = this.ProjectSaved;

  /** Emitted when a project is deleted via the safe inline confirmation in Edit mode. */
  @Output() ProjectDeleted = new EventEmitter<string>();

  public readonly SemanticColors = PROJECT_SEMANTIC_COLORS;
  public readonly PermissionLevels = PROJECT_PERMISSION_LEVELS;

  public FormData: ProjectFormData = {
    name: '',
    description: '',
    color: GetProjectColorHex(DEFAULT_PROJECT_COLOR_KEY),
    icon: DEFAULT_PROJECT_ICON,
    isPersonal: true,
    visibility: 'Private'
  };

  /** @deprecated Use {@link FormData}. */
  public get formData(): ProjectFormData {
    return this.FormData;
  }
  /** @deprecated Use {@link FormData}. */
  public set formData(value: ProjectFormData) {
    this.FormData = value;
  }

  public FolderPermissions: FolderSharePermission[] = [];
  public RemovedFolderPermissionIds: string[] = [];
  public SharePrincipalType: ProjectPrincipalType = 'User';
  public NewShareEmail = '';
  public SelectedRoleId = '';
  public NewShareLevel: ProjectPermissionLevel = 'View';
  public ShareError = '';
  public AvailableRoles: ProjectRoleOption[] = [];
  public IsLoadingRoles = false;
  private rolesLoaded = false;

  public ShowNameError = false;
  /** @deprecated Use {@link ShowNameError}. */
  public get showNameError() {
    return this.ShowNameError;
  }
  /** @deprecated Use {@link ShowNameError}. */
  public set showNameError(value) {
    this.ShowNameError = value;
  }

  public IsEditMode = false;
  /** @deprecated Use {@link IsEditMode}. */
  public get isEditMode() {
    return this.IsEditMode;
  }
  /** @deprecated Use {@link IsEditMode}. */
  public set isEditMode(value) {
    this.IsEditMode = value;
  }

  public IsSaving = false;
  public IsConfirmingDelete = false;
  public IsDeleting = false;

  public AvailableColors = DEFAULT_PROJECT_COLORS;
  /** @deprecated Use {@link AvailableColors}. */
  public get availableColors() {
    return this.AvailableColors;
  }
  /** @deprecated Use {@link AvailableColors}. */
  public set availableColors(value) {
    this.AvailableColors = value;
  }

  public AvailableIcons = DEFAULT_PROJECT_ICONS;
  /** @deprecated Use {@link AvailableIcons}. */
  public get availableIcons() {
    return this.AvailableIcons;
  }
  /** @deprecated Use {@link AvailableIcons}. */
  public set availableIcons(value) {
    this.AvailableIcons = value;
  }

  public get SelectedColorKey(): ProjectColorKey {
    return ResolveProjectColorKey(this.FormData.color);
  }

  public get SelectedColorClass(): string {
    return GetProjectColorClass(this.FormData.color);
  }

  public get NormalizedIcon(): string {
    return NormalizeProjectIcon(this.FormData.icon, DEFAULT_PROJECT_ICON);
  }

  public get PreviewVisibilityIcon(): string {
    if (this.VisibilityIsLocked || this.VisibilityTier === 'Public') return 'fa-globe';
    if (this.VisibilityTier === 'Shared') return 'fa-users';
    return 'fa-lock';
  }

  public get SaveButtonLabel(): string {
    if (this.IsSaving) return 'Saving...';
    if (this.IsEditMode) return 'Save Changes';
    return this.AssignOnSave ? 'Create & Assign' : 'Create Project';
  }

  public get CanDeleteProject(): boolean {
    if (!this.IsEditMode || !this.Project) return false;
    return ConversationEngine.Instance?.CanManageProject?.(this.Project, this.CurrentUser, this.ProviderToUse) ?? true;
  }

  /**
   * Current three-tier visibility selection (`'Private' | 'Shared' | 'Public'`).
   * Keeps `FormData.isPersonal` in sync (`false` iff `'Public'`).
   */
  public get VisibilityTier(): ProjectVisibilityTier {
    if (!this.FormData.isPersonal) {
      return 'Public';
    }
    return this.FormData.visibility === 'Shared' ? 'Shared' : 'Private';
  }

  public set VisibilityTier(tier: ProjectVisibilityTier) {
    this.FormData.visibility = tier;
    this.FormData.isPersonal = tier !== 'Public';
  }

  public SelectVisibility(tier: ProjectVisibilityTier): void {
    this.VisibilityTier = tier;
    this.ShareError = '';
    if (tier === 'Shared' && !this.rolesLoaded) {
      void this.loadAvailableRoles();
    }
    this.cdr.detectChanges();
  }

  public SelectSharedMode(): void {
    if (this.VisibilityTier === 'Public') return;
    this.SelectVisibility('Shared');
  }

  public TogglePublicWorkspaceAccess(): void {
    if (!this.CanMakePublic) return;
    this.SelectVisibility(this.VisibilityTier === 'Public' ? 'Shared' : 'Public');
  }

  public SetSharePrincipalType(type: ProjectPrincipalType): void {
    this.SharePrincipalType = type;
    this.ShareError = '';
    if (type === 'Role' && !this.rolesLoaded) {
      void this.loadAvailableRoles();
    }
    this.cdr.detectChanges();
  }

  public get VisibilityHint(): string {
    const tier = this.VisibilityTier;
    if (tier === 'Public') {
      return "Everyone in the workspace sees this project and any conversation in it whose owner turns on project access. Once public, a project can't be made private again.";
    }
    if (tier === 'Shared') {
      return 'People and roles you grant access below see this project and any conversation in it whose owner turns on project access.';
    }
    return 'This project appears only in your list.';
  }

  /**
   * True when editing a project that is currently PUBLIC (`OwnerUserID IS NULL`) —
   * visibility cannot be downgraded to private once public.
   */
  public get VisibilityIsLocked(): boolean {
    return this.IsEditMode && !this.Project?.OwnerUserID;
  }

  /**
   * True when this user may make a project Public (unfiltered write access on MJ: Projects).
   */
  public get CanMakePublic(): boolean {
    const type = this.IsEditMode ? EntityPermissionType.Update : EntityPermissionType.Create;
    return ConversationEngine.Instance.CanWriteAnyProject(this.CurrentUser, type, this.ProviderToUse);
  }

  /** Translucent tint of the selected color (kept for backward compatibility). */
  public get ChipBackground(): string {
    const hex = this.FormData.color || GetProjectColorHex(DEFAULT_PROJECT_COLOR_KEY);
    return /^#[0-9a-fA-F]{6}$/.test(hex) ? `${hex}24` : hex;
  }

  /** @deprecated Use {@link ChipBackground}. */
  public get chipBackground(): string {
    return this.ChipBackground;
  }

  constructor(private cdr: ChangeDetectorRef) {
    super();
  }

  ngOnInit(): void {
    this.IsEditMode = this.Project != null;

    if (this.Project) {
      this.loadProjectData();
      if (this.Project.ID && this.Project.OwnerUserID) {
        void this.loadFolderPermissions();
      }
    } else if (this.InitialName.trim()) {
      this.FormData.name = this.InitialName.trim();
    }
  }

  public OnModalKeydown(event: KeyboardEvent): void {
    if ((event.metaKey || event.ctrlKey) && event.key === 'Enter' && this.FormData.name.trim() && !this.IsSaving) {
      event.preventDefault();
      void this.OnSave();
    }
  }

  public GetInitials(nameOrEmail: string | undefined): string {
    return GetMemberInitials(nameOrEmail);
  }

  private loadProjectData(): void {
    if (!this.Project) return;

    const initialTier =
      ConversationEngine.Instance?.GetProjectVisibilityTier?.(this.Project) ??
      (this.Project.OwnerUserID ? 'Private' : 'Public');

    this.FormData = {
      name: this.Project.Name || '',
      description: this.Project.Description || '',
      color: this.Project.Color || GetProjectColorHex(DEFAULT_PROJECT_COLOR_KEY),
      icon: NormalizeProjectIcon(this.Project.Icon, DEFAULT_PROJECT_ICON),
      isPersonal: !!this.Project.OwnerUserID,
      visibility: initialTier
    };

    if (initialTier === 'Shared') {
      void this.loadAvailableRoles();
    }
  }

  private async loadAvailableRoles(): Promise<void> {
    if (this.rolesLoaded || this.IsLoadingRoles) return;
    this.IsLoadingRoles = true;
    try {
      const rv = RunView.FromMetadataProvider(this.ProviderToUse);
      const roleResult = await rv.RunView<MJRoleEntity>({
        EntityName: 'MJ: Roles',
        OrderBy: 'Name ASC',
        ResultType: 'entity_object'
      }, this.CurrentUser);
      if (roleResult?.Success && roleResult.Results) {
        this.AvailableRoles = roleResult.Results.map((r) => ({ ID: r.ID, Name: r.Name }));
        this.rolesLoaded = true;
      }
    } catch (err) {
      console.warn('Failed to load MJ: Roles for project sharing:', err);
    } finally {
      this.IsLoadingRoles = false;
      this.cdr.detectChanges();
    }
  }

  private async loadFolderPermissions(): Promise<void> {
    if (!this.Project?.ID) return;
    try {
      const rv = RunView.FromMetadataProvider(this.ProviderToUse);
      const result = await rv.RunView<MJResourcePermissionEntity>({
        EntityName: 'MJ: Resource Permissions',
        ExtraFilter: `ResourceTypeID='${PROJECTS_RESOURCE_TYPE_ID}' AND ResourceRecordID='${this.Project.ID}' AND Status='Approved'`,
        ResultType: 'entity_object'
      }, this.CurrentUser);
      if (!result?.Success || !result.Results) return;

      // Batch-resolve all granted UserIDs in a single simple query instead of N+1 queries.
      const userIds = Array.from(
        new Set(
          result.Results
            .filter((perm) => perm.Type !== 'Role' && perm.UserID)
            .map((perm) => perm.UserID!)
        )
      );
      const usersById = new Map<string, { Name?: string; Email?: string }>();
      if (userIds.length > 0) {
        const quotedIds = userIds.map((id) => `'${id.replace(/'/g, "''")}'`).join(',');
        const usersResult = await rv.RunView<{ ID: string; Name?: string; Email?: string }>({
          EntityName: 'MJ: Users',
          ExtraFilter: `ID IN (${quotedIds})`,
          Fields: ['ID', 'Name', 'Email'],
          ResultType: 'simple'
        }, this.CurrentUser);
        if (usersResult?.Success && usersResult.Results) {
          for (const u of usersResult.Results) {
            if (u.ID) {
              usersById.set(u.ID.toLowerCase(), u);
            }
          }
        }
      }

      const loaded: FolderSharePermission[] = [];
      for (const perm of result.Results) {
        if (perm.Type === 'Role' && perm.RoleID) {
          loaded.push({
            permissionId: perm.ID,
            type: 'Role',
            roleId: perm.RoleID,
            roleName: perm.Role || perm.RoleID,
            permissionLevel: (perm.PermissionLevel as ProjectPermissionLevel) || 'View'
          });
        } else if (perm.UserID) {
          const userInfo = usersById.get(perm.UserID.toLowerCase());
          const userEmail = userInfo?.Email || '';
          const userName = userInfo?.Name || perm.User || '';
          loaded.push({
            permissionId: perm.ID,
            type: 'User',
            userId: perm.UserID,
            userEmail,
            userName: userName || userEmail || perm.UserID,
            permissionLevel: (perm.PermissionLevel as ProjectPermissionLevel) || 'View'
          });
        }
      }
      this.FolderPermissions = loaded;
      if (loaded.length > 0 && this.Project.OwnerUserID) {
        this.VisibilityTier = 'Shared';
        void this.loadAvailableRoles();
      }
      this.cdr.detectChanges();
    } catch (err) {
      console.warn('Failed to load project permissions:', err);
    }
  }

  async OnAddFolderUser(): Promise<void> {
    const email = this.NewShareEmail.trim();
    this.ShareError = '';
    if (!email) return;

    if (!IsValidShareEmail(email)) {
      this.ShareError = 'Please enter a valid email address.';
      this.cdr.detectChanges();
      return;
    }

    if (this.FolderPermissions.some((p) => p.type === 'User' && p.userEmail?.toLowerCase() === email.toLowerCase())) {
      this.ShareError = 'This user already has access.';
      this.cdr.detectChanges();
      return;
    }

    try {
      const rv = RunView.FromMetadataProvider(this.ProviderToUse);
      const userResult = await rv.RunView<MJUserEntity>({
        EntityName: 'MJ: Users',
        ExtraFilter: `Email='${email.replace(/'/g, "''")}'`,
        ResultType: 'entity_object'
      }, this.CurrentUser);

      if (!userResult?.Success || !userResult.Results?.length) {
        this.ShareError = 'No user found with that email address.';
        this.cdr.detectChanges();
        return;
      }

      const user = userResult.Results[0];
      this.FolderPermissions.push({
        permissionId: null,
        type: 'User',
        userId: user.ID,
        userEmail: user.Email,
        userName: user.Name || user.Email,
        permissionLevel: this.NewShareLevel
      });
      this.NewShareEmail = '';
      this.cdr.detectChanges();
    } catch (err) {
      console.error('Error looking up user:', err);
      this.ShareError = 'Failed to look up user.';
      this.cdr.detectChanges();
    }
  }

  public OnAddFolderRole(): void {
    const roleId = this.SelectedRoleId.trim();
    this.ShareError = '';
    if (!roleId) return;

    if (this.FolderPermissions.some((p) => p.type === 'Role' && p.roleId?.toLowerCase() === roleId.toLowerCase())) {
      this.ShareError = 'This role already has access.';
      this.cdr.detectChanges();
      return;
    }

    const role = this.AvailableRoles.find((r) => r.ID.toLowerCase() === roleId.toLowerCase());
    this.FolderPermissions.push({
      permissionId: null,
      type: 'Role',
      roleId,
      roleName: role?.Name || roleId,
      permissionLevel: this.NewShareLevel
    });
    this.SelectedRoleId = '';
    this.cdr.detectChanges();
  }

  OnFolderPermissionLevelChange(perm: FolderSharePermission, level: ProjectPermissionLevel): void {
    perm.permissionLevel = level;
    this.cdr.detectChanges();
  }

  OnRemoveFolderPermission(perm: FolderSharePermission): void {
    if (perm.permissionId) {
      this.RemovedFolderPermissionIds.push(perm.permissionId);
    }
    this.FolderPermissions = this.FolderPermissions.filter((p) => p !== perm);
    this.cdr.detectChanges();
  }

  public SelectColorKey(key: ProjectColorKey): void {
    this.FormData.color = GetProjectColorHex(key);
    this.cdr.detectChanges();
  }

  SelectColor(color: string): void {
    this.FormData.color = color;
    this.cdr.detectChanges();
  }

  /** @deprecated Use {@link SelectColor}. */
  selectColor(color: string): void {
    return this.SelectColor(color);
  }

  SelectIcon(icon: string): void {
    this.FormData.icon = icon;
    this.cdr.detectChanges();
  }

  /** @deprecated Use {@link SelectIcon}. */
  selectIcon(icon: string): void {
    return this.SelectIcon(icon);
  }

  public OnStartDeleteConfirm(): void {
    this.IsConfirmingDelete = true;
    this.cdr.detectChanges();
    this.keepProjectBtn?.nativeElement?.focus();
  }

  public OnCancelDeleteConfirm(): void {
    this.IsConfirmingDelete = false;
    this.cdr.detectChanges();
    this.deleteTriggerBtn?.nativeElement?.focus();
  }

  public async OnConfirmDeleteProject(): Promise<void> {
    if (!this.Project?.ID || this.IsDeleting) return;
    const projectId = this.Project.ID;
    this.IsDeleting = true;
    this.cdr.detectChanges();

    try {
      const engine = ConversationEngine.Instance;
      if (engine?.DeleteProject) {
        await engine.DeleteProject(projectId, this.CurrentUser);
      } else {
        const md = this.ProviderToUse;
        const entity = await md.GetEntityObject<MJProjectEntity>('MJ: Projects', this.CurrentUser);
        if (!(await entity.Load(projectId))) {
          throw new Error('Project not found.');
        }
        const deleted = await entity.Delete();
        if (!deleted) {
          throw new Error(ExplainProjectDeleteFailure(entity.LatestResult?.CompleteMessage));
        }
      }

      this.ProjectDeleted.emit(projectId);
      this.DialogRef.Close();
    } catch (error) {
      console.error('Error deleting project:', error);
      const rawMessage = error instanceof Error ? error.message : String(error);
      const friendly = ExplainProjectDeleteFailure(rawMessage);
      MJNotificationService.Instance.CreateSimpleNotification(
        `Failed to delete project: ${friendly}`,
        'error',
        5000
      );
      this.IsConfirmingDelete = false;
    } finally {
      this.IsDeleting = false;
      this.cdr.detectChanges();
    }
  }

  async OnSave(): Promise<void> {
    if (this.IsSaving || this.IsDeleting) {
      return;
    }

    if (!this.FormData.name.trim()) {
      this.ShowNameError = true;
      this.cdr.detectChanges();
      return;
    }

    this.ShowNameError = false;
    this.IsSaving = true;
    this.cdr.detectChanges();

    const existingProject = this.Project;
    const previousSnapshot = existingProject
      ? {
          Name: existingProject.Name,
          Description: existingProject.Description,
          Color: existingProject.Color,
          Icon: existingProject.Icon,
          OwnerUserID: existingProject.OwnerUserID
        }
      : null;

    let projectSavedToDb = false;

    try {
      const md = this.ProviderToUse;

      // A Public project cannot be taken private — enforce here as well as in the template.
      const isPersonal = this.VisibilityIsLocked ? false : this.FormData.isPersonal;

      const project = existingProject || await md.GetEntityObject<MJProjectEntity>('MJ: Projects', this.CurrentUser);

      project.Name = this.FormData.name.trim();
      project.Description = this.FormData.description.trim() || null;
      project.Color = this.FormData.color;
      project.Icon = this.NormalizedIcon;

      // Private and Shared projects stay owned by their creator (OwnerUserID set).
      // Public projects set OwnerUserID = null so everyone in the environment can view them.
      project.OwnerUserID = isPersonal ? (existingProject?.OwnerUserID || this.CurrentUser.ID) : null;

      if (!this.IsEditMode) {
        project.EnvironmentID = this.EnvironmentId;
        project.IsArchived = false;
        if (this.ParentId) {
          project.ParentID = this.ParentId;
        }
      }

      const saved = await project.Save();
      if (saved) {
        projectSavedToDb = true;
        // Promote created project into edit state before syncing permissions so retrying
        // after a permission-sync failure updates this record instead of creating a duplicate.
        if (!this.IsEditMode) {
          this.Project = project;
          this.IsEditMode = true;
        }
        await this.syncFolderPermissions(project.ID);
        this.ProjectSaved.emit(project);
        this.DialogRef.Close();
      } else {
        throw new Error(project.LatestResult?.CompleteMessage || 'The save was refused with no reason given.');
      }
    } catch (error) {
      // Restore cached entity fields if the project save itself failed so shared engine state stays clean.
      if (!projectSavedToDb && existingProject && previousSnapshot) {
        existingProject.Name = previousSnapshot.Name;
        existingProject.Description = previousSnapshot.Description;
        existingProject.Color = previousSnapshot.Color;
        existingProject.Icon = previousSnapshot.Icon;
        existingProject.OwnerUserID = previousSnapshot.OwnerUserID;
      }
      console.error('Error saving project:', error);
      const reason = error instanceof Error ? error.message : String(error);
      MJNotificationService.Instance.CreateSimpleNotification(`Failed to save project: ${reason}`, 'error', 5000);
    } finally {
      this.IsSaving = false;
      this.cdr.detectChanges();
    }
  }

  private async syncFolderPermissions(projectId: string): Promise<void> {
    if (!projectId) return;
    const md = this.ProviderToUse;
    const tier = this.VisibilityIsLocked ? 'Public' : this.VisibilityTier;

    const idsToDelete = [...this.RemovedFolderPermissionIds];
    if (tier !== 'Shared') {
      for (const perm of this.FolderPermissions) {
        if (perm.permissionId) {
          idsToDelete.push(perm.permissionId);
        }
      }
    }

    const refused = (entity: MJResourcePermissionEntity, action: string): never => {
      throw new Error(`Could not ${action} a project permission: ${entity.LatestResult?.CompleteMessage || 'no reason given'}`);
    };

    let changed = false;
    try {
      for (const permId of idsToDelete) {
        const permEntity = await md.GetEntityObject<MJResourcePermissionEntity>('MJ: Resource Permissions', this.CurrentUser);
        if (await permEntity.Load(permId)) {
          if (!(await permEntity.Delete())) refused(permEntity, 'remove');
          changed = true;
        }
      }

      if (tier === 'Shared') {
        for (const perm of this.FolderPermissions) {
          const permEntity = await md.GetEntityObject<MJResourcePermissionEntity>('MJ: Resource Permissions', this.CurrentUser);
          if (perm.permissionId) {
            if (await permEntity.Load(perm.permissionId)) {
              if (permEntity.PermissionLevel !== perm.permissionLevel) {
                permEntity.PermissionLevel = perm.permissionLevel;
                if (!(await permEntity.Save())) refused(permEntity, 'update');
                changed = true;
              }
            }
          } else {
            permEntity.ResourceTypeID = PROJECTS_RESOURCE_TYPE_ID;
            permEntity.ResourceRecordID = projectId;
            permEntity.Type = perm.type;
            permEntity.UserID = perm.type === 'User' ? (perm.userId ?? null) : null;
            permEntity.RoleID = perm.type === 'Role' ? (perm.roleId ?? null) : null;
            permEntity.PermissionLevel = perm.permissionLevel;
            permEntity.Status = 'Approved';
            if (!(await permEntity.Save())) refused(permEntity, 'add');
            perm.permissionId = permEntity.ID;
            changed = true;
          }
        }
      }
    } finally {
      if (changed) {
        try {
          await ResourcePermissionEngine.Instance?.Config?.(true, this.CurrentUser);
        } catch {
          // Isolated test environments without a global Metadata.Provider may not support engine Config refresh.
        }
      }
    }
  }

  /** @deprecated Use {@link OnSave}. */
  async onSave(): Promise<void> {
    return this.OnSave();
  }

  onCancel(): void {
    this.DialogRef.Close();
  }
}
