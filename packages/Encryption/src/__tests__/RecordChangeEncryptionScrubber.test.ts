import { describe, it, expect, vi, beforeEach } from 'vitest';
import { ENCRYPTED_SENTINEL } from '@memberjunction/global';

const { mockRunViewFn, mockGetSystemUserFn } = vi.hoisted(() => ({
    mockRunViewFn: vi.fn(),
    mockGetSystemUserFn: vi.fn(),
}));

vi.mock('@memberjunction/core', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@memberjunction/core')>();
    return {
        ...actual,
        LogError: vi.fn(),
        RunView: class {
            public static FromMetadataProvider() {
                return { RunView: mockRunViewFn };
            }
        },
        WellKnownUserSource: { Instance: { GetSystemUser: mockGetSystemUserFn } },
    };
});

vi.mock('../EncryptionEngine', () => ({
    EncryptionEngine: {
        Instance: {
            Config: vi.fn().mockResolvedValue(undefined),
            GetKeyMarker: vi.fn().mockReturnValue('$ENC$'),
        },
    },
}));

import { EntityInfo, type IMetadataProvider } from '@memberjunction/core';
import { RecordChangeEncryptionScrubber } from '../RecordChangeEncryptionScrubber';

const ENTITY_ID = 'E4000000-0000-0000-0000-000000000001';
const SYSTEM_USER = { ID: '00000000-0000-0000-0000-000000000001', Name: 'System' };

type FakeRow = {
    ID: string;
    Type: string;
    ChangesJSON: string;
    ChangesDescription: string;
    FullRecordJSON: string;
    Save: ReturnType<typeof vi.fn>;
};

function makeEntity(): EntityInfo {
    return new EntityInfo({
        ID: ENTITY_ID,
        Name: 'Vault Items',
        SchemaName: 'dbo',
        BaseTable: 'VaultItem',
        BaseView: 'vwVaultItems',
        Fields: [
            { ID: 'v-id', EntityID: ENTITY_ID, Sequence: 1, Name: 'ID', Entity: 'Vault Items', Type: 'uniqueidentifier', IsPrimaryKey: true },
            { ID: 'v-label', EntityID: ENTITY_ID, Sequence: 2, Name: 'Label', Entity: 'Vault Items', Type: 'nvarchar' },
            { ID: 'v-secret', EntityID: ENTITY_ID, Sequence: 3, Name: 'SecretValue', Entity: 'Vault Items', Type: 'nvarchar', Encrypt: true, EncryptionKeyID: 'key-1' },
        ],
    });
}

function makeRow(id: string, values: Partial<Omit<FakeRow, 'ID' | 'Save'>>): FakeRow {
    return {
        ID: id,
        Type: 'Update',
        ChangesJSON: '',
        ChangesDescription: '',
        FullRecordJSON: '',
        ...values,
        Save: vi.fn().mockResolvedValue(true),
    };
}

function providerFor(entity: EntityInfo): IMetadataProvider {
    return { Entities: [entity] } as Partial<IMetadataProvider> as IMetadataProvider;
}

