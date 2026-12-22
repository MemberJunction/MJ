import { describe, it, expect, vi } from 'vitest';
import { TestBed } from '@angular/core/testing';
import { MJCancellableEventArgs, type DisplayRecord, type IDatasetSchema } from '@memberjunction/display-core';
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

function makeRecords(): DisplayRecord[] {
  return [
    { ID: 'e1', Title: 'Kickoff', StartDate: '2026-12-08', EndDate: '2026-12-10', Category: 'Meeting' },
    { ID: 'e2', Title: 'Launch', StartDate: '2026-12-08', EndDate: '2026-12-08', Category: 'Milestone' },
    { ID: 'e3', Title: 'Retro', StartDate: '2026-12-08', EndDate: '2026-12-08', Category: 'Meeting' },
    { ID: 'e4', Title: 'Overflow Item', StartDate: '2026-12-08', EndDate: '2026-12-08', Category: 'Meeting' },
  ];
}

function createCalendar() {
  const fixture = TestBed.createComponent(MJCalendarComponent);
  const comp = fixture.componentInstance;
  comp.Schema = SCHEMA;
  comp.StartField = 'StartDate';
  comp.EndField = 'EndDate';
  comp.TitleField = 'Title';
  comp.ColorByField = 'Category';
  comp.AnchorDate = new Date(2026, 11, 1);
  comp.Records = makeRecords();
  comp.EnableQuickCreate = true;
  fixture.detectChanges();
  return { fixture, comp };
}

describe('MJCalendarComponent (L1A)', () => {
  it('renders month span bars, legend chips, and +N more overflow dialog', () => {
    const { fixture } = createCalendar();
    const pills = fixture.nativeElement.querySelectorAll('[data-testid="cal-event-pill"]');
    expect(pills.length).toBe(3);

    const legend = fixture.nativeElement.querySelector('[data-testid="cal-color-legend"]') as HTMLElement;
    expect(legend.textContent).toContain('Meeting');
    expect(legend.textContent).toContain('Milestone');

    const overflowBtn = fixture.nativeElement.querySelector('[data-testid="cal-overflow-btn"]') as HTMLButtonElement;
    expect(overflowBtn.textContent).toContain('+1 more');
    overflowBtn.click();
    fixture.detectChanges();
    expect(fixture.nativeElement.querySelector('[data-testid="cal-overflow-dialog"]')).not.toBeNull();
  });

  it('moves and resizes events via keyboard equivalents and honors Before* cancellation', () => {
    const { fixture, comp } = createCalendar();
    const pill = fixture.nativeElement.querySelector('[data-event-key="e1"]') as HTMLButtonElement;

    pill.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', altKey: true, bubbles: true }));
    fixture.detectChanges();
    expect(comp.Records.find((r) => r['ID'] === 'e1')?.['StartDate']).toBe('2026-12-09');
    expect(comp.Records.find((r) => r['ID'] === 'e1')?.['EndDate']).toBe('2026-12-11');

    const cancelMove = comp.BeforeEventMove.subscribe((args: BeforeCalendarEventMoveEventArgs) => {
      expect(args).toBeInstanceOf(MJCancellableEventArgs);
      args.Cancel = true;
    });
    expect(comp.MoveEventByDays('e1', 2)).toBe(false);
    expect(comp.Records.find((r) => r['ID'] === 'e1')?.['StartDate']).toBe('2026-12-09');
    cancelMove.unsubscribe();

    const updatedPill = fixture.nativeElement.querySelector('[data-event-key="e1"]') as HTMLButtonElement;
    updatedPill.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', shiftKey: true, bubbles: true }));
    fixture.detectChanges();
    expect(comp.Records.find((r) => r['ID'] === 'e1')?.['EndDate']).toBe('2026-12-12');

    comp.BeforeEventResize.subscribe((args: BeforeCalendarEventResizeEventArgs) => {
      args.Cancel = true;
    });
    expect(comp.ResizeEventByDays('e1', -1)).toBe(false);
    expect(comp.Records.find((r) => r['ID'] === 'e1')?.['EndDate']).toBe('2026-12-12');
  });

  it('switches to agenda mode and honors BeforeModeChange / BeforeQuickCreate cancellation', () => {
    const { fixture, comp } = createCalendar();
    expect(comp.SetMode('agenda')).toBe(true);
    fixture.detectChanges();
    expect(fixture.nativeElement.querySelector('[data-testid="cal-agenda-list"]')).not.toBeNull();

    comp.BeforeModeChange.subscribe((args: BeforeCalendarModeChangeEventArgs) => {
      args.Cancel = true;
    });
    expect(comp.SetMode('week')).toBe(false);
    expect(comp.Mode).toBe('agenda');

    const afterCreate = vi.fn();
    comp.AfterQuickCreate.subscribe(afterCreate);
    comp.BeforeQuickCreate.subscribe((args: BeforeCalendarQuickCreateEventArgs) => {
      args.Cancel = true;
    });
    comp.OnQuickCreateClick(new MouseEvent('click'), new Date(2026, 11, 15));
    expect(afterCreate).not.toHaveBeenCalled();
  });
});
