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
import { EntityInfo } from '@memberjunction/core';
import { BaseAngularComponent } from '@memberjunction/ng-base-types';
import {
  BuildPkString,
  CardRecordGroup,
  CardTemplateEngine,
  CardsLayoutMode,
  CardsViewConfigSpec,
  GridConditionalFormatEngine,
  PivotNumberFormat,
  ViewingRecord,
} from '@memberjunction/viewing-core';
import { IViewRenderer } from '../view-type.contracts';
import { CardTemplate, RecordOpenedEvent, RecordSelectedEvent } from '../../types';

/**
 * CardsViewRendererComponent
 * --------------------------
 * World-class Cards gallery renderer honoring {@link IViewRenderer<CardsViewConfigSpec>}.
 * Supports Magazine / Masonry / Compact layouts, explicit Field-Role mapping via
 * {@link CardTemplateEngine.ApplyRoleConfig}, sectioned GroupBy headers via
 * {@link CardTemplateEngine.GroupCardsByField}, prominent KPI badges, hover quick actions
 * (Open, Copy Link), and multi-select checkboxes + floating batch bar.
 */
@Component({
  standalone: false,
  selector: 'mj-cards-view-renderer',
  encapsulation: ViewEncapsulation.None,
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="cards-renderer-shell" data-testid="cards-view-renderer">
      <div class="cards-gallery-toolbar">
        <div class="cards-toolbar-left">
          <div class="cards-layout-switcher" role="group" aria-label="Cards layout">
            <button
              mjButton
              type="button"
              Size="sm"
              [Variant]="Layout === 'magazine' ? 'primary' : 'outline'"
              data-testid="cards-layout-magazine"
              (click)="SetLayout('magazine')">
              <i class="fa-solid fa-table-cells-large" aria-hidden="true"></i>
              <span>Magazine</span>
            </button>
            <button
              mjButton
              type="button"
              Size="sm"
              [Variant]="Layout === 'masonry' ? 'primary' : 'outline'"
              data-testid="cards-layout-masonry"
              (click)="SetLayout('masonry')">
              <i class="fa-solid fa-grip" aria-hidden="true"></i>
              <span>Masonry</span>
            </button>
            <button
              mjButton
              type="button"
              Size="sm"
              [Variant]="Layout === 'compact' ? 'primary' : 'outline'"
              data-testid="cards-layout-compact"
              (click)="SetLayout('compact')">
              <i class="fa-solid fa-list" aria-hidden="true"></i>
              <span>Compact</span>
            </button>
          </div>

          @if (GroupByField) {
            <span class="cards-group-chip" data-testid="cards-groupby-chip">
              <i class="fa-solid fa-layer-group" aria-hidden="true"></i>
              <span>Grouped by {{ GroupByFieldLabel }} ({{ RecordGroups.length }})</span>
            </span>
          }
        </div>

        <div class="cards-toolbar-right">
          <button
            mjButton
            type="button"
            Size="sm"
            [Variant]="EnableMultiSelect ? 'primary' : 'outline'"
            data-testid="cards-toggle-multiselect-btn"
            (click)="ToggleMultiSelectMode()">
            <i class="fa-regular fa-square-check" aria-hidden="true"></i>
            <span>Select</span>
          </button>
          <button
            mjButton
            type="button"
            Variant="outline"
            Size="sm"
            data-testid="cards-configure-btn"
            (click)="configureRequested.emit()">
            <i class="fa-solid fa-sliders" aria-hidden="true"></i>
            <span>Configure</span>
          </button>
        </div>
      </div>

      <div class="cards-gallery-body">
        @if (IsGrouped) {
          @for (group of RecordGroups; track group.Key) {
            <section class="cards-group-section" data-testid="cards-group-section">
              <header class="cards-group-header">
                <span class="cards-group-title">{{ group.Label }}</span>
                <span class="cards-group-count">{{ group.Records.length }}</span>
              </header>
              <mj-entity-cards
                [Provider]="Provider"
                [entity]="entity"
                [records]="group.Records"
                [selectedRecordId]="selectedRecordId"
                [CardTemplate]="ResolvedTemplate"
                [HiddenFieldMatches]="HiddenFieldMatches"
                [filterText]="filterText ?? ''"
                [Layout]="Layout"
                [MetricField]="MetricField"
                [MetricFormat]="MetricFormat"
                [ShowQuickActions]="ShowQuickActions"
                [EnableMultiSelect]="EnableMultiSelect"
                [MultiSelectedIds]="MultiSelectedIds"
                (recordSelected)="OnRecordSelected($event)"
                (recordOpened)="OnRecordOpened($event)"
                (MultiSelectToggled)="OnMultiSelectToggled($event)"
                (CopyLinkRequested)="OnCopyLinkRequested($event)">
              </mj-entity-cards>
            </section>
          }
        } @else {
          <mj-entity-cards
            [Provider]="Provider"
            [entity]="entity"
            [records]="records"
            [selectedRecordId]="selectedRecordId"
            [CardTemplate]="ResolvedTemplate"
            [HiddenFieldMatches]="HiddenFieldMatches"
            [filterText]="filterText ?? ''"
            [Layout]="Layout"
            [MetricField]="MetricField"
            [MetricFormat]="MetricFormat"
            [ShowQuickActions]="ShowQuickActions"
            [EnableMultiSelect]="EnableMultiSelect"
            [MultiSelectedIds]="MultiSelectedIds"
            (recordSelected)="OnRecordSelected($event)"
            (recordOpened)="OnRecordOpened($event)"
            (MultiSelectToggled)="OnMultiSelectToggled($event)"
            (CopyLinkRequested)="OnCopyLinkRequested($event)">
          </mj-entity-cards>
        }
      </div>

      @if (EnableMultiSelect && MultiSelectedIds.size > 0) {
        <div class="cards-batch-bar" data-testid="cards-batch-bar">
          <span class="cards-batch-count">{{ MultiSelectedIds.size }} selected</span>
          <button
            mjButton
            type="button"
            Size="sm"
            Variant="outline"
            data-testid="cards-batch-select-all"
            (click)="SelectAllVisible()">
            Select All ({{ records.length }})
          </button>
          <button
            mjButton
            type="button"
            Size="sm"
            Variant="outline"
            data-testid="cards-batch-copy-tsv"
            (click)="CopySelectedAsTsv()">
            <i class="fa-solid fa-copy" aria-hidden="true"></i>
            <span>{{ BatchFeedback || 'Copy TSV' }}</span>
          </button>
          <button
            mjButton
            type="button"
            Size="sm"
            Variant="outline"
            data-testid="cards-batch-clear"
            (click)="ClearMultiSelection()">
            Clear
          </button>
        </div>
      }
    </div>
  `,
  styles: [`
    mj-cards-view-renderer {
      display: block;
      height: 100%;
      min-height: 0;
    }
    .cards-renderer-shell {
      position: relative;
      display: flex;
      flex-direction: column;
      height: 100%;
      min-height: 0;
      background: var(--mj-bg-surface);
    }
    .cards-gallery-toolbar {
      display: flex;
      align-items: center;
      justify-content: space-between;
      flex-wrap: wrap;
      gap: 8px;
      padding: 8px 12px;
      background: var(--mj-bg-surface-card);
      border-bottom: 1px solid var(--mj-border-default);
      flex-shrink: 0;
    }
    .cards-toolbar-left,
    .cards-toolbar-right,
    .cards-layout-switcher {
      display: flex;
      align-items: center;
      gap: 6px;
      flex-wrap: wrap;
    }
    .cards-group-chip {
      display: inline-flex;
      align-items: center;
      gap: 6px;
      padding: 4px 10px;
      border-radius: 999px;
      background: color-mix(in srgb, var(--mj-brand-primary) 12%, var(--mj-bg-surface));
      color: var(--mj-brand-primary);
      font-size: 12px;
      font-weight: 500;
    }
    .cards-gallery-body {
      flex: 1 1 auto;
      min-height: 0;
      overflow-y: auto;
      padding: 12px;
    }
    .cards-group-section {
      margin-bottom: 20px;
    }
    .cards-group-header {
      display: flex;
      align-items: center;
      gap: 8px;
      padding: 6px 4px 10px 4px;
      margin-bottom: 8px;
      border-bottom: 1px solid var(--mj-border-default);
    }
    .cards-group-title {
      font-size: 13px;
      font-weight: 600;
      color: var(--mj-text-primary);
    }
    .cards-group-count {
      padding: 1px 8px;
      border-radius: 999px;
      background: var(--mj-bg-surface-sunken);
      color: var(--mj-text-secondary);
      font-size: 11px;
      font-weight: 600;
      font-variant-numeric: tabular-nums;
    }
    .cards-batch-bar {
      position: sticky;
      bottom: 12px;
      align-self: center;
      display: inline-flex;
      align-items: center;
      gap: 8px;
      padding: 8px 14px;
      border-radius: 999px;
      background: var(--mj-bg-surface-elevated);
      border: 1px solid var(--mj-brand-primary);
      box-shadow: 0 8px 24px rgba(0, 0, 0, 0.16);
      z-index: 10;
    }
    .cards-batch-count {
      font-size: 12px;
      font-weight: 600;
      color: var(--mj-brand-primary);
      padding-right: 4px;
    }
  `],
})
export class CardsViewRendererComponent
  extends BaseAngularComponent
  implements OnInit, OnChanges, IViewRenderer<CardsViewConfigSpec>
{
  private readonly cdr = inject(ChangeDetectorRef);

  // ---- IViewRenderer inputs (camelCase per host contract) ----
  @Input() entity: EntityInfo | null = null;
  @Input() records: Record<string, unknown>[] = [];
  @Input() selectedRecordId: string | null = null;
  @Input() filterText: string | null = null;
  @Input() config: CardsViewConfigSpec = {};

  // ---- Host-level inputs for <mj-entity-cards> ----
  @Input() CardTemplate: CardTemplate | null = null;

  /** @deprecated Use {@link CardTemplate}. */
  @Input() set cardTemplate(value: CardTemplate | null) {
    this.CardTemplate = value;
  }
  /** @deprecated Use {@link CardTemplate}. */
  get cardTemplate(): CardTemplate | null {
    return this.CardTemplate;
  }

  @Input() HiddenFieldMatches: Map<string, string> = new Map();

  /** @deprecated Use {@link HiddenFieldMatches}. */
  @Input() set hiddenFieldMatches(value: Map<string, string>) {
    this.HiddenFieldMatches = value;
  }
  /** @deprecated Use {@link HiddenFieldMatches}. */
  get hiddenFieldMatches(): Map<string, string> {
    return this.HiddenFieldMatches;
  }

  /** Optional custom deep-link builder for card "Copy Link" actions. */
  @Input() RecordUrlBuilder?: (entityName: string, pkString: string, record: ViewingRecord) => string;

  // ---- IViewRenderer outputs ----
  @Output() recordSelected = new EventEmitter<unknown>();
  @Output() recordOpened = new EventEmitter<unknown>();
  @Output() configChanged = new EventEmitter<CardsViewConfigSpec>();
  @Output() configureRequested = new EventEmitter<void>();
  @Output() CopyRecordLinkRequested = new EventEmitter<{
    EntityName: string;
    PkString: string;
    Url: string;
    Record: ViewingRecord;
  }>();

  // ---- Computed gallery state ----
  public ResolvedTemplate: CardTemplate | null = null;
  public RecordGroups: CardRecordGroup[] = [];
  public MultiSelectedIds = new Set<string>();
  public BatchFeedback = '';

  public get Layout(): CardsLayoutMode {
    return this.config?.layout ?? 'magazine';
  }

  public get MetricField(): string | null {
    return this.config?.metricField ?? null;
  }

  public get MetricFormat(): PivotNumberFormat {
    return this.config?.metricFormat ?? 'compact';
  }

  public get ShowQuickActions(): boolean {
    return this.config?.showQuickActions ?? true;
  }

  public get EnableMultiSelect(): boolean {
    return this.config?.enableMultiSelect ?? false;
  }

  public get GroupByField(): string | null {
    return this.config?.groupByField?.trim() || null;
  }

  public get GroupByFieldLabel(): string {
    if (!this.GroupByField) return '';
    const field = this.entity?.Fields.find(
      (f) => f.Name.toLowerCase() === this.GroupByField!.toLowerCase()
    );
    return field?.DisplayNameOrName ?? this.GroupByField;
  }

  public get IsGrouped(): boolean {
    return Boolean(this.GroupByField) && this.RecordGroups.length > 0;
  }

  ngOnInit(): void {
    this.rebuildGalleryState();
  }

  ngOnChanges(_changes: SimpleChanges): void {
    this.rebuildGalleryState();
  }

  public SetLayout(layout: CardsLayoutMode): void {
    if (this.Layout === layout) return;
    this.config = { ...this.config, layout };
    this.configChanged.emit(this.config);
    this.cdr.markForCheck();
  }

  public ToggleMultiSelectMode(): void {
    const next = !this.EnableMultiSelect;
    this.config = { ...this.config, enableMultiSelect: next };
    if (!next) {
      this.MultiSelectedIds = new Set<string>();
    }
    this.configChanged.emit(this.config);
    this.cdr.markForCheck();
  }

  public OnMultiSelectToggled(event: { Record: Record<string, unknown>; PkString: string; Selected: boolean }): void {
    const next = new Set(this.MultiSelectedIds);
    if (event.Selected && event.PkString) {
      next.add(event.PkString);
    } else if (event.PkString) {
      next.delete(event.PkString);
    }
    this.MultiSelectedIds = next;
    this.cdr.markForCheck();
  }

  public SelectAllVisible(): void {
    const next = new Set<string>();
    if (this.entity) {
      for (const rec of this.records) {
        const pk = BuildPkString(rec, this.entity);
        if (pk) next.add(pk);
      }
    }
    this.MultiSelectedIds = next;
    this.cdr.markForCheck();
  }

  public ClearMultiSelection(): void {
    this.MultiSelectedIds = new Set<string>();
    this.BatchFeedback = '';
    this.cdr.markForCheck();
  }

  public CopySelectedAsTsv(): void {
    if (!this.entity || this.MultiSelectedIds.size === 0) return;
    const selectedRecords = this.records.filter((r) =>
      this.MultiSelectedIds.has(BuildPkString(r, this.entity!))
    ) as ViewingRecord[];
    const fields = this.entity.Fields.filter((f) => f.DefaultInView || f.IsNameField).map((f) => f.Name);
    const fieldNames = fields.length > 0 ? fields : Object.keys(selectedRecords[0] ?? {});
    const tsv = GridConditionalFormatEngine.FormatRangeAsTsv(selectedRecords, fieldNames, true);
    if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
      void navigator.clipboard.writeText(tsv);
    }
    this.BatchFeedback = `Copied ${selectedRecords.length}`;
    this.cdr.markForCheck();
  }

  /** Builds a navigable MJ Explorer deep-link URL for a card record (honoring `RecordUrlBuilder` when provided). */
  public BuildRecordLinkUrl(entityName: string, pkString: string, record: ViewingRecord): string {
    if (this.RecordUrlBuilder) {
      return this.RecordUrlBuilder(entityName, pkString, record);
    }
    const relativePath = `/resource/record/${encodeURIComponent(entityName)}/${encodeURIComponent(pkString)}`;
    if (typeof window !== 'undefined' && window.location?.origin && window.location.origin !== 'null') {
      return `${window.location.origin}${relativePath}`;
    }
    return relativePath;
  }

  public OnCopyLinkRequested(event: { Record: Record<string, unknown>; PkString: string }): void {
    if (!this.entity || !event.PkString) return;
    const record = event.Record as ViewingRecord;
    const linkUrl = this.BuildRecordLinkUrl(this.entity.Name, event.PkString, record);
    if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
      void navigator.clipboard.writeText(linkUrl);
    }
    this.CopyRecordLinkRequested.emit({
      EntityName: this.entity.Name,
      PkString: event.PkString,
      Url: linkUrl,
      Record: record,
    });
  }

  OnRecordSelected(event: RecordSelectedEvent): void {
    this.recordSelected.emit(event.record);
  }

  /** @deprecated Use {@link OnRecordSelected}. */
  onRecordSelected(event: RecordSelectedEvent): void {
    return this.OnRecordSelected(event);
  }

  OnRecordOpened(event: RecordOpenedEvent): void {
    this.recordOpened.emit(event.record);
  }

  /** @deprecated Use {@link OnRecordOpened}. */
  onRecordOpened(event: RecordOpenedEvent): void {
    return this.OnRecordOpened(event);
  }

  private rebuildGalleryState(): void {
    this.ResolvedTemplate = CardTemplateEngine.ApplyRoleConfig(
      this.entity,
      this.CardTemplate,
      this.config
    );
    this.RecordGroups = CardTemplateEngine.GroupCardsByField(
      (this.records ?? []) as ViewingRecord[],
      this.GroupByField
    );
  }
}

/** Tree-shaking guard. */
export function LoadCardsViewRenderer(): void {
  // no-op; presence prevents tree-shaking of this component
}
