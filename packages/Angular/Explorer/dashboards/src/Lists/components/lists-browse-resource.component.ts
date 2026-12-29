import { ChangeDetectionStrategy, Component, EventEmitter, Input, Output, ViewEncapsulation, ChangeDetectorRef, OnDestroy, ElementRef, HostListener } from '@angular/core';
import { RegisterClass , UUIDsEqual, MJGlobal, IndexByUUID } from '@memberjunction/global';
import { BaseResourceComponent, FlushPendingUserJsonSetting, ReadUserJsonSetting, WriteUserJsonSettingDebounced } from '@memberjunction/ng-shared';
import { ResourceData, MJListCategoryEntity } from '@memberjunction/core-entities';
import { MJListEntity, MJListEntityExtended, MJUserFavoriteEntity, UserInfoEngine } from '@memberjunction/core-entities';
import { BaseEntity, BaseEntityEvent, IMetadataProvider, Metadata, RunView } from '@memberjunction/core';
import { Subject } from 'rxjs';
import { takeUntil } from 'rxjs/operators';
import { TabService } from '@memberjunction/ng-base-application';
import { MJNotificationService } from '@memberjunction/ng-notifications';
import { ListSharingService, ListSharingSummary, ListShareDialogConfig, ListShareDialogResult, ListRefreshService } from '@memberjunction/ng-list-management';
import type { ListRefreshSummary } from '@memberjunction/ng-list-management';
import { CapabilitiesForLevel, type ListCapabilities, type SharePermissionLevel } from '@memberjunction/lists-base';
import { FilterFieldConfig } from '@memberjunction/ng-ui-components';
import { validateEnumParam, validateStringParam } from '../../shared/agent-tool-validation';
import { CreateListsClient, DuplicateListNotice } from '../../shared/lists-client';
import { buildListBrowseAgentContext, resolveNamedRecord, buildNotFoundError } from '../lists-agent-context';
import {
  AttentionMessage,
  CountRefreshFilters,
  MatchesRefreshFilter,
  NeedsAttention,
  RefreshFilterCounts,
  RefreshStatusLabel,
  RefreshStatusTone,
  SourceLabel,
  type ListRefreshFilter,
} from '../lists-refresh-status';
interface BrowseListItem {
  list: MJListEntity;
  itemCount: number;
  entityName: string;
  ownerName: string;
  isOwner: boolean;
  sharingInfo?: ListSharingSummary;
  /** Set for a list linked to a source view or query, once loaded. */
  refreshSummary?: ListRefreshSummary;
}

interface CategoryNode {
  category: MJListCategoryEntity | null;
  lists: BrowseListItem[];
  children: CategoryNode[];
  isExpanded: boolean;
}

type ViewMode = 'table' | 'card' | 'hierarchy';

