import { describe, expect, it } from 'vitest';
import { capture, query, renderComponentFixture } from '@memberjunction/ng-test-utils';
import { EntityViewerModule } from '../../module';
import { AggregatePanelComponent } from './aggregate-panel.component';

describe('AggregatePanelComponent (DOM)', () => {
  it('renders empty state when no card aggregates are configured and emits CollapsedChange on expand toggle', () => {
    const fixture = renderComponentFixture(AggregatePanelComponent, {
      imports: [EntityViewerModule],
      setup: (c) => {
        c.Title = 'Metrics Summary';
        c.Aggregates = [];
        c.Collapsible = true;
      },
    });
    expect(query(fixture, 'mj-accordion-panel')).not.toBeNull();
    expect(query(fixture, 'mj-empty-state')).not.toBeNull();
    expect(fixture.nativeElement.textContent).toContain('Metrics Summary');

    const emitted = capture(fixture.componentInstance.CollapsedChange);
    fixture.componentInstance.OnPanelExpandedChange(false);
    expect(emitted).toEqual([true]);
  });
});
