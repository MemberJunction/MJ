import {
  Component,
  Input,
  Output,
  EventEmitter,
  OnInit,
  AfterViewInit,
  ViewChild,
  ElementRef,
  ChangeDetectorRef,
  ViewContainerRef
} from '@angular/core';
import { BaseAngularComponent } from '@memberjunction/ng-base-types';
import {
  MJProjectEntity,
  BuildProjectVisibilityFilter,
  PROJECTS_RESOURCE_TYPE_ID,
  ResourcePermissionEngine,
  ConversationEngine
} from '@memberjunction/core-entities';
import { UserInfo, RunView } from '@memberjunction/core';
import { MJDialogService } from '@memberjunction/ng-ui-components';
import { DialogService } from '../../services/dialog.service';
import { ProjectFormModalComponent } from './project-form-modal.component';
import { UUIDsEqual, NormalizeUUID } from '@memberjunction/global';
import {
  BuildProjectPickerItems,
  ClampPickerFocusIndex,
  FormatCreateProjectCta,
  FormatProjectCountBreakdown,
  FormatVisibilitySummary,
  GetInitialPickerFocusIndex,
  GetProjectColorClass,
  MovePickerFocusIndex,
  NormalizeProjectIcon,
  type ProjectPickerItem,
  type ProjectSummaryModel,
  type ProjectVisibilityKind,
  type VisibilityDisplayInfo
} from '../../utils/project-ux-core';

export interface ProjectWithStats extends MJProjectEntity {
  conversationCount?: number;
}

interface PickerProjectDisplay {
  readonly ColorClass: string;
  readonly IconClass: string;
  readonly Visibility: VisibilityDisplayInfo;
  readonly CountBreakdown: string;
}

type PickerRenderRow =
  | { readonly Kind: 'remove'; readonly OptionId: string; readonly CurrentProject: ProjectSummaryModel }
  | {
      readonly Kind: 'project';
      readonly OptionId: string;
      readonly Project: ProjectSummaryModel;
      readonly IsCurrent: boolean;
      readonly IsFirstProject: boolean;
      readonly Display: PickerProjectDisplay;
    }
  | { readonly Kind: 'create'; readonly OptionId: string; readonly Query: string; readonly Label: string };

