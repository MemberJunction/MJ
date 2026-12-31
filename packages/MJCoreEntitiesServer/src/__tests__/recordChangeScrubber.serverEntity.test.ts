/**
 * Runs `RecordChangeEncryptionScrubber` against real `MJRecordChangeEntityServer` rows, so every
 * row update goes through the server class's own `Save` → `CheckPermissions` validation. Only the
 * data provider's final `Save` (the database write) and the row query are stubbed.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import {
    BaseEntity,
    EntityInfo,
    EntityUserPermissionInfo,
    RunView,
    UserInfo,
    WellKnownUserSource,
    type IEntityDataProvider,
    type IMetadataProvider,
} from '@memberjunction/core';
import { ENCRYPTED_SENTINEL, UUIDsEqual } from '@memberjunction/global';
import { EncryptionEngine, RecordChangeEncryptionScrubber } from '@memberjunction/encryption';
import { MJRecordChangeEntityServer } from '../custom/MJRecordChangeEntityServer.server';

const TARGET_ENTITY_ID = 'E5000000-0000-0000-0000-000000000001';
const RECORD_CHANGES_ENTITY_ID = 'E5000000-0000-0000-0000-000000000002';
const SYSTEM_USER = new UserInfo(null, { ID: '00000000-0000-0000-0000-0000000000AA', Name: 'System', Email: 'system@example.com', IsActive: true, Type: 'User', UserRoles: [] });
const LONG_TEXT = 'L'.repeat(240);

type RowValues = {
    ID: string;
    Type?: 'Create' | 'Update' | 'Delete' | 'Snapshot';
    ChangesJSON?: string;
    ChangesDescription?: string;
    FullRecordJSON?: string;
};

function field(sequence: number, name: string, type: string, extra: Record<string, unknown> = {}): Record<string, unknown> {
    return {
        ID: `rcf-${sequence}`, EntityID: RECORD_CHANGES_ENTITY_ID, Sequence: sequence, Name: name,
        Entity: 'MJ: Record Changes', Type: type, AllowUpdateAPI: true, AllowsNull: true, ...extra,
    };
}

function recordChangesEntityInfo(): EntityInfo {
    return new EntityInfo({
        ID: RECORD_CHANGES_ENTITY_ID, Name: 'MJ: Record Changes', SchemaName: '__mj', BaseTable: 'RecordChange',
        BaseView: 'vwRecordChanges', IncludeInAPI: true, AllowCreateAPI: true, AllowUpdateAPI: true,
        Fields: [
            field(1, 'ID', 'uniqueidentifier', { IsPrimaryKey: true, AllowsNull: false }),
            field(2, 'EntityID', 'uniqueidentifier'),
            field(3, 'RecordID', 'nvarchar', { Length: 1500 }),
            field(4, 'Type', 'nvarchar', { Length: 40 }),
            field(5, 'Source', 'nvarchar', { Length: 40 }),
            field(6, 'ChangesJSON', 'nvarchar', { Length: -1 }),
            field(7, 'ChangesDescription', 'nvarchar', { Length: -1 }),
            field(8, 'FullRecordJSON', 'nvarchar', { Length: -1 }),
            field(9, 'Status', 'nvarchar', { Length: 100 }),
            field(10, 'Comments', 'nvarchar', { Length: -1 }),
        ],
    });
}

function targetEntityInfo(): EntityInfo {
    const f = (sequence: number, name: string, extra: Record<string, unknown> = {}) => ({
        ID: `tf-${sequence}`, EntityID: TARGET_ENTITY_ID, Sequence: sequence, Name: name, Entity: 'MJ: Credentials',
        Type: 'nvarchar', ...extra,
    });
    return new EntityInfo({
        ID: TARGET_ENTITY_ID, Name: 'MJ: Credentials', SchemaName: '__mj', BaseTable: 'Credential', BaseView: 'vwCredentials',
        Fields: [
            f(1, 'ID', { Type: 'uniqueidentifier', IsPrimaryKey: true }),
            f(2, 'Name'),
            f(3, 'IsActive', { Type: 'bit' }),
            f(4, 'Values', { Encrypt: true, EncryptionKeyID: 'key-1' }),
        ],
    });
}

/** The data provider: serves target metadata to the server class and records the rows written. */
class StubProvider {
    public readonly Written: Array<Record<string, unknown>> = [];
    public readonly Authorizations = [];
    public readonly ProviderType = 'Database';
    constructor(private readonly target: EntityInfo) {}
    public get Entities(): EntityInfo[] {
        return [this.target];
    }
    public EntityByID(id: string): EntityInfo | undefined {
        return UUIDsEqual(id, this.target.ID) ? this.target : undefined;
    }
    public async Save(entity: BaseEntity): Promise<Record<string, unknown>> {
        const data = entity.GetAll();
        this.Written.push(data);
        return data;
    }
}

