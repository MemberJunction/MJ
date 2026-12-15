import {
  ChangeDetectionStrategy,
  Component,
  EventEmitter,
  Input,
  Output,
  ViewEncapsulation,
} from '@angular/core';
import { EntityInfo, RunViewParams } from '@memberjunction/core';
import { UUIDsEqual } from '@memberjunction/global';
import { BaseAngularComponent } from '@memberjunction/ng-base-types';
import { AfterRowClickEventArgs, AfterRowDoubleClickEventArgs } from '../../entity-data-grid/events/grid-events';
import { ForeignKeyClickEvent } from '../../entity-data-grid/models/grid-types';
import { ViewRelatedRecordNavigation } from '../view-type.contracts';
import { HydratedDrilldownTab, PersistedDrilldownTab } from './drilldown-tabs.helper';

/**
 * Shared multi-tab drill-down pane used by {@link ChartViewRendererComponent} and
 * {@link PivotViewRendererComponent} inside the bottom area of a vertical `<mj-split-pane>`.
 *
 * Displays a horizontally scrollable tab strip (with record counts, active highlight, and per-tab
 * close buttons), an `"Open as Grid Filter"` action for the active tab, and a full-height
 * `<mj-entity-data-grid>` that flexes cleanly as the vertical splitter is resized.
 */