@Component({
  standalone: false,
  selector: 'mj-project-selector',
  template: `
    <div
      #assignDialogEl
      class="assign-dialog"
      role="dialog"
      aria-modal="true"
      aria-label="Assign to Project"
      (keydown)="OnPaletteKeydown($event)">

      <!-- Context Header Strip -->
      <div class="assign-context-strip">
        <div class="assign-context-label">
          <i class="fa-solid fa-folder-tree assign-context-ico" aria-hidden="true"></i>
          <span class="assign-context-prefix">Assign to Project</span>
          @if (ConversationName) {
            <span class="assign-context-sep" aria-hidden="true">:</span>
            <strong class="assign-context-conv" [title]="ConversationName">{{ ConversationName }}</strong>
          }
        </div>
        <button
          type="button"
          class="assign-close-btn"
          (click)="OnClose()"
          title="Close (Esc)"
          aria-label="Close Assign to Project">
          <i class="fa-solid fa-xmark" aria-hidden="true"></i>
        </button>
      </div>

      <!-- Compact Auto-Focused Search Bar -->
      <div class="assign-search-bar">
        <i class="fa-solid fa-magnifying-glass assign-search-ico" aria-hidden="true"></i>
        <input
          #searchInput
          type="text"
          class="assign-search-input"
          role="combobox"
          aria-autocomplete="list"
          aria-expanded="true"
          aria-controls="assign-project-listbox"
          [attr.aria-activedescendant]="ActiveOptionId"
          [ngModel]="SearchQuery"
          (ngModelChange)="OnSearchQueryChange($event)"
          [disabled]="Disabled"
          placeholder="Search projects or type to create..."
          autocomplete="off"
          aria-label="Search projects or type to create" />
        @if (SearchQuery.trim().length > 0) {
          <button
            type="button"
            class="assign-clear-btn"
            (click)="OnClearSearch()"
            title="Clear search"
            aria-label="Clear search">
            <i class="fa-solid fa-xmark" aria-hidden="true"></i>
          </button>
        }
      </div>

      <!-- Scrollable Command-Palette Project List -->
      <div class="assign-list" id="assign-project-listbox" role="listbox" aria-label="Projects" #assignListEl>
        @if (IsLoading) {
          <div class="assign-loading">
            <i class="fa-solid fa-spinner fa-spin" aria-hidden="true"></i>
            <span>Loading projects...</span>
          </div>
        } @else if (LoadError) {
          <div class="assign-error" role="alert" data-testid="assign-load-error">
            <i class="fa-solid fa-circle-exclamation" aria-hidden="true"></i>
            <span>{{ LoadError }}</span>
            <button type="button" class="assign-retry-btn" data-testid="assign-retry-btn" (click)="RetryLoadProjects()">
              Retry
            </button>
          </div>
        } @else {
          @for (item of PickerRows; track TrackPickerRow($index, item)) {
            @if (item.Kind === 'remove') {
              <button
                type="button"
                class="assign-remove-row"
                role="option"
                [id]="item.OptionId"
                [attr.aria-selected]="FocusedIndex === $index ? 'true' : 'false'"
                [class.focused]="FocusedIndex === $index"
                [attr.data-assign-idx]="$index"
                data-testid="assign-remove-project-row"
                [disabled]="Disabled"
                (mouseenter)="SetFocusedIndex($index)"
                (click)="OnSelectProject(null)">
                <span class="assign-remove-ico">
                  <i class="fa-solid fa-link-slash" aria-hidden="true"></i>
                </span>
                <span class="assign-remove-label" [title]="'Remove from ' + item.CurrentProject.Name">Remove from <strong>{{ item.CurrentProject.Name }}</strong></span>
              </button>
            } @else if (item.Kind === 'project') {
              @if (item.IsFirstProject) {
                <div class="assign-section-label" role="presentation">
                  {{ SearchQuery.trim() ? 'Matching Projects' : 'Your Projects' }}
                </div>
              }
              <div
                class="assign-row"
                role="presentation"
                [class.focused]="FocusedIndex === $index"
                [class.current]="item.IsCurrent"
                [attr.data-assign-idx]="$index"
                (mouseenter)="SetFocusedIndex($index)">
                <div
                  class="assign-row-main"
                  role="option"
                  [id]="item.OptionId"
                  [attr.aria-selected]="item.IsCurrent ? 'true' : 'false'"
                  data-testid="assign-project-row"
                  (click)="OnSelectProjectById(item.Project.ID)">
                  <div class="assign-row-icon" [ngClass]="item.Display.ColorClass">
                    <i class="fa-solid {{ item.Display.IconClass }}" aria-hidden="true"></i>
                  </div>
                  <div class="assign-row-body">
                    <div class="assign-row-top">
                      <span class="assign-row-name" [title]="item.Project.Name">{{ item.Project.Name }}</span>
                      <span
                        class="vis-pill"
                        [class.shared]="item.Display.Visibility.IsSharedStyle"
                        [class.private]="!item.Display.Visibility.IsSharedStyle"
                        [title]="item.Display.Visibility.Tooltip">
                        <i class="fa-solid {{ item.Display.Visibility.IconClass }}" aria-hidden="true"></i>
                        <span>{{ item.Display.Visibility.PillLabel }}</span>
                      </span>
                    </div>
                    @if (item.Project.Description) {
                      <div class="assign-row-desc" [title]="item.Project.Description">{{ item.Project.Description }}</div>
                    }
                    @if (ShowStats) {
                      <div class="assign-row-counts">
                        <span>{{ item.Display.CountBreakdown }}</span>
                      </div>
                    }
                  </div>
                  @if (item.IsCurrent) {
                    <span class="assign-check" title="Currently assigned" aria-label="Currently assigned">
                      <i class="fa-solid fa-check" aria-hidden="true"></i>
                    </span>
                  }
                </div>
                @if (item.Project.CanManage && !Disabled) {
                  <div class="assign-row-right">
                    <button
                      type="button"
                      class="assign-edit-btn"
                      data-testid="assign-quick-edit-btn"
                      (click)="OnQuickEditProject(item.Project.ID, $event)"
                      [title]="'Edit ' + item.Project.Name"
                      [attr.aria-label]="'Edit ' + item.Project.Name">
                      <i class="fa-solid fa-pen" aria-hidden="true"></i>
                    </button>
                  </div>
                }
              </div>
            } @else if (item.Kind === 'create' && !Disabled) {
              @if (MatchingProjectCount === 0 && SearchQuery.trim().length > 0) {
                <div class="assign-empty" data-testid="assign-empty-search" role="presentation">
                  No existing project matching <strong>&ldquo;{{ SearchQuery.trim() }}&rdquo;</strong>.<br />
                  Press <strong>Enter</strong> or click below to create it now.
                </div>
              } @else if (MatchingProjectCount === 0 && SearchQuery.trim().length === 0) {
                <div class="assign-empty" role="presentation">
                  No projects yet. Type a name above or click below to create your first Project.
                </div>
              }
              <button
                type="button"
                class="assign-create-cta"
                role="option"
                [id]="item.OptionId"
                [attr.aria-selected]="FocusedIndex === $index ? 'true' : 'false'"
                [class.focused]="FocusedIndex === $index"
                [attr.data-assign-idx]="$index"
                data-testid="assign-create-project-cta"
                (mouseenter)="SetFocusedIndex($index)"
                (click)="OnCreateProject(item.Query)">
                <span class="assign-create-left">
                  <span class="assign-create-ico">
                    <i class="fa-solid fa-plus" aria-hidden="true"></i>
                  </span>
                  <span class="assign-create-text" [title]="item.Label">{{ item.Label }}</span>
                </span>
                <span class="assign-create-hint">↵ New</span>
              </button>
            }
          }
          @if (Disabled && MatchingProjectCount === 0) {
            <div class="assign-empty" role="presentation">
              No projects available.
            </div>
          }
        }
      </div>

      <!-- Keyboard Hints Footer -->
      <div class="assign-kbd-bar">
        <div class="kbd-hints-group">
          <span class="kbd-item"><span class="kbd-key">↑</span><span class="kbd-key">↓</span> Navigate</span>
          <span class="kbd-item"><span class="kbd-key">↵</span> Assign</span>
          <span class="kbd-item"><span class="kbd-key">Esc</span> Close</span>
        </div>
        <span class="kbd-brand">MJ: Projects</span>
      </div>
    </div>
  `,
  styles: [`
    :host {
      display: block;
      width: 100%;
      font-family: var(--mj-chat-font-sans, var(--mj-inbox-font-sans, system-ui, sans-serif));
      -webkit-font-smoothing: antialiased;
      -moz-osx-font-smoothing: grayscale;
      text-rendering: optimizeLegibility;
    }

    .assign-dialog {
      width: 100%;
      background: var(--mj-bg-surface-elevated);
      border: 1px solid var(--mj-border-default);
      border-radius: var(--mj-radius-xl);
      box-shadow: var(--mj-shadow-2xl);
      overflow: hidden;
      display: flex;
      flex-direction: column;
      color: var(--mj-text-primary);
    }

    .assign-dialog button,
    .assign-dialog input {
      font-family: inherit;
    }

    .assign-context-strip {
      padding: 10px 16px;
      background: var(--mj-bg-surface-card);
      border-bottom: 1px solid var(--mj-border-subtle);
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 10px;
    }

    .assign-context-label {
      display: flex;
      align-items: center;
      gap: 7px;
      font-size: 12px;
      line-height: 1.4;
      color: var(--mj-text-muted);
      flex: 1;
      min-width: 0;
    }

    .assign-context-prefix,
    .assign-context-sep {
      flex-shrink: 0;
      white-space: nowrap;
    }

    .assign-context-ico {
      color: var(--mj-brand-primary);
      font-size: 12px;
      flex-shrink: 0;
    }

    .assign-context-conv {
      color: var(--mj-text-primary);
      font-weight: 600;
      flex: 0 1 auto;
      min-width: 0;
      line-height: 1.4;
      padding: 1px 0;
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
    }

    .assign-close-btn {
      width: 26px;
      height: 26px;
      border-radius: var(--mj-radius-sm);
      border: none;
      background: transparent;
      display: inline-flex;
      align-items: center;
      justify-content: center;
      color: var(--mj-text-muted);
      font-size: 13px;
      cursor: pointer;
      flex-shrink: 0;
      transition: background 140ms ease, color 140ms ease;
    }

    .assign-close-btn:hover {
      background: var(--mj-bg-surface-hover);
      color: var(--mj-text-primary);
    }

    .assign-close-btn:focus-visible {
      outline: none;
      box-shadow: var(--mj-focus-ring);
    }

    .assign-search-bar {
      display: flex;
      align-items: center;
      gap: 10px;
      padding: 13px 16px;
      border-bottom: 1px solid var(--mj-border-subtle);
      background: var(--mj-bg-surface-elevated);
    }

    .assign-search-ico {
      color: var(--mj-brand-primary);
      font-size: 14px;
      flex-shrink: 0;
    }

    .assign-search-input {
      flex: 1;
      border: none;
      background: transparent;
      color: var(--mj-text-primary);
      font-size: 14.5px;
      font-weight: 500;
      min-width: 0;
    }

    .assign-search-input:focus {
      outline: none;
    }

    .assign-search-input::placeholder {
      color: var(--mj-text-muted);
      font-weight: 400;
    }

    .assign-clear-btn {
      width: 22px;
      height: 22px;
      border-radius: var(--mj-radius-full);
      border: none;
      background: var(--mj-bg-surface-hover);
      color: var(--mj-text-muted);
      font-size: 10.5px;
      display: inline-flex;
      align-items: center;
      justify-content: center;
      cursor: pointer;
      flex-shrink: 0;
    }

    .assign-clear-btn:hover {
      color: var(--mj-text-primary);
    }

    .assign-list {
      max-height: 340px;
      overflow-y: auto;
      padding: 6px;
    }

    .assign-loading {
      padding: 24px 16px;
      display: flex;
      align-items: center;
      justify-content: center;
      gap: 8px;
      color: var(--mj-text-muted);
      font-size: 13px;
    }

    .assign-remove-row {
      width: 100%;
      display: flex;
      align-items: center;
      gap: 10px;
      padding: 8px 10px;
      margin-bottom: 5px;
      border-radius: var(--mj-radius-md);
      background: transparent;
      color: var(--mj-text-secondary);
      font-size: 12.5px;
      font-weight: 500;
      text-align: left;
      border: 1px dashed var(--mj-border-default);
      cursor: pointer;
      transition: background 140ms ease, border-color 140ms ease, color 140ms ease;
    }

    .assign-remove-row:hover,
    .assign-remove-row.focused {
      background: var(--mj-status-error-bg);
      border-color: color-mix(in srgb, var(--mj-status-error) 45%, var(--mj-border-default));
      color: var(--mj-status-error-text);
    }

    .assign-remove-ico {
      width: 28px;
      height: 28px;
      border-radius: 7px;
      background: var(--mj-bg-surface-sunken);
      display: inline-flex;
      align-items: center;
      justify-content: center;
      font-size: 12px;
      color: var(--mj-text-muted);
      flex-shrink: 0;
    }

    .assign-remove-row:hover .assign-remove-ico,
    .assign-remove-row.focused .assign-remove-ico {
      background: color-mix(in srgb, var(--mj-status-error) 16%, transparent);
      color: var(--mj-status-error-text);
    }

    .assign-remove-label {
      flex: 1;
      min-width: 0;
      line-height: 1.4;
      padding: 1px 0;
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
    }

    .assign-section-label {
      font-size: 10.5px;
      font-weight: 700;
      text-transform: uppercase;
      letter-spacing: 0.06em;
      color: var(--mj-text-muted);
      padding: 5px 10px 4px;
    }

    .assign-row {
      display: flex;
      align-items: center;
      gap: 6px;
      padding: 4px 6px 4px 4px;
      border-radius: var(--mj-radius-md);
      position: relative;
      transition: background 140ms ease, box-shadow 140ms ease;
    }

    .assign-row-main {
      flex: 1;
      min-width: 0;
      display: flex;
      align-items: center;
      gap: 11px;
      padding: 5px 6px;
      cursor: pointer;
    }

    .assign-row:hover {
      background: var(--mj-bg-surface-hover);
    }

    .assign-row.focused {
      background: color-mix(in srgb, var(--mj-brand-primary) 12%, var(--mj-bg-surface-elevated));
      box-shadow: inset 0 0 0 1px color-mix(in srgb, var(--mj-brand-primary) 38%, transparent);
    }

    .assign-error {
      display: flex;
      align-items: center;
      justify-content: center;
      gap: 8px;
      padding: 20px 16px;
      color: var(--mj-status-error-text);
      font-size: 13px;
    }

    .assign-retry-btn {
      padding: 4px 10px;
      border-radius: var(--mj-radius-sm);
      border: 1px solid var(--mj-border-default);
      background: var(--mj-bg-surface);
      color: var(--mj-text-primary);
      font-size: 12px;
      font-weight: 600;
      cursor: pointer;
    }

    .assign-retry-btn:hover {
      background: var(--mj-bg-surface-hover);
    }

    .assign-row-icon {
      width: 34px;
      height: 34px;
      border-radius: 9px;
      display: inline-flex;
      align-items: center;
      justify-content: center;
      font-size: 14px;
      border: 1px solid var(--proj-bd, var(--mj-border-default));
      background: var(--proj-bg, var(--mj-bg-surface-sunken));
      color: var(--proj-fg, var(--mj-brand-primary));
      flex-shrink: 0;
    }

    /* Curated MJ semantic project color palette (100% token-backed) */
    .mj-proj-color-blue {
      --proj-fg: var(--mj-status-info-text);
      --proj-bg: color-mix(in srgb, var(--mj-status-info) 16%, var(--mj-bg-surface));
      --proj-bd: color-mix(in srgb, var(--mj-status-info) 36%, var(--mj-border-default));
    }
    .mj-proj-color-indigo {
      --proj-fg: var(--mj-agent-accent-indigo);
      --proj-bg: color-mix(in srgb, var(--mj-agent-accent-indigo) 16%, var(--mj-bg-surface));
      --proj-bd: color-mix(in srgb, var(--mj-agent-accent-indigo) 36%, var(--mj-border-default));
    }
    .mj-proj-color-violet {
      --proj-fg: var(--mj-agent-accent-violet);
      --proj-bg: color-mix(in srgb, var(--mj-agent-accent-violet) 16%, var(--mj-bg-surface));
      --proj-bd: color-mix(in srgb, var(--mj-agent-accent-violet) 36%, var(--mj-border-default));
    }
    .mj-proj-color-emerald {
      --proj-fg: var(--mj-status-success-text);
      --proj-bg: color-mix(in srgb, var(--mj-status-success) 16%, var(--mj-bg-surface));
      --proj-bd: color-mix(in srgb, var(--mj-status-success) 36%, var(--mj-border-default));
    }
    .mj-proj-color-teal {
      --proj-fg: var(--mj-brand-tertiary);
      --proj-bg: color-mix(in srgb, var(--mj-brand-tertiary) 16%, var(--mj-bg-surface));
      --proj-bd: color-mix(in srgb, var(--mj-brand-tertiary) 36%, var(--mj-border-default));
    }
    .mj-proj-color-amber {
      --proj-fg: var(--mj-status-warning-text);
      --proj-bg: color-mix(in srgb, var(--mj-status-warning) 16%, var(--mj-bg-surface));
      --proj-bd: color-mix(in srgb, var(--mj-status-warning) 36%, var(--mj-border-default));
    }
    .mj-proj-color-rose {
      --proj-fg: var(--mj-status-error-text);
      --proj-bg: color-mix(in srgb, var(--mj-status-error) 16%, var(--mj-bg-surface));
      --proj-bd: color-mix(in srgb, var(--mj-status-error) 36%, var(--mj-border-default));
    }
    .mj-proj-color-slate {
      --proj-fg: var(--mj-text-secondary);
      --proj-bg: color-mix(in srgb, var(--mj-text-muted) 16%, var(--mj-bg-surface));
      --proj-bd: color-mix(in srgb, var(--mj-text-muted) 34%, var(--mj-border-default));
    }

    .assign-row-body {
      flex: 1;
      min-width: 0;
    }

    .assign-row-top {
      display: flex;
      align-items: center;
      gap: 7px;
      min-width: 0;
      margin-bottom: 2px;
    }

    .assign-row-name {
      flex: 0 1 auto;
      min-width: 0;
      font-size: 13.5px;
      font-weight: 600;
      line-height: 1.4;
      padding: 1px 0;
      color: var(--mj-text-primary);
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
    }

    .vis-pill {
      display: inline-flex;
      align-items: center;
      gap: 4px;
      font-size: 10.5px;
      font-weight: 600;
      line-height: 1.35;
      padding: 2px 7px;
      border-radius: var(--mj-radius-full);
      flex-shrink: 0;
    }

    .vis-pill.shared {
      background: color-mix(in srgb, var(--mj-brand-primary) 14%, var(--mj-bg-surface));
      color: var(--mj-brand-primary);
    }

    .vis-pill.private {
      background: var(--mj-bg-surface-sunken);
      color: var(--mj-text-muted);
    }

    .vis-pill i {
      font-size: 9px;
    }

    .assign-row-desc {
      font-size: 12px;
      line-height: 1.4;
      padding: 1px 0;
      color: var(--mj-text-muted);
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
      margin-bottom: 2px;
    }

    .assign-row-counts {
      font-size: 11px;
      color: var(--mj-text-muted);
      display: flex;
      align-items: center;
      gap: 6px;
    }

    .assign-row-right {
      display: flex;
      align-items: center;
      gap: 6px;
      flex-shrink: 0;
    }

    .assign-edit-btn {
      width: 28px;
      height: 28px;
      border-radius: var(--mj-radius-sm);
      border: none;
      background: transparent;
      display: inline-flex;
      align-items: center;
      justify-content: center;
      color: var(--mj-text-muted);
      font-size: 11.5px;
      opacity: 0.48;
      cursor: pointer;
      transition: opacity 140ms ease, background 140ms ease, color 140ms ease;
    }

    .assign-row:hover .assign-edit-btn,
    .assign-row.focused .assign-edit-btn {
      opacity: 1;
    }

    .assign-edit-btn:hover {
      background: var(--mj-bg-surface-hover);
      color: var(--mj-text-primary);
    }

    .assign-check {
      width: 22px;
      height: 22px;
      border-radius: var(--mj-radius-full);
      background: var(--mj-brand-primary);
      color: var(--mj-brand-on-primary);
      display: inline-flex;
      align-items: center;
      justify-content: center;
      font-size: 10.5px;
      flex-shrink: 0;
    }

    .assign-empty {
      padding: 24px 16px;
      text-align: center;
      color: var(--mj-text-muted);
      font-size: 13px;
      line-height: 1.5;
    }

    .assign-empty strong {
      color: var(--mj-text-primary);
    }

    .assign-create-cta {
      position: sticky;
      bottom: 0;
      box-sizing: border-box;
      width: calc(100% + 12px);
      margin: 6px -6px -6px;
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 10px;
      padding: 11px 16px;
      border: none;
      border-top: 1px solid var(--mj-border-subtle);
      background: var(--mj-bg-surface-card);
      color: var(--mj-brand-primary);
      font-size: 13px;
      font-weight: 600;
      text-align: left;
      cursor: pointer;
      transition: background 140ms ease;
    }

    .assign-create-cta:hover,
    .assign-create-cta.focused {
      background: color-mix(in srgb, var(--mj-brand-primary) 12%, var(--mj-bg-surface-card));
    }

    .assign-create-left {
      display: flex;
      align-items: center;
      gap: 9px;
      flex: 1;
      min-width: 0;
    }

    .assign-create-ico {
      width: 26px;
      height: 26px;
      border-radius: 7px;
      background: var(--mj-brand-primary);
      color: var(--mj-brand-on-primary);
      display: inline-flex;
      align-items: center;
      justify-content: center;
      font-size: 11.5px;
      flex-shrink: 0;
    }

    .assign-create-text {
      flex: 0 1 auto;
      min-width: 0;
      line-height: 1.4;
      padding: 1px 0;
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
    }

    .assign-create-hint {
      font-size: 11px;
      color: var(--mj-text-muted);
      flex-shrink: 0;
    }

    .assign-kbd-bar {
      padding: 8px 16px;
      background: var(--mj-bg-surface-card);
      border-top: 1px solid var(--mj-border-subtle);
      display: flex;
      align-items: center;
      justify-content: space-between;
      font-size: 11px;
      color: var(--mj-text-muted);
    }

    .kbd-hints-group {
      display: flex;
      align-items: center;
      gap: 14px;
      flex-wrap: wrap;
    }

    .kbd-item {
      display: inline-flex;
      align-items: center;
      gap: 4px;
    }

    .kbd-key {
      display: inline-flex;
      align-items: center;
      justify-content: center;
      min-width: 20px;
      height: 19px;
      padding: 0 5px;
      border-radius: 4px;
      font-family: var(--mj-font-family-mono);
      font-size: 10px;
      font-weight: 600;
      color: var(--mj-text-secondary);
      background: var(--mj-bg-surface);
      border: 1px solid var(--mj-border-default);
    }

    .kbd-brand {
      font-weight: 500;
      color: var(--mj-text-muted);
    }

    @media (max-width: 640px) {
      .assign-context-strip {
        padding: 10px 12px;
      }

      .assign-close-btn {
        width: 36px;
        height: 36px;
      }

      .assign-search-bar {
        padding: 11px 12px;
      }

      .assign-list {
        max-height: 54vh;
      }

      .assign-row-main {
        min-height: 44px;
      }

      .assign-edit-btn {
        width: 36px;
        height: 36px;
        opacity: 1;
      }

      .assign-create-cta {
        min-height: 44px;
      }

      .assign-kbd-bar {
        display: none;
      }
    }

    @media (hover: none) {
      .assign-edit-btn {
        opacity: 1;
      }
    }
  `]
})
export class ProjectSelectorComponent extends BaseAngularComponent implements OnInit, AfterViewInit {
  @ViewChild('assignDialogEl') private assignDialogEl?: ElementRef<HTMLElement>;
  @ViewChild('searchInput') private searchInput?: ElementRef<HTMLInputElement>;
  @ViewChild('assignListEl') private assignListEl?: ElementRef<HTMLElement>;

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

