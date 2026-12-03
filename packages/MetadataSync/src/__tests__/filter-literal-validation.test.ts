import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { EntityInfo, UserInfo } from '@memberjunction/core';

const { runViewSpy } = vi.hoisted(() => ({ runViewSpy: vi.fn() }));

vi.mock('@memberjunction/core', async () => {
    const actual = await vi.importActual<typeof import('@memberjunction/core')>('@memberjunction/core');
    return {
        ...actual,
        RunView: class MockRunView {
            public RunView = runViewSpy;
        },
    };
});

// sync-engine imports axios for @url references; these tests never fetch, so stub it out.
vi.mock('axios', () => ({ default: {} }));

import { SyncEngine } from '../lib/sync-engine';

interface FakeFieldSpec {
    Name: string;
    Type: string;
    NeedsQuotes: boolean;
}

function buildEntityInfo(name: string, fields: FakeFieldSpec[], pkNames: string[] = ['ID']): EntityInfo {
    const pks = pkNames.map((k) => ({ Name: k }));
    const partial: Partial<EntityInfo> = {
        Name: name,
        SchemaName: '__mj',
        BaseTable: 'FakeTable',
        PrimaryKeys: pks as EntityInfo['PrimaryKeys'],
        FirstPrimaryKey: pks[0] as EntityInfo['FirstPrimaryKey'],
        Fields: fields.map((f) => ({
            Name: f.Name,
            Type: f.Type,
            NeedsQuotes: f.NeedsQuotes,
            IsVirtual: false,
        })) as EntityInfo['Fields'],
    };
    return partial as EntityInfo;
}

/** SyncEngine whose metadata lookup returns only the given entity. */
function createEngine(entity: EntityInfo): SyncEngine {
    const engine = new SyncEngine({} as UserInfo);
    Reflect.set(engine, 'metadata', {
        EntityByName: (n: string) => (n === entity.Name ? entity : undefined),
    });
    return engine;
}

describe('MetadataSync security fix for SQL filter literals', () => {
    const numericPkEntity = buildEntityInfo(
        'Test: NumericItems',
        [
            { Name: 'ID', Type: 'int', NeedsQuotes: false },
            { Name: 'Sequence', Type: 'int', NeedsQuotes: false },
            { Name: 'IsActive', Type: 'bit', NeedsQuotes: false },
            { Name: 'Code', Type: 'nvarchar', NeedsQuotes: true },
        ],
        ['ID'],
    );

    const stringPkEntity = buildEntityInfo(
        'Test: StringItems',
        [{ Name: 'Code', Type: 'nvarchar', NeedsQuotes: true }],
        ['Code'],
    );

    beforeEach(() => {
        runViewSpy.mockReset();
    });

    describe('SyncEngine.resolveLookup unquoted field validation', () => {
        it('refuses non-literal values on unquoted numeric/boolean lookup fields before calling RunView', async () => {
            const engine = createEngine(numericPkEntity);

            await expect(
                engine.resolveLookup(numericPkEntity.Name, [{ fieldName: 'Sequence', fieldValue: '1 OR 1=1' }]),
            ).rejects.toThrow(/must be a numeric or boolean literal/);

            await expect(
                engine.resolveLookup(numericPkEntity.Name, [{ fieldName: 'IsActive', fieldValue: '1; x' }]),
            ).rejects.toThrow(/must be a numeric or boolean literal/);

            expect(runViewSpy).not.toHaveBeenCalled();
        });

        it('accepts valid numeric and boolean lookup literals and builds clean ExtraFilter predicates', async () => {
            runViewSpy.mockResolvedValue({ Success: true, Results: [{ ID: 99 }] });
            const engine = createEngine(numericPkEntity);

            const resolved = await engine.resolveLookup(numericPkEntity.Name, [
                { fieldName: 'Sequence', fieldValue: ' -42.5 ' },
                { fieldName: 'IsActive', fieldValue: 'true' },
            ]);

            expect(resolved).toBe(99);
            expect(runViewSpy).toHaveBeenCalledTimes(1);
            const params = runViewSpy.mock.calls[0][0] as { ExtraFilter: string };
            expect(params.ExtraFilter).toBe('Sequence = -42.5 AND IsActive = true');
        });
    });

    describe('SyncEngine.loadEntity primary key validation', () => {
        it('refuses non-literal strings, non-finite numbers, arrays, and objects for unquoted primary keys', async () => {
            const engine = createEngine(numericPkEntity);

            await expect(engine.loadEntity(numericPkEntity.Name, { ID: '1 OR 1=1' })).rejects.toThrow(
                /must be a numeric or boolean literal/,
            );
            await expect(engine.loadEntity(numericPkEntity.Name, { ID: ['1'] })).rejects.toThrow(
                /must be a string, finite number, or boolean primitive/,
            );
            await expect(engine.loadEntity(numericPkEntity.Name, { ID: Number.NaN })).rejects.toThrow(
                /must be a string, finite number, or boolean primitive/,
            );
            await expect(engine.loadEntity(numericPkEntity.Name, { ID: { bad: 1 } })).rejects.toThrow(
                /must be a string, finite number, or boolean primitive/,
            );

            expect(runViewSpy).not.toHaveBeenCalled();
        });

        it('refuses array/object values for quoted primary keys and escapes single quotes on strings', async () => {
            runViewSpy.mockResolvedValue({ Success: true, Results: [] });
            const engine = createEngine(stringPkEntity);

            await expect(engine.loadEntity(stringPkEntity.Name, { Code: ['abc'] })).rejects.toThrow(
                /must be a string, finite number, or boolean primitive/,
            );
            expect(runViewSpy).not.toHaveBeenCalled();

            const result = await engine.loadEntity(stringPkEntity.Name, { Code: "O'Brien" });
            expect(result).toBeNull();
            expect(runViewSpy).toHaveBeenCalledTimes(1);
            const params = runViewSpy.mock.calls[0][0] as { ExtraFilter: string };
            expect(params.ExtraFilter).toBe("Code = 'O''Brien'");
        });
    });
});
