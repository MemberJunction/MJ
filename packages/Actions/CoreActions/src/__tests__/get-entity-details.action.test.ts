/**
 * Unit tests for GetEntityDetailsAction covering GraphName / GraphNames threading
 * to CanonGraphEngine.Instance.ExplainEntity, including fail-closed behavior for
 * explicitly blank GraphName ("", whitespace) and empty GraphNames.
 */
import { describe, it, expect, beforeEach, vi } from 'vitest';
import {
    BaseEntity,
    CompositeKey,
    EntityInfo,
    ProviderBase,
    UserInfo,
    type DatasetResultType,
    type DatasetStatusResultType,
    type EntityRecordNameResult,
    type GetEntityObjectOptions,
    type ILocalStorageProvider,
    type IMetadataProvider,
    type PotentialDuplicateResponse,
    type ProviderType,
    type RecordDependency,
    type RecordMergeResult,
    type RunQueryResult,
    type RunViewResult,
    type ScoredCandidate,
    type TransactionGroupBase,
} from '@memberjunction/core';
import { ActionParam, RunActionParams, type ActionResultSimple } from '@memberjunction/actions-base';
import { CanonGraphEngine, type CanonEntityExplanation } from '@memberjunction/core-entities';
import { GetEntityDetailsAction } from '../custom/data/get-entity-details.action';

type GetEntityDetailsActionResult = ActionResultSimple & {
    Canon?: CanonEntityExplanation;
};

class TestableGetEntityDetailsAction extends GetEntityDetailsAction {
    public async RunForTest(params: RunActionParams): Promise<GetEntityDetailsActionResult> {
        return (await this.InternalRunAction(params)) as GetEntityDetailsActionResult;
    }
}

class TestEntityMetadataProvider extends ProviderBase {
    private readonly entity: EntityInfo;

    constructor(entity: EntityInfo) {
        super();
        this.entity = entity;
    }

    public override get Entities(): EntityInfo[] {
        return [this.entity];
    }

    public override EntityByName(entityName: string): EntityInfo | undefined {
        return entityName === this.entity.Name ? this.entity : undefined;
    }

    public override EntityByID(entityID: string): EntityInfo | undefined {
        return entityID === this.entity.ID ? this.entity : undefined;
    }

    public get ProviderType(): ProviderType {
        return 'Database';
    }
    public get DatabaseConnection(): null {
        return null;
    }
    public get InstanceConnectionString(): string {
        return '';
    }
    public get LocalStorageProvider(): ILocalStorageProvider {
        throw new Error('TestEntityMetadataProvider: not used');
    }
    protected get AllowRefresh(): boolean {
        return false;
    }
    protected get Metadata(): IMetadataProvider {
        return this;
    }
    public override async GetEntityObject<T extends BaseEntity>(entityName: string, contextUser?: UserInfo): Promise<T>;
    public override async GetEntityObject<T extends BaseEntity>(entityName: string, options: GetEntityObjectOptions, contextUser?: UserInfo): Promise<T>;
    public override async GetEntityObject<T extends BaseEntity>(entityName: string, loadKey: CompositeKey, contextUser?: UserInfo): Promise<T>;
    public override async GetEntityObject<T extends BaseEntity>(): Promise<T> {
        throw new Error('TestEntityMetadataProvider: not used');
    }
    protected InternalGetEntityRecordName(): Promise<string> {
        throw new Error('TestEntityMetadataProvider: not used');
    }
    protected InternalGetEntityRecordNames(): Promise<EntityRecordNameResult[]> {
        throw new Error('TestEntityMetadataProvider: not used');
    }
    public GetRecordFavoriteStatus(): Promise<boolean> {
        throw new Error('TestEntityMetadataProvider: not used');
    }
    public SetRecordFavoriteStatus(): Promise<void> {
        throw new Error('TestEntityMetadataProvider: not used');
    }
    protected InternalRunView<T>(): Promise<RunViewResult<T>> {
        throw new Error('TestEntityMetadataProvider: not used');
    }
    protected InternalRunViews<T>(): Promise<RunViewResult<T>[]> {
        throw new Error('TestEntityMetadataProvider: not used');
    }
    protected InternalRunQuery(): Promise<RunQueryResult> {
        throw new Error('TestEntityMetadataProvider: not used');
    }
    protected InternalRunQueries(): Promise<RunQueryResult[]> {
        throw new Error('TestEntityMetadataProvider: not used');
    }
    protected searchEntitiesSemanticPass(): Promise<ScoredCandidate[]> {
        throw new Error('TestEntityMetadataProvider: not used');
    }
    protected InternalExecuteQueryFromSpec(): Promise<RunQueryResult> {
        throw new Error('TestEntityMetadataProvider: not used');
    }
    protected GetCurrentUser(): Promise<UserInfo> {
        throw new Error('TestEntityMetadataProvider: not used');
    }
    public GetRecordDependencies(): Promise<RecordDependency[]> {
        throw new Error('TestEntityMetadataProvider: not used');
    }
    public GetRecordDuplicates(): Promise<PotentialDuplicateResponse> {
        throw new Error('TestEntityMetadataProvider: not used');
    }
    public MergeRecords(): Promise<RecordMergeResult> {
        throw new Error('TestEntityMetadataProvider: not used');
    }
    public GetDatasetByName(): Promise<DatasetResultType> {
        throw new Error('TestEntityMetadataProvider: not used');
    }
    public GetDatasetStatusByName(): Promise<DatasetStatusResultType> {
        throw new Error('TestEntityMetadataProvider: not used');
    }
    public CreateTransactionGroup(): Promise<TransactionGroupBase> {
        throw new Error('TestEntityMetadataProvider: not used');
    }
}