  @Input() SelectedProjectId: string | null = null;
  /** @deprecated Use {@link SelectedProjectId}. */
  @Input() set selectedProjectId(value: string | null) {
    this.SelectedProjectId = value;
  }
  /** @deprecated Use {@link SelectedProjectId}. */
  get selectedProjectId(): string | null {
    return this.SelectedProjectId;
  }

  /** Optional conversation name shown in the palette context header strip. */
  @Input() ConversationName: string | null = null;

  @Input() Disabled: boolean = false;
  /** @deprecated Use {@link Disabled}. */
  @Input() set disabled(value: boolean) {
    this.Disabled = value;
  }
  /** @deprecated Use {@link Disabled}. */
  get disabled(): boolean {
    return this.Disabled;
  }

  @Input() ShowStats: boolean = true;
  /** @deprecated Use {@link ShowStats}. */
  @Input() set showStats(value: boolean) {
    this.ShowStats = value;
  }
  /** @deprecated Use {@link ShowStats}. */
  get showStats(): boolean {
    return this.ShowStats;
  }

  @Output() ProjectSelected = new EventEmitter<MJProjectEntity | null>();
  /** @deprecated Use {@link ProjectSelected}. */
  @Output() projectSelected = this.ProjectSelected;

  @Output() ProjectCreated = new EventEmitter<MJProjectEntity>();
  /** @deprecated Use {@link ProjectCreated}. */
  @Output() projectCreated = this.ProjectCreated;

