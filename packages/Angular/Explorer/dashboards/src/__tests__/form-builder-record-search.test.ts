import { describe, expect, it, vi } from 'vitest';
import { EntityInfo, type RunViewParams } from '@memberjunction/core';
import { CreateFakeProvider } from '@memberjunction/ng-test-utils';
import { FormBuilderResourceComponent } from '../FormBuilder/form-builder-resource.component';

/** A form builder for the entity People, whose name the user may or may not read. */
function build(readable: boolean) {
    const entity = new EntityInfo({
        ID: 'e-people', Name: 'People',
        EntityFields: [{ ID: 'f-id', Name: 'ID', Sequence: 1, IsPrimaryKey: true }, { ID: 'f-name', Name: 'Name', Sequence: 2, IsNameField: true }],
    });
    vi.spyOn(entity, 'IsFieldReadableByUser').mockImplementation((field) => readable || field !== 'Name');
    const asked: RunViewParams[] = [];
    const provider = CreateFakeProvider({ entityByName: (name) => name === 'People' ? entity : undefined, runViewResults: (params) => { asked.push(params); return []; } });
    const comp: FormBuilderResourceComponent = Object.create(FormBuilderResourceComponent.prototype);
    Object.defineProperty(comp, 'CurrentUser', { get: () => provider.CurrentUser });
    Object.defineProperty(comp, 'provider', { get: () => provider });
    Object.assign(comp, { TargetEntityName: 'People', cdr: { markForCheck: vi.fn() } });
    return { comp, asked };
}

const queryOf = (p: RunViewParams) => [p.ExtraFilter, p.UserSearchString, p.OrderBy];

describe('Form Builder record search', () => {
    it('filters and sorts by a name the user may read', async () => {
        const { comp, asked } = build(true);
        await comp['loadPreviewPickerResults'](" O'Neil ");
        await comp['loadPreviewPickerResults']('');
        expect(asked.map(queryOf)).toEqual([["Name LIKE '%O''Neil%'", undefined, 'Name ASC'], ['', undefined, 'Name ASC']]);
    });

    it('uses neither the filter nor the sort when the name is hidden, because the server refuses both', async () => {
        const { comp, asked } = build(false);
        await comp['loadPreviewPickerResults']('neil');
        await comp['loadPreviewPickerResults']('');
        expect(asked.map(queryOf)).toEqual([['', 'neil', '__mj_CreatedAt DESC'], ['', undefined, '__mj_CreatedAt DESC']]);
    });

    it('finds nothing for an entity that is not known', async () => {
        const { comp, asked } = build(true);
        comp.TargetEntityName = 'Gone';
        await comp['loadPreviewPickerResults']('');
        expect([asked, comp.PreviewSearchResults]).toEqual([[], []]);
    });

    it.each([true, false])('binds the first record by name only when the name may be read (%s)', async (readable) => {
        const { comp, asked } = build(readable);
        await comp.LoadPreviewRecord();
        expect(asked.map((p) => p.OrderBy)).toEqual([readable ? 'Name ASC' : '__mj_CreatedAt DESC']);
    });
});
