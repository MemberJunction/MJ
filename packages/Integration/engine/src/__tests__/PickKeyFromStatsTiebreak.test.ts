import { describe, it, expect, vi } from 'vitest';
import { DiscoverFromStream, PickKeyFromStats, PickPrimaryKeyFromStats } from '../StreamingDiscovery.js';

describe('PickKeyFromStats deterministic primary-key tie-breaking', () => {
    it('prefers <objectName>id over versionnumber and name when all tie at 100% distinct', async () => {
        const rows = Array.from({ length: 50 }, (_, i) => ({
            versionnumber: 100000 + i,
            name: `Org ${i}`,
            accountid: `00000000-0000-0000-0000-${String(i).padStart(12, '0')}`,
        }));
        const scan = await DiscoverFromStream(rows);
        const verdict = PickKeyFromStats(scan.Columns, scan.RowSamples, { ObjectName: 'account' });
        expect(verdict.Fields).toEqual(['accountid']);
    });

    it('prefers contactid over address1_addressid and versionnumber regardless of JSON key order', async () => {
        const rows = Array.from({ length: 50 }, (_, i) => ({
            address1_addressid: `11111111-0000-0000-0000-${String(i).padStart(12, '0')}`,
            versionnumber: 200000 + i,
            contactid: `22222222-0000-0000-0000-${String(i).padStart(12, '0')}`,
        }));
        const scan = await DiscoverFromStream(rows);
        const verdict = PickKeyFromStats(scan.Columns, scan.RowSamples, { ObjectName: 'contact' });
        expect(verdict.Fields).toEqual(['contactid']);
    });

    it('prefers pa_committeememberid over Dataverse lookup _pa_contactid_value and createdon', async () => {
        const rows = Array.from({ length: 50 }, (_, i) => ({
            _pa_contactid_value: `33333333-0000-0000-0000-${String(i).padStart(12, '0')}`,
            createdon: `2026-01-01T00:00:${String(i).padStart(2, '0')}Z`,
            pa_committeememberid: `44444444-0000-0000-0000-${String(i).padStart(12, '0')}`,
        }));
        const scan = await DiscoverFromStream(rows);
        const verdict = PickKeyFromStats(scan.Columns, scan.RowSamples, { ObjectName: 'pa_committeemember' });
        expect(verdict.Fields).toEqual(['pa_committeememberid']);
    });

    it('does not slice an exact primary key out of the 15-candidate cap on wide tables', async () => {
        const rows = Array.from({ length: 50 }, (_, i) => {
            const row: Record<string, unknown> = {};
            for (let c = 0; c < 18; c++) {
                row[`extra_unique_${c}`] = `val-${c}-${i}`;
            }
            row.versionnumber = 300000 + i;
            row.pa_chapterid = `55555555-0000-0000-0000-${String(i).padStart(12, '0')}`;
            return row;
        });
        const scan = await DiscoverFromStream(rows);
        const verdict = PickKeyFromStats(scan.Columns, scan.RowSamples, { ObjectName: 'pa_chapter' });
        expect(verdict.Fields).toEqual(['pa_chapterid']);
    });

    it('even without ObjectName, prefers id over versionnumber, createdon, and lookup _*_value columns', async () => {
        const rows = Array.from({ length: 50 }, (_, i) => ({
            versionnumber: 400000 + i,
            createdon: `2026-02-01T00:00:${String(i).padStart(2, '0')}Z`,
            _ownerid_value: `66666666-0000-0000-0000-${String(i).padStart(12, '0')}`,
            id: `77777777-0000-0000-0000-${String(i).padStart(12, '0')}`,
        }));
        const scan = await DiscoverFromStream(rows);
        const verdict = PickKeyFromStats(scan.Columns, scan.RowSamples);
        expect(verdict.Fields).toEqual(['id']);
    });

    it('honors a caller-supplied NameRank tie-breaker', async () => {
        const rows = Array.from({ length: 50 }, (_, i) => ({
            id: `a-${i}`,
            custom_pk: `b-${i}`,
        }));
        const scan = await DiscoverFromStream(rows);
        const verdict = PickKeyFromStats(scan.Columns, scan.RowSamples, {
            NameRank: (name) => (name === 'custom_pk' ? 1000 : 0),
        });
        expect(verdict.Fields).toEqual(['custom_pk']);
    });
});

/** Every ordering of a short column list. */
function permutations<T>(items: T[]): T[][] {
    if (items.length <= 1) return [items];
    return items.flatMap((item, i) =>
        permutations([...items.slice(0, i), ...items.slice(i + 1)]).map(rest => [item, ...rest]));
}

