import { TestBed } from '@angular/core/testing';
import type { PivotViewConfigSpec } from '@memberjunction/display-core';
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

  it('passes embedded pivot settings through smart defaults to the shared controller', () => {
    const fixture = TestBed.createComponent(PivotDataRendererComponent);
    const config: PivotViewConfigSpec = {
      rowFields: ['Status'], values: [{ field: 'Budget', op: 'sum' }],
      hideEmptyRows: true, hideToolbarTitle: true,
    };
    fixture.componentRef.setInput('Schema', SAMPLE_RENDERER_SCHEMA);
    fixture.componentRef.setInput('Data', SAMPLE_RENDERER_RECORDS);
    fixture.componentRef.setInput('Config', config);
    fixture.detectChanges();

    expect(fixture.componentInstance.PivotWidget?.Controller?.Config).toMatchObject({
      hideEmptyRows: true, hideToolbarTitle: true,
    });
    const host: HTMLElement = fixture.nativeElement;
    expect(host.querySelector('.mj-pivot-title')).toBeNull();
    expect(host.querySelector('.mj-pivot-toolbar')).not.toBeNull();
  });
});