  @Output() ProjectUpdated = new EventEmitter<MJProjectEntity>();
  /** @deprecated Use {@link ProjectUpdated}. */
  @Output() projectUpdated = this.ProjectUpdated;

  @Output() ProjectDeleted = new EventEmitter<string>();
  /** @deprecated Use {@link ProjectDeleted}. */
  @Output() projectDeleted = this.ProjectDeleted;

  /** Emitted when the user dismisses the palette via Esc or the close button. */
  @Output() Closed = new EventEmitter<void>();

  public ProjectsWithStats: ProjectWithStats[] = [];
  /** @deprecated Use {@link ProjectsWithStats}. */
  public get projectsWithStats(): ProjectWithStats[] {
    return this.ProjectsWithStats;
  }
  /** @deprecated Use {@link ProjectsWithStats}. */
  public set projectsWithStats(value: ProjectWithStats[]) {
    this.ProjectsWithStats = value;
    this.rebuildPickerItems(true);
  }

  public SelectedProject: MJProjectEntity | null = null;
  /** @deprecated Use {@link SelectedProject}. */
  public get selectedProject(): MJProjectEntity | null {
    return this.SelectedProject;
  }
  /** @deprecated Use {@link SelectedProject}. */
  public set selectedProject(value: MJProjectEntity | null) {
    this.SelectedProject = value;
  }

