import { TestBed } from '@angular/core/testing';
import { describe, expect, it } from 'vitest';
import { GraphDataRendererComponent } from './graph-data-renderer.component';
import { SAMPLE_RENDERER_RECORDS, SAMPLE_RENDERER_SCHEMA } from './renderers-smoke-helper';

describe('GraphDataRendererComponent (DOM)', () => {
  it('mounts and renders Graph view type with dataset schema and records', () => {
    TestBed.configureTestingModule({ imports: [GraphDataRendererComponent] });
    const fixture = TestBed.createComponent(GraphDataRendererComponent);
    fixture.componentInstance.Schema = SAMPLE_RENDERER_SCHEMA;
    fixture.componentInstance.Data = SAMPLE_RENDERER_RECORDS;
    fixture.componentInstance.AriaLabel = 'Projects Graph';
    fixture.detectChanges();

    expect(fixture.componentInstance.ViewTypeName).toBe('Graph');
    expect(fixture.nativeElement.querySelector('mj-graph-view')).not.toBeNull();
  });

  it('handles empty data cleanly without throwing', () => {
    TestBed.configureTestingModule({ imports: [GraphDataRendererComponent] });
    const fixture = TestBed.createComponent(GraphDataRendererComponent);
    fixture.componentInstance.Schema = SAMPLE_RENDERER_SCHEMA;
    fixture.componentInstance.Data = [];
    fixture.detectChanges();

    expect(fixture.componentInstance.Data).toEqual([]);
  });
});
