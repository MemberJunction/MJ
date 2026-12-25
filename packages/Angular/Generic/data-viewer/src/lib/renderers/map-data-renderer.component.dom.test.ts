import { TestBed } from '@angular/core/testing';
import { describe, expect, it } from 'vitest';
import { MapDataRendererComponent } from './map-data-renderer.component';
import { SAMPLE_RENDERER_RECORDS, SAMPLE_RENDERER_SCHEMA } from './renderers-smoke-helper';

describe('MapDataRendererComponent (DOM)', () => {
  it('mounts and renders Map view type with dataset schema and records', () => {
    TestBed.configureTestingModule({ imports: [MapDataRendererComponent] });
    const fixture = TestBed.createComponent(MapDataRendererComponent);
    fixture.componentInstance.Schema = SAMPLE_RENDERER_SCHEMA;
    fixture.componentInstance.Data = SAMPLE_RENDERER_RECORDS;
    fixture.componentInstance.AriaLabel = 'Projects Map';
    fixture.detectChanges();

    expect(fixture.componentInstance.ViewTypeName).toBe('Map');
    expect(fixture.nativeElement.querySelector('mj-map')).not.toBeNull();
  });

  it('handles empty data cleanly without throwing', () => {
    TestBed.configureTestingModule({ imports: [MapDataRendererComponent] });
    const fixture = TestBed.createComponent(MapDataRendererComponent);
    fixture.componentInstance.Schema = SAMPLE_RENDERER_SCHEMA;
    fixture.componentInstance.Data = [];
    fixture.detectChanges();

    expect(fixture.componentInstance.Data).toEqual([]);
  });
});