  public SearchQuery: string = '';
  public FocusedIndex: number = 0;
  public IsLoading: boolean = false;
  public LoadError: string | null = null;
  public PickerItems: ProjectPickerItem[] = [];
  public PickerRows: PickerRenderRow[] = [];
  public MatchingProjectCount: number = 0;
  public CreateItemIndex: number = -1;
  public CreateCtaLabel: string = 'Create new Project';

  /** ID of the currently keyboard-focused option for `aria-activedescendant`. */
  public get ActiveOptionId(): string | null {
    return this.PickerRows[this.FocusedIndex]?.OptionId ?? null;
  }

  /** True when the current user may edit or delete the selected project. */
  public get CanManageSelectedProject(): boolean {
    return ConversationEngine.Instance.CanManageProject(this.SelectedProject, this.CurrentUser, this.ProviderToUse);
  }

  constructor(
    private dialogService: DialogService,
    private mjDialogService: MJDialogService,
    private viewContainerRef: ViewContainerRef,
    private cdr: ChangeDetectorRef
  ) {
    super();
  }

  ngOnInit(): void {
    this.rebuildPickerItems(true);
    void this.loadProjects();
  }

  ngAfterViewInit(): void {
    setTimeout(() => {
      this.searchInput?.nativeElement?.focus();
    }, 20);
  }

