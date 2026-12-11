import { describe, expect, it } from 'vitest';
import { query, renderComponentFixture } from '@memberjunction/ng-test-utils';
import { EntityViewerModule } from '../../../module';
import { MapViewRendererComponent } from './map-view-renderer.component';

describe('MapViewRendererComponent (DOM)', () => {
  it('renders empty state gracefully when no entity is provided', () => {
    const fixture = renderComponentFixture(MapViewRendererComponent, {
      imports: [EntityViewerModule],
      setup: (c) => {
        c.entity = null;
      },
    });
    const empty = query(fixture, 'mj-empty-state');
    expect(empty).not.toBeNull();
    expect(fixture.nativeElement.textContent).toContain('No entity selected to map.');
  });
});
