/**
 * Shared fixtures for the agent-memory note tests: a metadata provider whose `GetEntityObject` returns
 * a caller-chosen entity, an `MJ: AI Agent Notes` entity info, and a note factory.
 */
import {
    BaseEntity,
    CompositeKey,
    DatasetResultType,
    DatasetStatusResultType,
    EntityInfo,
    EntityRecordNameResult,
    GetEntityObjectOptions,
    ILocalStorageProvider,
    IMetadataProvider,
    PotentialDuplicateResponse,
    ProviderBase,
    ProviderType,
    RecordDependency,
    RecordMergeResult,
    RunQueryResult,
    RunViewResult,
    ScoredCandidate,
    TransactionGroupBase,
    UserInfo,
} from '@memberjunction/core';
import { MJAIAgentNoteEntity } from '@memberjunction/core-entities';

export const AGENT_ID = '11111111-1111-4111-8111-111111111111';
export const USER_ID = '22222222-2222-4222-8222-222222222222';
export const COMPANY_ID = '33333333-3333-4333-8333-333333333333';
export const NOTE_TYPE_ID = '44444444-4444-4444-8444-444444444444';

export function makeUser(id = USER_ID): UserInfo {
    return new UserInfo(null, { ID: id, Name: 'Phase1 User', Email: 'phase1@example.com', Type: 'Owner' });
}

export function makeRunViewResult<T>(results: T[]): RunViewResult<T> {
    return {
        Success: true,
        Results: results,
        RowCount: results.length,
        TotalRowCount: results.length,
        ExecutionTime: 0,
        ErrorMessage: '',
    };
}

export class TestMetadataProvider extends ProviderBase {
    private readonly getEntityFn: (entityName: string) => Promise<BaseEntity>;

    constructor(getEntityFn: (entityName: string) => Promise<BaseEntity>, private readonly currentUser: UserInfo = makeUser()) {
        super();
        this.getEntityFn = getEntityFn;
    }

    public override get CurrentUser(): UserInfo { return this.currentUser; }
    public get ProviderType(): ProviderType { return 'Database'; }
    public get DatabaseConnection(): null { return null; }
    public get InstanceConnectionString(): string { return 'test://memory-phase1'; }
    public get LocalStorageProvider(): ILocalStorageProvider { throw new Error('Not used in unit test'); }
    protected get AllowRefresh(): boolean { return false; }
    protected get Metadata(): IMetadataProvider { return this; }

    public override GetEntityObject<T extends BaseEntity>(entityName: string, _contextUser?: UserInfo): Promise<T>;
    public override GetEntityObject<T extends BaseEntity>(entityName: string, _loadKey: CompositeKey, _contextUser?: UserInfo): Promise<T>;
    public override GetEntityObject<T extends BaseEntity>(
        entityName: string,
        _loadKeyOrUser?: CompositeKey | UserInfo,
        _contextUser?: UserInfo
    ): Promise<T> {
        return this.getEntityFn(entityName) as Promise<T>;
    }

    public override GetEntityObjectWithOptions<T extends BaseEntity>(
        entityName: string,
        _options: GetEntityObjectOptions,
        _contextUser?: UserInfo
    ): Promise<T> {
        return this.getEntityFn(entityName) as Promise<T>;
    }

    protected InternalGetEntityRecordName(): Promise<string> { throw new Error('Not used in unit test'); }
    protected InternalGetEntityRecordNames(): Promise<EntityRecordNameResult[]> { throw new Error('Not used in unit test'); }
    public GetRecordFavoriteStatus(): Promise<boolean> { throw new Error('Not used in unit test'); }
    public SetRecordFavoriteStatus(): Promise<void> { throw new Error('Not used in unit test'); }
    protected InternalRunView<T>(): Promise<RunViewResult<T>> { throw new Error('Not used in unit test'); }
    protected InternalRunViews<T>(): Promise<RunViewResult<T>[]> { throw new Error('Not used in unit test'); }
    protected InternalRunQuery(): Promise<RunQueryResult> { throw new Error('Not used in unit test'); }
    protected InternalRunQueries(): Promise<RunQueryResult[]> { throw new Error('Not used in unit test'); }
    protected searchEntitiesSemanticPass(): Promise<ScoredCandidate[]> { throw new Error('Not used in unit test'); }
    protected InternalExecuteQueryFromSpec(): Promise<RunQueryResult> { throw new Error('Not used in unit test'); }
    protected GetCurrentUser(): Promise<UserInfo> { return Promise.resolve(this.currentUser); }
    public GetRecordDependencies(): Promise<RecordDependency[]> { throw new Error('Not used in unit test'); }
    public GetRecordDuplicates(): Promise<PotentialDuplicateResponse> { throw new Error('Not used in unit test'); }
    public MergeRecords(): Promise<RecordMergeResult> { throw new Error('Not used in unit test'); }
    public GetDatasetByName(): Promise<DatasetResultType> { throw new Error('Not used in unit test'); }
    public GetDatasetStatusByName(): Promise<DatasetStatusResultType> { throw new Error('Not used in unit test'); }
    public CreateTransactionGroup(): Promise<TransactionGroupBase> { throw new Error('Not used in unit test'); }
}

