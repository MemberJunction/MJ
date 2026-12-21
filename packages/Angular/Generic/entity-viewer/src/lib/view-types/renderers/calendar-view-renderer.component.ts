import {
  Component,
  Input,
  Output,
  EventEmitter,
  ChangeDetectorRef,
  OnInit,
  ViewEncapsulation,
  inject,
} from '@angular/core';
import { EntityFieldTSType, EntityInfo, UserInfo } from '@memberjunction/core';
import { GetMonthYearLabel } from '@memberjunction/ng-ui-components';
import { BaseAngularComponent } from '@memberjunction/ng-base-types';
import { IViewRenderer, ViewDataRequest } from '../view-type.contracts';
import { NormalizeRecordKey } from './record-key.helper';
import {
  BuildCalendarItems,
  BuildEntityFieldEditEligibilityCache,
  BuildPkString,
  CALENDAR_WEEK_DAYS,
  CalendarAgendaDayGroup,
  CalendarField,
  CalendarItem,
  CalendarMode,
  CalendarPlacement,
  CalendarViewConfig,
  CalendarWeekSpanLayout,
  CalendarWeekSpanSegment,
  CanInlineEditField,
  ComputeRescheduledDatePatch,
  DayKey,
  DescribeFieldReadonlyReason,
  EntityFieldEditEligibilityCache,
  GetMonthWeeks,
  GetVisibleDays,
  GridMutationProvider,
  GroupItemsByDay,
  IsEligibilityCacheValidFor,
  ResolveCalendarFields,
  SaveInlineRecordPatch,
  ShiftAnchor,
  StartOfDay,
  ViewingFieldValue,
  ViewingRecord,
} from '@memberjunction/viewing-core';

/** Semantic token palette used for Calendar Color-By event pills and legend chips. */
const CALENDAR_COLOR_PALETTE: readonly string[] = [
  'var(--mj-brand-primary)',
  'var(--mj-status-success)',
  'var(--mj-status-info)',
  'var(--mj-status-warning)',
  'var(--mj-status-error)',
  'var(--mj-brand-primary-hover)',
];

/** Default visible span lanes per week row before collapsing extras into "+N more". */
const DEFAULT_MAX_LANES = 3; // UX density: keeps month rows crisp while exposing overflow popover

interface CalendarWeekRenderRow {
  Days: Date[];
  Layout: CalendarWeekSpanLayout;
}

interface CalendarLegendChip {
  Value: string;
  ColorToken: string;
  Count: number;
}

/**
 * CalendarViewRendererComponent
 * -----------------------------
 * Month / Week / Day / Agenda calendar renderer powered by {@link CalendarPlacement}:
 * - Continuous multi-day horizontal span bars across week rows (`PackWeekSpanLanes()`)
 * - Clickable `+N more` anchored overflow popover
 * - Chronological **Agenda** mode (`GroupItemsForAgenda()`)
 * - `Color By` categorical pill coloring + legend
 * - Collapsible **Mini-Month** jump navigator sidebar
 * - FLS-guarded **drag-to-reschedule** (`ComputeRescheduledDatePatch()` + `SaveInlineCellEdit`)
 * - Click-on-day-slot **Quick Create** trigger (`createRecordRequested` + `QuickCreateRequested`)
 */
