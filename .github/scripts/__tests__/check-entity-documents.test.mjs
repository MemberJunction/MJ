import { describe, it, expect } from 'vitest';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { findEntityDocumentViolations, loadRecords } from '../check-entity-documents.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const SCRIPT = resolve(HERE, '..', 'check-entity-documents.mjs');
const REPO_METADATA = resolve(HERE, '..', '..', '..', 'metadata');
const SEARCH_TYPE_ID = 'A0BB24BB-4C77-4C48-9EE5-4D873E6568B9';

const RECORD_DUPLICATE_TYPE_ID = 'ACAECCEC-6A37-EF11-86D4-000D3A4E707E';

// The types this repository ships, so a type the guard cannot resolve fails here as it would in CI.
const TYPES = loadRecords(join(REPO_METADATA, 'entity-document-types'));
const INDEXED = { VectorIndexID: '@lookup:index', VectorDatabaseID: '@lookup:db', AIModelID: '@lookup:model' };
const NO_INDEX = { VectorIndexID: null, VectorDatabaseID: null, AIModelID: null };

/** An Entity Document in MetadataSync's record shape. */
const document = (Name, entity, type, fields = INDEXED) => ({
    file: '.docs.json',
    record: { fields: { Name, EntityID: `@lookup:MJ: Entities.Name=${entity}`, TypeID: `@lookup:MJ: Entity Document Types.Name=${type}`, Status: 'Active', ...fields } },
});
const problems = (documents) => findEntityDocumentViolations(documents, TYPES).map((v) => `${v.name}: ${v.problem}`);

describe('findEntityDocumentViolations', () => {
    it('accepts one indexed Search document per entity', () => {
        expect(problems([document('A', 'MJ: Entities', 'Search'), document('B', 'MJ: Actions', 'Search')])).toEqual([]);
    });

    it.each(['Search', 'Record Duplicate'])('flags an Active %s document without an index, database and model', (type) => {
        const found = problems([document('A', 'MJ: Entities', type, NO_INDEX)]);
        expect(found).toHaveLength(1);
        expect(found[0]).toContain('without VectorIndexID, VectorDatabaseID, AIModelID');
    });

    it.each(['Record Duplicate', 'record duplicate'])('knows type "%s", which the baseline migration seeds and metadata/ does not hold', (type) => {
        expect(problems([document('A', 'MJ: Entities', type)])).toEqual([]);
        expect(problems([document('A', 'MJ: Entities', type, { ...INDEXED, TypeID: RECORD_DUPLICATE_TYPE_ID })])).toEqual([]);
    });

    it('checks a document with no Status, which the database makes Active', () => {
        for (const Status of [undefined, null, '']) {
            expect(problems([document('A', 'MJ: Entities', 'Search', { ...NO_INDEX, Status })])).toHaveLength(1);
        }
    });

    it.each(['Seach', 'Search?create', 'Search&Description=x'])('flags type "%s", which would otherwise switch the rules off', (type) => {
        expect(problems([document('A', 'MJ: Entities', type, NO_INDEX)])).toEqual([expect.stringContaining('does not name a shipped Entity Document Type')]);
    });

    it('counts a blank value as missing', () => {
        expect(problems([document('A', 'MJ: Entities', 'Search', { ...INDEXED, VectorIndexID: '  ' })])[0]).toMatch(/without VectorIndexID$/);
    });

    it('flags a document with no entity once, and not as a second document of "undefined"', () => {
        const noEntity = { ...INDEXED, EntityID: undefined };
        expect(problems([document('A', 'x', 'Search', noEntity), document('B', 'x', 'Search', noEntity)])).toEqual(['A: no EntityID', 'B: no EntityID']);
    });

    it('names only the fields that are missing', () => {
        expect(problems([document('A', 'MJ: Entities', 'Search', { ...INDEXED, AIModelID: null })])[0]).toMatch(/without AIModelID$/);
    });

    it('flags a second Active Search document for an entity, matching the entity case-insensitively', () => {
        const found = problems([document('A', 'MJ: Entities', 'Search'), document('B', 'mj: entities', 'search')]);
        expect(found).toEqual([expect.stringMatching(/^B: a second Active "search" document.*"A"/)]);
    });

    it('leaves alone a document of a type nothing vectorizes, and one that is not Active', () => {
        expect(problems([
            document('Search', 'MJ: Entities', 'Search'),
            document('Canon', 'MJ: Entities', 'Canon', NO_INDEX),
            document('Old', 'MJ: Entities', 'Search', { ...NO_INDEX, Status: 'Inactive' }),
        ])).toEqual([]);
    });

    it('resolves a raw-UUID TypeID case-insensitively, and reports one it cannot resolve', () => {
        const byID = (ID) => document('A', 'MJ: Entities', 'Search', { ...NO_INDEX, TypeID: ID });
        expect(problems([byID(SEARCH_TYPE_ID.toLowerCase())])[0]).toContain('without VectorIndexID');
        expect(problems([byID('00000000-0000-0000-0000-000000000000')])[0]).toContain('does not name a shipped Entity Document Type');
    });
});

describe('check-entity-documents CLI', () => {
    const run = (root) => spawnSync(process.execPath, [SCRIPT, ...(root ? [root] : [])], { encoding: 'utf8' });

    function withMetadata(documents, assert) {
        const root = mkdtempSync(join(tmpdir(), 'entity-documents-'));
        try {
            for (const [dir, name, records] of [['entity-documents', '.docs.json', documents], ['entity-document-types', '.types.json', TYPES]]) {
                mkdirSync(join(root, dir));
                writeFileSync(join(root, dir, name), JSON.stringify(records.map((r) => r.record)));
            }
            assert(run(root));
        } finally {
            rmSync(root, { recursive: true, force: true });
        }
    }

    it('exits 1 and names the document when one breaks the rules', () => {
        withMetadata([document('Broken', 'MJ: Entities', 'Search', NO_INDEX)], (r) => {
            expect(r.status).toBe(1);
            expect(r.stdout).toContain('Broken');
        });
    });

    it('exits 0 when every document fits its type', () => {
        withMetadata([document('Fine', 'MJ: Entities', 'Search')], (r) => expect(r.status).toBe(0));
    });

    it('fails loudly on a metadata root with no documents directory', () => {
        expect(run(join(tmpdir(), 'no-such-metadata-root')).status).not.toBe(0);
    });

    it('passes on the metadata this repository ships, and reads all of it', () => {
        expect(loadRecords(join(REPO_METADATA, 'entity-documents')).length).toBeGreaterThan(0);
        expect(findEntityDocumentViolations(
            loadRecords(join(REPO_METADATA, 'entity-documents')), loadRecords(join(REPO_METADATA, 'entity-document-types')),
        )).toEqual([]);
        expect(run().status).toBe(0);
    });
});
