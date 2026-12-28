import { expect, it } from 'vitest';
import { CompareSnapshotRows } from '../snapshot-comparison.js';

const frozen = {
    Columns: [
        { Name: 'Region', DisplayName: 'Region', IsPrimaryKey: true },
        { Name: 'Year', DisplayName: 'Year', IsPrimaryKey: true },
        { Name: 'Amount', DisplayName: 'Amount', Type: 'number' },
    ],
    Rows: [{ Region: 'West', Year: 2025, Amount: 3000 }, { Region: 'West', Year: 2026, Amount: 0 }],
    TotalRowCount: 2,
};

it('compares the full composite key across row reordering and preserves changes to earlier observations', () => {
    const live = { ...frozen, Rows: [frozen.Rows[1], { ...frozen.Rows[0], Amount: 100 }] };
    expect(CompareSnapshotRows(frozen, live)).toMatchObject({
        SchemaChanged: false, Complete: true, ModifiedCells: 1, UnchangedRows: 1, AddedRows: 0, RemovedRows: 0,
    });
});

it('does not collapse repeated keys, equate null with empty text or certify partial data', () => {
    const input = { ...frozen, Rows: [{ ...frozen.Rows[0], Amount: null }, frozen.Rows[0]] };
    const live = { ...input, Rows: [{ ...input.Rows[0], Amount: '' }, frozen.Rows[0]] };
    expect(CompareSnapshotRows(input, live).ModifiedCells).toBe(1);
    expect(CompareSnapshotRows({ ...input, TotalRowCount: 3 }, live).Complete).toBe(false);
    expect(CompareSnapshotRows(input, { ...live, Columns: live.Columns.slice(1) }).SchemaChanged).toBe(true);
    expect(CompareSnapshotRows(input, { ...live, Rows: [{}, frozen.Rows[0]] }).Complete).toBe(false);
});
