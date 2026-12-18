import { describe, it, expect } from 'vitest';
import { renderComponentFixture, query, capture } from '@memberjunction/ng-test-utils';
import { GridBulkActionBarComponent } from './grid-bulk-action-bar.component';

describe('GridBulkActionBarComponent (DOM)', () => {
  it('stays hidden when SelectedCount is 0', () => {
    const hiddenFixture = renderComponentFixture(GridBulkActionBarComponent, {
      imports: [GridBulkActionBarComponent],
      inputs: { SelectedCount: 0 },
    });
    expect(query(hiddenFixture, '.mj-grid-bulk-bar')).toBeNull();
  });

  it('renders badge and action toolbar when rows are selected', () => {
    const visibleFixture = renderComponentFixture(GridBulkActionBarComponent, {
      imports: [GridBulkActionBarComponent],
      inputs: { SelectedCount: 3, CanBulkEdit: true, CanDelete: true },
    });
    const bar = query(visibleFixture, '[role="toolbar"]') as HTMLElement;
    expect(bar).not.toBeNull();
    expect(bar.textContent).toContain('3');
    expect(bar.textContent).toContain('records selected');
  });

  it('respects permission flags for Bulk Edit and Delete buttons', () => {
    const f = renderComponentFixture(GridBulkActionBarComponent, {
      imports: [GridBulkActionBarComponent],
      inputs: { SelectedCount: 2, CanBulkEdit: false, CanDelete: false },
    });

    const editBtn = query(f, '[data-bulk-action="edit"]') as HTMLButtonElement;
    const deleteBtn = query(f, '[data-bulk-action="delete"]') as HTMLButtonElement;
    expect(editBtn.disabled).toBe(true);
    expect(deleteBtn.disabled).toBe(true);
  });

  it('emits BulkEditRequested, AddToListRequested, ExportRequested, DeleteRequested, and ClearSelectionRequested', () => {
    const f = renderComponentFixture(GridBulkActionBarComponent, {
      imports: [GridBulkActionBarComponent],
      inputs: { SelectedCount: 4, CanBulkEdit: true, CanDelete: true },
    });
    const comp = f.componentInstance as GridBulkActionBarComponent;
    const editSpy = capture(comp.BulkEditRequested);
    const listSpy = capture(comp.AddToListRequested);
    const exportSpy = capture(comp.ExportRequested);
    const deleteSpy = capture(comp.DeleteRequested);
    const clearSpy = capture(comp.ClearSelectionRequested);

    (query(f, '[data-bulk-action="edit"]') as HTMLButtonElement).click();
    (query(f, '[data-bulk-action="add-to-list"]') as HTMLButtonElement).click();
    (query(f, '[data-bulk-action="export"]') as HTMLButtonElement).click();
    (query(f, '[data-bulk-action="delete"]') as HTMLButtonElement).click();
    (query(f, '[data-bulk-action="clear"]') as HTMLButtonElement).click();

    expect(editSpy.length).toBe(1);
    expect(listSpy.length).toBe(1);
    expect(exportSpy.length).toBe(1);
    expect(deleteSpy.length).toBe(1);
    expect(clearSpy.length).toBe(1);
  });
});
