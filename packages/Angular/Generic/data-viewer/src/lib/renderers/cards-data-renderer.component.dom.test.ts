import { TestBed } from '@angular/core/testing';
import { describe, expect, it } from 'vitest';
import { CardsDataRendererComponent } from './cards-data-renderer.component';
import { SAMPLE_RENDERER_RECORDS, SAMPLE_RENDERER_SCHEMA } from './renderers-smoke-helper';

describe('CardsDataRendererComponent (DOM)', () => {
  it('mounts and renders Cards view type with dataset schema and records', () => {
    TestBed.configureTestingModule({ imports: [CardsDataRendererComponent] });
    const fixture = TestBed.createComponent(CardsDataRendererComponent);
    fixture.componentInstance.Schema = SAMPLE_RENDERER_SCHEMA;
    fixture.componentInstance.Data = SAMPLE_RENDERER_RECORDS;
    fixture.componentInstance.AriaLabel = 'Projects Cards';
    fixture.detectChanges();

    expect(fixture.componentInstance.ViewTypeName).toBe('Cards');
    expect(fixture.nativeElement.querySelector('mj-card-gallery')).not.toBeNull();
  });

  it('handles empty data cleanly without throwing', () => {
    TestBed.configureTestingModule({ imports: [CardsDataRendererComponent] });
    const fixture = TestBed.createComponent(CardsDataRendererComponent);
    fixture.componentInstance.Schema = SAMPLE_RENDERER_SCHEMA;
    fixture.componentInstance.Data = [];
    fixture.detectChanges();

    expect(fixture.componentInstance.Data).toEqual([]);
  });
});
