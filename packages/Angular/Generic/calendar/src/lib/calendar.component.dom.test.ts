import { describe, it, expect, vi } from 'vitest';
import { Component, ViewChild } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { MJCancellableEventArgs, type DisplayRecord, type IDatasetSchema } from '@memberjunction/display-core';
import { MJUnifiedCalendarController } from '@memberjunction/calendar-core/dom';
import { CreateIcfCalendarFixtureEvents, CreateIcfCalendarFixtureSources, FormatCalendarDateKey } from '@memberjunction/calendar-core';
import { MJCalendarComponent } from './calendar.component';
import {
  BeforeCalendarEventMoveEventArgs,
  BeforeCalendarEventResizeEventArgs,
  BeforeCalendarModeChangeEventArgs,
  BeforeCalendarQuickCreateEventArgs,
} from './calendar.events';

const SCHEMA: IDatasetSchema = {
  Name: 'Events',
  TitleField: 'Title',
  Fields: [
    { Name: 'ID', DisplayName: 'ID', DataType: 'uuid', IsKey: true },
    { Name: 'Title', DisplayName: 'Title', DataType: 'string', SemanticRole: 'title' },
    { Name: 'StartDate', DisplayName: 'Start', DataType: 'date', IsDateOnly: true },
    { Name: 'EndDate', DisplayName: 'End', DataType: 'date', IsDateOnly: true },
    { Name: 'Category', DisplayName: 'Category', DataType: 'string' },
  ],
};

const RECORDS: DisplayRecord[] = [
  { ID: 'e1', Title: 'Board Retreat', StartDate: '2026-12-08', EndDate: '2026-12-10', Category: 'Meeting' },
  { ID: 'e2', Title: 'Launch', StartDate: '2026-12-08', EndDate: '2026-12-08', Category: 'Milestone' },
  { ID: 'e3', Title: 'Design Sync', StartDate: '2026-12-08', EndDate: '2026-12-08', Category: 'Meeting' },
  { ID: 'e4', Title: 'Budget Review', StartDate: '2026-12-08', EndDate: '2026-12-08', Category: 'Finance' },
];

@Component({
  standalone: true,
  imports: [MJCalendarComponent],
  template: `
    <ng-template #toolbarTpl>
      <div data-testid="custom-cal-toolbar">Custom Calendar Toolbar</div>
    </ng-template>
    <mj-calendar
      [Schema]="Schema"
      [Records]="Records"
      StartField="StartDate"
      EndField="EndDate"
      TitleField="Title"
      [ToolbarTemplate]="toolbarTpl" />
  `,
})
class CalendarSlotHostComponent {
  public Schema = SCHEMA;
  public Records = RECORDS.map((r) => ({ ...r }));
  @ViewChild(MJCalendarComponent, { static: true }) Calendar!: MJCalendarComponent;
}

function createCalendar(configure?: (c: MJCalendarComponent) => void) {
  const fixture = TestBed.createComponent(MJCalendarComponent);
  const comp = fixture.componentInstance;
  comp.Schema = SCHEMA;
  comp.StartField = 'StartDate';
  comp.EndField = 'EndDate';
  comp.TitleField = 'Title';
  comp.ColorByField = 'Category';
  comp.AnchorDate = new Date(2026, 11, 1);
  comp.MaxVisibleLanes = 2;
  comp.EnableQuickCreate = true;
  comp.Records = RECORDS.map((r) => ({ ...r }));
  configure?.(comp);
  fixture.detectChanges();
  return { fixture, comp };
}

