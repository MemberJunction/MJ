import { TestBed } from '@angular/core/testing';
import { describe, expect, it } from 'vitest';
import { HierarchyDataRendererComponent } from './hierarchy-data-renderer.component';
import { SAMPLE_RENDERER_RECORDS, SAMPLE_RENDERER_SCHEMA } from './renderers-smoke-helper';

describe('HierarchyDataRendererComponent (DOM)', () => {
  it('mounts and renders Hierarchy view type with dataset schema and records', () => {
    TestBed.configureTestingModule({ imports: [HierarchyDataRendererComponent] });
    const fixture = TestBed.createComponent(HierarchyDataRendererComponent);
    fixture.componentInstance.Schema = SAMPLE_RENDERER_SCHEMA;
    fixture.componentInstance.Data = SAMPLE_RENDERER_RECORDS;
    fixture.componentInstance.AriaLabel = 'Projects Hierarchy';
    fixture.detectChanges();

    expect(fixture.componentInstance.ViewTypeName).toBe('Hierarchy');
    expect(fixture.nativeElement.querySelector('mj-hierarchy-canvas')).not.toBeNull();
  });

  it('handles empty data cleanly without throwing', () => {
    TestBed.configureTestingModule({ imports: [HierarchyDataRendererComponent] });
    const fixture = TestBed.createComponent(HierarchyDataRendererComponent);
    fixture.componentInstance.Schema = SAMPLE_RENDERER_SCHEMA;
    fixture.componentInstance.Data = [];
    fixture.detectChanges();

    expect(fixture.componentInstance.Data).toEqual([]);
  });
});
