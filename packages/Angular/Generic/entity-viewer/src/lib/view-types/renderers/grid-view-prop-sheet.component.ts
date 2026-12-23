import { ChangeDetectorRef, Component, EventEmitter, Input, OnInit, Output, ViewEncapsulation, inject } from '@angular/core';
import { EntityInfo, EntityRelationshipInfo, LogError } from '@memberjunction/core';
import { UserInfoEngine } from '@memberjunction/core-entities';
import {
  ClampMasterDetailMaxDepth,
  DEFAULT_MASTER_DETAIL_MAX_DEPTH,
  DetectSelfReferencingFields,
  MAX_MASTER_DETAIL_DEPTH_LIMIT,
  ResolveEffectiveDetailLayout,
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
import { BaseAngularComponent } from '@memberjunction/ng-base-types';
import { EntitySchemaAdapter } from '@memberjunction/viewing-core';
import { IViewPropSheet } from '../view-type.contracts';

/** `UserInfoEngine` preference key tracking first-time Master-Detail discovery dismissal. */
export const MASTER_DETAIL_DISCOVERY_SETTING_KEY = 'MJ.Grid.MasterDetailDiscoverySeen';

/** Option entry rendered inside the searchable Related Entity View picker. */
export interface RelatedEntityPickerOption {
  Key: string;
  RelatedEntityName: string;
  DisplayLabel: string;
  ForeignKeyField: string;
  ParentKeyField?: string;
}

const NESTED_VIEW_TYPE_OPTIONS: readonly GridDetailNestedViewType[] = [
  'Grid',
  'Cards',
  'Timeline',
  'Kanban',
  'Chart',
  'Pivot',
];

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
 * Record Overview, Related Entity Views with modality + nested expansion), Stacked/Tabbed
 * layout, Max Depth, `UserInfoEngine` first-time discovery spotlight, and opt-in column filters.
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
              Click <strong>+</strong> on any row to show Record Overviews, Related Views, or Recursive Hierarchies right inside the grid.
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
              Show an expander toggle on every row to drill into summaries, related entities, or recursive trees.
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
        </div>

        <!-- Searchable Related Entity View Picker -->
        @if (ShowRelatedPicker && RelatedEntityOptions.length > 0) {
          <div class="grid-related-picker" data-testid="related-entity-picker">
            <input
              type="text"
              class="grid-related-search"
              data-testid="related-entity-search"
              placeholder="Search related entities or join fields..."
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
                  <span>{{ opt.DisplayLabel }}</span>
                  <span class="grid-related-fk">{{ opt.ForeignKeyField }}</span>
                </button>
              }
            </div>

            <div class="grid-picker-grid">
              <div class="grid-field-group">
                <label class="grid-field-label" for="grid-rel-modality">View Modality</label>
                <select
                  id="grid-rel-modality"
                  class="grid-select"
                  data-testid="related-modality-select"
                  [(ngModel)]="RelatedDraftViewType">
                  @for (vt of NestedViewTypeOptions; track vt) {
                    <option [value]="vt">{{ vt }}</option>
                  }
                </select>
              </div>
              <div class="grid-field-group">
                <label class="grid-field-label" for="grid-rel-title">Optional Panel Label</label>
                <input
                  id="grid-rel-title"
                  type="text"
                  class="grid-input"
                  data-testid="related-title-input"
                  placeholder="Default: entity name"
                  [(ngModel)]="RelatedDraftTitle" />
              </div>
            </div>

            <label class="grid-inline-check">
              <input
                type="checkbox"
                class="grid-toggle-input"
                data-testid="related-allow-nested-checkbox"
                [(ngModel)]="RelatedDraftAllowNested" />
              <span>Allow nested expansion inside this related view</span>
            </label>

            <!-- MJ Convention: Confirm on LEFT, Cancel on RIGHT -->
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

        <!-- Configured Panels List -->
        @if (MasterDetailEnabled) {
          <div class="grid-panel-list" data-testid="master-detail-panel-list">
            @if (Panels.length === 0) {
              <div class="grid-empty-panels">
                No custom panels configured yet — expanding a row will display a smart Record Overview automatically.
              </div>
            } @else {
              @for (panel of Panels; track panel.id; let idx = $index) {
                <div class="grid-panel-card" [attr.data-panel-id]="panel.id">
                  <div class="grid-panel-card-top">
                    <div class="grid-panel-card-meta">
                      <span class="grid-panel-type-pill">{{ GetPanelTypeLabel(panel) }}</span>
                      <span class="grid-panel-card-title">{{ GetPanelTitle(panel) }}</span>
                      @if (panel.type === 'related-view') {
                        <span class="grid-panel-card-sub">{{ panel.foreignKeyField }} · {{ panel.viewType ?? 'Grid' }}</span>
                      } @else if (panel.type === 'self-hierarchy') {
                        <span class="grid-panel-card-sub">via {{ panel.parentKeyField }}</span>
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
                        <i class="fa-solid fa-trash" aria-hidden="true"></i>
                      </button>
                    </div>
                  </div>

                  @if (panel.type === 'record-overview') {
                    <div class="grid-panel-inline-options">
                      <label class="grid-inline-check">
                        <span>Style</span>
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
                        <span>View</span>
                        <select
                          class="grid-select"
                          [disabled]="!CanEdit"
                          [ngModel]="panel.viewType ?? 'Grid'"
                          (ngModelChange)="UpdateRelatedPanel(idx, { viewType: $event })">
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
                  }
                </div>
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
              Off by default so headers stay clean alongside server-side "Just Ask" search. Enable for client-side column filter popups.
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
  implements IViewPropSheet<GridViewConfigSpec>, OnInit
{
  private readonly cdr = inject(ChangeDetectorRef);
  private _entity: EntityInfo | null = null;
  private _config: GridViewConfigSpec = {};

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
    this._config = md && !Array.isArray(md.panels) && md.panels !== undefined
      ? { ...raw, masterDetail: { ...md, panels: [] } }
      : { ...raw };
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
  public ShowDiscoveryBanner = false;
  public ShowRelatedPicker = false;
  public RelatedSearchText = '';
  public SelectedRelatedKey = '';
  public RelatedDraftViewType: GridDetailNestedViewType = 'Grid';
  public RelatedDraftTitle = '';
  public RelatedDraftAllowNested = false;

  public ngOnInit(): void {
    this.ShowDiscoveryBanner = !HasSeenMasterDetailDiscovery();
    this.recomputeEntityMetadata();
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
        opt.ForeignKeyField.toLowerCase().includes(q),
    );
  }

  public get SelectedRelatedOption(): RelatedEntityPickerOption | null {
    return this.RelatedEntityOptions.find((o) => o.Key === this.SelectedRelatedKey) ?? null;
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
    this.ShowRelatedPicker = !this.ShowRelatedPicker;
    if (this.ShowRelatedPicker && !this.SelectedRelatedKey && this.RelatedEntityOptions.length > 0) {
      this.SelectedRelatedKey = this.RelatedEntityOptions[0].Key;
    }
  }

  public SelectRelatedOption(option: RelatedEntityPickerOption): void {
    this.SelectedRelatedKey = option.Key;
  }

  public ConfirmAddRelatedPanel(): void {
    const selected = this.SelectedRelatedOption;
    if (!selected) return;
    this.markDiscoverySeenOnInteraction();

    const customTitle = this.RelatedDraftTitle.trim();
    const newPanel: GridDetailRelatedViewPanelConfig = {
      id: `rel-${selected.RelatedEntityName.toLowerCase().replace(/[^a-z0-9]+/g, '-')}-${Date.now()}`,
      type: 'related-view',
      title: customTitle || selected.DisplayLabel,
      relatedEntityName: selected.RelatedEntityName,
      foreignKeyField: selected.ForeignKeyField,
      ...(selected.ParentKeyField ? { parentKeyField: selected.ParentKeyField } : {}),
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
    this.RelatedDraftTitle = '';
    this.RelatedSearchText = '';
    this.RelatedDraftAllowNested = false;
  }

  public MovePanel(index: number, delta: -1 | 1): void {
    const target = index + delta;
    if (target < 0 || target >= this.Panels.length) return;
    const next = [...this.Panels];
    const [moved] = next.splice(index, 1);
    next.splice(target, 0, moved);
    this.emitMasterDetail({ ...this.MasterDetail, panels: next });
  }

  public RemovePanel(index: number): void {
    if (index < 0 || index >= this.Panels.length) return;
    const next = this.Panels.filter((_, i) => i !== index);
    this.emitMasterDetail({ ...this.MasterDetail, panels: next });
  }

  public UpdateOverviewPanel(index: number, patch: Partial<GridDetailRecordOverviewPanelConfig>): void {
    const current = this.Panels[index];
    if (!current || current.type !== 'record-overview') return;
    const next = this.Panels.map((p, i) => (i === index ? { ...current, ...patch } : p));
    this.emitMasterDetail({ ...this.MasterDetail, panels: next });
  }

  public UpdateRelatedPanel(index: number, patch: Partial<GridDetailRelatedViewPanelConfig>): void {
    const current = this.Panels[index];
    if (!current || current.type !== 'related-view') return;
    const next = this.Panels.map((p, i) => (i === index ? { ...current, ...patch } : p));
    this.emitMasterDetail({ ...this.MasterDetail, panels: next });
  }

  public ToggleRelatedNestedExpansion(index: number, allowNested: boolean): void {
    const current = this.Panels[index];
    if (!current || current.type !== 'related-view') return;
    const nextMasterDetail: GridMasterDetailSlotConfig | undefined = allowNested
      ? {
          ...(current.masterDetail ?? {}),
          enabled: true,
          panels:
            current.masterDetail?.panels && current.masterDetail.panels.length > 0
              ? current.masterDetail.panels
              : [this.createRecordOverviewPanel()],
        }
      : undefined;
    this.UpdateRelatedPanel(index, { masterDetail: nextMasterDetail });
  }

  public SetLayout(layout: GridDetailPanelLayout): void {
    this.markDiscoverySeenOnInteraction();
    this.emitMasterDetail({ ...this.MasterDetail, layout });
  }

  public OnMaxDepthChange(raw: number | string): void {
    const parsed = Number(raw);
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
    this.ConfigChange.emit(next);
    this.cdr.markForCheck();
  }

  private recomputeEntityMetadata(): void {
    if (!this._entity) {
      this.SelfReferencingFields = [];
      this.RelatedEntityOptions = [];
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
    this.RelatedEntityOptions = this.buildRelatedEntityOptions(this._entity.RelatedEntities ?? []);
  }

  private buildSafeEntitySchema(entity: EntityInfo) {
    try {
      return EntitySchemaAdapter.FromEntity(entity, { User: this.ProviderToUse?.CurrentUser });
    } catch {
      return null;
    }
  }

  private buildRelatedEntityOptions(
    relationships: readonly EntityRelationshipInfo[],
  ): RelatedEntityPickerOption[] {
    const seen = new Set<string>();
    const options: RelatedEntityPickerOption[] = [];
    const provider = this.ProviderToUse;
    const currentUser = provider?.CurrentUser;

    for (const rel of relationships) {
      // Only direct one-to-many relationships map cleanly onto child ForeignKeyField = ParentKeyField
      const relType = rel.Type?.trim().toLowerCase() ?? '';
      if (relType === 'many to many' || rel.JoinView?.trim()) {
        continue;
      }
      const entityName = rel.RelatedEntity?.trim();
      const fkField = rel.RelatedEntityJoinField?.trim();
      if (!entityName || !fkField) continue;

      if (provider && currentUser) {
        const targetEntity = provider.EntityByName(entityName);
        if (targetEntity && !targetEntity.GetUserPermisions(currentUser).CanRead) {
          continue;
        }
      }

      const parentKeyField = rel.EntityKeyField?.trim() || undefined;
      const key = `${entityName.toLowerCase()}::${fkField.toLowerCase()}::${(parentKeyField ?? '').toLowerCase()}`;
      if (seen.has(key)) continue;
      seen.add(key);
      options.push({
        Key: key,
        RelatedEntityName: entityName,
        DisplayLabel: rel.DisplayName?.trim() || entityName,
        ForeignKeyField: fkField,
        ...(parentKeyField ? { ParentKeyField: parentKeyField } : {}),
      });
    }
    options.sort((a, b) => a.DisplayLabel.localeCompare(b.DisplayLabel));
    return options;
  }
}
