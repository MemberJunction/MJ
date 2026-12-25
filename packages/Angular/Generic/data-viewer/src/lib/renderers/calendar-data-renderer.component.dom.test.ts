import { TestBed } from '@angular/core/testing';
import { describe, expect, it } from 'vitest';
import { CalendarDataRendererComponent } from './calendar-data-renderer.component';
import { SAMPLE_RENDERER_RECORDS, SAMPLE_RENDERER_SCHEMA } from './renderers-smoke-helper';

describe('CalendarDataRendererComponent (DOM)', () => {
  it('mounts and renders Calendar view type with dataset schema and records', () => {
    TestBed.configureTestingModule({ imports: [CalendarDataRendererComponent] });
    const fixture = TestBed.createComponent(CalendarDataRendererComponent);
    fixture.componentInstance.Schema = SAMPLE_RENDERER_SCHEMA;
    fixture.componentInstance.Data = SAMPLE_RENDERER_RECORDS;
    fixture.componentInstance.AriaLabel = 'Projects Calendar';
    fixture.detectChanges();

    expect(fixture.componentInstance.ViewTypeName).toBe('Calendar');
    expect(fixture.nativeElement.querySelector('mj-calendar')).not.toBeNull();
  });

  it('handles empty data cleanly without throwing', () => {
    TestBed.configureTestingModule({ imports: [CalendarDataRendererComponent] });
    const fixture = TestBed.createComponent(CalendarDataRendererComponent);
    fixture.componentInstance.Schema = SAMPLE_RENDERER_SCHEMA;
    fixture.componentInstance.Data = [];
    fixture.detectChanges();

    expect(fixture.componentInstance.Data).toEqual([]);
  });
});