@Component({
  standalone: false,
  selector: 'mj-calendar-view-renderer',
  encapsulation: ViewEncapsulation.None,
  template: `
    <div class="calendar-view" data-testid="calendar-view-renderer">
    @if (HasDateFields) {
      <div class="calendar-view-chrome">
        <button mjButton Variant="outline" Size="sm" type="button" title="Toggle mini-month" AriaLabel="Toggle mini-month"
                [Variant]="ShowMiniMonth ? 'primary' : 'outline'" data-testid="calendar-mini-month-toggle"
                (click)="ToggleMiniMonth()">
          <i class="fa-regular fa-calendar" aria-hidden="true"></i>
        </button>
        <button mjButton Variant="outline" Size="sm" type="button" title="Previous" AriaLabel="Previous" (click)="Previous()">
          <i class="fa-solid fa-chevron-left" aria-hidden="true"></i>
        </button>
        <button mjButton Variant="outline" Size="sm" type="button" (click)="Today()">Today</button>
        <button mjButton Variant="outline" Size="sm" type="button" title="Next" AriaLabel="Next" (click)="Next()">
          <i class="fa-solid fa-chevron-right" aria-hidden="true"></i>
        </button>
        <span class="calendar-view-title">{{ Title }}</span>
        <mj-view-toggle [Options]="ModeOptions" [ActiveKey]="Mode" (KeyChange)="SetMode($event)"></mj-view-toggle>
        <button mjButton Variant="icon" Size="sm" type="button" title="Calendar settings" AriaLabel="Calendar settings" [Toggleable]="true" [(Selected)]="ShowSettings">
          <i class="fa-solid fa-gear" aria-hidden="true"></i>
        </button>
      </div>

      @if (ColorLegendChips.length > 0) {
        <div class="calendar-color-legend" data-testid="calendar-color-legend">
          @for (chip of ColorLegendChips; track chip.Value) {
            <span class="calendar-legend-chip">
              <span class="calendar-legend-dot" [style.background]="chip.ColorToken"></span>
              <span>{{ chip.Value }}</span>
              <span class="calendar-legend-count">({{ chip.Count }})</span>
            </span>
          }
        </div>
      }

      @if (RescheduleNotice) {
        <div class="calendar-notice" role="status" data-testid="calendar-notice">
          <span>{{ RescheduleNotice }}</span>
          <button type="button" class="calendar-notice-close" (click)="RescheduleNotice = null" aria-label="Dismiss">
            <i class="fa-solid fa-xmark" aria-hidden="true"></i>
          </button>
        </div>
      }

      @if (ShowSettings) {
        <mj-calendar-view-prop-sheet [entity]="entity" [config]="config" (configChange)="OnSettingsChange($event)"></mj-calendar-view-prop-sheet>
      }

      <div class="calendar-workspace">
        <!-- Collapsible Mini-Month Jump Navigator -->
        @if (ShowMiniMonth) {
          <aside class="calendar-mini-month" data-testid="calendar-mini-month">
            <div class="mini-month-header">
              <button type="button" class="mini-month-nav" aria-label="Previous mini month" (click)="ShiftMiniMonth(-1)">
                <i class="fa-solid fa-chevron-left" aria-hidden="true"></i>
              </button>
              <span class="mini-month-title">{{ MiniMonthTitle }}</span>
              <button type="button" class="mini-month-nav" aria-label="Next mini month" (click)="ShiftMiniMonth(1)">
                <i class="fa-solid fa-chevron-right" aria-hidden="true"></i>
              </button>
            </div>
            <div class="mini-month-grid">
              @for (lbl of WeekDayLabels; track lbl) {
                <span class="mini-month-weekday">{{ lbl }}</span>
              }
              @for (week of MiniMonthWeeks; track $index) {
                @for (day of week; track day.getTime()) {
                  <button
                    type="button"
                    class="mini-month-day"
                    [class.is-other-month]="day.getMonth() !== MiniMonthAnchor.getMonth()"
                    [class.is-today]="IsToday(day)"
                    [class.is-anchor]="IsSameDay(day, Anchor)"
                    (click)="JumpToDate(day)">
                    {{ day.getDate() }}
                  </button>
                }
              }
            </div>
          </aside>
        }

        <div class="calendar-main-area">
          @if (Mode === 'month') {
            <div class="calendar-month-wrapper">
              <div class="calendar-month-weekdays">
                @for (label of WeekDayLabels; track label) {
                  <div class="calendar-weekday">{{ label }}</div>
                }
              </div>

              <div class="calendar-month-weeks">
                @for (row of MonthWeekRows; track $index) {
                  <div class="calendar-week-row" data-testid="calendar-week-row">
                    <!-- 7 Day Cells -->
                    <div class="calendar-week-cells">
                      @for (day of row.Days; track day.getTime()) {
                        <div
                          class="calendar-cell"
                          [class.is-other-month]="day.getMonth() !== Anchor.getMonth()"
                          [class.is-today]="IsToday(day)"
                          [class.is-drop-target]="DragOverDayKey === GetDayKey(day)"
                          (dragover)="OnDayDragOver($event, day)"
                          (dragleave)="OnDayDragLeave(day)"
                          (drop)="OnDayDrop($event, day)"
                          (click)="OnDaySlotClick(day)">
                          <div class="calendar-day-header">
                            <span class="calendar-day-number">{{ day.getDate() }}</span>
                            @if (CanQuickCreate) {
                              <button
                                type="button"
                                class="calendar-quick-create-btn"
                                title="Quick create on this day"
                                data-testid="calendar-quick-create-btn"
                                (click)="$event.stopPropagation(); TriggerQuickCreate(day)">
                                <i class="fa-solid fa-plus" aria-hidden="true"></i>
                              </button>
                            }
                          </div>

                          @if (OverflowForDay(row, day).length > 0) {
                            <button
                              type="button"
                              class="calendar-more"
                              data-testid="calendar-more-btn"
                              (click)="$event.stopPropagation(); OpenOverflowPopover(day)">
                              +{{ OverflowForDay(row, day).length }} more
                            </button>
                          }
                        </div>
                      }
                    </div>

                    <!-- Continuous Multi-Day Span Bar Overlay -->
                    <div class="calendar-week-spans" data-testid="calendar-week-spans">
                      @for (seg of row.Layout.VisibleSegments; track $index) {
                        <button
                          type="button"
                          class="calendar-item calendar-span-bar"
                          [class.is-continues-before]="seg.ContinuesBefore"
                          [class.is-continues-after]="seg.ContinuesAfter"
                          [style.grid-column]="(seg.StartCol + 1) + ' / span ' + seg.SpanCols"
                          [style.grid-row]="seg.LaneIndex + 1"
                          [style.--cal-item-color]="ItemColor(seg.Item)"
                          [attr.draggable]="CanDragReschedule"
                          [title]="ItemLabel(seg.Item)"
                          data-testid="calendar-span-bar"
                          (dragstart)="OnItemDragStart($event, seg.Item)"
                          (click)="$event.stopPropagation(); OnItemClick(seg.Item)"
                          (dblclick)="$event.stopPropagation(); OnItemOpen(seg.Item)">
                          @if (!seg.ContinuesBefore && ItemTime(seg.Item, seg.Item.FirstDay); as time) {
                            <span class="calendar-item-time">{{ time }}</span>
                          }
                          <span class="calendar-item-label">{{ ItemLabel(seg.Item) }}</span>
                        </button>
                      }
                    </div>
                  </div>
                }
              </div>
            </div>
          } @else if (Mode === 'agenda') {
            <div class="calendar-agenda" data-testid="calendar-agenda">
              @for (group of AgendaGroups; track group.DayKey) {
                <section class="calendar-agenda-group" data-testid="calendar-agenda-group">
                  <header class="calendar-agenda-date" [class.is-today]="IsToday(group.Day)">
                    <span class="calendar-agenda-day-num">{{ group.Day.getDate() }}</span>
                    <span class="calendar-agenda-day-label">{{ DayHeader(group.Day) }}</span>
                    <span class="calendar-agenda-count">{{ group.Items.length }}</span>
                  </header>
                  <div class="calendar-agenda-items">
                    @for (item of group.Items; track $index) {
                      <button
                        type="button"
                        class="calendar-item calendar-agenda-item"
                        [style.--cal-item-color]="ItemColor(item)"
                        (click)="OnItemClick(item)"
                        (dblclick)="OnItemOpen(item)">
                        <span class="calendar-agenda-dot" [style.background]="ItemColor(item)"></span>
                        @if (ItemTime(item, group.Day); as time) {
                          <span class="calendar-item-time">{{ time }}</span>
                        } @else {
                          <span class="calendar-item-time">All day</span>
                        }
                        <span class="calendar-item-label">{{ ItemLabel(item) }}</span>
                      </button>
                    }
                  </div>
                </section>
              } @empty {
                <mj-empty-state
                  Icon="fa-solid fa-calendar-check"
                  Title="No scheduled items in this 30-day window." />
              }
            </div>
          } @else {
            <div class="calendar-columns">
              @for (day of VisibleDays; track day.getTime()) {
                <div
                  class="calendar-column"
                  [class.is-today]="IsToday(day)"
                  [class.is-drop-target]="DragOverDayKey === GetDayKey(day)"
                  (dragover)="OnDayDragOver($event, day)"
                  (dragleave)="OnDayDragLeave(day)"
                  (drop)="OnDayDrop($event, day)">
                  <div class="calendar-column-header">
                    <span>{{ DayHeader(day) }}</span>
                    @if (CanQuickCreate) {
                      <button
                        type="button"
                        class="calendar-quick-create-btn"
                        title="Quick create on this day"
                        (click)="TriggerQuickCreate(day)">
                        <i class="fa-solid fa-plus" aria-hidden="true"></i>
                      </button>
                    }
                  </div>
                  @for (item of ItemsFor(day); track $index) {
                    <ng-container *ngTemplateOutlet="itemChip; context: { $implicit: item, day: day }"></ng-container>
                  } @empty {
                    <div class="calendar-column-empty">No records</div>
                  }
                </div>
              }
            </div>
          }

          <!-- Anchored "+N more" Overflow Popover -->
          @if (OverflowPopoverDay) {
            <div class="calendar-overflow-popover" data-testid="calendar-overflow-popover">
              <div class="calendar-overflow-header">
                <strong>{{ DayHeader(OverflowPopoverDay) }} ({{ ItemsFor(OverflowPopoverDay).length }})</strong>
                <button type="button" class="calendar-overflow-close" aria-label="Close overflow popover" (click)="CloseOverflowPopover()">
                  <i class="fa-solid fa-xmark" aria-hidden="true"></i>
                </button>
              </div>
              <div class="calendar-overflow-list">
                @for (item of ItemsFor(OverflowPopoverDay); track $index) {
                  <ng-container *ngTemplateOutlet="itemChip; context: { $implicit: item, day: OverflowPopoverDay }"></ng-container>
                }
              </div>
            </div>
          }
        </div>
      </div>
    } @else {
      <mj-empty-state
        class="calendar-view-empty-fill"
        Variant="warning"
        Icon="fa-solid fa-calendar-xmark"
        Title="This entity has no date fields to place on a calendar." />
    }
    </div>

    <ng-template #itemChip let-item let-day="day">
      <button type="button" class="calendar-item" [class.is-continued]="!IsFirstDay(item, day)"
              [style.--cal-item-color]="ItemColor(item)"
              [attr.draggable]="CanDragReschedule"
              [title]="ItemLabel(item)"
              (dragstart)="OnItemDragStart($event, item)"
              (click)="OnItemClick(item)" (dblclick)="OnItemOpen(item)">
        @if (ItemTime(item, day); as time) {
          <span class="calendar-item-time">{{ time }}</span>
        }
        <span class="calendar-item-label">{{ ItemLabel(item) }}</span>
      </button>
    </ng-template>
  `,
  styles: [
    `
      .calendar-view {
        display: flex;
        flex-direction: column;
        height: 100%;
        min-height: 0;
        position: relative;
      }
      .calendar-view-chrome {
        display: flex;
        align-items: center;
        flex-wrap: wrap;
        gap: 8px;
        padding: 8px 12px;
        flex: 0 0 auto;
        background: var(--mj-bg-surface-card);
        border-bottom: 1px solid var(--mj-border-default);
      }
      .calendar-view-title {
        flex: 1 1 auto;
        font-size: 15px;
        font-weight: 600;
        color: var(--mj-text-primary);
      }
      .calendar-color-legend {
        display: flex;
        flex-wrap: wrap;
        gap: 10px;
        padding: 6px 12px;
        background: var(--mj-bg-surface);
        border-bottom: 1px solid var(--mj-border-subtle);
        font-size: 12px;
      }
      .calendar-legend-chip {
        display: inline-flex;
        align-items: center;
        gap: 5px;
        color: var(--mj-text-secondary);
      }
      .calendar-legend-dot {
        width: 8px;
        height: 8px;
        border-radius: 50%;
      }
      .calendar-legend-count {
        color: var(--mj-text-muted);
      }
      .calendar-notice {
        display: flex;
        align-items: center;
        justify-content: space-between;
        padding: 6px 12px;
        background: var(--mj-status-warning-bg);
        border-bottom: 1px solid var(--mj-status-warning-border);
        color: var(--mj-status-warning-text);
        font-size: 12px;
      }
      .calendar-notice-close {
        border: none;
        background: transparent;
        color: inherit;
        cursor: pointer;
      }
      .calendar-workspace {
        flex: 1 1 auto;
        min-height: 0;
        display: flex;
        overflow: hidden;
      }
      .calendar-mini-month {
        width: 224px;
        flex: 0 0 224px;
        padding: 12px;
        background: var(--mj-bg-surface-card);
        border-right: 1px solid var(--mj-border-default);
        overflow-y: auto;
      }
      .mini-month-header {
        display: flex;
        align-items: center;
        justify-content: space-between;
        margin-bottom: 8px;
      }
      .mini-month-title {
        font-size: 12px;
        font-weight: 600;
        color: var(--mj-text-primary);
      }
      .mini-month-nav {
        width: 24px;
        height: 24px;
        border: none;
        border-radius: 4px;
        background: transparent;
        color: var(--mj-text-secondary);
        cursor: pointer;
      }
      .mini-month-nav:hover {
        background: var(--mj-bg-surface-hover);
      }
      .mini-month-grid {
        display: grid;
        grid-template-columns: repeat(7, 1fr);
        gap: 2px;
        text-align: center;
      }
      .mini-month-weekday {
        font-size: 10px;
        font-weight: 600;
        color: var(--mj-text-muted);
        padding: 2px 0;
      }
      .mini-month-day {
        border: none;
        border-radius: 6px;
        height: 26px;
        background: transparent;
        color: var(--mj-text-primary);
        font-size: 11px;
        cursor: pointer;
      }
      .mini-month-day:hover {
        background: var(--mj-bg-surface-hover);
      }
      .mini-month-day.is-other-month {
        color: var(--mj-text-disabled);
      }
      .mini-month-day.is-today {
        color: var(--mj-brand-primary);
        font-weight: 700;
      }
      .mini-month-day.is-anchor {
        background: var(--mj-brand-primary);
        color: var(--mj-brand-on-primary);
      }
      .calendar-main-area {
        position: relative;
        flex: 1 1 auto;
        min-width: 0;
        min-height: 0;
        display: flex;
        flex-direction: column;
      }
      .calendar-month-wrapper {
        flex: 1 1 auto;
        min-height: 0;
        display: flex;
        flex-direction: column;
        overflow: auto;
        border-left: 1px solid var(--mj-border-default);
      }
      .calendar-month-weekdays {
        display: grid;
        grid-template-columns: repeat(7, minmax(0, 1fr));
        flex: 0 0 auto;
      }
      .calendar-weekday {
        padding: 4px 8px;
        font-size: 12px;
        font-weight: 600;
        color: var(--mj-text-muted);
        background: var(--mj-bg-surface-card);
        border-right: 1px solid var(--mj-border-default);
        border-bottom: 1px solid var(--mj-border-default);
      }
      .calendar-month-weeks {
        flex: 1 1 auto;
        display: flex;
        flex-direction: column;
      }
      .calendar-week-row {
        position: relative;
        flex: 1 0 112px;
        min-height: 112px;
      }
      .calendar-week-cells {
        position: absolute;
        inset: 0;
        display: grid;
        grid-template-columns: repeat(7, minmax(0, 1fr));
      }
      .calendar-week-spans {
        position: relative;
        z-index: 2;
        display: grid;
        grid-template-columns: repeat(7, minmax(0, 1fr));
        grid-auto-rows: 22px;
        gap: 2px 3px;
        padding: 26px 4px 22px 4px;
        pointer-events: none;
      }
      .calendar-span-bar {
        pointer-events: auto;
        height: 22px;
        align-items: center;
      }
      .calendar-span-bar.is-continues-before {
        border-top-left-radius: 0;
        border-bottom-left-radius: 0;
        border-left-style: dashed;
      }
      .calendar-span-bar.is-continues-after {
        border-top-right-radius: 0;
        border-bottom-right-radius: 0;
      }
      .calendar-cell,
      .calendar-column {
        display: flex;
        flex-direction: column;
        gap: 2px;
        padding: 4px;
        min-width: 0;
        background: var(--mj-bg-surface);
        border-right: 1px solid var(--mj-border-default);
        border-bottom: 1px solid var(--mj-border-default);
      }
      .calendar-cell.is-other-month {
        background: var(--mj-bg-surface-sunken);
      }
      .calendar-cell.is-other-month .calendar-day-number {
        color: var(--mj-text-disabled);
      }
      .calendar-cell.is-drop-target,
      .calendar-column.is-drop-target {
        background: color-mix(in srgb, var(--mj-brand-primary) 12%, var(--mj-bg-surface));
      }
      .calendar-day-header {
        display: flex;
        align-items: center;
        justify-content: space-between;
      }
      .calendar-day-number {
        font-size: 12px;
        color: var(--mj-text-secondary);
      }
      .calendar-quick-create-btn {
        width: 18px;
        height: 18px;
        border: none;
        border-radius: 4px;
        background: transparent;
        color: var(--mj-text-muted);
        font-size: 10px;
        cursor: pointer;
        opacity: 0;
        transition: opacity 0.15s ease;
      }
      .calendar-cell:hover .calendar-quick-create-btn,
      .calendar-column:hover .calendar-quick-create-btn,
      .calendar-quick-create-btn:focus-visible {
        opacity: 1;
      }
      .calendar-quick-create-btn:hover {
        background: var(--mj-bg-surface-hover);
        color: var(--mj-brand-primary);
      }
      .is-today .calendar-day-number,
      .is-today .calendar-column-header {
        color: var(--mj-brand-primary);
        font-weight: 700;
      }
      .calendar-columns {
        flex: 1 1 auto;
        min-height: 0;
        overflow: auto;
        display: grid;
        grid-auto-flow: column;
        grid-auto-columns: minmax(0, 1fr);
        border-left: 1px solid var(--mj-border-default);
      }
      .calendar-column-header {
        display: flex;
        align-items: center;
        justify-content: space-between;
        padding: 4px;
        font-size: 13px;
        font-weight: 600;
        color: var(--mj-text-secondary);
      }
      .calendar-column-empty {
        padding: 4px;
        font-size: 12px;
        color: var(--mj-text-disabled);
      }
      .calendar-item {
        display: flex;
        gap: 6px;
        align-items: baseline;
        width: 100%;
        padding: 2px 6px;
        border: none;
        border-left: 3px solid var(--cal-item-color, var(--mj-brand-primary));
        border-radius: 4px;
        background: color-mix(in srgb, var(--cal-item-color, var(--mj-brand-primary)) 12%, var(--mj-bg-surface));
        color: var(--mj-text-primary);
        font-size: 12px;
        text-align: left;
        cursor: pointer;
      }
      .calendar-item:hover {
        background: color-mix(in srgb, var(--cal-item-color, var(--mj-brand-primary)) 20%, var(--mj-bg-surface));
      }
      .calendar-item.is-continued {
        border-left-style: dashed;
      }
      .calendar-item-time {
        flex: 0 0 auto;
        color: var(--mj-text-muted);
      }
      .calendar-item-label {
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
      }
      .calendar-more {
        margin-top: auto;
        position: relative;
        z-index: 3;
        border: none;
        background: transparent;
        color: var(--mj-text-link);
        font-size: 11px;
        font-weight: 600;
        text-align: left;
        cursor: pointer;
        padding: 0 4px;
      }
      .calendar-overflow-popover {
        position: absolute;
        right: 16px;
        top: 16px;
        z-index: 30;
        width: 280px;
        max-height: 320px;
        display: flex;
        flex-direction: column;
        gap: 6px;
        padding: 12px;
        border-radius: 10px;
        background: var(--mj-bg-surface-elevated);
        border: 1px solid var(--mj-border-default);
        box-shadow: 0 10px 28px rgba(0, 0, 0, 0.18);
      }
      .calendar-overflow-header {
        display: flex;
        align-items: center;
        justify-content: space-between;
        font-size: 13px;
        color: var(--mj-text-primary);
      }
      .calendar-overflow-close {
        border: none;
        background: transparent;
        color: var(--mj-text-muted);
        cursor: pointer;
      }
      .calendar-overflow-list {
        display: flex;
        flex-direction: column;
        gap: 4px;
        overflow-y: auto;
      }
      .calendar-agenda {
        flex: 1 1 auto;
        min-height: 0;
        overflow-y: auto;
        padding: 12px 16px;
        display: flex;
        flex-direction: column;
        gap: 14px;
      }
      .calendar-agenda-group {
        border: 1px solid var(--mj-border-default);
        border-radius: 10px;
        overflow: hidden;
        background: var(--mj-bg-surface);
      }
      .calendar-agenda-date {
        display: flex;
        align-items: center;
        gap: 8px;
        padding: 8px 12px;
        background: var(--mj-bg-surface-card);
        border-bottom: 1px solid var(--mj-border-subtle);
        font-size: 13px;
        font-weight: 600;
        color: var(--mj-text-primary);
      }
      .calendar-agenda-day-num {
        display: inline-flex;
        align-items: center;
        justify-content: center;
        width: 24px;
        height: 24px;
        border-radius: 50%;
        background: color-mix(in srgb, var(--mj-brand-primary) 12%, var(--mj-bg-surface));
        color: var(--mj-brand-primary);
        font-size: 12px;
      }
      .calendar-agenda-count {
        margin-left: auto;
        font-size: 11px;
        color: var(--mj-text-muted);
      }
      .calendar-agenda-items {
        display: flex;
        flex-direction: column;
        gap: 4px;
        padding: 8px;
      }
      .calendar-agenda-item {
        align-items: center;
        padding: 6px 10px;
      }
      .calendar-agenda-dot {
        width: 8px;
        height: 8px;
        border-radius: 50%;
        flex-shrink: 0;
      }
      .calendar-view-empty-fill {
        flex: 1 1 auto;
      }
    `,
  ],
})
export class CalendarViewRendererComponent
  extends BaseAngularComponent
  implements IViewRenderer<CalendarViewConfig>, OnInit
{
  private _entity: EntityInfo | null = null;
  @Input()
  set entity(value: EntityInfo | null) {
    this._entity = value;
    this._eligibilityCache = null;
    this.moveGenerationByRecordKey.clear();
    this.confirmedRecordSnapshotByKey.clear();
    this.confirmedGenerationByKey.clear();
    this.inFlightMovesByKey.clear();
    this.rebuild();
  }
  get entity(): EntityInfo | null {
    return this._entity;
  }

  private _records: Record<string, unknown>[] = [];
  @Input()
  set records(value: Record<string, unknown>[]) {
    this._records = value ?? [];
    this.rebuild();
  }
  get records(): Record<string, unknown>[] {
    return this._records;
  }

  @Input() selectedRecordId: string | null = null;
  @Input() filterText: string | null = null;

  private _config: CalendarViewConfig = {};
  @Input()
  set config(value: CalendarViewConfig) {
    this._config = value ?? {};
    this.Mode = this._config.mode ?? 'month';
    this.ShowMiniMonth = this._config.showMiniMonth ?? false;
    this.rebuild();
  }
  get config(): CalendarViewConfig {
    return this._config;
  }

  @Output() recordSelected = new EventEmitter<unknown>();
  @Output() recordOpened = new EventEmitter<unknown>();
  @Output() configChanged = new EventEmitter<CalendarViewConfig>();
  @Output() dataRequest = new EventEmitter<ViewDataRequest>();
  @Output() createRecordRequested = new EventEmitter<void>();
  @Output() QuickCreateRequested = new EventEmitter<{ TargetDate: Date; StartFieldName: string }>();

  public Mode: CalendarMode = 'month';
  public Anchor: Date = StartOfDay(new Date());
  public MiniMonthAnchor: Date = StartOfDay(new Date());
  public ShowMiniMonth = false;
  public ShowSettings = false;
  public HasDateFields = false;
  public readonly MaxItemsPerCell = DEFAULT_MAX_LANES;
  public readonly WeekDayLabels = CALENDAR_WEEK_DAYS;
  public readonly ModeOptions = [
    { key: 'day', label: 'Day' },
    { key: 'week', label: 'Week' },
    { key: 'month', label: 'Month' },
    { key: 'agenda', label: 'Agenda' },
  ];
  public MonthWeeks: Date[][] = [];
  public MonthWeekRows: CalendarWeekRenderRow[] = [];
  public MiniMonthWeeks: Date[][] = [];
  public VisibleDays: Date[] = [];
  public AgendaGroups: CalendarAgendaDayGroup[] = [];
  public ColorLegendChips: CalendarLegendChip[] = [];
  public OverflowPopoverDay: Date | null = null;
  public DragOverDayKey: number | null = null;
  public RescheduleNotice: string | null = null;

  private items: CalendarItem[] = [];
  private itemsByDay = new Map<number, CalendarItem[]>();
  private titleFieldName: string | null = null;
  private resolvedStartField: CalendarField | null = null;
  private resolvedEndField: CalendarField | null = null;
  private draggedItem: CalendarItem | null = null;
  private _eligibilityCache: EntityFieldEditEligibilityCache | null = null;
  private readonly moveGenerationByRecordKey = new Map<string, number>();
  private readonly confirmedRecordSnapshotByKey = new Map<string, ViewingRecord>();
  private readonly confirmedGenerationByKey = new Map<string, number>();
  private readonly inFlightMovesByKey = new Map<string, number>();
  private cdr = inject(ChangeDetectorRef);

  ngOnInit(): void {
    this.dataRequest.emit({ loadAll: true });
  }

  public get Title(): string {
    if (this.Mode === 'month') {
      return GetMonthYearLabel(this.Anchor);
    }
    const options: Intl.DateTimeFormatOptions = { month: 'short', day: 'numeric', year: 'numeric' };
    if (this.Mode === 'day') {
      return this.Anchor.toLocaleDateString(undefined, { weekday: 'long', ...options });
    }
    if (this.Mode === 'agenda') {
      const days = this.VisibleDays;
      return days.length > 0
        ? `Agenda: ${days[0].toLocaleDateString(undefined, options)} – ${days[days.length - 1].toLocaleDateString(undefined, options)}`
        : 'Agenda';
    }
    const days = this.VisibleDays;
    return `${days[0].toLocaleDateString(undefined, options)} – ${days[6].toLocaleDateString(undefined, options)}`;
  }

  public get MiniMonthTitle(): string {
    return GetMonthYearLabel(this.MiniMonthAnchor);
  }

  public get EffectiveMaxVisibleLanes(): number {
    return this._config.maxEventsPerDayCell ?? DEFAULT_MAX_LANES;
  }

  public get CanDragReschedule(): boolean {
    if (this._config.allowDragReschedule === false) return false;
    const entity = this._entity;
    const user = this.ProviderToUse?.CurrentUser;
    if (!entity || !user || !this.resolvedStartField) return false;
    const cache = this.ensureEligibilityCache(entity, user);
    return CanInlineEditField(cache, this.resolvedStartField.Name).editable;
  }

  public get CanQuickCreate(): boolean {
    if (this._config.enableQuickCreate === false) return false;
    return Boolean(this._entity);
  }

  public Previous(): void {
    this.moveTo(ShiftAnchor(this.Mode, this.Anchor, -1));
  }

  public Next(): void {
    this.moveTo(ShiftAnchor(this.Mode, this.Anchor, 1));
  }

  public Today(): void {
    this.moveTo(StartOfDay(new Date()));
  }

  public ToggleMiniMonth(): void {
    this.ShowMiniMonth = !this.ShowMiniMonth;
    this.MiniMonthAnchor = StartOfDay(this.Anchor);
    this.MiniMonthWeeks = GetMonthWeeks(this.MiniMonthAnchor);
    this._config = { ...this._config, showMiniMonth: this.ShowMiniMonth };
    this.configChanged.emit(this._config);
    this.cdr.markForCheck();
  }

  public ShiftMiniMonth(step: -1 | 1): void {
    this.MiniMonthAnchor = new Date(this.MiniMonthAnchor.getFullYear(), this.MiniMonthAnchor.getMonth() + step, 1);
    this.MiniMonthWeeks = GetMonthWeeks(this.MiniMonthAnchor);
    this.cdr.markForCheck();
  }

  public JumpToDate(day: Date): void {
    this.Anchor = StartOfDay(day);
    this.MiniMonthAnchor = this.Anchor;
    this.layout();
  }

  public SetMode(key: string): void {
    const mode: CalendarMode =
      key === 'day' || key === 'week' || key === 'agenda' ? key : 'month';
    this.Mode = mode;
    this._config = { ...this._config, mode };
    this.OverflowPopoverDay = null;
    this.configChanged.emit(this._config);
    this.layout();
  }

  public GoToDay(day: Date): void {
    this.Anchor = day;
    this.SetMode('day');
  }

  public OpenOverflowPopover(day: Date): void {
    this.OverflowPopoverDay = day;
    this.cdr.markForCheck();
  }

  public CloseOverflowPopover(): void {
    this.OverflowPopoverDay = null;
    this.cdr.markForCheck();
  }

  public OnSettingsChange(config: CalendarViewConfig): void {
    this.config = config;
    this.configChanged.emit(this._config);
  }

  public OverflowForDay(row: CalendarWeekRenderRow, day: Date): CalendarItem[] {
    return row.Layout.OverflowByDay.get(DayKey(day)) ?? [];
  }

  public ItemsFor(day: Date): CalendarItem[] {
    return this.itemsByDay.get(DayKey(day)) ?? [];
  }

  public GetDayKey(day: Date): number {
    return DayKey(day);
  }

  public IsToday(day: Date): boolean {
    return DayKey(day) === DayKey(new Date());
  }

  public IsSameDay(a: Date, b: Date): boolean {
    return DayKey(a) === DayKey(b);
  }

  public IsFirstDay(item: CalendarItem, day: Date): boolean {
    return DayKey(item.FirstDay) === DayKey(day);
  }

  public ItemLabel(item: CalendarItem): string {
    const explicit = this._config.titleField;
    const fieldName = explicit || this.titleFieldName;
    const value = fieldName ? item.Record[fieldName] : null;
    return value != null && value !== '' ? String(value) : '(untitled)';
  }

  public ItemColor(item: CalendarItem): string {
    const colorField = this._config.colorByField?.trim();
    if (!colorField) return 'var(--mj-brand-primary)';
    const raw = item.Record[colorField];
    const key = raw != null && String(raw).trim() !== '' ? String(raw).trim() : '(Blank)';
    return this.colorTokenForValue(key);
  }

  public ItemTime(item: CalendarItem, day: Date): string {
    if (item.AllDay || !this.IsFirstDay(item, day)) return '';
    return item.Start.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
  }

  public DayHeader(day: Date): string {
    return day.toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric' });
  }

  public OnItemClick(item: CalendarItem): void {
    this.recordSelected.emit(item.Record);
  }

  public OnItemOpen(item: CalendarItem): void {
    this.recordOpened.emit(item.Record);
  }

  public OnDaySlotClick(day: Date): void {
    if (this.CanQuickCreate && this.ItemsFor(day).length === 0) {
      this.TriggerQuickCreate(day);
    }
  }

  public TriggerQuickCreate(day: Date): void {
    if (!this.resolvedStartField) return;
    this.QuickCreateRequested.emit({ TargetDate: day, StartFieldName: this.resolvedStartField.Name });
    this.createRecordRequested.emit();
  }

  public OnItemDragStart(event: DragEvent, item: CalendarItem): void {
    if (!this.CanDragReschedule) return;
    this.draggedItem = item;
    event.dataTransfer?.setData('text/plain', this.ItemLabel(item));
  }

  public OnDayDragOver(event: DragEvent, day: Date): void {
    if (!this.draggedItem || !this.CanDragReschedule) return;
    event.preventDefault();
    this.DragOverDayKey = DayKey(day);
  }

  public OnDayDragLeave(day: Date): void {
    if (this.DragOverDayKey === DayKey(day)) {
      this.DragOverDayKey = null;
    }
  }

  public OnDayDrop(event: DragEvent, targetDay: Date): void {
    event.preventDefault();
    this.DragOverDayKey = null;
    const item = this.draggedItem;
    this.draggedItem = null;
    if (item) {
      void this.RescheduleItemToDay(item, targetDay);
    }
  }

  /**
   * Computes timestamp-preserving Start/End date patches via {@link ComputeRescheduledDatePatch},
   * preflights update eligibility for every field in the patch, persists via a single atomic
   * {@link SaveInlineRecordPatch} against the unmutated original record snapshot, and rolls back
   * only the affected record on failure.
   */
  public async RescheduleItemToDay(item: CalendarItem, targetDay: Date): Promise<boolean> {
    if (!this.CanDragReschedule || !this._entity || !this.resolvedStartField) {
      return false;
    }
    const entity = this._entity;
    const user = this.ProviderToUse?.CurrentUser;
    if (!user) {
      return false;
    }

    const patch = ComputeRescheduledDatePatch(
      item,
      targetDay,
      this.resolvedStartField,
      this.resolvedEndField,
      {
        StartFieldSqlType: this.resolvedStartField.SqlType,
        EndFieldSqlType: this.resolvedEndField?.SqlType,
      }
    );
    const patchedFields = Object.keys(patch);
    if (patchedFields.length === 0) return false;

    // Preflight FLS & update eligibility for EVERY field in the patch (start AND end when present).
    const cache = this.ensureEligibilityCache(entity, user);
    for (const fieldName of patchedFields) {
      const check = CanInlineEditField(cache, fieldName);
      if (!check.editable) {
        this.RescheduleNotice = DescribeFieldReadonlyReason(fieldName, check.reason ?? 'unknown-field');
        this.cdr.markForCheck();
        return false;
      }
    }

    // Capture the UNMUTATED original record snapshot BEFORE applying any optimistic UI update.
    // Only record the server-confirmed baseline when no other move is in flight for this record,
    // so an overlapping second optimistic move never overwrites the last server-confirmed state.
    const originalRecord: ViewingRecord = { ...(item.Record as ViewingRecord) };
    const targetPk = NormalizeRecordKey(BuildPkString(originalRecord, entity));
    const genKey = targetPk || '__unkeyed__';
    if (!this.confirmedRecordSnapshotByKey.has(genKey)) {
      this.confirmedRecordSnapshotByKey.set(genKey, { ...originalRecord });
    }

    const moveGeneration = (this.moveGenerationByRecordKey.get(genKey) ?? 0) + 1;
    this.moveGenerationByRecordKey.set(genKey, moveGeneration);
    this.inFlightMovesByKey.set(genKey, (this.inFlightMovesByKey.get(genKey) ?? 0) + 1);

    this.patchAffectedRecord(entity, item.Record, targetPk, patch);
    this.rebuild();

    try {
      const res = await SaveInlineRecordPatch({
        EntityInfo: entity,
        Record: originalRecord,
        Patch: patch,
        Provider: (this.ProviderToUse as GridMutationProvider) ?? null,
        ContextUser: user,
        EligibilityCache: cache,
      });

      const isLatestGeneration = this.moveGenerationByRecordKey.get(genKey) === moveGeneration;

      if (!res.Success) {
        if (isLatestGeneration) {
          // Roll back ONLY the affected record to the last server-confirmed snapshot so
          // overlapping rejected moves never strand unconfirmed intermediate dates.
          const rollbackSnapshot = this.confirmedRecordSnapshotByKey.get(genKey) ?? originalRecord;
          this.replaceAffectedRecord(entity, item.Record, targetPk, rollbackSnapshot);
          this.RescheduleNotice = res.ErrorMessage ?? 'Could not save rescheduled date.';
          this.rebuild();
        }
        return false;
      }

      const reconciled: Record<string, ViewingFieldValue> = res.UpdatedRecord ? res.UpdatedRecord : patch;
      if (moveGeneration > (this.confirmedGenerationByKey.get(genKey) ?? 0)) {
        const baseline = this.confirmedRecordSnapshotByKey.get(genKey) ?? originalRecord;
        this.confirmedRecordSnapshotByKey.set(genKey, { ...baseline, ...reconciled });
        this.confirmedGenerationByKey.set(genKey, moveGeneration);
      }

      if (!isLatestGeneration) {
        return true;
      }

      this.patchAffectedRecord(entity, item.Record, targetPk, reconciled);
      this.RescheduleNotice = null;
      this.rebuild();
      return true;
    } catch (err) {
      if (this.moveGenerationByRecordKey.get(genKey) === moveGeneration) {
        const rollbackSnapshot = this.confirmedRecordSnapshotByKey.get(genKey) ?? originalRecord;
        this.replaceAffectedRecord(entity, item.Record, targetPk, rollbackSnapshot);
        this.RescheduleNotice =
          err instanceof Error && err.message.trim().length > 0
            ? err.message
            : 'Could not save rescheduled date.';
        this.rebuild();
      }
      return false;
    } finally {
      const remaining = Math.max(0, (this.inFlightMovesByKey.get(genKey) ?? 1) - 1);
      if (remaining === 0) {
        const latestGen = this.moveGenerationByRecordKey.get(genKey) ?? 0;
        const confirmedGen = this.confirmedGenerationByKey.get(genKey) ?? 0;
        const confirmedSnapshot = this.confirmedRecordSnapshotByKey.get(genKey);
        if (confirmedGen !== latestGen && confirmedSnapshot) {
          this.replaceAffectedRecord(entity, item.Record, targetPk, confirmedSnapshot);
          this.rebuild();
        }
        this.inFlightMovesByKey.delete(genKey);
        this.confirmedRecordSnapshotByKey.delete(genKey);
        this.confirmedGenerationByKey.delete(genKey);
      } else {
        this.inFlightMovesByKey.set(genKey, remaining);
      }
    }
  }

  private replaceAffectedRecord(
    entity: EntityInfo,
    sourceRef: ViewingRecord,
    targetPk: string,
    snapshot: ViewingRecord
  ): void {
    this._records = this._records.map((rec) => {
      const isMatch =
        rec === sourceRef ||
        (targetPk.length > 0 && NormalizeRecordKey(BuildPkString(rec as ViewingRecord, entity)) === targetPk);
      if (!isMatch) {
        return rec;
      }
      return { ...snapshot };
    });
  }

  private ensureEligibilityCache(entity: EntityInfo, user: UserInfo): EntityFieldEditEligibilityCache {
    if (!IsEligibilityCacheValidFor(this._eligibilityCache, entity, user)) {
      this._eligibilityCache = BuildEntityFieldEditEligibilityCache(entity, user);
    }
    return this._eligibilityCache;
  }

  private patchAffectedRecord(
    entity: EntityInfo,
    sourceRef: ViewingRecord,
    targetPk: string,
    fieldValues: Readonly<Record<string, ViewingFieldValue>>
  ): void {
    this._records = this._records.map((rec) => {
      const isMatch =
        rec === sourceRef ||
        (targetPk.length > 0 && NormalizeRecordKey(BuildPkString(rec as ViewingRecord, entity)) === targetPk);
      if (!isMatch) {
        return rec;
      }
      return { ...rec, ...fieldValues };
    });
  }

  private moveTo(anchor: Date): void {
    this.Anchor = anchor;
    this.MiniMonthAnchor = anchor;
    this.OverflowPopoverDay = null;
    this.layout();
  }

  private rebuild(): void {
    const fields = ResolveCalendarFields(this._entity, this._config);
    this.resolvedStartField = fields.Start;
    this.resolvedEndField = fields.End;
    this.HasDateFields = fields.Start != null;
    this.titleFieldName = this.findTitleField();
    this.items = BuildCalendarItems(this._records, fields.Start, fields.End);
    this.rebuildColorLegend();
    this.layout();
  }

  private layout(): void {
    this.MonthWeeks = this.Mode === 'month' ? GetMonthWeeks(this.Anchor) : [];
    this.MonthWeekRows = this.MonthWeeks.map((week) => ({
      Days: week,
      Layout: CalendarPlacement.PackWeekSpanLanes(this.items, week, this.EffectiveMaxVisibleLanes),
    }));
    this.MiniMonthWeeks = this.ShowMiniMonth ? GetMonthWeeks(this.MiniMonthAnchor) : [];
    this.VisibleDays = GetVisibleDays(this.Mode, this.Anchor);
    this.itemsByDay = GroupItemsByDay(this.items, this.VisibleDays);
    this.AgendaGroups =
      this.Mode === 'agenda'
        ? CalendarPlacement.GroupItemsForAgenda(this.items, this.VisibleDays)
        : [];
    this.cdr.markForCheck();
  }

  private rebuildColorLegend(): void {
    const colorField = this._config.colorByField?.trim();
    if (!colorField) {
      this.ColorLegendChips = [];
      return;
    }
    const counts = new Map<string, number>();
    for (const item of this.items) {
      const raw = item.Record[colorField];
      const val = raw != null && String(raw).trim() !== '' ? String(raw).trim() : '(Blank)';
      counts.set(val, (counts.get(val) ?? 0) + 1);
    }
    this.ColorLegendChips = Array.from(counts.entries())
      .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
      .slice(0, 8)
      .map(([val, count]) => ({
        Value: val,
        ColorToken: this.colorTokenForValue(val),
        Count: count,
      }));
  }

  private colorTokenForValue(val: string): string {
    let hash = 0;
    for (let i = 0; i < val.length; i++) {
      hash = val.charCodeAt(i) + ((hash << 5) - hash);
    }
    return CALENDAR_COLOR_PALETTE[Math.abs(hash) % CALENDAR_COLOR_PALETTE.length];
  }

  private findTitleField(): string | null {
    const entity = this._entity;
    if (!entity) return null;
    if (entity.NameField) return entity.NameField.Name;
    const text = entity.Fields
      .filter((f) => f.TSType === EntityFieldTSType.String && f.DefaultInView && !f.Name.startsWith('__mj_'))
      .sort((a, b) => a.Sequence - b.Sequence);
    return text[0]?.Name ?? null;
  }
}

/** Tree-shaking guard for the dynamically mounted renderer. */
export function LoadCalendarViewRenderer(): void {
  void CalendarViewRendererComponent;
}
