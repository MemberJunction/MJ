import { CommonModule } from '@angular/common';
import {
  ChangeDetectionStrategy,
  Component,
  ElementRef,
  EventEmitter,
  HostListener,
  Input,
  Output,
  inject,
} from '@angular/core';

/** Context menu surface mode matching what the user right-clicked inside `<mj-entity-data-grid>`. */
export type GridContextMenuMode = 'cell' | 'header';

/** Action command emitted when the user selects an option from {@link GridContextMenuComponent}. */
export type GridContextMenuAction =
  | 'edit-cell'
  | 'quick-filter'
  | 'exclude-value'
  | 'copy-value'
  | 'open-record'
  | 'sort-asc'
  | 'sort-desc'
  | 'clear-sort'
  | 'pin-left'
  | 'pin-right'
  | 'unpin'
  | 'autosize-column'
  | 'autosize-all'
  | 'hide-column';

/** Event payload emitted on menu item activation. */
// case-violation-ok-legacy-back-compat: Published exported type contract — renaming breaks external consumers
export interface GridContextMenuActionEvent {
  action: GridContextMenuAction;
  fieldName: string;
  cellValue?: unknown;
  displayValue?: string;
}

/**
 * Accessible cell & column header context menu rendered by `<mj-entity-data-grid>`.
 * Supports WAI-ARIA `menu` / `menuitem` keyboard navigation (`ArrowDown`, `ArrowUp`, `Escape`)
 * and routes cell-level actions (Quick Filter, Exclude, Copy, FLS-gated Edit, Open Record)
 * plus header actions (Sort, Pin, Auto-size, Hide Column).
 */