@RegisterClass(BaseResourceComponent, 'ListsBrowseResource')
@Component({
  standalone: false,
  selector: 'mj-lists-browse-resource',
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @if (EmbeddedInHub) {
      <div class="lists-browse-embedded" data-testid="lists-browse-embedded">
        <mj-page-header-interior data-mj-tour-anchor="lists.browse.header" Title="All Lists" [Subtitle]="BrowseSubtitle">
          <div meta>
            <mj-stat-badge
              [Count]="filteredLists.length"
              [Total]="allLists.length"
              Label="lists">
            </mj-stat-badge>
          </div>
          <div actions>
            <mj-refresh-button [Loading]="isLoading" (Clicked)="loadData()"></mj-refresh-button>
            <button mjButton type="button" variant="primary" size="sm" data-mj-tour-anchor="lists.browse.new-list" (click)="CreateNewList()">
              <i class="fa-solid fa-plus" aria-hidden="true"></i>
              <span class="action-btn-label">New List</span>
            </button>
          </div>
          <div toolbar data-mj-tour-anchor="lists.browse.toolbar">
            <mj-page-search
              Placeholder="Search lists..."
              [Value]="searchTerm"
              (ValueChange)="onSearchChange($event)">
            </mj-page-search>
            <mj-filter-popover
              Label="Filters"
              Icon="fa-solid fa-filter"
              [ActiveCount]="TotalActiveFilterCount"
              [ShowClearAll]="TotalActiveFilterCount > 0"
              (ClearAllRequested)="clearAllAppliedFilters()">
              <mj-filter-panel
                [Fields]="listFilterFields"
                [Values]="listFilterValues"
                (ValuesChange)="onFilterValuesChange($event)"
                (Reset)="resetPopoverFilters()">
              </mj-filter-panel>
            </mj-filter-popover>
            <mj-view-toggle
              [Options]="listViewOptions"
              [ActiveKey]="viewMode"
              (KeyChange)="OnViewModeToggleChange($event)">
            </mj-view-toggle>
          </div>
        </mj-page-header-interior>
        <div class="lists-browse-embedded__body">
          <ng-container *ngTemplateOutlet="browseBodyContent"></ng-container>
        </div>
        <ng-container *ngTemplateOutlet="browseModals"></ng-container>
      </div>
    } @else {
      <mj-page-layout>
        <mj-page-header data-mj-tour-anchor="lists.browse.header" Title="Lists" Icon="fa-solid fa-list-check" [Subtitle]="BrowseSubtitle">
          <!-- X-of-Y filtered count earns its meta spot per chrome conventions §2. -->
          <div meta>
            <mj-stat-badge
              [Count]="filteredLists.length"
              [Total]="allLists.length"
              Label="lists">
            </mj-stat-badge>
          </div>
          <div actions>
            <mj-refresh-button [Loading]="isLoading" (Clicked)="loadData()"></mj-refresh-button>
            <!-- Single primary CTA; all filters live behind the Filter button in
                 the control bar below (concise chrome). -->
            <button mjButton type="button" variant="primary" size="sm" data-mj-tour-anchor="lists.browse.new-list" (click)="CreateNewList()">
              <i class="fa-solid fa-plus" aria-hidden="true"></i>
              <span class="action-btn-label">New List</span>
            </button>
          </div>
          <div toolbar data-mj-tour-anchor="lists.browse.toolbar">
            <!-- Control bar: search · Filter · view. Owner, Entity and Favorites
                 all live behind the one Filter button; applied filters (including
                 tags) show as removable chips below. On mobile the popover docks
                 as a bottom sheet and the Filter button is icon-only. -->
            <mj-page-search
              Placeholder="Search lists..."
              [Value]="searchTerm"
              (ValueChange)="onSearchChange($event)">
            </mj-page-search>
            <mj-filter-popover
              Label="Filters"
              Icon="fa-solid fa-filter"
              [ActiveCount]="TotalActiveFilterCount"
              [ShowClearAll]="TotalActiveFilterCount > 0"
              (ClearAllRequested)="clearAllAppliedFilters()">
              <mj-filter-panel
                [Fields]="listFilterFields"
                [Values]="listFilterValues"
                (ValuesChange)="onFilterValuesChange($event)"
                (Reset)="resetPopoverFilters()">
              </mj-filter-panel>
            </mj-filter-popover>
            <mj-view-toggle
              [Options]="listViewOptions"
              [ActiveKey]="viewMode"
              (KeyChange)="OnViewModeToggleChange($event)">
            </mj-view-toggle>
          </div>
        </mj-page-header>

        <mj-page-body>
          <ng-container *ngTemplateOutlet="browseBodyContent"></ng-container>
        </mj-page-body>

        <ng-container *ngTemplateOutlet="browseModals"></ng-container>
      </mj-page-layout>
    }

    <ng-template #browseBodyContent>

      <!-- Loading State -->
      @if (isLoading) {
        <div class="loading-container">
          <mj-loading text="Loading lists..." size="medium"></mj-loading>
        </div>
      }

      <!-- Empty State - No Lists -->
      @if (!isLoading && allLists.length === 0) {
        <mj-empty-state Size="large"
          Icon="fa-solid fa-list-check"
          Title="No Lists Yet"
          Message="Lists help you organize and track groups of records across your data."
          ActionText="Create Your First List"
          ActionIcon="fa-solid fa-plus"
          (Action)="createNewList()">
          <div class="empty-state-features">
            <div class="feature-item">
              <i class="fa-solid fa-check-circle"></i>
              <span>Group records from any entity</span>
            </div>
            <div class="feature-item">
              <i class="fa-solid fa-check-circle"></i>
              <span>Organize with categories</span>
            </div>
            <div class="feature-item">
              <i class="fa-solid fa-check-circle"></i>
              <span>Quick access from any view</span>
            </div>
          </div>
        </mj-empty-state>
      }

      <!-- Empty State - No Results -->
      @if (!isLoading && allLists.length > 0 && filteredLists.length === 0) {
        <mj-empty-state Variant="no-results"
          Icon="fa-solid fa-filter-circle-xmark"
          Title="No Results Found"
          Message="No lists match your current filters. Try adjusting your search or filters."
          ActionText="Reset filters"
          ActionIcon="fa-solid fa-rotate-left"
          (Action)="clearFilters()" />
      }
    
      <!-- Self-updating lists that need the owner's attention -->
      @if (!isLoading && AttentionItems.length > 0) {
        <div class="refresh-attention">
          <mj-alert Variant="warning"
            [Title]="AttentionItems.length + (AttentionItems.length === 1 ? ' list needs' : ' lists need') + ' your attention'">
            <ul class="refresh-attention__list">
              @for (item of AttentionItems; track item.list.ID) {
                <li>
                  <button type="button" class="refresh-attention__name" (click)="openList(item)">{{item.list.Name}}</button>:
                  {{AttentionText(item)}}
                </li>
              }
            </ul>
            <div class="refresh-attention__actions">
              <button mjButton variant="secondary" size="sm" (click)="OpenRefreshesPage()">
                <i class="fa-solid fa-rotate"></i> Review in Refreshes
              </button>
              <button mjButton variant="flat" size="sm" (click)="ShowAttentionLists()">Show only these</button>
            </div>
          </mj-alert>
        </div>
      }

      <!-- Results Content -->
      @if (!isLoading && filteredLists.length > 0) {
        <div class="browse-content">
          <div class="results-header">
            <span class="result-count">{{filteredLists.length}} list{{filteredLists.length !== 1 ? 's' : ''}}</span>
            <div class="sort-options">
              <label>Sort:</label>
              <mj-dropdown
                class="browse-sort-dropdown"
                AriaLabel="Sort lists"
                [Data]="SortOptions"
                TextField="name"
                ValueField="value"
                [ValuePrimitive]="true"
                [ngModel]="SelectedSort"
                (ValueChange)="OnSortDropdownChange($event)">
              </mj-dropdown>
            </div>
          </div>
          <!-- Table View -->
          @if (viewMode === 'table') {
            <div class="lists-table">
              <table role="grid" aria-label="Lists table">
                <thead>
                  <tr>
                    <th class="col-name" scope="col">Name</th>
                    <th class="col-entity" scope="col">Entity</th>
                    <th class="col-items" scope="col">Items</th>
                    <th class="col-sharing" scope="col">Shared</th>
                    <th class="col-owner" scope="col">Owner</th>
                    <th class="col-updated" scope="col">Updated</th>
                    <th class="col-actions" scope="col"><span class="sr-only">Actions</span></th>
                  </tr>
                </thead>
                <tbody>
                  @for (item of filteredLists; track item) {
                    <tr
                      (click)="openList(item)"
                      (keydown.enter)="openList(item)"
                      class="list-row"
                      tabindex="0"
                      role="row">
                      <td class="col-name" role="gridcell">
                        <div class="name-cell">
                          <div class="list-icon" [style.background-color]="getEntityColor(item.entityName)" aria-hidden="true">
                            <i [class]="getEntityIcon(item.entityName)"></i>
                          </div>
                          <div class="name-content">
                            <span class="list-name">{{item.list.Name}}</span>
                            @if (item.list.Description) {
                              <span class="list-desc">{{item.list.Description}}</span>
                            }
                            @if (IsSelfUpdating(item)) {
                              <span class="refresh-line">
                                <span [class]="'refresh-pill refresh-pill--' + RefreshTone(item)">{{RefreshLabel(item)}}</span>
                                <span class="refresh-source">{{RefreshSource(item)}}</span>
                              </span>
                            }
                          </div>
                        </div>
                      </td>
                      <td class="col-entity" role="gridcell">
                        <span class="entity-badge">{{item.entityName}}</span>
                      </td>
                      <td class="col-items" role="gridcell">{{item.itemCount}}</td>
                      <td class="col-sharing" role="gridcell">
                        @if (item.sharingInfo; as sharing) {
                          @if (sharing.totalShares > 0) {
                            <span class="sharing-indicator">
                              <i class="fa-solid fa-share-nodes"></i>
                              <span class="share-count">{{sharing.totalShares}}</span>
                            </span>
                          }
                          @if (sharing.totalShares === 0) {
                            <span class="sharing-private">
                              <i class="fa-solid fa-lock"></i>
                            </span>
                          }
                        }
                        @if (!item.sharingInfo) {
                          <span class="sharing-private">
                            <i class="fa-solid fa-lock"></i>
                          </span>
                        }
                      </td>
                      <td class="col-owner" role="gridcell">
                        <span class="owner-name" [class.is-me]="item.isOwner">
                          {{item.isOwner ? 'You' : item.ownerName}}
                        </span>
                      </td>
                      <td class="col-updated" role="gridcell">{{formatDate(item.list.__mj_UpdatedAt)}}</td>
                      <td class="col-actions" role="gridcell">
                        <button mjButton
                          variant="flat"
                          size="sm"
                          (click)="openListMenu($event, item)"
                          title="More options">
                          <i class="fa-solid fa-ellipsis-v" aria-hidden="true"></i>
                        </button>
                      </td>
                    </tr>
                  }
                </tbody>
              </table>
            </div>
          }
          <!-- Card View -->
          @if (viewMode === 'card') {
            <div class="lists-grid" role="list" aria-label="Lists">
              @for (item of filteredLists; track item) {
                <div
                  class="list-card"
                  (click)="openList(item)"
                  (keydown.enter)="openList(item)"
                  tabindex="0"
                  role="listitem">
                  <div class="card-header">
                    <div class="card-icon" [style.background-color]="getEntityColor(item.entityName)" aria-hidden="true">
                      <i [class]="getEntityIcon(item.entityName)"></i>
                    </div>
                    <button
                      class="favorite-btn"
                      [class.favorite-btn--active]="isFavorite(item.list.ID)"
                      (click)="toggleFavorite($event, item)"
                      [title]="isFavorite(item.list.ID) ? 'Remove from favorites' : 'Add to favorites'">
                      <i [class]="isFavorite(item.list.ID) ? 'fa-solid fa-star' : 'fa-regular fa-star'"></i>
                    </button>
                    <div class="card-menu">
                      <button class="menu-btn" (click)="openListMenu($event, item)">
                        <i class="fa-solid fa-ellipsis-v" aria-hidden="true"></i>
                      </button>
                    </div>
                  </div>
                  <div class="card-body">
                    <h3 class="card-title">{{item.list.Name}}</h3>
                    @if (item.list.Description) {
                      <p class="card-description">{{item.list.Description}}</p>
                    }
                    <div class="card-meta">
                      <span class="meta-item">
                        <i class="fa-solid fa-database"></i>
                        {{item.entityName}}
                      </span>
                      <span class="meta-item">
                        <i class="fa-solid fa-hashtag"></i>
                        {{item.itemCount}} item{{item.itemCount !== 1 ? 's' : ''}}
                      </span>
                    </div>
                    @if (IsSelfUpdating(item)) {
                      <div class="refresh-line refresh-line--card">
                        <span [class]="'refresh-pill refresh-pill--' + RefreshTone(item)">{{RefreshLabel(item)}}</span>
                        <span class="refresh-source">{{RefreshSource(item)}}</span>
                      </div>
                    }
                    <!-- Tag chips (Phase 4). Read-only on cards; click adds the
                         tag to the filter row above. We stop propagation on
                         the wrapper so clicks on chips don't also fire the
                         card's openList handler. -->
                    <div class="card-tags" (click)="$event.stopPropagation()">
                      <mj-tag-chips
                        [Provider]="Provider"
                        EntityName="MJ: Lists"
                        [RecordID]="item.list.ID"
                        [Editable]="false"
                        [MaxDisplay]="3"
                        (TagClicked)="onCardTagClicked($event)">
                      </mj-tag-chips>
                    </div>
                  </div>
                  <div class="card-footer">
                    <span class="owner-tag" [class.is-me]="item.isOwner">
                      <i class="fa-solid fa-user"></i>
                      {{item.isOwner ? 'You' : item.ownerName}}
                    </span>
                    <div class="card-footer-right">
                      @if (item.sharingInfo; as sharing) {
                        @if (sharing.totalShares > 0) {
                          <span class="sharing-badge" [title]="'Shared with ' + sharing.totalShares + ' user(s)/role(s)'">
                            <i class="fa-solid fa-share-nodes"></i>
                          </span>
                        }
                      }
                      <span class="date-info">{{formatDate(item.list.__mj_UpdatedAt)}}</span>
                    </div>
                  </div>
                </div>
              }
            </div>
          }
          <!-- Hierarchy View -->
          @if (viewMode === 'hierarchy') {
            <div class="category-tree">
              @for (node of categoryTree; track node) {
                <ng-container *ngTemplateOutlet="categoryNodeTemplate; context: { node: node, depth: 0 }"></ng-container>
              }
            </div>
          }
        </div>
      }
    
      <!-- Category Node Template -->
      <ng-template #categoryNodeTemplate let-node="node" let-depth="depth">
        <div class="category-section" [style.margin-left.px]="depth * 20">
          <!-- Category Header -->
          @if (node.category) {
            <div
              class="category-header"
              (click)="toggleCategory(node)">
              <i [class]="node.isExpanded ? 'fa-solid fa-chevron-down' : 'fa-solid fa-chevron-right'"></i>
              <i class="fa-solid fa-folder" [class.fa-folder-open]="node.isExpanded"></i>
              <span class="category-name">{{node.category.Name}}</span>
              <span class="category-count">{{getListCountInCategory(node)}}</span>
            </div>
          }
    
          <!-- Uncategorized Header -->
          @if (!node.category && node.lists.length > 0) {
            <div
              class="category-header uncategorized"
              (click)="toggleCategory(node)">
              <i [class]="node.isExpanded ? 'fa-solid fa-chevron-down' : 'fa-solid fa-chevron-right'"></i>
              <i class="fa-solid fa-inbox"></i>
              <span class="category-name">Uncategorized</span>
              <span class="category-count">{{node.lists.length}}</span>
            </div>
          }
    
          <!-- Lists in this category -->
          @if (node.isExpanded) {
            <div class="category-lists" role="list">
              @for (item of node.lists; track item) {
                <div
                  class="list-row hierarchy-row"
                  (click)="openList(item)"
                  (keydown.enter)="openList(item)"
                  tabindex="0"
                  role="listitem">
                  <div class="list-icon" [style.background-color]="getEntityColor(item.entityName)" aria-hidden="true">
                    <i [class]="getEntityIcon(item.entityName)"></i>
                  </div>
                  <div class="list-info">
                    <span class="list-name">{{item.list.Name}}</span>
                    <span class="list-meta">
                      {{item.entityName}} &middot; {{item.itemCount}} items
                      @if (!item.isOwner) {
                        <span> &middot; {{item.ownerName}}</span>
                      }
                      @if (IsSelfUpdating(item)) {
                        <span> &middot; </span>
                        <span [class]="'refresh-pill refresh-pill--' + RefreshTone(item)">{{RefreshLabel(item)}}</span>
                      }
                    </span>
                  </div>
                  <div class="list-actions">
                    <button mjButton variant="flat" size="sm" (click)="openListMenu($event, item)">
                      <i class="fa-solid fa-ellipsis-v" aria-hidden="true"></i>
                    </button>
                  </div>
                </div>
              }
            </div>
          }
    
          <!-- Child categories -->
          @if (node.isExpanded) {
            @for (child of node.children; track child) {
              <ng-container *ngTemplateOutlet="categoryNodeTemplate; context: { node: child, depth: depth + 1 }"></ng-container>
            }
          }
        </div>
      </ng-template>
    
      <!-- Context Menu (Phase 2.8 viewer-perspective gating).
           Items shown depend on contextItemCapabilities, resolved lazily
           on menu open. Viewers (no Edit/Share/Delete) still see
           Duplicate. Server-side enforcement remains source of truth;
           hiding is just UX so users don't see buttons that would fail. -->
      @if (showContextMenu) {
        <div class="context-menu-overlay" (click)="closeContextMenu()"></div>
      }
      @if (showContextMenu) {
        <div class="context-menu" [style.top.px]="contextMenuY" [style.left.px]="contextMenuX">
          @if (contextItemCapabilities.CanEdit) {
            <button class="menu-item" (click)="editList()">
              <i class="fa-solid fa-pen"></i>
              Edit
            </button>
          }
          @if (contextItemCapabilities.CanShare) {
            <button class="menu-item" (click)="openShareDialog()">
              <i class="fa-solid fa-share-nodes"></i>
              Share
            </button>
          }
          <button class="menu-item" (click)="duplicateList()">
            <i class="fa-solid fa-copy"></i>
            Duplicate
          </button>
          @if (CanDeleteContextItem) {
            <div class="menu-divider"></div>
            <button class="menu-item danger" (click)="confirmDeleteList()">
              <i class="fa-solid fa-trash"></i>
              Delete
            </button>
          }
          @if (!contextItemCapabilities.CanEdit && !contextItemCapabilities.CanShare && !CanDeleteContextItem) {
            <div class="menu-viewer-hint">
              <i class="fa-solid fa-eye"></i>
              Viewer access — read only
            </div>
          }
        </div>
      }
    </ng-template>

    <ng-template #browseModals>

      <!-- Modals/overlays live outside mj-page-body so its stacking context
           doesn't trap them. Position:fixed overlays would otherwise render
           behind a sibling overlay div, which silently closes the dialog on
           any click. -->
      <!-- Create/Edit Dialog -->
      @if (showCreateDialog) {
        <div class="modal-overlay" (click)="closeCreateDialog()"></div>
      }
      @if (showCreateDialog) {
        <div class="modal-dialog">
          <div class="modal-header">
            <h3>{{editingList ? 'Edit List' : 'Create New List'}}</h3>
            <button class="modal-close" (click)="closeCreateDialog()">
              <i class="fa-solid fa-times"></i>
            </button>
          </div>
          <div class="modal-body">
            <div class="form-group">
              <label>Name *</label>
              <input
                type="text"
                [(ngModel)]="newListName"
                placeholder="Enter list name"
                class="form-input" />
            </div>
            <div class="form-group">
              <label>Description</label>
              <textarea
                [(ngModel)]="newListDescription"
                placeholder="Optional description"
                class="form-input"
              rows="3"></textarea>
            </div>
            @if (!editingList) {
              <div class="form-group">
                <label>Entity *</label>
                <div class="custom-select-wrapper">
                  <input
                    #entityInput
                    type="text"
                    [(ngModel)]="entitySearchTerm"
                    (ngModelChange)="filterEntities($event)"
                    (focus)="openEntityDropdown(entityInput)"
                    placeholder="Search and select an entity"
                    class="form-input" />
                </div>
              </div>
            }
            @if (editingList) {
              <div class="form-group">
                <label>Entity</label>
                <input type="text" [value]="entitySearchTerm" class="form-input" disabled />
              </div>
            }
            <div class="form-group">
              <label>Category</label>
              <select [(ngModel)]="selectedCategoryId" class="form-input">
                <option [ngValue]="null">No category</option>
                @for (cat of flatCategories; track cat) {
                  <option [ngValue]="cat.ID">{{cat.displayName}}</option>
                }
              </select>
            </div>
          </div>
          <div class="modal-footer">
            <button
              mjButton
              type="button"
              variant="primary"
              size="sm"
              (click)="SaveList()"
              [disabled]="!NewListName || (!EditingList && !SelectedEntityId) || IsSaving">
              @if (IsSaving) {
                <i class="fa-solid fa-spinner fa-spin" aria-hidden="true"></i>
              }
              {{IsSaving ? 'Saving...' : (EditingList ? 'Save' : 'Create')}}
            </button>
            <button mjButton type="button" variant="outline" size="sm" (click)="CloseCreateDialog()" [disabled]="IsSaving">Cancel</button>
          </div>
        </div>
      }
    
      <!-- Delete Confirmation Dialog -->
      @if (showDeleteConfirm) {
        <div class="modal-overlay" (click)="cancelDelete()"></div>
      }
      @if (showDeleteConfirm) {
        <div class="modal-dialog confirm-dialog">
          <div class="modal-header">
            <h3>Delete List</h3>
            <button class="modal-close" (click)="cancelDelete()">
              <i class="fa-solid fa-times"></i>
            </button>
          </div>
          <div class="modal-body">
            <p>Are you sure you want to delete "<strong>{{deleteListName}}</strong>"?</p>
            <p class="warning-text">This will also remove all items in the list.</p>
          </div>
          <div class="modal-footer">
            <button mjButton type="button" variant="danger" size="sm" (click)="DeleteList()" [disabled]="IsDeleting">
              @if (IsDeleting) {
                <i class="fa-solid fa-spinner fa-spin" aria-hidden="true"></i>
              }
              {{IsDeleting ? 'Deleting...' : 'Delete'}}
            </button>
            <button mjButton type="button" variant="outline" size="sm" (click)="CancelDelete()" [disabled]="IsDeleting">Cancel</button>
          </div>
        </div>
      }
    
      <!-- Share Dialog -->
      @if (shareDialogConfig) {
        <mj-list-share-dialog
          [config]="shareDialogConfig"
          [visible]="showShareDialog"
          (complete)="onShareComplete($event)"
          (cancel)="onShareCancel()"
          (manageInvitations)="onManageInvitations()"
          (viewAuditLog)="onViewAuditLog()">
        </mj-list-share-dialog>
      }

      <!-- Invitations Dialog (mockup 16) -->
      @if (showInvitationsDialog && activeShareListId) {
        <mj-dialog
          [Visible]="true"
          [Title]="'Invitations — ' + (activeShareListName ?? 'List')"
          (Close)="closeInvitationsDialog()"
          [MinWidth]="640"
          [Width]="900"
          [Height]="640">
          <div class="dialog-content">
            <mj-list-invitations
              [Provider]="ProviderToUse"
              [ListID]="activeShareListId"
              [ListName]="activeShareListName">
            </mj-list-invitations>
          </div>
          <mj-dialog-actions>
            <button mjButton (click)="closeInvitationsDialog()" variant="outline">Close</button>
          </mj-dialog-actions>
        </mj-dialog>
      }

      <!-- Audit Log Dialog (mockup 18) -->
      @if (showAuditLogDialog && activeShareListId) {
        <mj-dialog
          [Visible]="true"
          [Title]="'Audit Log — ' + (activeShareListName ?? 'List')"
          (Close)="closeAuditLogDialog()"
          [MinWidth]="720"
          [Width]="980"
          [Height]="680">
          <div class="dialog-content">
            <mj-list-audit-log
              [Provider]="ProviderToUse"
              [ListID]="activeShareListId">
            </mj-list-audit-log>
          </div>
          <mj-dialog-actions>
            <button mjButton (click)="closeAuditLogDialog()" variant="outline">Close</button>
          </mj-dialog-actions>
        </mj-dialog>
      }
    
      <!-- Entity Dropdown Portal -->
      @if (showEntityDropdown && !editingList) {
        <div
          class="entity-dropdown-portal"
          [style.top.px]="entityDropdownPosition.top"
          [style.left.px]="entityDropdownPosition.left"
          [style.width.px]="entityDropdownPosition.width"
          [class.dropdown-above]="entityDropdownPosition.openAbove">
          <div class="entity-dropdown-content" [class.open-above]="entityDropdownPosition.openAbove">
            @for (entity of filteredEntitiesList; track entity) {
              <div
                class="dropdown-item"
                (mousedown)="selectEntity(entity); $event.preventDefault()">
                {{entity.DisplayName}}
              </div>
            }
            @if (filteredEntitiesList.length === 0) {
              <div class="dropdown-empty">
                No entities found
              </div>
            }
          </div>
        </div>
      }
    </ng-template>
    `,
  styles: [`
    /* Self-updating lists: attention banner and refresh status pills */
    .refresh-attention {
      margin-bottom: 16px;
    }
    .refresh-attention__list {
      margin: 6px 0 10px;
      padding-left: 18px;
      font-size: 13px;
    }
    .refresh-attention__list li + li {
      margin-top: 4px;
    }
    .refresh-attention__name {
      padding: 0;
      border: none;
      background: none;
      font: inherit;
      font-weight: 600;
      color: var(--mj-text-link);
      cursor: pointer;
    }
    .refresh-attention__name:hover {
      text-decoration: underline;
    }
    .refresh-attention__actions {
      display: flex;
      flex-wrap: wrap;
      gap: 8px;
    }
    .refresh-line {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      gap: 6px;
      margin-top: 4px;
      min-width: 0;
    }
    .refresh-line--card {
      margin-top: 8px;
    }
    .refresh-source {
      font-size: 12px;
      color: var(--mj-text-muted);
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
      min-width: 0;
    }
    .refresh-pill {
      display: inline-block;
      padding: 1px 8px;
      border-radius: 10px;
      border: 1px solid var(--mj-border-default);
      background: var(--mj-bg-surface-card);
      color: var(--mj-text-secondary);
      font-size: 11px;
      font-weight: 600;
      white-space: nowrap;
    }
    .refresh-pill--success {
      color: var(--mj-status-success-text);
      background: var(--mj-status-success-bg);
      border-color: var(--mj-status-success-border);
    }
    .refresh-pill--warning {
      color: var(--mj-status-warning-text);
      background: var(--mj-status-warning-bg);
      border-color: var(--mj-status-warning-border);
    }
    .refresh-pill--danger {
      color: var(--mj-status-error-text);
      background: var(--mj-status-error-bg);
      border-color: var(--mj-status-error-border);
    }

    :host {
      display: flex;
      flex-direction: column;
      width: 100%;
      height: 100%;
      min-height: 0;
    }

    .lists-browse-embedded {
      display: flex;
      flex-direction: column;
      flex: 1;
      height: 100%;
      min-height: 0;
      overflow: hidden;
      background: var(--mj-bg-page);
    }

    .lists-browse-embedded__body {
      flex: 1;
      min-height: 0;
      overflow-y: auto;
      padding: 0 var(--mj-space-4) var(--mj-space-4);
    }

    .lists-browse-embedded .browse-content {
      padding: 0;
      overflow: visible;
    }

    .browse-sort-dropdown {
      min-width: 168px;
    }

    /* Control bar: on mobile search grows so the icon-only Filter + view toggle
       stay on one line. On desktop search keeps its natural width. */
    @media (max-width: 768px) {
      mj-page-search {
        flex: 1;
      }
    }

    .lists-browse-container {
      display: flex;
      flex-direction: column;
      height: 100%;
      background: var(--mj-bg-surface);
      overflow: hidden;
    }

    /* Header */
    .browse-header {
      display: flex;
      flex-direction: column;
      gap: 12px;
      padding: 16px 24px;
      background: var(--mj-bg-surface-card);
      border-bottom: 1px solid var(--mj-border-default);
      flex-shrink: 0;
    }

    .header-row {
      display: flex;
      justify-content: space-between;
      align-items: center;
    }

    .header-title {
      display: flex;
      align-items: center;
      gap: 12px;
    }

    .header-title i {
      font-size: 24px;
      color: var(--mj-brand-primary);
    }

    .header-title h2 {
      margin: 0;
      font-size: 20px;
      font-weight: 600;
      color: var(--mj-text-primary);
    }

    .header-actions {
      display: flex;
      align-items: center;
      gap: 12px;
      flex-wrap: wrap;
    }

    .search-box {
      position: relative;
      display: flex;
      align-items: center;
      flex: 1;
      min-width: 200px;
      max-width: 300px;
    }

    .search-box i.fa-search {
      position: absolute;
      left: 12px;
      color: var(--mj-text-muted);
    }

    .search-box input {
      padding: 8px 36px;
      border: 1px solid var(--mj-border-default);
      border-radius: 20px;
      font-size: 14px;
      width: 100%;
      transition: border-color 0.2s, box-shadow 0.2s;
    }

    .search-box input:focus {
      outline: none;
      border-color: var(--mj-brand-primary);
      box-shadow: 0 0 0 3px color-mix(in srgb, var(--mj-brand-primary) 10%, transparent);
    }

    .clear-search {
      position: absolute;
      right: 8px;
      background: none;
      border: none;
      color: var(--mj-text-muted);
      cursor: pointer;
    }

    .filter-group {
      display: flex;
      align-items: center;
      gap: 6px;
    }

    .filter-group label {
      font-size: 13px;
      color: var(--mj-text-secondary);
    }

    .filter-select {
      padding: 8px 12px;
      border: 1px solid var(--mj-border-default);
      border-radius: 6px;
      font-size: 14px;
      background: var(--mj-bg-surface-card);
      cursor: pointer;
      min-width: 120px;
    }

    .filter-select:focus {
      outline: none;
      border-color: var(--mj-brand-primary);
      box-shadow: 0 0 0 3px color-mix(in srgb, var(--mj-brand-primary) 10%, transparent);
    }

    .sort-select {
      min-width: 140px;
    }

    .view-toggle-group {
      display: flex;
      border: 1px solid var(--mj-border-default);
      border-radius: 6px;
      overflow: hidden;
    }

    .view-toggle {
      padding: 8px 12px;
      background: var(--mj-bg-surface-card);
      border: none;
      border-right: 1px solid var(--mj-border-default);
      color: var(--mj-text-secondary);
      cursor: pointer;
      transition: all 0.2s;
    }

    .view-toggle:last-child {
      border-right: none;
    }

    .view-toggle:hover {
      background: var(--mj-bg-surface-sunken);
    }

    .view-toggle.active {
      background: var(--mj-brand-primary);
      color: var(--mj-text-inverse);
    }

    .btn-create {
      display: flex;
      align-items: center;
      gap: 8px;
      padding: 8px 16px;
      background: var(--mj-brand-primary);
      color: var(--mj-text-inverse);
      border: none;
      border-radius: 6px;
      font-size: 14px;
      font-weight: 500;
      cursor: pointer;
      transition: background 0.2s;
    }

    .btn-create:hover {
      background: var(--mj-brand-primary-hover);
    }

    /* Loading */
    .loading-container {
      display: flex;
      align-items: center;
      justify-content: center;
      flex: 1;
    }

    /* Onboarding feature checklist — projected into <mj-empty-state>. */
    .empty-state-features {
      display: flex;
      flex-direction: column;
      gap: var(--mj-space-2);
      margin: var(--mj-space-5) 0 var(--mj-space-2);
      text-align: left;
    }

    .feature-item {
      display: flex;
      align-items: center;
      gap: 10px;
      font-size: 14px;
      color: var(--mj-text-secondary);
    }

    .feature-item i {
      font-size: 14px !important;
      color: var(--mj-status-success) !important;
    }

    /* Content */
    .browse-content {
      flex: 1;
      overflow-y: auto;
      padding: 16px 24px;
    }

    .results-header {
      display: flex;
      justify-content: space-between;
      align-items: center;
      margin-bottom: 16px;
    }

    .result-count {
      font-size: 14px;
      color: var(--mj-text-secondary);
    }

    .sort-options {
      display: flex;
      align-items: center;
      gap: 8px;
    }

    .sort-options label {
      font-size: 13px;
      color: var(--mj-text-secondary);
    }

    /* Table View */
    .lists-table {
      background: var(--mj-bg-surface-card);
      border: 1px solid var(--mj-border-default);
      border-radius: 10px;
      overflow: hidden;
      box-shadow: var(--mj-shadow-sm);
    }

    .lists-table table {
      width: 100%;
      border-collapse: collapse;
    }

    .lists-table th {
      text-align: left;
      padding: 12px 16px;
      font-size: 12px;
      font-weight: 600;
      color: var(--mj-text-secondary);
      text-transform: uppercase;
      letter-spacing: 0.5px;
      background: var(--mj-bg-surface-sunken);
      border-bottom: 1px solid var(--mj-border-default);
    }

    .lists-table td {
      padding: 12px 16px;
      border-bottom: 1px solid var(--mj-border-default);
      font-size: 14px;
      color: var(--mj-text-primary);
    }

    .list-row {
      cursor: pointer;
      transition: background 0.15s;
      outline: none;
    }

    .list-row:hover {
      background: var(--mj-bg-surface-sunken);
    }

    .list-row:focus {
      background: color-mix(in srgb, var(--mj-brand-primary) 15%, var(--mj-bg-surface));
    }

    .list-row:focus-visible {
      background: color-mix(in srgb, var(--mj-brand-primary) 15%, var(--mj-bg-surface));
      box-shadow: inset 3px 0 0 var(--mj-brand-primary);
    }

    .list-row:last-child td {
      border-bottom: none;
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

    .col-name { width: 30%; }
    .col-entity { width: 15%; }
    .col-items { width: 8%; text-align: center; }
    .col-sharing { width: 8%; text-align: center; }
    .col-owner { width: 14%; }
    .col-updated { width: 15%; }
    .col-actions { width: 10%; text-align: right; }

    /* Sharing indicators */
    .sharing-indicator {
      display: inline-flex;
      align-items: center;
      gap: 4px;
      color: var(--mj-brand-primary);
      font-size: 13px;
    }

    .sharing-indicator i {
      font-size: 14px;
    }

    .share-count {
      font-weight: 500;
    }

    .sharing-private {
      color: var(--mj-text-muted);
      font-size: 13px;
    }

    .sharing-badge {
      display: inline-flex;
      align-items: center;
      justify-content: center;
      width: 24px;
      height: 24px;
      background: color-mix(in srgb, var(--mj-brand-primary) 15%, var(--mj-bg-surface));
      border-radius: 50%;
      color: var(--mj-brand-primary);
      font-size: 11px;
    }

    .card-footer-right {
      display: flex;
      align-items: center;
      gap: 8px;
    }

    .name-cell {
      display: flex;
      align-items: center;
      gap: 12px;
    }

    .list-icon {
      width: 36px;
      height: 36px;
      border-radius: 6px;
      display: flex;
      align-items: center;
      justify-content: center;
      color: var(--mj-text-inverse);
      font-size: 14px;
      flex-shrink: 0;
    }

    .name-content {
      display: flex;
      flex-direction: column;
      min-width: 0;
    }

    .list-name {
      font-weight: 500;
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
    }

    .list-desc {
      font-size: 12px;
      color: var(--mj-text-muted);
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
    }

    .entity-badge {
      display: inline-block;
      padding: 2px 8px;
      background: color-mix(in srgb, var(--mj-brand-primary) 15%, var(--mj-bg-surface));
      border-radius: 4px;
      font-size: 12px;
      color: var(--mj-brand-primary-hover);
    }

    .owner-name {
      color: var(--mj-text-secondary);
    }

    .owner-name.is-me {
      color: var(--mj-brand-primary);
      font-weight: 500;
    }

    .action-btn {
      background: none;
      border: none;
      padding: 6px 10px;
      color: var(--mj-text-muted);
      cursor: pointer;
      border-radius: 4px;
      transition: all 0.15s;
    }

    .action-btn:hover {
      background: var(--mj-border-default);
      color: var(--mj-text-secondary);
    }

    /* Card View */
    .lists-grid {
      display: grid;
      grid-template-columns: repeat(auto-fill, minmax(280px, 1fr));
      gap: 16px;
    }

    .list-card {
      background: var(--mj-bg-surface-card);
      border: 1px solid var(--mj-border-default);
      border-radius: 10px;
      box-shadow: var(--mj-shadow-sm);
      overflow: hidden;
      cursor: pointer;
      transition: transform 0.2s, box-shadow 0.2s, border-color 0.15s, outline 0.1s;
      outline: 2px solid transparent;
    }

    .list-card:hover {
      transform: translateY(-2px);
      border-color: var(--mj-brand-primary);
      box-shadow: var(--mj-shadow-md);
    }

    .list-card:focus {
      outline: 2px solid var(--mj-brand-primary);
      outline-offset: 2px;
    }

    .list-card:focus:not(:focus-visible) {
      outline: none;
    }

    .list-card:focus-visible {
      outline: 2px solid var(--mj-brand-primary);
      outline-offset: 2px;
    }

    .card-header {
      display: flex;
      justify-content: space-between;
      align-items: flex-start;
      padding: 16px 16px 0;
    }

    .card-icon {
      width: 40px;
      height: 40px;
      border-radius: 8px;
      display: flex;
      align-items: center;
      justify-content: center;
      color: var(--mj-text-inverse);
      font-size: 18px;
    }

    .menu-btn {
      background: none;
      border: none;
      padding: 4px 8px;
      color: var(--mj-text-muted);
      cursor: pointer;
      border-radius: 4px;
    }

    .menu-btn:hover {
      background: var(--mj-bg-surface-sunken);
      color: var(--mj-text-secondary);
    }

    .card-body {
      padding: 12px 16px;
    }

    .card-title {
      margin: 0 0 4px;
      font-size: 16px;
      font-weight: 600;
      color: var(--mj-text-primary);
    }

    .card-description {
      margin: 0 0 12px;
      font-size: 13px;
      color: var(--mj-text-secondary);
      display: -webkit-box;
      -webkit-line-clamp: 2;
      -webkit-box-orient: vertical;
      overflow: hidden;
    }

    .card-meta {
      display: flex;
      gap: 16px;
    }

    .meta-item {
      display: flex;
      align-items: center;
      gap: 6px;
      font-size: 12px;
      color: var(--mj-text-muted);
    }

    /* Tag chips on a card. Stop-propagation is set on the wrapper so
       clicks on chips don't open the underlying list. */
    .card-tags {
      margin-top: 8px;
    }

    /* Favorite star on cards (Phase 5.3). */
    .favorite-btn {
      background: none;
      border: none;
      padding: 4px;
      margin: -4px;
      cursor: pointer;
      color: var(--mj-text-muted);
      font-size: 14px;
      border-radius: 4px;
      transition: color 0.12s ease, background 0.12s ease;
    }

    .favorite-btn:hover {
      background: var(--mj-bg-surface-card);
      color: var(--mj-status-warning);
    }

    .favorite-btn--active {
      color: var(--mj-status-warning);
    }

    /* Favorites-only toggle in the toolbar. */
    .favorite-filter-toggle {
      display: inline-flex;
      align-items: center;
      gap: 6px;
      padding: 6px 12px;
      background: none;
      border: 1px solid var(--mj-border-default);
      border-radius: 6px;
      font-size: 12.5px;
      color: var(--mj-text-secondary);
      cursor: pointer;
    }

    .favorite-filter-toggle:hover {
      border-color: var(--mj-status-warning);
      color: var(--mj-status-warning);
    }

    .favorite-filter-toggle--active {
      background: color-mix(in srgb, var(--mj-status-warning) 12%, var(--mj-bg-surface));
      border-color: var(--mj-status-warning);
      color: var(--mj-status-warning);
      font-weight: 600;
    }

    /* Active-tag filter row above the grid (Phase 4.3). */
    .tag-filter-row {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      gap: 8px;
      padding: 10px 12px;
      margin-bottom: 12px;
      background: var(--mj-bg-surface-sunken);
      border: 1px dashed var(--mj-border-default);
      border-radius: 8px;
      font-size: 12.5px;
    }

    .tag-filter-row__label {
      display: inline-flex;
      align-items: center;
      gap: 6px;
      color: var(--mj-text-muted);
      font-weight: 500;
    }

    .tag-filter-chip {
      display: inline-flex;
      align-items: center;
      gap: 6px;
      padding: 2px 10px;
      border-radius: 999px;
      background: color-mix(in srgb, var(--mj-brand-primary) 12%, var(--mj-bg-surface));
      color: var(--mj-brand-primary);
      border: 1px solid var(--mj-brand-primary);
      font-size: 11.5px;
      cursor: pointer;
    }

    .tag-filter-chip:hover {
      background: color-mix(in srgb, var(--mj-brand-primary) 20%, var(--mj-bg-surface));
    }

    .tag-filter-row__clear {
      background: none;
      border: none;
      color: var(--mj-text-link);
      font-size: 11.5px;
      cursor: pointer;
      margin-left: auto;
    }

    .tag-filter-row__clear:hover {
      text-decoration: underline;
    }

    .card-footer {
      display: flex;
      justify-content: space-between;
      align-items: center;
      padding: 12px 16px;
      border-top: 1px solid var(--mj-border-default);
      background: var(--mj-bg-surface-sunken);
    }

    .owner-tag {
      display: flex;
      align-items: center;
      gap: 4px;
      font-size: 12px;
      color: var(--mj-text-secondary);
    }

    .owner-tag.is-me {
      color: var(--mj-brand-primary);
    }

    .date-info {
      font-size: 12px;
      color: var(--mj-text-muted);
    }

    /* Hierarchy View */
    .category-tree {
      display: flex;
      flex-direction: column;
      gap: 8px;
    }

    .category-section {
      background: var(--mj-bg-surface-card);
      border-radius: 8px;
      overflow: hidden;
    }

    .category-header {
      display: flex;
      align-items: center;
      gap: 8px;
      padding: 12px 16px;
      cursor: pointer;
      transition: background 0.2s;
    }

    .category-header:hover {
      background: var(--mj-bg-surface-sunken);
    }

    .category-header i:first-child {
      width: 16px;
      text-align: center;
      color: var(--mj-text-muted);
    }

    .category-header .fa-folder,
    .category-header .fa-folder-open {
      color: var(--mj-status-warning);
    }

    .category-header.uncategorized .fa-inbox {
      color: var(--mj-text-muted);
    }

    .category-name {
      flex: 1;
      font-weight: 500;
      color: var(--mj-text-primary);
    }

    .category-count {
      font-size: 12px;
      color: var(--mj-text-muted);
      background: var(--mj-bg-surface-sunken);
      padding: 2px 8px;
      border-radius: 10px;
    }

    .category-lists {
      border-top: 1px solid var(--mj-border-default);
    }

    .hierarchy-row {
      display: flex;
      align-items: center;
      gap: 12px;
      padding: 12px 16px 12px 40px;
      cursor: pointer;
      transition: background 0.2s;
      outline: none;
    }

    .hierarchy-row:hover {
      background: var(--mj-bg-surface-sunken);
    }

    .hierarchy-row:focus {
      background: color-mix(in srgb, var(--mj-brand-primary) 15%, var(--mj-bg-surface));
    }

    .hierarchy-row:focus-visible {
      background: color-mix(in srgb, var(--mj-brand-primary) 15%, var(--mj-bg-surface));
      box-shadow: inset 3px 0 0 var(--mj-brand-primary);
    }

    .list-info {
      flex: 1;
      min-width: 0;
    }

    .list-meta {
      font-size: 12px;
      color: var(--mj-text-muted);
    }

    .list-actions {
      display: flex;
      gap: 4px;
      opacity: 0;
      transition: opacity 0.2s;
    }

    .hierarchy-row:hover .list-actions {
      opacity: 1;
    }

    /* Context Menu */
    .context-menu-overlay {
      position: fixed;
      top: 0;
      left: 0;
      right: 0;
      bottom: 0;
      z-index: 999;
    }

    .context-menu {
      position: fixed;
      background: var(--mj-bg-surface-card);
      border-radius: 8px;
      box-shadow: var(--mj-shadow-md);
      min-width: 160px;
      padding: 4px 0;
      z-index: 1000;
    }

    .menu-item {
      display: flex;
      align-items: center;
      gap: 10px;
      width: 100%;
      padding: 10px 16px;
      background: none;
      border: none;
      text-align: left;
      font-size: 14px;
      color: var(--mj-text-primary);
      cursor: pointer;
      transition: background 0.15s;
    }

    .menu-item:hover {
      background: var(--mj-bg-surface-sunken);
    }

    .menu-item.danger {
      color: var(--mj-status-error);
    }

    .menu-item.danger:hover {
      background: color-mix(in srgb, var(--mj-status-error) 15%, var(--mj-bg-surface));
    }

    .menu-divider {
      height: 1px;
      background: var(--mj-border-default);
      margin: 4px 0;
    }

    .menu-viewer-hint {
      padding: 10px 14px;
      font-size: 12px;
      color: var(--mj-text-muted);
      display: flex;
      align-items: center;
      gap: 8px;
      font-style: italic;
    }
    .menu-viewer-hint i { color: var(--mj-text-muted); }

    /* Modal Styles */
    .modal-overlay {
      position: fixed;
      top: 0;
      left: 0;
      right: 0;
      bottom: 0;
      background: var(--mj-bg-overlay);
      z-index: 1000;
    }

    .modal-dialog {
      position: fixed;
      top: 50%;
      left: 50%;
      transform: translate(-50%, -50%);
      background: var(--mj-bg-surface-card);
      border-radius: 12px;
      box-shadow: var(--mj-shadow-lg);
      width: 500px;
      max-width: 90vw;
      max-height: 90vh;
      overflow: hidden;
      z-index: 1001;
    }

    .confirm-dialog {
      width: 400px;
    }

    .modal-header {
      display: flex;
      justify-content: space-between;
      align-items: center;
      padding: 16px 20px;
      border-bottom: 1px solid var(--mj-border-default);
    }

    .modal-header h3 {
      margin: 0;
      font-size: 18px;
      font-weight: 600;
      color: var(--mj-text-primary);
    }

    .modal-close {
      background: none;
      border: none;
      padding: 4px 8px;
      color: var(--mj-text-muted);
      cursor: pointer;
      border-radius: 4px;
    }

    .modal-close:hover {
      background: var(--mj-bg-surface-sunken);
      color: var(--mj-text-secondary);
    }

    .modal-body {
      padding: 20px;
      max-height: 60vh;
      overflow-y: auto;
    }

    .modal-body p {
      margin: 0 0 8px;
      color: var(--mj-text-primary);
    }

    .warning-text {
      color: var(--mj-status-error) !important;
      font-size: 13px;
    }

    .modal-footer {
      display: flex;
      gap: 12px;
      padding: 16px 20px;
      border-top: 1px solid var(--mj-border-default);
      background: var(--mj-bg-surface-sunken);
    }

    .btn-primary {
      display: flex;
      align-items: center;
      gap: 8px;
      padding: 10px 20px;
      background: var(--mj-brand-primary);
      color: var(--mj-text-inverse);
      border: none;
      border-radius: 6px;
      font-size: 14px;
      font-weight: 500;
      cursor: pointer;
      transition: background 0.2s;
    }

    .btn-primary:hover:not(:disabled) {
      background: var(--mj-brand-primary-hover);
    }

    .btn-primary:disabled {
      opacity: 0.6;
      cursor: not-allowed;
    }

    .btn-secondary {
      padding: 10px 20px;
      background: var(--mj-bg-surface-card);
      color: var(--mj-text-secondary);
      border: 1px solid var(--mj-border-default);
      border-radius: 6px;
      font-size: 14px;
      cursor: pointer;
      transition: background 0.2s;
    }

    .btn-secondary:hover:not(:disabled) {
      background: var(--mj-bg-surface-sunken);
    }

    .btn-danger {
      display: flex;
      align-items: center;
      gap: 8px;
      padding: 10px 20px;
      background: var(--mj-status-error);
      color: var(--mj-status-on-error);
      border: none;
      border-radius: 6px;
      font-size: 14px;
      font-weight: 500;
      cursor: pointer;
      transition: background 0.2s;
    }

    .btn-danger:hover:not(:disabled) {
      background: var(--mj-status-error-hover);
    }

    /* Form Styles */
    .form-group {
      margin-bottom: 16px;
    }

    .form-group:last-child {
      margin-bottom: 0;
    }

    .form-group label {
      display: block;
      margin-bottom: 6px;
      font-size: 13px;
      font-weight: 500;
      color: var(--mj-text-secondary);
    }

    .form-input {
      width: 100%;
      padding: 10px 12px;
      border: 1px solid var(--mj-border-default);
      border-radius: 6px;
      font-size: 14px;
      transition: border-color 0.2s, box-shadow 0.2s;
      box-sizing: border-box;
    }

    .form-input:focus {
      outline: none;
      border-color: var(--mj-brand-primary);
      box-shadow: 0 0 0 3px color-mix(in srgb, var(--mj-brand-primary) 10%, transparent);
    }

    .form-input:disabled {
      background: var(--mj-bg-surface-sunken);
      color: var(--mj-text-muted);
    }

    textarea.form-input {
      resize: vertical;
      min-height: 80px;
    }

    select.form-input {
      cursor: pointer;
    }

    .custom-select-wrapper {
      position: relative;
    }

    /* Portal Dropdown */
    .entity-dropdown-portal {
      position: fixed;
      z-index: 10002;
    }

    .entity-dropdown-content {
      max-height: 200px;
      overflow-y: auto;
      background: var(--mj-bg-surface-card);
      border: 1px solid var(--mj-border-default);
      border-radius: 6px;
      box-shadow: var(--mj-shadow-md);
    }

    .entity-dropdown-content.open-above {
      position: absolute;
      bottom: 0;
    }

    .dropdown-item {
      padding: 10px 12px;
      cursor: pointer;
      transition: background 0.15s;
      font-size: 14px;
      color: var(--mj-text-primary);
    }

    .dropdown-item:hover {
      background: color-mix(in srgb, var(--mj-brand-primary) 15%, var(--mj-bg-surface));
    }

    .dropdown-item:first-child {
      border-radius: 6px 6px 0 0;
    }

    .dropdown-item:last-child {
      border-radius: 0 0 6px 6px;
    }

    .dropdown-empty {
      padding: 10px 12px;
      color: var(--mj-text-muted);
      font-style: italic;
    }

    /* Responsive */
    @media (max-width: 768px) {
      .header-row {
        flex-direction: column;
        gap: 12px;
        align-items: stretch;
      }

      .btn-create {
        width: 100%;
        justify-content: center;
      }

      .header-actions {
        flex-direction: column;
        align-items: stretch;
      }

      .search-box {
        max-width: none;
      }

      .filter-group {
        width: 100%;
      }

      .filter-select {
        flex: 1;
        width: 100%;
      }

      .view-toggle-group {
        justify-content: center;
      }

      .lists-table {
        overflow-x: auto;
      }

      .col-entity, .col-items, .col-updated {
        display: none;
      }

      .lists-grid {
        grid-template-columns: 1fr;
      }

      .modal-dialog {
        width: 95vw;
      }
    }
  `],
  encapsulation: ViewEncapsulation.None
})
export class ListsBrowseResource extends BaseResourceComponent implements OnDestroy {
  protected override destroy$ = new Subject<void>();

  /** Optional non-default metadata provider forwarded from a parent hub. */
  @Input() override Provider: IMetadataProvider | null = null;

  /** ResourceData forwarded from ListsHubResource so tab/app context stays intact. */
  @Input() set HubData(value: ResourceData | null) {
    if (value) {
      this.Data = value;
    }
  }

  /** When true, renders interior chrome and lets ListsHubResource own tab lifecycle, URL params, and agent context. */
  @Input() EmbeddedInHub = false;

  /** Emitted when the user clicks "Review in Refreshes" while embedded inside ListsHubResource. */
  @Output() OpenRefreshesRequested = new EventEmitter<void>();

  isLoading = true;
  SearchTerm = '';

  /** @deprecated Use {@link SearchTerm}. */
  get searchTerm() {
    return this.SearchTerm;
  }
  /** @deprecated Use {@link SearchTerm}. */
  set searchTerm(value) {
    this.SearchTerm = value;
  }
  ViewMode: ViewMode = 'card';

  /** @deprecated Use {@link ViewMode}. */
  get viewMode(): ViewMode {
    return this.ViewMode;
  }
  /** @deprecated Use {@link ViewMode}. */
  set viewMode(value: ViewMode) {
    this.ViewMode = value;
  }
  SelectedEntity = 'all';

  /** @deprecated Use {@link SelectedEntity}. */
  get selectedEntity() {
    return this.SelectedEntity;
  }
  /** @deprecated Use {@link SelectedEntity}. */
  set selectedEntity(value) {
    this.SelectedEntity = value;
  }
  SelectedOwner = 'mine';

  /** @deprecated Use {@link SelectedOwner}. */
  get selectedOwner() {
    return this.SelectedOwner;
  }
  /** @deprecated Use {@link SelectedOwner}. */
  set selectedOwner(value) {
    this.SelectedOwner = value;
  }
  SelectedSort = 'name';

  /** @deprecated Use {@link SelectedSort}. */
  get selectedSort() {
    return this.SelectedSort;
  }
  /** @deprecated Use {@link SelectedSort}. */
  set selectedSort(value) {
    this.SelectedSort = value;
  }

  /**
   * Active tag filters (Phase 4.3). Multi-tag = AND — a list must have
   * every active tag to appear. URL state mirrors this via the `tags`
   * query param (comma-separated tag IDs).
   */
  TagFilters: Array<{ TagID: string; Name: string }> = [];

  /** @deprecated Use {@link TagFilters}. */
  get tagFilters(): Array<{ TagID: string; Name: string }> {
    return this.TagFilters;
  }
  /** @deprecated Use {@link TagFilters}. */
  set tagFilters(value: Array<{ TagID: string; Name: string }>) {
    this.TagFilters = value;
  }

  /**
   * Set of List IDs that match the current `tagFilters` (intersection).
   * `null` means "no tag filter active" — pass-through. Populated by
   * `recomputeTagMembership` whenever `tagFilters` changes; consumed by
   * `applyFilters` to narrow the visible list.
   */
  private tagFilteredListIds: Set<string> | null = null;

  /**
   * Favorite-list IDs for the current user (Phase 5.3). Backed by the
   * existing `MJ: User Favorites` entity. `null` while loading; a Set
   * once populated so card-side toggling is O(1).
   */
  FavoriteListIds: Set<string> = new Set();

  /** @deprecated Use {@link FavoriteListIds}. */
  get favoriteListIds(): Set<string> {
    return this.FavoriteListIds;
  }
  /** @deprecated Use {@link FavoriteListIds}. */
  set favoriteListIds(value: Set<string>) {
    this.FavoriteListIds = value;
  }

  /** When true, only favorited lists appear in the grid. */
  ShowOnlyFavorites = false;

  /** @deprecated Use {@link ShowOnlyFavorites}. */
  get showOnlyFavorites() {
    return this.ShowOnlyFavorites;
  }
  /** @deprecated Use {@link ShowOnlyFavorites}. */
  set showOnlyFavorites(value) {
    this.ShowOnlyFavorites = value;
  }

  AllLists: BrowseListItem[] = [];

  /** @deprecated Use {@link AllLists}. */
  get allLists(): BrowseListItem[] {
    return this.AllLists;
  }
  /** @deprecated Use {@link AllLists}. */
  set allLists(value: BrowseListItem[]) {
    this.AllLists = value;
  }
  FilteredLists: BrowseListItem[] = [];

  /** @deprecated Use {@link FilteredLists}. */
  get filteredLists(): BrowseListItem[] {
    return this.FilteredLists;
  }
  /** @deprecated Use {@link FilteredLists}. */
  set filteredLists(value: BrowseListItem[]) {
    this.FilteredLists = value;
  }
  Categories: MJListCategoryEntity[] = [];

  /** @deprecated Use {@link Categories}. */
  get categories(): MJListCategoryEntity[] {
    return this.Categories;
  }
  /** @deprecated Use {@link Categories}. */
  set categories(value: MJListCategoryEntity[]) {
    this.Categories = value;
  }
  CategoryTree: CategoryNode[] = [];

  /** @deprecated Use {@link CategoryTree}. */
  get categoryTree(): CategoryNode[] {
    return this.CategoryTree;
  }
  /** @deprecated Use {@link CategoryTree}. */
  set categoryTree(value: CategoryNode[]) {
    this.CategoryTree = value;
  }
  FlatCategories: Array<{ ID: string; displayName: string }> = [];

  /** @deprecated Use {@link FlatCategories}. */
  get flatCategories(): Array<{ ID: string; displayName: string }> {
    return this.FlatCategories;
  }
  /** @deprecated Use {@link FlatCategories}. */
  set flatCategories(value: Array<{ ID: string; displayName: string }>) {
    this.FlatCategories = value;
  }
  AvailableEntities: Array<{ ID: string; Name: string; DisplayName: string }> = [];

  /** @deprecated Use {@link AvailableEntities}. */
  get availableEntities(): Array<{ ID: string; Name: string; DisplayName: string }> {
    return this.AvailableEntities;
  }
  /** @deprecated Use {@link AvailableEntities}. */
  set availableEntities(value: Array<{ ID: string; Name: string; DisplayName: string }>) {
    this.AvailableEntities = value;
  }
  FilteredEntitiesList: Array<{ ID: string; Name: string; DisplayName: string }> = [];

  /** @deprecated Use {@link FilteredEntitiesList}. */
  get filteredEntitiesList(): Array<{ ID: string; Name: string; DisplayName: string }> {
    return this.FilteredEntitiesList;
  }
  /** @deprecated Use {@link FilteredEntitiesList}. */
  set filteredEntitiesList(value: Array<{ ID: string; Name: string; DisplayName: string }>) {
    this.FilteredEntitiesList = value;
  }

  EntityOptions: Array<{ name: string; value: string }> = [{ name: 'All Entities', value: 'all' }];

  /** @deprecated Use {@link EntityOptions}. */
  get entityOptions(): Array<{ name: string; value: string }> {
    return this.EntityOptions;
  }
  /** @deprecated Use {@link EntityOptions}. */
  set entityOptions(value: Array<{ name: string; value: string }>) {
    this.EntityOptions = value;
  }
  OwnerOptions: Array<{ name: string; value: string }> = [
    { name: 'My Lists', value: 'mine' },
    { name: 'All Lists', value: 'all' },
    { name: 'Others', value: 'others' }
  ];

  /** @deprecated Use {@link OwnerOptions}. */
  get ownerOptions(): Array<{ name: string; value: string }> {
    return this.OwnerOptions;
  }
  /** @deprecated Use {@link OwnerOptions}. */
  set ownerOptions(value: Array<{ name: string; value: string }>) {
    this.OwnerOptions = value;
  }
  SortOptions: Array<{ name: string; value: string }> = [
    { name: 'Name', value: 'name' },
    { name: 'Recently Updated', value: 'updated' },
    { name: 'Most Items', value: 'items' },
    { name: 'Entity', value: 'entity' }
  ];

  /** @deprecated Use {@link SortOptions}. */
  get sortOptions(): Array<{ name: string; value: string }> {
    return this.SortOptions;
  }
  /** @deprecated Use {@link SortOptions}. */
  set sortOptions(value: Array<{ name: string; value: string }>) {
    this.SortOptions = value;
  }

  // Context menu state
  ShowContextMenu = false;

  /** @deprecated Use {@link ShowContextMenu}. */
  get showContextMenu() {
    return this.ShowContextMenu;
  }
  /** @deprecated Use {@link ShowContextMenu}. */
  set showContextMenu(value) {
    this.ShowContextMenu = value;
  }
  ContextMenuX = 0;

  /** @deprecated Use {@link ContextMenuX}. */
  get contextMenuX() {
    return this.ContextMenuX;
  }
  /** @deprecated Use {@link ContextMenuX}. */
  set contextMenuX(value) {
    this.ContextMenuX = value;
  }
  ContextMenuY = 0;

  /** @deprecated Use {@link ContextMenuY}. */
  get contextMenuY() {
    return this.ContextMenuY;
  }
  /** @deprecated Use {@link ContextMenuY}. */
  set contextMenuY(value) {
    this.ContextMenuY = value;
  }
  SelectedContextItem: BrowseListItem | null = null;

  /** @deprecated Use {@link SelectedContextItem}. */
  get selectedContextItem(): BrowseListItem | null {
    return this.SelectedContextItem;
  }
  /** @deprecated Use {@link SelectedContextItem}. */
  set selectedContextItem(value: BrowseListItem | null) {
    this.SelectedContextItem = value;
  }

  // Create/Edit dialog state
  showCreateDialog = false;
  EditingList: MJListEntity | null = null;

  /** @deprecated Use {@link EditingList}. */
  get editingList(): MJListEntity | null {
    return this.EditingList;
  }
  /** @deprecated Use {@link EditingList}. */
  set editingList(value: MJListEntity | null) {
    this.EditingList = value;
  }
  NewListName = '';

  /** @deprecated Use {@link NewListName}. */
  get newListName() {
    return this.NewListName;
  }
  /** @deprecated Use {@link NewListName}. */
  set newListName(value) {
    this.NewListName = value;
  }
  NewListDescription = '';

  /** @deprecated Use {@link NewListDescription}. */
  get newListDescription() {
    return this.NewListDescription;
  }
  /** @deprecated Use {@link NewListDescription}. */
  set newListDescription(value) {
    this.NewListDescription = value;
  }
  SelectedEntityId = '';

  /** @deprecated Use {@link SelectedEntityId}. */
  get selectedEntityId() {
    return this.SelectedEntityId;
  }
  /** @deprecated Use {@link SelectedEntityId}. */
  set selectedEntityId(value) {
    this.SelectedEntityId = value;
  }
  SelectedCategoryId: string | null = null;

  /** @deprecated Use {@link SelectedCategoryId}. */
  get selectedCategoryId(): string | null {
    return this.SelectedCategoryId;
  }
  /** @deprecated Use {@link SelectedCategoryId}. */
  set selectedCategoryId(value: string | null) {
    this.SelectedCategoryId = value;
  }
  EntitySearchTerm = '';

  /** @deprecated Use {@link EntitySearchTerm}. */
  get entitySearchTerm() {
    return this.EntitySearchTerm;
  }
  /** @deprecated Use {@link EntitySearchTerm}. */
  set entitySearchTerm(value) {
    this.EntitySearchTerm = value;
  }
  ShowEntityDropdown = false;

  /** @deprecated Use {@link ShowEntityDropdown}. */
  get showEntityDropdown() {
    return this.ShowEntityDropdown;
  }
  /** @deprecated Use {@link ShowEntityDropdown}. */
  set showEntityDropdown(value) {
    this.ShowEntityDropdown = value;
  }
  EntityDropdownPosition = { top: 0, left: 0, width: 0, openAbove: false };

  /** @deprecated Use {@link EntityDropdownPosition}. */
  get entityDropdownPosition() {
    return this.EntityDropdownPosition;
  }
  /** @deprecated Use {@link EntityDropdownPosition}. */
  set entityDropdownPosition(value) {
    this.EntityDropdownPosition = value;
  }

  // Delete confirmation state
  ShowDeleteConfirm = false;

  /** @deprecated Use {@link ShowDeleteConfirm}. */
  get showDeleteConfirm() {
    return this.ShowDeleteConfirm;
  }
  /** @deprecated Use {@link ShowDeleteConfirm}. */
  set showDeleteConfirm(value) {
    this.ShowDeleteConfirm = value;
  }
  DeleteListName = '';

  /** @deprecated Use {@link DeleteListName}. */
  get deleteListName() {
    return this.DeleteListName;
  }
  /** @deprecated Use {@link DeleteListName}. */
  set deleteListName(value) {
    this.DeleteListName = value;
  }
  ListToDelete: MJListEntity | null = null;

  /** @deprecated Use {@link ListToDelete}. */
  get listToDelete(): MJListEntity | null {
    return this.ListToDelete;
  }
  /** @deprecated Use {@link ListToDelete}. */
  set listToDelete(value: MJListEntity | null) {
    this.ListToDelete = value;
  }

  // Operation states
  IsSaving = false;

  /** @deprecated Use {@link IsSaving}. */
  get isSaving() {
    return this.IsSaving;
  }
  /** @deprecated Use {@link IsSaving}. */
  set isSaving(value) {
    this.IsSaving = value;
  }
  IsDeleting = false;

  /** @deprecated Use {@link IsDeleting}. */
  get isDeleting() {
    return this.IsDeleting;
  }
  /** @deprecated Use {@link IsDeleting}. */
  set isDeleting(value) {
    this.IsDeleting = value;
  }

  // Sharing dialog state
  ShowShareDialog = false;

  /** @deprecated Use {@link ShowShareDialog}. */
  get showShareDialog() {
    return this.ShowShareDialog;
  }
  /** @deprecated Use {@link ShowShareDialog}. */
  set showShareDialog(value) {
    this.ShowShareDialog = value;
  }
  ShareDialogConfig: ListShareDialogConfig | null = null;

  /** @deprecated Use {@link ShareDialogConfig}. */
  get shareDialogConfig(): ListShareDialogConfig | null {
    return this.ShareDialogConfig;
  }
  /** @deprecated Use {@link ShareDialogConfig}. */
  set shareDialogConfig(value: ListShareDialogConfig | null) {
    this.ShareDialogConfig = value;
  }

  // Viewer-perspective gating (Phase 2.8). Capabilities are computed
  // lazily when the user opens the context menu — running per-card
  // would mean N permission-resolve calls per browse render. The
  // resolved level is cached on the item so re-opening the same menu
  // doesn't refetch.
  public ContextItemCapabilities: ListCapabilities = CapabilitiesForLevel('Owner');

  /** @deprecated Use {@link ContextItemCapabilities}. */
  public get contextItemCapabilities(): ListCapabilities {
    return this.ContextItemCapabilities;
  }
  /** @deprecated Use {@link ContextItemCapabilities}. */
  public set contextItemCapabilities(value: ListCapabilities) {
    this.ContextItemCapabilities = value;
  }
  private capabilityCache = new Map<string, SharePermissionLevel | null>();

  /**
   * Whether the current user may DELETE the context-menu's list. This uses the single shared
   * ownership rule ({@link MJListEntityExtended.UserCanDelete}) — the same rule the server enforces
   * in MJListEntityServer.Delete() — rather than the share-level capability, so the button is shown
   * only when the delete would actually succeed: the List's owner, or a Developer/Integration user.
   */
  public get CanDeleteContextItem(): boolean {
    const list = this.SelectedContextItem?.list;
    if (!list) {
      return false;
    }
    return MJListEntityExtended.UserCanDelete(list.UserID, this.ProviderToUse.CurrentUser);
  }

  // Tracks whether the in-memory categories list is known-stale
  // relative to the DB. Flipped to true by the BaseEntity event
  // subscription whenever any `MJ: List Categories` row is saved or
  // deleted (most often from the Categories tab next door). Reset to
  // false after `refreshCategoriesForDialog` reloads. Initial true so
  // the first dialog open always populates from a fresh fetch.
  private categoriesDirty = true;

  // Invitations / audit log dialogs (mockups 16, 18) — opened from
  // the share dialog. Each dialog binds to a single list at a time,
  // tracked by `activeShareListId`/`activeShareListName` lifted from
  // shareDialogConfig at open time so we keep the context after the
  // share dialog closes.
  ShowInvitationsDialog = false;

  /** @deprecated Use {@link ShowInvitationsDialog}. */
  get showInvitationsDialog() {
    return this.ShowInvitationsDialog;
  }
  /** @deprecated Use {@link ShowInvitationsDialog}. */
  set showInvitationsDialog(value) {
    this.ShowInvitationsDialog = value;
  }
  ShowAuditLogDialog = false;

  /** @deprecated Use {@link ShowAuditLogDialog}. */
  get showAuditLogDialog() {
    return this.ShowAuditLogDialog;
  }
  /** @deprecated Use {@link ShowAuditLogDialog}. */
  set showAuditLogDialog(value) {
    this.ShowAuditLogDialog = value;
  }
  ActiveShareListId: string | null = null;

  /** @deprecated Use {@link ActiveShareListId}. */
  get activeShareListId(): string | null {
    return this.ActiveShareListId;
  }
  /** @deprecated Use {@link ActiveShareListId}. */
  set activeShareListId(value: string | null) {
    this.ActiveShareListId = value;
  }
  ActiveShareListName: string | null = null;

  /** @deprecated Use {@link ActiveShareListName}. */
  get activeShareListName(): string | null {
    return this.ActiveShareListName;
  }
  /** @deprecated Use {@link ActiveShareListName}. */
  set activeShareListName(value: string | null) {
    this.ActiveShareListName = value;
  }

  private entityColorMap: Map<string, string> = new Map();
  private entityIconMap: Map<string, string> = new Map();
  private categoryMap: Map<string, MJListCategoryEntity> = new Map();
  private currentUserId = '';

  constructor(
    private cdr: ChangeDetectorRef,
    private tabService: TabService,
    private notificationService: MJNotificationService,
    private elementRef: ElementRef,
    private listSharingService: ListSharingService,
    private listRefreshService: ListRefreshService
  ) {
    super();
  }

  @HostListener('document:click', ['$event'])
  onDocumentClick(event: MouseEvent) {
    if (this.ShowEntityDropdown) {
      const target = event.target as HTMLElement;
      if (!target.closest('.custom-select-wrapper') && !target.closest('.entity-dropdown-portal')) {
        this.ShowEntityDropdown = false;
      }
    }
  }

  @HostListener('document:keydown.escape')
  onEscapeKey() {
    if (this.ShowContextMenu) {
      this.CloseContextMenu();
    }
    if (this.showCreateDialog) {
      this.CloseCreateDialog();
    }
    if (this.ShowDeleteConfirm) {
      this.CancelDelete();
    }
    if (this.ShowEntityDropdown) {
      this.CloseEntityDropdown();
    }
  }

  /** User-preference key for the favorites-only filter (F5a) — server-persisted so it survives reloads and follows the user across devices. */
  private static readonly FAVORITES_FILTER_PREF_KEY = 'mj.lists.browse.showOnlyFavorites';

  /** Persists the current favorites-filter state as a user preference (debounced). */
  private persistFavoritesFilter(): void {
    UserInfoEngine.Instance.SetSettingDebounced(
      ListsBrowseResource.FAVORITES_FILTER_PREF_KEY,
      String(this.ShowOnlyFavorites),
    );
  }

  async ngOnInit() {
    super.ngOnInit();
    // Restore the favorites-only filter preference (synchronous cache hit —
    // UserInfoEngine is populated during app bootstrap)
    this.ShowOnlyFavorites = UserInfoEngine.Instance.GetSetting(
      ListsBrowseResource.FAVORITES_FILTER_PREF_KEY,
    ) === 'true';
    this.restoreBrowsePreferences();
    if (!this.EmbeddedInHub) {
      this.applyQueryParams(this.GetQueryParams());
    }
    this.subscribeToCategoryChanges();
    await this.loadData();
    if (!this.EmbeddedInHub) {
      this.registerAgentTools();
      this.publishAgentContext();
      this.NotifyLoadComplete();
    }
    this.cdr.markForCheck();
  }

  protected override OnQueryParamsChanged(params: Record<string, string>, _source: 'popstate' | 'deeplink'): void {
    if (this.EmbeddedInHub) return;
    this.applyQueryParams(params);
    this.applyFilters();
    this.buildCategoryTree();
    this.publishAgentContext();
    this.cdr.markForCheck();
  }

  private restoreBrowsePreferences(): void {
    const prefs = ReadUserJsonSetting<{ ViewMode?: ViewMode; Owner?: string; Entity?: string; Refresh?: ListRefreshFilter }>(
      'mj.lists.browse.prefs.v1',
      {},
    );
    if (prefs.ViewMode === 'table' || prefs.ViewMode === 'card' || prefs.ViewMode === 'hierarchy') {
      this.ViewMode = prefs.ViewMode;
    }
    if (prefs.Owner) this.SelectedOwner = prefs.Owner;
    if (prefs.Entity) this.SelectedEntity = prefs.Entity;
    if (prefs.Refresh) this.RefreshFilter = toRefreshFilter(prefs.Refresh);
  }

  private applyQueryParams(params: Record<string, string>): void {
    const view = params['view'] as ViewMode | undefined;
    if (view === 'table' || view === 'card' || view === 'hierarchy') {
      this.ViewMode = view;
    }
    if (typeof params['owner'] === 'string' && params['owner']) this.SelectedOwner = params['owner'];
    if (typeof params['entity'] === 'string' && params['entity']) this.SelectedEntity = params['entity'];
    if (typeof params['favorites'] === 'string') this.ShowOnlyFavorites = params['favorites'] === 'true' || params['favorites'] === 'favorites';
    if (typeof params['refresh'] === 'string' && params['refresh']) this.RefreshFilter = toRefreshFilter(params['refresh']);
    if (typeof params['q'] === 'string') this.SearchTerm = params['q'];
  }

  private syncBrowseState(): void {
    WriteUserJsonSettingDebounced('mj.lists.browse.prefs.v1', {
      ViewMode: this.ViewMode,
      Owner: this.SelectedOwner,
      Entity: this.SelectedEntity,
      Refresh: this.RefreshFilter,
    });
    if (!this.EmbeddedInHub) {
      this.UpdateQueryParams({
        view: this.ViewMode !== 'table' ? this.ViewMode : null,
        owner: this.SelectedOwner !== 'mine' ? this.SelectedOwner : null,
        entity: this.SelectedEntity !== 'all' ? this.SelectedEntity : null,
        favorites: this.ShowOnlyFavorites ? 'favorites' : null,
        refresh: this.RefreshFilter !== 'all' ? this.RefreshFilter : null,
        q: this.SearchTerm.trim() ? this.SearchTerm : null,
      });
    }
  }

  // ================================================================
  // AI Agent Context & Client Tools
  //
  // SAFETY BOUNDARY: This surface exposes only SAFE (read-only /
  // navigational / selection) operations plus ONE bounded-mutation tool
  // (CreateList) that merely opens the dialog-validated create flow.
  // The following are INTENTIONALLY EXCLUDED from agent tools and must
  // NOT be wired in:
  //   - EditList     (editList)            — mutates an existing record
  //   - DeleteList   (confirmDeleteList/deleteList) — destructive
  //   - ShareList    (openShareDialog)      — grants access to others
  //   - DuplicateList(duplicateList)        — bulk record copy
  //   - ToggleFavorite(toggleFavorite)      — prefer the agent ask the user
  // Edit/delete/share/duplicate/favorite stay user-driven on purpose.
  // ================================================================

  /**
   * Report the Browse surface's salient state to the AI agent. Re-called
   * on every meaningful state change (search / filter / view / sort /
   * data load) so the chat agent and realtime co-agent stay in sync with
   * what the user is looking at.
   */
  private publishAgentContext(): void {
    if (this.EmbeddedInHub) return;
    this.navigationService.SetAgentContext(this, {
      ...buildListBrowseAgentContext({
      SearchTerm: this.SearchTerm,
      ViewMode: this.ViewMode,
      AllListCount: this.AllLists.length,
      FilteredListCount: this.FilteredLists.length,
      // Deep context: the NAMES of the lists currently on screen (bounded), so
      // the agent can refer to / open them by name rather than an opaque GUID.
      VisibleListNames: this.FilteredLists.map(i => i.list.Name),
      SelectedSort: this.SelectedSort,
      ActiveFilterCount: this.TotalActiveFilterCount,
      SelectedOwner: this.SelectedOwner,
      SelectedEntity: this.SelectedEntity,
      ShowOnlyFavorites: this.ShowOnlyFavorites,
      }),
      // Self-updating lists: the refresh filter and the owner's lists that need attention.
      RefreshFilter: this.RefreshFilter,
      SelfUpdatingListCount: this.RefreshCounts.SelfUpdating,
      AttentionListNames: this.AttentionItems.slice(0, 25).map(i => `${i.list.Name} (${this.RefreshLabel(i)})`),
    });
  }

  /**
   * Resolve an agent-supplied reference (a list ID or a list NAME, exact or
   * partial) to one of the loaded Browse list items. Delegates the matching to
   * the pure {@link resolveNamedRecord} helper over the filtered lists' rows.
   */
  private resolveBrowseListItem(input: string): BrowseListItem | null {
    const match = resolveNamedRecord(input, this.AllLists.map(i => ({ ID: i.list.ID, Name: i.list.Name })));
    if (!match) {
      return null;
    }
    return this.AllLists.find(i => UUIDsEqual(i.list.ID, match.ID)) ?? null;
  }

  /**
   * Register the Browse surface's agent-actionable tools. SAFE tools are
   * navigation / search / filter / selection; the single bounded-mutation
   * tool (CreateList) only opens the dialog-validated create flow.
   */
  private registerAgentTools(): void {
    this.navigationService.SetAgentClientTools(this, [
      {
        Name: 'OpenList',
        Description: 'Open a list in a new tab by its ID or name. Pass the list name the user says (see VisibleListNames) — the tool resolves an exact ID, an exact name, or a partial name match.',
        ParameterSchema: { type: 'object', properties: { list: { type: 'string', description: 'The list ID or name to open' }, listId: { type: 'string', description: 'Deprecated alias for "list".' } } },
        Handler: async (params: Record<string, unknown>) => {
          const idCheck = validateStringParam(params['list'] ?? params['listId'], 'list');
          if (!idCheck.ok) return idCheck.result;
          const item = this.resolveBrowseListItem(idCheck.value);
          if (!item) return { Success: false, ErrorMessage: buildNotFoundError(idCheck.value, this.AllLists.map(i => ({ ID: i.list.ID, Name: i.list.Name })), 'list') };
          this.OpenList(item);
          return { Success: true, Data: { listName: item.list.Name } };
        },
      },
      {
        Name: 'SearchLists',
        Description: 'Set the search term that filters the visible lists by name, description, entity, or owner.',
        ParameterSchema: { type: 'object', properties: { searchTerm: { type: 'string', description: 'Text to search for' } }, required: ['searchTerm'] },
        Handler: async (params: Record<string, unknown>) => {
          const check = validateStringParam(params['searchTerm'], 'searchTerm');
          if (!check.ok) return check.result;
          this.OnSearchChange(check.value);
          this.publishAgentContext();
          return { Success: true, Data: { resultCount: this.FilteredLists.length } };
        },
      },
      {
        Name: 'FilterLists',
        Description: 'Apply Owner / Entity / Favorites filters. Owner: "mine" | "all" | "others". Entity: an entity name or "all". Favorites: "favorites" | "all". Omitted keys are left unchanged.',
        ParameterSchema: {
          type: 'object',
          properties: {
            owner: { type: 'string', enum: ['mine', 'all', 'others'] },
            entity: { type: 'string' },
            favorites: { type: 'string', enum: ['favorites', 'all'] },
          },
        },
        Handler: async (params: Record<string, unknown>) => {
          const next: Record<string, unknown> = { ...this.ListFilterValues };
          if (params['owner'] !== undefined) {
            const ownerCheck = validateEnumParam(params['owner'], ['mine', 'all', 'others'] as const, 'owner');
            if (!ownerCheck.ok) return ownerCheck.result;
            next['selectedOwner'] = ownerCheck.value;
          }
          if (params['entity'] !== undefined) {
            const entityCheck = validateStringParam(params['entity'], 'entity');
            if (!entityCheck.ok) return entityCheck.result;
            next['selectedEntity'] = entityCheck.value;
          }
          if (params['favorites'] !== undefined) {
            const favCheck = validateEnumParam(params['favorites'], ['favorites', 'all'] as const, 'favorites');
            if (!favCheck.ok) return favCheck.result;
            next['favorites'] = favCheck.value;
          }
          this.OnFilterValuesChange(next);
          this.publishAgentContext();
          return { Success: true, Data: { resultCount: this.FilteredLists.length, activeFilterCount: this.TotalActiveFilterCount } };
        },
      },
      {
        Name: 'ClearFilters',
        Description: 'Clear all applied filters (Owner, Entity, Favorites, Tags).',
        ParameterSchema: { type: 'object', properties: {} },
        Handler: async () => {
          this.ClearAllAppliedFilters();
          this.publishAgentContext();
          return { Success: true, Data: { resultCount: this.FilteredLists.length } };
        },
      },
      {
        Name: 'SetViewMode',
        Description: 'Set the list view mode: "table", "card", or "hierarchy".',
        ParameterSchema: { type: 'object', properties: { mode: { type: 'string', enum: ['table', 'card', 'hierarchy'] } }, required: ['mode'] },
        Handler: async (params: Record<string, unknown>) => {
          const check = validateEnumParam(params['mode'], ['table', 'card', 'hierarchy'] as const, 'mode');
          if (!check.ok) return check.result;
          this.SetViewMode(check.value);
          this.publishAgentContext();
          return { Success: true };
        },
      },
      {
        Name: 'SortBy',
        Description: 'Sort the lists by a field: "name", "updated", "items", or "entity".',
        ParameterSchema: { type: 'object', properties: { field: { type: 'string', enum: ['name', 'updated', 'items', 'entity'] } }, required: ['field'] },
        Handler: async (params: Record<string, unknown>) => {
          const check = validateEnumParam(params['field'], ['name', 'updated', 'items', 'entity'] as const, 'field');
          if (!check.ok) return check.result;
          this.SelectedSort = check.value;
          this.OnSortChange(check.value);
          this.publishAgentContext();
          return { Success: true };
        },
      },
      {
        // BOUNDED MUTATION: opens the create dialog only. The list name +
        // entity are validated by the dialog before any record is written,
        // so the agent cannot silently create a malformed/empty list.
        Name: 'CreateList',
        Description: 'Open the "Create New List" dialog. The user confirms the name and entity in the dialog; nothing is saved until they do.',
        ParameterSchema: { type: 'object', properties: {} },
        Handler: async () => {
          this.CreateNewList();
          return { Success: true };
        },
      },
    ]);
  }

  /**
   * Mark the in-memory categories list dirty whenever any BaseEntity
   * raises a save / delete event for `MJ: List Categories`. The
   * Create/Edit dialog uses this flag to skip the per-open RunView
   * unless something has actually changed since last load — keeps the
   * dialog snappy without showing stale categories.
   *
   * Subscribes to MJGlobal's event bus rather than wiring each
   * category entity's per-instance listener, because the Categories
   * tab creates fresh BaseEntity instances we can't see from here.
   */
  private subscribeToCategoryChanges(): void {
    MJGlobal.Instance.GetEventListener()
      .pipe(takeUntil(this.destroy$))
      .subscribe((mjEvt) => {
        if (mjEvt.eventCode !== BaseEntity.BaseEventCode) return;
        const beEvt = mjEvt.args as BaseEntityEvent | undefined;
        if (!beEvt) return;
        const entityName = beEvt.baseEntity?.EntityInfo.Name ?? beEvt.entityName;
        if (entityName !== 'MJ: List Categories') return;
        if (beEvt.type === 'save' || beEvt.type === 'delete') {
          this.categoriesDirty = true;
        }
      });
  }

  ngOnDestroy() {
    FlushPendingUserJsonSetting('mj.lists.browse.prefs.v1');
    super.ngOnDestroy();
    this.destroy$.next();
    this.destroy$.complete();
  }

  async loadData() {
    this.isLoading = true;

    try {
      const md = this.ProviderToUse;
      const rv = RunView.FromMetadataProvider(this.ProviderToUse);
      this.currentUserId = md.CurrentUser?.ID || '';

      // BypassCache on Lists: after a delete/duplicate, the RunView cache
      // for this entity doesn't always reflect the latest state in time
      // (event-driven invalidation races the immediate refresh). Trading a
      // small perf hit for correctness here is worth it — categories stay
      // cache-warm. Owner names come from the denormalized `User` view
      // field on each list, and item counts from batched COUNT queries —
      // this deliberately does NOT download List Details or Users rows.
      const [listsResult, categoriesResult] = await rv.RunViews([
        {
          EntityName: 'MJ: Lists',
          OrderBy: 'Name',
          ResultType: 'entity_object',
          BypassCache: true
        },
        {
          EntityName: 'MJ: List Categories',
          OrderBy: 'Name',
          ResultType: 'entity_object'
        }
      ]);

      if (!listsResult.Success) {
        console.error('Failed to load lists');
        return;
      }

      const lists = listsResult.Results as MJListEntity[];
      this.Categories = (categoriesResult.Results || []) as MJListCategoryEntity[];

      // Build category map
      this.categoryMap.clear();
      for (const cat of this.Categories) {
        this.categoryMap.set(cat.ID, cat);
      }

      // Build flat categories for dropdown
      this.FlatCategories = this.buildFlatCategories(this.Categories);
      // loadData() already pulled fresh categories — clear the dirty
      // flag so the first dialog open doesn't redundantly refetch.
      this.categoriesDirty = false;

      // Per-list item counts: one batched round trip of count_only queries
      // (each an index-seek COUNT on ListDetail.ListID server-side) instead
      // of transferring every membership row to the client.
      const itemCounts = new Map<string, number>();
      if (lists.length > 0) {
        const countResults = await rv.RunViews(lists.map(list => ({
          EntityName: 'MJ: List Details',
          ExtraFilter: `ListID = '${list.ID}'`,
          ResultType: 'count_only' as const,
          BypassCache: true
        })));
        countResults.forEach((res, idx) => {
          itemCounts.set(lists[idx].ID, res.Success ? res.TotalRowCount ?? 0 : 0);
        });
      }

      // Build entity info
      const entities = md.Entities;
      const entitySet = new Set<string>();

      for (const entity of entities) {
        this.entityColorMap.set(entity.Name, this.generateEntityColor(entity.Name));
        this.entityIconMap.set(entity.Name, entity.Icon || 'fa-solid fa-table');
      }

      // Build available entities for dropdown
      this.AvailableEntities = entities
        .filter(e => e.IncludeInAPI)
        .map(e => ({ ID: e.ID, Name: e.Name, DisplayName: e.DisplayNameOrName }))
        .sort((a, b) => a.DisplayName.localeCompare(b.DisplayName));
      this.FilteredEntitiesList = [...this.AvailableEntities];

      // Build list items
      this.AllLists = lists.map(list => {
        const entityName = list.Entity || 'Unknown';
        entitySet.add(entityName);
        return {
          list,
          itemCount: itemCounts.get(list.ID) || 0,
          entityName,
          ownerName: list.User || 'Unknown',
          isOwner: UUIDsEqual(list.UserID, this.currentUserId)
        };
      });

      // Build entity filter options
      this.EntityOptions = [
        { name: 'All Entities', value: 'all' },
        ...Array.from(entitySet).sort().map(e => ({ name: e, value: e }))
      ];

      this.applyFilters();
      this.buildCategoryTree();

      // Load favorites in parallel — not critical-path, but cheap.
      void this.loadFavorites();

      // Load sharing info in the background
      this.loadSharingInfo();

      // Refresh status of self-updating lists, in the background
      void this.loadRefreshSummaries();
    } catch (error) {
      console.error('Error loading lists:', error);
    } finally {
      this.isLoading = false;
      this.cdr.detectChanges();
    }
  }

  private buildFlatCategories(categories: MJListCategoryEntity[]): Array<{ ID: string; displayName: string }> {
    const result: Array<{ ID: string; displayName: string }> = [];
    const topLevel = categories.filter(c => !c.ParentID);

    const processCategory = (cat: MJListCategoryEntity, level: number) => {
      const indent = '\u00A0\u00A0'.repeat(level);
      result.push({ ID: cat.ID, displayName: `${indent}${cat.Name}` });

      const children = categories.filter(c => UUIDsEqual(c.ParentID, cat.ID));
      for (const child of children) {
        processCategory(child, level + 1);
      }
    };

    for (const cat of topLevel) {
      processCategory(cat, 0);
    }

    return result;
  }

  private buildCategoryTree() {
    const rootNodes: CategoryNode[] = [];
    const categoryNodes = new Map<string, CategoryNode>();

    // Create nodes for all categories
    for (const cat of this.Categories) {
      categoryNodes.set(cat.ID, {
        category: cat,
        lists: [],
        children: [],
        isExpanded: true
      });
    }

    // Build tree structure
    for (const cat of this.Categories) {
      const node = categoryNodes.get(cat.ID)!;
      if (cat.ParentID && categoryNodes.has(cat.ParentID)) {
        categoryNodes.get(cat.ParentID)!.children.push(node);
      } else {
        rootNodes.push(node);
      }
    }

    // Assign lists to categories
    const uncategorizedLists: BrowseListItem[] = [];
    for (const item of this.FilteredLists) {
      if (item.list.CategoryID && categoryNodes.has(item.list.CategoryID)) {
        categoryNodes.get(item.list.CategoryID)!.lists.push(item);
      } else {
        uncategorizedLists.push(item);
      }
    }

    // Add uncategorized node if there are uncategorized lists
    if (uncategorizedLists.length > 0) {
      rootNodes.unshift({
        category: null,
        lists: uncategorizedLists,
        children: [],
        isExpanded: true
      });
    }

    this.CategoryTree = rootNodes;
  }

  SetViewMode(mode: ViewMode) {
    this.ViewMode = mode;
    this.syncBrowseState();
    this.publishAgentContext();
    this.cdr.markForCheck();
  }

  /** Type-safe adapter for `<mj-view-toggle>` KeyChange events (avoids `$any` in template). */
  public OnViewModeToggleChange(key: string): void {
    if (key === 'table' || key === 'card' || key === 'hierarchy') {
      this.SetViewMode(key);
    }
  }

  /** Type-safe adapter for `<mj-dropdown>` sort selection changes. */
  public OnSortDropdownChange(value: unknown): void {
    if (typeof value === 'string' && value.length > 0) {
      this.SelectedSort = value;
      this.OnSortChange(value);
    }
  }

  /** @deprecated Use {@link SetViewMode}. */
  setViewMode(mode: ViewMode) {
    return this.SetViewMode(mode);
  }

  /** View-mode options for the shared <mj-view-toggle>. */
  public readonly ListViewOptions = [
    { key: 'table',     icon: 'fa-solid fa-table-list',  title: 'Table view' },
    { key: 'card',      icon: 'fa-solid fa-grip',        title: 'Card view' },
    { key: 'hierarchy', icon: 'fa-solid fa-folder-tree', title: 'Category view' },
  ];

  /** @deprecated Use {@link ListViewOptions}. */
  public get listViewOptions() {
    return this.ListViewOptions;
  }

  /** Values record consumed by the centralized <mj-filter-panel>. */
  public get ListFilterValues(): Record<string, unknown> {
    return {
      selectedOwner: this.SelectedOwner,
      selectedEntity: this.SelectedEntity,
      favorites: this.ShowOnlyFavorites ? 'favorites' : 'all',
      refresh: this.RefreshFilter,
    };
  }

  /** @deprecated Use {@link ListFilterValues}. */
  public get listFilterValues(): Record<string, unknown> {
    return this.ListFilterValues;
  }

  /** Field config consumed by the centralized <mj-filter-panel>. */
  public get ListFilterFields(): FilterFieldConfig[] {
    return [
      {
        key: 'selectedOwner',
        type: 'dropdown',
        label: 'Owner',
        icon: 'fa-solid fa-user',
        options: this.OwnerOptions.map(o => ({ text: o.name, value: o.value })),
      },
      {
        key: 'selectedEntity',
        type: 'dropdown',
        label: 'Entity',
        icon: 'fa-solid fa-table',
        filterable: this.EntityOptions.length > 10,
        options: this.EntityOptions.map(o => ({ text: o.name, value: o.value })),
      },
      {
        key: 'favorites',
        type: 'chips',
        label: 'Favorites',
        chipOptions: [
          { text: 'All lists', value: 'all' },
          { text: 'Favorites only', value: 'favorites' },
        ],
      },
      {
        key: 'refresh',
        type: 'chips',
        label: 'Refresh',
        chipOptions: [
          { text: `All (${this.RefreshCounts.All})`, value: 'all' },
          { text: `Self-updating (${this.RefreshCounts.SelfUpdating})`, value: 'self-updating' },
          { text: `Static (${this.RefreshCounts.Static})`, value: 'static' },
          { text: `Needs attention (${this.RefreshCounts.Attention})`, value: 'attention' },
        ],
      },
    ];
  }

  /** @deprecated Use {@link ListFilterFields}. */
  public get listFilterFields(): FilterFieldConfig[] {
    return this.ListFilterFields;
  }

  /** Receive popover updates and apply them. */
  public OnFilterValuesChange(values: Record<string, unknown>): void {
    this.SelectedOwner  = (values['selectedOwner']  as string) ?? 'mine';
    this.SelectedEntity = (values['selectedEntity'] as string) ?? 'all';
    this.ShowOnlyFavorites = values['favorites'] === 'favorites';
    this.RefreshFilter = toRefreshFilter(values['refresh']);
    this.persistFavoritesFilter();
    this.syncBrowseState();
    this.applyFilters();
    this.buildCategoryTree();
    this.publishAgentContext();
  }

  /** @deprecated Use {@link OnFilterValuesChange}. */
  public onFilterValuesChange(values: Record<string, unknown>): void {
    return this.OnFilterValuesChange(values);
  }

  /** Reset the popover's own fields (Owner · Entity · Favorites); leaves search + tags alone. */
  public ResetPopoverFilters(): void {
    this.SelectedOwner = 'mine';
    this.SelectedEntity = 'all';
    this.ShowOnlyFavorites = false;
    this.RefreshFilter = 'all';
    this.persistFavoritesFilter();
    this.applyFilters();
    this.buildCategoryTree();
  }

  /** @deprecated Use {@link ResetPopoverFilters}. */
  public resetPopoverFilters(): void {
    return this.ResetPopoverFilters();
  }

  /** Active popover-field count for the badge (Owner + Entity; excludes search). */
  public get ActiveFilterCount(): number {
    let n = 0;
    if (this.SelectedOwner  && this.SelectedOwner  !== 'mine') n++;
    if (this.SelectedEntity && this.SelectedEntity !== 'all')  n++;
    if (this.RefreshFilter !== 'all') n++;
    return n;
  }

  /** Total active filters (Owner + Entity + Favorites + Tags) — drives the Filter button badge. */
  public get TotalActiveFilterCount(): number {
    return this.ActiveFilterCount + (this.ShowOnlyFavorites ? 1 : 0) + this.TagFilters.length;
  }

  /** Clear every filter (Owner · Entity · Favorites · Tags). Leaves search. */
  public ClearAllAppliedFilters(): void {
    this.SelectedOwner = 'mine';
    this.SelectedEntity = 'all';
    this.ShowOnlyFavorites = false;
    this.RefreshFilter = 'all';
    this.persistFavoritesFilter();
    this.TagFilters = [];
    void this.recomputeTagMembership();
    this.buildCategoryTree();
    this.publishAgentContext();
  }

  /** @deprecated Use {@link ClearAllAppliedFilters}. */
  public clearAllAppliedFilters(): void {
    return this.ClearAllAppliedFilters();
  }

  OnSearchChange(term: string) {
    this.SearchTerm = term;
    this.syncBrowseState();
    this.applyFilters();
    this.buildCategoryTree();
    this.publishAgentContext();
    this.cdr.markForCheck();
  }

  /** @deprecated Use {@link OnSearchChange}. */
  onSearchChange(term: string) {
    return this.OnSearchChange(term);
  }

  OnEntityFilterChange(_value: string) {
    this.applyFilters();
    this.buildCategoryTree();
  }

  /** @deprecated Use {@link OnEntityFilterChange}. */
  onEntityFilterChange(_value: string) {
    return this.OnEntityFilterChange(_value);
  }

  OnOwnerFilterChange(_value: string) {
    this.applyFilters();
    this.buildCategoryTree();
  }

  /** @deprecated Use {@link OnOwnerFilterChange}. */
  onOwnerFilterChange(_value: string) {
    return this.OnOwnerFilterChange(_value);
  }

  OnSortChange(_value: string) {
    this.applyFilters();
    this.buildCategoryTree();
    this.publishAgentContext();
    this.cdr.markForCheck();
  }

  /** @deprecated Use {@link OnSortChange}. */
  onSortChange(_value: string) {
    return this.OnSortChange(_value);
  }

  ClearSearch() {
    this.SearchTerm = '';
    this.applyFilters();
    this.buildCategoryTree();
  }

  /** @deprecated Use {@link ClearSearch}. */
  clearSearch() {
    return this.ClearSearch();
  }

  ClearFilters() {
    // Reset EVERY dimension applyFilters() narrows on — search, owner, entity,
    // favorites, and tags — so the empty-state "Reset filters" CTA actually clears
    // the no-results state (favorites/tags were previously left active).
    this.SearchTerm = '';
    this.SelectedEntity = 'all';
    this.SelectedOwner = 'mine';
    this.ShowOnlyFavorites = false;
    this.RefreshFilter = 'all';
    this.persistFavoritesFilter();
    this.syncBrowseState();
    this.TagFilters = [];
    void this.recomputeTagMembership(); // empty tagFilters → clears tagFilteredListIds + re-applies
    this.buildCategoryTree();
  }

  /** @deprecated Use {@link ClearFilters}. */
  clearFilters() {
    return this.ClearFilters();
  }

  // ================================================================
  // Self-updating lists: refresh status, filter and attention banner
  // ================================================================

  /** The browse page's refresh filter (Filter panel → Refresh). */
  public RefreshFilter: ListRefreshFilter = 'all';

  /** Counts for the Refresh filter's chips, over every list the user can see. */
  public RefreshCounts: RefreshFilterCounts = { All: 0, SelfUpdating: 0, Static: 0, Attention: 0 };

  /** The user's own lists whose source changed or whose last refresh failed. */
  public AttentionItems: BrowseListItem[] = [];

  /** "24 lists you own or can edit. 9 refresh from a view or query." */
  public get BrowseSubtitle(): string {
    const total = this.AllLists.length;
    const linked = this.RefreshCounts.SelfUpdating;
    const lists = `${total} list${total === 1 ? '' : 's'} you own or can see.`;
    return linked > 0 ? `${lists} ${linked} refresh${linked === 1 ? 'es' : ''} from a view or query.` : lists;
  }

  public RefreshLabel(item: BrowseListItem): string {
    return item.refreshSummary ? RefreshStatusLabel(item.refreshSummary.Status) : '';
  }

  public RefreshTone(item: BrowseListItem): string {
    return item.refreshSummary ? RefreshStatusTone(item.refreshSummary.Status) : 'neutral';
  }

  public RefreshSource(item: BrowseListItem): string {
    return item.refreshSummary ? SourceLabel(item.refreshSummary) : '';
  }

  public AttentionText(item: BrowseListItem): string {
    return item.refreshSummary ? AttentionMessage(item.refreshSummary) : '';
  }

  /** True for a list linked to a source, which shows a refresh status pill. */
  public IsSelfUpdating(item: BrowseListItem): boolean {
    return !!item.refreshSummary && item.refreshSummary.Status !== 'Static';
  }

  /** Banner action: open the Refreshes section (switches section in hub, or opens standalone nav item). */
  public async OpenRefreshesPage(): Promise<void> {
    if (this.EmbeddedInHub) {
      this.OpenRefreshesRequested.emit();
      return;
    }
    const appId = this.Data?.Configuration?.applicationId || undefined;
    await this.navigationService.OpenNavItemByName('Refreshes', undefined, appId);
  }

  /** Banner action: show only the lists that need attention. */
  public ShowAttentionLists(): void {
    this.SelectedOwner = 'all';
    this.RefreshFilter = 'attention';
    this.applyFilters();
    this.buildCategoryTree();
    this.publishAgentContext();
    this.cdr.detectChanges();
  }

  /** Loads the refresh status of every self-updating list and attaches it to its row. */
  private async loadRefreshSummaries(): Promise<void> {
    try {
      this.listRefreshService.Provider = this.ProviderToUse;
      const summaries = await this.listRefreshService.LoadSummariesAsync();
      const byListID = IndexByUUID(summaries, (s: ListRefreshSummary) => s.ListID);
      for (const item of this.AllLists) {
        item.refreshSummary = byListID.Get(item.list.ID);
      }
      this.recomputeRefreshState();
      this.applyFilters();
      this.buildCategoryTree();
    } catch (error) {
      console.error('Error loading list refresh status:', error);
    } finally {
      this.cdr.detectChanges();
    }
  }

  private recomputeRefreshState(): void {
    this.RefreshCounts = CountRefreshFilters(this.AllLists.map(i => i.refreshSummary?.Status ?? null));
    this.AttentionItems = this.AllLists.filter(i => i.isOwner && !!i.refreshSummary && NeedsAttention(i.refreshSummary.Status));
  }

  private applyFilters() {
    let result = [...this.AllLists];

    // Owner filter
    if (this.SelectedOwner === 'mine') {
      result = result.filter(item => item.isOwner);
    } else if (this.SelectedOwner === 'others') {
      result = result.filter(item => !item.isOwner);
    }

    // Search filter
    if (this.SearchTerm) {
      const term = this.SearchTerm.toLowerCase();
      result = result.filter(item =>
        item.list.Name.toLowerCase().includes(term) ||
        (item.list.Description && item.list.Description.toLowerCase().includes(term)) ||
        item.entityName.toLowerCase().includes(term) ||
        item.ownerName.toLowerCase().includes(term)
      );
    }

    // Entity filter
    if (this.SelectedEntity !== 'all') {
      result = result.filter(item => item.entityName === this.SelectedEntity);
    }

    // Tag filter (Phase 4.3 — intersection of all active tags).
    if (this.tagFilteredListIds !== null) {
      const matches = this.tagFilteredListIds;
      result = result.filter(item => matches.has(item.list.ID));
    }

    // Favorites-only toggle (Phase 5.3).
    if (this.ShowOnlyFavorites) {
      const favs = this.FavoriteListIds;
      result = result.filter(item => favs.has(item.list.ID));
    }

    // Refresh filter: self-updating / static / needs attention.
    if (this.RefreshFilter !== 'all') {
      result = result.filter(item => MatchesRefreshFilter(this.RefreshFilter, item.refreshSummary?.Status ?? null));
    }

    // Sort
    switch (this.SelectedSort) {
      case 'name':
        result.sort((a, b) => a.list.Name.localeCompare(b.list.Name));
        break;
      case 'updated':
        result.sort((a, b) => {
          const dateA = new Date(a.list.__mj_UpdatedAt).getTime();
          const dateB = new Date(b.list.__mj_UpdatedAt).getTime();
          return dateB - dateA;
        });
        break;
      case 'items':
        result.sort((a, b) => b.itemCount - a.itemCount);
        break;
      case 'entity':
        result.sort((a, b) => a.entityName.localeCompare(b.entityName));
        break;
    }

    this.FilteredLists = result;
  }

  ToggleCategory(node: CategoryNode) {
    node.isExpanded = !node.isExpanded;
  }

  /** @deprecated Use {@link ToggleCategory}. */
  toggleCategory(node: CategoryNode) {
    return this.ToggleCategory(node);
  }

  GetListCountInCategory(node: CategoryNode): number {
    let count = node.lists.length;
    for (const child of node.children) {
      count += this.GetListCountInCategory(child);
    }
    return count;
  }

  /** @deprecated Use {@link GetListCountInCategory}. */
  getListCountInCategory(node: CategoryNode): number {
    return this.GetListCountInCategory(node);
  }

  GetEntityColor(entityName: string): string {
    return this.entityColorMap.get(entityName) || '#607D8B';
  }

  /** @deprecated Use {@link GetEntityColor}. */
  getEntityColor(entityName: string): string {
    return this.GetEntityColor(entityName);
  }

  GetEntityIcon(entityName: string): string {
    return this.entityIconMap.get(entityName) || 'fa-solid fa-table';
  }

  /** @deprecated Use {@link GetEntityIcon}. */
  getEntityIcon(entityName: string): string {
    return this.GetEntityIcon(entityName);
  }

  private generateEntityColor(entityName: string): string {
    let hash = 0;
    for (let i = 0; i < entityName.length; i++) {
      hash = entityName.charCodeAt(i) + ((hash << 5) - hash);
    }
    const colors = [
      '#2196F3', '#4CAF50', '#FF9800', '#9C27B0', '#F44336',
      '#00BCD4', '#795548', '#607D8B', '#E91E63', '#3F51B5'
    ];
    return colors[Math.abs(hash) % colors.length];
  }

  formatDate(date: Date): string {
    if (!date) return '';
    const now = new Date();
    const d = new Date(date);
    const diffMs = now.getTime() - d.getTime();
    const diffDays = Math.floor(diffMs / (1000 * 60 * 60 * 24));

    if (diffDays === 0) return 'Today';
    if (diffDays === 1) return 'Yesterday';
    if (diffDays < 7) return `${diffDays} days ago`;
    return d.toLocaleDateString();
  }

  OpenList(item: BrowseListItem) {
    const appId = this.Data?.Configuration?.applicationId || '';
    this.tabService.OpenList(item.list.ID, item.list.Name, appId);
  }

  /** @deprecated Use {@link OpenList}. */
  openList(item: BrowseListItem) {
    return this.OpenList(item);
  }

  /**
   * Handle a tag chip click on a list card — adds the tag to the
   * filter row (multi-tag = AND). Wired by Phase 4.3; the chip
   * component emits the (TagID, Name) pair so we can both display
   * the chip name and filter by ID.
   */
  OnCardTagClicked(payload: { TagID: string; Name: string }): void {
    if (this.TagFilters.some((f) => f.TagID === payload.TagID)) return;
    this.TagFilters = [...this.TagFilters, payload];
    void this.recomputeTagMembership();
  }

  /** @deprecated Use {@link OnCardTagClicked}. */
  onCardTagClicked(payload: { TagID: string; Name: string }): void {
    return this.OnCardTagClicked(payload);
  }

  /** Remove a tag from the filter row. */
  RemoveTagFilter(tagId: string): void {
    this.TagFilters = this.TagFilters.filter((f) => f.TagID !== tagId);
    void this.recomputeTagMembership();
  }

  /** @deprecated Use {@link RemoveTagFilter}. */
  removeTagFilter(tagId: string): void {
    return this.RemoveTagFilter(tagId);
  }

  /** Clear all active tag filters. */
  ClearTagFilters(): void {
    this.TagFilters = [];
    this.tagFilteredListIds = null;
    this.applyFilters();
  }

  /** @deprecated Use {@link ClearTagFilters}. */
  clearTagFilters(): void {
    return this.ClearTagFilters();
  }

  /**
   * Resolve which lists have ALL active tags. Done server-side so the
   * filter works regardless of which lists the user has scrolled past.
   * Result is cached on `tagFilteredListIds`; `applyFilters` consumes it.
   */
  private async recomputeTagMembership(): Promise<void> {
    if (this.TagFilters.length === 0) {
      this.tagFilteredListIds = null;
      this.applyFilters();
      return;
    }
    try {
      const md = this.ProviderToUse;
      const listsEntity = md.Entities.find((e) => e.Name === 'MJ: Lists');
      if (!listsEntity) {
        this.tagFilteredListIds = new Set();
        this.applyFilters();
        return;
      }
      const tagIds = this.TagFilters.map((f) => `'${f.TagID}'`).join(',');
      const rv = RunView.FromMetadataProvider(md);
      const result = await rv.RunView<{ RecordID: string; TagID: string }>({
        EntityName: 'MJ: Tagged Items',
        ExtraFilter: `EntityID='${listsEntity.ID}' AND TagID IN (${tagIds})`,
        Fields: ['RecordID', 'TagID'],
        ResultType: 'simple',
      });
      // Intersection: count tag hits per list, keep only those with
      // exactly `tagFilters.length` matches (one per required tag).
      const counts = new Map<string, number>();
      for (const row of result.Results ?? []) {
        const id = String(row.RecordID);
        counts.set(id, (counts.get(id) ?? 0) + 1);
      }
      const required = this.TagFilters.length;
      const matches = new Set<string>();
      for (const [id, count] of counts) {
        if (count >= required) matches.add(id);
      }
      this.tagFilteredListIds = matches;
    } catch (e) {
      // On failure, fall back to "no match" so the user sees an empty
      // state rather than every list — avoids leaking unfiltered data
      // when the filter intent failed silently.
      this.tagFilteredListIds = new Set();
    }
    this.applyFilters();
    this.cdr.markForCheck();
  }

  /**
   * Load the current user's favorite lists into `favoriteListIds`.
   * Cheap — typically <100 rows per user. Driven by the `MJ: User
   * Favorites` entity scoped by the Lists EntityID. Best-effort: on
   * failure the star icons just stay dim.
   */
  private async loadFavorites(): Promise<void> {
    try {
      const md = this.ProviderToUse;
      const listsEntity = md.Entities.find((e) => e.Name === 'MJ: Lists');
      if (!listsEntity || !md.CurrentUser) return;
      const rv = RunView.FromMetadataProvider(md);
      const result = await rv.RunView<{ RecordID: string }>({
        EntityName: 'MJ: User Favorites',
        ExtraFilter: `UserID='${md.CurrentUser.ID}' AND EntityID='${listsEntity.ID}'`,
        Fields: ['RecordID'],
        ResultType: 'simple',
      });
      this.FavoriteListIds = new Set((result.Results ?? []).map((r) => String(r.RecordID)));
    } catch {
      // Silent — favorites are a polish feature, not load-bearing.
      this.FavoriteListIds = new Set();
    } finally {
      this.cdr.markForCheck();
    }
  }

  /**
   * Toggle a list's favorite state. Optimistic: flips the local Set
   * first, then writes through. Reverts on failure.
   */
  async ToggleFavorite(event: Event, item: BrowseListItem): Promise<void> {
    event.stopPropagation();
    const wasFav = this.FavoriteListIds.has(item.list.ID);
    // Optimistic update.
    if (wasFav) this.FavoriteListIds.delete(item.list.ID);
    else this.FavoriteListIds.add(item.list.ID);
    // Re-trigger filter recompute since the favorites-only toggle
    // may be on.
    this.applyFilters();

    try {
      const md = this.ProviderToUse;
      const listsEntity = md.Entities.find((e) => e.Name === 'MJ: Lists');
      if (!listsEntity || !md.CurrentUser) throw new Error('Cannot resolve user favorites entity');

      if (wasFav) {
        // Find + delete the existing favorite row.
        const rv = RunView.FromMetadataProvider(md);
        const result = await rv.RunView<MJUserFavoriteEntity>({
          EntityName: 'MJ: User Favorites',
          ExtraFilter:
            `UserID='${md.CurrentUser.ID}' AND EntityID='${listsEntity.ID}' AND RecordID='${item.list.ID}'`,
          ResultType: 'entity_object',
        });
        for (const row of result.Results ?? []) await row.Delete();
      } else {
        const fav = await md.GetEntityObject<MJUserFavoriteEntity>('MJ: User Favorites', md.CurrentUser);
        fav.NewRecord();
        fav.UserID = md.CurrentUser.ID;
        fav.EntityID = listsEntity.ID;
        fav.RecordID = item.list.ID;
        await fav.Save();
      }
    } catch {
      // Revert on failure.
      if (wasFav) this.FavoriteListIds.add(item.list.ID);
      else this.FavoriteListIds.delete(item.list.ID);
      this.applyFilters();
    } finally {
      this.cdr.markForCheck();
    }
  }

  /** @deprecated Use {@link ToggleFavorite}. */
  async toggleFavorite(event: Event, item: BrowseListItem): Promise<void> {
    return this.ToggleFavorite(event, item);
  }

  IsFavorite(listId: string): boolean {
    return this.FavoriteListIds.has(listId);
  }

  /** @deprecated Use {@link IsFavorite}. */
  isFavorite(listId: string): boolean {
    return this.IsFavorite(listId);
  }

  ToggleShowOnlyFavorites(): void {
    this.ShowOnlyFavorites = !this.ShowOnlyFavorites;
    this.applyFilters();
  }

  /** @deprecated Use {@link ToggleShowOnlyFavorites}. */
  toggleShowOnlyFavorites(): void {
    return this.ToggleShowOnlyFavorites();
  }

  OpenListMenu(event: Event, item: BrowseListItem) {
    event.stopPropagation();
    const mouseEvent = event as MouseEvent;
    this.SelectedContextItem = item;
    this.ContextMenuX = mouseEvent.clientX;
    this.ContextMenuY = mouseEvent.clientY;
    // Fast path: owners always have full capabilities. Avoid an extra
    // permission-resolve round trip for the common case.
    if (item.isOwner) {
      this.ContextItemCapabilities = CapabilitiesForLevel('Owner');
      this.ShowContextMenu = true;
      return;
    }
    // Render the menu immediately with a conservative viewer-level cap
    // set, then refine via async resolve. The flicker is a single tick
    // — and viewers/editors stay correctly gated even if resolve fails.
    const cached = this.capabilityCache.get(item.list.ID);
    if (cached !== undefined) {
      this.ContextItemCapabilities = CapabilitiesForLevel(cached);
    } else {
      this.ContextItemCapabilities = CapabilitiesForLevel('View');
      void this.refineContextCapabilities(item.list.ID);
    }
    this.ShowContextMenu = true;
  }

  /** @deprecated Use {@link OpenListMenu}. */
  openListMenu(event: Event, item: BrowseListItem) {
    return this.OpenListMenu(event, item);
  }

  /** Resolve the current user's permission level for a list and update
   *  the open context menu in place. Cached so re-opening the same menu
   *  doesn't re-hit the resolver. */
  private async refineContextCapabilities(listId: string): Promise<void> {
    try {
      const currentUserId = this.ProviderToUse.CurrentUser?.ID;
      if (!currentUserId) {
        // No user context — leave the conservative fallback in place.
        return;
      }
      // Go through the Angular sharing service rather than instantiating the
      // server-side `ListSharing` class directly. The service hits the GraphQL
      // surface, which is the only sanctioned client→server path; the server
      // package writes audit logs + permission rows that have no business
      // running in a browser bundle.
      const level = (await this.listSharingService.getUserPermissionLevel(listId, currentUserId)) as SharePermissionLevel | null;
      this.capabilityCache.set(listId, level);
      // Only mutate state if the user is still on this same menu — they
      // may have closed it before resolve finished.
      if (this.ShowContextMenu && this.SelectedContextItem && UUIDsEqual(this.SelectedContextItem.list.ID, listId)) {
        this.ContextItemCapabilities = CapabilitiesForLevel(level);
        this.cdr.detectChanges();
      }
    } catch {
      // Conservative fallback already applied at menu open time.
    }
  }

  CloseContextMenu() {
    this.ShowContextMenu = false;
    this.SelectedContextItem = null;
  }

  /** @deprecated Use {@link CloseContextMenu}. */
  closeContextMenu() {
    return this.CloseContextMenu();
  }

  CreateNewList() {
    this.EditingList = null;
    this.NewListName = '';
    this.NewListDescription = '';
    this.SelectedEntityId = '';
    this.EntitySearchTerm = '';
    this.SelectedCategoryId = null;
    this.ShowEntityDropdown = false;
    this.showCreateDialog = true;
    // Refresh categories so newly-created ones appear without a page
    // reload. Cheap RunView; runs in the background while the user is
    // typing the list name.
    void this.refreshCategoriesForDialog();
  }

  /** @deprecated Use {@link CreateNewList}. */
  createNewList() {
    return this.CreateNewList();
  }

  EditList() {
    if (!this.SelectedContextItem) return;

    const list = this.SelectedContextItem.list;
    this.EditingList = list;
    this.NewListName = list.Name;
    this.NewListDescription = list.Description || '';
    this.SelectedEntityId = list.EntityID;
    this.EntitySearchTerm = list.Entity || '';
    this.SelectedCategoryId = list.CategoryID || null;
    // Ensure no stale state from a previous Create attempt — the entity
    // dropdown portal renders at z-index 10002 and could otherwise sit on
    // top of the edit dialog and block interaction.
    this.ShowEntityDropdown = false;
    // Close the context menu BEFORE opening the dialog. Doing it after
    // leaves a one-tick window where both the menu and the modal-overlay
    // are stacked, and the menu's outer click-overlay can swallow the
    // first click into the form fields below it.
    this.CloseContextMenu();
    this.showCreateDialog = true;
    this.cdr.detectChanges();
    void this.refreshCategoriesForDialog();
  }

  /** @deprecated Use {@link EditList}. */
  editList() {
    return this.EditList();
  }

  /** Re-pull MJ: List Categories so the dropdown reflects any
   *  newly-created categories. Skips the round trip when nothing has
   *  changed since the last load — `categoriesDirty` is flipped on
   *  by the BaseEntity event subscription whenever a category row
   *  is saved/deleted, so the only times this actually fetches are
   *  (a) the first dialog open, and (b) after the user touched a
   *  category somewhere else. */
  private async refreshCategoriesForDialog(): Promise<void> {
    if (!this.categoriesDirty) return;
    try {
      const rv = RunView.FromMetadataProvider(this.ProviderToUse);
      const result = await rv.RunView<MJListCategoryEntity>({
        EntityName: 'MJ: List Categories',
        OrderBy: 'Name',
        ResultType: 'simple',
      });
      if (!result.Success) return;
      this.Categories = (result.Results ?? []) as MJListCategoryEntity[];
      this.categoryMap.clear();
      for (const cat of this.Categories) this.categoryMap.set(cat.ID, cat);
      this.FlatCategories = this.buildFlatCategories(this.Categories);
      this.categoriesDirty = false;
      this.cdr.detectChanges();
    } catch {
      // Best-effort — the dialog still works with the previously-loaded list.
    }
  }

  SelectEntity(entity: { ID: string; Name: string; DisplayName: string }) {
    this.SelectedEntityId = entity.ID;
    this.EntitySearchTerm = entity.DisplayName;
    this.ShowEntityDropdown = false;
  }

  /** @deprecated Use {@link SelectEntity}. */
  selectEntity(entity: { ID: string; Name: string; DisplayName: string }) {
    return this.SelectEntity(entity);
  }

  FilterEntities(term: string) {
    const lowerTerm = term.toLowerCase();
    this.FilteredEntitiesList = this.AvailableEntities.filter(e =>
      e.DisplayName.toLowerCase().includes(lowerTerm) ||
      e.Name.toLowerCase().includes(lowerTerm)
    );
    // Ensure dropdown is visible while typing
    if (!this.ShowEntityDropdown && term) {
      this.ShowEntityDropdown = true;
    }
    // Clear selection when user modifies the search text
    this.SelectedEntityId = '';
  }

  /** @deprecated Use {@link FilterEntities}. */
  filterEntities(term: string) {
    return this.FilterEntities(term);
  }

  OpenEntityDropdown(inputElement: HTMLInputElement) {
    const rect = inputElement.getBoundingClientRect();
    const viewportHeight = window.innerHeight;
    const dropdownHeight = 200;
    const spaceBelow = viewportHeight - rect.bottom;
    const openAbove = spaceBelow < dropdownHeight && rect.top > dropdownHeight;

    this.EntityDropdownPosition = {
      top: openAbove ? rect.top - dropdownHeight : rect.bottom,
      left: rect.left,
      width: rect.width,
      openAbove
    };
    this.ShowEntityDropdown = true;
    this.FilteredEntitiesList = [...this.AvailableEntities];
  }

  /** @deprecated Use {@link OpenEntityDropdown}. */
  openEntityDropdown(inputElement: HTMLInputElement) {
    return this.OpenEntityDropdown(inputElement);
  }

  CloseEntityDropdown() {
    this.ShowEntityDropdown = false;
  }

  /** @deprecated Use {@link CloseEntityDropdown}. */
  closeEntityDropdown() {
    return this.CloseEntityDropdown();
  }

  async DuplicateList() {
    if (!this.SelectedContextItem) return;

    const listToDuplicate = this.SelectedContextItem.list;
    this.CloseContextMenu();

    this.isLoading = true;
    this.cdr.detectChanges();

    try {
      const result = await CreateListsClient(this.ProviderToUse).DuplicateList(listToDuplicate.ID);
      const notice = DuplicateListNotice(result);
      this.notificationService.CreateSimpleNotification(notice.Message, notice.Style, notice.Duration);
      if (result.CreatedListId) await this.loadData();
    } catch (error) {
      console.error('Error duplicating list:', error);
      this.notificationService.CreateSimpleNotification('Error duplicating list. Please try again.', 'error', 4000);
    } finally {
      this.isLoading = false;
      this.cdr.detectChanges();
    }
  }

  /** @deprecated Use {@link DuplicateList}. */
  async duplicateList() {
    return this.DuplicateList();
  }

  ConfirmDeleteList() {
    if (!this.SelectedContextItem) return;
    this.ListToDelete = this.SelectedContextItem.list;
    this.DeleteListName = this.SelectedContextItem.list.Name;
    this.ShowDeleteConfirm = true;
    this.CloseContextMenu();
  }

  /** @deprecated Use {@link ConfirmDeleteList}. */
  confirmDeleteList() {
    return this.ConfirmDeleteList();
  }

  CancelDelete() {
    this.ShowDeleteConfirm = false;
    this.ListToDelete = null;
    this.DeleteListName = '';
  }

  /** @deprecated Use {@link CancelDelete}. */
  cancelDelete() {
    return this.CancelDelete();
  }

  async DeleteList() {
    if (!this.ListToDelete) return;

    const listToDelete = this.ListToDelete;
    const listName = listToDelete.Name;

    // Defense-in-depth: re-check the ownership rule before deleting so a stale/forced menu can't
    // bypass the gate. The server (MJListEntityServer.Delete) is the true enforcement point, but
    // failing fast here gives a clean message instead of a rejected server round-trip.
    if (!MJListEntityExtended.UserCanDelete(listToDelete.UserID, this.ProviderToUse.CurrentUser)) {
      this.notificationService.CreateSimpleNotification(
        `You don't have permission to delete "${listName}".`,
        'error', 6000,
      );
      return;
    }

    this.IsDeleting = true;
    this.cdr.detectChanges();

    try {
      const deleted = await listToDelete.Delete();
      if (deleted) {
        this.notificationService.CreateSimpleNotification(`"${listName}" deleted`, 'success', 3000);
        // Optimistic removal from local state so the card disappears
        // immediately. Without this, the user sees the just-deleted list
        // until loadData() rebuilds — and worse, can click Delete on it
        // again (which hangs because the in-memory entity still has the
        // now-deleted record's ID).
        const deletedId = listToDelete.ID;
        this.AllLists = this.AllLists.filter(item => !UUIDsEqual(item.list.ID, deletedId));
        this.applyFilters();
        this.buildCategoryTree();
        this.cdr.detectChanges();
      } else {
        const errorMessage = listToDelete.LatestResult?.CompleteMessage || 'Unknown error occurred';
        console.error('Failed to delete list:', listToDelete.LatestResult);
        this.notificationService.CreateSimpleNotification(`Failed to delete list: ${errorMessage}`, 'error', 6000);
      }
      this.CancelDelete();
      // Authoritative refresh — loadData() now sets BypassCache: true on
      // the 'MJ: Lists' RunView, so this no longer races the optimistic
      // local removal against a stale cache.
      void this.loadData();
    } catch (error) {
      console.error('Error deleting list:', error);
      const errorMessage = error instanceof Error ? error.message : String(error);
      this.notificationService.CreateSimpleNotification(`Error deleting list: ${errorMessage}`, 'error', 6000);
    } finally {
      this.IsDeleting = false;
      this.cdr.detectChanges();
    }
  }

  /** @deprecated Use {@link DeleteList}. */
  async deleteList() {
    return this.DeleteList();
  }

  CloseCreateDialog() {
    this.showCreateDialog = false;
    this.EditingList = null;
    this.ShowEntityDropdown = false;
  }

  /** @deprecated Use {@link CloseCreateDialog}. */
  closeCreateDialog() {
    return this.CloseCreateDialog();
  }

  async SaveList() {
    this.IsSaving = true;
    this.cdr.detectChanges();

    const isEditing = !!this.EditingList;
    const listName = this.NewListName;

    try {
      const md = this.ProviderToUse;
      let list: MJListEntity;

      if (this.EditingList) {
        list = this.EditingList;
      } else {
        list = await md.GetEntityObject<MJListEntity>('MJ: Lists', md.CurrentUser);
        list.UserID = md.CurrentUser!.ID;
        list.EntityID = this.SelectedEntityId;
      }

      list.Name = this.NewListName;
      list.Description = this.NewListDescription || null;
      list.CategoryID = this.SelectedCategoryId || null;

      const saved = await list.Save();
      if (saved) {
        this.notificationService.CreateSimpleNotification(
          isEditing ? `"${listName}" updated` : `"${listName}" created`,
          'success',
          3000
        );
        this.CloseCreateDialog();
        await this.loadData();
      } else {
        const errorMessage = list.LatestResult?.Message || 'Unknown error occurred';
        const action = isEditing ? 'update' : 'create';
        console.error(`Failed to ${action} list:`, list.LatestResult);
        this.notificationService.CreateSimpleNotification(
          `Failed to ${action} list: ${errorMessage}`,
          'error',
          6000
        );
      }
    } catch (error) {
      console.error('Error saving list:', error);
      const errorMessage = error instanceof Error ? error.message : String(error);
      this.notificationService.CreateSimpleNotification(`Error saving list: ${errorMessage}`, 'error', 6000);
    } finally {
      this.IsSaving = false;
      this.cdr.detectChanges();
    }
  }

  /** @deprecated Use {@link SaveList}. */
  async saveList() {
    return this.SaveList();
  }

  // Sharing methods
  OpenShareDialog() {
    if (!this.SelectedContextItem) return;

    const item = this.SelectedContextItem;
    this.ShareDialogConfig = {
      listId: item.list.ID,
      listName: item.list.Name,
      currentUserId: this.currentUserId,
      isOwner: item.isOwner
    };
    this.ShowShareDialog = true;
    this.CloseContextMenu();
  }

  /** @deprecated Use {@link OpenShareDialog}. */
  openShareDialog() {
    return this.OpenShareDialog();
  }

  OnShareComplete(_result: ListShareDialogResult) {
    this.ShowShareDialog = false;
    this.ShareDialogConfig = null;
    // Reload sharing info for all lists
    this.loadSharingInfo();
    this.cdr.detectChanges();
  }

  /** @deprecated Use {@link OnShareComplete}. */
  onShareComplete(_result: ListShareDialogResult) {
    return this.OnShareComplete(_result);
  }

  OnShareCancel() {
    this.ShowShareDialog = false;
    this.ShareDialogConfig = null;
  }

  /** @deprecated Use {@link OnShareCancel}. */
  onShareCancel() {
    return this.OnShareCancel();
  }

  /** "Manage Invitations" clicked inside the share dialog — opens a
   *  modal hosting `<mj-list-invitations>` for the same list. The
   *  share dialog is closed so dialogs don't visually stack. */
  OnManageInvitations() {
    if (!this.ShareDialogConfig) return;
    this.ActiveShareListId = this.ShareDialogConfig.listId;
    this.ActiveShareListName = this.ShareDialogConfig.listName;
    this.ShowShareDialog = false;
    this.ShowInvitationsDialog = true;
    this.cdr.detectChanges();
  }

  /** @deprecated Use {@link OnManageInvitations}. */
  onManageInvitations() {
    return this.OnManageInvitations();
  }

  CloseInvitationsDialog() {
    this.ShowInvitationsDialog = false;
    this.cdr.detectChanges();
  }

  /** @deprecated Use {@link CloseInvitationsDialog}. */
  closeInvitationsDialog() {
    return this.CloseInvitationsDialog();
  }

  /** "View audit log" link in share dialog. */
  OnViewAuditLog() {
    if (!this.ShareDialogConfig) return;
    this.ActiveShareListId = this.ShareDialogConfig.listId;
    this.ActiveShareListName = this.ShareDialogConfig.listName;
    this.ShowShareDialog = false;
    this.ShowAuditLogDialog = true;
    this.cdr.detectChanges();
  }

  /** @deprecated Use {@link OnViewAuditLog}. */
  onViewAuditLog() {
    return this.OnViewAuditLog();
  }

  CloseAuditLogDialog() {
    this.ShowAuditLogDialog = false;
    this.cdr.detectChanges();
  }

  /** @deprecated Use {@link CloseAuditLogDialog}. */
  closeAuditLogDialog() {
    return this.CloseAuditLogDialog();
  }

  private async loadSharingInfo() {
    // Load sharing summaries for all lists that the user owns
    const ownedLists = this.AllLists.filter(item => item.isOwner);

    for (const item of ownedLists) {
      try {
        const summary = await this.listSharingService.getListSharingSummary(item.list.ID);
        item.sharingInfo = summary;
      } catch (error) {
        console.error(`Error loading sharing info for list ${item.list.ID}:`, error);
      }
    }

    this.cdr.detectChanges();
  }

  async GetResourceDisplayName(_data: ResourceData): Promise<string> {
    return 'Lists';
  }

  async GetResourceIconClass(_data: ResourceData): Promise<string> {
    return 'fa-solid fa-list-check';
  }
}

/** A Filter panel value as a refresh filter; anything unknown means all. */
function toRefreshFilter(value: unknown): ListRefreshFilter {
  return value === 'self-updating' || value === 'static' || value === 'attention' ? value : 'all';
}
