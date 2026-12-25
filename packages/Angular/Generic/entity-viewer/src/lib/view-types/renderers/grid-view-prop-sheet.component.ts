import {
  ChangeDetectorRef,
  Component,
  EventEmitter,
  Input,
  OnChanges,
  OnDestroy,
  OnInit,
  Output,
  SimpleChanges,
  ViewEncapsulation,
  inject,
} from '@angular/core';
import { EntityInfo, LogError, type IMetadataProvider } from '@memberjunction/core';
import { UserInfoEngine } from '@memberjunction/core-entities';
import {
  BUILT_IN_VIEW_TYPE_NAMES,
  ClampMasterDetailMaxDepth,
  DEFAULT_MASTER_DETAIL_MAX_DEPTH,
  DetectSelfReferencingFields,
  MAX_MASTER_DETAIL_DEPTH_LIMIT,
  ResolveEffectiveDetailLayout,
  type BuiltInViewTypeName,
  type GridDetailDashboardPanelConfig,
  SanitizeDashboardDetailPanelConfig,
  type GridDetailFormContributionPanelConfig,
  type GridDetailNestedViewType,
  type GridDetailPanelConfig,
  type GridDetailPanelLayout,
  type GridDetailRecordOverviewMode,
  type GridDetailRecordOverviewPanelConfig,
  type GridDetailRelatedViewPanelConfig,
  type GridDetailSelfHierarchyPanelConfig,
  type GridMasterDetailSlotConfig,
  type GridViewConfigSpec,
  type SelfReferencingFieldMatch,
} from '@memberjunction/display-core';
import { MJGlobal, UUIDsEqual } from '@memberjunction/global';
import { BaseAngularComponent } from '@memberjunction/ng-base-types';
import {
  BaseGridDashboardDetailDriver,
  GRID_DASHBOARD_DETAIL_DRIVER_KEY,
  MJ_DASHBOARD_DETAIL_CATALOG_PROVIDER,
  type DashboardDetailCatalogProvider,
  type GridDashboardDetailCatalogItem,
  type GridDashboardDetailCatalogResult,
} from '@memberjunction/ng-data-viewer';
import {
  BaseFormDetailContributionDriver,
  DiscoverInboundRelationships,
  EntitySchemaAdapter,
  FORM_DETAIL_CONTRIBUTION_DRIVER_KEY,
  ListAccessibleSavedViewsForEntity,
  type FormDetailContributionDescriptor,
  type InboundRelationshipDescriptor,
  type InboundRelationshipKindBadge,
  type IMJDatasetSchema,
  type SavedViewSummaryOption,
} from '@memberjunction/viewing-core';
import { IViewPropSheet } from '../view-type.contracts';

/** `UserInfoEngine` preference key tracking first-time Master-Detail discovery dismissal. */
export const MASTER_DETAIL_DISCOVERY_SETTING_KEY = 'MJ.Grid.MasterDetailDiscoverySeen';

/** Option entry rendered inside the searchable Related Entity View picker. */
export interface RelatedEntityPickerOption {
  Key: string;
  RelatedEntityName: string;
  RelatedEntityID: string;
  DisplayLabel: string;
  KindBadge: InboundRelationshipKindBadge;
  Kind: InboundRelationshipDescriptor['Kind'];
  ForeignKeyField: string;
  ForeignKeyFields?: readonly string[];
  ParentKeyField?: string;
  JoinView?: string;
  JoinEntityJoinField?: string;
  JoinEntityInverseJoinField?: string;
  EntityIDFieldName?: string;
  ParentEntityID?: string;
  DefaultSavedViewID?: string;
}

const NESTED_VIEW_TYPE_OPTIONS: readonly BuiltInViewTypeName[] = BUILT_IN_VIEW_TYPE_NAMES;

/**
 * Reads whether the current user has already seen or dismissed the Grid Master-Detail
 * discovery callout from `UserInfoEngine.Instance` (never `localStorage`).
 */
export function HasSeenMasterDetailDiscovery(): boolean {
  try {
    const engine = UserInfoEngine.Instance;
    return engine?.GetSetting(MASTER_DETAIL_DISCOVERY_SETTING_KEY) === 'true';
  } catch {
    return false;
  }
}

const discoverySeenListeners = new Set<() => void>();

/** Subscribes to in-session dismissal notifications so zoneless/OnPush hosts clear badges immediately. */
export function OnMasterDetailDiscoverySeen(listener: () => void): () => void {
  discoverySeenListeners.add(listener);
  return () => discoverySeenListeners.delete(listener);
}

/**
 * Persists dismissal of the Grid Master-Detail discovery callout via `UserInfoEngine.Instance`
 * (never `localStorage`) and notifies subscribed hosts synchronously.
 */
export function MarkMasterDetailDiscoverySeen(): void {
  for (const listener of Array.from(discoverySeenListeners)) {
    listener();
  }
  const engine = UserInfoEngine.Instance;
  if (!engine) {
    return;
  }
  void engine.SetSetting(MASTER_DETAIL_DISCOVERY_SETTING_KEY, 'true').catch((err: unknown) => {
    LogError('Failed to persist Master-Detail discovery preference', undefined, err);
  });
}

/**
 * Configuration property sheet for {@link GridViewType} (`IViewPropSheet<GridViewConfigSpec>`).
 * Exposes Row Expansion (Master-Detail) with 1-click Smart Presets (Self-Hierarchy tree,
 * Record Overview, 4-channel Related Entity Views with Saved View + all 13 display modalities,
 * and Form Contributions), Stacked/Tabbed layout, Max Depth, `UserInfoEngine` first-time
 * discovery spotlight, and opt-in column filters.
 */
