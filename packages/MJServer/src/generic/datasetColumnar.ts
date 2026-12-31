type Cell = string | number | boolean | null | Date;
type Row = Record<string, Cell>;

// Only a proof of a fixed shape. The source, tuple values and output bytes
// are never retained. A changed cache entry must qualify on its own.
const denseArrays = new WeakSet<readonly Row[]>();

function isSupported(value: Cell): boolean {
    if (value === null || typeof value === 'string' || typeof value === 'boolean' || typeof value === 'number') return true;
    // Read the current Date on every serialization. Frozen Dates still allow setTime().
    return value instanceof Date && Object.getPrototypeOf(value) === Date.prototype && Object.isFrozen(value) &&
        // Preserve SQL driver precision metadata while excluding overrides of Date behavior.
        !Reflect.ownKeys(value).some(key => key in Date.prototype);
}

function fixedCells(row: Row, columns: string[]): boolean {
    if (!row || Object.getPrototypeOf(row) !== Object.prototype || !Object.isFrozen(row) || 'toJSON' in row) return false;
    const keys = Object.keys(row);
    if (keys.length !== columns.length) return false;
    for (let i = 0; i < keys.length; i++) {
        if (keys[i] !== columns[i]) return false;
        const cell = Object.getOwnPropertyDescriptor(row, keys[i]);
        if (!cell || !('value' in cell) || !isSupported(cell.value)) return false;
    }
    return true;
}

function denseColumns(rows: readonly Row[]): string[] | undefined {
    if (denseArrays.has(rows)) return Object.keys(rows[0]);
    if (!Object.isFrozen(rows)) return;
    const first = Object.getOwnPropertyDescriptor(rows, 0)?.value;
    if (!first || Object.getPrototypeOf(first) !== Object.prototype) return;
    const columns = Object.keys(first);
    if (!columns.length || columns.some(key => key in Object.prototype)) return;
    for (let i = 0; i < rows.length; i++) {
        const slot = Object.getOwnPropertyDescriptor(rows, i);
        if (!slot || !('value' in slot) || !fixedCells(slot.value, columns)) return;
    }
    denseArrays.add(rows);
    return columns;
}

/** Opt-in dataset transport after protection. A missing key, undefined value,
 * unusual serializer or order change leaves this item in its existing format. */
export function SerializeDenseDatasetRows(rows: readonly Row[]): string | undefined {
    if (rows.length < 2) return; // One row cannot amortize even the column header.
    const columns = denseColumns(rows);
    if (!columns) return;

    const tuples = new Array<Cell[]>(rows.length);
    for (let i = 0; i < rows.length; i++) {
        const row = rows[i];
        const tuple = new Array<Cell>(columns.length);
        for (let j = 0; j < columns.length; j++) tuple[j] = row[columns[j]];
        tuples[i] = tuple;
    }
    return JSON.stringify({ Columns: columns, Rows: tuples });
}
