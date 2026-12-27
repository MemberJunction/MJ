import { describe, it, expect } from 'vitest';
import { renderComponentFixture, query, queryAll, text, capture } from '@memberjunction/ng-test-utils';
import type { MJTaskEntity } from '@memberjunction/core-entities';
import { TaskComponent } from './task.component';

function makeTask(partial: Partial<MJTaskEntity> & { ID: string; Name: string }): MJTaskEntity {
  return {
    Status: 'In Progress',
    PercentComplete: 40,
    StartedAt: new Date(2026, 5, 1),
    DueAt: new Date(2026, 5, 6),
    ParentID: null,
    User: 'Ada Lovelace',
    ...partial,
  } as unknown as MJTaskEntity;
}

describe('TaskComponent (DOM)', () => {
  it('renders the header with title and description when showHeader is true', () => {
    const f = renderComponentFixture(TaskComponent, {
      inputs: { tasks: [], title: 'My Work', description: 'Things to do' },
    });
    expect(query(f, '.task-header')).not.toBeNull();
    expect(text(f, '.task-title')).toBe('My Work');
    expect(text(f, '.task-description')).toBe('Things to do');
  });

  it('hides the header entirely when showHeader is false', () => {
    const f = renderComponentFixture(TaskComponent, {
      inputs: { tasks: [], showHeader: false, title: 'Hidden' },
    });
    expect(query(f, '.task-header')).toBeNull();
    expect(query(f, '.task-title')).toBeNull();
  });

  it('omits the title element when no title is provided', () => {
    const f = renderComponentFixture(TaskComponent, { inputs: { tasks: [] } });
    expect(query(f, '.task-header')).not.toBeNull();
    expect(query(f, '.task-title')).toBeNull();
  });

  it('renders the view toggle by default and marks the List button active in simple mode', () => {
    const f = renderComponentFixture(TaskComponent, { inputs: { tasks: [] } });
    const buttons = queryAll(f, '.toggle-btn');
    expect(buttons.length).toBe(2);
    const [ganttBtn, listBtn] = buttons;
    expect(listBtn.classList.contains('active')).toBe(true);
    expect(ganttBtn.classList.contains('active')).toBe(false);
  });

  it('hides the view toggle when showViewToggle is false', () => {
    const f = renderComponentFixture(TaskComponent, { inputs: { tasks: [], showViewToggle: false } });
    expect(query(f, '.view-toggle')).toBeNull();
  });

  it('renders the simple viewer in the default simple mode', () => {
    const f = renderComponentFixture(TaskComponent, { inputs: { tasks: [] } });
    expect(query(f, 'mj-simple-task-viewer')).not.toBeNull();
    expect(query(f, 'mj-gantt-task-viewer')).toBeNull();
  });

  it('switches to pure MJ <mj-gantt-chart> without dhtmlx when clicking Gantt toggle', () => {
    const task = makeTask({ ID: 't-1', Name: 'Ship Pure Gantt' });
    const f = renderComponentFixture(TaskComponent, {
      inputs: { Tasks: [task] },
    });
    const changed = capture(f.componentInstance.ViewModeChanged);

    const ganttBtn = queryAll(f, '.toggle-btn')[0] as HTMLButtonElement;
    ganttBtn.click();
    f.detectChanges();

    expect(changed).toEqual(['gantt']);
    expect(query(f, 'mj-gantt-task-viewer')).not.toBeNull();
    expect(query(f, 'mj-gantt-chart')).not.toBeNull();
    expect(query(f, '[data-testid="mj-gantt-svg"]')).not.toBeNull();
    expect(text(f, '[data-testid="mj-gantt-treegrid"]')).toContain('Ship Pure Gantt');
  });

  it('emits viewModeChanged when the List toggle is clicked', () => {
    const f = renderComponentFixture(TaskComponent, { inputs: { tasks: [] } });
    const changed = capture(f.componentInstance.viewModeChanged);

    const listBtn = queryAll(f, '.toggle-btn')[1] as HTMLButtonElement;
    listBtn.click();
    f.detectChanges();

    expect(changed).toHaveLength(1);
    expect(changed[0]).toBe('simple');
    expect(query(f, 'mj-gantt-task-viewer')).toBeNull();
  });
});
