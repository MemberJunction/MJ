import { ChangeDetectionStrategy, ChangeDetectorRef, Component, inject } from '@angular/core';
import type { ICellRendererAngularComp } from 'ag-grid-angular';
import type { ICellRendererParams } from 'ag-grid-community';
import {
  IsDataGridDetailRow,
  type DataGridExpanderRendererParams,
  type DataGridInternalRow,
} from './data-grid.types';

/**
 * Accessible master-detail chevron toggle cell renderer for {@link MJDataGridComponent}.
 * Provides `aria-expanded`, `aria-controls`, and Enter/Space keyboard toggling.
 */
@Component({
  standalone: true,
  selector: 'mj-data-grid-expander-cell-renderer',
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @if (HasRow) {
      <button
        type="button"
        class="mj-dg-expander-btn"
        [class.is-expanded]="Expanded"
        [attr.aria-expanded]="Expanded"
        [attr.aria-controls]="ControlsId"
        [attr.aria-label]="AriaLabel"
        data-testid="dg-expander-btn"
        (click)="OnClick($event)"
        (keydown)="OnKeyDown($event)">
        <i class="fa-solid fa-chevron-right mj-dg-expander-icon" aria-hidden="true"></i>
      </button>
    }
  `,
  styles: [`
    :host {
      display: flex;
      align-items: center;
      justify-content: center;
      width: 100%;
      height: 100%;
    }
    .mj-dg-expander-btn {
      display: inline-flex;
      align-items: center;
      justify-content: center;
      width: 24px;
      height: 24px;
      padding: 0;
      border: 1px solid transparent;
      border-radius: var(--mj-radius-sm, 4px);
      background: transparent;
      color: var(--mj-text-secondary);
      cursor: pointer;
    }
    .mj-dg-expander-btn:hover {
      background: var(--mj-bg-surface-hover);
      color: var(--mj-text-primary);
    }
    .mj-dg-expander-btn:focus-visible {
      outline: 2px solid var(--mj-border-focus, var(--mj-brand-primary));
      outline-offset: 1px;
    }
    .mj-dg-expander-icon {
      font-size: 11px;
      transition: transform var(--mj-display-transition-ms, 160ms) ease;
    }
    .mj-dg-expander-btn.is-expanded .mj-dg-expander-icon {
      transform: rotate(90deg);
    }
    @media (prefers-reduced-motion: reduce) {
      .mj-dg-expander-icon {
        transition: none;
      }
    }
  `],
})
export class MJDataGridExpanderCellRendererComponent implements ICellRendererAngularComp {
  public HasRow = false;
  public Expanded = false;
  public ControlsId = '';
  public AriaLabel = 'Toggle row details';

  private readonly cdr = inject(ChangeDetectorRef);
  private rowKey = '';
  private onToggle: ((key: string) => void) | null = null;

  // case-violation-ok-legacy-back-compat: AG Grid ICellRendererAngularComp interface contract
  public agInit(params: ICellRendererParams<DataGridInternalRow> & DataGridExpanderRendererParams): void {
    this.applyParams(params);
    this.cdr.markForCheck();
  }

  // case-violation-ok-legacy-back-compat: AG Grid ICellRendererAngularComp interface contract
  public refresh(params: ICellRendererParams<DataGridInternalRow> & DataGridExpanderRendererParams): boolean {
    this.applyParams(params);
    this.cdr.detectChanges();
    return true;
  }

  public OnClick(event: MouseEvent): void {
    event.stopPropagation();
    this.triggerToggle();
  }

  public OnKeyDown(event: KeyboardEvent): void {
    if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault();
      event.stopPropagation();
      this.triggerToggle();
    }
  }

  private triggerToggle(): void {
    if (this.rowKey && this.onToggle) {
      this.onToggle(this.rowKey);
    }
  }

  private applyParams(params: ICellRendererParams<DataGridInternalRow> & DataGridExpanderRendererParams): void {
    const data = params.data;
    if (!data || IsDataGridDetailRow(data)) {
      this.HasRow = false;
      this.rowKey = '';
      this.onToggle = null;
      return;
    }
    const rowIndex = params.node?.rowIndex ?? 0;
    this.HasRow = true;
    this.rowKey = params.GetRowKey(data, rowIndex);
    this.Expanded = params.IsExpanded(this.rowKey);
    this.ControlsId = `mj-dg-detail-${this.rowKey}`;
    const label = params.GetRowLabel(data, this.rowKey);
    this.AriaLabel = this.Expanded ? `Collapse details for ${label}` : `Expand details for ${label}`;
    this.onToggle = params.OnToggle;
  }
}