describe('RecordChangeEncryptionScrubber row handling', () => {
    let entity: EntityInfo;

    beforeEach(() => {
        vi.clearAllMocks();
        entity = makeEntity();
        mockGetSystemUserFn.mockResolvedValue(SYSTEM_USER);
    });

    function serveRows(rows: FakeRow[]): void {
        mockRunViewFn.mockImplementation(async (params: { ExtraFilter?: string }) => ({
            Success: true,
            Results: (params.ExtraFilter ?? '').includes('ID >') ? [] : rows,
        }));
    }

    it('leaves a row needing no change alone even when its stored JSON text differs from re-serialized JSON', async () => {
        const row = makeRow('rc-slash', {
            FullRecordJSON: '{"ID":"v-1","Label":"a\\/b","SecretValue":null}',
            ChangesJSON: '{"Label":{"field":"Label","oldValue":"x\\/y","newValue":"a\\/b"}}',
            ChangesDescription: 'Label changed from x/y to a/b',
        });
        serveRows([row]);

        const result = await new RecordChangeEncryptionScrubber().Scrub(providerFor(entity), { DryRun: false });

        expect(result.RowsNeedingScrub).toBe(0);
        expect(result.RowsFailed).toBe(0);
        expect(row.Save).not.toHaveBeenCalled();
    });

    it('counts a row whose JSON cannot be read as failed, lists its ID, and does not report success', async () => {
        const badFull = makeRow('rc-bad-full', { FullRecordJSON: '{not json' });
        const badChanges = makeRow('rc-bad-changes', { ChangesJSON: '[1,2]' });
        serveRows([badFull, badChanges]);

        const dryRun = await new RecordChangeEncryptionScrubber().Scrub(providerFor(entity), { DryRun: true });

        expect(dryRun.Success).toBe(false);
        expect(dryRun.RowsFailed).toBe(2);
        expect(dryRun.FailedRecordChangeIDs).toEqual(['rc-bad-full', 'rc-bad-changes']);
        expect(dryRun.Entities[0].FailedRecordChangeIDs).toEqual(['rc-bad-full', 'rc-bad-changes']);
        expect(badFull.Save).not.toHaveBeenCalled();
    });

    it('rewrites only the description when ChangesJSON is already masked but the description is not', async () => {
        const fullRecordJSON = JSON.stringify({ ID: 'v-1', SecretValue: ENCRYPTED_SENTINEL });
        const changesJSON = JSON.stringify({ SecretValue: { field: 'SecretValue', oldValue: ENCRYPTED_SENTINEL, newValue: ENCRYPTED_SENTINEL } });
        const row = makeRow('rc-desc', { FullRecordJSON: fullRecordJSON, ChangesJSON: changesJSON, ChangesDescription: 'SecretValue changed from old to new' });
        serveRows([row]);

        const result = await new RecordChangeEncryptionScrubber().Scrub(providerFor(entity), { DryRun: false });

        expect(result.RowsScrubbed).toBe(1);
        expect(row.ChangesJSON).toBe(changesJSON);
        expect(row.FullRecordJSON).toBe(fullRecordJSON);
        expect(row.ChangesDescription).toBe(`SecretValue changed from ${ENCRYPTED_SENTINEL} to ${ENCRYPTED_SENTINEL}`);
    });

    it('replaces a plain-value ChangesJSON entry whole and handles a null entry', async () => {
        const row = makeRow('rc-plain', {
            ChangesJSON: JSON.stringify({ SecretValue: 'clear-value', Label: null }),
            ChangesDescription: '',
        });
        const nullEntry = makeRow('rc-null', {
            ChangesJSON: JSON.stringify({ SecretValue: null, Label: { field: 'Label', oldValue: 'A', newValue: 'B' } }),
            ChangesDescription: 'Label changed from A to B',
        });
        serveRows([row, nullEntry]);

        const result = await new RecordChangeEncryptionScrubber().Scrub(providerFor(entity), { DryRun: false });

        expect(result.RowsFailed).toBe(0);
        expect(JSON.parse(row.ChangesJSON)).toEqual({ SecretValue: ENCRYPTED_SENTINEL, Label: null });
        expect(row.Save).toHaveBeenCalledTimes(1);
        expect(nullEntry.Save).not.toHaveBeenCalled();
    });

    it('counts rows needing a change in a dry run but never saves them', async () => {
        const row = makeRow('rc-dry', {
            ChangesJSON: JSON.stringify({ SecretValue: 'clear-value' }),
            ChangesDescription: '',
        });
        serveRows([row]);

        const result = await new RecordChangeEncryptionScrubber().Scrub(providerFor(entity), { DryRun: true });

        expect(result.RowsNeedingScrub).toBe(1);
        expect(result.RowsScrubbed).toBe(0);
        expect(row.Save).not.toHaveBeenCalled();
    });

    it('pages by ID keyset when a field name is given', async () => {
        const first = makeRow('rc-1', {});
        const second = makeRow('rc-2', {});
        const filters: string[] = [];
        mockRunViewFn.mockImplementation(async (params: { ExtraFilter?: string; StartRow?: number }) => {
            filters.push(params.ExtraFilter ?? '');
            expect(params.StartRow).toBeUndefined();
            const filter = params.ExtraFilter ?? '';
            if (filter.includes("ID > 'rc-2'") || filters.length > 3) {
                return { Success: true, Results: [] };
            }
            return { Success: true, Results: filter.includes("ID > 'rc-1'") ? [second] : [first] };
        });

        await new RecordChangeEncryptionScrubber().Scrub(providerFor(entity), {
            DryRun: true, BatchSize: 1, EntityID: ENTITY_ID, FieldName: 'Label',
        });

        expect(filters[1]).toContain("ID > 'rc-1'");
        expect(filters[2]).toContain("ID > 'rc-2'");
    });
});
