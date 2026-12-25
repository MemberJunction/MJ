import { TestBed } from '@angular/core/testing';
import { describe, expect, it } from 'vitest';
import { ClusterDataRendererComponent } from './cluster-data-renderer.component';
import { SAMPLE_RENDERER_RECORDS, SAMPLE_RENDERER_SCHEMA } from './renderers-smoke-helper';

describe('ClusterDataRendererComponent (DOM)', () => {
  it('mounts and renders Cluster view type with dataset schema and records', () => {
    TestBed.configureTestingModule({ imports: [ClusterDataRendererComponent] });
    const fixture = TestBed.createComponent(ClusterDataRendererComponent);
    fixture.componentInstance.Schema = SAMPLE_RENDERER_SCHEMA;
    fixture.componentInstance.Data = SAMPLE_RENDERER_RECORDS;
    fixture.componentInstance.AriaLabel = 'Projects Cluster';
    fixture.detectChanges();

    expect(fixture.componentInstance.ViewTypeName).toBe('Cluster');
    expect(fixture.nativeElement.querySelector('mj-cluster-scatter-canvas')).not.toBeNull();
  });

  it('handles empty data cleanly without throwing', () => {
    TestBed.configureTestingModule({ imports: [ClusterDataRendererComponent] });
    const fixture = TestBed.createComponent(ClusterDataRendererComponent);
    fixture.componentInstance.Schema = SAMPLE_RENDERER_SCHEMA;
    fixture.componentInstance.Data = [];
    fixture.detectChanges();

    expect(fixture.componentInstance.Data).toEqual([]);
  });
});
