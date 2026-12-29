// @vitest-environment jsdom
import { beforeEach, describe, expect, it } from 'vitest';
import { FlushLiveAnnouncements, GetLastLiveAnnouncement } from '@memberjunction/ui-primitives-core/core';
import type { IDatasetSchema } from '../../types/dataset-schema.js';
import { MJGanttController, MJGridController } from '../index.js';

const GRID_SCHEMA: IDatasetSchema = {
  Name: 'Orders',
  KeyFields: ['ID'],
  TitleField: 'Name',
  Fields: [
    { Name: 'ID', DisplayName: 'ID', DataType: 'string', IsKey: true },
    { Name: 'Name', DisplayName: 'Name', DataType: 'string', SemanticRole: 'title' },
    { Name: 'Status', DisplayName: 'Status', DataType: 'string', SemanticRole: 'status' },
    { Name: 'Amount', DisplayName: 'Amount', DataType: 'number', IsEditable: true },
  ],
};

function makeHost(): HTMLElement {
  const el = document.createElement('div');
  document.body.appendChild(el);
  return el;
}

describe('Cycle 3 Regression Suite (High F-7, F-8, F-11, F-12)', () => {
  beforeEach(() => {
    document.body.innerHTML = '';
  });

  // ── High F-7: Grid cell-level roving navigation coexisting with row expand/collapse ──
  it('High F-7: reaches non-first editable column (Amount) using key events from the focused row only', () => {
    const host = makeHost();
    const grid = new MJGridController({
      Container: host,
      Schema: GRID_SCHEMA,
      Records: [
        { ID: 'r1', Name: 'Alpha', Status: 'Open', Amount: 100 },
        { ID: 'r2', Name: 'Beta', Status: 'Closed', Amount: 200 },
      ],
      RowExpandable: true,
      Config: { enableInlineEdit: true, allowCellFocus: true },
    });

    const row1 = host.querySelector('tr[data-row-key="r1"]') as HTMLElement;
    row1.focus();
    expect(document.activeElement).toBe(row1);
    expect(row1.getAttribute('tabindex')).toBe('0');

    // First ArrowRight on collapsed expandable row expands the detail row and keeps focus on the row
    row1.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
    expect(host.querySelector('[data-mj-detail-for="r1"]')).toBeTruthy();
    expect(document.activeElement?.getAttribute('data-row-key')).toBe('r1');
    expect(document.activeElement?.getAttribute('tabindex')).toBe('0');

    // Next ArrowRight enters cell-level roving navigation on the first cell
    (document.activeElement as HTMLElement).dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
    expect(document.activeElement?.tagName).toBe('TD');
    expect(document.activeElement?.getAttribute('tabindex')).toBe('0');
    expect(host.querySelector('tr[data-row-key="r1"]')?.getAttribute('tabindex')).toBe('-1');

    // Walk right using ONLY key events from activeElement until reaching Amount
    for (let step = 0; step < 6; step++) {
      if (document.activeElement?.getAttribute('data-field') === 'Amount') break;
      (document.activeElement as HTMLElement).dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
    }
    expect(document.activeElement?.getAttribute('data-field')).toBe('Amount');
    expect(document.activeElement?.getAttribute('data-mj-cell-key')).toBe('r1:Amount');
    expect(document.activeElement?.getAttribute('tabindex')).toBe('0');

    // ArrowDown moves vertically to Amount cell on row r2
    (document.activeElement as HTMLElement).dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }));
    expect(document.activeElement?.getAttribute('data-mj-cell-key')).toBe('r2:Amount');
    expect(document.activeElement?.getAttribute('tabindex')).toBe('0');

    // ArrowUp returns to Amount cell on row r1
    (document.activeElement as HTMLElement).dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowUp', bubbles: true }));
    expect(document.activeElement?.getAttribute('data-mj-cell-key')).toBe('r1:Amount');

    // Edit Amount via keyboard F2 + Enter, confirm value updated and focus stays on r1:Amount
    (document.activeElement as HTMLElement).dispatchEvent(new KeyboardEvent('keydown', { key: 'F2', bubbles: true }));
    const editor = host.querySelector('input[data-mj-inline-editor="true"]') as HTMLInputElement;
    expect(editor).toBeTruthy();
    editor.value = '555';
    editor.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    expect(grid.Records.find((r) => r.ID === 'r1')?.Amount).toBe(555);
    expect(document.activeElement?.getAttribute('data-mj-cell-key')).toBe('r1:Amount');
    expect(document.activeElement?.getAttribute('tabindex')).toBe('0');

    // Escape returns focus from cell back to row r1 (and keeps detail row expanded)
    (document.activeElement as HTMLElement).dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    expect(document.activeElement?.getAttribute('data-row-key')).toBe('r1');
    expect(document.activeElement?.getAttribute('tabindex')).toBe('0');
    expect(host.querySelector('td[data-mj-cell-key="r1:Amount"]')?.getAttribute('tabindex')).toBe('-1');
    expect(host.querySelector('[data-mj-detail-for="r1"]')).toBeTruthy();

    // ArrowLeft on expanded row collapses it
    (document.activeElement as HTMLElement).dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true }));
    expect(host.querySelector('[data-mj-detail-for="r1"]')).toBeNull();
    expect(document.activeElement?.getAttribute('data-row-key')).toBe('r1');

    grid.Destroy();
  });

  // ── High F-8: pointer-events="none" on Gantt progress fill & decorative overlays ──
  it('High F-8: sets pointer-events="none" on progress fill (including 100%) and decorative overlays', () => {
    const host = makeHost();
    const gantt = new MJGanttController({
      Container: host,
      Records: [
        {
          ID: 't1',
          Name: 'Complete Task',
          StartDate: '2026-03-02',
          EndDate: '2026-03-06',
          BaselineStartDate: '2026-03-02',
          BaselineEndDate: '2026-03-05',
          ProgressPct: 100,
        },
        {
          ID: 't2',
          Name: 'Target Task',
          StartDate: '2026-03-09',
          EndDate: '2026-03-11',
          ProgressPct: 100,
        },
      ],
      Config: { showBaselines: true, showTodayMarker: true, allowLinkEditing: true },
      Today: new Date(2026, 2, 4),
    });

    const progressRect = host.querySelector('[data-progress-for="t1"]') as SVGElement;
    expect(progressRect).toBeTruthy();
    expect(progressRect.getAttribute('pointer-events')).toBe('none');

    const baselineRect = host.querySelector('[data-baseline-for="t1"]') as SVGElement;
    expect(baselineRect).toBeTruthy();
    expect(baselineRect.getAttribute('pointer-events')).toBe('none');

    const todayLine = host.querySelector('[data-mj-today-marker="true"]') as SVGElement;
    expect(todayLine).toBeTruthy();
    expect(todayLine.getAttribute('pointer-events')).toBe('none');

    const nonworkingRect = host.querySelector('[data-nonworking-day]') as SVGElement;
    expect(nonworkingRect).toBeTruthy();
    expect(nonworkingRect.getAttribute('pointer-events')).toBe('none');

    // Interactive bar itself remains pointer-enabled (no pointer-events="none")
    const bar1 = host.querySelector('[data-gantt-bar-id="t1"]') as SVGElement;
    expect(bar1.getAttribute('pointer-events')).not.toBe('none');

    // Drag-to-link onto a 100% completed task bar still succeeds cleanly
    const linkHandle = host.querySelector('[data-gantt-link-handle="t1"]') as SVGElement;
    const bar2 = host.querySelector('[data-gantt-bar-id="t2"]') as SVGElement;
    linkHandle.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true }));
    bar2.dispatchEvent(new MouseEvent('pointerup', { bubbles: true }));
    expect(gantt.Links.some((l) => l.PredecessorID === 't1' && l.SuccessorID === 't2')).toBe(true);

    gantt.Destroy();
  });

  // ── High F-11: Gate Gantt progress handle & SetTaskProgress + keyboard equivalent ──
  it('High F-11: blocks progress handle and mutations when read-only and supports [ / ] keyboard edit when editable', () => {
    // 1) Read-only when all three edit flags are false
    const roHost = makeHost();
    const roGantt = new MJGanttController({
      Container: roHost,
      Records: [{ ID: 't1', Name: 'Locked Task', StartDate: '2026-03-02', EndDate: '2026-03-06', ProgressPct: 40 }],
      Config: {
        allowDragReschedule: false,
        allowDragResize: false,
        allowLinkEditing: false,
      },
      Today: new Date(2026, 2, 2),
    });

    expect(roHost.querySelector('[data-gantt-progress-handle="t1"]')).toBeNull();
    expect(roGantt.SetTaskProgress('t1', 80)).toBe(false);
    expect(roGantt.Records[0]?.ProgressPct).toBe(40);

    const roRow = roHost.querySelector('tr[data-task-id="t1"]') as HTMLElement;
    expect(roRow.getAttribute('aria-keyshortcuts')).toBeNull();
    roRow.dispatchEvent(new KeyboardEvent('keydown', { key: ']', bubbles: true }));
    expect(roGantt.Records[0]?.ProgressPct).toBe(40);
    FlushLiveAnnouncements(document);
    expect(roHost.querySelector('[aria-live]')).toBeNull();
    expect(GetLastLiveAnnouncement('polite', document)).toContain('read-only');

    const roInstructionsId = roHost.querySelector('table[role="treegrid"]')?.getAttribute('aria-describedby');
    expect(roInstructionsId).toBeTruthy();
    expect(roHost.querySelector(`#${roInstructionsId}`)?.textContent).toContain('read-only');
    roGantt.Destroy();

    // 2) Read-only when schema marks progressField IsEditable: false
    const schemaRoHost = makeHost();
    const schemaRoGantt = new MJGanttController({
      Container: schemaRoHost,
      Schema: {
        Name: 'Tasks',
        KeyFields: ['ID'],
        Fields: [
          { Name: 'ID', DisplayName: 'ID', DataType: 'string', IsKey: true },
          { Name: 'Name', DisplayName: 'Name', DataType: 'string' },
          { Name: 'StartDate', DisplayName: 'Start', DataType: 'date' },
          { Name: 'EndDate', DisplayName: 'End', DataType: 'date' },
          { Name: 'ProgressPct', DisplayName: 'Progress', DataType: 'number', IsEditable: false },
        ],
      },
      Records: [{ ID: 't1', Name: 'ReadOnly Progress', StartDate: '2026-03-02', EndDate: '2026-03-06', ProgressPct: 30 }],
      Config: { allowDragReschedule: true },
    });
    expect(schemaRoHost.querySelector('[data-gantt-progress-handle="t1"]')).toBeNull();
    expect(schemaRoGantt.SetTaskProgress('t1', 75)).toBe(false);
    expect(schemaRoGantt.Records[0]?.ProgressPct).toBe(30);
    schemaRoGantt.Destroy();

    // 3) Read-only when progressField is FLS-denied
    const flsHost = makeHost();
    const flsGantt = new MJGanttController({
      Container: flsHost,
      Records: [{ ID: 't1', Name: 'FLS Task', StartDate: '2026-03-02', EndDate: '2026-03-06', ProgressPct: 25 }],
      DeniedFields: ['ProgressPct'],
      Config: { allowDragReschedule: true },
    });
    expect(flsHost.querySelector('[data-gantt-progress-handle="t1"]')).toBeNull();
    expect(flsGantt.SetTaskProgress('t1', 90)).toBe(false);
    expect(flsGantt.Records[0]?.ProgressPct).toBe(25);
    flsGantt.Destroy();

    // 4) Editable: renders handle, advertises [ / ] in ARIA instructions, mutates via keyboard + announces
    const editHost = makeHost();
    const editGantt = new MJGanttController({
      Container: editHost,
      Records: [{ ID: 't1', Name: 'Editable Task', StartDate: '2026-03-02', EndDate: '2026-03-06', ProgressPct: 40 }],
      Config: { allowDragReschedule: true, allowDragResize: false, allowLinkEditing: false },
      Today: new Date(2026, 2, 2),
    });

    expect(editHost.querySelector('[data-gantt-progress-handle="t1"]')).toBeTruthy();
    const instructionsId = editHost.querySelector('table[role="treegrid"]')?.getAttribute('aria-describedby');
    expect(instructionsId).toBeTruthy();
    const instructionsText = editHost.querySelector(`#${instructionsId}`)?.textContent ?? '';
    expect(instructionsText).toContain('[');
    expect(instructionsText).toContain(']');

    const row = editHost.querySelector('tr[data-task-id="t1"]') as HTMLElement;
    expect(row.getAttribute('aria-keyshortcuts')).toBe('[ ]');
    row.focus();
    row.dispatchEvent(new KeyboardEvent('keydown', { key: ']', bubbles: true }));
    expect(editGantt.Records[0]?.ProgressPct).toBe(45);
    FlushLiveAnnouncements(document);
    expect(editHost.querySelector('[aria-live]')).toBeNull();
    expect(GetLastLiveAnnouncement('polite', document)).toContain('45%');

    const rowAfter = editHost.querySelector('tr[data-task-id="t1"]') as HTMLElement;
    rowAfter.dispatchEvent(new KeyboardEvent('keydown', { key: '[', bubbles: true }));
    expect(editGantt.Records[0]?.ProgressPct).toBe(40);
    FlushLiveAnnouncements(document);
    expect(GetLastLiveAnnouncement('polite', document)).toContain('40%');

    editGantt.Destroy();
  });

  // ── High F-12: Preserve scrollLeft and scrollTop across Refresh / reschedule / collapse ──
  it('High F-12: preserves timeline scrollLeft and viewport scrollTop across Refresh, RescheduleTask, and ToggleTaskCollapse', () => {
    const host = makeHost();
    const gantt = new MJGanttController({
      Container: host,
      Records: [
        { ID: 'phase', Name: 'Phase 1', ParentID: null, StartDate: '2026-03-02', EndDate: '2026-03-13', ProgressPct: 0 },
        { ID: 't1', Name: 'Design', ParentID: 'phase', StartDate: '2026-03-02', EndDate: '2026-03-04', ProgressPct: 50 },
        { ID: 't2', Name: 'Build', ParentID: 'phase', StartDate: '2026-03-05', EndDate: '2026-03-11', ProgressPct: 20 },
      ],
      Today: new Date(2026, 2, 2),
      RowHeightPx: 36,
      ViewportHeightPx: 72,
    });

    const timeline1 = host.querySelector('[data-mj-gantt-timeline="true"]') as HTMLElement;
    const viewport1 = host.querySelector('[data-mj-gantt-viewport="true"]') as HTMLElement;
    timeline1.scrollLeft = 240;
    viewport1.scrollTop = 36;

    // 1) Survives direct Refresh() (even without firing scroll event beforehand)
    gantt.Refresh();
    expect((host.querySelector('[data-mj-gantt-timeline="true"]') as HTMLElement).scrollLeft).toBe(240);
    expect((host.querySelector('[data-mj-gantt-viewport="true"]') as HTMLElement).scrollTop).toBe(36);

    // 2) Survives scroll event + RescheduleTask()
    const timeline2 = host.querySelector('[data-mj-gantt-timeline="true"]') as HTMLElement;
    timeline2.scrollLeft = 310;
    timeline2.dispatchEvent(new Event('scroll'));
    expect(gantt.RescheduleTask('t1', new Date(2026, 2, 9))).toBe(true);
    expect((host.querySelector('[data-mj-gantt-timeline="true"]') as HTMLElement).scrollLeft).toBe(310);

    // 3) Survives ToggleTaskCollapse()
    expect(gantt.ToggleTaskCollapse('phase')).toBe(true);
    expect((host.querySelector('[data-mj-gantt-timeline="true"]') as HTMLElement).scrollLeft).toBe(310);

    // 4) ResetViewport clears both offsets back to 0
    gantt.ResetViewport();
    expect((host.querySelector('[data-mj-gantt-timeline="true"]') as HTMLElement).scrollLeft).toBe(0);
    expect((host.querySelector('[data-mj-gantt-viewport="true"]') as HTMLElement).scrollTop).toBe(0);

    gantt.Destroy();
  });
});