@Component({
  standalone: true,
  imports: [CommonModule],
  selector: 'mj-grid-context-menu',
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @if (Visible) {
      <div
        class="mj-grid-context-menu"
        role="menu"
        [attr.aria-label]="Mode === 'header' ? 'Column actions' : 'Cell actions'"
        [style.left.px]="PositionX"
        [style.top.px]="PositionY"
        (keydown)="OnMenuKeyDown($event)">
        @if (Mode === 'cell') {
          <button
            type="button"
            class="context-menu-item"
            role="menuitem"
            [disabled]="!CanEditCell"
            [attr.title]="EditDisabledReason || 'Edit cell inline'"
            data-action="edit-cell"
            (click)="TriggerAction('edit-cell')">
            <i class="fa-solid fa-pen-to-square" aria-hidden="true"></i>
            <span>Edit Cell</span>
            @if (!CanEditCell && EditDisabledReason) {
              <span class="context-menu-hint">{{ EditDisabledReason }}</span>
            }
          </button>
          <button
            type="button"
            class="context-menu-item"
            role="menuitem"
            data-action="quick-filter"
            (click)="TriggerAction('quick-filter')">
            <i class="fa-solid fa-filter" aria-hidden="true"></i>
            <span>Filter by "{{ PreviewValue }}"</span>
          </button>
          <button
            type="button"
            class="context-menu-item"
            role="menuitem"
            data-action="exclude-value"
            (click)="TriggerAction('exclude-value')">
            <i class="fa-solid fa-filter-circle-xmark" aria-hidden="true"></i>
            <span>Exclude "{{ PreviewValue }}"</span>
          </button>
          <button
            type="button"
            class="context-menu-item"
            role="menuitem"
            data-action="copy-value"
            (click)="TriggerAction('copy-value')">
            <i class="fa-regular fa-copy" aria-hidden="true"></i>
            <span>Copy Cell Value</span>
          </button>
          <div class="context-menu-divider" role="separator"></div>
          <button
            type="button"
            class="context-menu-item"
            role="menuitem"
            data-action="open-record"
            (click)="TriggerAction('open-record')">
            <i class="fa-solid fa-arrow-up-right-from-square" aria-hidden="true"></i>
            <span>Open Record</span>
          </button>
        } @else {
          <button
            type="button"
            class="context-menu-item"
            role="menuitem"
            data-action="sort-asc"
            (click)="TriggerAction('sort-asc')">
            <i class="fa-solid fa-arrow-up-short-wide" aria-hidden="true"></i>
            <span>Sort Ascending</span>
          </button>
          <button
            type="button"
            class="context-menu-item"
            role="menuitem"
            data-action="sort-desc"
            (click)="TriggerAction('sort-desc')">
            <i class="fa-solid fa-arrow-down-wide-short" aria-hidden="true"></i>
            <span>Sort Descending</span>
          </button>
          <button
            type="button"
            class="context-menu-item"
            role="menuitem"
            data-action="clear-sort"
            (click)="TriggerAction('clear-sort')">
            <i class="fa-solid fa-sort" aria-hidden="true"></i>
            <span>Clear Sort</span>
          </button>
          <div class="context-menu-divider" role="separator"></div>
          @if (CurrentPin !== 'left') {
            <button
              type="button"
              class="context-menu-item"
              role="menuitem"
              data-action="pin-left"
              (click)="TriggerAction('pin-left')">
              <i class="fa-solid fa-thumbtack" aria-hidden="true"></i>
              <span>Pin Left</span>
            </button>
          }
          @if (CurrentPin !== 'right') {
            <button
              type="button"
              class="context-menu-item"
              role="menuitem"
              data-action="pin-right"
              (click)="TriggerAction('pin-right')">
              <i class="fa-solid fa-thumbtack" aria-hidden="true"></i>
              <span>Pin Right</span>
            </button>
          }
          @if (CurrentPin !== null) {
            <button
              type="button"
              class="context-menu-item"
              role="menuitem"
              data-action="unpin"
              (click)="TriggerAction('unpin')">
              <i class="fa-solid fa-link-slash" aria-hidden="true"></i>
              <span>Unpin Column</span>
            </button>
          }
          <div class="context-menu-divider" role="separator"></div>
          <button
            type="button"
            class="context-menu-item"
            role="menuitem"
            data-action="autosize-column"
            (click)="TriggerAction('autosize-column')">
            <i class="fa-solid fa-left-right" aria-hidden="true"></i>
            <span>Auto-Size This Column</span>
          </button>
          <button
            type="button"
            class="context-menu-item"
            role="menuitem"
            data-action="autosize-all"
            (click)="TriggerAction('autosize-all')">
            <i class="fa-solid fa-arrows-left-right-to-line" aria-hidden="true"></i>
            <span>Auto-Size All Columns</span>
          </button>
          <button
            type="button"
            class="context-menu-item context-menu-item--danger"
            role="menuitem"
            data-action="hide-column"
            (click)="TriggerAction('hide-column')">
            <i class="fa-regular fa-eye-slash" aria-hidden="true"></i>
            <span>Hide Column</span>
          </button>
        }
      </div>
    }
  `,
  styles: [`
    .mj-grid-context-menu {
      position: fixed;
      z-index: 2000;
      min-width: 210px;
      max-width: 300px;
      padding: 4px;
      border-radius: 8px;
      background-color: var(--mj-bg-surface-elevated);
      border: 1px solid var(--mj-border-default);
      box-shadow: var(--mj-shadow-lg);
      display: flex;
      flex-direction: column;
      gap: 2px;
    }

    .context-menu-item {
      display: flex;
      align-items: center;
      gap: 8px;
      width: 100%;
      padding: 7px 10px;
      border: none;
      border-radius: 6px;
      background: transparent;
      color: var(--mj-text-primary);
      font-size: 13px;
      text-align: left;
      cursor: pointer;
    }

    .context-menu-item:hover:not(:disabled),
    .context-menu-item:focus-visible:not(:disabled) {
      outline: none;
      background-color: var(--mj-bg-surface-hover);
      color: var(--mj-text-primary);
    }

    .context-menu-item:focus-visible {
      outline: none;
      box-shadow: var(--mj-focus-ring);
    }

    .context-menu-item:disabled {
      opacity: 0.5;
      cursor: not-allowed;
    }

    .context-menu-item--danger:hover:not(:disabled) {
      color: var(--mj-status-error);
    }

    .context-menu-hint {
      margin-left: auto;
      font-size: 11px;
      color: var(--mj-text-muted);
      max-width: 110px;
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }

    .context-menu-divider {
      height: 1px;
      margin: 4px 6px;
      background-color: var(--mj-border-subtle);
    }
  `],
})
export class GridContextMenuComponent {
  private readonly hostRef = inject<ElementRef<HTMLElement>>(ElementRef);

  /** Controls menu visibility. */
  @Input() Visible = false;

  /** Determines cell vs column-header menu item set. */
  @Input() Mode: GridContextMenuMode = 'cell';

  /** Target viewport X coordinate (px). */
  @Input() PositionX = 0;

  /** Target viewport Y coordinate (px). */
  @Input() PositionY = 0;

  /** Field name of the right-clicked cell or header. */
  @Input() FieldName = '';

  /** Display header label (for header menu context). */
  @Input() HeaderLabel = '';

  /** Raw cell value of the right-clicked cell. */
  @Input() CellValue: unknown = null;

  /** Formatted display value for quick-filter / copy preview. */
  @Input() DisplayValue = '';

  /** Whether the right-clicked cell is eligible for inline editing. */
  @Input() CanEditCell = false;

  /** Optional FLS/PK/Encrypt reason shown when inline editing is disabled. */
  @Input() EditDisabledReason = '';

  /** Active column pin state (`'left' | 'right' | null`) for header menus. */
  @Input() CurrentPin: 'left' | 'right' | null = null;

  /** Emitted when the user activates an action item. */
  @Output() ActionSelected = new EventEmitter<GridContextMenuActionEvent>();

  /** Emitted when the menu should close (`Escape` or outside click). */
  @Output() Closed = new EventEmitter<void>();

  /** Truncated preview value rendered in quick-filter / exclude labels. */
  get PreviewValue(): string {
    const raw = this.DisplayValue || (this.CellValue == null ? '(Empty)' : String(this.CellValue));
    // Cap preview length at 24 characters so long cell text never stretches the menu beyond max-width.
    const maxPreviewLength = 24;
    return raw.length > maxPreviewLength ? `${raw.slice(0, maxPreviewLength - 1)}…` : raw;
  }

  @HostListener('document:mousedown', ['$event'])
  public OnDocumentMouseDown(event: MouseEvent): void {
    if (!this.Visible) {
      return;
    }
    const target = event.target as Node | null;
    if (target && !this.hostRef.nativeElement.contains(target)) {
      this.Closed.emit();
    }
  }

  public TriggerAction(action: GridContextMenuAction): void {
    this.ActionSelected.emit({
      action,
      fieldName: this.FieldName,
      cellValue: this.CellValue,
      displayValue: this.DisplayValue,
    });
    this.Closed.emit();
  }

  protected OnMenuKeyDown(event: KeyboardEvent): void {
    if (event.key === 'Escape') {
      event.preventDefault();
      this.Closed.emit();
      return;
    }

    if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') {
      return;
    }

    const items = Array.from(
      this.hostRef.nativeElement.querySelectorAll<HTMLButtonElement>('[role="menuitem"]:not(:disabled)')
    );
    if (items.length === 0) {
      return;
    }

    event.preventDefault();
    const active = document.activeElement as HTMLButtonElement | null;
    const currentIndex = active ? items.indexOf(active) : -1;
    const delta = event.key === 'ArrowDown' ? 1 : -1;
    const nextIndex =
      currentIndex < 0
        ? delta > 0
          ? 0
          : items.length - 1
        : (currentIndex + delta + items.length) % items.length;
    items[nextIndex]?.focus();
  }
}
