import {
  ChangeDetectionStrategy,
  ChangeDetectorRef,
  Component,
  EventEmitter,
  inject,
  Input,
  OnChanges,
  OnInit,
  Output,
  SimpleChanges,
  ViewEncapsulation,
} from '@angular/core';
import { EntityInfo, IMetadataProvider, RunView, RunViewParams } from '@memberjunction/core';
import { UUIDsEqual } from '@memberjunction/global';
import { BaseAngularComponent } from '@memberjunction/ng-base-types';
import { WordCloudItem, WordCloudItemEvent } from '@memberjunction/ng-word-cloud';
import {
  TagCloudAggregatorEngine,
  TagCloudColorScheme,
  TagCloudItem,
  TagCloudProjection,
  TagCloudViewConfigSpec,
  TaggedItemRecordLink,
  ViewingRecord,
} from '@memberjunction/viewing-core';
import { AfterRowClickEventArgs, AfterRowDoubleClickEventArgs } from '../../entity-data-grid/events/grid-events';
import { IViewRenderer, ViewDataRequest, ViewDrilldownFilterRequest } from '../view-type.contracts';
import {
  BuildDrilldownTabId,
  ClampDrilldownSplitSize,
  CloseDrilldownTab,
  DEFAULT_DRILLDOWN_SPLIT_SIZE,
  HydratedDrilldownTab,
  OpenOrFocusDrilldownTab,
  PersistedDrilldownTab,
  ResolveActiveDrilldownTabId,
} from './drilldown-tabs.helper';
import { ResolveDefaultTagCloudField } from './tag-cloud-view-prop-sheet.component';
import { NormalizeRecordKey, NormalizeRecordKeyValue } from './record-key.helper';

/** Semantic token palette matching `<mj-word-cloud>` categorical colors so drill-down tabs align with clicked words. */
const TAG_CLOUD_ACCENT_TOKENS: readonly string[] = [
  'var(--mj-brand-primary)',
  'var(--mj-status-success)',
  'var(--mj-status-warning)',
  'var(--mj-status-error)',
  'var(--mj-status-info)',
  'var(--mj-brand-primary-hover)',
  'var(--mj-status-success-text)',
  'var(--mj-status-warning-text)',
];

/** Maximum tags displayed by default when `config.maxTags` is unset. */
const DEFAULT_MAX_TAGS = 60; // UX density: keeps SVG word cloud readable without overlap
/** Default minimum occurrences for a tag to appear in the cloud. */
const DEFAULT_MIN_FREQUENCY = 1; // Inclusion default: render every tag with >= 1 matching record

interface TaggedItemRow {
  Tag: string | null;
  RecordID: string | null;
  Weight?: number | null;
}

/**
 * TagCloudViewRendererComponent
 * -----------------------------
 * Renders an interactive weighted tag cloud backed by {@link TagCloudAggregatorEngine} and
 * `<mj-word-cloud>`. Supports both entity text/category/delimited fields and `MJ: Tagged Items`
 * mode, optional numeric field weighting (`count | sum | avg`), and color-matched multi-tab
 * drill-down via `<mj-drilldown-tabs-pane>`.
 */
