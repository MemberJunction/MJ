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

  it('F-9: parses date-only AnchorDate strings in local time across GetState/ApplyState round-trips', () => {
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
    expect(comp.Title).toContain('December 2026');
  });

  it('F-10: restores focus to the moved/resized event pill so consecutive keypresses work', () => {
    const { fixture, comp } = createCalendar();
    const pill = fixture.nativeElement.querySelector('[data-event-key="e1"]') as HTMLButtonElement;
    pill.focus();
    expect(document.activeElement).toBe(pill);

    // First keyboard move
    pill.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', altKey: true, bubbles: true }));
    expect(comp.Records.find((r) => r['ID'] === 'e1')?.['StartDate']).toBe('2026-12-09');
    expect((document.activeElement as HTMLElement | null)?.getAttribute('data-event-key')).toBe('e1');

    // Second consecutive keyboard move sent to document.activeElement
    (document.activeElement as HTMLElement).dispatchEvent(
      new KeyboardEvent('keydown', { key: 'ArrowRight', altKey: true, bubbles: true }),
    );
    expect(comp.Records.find((r) => r['ID'] === 'e1')?.['StartDate']).toBe('2026-12-10');
    expect((document.activeElement as HTMLElement | null)?.getAttribute('data-event-key')).toBe('e1');

    // Resize preserves focus as well
    (document.activeElement as HTMLElement).dispatchEvent(
      new KeyboardEvent('keydown', { key: 'ArrowRight', shiftKey: true, bubbles: true }),
    );
    expect(comp.Records.find((r) => r['ID'] === 'e1')?.['EndDate']).toBe('2026-12-13');
    expect((document.activeElement as HTMLElement | null)?.getAttribute('data-event-key')).toBe('e1');
  });

  it('F-12: uses valid ARIA grid semantics with roving tabindex and arrow-key navigation in month and week views', () => {
    const { fixture, comp } = createCalendar();
    const monthGrid = fixture.nativeElement.querySelector('[role="grid"]') as HTMLElement;
    expect(monthGrid).not.toBeNull();

    // Every event pill sits inside a role="gridcell", never directly under role="row"
    const weekRows = Array.from(monthGrid.querySelectorAll('[data-testid="cal-week-row"]')) as HTMLElement[];
    expect(weekRows.length).toBeGreaterThan(0);
    for (const row of weekRows) {
      const directChildren = Array.from(row.children);
      expect(directChildren.every((el) => el.getAttribute('role') === 'gridcell')).toBe(true);
    }
    const pills = Array.from(monthGrid.querySelectorAll('[data-testid="cal-event-pill"]')) as HTMLElement[];
    expect(pills.every((p) => p.closest('[role="gridcell"]') !== null)).toBe(true);

    // Exactly one gridcell has tabindex="0"
    const monthCells = Array.from(monthGrid.querySelectorAll('[role="gridcell"]')) as HTMLElement[];
    const tabbableMonth = monthCells.filter((c) => c.getAttribute('tabindex') === '0');
    expect(tabbableMonth).toHaveLength(1);
    expect(tabbableMonth[0]?.getAttribute('data-date')).toBe('2026-12-01');

    // Arrow navigation moves focus and roving tabindex
    tabbableMonth[0]!.focus();
    tabbableMonth[0]!.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
    expect((document.activeElement as HTMLElement | null)?.getAttribute('data-date')).toBe('2026-12-02');
    expect(monthGrid.querySelectorAll('[role="gridcell"][tabindex="0"]')).toHaveLength(1);

    (document.activeElement as HTMLElement).dispatchEvent(
      new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }),
    );
    expect((document.activeElement as HTMLElement | null)?.getAttribute('data-date')).toBe('2026-12-09');

    // Week view wraps gridcells inside role="row" and supports roving tabindex
    expect(comp.SetMode('week')).toBe(true);
    fixture.detectChanges();
    const weekGrid = fixture.nativeElement.querySelector('[data-testid="cal-day-week-grid"]') as HTMLElement;
    const weekCells = Array.from(weekGrid.querySelectorAll('[role="gridcell"]')) as HTMLElement[];
    expect(weekCells.length).toBe(7);
    expect(weekCells.every((c) => c.parentElement?.getAttribute('role') === 'row')).toBe(true);
    expect(weekGrid.querySelectorAll('[role="gridcell"][tabindex="0"]')).toHaveLength(1);
    const activeWeekCell = weekGrid.querySelector('[role="gridcell"][tabindex="0"]') as HTMLElement;
    const startDate = activeWeekCell.getAttribute('data-date');
    activeWeekCell.focus();
    activeWeekCell.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
    expect((document.activeElement as HTMLElement | null)?.getAttribute('data-date')).not.toBe(startDate);
    expect(weekGrid.querySelectorAll('[role="gridcell"][tabindex="0"]')).toHaveLength(1);
  });

  it('F-19: makes multi-day span pills pointer-events: none during drag so drops on later days hit the hovered day cell', async () => {
    const fixture = TestBed.createComponent(MJCalendarComponent);
    const comp = fixture.componentInstance;
    comp.Schema = SCHEMA;
    comp.StartField = 'StartDate';
    comp.EndField = 'EndDate';
    comp.TitleField = 'Title';
    comp.AnchorDate = new Date(2026, 11, 1);
    comp.Records = [
      { ID: 'span', Title: 'Multi-Day Conference', StartDate: '2026-12-08', EndDate: '2026-12-10', Category: 'Meeting' },
      { ID: 'single', Title: 'Task', StartDate: '2026-12-12', EndDate: '2026-12-12', Category: 'Milestone' },
    ];
    fixture.detectChanges();

    const root = fixture.nativeElement.querySelector('[data-testid="mj-calendar"]') as HTMLElement;
    const spanPill = fixture.nativeElement.querySelector('[data-event-key="span"]') as HTMLButtonElement;
    const singlePill = fixture.nativeElement.querySelector('[data-event-key="single"]') as HTMLButtonElement;
    const dec10Cell = fixture.nativeElement.querySelector('[role="gridcell"][data-date="2026-12-10"]') as HTMLElement;

    expect(root.classList.contains('is-dragging')).toBe(false);
    expect(getComputedStyle(spanPill).pointerEvents).toBe('auto');

    // Start dragging `single` over the later-day portion (Dec 10) of `span`
    singlePill.dispatchEvent(new Event('dragstart', { bubbles: true }));
    fixture.detectChanges();
    expect(root.classList.contains('is-dragging')).toBe(false);
    expect(getComputedStyle(spanPill).pointerEvents).toBe('auto');

    await new Promise((resolve) => setTimeout(resolve, 0));
    fixture.detectChanges();
    expect(root.classList.contains('is-dragging')).toBe(true);
    expect(getComputedStyle(spanPill).pointerEvents).toBe('none');

    // With span pill transparent to pointer hit-testing, the drop lands on Dec 10 cell (not Dec 8)
    dec10Cell.dispatchEvent(new Event('dragover', { bubbles: true, cancelable: true }));
    fixture.detectChanges();
    expect(dec10Cell.classList.contains('is-drop-target')).toBe(true);

    dec10Cell.dispatchEvent(new Event('drop', { bubbles: true, cancelable: true }));
    fixture.detectChanges();

    expect(comp.Records.find((r) => r['ID'] === 'single')?.['StartDate']).toBe('2026-12-10');
    expect(root.classList.contains('is-dragging')).toBe(false);
    expect(getComputedStyle(spanPill).pointerEvents).toBe('auto');

    // Canceled drag (dragend without drop) also restores pointer-events
    const updatedSingle = fixture.nativeElement.querySelector('[data-event-key="single"]') as HTMLButtonElement;
    const updatedSpan = fixture.nativeElement.querySelector('[data-event-key="span"]') as HTMLButtonElement;
    updatedSingle.dispatchEvent(new Event('dragstart', { bubbles: true }));
    fixture.detectChanges();
    expect(root.classList.contains('is-dragging')).toBe(false);

    await new Promise((resolve) => setTimeout(resolve, 0));
    fixture.detectChanges();
    expect(root.classList.contains('is-dragging')).toBe(true);
    expect(getComputedStyle(updatedSpan).pointerEvents).toBe('none');

    updatedSingle.dispatchEvent(new Event('dragend', { bubbles: true }));
    fixture.detectChanges();
    expect(root.classList.contains('is-dragging')).toBe(false);
    expect(getComputedStyle(updatedSpan).pointerEvents).toBe('auto');
  });
});
