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

describe('MJCalendarComponent (Zone.js L1 Containment)', () => {
  it('supports drag-drop reschedule and deterministic cleanup under provideZoneChangeDetection()', () => {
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

    const singlePill = fixture.nativeElement.querySelector('[data-event-key="single"]') as HTMLButtonElement;
    const dec10Cell = fixture.nativeElement.querySelector('[role="gridcell"][data-date="2026-12-10"]') as HTMLElement;
    expect(singlePill).not.toBeNull();
    expect(dec10Cell).not.toBeNull();

    singlePill.dispatchEvent(new Event('dragstart', { bubbles: true }));
    dec10Cell.dispatchEvent(new Event('dragover', { bubbles: true, cancelable: true }));
    dec10Cell.dispatchEvent(new Event('drop', { bubbles: true, cancelable: true }));
    fixture.detectChanges();

    expect(comp.Records.find((r) => r['ID'] === 'single')?.['StartDate']).toBe('2026-12-10');

    const ctrl = comp.Controller!;
    fixture.destroy();
    expect(ctrl.IsDestroyed).toBe(true);
  });
});
