import { describe, it, expect, afterEach, vi } from 'vitest';
import { EntityFieldInfo, EntityInfo, IMetadataProvider, IRunViewProvider, RunView } from '@memberjunction/core';
import { renderComponentFixture, query, queryAll, capture } from '@memberjunction/ng-test-utils';
import { MAX_FK_LOOKUP_ROWS, MjGridFkCellEditorComponent } from './grid-fk-cell-editor.component';

function makeMockProvider(rows: Array<Record<string, unknown>>): IMetadataProvider & IRunViewProvider {
  const mockEntity = {
    Name: 'Organizations',
    NameField: { Name: 'Name' } as EntityFieldInfo,
    PrimaryKeys: [{ Name: 'ID' } as EntityFieldInfo],
  } as EntityInfo;

  return {
    EntityByName: vi.fn((name: string) => (name === 'Organizations' ? mockEntity : undefined)),
    RunView: vi.fn(async () => ({
      Success: true,
      Results: rows,
      RowCount: rows.length,
      TotalRowCount: rows.length,
      ExecutionTime: 1,
      ErrorMessage: '',
    })),
  } as Partial<IMetadataProvider & IRunViewProvider> as IMetadataProvider & IRunViewProvider;
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe('MjGridFkCellEditorComponent (DOM)', () => {
  it('loads lookup candidates scoped through explicit Provider with MaxRows capped at 20', async () => {
    const provider = makeMockProvider([]);
    const runViewSpy = vi.spyOn(RunView.prototype, 'RunView').mockResolvedValue({
      Success: true,
      Results: [
        { ID: 'org-1', Name: 'Acme Corp' },
        { ID: 'org-2', Name: 'Beacon Labs' },
      ],
      RowCount: 2,
      TotalRowCount: 2,
      ExecutionTime: 2,
      ErrorMessage: '',
      UserViewRunID: '',
    });

    const f = renderComponentFixture(MjGridFkCellEditorComponent, {
      imports: [MjGridFkCellEditorComponent],
      inputs: {
        RelatedEntityName: 'Organizations',
        Provider: provider,
        MaxRows: 50,
      },
    });
    await Promise.resolve();
    f.detectChanges(false);

    expect(MAX_FK_LOOKUP_ROWS).toBe(20);
    expect(runViewSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        EntityName: 'Organizations',
        MaxRows: 20,
        ResultType: 'simple',
      }),
      undefined
    );

    const options = queryAll(f, '[role="option"][data-value]');
    expect(options.length).toBe(2);
    expect(options[0].textContent).toContain('Acme Corp');
  });

  it('supports keyboard ArrowDown + Enter to emit selected FK ID', async () => {
    const mockProvider = makeMockProvider([
      { ID: 'org-1', Name: 'Acme Corp' },
      { ID: 'org-2', Name: 'Beacon Labs' },
    ]);
    vi.spyOn(RunView.prototype, 'RunView').mockResolvedValue({
      Success: true,
      Results: [
        { ID: 'org-1', Name: 'Acme Corp' },
        { ID: 'org-2', Name: 'Beacon Labs' },
      ],
      RowCount: 2,
      TotalRowCount: 2,
      ExecutionTime: 1,
      ErrorMessage: '',
      UserViewRunID: '',
    });

    const f = renderComponentFixture(MjGridFkCellEditorComponent, {
      imports: [MjGridFkCellEditorComponent],
      inputs: { RelatedEntityName: 'Organizations', Provider: mockProvider },
    });
    await Promise.resolve();
    f.detectChanges(false);

    const comp = f.componentInstance as MjGridFkCellEditorComponent;
    const selected = capture(comp.ValueSelected);
    const root = query(f, '.mj-grid-fk-editor') as HTMLElement;

    root.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, cancelable: true }));
    root.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
    f.detectChanges(false);

    expect(selected).toEqual(['org-2']);
    expect(comp.getValue()).toBe('org-2');
  });

  it('emits null when selecting Clear selection and emits Cancelled on Escape', async () => {
    vi.spyOn(RunView.prototype, 'RunView').mockResolvedValue({
      Success: true,
      Results: [{ ID: 'org-1', Name: 'Acme Corp' }],
      RowCount: 1,
      TotalRowCount: 1,
      ExecutionTime: 1,
      ErrorMessage: '',
      UserViewRunID: '',
    });

    const provider = makeMockProvider([]);

    const f = renderComponentFixture(MjGridFkCellEditorComponent, {
      imports: [MjGridFkCellEditorComponent],
      inputs: {
        RelatedEntityName: 'Organizations',
        Provider: provider,
        SelectedValue: 'org-1',
        AllowClear: true,
      },
    });
    await Promise.resolve();
    f.detectChanges(false);

    const comp = f.componentInstance as MjGridFkCellEditorComponent;
    const selected = capture(comp.ValueSelected);
    const cancelled = capture(comp.Cancelled);

    (query(f, '.fk-editor-option--clear') as HTMLElement).click();
    expect(selected).toEqual([null]);

    (query(f, '.mj-grid-fk-editor') as HTMLElement).dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })
    );
    expect(cancelled.length).toBe(1);
  });
});