  public RetryLoadProjects(): void {
    void this.loadProjects();
  }

  private async loadProjects(): Promise<void> {
    this.IsLoading = true;
    this.LoadError = null;
    this.cdr.detectChanges();
    try {
      const rv = RunView.FromMetadataProvider(this.ProviderToUse);
      const sharedProjectIds = this.CurrentUser
        ? (ResourcePermissionEngine.Instance?.GetUserAvailableResources?.(
            this.CurrentUser,
            PROJECTS_RESOURCE_TYPE_ID
          ) ?? []).map((p) => p.ResourceRecordID)
        : [];

      // Load visible projects and lightweight ProjectID-only conversation counts in parallel
      // using BuildProjectVisibilityFilter so private projects belonging to other users never leak.
      const [projectsResult, conversationsResult] = await rv.RunViews([
        {
          EntityName: 'MJ: Projects',
          ExtraFilter: `EnvironmentID='${this.EnvironmentId}' AND IsArchived=0`
            + ` AND ${BuildProjectVisibilityFilter(this.CurrentUser?.ID, sharedProjectIds)}`,
          OrderBy: 'Name ASC',
          ResultType: 'entity_object'
        },
        {
          EntityName: 'MJ: Conversations',
          ExtraFilter: `EnvironmentID='${this.EnvironmentId}' AND ProjectID IS NOT NULL`,
          Fields: ['ProjectID'],
          ResultType: 'simple'
        }
      ], this.CurrentUser);

      if (projectsResult?.Success) {
        const projects = (projectsResult.Results as MJProjectEntity[]) || [];
        const conversations = conversationsResult?.Success
          ? ((conversationsResult.Results as Array<{ ProjectID?: string | null }>) || [])
          : [];

        const conversationCounts = this.calculateConversationCounts(conversations);

        this.ProjectsWithStats = projects.map((p) => {
          const projectWithStats = p as ProjectWithStats;
          projectWithStats.conversationCount = conversationCounts.get(NormalizeUUID(p.ID)) || 0;
          return projectWithStats;
        });

        this.SelectedProject = this.SelectedProjectId
          ? this.ProjectsWithStats.find((p) => UUIDsEqual(p.ID, this.SelectedProjectId)) || null
          : null;

        this.rebuildPickerItems(true);
      } else {
        this.LoadError = 'Unable to load projects. Please try again.';
      }
    } catch (error) {
      console.error('Error loading projects:', error);
      this.LoadError = 'Unable to load projects. Please try again.';
    } finally {
      this.IsLoading = false;
      this.cdr.detectChanges();
    }
  }

  private calculateConversationCounts(conversations: Array<{ ProjectID?: string | null }>): Map<string, number> {
    const counts = new Map<string, number>();
    for (const conv of conversations) {
      if (conv.ProjectID) {
        const key = NormalizeUUID(conv.ProjectID);
        counts.set(key, (counts.get(key) || 0) + 1);
      }
    }
    return counts;
  }

  private getSharedPrincipalCount(projectId: string): number {
    const perms = ResourcePermissionEngine.Instance?.GetResourcePermissions?.(
      PROJECTS_RESOURCE_TYPE_ID,
      projectId
    ) ?? [];
    return perms.filter((perm) => perm.Status === 'Approved').length;
  }

  private toProjectSummaries(): ProjectSummaryModel[] {
    const childCounts = new Map<string, number>();
    for (const p of this.ProjectsWithStats) {
      if (p.ParentID) {
        const key = NormalizeUUID(p.ParentID);
        childCounts.set(key, (childCounts.get(key) || 0) + 1);
      }
    }

    return this.ProjectsWithStats.map((p) => {
      const visibility: ProjectVisibilityKind = !p.OwnerUserID
        ? 'Public'
        : (ConversationEngine.Instance?.GetProjectVisibilityTier?.(p) === 'Shared' ? 'Shared' : 'Private');
      return {
        ID: p.ID,
        Name: p.Name || 'Untitled Project',
        Description: p.Description ?? null,
        Color: p.Color ?? null,
        Icon: p.Icon ?? null,
        Visibility: visibility,
        OwnerUserID: p.OwnerUserID ?? null,
        ConversationCount: p.conversationCount ?? 0,
        ChildProjectCount: childCounts.get(NormalizeUUID(p.ID)) ?? 0,
        CanManage: ConversationEngine.Instance?.CanManageProject?.(p, this.CurrentUser, this.ProviderToUse) ?? false,
        IsArchived: Boolean(p.IsArchived),
        SharedPrincipalCount: this.getSharedPrincipalCount(p.ID),
      };
    });
  }

