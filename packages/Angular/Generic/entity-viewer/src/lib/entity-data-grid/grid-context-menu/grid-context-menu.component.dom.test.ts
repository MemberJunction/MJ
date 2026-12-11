import { describe, it, expect, afterEach, vi } from 'vitest';
import { renderComponentFixture, query, queryAll, capture } from '@memberjunction/ng-test-utils';
import { GridContextMenuComponent } from './grid-context-menu.component';

const renderMenu = (inputs: Partial<GridContextMenuComponent> = {}) =>
  renderComponentFixture(GridContextMenuComponent, {
    imports: [GridContextMenuComponent],
    inputs: {
      Visible: true,
      FieldName: 'Status',
      CellValue: 'Active',
      DisplayValue: 'Active',
      CanEditCell: true,
      ...inputs,
    },
  });

afterEach(() => {
  vi.restoreAllMocks();
});

describe('GridContextMenuComponent (DOM)', () => {
  it('renders cell-mode actions with FLS disabled state on Edit Cell when CanEditCell is false', () => {
    const f = renderMenu({
      Mode: 'cell',
      CanEditCell: false,
      EditDisabledReason: 'FLS denied',
    });

    const menu = query(f, '[role="menu"]') as HTMLElement;
    expect(menu).not.toBeNull();
    const editBtn = query(f, '[data-action="edit-cell"]') as HTMLButtonElement;
    expect(editBtn.disabled).toBe(true);
    expect(editBtn.textContent).toContain('FLS denied');
  });

  it('emits ActionSelected and Closed when clicking quick-filter in cell mode', () => {
    const f = renderMenu({ Mode: 'cell', CellValue: 'Pending Review', DisplayValue: 'Pending Review' });
    const comp = f.componentInstance as GridContextMenuComponent;
    const actions = capture(comp.ActionSelected);
    const closed = capture(comp.Closed);

    const filterBtn = query(f, '[data-action="quick-filter"]') as HTMLButtonElement;
    filterBtn.click();
    f.detectChanges(false);

    expect(actions).toEqual([
      {
        action: 'quick-filter',
        fieldName: 'Status',
        cellValue: 'Pending Review',
        displayValue: 'Pending Review',
      },
    ]);
    expect(closed.length).toBe(1);
  });

  it('renders header-mode actions including sort, pin, auto-size, and hide column', () => {
    const f = renderMenu({ Mode: 'header', FieldName: 'Name', CurrentPin: 'left' });
    const menuItems = queryAll(f, '[role="menuitem"]');
    const actions = menuItems.map((el) => el.getAttribute('data-action'));

    expect(actions).toContain('sort-asc');
    expect(actions).toContain('sort-desc');
    expect(actions).toContain('unpin');
    expect(actions).not.toContain('pin-left');
    expect(actions).toContain('autosize-column');
    expect(actions).toContain('hide-column');
  });

  it('supports keyboard ArrowDown navigation and Escape close', () => {
    const f = renderMenu({ Mode: 'header', FieldName: 'Name' });
    const comp = f.componentInstance as GridContextMenuComponent;
    const closed = capture(comp.Closed);
    const menu = query(f, '[role="menu"]') as HTMLElement;

    menu.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, cancelable: true }));
    const firstItem = query(f, '[data-action="sort-asc"]') as HTMLElement;
    expect(document.activeElement).toBe(firstItem);

    menu.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
    expect(closed.length).toBe(1);
  });
});