const ENTITY_ID = '11111111-1111-4111-8111-111111111111';
const USER_ID = '22222222-2222-4222-8222-222222222222';

const invoicesEntity = new EntityInfo({
    ID: ENTITY_ID,
    Name: 'Invoices',
    SchemaName: 'dbo',
    BaseView: 'vwInvoices',
    EntityFields: [
        { ID: 'F1', EntityID: ENTITY_ID, Name: 'ID', DisplayName: 'ID', Type: 'uniqueidentifier', SQLFullType: 'uniqueidentifier', IsPrimaryKey: true, Sequence: 1 },
        { ID: 'F2', EntityID: ENTITY_ID, Name: 'Total', DisplayName: 'Total', Type: 'decimal', SQLFullType: 'decimal(18,2)', Sequence: 2 },
    ],
});

const caller = new UserInfo(null, { ID: USER_ID, Name: 'Analyst' });

function emptyExplanation(entityName = 'Invoices'): CanonEntityExplanation {
    return {
        EntityName: entityName,
        DescribedConcepts: [],
        AlternateBaseViews: [],
        ReadingQueries: [],
        MeasuringQueries: [],
        Edges: [],
    };
}

function populatedExplanation(conceptLabel: string): CanonEntityExplanation {
    return {
        EntityName: 'Invoices',
        DescribedConcepts: [
            { Key: `concept:${conceptLabel}`, EntityName: 'MJ: Graph Concepts', RecordID: 'c-1', Label: conceptLabel, Icon: null, Description: null },
        ],
        AlternateBaseViews: [],
        ReadingQueries: [
            { Key: 'query:q-1', EntityName: 'MJ: Queries', RecordID: 'q-1', Label: 'Open Invoices Query', Icon: null, Description: null },
        ],
        MeasuringQueries: [],
        Edges: [],
    };
}

function makeParams(
    entries: Array<{ Name: string; Value: unknown }>,
    provider: IMetadataProvider,
): RunActionParams {
    const runParams = new RunActionParams();
    runParams.ContextUser = caller;
    runParams.Provider = provider;
    runParams.Params = entries.map((entry) => {
        const param = new ActionParam();
        param.Name = entry.Name;
        param.Value = entry.Value;
        param.Type = 'Input';
        return param;
    });
    return runParams;
}

