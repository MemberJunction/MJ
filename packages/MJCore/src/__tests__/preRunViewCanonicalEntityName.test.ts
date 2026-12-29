import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import {
    ClearAllDataHooks,
    EntityInfo,
    ProviderBase,
    RegisterDataHook,
    type RunViewParams,
} from '../index';

class TestProvider extends ProviderBase {
    private readonly _testEntities: EntityInfo[];
    constructor(entities: EntityInfo[]) {
        super();
        this._testEntities = entities;
    }
    public override get Entities(): EntityInfo[] {
        return this._testEntities;
    }
    public async InvokePreRunViewHooks(params: RunViewParams): Promise<RunViewParams> {
        return this.RunPreRunViewHooks(params);
    }
    public override get DatabaseConnection(): unknown { return {}; }
    public override get InstanceConnectionString(): string { return 'test'; }
    protected override async InternalRunView(): Promise<never> { throw new Error('unused'); }
    protected override async InternalRunViews(): Promise<never> { throw new Error('unused'); }
    protected override async InternalRunQuery(): Promise<never> { throw new Error('unused'); }
    protected override async InternalRunQueries(): Promise<never> { throw new Error('unused'); }
    public override async Config(): Promise<boolean> { return true; }
}

describe('SEC-37: ProviderBase.RunPreRunViewHooks canonicalizes params.EntityName', () => {
    beforeEach(() => {
        ClearAllDataHooks();
    });
    afterEach(() => {
        ClearAllDataHooks();
    });

    it('replaces lowercase or whitespace-padded EntityName with canonical EntityInfo.Name before calling PreRunView hooks', async () => {
        const usersEntity = new EntityInfo({
            ID: '11111111-1111-4111-8111-111111111111',
            Name: 'MJ: Users',
            SchemaName: '__mj',
            BaseTable: 'User',
            BaseView: 'vwUsers',
        });
        const provider = new TestProvider([usersEntity]);
        const seenNames: Array<string | undefined> = [];

        RegisterDataHook('PreRunView', (params: RunViewParams) => {
            seenNames.push(params.EntityName);
            return params;
        });

        const result1 = await provider.InvokePreRunViewHooks({ EntityName: '  mj: users  ' });
        const result2 = await provider.InvokePreRunViewHooks({ EntityName: 'MJ: USERS' });

        expect(seenNames).toEqual(['MJ: Users', 'MJ: Users']);
        expect(result1.EntityName).toBe('MJ: Users');
        expect(result2.EntityName).toBe('MJ: Users');
    });
});
