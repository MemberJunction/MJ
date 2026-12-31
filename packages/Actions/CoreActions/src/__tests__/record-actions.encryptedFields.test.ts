/**
 * The generic record actions read entity objects and rows inside the server process, where encrypted
 * fields are already decrypted. What they hand back goes to an API caller or an agent's context, so
 * an encrypted field the API may not decrypt has to leave masked. The metadata here is a real
 * `EntityInfo` for `MJ: Credentials` whose row says "decrypt", the state an old install is in.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { EntityInfo, IMetadataProvider, IRunViewProvider, Metadata, RunView, RunViewParams, UserInfo } from '@memberjunction/core';
import { ENCRYPTED_SENTINEL } from '@memberjunction/global';
import type { ActionParam, ActionResultSimple, RunActionParams } from '@memberjunction/actions-base';

vi.mock('@memberjunction/global', async (importOriginal) => ({
    ...(await importOriginal<typeof import('@memberjunction/global')>()),
    RegisterClass: () => (target: unknown) => target,
}));
vi.mock('@memberjunction/actions', () => ({ BaseAction: class BaseAction {} }));

import { DeleteRecordAction } from '../custom/crud/delete-record.action';
import { GetRecordAction } from '../custom/crud/get-record.action';
import { GetRecordsAction } from '../custom/crud/get-records.action';
import { UpdateRecordAction } from '../custom/crud/update-record.action';
import { GetListRecordsAction } from '../custom/lists/get-list-records.action';
import { FakeEntity, findOutput } from './crud-action-test-harness';

const ENTITY = 'MJ: Credentials';
const CREDENTIAL_ID = 'c0000000-0000-4000-8000-000000000001';
const LIST_ID = 'aaaaaaaa-0000-4000-8000-000000000001';
const SECRET = '{"apiKey":"sk-plaintext"}';
const ROW = { ID: CREDENTIAL_ID, Name: 'Prod Key', Values: SECRET };

const entityInfo = new EntityInfo({
    ID: 'e-credentials', Name: ENTITY, SchemaName: '__mj', BaseTable: 'Credential', BaseView: 'vwCredentials', Permissions: [],
    Fields: [
        { ID: 'f-id', Sequence: 1, Name: 'ID', Entity: ENTITY, Type: 'uniqueidentifier', IsPrimaryKey: true },
        { ID: 'f-name', Sequence: 2, Name: 'Name', Entity: ENTITY, Type: 'nvarchar', AllowUpdateAPI: true },
        {
            ID: 'f-values', Sequence: 3, Name: 'Values', Entity: ENTITY, Type: 'nvarchar', AllowUpdateAPI: true,
            Encrypt: true, EncryptionKeyID: 'key-1', AllowDecryptInAPI: true, SendEncryptedValue: true,
        },
    ],
});

/** An entity that extends `MJ: Credentials` and holds only its own key, so `Values` is inherited. */
const CHILD = 'Vendor Credentials';
const childInfo = new EntityInfo({
    ID: 'e-vendor-credentials', ParentID: 'e-credentials', Name: CHILD, SchemaName: 'dbo', BaseTable: 'VendorCredential', BaseView: 'vwVendorCredentials', Permissions: [],
    Fields: [{ ID: 'f-child-id', Sequence: 1, Name: 'ID', Entity: CHILD, Type: 'uniqueidentifier', IsPrimaryKey: true }],
});

const user = new UserInfo(undefined, { ID: 'u-1', Name: 'Owner', Email: 'owner@example.com', Type: 'Owner' });

/** Serves decrypted values, as any in-process read does. */
function buildProvider(entity: FakeEntity) {
    const rows: Record<string, unknown[]> = {
        [ENTITY]: [{ ...ROW }],
        'MJ: Lists': [{ ID: LIST_ID, Name: 'Keys', Entity: ENTITY }],
        'MJ: List Details': [{ ID: 'ld-1', RecordID: CREDENTIAL_ID, Sequence: 1, Status: 'Active', AdditionalData: null }],
    };
    return {
        Entities: [entityInfo, childInfo],
        CurrentUser: user,
        EntityByName: (name: string) => [entityInfo, childInfo].find((e) => e.Name === name),
        EntityByID: (id: string) => (id === childInfo.ID ? childInfo : entityInfo),
        GetEntityObject: async () => entity,
        RunView: async (params: RunViewParams) => {
            const results = rows[params.EntityName ?? ''] ?? [];
            return { Success: true, Results: results, TotalRowCount: results.length, RowCount: results.length };
        },
    };
}

