/**
 * @vitest-environment jsdom
 */
import { describe, it, expect, vi, afterEach } from 'vitest';
import { flushSync } from 'react-dom';
import { createRoot, type Root } from 'react-dom/client';
import { KanbanBoard } from '../components/KanbanBoard.js';
import { DataGrid } from '../components/DataGrid.js';

describe('Cycle 2 — Card & Row activation/selection events and ReadOnly drag protection (L1 containment)', () => {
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

  it('KanbanBoard fires OnBeforeCardActivate/OnAfterCardActivate on dblclick and Enter, honors Cancel, and disables drag when ReadOnly', () => {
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

    const cards = Array.from(container.querySelectorAll<HTMLElement>('.mj-kb-card'));
    expect(cards).toHaveLength(2);
    expect(cards[0]?.getAttribute('draggable')).toBeNull();

    flushSync(() => {
      cards[0]?.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));
    });
    expect(onBeforeActivate).toHaveBeenCalledTimes(1);
    expect(onAfterActivate).toHaveBeenCalledTimes(1);

    flushSync(() => {
      cards[1]?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    });
    expect(onBeforeActivate).toHaveBeenCalledTimes(2);
    expect(onAfterActivate).toHaveBeenCalledTimes(1); // Canceled for card 2
  });

  it('DataGrid fires OnBeforeRowSelect/OnAfterRowSelect on row click and Enter with synchronous Cancel support', () => {
    const onBeforeSelect = vi.fn((args: { Cancel: boolean; RowKey: string }) => {
      if (args.RowKey === 'r2') args.Cancel = true;
    });
    const onAfterSelect = vi.fn();

    const container = mount(
      <DataGrid
        Data={[
          { ID: 'r1', Name: 'Row One' },
          { ID: 'r2', Name: 'Row Two' },
        ]}
        OnBeforeRowSelect={onBeforeSelect}
        OnAfterRowSelect={onAfterSelect}
      />,
    );

    const rows = Array.from(container.querySelectorAll<HTMLTableRowElement>('tbody tr[data-mj-row-key]'));
    expect(rows).toHaveLength(2);

    flushSync(() => rows[0]?.click());
    expect(onBeforeSelect).toHaveBeenCalledTimes(1);
    expect(onAfterSelect).toHaveBeenCalledTimes(1);

    flushSync(() => {
      rows[0]?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    });
    expect(onBeforeSelect).toHaveBeenCalledTimes(2);
    expect(onAfterSelect).toHaveBeenCalledTimes(2);

    flushSync(() => {
      rows[1]?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    });
    expect(onBeforeSelect).toHaveBeenCalledTimes(3);
    expect(onAfterSelect).toHaveBeenCalledTimes(2); // Canceled for r2
  });
});
