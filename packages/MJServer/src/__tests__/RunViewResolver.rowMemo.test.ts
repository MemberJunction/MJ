import 'reflect-metadata';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { PubSubEngine } from 'type-graphql';
import {
    EntityInfo, LocalCacheManager, ProjectEntityValueRowsForUser, UserInfo, UserRoleInfo,
    type RunViewParams,
} from '@memberjunction/core';
import { FieldMapper } from '@memberjunction/graphql-dataprovider';
import { ENCRYPTED_SENTINEL } from '@memberjunction/global';
import type { AppContext } from '../types.js';
import { RunDynamicViewInput, RunViewResolver } from '../generic/RunViewResolver.js';
import { ColumnarMemo } from '../generic/columnarMemo.js';
import { ConfigureColumnarMemo } from '../generic/columnarWireFormat.js';

type Row = Record<string, unknown>;
const pubSub = {} as PubSubEngine;
const user = (role: string) => new UserInfo(undefined, { ID: role, UserRoles: [new UserRoleInfo({ RoleID: role })] });
const context = (role = 'reader'): AppContext => ({
    providers: [], dataSources: [], dataSource: {} as AppContext['dataSource'],
    userPayload: { email: 'test@example.com', isSystemUser: false, sessionId: 'test', userRecord: user(role) }
});

function info(keys = ['Account', 'Line'], id = 'records'): EntityInfo {
    return new EntityInfo({
        ID: id, Name: 'Records',
        EntityFields: keys.map(Name => ({ Name, Type: 'nvarchar', IsPrimaryKey: true }))
    });
}

let entity: EntityInfo;
let rows: Row[];
async function resolveRows(_params: RunViewParams, caller: UserInfo) {
    const metadata = { Entities: [entity], EntityByID: () => entity };
    return {
        Success: true, Results: ProjectEntityValueRowsForUser(metadata, entity, rows, caller),
        RowCount: rows.length, TotalRowCount: 10, UserViewRunID: 'run', ExecutionTime: 5,
    };
}
const runView = vi.fn(resolveRows);

vi.mock('../util.js', () => ({
    GetReadOnlyProvider: () => ({
        EntityByName: () => entity,
        RunView: runView,
        RunViews: (params: RunViewParams[], caller: UserInfo) => Promise.all(params.map(p => runView(p, caller))),
    }),
}));

function cache(input: Row[]): void {
    rows = input;
    LocalCacheManager.FreezeSharedCachePayload({ results: rows });
    expect(LocalCacheManager.IsFullyFrozenResultArray(rows)).toBe(true);
}

const input = () => Object.assign(new RunDynamicViewInput(), { EntityName: 'Records' });
const read = (role?: string) => new RunViewResolver().RunDynamicView(input(), context(role), pubSub);