describe('RecordChangeEncryptionScrubber through the real MJRecordChangeEntityServer', () => {
    let rcInfo: EntityInfo;
    let target: EntityInfo;
    let provider: StubProvider;
    let rows: MJRecordChangeEntityServer[];

    async function makeRow(values: RowValues): Promise<MJRecordChangeEntityServer> {
        const row = new MJRecordChangeEntityServer(rcInfo, provider as unknown as IEntityDataProvider);
        await row.LoadFromData({
            EntityID: TARGET_ENTITY_ID, RecordID: 'rec-1', Type: 'Update', Source: 'Internal', Status: 'Complete',
            ChangesJSON: '', ChangesDescription: '', FullRecordJSON: '', Comments: null, ...values,
        });
        row.ContextCurrentUser = SYSTEM_USER;
        return row;
    }

    function serveRowsByKeyset(): void {
        vi.spyOn(RunView, 'FromMetadataProvider').mockReturnValue({
            RunView: vi.fn(async (params: { ExtraFilter?: string }) => {
                const match = /ID > '([^']+)'/.exec(params.ExtraFilter ?? '');
                const after = match ? match[1] : null;
                const page = after ? rows.filter((r) => r.ID > after) : rows;
                return { Success: true, Results: page };
            }),
        } as unknown as RunView);
    }

    async function scrub(dryRun: boolean = false) {
        return new RecordChangeEncryptionScrubber().Scrub(provider as unknown as IMetadataProvider, { DryRun: dryRun });
    }

    beforeEach(() => {
        rcInfo = recordChangesEntityInfo();
        target = targetEntityInfo();
        provider = new StubProvider(target);
        rows = [];
        const grant = new EntityUserPermissionInfo();
        grant.CanCreate = true; grant.CanRead = true; grant.CanUpdate = true; grant.CanDelete = false;
        vi.spyOn(rcInfo, 'GetUserPermisions').mockReturnValue(grant);
        vi.spyOn(WellKnownUserSource.Instance, 'GetSystemUser').mockResolvedValue(SYSTEM_USER);
        vi.spyOn(WellKnownUserSource.Instance, 'IsSystemUser').mockImplementation((u) => Boolean(u && u.ID === SYSTEM_USER.ID));
        vi.spyOn(EncryptionEngine.Instance, 'Config').mockResolvedValue(undefined);
        vi.spyOn(EncryptionEngine.Instance, 'GetKeyMarker').mockReturnValue('$ENC$');
        serveRowsByKeyset();
    });

    afterEach(() => {
        vi.restoreAllMocks();
    });

    it('does not write a normal row needing no change, even when its stored JSON escapes "/" as "\\/"', async () => {
        rows = [await makeRow({
            ID: 'A0000000-0000-0000-0000-000000000001',
            FullRecordJSON: '{"ID":"c-1","Name":"https:\\/\\/example.com\\/a","Values":"$ENC$key-1$AES-256-GCM$iv$ct$tag"}',
            ChangesJSON: '{"Name":{"field":"Name","oldValue":"a\\/b","newValue":"https:\\/\\/example.com\\/a"}}',
            ChangesDescription: 'Name changed from a/b to https://example.com/a',
        })];

        const dryRun = await scrub(true);
        const committed = await scrub(false);

        expect(dryRun.RowsNeedingScrub).toBe(0);
        expect(committed.Success).toBe(true);
        expect(committed.RowsNeedingScrub).toBe(0);
        expect(provider.Written).toHaveLength(0);
    });

    it('handles every row shape the server validation used to refuse, then finds nothing on a second run', async () => {
        rows = [
            await makeRow({
                ID: 'B0000000-0000-0000-0000-000000000001',
                ChangesJSON: JSON.stringify({
                    Name: { field: 'Name', oldValue: 'short', newValue: LONG_TEXT },
                    Values: { field: 'Values', oldValue: 'old-v', newValue: 'new-v' },
                }),
                ChangesDescription: `Name changed from short to ${LONG_TEXT}\nValues changed from old-v to new-v`,
            }),
            await makeRow({
                ID: 'B0000000-0000-0000-0000-000000000002',
                ChangesJSON: JSON.stringify({
                    IsActive: { field: 'IsActive', oldValue: false, newValue: true },
                    Name: { field: 'Name', oldValue: '', newValue: 'Named' },
                    Values: { field: 'Values', oldValue: 'old-v', newValue: 'new-v' },
                }),
                ChangesDescription: 'IsActive set to true\nName set to Named\nValues changed from old-v to new-v',
            }),
            await makeRow({
                ID: 'B0000000-0000-0000-0000-000000000003',
                ChangesJSON: JSON.stringify({ Values: { field: 'Values', oldValue: '', newValue: 'new-v' } }),
                ChangesDescription: 'Values set to new-v',
                FullRecordJSON: JSON.stringify({ ID: 'c-3', Values: 'new-v' }),
            }),
            await makeRow({
                ID: 'B0000000-0000-0000-0000-000000000004',
                ChangesJSON: JSON.stringify({ Values: 'plain-entry-value', Name: { field: 'Name', oldValue: 'A', newValue: 'B' } }),
                ChangesDescription: 'Name changed from A to B',
            }),
            await makeRow({
                ID: 'B0000000-0000-0000-0000-000000000005',
                ChangesJSON: JSON.stringify({ Values: { field: 'Values', oldValue: ENCRYPTED_SENTINEL, newValue: ENCRYPTED_SENTINEL } }),
                ChangesDescription: 'Values changed from old-v to new-v',
            }),
        ];

        const first = await scrub(false);

        expect(first.FailedRecordChangeIDs).toEqual([]);
        expect(first.Success).toBe(true);
        expect(first.RowsNeedingScrub).toBe(5);
        expect(first.RowsScrubbed).toBe(5);
        expect(provider.Written).toHaveLength(5);
        expect(JSON.stringify(provider.Written)).not.toMatch(/old-v|new-v|plain-entry-value/);
        expect(JSON.parse(String(rows[3].ChangesJSON)).Values).toBe(ENCRYPTED_SENTINEL);

        const second = await scrub(false);
        expect(second.Success).toBe(true);
        expect(second.RowsNeedingScrub).toBe(0);
        expect(provider.Written).toHaveLength(5);
    });

    it('counts a row with unreadable FullRecordJSON as failed and lists its ID', async () => {
        rows = [await makeRow({ ID: 'C0000000-0000-0000-0000-000000000001', FullRecordJSON: '{"ID":"c-1","Values":' })];

        const result = await scrub(false);

        expect(result.Success).toBe(false);
        expect(result.RowsFailed).toBe(1);
        expect(result.FailedRecordChangeIDs).toEqual(['C0000000-0000-0000-0000-000000000001']);
        expect(provider.Written).toHaveLength(0);
    });
});
