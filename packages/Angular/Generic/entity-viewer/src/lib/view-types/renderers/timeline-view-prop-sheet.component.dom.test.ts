import { describe, expect, it } from 'vitest';
import { EntityInfo } from '@memberjunction/core';
import { capture, query, renderComponentFixture } from '@memberjunction/ng-test-utils';
import { EntityViewerModule } from '../../../module';
import { TimelineViewType } from '../descriptors/timeline-view-type';
import { TimelineViewPropSheetComponent } from './timeline-view-prop-sheet.component';

function makeTimelineEntity(): EntityInfo {
  return new EntityInfo({
    ID: 'E-TL-PS-01',
    Name: 'Projects',
    DisplayName: 'Projects',
    Fields: [
      { ID: 'F1', Name: 'ID', Type: 'uniqueidentifier', AllowsNull: false, IsPrimaryKey: true },
      { ID: 'F2', Name: 'Name', DisplayName: 'Project Name', Type: 'nvarchar', AllowsNull: false, IsNameField: true, Sequence: 1 },
      { ID: 'F3', Name: 'StartDate', DisplayName: 'Start Date', Type: 'date', AllowsNull: false, DefaultInView: true, Sequence: 2 },
      { ID: 'F4', Name: 'DueDate', DisplayName: 'Due Date', Type: 'date', AllowsNull: true, DefaultInView: true, Sequence: 3 },
      { ID: 'F5', Name: 'Department', DisplayName: 'Department', Type: 'nvarchar', AllowsNull: true, Sequence: 4 },
      { ID: 'F6', Name: 'Status', DisplayName: 'Status', Type: 'nvarchar', AllowsNull: true, Sequence: 5 },
      { ID: 'F7', Name: 'PercentComplete', DisplayName: '% Complete', Type: 'int', AllowsNull: true, Sequence: 6 },
      { ID: 'F8', Name: 'OwnerID', DisplayName: 'Owner ID', Type: 'uniqueidentifier', AllowsNull: true, RelatedEntityID: 'E-USR', Sequence: 7 },
    ],
  });
}

describe('TimelineViewPropSheetComponent (DOM)', () => {
  it('is registered on TimelineViewType.PropSheetComponent', () => {
    const descriptor = new TimelineViewType();
    expect(descriptor.PropSheetComponent).toBe(TimelineViewPropSheetComponent);
  });

  it('switches between Feed and Gantt controls and emits typed TimelineViewConfig updates', () => {
    const fixture = renderComponentFixture(TimelineViewPropSheetComponent, {
      imports: [EntityViewerModule],
      setup: (c) => {
        c.entity = makeTimelineEntity();
        c.config = { layoutMode: 'feed', dateFieldName: 'StartDate', orientation: 'vertical', segmentGrouping: 'month' };
      },
    });
    const comp = fixture.componentInstance;

    expect(query(fixture, '[data-testid="timeline-prop-sheet"]')).not.toBeNull();
    expect(query(fixture, '[data-testid="timeline-orientation-select"]')).not.toBeNull();
    expect(query(fixture, '[data-testid="timeline-segment-grouping-select"]')).not.toBeNull();
    expect(query(fixture, '[data-testid="timeline-zoom-level-select"]')).toBeNull();

    // Raw GUID FK fields should not pollute swimlane/color-by options
    expect(comp.SwimlaneFieldOptions.map((o) => o.Value)).not.toContain('OwnerID');
    expect(comp.SwimlaneFieldOptions.map((o) => o.Value)).toContain('Department');

    const emitted = capture(comp.configChange);

    comp.OnOrientationChange('horizontal');
    comp.OnSegmentGroupingChange('quarter');
    comp.OnLayoutModeChange('gantt');
    fixture.detectChanges();

    expect(query(fixture, '[data-testid="timeline-orientation-select"]')).toBeNull();
    expect(query(fixture, '[data-testid="timeline-end-date-field-select"]')).not.toBeNull();
    expect(query(fixture, '[data-testid="timeline-zoom-level-select"]')).not.toBeNull();
    expect(query(fixture, '[data-testid="timeline-today-marker-toggle"]')).not.toBeNull();

    comp.OnOptionalFieldChange('endDateFieldName', 'DueDate');
    comp.OnOptionalFieldChange('swimlaneField', 'Department');
    comp.OnOptionalFieldChange('colorByField', 'Status');
    comp.OnOptionalFieldChange('progressField', 'PercentComplete');
    comp.OnZoomLevelChange('week');

    // Picking the same field as Start clears EndDateFieldName
    comp.OnDateFieldNameChange('DueDate');

    expect(emitted).toHaveLength(9);
    expect(emitted[0].orientation).toBe('horizontal');
    expect(emitted[1].segmentGrouping).toBe('quarter');
    expect(emitted[2].layoutMode).toBe('gantt');
    expect(emitted[3].endDateFieldName).toBe('DueDate');
    expect(emitted[4].swimlaneField).toBe('Department');
    expect(emitted[5].colorByField).toBe('Status');
    expect(emitted[6].progressField).toBe('PercentComplete');
    expect(emitted[7].zoomLevel).toBe('week');
    expect(emitted[8].dateFieldName).toBe('DueDate');
    expect(emitted[8].endDateFieldName).toBeUndefined();
  });

  it('P1-6: emits explicit empty string ("") when user selects (Milestone) or (All Items)', () => {
    const fixture = renderComponentFixture(TimelineViewPropSheetComponent, {
      imports: [EntityViewerModule],
      setup: (c) => {
        c.entity = makeTimelineEntity();
        c.config = { layoutMode: 'gantt', dateFieldName: 'StartDate', endDateFieldName: 'DueDate', swimlaneField: 'Department' };
      },
    });
    const comp = fixture.componentInstance;
    const emitted = capture(comp.configChange);

    comp.OnOptionalFieldChange('endDateFieldName', '');
    comp.OnOptionalFieldChange('swimlaneField', '');

    expect(emitted).toHaveLength(2);
    expect(emitted[0].endDateFieldName).toBe('');
    expect(emitted[1].swimlaneField).toBe('');
  });
});
