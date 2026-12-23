/**
 * @fileoverview Regression tests for GitHub issue #5813.
 *
 * When a caller passes a per-platform `PlatformSQL` object as `Params.OrderBy`
 * (`{ default, postgresql, sqlserver }`), `EntityDataGridComponent` previously
 * always returned `default`, so the PostgreSQL (or SQL Server) variant was
 * never selected.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { EntityInfo, IMetadataProvider, Metadata, PlatformSQL, RunViewParams } from '@memberjunction/core';
import { MJUserViewEntityExtended } from '@memberjunction/core-entities';
import { EntityDataGridComponent } from '../lib/entity-data-grid/entity-data-grid.component';

interface SortEntry {
    field: string;
    direction: 'asc' | 'desc';
    index: number;
}

interface GridTestHarness {
    Provider: IMetadataProvider | null;
    _params: RunViewParams | null;
    _sortState: SortEntry[];
    _entityInfo: EntityInfo | null;
    _gridState: { sortSettings?: Array<{ field: string; dir: 'asc' | 'desc' }> } | null;
    _viewEntity: MJUserViewEntityExtended | null;
    buildOrderByClause(): string;
    buildRunViewParams(): RunViewParams;
    syncSortStateFromInputs(): void;
    applyViewEntitySettings(): void;
}

function makeProvider(platformKey?: string | null): IMetadataProvider {
    return { PlatformKey: platformKey } as unknown as IMetadataProvider;
}

function createGrid(options: {
    provider?: IMetadataProvider | null;
    orderBy?: RunViewParams['OrderBy'];
    sortState?: SortEntry[];
    entityInfo?: EntityInfo | null;
    gridState?: { sortSettings?: Array<{ field: string; dir: 'asc' | 'desc' }> } | null;
    viewEntity?: MJUserViewEntityExtended | null;
}): GridTestHarness {
    const component = Object.create(EntityDataGridComponent.prototype) as unknown as GridTestHarness;
    component.Provider = options.provider ?? null;
    component._params = options.orderBy !== undefined
        ? { EntityName: 'Orders', OrderBy: options.orderBy }
        : { EntityName: 'Orders' };
    component._sortState = options.sortState ?? [];
    component._entityInfo = options.entityInfo ?? null;
    component._gridState = options.gridState ?? null;
    component._viewEntity = options.viewEntity ?? null;
    return component;
}

function makeMinimalEntityInfo(fieldNames: string[]): EntityInfo {
    return {
        Name: 'Orders',
        Fields: fieldNames.map((name) => ({ Name: name })),
    } as unknown as EntityInfo;
}

describe('EntityDataGridComponent — per-platform OrderBy variant selection (#5813)', () => {
    const originalGlobalProvider = Metadata.Provider;

    afterEach(() => {
        Metadata.Provider = originalGlobalProvider;
    });

    const platformOrderBy: PlatformSQL = {
        default: 'Name ASC',
        sqlserver: '[OrderNumber] DESC',
        postgresql: '"created_at" DESC',
    };

    it('selects the postgresql variant from buildOrderByClause when Provider.PlatformKey is postgresql', () => {
        const grid = createGrid({
            provider: makeProvider('postgresql'),
            orderBy: platformOrderBy,
        });

        expect(grid.buildOrderByClause()).toBe('"created_at" DESC');
        expect(grid.buildRunViewParams().OrderBy).toBe('"created_at" DESC');
    });

    it('selects the sqlserver variant from buildOrderByClause when Provider.PlatformKey is sqlserver', () => {
        const grid = createGrid({
            provider: makeProvider('sqlserver'),
            orderBy: platformOrderBy,
        });

        expect(grid.buildOrderByClause()).toBe('[OrderNumber] DESC');
        expect(grid.buildRunViewParams().OrderBy).toBe('[OrderNumber] DESC');
    });

    it('falls back to default when the active platform variant is omitted', () => {
        const grid = createGrid({
            provider: makeProvider('postgresql'),
            orderBy: {
                default: 'Name ASC',
                sqlserver: '[OrderNumber] DESC',
            },
        });

        expect(grid.buildOrderByClause()).toBe('Name ASC');
    });

    it('falls back to default when the active platform variant is empty or whitespace', () => {
        const emptyGrid = createGrid({
            provider: makeProvider('postgresql'),
            orderBy: { default: 'Name ASC', postgresql: '' },
        });
        const whitespaceGrid = createGrid({
            provider: makeProvider('postgresql'),
            orderBy: { default: 'Name ASC', postgresql: '   ' },
        });

        expect(emptyGrid.buildOrderByClause()).toBe('Name ASC');
        expect(whitespaceGrid.buildOrderByClause()).toBe('Name ASC');
    });

    it('uses Metadata.Provider when grid.Provider is null', () => {
        Metadata.Provider = makeProvider('postgresql');
        const grid = createGrid({
            provider: null,
            orderBy: platformOrderBy,
        });

        expect(grid.buildOrderByClause()).toBe('"created_at" DESC');
    });

    it('defaults to sqlserver (or default) when no provider PlatformKey is available or unsupported', () => {
        Metadata.Provider = undefined as unknown as IMetadataProvider;
        const absentProviderGrid = createGrid({
            provider: null,
            orderBy: platformOrderBy,
        });
        const unsupportedPlatformGrid = createGrid({
            provider: makeProvider('sqlite'),
            orderBy: platformOrderBy,
        });
        const defaultOnlyGrid = createGrid({
            provider: null,
            orderBy: { default: 'Name ASC', postgresql: '"created_at" DESC' },
        });

        expect(absentProviderGrid.buildOrderByClause()).toBe('[OrderNumber] DESC');
        expect(unsupportedPlatformGrid.buildOrderByClause()).toBe('[OrderNumber] DESC');
        expect(defaultOnlyGrid.buildOrderByClause()).toBe('Name ASC');
    });

    it('returns plain string OrderBy verbatim and empty string when unset', () => {
        const stringGrid = createGrid({
            provider: makeProvider('postgresql'),
            orderBy: 'Name DESC',
        });
        const unsetGrid = createGrid({
            provider: makeProvider('postgresql'),
            orderBy: undefined,
        });

        expect(stringGrid.buildOrderByClause()).toBe('Name DESC');
        expect(unsetGrid.buildOrderByClause()).toBe('');
    });

    it('still prefers interactive _sortState over Params.OrderBy', () => {
        const grid = createGrid({
            provider: makeProvider('postgresql'),
            orderBy: platformOrderBy,
            sortState: [{ field: 'Status', direction: 'asc', index: 0 }],
        });

        expect(grid.buildOrderByClause()).toBe('Status ASC');
    });

    it('parses the active platform variant in syncSortStateFromInputs', () => {
        const grid = createGrid({
            provider: makeProvider('postgresql'),
            orderBy: {
                default: 'Name ASC',
                sqlserver: '[OrderNumber] DESC',
                postgresql: '"created_at" DESC',
            },
            entityInfo: makeMinimalEntityInfo(['Name', 'OrderNumber', 'created_at']),
        });

        grid.syncSortStateFromInputs();
        expect(grid._sortState).toEqual([{ field: 'created_at', direction: 'desc', index: 0 }]);

        grid._gridState = { sortSettings: [] };
        grid.syncSortStateFromInputs();
        expect(grid._sortState).toEqual([{ field: 'created_at', direction: 'desc', index: 0 }]);
    });

    it('treats a platform-only OrderBy variant as explicit in applyViewEntitySettings', () => {
        const viewEntity = {
            GridState: null,
            ViewSortInfo: [{ field: 'Name', direction: 'asc' }],
        } as unknown as MJUserViewEntityExtended;
        const grid = createGrid({
            provider: makeProvider('postgresql'),
            orderBy: {
                default: '',
                postgresql: '"created_at" DESC',
            },
            entityInfo: makeMinimalEntityInfo(['Name', 'created_at']),
            viewEntity,
        });

        grid.applyViewEntitySettings();
        expect(grid._sortState).toEqual([]);
    });
});
