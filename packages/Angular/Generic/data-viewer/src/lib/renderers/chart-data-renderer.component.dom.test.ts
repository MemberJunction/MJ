import { TestBed } from '@angular/core/testing';
import { describe, expect, it } from 'vitest';
import { ChartDataRendererComponent } from './chart-data-renderer.component';
import { SAMPLE_RENDERER_RECORDS, SAMPLE_RENDERER_SCHEMA } from './renderers-smoke-helper';

describe('ChartDataRendererComponent (DOM)', () => {
  it('mounts and renders Chart view type with dataset schema and records', () => {
    TestBed.configureTestingModule({ imports: [ChartDataRendererComponent] });
    const fixture = TestBed.createComponent(ChartDataRendererComponent);
    fixture.componentInstance.Schema = SAMPLE_RENDERER_SCHEMA;
    fixture.componentInstance.Data = SAMPLE_RENDERER_RECORDS;
    fixture.componentInstance.AriaLabel = 'Projects Chart';
    fixture.detectChanges();

    expect(fixture.componentInstance.ViewTypeName).toBe('Chart');
    expect(fixture.nativeElement.querySelector('mj-bar-chart, mj-donut-chart, mj-area-chart, mj-combo-chart, mj-scatter-chart, .mj-chart-empty')).not.toBeNull();
  });

  it('handles empty data cleanly without throwing', () => {
    TestBed.configureTestingModule({ imports: [ChartDataRendererComponent] });
    const fixture = TestBed.createComponent(ChartDataRendererComponent);
    fixture.componentInstance.Schema = SAMPLE_RENDERER_SCHEMA;
    fixture.componentInstance.Data = [];
    fixture.detectChanges();

    expect(fixture.componentInstance.Data).toEqual([]);
  });
});