@Component({
  standalone: false,
  selector: 'mj-grid-view-prop-sheet',
  encapsulation: ViewEncapsulation.None,
  styleUrls: ['./grid-view-prop-sheet.component.css'],
  template: `
    <div class="grid-prop-sheet" data-testid="grid-prop-sheet">
      @if (ShowDiscoveryBanner) {
        <div class="grid-discovery-banner" role="region" aria-label="New feature: Expandable Rows" data-testid="master-detail-discovery-banner">
          <div class="grid-discovery-copy">
            <span class="grid-discovery-eyebrow">
              <span class="grid-discovery-pill">NEW</span>
              <span>Expandable Rows (Master-Detail)</span>
            </span>
            <p class="grid-discovery-desc">
              Click <strong>+</strong> on any row to show Record Overviews, Form Contributions, Saved Related Views, or Recursive Hierarchies right inside the grid.
            </p>
          </div>
          <button
            type="button"
            class="grid-discovery-dismiss"
            data-testid="master-detail-discovery-dismiss"
            (click)="DismissDiscovery()">
            Got it
          </button>
        </div>
      }

      <!-- Row Expansion (Master-Detail) Section -->
      <section class="grid-prop-section" aria-label="Row Expansion (Master-Detail)">
        <div class="grid-prop-section-header">
          <div>
            <h4 class="grid-prop-section-title">Row Expansion (Master-Detail)</h4>
            <p class="grid-prop-section-subtitle">
              Show an expander toggle on every row to drill into summaries, form panels, saved related views, or recursive trees.
            </p>
          </div>
          <label class="grid-toggle-row">
            <input
              type="checkbox"
              class="grid-toggle-input"
              data-testid="master-detail-enable-toggle"
              [checked]="MasterDetailEnabled"
              [disabled]="!CanEdit"
              (change)="OnToggleMasterDetailEvent($event)" />
            <span class="grid-field-label">Enable Expandable Rows</span>
          </label>
        </div>

        <!-- 1-Click Smart Presets -->
        <div class="grid-preset-row">
          @for (selfRef of SelfReferencingFields; track selfRef.FieldName) {
            <button
              type="button"
              class="grid-preset-chip is-highlight"
              [attr.data-testid]="'preset-self-hierarchy-' + selfRef.FieldName"
              [disabled]="!CanEdit"
              (click)="AddSelfHierarchyPreset(selfRef)">
              <i class="fa-solid fa-sitemap" aria-hidden="true"></i>
              <span>Enable Recursive Tree ({{ selfRef.FieldName }})</span>
            </button>
          }

          <button
            type="button"
            class="grid-preset-chip"
            data-testid="preset-add-overview"
            [disabled]="!CanEdit"
            (click)="AddRecordOverviewPanel()">
            <i class="fa-solid fa-id-card" aria-hidden="true"></i>
            <span>+ Record Overview</span>
          </button>

          @if (RelatedEntityOptions.length > 0) {
            <button
              type="button"
              class="grid-preset-chip"
              data-testid="preset-open-related-picker"
              [disabled]="!CanEdit"
              (click)="ToggleRelatedPicker()">
              <i class="fa-solid fa-diagram-project" aria-hidden="true"></i>
              <span>+ Related Entity View</span>
            </button>
          }

          @if (FormContributionOptions.length > 0) {
            <button
              type="button"
              class="grid-preset-chip"
              data-testid="preset-open-contribution-picker"
              [disabled]="!CanEdit"
              (click)="ToggleContributionPicker()">
              <i class="fa-solid fa-puzzle-piece" aria-hidden="true"></i>
              <span>+ Form Contribution</span>
            </button>
          }

          @if (HasDashboardOptions) {
            <button
              type="button"
              class="grid-preset-chip"
              data-testid="preset-open-dashboard-picker"
              [disabled]="!CanEdit"
              (click)="ToggleDashboardPicker()">
              <i class="fa-solid fa-gauge-high" aria-hidden="true"></i>
              <span>+ Record Dashboard</span>
            </button>
          }
        </div>

        <!-- Searchable Related Entity View Picker -->
        @if (ShowRelatedPicker && RelatedEntityOptions.length > 0) {
          <div class="grid-related-picker" data-testid="related-entity-picker">
            <input
              type="text"
              class="grid-related-search"
              data-testid="related-entity-search"
              placeholder="Search related entities, join fields, M:N, or polymorphic..."
              [(ngModel)]="RelatedSearchText" />

            <div class="grid-related-list" role="listbox" aria-label="Related entities">
              @for (opt of FilteredRelatedEntityOptions; track opt.Key) {
                <button
                  type="button"
                  role="option"
                  class="grid-related-option"
                  [class.selected]="SelectedRelatedKey === opt.Key"
                  [attr.aria-selected]="SelectedRelatedKey === opt.Key"
                  [attr.data-related-key]="opt.Key"
                  (click)="SelectRelatedOption(opt)">
                  <span class="grid-related-option-main">
                    <span>{{ opt.DisplayLabel }}</span>
                    <span class="grid-kind-badge" [attr.data-kind-badge]="opt.KindBadge">{{ opt.KindBadge }}</span>
                  </span>
                  <span class="grid-related-fk">{{ GetOptionFkSummary(opt) }}</span>
                </button>
              }
            </div>

            <div class="grid-picker-grid">
              <div class="grid-field-group">
                <label class="grid-field-label" for="grid-rel-saved-view">Saved View</label>
                <select
                  id="grid-rel-saved-view"
                  class="grid-select"
                  data-testid="related-saved-view-select"
                  [ngModel]="RelatedDraftSavedViewId"
                  (ngModelChange)="OnDraftSavedViewChange($event)">
                  <option value="">Default View</option>
                  @for (sv of SelectedOptionSavedViews; track sv.ID) {
                    <option [value]="sv.ID">{{ sv.Name }} ({{ sv.ViewTypeName }})</option>
                  }
                </select>
              </div>
              <div class="grid-field-group">
                <label class="grid-field-label" for="grid-rel-modality">Display As</label>
                <select
                  id="grid-rel-modality"
                  class="grid-select"
                  data-testid="related-modality-select"
                  [(ngModel)]="RelatedDraftViewType">
                  @if (RelatedDraftSavedViewId) {
                    <option value="inherit">Inherit from Saved View</option>
                  }
                  @for (vt of NestedViewTypeOptions; track vt) {
                    <option [value]="vt">{{ vt }}</option>
                  }
                </select>
              </div>
            </div>

            <div class="grid-field-group">
              <label class="grid-field-label" for="grid-rel-title">Optional Panel Label</label>
              <input
                id="grid-rel-title"
                type="text"
                class="grid-input"
                data-testid="related-title-input"
                placeholder="Default: entity or saved view name"
                [(ngModel)]="RelatedDraftTitle" />
            </div>

            <label class="grid-inline-check">
              <input
                type="checkbox"
                class="grid-toggle-input"
                data-testid="related-allow-nested-checkbox"
                [(ngModel)]="RelatedDraftAllowNested" />
              <span>Allow nested expansion inside this related view</span>
            </label>

            <div class="grid-picker-actions">
              <button
                type="button"
                class="grid-btn-primary"
                data-testid="related-add-confirm-btn"
                [disabled]="!SelectedRelatedOption"
                (click)="ConfirmAddRelatedPanel()">
                Add Panel
              </button>
              <button
                type="button"
                class="grid-btn-secondary"
                (click)="ShowRelatedPicker = false">
                Cancel
              </button>
            </div>
          </div>
        }

        <!-- Searchable Form Contribution Picker -->
        @if (ShowContributionPicker && FormContributionOptions.length > 0) {
          <div class="grid-related-picker" data-testid="form-contribution-picker">
            <input
              type="text"
              class="grid-related-search"
              data-testid="form-contribution-search"
              placeholder="Search form panels, overviews, or custom widgets..."
              [(ngModel)]="ContributionSearchText" />

            <div class="grid-related-list" role="listbox" aria-label="Form contributions">
              @for (c of FilteredContributionOptions; track GetContributionTrackKey(c)) {
                <button
                  type="button"
                  role="option"
                  class="grid-related-option"
                  [class.selected]="SelectedContributionKey === GetContributionTrackKey(c)"
                  [attr.aria-selected]="SelectedContributionKey === GetContributionTrackKey(c)"
                  [attr.data-contribution-key]="c.ContributionKey"
                  (click)="SelectContributionOption(c)">
                  <span class="grid-related-option-main">
                    <i [class]="c.Icon" class="grid-contribution-icon" aria-hidden="true"></i>
                    <span>{{ c.Title }}</span>
                  </span>
                  <span class="grid-kind-badge" [attr.data-kind-badge]="c.CategoryBadge">{{ c.CategoryBadge }}</span>
                </button>
              }
            </div>

            <div class="grid-field-group">
              <label class="grid-field-label" for="grid-contrib-title">Optional Panel Label</label>
              <input
                id="grid-contrib-title"
                type="text"
                class="grid-input"
                data-testid="contribution-title-input"
                placeholder="Default: contribution title"
                [(ngModel)]="ContributionDraftTitle" />
            </div>

            <div class="grid-picker-actions">
              <button
                type="button"
                class="grid-btn-primary"
                data-testid="contribution-add-confirm-btn"
                [disabled]="!SelectedContributionOption"
                (click)="ConfirmAddContributionPanel()">
                Add Form Panel
              </button>
              <button
                type="button"
                class="grid-btn-secondary"
                (click)="ShowContributionPicker = false">
                Cancel
              </button>
            </div>
          </div>
        }

        <!-- Searchable Entity-Bound Record Dashboard Picker (Direct PK + Related FK) -->
        @if (ShowDashboardPicker && HasDashboardOptions) {
          <div class="grid-related-picker" data-testid="dashboard-detail-picker">
            <input
              type="text"
              class="grid-related-search"
              data-testid="dashboard-detail-search"
              placeholder="Search record dashboards..."
              [(ngModel)]="DashboardSearchText" />

            <div class="grid-related-list" role="listbox" aria-label="Entity-bound record dashboards">
              @if (FilteredDirectDashboards.length > 0) {
                <div class="grid-picker-group-label" data-testid="dashboard-direct-group">
                  Direct Record Dashboards for {{ Entity?.DisplayNameOrName || Entity?.Name }}
                </div>
                @for (d of FilteredDirectDashboards; track d.DashboardID) {
                  <button
                    type="button"
                    role="option"
                    class="grid-related-option"
                    [attr.data-testid]="'dashboard-direct-opt-' + d.DashboardID"
                    (click)="AddMatchedDashboardPanel(d)">
                    <span class="grid-related-option-main">
                      <i class="fa-solid fa-gauge-high grid-contribution-icon" aria-hidden="true"></i>
                      <span>{{ d.DashboardName }}</span>
                      <span class="grid-kind-badge" data-kind-badge="Record Dashboard">Direct PK</span>
                    </span>
                    <span class="grid-related-fk">{{ d.Description || ('Auto-binds ' + d.BoundEntityName + ' primary key') }}</span>
                  </button>
                }
              }

              @if (FilteredForeignKeyDashboards.length > 0) {
                <div class="grid-picker-group-label" data-testid="dashboard-fk-group">
                  Related Entity Dashboards (via Foreign Keys)
                </div>
                @for (d of FilteredForeignKeyDashboards; track d.DashboardID + '::' + (d.SourceForeignKeyField || '')) {
                  <button
                    type="button"
                    role="option"
                    class="grid-related-option"
                    [attr.data-testid]="'dashboard-fk-opt-' + d.DashboardID + '-' + (d.SourceForeignKeyField || '')"
                    (click)="AddMatchedDashboardPanel(d)">
                    <span class="grid-related-option-main">
                      <i class="fa-solid fa-link grid-contribution-icon" aria-hidden="true"></i>
                      <span>{{ d.DashboardName }}</span>
                      <span class="grid-kind-badge" data-kind-badge="FK Dashboard">via {{ d.SourceForeignKeyField }}</span>
                    </span>
                    <span class="grid-related-fk">{{ d.SourceForeignKeyDisplayName || d.SourceForeignKeyField }} → {{ d.BoundEntityName }}</span>
                  </button>
                }
              }

              @if (FilteredDirectDashboards.length === 0 && FilteredForeignKeyDashboards.length === 0) {
                <div class="grid-empty-panels">No matching record dashboards.</div>
              }
            </div>

            <div class="grid-picker-actions">
              <button
                type="button"
                class="grid-btn-secondary"
                (click)="ShowDashboardPicker = false">
                Close
              </button>
            </div>
          </div>
        }

        <!-- Unified Schema-Driven Interop (Related Queries, Binding Mapper & Row 1 Test) -->
        @if (MasterDetailEnabled && EntityDatasetSchema) {
          <div class="grid-shared-md-sheet" data-testid="grid-shared-master-detail-sheet">
            <mj-master-detail-prop-sheet
              [Provider]="ProviderToUse"
              [Schema]="EntityDatasetSchema"
              [Config]="MasterDetailSlotConfig"
              [ShowDiscoveryBanner]="false"
              [ShowEnableToggle]="false"
              [ShowExistingPanels]="false"
              (ConfigChange)="OnSharedMasterDetailConfigChange($event)">
            </mj-master-detail-prop-sheet>
          </div>
        }

        <!-- Configured Panels List -->
        @if (MasterDetailEnabled) {
          <div class="grid-panel-list" data-testid="master-detail-panel-list">
            @if (Panels.length === 0) {
              <div class="grid-empty-panels">
                No custom panels configured yet — expanding a row will display a smart Record Overview automatically.
              </div>
            } @else {
              @for (panel of Panels; track panel.id; let idx = $index) {
                @if (panel.type !== 'related-query') {
                <div class="grid-panel-card" [attr.data-panel-id]="panel.id">
                  <div class="grid-panel-card-top">
                    <div class="grid-panel-card-meta">
                      <span class="grid-panel-type-pill">{{ GetPanelTypeLabel(panel) }}</span>
                      <span class="grid-panel-card-title">{{ GetPanelTitle(panel) }}</span>
                      @if (panel.type === 'related-view') {
                        <span class="grid-panel-card-sub">{{ GetRelatedPanelCardSub(panel) }}</span>
                      } @else if (panel.type === 'self-hierarchy') {
                        <span class="grid-panel-card-sub">via {{ panel.parentKeyField }}</span>
                      } @else if (panel.type === 'form-contribution') {
                        <span class="grid-panel-card-sub">{{ panel.source === 'metadata' ? 'Custom Widget' : 'Form Panel' }}</span>
                      } @else if (panel.type === 'dashboard') {
                        <span class="grid-panel-card-sub">{{ panel.sourceForeignKeyField ? (panel.boundEntityName + ' via ' + panel.sourceForeignKeyField) : (panel.boundEntityName + ' · Primary Key') }}</span>
                      }
                    </div>
                    <div class="grid-panel-actions">
                      <button
                        type="button"
                        class="grid-icon-btn"
                        title="Move panel up"
                        [disabled]="!CanEdit || idx === 0"
                        (click)="MovePanel(idx, -1)">
                        <i class="fa-solid fa-arrow-up" aria-hidden="true"></i>
                      </button>
                      <button
                        type="button"
                        class="grid-icon-btn"
                        title="Move panel down"
                        [disabled]="!CanEdit || idx === Panels.length - 1"
                        (click)="MovePanel(idx, 1)">
                        <i class="fa-solid fa-arrow-down" aria-hidden="true"></i>
                      </button>
                      <button
                        type="button"
                        class="grid-icon-btn danger"
                        title="Remove panel"
                        [disabled]="!CanEdit"
                        (click)="RemovePanel(idx)">
                        <i class="fa-solid fa-trash-can" aria-hidden="true"></i>
                      </button>
                    </div>
                  </div>

                  @if (panel.type === 'record-overview') {
                    <div class="grid-panel-inline-options">
                      <label class="grid-inline-check">
                        <span>Mode</span>
                        <select
                          class="grid-select"
                          [disabled]="!CanEdit"
                          [ngModel]="panel.mode ?? 'summary'"
                          (ngModelChange)="UpdateOverviewPanel(idx, { mode: $event })">
                          <option value="summary">Summary</option>
                          <option value="form-section">Form Section</option>
                        </select>
                      </label>
                      <label class="grid-inline-check">
                        <span>Columns</span>
                        <select
                          class="grid-select"
                          [disabled]="!CanEdit"
                          [ngModel]="panel.columns ?? 3"
                          (ngModelChange)="UpdateOverviewPanel(idx, { columns: +$event === 2 ? 2 : +$event === 4 ? 4 : 3 })">
                          <option [value]="2">2</option>
                          <option [value]="3">3</option>
                          <option [value]="4">4</option>
                        </select>
                      </label>
                      <label class="grid-inline-check">
                        <input
                          type="checkbox"
                          class="grid-toggle-input"
                          [disabled]="!CanEdit"
                          [checked]="panel.showOpenRecordButton !== false"
                          (change)="OnToggleOverviewOpenButton(idx, $event)" />
                        <span>Show Open Record button</span>
                      </label>
                    </div>
                  } @else if (panel.type === 'related-view') {
                    <div class="grid-panel-inline-options">
                      <label class="grid-inline-check">
                        <span>Saved View</span>
                        <select
                          class="grid-select"
                          [attr.data-testid]="'panel-saved-view-select-' + panel.id"
                          [disabled]="!CanEdit"
                          [ngModel]="panel.savedViewId ?? ''"
                          (ngModelChange)="OnPanelSavedViewChange(idx, $event)">
                          <option value="">Default View</option>
                          @for (sv of GetSavedViewsForEntityName(panel.relatedEntityName); track sv.ID) {
                            <option [value]="sv.ID">{{ sv.Name }} ({{ sv.ViewTypeName }})</option>
                          }
                        </select>
                      </label>
                      <label class="grid-inline-check">
                        <span>Display As</span>
                        <select
                          class="grid-select"
                          [attr.data-testid]="'panel-view-type-select-' + panel.id"
                          [disabled]="!CanEdit"
                          [ngModel]="panel.viewType ?? (panel.savedViewId ? 'inherit' : 'Grid')"
                          (ngModelChange)="UpdateRelatedPanel(idx, { viewType: $event })">
                          @if (panel.savedViewId) {
                            <option value="inherit">Inherit from Saved View</option>
                          }
                          @for (vt of NestedViewTypeOptions; track vt) {
                            <option [value]="vt">{{ vt }}</option>
                          }
                        </select>
                      </label>
                      <label class="grid-inline-check">
                        <input
                          type="checkbox"
                          class="grid-toggle-input"
                          [disabled]="!CanEdit"
                          [checked]="!!panel.masterDetail?.enabled"
                          (change)="OnToggleRelatedNestedEvent(idx, $event)" />
                        <span>Allow nested expansion</span>
                      </label>
                    </div>
                  } @else if (panel.type === 'form-contribution') {
                    <div class="grid-panel-inline-options">
                      <label class="grid-inline-check">
                        <input
                          type="checkbox"
                          class="grid-toggle-input"
                          [disabled]="!CanEdit"
                          [checked]="panel.showChrome === true"
                          (change)="OnToggleContributionChromeEvent(idx, $event)" />
                        <span>Show inner section header</span>
                      </label>
                    </div>
                  } @else if (panel.type === 'dashboard') {
                    <div class="grid-panel-inline-options">
                      <label class="grid-inline-check">
                        <input
                          type="checkbox"
                          class="grid-toggle-input"
                          [disabled]="!CanEdit"
                          [checked]="panel.showOpenFullButton !== false"
                          (change)="OnToggleDashboardOpenFullEvent(idx, $event)" />
                        <span>Show Open Full Dashboard button</span>
                      </label>
                    </div>
                  }
                </div>
                }
              }
            }
          </div>

          <!-- Layout & Depth Controls -->
          <div class="grid-layout-bar">
            <div class="grid-field-group">
              <span class="grid-field-label">Panel Layout</span>
              <div class="grid-segmented" role="radiogroup" aria-label="Detail panel layout">
                <button
                  type="button"
                  role="radio"
                  class="grid-segmented-btn"
                  data-testid="layout-stacked-btn"
                  [class.active]="EffectiveLayout === 'stacked'"
                  [attr.aria-checked]="EffectiveLayout === 'stacked'"
                  [disabled]="!CanEdit"
                  (click)="SetLayout('stacked')">
                  Stacked
                </button>
                <button
                  type="button"
                  role="radio"
                  class="grid-segmented-btn"
                  data-testid="layout-tabbed-btn"
                  [class.active]="EffectiveLayout === 'tabbed'"
                  [attr.aria-checked]="EffectiveLayout === 'tabbed'"
                  [disabled]="!CanEdit"
                  (click)="SetLayout('tabbed')">
                  Tabbed
                </button>
              </div>
            </div>

            <div class="grid-depth-control">
              <label class="grid-field-label" for="grid-max-depth-input">Max Depth (cycle-safe)</label>
              <input
                id="grid-max-depth-input"
                type="number"
                class="grid-depth-input"
                data-testid="master-detail-max-depth-input"
                [min]="1"
                [max]="MaxDepthLimit"
                [disabled]="!CanEdit"
                [ngModel]="MaxDepth"
                (ngModelChange)="OnMaxDepthChange($event)" />
            </div>
          </div>
        }
      </section>

      <!-- Per-Column Header Filters Opt-In (Feature 1) -->
      <section class="grid-prop-section" aria-label="Column Header Filters">
        <label class="grid-toggle-row">
          <div>
            <h4 class="grid-prop-section-title">Per-Column Header Filters</h4>
            <p class="grid-prop-section-subtitle">
              Show inline filter menus directly on every grid column header (off by default to keep headers compact).
            </p>
          </div>
          <input
            type="checkbox"
            class="grid-toggle-input"
            data-testid="grid-show-column-filters-toggle"
            [checked]="ShowColumnFilters"
            [disabled]="!CanEdit"
            (change)="OnToggleShowColumnFiltersEvent($event)" />
        </label>
      </section>
    </div>
  `,
})
export class GridViewPropSheetComponent
  extends BaseAngularComponent
  implements IViewPropSheet<GridViewConfigSpec>, OnChanges, OnInit, OnDestroy
{
  private readonly cdr = inject(ChangeDetectorRef);
  private readonly dashboardCatalogProvider: DashboardDetailCatalogProvider | null = inject(
    MJ_DASHBOARD_DETAIL_CATALOG_PROVIDER,
    { optional: true },
  );
  private _entity: EntityInfo | null = null;
  private _config: GridViewConfigSpec = {};
  private cachedEntityDatasetSchema: IMJDatasetSchema | null = null;
  private cachedMasterDetailSlotConfig: GridMasterDetailSlotConfig = { enabled: false, panels: [] };
  private destroyed = false;
  private metadataGeneration = 0;

  private readonly savedViewsByEntityId = new Map<string, SavedViewSummaryOption[]>();
  private readonly loadingSavedViewsForEntityId = new Set<string>();

  @Input()
  public set Entity(value: EntityInfo | null) {
    this._entity = value ?? null;
    this.recomputeEntityMetadata();
  }
  public get Entity(): EntityInfo | null {
    return this._entity;
  }

  @Input()
  public set Config(value: GridViewConfigSpec | Record<string, unknown> | null | undefined) {
    const raw = (value && typeof value === 'object' ? value : {}) as GridViewConfigSpec;
    const md = raw.masterDetail;
    this._config =
      md && !Array.isArray(md.panels) && md.panels !== undefined
        ? { ...raw, masterDetail: { ...md, panels: [] } }
        : { ...raw };
    this.syncCachedMasterDetailSlot();
    this.preloadSavedViewsForConfiguredPanels();
  }
  public get Config(): GridViewConfigSpec {
    return this._config;
  }

  /** @deprecated Use {@link Entity}. */
  @Input()
  public set entity(value: EntityInfo | null) {
    this.Entity = value;
  }
  public get entity(): EntityInfo | null {
    return this.Entity;
  }

  /** @deprecated Use {@link Config}. */
  @Input()
  public set config(value: GridViewConfigSpec) {
    this.Config = value;
  }
  public get config(): GridViewConfigSpec {
    return this.Config;
  }

  @Input() public CanEdit: boolean = true;
  @Output() public readonly ConfigChange = new EventEmitter<GridViewConfigSpec>();
  /** @deprecated Use {@link ConfigChange}. */
  @Output() public readonly configChange = this.ConfigChange;
  @Output() public readonly DiscoveryDismissed = new EventEmitter<void>();

  public readonly NestedViewTypeOptions = NESTED_VIEW_TYPE_OPTIONS;
  public readonly MaxDepthLimit = MAX_MASTER_DETAIL_DEPTH_LIMIT;

  public SelfReferencingFields: SelfReferencingFieldMatch[] = [];
  public RelatedEntityOptions: RelatedEntityPickerOption[] = [];
  public FormContributionOptions: FormDetailContributionDescriptor[] = [];

  public ShowDiscoveryBanner = false;
  public ShowRelatedPicker = false;
  public RelatedSearchText = '';
  public SelectedRelatedKey = '';
  public RelatedDraftSavedViewId = '';
  public RelatedDraftViewType: GridDetailNestedViewType = 'Grid';
  public RelatedDraftTitle = '';
  public RelatedDraftAllowNested = false;

  public ShowContributionPicker = false;
  public ContributionSearchText = '';
  public SelectedContributionKey = '';
  public ContributionDraftTitle = '';

  public DashboardCatalog: GridDashboardDetailCatalogResult = { DirectMatches: [], ForeignKeyMatches: [] };
  public ShowDashboardPicker = false;
  public DashboardSearchText = '';

  public ngOnChanges(changes: SimpleChanges): void {
    if (changes['Provider'] && !changes['Provider'].firstChange) {
      this.savedViewsByEntityId.clear();
      this.loadingSavedViewsForEntityId.clear();
      this.recomputeEntityMetadata();
      this.preloadSavedViewsForConfiguredPanels();
    }
  }

  public ngOnInit(): void {
    this.ShowDiscoveryBanner = !HasSeenMasterDetailDiscovery();
    this.recomputeEntityMetadata();
    this.preloadSavedViewsForConfiguredPanels();
  }

  public ngOnDestroy(): void {
    this.destroyed = true;
    this.metadataGeneration++;
  }

  public get MasterDetail(): GridMasterDetailSlotConfig {
    return this._config.masterDetail ?? { enabled: false };
  }

  public get MasterDetailEnabled(): boolean {
    return Boolean(this.MasterDetail.enabled);
  }

  public get Panels(): readonly GridDetailPanelConfig[] {
    return this.MasterDetail.panels ?? [];
  }

  public get EffectiveLayout(): GridDetailPanelLayout {
    return ResolveEffectiveDetailLayout(this.MasterDetail);
  }

  public get MaxDepth(): number {
    return ClampMasterDetailMaxDepth(this.MasterDetail.maxDepth ?? DEFAULT_MASTER_DETAIL_MAX_DEPTH);
  }

  public get ShowColumnFilters(): boolean {
    return this._config.showColumnFilters === true;
  }

  public get FilteredRelatedEntityOptions(): RelatedEntityPickerOption[] {
    const q = this.RelatedSearchText.trim().toLowerCase();
    if (!q) {
      return this.RelatedEntityOptions;
    }
    return this.RelatedEntityOptions.filter(
      (opt) =>
        opt.DisplayLabel.toLowerCase().includes(q) ||
        opt.RelatedEntityName.toLowerCase().includes(q) ||
        opt.ForeignKeyField.toLowerCase().includes(q) ||
        (opt.ForeignKeyFields ?? []).some((f) => f.toLowerCase().includes(q)) ||
        opt.KindBadge.toLowerCase().includes(q),
    );
  }

  public get SelectedRelatedOption(): RelatedEntityPickerOption | null {
    return this.RelatedEntityOptions.find((o) => o.Key === this.SelectedRelatedKey) ?? null;
  }

  public get SelectedOptionSavedViews(): readonly SavedViewSummaryOption[] {
    const selected = this.SelectedRelatedOption;
    if (!selected) {
      return [];
    }
    const entityId = this.resolveEntityId(selected.RelatedEntityID, selected.RelatedEntityName);
    return entityId ? (this.savedViewsByEntityId.get(entityId) ?? []) : [];
  }

  public get FilteredContributionOptions(): FormDetailContributionDescriptor[] {
    const q = this.ContributionSearchText.trim().toLowerCase();
    if (!q) {
      return this.FormContributionOptions;
    }
    return this.FormContributionOptions.filter(
      (c) =>
        c.Title.toLowerCase().includes(q) ||
        c.ContributionKey.toLowerCase().includes(q) ||
        c.CategoryBadge.toLowerCase().includes(q) ||
        (c.RelatedEntity ?? '').toLowerCase().includes(q),
    );
  }

  public get SelectedContributionOption(): FormDetailContributionDescriptor | null {
    return (
      this.FormContributionOptions.find((c) => this.GetContributionTrackKey(c) === this.SelectedContributionKey) ??
      null
    );
  }

  public GetContributionTrackKey(c: FormDetailContributionDescriptor): string {
    return `${c.Source}::${c.RowId ?? c.ContributionKey ?? c.RegistrationKey ?? c.Title}`;
  }

  public GetOptionFkSummary(opt: RelatedEntityPickerOption): string {
    if (opt.Kind === 'many-to-many' && opt.JoinView) {
      return `via ${opt.JoinView}`;
    }
    if (opt.Kind === 'polymorphic' && opt.EntityIDFieldName) {
      return `${opt.EntityIDFieldName} + ${opt.ForeignKeyField}`;
    }
    if (opt.ForeignKeyFields && opt.ForeignKeyFields.length > 1) {
      return opt.ForeignKeyFields.join(' OR ');
    }
    return opt.ForeignKeyField;
  }

  public GetSavedViewsForEntityName(entityName: string): readonly SavedViewSummaryOption[] {
    const entityId = this.resolveEntityId('', entityName);
    if (!entityId) {
      return [];
    }
    return this.savedViewsByEntityId.get(entityId) ?? [];
  }

  public GetRelatedPanelCardSub(panel: GridDetailRelatedViewPanelConfig): string {
    const savedViews = this.GetSavedViewsForEntityName(panel.relatedEntityName);
    const savedView = panel.savedViewId ? savedViews.find((v) => UUIDsEqual(v.ID, panel.savedViewId)) : undefined;
    const modality =
      panel.viewType === 'inherit'
        ? (savedView?.ViewTypeName ?? 'Inherit')
        : (panel.viewType ?? (savedView?.ViewTypeName ?? 'Grid'));
    const relPart =
      panel.relationshipKind === 'many-to-many' || panel.joinView
        ? 'M:N'
        : panel.relationshipKind === 'polymorphic' || panel.entityIdField
          ? 'Polymorphic'
          : panel.foreignKeyFields && panel.foreignKeyFields.length > 1
            ? `Any (${panel.foreignKeyFields.length} FKs)`
            : panel.foreignKeyField;
    return savedView ? `${relPart} · ${savedView.Name} (${modality})` : `${relPart} · ${modality}`;
  }

  public DismissDiscovery(): void {
    this.ShowDiscoveryBanner = false;
    MarkMasterDetailDiscoverySeen();
    this.DiscoveryDismissed.emit();
    this.cdr.markForCheck();
  }

  public OnToggleMasterDetailEvent(event: Event): void {
    const input = event.target as HTMLInputElement | null;
    this.OnToggleMasterDetail(Boolean(input?.checked));
  }

  public OnToggleOverviewOpenButton(index: number, event: Event): void {
    const input = event.target as HTMLInputElement | null;
    this.UpdateOverviewPanel(index, { showOpenRecordButton: Boolean(input?.checked) });
  }

  public OnToggleRelatedNestedEvent(index: number, event: Event): void {
    const input = event.target as HTMLInputElement | null;
    this.ToggleRelatedNestedExpansion(index, Boolean(input?.checked));
  }

  public OnToggleContributionChromeEvent(index: number, event: Event): void {
    const input = event.target as HTMLInputElement | null;
    this.UpdateContributionPanel(index, { showChrome: Boolean(input?.checked) });
  }

  public OnToggleShowColumnFiltersEvent(event: Event): void {
    const input = event.target as HTMLInputElement | null;
    this.OnToggleShowColumnFilters(Boolean(input?.checked));
  }

  public OnToggleMasterDetail(enabled: boolean): void {
    this.markDiscoverySeenOnInteraction();
    const existingPanels = this.Panels;
    const panels: readonly GridDetailPanelConfig[] =
      enabled && existingPanels.length === 0
        ? [this.createRecordOverviewPanel()]
        : existingPanels;
    this.emitMasterDetail({ ...this.MasterDetail, enabled, panels });
  }

  public AddSelfHierarchyPreset(match: SelfReferencingFieldMatch): void {
    this.markDiscoverySeenOnInteraction();
    const alreadyExists = this.Panels.some(
      (p) => p.type === 'self-hierarchy' && p.parentKeyField.toLowerCase() === match.FieldName.toLowerCase(),
    );
    const nextPanels: GridDetailPanelConfig[] = [...this.Panels];
    if (!alreadyExists) {
      const panel: GridDetailSelfHierarchyPanelConfig = {
        id: `self-tree-${match.FieldName.toLowerCase()}`,
        type: 'self-hierarchy',
        title: `Child ${this._entity?.DisplayNameOrName ?? this._entity?.Name ?? 'Records'}`,
        parentKeyField: match.FieldName,
        showEmptyChildrenState: true,
      };
      nextPanels.push(panel);
    }
    this.emitMasterDetail({
      ...this.MasterDetail,
      enabled: true,
      maxDepth: this.MaxDepth,
      panels: nextPanels,
    });
  }

  public AddRecordOverviewPanel(): void {
    this.markDiscoverySeenOnInteraction();
    const nextPanels: GridDetailPanelConfig[] = [...this.Panels, this.createRecordOverviewPanel()];
    this.emitMasterDetail({
      ...this.MasterDetail,
      enabled: true,
      panels: nextPanels,
    });
  }

  public ToggleRelatedPicker(): void {
    this.markDiscoverySeenOnInteraction();
    this.ShowContributionPicker = false;
    this.ShowRelatedPicker = !this.ShowRelatedPicker;
    if (this.ShowRelatedPicker && !this.SelectedRelatedKey && this.RelatedEntityOptions.length > 0) {
      this.SelectRelatedOption(this.RelatedEntityOptions[0]!);
    }
  }

  public SelectRelatedOption(option: RelatedEntityPickerOption): void {
    this.SelectedRelatedKey = option.Key;
    const entityId = this.resolveEntityId(option.RelatedEntityID, option.RelatedEntityName);
    if (entityId) {
      void this.loadSavedViewsForEntityId(entityId);
    }
    if (option.DefaultSavedViewID) {
      this.RelatedDraftSavedViewId = option.DefaultSavedViewID;
      this.RelatedDraftViewType = 'inherit';
    } else {
      this.RelatedDraftSavedViewId = '';
      if (this.RelatedDraftViewType === 'inherit') {
        this.RelatedDraftViewType = 'Grid';
      }
    }
  }

  public OnDraftSavedViewChange(savedViewId: string): void {
    this.RelatedDraftSavedViewId = savedViewId || '';
    if (this.RelatedDraftSavedViewId) {
      this.RelatedDraftViewType = 'inherit';
    } else if (this.RelatedDraftViewType === 'inherit') {
      this.RelatedDraftViewType = 'Grid';
    }
  }

  public ConfirmAddRelatedPanel(): void {
    const selected = this.SelectedRelatedOption;
    if (!selected) return;
    this.markDiscoverySeenOnInteraction();

    const customTitle = this.RelatedDraftTitle.trim();
    const savedView = this.RelatedDraftSavedViewId
      ? this.SelectedOptionSavedViews.find((v) => UUIDsEqual(v.ID, this.RelatedDraftSavedViewId))
      : undefined;
    const defaultTitle = savedView ? `${selected.DisplayLabel} — ${savedView.Name}` : selected.DisplayLabel;

    const newPanel: GridDetailRelatedViewPanelConfig = {
      id: `rel-${selected.RelatedEntityName.toLowerCase().replace(/[^a-z0-9]+/g, '-')}-${Date.now()}`,
      type: 'related-view',
      title: customTitle || defaultTitle,
      relatedEntityName: selected.RelatedEntityName,
      foreignKeyField: selected.ForeignKeyField,
      ...(selected.ForeignKeyFields && selected.ForeignKeyFields.length > 1
        ? { foreignKeyFields: [...selected.ForeignKeyFields] }
        : {}),
      ...(selected.ParentKeyField ? { parentKeyField: selected.ParentKeyField } : {}),
      ...(selected.Kind !== 'one-to-many' ? { relationshipKind: selected.Kind } : {}),
      ...(selected.JoinView ? { joinView: selected.JoinView } : {}),
      ...(selected.JoinEntityJoinField ? { joinEntityJoinField: selected.JoinEntityJoinField } : {}),
      ...(selected.JoinEntityInverseJoinField
        ? { joinEntityInverseJoinField: selected.JoinEntityInverseJoinField }
        : {}),
      ...(selected.EntityIDFieldName ? { entityIdField: selected.EntityIDFieldName } : {}),
      ...(selected.Kind === 'polymorphic' && selected.ParentEntityID
        ? { parentEntityId: selected.ParentEntityID }
        : {}),
      ...(this.RelatedDraftSavedViewId ? { savedViewId: this.RelatedDraftSavedViewId } : {}),
      viewType: this.RelatedDraftViewType,
      ...(this.RelatedDraftAllowNested
        ? {
            masterDetail: {
              enabled: true,
              panels: [this.createRecordOverviewPanel()],
            },
          }
        : {}),
    };

    this.emitMasterDetail({
      ...this.MasterDetail,
      enabled: true,
      panels: [...this.Panels, newPanel],
    });
    this.ShowRelatedPicker = false;
    this.RelatedSearchText = '';
    this.RelatedDraftTitle = '';
    this.RelatedDraftSavedViewId = '';
    this.RelatedDraftViewType = 'Grid';
    this.RelatedDraftAllowNested = false;
    this.preloadSavedViewsForConfiguredPanels();
  }

  public ToggleContributionPicker(): void {
    this.markDiscoverySeenOnInteraction();
    this.ShowRelatedPicker = false;
    this.ShowDashboardPicker = false;
    this.ShowContributionPicker = !this.ShowContributionPicker;
    if (this.ShowContributionPicker && !this.SelectedContributionKey && this.FormContributionOptions.length > 0) {
      this.SelectContributionOption(this.FormContributionOptions[0]!);
    }
  }

  public get HasDashboardOptions(): boolean {
    return (
      this.DashboardCatalog.DirectMatches.length > 0 ||
      this.DashboardCatalog.ForeignKeyMatches.length > 0
    );
  }

  public get FilteredDirectDashboards(): readonly GridDashboardDetailCatalogItem[] {
    const q = this.DashboardSearchText.trim().toLowerCase();
    const list = this.DashboardCatalog.DirectMatches;
    if (!q) return list;
    return list.filter(
      (d) =>
        d.DashboardName.toLowerCase().includes(q) ||
        d.BoundEntityName.toLowerCase().includes(q) ||
        (d.Description ?? '').toLowerCase().includes(q),
    );
  }

  public get FilteredForeignKeyDashboards(): readonly GridDashboardDetailCatalogItem[] {
    const q = this.DashboardSearchText.trim().toLowerCase();
    const list = this.DashboardCatalog.ForeignKeyMatches;
    if (!q) return list;
    return list.filter(
      (d) =>
        d.DashboardName.toLowerCase().includes(q) ||
        d.BoundEntityName.toLowerCase().includes(q) ||
        (d.SourceForeignKeyField ?? '').toLowerCase().includes(q) ||
        (d.SourceForeignKeyDisplayName ?? '').toLowerCase().includes(q),
    );
  }

  public ToggleDashboardPicker(): void {
    this.markDiscoverySeenOnInteraction();
    this.ShowRelatedPicker = false;
    this.ShowContributionPicker = false;
    this.ShowDashboardPicker = !this.ShowDashboardPicker;
  }

  public AddMatchedDashboardPanel(item: GridDashboardDetailCatalogItem): void {
    this.markDiscoverySeenOnInteraction();
    const alreadyExists = this.Panels.some(
      (p) =>
        p.type === 'dashboard'
        && UUIDsEqual(p.dashboardId, item.DashboardID)
        && (p.sourceForeignKeyField ?? '').toLowerCase() === (item.SourceForeignKeyField ?? '').toLowerCase(),
    );
    if (alreadyExists) {
      this.ShowDashboardPicker = false;
      this.DashboardSearchText = '';
      return;
    }

    const baseSlug = `dash-${item.DashboardName.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'panel'}`;
    const existingIds = new Set(this.Panels.map((p) => p.id));
    let panelId = baseSlug;
    let suffix = 2;
    while (existingIds.has(panelId)) {
      panelId = `${baseSlug}-${suffix++}`;
    }

    const title = item.MatchKind === 'foreign-key' && item.SourceForeignKeyDisplayName
      ? `${item.DashboardName} (${item.SourceForeignKeyDisplayName})`
      : item.DashboardName;
    const rawPanel: GridDetailDashboardPanelConfig = {
      id: panelId,
      type: 'dashboard',
      kind: 'dashboard',
      title,
      dashboardId: item.DashboardID,
      dashboardName: item.DashboardName,
      boundEntityName: item.BoundEntityName,
      ...(item.SourceForeignKeyField ? { sourceForeignKeyField: item.SourceForeignKeyField } : {}),
      showOpenFullButton: true,
    };
    const sanitized = SanitizeDashboardDetailPanelConfig(rawPanel);
    if (!sanitized) {
      return;
    }

    this.emitMasterDetail({
      ...this.MasterDetail,
      enabled: true,
      panels: [...this.Panels, sanitized],
    });
    this.ShowDashboardPicker = false;
    this.DashboardSearchText = '';
  }

  public OnToggleDashboardOpenFullEvent(index: number, event: Event): void {
    const target = event.target as HTMLInputElement | null;
    const current = this.Panels[index];
    if (!current || current.type !== 'dashboard') return;
    const next = [...this.Panels];
    next[index] = { ...current, showOpenFullButton: Boolean(target?.checked) };
    this.emitMasterDetail({ ...this.MasterDetail, panels: next });
  }

  public SelectContributionOption(option: FormDetailContributionDescriptor): void {
    this.SelectedContributionKey = this.GetContributionTrackKey(option);
  }

  public ConfirmAddContributionPanel(): void {
    const selected = this.SelectedContributionOption;
    if (!selected) return;
    this.markDiscoverySeenOnInteraction();

    const customTitle = this.ContributionDraftTitle.trim();
    const slug = (selected.ContributionKey || selected.Title).toLowerCase().replace(/[^a-z0-9]+/g, '-');
    const newPanel: GridDetailFormContributionPanelConfig = {
      id: `contrib-${slug}-${Date.now()}`,
      type: 'form-contribution',
      title: customTitle || selected.Title,
      ...(selected.ContributionKey ? { contributionKey: selected.ContributionKey } : {}),
      ...(selected.RegistrationKey ? { registrationKey: selected.RegistrationKey } : {}),
      ...(selected.RowId ? { rowId: selected.RowId } : {}),
      source: selected.Source,
      showChrome: false,
    };

    this.emitMasterDetail({
      ...this.MasterDetail,
      enabled: true,
      panels: [...this.Panels, newPanel],
    });
    this.ShowContributionPicker = false;
    this.ContributionDraftTitle = '';
  }

  public MovePanel(index: number, delta: -1 | 1): void {
    const target = index + delta;
    if (target < 0 || target >= this.Panels.length) return;
    const next = [...this.Panels];
    const [item] = next.splice(index, 1);
    next.splice(target, 0, item);
    this.emitMasterDetail({ ...this.MasterDetail, panels: next });
  }

  public RemovePanel(index: number): void {
    const next = this.Panels.filter((_, i) => i !== index);
    this.emitMasterDetail({ ...this.MasterDetail, panels: next });
  }

  public UpdateOverviewPanel(index: number, patch: Partial<GridDetailRecordOverviewPanelConfig>): void {
    const current = this.Panels[index];
    if (!current || current.type !== 'record-overview') return;
    const next = [...this.Panels];
    next[index] = { ...current, ...patch };
    this.emitMasterDetail({ ...this.MasterDetail, panels: next });
  }

  public OnPanelSavedViewChange(index: number, savedViewId: string): void {
    const current = this.Panels[index];
    if (!current || current.type !== 'related-view') return;
    const trimmed = savedViewId?.trim() || '';
    if (trimmed) {
      const entityViews = this.GetSavedViewsForEntityName(current.relatedEntityName);
      if (entityViews.length > 0 && !entityViews.some((v) => UUIDsEqual(v.ID, trimmed))) {
        return;
      }
    }
    const nextViewType: GridDetailNestedViewType = trimmed
      ? 'inherit'
      : current.viewType === 'inherit'
        ? 'Grid'
        : (current.viewType ?? 'Grid');
    const next = [...this.Panels];
    const updated: GridDetailRelatedViewPanelConfig = {
      ...current,
      viewType: nextViewType,
    };
    if (trimmed) {
      updated.savedViewId = trimmed;
    } else {
      delete updated.savedViewId;
    }
    next[index] = updated;
    this.emitMasterDetail({ ...this.MasterDetail, panels: next });
  }

  public UpdateRelatedPanel(index: number, patch: Partial<GridDetailRelatedViewPanelConfig>): void {
    const current = this.Panels[index];
    if (!current || current.type !== 'related-view') return;
    const next = [...this.Panels];
    next[index] = { ...current, ...patch };
    this.emitMasterDetail({ ...this.MasterDetail, panels: next });
  }

  public UpdateContributionPanel(index: number, patch: Partial<GridDetailFormContributionPanelConfig>): void {
    const current = this.Panels[index];
    if (!current || current.type !== 'form-contribution') return;
    const next = [...this.Panels];
    next[index] = { ...current, ...patch };
    this.emitMasterDetail({ ...this.MasterDetail, panels: next });
  }

  public ToggleRelatedNestedExpansion(index: number, enabled: boolean): void {
    const current = this.Panels[index];
    if (!current || current.type !== 'related-view') return;
    const next = [...this.Panels];
    next[index] = {
      ...current,
      masterDetail: enabled
        ? {
            ...(current.masterDetail ?? {}),
            enabled: true,
            panels:
              current.masterDetail?.panels && current.masterDetail.panels.length > 0
                ? current.masterDetail.panels
                : [this.createRecordOverviewPanel()],
          }
        : undefined,
    };
    this.emitMasterDetail({ ...this.MasterDetail, panels: next });
  }

  public SetLayout(layout: GridDetailPanelLayout): void {
    this.markDiscoverySeenOnInteraction();
    this.emitMasterDetail({ ...this.MasterDetail, layout });
  }

  public OnMaxDepthChange(value: number | string): void {
    const trimmed = String(value ?? '').trim();
    const parsed = trimmed.length > 0 ? Number(trimmed) : Number.NaN;
    const clamped = ClampMasterDetailMaxDepth(Number.isFinite(parsed) ? parsed : DEFAULT_MASTER_DETAIL_MAX_DEPTH);
    this.emitMasterDetail({ ...this.MasterDetail, maxDepth: clamped });
  }

  public OnToggleShowColumnFilters(enabled: boolean): void {
    this.emitConfig({
      ...this._config,
      showColumnFilters: Boolean(enabled),
    });
  }

  public GetPanelTypeLabel(panel: GridDetailPanelConfig): string {
    switch (panel.type) {
      case 'record-overview':
        return 'Overview';
      case 'related-view':
        return 'Related View';
      case 'self-hierarchy':
        return 'Recursive Tree';
      case 'related-query':
        return 'Related Query';
      case 'form-contribution':
        return 'Form Panel';
      case 'dashboard':
        return 'Record Dashboard';
      case 'custom-slot':
        return 'Custom Slot';
    }
  }

  public GetPanelTitle(panel: GridDetailPanelConfig): string {
    if (panel.title && panel.title.trim().length > 0) {
      return panel.title;
    }
    if (panel.type === 'related-view') return panel.relatedEntityName;
    if (panel.type === 'self-hierarchy') return `Child Records (${panel.parentKeyField})`;
    if (panel.type === 'form-contribution') return panel.contributionKey || panel.registrationKey || 'Form Panel';
    if (panel.type === 'dashboard') return panel.dashboardName || 'Record Dashboard';
    return 'Record Overview';
  }

  private markDiscoverySeenOnInteraction(): void {
    if (this.ShowDiscoveryBanner) {
      this.DismissDiscovery();
    }
  }

  private createRecordOverviewPanel(): GridDetailRecordOverviewPanelConfig {
    return {
      id: `overview-${Date.now()}-${Math.floor(Math.random() * 1000)}`,
      type: 'record-overview',
      title: 'Record Overview',
      columns: 3,
      showOpenRecordButton: true,
      mode: 'summary' as GridDetailRecordOverviewMode,
    };
  }

  private emitMasterDetail(nextMasterDetail: GridMasterDetailSlotConfig): void {
    this.emitConfig({
      ...this._config,
      masterDetail: nextMasterDetail,
    });
  }

  private emitConfig(next: GridViewConfigSpec): void {
    this._config = next;
    this.syncCachedMasterDetailSlot();
    this.ConfigChange.emit(next);
    this.cdr.markForCheck();
  }

  private buildFallbackDeclaredRelatedOptions(entity: EntityInfo): RelatedEntityPickerOption[] {
    const options: RelatedEntityPickerOption[] = [];
    const seen = new Set<string>();
    for (const rel of entity.RelatedEntities ?? []) {
      const relType = rel.Type?.trim().toLowerCase() ?? '';
      if (relType === 'many to many' || rel.JoinView?.trim()) continue;
      const entityName = rel.RelatedEntity?.trim();
      const fkField = rel.RelatedEntityJoinField?.trim();
      if (!entityName || !fkField) continue;
      const parentKeyField = rel.EntityKeyField?.trim() || undefined;
      const key = `1n::${entityName.toLowerCase()}::${fkField.toLowerCase()}::${(parentKeyField ?? 'id').toLowerCase()}`;
      if (seen.has(key)) continue;
      seen.add(key);
      options.push({
        Key: key,
        RelatedEntityName: entityName,
        RelatedEntityID: rel.RelatedEntityID ?? '',
        DisplayLabel: rel.DisplayName?.trim() || entityName,
        KindBadge: '1:N',
        Kind: 'one-to-many',
        ForeignKeyField: fkField,
        ...(parentKeyField ? { ParentKeyField: parentKeyField } : {}),
        ...(rel.DisplayUserViewID ? { DefaultSavedViewID: rel.DisplayUserViewID } : {}),
      });
    }
    options.sort((a, b) => a.DisplayLabel.localeCompare(b.DisplayLabel));
    return options;
  }

  private resolveEntityId(explicitId: string, entityName: string): string {
    if (explicitId?.trim()) {
      return explicitId.trim();
    }
    const provider = this.ProviderToUse;
    const entity = entityName?.trim() ? provider?.EntityByName?.(entityName.trim()) : undefined;
    return entity?.ID?.trim() || '';
  }

  private recomputeEntityMetadata(): void {
    this.cachedEntityDatasetSchema = this._entity ? this.buildSafeEntitySchema(this._entity) : null;
    const generation = ++this.metadataGeneration;
    if (!this._entity) {
      this.SelfReferencingFields = [];
      this.RelatedEntityOptions = [];
      this.FormContributionOptions = [];
      this.DashboardCatalog = { DirectMatches: [], ForeignKeyMatches: [] };
      return;
    }

    const entityNameLower = this._entity.Name.trim().toLowerCase();
    const fieldByLower = new Map((this._entity.Fields ?? []).map((f) => [f.Name.toLowerCase(), f]));
    const schema = this.buildSafeEntitySchema(this._entity);
    const fromSchema = DetectSelfReferencingFields(schema).filter((match) => {
      const entityField = fieldByLower.get(match.FieldName.toLowerCase());
      const related = entityField?.RelatedEntity?.trim().toLowerCase();
      return !related || related === entityNameLower;
    });
    const seenFields = new Set(fromSchema.map((m) => m.FieldName.toLowerCase()));
    const combined: SelfReferencingFieldMatch[] = [...fromSchema];
    for (const field of this._entity.Fields ?? []) {
      const lower = field.Name.toLowerCase();
      if (seenFields.has(lower)) continue;
      if (field.RelatedEntity && field.RelatedEntity.trim().toLowerCase() === entityNameLower) {
        seenFields.add(lower);
        combined.push({
          FieldName: field.Name,
          DisplayName: field.DisplayNameOrName || field.Name,
          RelatedEntityName: field.RelatedEntity,
          Confidence: 'metadata',
        });
      }
    }
    this.SelfReferencingFields = combined;

    const provider = this.ProviderToUse;
    if (!provider) {
      this.RelatedEntityOptions = this.buildFallbackDeclaredRelatedOptions(this._entity);
      this.FormContributionOptions = [];
      return;
    }
    const discovered = DiscoverInboundRelationships(this._entity, provider, provider.CurrentUser);
    this.RelatedEntityOptions = discovered.map((d) => ({
      Key: d.Key,
      RelatedEntityName: d.RelatedEntityName,
      RelatedEntityID: d.RelatedEntityID,
      DisplayLabel: d.DisplayLabel,
      KindBadge: d.KindBadge,
      Kind: d.Kind,
      ForeignKeyField: d.ForeignKeyField,
      ...(d.ForeignKeyFields ? { ForeignKeyFields: d.ForeignKeyFields } : {}),
      ...(d.ParentKeyField ? { ParentKeyField: d.ParentKeyField } : {}),
      ...(d.JoinView ? { JoinView: d.JoinView } : {}),
      ...(d.JoinEntityJoinField ? { JoinEntityJoinField: d.JoinEntityJoinField } : {}),
      ...(d.JoinEntityInverseJoinField ? { JoinEntityInverseJoinField: d.JoinEntityInverseJoinField } : {}),
      ...(d.EntityIDFieldName ? { EntityIDFieldName: d.EntityIDFieldName } : {}),
      ...(d.ParentEntityID ? { ParentEntityID: d.ParentEntityID } : {}),
      ...(d.DefaultSavedViewID ? { DefaultSavedViewID: d.DefaultSavedViewID } : {}),
    }));

    void this.loadFormContributionOptions(this._entity.Name, provider, generation);
    void this.loadDashboardCatalog(this._entity, provider, generation);
  }

  private async loadFormContributionOptions(
    entityName: string,
    provider: IMetadataProvider,
    generation: number,
  ): Promise<void> {
    try {
      const driver = MJGlobal.Instance.ClassFactory.CreateInstance<BaseFormDetailContributionDriver>(
        BaseFormDetailContributionDriver,
        FORM_DETAIL_CONTRIBUTION_DRIVER_KEY,
      );
      if (!driver) {
        if (!this.destroyed && generation === this.metadataGeneration) {
          this.FormContributionOptions = [];
          this.cdr.markForCheck();
        }
        return;
      }
      const list = await driver.ListContributionsForEntity(entityName, provider, provider.CurrentUser);
      if (this.destroyed || generation !== this.metadataGeneration) {
        return;
      }
      this.FormContributionOptions = list.filter((c) => c.DetailEligible);
      this.cdr.markForCheck();
    } catch {
      if (!this.destroyed && generation === this.metadataGeneration) {
        this.FormContributionOptions = [];
        this.cdr.markForCheck();
      }
    }
  }


  private resolveDashboardCatalogProvider(): DashboardDetailCatalogProvider | null {
    if (this.dashboardCatalogProvider) {
      return this.dashboardCatalogProvider;
    }
    try {
      if (!MJGlobal.Instance.ClassFactory.GetRegistration(BaseGridDashboardDetailDriver, GRID_DASHBOARD_DETAIL_DRIVER_KEY)) {
        return null;
      }
      return MJGlobal.Instance.ClassFactory.CreateInstance<BaseGridDashboardDetailDriver>(
        BaseGridDashboardDetailDriver,
        GRID_DASHBOARD_DETAIL_DRIVER_KEY,
      ) ?? null;
    } catch {
      return null;
    }
  }

  private async loadDashboardCatalog(
    entity: EntityInfo,
    provider: IMetadataProvider,
    generation: number,
  ): Promise<void> {
    const catalogProvider = this.resolveDashboardCatalogProvider();
    if (!catalogProvider) {
      if (!this.destroyed && generation === this.metadataGeneration) {
        this.DashboardCatalog = { DirectMatches: [], ForeignKeyMatches: [] };
        this.cdr.markForCheck();
      }
      return;
    }
    try {
      const result = await catalogProvider.ListDashboardsForEntity(entity, provider, provider.CurrentUser);
      if (this.destroyed || generation !== this.metadataGeneration) return;
      this.DashboardCatalog = result;
      this.cdr.markForCheck();
    } catch {
      if (!this.destroyed && generation === this.metadataGeneration) {
        this.DashboardCatalog = { DirectMatches: [], ForeignKeyMatches: [] };
        this.cdr.markForCheck();
      }
    }
  }

  private preloadSavedViewsForConfiguredPanels(): void {
    for (const panel of this.Panels) {
      if (panel.type === 'related-view') {
        const entityId = this.resolveEntityId('', panel.relatedEntityName);
        if (entityId && !this.savedViewsByEntityId.has(entityId) && !this.loadingSavedViewsForEntityId.has(entityId)) {
          void this.loadSavedViewsForEntityId(entityId);
        }
      }
    }
  }

  private async loadSavedViewsForEntityId(entityId: string): Promise<void> {
    const provider = this.ProviderToUse;
    if (!provider || !entityId || this.loadingSavedViewsForEntityId.has(entityId)) {
      return;
    }
    this.loadingSavedViewsForEntityId.add(entityId);
    try {
      const views = await ListAccessibleSavedViewsForEntity(entityId, provider, provider.CurrentUser);
      if (!this.destroyed && this.ProviderToUse === provider) {
        this.savedViewsByEntityId.set(entityId, views);
        this.cdr.markForCheck();
      }
    } catch {
      if (!this.destroyed && this.ProviderToUse === provider) {
        this.savedViewsByEntityId.set(entityId, []);
        this.cdr.markForCheck();
      }
    } finally {
      this.loadingSavedViewsForEntityId.delete(entityId);
    }
  }

  public get EntityDatasetSchema(): IMJDatasetSchema | null {
    return this.cachedEntityDatasetSchema;
  }

  public get MasterDetailSlotConfig(): GridMasterDetailSlotConfig {
    return this.cachedMasterDetailSlotConfig;
  }

  private syncCachedMasterDetailSlot(): void {
    this.cachedMasterDetailSlotConfig = this._config.masterDetail ?? { enabled: false, panels: [] };
  }

  public OnSharedMasterDetailConfigChange(nextSlot: GridMasterDetailSlotConfig): void {
    this.emitConfig({
      ...this.Config,
      masterDetail: nextSlot,
    });
  }

  private buildSafeEntitySchema(entity: EntityInfo) {
    try {
      return EntitySchemaAdapter.FromEntity(entity, { User: this.ProviderToUse?.CurrentUser });
    } catch {
      return null;
    }
  }
}