/** Rows where every listed column is unique, built in the given column order. */
function uniqueRows(columns: string[], count = 50): Array<Record<string, unknown>> {
    return Array.from({ length: count }, (_, i) =>
        Object.fromEntries(columns.map((name, c) => [name, `v${c}-${i}`])));
}

async function pickKey(
    columns: string[],
    opts: Parameters<typeof PickKeyFromStats>[2] = {},
    count = 50,
): Promise<string[] | null> {
    const scan = await DiscoverFromStream(uniqueRows(columns, count));
    return PickKeyFromStats(scan.Columns, scan.RowSamples, opts).Fields;
}

describe('DefaultPkNameRank — a source ID column in any letter case', () => {
    it.each([
        { columns: ['ID', 'CustomerID', 'Status'], key: 'ID' },
        { columns: ['Id', 'CustomerId', 'Status'], key: 'Id' },
        { columns: ['Id', 'AccountId', 'Amount'], key: 'Id' },
        { columns: ['Guid', 'AccountID', 'Total'], key: 'Guid' },
        { columns: ['Pk', 'batch_id', 'Label'], key: 'Pk' },
    ])('picks $key from $columns in every column order', async ({ columns, key }) => {
        for (const order of permutations(columns)) {
            expect(await pickKey(order)).toEqual([key]);
        }
    });
});

describe('DefaultPkNameRank — object name forms', () => {
    it.each([
        { objectName: 'systemusers', columns: ['azureactivedirectoryobjectid', 'systemuserid'], key: 'systemuserid' },
        { objectName: 'opportunities', columns: ['accountid', 'opportunityid'], key: 'opportunityid' },
        { objectName: 'addresses', columns: ['account_id', 'address_id'], key: 'address_id' },
        { objectName: 'v2/orders', columns: ['customer_id', 'order_id'], key: 'order_id' },
        { objectName: 'crm.Account', columns: ['aadobjectid', 'accountid'], key: 'accountid' },
    ])('matches $key for object "$objectName"', async ({ objectName, columns, key }) => {
        expect(await pickKey(columns, { ObjectName: objectName })).toEqual([key]);
    });
});

describe('PickKeyFromStats — columns the engine added to the sample', () => {
    it('ranks a synthetic column below every source column, and keeps it as the last resort', async () => {
        expect(await pickKey(['ID', 'ref'], { SyntheticColumns: ['ID'] })).toEqual(['ref']);

        const rows = Array.from({ length: 50 }, (_, i) => ({ ID: `hash-${i}`, status: i % 2 ? 'open' : 'closed' }));
        const scan = await DiscoverFromStream(rows);
        expect(PickKeyFromStats(scan.Columns, scan.RowSamples, { SyntheticColumns: ['ID'] }).Fields).toEqual(['ID']);
    });
});

describe('PickKeyFromStats — the full-scan distinct count decides before the name rank', () => {
    it('prefers a column unique over the whole scan to one that repeats after the row sample', async () => {
        const sampleRows = 2000;
        const rows = Array.from({ length: 3000 }, (_, i) => ({
            contact_id: `c-${i % sampleRows}`,
            record_number: `r-${i}`,
        }));
        const scan = await DiscoverFromStream(rows);
        expect(scan.RowSamples).toHaveLength(sampleRows);
        expect(PickKeyFromStats(scan.Columns, scan.RowSamples).Fields).toEqual(['record_number']);
    });
});

describe('PickKeyFromStats — the final name tie-break', () => {
    it('does not depend on the host locale', async () => {
        const localeCompare = vi.spyOn(String.prototype, 'localeCompare');
        try {
            expect(await pickKey(['zoneid', 'aadobjectid'])).toEqual(['aadobjectid']);
            expect(localeCompare).not.toHaveBeenCalled();
        } finally {
            localeCompare.mockRestore();
        }
    });
});

describe('PickPrimaryKeyFromStats — the soft pick on a sample below the significance floor', () => {
    it('uses the default name rank, so id wins over customer_id', async () => {
        const scan = await DiscoverFromStream(uniqueRows(['customer_id', 'id'], 30));
        expect(PickPrimaryKeyFromStats(scan.Columns).Field).toBe('id');
    });

    it('does not pick a synthetic column over a source column', async () => {
        const scan = await DiscoverFromStream(uniqueRows(['ID', 'order_code'], 30));
        expect(PickPrimaryKeyFromStats(scan.Columns, { SyntheticColumns: ['ID'] }).Field).toBe('order_code');
    });
});
