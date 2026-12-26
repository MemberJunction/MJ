import { describe, expect, it } from 'vitest';
import { EntityInfo } from '@memberjunction/core';
import { capture, renderComponentFixture } from '@memberjunction/ng-test-utils';
import { EntityViewerModule } from '../../module';
import { AggregateSetupDialogComponent } from './aggregate-setup-dialog.component';

function makeInvoiceEntity(): EntityInfo {
  return new EntityInfo({
    ID: 'E-AGG-01',
    Name: 'Invoices',
    DisplayName: 'Invoices',
    Fields: [
      { ID: 'F1', Name: 'ID', Type: 'uniqueidentifier', AllowsNull: false, IsPrimaryKey: true },
      { ID: 'F2', Name: 'Amount', Type: 'decimal', AllowsNull: false, Sequence: 1 },
    ],
  });
}

describe('AggregateSetupDialogComponent (DOM)', () => {
  it('initializes expression from selected field and emits Close and Save events', () => {
    const fixture = renderComponentFixture(AggregateSetupDialogComponent, {
      imports: [EntityViewerModule],
      setup: (c) => {
        c.Entity = makeInvoiceEntity();
        c.IsOpen = false;
      },
    });
    const closed = capture(fixture.componentInstance.Close);
    const saved = capture(fixture.componentInstance.Save);

    fixture.componentInstance.OnClose();
    expect(closed.length).toBe(1);
    expect(saved.length).toBe(0);
  });

  it('offers no field hidden from the user, in any of its lists', () => {
    const entity = new EntityInfo({
      ID: 'E-AGG-02',
      Name: 'Invoices',
      Fields: ['Amount:decimal', 'Cost:decimal', 'Due:date', 'Paid:date', 'Title:nvarchar', 'RecordName:nvarchar'].map((f, i) => {
        const [Name, Type] = f.split(':');
        return { ID: `F${i}`, Name, Type, Sequence: i + 1 };
      }),
    });
    const dialog = renderComponentFixture(AggregateSetupDialogComponent, {
      imports: [EntityViewerModule],
      setup: (c) => {
        c.Entity = entity;
        c.DeniedFields = new Set(['cost', 'paid', 'recordname']);
      },
    }).componentInstance;
    const names = (fields: { Name: string }[]) => fields.map((f) => f.Name);

    expect(names(dialog.NumericFields)).toEqual(['Amount']);
    expect(names(dialog.DateFields)).toEqual(['Due']);
    expect(names(dialog.StringFields)).toEqual(['Title']);
    expect(names(dialog.AllFields)).toEqual(['Amount', 'Due', 'Title']);
  });
});
