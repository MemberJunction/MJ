/**
 * `ProjectRowsToFields`' full-coverage fast path vs the mutability contract for `Fields` callers
 * (PR #3425 final review).
 *
 * A `Fields` request is served by projecting the cached full-width superset down to the caller's
 * shape, and the guide states those projected rows "belong to the caller and stay mutable". The
 * function short-circuits when the requested list covers every stored key, since the projection
 * would copy each row unchanged — but on a cache HIT the input IS the shared frozen array, so the
 * short-circuit handed that caller immutable rows for the one field list that happens to be
 * exhaustive. Full coverage is not a weaker promise than partial coverage; it just projects to the
 * same shape.
 *
 * The fast path is preserved where it is free of consequence (unfrozen, DB-miss input).
 */

import { afterEach, describe, it, expect, vi } from 'vitest';
import { FrozenViewProjection } from '../generic/frozenViewProjection';
import { LocalCacheManager } from '../generic/localCacheManager';
import { CanonicalFieldsKey, ProjectRowsToFields } from '../generic/providerBase';

function rows(): Record<string, unknown>[] {
    return [
        { ID: 'r-1', Name: 'First', Status: 'Active' },
        { ID: 'r-2', Name: 'Second', Status: 'Inactive' },
    ];
}

function frozenRows(): Record<string, unknown>[] {
    return Object.freeze(rows().map(r => Object.freeze(r))) as unknown as Record<string, unknown>[];
}

describe('ProjectRowsToFields — full-coverage fast path', () => {
    it('returns the SAME array for unfrozen input (fast path preserved)', () => {
        const input = rows();
        const out = ProjectRowsToFields(input, ['ID', 'Name', 'Status']);
        expect(out).toBe(input);
    });

    it('copies when the input is frozen, even though the field list covers everything', () => {
        const input = frozenRows();
        const out = ProjectRowsToFields(input, ['ID', 'Name', 'Status']);

        expect(out).not.toBe(input);
        expect(Object.isFrozen(out)).toBe(false);
        expect(Object.isFrozen(out[0])).toBe(false);
        // Same data, caller-owned.
        expect(out).toEqual([
            { ID: 'r-1', Name: 'First', Status: 'Active' },
            { ID: 'r-2', Name: 'Second', Status: 'Inactive' },
        ]);
    });

    it('the returned rows are actually writable', () => {
        const out = ProjectRowsToFields(frozenRows(), ['ID', 'Name', 'Status']);
        expect(() => { out[0].Name = 'Changed'; }).not.toThrow();
        expect(out[0].Name).toBe('Changed');
    });

    it('mutating the projection cannot reach the shared frozen source', () => {
        const input = frozenRows();
        const out = ProjectRowsToFields(input, ['ID', 'Name', 'Status']);
        out[0].Name = 'Changed';
        expect(input[0].Name).toBe('First');
    });

    it('is case-insensitive about coverage, on frozen input too', () => {
        const input = frozenRows();
        const out = ProjectRowsToFields(input, ['id', 'name', 'status']);
        expect(out).not.toBe(input);
        expect(out[0].ID).toBe('r-1');
    });

    it('still narrows correctly when the list does not cover everything', () => {
        const out = ProjectRowsToFields(frozenRows(), ['ID']);
        expect(out).toEqual([{ ID: 'r-1' }, { ID: 'r-2' }]);
        expect(Object.isFrozen(out[0])).toBe(false);
    });

    it('leaves the no-Fields and empty-rows cases untouched', () => {
        const input = frozenRows();
        expect(ProjectRowsToFields(input, null)).toBe(input);
        expect(ProjectRowsToFields(input, [])).toBe(input);
        const empty: Record<string, unknown>[] = [];
        expect(ProjectRowsToFields(empty, ['ID'])).toBe(empty);
    });
});

