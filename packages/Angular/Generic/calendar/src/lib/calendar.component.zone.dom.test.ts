import 'zone.js';
import { describe, it, expect } from 'vitest';
import { provideZoneChangeDetection } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import type { IDatasetSchema } from '@memberjunction/display-core';
import { MJCalendarComponent } from './calendar.component';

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

describe('MJCalendarComponent (Zone.js F-19)', () => {
  it('defers .is-dragging to a macrotask under provideZoneChangeDetection() and cancels pending timer on drop, dragend, and ngOnDestroy', async () => {
    TestBed.resetTestingModule();
    TestBed.configureTestingModule({
      providers: [provideZoneChangeDetection()],
    });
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
    const singlePill = fixture.nativeElement.querySelector('[data-event-key="single"]') as HTMLButtonElement;
    const spanPill = fixture.nativeElement.querySelector('[data-event-key="span"]') as HTMLButtonElement;
    const dec10Cell = fixture.nativeElement.querySelector('[role="gridcell"][data-date="2026-12-10"]') as HTMLElement;

    // Immediately after dragstart (even with synchronous CD), .is-dragging must be absent
    singlePill.dispatchEvent(new Event('dragstart', { bubbles: true }));
    expect(root.classList.contains('is-dragging')).toBe(false);
    expect(getComputedStyle(spanPill).pointerEvents).toBe('auto');
    fixture.detectChanges();
    expect(root.classList.contains('is-dragging')).toBe(false);
    expect(getComputedStyle(spanPill).pointerEvents).toBe('auto');

    // After a macrotask tick, .is-dragging is applied
    await new Promise((resolve) => setTimeout(resolve, 0));
    fixture.detectChanges();
    expect(comp.IsDragging).toBe(true);
    expect(root.classList.contains('is-dragging')).toBe(true);
    expect(getComputedStyle(spanPill).pointerEvents).toBe('none');

    // Drop clears .is-dragging and restores pointer-events
    dec10Cell.dispatchEvent(new Event('drop', { bubbles: true, cancelable: true }));
    fixture.detectChanges();
    expect(root.classList.contains('is-dragging')).toBe(false);
    expect(getComputedStyle(spanPill).pointerEvents).toBe('auto');
    expect(comp.Records.find((r) => r['ID'] === 'single')?.['StartDate']).toBe('2026-12-10');

    // dragend before timer fires cancels pending timer
    const movedPill = fixture.nativeElement.querySelector('[data-event-key="single"]') as HTMLButtonElement;
    movedPill.dispatchEvent(new Event('dragstart', { bubbles: true }));
    expect(root.classList.contains('is-dragging')).toBe(false);
    movedPill.dispatchEvent(new Event('dragend', { bubbles: true }));
    await new Promise((resolve) => setTimeout(resolve, 0));
    fixture.detectChanges();
    expect(comp.IsDragging).toBe(false);
    expect(root.classList.contains('is-dragging')).toBe(false);

    // drop before timer fires cancels pending timer
    const pillBeforeDrop = fixture.nativeElement.querySelector('[data-event-key="single"]') as HTMLButtonElement;
    const dec11Cell = fixture.nativeElement.querySelector('[role="gridcell"][data-date="2026-12-11"]') as HTMLElement;
    pillBeforeDrop.dispatchEvent(new Event('dragstart', { bubbles: true }));
    expect(root.classList.contains('is-dragging')).toBe(false);
    dec11Cell.dispatchEvent(new Event('drop', { bubbles: true, cancelable: true }));
    await new Promise((resolve) => setTimeout(resolve, 0));
    fixture.detectChanges();
    expect(comp.IsDragging).toBe(false);
    expect(root.classList.contains('is-dragging')).toBe(false);

    // ngOnDestroy before timer fires cancels pending timer
    const pillBeforeDestroy = fixture.nativeElement.querySelector('[data-event-key="single"]') as HTMLButtonElement;
    pillBeforeDestroy.dispatchEvent(new Event('dragstart', { bubbles: true }));
    expect(comp.IsDragging).toBe(false);
    fixture.destroy();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(comp.IsDragging).toBe(false);
  });
});
