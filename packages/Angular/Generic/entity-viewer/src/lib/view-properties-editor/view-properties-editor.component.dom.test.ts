import { describe, expect, it } from 'vitest';
import { EntityInfo } from '@memberjunction/core';
import { capture, query, queryAll, renderComponentFixture } from '@memberjunction/ng-test-utils';
import { EntityViewerModule } from '../../module';
import { ViewPropertiesEditorComponent } from './view-properties-editor.component';

function makeCustomerEntity(): EntityInfo {
  return new EntityInfo({
    ID: 'E-VPE-01',
    Name: 'Customers',
    DisplayName: 'Customers',
    Fields: [
      { ID: 'F1', Name: 'ID', Type: 'uniqueidentifier', AllowsNull: false, IsPrimaryKey: true },
      { ID: 'F2', Name: 'Status', Type: 'nvarchar', Length: 40, AllowsNull: false, Sequence: 1 },
    ],
  });
}

describe('ViewPropertiesEditorComponent (DOM)', () => {
  it('renders existing properties and emits updated list through PropertiesChange on add/remove', () => {
    const fixture = renderComponentFixture(ViewPropertiesEditorComponent, {
      imports: [EntityViewerModule],
      setup: (c) => {
        c.Entity = makeCustomerEntity();
        c.Properties = [{ Name: 'status', Type: 'string', AllowOverride: true, Target: { Field: 'Status', Operator: '=' } }];
      },
    });
    expect(queryAll(fixture, '.vpe-card').length).toBe(1);
    const input = query<HTMLInputElement>(fixture, '#vpe-name-0');
    expect(input).not.toBeNull();

    const emitted = capture(fixture.componentInstance.PropertiesChange);
    fixture.componentInstance.AddProperty();
    expect(emitted.length).toBe(1);
    expect(emitted[0].length).toBe(2);

    fixture.componentInstance.RemoveProperty(0);
    expect(emitted.length).toBe(2);
    expect(emitted[1].length).toBe(1);
  });
});
