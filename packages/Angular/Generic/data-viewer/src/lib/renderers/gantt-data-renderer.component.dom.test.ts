import { TestBed } from '@angular/core/testing';
import { describe, expect, it } from 'vitest';
import { GanttDataRendererComponent } from './gantt-data-renderer.component';
import { SAMPLE_RENDERER_RECORDS, SAMPLE_RENDERER_SCHEMA } from './renderers-smoke-helper';

describe('GanttDataRendererComponent (DOM)', () => {
  it('mounts and renders Gantt view type with dataset schema and records', () => {
    TestBed.configureTestingModule({ imports: [GanttDataRendererComponent] });
    const fixture = TestBed.createComponent(GanttDataRendererComponent);
    fixture.componentInstance.Schema = SAMPLE_RENDERER_SCHEMA;
    fixture.componentInstance.Data = SAMPLE_RENDERER_RECORDS;
    fixture.componentInstance.AriaLabel = 'Projects Gantt';
    fixture.detectChanges();

    expect(fixture.componentInstance.ViewTypeName).toBe('Gantt');
    expect(fixture.nativeElement.querySelector('mj-gantt-chart')).not.toBeNull();
  });

  it('handles empty data cleanly without throwing', () => {
    TestBed.configureTestingModule({ imports: [GanttDataRendererComponent] });
    const fixture = TestBed.createComponent(GanttDataRendererComponent);
    fixture.componentInstance.Schema = SAMPLE_RENDERER_SCHEMA;
    fixture.componentInstance.Data = [];
    fixture.detectChanges();

    expect(fixture.componentInstance.Data).toEqual([]);
  });
});
