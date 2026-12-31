import { describe, expect, it, vi } from 'vitest';
import { AgentComponentRegistry, type AgentArguments } from '@memberjunction/ui-primitives-core/core';
import { EntityInfo, UserInfo } from '@memberjunction/core';
import { GridAgent, type GridAgentHost } from './grid-agent';
import { ApplyViewerAgentSort } from './viewer-sort';

function grid() {
  const host = {
    EntityName: () => 'Accounts',
    Identity: () => 'private-data-source',
    Ready: () => true,
    Columns: (): ReturnType<GridAgentHost['Columns']> => [{ field: 'Name', sortable: true, sort: null }],
    NameReader: (): ReturnType<GridAgentHost['NameReader']> => null,
    RowCount: () => 2,
    SelectionCount: () => 1,
    CanSelect: () => true,
    CanOpen: (): boolean => true,
    CanSearch: (): boolean => true,
    HasSearch: () => false,
    PersistsSort: (): boolean => false,
    Activate: vi.fn(() => true),
    Sort: vi.fn(() => true),
    Search: vi.fn()
  } satisfies GridAgentHost;
  const registry = new AgentComponentRegistry('test');
  const handle = registry.Register(GridAgent(host), { Active: () => true });
  return {
    host,
    describe: () => registry.Dispatch({ operation: 'describe' }),
    inspect: () => registry.Dispatch({ operation: 'inspect', component: handle.ID }),
    run: (action: string, parameters: AgentArguments) =>
      registry.Dispatch({ operation: 'execute', component: handle.ID, action, parameters })
  };
}

describe('Grid agent', () => {
  it('keeps the binding internal and rejects an obsolete row target after rebinding', async () => {
    const g = grid();
    expect(JSON.stringify(await g.describe())).not.toContain('private-data-source');
    expect((await g.inspect()).Data?.State).toEqual({
      displayedRows: 2, selectedRows: 1, hasSearch: false, columnCount: 1, columns: g.host.Columns()
    });
    g.host.Identity = () => 'a new page';
    expect((await g.run('openRow', { row: 1 })).Success).toBe(false);
    expect(g.host.Activate).not.toHaveBeenCalled();
  });

  it('accepts only valid displayed positions and respects disabled and cancelled actions', async () => {
    const g = grid();
    await g.describe();
    for (const row of [0, -1, 1.5, 3]) expect((await g.run('selectRow', { row })).Success).toBe(false);
    expect(g.host.Activate).not.toHaveBeenCalled();
    expect((await g.run('selectRow', { row: 2 })).Success).toBe(true);
    expect(g.host.Activate).toHaveBeenCalledWith(1, false);
    g.host.Activate.mockReturnValue(false);
    expect((await g.run('openRow', { row: 1 })).Success).toBe(false);
    expect(g.host.Activate).toHaveBeenCalledWith(0, true);
    g.host.CanOpen = () => false;
    expect((await g.run('openRow', { row: 1 })).Success).toBe(false);
    expect(g.host.Activate).toHaveBeenCalledTimes(2);
  });

  it('pages displayed columns, validates offsets and drops newly hidden columns', async () => {
    const g = grid();
    await g.describe();
    const page = (offset: number) => g.run('listColumns', { offset });
    expect((await page(0)).Success).toBe(false);
    let columns = Array.from({ length: 26 }, (_, i) => ({ field: 'Field' + i, sortable: true, sort: null }));
    g.host.Columns = () => columns;
    expect((await page(0)).Data?.nextOffset).toBe(24);
    expect((await page(24)).Data).toEqual({ columns: columns.slice(24), nextOffset: null });
    for (const offset of [-1, 0.5, 26]) expect((await page(offset)).Success).toBe(false);
    columns = columns.filter(c => c.field !== 'Field24');
    expect((await page(24)).Data?.columns).toEqual([{ field: 'Field25', sortable: true, sort: null }]);
  });

  it('pages only projected names, preserving row numbers across omitted values', async () => {
    const g = grid();
    g.host.RowCount = () => 11;
    await g.describe();
    expect((await g.run('listRows', {})).Success).toBe(false);
    g.host.NameReader = () => index => ['First', '***', '$ENC$masked', 'Fourth'][index] ?? (index === 10 ? 'Last' : null);
    expect((await g.run('listRows', { startRow: 0 })).Success).toBe(false);
    expect((await g.run('listRows', {})).Data).toEqual({
      rows: [{ row: 1, name: 'First' }, { row: 4, name: 'Fourth' }], nextRow: 11
    });
    expect((await g.run('listRows', { startRow: 11 })).Data).toEqual({
      rows: [{ row: 11, name: 'Last' }], nextRow: null
    });
  });

  it('rechecks visible fields and persistence on every request', async () => {
    const g = grid();
    await g.describe();
    const sort = (field: string) => g.run('sort', { field, direction: 'asc' });
    expect((await sort('Hidden')).Success).toBe(false);
    expect((await sort('Name')).Success).toBe(true);
    g.host.PersistsSort = () => true;
    expect((await sort('Name')).Success).toBe(false);
    expect(g.host.Sort).toHaveBeenCalledTimes(1);
    expect((await g.run('search', { text: '' })).Success).toBe(true);
    g.host.CanSearch = () => false;
    expect((await g.run('search', { text: 'A' })).Success).toBe(false);
    expect(g.host.Search).toHaveBeenCalledTimes(1);
  });
});

describe('Shared Data Explorer and viewer sort', () => {
  it('resolves legacy display names, checks visibility and field security, and refuses an absent user', () => {
    const entity = new EntityInfo({
      ID: '11111111-1111-1111-1111-111111111111', Name: 'Accounts',
      Fields: [{ Name: 'Name', DisplayName: 'Full name', Type: 'nvarchar' }]
    });
    const user = new UserInfo(undefined, { ID: '22222222-2222-2222-2222-222222222222', Name: 'Reader' });
    const apply = vi.fn(() => true);
    const request = { Entity: entity, User: user, Column: 'full NAME', Direction: 'DESC', Apply: apply };
    expect(ApplyViewerAgentSort(request).Success).toBe(true);
    expect(apply).toHaveBeenCalledWith('Name', 'desc');
    expect(ApplyViewerAgentSort({ ...request, User: null }).Success).toBe(false);
    expect(ApplyViewerAgentSort({ ...request, Column: 'Name', VisibleFields: [] }).Success).toBe(false);
    vi.spyOn(entity, 'IsFieldReadableByUser').mockReturnValue(false);
    expect(ApplyViewerAgentSort(request).Success).toBe(false);
    expect(ApplyViewerAgentSort({ ...request, Column: 'Name', VisibleFields: ['Name'] }).Success).toBe(false);
    expect(apply).toHaveBeenCalledTimes(1);
  });
});