  private rebuildPickerItems(resetInitialFocus: boolean): void {
    const summaries = this.toProjectSummaries();
    this.PickerItems = BuildProjectPickerItems(
      summaries,
      this.SearchQuery,
      this.SelectedProjectId ?? this.SelectedProject?.ID ?? null,
      !this.Disabled
    );
    this.MatchingProjectCount = this.PickerItems.filter((i) => i.Kind === 'project').length;

    let seenFirstProject = false;
    this.PickerRows = this.PickerItems.map((item, idx): PickerRenderRow => {
      const optionId = `assign-opt-${idx}`;
      if (item.Kind === 'remove') {
        return { Kind: 'remove', OptionId: optionId, CurrentProject: item.CurrentProject };
      }
      if (item.Kind === 'project') {
        const isFirst = !seenFirstProject;
        seenFirstProject = true;
        return {
          Kind: 'project',
          OptionId: optionId,
          Project: item.Project,
          IsCurrent: item.IsCurrent,
          IsFirstProject: isFirst,
          Display: {
            ColorClass: this.GetColorClass(item.Project.Color),
            IconClass: this.GetIconClass(item.Project.Icon),
            Visibility: this.GetVisibilityInfo(item.Project),
            CountBreakdown: this.GetCountBreakdown(item.Project),
          },
        };
      }
      return {
        Kind: 'create',
        OptionId: optionId,
        Query: item.Query,
        Label: FormatCreateProjectCta(item.Query, item.IsExactMatch),
      };
    });

    const lastIdx = this.PickerItems.length - 1;
    const lastItem = lastIdx >= 0 ? this.PickerItems[lastIdx] : null;
    if (lastItem && lastItem.Kind === 'create') {
      this.CreateItemIndex = lastIdx;
      this.CreateCtaLabel = FormatCreateProjectCta(lastItem.Query, lastItem.IsExactMatch);
    } else {
      this.CreateItemIndex = -1;
      this.CreateCtaLabel = 'Create new Project';
    }

    this.FocusedIndex = resetInitialFocus
      ? GetInitialPickerFocusIndex(this.PickerItems)
      : ClampPickerFocusIndex(this.FocusedIndex, this.PickerItems.length);
  }

  public OnSearchQueryChange(value: string): void {
    this.SearchQuery = value;
    this.rebuildPickerItems(true);
    this.cdr.detectChanges();
  }

  public OnClearSearch(): void {
    this.SearchQuery = '';
    this.rebuildPickerItems(true);
    this.searchInput?.nativeElement?.focus();
    this.cdr.detectChanges();
  }

  public SetFocusedIndex(index: number): void {
    this.FocusedIndex = index;
  }

  public OnPaletteKeydown(event: KeyboardEvent): void {
    if (event.isComposing) return;

    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      this.OnClose();
      return;
    }

    if (event.key === 'Tab') {
      this.trapFocusOnTab(event);
      return;
    }

    if (this.PickerItems.length === 0) return;

    if (event.key === 'ArrowDown') {
      event.preventDefault();
      this.FocusedIndex = MovePickerFocusIndex(this.FocusedIndex, 1, this.PickerItems.length);
      this.scrollFocusedRowIntoView();
      this.cdr.detectChanges();
      return;
    }

    if (event.key === 'ArrowUp') {
      event.preventDefault();
      this.FocusedIndex = MovePickerFocusIndex(this.FocusedIndex, -1, this.PickerItems.length);
      this.scrollFocusedRowIntoView();
      this.cdr.detectChanges();
      return;
    }

