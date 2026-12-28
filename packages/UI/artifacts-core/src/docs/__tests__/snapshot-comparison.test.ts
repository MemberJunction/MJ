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

it('matches by primary key and compares nullable companion IDs as values', () => {
    const data = (OwnerID: string | null) => ({
        Columns: [
            { Name: 'OrderNo', DisplayName: 'Order', IsPrimaryKey: true },
            { Name: 'Owner', DisplayName: 'Owner', RecordIDFieldName: 'OwnerID' },
        ],
        Rows: [{ OrderNo: 'A', Owner: 'West', OwnerID }],
        TotalRowCount: 1,
    });
    expect.soft(CompareSnapshotRows(data('x'), data('y'))).toMatchObject({
        Complete: true, AddedRows: 0, RemovedRows: 0, ModifiedCells: 1, UnchangedRows: 0,
    });
    expect(CompareSnapshotRows(data(null), data(null))).toMatchObject({
        Complete: true, ModifiedCells: 0, UnchangedRows: 1,
    });
});

it('detects replacement of a linked record', () => {
    const data = (ID: string) => ({
        Columns: [{
            Name: 'Name',
            DisplayName: 'Name',
            IsNameField: true,
            RecordIDFieldName: 'ID',
        }],
        Rows: [{ ID, Name: 'West' }],
        TotalRowCount: 1,
    });

    const diff = CompareSnapshotRows(data('123'), data('456'));
    expect(diff.UnchangedRows).toBe(0);
});

it('checks hidden composite keys and companion IDs even during positional comparison', () => {
    const row = { Tenant: 'A', LocalKey: 1, OwnerID: 'x', Owner: 'West', RecordID: 'r' };
    const data = {
        Columns: [{ Name: 'Owner', DisplayName: 'Owner', RecordIDFieldName: 'OwnerID' }],
        Rows: [row, row], TotalRowCount: 2,
    };
    for (const change of [{ Tenant: 'B' }, { LocalKey: 2 }, { OwnerID: 'y' }, { RecordID: 's' }]) {
        const live = { ...data, Rows: [row, { ...row, ...change }] };
        expect(CompareSnapshotRows(data, live, ['Tenant', 'LocalKey'])).toMatchObject({
            UnchangedRows: 1, ModifiedCells: 1,
        });
    }
    const missing = { ...data, Rows: [{ Owner: 'West' }, { Owner: 'West' }] };
    expect(CompareSnapshotRows(missing, missing).Complete).toBe(false);
    const unavailable = { ...data, Rows: [{ ...row, RecordID: null }, row] };
    expect(CompareSnapshotRows(unavailable, unavailable).Complete).toBe(false);
});