describe('ProjectRowsToFields — PreserveFrozen (server wire / L1 CoW path)', () => {
    it('returns the exact frozen input array untouched on full-coverage Fields (0 clones)', () => {
        const input = frozenRows();
        const out = ProjectRowsToFields(input, ['ID', 'Name', 'Status'], { PreserveFrozen: true });
        expect(out).toBe(input);
        expect(Object.isFrozen(out[0])).toBe(true);
    });

    it('also returns frozen L1 CoW arrays untouched on case-insensitive full-coverage Fields', () => {
        // Simulates an L1 CoW delta-updated array: outer array frozen, element objects frozen.
        const cowArray = Object.freeze([
            Object.freeze({ ID: 'r-1', Name: 'First', Status: 'Active' }),
            Object.freeze({ ID: 'r-2', Name: 'Second', Status: 'Inactive' }),
        ]) as unknown as Record<string, unknown>[];
        const out = ProjectRowsToFields(cowArray, ['status', 'name', 'id'], { PreserveFrozen: true });
        expect(out).toBe(cowArray);
    });

    it('memoizes frozen subset-projected rows across equivalent field lists (any order/case/whitespace)', () => {
        const input = frozenRows();
        const first = ProjectRowsToFields(input, ['ID', 'Name'], { PreserveFrozen: true });
        const second = ProjectRowsToFields(input, [' name ', 'id', 'NAME'], { PreserveFrozen: true });

        expect(first).toEqual([{ ID: 'r-1', Name: 'First' }, { ID: 'r-2', Name: 'Second' }]);
        expect(Object.isFrozen(first)).toBe(true);
        expect(Object.isFrozen(first[0])).toBe(true);
        expect(Object.isFrozen(first[1])).toBe(true);
        // Repeat call reuses the exact same frozen projected array & row references in O(1).
        expect(second).toBe(first);
        expect(second[0]).toBe(first[0]);
        expect(second[1]).toBe(first[1]);

        // Different field subset gets its own distinct memoized frozen row object.
        const third = ProjectRowsToFields(input, ['ID', 'Status'], { PreserveFrozen: true });
        expect(third).toEqual([{ ID: 'r-1', Status: 'Active' }, { ID: 'r-2', Status: 'Inactive' }]);
        expect(third[0]).not.toBe(first[0]);
        expect(Object.isFrozen(third[0])).toBe(true);
    });

    it('does not freeze unfrozen DB-miss rows even when PreserveFrozen is true', () => {
        const input = rows();
        const out = ProjectRowsToFields(input, ['ID', 'Name'], { PreserveFrozen: true });
        expect(out).toEqual([{ ID: 'r-1', Name: 'First' }, { ID: 'r-2', Name: 'Second' }]);
        expect(Object.isFrozen(out[0])).toBe(false);
    });

    it('CanonicalFieldsKey normalizes trim, casing, empty entries, duplicates, and order', () => {
        expect(CanonicalFieldsKey(null)).toBe('');
        expect(CanonicalFieldsKey([])).toBe('');
        expect(CanonicalFieldsKey(['  ', ''])).toBe('');
        expect(CanonicalFieldsKey(['  Name ', '', '   ', 'id', 'NAME', 'Id'])).toBe('id,name');
        expect(CanonicalFieldsKey(['ID', 'Name'])).toBe(CanonicalFieldsKey(['name', 'id']));
    });

    it('mutable default callers never pollute frozen wire arrays or memoized PreserveFrozen projections', () => {
        const input = frozenRows();
        const frozenWire = ProjectRowsToFields(input, ['ID', 'Name'], { PreserveFrozen: true });
        const mutableOut = ProjectRowsToFields(input, ['ID', 'Name']);

        expect(mutableOut).not.toBe(frozenWire);
        expect(mutableOut[0]).not.toBe(frozenWire[0]);
        expect(Object.isFrozen(mutableOut)).toBe(false);
        expect(Object.isFrozen(mutableOut[0])).toBe(false);

        mutableOut[0].Name = 'CallerMutated';
        mutableOut[0].InjectedProp = true;

        expect(input[0].Name).toBe('First');
        expect(frozenWire[0].Name).toBe('First');
        expect('InjectedProp' in frozenWire[0]).toBe(false);
        expect(Object.isFrozen(frozenWire[0])).toBe(true);

        // Subsequent PreserveFrozen lookup still yields clean frozen data.
        const frozenWireAgain = ProjectRowsToFields(input, ['name', 'id'], { PreserveFrozen: true });
        expect(frozenWireAgain).toBe(frozenWire);
        expect(frozenWireAgain[0].Name).toBe('First');
    });
});

