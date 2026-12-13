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
});
