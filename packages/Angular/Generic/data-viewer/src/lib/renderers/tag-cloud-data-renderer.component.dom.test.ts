import { TestBed } from '@angular/core/testing';
import { describe, expect, it } from 'vitest';
import { TagCloudDataRendererComponent } from './tag-cloud-data-renderer.component';
import { SAMPLE_RENDERER_RECORDS, SAMPLE_RENDERER_SCHEMA } from './renderers-smoke-helper';

describe('TagCloudDataRendererComponent (DOM)', () => {
  it('mounts and renders TagCloud view type with dataset schema and records', () => {
    TestBed.configureTestingModule({ imports: [TagCloudDataRendererComponent] });
    const fixture = TestBed.createComponent(TagCloudDataRendererComponent);
    fixture.componentInstance.Schema = SAMPLE_RENDERER_SCHEMA;
    fixture.componentInstance.Data = SAMPLE_RENDERER_RECORDS;
    fixture.componentInstance.AriaLabel = 'Projects TagCloud';
    fixture.detectChanges();

    expect(fixture.componentInstance.ViewTypeName).toBe('TagCloud');
    expect(fixture.nativeElement.querySelector('mj-word-cloud')).not.toBeNull();
  });

  it('handles empty data cleanly without throwing', () => {
    TestBed.configureTestingModule({ imports: [TagCloudDataRendererComponent] });
    const fixture = TestBed.createComponent(TagCloudDataRendererComponent);
    fixture.componentInstance.Schema = SAMPLE_RENDERER_SCHEMA;
    fixture.componentInstance.Data = [];
    fixture.detectChanges();

    expect(fixture.componentInstance.Data).toEqual([]);
  });
});
