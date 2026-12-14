import { describe, it, expect } from 'vitest';
import { DiscoverFromStream, PickKeyFromStats } from '../StreamingDiscovery.js';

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
