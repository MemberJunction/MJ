import { TestBed } from '@angular/core/testing';
import { describe, expect, it } from 'vitest';
import { PivotDataRendererComponent } from './pivot-data-renderer.component';
import { SAMPLE_RENDERER_RECORDS, SAMPLE_RENDERER_SCHEMA } from './renderers-smoke-helper';

describe('PivotDataRendererComponent (DOM)', () => {
  it('mounts and renders Pivot view type with dataset schema and records', () => {
    TestBed.configureTestingModule({ imports: [PivotDataRendererComponent] });
    const fixture = TestBed.createComponent(PivotDataRendererComponent);
    fixture.componentInstance.Schema = SAMPLE_RENDERER_SCHEMA;
    fixture.componentInstance.Data = SAMPLE_RENDERER_RECORDS;
    fixture.componentInstance.AriaLabel = 'Projects Pivot';
    fixture.detectChanges();

    expect(fixture.componentInstance.ViewTypeName).toBe('Pivot');
    expect(fixture.nativeElement.querySelector('mj-pivot')).not.toBeNull();
  });

  it('handles empty data cleanly without throwing', () => {
    TestBed.configureTestingModule({ imports: [PivotDataRendererComponent] });
    const fixture = TestBed.createComponent(PivotDataRendererComponent);
    fixture.componentInstance.Schema = SAMPLE_RENDERER_SCHEMA;
    fixture.componentInstance.Data = [];
    fixture.detectChanges();

    expect(fixture.componentInstance.Data).toEqual([]);
  });
});
