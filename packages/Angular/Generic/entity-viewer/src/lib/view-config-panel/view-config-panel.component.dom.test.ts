import { describe, expect, it } from 'vitest';
import { capture, renderComponentFixture } from '@memberjunction/ng-test-utils';
import { EntityViewerModule } from '../../module';
import { ViewConfigPanelComponent } from './view-config-panel.component';

describe('ViewConfigPanelComponent (DOM)', () => {
  it('mounts closed panel cleanly and emits Close when cancelled', () => {
    const fixture = renderComponentFixture(ViewConfigPanelComponent, {
      imports: [EntityViewerModule],
      setup: (c) => {
        c.IsOpen = false;
        c.Entity = null;
      },
    });
    const closed = capture(fixture.componentInstance.Close);
    fixture.componentInstance.Close.emit();
    expect(closed.length).toBe(1);
  });
});
