import { TestBed } from '@angular/core/testing';
import { describe, expect, it } from 'vitest';
import { TimelineDataRendererComponent } from './timeline-data-renderer.component';
import { SAMPLE_RENDERER_RECORDS, SAMPLE_RENDERER_SCHEMA } from './renderers-smoke-helper';

describe('TimelineDataRendererComponent (DOM)', () => {
  it('mounts and renders Timeline view type with dataset schema and records', () => {
    TestBed.configureTestingModule({ imports: [TimelineDataRendererComponent] });
    const fixture = TestBed.createComponent(TimelineDataRendererComponent);
    fixture.componentInstance.Schema = SAMPLE_RENDERER_SCHEMA;
    fixture.componentInstance.Data = SAMPLE_RENDERER_RECORDS;
    fixture.componentInstance.AriaLabel = 'Projects Timeline';
    fixture.detectChanges();

    expect(fixture.componentInstance.ViewTypeName).toBe('Timeline');
    expect(fixture.nativeElement.querySelector('mj-timeline')).not.toBeNull();
  });

  it('handles empty data cleanly without throwing', () => {
    TestBed.configureTestingModule({ imports: [TimelineDataRendererComponent] });
    const fixture = TestBed.createComponent(TimelineDataRendererComponent);
    fixture.componentInstance.Schema = SAMPLE_RENDERER_SCHEMA;
    fixture.componentInstance.Data = [];
    fixture.detectChanges();

    expect(fixture.componentInstance.Data).toEqual([]);
  });
});