describe('GetEntityDetailsAction', () => {
    let provider: TestEntityMetadataProvider;
    let explainSpy: ReturnType<typeof vi.spyOn>;

    beforeEach(() => {
        vi.restoreAllMocks();
        provider = new TestEntityMetadataProvider(invoicesEntity);
        explainSpy = vi.spyOn(CanonGraphEngine.Instance, 'ExplainEntity').mockResolvedValue(emptyExplanation());
    });

    it('uses the implicit default canon-graph scope when neither GraphName nor GraphNames is provided', async () => {
        explainSpy.mockResolvedValueOnce(populatedExplanation('Open AR'));

        const result = await new TestableGetEntityDetailsAction().RunForTest(
            makeParams(
                [
                    { Name: 'EntityName', Value: 'Invoices' },
                    { Name: 'SampleRowCount', Value: 0 },
                ],
                provider,
            ),
        );

        expect(result.Success).toBe(true);
        expect(result.ResultCode).toBe('SUCCESS');
        expect(explainSpy).toHaveBeenCalledTimes(1);
        expect(explainSpy).toHaveBeenCalledWith('Invoices', caller, provider);
        expect(result.Message).toContain('## Canon Context');
        expect(result.Message).toContain('Open AR');
        expect(result.Canon?.DescribedConcepts.map((c) => c.Label)).toEqual(['Open AR']);
    });

    it('threads explicit GraphName to CanonGraphEngine.ExplainEntity', async () => {
        explainSpy.mockResolvedValueOnce(populatedExplanation('Finance Active Customer'));

        const result = await new TestableGetEntityDetailsAction().RunForTest(
            makeParams(
                [
                    { Name: 'EntityName', Value: 'Invoices' },
                    { Name: 'SampleRowCount', Value: 0 },
                    { Name: 'GraphName', Value: '  Finance  ' },
                ],
                provider,
            ),
        );

        expect(result.Success).toBe(true);
        expect(explainSpy).toHaveBeenCalledWith('Invoices', caller, {
            GraphName: 'Finance',
            Provider: provider,
        });
        expect(result.Message).toContain('## Canon Context');
        expect(result.Message).toContain('Finance Active Customer');
    });

    it('forwards explicitly blank or whitespace GraphName so ExplainEntity fails closed instead of reverting to default scope', async () => {
        for (const blankValue of ['', '   ']) {
            explainSpy.mockClear();
            const result = await new TestableGetEntityDetailsAction().RunForTest(
                makeParams(
                    [
                        { Name: 'EntityName', Value: 'Invoices' },
                        { Name: 'SampleRowCount', Value: 0 },
                        { Name: 'GraphName', Value: blankValue },
                    ],
                    provider,
                ),
            );

            expect(result.Success).toBe(true);
            expect(result.ResultCode).toBe('SUCCESS');
            expect(explainSpy).toHaveBeenCalledTimes(1);
            expect(explainSpy).toHaveBeenCalledWith('Invoices', caller, {
                GraphName: '',
                Provider: provider,
            });
            expect(result.Message).not.toContain('## Canon Context');
            expect(result.Canon).toEqual(emptyExplanation());
        }
    });

    it('threads GraphNames arrays, comma-separated strings, and empty GraphNames fail-closed', async () => {
        explainSpy.mockResolvedValueOnce(populatedExplanation('Sales AR'));

        const arrayResult = await new TestableGetEntityDetailsAction().RunForTest(
            makeParams(
                [
                    { Name: 'EntityName', Value: 'Invoices' },
                    { Name: 'SampleRowCount', Value: 0 },
                    { Name: 'GraphNames', Value: ['Finance', 'Sales'] },
                ],
                provider,
            ),
        );

        expect(arrayResult.Success).toBe(true);
        expect(explainSpy).toHaveBeenLastCalledWith('Invoices', caller, {
            GraphNames: ['Finance', 'Sales'],
            Provider: provider,
        });
        expect(arrayResult.Message).toContain('Sales AR');

        const csvResult = await new TestableGetEntityDetailsAction().RunForTest(
            makeParams(
                [
                    { Name: 'EntityName', Value: 'Invoices' },
                    { Name: 'SampleRowCount', Value: 0 },
                    { Name: 'GraphNames', Value: 'Finance, Sales' },
                ],
                provider,
            ),
        );

        expect(csvResult.Success).toBe(true);
        expect(explainSpy).toHaveBeenLastCalledWith('Invoices', caller, {
            GraphNames: ['Finance', 'Sales'],
            Provider: provider,
        });

        for (const emptyMulti of [[], '']) {
            explainSpy.mockClear();
            const emptyResult = await new TestableGetEntityDetailsAction().RunForTest(
                makeParams(
                    [
                        { Name: 'EntityName', Value: 'Invoices' },
                        { Name: 'SampleRowCount', Value: 0 },
                        { Name: 'GraphNames', Value: emptyMulti },
                    ],
                    provider,
                ),
            );

            expect(emptyResult.Success).toBe(true);
            expect(explainSpy).toHaveBeenCalledWith('Invoices', caller, {
                GraphNames: [],
                Provider: provider,
            });
            expect(emptyResult.Message).not.toContain('## Canon Context');
        }
    });

    it('forwards both GraphName and GraphNames together when both are supplied', async () => {
        const result = await new TestableGetEntityDetailsAction().RunForTest(
            makeParams(
                [
                    { Name: 'EntityName', Value: 'Invoices' },
                    { Name: 'SampleRowCount', Value: 0 },
                    { Name: 'GraphName', Value: 'Finance' },
                    { Name: 'GraphNames', Value: ['Sales'] },
                ],
                provider,
            ),
        );

        expect(result.Success).toBe(true);
        expect(explainSpy).toHaveBeenCalledWith('Invoices', caller, {
            GraphName: 'Finance',
            GraphNames: ['Sales'],
            Provider: provider,
        });
    });

    it('treats null GraphName and null GraphNames as unset so implicit default scope applies', async () => {
        await new TestableGetEntityDetailsAction().RunForTest(
            makeParams(
                [
                    { Name: 'EntityName', Value: 'Invoices' },
                    { Name: 'SampleRowCount', Value: 0 },
                    { Name: 'GraphName', Value: null },
                ],
                provider,
            ),
        );

        expect(explainSpy).toHaveBeenCalledWith('Invoices', caller, provider);

        explainSpy.mockClear();
        await new TestableGetEntityDetailsAction().RunForTest(
            makeParams(
                [
                    { Name: 'EntityName', Value: 'Invoices' },
                    { Name: 'SampleRowCount', Value: 0 },
                    { Name: 'GraphNames', Value: null },
                ],
                provider,
            ),
        );

        expect(explainSpy).toHaveBeenCalledWith('Invoices', caller, provider);
    });
});
