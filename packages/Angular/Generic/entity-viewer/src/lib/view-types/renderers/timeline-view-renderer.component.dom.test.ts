import { describe, expect, it } from 'vitest';
import { EntityInfo } from '@memberjunction/core';
import { capture, query, queryAll, renderComponentFixture } from '@memberjunction/ng-test-utils';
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

function makeGanttEntity(): EntityInfo {
  return new EntityInfo({
    ID: 'E-TML-02',
    Name: 'Projects',
    DisplayName: 'Projects',
    Fields: [
      { ID: 'G1', Name: 'ID', Type: 'uniqueidentifier', AllowsNull: false, IsPrimaryKey: true },
      { ID: 'G2', Name: 'Title', Type: 'nvarchar', Length: 200, AllowsNull: false, IsNameField: true, Sequence: 1 },
      { ID: 'G3', Name: 'StartDate', DisplayName: 'Start Date', Type: 'date', AllowsNull: true, Sequence: 2 },
      { ID: 'G4', Name: 'EndDate', DisplayName: 'End Date', Type: 'date', AllowsNull: true, Sequence: 3 },
      { ID: 'G5', Name: 'Team', DisplayName: 'Team', Type: 'nvarchar', AllowsNull: true, Sequence: 4 },
      { ID: 'G6', Name: 'PercentComplete', DisplayName: 'Progress', Type: 'int', AllowsNull: true, Sequence: 5 },
    ],
  });
}

describe('TimelineViewRendererComponent (DOM)', () => {
  it('renders timeline chrome and groups records by date field in Feed mode', () => {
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

  it('switches to Gantt mode, renders swimlanes, zoom pills, duration bars with progress, and emits configChanged', () => {
    const fixture = renderComponentFixture(TimelineViewRendererComponent, {
      imports: [EntityViewerModule],
      setup: (c) => {
        c.entity = makeGanttEntity();
        c.records = [
          { ID: 'P1', Title: 'Design', StartDate: '2026-06-01', EndDate: '2026-06-12', Team: 'UX', PercentComplete: 80 },
          { ID: 'P2', Title: 'Build', StartDate: '2026-06-10', EndDate: '2026-06-28', Team: 'Eng', PercentComplete: 45 },
        ];
        c.config = {
          layoutMode: 'gantt',
          dateFieldName: 'StartDate',
          endDateFieldName: 'EndDate',
          swimlaneField: 'Team',
          progressField: 'PercentComplete',
          zoomLevel: 'week',
        };
      },
    });

    expect(query(fixture, '[data-testid="timeline-gantt-canvas"]')).not.toBeNull();
    expect(queryAll(fixture, '[data-testid="gantt-swimlane"]').length).toBe(2);
    expect(queryAll(fixture, '[data-testid="gantt-bar"]').length).toBe(2);
    expect(queryAll(fixture, '[data-testid="gantt-bar-progress"]').length).toBe(2);

    const emitted = capture(fixture.componentInstance.configChanged);
    fixture.componentInstance.SetZoomLevel('quarter');
    expect(emitted.length).toBe(1);
    expect(emitted[0].zoomLevel).toBe('quarter');
  });
});
