import { CommonModule } from '@angular/common';
import { ChangeDetectionStrategy, Component, EventEmitter, Input, Output } from '@angular/core';
import { MJButtonDirective } from '@memberjunction/ng-ui-components';

/**
 * Floating bulk-selection toolbar displayed when two or more (or any selected) grid rows are active.
 * Exposes Bulk Edit, Add to List, Export, Delete, and Clear Selection actions using semantic `--mj-*`
 * tokens and `mjButton` directives.
 */
@Component({
  standalone: true,
  imports: [CommonModule, MJButtonDirective],
  selector: 'mj-grid-bulk-action-bar',
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @if (SelectedCount > 0) {
      <div class="mj-grid-bulk-bar" role="toolbar" aria-label="Bulk row actions">
        <div class="bulk-bar-count">
          <span class="bulk-count-badge">{{ SelectedCount }}</span>
          <span>{{ SelectedCount === 1 ? 'record selected' : 'records selected' }}</span>
        </div>

        <div class="bulk-bar-actions">
          @if (ShowBulkEdit) {
            <button
              mjButton
              type="button"
              variant="primary"
              size="sm"
              [disabled]="!CanBulkEdit"
              data-bulk-action="edit"
              (click)="BulkEditRequested.emit()">
              <i class="fa-solid fa-pen-to-square" aria-hidden="true"></i>
              <span>Bulk Edit</span>
            </button>
          }

          @if (ShowAddToList) {
            <button
              mjButton
              type="button"
              variant="outline"
              size="sm"
              data-bulk-action="add-to-list"
              (click)="AddToListRequested.emit()">
              <i class="fa-solid fa-list-check" aria-hidden="true"></i>
              <span>Add to List</span>
            </button>
          }

          @if (ShowExport) {
            <button
              mjButton
              type="button"
              variant="outline"
              size="sm"
              data-bulk-action="export"
              (click)="ExportRequested.emit()">
              <i class="fa-solid fa-file-export" aria-hidden="true"></i>
              <span>Export</span>
            </button>
          }

          @if (ShowDelete) {
            <button
              mjButton
              type="button"
              variant="danger"
              size="sm"
              [disabled]="!CanDelete"
              data-bulk-action="delete"
              (click)="DeleteRequested.emit()">
              <i class="fa-solid fa-trash" aria-hidden="true"></i>
              <span>Delete</span>
            </button>
          }
        </div>

        <button
          mjButton
          type="button"
          variant="flat"
          size="sm"
          aria-label="Clear row selection"
          data-bulk-action="clear"
          (click)="ClearSelectionRequested.emit()">
          <i class="fa-solid fa-xmark" aria-hidden="true"></i>
        </button>
      </div>
    }
  `,
  styles: [`
    .mj-grid-bulk-bar {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 12px;
      padding: 8px 14px;
      margin: 6px 10px;
      border-radius: 10px;
      background-color: var(--mj-bg-surface-elevated);
      border: 1px solid var(--mj-border-strong);
      box-shadow: var(--mj-shadow-md);
      color: var(--mj-text-primary);
    }

    .bulk-bar-count {
      display: flex;
      align-items: center;
      gap: 8px;
      font-size: 13px;
      font-weight: 500;
    }

    .bulk-count-badge {
      display: inline-flex;
      align-items: center;
      justify-content: center;
      min-width: 24px;
      height: 22px;
      padding: 0 7px;
      border-radius: 999px;
      background-color: var(--mj-brand-primary);
      color: var(--mj-text-inverse);
      font-size: 12px;
      font-weight: 600;
    }

    .bulk-bar-actions {
      display: flex;
      align-items: center;
      gap: 8px;
      flex-wrap: wrap;
    }
  `],
})
export class GridBulkActionBarComponent {
  /** Number of currently selected rows in the grid. */
  @Input() SelectedCount = 0;

  /** Controls visibility of the Bulk Edit button. */
  @Input() ShowBulkEdit = true;

  /** Enables/disables Bulk Edit based on entity & user Update permissions. */
  @Input() CanBulkEdit = true;

  /** Controls visibility of Add to List action. */
  @Input() ShowAddToList = true;

  /** Controls visibility of Export action. */
  @Input() ShowExport = true;

  /** Controls visibility of Delete action. */
  @Input() ShowDelete = true;

  /** Enables/disables Delete based on entity & user Delete permissions. */
  @Input() CanDelete = false;

  @Output() BulkEditRequested = new EventEmitter<void>();
  @Output() AddToListRequested = new EventEmitter<void>();
  @Output() ExportRequested = new EventEmitter<void>();
  @Output() DeleteRequested = new EventEmitter<void>();
  @Output() ClearSelectionRequested = new EventEmitter<void>();
}