export const NOTE_ENTITY_INFO = new EntityInfo({
    Name: 'MJ: AI Agent Notes',
    Fields: [
        { Name: 'ID', IsPrimaryKey: true, Type: 'uniqueidentifier' },
        { Name: 'AgentID', Type: 'uniqueidentifier', AllowUpdateAPI: true },
        { Name: 'AgentNoteTypeID', Type: 'uniqueidentifier', AllowUpdateAPI: true },
        { Name: 'UserID', Type: 'uniqueidentifier', AllowUpdateAPI: true },
        { Name: 'CompanyID', Type: 'uniqueidentifier', AllowUpdateAPI: true },
        { Name: 'Note', Type: 'nvarchar', AllowUpdateAPI: true },
        { Name: 'Type', Type: 'nvarchar', AllowUpdateAPI: true },
        { Name: 'Status', Type: 'nvarchar', AllowUpdateAPI: true },
        { Name: 'IsAutoGenerated', Type: 'bit', AllowUpdateAPI: true },
        { Name: 'AccessCount', Type: 'int', AllowUpdateAPI: true },
        { Name: 'Comments', Type: 'nvarchar', AllowUpdateAPI: true },
        { Name: 'ConsolidatedIntoNoteID', Type: 'uniqueidentifier', AllowUpdateAPI: true },
        { Name: 'ConsolidationCount', Type: 'int', AllowUpdateAPI: true },
        { Name: 'DerivedFromNoteIDs', Type: 'nvarchar', AllowUpdateAPI: true },
        { Name: 'ProtectionTier', Type: 'nvarchar', AllowUpdateAPI: true },
        { Name: 'ImportanceScore', Type: 'decimal', AllowUpdateAPI: true },
        { Name: 'AuthorType', Type: 'nvarchar', AllowUpdateAPI: true },
        { Name: 'IsCanonical', Type: 'bit', AllowUpdateAPI: true },
        { Name: 'CanonApprovedByUserID', Type: 'uniqueidentifier', AllowUpdateAPI: true },
        { Name: 'CanonApprovedAt', Type: 'datetimeoffset', AllowUpdateAPI: true },
        { Name: 'PrimaryScopeEntityID', Type: 'uniqueidentifier', AllowUpdateAPI: true },
        { Name: 'PrimaryScopeRecordID', Type: 'nvarchar', AllowUpdateAPI: true },
        { Name: 'SecondaryScopes', Type: 'nvarchar', AllowUpdateAPI: true },
        { Name: '__mj_CreatedAt', Type: 'datetimeoffset' },
    ],
});

export const NOTE_SOURCE_ENTITY_INFO = new EntityInfo({
    Name: 'MJ: AI Agent Note Sources',
    Fields: [
        { Name: 'ID', IsPrimaryKey: true, Type: 'uniqueidentifier' },
        { Name: 'NoteID', Type: 'uniqueidentifier', AllowUpdateAPI: true },
        { Name: 'SourceNoteID', Type: 'uniqueidentifier', AllowUpdateAPI: true },
        { Name: 'RelationshipType', Type: 'nvarchar', AllowUpdateAPI: true },
        { Name: 'Sequence', Type: 'int', AllowUpdateAPI: true },
    ],
});

export function makeNoteEntity(
    id: string,
    overrides: Partial<{
        AgentID: string | null;
        UserID: string | null;
        CompanyID: string | null;
        Note: string;
        Type: MJAIAgentNoteEntity['Type'];
        Status: MJAIAgentNoteEntity['Status'];
        IsCanonical: boolean;
        CanonApprovedByUserID: string | null;
        CanonApprovedAt: Date | null;
        AuthorType: MJAIAgentNoteEntity['AuthorType'];
        ConsolidationCount: number;
        DerivedFromNoteIDs: string | null;
        ProtectionTier: MJAIAgentNoteEntity['ProtectionTier'];
        PrimaryScopeEntityID: string | null;
        PrimaryScopeRecordID: string | null;
        SecondaryScopes: string | null;
        __mj_CreatedAt: Date;
        EntityInfoOverride: EntityInfo;
    }> = {}
): MJAIAgentNoteEntity {
    const entity = new MJAIAgentNoteEntity(overrides.EntityInfoOverride ?? NOTE_ENTITY_INFO);
    const isCanon = overrides.IsCanonical ?? false;
    const status = overrides.Status ?? 'Active';
    // Default valid approver + timestamp for approved canonical test fixtures unless explicitly overridden (e.g. null to test unapproved flagged notes)
    const defaultApprovedBy = isCanon && status === 'Active' ? USER_ID : null;
    const defaultApprovedAt = isCanon && status === 'Active' ? new Date('2026-11-01T00:00:00Z') : null;
    entity.LoadFromData({
        ID: id,
        AgentID: overrides.AgentID !== undefined ? overrides.AgentID : AGENT_ID,
        UserID: overrides.UserID !== undefined ? overrides.UserID : null,
        CompanyID: overrides.CompanyID !== undefined ? overrides.CompanyID : null,
        Note: overrides.Note ?? `Note ${id}`,
        Type: overrides.Type ?? 'Preference',
        Status: status,
        IsCanonical: isCanon,
        CanonApprovedByUserID: overrides.CanonApprovedByUserID !== undefined ? overrides.CanonApprovedByUserID : defaultApprovedBy,
        CanonApprovedAt: overrides.CanonApprovedAt !== undefined ? overrides.CanonApprovedAt : defaultApprovedAt,
        AuthorType: overrides.AuthorType ?? 'MemoryManager',
        ConsolidationCount: overrides.ConsolidationCount ?? 0,
        DerivedFromNoteIDs: overrides.DerivedFromNoteIDs ?? null,
        ProtectionTier: overrides.ProtectionTier ?? 'Standard',
        PrimaryScopeEntityID: overrides.PrimaryScopeEntityID ?? null,
        PrimaryScopeRecordID: overrides.PrimaryScopeRecordID ?? null,
        SecondaryScopes: overrides.SecondaryScopes ?? null,
        __mj_CreatedAt: overrides.__mj_CreatedAt ?? new Date('2026-11-01T00:00:00Z'),
    });
    return entity;
}