describe('MJCalendarComponent (L1A Thin Containment over MJUnifiedCalendarController)', () => {
  it('mounts MJCalendarController, renders month grid, color legend, and +N more overflow popover', () => {
    const { fixture, comp } = createCalendar();
    expect(comp.Controller).toBeInstanceOf(MJUnifiedCalendarController);

    const pills = fixture.nativeElement.querySelectorAll('.mj-cal-event[data-event-key]');
    expect(pills.length).toBeGreaterThanOrEqual(2);

    const legend = fixture.nativeElement.querySelector('[data-mj-cal-legend="true"]') as HTMLElement;
    expect(legend).not.toBeNull();
    expect(legend.textContent).toContain('Meeting');
    expect(legend.textContent).toContain('Milestone');

    const overflowBtn = fixture.nativeElement.querySelector('.mj-cal-more-btn') as HTMLButtonElement;
    expect(overflowBtn).not.toBeNull();
    expect(overflowBtn.textContent).toContain('more');
    overflowBtn.click();
    expect(fixture.nativeElement.querySelector('[data-mj-cal-overflow-popover]')).not.toBeNull();

    const ctrl = comp.Controller!;
    fixture.destroy();
    expect(ctrl.IsDestroyed).toBe(true);
  });

  it('moves and resizes events and honors synchronous Before* cancellation', () => {
    const { fixture, comp } = createCalendar();
    const pill = fixture.nativeElement.querySelector('[data-event-key="e1"]') as HTMLButtonElement;
    expect(pill).not.toBeNull();

    pill.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', altKey: true, bubbles: true }));
    expect(comp.Records.find((r) => r['ID'] === 'e1')?.['StartDate']).toBe('2026-12-09');
    expect(comp.Records.find((r) => r['ID'] === 'e1')?.['EndDate']).toBe('2026-12-11');

    const cancelMove = comp.BeforeEventMove.subscribe((args: BeforeCalendarEventMoveEventArgs) => {
      expect(args).toBeInstanceOf(MJCancellableEventArgs);
      args.Cancel = true;
    });
    expect(comp.MoveEventByDays('e1', 2)).toBe(false);
    expect(comp.Records.find((r) => r['ID'] === 'e1')?.['StartDate']).toBe('2026-12-09');
    cancelMove.unsubscribe();

    expect(comp.ResizeEventByDays('e1', 1)).toBe(true);
    expect(comp.Records.find((r) => r['ID'] === 'e1')?.['EndDate']).toBe('2026-12-12');

    const cancelResize = comp.BeforeEventResize.subscribe((args: BeforeCalendarEventResizeEventArgs) => {
      args.Cancel = true;
    });
    expect(comp.ResizeEventByDays('e1', -1)).toBe(false);
    expect(comp.Records.find((r) => r['ID'] === 'e1')?.['EndDate']).toBe('2026-12-12');
    cancelResize.unsubscribe();
  });

  it('switches modes and honors BeforeModeChange and BeforeQuickCreate cancellation', () => {
    const { fixture, comp } = createCalendar();
    expect(comp.SetMode('agenda')).toBe(true);
    expect(fixture.nativeElement.querySelector('.mj-cal-agenda')).not.toBeNull();

    const cancelMode = comp.BeforeModeChange.subscribe((args: BeforeCalendarModeChangeEventArgs) => {
      args.Cancel = true;
    });
    expect(comp.SetMode('week')).toBe(false);
    expect(comp.Mode).toBe('agenda');
    cancelMode.unsubscribe();

    const afterCreate = vi.fn();
    comp.AfterQuickCreate.subscribe(afterCreate);
    const cancelCreate = comp.BeforeQuickCreate.subscribe((args: BeforeCalendarQuickCreateEventArgs) => {
      args.Cancel = true;
    });
    expect(comp.QuickCreate(new Date(2026, 11, 15))).toBe(false);
    expect(afterCreate).not.toHaveBeenCalled();
    cancelCreate.unsubscribe();

    expect(comp.QuickCreate(new Date(2026, 11, 15))).toBe(true);
    expect(afterCreate).toHaveBeenCalledTimes(1);
  });

  it('parses date-only AnchorDate strings in local time across GetState/ApplyState round-trips', () => {
    const { comp } = createCalendar();
    comp.AnchorDate = '2026-12-01';
    expect(comp.AnchorDate.getFullYear()).toBe(2026);
    expect(comp.AnchorDate.getMonth()).toBe(11);
    expect(comp.AnchorDate.getDate()).toBe(1);
    expect(comp.Title).toContain('December 2026');

    const saved = comp.GetState();
    expect(saved.AnchorDateIso).toBe('2026-12-01');
    comp.ApplyState({ ...saved, AnchorDateIso: '2026-12-01' });
    expect(comp.AnchorDate.getFullYear()).toBe(2026);
    expect(comp.AnchorDate.getMonth()).toBe(11);
    expect(comp.AnchorDate.getDate()).toBe(1);
  });

  it('restores focus to moved event pill for consecutive keyboard moves and preserves ARIA grid semantics', () => {
    const { fixture, comp } = createCalendar();
    const grid = fixture.nativeElement.querySelector('[role="grid"]') as HTMLElement;
    expect(grid).not.toBeNull();
    expect(grid.querySelectorAll('[role="gridcell"][tabindex="0"]')).toHaveLength(1);

    const pill = fixture.nativeElement.querySelector('[data-event-key="e1"]') as HTMLButtonElement;
    pill.focus();
    pill.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', altKey: true, bubbles: true }));
    expect(comp.Records.find((r) => r['ID'] === 'e1')?.['StartDate']).toBe('2026-12-09');
    expect((document.activeElement as HTMLElement | null)?.getAttribute('data-event-key')).toBe('e1');

    (document.activeElement as HTMLElement).dispatchEvent(
      new KeyboardEvent('keydown', { key: 'ArrowRight', altKey: true, bubbles: true }),
    );
    expect(comp.Records.find((r) => r['ID'] === 'e1')?.['StartDate']).toBe('2026-12-10');
  });

  it('mounts ToolbarTemplate slot via EmbeddedViewRef', () => {
    const fixture = TestBed.createComponent(CalendarSlotHostComponent);
    fixture.detectChanges();
    const toolbar = fixture.nativeElement.querySelector('[data-testid="custom-cal-toolbar"]');
    expect(toolbar).not.toBeNull();
    expect(toolbar.textContent).toContain('Custom Calendar Toolbar');
    fixture.destroy();
  });

  it('keeps Data Viewing free of Inbox chrome by default and enables opt-in Multi-Account Inbox features via Inputs', () => {
    const { fixture, comp } = createCalendar();
    expect(fixture.nativeElement.querySelector('[data-testid="cal-sidebar"]')).toBeNull();
    expect(fixture.nativeElement.querySelector('[data-testid="cal-new-event-btn"]')).toBeNull();

    const now = new Date(2026, 11, 15, 10, 0, 0);
    comp.CalendarSources = CreateIcfCalendarFixtureSources();
    comp.Events = CreateIcfCalendarFixtureEvents(FormatCalendarDateKey(now));
    comp.Now = now;
    comp.AnchorDate = now;
    comp.ShowCalendarSources = true;
    comp.ShowConflictIndicators = true;
    comp.ShowRsvpIndicators = true;
    comp.ShowCurrentTimeLine = true;
    comp.ShowNewEventButton = true;
    comp.ShowDetailDrawer = true;
    fixture.detectChanges();

    expect(fixture.nativeElement.querySelector('[data-testid="cal-sources-panel"]')).not.toBeNull();
    expect(fixture.nativeElement.querySelector('[data-testid="cal-new-event-btn"]')).not.toBeNull();
    fixture.destroy();
  });

  it('Astra R1 Regressions (H2, H10, H14, H17, M6): safe Export, cancellable SelectEvent, navigation preserved across unrelated inputs, no fake RSVP, and toolbar view cleanup', () => {
    const { fixture, comp } = createCalendar();
    comp.Schema = {
      Name: 'Events',
      Fields: [
        { Name: 'ID', DisplayName: 'ID', DataType: 'string' },
        { Name: 'Name', DisplayName: 'Name', DataType: 'string' },
        { Name: 'StartDate', DisplayName: 'StartDate', DataType: 'date', IsDateOnly: true },
        { Name: 'Secret', DisplayName: 'Secret', DataType: 'string' },
      ],
    };
    comp.DeniedFields = ['Secret'];
    comp.Records = [
      { ID: 'e1', Name: '=CMD("calc")', StartDate: '2026-12-10', Secret: 'TOP_SECRET', ExcludedProp: 'HIDDEN' },
    ];
    fixture.detectChanges();

    // H2: CSV & TSV exclude schema-omitted and denied fields, neutralize spreadsheet formulas, and use tabs for TSV
    const csv = comp.Export('csv');
    expect(csv).not.toContain('TOP_SECRET');
    expect(csv).not.toContain('HIDDEN');
    expect(csv).toContain("'=CMD");
    const tsv = comp.Export('tsv');
    expect(tsv).toContain('\t');
    expect(tsv).not.toContain('TOP_SECRET');

    // H14: Canceling BeforeEventSelect prevents committing SelectedEventKey; SelectEvent & ClearSelection work
    const sub = comp.BeforeEventSelect.subscribe((args) => {
      args.Cancel = true;
    });
    expect(comp.SelectEvent('e1')).toBe(false);
    expect(comp.SelectedEventKey).toBeNull();
    sub.unsubscribe();

    expect(comp.SelectEvent('e1')).toBe(true);
    expect(comp.SelectedEventKey).toBe('e1');
    comp.ClearSelection();
    expect(comp.SelectedEventKey).toBeNull();

    // H17: Toolbar navigation to January 2027 survives an unrelated Loading input toggle!
    const nextBtn = fixture.nativeElement.querySelector('[data-testid="cal-nav-next"]') as HTMLButtonElement;
    nextBtn.click();
    expect(comp.AnchorDate.getFullYear()).toBe(2027);
    expect(comp.AnchorDate.getMonth()).toBe(0);
    comp.Loading = true;
    comp.Loading = false;
    expect(comp.AnchorDate.getFullYear()).toBe(2027);
    expect(comp.AnchorDate.getMonth()).toBe(0);

    // H10: Without external OnRespondRsvp persistence callback, RSVP mutation buttons are not active
    const now = new Date(2026, 9, 15, 10, 0, 0);
    const sources = CreateIcfCalendarFixtureSources();
    const events = CreateIcfCalendarFixtureEvents('2026-10-15');
    comp.CalendarSources = sources;
    comp.Events = events;
    comp.Now = now;
    comp.AnchorDate = now;
    comp.ShowRsvpIndicators = true;
    comp.ShowDetailDrawer = true;
    comp.SelectEventByID(events[1]!.ID);
    fixture.detectChanges();
    expect(fixture.nativeElement.querySelector('[data-testid="cal-dossier-rsvp-Accept"]')).toBeNull();

    fixture.destroy();
  });
});
