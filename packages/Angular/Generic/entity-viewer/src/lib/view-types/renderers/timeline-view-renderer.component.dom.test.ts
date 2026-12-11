import { describe, expect, it } from 'vitest';
import { EntityInfo } from '@memberjunction/core';
import { query, renderComponentFixture } from '@memberjunction/ng-test-utils';
import { EntityViewerModule } from '../../../module';
import { TimelineViewRendererComponent } from './timeline-view-renderer.component';

function makeTimelineEntity(): EntityInfo {
  return new EntityInfo({
    ID: 'E-TML-01',
    Name: 'Milestones',
    DisplayName: 'Milestones',
    Fields: [
      { ID: 'F1', Name: 'ID', Type: 'uniqueidentifier', AllowsNull: false, IsPrimaryKey: true },
      { ID: 'F2', Name: 'Title', Type: 'nvarchar', Length: 200, AllowsNull: false, IsNameField: true, Sequence: 1 },
      { ID: 'F3', Name: 'DueDate', DisplayName: 'Due Date', Type: 'datetime', AllowsNull: true, Sequence: 2 },
    ],
  });
}

describe('TimelineViewRendererComponent (DOM)', () => {
  it('renders timeline chrome and groups records by date field', () => {
    const fixture = renderComponentFixture(TimelineViewRendererComponent, {
      imports: [EntityViewerModule],
      setup: (c) => {
        c.entity = makeTimelineEntity();
        c.records = [{ ID: 'T1', Title: 'Launch', DueDate: '2026-06-01T00:00:00Z' }];
      },
    });
    expect(query(fixture, '.timeline-view-chrome')).not.toBeNull();
    expect(query(fixture, '.date-field-label')?.textContent?.trim()).toBe('Due Date');
  });
});