@Component({
  standalone: false,
  selector: 'mj-drilldown-tabs-pane',
  encapsulation: ViewEncapsulation.None,
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div
      class="drilldown-tabs-panel"
      [attr.data-testid]="TestIdPrefix + '-drilldown-panel'">
      <div class="drilldown-tabs-header">
        <div
          class="drilldown-tab-strip"
          role="tablist"
          aria-label="Drill-down slices">
          @for (entry of Tabs; track entry.Tab.id) {
            <div
              class="drilldown-tab"
              role="tab"
              tabindex="0"
              [class.drilldown-tab--active]="entry.Tab.id === EffectiveActiveTab?.Tab?.id"
              [style.--drilldown-tab-accent]="entry.Tab.accentColor || null"
              [attr.aria-selected]="entry.Tab.id === EffectiveActiveTab?.Tab?.id"
              [attr.data-tab-id]="entry.Tab.id"
              [attr.data-accent-color]="entry.Tab.accentColor || null"
              data-testid="drilldown-tab"
              (click)="TabSelected.emit(entry.Tab.id)"
              (keydown.enter)="TabSelected.emit(entry.Tab.id)"
              (keydown.space)="$event.preventDefault(); TabSelected.emit(entry.Tab.id)">
              @if (entry.Tab.accentColor) {
                <span
                  class="drilldown-tab-swatch"
                  data-testid="drilldown-tab-swatch"
                  [style.background]="entry.Tab.accentColor"
                  aria-hidden="true">
                </span>
              } @else {
                <i class="fa-solid fa-filter drilldown-tab-icon" aria-hidden="true"></i>
              }
              <span class="drilldown-tab-label">{{ entry.Tab.label }}</span>
              <span class="drilldown-tab-count">({{ entry.Records.length }})</span>
              <button
                type="button"
                class="drilldown-tab-close"
                [attr.aria-label]="'Close ' + entry.Tab.label"
                data-testid="drilldown-tab-close"
                (click)="$event.stopPropagation(); TabClosed.emit(entry.Tab.id)">
                <i class="fa-solid fa-xmark" aria-hidden="true"></i>
              </button>
            </div>
          }
        </div>

        <div class="drilldown-tabs-actions">
          @if (EffectiveActiveTab) {
            <button
              mjButton
              type="button"
              Variant="outline"
              Size="sm"
              [attr.data-testid]="TestIdPrefix + '-drilldown-open-grid-btn'"
              (click)="OpenAsGridFilterRequested.emit(EffectiveActiveTab.Tab)">
              <i class="fa-solid fa-table" aria-hidden="true"></i>
              <span>Open as Grid Filter</span>
            </button>
          }
          <button
            mjButton
            type="button"
            Variant="icon"
            Size="sm"
            [AriaLabel]="Tabs.length > 1 ? 'Close all drill-down tabs' : 'Close drilldown'"
            [attr.title]="Tabs.length > 1 ? 'Close all drill-down tabs' : 'Close drilldown'"
            [attr.data-testid]="TestIdPrefix + '-drilldown-close-btn'"
            (click)="CloseAllRequested.emit()">
            <i class="fa-solid fa-xmark" aria-hidden="true"></i>
          </button>
        </div>
      </div>

      <div class="drilldown-grid-wrap">
        @if (Entity && GridParams && EffectiveActiveTab) {
          <mj-entity-data-grid
            [Provider]="Provider"
            [Data]="EffectiveActiveTab.Records"
            [Params]="GridParams"
            [AllowLoad]="false"
            [AutoLoadEntityActions]="false"
            [ShowToolbar]="false"
            [ShowPager]="false"
            [SelectionMode]="'none'"
            [Height]="'auto'"
            (AfterRowClick)="RowClicked.emit($event)"
            (AfterRowDoubleClick)="RowDoubleClicked.emit($event)"
            (ForeignKeyClick)="OnForeignKeyClick($event)">
          </mj-entity-data-grid>
        }
      </div>
    </div>
  `,
  styles: [`
    mj-drilldown-tabs-pane {
      display: block;
      width: 100%;
      height: 100%;
      min-height: 0;
    }
    .drilldown-tabs-panel {
      display: flex;
      flex-direction: column;
      height: 100%;
      min-height: 0;
      background: var(--mj-bg-surface);
      border-top: 2px solid var(--mj-brand-primary);
    }
    .drilldown-tabs-header {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
      padding: 4px 10px 0 8px;
      background: var(--mj-bg-surface-card);
      border-bottom: 1px solid var(--mj-border-default);
      flex-shrink: 0;
      min-height: 38px;
    }
    .drilldown-tab-strip {
      display: flex;
      align-items: flex-end;
      gap: 4px;
      overflow-x: auto;
      min-width: 0;
      flex: 1 1 auto;
      scrollbar-width: thin;
    }
    .drilldown-tab {
      display: inline-flex;
      align-items: center;
      gap: 6px;
      padding: 6px 8px 6px 10px;
      border-radius: 6px 6px 0 0;
      border: 1px solid transparent;
      border-bottom: 2px solid transparent;
      background: transparent;
      color: var(--mj-text-secondary);
      font-size: 12px;
      line-height: 1.2;
      white-space: nowrap;
      cursor: pointer;
      user-select: none;
      transition: background-color 120ms ease, color 120ms ease, border-color 120ms ease;
    }
    .drilldown-tab:hover {
      background: var(--mj-bg-surface-hover);
      color: var(--mj-text-primary);
    }
    .drilldown-tab:focus-visible {
      outline: none;
      box-shadow: var(--mj-focus-ring);
    }
    .drilldown-tab--active {
      background: var(--mj-bg-surface);
      color: var(--mj-text-primary);
      font-weight: 600;
      border-color: var(--mj-border-default);
      border-bottom-color: var(--drilldown-tab-accent, var(--mj-brand-primary));
    }
    .drilldown-tab-swatch {
      width: 9px;
      height: 9px;
      border-radius: 50%;
      flex-shrink: 0;
      box-shadow: 0 0 0 1px color-mix(in srgb, var(--mj-text-primary) 16%, transparent);
    }
    .drilldown-tab-icon {
      font-size: 11px;
      color: var(--mj-brand-primary);
      opacity: 0.85;
    }
    .drilldown-tab-label {
      max-width: 220px;
      overflow: hidden;
      text-overflow: ellipsis;
    }
    .drilldown-tab-count {
      font-size: 11px;
      font-weight: 500;
      color: var(--mj-text-muted);
      font-variant-numeric: tabular-nums;
    }
    .drilldown-tab-close {
      display: inline-flex;
      align-items: center;
      justify-content: center;
      width: 18px;
      height: 18px;
      padding: 0;
      border: none;
      border-radius: 4px;
      background: transparent;
      color: var(--mj-text-muted);
      cursor: pointer;
      font-size: 11px;
      line-height: 1;
      transition: background-color 120ms ease, color 120ms ease;
    }
    .drilldown-tab-close:hover {
      background: color-mix(in srgb, var(--mj-status-error) 14%, var(--mj-bg-surface));
      color: var(--mj-status-error);
    }
    .drilldown-tab-close:focus-visible {
      outline: none;
      box-shadow: var(--mj-focus-ring);
    }
    .drilldown-tabs-actions {
      display: flex;
      align-items: center;
      gap: 6px;
      padding-bottom: 4px;
      flex-shrink: 0;
    }
    .drilldown-grid-wrap {
      flex: 1 1 auto;
      min-height: 0;
      height: 100%;
      overflow: hidden;
    }
  `],
})
export class DrilldownTabsPaneComponent extends BaseAngularComponent {
  /** Entity metadata backing the drill-down grid. */
  @Input() Entity: EntityInfo | null = null;

  /** Open hydrated drill-down tabs (each carrying its matching records). */
  @Input() Tabs: HydratedDrilldownTab[] = [];

  /** Currently focused tab ID. */
  @Input() ActiveTabId: string | null = null;

  /** RunViewParams passed to the inner `<mj-entity-data-grid>`. */
  @Input() GridParams: RunViewParams | null = null;

  /** Prefix for semantic `data-testid` attributes (`'chart'`, `'pivot'`, `'tag-cloud'`, `'map'`, or `'cluster'`). */
  @Input() TestIdPrefix: 'chart' | 'pivot' | 'tag-cloud' | 'map' | 'cluster' = 'chart';

  /** Emitted when the user activates a tab. */
  @Output() TabSelected = new EventEmitter<string>();

  /** Emitted when the user closes an individual tab via its `×` button. */
  @Output() TabClosed = new EventEmitter<string>();

  /** Emitted when the user closes all tabs from the pane header. */
  @Output() CloseAllRequested = new EventEmitter<void>();

  /** Emitted when the user clicks `"Open as Grid Filter"` for the active tab. */
  @Output() OpenAsGridFilterRequested = new EventEmitter<PersistedDrilldownTab>();

  /** Forwarded from `<mj-entity-data-grid>` single-row click (opens Record Inspector Drawer). */
  @Output() RowClicked = new EventEmitter<AfterRowClickEventArgs>();

  /** Forwarded from `<mj-entity-data-grid>` row double-click (opens full record). */
  @Output() RowDoubleClicked = new EventEmitter<AfterRowDoubleClickEventArgs>();

  /**
   * Forwarded from `<mj-entity-data-grid>` foreign-key cell click — a NAVIGATION request to open the
   * related record. Hosting renderers re-emit it as `OpenRelatedRecordRequested` so the outer app
   * (EntityViewer → ViewPart / ViewWorkspace) routes it, exactly like the Grid view renderer does.
   */
  @Output() OpenRelatedRecordRequested = new EventEmitter<ViewRelatedRecordNavigation>();

  /**
   * Maps the grid's {@link ForeignKeyClickEvent} onto a {@link ViewRelatedRecordNavigation},
   * resolving the target entity name from the event or, failing that, from the related entity ID
   * against this component's provider. Unresolvable entities are ignored.
   */
  public OnForeignKeyClick(event: ForeignKeyClickEvent): void {
    const entityName = event.relatedEntityName ?? this.resolveEntityNameById(event.relatedEntityId);
    if (!entityName || !event.recordId) {
      return;
    }
    this.OpenRelatedRecordRequested.emit({ entityName, recordKey: event.recordId });
  }

  private resolveEntityNameById(entityId: string): string | null {
    if (!entityId) {
      return null;
    }
    const match = this.ProviderToUse.Entities.find((e) => UUIDsEqual(e.ID, entityId));
    return match ? match.Name : null;
  }

  /** Resolves the currently active hydrated tab (falling back to the first open tab). */
  public get EffectiveActiveTab(): HydratedDrilldownTab | null {
    if (this.Tabs.length === 0) {
      return null;
    }
    if (this.ActiveTabId) {
      const match = this.Tabs.find((entry) => entry.Tab.id === this.ActiveTabId);
      if (match) {
        return match;
      }
    }
    return this.Tabs[0];
  }
}