describe('regular GraphQL row responses over a shared frozen result', () => {
    beforeEach(() => {
        ConfigureColumnarMemo(1);
        entity = info();
        runView.mockClear();
    });

    afterEach(() => {
        vi.restoreAllMocks();
        ConfigureColumnarMemo(0);
    });

    it('skips remapping on the third read but rebuilds wrappers, current composite keys and entity ID', async () => {
        cache([{ Account: 'A', Line: 0, __mj_Code: 1, _mj__Code: 'old', Missing: undefined, Empty: null }]);
        const first = await read();
        expect(first.Results[0]).toEqual({
            EntityID: 'records',
            PrimaryKey: [{ FieldName: 'Account', Value: 'A' }, { FieldName: 'Line', Value: '0' }],
            Data: '{"Account":"A","Line":0,"_mj__Code":1,"Empty":null}',
        });
        const second = await read();
        second.Results[0].Data = 'changed';
        second.Results[0].PrimaryKey.pop();
        const mapping = vi.spyOn(FieldMapper.prototype, 'MapFields');
        expect(await read()).toEqual(first);
        entity = info(['Line', 'Account', 'Missing'], 'different');
        const hit = await read();
        expect(mapping).not.toHaveBeenCalled();
        expect(runView).toHaveBeenCalledTimes(4);
        expect(runView.mock.calls[3][0].ReadOnlyColumnarResult).toBe(true);
        expect(hit.Results[0]).toEqual({
            EntityID: 'different', Data: first.Results[0].Data,
            PrimaryKey: [{ FieldName: 'Line', Value: '0' }, { FieldName: 'Account', Value: 'A' }, { FieldName: 'Missing', Value: '' }],
        });
        expect(hit).toMatchObject({ RowCount: 1, TotalRowCount: 10, UserViewRunID: 'run', ExecutionTime: 5 });
        expect(rows[0].__mj_Code).toBe(1);
        entity = info(['__mj_Code', '_mj__Code']);
        expect((await read()).Results[0].PrimaryKey).toEqual([
            { FieldName: '__mj_Code', Value: '' }, { FieldName: '_mj__Code', Value: '1' },
        ]);
    });

    it('keeps row and columnar encodings separate in mixed batches and rechecks mutable Date slots', async () => {
        const date = new Date('2026-03-01T12:00:00Z');
        cache([{ Account: 'A', Line: 1, __mj_CreatedAt: date }]);
        const batch = () => new RunViewResolver().RunViews([
            Object.assign(input(), { ViewID: '', ViewName: '', WireFormat: 'row' as const }),
            Object.assign(input(), { ViewID: '', ViewName: '', WireFormat: 'columnar' as const }),
        ], context(), pubSub);
        const first = await batch();
        expect(first[0].Results[0].Data).toContain('"_mj__CreatedAt"');
        expect(first[1]).toMatchObject({ RowsJSON: '[["A",1,"2026-03-01T12:00:00.000Z"]]' });
        expect(await batch()).toEqual(first);
        const mapping = vi.spyOn(FieldMapper.prototype, 'MapFields');
        expect(await batch()).toEqual(first);
        expect(mapping).not.toHaveBeenCalled();
        date.setUTCFullYear(2027);
        const next = await batch();
        expect(next[0].Results[0].Data).toContain('2027-03-01');
        expect(next[1]).toMatchObject({ RowsJSON: expect.stringContaining('2027-03-01') });
    });

    it('never serves a warm unrestricted result across field projection or cache replacement', async () => {
        entity = new EntityInfo({
            ID: 'records', Name: 'Records', EnableFieldLevelSecurity: true,
            Fields: [
                { ID: 'account', Name: 'Account', Type: 'int', IsPrimaryKey: true },
                { ID: 'notes', Name: 'Notes', Type: 'nvarchar',
                    EntityFieldPermissions: [{ EntityFieldID: 'notes', RoleID: 'reader', ReadAccess: 'Allow' }] },
            ],
        });
        cache([{ Account: 1, Notes: 'withheld' }]);
        for (let pass = 0; pass < 3; pass++) expect(JSON.stringify(await read())).toContain('withheld');
        expect(JSON.stringify(await read('limited'))).not.toContain('withheld');
        expect(JSON.stringify(await read())).toContain('withheld');
        cache([{ Account: 1, Notes: 'replacement' }]);
        expect(JSON.stringify(await read())).toContain('replacement');
    });

    it('rechecks encryption policy after the provider returns and respects custom filters', async () => {
        cache([{ Account: 'A', Notes: 'withheld' }]);
        await read();
        await read();
        runView.mockImplementationOnce(async (params, caller) => {
            const result = await resolveRows(params, caller);
            entity = new EntityInfo({
                ID: 'records', Name: 'Records',
                EntityFields: [{ Name: 'Notes', Type: 'nvarchar', Encrypt: true, AllowDecryptInAPI: false, SendEncryptedValue: false }],
            });
            return result;
        });
        const result = await read();
        expect(result.Results[0].Data).toContain(ENCRYPTED_SENTINEL);
        expect(JSON.stringify(result)).not.toContain('withheld');
        entity = info();
        class CustomResolver extends RunViewResolver {
            protected override async ArrayFilterEncryptedFieldsForAPI(_entityName: string, data: Row[]): Promise<Row[]> {
                for (const row of data) delete row.Notes;
                return data;
            }
        }
        const filtered = await new CustomResolver().RunDynamicView(input(), context(), pubSub);
        expect(JSON.stringify(filtered)).not.toContain('withheld');
        expect(rows[0].Notes).toBe('withheld');
    });

    it('supplies mapped rows to single-view hooks before both wire formats', async () => {
        cache([{ Account: 'A', Notes: 'omit' }]);
        class CustomSingle extends RunViewResolver {
            protected override async RunViewGenericInternal(...args: Parameters<RunViewResolver['RunViewGenericInternal']>) {
                const result = await super.RunViewGenericInternal(...args);
                for (const row of result?.Results ?? []) delete row.Notes;
                return result;
            }
        }
        const custom = new CustomSingle();
        expect((await custom.RunDynamicView(input(), context(), pubSub)).Results[0].Data).toBe('{"Account":"A"}');
        const columnar = await custom.RunDynamicView(Object.assign(input(), { WireFormat: 'columnar' as const }), context(), pubSub);
        expect(columnar.RowsJSON).toBe('[["A"]]');
        expect(rows[0].Notes).toBe('omit');
    });

    it('supplies mapped rows to batch hooks before both wire formats', async () => {
        cache([{ Account: 'A', Notes: 'omit' }]);
        class CustomBatch extends RunViewResolver {
            protected override async RunViewsGenericInternal(...args: Parameters<RunViewResolver['RunViewsGenericInternal']>) {
                const results = await super.RunViewsGenericInternal(...args);
                for (const result of results) for (const row of result.Results) delete row.Notes;
                return results;
            }
        }
        const batch = await new CustomBatch().RunViews([
            Object.assign(input(), { ViewID: '', ViewName: '', WireFormat: 'row' as const }),
            Object.assign(input(), { ViewID: '', ViewName: '', WireFormat: 'columnar' as const }),
        ], context(), pubSub);
        expect(batch[0].Results[0].Data).toBe('{"Account":"A"}');
        expect(batch[1]).toMatchObject({ RowsJSON: '[["A"]]' });
        expect(rows[0].Notes).toBe('omit');
    });

    it('does not reuse shallow freezes, accessors, custom date serialization or hidden keys', async () => {
        let revision = 1;
        const when = new Date();
        Object.defineProperty(when, 'toJSON', { value: () => revision });
        const mutable = { Line: 1 };
        const hidden = Object.defineProperty({ Line: 1 }, 'Account', { value: 'hidden' });
        cache([hidden]);
        for (let i = 0; i < 3; i++) expect(JSON.stringify(await read())).not.toContain('hidden');
        for (const row of [{ get Line() { return revision; } }, { Line: when }, mutable]) {
            if (row === mutable) {
                rows = [row];
                Object.freeze(rows);
            } else {
                cache([row]);
            }
            for (revision = 1; revision <= 4; revision++) {
                mutable.Line = revision;
                expect((await read()).Results[0].Data).toBe('{"Line":' + revision + '}');
            }
        }
    });

    it('retains binary conversion and sees changed buffer contents', async () => {
        const bytes = new Uint8Array([1, 2]);
        entity = new EntityInfo({ Name: 'Records', EntityFields: [{ Name: 'Data', Type: 'varbinary' }] });
        cache([{ Data: bytes }]);
        for (let i = 0; i < 3; i++) expect((await read()).Results[0].Data).toBe('{"Data":"AQI="}');
        bytes[0] = 0;
        expect((await read()).Results[0].Data).toBe('{"Data":"AAI="}');
        expect(runView.mock.calls[0][0].ReadOnlyColumnarResult).toBe(false);
    });

    it('uses the same byte budget for both formats, bypassing oversize and disabled responses', async () => {
        cache([{ Account: 1 }]);
        const memo = new ColumnarMemo(1024);
        const encode = vi.fn(() => [{ Data: 'x'.repeat(240) }]);
        const serialize = () => memo.GetOrEncodeRows(rows, encode, (_row, Data) => ({ Data }));
        for (let i = 0; i < 3; i++) serialize();
        expect(encode).toHaveBeenCalledTimes(2);
        for (let i = 0; i < 2; i++) memo.GetOrEncode(rows, () => ({ Columns: ['Account'], RowsJSON: '[[1]]' }));
        serialize();
        expect(encode).toHaveBeenCalledTimes(3);
        const oversize = new ColumnarMemo(64);
        for (let i = 0; i < 3; i++) oversize.GetOrEncodeRows(rows, encode, (_row, Data) => ({ Data }));
        expect(encode).toHaveBeenCalledTimes(6);
        ConfigureColumnarMemo(0);
        const mapping = vi.spyOn(FieldMapper.prototype, 'MapFields');
        for (let i = 0; i < 3; i++) await read();
        expect(mapping).toHaveBeenCalledTimes(3);
        expect(runView.mock.calls[0][0].ReadOnlyColumnarResult).toBe(false);
    });
});