@Component({
  standalone: false,
  selector: 'mj-tag-cloud-view-renderer',
  encapsulation: ViewEncapsulation.None,
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="tag-cloud-renderer" data-testid="tag-cloud-view-renderer">
      <div class="tag-cloud-toolbar">
        <div class="tag-cloud-toolbar-left">
          <span class="tag-cloud-pill">
            <i class="fa-solid fa-tags" aria-hidden="true"></i>
            <span>{{ ActiveSourceLabel }}</span>
          </span>
          <span class="tag-cloud-meta" data-testid="tag-cloud-summary">
            {{ Projection.Items.length }} of {{ Projection.DistinctTagCount }} tags · {{ Projection.TotalRecords }} records
          </span>
          @if (HoveredTag) {
            <span class="tag-cloud-hover-pill" data-testid="tag-cloud-hover-info">
              <strong>{{ HoveredTag.Tag }}</strong>: {{ HoveredTag.RecordCount }} records
              @if (Projection.WeightField && Projection.WeightOp !== 'count') {
                ({{ Projection.WeightOp.toUpperCase() }} {{ FormatWeight(HoveredTag.Weight) }})
              }
            </span>
          }
        </div>

        <div class="tag-cloud-toolbar-right">
          <div class="tag-cloud-scheme-group" role="group" aria-label="Tag cloud color scheme">
            <button
              mjButton
              type="button"
              Size="sm"
              [Variant]="ColorScheme === 'categorical' ? 'primary' : 'outline'"
              data-testid="tag-cloud-scheme-categorical"
              (click)="SetColorScheme('categorical')">
              Palette
            </button>
            <button
              mjButton
              type="button"
              Size="sm"
              [Variant]="ColorScheme === 'brand' ? 'primary' : 'outline'"
              data-testid="tag-cloud-scheme-brand"
              (click)="SetColorScheme('brand')">
              Brand
            </button>
            <button
              mjButton
              type="button"
              Size="sm"
              [Variant]="ColorScheme === 'sequential' ? 'primary' : 'outline'"
              data-testid="tag-cloud-scheme-sequential"
              (click)="SetColorScheme('sequential')">
              Weight
            </button>
          </div>
          <button
            mjButton
            type="button"
            Variant="outline"
            Size="sm"
            data-testid="tag-cloud-configure-btn"
            (click)="configureRequested.emit()">
            <i class="fa-solid fa-sliders" aria-hidden="true"></i>
            <span>Configure</span>
          </button>
        </div>
      </div>

      <div class="tag-cloud-body">
        @if (HydratedDrilldownTabs.length > 0) {
          <mj-split-pane
            Direction="vertical"
            Unit="percent"
            PrimaryPane="second"
            [PrimarySize]="DrilldownSplitSize"
            (ResizeEnd)="OnSplitResizeEnd($event)">
            <div paneFirst class="tag-cloud-stage-wrap">
              @if (Projection.RestrictedByFls) {
                <mj-empty-state
                  Icon="fa-solid fa-lock"
                  Message="Field access restricted"
                  Description="You do not have read permission for the configured Tag Cloud field.">
                </mj-empty-state>
              } @else if (IsLoadingTaggedItems) {
                <div class="tag-cloud-loading">
                  <mj-loading Text="Loading tags..."></mj-loading>
                </div>
              } @else if (WordCloudItems.length === 0) {
                <mj-empty-state
                  Icon="fa-solid fa-tags"
                  Message="No tags to display"
                  Description="Adjust the tag field, source mode, or minimum frequency in settings.">
                </mj-empty-state>
              } @else {
                <mj-word-cloud
                  class="tag-cloud-svg-host"
                  data-testid="tag-cloud-widget"
                  [Items]="WordCloudItems"
                  [ColorMode]="WordCloudColorMode"
                  [MaxItems]="EffectiveMaxTags"
                  [MinFontSize]="14"
                  [MaxFontSize]="52"
                  [Animate]="false"
                  (ItemClick)="OnWordClick($event)"
                  (ItemHover)="OnWordHover($event)"
                  (ItemLeave)="OnWordLeave()">
                </mj-word-cloud>
              }
            </div>
            <div paneSecond class="tag-cloud-drilldown-wrap">
              <mj-drilldown-tabs-pane
                [Provider]="ProviderToUse"
                [Entity]="entity"
                [Tabs]="HydratedDrilldownTabs"
                [ActiveTabId]="ActiveDrilldownTabId"
                [GridParams]="DrilldownGridParams"
                TestIdPrefix="tag-cloud"
                (TabSelected)="OnSelectDrilldownTab($event)"
                (TabClosed)="OnCloseDrilldownTab($event)"
                (CloseAllRequested)="ResetDrilldownTabs()"
                (OpenAsGridFilterRequested)="OnOpenAsGridFilter($event)"
                (RowClicked)="OnDrilldownRowClicked($event)"
                (RowDoubleClicked)="OnDrilldownRowDoubleClicked($event)"
                (OpenRelatedRecordRequested)="OpenRelatedRecordRequested.emit($event)">
              </mj-drilldown-tabs-pane>
            </div>
          </mj-split-pane>
        } @else {
          <div class="tag-cloud-stage-wrap">
            @if (Projection.RestrictedByFls) {
              <mj-empty-state
                Icon="fa-solid fa-lock"
                Message="Field access restricted"
                Description="You do not have read permission for the configured Tag Cloud field.">
              </mj-empty-state>
            } @else if (IsLoadingTaggedItems) {
              <div class="tag-cloud-loading">
                <mj-loading Text="Loading tags..."></mj-loading>
              </div>
            } @else if (WordCloudItems.length === 0) {
              <mj-empty-state
                Icon="fa-solid fa-tags"
                Message="No tags to display"
                Description="Adjust the tag field, source mode, or minimum frequency in settings.">
              </mj-empty-state>
            } @else {
              <mj-word-cloud
                class="tag-cloud-svg-host"
                data-testid="tag-cloud-widget"
                [Items]="WordCloudItems"
                [ColorMode]="WordCloudColorMode"
                [MaxItems]="EffectiveMaxTags"
                [MinFontSize]="14"
                [MaxFontSize]="52"
                [Animate]="false"
                (ItemClick)="OnWordClick($event)"
                (ItemHover)="OnWordHover($event)"
                (ItemLeave)="OnWordLeave()">
              </mj-word-cloud>
            }
          </div>
        }
      </div>
    </div>
  `,
  styles: [`
    mj-tag-cloud-view-renderer {
      display: block;
      width: 100%;
      height: 100%;
      min-height: 0;
    }
    .tag-cloud-renderer {
      display: flex;
      flex-direction: column;
      width: 100%;
      height: 100%;
      min-height: 0;
      background: var(--mj-bg-surface);
      color: var(--mj-text-primary);
    }
    .tag-cloud-toolbar {
      display: flex;
      align-items: center;
      justify-content: space-between;
      flex-wrap: wrap;
      gap: 10px;
      padding: 8px 12px;
      background: var(--mj-bg-surface-card);
      border-bottom: 1px solid var(--mj-border-default);
      flex-shrink: 0;
    }
    .tag-cloud-toolbar-left,
    .tag-cloud-toolbar-right {
      display: flex;
      align-items: center;
      gap: 10px;
      flex-wrap: wrap;
    }
    .tag-cloud-pill {
      display: inline-flex;
      align-items: center;
      gap: 6px;
      padding: 4px 10px;
      border-radius: 999px;
      background: color-mix(in srgb, var(--mj-brand-primary) 12%, var(--mj-bg-surface));
      color: var(--mj-brand-primary);
      font-size: 12px;
      font-weight: 600;
    }
    .tag-cloud-meta {
      font-size: 12px;
      color: var(--mj-text-secondary);
      font-variant-numeric: tabular-nums;
    }
    .tag-cloud-hover-pill {
      display: inline-flex;
      align-items: center;
      gap: 4px;
      padding: 3px 8px;
      border-radius: 6px;
      background: var(--mj-bg-surface-elevated);
      border: 1px solid var(--mj-border-default);
      font-size: 12px;
      color: var(--mj-text-primary);
    }
    .tag-cloud-scheme-group {
      display: inline-flex;
      align-items: center;
      gap: 4px;
    }
    .tag-cloud-body {
      flex: 1 1 auto;
      min-height: 0;
      display: flex;
      flex-direction: column;
    }
    .tag-cloud-stage-wrap {
      flex: 1 1 auto;
      width: 100%;
      height: 100%;
      min-height: 220px;
      display: flex;
      align-items: center;
      justify-content: center;
      padding: 16px;
      box-sizing: border-box;
      overflow: hidden;
    }
    .tag-cloud-svg-host {
      width: 100%;
      height: 100%;
      display: block;
    }
    .tag-cloud-drilldown-wrap {
      width: 100%;
      height: 100%;
      min-height: 0;
    }
    .tag-cloud-loading {
      display: flex;
      align-items: center;
      justify-content: center;
      width: 100%;
      height: 100%;
    }
  `],
})
export class TagCloudViewRendererComponent
  extends BaseAngularComponent
  implements OnInit, OnChanges, IViewRenderer<TagCloudViewConfigSpec>
{
  private readonly cdr = inject(ChangeDetectorRef);

  // ---- IViewRenderer inputs ----
  @Input() entity: EntityInfo | null = null;
  @Input() records: Record<string, unknown>[] = [];
  @Input() selectedRecordId: string | null = null;
  @Input() filterText: string | null = null;
  @Input() config: TagCloudViewConfigSpec = {};

  @Input()
  set provider(value: IMetadataProvider | null | undefined) {
    this.Provider = value ?? null;
  }
  get provider(): IMetadataProvider | null | undefined {
    return this.Provider;
  }

  // ---- IViewRenderer outputs ----
  @Output() recordSelected = new EventEmitter<unknown>();
  @Output() recordOpened = new EventEmitter<unknown>();
  @Output() configChanged = new EventEmitter<TagCloudViewConfigSpec>();
  @Output() dataRequest = new EventEmitter<ViewDataRequest>();
  @Output() configureRequested = new EventEmitter<void>();
  @Output() DrilldownToGridRequested = new EventEmitter<ViewDrilldownFilterRequest>();
  /** NAVIGATION: a drill-down grid foreign-key click asks the outer app to open the related record. */
  @Output() OpenRelatedRecordRequested: NonNullable<IViewRenderer['OpenRelatedRecordRequested']> = new EventEmitter();

  // ---- View state ----
  public Projection: TagCloudProjection = {
    FieldName: '',
    WeightOp: 'count',
    Items: [],
    TotalRecords: 0,
    DistinctTagCount: 0,
    RestrictedByFls: false,
  };
  public WordCloudItems: WordCloudItem[] = [];
  public HoveredTag: TagCloudItem | null = null;
  public IsLoadingTaggedItems = false;

  public DrilldownTabs: PersistedDrilldownTab[] = [];
  public HydratedDrilldownTabs: HydratedDrilldownTab[] = [];
  public ActiveDrilldownTabId: string | null = null;
  public DrilldownSplitSize = DEFAULT_DRILLDOWN_SPLIT_SIZE;
  public DrilldownGridParams: RunViewParams | null = null;

  private tagItemsByLowerTag = new Map<string, TagCloudItem>();
  private tagColorByLowerTag = new Map<string, string>();
  private cachedTaggedLinks: TaggedItemRecordLink[] = [];
  private loadedTaggedEntityId: string | null = null;

  public get EffectiveFieldName(): string {
    return this.config?.fieldName?.trim() || ResolveDefaultTagCloudField(this.entity);
  }

  public get ColorScheme(): TagCloudColorScheme {
    return this.config?.colorScheme ?? 'categorical';
  }

  public get WordCloudColorMode(): 'brand' | 'categorical' | 'weight-gradient' {
    switch (this.ColorScheme) {
      case 'brand':
        return 'brand';
      case 'sequential':
        return 'weight-gradient';
      default:
        return 'categorical';
    }
  }

  public get EffectiveMaxTags(): number {
    return this.config?.maxTags ?? DEFAULT_MAX_TAGS;
  }

  public get ActiveSourceLabel(): string {
    if (this.config?.sourceMode === 'tagged_items') {
      return 'MJ: Tagged Items';
    }
    const fieldName = this.EffectiveFieldName;
    const field = this.entity?.Fields.find((f) => f.Name.toLowerCase() === fieldName.toLowerCase());
    return field?.DisplayNameOrName || fieldName || 'Select a field';
  }

  ngOnInit(): void {
    this.DrilldownGridParams = this.entity ? { EntityName: this.entity.Name } : null;
    this.DrilldownSplitSize = ClampDrilldownSplitSize(this.config?.drilldownSplitSize);
    if (this.config?.sourceMode === 'tagged_items') {
      void this.loadTaggedItemsAndRebuild();
    } else {
      this.rebuildProjection();
    }
  }

  ngOnChanges(changes: SimpleChanges): void {
    if (changes['entity']) {
      this.DrilldownGridParams = this.entity ? { EntityName: this.entity.Name } : null;
      this.loadedTaggedEntityId = null;
      this.cachedTaggedLinks = [];
    }
    if (changes['config']) {
      this.DrilldownSplitSize = ClampDrilldownSplitSize(this.config?.drilldownSplitSize);
    }
    if (this.config?.sourceMode === 'tagged_items') {
      void this.loadTaggedItemsAndRebuild();
    } else {
      this.rebuildProjection();
    }
  }

  public SetColorScheme(scheme: TagCloudColorScheme): void {
    if (this.ColorScheme === scheme) return;
    this.config = { ...this.config, colorScheme: scheme };
    this.configChanged.emit(this.config);
    this.rebuildWordCloudItems();
    this.cdr.markForCheck();
  }

  public OnWordClick(event: WordCloudItemEvent): void {
    const tagText = event.Item.Text;
    const lower = tagText.toLowerCase();
    const matched = this.tagItemsByLowerTag.get(lower);
    const accent = this.tagColorByLowerTag.get(lower) ?? 'var(--mj-brand-primary)';
    const fieldName = this.config?.sourceMode === 'tagged_items' ? '__tagged_items__' : this.EffectiveFieldName;
    const fieldLabel = this.ActiveSourceLabel;

    const predicates = [{ Field: fieldName, FieldLabel: fieldLabel, Value: tagText }];
    const tab: PersistedDrilldownTab = {
      id: BuildDrilldownTabId(predicates),
      label: `${tagText}`,
      filterPredicates: predicates,
      accentColor: accent,
    };

    const result = OpenOrFocusDrilldownTab(this.DrilldownTabs, tab);
    this.DrilldownTabs = result.Tabs;
    this.ActiveDrilldownTabId = result.ActiveTabId;
    this.rehydrateDrilldownTabs(matched ? new Map([[lower, matched.MatchingRecords]]) : undefined);
    this.cdr.markForCheck();
  }

  public OnWordHover(event: WordCloudItemEvent): void {
    this.HoveredTag = this.tagItemsByLowerTag.get(event.Item.Text.toLowerCase()) ?? null;
    this.cdr.markForCheck();
  }

  public OnWordLeave(): void {
    this.HoveredTag = null;
    this.cdr.markForCheck();
  }

  public OnSelectDrilldownTab(tabId: string): void {
    this.ActiveDrilldownTabId = tabId;
    this.cdr.markForCheck();
  }

  public OnCloseDrilldownTab(tabId: string): void {
    const next = CloseDrilldownTab(this.DrilldownTabs, this.ActiveDrilldownTabId, tabId);
    this.DrilldownTabs = next.Tabs;
    this.ActiveDrilldownTabId = next.ActiveTabId;
    this.rehydrateDrilldownTabs();
    this.cdr.markForCheck();
  }

  public ResetDrilldownTabs(): void {
    this.DrilldownTabs = [];
    this.HydratedDrilldownTabs = [];
    this.ActiveDrilldownTabId = null;
    this.cdr.markForCheck();
  }

  public OnSplitResizeEnd(size: number): void {
    const bottomSize = ClampDrilldownSplitSize(size);
    this.DrilldownSplitSize = bottomSize;
    this.config = { ...this.config, drilldownSplitSize: bottomSize };
    this.configChanged.emit(this.config);
  }

  public OnOpenAsGridFilter(tab: PersistedDrilldownTab): void {
    this.DrilldownToGridRequested.emit({
      Filters: tab.filterPredicates.map((p) => ({
        Field: p.Field,
        Value: p.Value,
        IsBlank: p.IsBlank,
      })),
      Label: tab.label,
    });
  }

  public OnDrilldownRowClicked(event: AfterRowClickEventArgs): void {
    if (event.row) {
      this.recordSelected.emit(event.row);
    }
  }

  public OnDrilldownRowDoubleClicked(event: AfterRowDoubleClickEventArgs): void {
    if (event.row) {
      this.recordOpened.emit(event.row);
    }
  }

  public FormatWeight(weight: number): string {
    return Number.isInteger(weight)
      ? weight.toLocaleString('en-US')
      : weight.toLocaleString('en-US', { maximumFractionDigits: 2 });
  }

  private async loadTaggedItemsAndRebuild(): Promise<void> {
    const entityId = this.entity?.ID;
    if (!entityId) {
      this.rebuildProjection();
      return;
    }

    if (!UUIDsEqual(this.loadedTaggedEntityId, entityId)) {
      this.IsLoadingTaggedItems = true;
      this.cdr.markForCheck();
      try {
        const rv = RunView.FromMetadataProvider(this.ProviderToUse);
        const result = await rv.RunView<TaggedItemRow>(
          {
            EntityName: 'MJ: Tagged Items',
            Fields: ['Tag', 'RecordID', 'Weight'],
            ExtraFilter: `EntityID='${entityId}'`,
            ResultType: 'simple',
          },
          this.ProviderToUse.CurrentUser
        );
        this.cachedTaggedLinks = result.Success
          ? result.Results.filter((r) => Boolean(r.Tag && r.RecordID)).map((r) => ({
              TagName: String(r.Tag),
              RecordID: String(r.RecordID),
              ...(typeof r.Weight === 'number' ? { Weight: r.Weight } : {}),
            }))
          : [];
        this.loadedTaggedEntityId = entityId;
      } catch {
        this.cachedTaggedLinks = [];
      } finally {
        this.IsLoadingTaggedItems = false;
      }
    }

    this.rebuildProjection();
  }

  private rebuildProjection(): void {
    const viewingRecords = (this.records ?? []) as ViewingRecord[];
    if (this.config?.sourceMode === 'tagged_items') {
      const pkFieldNames = this.entity?.PrimaryKeys.map((pk) => pk.Name) ?? [];
      const authorizedRecordsById = this.buildAuthorizedTaggedRecordsMap(viewingRecords, pkFieldNames);
      const authorizedLinks = this.cachedTaggedLinks.filter((link) => {
        const normalizedLinkId = NormalizeRecordKey(link.RecordID);
        return normalizedLinkId.length > 0 && authorizedRecordsById.has(normalizedLinkId);
      });
      this.Projection = TagCloudAggregatorEngine.AggregateTaggedItems(
        authorizedLinks,
        authorizedRecordsById,
        {
          MaxTags: this.EffectiveMaxTags,
          MinFrequency: this.config?.minFrequency ?? DEFAULT_MIN_FREQUENCY,
          WeightOp: this.config?.weightOp,
          WeightField: this.config?.weightField,
          EntityInfo: this.entity,
          User: this.ProviderToUse?.CurrentUser ?? null,
        }
      );
    } else {
      this.Projection = TagCloudAggregatorEngine.Build(
        viewingRecords,
        {
          FieldName: this.EffectiveFieldName,
          WeightField: this.config?.weightField,
          WeightOp: this.config?.weightOp ?? 'count',
          MaxTags: this.EffectiveMaxTags,
          MinFrequency: this.config?.minFrequency ?? DEFAULT_MIN_FREQUENCY,
          SplitDelimiters: this.config?.splitDelimiters,
          ColorScheme: this.ColorScheme,
        },
        this.entity,
        this.ProviderToUse?.CurrentUser ?? null
      );
    }

    this.rebuildWordCloudItems();
    this.rehydrateDrilldownTabs();
    this.cdr.markForCheck();
  }

  private buildAuthorizedTaggedRecordsMap(
    records: readonly ViewingRecord[],
    pkFieldNames: readonly string[]
  ): Map<string, ViewingRecord> {
    const byId = new Map<string, ViewingRecord>();
    for (const rec of records) {
      if (pkFieldNames.length === 1) {
        const pkName = pkFieldNames[0];
        const rawVal = rec[pkName];
        if (rawVal !== null && rawVal !== undefined && String(rawVal).trim().length > 0) {
          const normalizedVal = NormalizeRecordKeyValue(String(rawVal));
          byId.set(normalizedVal, rec);
          byId.set(`${pkName.toLowerCase()}|${normalizedVal}`, rec);
        }
      } else if (pkFieldNames.length > 1) {
        const parts: string[] = [];
        for (const pkName of pkFieldNames) {
          const rawVal = rec[pkName];
          if (rawVal !== null && rawVal !== undefined) {
            parts.push(`${pkName.toLowerCase()}|${NormalizeRecordKeyValue(String(rawVal))}`);
          }
        }
        if (parts.length === pkFieldNames.length) {
          byId.set(parts.join('||'), rec);
        }
      }
    }
    return byId;
  }

  private rebuildWordCloudItems(): void {
    this.tagItemsByLowerTag.clear();
    this.tagColorByLowerTag.clear();
    const items: WordCloudItem[] = [];

    this.Projection.Items.forEach((item, idx) => {
      const lower = item.Tag.toLowerCase();
      this.tagItemsByLowerTag.set(lower, item);
      const colorToken =
        this.ColorScheme === 'categorical'
          ? TAG_CLOUD_ACCENT_TOKENS[idx % TAG_CLOUD_ACCENT_TOKENS.length]
          : 'var(--mj-brand-primary)';
      this.tagColorByLowerTag.set(lower, colorToken);
      items.push({
        Text: item.Tag,
        Weight: Math.max(0.15, item.NormalizedWeight),
        Category: item.Tag,
        Metadata: { RecordCount: item.RecordCount, RawWeight: item.Weight },
      });
    });

    this.WordCloudItems = items;
  }

  private rehydrateDrilldownTabs(overrideMap?: Map<string, ViewingRecord[]>): void {
    this.ActiveDrilldownTabId = ResolveActiveDrilldownTabId(this.DrilldownTabs, this.ActiveDrilldownTabId);
    this.HydratedDrilldownTabs = this.DrilldownTabs.map((tab) => {
      const targetVal = tab.filterPredicates[0]?.Value?.toLowerCase() ?? '';
      const matchedRecords =
        overrideMap?.get(targetVal) ??
        this.tagItemsByLowerTag.get(targetVal)?.MatchingRecords ??
        [];
      return {
        Tab: tab,
        Records: matchedRecords as Record<string, unknown>[],
      };
    });
  }
}

/** Tree-shaking guard for dynamic mounting via ClassFactory. */
export function LoadTagCloudViewRenderer(): void {
  // no-op; presence prevents tree-shaking of this component
}
