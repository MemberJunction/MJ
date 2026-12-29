/**
 * Everything the Runtime action bridge reads was decrypted in this process, and the sandbox is not
 * server-side code: an encrypted field the API may not decrypt reaches it as the masked placeholder,
 * from views and from every entity handler, on success and on a failed save.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@memberjunction/actions', () => ({ ActionEngineServer: { Instance: {} } }));
vi.mock('@memberjunction/ai-agents', () => ({ AgentRunner: class {} }));
vi.mock('@memberjunction/aiengine', () => ({ AIEngine: { Instance: {} } }));
vi.mock('@memberjunction/ai-prompts', () => ({ AIPromptRunner: class {} }));
vi.mock('@memberjunction/ai-core-plus', () => ({ AIPromptParams: class {} }));

import { BaseEntity, EntityInfo, IRunViewProvider, RunView, RunViewParams, UserInfo } from '@memberjunction/core';
import { ENCRYPTED_SENTINEL } from '@memberjunction/global';
import type { BridgeContext } from '@memberjunction/actions-base';
import { buildRuntimeActionBridgeHandlers } from '../RuntimeActionBridge';

const ENTITY = 'MJ: Credentials';
const ENTITY_ID = 'e-credentials';
const ROW_ID = 'c0000000-0000-4000-8000-000000000001';
const SECRET = 'sk-plaintext';
const ROW = { ID: ROW_ID, Name: 'Prod Key', Values: SECRET };
const MASKED_ROW = { ...ROW, Values: ENCRYPTED_SENTINEL };

const field = (seq: number, name: string, extra: Record<string, unknown> = {}) => ({
    ID: `f-${name}`, EntityID: ENTITY_ID, Sequence: seq, Name: name, Entity: ENTITY, Type: 'nvarchar', AllowsNull: true, AllowUpdateAPI: true, ...extra,
});
const entityInfo = new EntityInfo({
    ID: ENTITY_ID, Name: ENTITY, SchemaName: '__mj', BaseTable: 'Credential', BaseView: 'vwCredentials',
    IncludeInAPI: true, AllowCreateAPI: true, AllowUpdateAPI: true, AllowDeleteAPI: true, Permissions: [],
    Fields: [
        field(1, 'ID', { Type: 'uniqueidentifier', IsPrimaryKey: true, AllowsNull: false }),
        field(2, 'Name'),
        field(3, 'Values', { Encrypt: true, EncryptionKeyID: 'key-1', AllowDecryptInAPI: true }),
    ],
});

const user = new UserInfo(undefined, { ID: 'user-1', Name: 'User', Email: 'user@example.com', IsActive: true });

class CredentialEntity extends BaseEntity {
    public override CheckPermissions(): boolean {
        return true;
    }
}
let saveFails = false;
let savedValues: unknown;

const viewResult = () => ({ Success: true, Results: [{ ...ROW }], TotalRowCount: 1, RowCount: 1 });
const provider = {
    CurrentUser: user,
    Entities: [entityInfo],
    EntityByID: () => entityInfo,
    EntityByName: (name: string) => (name === ENTITY ? entityInfo : undefined),
    get SupportsEntityTransactions() { return false; },
    get IsInTransaction() { return false; },
    async GetEntityObject(): Promise<BaseEntity> {
        const entity = new CredentialEntity(entityInfo, provider as never);
        entity.ContextCurrentUser = user;
        return entity;
    },
    async Load(): Promise<Record<string, unknown>> { return { ...ROW }; },
    async Save(entity: BaseEntity): Promise<Record<string, unknown>> {
        savedValues = entity.Get('Values');
        if (saveFails) throw new Error('save refused');
        return { ...ROW, ...(entity.GetAll() as Record<string, unknown>), ID: ROW_ID };
    },
    RunView: async () => viewResult(),
    RunViews: async (params: RunViewParams[]) => params.map(viewResult),
    SetCachedRecordName(): void { /* no-op */ },
    GetCachedRecordName(): string | undefined { return undefined; },
};

const handlers = buildRuntimeActionBridgeHandlers({
    action: { Name: 'Test Runtime', ID: 'runtime-action' },
    config: { permissions: { allowedActions: [], allowedAgents: [], allowedEntities: [{ id: ENTITY_ID, name: ENTITY }] } },
    contextUser: user,
    provider,
} as unknown as BridgeContext);

let previousRunView: IRunViewProvider;
beforeEach(() => {
    saveFails = false;
    savedValues = undefined;
    previousRunView = RunView.Provider;
    RunView.Provider = provider as unknown as IRunViewProvider;
});
afterEach(() => {
    RunView.Provider = previousRunView;
});

type EntityResult = { Success: boolean; Record: Record<string, unknown> | null };
type ViewResult = { Success: boolean; Results: Record<string, unknown>[] };

describe('Runtime action bridge masks encrypted fields the API may not decrypt', () => {
    it('rv.RunView', async () => {
        expect(((await handlers['rv.RunView']({ EntityName: ENTITY })) as ViewResult).Results).toEqual([MASKED_ROW]);
    });

    it('rv.RunViews', async () => {
        const results = (await handlers['rv.RunViews']([{ EntityName: ENTITY }, { EntityName: ENTITY }])) as ViewResult[];
        expect(results.map((r) => r.Results)).toEqual([[MASKED_ROW], [MASKED_ROW]]);
    });

    it('entity.Load', async () => {
        const result = (await handlers['entity.Load']({ entityName: ENTITY, id: ROW_ID })) as EntityResult;
        expect(result.Record).toMatchObject(MASKED_ROW);
    });

    const writes: Array<[string, Record<string, unknown>]> = [
        ['entity.Create', { data: { Name: 'New', Values: SECRET } }],
        ['entity.Update', { id: ROW_ID, data: { Name: 'Renamed' } }],
        ['entity.Save', { data: { ID: ROW_ID, Name: 'Renamed' } }],
    ];
    it.each(writes)('%s, whose save still gets the real value', async (handler, args) => {
        const result = (await handlers[handler]({ entityName: ENTITY, ...args })) as EntityResult;
        expect(result.Success).toBe(true);
        expect(result.Record?.Values).toBe(ENCRYPTED_SENTINEL);
        expect(savedValues).toBe(SECRET);
        expect(JSON.stringify(result)).not.toContain(SECRET);
    });

    it.each(writes)('%s when the save fails', async (handler, args) => {
        saveFails = true;
        const result = (await handlers[handler]({ entityName: ENTITY, ...args })) as EntityResult;
        expect(result.Success).toBe(false);
        expect(result.Record?.Values).toBe(ENCRYPTED_SENTINEL);
        expect(JSON.stringify(result)).not.toContain(SECRET);
    });
});
