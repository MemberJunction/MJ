import { ChangeDetectionStrategy, ChangeDetectorRef, Component, TemplateRef, inject } from '@angular/core';
import { NgTemplateOutlet } from '@angular/common';
import type { ICellRendererAngularComp } from 'ag-grid-angular';
import type { ICellRendererParams } from 'ag-grid-community';
import {
  IsDataGridDetailRow,
  type DataGridDetailRendererParams,
  type DataGridDetailRowContext,
  type DataGridInternalRow,
} from './data-grid.types';

/**
 * MIT AG Grid Community `fullWidthCellRenderer` hosting the consumer's
 * `DetailRowTemplate` slot beneath an expanded master row.
 *
 * Uses strictly AG Grid Community APIs (`isFullWidthRow` + `fullWidthCellRenderer`
 * + dynamic `getRowHeight`) — zero AG Grid Enterprise dependency.
 */
@Component({
  standalone: true,
  selector: 'mj-data-grid-detail-cell-renderer',
  imports: [NgTemplateOutlet],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @if (DetailContext) {
      <div
        class="mj-dg-detail-row"
        role="region"
        [attr.id]="DetailRegionId"
        [attr.aria-label]="DetailAriaLabel"
        data-testid="dg-detail-row">
        @if (DetailTemplate) {
          <ng-container
            [ngTemplateOutlet]="DetailTemplate"
            [ngTemplateOutletContext]="DetailContext" />
        } @else {
          <div class="mj-dg-detail-fallback">
            <span>Detail view for row {{ DetailContext.RowKey }}</span>
            <button
              type="button"
              class="mj-dg-detail-close"
              [attr.aria-label]="'Collapse detail for row ' + DetailContext.RowKey"
              (click)="DetailContext.Collapse()">
              Collapse
            </button>
          </div>
        }
      </div>
    }
  `,
  styles: [`
    :host {
      display: block;
      width: 100%;
      height: 100%;
    }
    .mj-dg-detail-row {
      width: 100%;
      height: 100%;
      overflow: auto;
      padding: 12px 16px;
      box-sizing: border-box;
      background: var(--mj-display-grid-detail-bg, var(--mj-bg-surface-sunken));
      border-bottom: 1px solid var(--mj-border-default);
      color: var(--mj-text-primary);
    }
    .mj-dg-detail-fallback {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 12px;
      color: var(--mj-text-secondary);
      font-size: 13px;
    }
    .mj-dg-detail-close {
      padding: 4px 10px;
      border: 1px solid var(--mj-border-default);
      border-radius: var(--mj-radius-sm, 4px);
      background: var(--mj-bg-surface);
      color: var(--mj-text-primary);
      cursor: pointer;
    }
    .mj-dg-detail-close:focus-visible {
      outline: 2px solid var(--mj-border-focus, var(--mj-brand-primary));
      outline-offset: 2px;
    }
  `],
})
export class MJDataGridDetailCellRendererComponent implements ICellRendererAngularComp {
  private readonly cdr = inject(ChangeDetectorRef);

  public DetailTemplate: TemplateRef<DataGridDetailRowContext> | null = null;
  public DetailContext: DataGridDetailRowContext | null = null;
  public DetailRegionId = '';
  public DetailAriaLabel = 'Row details';

  // case-violation-ok-legacy-back-compat: AG Grid ICellRendererAngularComp interface contract
  public agInit(params: ICellRendererParams<DataGridInternalRow> & DataGridDetailRendererParams): void {
    this.applyParams(params);
    this.cdr.markForCheck();
  }

  // case-violation-ok-legacy-back-compat: AG Grid ICellRendererAngularComp interface contract
  public refresh(params: ICellRendererParams<DataGridInternalRow> & DataGridDetailRendererParams): boolean {
    this.applyParams(params);
    this.cdr.detectChanges();
    return true;
  }

  private applyParams(params: ICellRendererParams<DataGridInternalRow> & DataGridDetailRendererParams): void {
    const data = params.data;
    if (!IsDataGridDetailRow(data)) {
      this.DetailContext = null;
      return;
    }
    this.DetailTemplate = params.Template ?? null;
    this.DetailRegionId = `mj-dg-detail-${data.__mjParentKey}`;
    this.DetailAriaLabel = `${params.AriaLabelPrefix || 'Details'} for row ${data.__mjParentKey}`;
    this.DetailContext = {
      $implicit: data.__mjParentRow,
      Row: data.__mjParentRow,
      RowKey: data.__mjParentKey,
      RowIndex: data.__mjParentIndex,
      Collapse: () => params.OnCollapse(data.__mjParentKey),
    };
  }
}