let entity: FakeEntity;
let provider: ReturnType<typeof buildProvider>;
let previousRunView: IRunViewProvider;
let previousMetadata: IMetadataProvider;

beforeEach(() => {
    entity = Object.assign(new FakeEntity(['ID', 'Name', 'Values'], { ...ROW }), { EntityInfo: entityInfo });
    provider = buildProvider(entity);
    previousRunView = RunView.Provider;
    previousMetadata = Metadata.Provider;
    RunView.Provider = provider as unknown as IRunViewProvider;
    Metadata.Provider = provider as unknown as IMetadataProvider;
});

afterEach(() => {
    RunView.Provider = previousRunView;
    Metadata.Provider = previousMetadata;
});

/** Runs an action and returns one output, after checking the secret is in none of them. */
async function outputOf(action: object, inputs: Record<string, unknown>, output: string): Promise<unknown> {
    const params = {
        Params: Object.entries(inputs).map(([Name, Value]) => ({ Name, Value, Type: 'Input' })) as ActionParam[],
        ContextUser: user,
        Provider: provider,
    } as unknown as RunActionParams;
    const result = await (action as { InternalRunAction(p: RunActionParams): Promise<ActionResultSimple> }).InternalRunAction(params);
    expect(result.Success, result.Message).toBe(true);
    const outputs = [...(result.Params ?? []), ...params.Params];
    expect(JSON.stringify(outputs)).not.toContain('sk-plaintext');
    return findOutput(outputs, output)?.Value;
}

const byKey = { EntityName: ENTITY, PrimaryKey: { ID: CREDENTIAL_ID } };
const MASKED_ROW = { ...ROW, Values: ENCRYPTED_SENTINEL };

describe('record actions mask encrypted fields the API may not decrypt', () => {
    it('Get Record', async () => {
        expect(await outputOf(new GetRecordAction(), byKey, 'Record')).toEqual(MASKED_ROW);
    });

    it('Get Records', async () => {
        expect(await outputOf(new GetRecordsAction(), { EntityName: ENTITY }, 'Records')).toEqual([MASKED_ROW]);
    });

    it('Delete Record', async () => {
        expect(await outputOf(new DeleteRecordAction(), byKey, 'DeletedRecord')).toEqual(MASKED_ROW);
    });

    it('Get List Records with details', async () => {
        const records = await outputOf(new GetListRecordsAction(), { ListID: LIST_ID, IncludeRecordDetails: true }, 'Records');
        expect(records).toMatchObject([{ RecordDetails: MASKED_ROW }]);
    });

    it('Update Record does not echo the value it replaced', async () => {
        const updated = await outputOf(new UpdateRecordAction(), { ...byKey, Fields: { Values: 'new', Name: 'Renamed' } }, 'UpdatedFields');
        expect(updated).toEqual({ Values: { newValue: 'new' }, Name: { oldValue: 'Prod Key', newValue: 'Renamed' } });
        expect(entity.values.Values).toBe('new');
    });

    // The value sent equals the stored one: reporting NO_CHANGES would confirm a guess.
    it.each([
        ['an inherited field', CHILD, 'Values'],
        ['the field in another case', ENTITY, 'VALUES'],
    ])('Update Record neither echoes nor compares %s', async (_case, entityName, fieldName) => {
        entity = new FakeEntity(['ID', 'Name', fieldName], { ID: CREDENTIAL_ID, Name: 'Prod Key', [fieldName]: 'guess' });
        provider = buildProvider(entity);
        Metadata.Provider = provider as unknown as IMetadataProvider;
        const inputs = { EntityName: entityName, PrimaryKey: { ID: CREDENTIAL_ID }, Fields: { [fieldName]: 'guess' } };
        expect(await outputOf(new UpdateRecordAction(), inputs, 'UpdatedFields')).toEqual({ [fieldName]: { newValue: 'guess' } });
    });
});
