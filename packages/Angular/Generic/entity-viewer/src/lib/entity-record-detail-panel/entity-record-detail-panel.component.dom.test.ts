import { describe, expect, it } from 'vitest';
import { capture, renderComponentFixture } from '@memberjunction/ng-test-utils';
import { EntityViewerModule } from '../../module';
import { EntityRecordDetailPanelComponent } from './entity-record-detail-panel.component';

describe('EntityRecordDetailPanelComponent (DOM)', () => {
  it('mounts cleanly and emits Close when ClosePanel is invoked', () => {
    const fixture = renderComponentFixture(EntityRecordDetailPanelComponent, {
      imports: [EntityViewerModule],
      setup: (c) => {
        c.entity = null;
        c.record = null;
      },
    });
    const closed = capture(fixture.componentInstance.close);
    fixture.componentInstance.OnClose();
    expect(closed.length).toBe(1);
  });
});
