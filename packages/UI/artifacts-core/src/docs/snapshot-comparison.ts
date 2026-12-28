import type { BlockRecord, FrozenBlockSnapshot } from './document-blocks.js';

type SnapshotData = Pick<FrozenBlockSnapshot, 'Rows' | 'Columns' | 'TotalRowCount'>;

export interface SnapshotComparison {
    AddedRows: number;
    RemovedRows: number;
    ModifiedCells: number;
    UnchangedRows: number;
    SampleDiffs: Array<{
        Kind: 'added' | 'removed' | 'modified';
        RowLabel: string;
        Summary: string;
    }>;
    LiveRowCount: number;
    FrozenRowCount: number;
    SchemaChanged: boolean;
    Complete: boolean;
}

/** Keep the inline drift preview short while still counting every change. */
const sampleLimit = 6;

/** Prefer the full primary key. Never overwrite a duplicate or treat an arbitrary first column as a key. */
function keyedRows(rows: BlockRecord[], keys: string[]): Map<string, BlockRecord> | null {
    if (!keys.length) return null;
    const result = new Map<string, BlockRecord>();
    for (const row of rows) {
        const parts = keys.map(key => row[key]);
        if (parts.some(value => value == null)) return null;
        const key = JSON.stringify(parts);
        if (result.has(key)) return null;
        result.set(key, row);
    }
    return result;
}

function positionalRows(rows: BlockRecord[]): Map<string, BlockRecord> {
    return new Map(rows.map((row, index) => [`Row ${index + 1}`, row]));
}

function hasCompleteCoverage(data: SnapshotData): boolean {
    return data.Rows.length === data.TotalRowCount && data.Columns.length > 0 &&
        new Set(data.Columns.map(column => column.Name)).size === data.Columns.length &&
        data.Rows.every(row => data.Columns.every(column => Object.hasOwn(row, column.Name)));
}

/** Compare only the two viewer-projected datasets. A partial comparison cannot establish equivalence. */
export function CompareSnapshotRows(frozen: SnapshotData, live: SnapshotData): SnapshotComparison {
    const liveFields = new Map(live.Columns.map(column => [column.Name, column]));
    const shared = frozen.Columns.filter(column => liveFields.has(column.Name));
    const keys = shared.filter(column => column.IsPrimaryKey).map(column => column.Name);
    const frozenIndex = keyedRows(frozen.Rows, keys);
    const liveIndex = keyedRows(live.Rows, keys);
    const before = frozenIndex && liveIndex ? frozenIndex : positionalRows(frozen.Rows);
    const after = frozenIndex && liveIndex ? liveIndex : positionalRows(live.Rows);
    const result: SnapshotComparison = {
        AddedRows: 0, RemovedRows: 0, ModifiedCells: 0, UnchangedRows: 0, SampleDiffs: [],
        LiveRowCount: live.Rows.length, FrozenRowCount: frozen.Rows.length,
        SchemaChanged: shared.length !== frozen.Columns.length || shared.length !== live.Columns.length ||
            shared.some(column => column.Type !== liveFields.get(column.Name)?.Type),
        Complete: hasCompleteCoverage(frozen) && hasCompleteCoverage(live),
    };
    const sample = (Kind: SnapshotComparison['SampleDiffs'][number]['Kind'], RowLabel: string, Summary: string): void => {
        if (result.SampleDiffs.length < sampleLimit) result.SampleDiffs.push({ Kind, RowLabel, Summary });
    };
    for (const [key, row] of after) {
        const previous = before.get(key);
        if (!previous) {
            result.AddedRows++;
            sample('added', key, 'Added since the snapshot was frozen.');
            continue;
        }
        const changed = shared.filter(({ Name }) => JSON.stringify(previous[Name]) !== JSON.stringify(row[Name]));
        if (changed.length) {
            result.ModifiedCells += changed.length;
            sample('modified', key, changed.map(column => column.Name).join(', '));
        } else {
            result.UnchangedRows++;
        }
    }
    for (const key of before.keys()) {
        if (after.has(key)) continue;
        result.RemovedRows++;
        sample('removed', key, 'Absent from current results.');
    }
    return result;
}
