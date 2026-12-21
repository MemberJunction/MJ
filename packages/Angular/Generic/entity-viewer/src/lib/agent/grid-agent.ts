import { ListRowsAction, type DisplayNameReader } from './grid-row-names';
import type { AgentComponentAction, AgentComponentDefinition, AgentState } from '@memberjunction/ui-primitives-core/core';

/** No records or keys cross this interface. Positions follow AG Grid's displayed order. */
export interface GridAgentHost {
  EntityName(): string | null;
  Identity(): string;
  PersistsSort(): boolean;
  Ready(): boolean;
  Columns(): { field: string; sortable: boolean; sort: string | null }[];
  RowCount(): number;
  NameReader(): DisplayNameReader | null;
  SelectionCount(): number;
  CanSelect(): boolean;
  CanOpen(): boolean;
  CanSearch(): boolean;
  HasSearch(): boolean;
  Search(text: string): void;
  Sort(field: string, direction: 'asc' | 'desc'): boolean;
  Activate(index: number, open: boolean): boolean;
}

// Bound the context for wide entities. Actions validate against all currently displayed columns.
const columnPreviewSize = 24;

export function GridAgent(host: GridAgentHost): AgentComponentDefinition {
  return {
    Type: 'grid',
    Label: () => host.EntityName() ?? 'Data grid',
    Identity: () => host.Identity(),
    Enabled: () => host.Ready(),
    State: () => {
      const columns = host.Columns();
      return {
        displayedRows: host.RowCount(),
        selectedRows: host.SelectionCount(),
        hasSearch: host.HasSearch(),
        columnCount: columns.length,
        columns: columns.slice(0, columnPreviewSize)
      };
    },
    Actions: () => [
      PageAction('listColumns', 'columns', columnPreviewSize, () => host.Columns()),
      ListRowsAction(() => host.RowCount(), () => host.NameReader()),
      {
        Name: 'sort',
        Effect: host.PersistsSort() ? 'edit' : 'navigate',
        Description: 'Request a single-column sort by visible field name. Normal view autosave settings apply.',
        Parameters: {
          field: { Type: 'string', Required: true },
          direction: { Type: 'string', Values: ['asc', 'desc'], Required: true }
        },
        Available: () => host.Columns().some(column => column.sortable),
        Execute: ({ field, direction }) => {
          const column = host.Columns().find(c => c.sortable && c.field === field);
          if (!column || (direction !== 'asc' && direction !== 'desc') || !host.Sort(column.field, direction)) {
            return { Success: false, Message: 'Choose a sortable displayed column and asc or desc.' };
          }
          return { Success: true, Message: 'Sort requested.' };
        }
      },
      SearchAction(() => host.CanSearch(), text => host.Search(text), 'Search the currently loaded grid rows.'),
      rowAction(host, false),
      rowAction(host, true)
    ]
  };
}

function rowAction(host: GridAgentHost, open: boolean): AgentComponentAction {
  return {
    Effect: 'navigate',
    Name: open ? 'openRow' : 'selectRow',
    Description: (open ? 'Request opening' : 'Select') + ' one displayed row by its 1-based position on the current page.',
    Parameters: { row: { Type: 'number', Required: true } },
    Available: () => host.RowCount() > 0 && (open ? host.CanOpen() : host.CanSelect()),
    Execute: ({ row }) => {
      if (typeof row !== 'number' || !Number.isSafeInteger(row) || row < 1 || row > host.RowCount() ||
          !host.Activate(row - 1, open)) {
        return { Success: false, Message: 'Row unavailable or action cancelled.' };
      }
      return { Success: true };
    }
  };
}

export function SearchAction(available: () => boolean, search: (text: string) => void, description: string): AgentComponentAction {
  return {
    Name: 'search',
    Effect: 'navigate',
    Description: description + ' Supply empty text to clear.',
    Parameters: { text: { Type: 'string', Required: true } },
    Available: available,
    Execute: ({ text }) => {
      if (typeof text !== 'string' || !available()) return { Success: false, Message: 'Search unavailable.' };
      search(text);
      return { Success: true };
    }
  };
}

/** Read the same safe projection as inspection, re-evaluating visibility on every request. */
export function PageAction<T extends AgentState>(
  name: string, key: string, size: number, items: () => readonly T[]
): AgentComponentAction {
  return {
    Name: name,
    Effect: 'read',
    Description: `List accessible ${key} by zero-based offset. Use ${size} after the inspection preview, then nextOffset.`,
    Parameters: { offset: { Type: 'number' } },
    Available: () => items().length > size,
    Execute: ({ offset = 0 }) => {
      const current = items();
      if (current.length <= size || typeof offset !== 'number' || !Number.isSafeInteger(offset) ||
          offset < 0 || offset >= current.length) {
        return { Success: false, Message: 'Page unavailable. Inspect the component again.' };
      }
      const end = offset + size;
      return { Success: true, Data: { [key]: current.slice(offset, end), nextOffset: end < current.length ? end : null } };
    }
  };
}