    if (event.key === 'Enter') {
      // Let native Enter activation run when focus is on an interactive button or link
      // (Close, Clear search, Quick-edit pencil, Remove, Create, or Retry).
      const target = event.target as HTMLElement | null;
      if (target && target.closest('button, a')) {
        return;
      }
      event.preventDefault();
      this.ExecuteFocusedItem();
    }
  }

  private trapFocusOnTab(event: KeyboardEvent): void {
    const root = this.assignDialogEl?.nativeElement;
    if (!root) return;
    const focusables = Array.from(
      root.querySelectorAll<HTMLElement>(
        'input:not([disabled]), button:not([disabled]), [tabindex]:not([tabindex="-1"]):not([disabled])'
      )
    );
    if (focusables.length === 0) return;
    const active = document.activeElement as HTMLElement | null;
    const idx = active ? focusables.indexOf(active) : -1;
    if (event.shiftKey) {
      if (idx <= 0) {
        event.preventDefault();
        focusables[focusables.length - 1].focus();
      }
    } else if (idx === -1 || idx >= focusables.length - 1) {
      event.preventDefault();
      focusables[0].focus();
    }
  }

  public ExecuteFocusedItem(): void {
    const item = this.PickerItems[this.FocusedIndex];
    if (!item || this.Disabled) return;

    if (item.Kind === 'remove') {
      this.OnSelectProject(null);
    } else if (item.Kind === 'project') {
      this.OnSelectProjectById(item.Project.ID);
    } else if (item.Kind === 'create') {
      this.OnCreateProject(item.Query);
    }
  }

  private scrollFocusedRowIntoView(): void {
    const container = this.assignListEl?.nativeElement;
    if (!container) return;
    const el = container.querySelector(`[data-assign-idx="${this.FocusedIndex}"]`) as HTMLElement | null;
    el?.scrollIntoView?.({ block: 'nearest' });
  }

  public TrackPickerRow(index: number, item: PickerRenderRow): string {
    if (item.Kind === 'remove') return `remove-${item.CurrentProject.ID}`;
    if (item.Kind === 'project') return `project-${item.Project.ID}`;
    return `create-${index}`;
  }

  public TrackPickerItem(index: number, item: ProjectPickerItem): string {
    if (item.Kind === 'remove') return `remove-${item.CurrentProject.ID}`;
    if (item.Kind === 'project') return `project-${item.Project.ID}`;
    return `create-${index}`;
  }

  public IsFirstProjectItem(index: number): boolean {
    for (let i = 0; i < index; i++) {
      if (this.PickerItems[i]?.Kind === 'project') return false;
    }
    return this.PickerItems[index]?.Kind === 'project';
  }

  public GetColorClass(rawColor: string | null): string {
    return GetProjectColorClass(rawColor);
  }

  public GetIconClass(rawIcon: string | null): string {
    return NormalizeProjectIcon(rawIcon, 'fa-folder');
  }

  public GetVisibilityInfo(project: ProjectSummaryModel): VisibilityDisplayInfo {
    return FormatVisibilitySummary(project.Visibility, project.SharedPrincipalCount);
  }

  public GetCountBreakdown(project: ProjectSummaryModel): string {
    return FormatProjectCountBreakdown(project.ConversationCount, project.ChildProjectCount);
  }

  public OnClose(): void {
    this.Closed.emit();
  }

  public OnSelectProject(project: MJProjectEntity | null): void {
    this.SelectedProject = project;
    this.SelectedProjectId = project?.ID ?? null;
    this.ProjectSelected.emit(project);
  }

  public OnSelectProjectById(projectId: string): void {
    const project = this.ProjectsWithStats.find((p) => UUIDsEqual(p.ID, projectId)) || null;
    this.OnSelectProject(project);
  }

  OnProjectChange(project: MJProjectEntity | null): void {
    this.OnSelectProject(project);
  }

  /** @deprecated Use {@link OnProjectChange}. */
  onProjectChange(project: MJProjectEntity | null): void {
    return this.OnProjectChange(project);
  }

  OnProjectSelectChange(projectId: string): void {
    this.OnSelectProjectById(projectId);
  }

  /** @deprecated Use {@link OnProjectSelectChange}. */
  onProjectSelectChange(projectId: string): void {
    return this.OnProjectSelectChange(projectId);
  }

  OnCreateProject(prefillName: string = ''): void {
    const dialogRef = this.mjDialogService.open({
      content: ProjectFormModalComponent,
      width: 580,
      minWidth: 400
    });

    const modalInstance = dialogRef.Content!.instance as unknown as ProjectFormModalComponent;
    modalInstance.DialogRef = dialogRef;
    modalInstance.EnvironmentId = this.EnvironmentId;
    modalInstance.CurrentUser = this.CurrentUser;
    modalInstance.Provider = this.Provider;
    modalInstance.InitialName = prefillName;
    modalInstance.AssignOnSave = true;

    modalInstance.ProjectSaved.subscribe(async (project: MJProjectEntity) => {
      this.ProjectCreated.emit(project);
      await this.loadProjects();
      this.OnSelectProject(project);
    });
  }

  /** @deprecated Use {@link OnCreateProject}. */
  onCreateProject(): void {
    return this.OnCreateProject();
  }

  public OnQuickEditProject(projectId: string, event: Event): void {
    event.stopPropagation();
    const project = this.ProjectsWithStats.find((p) => UUIDsEqual(p.ID, projectId)) || null;
    if (!project) return;
    this.openEditModal(project);
  }

  OnEditProject(): void {
    if (!this.SelectedProject) return;
    this.openEditModal(this.SelectedProject);
  }

  private openEditModal(target: MJProjectEntity): void {
    const dialogRef = this.mjDialogService.open({
      content: ProjectFormModalComponent,
      width: 580,
      minWidth: 400
    });

    const modalInstance = dialogRef.Content!.instance as unknown as ProjectFormModalComponent;
    modalInstance.DialogRef = dialogRef;
    modalInstance.Project = target;
    modalInstance.EnvironmentId = this.EnvironmentId;
    modalInstance.CurrentUser = this.CurrentUser;
    modalInstance.Provider = this.Provider;

    modalInstance.ProjectSaved.subscribe(async (project: MJProjectEntity) => {
      this.ProjectUpdated.emit(project);
      await this.loadProjects();
      if (this.SelectedProjectId && UUIDsEqual(this.SelectedProjectId, project.ID)) {
        this.SelectedProject = project;
      }
      this.cdr.detectChanges();
    });

    modalInstance.ProjectDeleted.subscribe(async (deletedId: string) => {
      this.ProjectDeleted.emit(deletedId);
      await this.loadProjects();
      if (this.SelectedProjectId && UUIDsEqual(this.SelectedProjectId, deletedId)) {
        this.OnSelectProject(null);
      }
      this.cdr.detectChanges();
    });
  }

  /** @deprecated Use {@link OnEditProject}. */
  onEditProject(): void {
    return this.OnEditProject();
  }

  async OnDeleteProject(): Promise<void> {
    if (!this.SelectedProject) return;

    const projectName = this.SelectedProject.Name;
    const projectId = this.SelectedProject.ID;
    const conversationCount = (this.SelectedProject as ProjectWithStats).conversationCount || 0;

    let message = `Are you sure you want to delete the project "${projectName}"?`;
    if (conversationCount > 0) {
      message += `\n\nThis project has ${conversationCount} conversation(s). The conversations will not be deleted, but will be unassigned from this project.`;
    }

    const confirmed = await this.dialogService.confirm({
      title: 'Delete Project',
      message,
      okText: 'Delete Project',
      cancelText: 'Cancel',
      dangerous: true
    });

    if (!confirmed) return;

    try {
      await ConversationEngine.Instance.DeleteProject(projectId, this.CurrentUser);
      this.ProjectDeleted.emit(projectId);
      await this.loadProjects();
      this.OnSelectProject(null);
    } catch (error) {
      console.error('Error deleting project:', error);
      await this.dialogService.alert(
        'Error',
        error instanceof Error ? error.message : 'Failed to delete project. Please try again.'
      );
    }
  }

  /** @deprecated Use {@link OnDeleteProject}. */
  async onDeleteProject(): Promise<void> {
    return this.OnDeleteProject();
  }
}
