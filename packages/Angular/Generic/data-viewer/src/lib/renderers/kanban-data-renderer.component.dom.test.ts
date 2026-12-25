import { TestBed } from '@angular/core/testing';
import { describe, expect, it } from 'vitest';
import { KanbanDataRendererComponent } from './kanban-data-renderer.component';
import { SAMPLE_RENDERER_RECORDS, SAMPLE_RENDERER_SCHEMA } from './renderers-smoke-helper';

describe('KanbanDataRendererComponent (DOM)', () => {
  it('mounts and renders Kanban view type with dataset schema and records', () => {
    TestBed.configureTestingModule({ imports: [KanbanDataRendererComponent] });
    const fixture = TestBed.createComponent(KanbanDataRendererComponent);
    fixture.componentInstance.Schema = SAMPLE_RENDERER_SCHEMA;
    fixture.componentInstance.Data = SAMPLE_RENDERER_RECORDS;
    fixture.componentInstance.AriaLabel = 'Projects Kanban';
    fixture.detectChanges();

    expect(fixture.componentInstance.ViewTypeName).toBe('Kanban');
    expect(fixture.nativeElement.querySelector('mj-kanban-board')).not.toBeNull();
  });

  it('handles empty data cleanly without throwing', () => {
    TestBed.configureTestingModule({ imports: [KanbanDataRendererComponent] });
    const fixture = TestBed.createComponent(KanbanDataRendererComponent);
    fixture.componentInstance.Schema = SAMPLE_RENDERER_SCHEMA;
    fixture.componentInstance.Data = [];
    fixture.detectChanges();

    expect(fixture.componentInstance.Data).toEqual([]);
  });
});
