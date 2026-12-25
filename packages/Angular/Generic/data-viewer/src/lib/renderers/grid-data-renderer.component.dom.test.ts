import { TestBed } from '@angular/core/testing';
import { describe, expect, it } from 'vitest';
import { GridDataRendererComponent } from './grid-data-renderer.component';
import { SAMPLE_RENDERER_RECORDS, SAMPLE_RENDERER_SCHEMA } from './renderers-smoke-helper';

describe('GridDataRendererComponent (DOM)', () => {
  it('mounts and renders Grid view type with dataset schema and records', () => {
    TestBed.configureTestingModule({ imports: [GridDataRendererComponent] });
    const fixture = TestBed.createComponent(GridDataRendererComponent);
    fixture.componentInstance.Schema = SAMPLE_RENDERER_SCHEMA;
    fixture.componentInstance.Data = SAMPLE_RENDERER_RECORDS;
    fixture.componentInstance.AriaLabel = 'Projects Grid';
    fixture.detectChanges();

    expect(fixture.componentInstance.ViewTypeName).toBe('Grid');
    expect(fixture.nativeElement.querySelector('mj-data-grid')).not.toBeNull();
  });

  it('handles empty data cleanly without throwing', () => {
    TestBed.configureTestingModule({ imports: [GridDataRendererComponent] });
    const fixture = TestBed.createComponent(GridDataRendererComponent);
    fixture.componentInstance.Schema = SAMPLE_RENDERER_SCHEMA;
    fixture.componentInstance.Data = [];
    fixture.detectChanges();

    expect(fixture.componentInstance.Data).toEqual([]);
  });
});
