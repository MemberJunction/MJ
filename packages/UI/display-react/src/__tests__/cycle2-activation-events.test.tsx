/**
 * @vitest-environment jsdom
 */
import { describe, it, expect, vi, afterEach } from 'vitest';
import { flushSync } from 'react-dom';
import { createRoot, type Root } from 'react-dom/client';
import { KanbanBoard } from '../components/KanbanBoard.js';
import { DataGrid } from '../components/DataGrid.js';

describe('Cycle 2 — Card & Row activation events and ReadOnly drag protection (F-3)', () => {
  const roots: Root[] = [];
  const containers: HTMLElement[] = [];

  afterEach(() => {
    for (const root of roots.splice(0)) root.unmount();
    for (const el of containers.splice(0)) el.remove();
  });

  function mount(el: React.ReactElement): HTMLElement {
    const container = document.createElement('div');
    document.body.appendChild(container);
    containers.push(container);
    const root = createRoot(container);
    roots.push(root);
    flushSync(() => root.render(el));
    return container;
  }

  it('KanbanBoard fires OnBeforeCardActivate/OnAfterCardActivate on click and Enter, honors Cancel, and disables drag when ReadOnly', () => {
    const onBeforeActivate = vi.fn((args: { Cancel: boolean; CardKey: string }) => {
      if (args.CardKey === '2') {
        args.Cancel = true;
      }
    });
    const onAfterActivate = vi.fn();

    const container = mount(
      <KanbanBoard
        Data={[
          { ID: '1', Name: 'Alpha', Status: 'Open' },
          { ID: '2', Name: 'Beta', Status: 'Done' },
        ]}
        Config={{ groupByField: 'Status', titleField: 'Name', columnOrder: ['Open', 'Done'] }}
        ReadOnly={true}
        OnBeforeCardActivate={onBeforeActivate}
        OnAfterCardActivate={onAfterActivate}
      />,
    );

    const cards = Array.from(container.querySelectorAll<HTMLElement>('.mj-kanban-card'));
    expect(cards).toHaveLength(2);
    expect(cards[0].getAttribute('draggable')).toBe('false');

    flushSync(() => cards[0].click());
    expect(onBeforeActivate).toHaveBeenCalledTimes(1);
    expect(onAfterActivate).toHaveBeenCalledTimes(1);

    flushSync(() => {
      cards[1].dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    });
    expect(onBeforeActivate).toHaveBeenCalledTimes(2);
    expect(onAfterActivate).toHaveBeenCalledTimes(1); // Canceled for card 2
  });

  it('DataGrid fires OnBeforeRowActivate/OnAfterRowActivate on row click and Enter, ignoring checkbox clicks', () => {
    const onBeforeActivate = vi.fn();
    const onAfterActivate = vi.fn();

    const container = mount(
      <DataGrid
        Data={[
          { ID: 'r1', Name: 'Row One' },
          { ID: 'r2', Name: 'Row Two' },
        ]}
        OnBeforeRowActivate={onBeforeActivate}
        OnAfterRowActivate={onAfterActivate}
      />,
    );

    const checkbox = container.querySelector<HTMLInputElement>('tbody input[type="checkbox"]');
    expect(checkbox).toBeTruthy();
    flushSync(() => checkbox!.click());
    expect(onBeforeActivate).not.toHaveBeenCalled();

    const firstRow = container.querySelector<HTMLTableRowElement>('tbody tr.mj-grid-row');
    expect(firstRow).toBeTruthy();
    flushSync(() => firstRow!.click());
    expect(onBeforeActivate).toHaveBeenCalledTimes(1);
    expect(onAfterActivate).toHaveBeenCalledTimes(1);

    flushSync(() => {
      firstRow!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    });
    expect(onBeforeActivate).toHaveBeenCalledTimes(2);
    expect(onAfterActivate).toHaveBeenCalledTimes(2);
  });
});
