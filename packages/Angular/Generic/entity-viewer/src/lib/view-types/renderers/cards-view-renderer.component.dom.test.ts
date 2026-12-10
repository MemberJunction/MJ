import { describe, expect, it } from 'vitest';
import { EntityInfo } from '@memberjunction/core';
import { capture, query, renderComponentFixture } from '@memberjunction/ng-test-utils';
import { EntityViewerModule } from '../../../module';
import { CardsViewRendererComponent } from './cards-view-renderer.component';

function makeCardsEntity(): EntityInfo {
  return new EntityInfo({
    ID: 'E-CRD-01',
    Name: 'Contacts',
    DisplayName: 'Contacts',
    Fields: [
      { ID: 'F1', Name: 'ID', Type: 'uniqueidentifier', AllowsNull: false, IsPrimaryKey: true },
      { ID: 'F2', Name: 'Name', Type: 'nvarchar', Length: 200, AllowsNull: false, IsNameField: true, Sequence: 1 },
    ],
  });
}

describe('CardsViewRendererComponent (DOM)', () => {
  it('mounts mj-entity-cards and forwards record selection events', () => {
    const entity = makeCardsEntity();
    const record = { ID: 'R1', Name: 'Ada Lovelace' };
    const fixture = renderComponentFixture(CardsViewRendererComponent, {
      imports: [EntityViewerModule],
      setup: (c) => {
        c.entity = entity;
        c.records = [record];
      },
    });
    expect(query(fixture, 'mj-entity-cards')).not.toBeNull();

    const selected = capture(fixture.componentInstance.recordSelected);
    fixture.componentInstance.onRecordSelected({ record, entity, compositeKey: undefined! });
    expect(selected).toEqual([record]);
  });
});
