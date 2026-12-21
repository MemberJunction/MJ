import type { DatasetItemResultType } from '@memberjunction/core';

type Scalar = string | number | boolean | null;
type DatasetRow = Record<string, Scalar>;
type Tuples = { Columns: string[]; Rows: Scalar[][] };
type WireItem = Omit<DatasetItemResultType, 'Results'> & { Results: DatasetRow[] | Tuples };

/** A columnar item is always dense. There is no sentinel, so even a literal
 * omitted-field marker remains data. Reject malformed shapes before publishing. */
function expand({ Columns, Rows }: Tuples): DatasetRow[] {
    if (!Array.isArray(Columns) || !Columns.length || !Array.isArray(Rows) ||
        Columns.some(key => typeof key !== 'string' || key in Object.prototype) ||
        new Set(Columns).size !== Columns.length) {
        throw new Error('Invalid dataset columns');
    }

    const shape: DatasetRow = Object.fromEntries(Columns.map(key => [key, null]));
    return Rows.map(tuple => {
        if (!Array.isArray(tuple) || tuple.length !== Columns.length) throw new Error('Invalid dataset row width');
        const row = { ...shape };
        for (let i = 0; i < Columns.length; i++) {
            const value = tuple[i];
            if (value !== null && typeof value === 'object') throw new Error('Invalid dataset cell');
            row[Columns[i]] = value;
        }
        return row;
    });
}

/** Keep legacy and non-uniform items unchanged, even in a mixed reply. */
export function DecodeDatasetItems(json: string): DatasetItemResultType[] {
    const items: WireItem[] = JSON.parse(json);
    return items.map(item => {
        const rows = item.Results;
        if (Array.isArray(rows) || rows == null) return item as DatasetItemResultType;
        return { ...item, Results: expand(rows) };
    });
}
