/**
 * @fileoverview A produced child that matches a row already in the database (by source and URL) and has no parent yet
 * is ADOPTED: the row becomes the producer's child (`ParentID`), as a structural write that changes no stage and no
 * vector. A row that already has a parent keeps it, and a row is never made its own child.
 */
import { describe, expect, it } from 'vitest';
import { WorkingRecord, WorkingRecordIdentity } from '@memberjunction/content-pipeline-base';
import { WorkingRecordCommitter } from '../WorkingRecordCommitter.js';

const HASH = 'a'.repeat(64);
const ITEM_FIELDS = ['ID', 'URL', 'Name', 'Text', 'Checksum', 'FieldConfidence', 'ParentID', 'ExtractionStatus', 'TaggingStatus', 'SegmentationStatus', 'EmbeddingStatus', 'DeleteStatus'];

/** A stored row as the entity object the committer loads, counting saves. */
function storedRow(values: Record<string, unknown>): { stored: Record<string, unknown>; saves: () => number; entity: unknown } {
    let saves = 0;
    const stored: Record<string, unknown> = { ...values };
    const target: Record<string, unknown> = {
        Fields: ITEM_FIELDS.map((Name) => ({ Name })),
        InnerLoad: async () => true,
        Save: async () => {
            saves++;
            return true;
        },
        NewRecord: () => {},
    };
    const entity = new Proxy(target, {
        get: (t, prop: string) => (prop in t ? t[prop] : stored[prop]),
        set: (t, prop: string, value: unknown) => {
            if (prop in t) t[prop] = value;
            else stored[prop] = value;
            return true;
        },
    });
    return { stored, saves: () => saves, entity };
}

/** A committer over one stored row that every match finds. */
function committerOver(entity: unknown, matchedID: string): WorkingRecordCommitter {
    const provider = {
        RunView: async (params: { ExtraFilter: string }) =>
            params.ExtraFilter.includes("DeleteStatus='Pending'") ? { Success: true, Results: [] } : { Success: true, Results: [{ ID: matchedID }] },
        GetEntityObject: async () => entity,
    };
    return new WorkingRecordCommitter(provider as never, {} as never);
}

/** A complete, embedded top-level item: what the old manifest expansion wrote. */
function legacyRow(overrides: Record<string, unknown> = {}) {
    return storedRow({
        ID: 'ROW-1',
        URL: 'https://x.test/row-1',
        Checksum: HASH,
        ParentID: null,
        ExtractionStatus: 'Complete',
        TaggingStatus: 'Complete',
        SegmentationStatus: 'Complete',
        EmbeddingStatus: 'Complete',
        ...overrides,
    });
}

/** The child a re-expanded sheet produces for that row, link-only (as Discover would list it). */
function rowChild(withChecksum = false): WorkingRecord {
    const child = new WorkingRecord(new WorkingRecordIdentity('Content Item', 'https://x.test/row-1'));
    if (withChecksum) {
        child.SetExtension('Pipeline', 'checksum', HASH);
    }
    return child;
}

const SHEET_DEFAULTS = { ContentSourceID: 'S1', ParentID: 'SHEET-1', ContentItemID: 'SHEET-1' };

describe('a re-expanded producer adopts the rows it lists that have no parent', () => {
    it('links a top-level row to the producer (a link-only child is still re-read by Extract, as without adoption)', async () => {
        const { stored, entity } = legacyRow();
        const result = await committerOver(entity, 'ROW-1').CommitChild(rowChild(), SHEET_DEFAULTS, 'ExtractionStatus', 'Pending');

        expect(stored.ParentID).toBe('SHEET-1');
        expect(result.ColumnsWritten).toContain('ParentID');
        // Adoption is not a content or metadata change: the item is not sent back to Segment or Embed.
        expect(stored.SegmentationStatus).toBe('Complete');
        expect(stored.EmbeddingStatus).toBe('Complete');
    });

    it('saves the adoption alone for a child produced with unchanged content: no stage reset, no vector refresh', async () => {
        const { stored, saves, entity } = legacyRow();
        const result = await committerOver(entity, 'ROW-1').CommitChild(rowChild(true), SHEET_DEFAULTS, 'ExtractionStatus', 'Complete');

        expect(stored.ParentID).toBe('SHEET-1');
        expect(saves()).toBe(1);
        expect(result.ColumnsWritten).toEqual(['ParentID']);
        expect(stored.EmbeddingStatus).toBe('Complete');
    });

    it('never moves a row that already has a parent', async () => {
        const { stored, saves, entity } = legacyRow({ ParentID: 'OTHER-SHEET' });
        const result = await committerOver(entity, 'ROW-1').CommitChild(rowChild(true), SHEET_DEFAULTS, 'ExtractionStatus', 'Complete');

        expect(stored.ParentID).toBe('OTHER-SHEET');
        expect(saves()).toBe(0);
        expect(result.ColumnsWritten).toEqual([]);
    });

    it('never makes a row its own child (a producer that lists its own address)', async () => {
        const { stored, saves, entity } = legacyRow({ ID: 'SHEET-1' });
        await committerOver(entity, 'SHEET-1').CommitChild(rowChild(true), SHEET_DEFAULTS, 'ExtractionStatus', 'Complete');

        expect(stored.ParentID).toBeNull();
        expect(saves()).toBe(0);
    });

    it('adopts nothing for an item a source discovered (no producing item, so no link to give)', async () => {
        const { stored, saves, entity } = legacyRow();
        await committerOver(entity, 'ROW-1').CommitChild(rowChild(true), { ContentSourceID: 'S1' }, 'ExtractionStatus', 'Complete');

        expect(stored.ParentID).toBeNull();
        expect(saves()).toBe(0);
    });
});
