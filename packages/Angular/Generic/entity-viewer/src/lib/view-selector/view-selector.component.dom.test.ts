import { describe, expect, it } from 'vitest';
import { query, renderComponentFixture } from '@memberjunction/ng-test-utils';
import { EntityViewerModule } from '../../module';
import { ViewSelectorComponent } from './view-selector.component';

describe('ViewSelectorComponent (DOM)', () => {
  it('renders selector bar cleanly when no entity is loaded', () => {
    const fixture = renderComponentFixture(ViewSelectorComponent, {
      imports: [EntityViewerModule],
      setup: (c) => {
        c.Entity = null;
        c.ShowExportButton = true;
      },
    });
    expect(query(fixture, '.vs-container')).not.toBeNull();
  });
});
