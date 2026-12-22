import { describe, it, expect, vi } from 'vitest';
import { VisualFieldEditorComponent, VisualConnection } from './visual-editor.component';

function makeConn(id: string, src: string, dst: string, markedForDelete = false): VisualConnection {
  return {
    ID: id,
    SourceFieldName: src,
    DestFieldName: dst,
    IsKeyField: false,
    IsRequired: false,
    Direction: 'SourceToDest',
    TransformSteps: [{ Type: 'direct', Config: {}, OnError: 'Fail' }],
    IsDirty: true,
    IsNew: false,
    MarkedForDelete: markedForDelete
  };
}

describe('VisualFieldEditorComponent — selection mismatch and false save success', () => {
  it('selects the actual visible connection even when earlier connections are marked for deletion', () => {
    const c = Object.create(VisualFieldEditorComponent.prototype) as VisualFieldEditorComponent;
    const internals = c as unknown as Record<string, unknown>;
    internals['cdr'] = { detectChanges: vi.fn(), markForCheck: vi.fn() };
    c.EditorSearchSource = '';
    c.EditorSearchDest = '';
    c.EditorSourceFields = [
      { Name: 'deleted_src', Label: 'deleted_src', Type: 'string', IsPrimaryKey: false, IsRequired: false },
      { Name: 'account_code', Label: 'account_code', Type: 'string', IsPrimaryKey: false, IsRequired: false }
    ];
    c.EditorDestFields = [
      { Name: 'DeletedDst', Type: 'nvarchar', IsRequired: false },
      { Name: 'Code', Type: 'nvarchar', IsRequired: false }
    ];
    c.EditorConnections = [
      makeConn('fm-1', 'deleted_src', 'DeletedDst', true),
      makeConn('fm-2', 'account_code', 'Code', false)
    ];
    c.SelectedConnectionIdx = null;

    // VisibleConnections has only fm-2 at index 0
    expect(c.VisibleConnections.length).toBe(1);
    c.SelectConnection(0, { stopPropagation: vi.fn() } as unknown as Event);

    expect(c.SelectedConnection?.ID).toBe('fm-2');
  });

  it('does not set EditorSaveSuccess=true when UpdateFieldMap fails (returns false)', async () => {
    const c = Object.create(VisualFieldEditorComponent.prototype) as VisualFieldEditorComponent;
    const internals = c as unknown as Record<string, unknown>;
    internals['cdr'] = { detectChanges: vi.fn(), markForCheck: vi.fn() };
    internals['dataService'] = {
      UpdateFieldMap: vi.fn().mockResolvedValue(false),
      CreateFieldMap: vi.fn().mockResolvedValue(null),
      DeleteFieldMap: vi.fn().mockResolvedValue(false)
    };
    c.LoadVisualEditorData = vi.fn().mockResolvedValue(undefined);
    c.EntityMap = { ID: 'em-1' } as VisualFieldEditorComponent['EntityMap'];
    c.EditorConnections = [makeConn('fm-2', 'account_code', 'Code', false)];
    c.EditorSaving = false;
    c.EditorSaveSuccess = false;

    await c.SaveVisualEditor();

    expect(c.EditorSaveSuccess).toBe(false);
  });
});