describe('ProjectRowsToFields checked projection hints', () => {
    afterEach(() => FrozenViewProjection.Configure());

    it('signals only repeats from a fully frozen source and never grants the copy a freeze proof', () => {
        const note = vi.fn();
        FrozenViewProjection.Configure({
            HasEncodedView: () => false,
            TryReserveNativeShape: () => { throw new Error('No second projection should be created'); },
            NoteRepeatedProjection: note,
        });
        const source = [{ ID: 1, Name: 'A', Category: 'other' }];
        LocalCacheManager.FreezeSharedCachePayload({ results: source });
        const project = (fields: string[]) => ProjectRowsToFields(source, fields, { PreserveFrozen: true });
        const first = project(['ID', 'Name']);
        expect(note).not.toHaveBeenCalled();
        expect(project([' name ', 'id'])).toBe(first);
        expect(note).toHaveBeenCalledTimes(1);
        expect(note.mock.calls[0][0]).toBe(first);
        expect(LocalCacheManager.IsFullyFrozenResultArray(first)).toBe(false);
        expect(project(['ID'])).toEqual([{ ID: 1 }]);
        expect(project(['ID', 'Name', 'Category'])).toBe(source);
        expect(ProjectRowsToFields(source, ['ID', 'Name'])).not.toBe(first);
        const shallow = [{ ID: 2, Name: 'B' }];
        Object.freeze(shallow[0]);
        Object.freeze(shallow);
        for (let i = 0; i < 3; i++) ProjectRowsToFields(shallow, ['ID'], { PreserveFrozen: true });
        expect(note).toHaveBeenCalledTimes(1);
    });

    it('never freezes new values returned by an array getter on a frozen source', () => {
        FrozenViewProjection.Configure({
            HasEncodedView: () => false,
            TryReserveNativeShape: () => false,
            NoteRepeatedProjection: vi.fn(),
        });
        const source: Array<{ ID: number; Other?: number; Extra?: object }> = [];
        Object.defineProperty(source, 0, { enumerable: true, get: () => ({ ID: 1, Other: 2 }) });
        LocalCacheManager.FreezeSharedCachePayload({ results: source });
        const project = () => ProjectRowsToFields(source, ['ID'], { PreserveFrozen: true });
        const first = project();
        const owned = {};
        first[0].Extra = owned;
        expect(project()).toBe(first);
        expect(Object.isFrozen(first[0])).toBe(false);
        expect(Object.isFrozen(owned)).toBe(false);
    });
});

