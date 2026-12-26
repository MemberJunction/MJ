import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { BaseEngine, BaseEnginePropertyConfig, RemoteInvalidatePayload } from '../generic/baseEngine';
import { BaseEntityEvent } from '../generic/baseEntity';
import { CompositeKey, KeyValuePair } from '../generic/compositeKey';
import { IMetadataProvider, RunViewResult } from '../generic/interfaces';
import { UserInfo } from '../generic/securityInfo';
import { RunView, RunViewParams } from '../views/runView';

const ENTITY = 'Widgets';
const ID_FIELD = { Name: 'ID', NeedsQuotes: true, IsUniqueIdentifier: false };
const ENTITY_INFO = { Name: ENTITY, PrimaryKeys: [ID_FIELD], FirstPrimaryKey: ID_FIELD };

class Row {
    public readonly EntityInfo = ENTITY_INFO;
    constructor(public ID: string = '', public Name: string = '') {}
    public get PrimaryKey(): CompositeKey { return CompositeKey.FromKeyValuePairs([new KeyValuePair('ID', this.ID)]); }
    public async LoadFromData(data: { ID: string; Name: string }): Promise<boolean> {
        this.ID = data.ID;
        this.Name = data.Name;
        return true;
    }
}

class TestEngine extends BaseEngine<TestEngine> {
    public Rows: Row[] = [];
    private configs: BaseEnginePropertyConfig[] = [];
    public async Config(): Promise<void> { /* injected */ }
    public override get ProviderToUse(): IMetadataProvider {
        return { EntityByName: () => ENTITY_INFO, GetEntityObject: async () => new Row() } as unknown as IMetadataProvider;
    }
    public async Setup(c: BaseEnginePropertyConfig): Promise<void> {
        this.configs = [c];
        await this.LoadSingleConfig(c, {} as UserInfo);
    }
    public Handle(e: BaseEntityEvent): Promise<boolean> { return this.HandleRemoteInvalidateEvent(e); }
    protected override AutoRefreshConfigsForEntity(): BaseEnginePropertyConfig[] { return this.configs; }
}

function event(action: 'save' | 'delete', id: string, recordData?: { ID: string; Name: string }): BaseEntityEvent {
    const payload: RemoteInvalidatePayload = {
        action,
        primaryKeyValues: JSON.stringify([{ FieldName: 'ID', Value: id }]),
        sourceServerId: 'peer',
        timestamp: new Date().toISOString(),
        ...(recordData ? { recordData: JSON.stringify(recordData) } : {}),
    };
    return { type: 'remote-invalidate', entityName: ENTITY, payload, baseEntity: null };
}

describe('BaseEngine keyed re-fetch racing another remote event', () => {
    let database: Row[];
    let duringKeyedRead: (() => Promise<void>) | null;
    let engine: TestEngine;
    const followUpDelayMs = BaseEngine.ExternalChangeFollowUpDelayMs;

    beforeEach(async () => {
        BaseEngine.ExternalChangeFollowUpDelayMs = 0;
        database = [new Row('a', 'v1'), new Row('b', 'v1'), new Row('c', 'v1')];
        duringKeyedRead = null;
        vi.spyOn(RunView.prototype, 'RunView').mockImplementation(async (p: RunViewParams): Promise<RunViewResult> => {
            const id = /ID IN \('(\w+)'\)/.exec(p.ExtraFilter ?? '')?.[1];
            const rows = database.filter(r => id === undefined || r.ID === id).map(r => new Row(r.ID, r.Name));
            const hook = id === undefined ? null : duringKeyedRead;
            if (hook) {
                duringKeyedRead = null;
                await hook();
            }
            return { Success: true, Results: rows, RowCount: rows.length, TotalRowCount: rows.length, ExecutionTime: 0, ErrorMessage: '', UserViewRunID: '' };
        });
        engine = new TestEngine();
        await engine.Setup(new BaseEnginePropertyConfig({ Type: 'entity', EntityName: ENTITY, PropertyName: 'Rows', AutoRefresh: true, ResultType: 'entity_object' }));
    });

    afterEach(() => {
        BaseEngine.ExternalChangeFollowUpDelayMs = followUpDelayMs;
        vi.restoreAllMocks();
    });

    async function settle(e: BaseEntityEvent): Promise<string[]> {
        await engine.Handle(e);
        await new Promise(r => setTimeout(r, 30));
        return engine.Rows.map(r => `${r.ID}:${r.Name}`).sort();
    }

    it('keeps a held row removed when a remote delete arrives during the read', async () => {
        duringKeyedRead = async () => {
            database = database.filter(r => r.ID !== 'b');
            await engine.Handle(event('delete', 'b'));
        };
        expect(await settle(event('save', 'b'))).toEqual(['a:v1', 'c:v1']);
    });

    it('does not add a row that was created and remotely deleted before the read returned', async () => {
        database.push(new Row('d', 'v1'));
        duringKeyedRead = async () => {
            database = database.filter(r => r.ID !== 'd');
            await engine.Handle(event('delete', 'd'));
        };
        expect(await settle(event('save', 'd'))).toEqual(['a:v1', 'b:v1', 'c:v1']);
    });

    it('keeps the newer row when a remote save with row data arrives during the read', async () => {
        duringKeyedRead = async () => {
            database = [new Row('a', 'v1'), new Row('b', 'v2'), new Row('c', 'v1')];
            await engine.Handle(event('save', 'b', { ID: 'b', Name: 'v2' }));
        };
        expect(await settle(event('save', 'b'))).toEqual(['a:v1', 'b:v2', 'c:v1']);
    });
});
