import { describe, expect, it, vi } from 'vitest';
import { EntityInfo, EntityUserPermissionInfo, type RunViewParams } from '@memberjunction/core';
import { createFakeProvider, renderComponentFixture } from '@memberjunction/ng-test-utils';
import { MjGridFkPickerComponent } from './grid-fk-picker.component';

describe('MjGridFkPickerComponent', () => {
  it.each([true, false])('asks for and sorts by the name only when the user may read it (%s), and otherwise shows the key', async (readable) => {
    const entity = new EntityInfo({
      ID: 'e-people', Name: 'People',
      EntityFields: [{ ID: 'f-id', Name: 'ID', Sequence: 1, IsPrimaryKey: true }, { ID: 'f-name', Name: 'Name', Sequence: 2, IsNameField: true }],
    });
    vi.spyOn(entity, 'GetUserPermisions').mockReturnValue(Object.assign(new EntityUserPermissionInfo(), { CanRead: true }));
    vi.spyOn(entity, 'IsFieldReadableByUser').mockImplementation((field) => readable || field !== 'Name');
    const asked: RunViewParams[] = [];
    const provider = createFakeProvider({
      entityByName: () => entity,
      runViewResults: (params) => { asked.push(params); return [readable ? { ID: 'p-1', Name: 'Ada' } : { ID: 'p-1' }]; },
    });
    const picker = renderComponentFixture(MjGridFkPickerComponent, { imports: [MjGridFkPickerComponent], inputs: { RelatedEntityName: 'People', Provider: provider } }).componentInstance;

    await picker.LoadOptions('');

    expect(asked.map((p) => [p.Fields, p.OrderBy])).toEqual([[readable ? ['ID', 'Name'] : ['ID'], readable ? 'Name ASC' : 'ID ASC']]);
    expect(picker.Options).toEqual([{ value: 'p-1', label: readable ? 'Ada' : 'p-1' }]);
  });
});
