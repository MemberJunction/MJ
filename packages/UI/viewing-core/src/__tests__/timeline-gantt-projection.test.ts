import { describe, expect, it } from 'vitest';
import { EntityFieldInfo, EntityInfo, UserInfo } from '@memberjunction/core';
import { TimelineGanttEngine, type ViewingRecord } from '../index.js';

describe('TimelineGanttEngine.ProjectToChartItems', () => {
  it('returns an empty array when projection has no swimlanes', () => {
    const projection = TimelineGanttEngine.Build([], { StartDateField: 'StartDate' });
    expect(TimelineGanttEngine.ProjectToChartItems(projection)).toEqual([]);
  });

  it('emits flat top-level items when only the default fallback lane exists', () => {
    const records: ViewingRecord[] = [
      { ID: 'R1', Name: 'Alpha', StartDate: '2026-06-01', EndDate: '2026-06-10', Pct: 50 },
      { ID: 'R2', Name: 'Milestone', StartDate: '2026-06-15', EndDate: null, Pct: null },
    ];
    const projection = TimelineGanttEngine.Build(records, {
      StartDateField: 'StartDate',
      EndDateField: 'EndDate',
      TitleField: 'Name',
      ProgressField: 'Pct',
    });

    const items = TimelineGanttEngine.ProjectToChartItems(projection, { IncludeSwimlaneParents: true });
    expect(items).toHaveLength(2);
    expect(items.every((i) => !i.IsSwimlaneGroup && i.ParentID === undefined)).toBe(true);

    expect(items[0]).toMatchObject({
      ID: 'R1',
      Name: 'Alpha',
      Type: 'task',
      Progress: 50,
    });
    expect(items[0].EndDate).toBeInstanceOf(Date);
    expect(items[0].Bar?.Title).toBe('Alpha');

    expect(items[1]).toMatchObject({
      ID: 'R2',
      Name: 'Milestone',
      Type: 'milestone',
      Duration: 0,
    });
    expect(items[1].EndDate).toBeUndefined();
    expect(items[1].Progress).toBeUndefined();
  });

  it('emits collapsible read-only project parents when multiple swimlanes exist', () => {
    const records: ViewingRecord[] = [
      { ID: 'P1', Name: 'Design', StartDate: '2026-06-01', EndDate: '2026-06-08', Team: 'UX', Pct: 80 },
      { ID: 'P2', Name: 'QA', StartDate: '2026-06-05', EndDate: '2026-06-15', Team: 'UX', Pct: 20 },
      { ID: 'P3', Name: 'Ship', StartDate: '2026-06-20', EndDate: null, Team: 'Eng', Pct: 100 },
    ];
    const projection = TimelineGanttEngine.Build(records, {
      StartDateField: 'StartDate',
      EndDateField: 'EndDate',
      TitleField: 'Name',
      SwimlaneField: 'Team',
      ColorByField: 'Team',
      ProgressField: 'Pct',
    });

    const palette: Record<string, string> = {
      Eng: 'var(--mj-brand-primary)',
      UX: 'var(--mj-status-success)',
    };
    const items = TimelineGanttEngine.ProjectToChartItems(projection, {
      RecordIdResolver: (rec) => `PK|${String(rec['ID'])}`,
      ColorResolver: (key) => palette[key],
    });

    // 2 swimlane groups + 3 bars = 5 items
    expect(items).toHaveLength(5);

    const engLane = items.find((i) => i.ID === '__lane__Eng');
    expect(engLane).toMatchObject({
      ID: '__lane__Eng',
      Name: 'Eng',
      Type: 'project',
      Open: true,
      ReadOnly: true,
      IsSwimlaneGroup: true,
    });

    const uxLane = items.find((i) => i.ID === '__lane__UX');
    expect(uxLane).toMatchObject({
      ID: '__lane__UX',
      Name: 'UX',
      Type: 'project',
      Open: true,
      ReadOnly: true,
      IsSwimlaneGroup: true,
    });
    expect(uxLane!.StartDate.getDate()).toBe(1);
    expect(uxLane!.EndDate!.getDate()).toBe(15);

    const p1 = items.find((i) => i.ID === 'PK|P1');
    expect(p1).toMatchObject({
      ParentID: '__lane__UX',
      Type: 'task',
      Progress: 80,
      Color: 'var(--mj-status-success)',
    });

    const p3 = items.find((i) => i.ID === 'PK|P3');
    expect(p3).toMatchObject({
      ParentID: '__lane__Eng',
      Type: 'milestone',
      Duration: 0,
      Progress: 100,
      Color: 'var(--mj-brand-primary)',
    });
  });

  it('emits a single named swimlane parent when IncludeSwimlaneParents is true and key is not fallback', () => {
    const records: ViewingRecord[] = [
      { ID: 'S1', Name: 'Task 1', StartDate: '2026-07-01', EndDate: '2026-07-05', Team: 'Platform' },
    ];
    const projection = TimelineGanttEngine.Build(records, {
      StartDateField: 'StartDate',
      EndDateField: 'EndDate',
      TitleField: 'Name',
      SwimlaneField: 'Team',
    });

    const grouped = TimelineGanttEngine.ProjectToChartItems(projection, { IncludeSwimlaneParents: true });
    expect(grouped).toHaveLength(2);
    expect(grouped[0].ID).toBe('__lane__Platform');
    expect(grouped[0].IsSwimlaneGroup).toBe(true);
    expect(grouped[1].ParentID).toBe('__lane__Platform');

    const flat = TimelineGanttEngine.ProjectToChartItems(projection);
    expect(flat).toHaveLength(1);
    expect(flat[0].ParentID).toBeUndefined();
  });

  it('falls back to index-based IDs when records have no ID field and no resolver is supplied', () => {
    const records: ViewingRecord[] = [
      { Name: 'Unkeyed Task', StartDate: '2026-08-01', EndDate: '2026-08-03' },
    ];
    const projection = TimelineGanttEngine.Build(records, {
      StartDateField: 'StartDate',
      EndDateField: 'EndDate',
      TitleField: 'Name',
    });

    const items = TimelineGanttEngine.ProjectToChartItems(projection);
    expect(items).toHaveLength(1);
    expect(items[0].ID).toBe('gantt-item-0');
  });

  it('P1-9: normalizes fractional 0.01 progress to ProgressPct=1 with ProgressScale="percent" (never 100%)', () => {
    const records: ViewingRecord[] = [
      { ID: 'F1', Name: 'Tiny', StartDate: '2026-06-01', EndDate: '2026-06-05', Pct: 0.01 },
      { ID: 'F2', Name: 'Mid', StartDate: '2026-06-01', EndDate: '2026-06-05', Pct: 0.45 },
      { ID: 'F3', Name: 'Pct75', StartDate: '2026-06-01', EndDate: '2026-06-05', Pct: 75 },
      { ID: 'F4', Name: 'Done', StartDate: '2026-06-01', EndDate: '2026-06-05', Pct: 100 },
    ];
    const projection = TimelineGanttEngine.Build(records, {
      StartDateField: 'StartDate',
      EndDateField: 'EndDate',
      TitleField: 'Name',
      ProgressField: 'Pct',
    });

    const bars = projection.Swimlanes[0].Bars;
    expect(bars.find((b) => b.Title === 'Tiny')?.ProgressPct).toBe(1);
    expect(bars.find((b) => b.Title === 'Mid')?.ProgressPct).toBe(45);
    expect(bars.find((b) => b.Title === 'Pct75')?.ProgressPct).toBe(75);
    expect(bars.find((b) => b.Title === 'Done')?.ProgressPct).toBe(100);

    const items = TimelineGanttEngine.ProjectToChartItems(projection);
    expect(items.find((i) => i.ID === 'F1')).toMatchObject({ Progress: 1, ProgressScale: 'percent' });
    expect(items.find((i) => i.ID === 'F2')).toMatchObject({ Progress: 45, ProgressScale: 'percent' });
    expect(items.find((i) => i.ID === 'F3')).toMatchObject({ Progress: 75, ProgressScale: 'percent' });
    expect(items.find((i) => i.ID === 'F4')).toMatchObject({ Progress: 100, ProgressScale: 'percent' });
  });

  it('P1-10: enforces FLS on TitleField and falls back cleanly without leaking denied field values', () => {
    const user = new UserInfo({ ID: 'user-restricted', Name: 'Restricted User', Email: 'u@test.local' });

    // Case 1: Denied TitleField with another readable string field (Code)
    const entityWithFallback = new EntityInfo({
      ID: 'ent-fls-gantt-1',
      Name: 'Releases',
      Fields: [
        new EntityFieldInfo({ ID: 'f1', Name: 'ID', Type: 'uniqueidentifier', IsPrimaryKey: true, Sequence: 1 }),
        new EntityFieldInfo({ ID: 'f2', Name: 'Title', Type: 'nvarchar', IsNameField: true, DefaultInView: true, Sequence: 2 }),
        new EntityFieldInfo({ ID: 'f3', Name: 'Code', Type: 'nvarchar', DefaultInView: true, Sequence: 3 }),
        new EntityFieldInfo({ ID: 'f4', Name: 'StartDate', Type: 'date', Sequence: 4 }),
        new EntityFieldInfo({ ID: 'f5', Name: 'EndDate', Type: 'date', Sequence: 5 }),
      ],
    });
    // Explicitly test mixed-case Set { 'Title' } to match real & custom mocks
    entityWithFallback.EnableFieldLevelSecurity = true;
    entityWithFallback.GetDeniedReadFields = () => new Set(['Title']);

    const records: ViewingRecord[] = [
      { ID: 'REL-1', Title: 'Release', Code: 'REL-2026-01', StartDate: '2026-06-01', EndDate: '2026-06-10' },
    ];
    const proj1 = TimelineGanttEngine.Build(
      records,
      { StartDateField: 'StartDate', EndDateField: 'EndDate', TitleField: 'Title' },
      entityWithFallback,
      user
    );
    expect(proj1.Swimlanes[0].Bars[0].Title).toBe('REL-2026-01');
    expect(proj1.Swimlanes[0].Bars[0].Title).not.toContain('Release');

    const chartItems1 = TimelineGanttEngine.ProjectToChartItems(proj1);
    expect(chartItems1[0].Name).toBe('REL-2026-01');
    expect(chartItems1[0].Name).not.toContain('Release');

    // Case 2: Denied TitleField with NO other readable text fields -> falls back to PK or 'Record', never leaks 'Release'
    const entityNoOtherText = new EntityInfo({
      ID: 'ent-fls-gantt-2',
      Name: 'ReleasesMinimal',
      Fields: [
        new EntityFieldInfo({ ID: 'f1', Name: 'ID', Type: 'uniqueidentifier', IsPrimaryKey: true, Sequence: 1 }),
        new EntityFieldInfo({ ID: 'f2', Name: 'Title', Type: 'nvarchar', IsNameField: true, Sequence: 2 }),
        new EntityFieldInfo({ ID: 'f3', Name: 'StartDate', Type: 'date', Sequence: 3 }),
        new EntityFieldInfo({ ID: 'f4', Name: 'EndDate', Type: 'date', Sequence: 4 }),
      ],
    });
    entityNoOtherText.EnableFieldLevelSecurity = true;
    entityNoOtherText.GetDeniedReadFields = () => new Set(['Title']);

    const proj2 = TimelineGanttEngine.Build(
      [{ ID: 'REL-2', Title: 'Release', StartDate: '2026-06-01', EndDate: '2026-06-10' }],
      { StartDateField: 'StartDate', EndDateField: 'EndDate', TitleField: 'Title' },
      entityNoOtherText,
      user
    );
    expect(proj2.Swimlanes[0].Bars[0].Title).toBe('REL-2');
    expect(proj2.Swimlanes[0].Bars[0].Title).not.toContain('Release');
    expect(TimelineGanttEngine.ProjectToChartItems(proj2)[0].Name).not.toContain('Release');

    // Case 3: Both Title and ID denied -> falls back to 'Record'
    entityNoOtherText.GetDeniedReadFields = () => new Set(['Title', 'ID']);
    const proj3 = TimelineGanttEngine.Build(
      [{ ID: 'REL-3', Title: 'Release', StartDate: '2026-06-01', EndDate: '2026-06-10' }],
      { StartDateField: 'StartDate', EndDateField: 'EndDate', TitleField: 'Title' },
      entityNoOtherText,
      user
    );
    expect(proj3.Swimlanes[0].Bars[0].Title).toBe('Record');
    expect(TimelineGanttEngine.ProjectToChartItems(proj3)[0].Name).toBe('Record');
  });
});