describe('Storage for checked field selections', () => {
    afterEach(() => FrozenViewProjection.Configure());

    it('keeps a field with a comma distinct from two individual field names', () => {
        const input = [{ A: 1, B: 2, 'A,B': 3, C: 4 }];
        LocalCacheManager.FreezeSharedCachePayload({ results: input });
        const project = (fields: string[]) => ProjectRowsToFields(input, fields, { PreserveFrozen: true });
        expect(project(['A,B'])).toEqual([{ 'A,B': 3 }]);
        expect(project(['A', 'B'])).toEqual([{ A: 1, B: 2 }]);
        expect(CanonicalFieldsKey(['A\\', 'B'])).not.toBe(CanonicalFieldsKey(['A,B']));
    });

    it('charges only the selection key at first, then retains repeats in the available space', () => {
        const reserve = vi.fn(() => true);
        const note = vi.fn();
        FrozenViewProjection.Configure({
            HasEncodedView: () => false, TryReserveNativeShape: () => false,
            TryReserveCheckedProjection: reserve, NoteRepeatedProjection: note,
        });
        const input = LocalCacheManager.FreezeSharedCachePayload({ results: rows() }).results;
        const project = (fields: string[]) => ProjectRowsToFields(input, fields, { PreserveFrozen: true });
        const first = project(['ID']);
        const second = project(['Status']);
        expect(reserve).toHaveBeenCalledTimes(2);
        expect(note).not.toHaveBeenCalled();
        expect(project([' id ', 'ID'])).toBe(first);
        expect(project(['Status'])).toBe(second);
        expect(project(['ID'])).toBe(first);
        expect(reserve).toHaveBeenCalledTimes(4);
        expect(note).toHaveBeenCalledTimes(3);
        expect(LocalCacheManager.IsFullyFrozenResultArray(first)).toBe(false);
        expect(project(['ID', 'Name', 'Status'])).toBe(input);
        expect(ProjectRowsToFields(input, ['ID'])).not.toBe(first);
        expect(reserve).toHaveBeenCalledTimes(4);
    });

    it('never signals a new tuple for a copy declined under pressure, and resets with the encoder', () => {
        const note = vi.fn();
        const reserve = vi.fn().mockReturnValueOnce(true).mockReturnValue(false);
        const budget = {
            HasEncodedView: () => false, TryReserveNativeShape: () => false,
            TryReserveCheckedProjection: reserve, NoteRepeatedProjection: note,
        };
        FrozenViewProjection.Configure(budget);
        const input = LocalCacheManager.FreezeSharedCachePayload({ results: rows() }).results;
        const read = () => ProjectRowsToFields(input, ['Name'], { PreserveFrozen: true });
        const first = read();
        expect(read()).toBe(first);
        expect(read()).toBe(first);
        expect(reserve).toHaveBeenCalledTimes(2);
        expect(note).not.toHaveBeenCalled();
        FrozenViewProjection.Configure(budget);
        expect(read()).not.toBe(first);
        expect(read()).toEqual(first);
        expect(note).not.toHaveBeenCalled();
    });

    it('does not pick up a replacement from a mutable result array when its source has frozen rows', () => {
        const source: { ID: number; Name: string } = Object.freeze({ ID: 1, Name: 'one' });
        const outer = [source];
        const result = ProjectRowsToFields(outer, ['ID'], { PreserveFrozen: true });
        expect(Object.isFrozen(result)).toBe(false);
        result[0] = { ID: 2, Name: 'replacement' };
        const next = LocalCacheManager.FreezeSharedCachePayload({ results: [source] }).results;
        expect(ProjectRowsToFields(next, ['ID'], { PreserveFrozen: true })).toEqual([{ ID: 1 }]);
    });

    it('charges for boxed numbers and declines irregular or sparse indexed storage', () => {
        const reserve = vi.fn((_bytes: number) => true);
        FrozenViewProjection.Configure({
            HasEncodedView: () => false, TryReserveNativeShape: () => false,
            TryReserveCheckedProjection: reserve,
        });
        const cost = (values: Record<string, number | string>[], fields: string[]) => {
            reserve.mockClear();
            const input = LocalCacheManager.FreezeSharedCachePayload({ results: values }).results;
            const read = () => ProjectRowsToFields(input, fields, { PreserveFrozen: true });
            const first = read();
            expect(read()).toBe(first);
            return reserve.mock.calls[1]?.[0];
        };
        const cells = (a: number, b: number) => [{ A: a, Other: 1 }, { A: b, Other: 2 }];
        const base = cost([{ A: 'a', Other: 1 }, { A: 'b', Other: 2 }], ['A']);
        for (const value of [2, 1.5, -0, Number.NaN, 2 ** 30, -(2 ** 30) - 1]) {
            expect(cost(cells(1, value), ['A'])).toBeGreaterThan(base);
        }
        expect(cost([{ A: 1, Other: 2 }, { B: 1, Other: 2 }], ['A', 'B'])).toBeUndefined();
        expect(cost([{ 1000: 1, Other: 2 }], ['1000'])).toBeUndefined();
    });

    it('keeps carried row identities on a one-row replacement and the order of sparse fields', () => {
        const input = LocalCacheManager.FreezeSharedCachePayload({ results: rows() }).results;
        const first = ProjectRowsToFields(input, ['ID', 'Name'], { PreserveFrozen: true });
        const next = LocalCacheManager.FreezeSharedCachePayload({
            results: [input[1], { Name: 'New', Status: 'On', ID: 'r-3' }, { ID: 'r-4' }]
        }).results;
        const out = ProjectRowsToFields(next, [' name ', 'ID'], { PreserveFrozen: true });
        expect(out[0]).toBe(first[1]);
        expect(Object.keys(out[1])).toEqual(['Name', 'ID']);
        expect(out[2]).toEqual({ ID: 'r-4' });
        expect(Object.isFrozen(out[2])).toBe(true);
    });
});
