/**
 * Unit tests for Canon Wave 1 Slice 1.3:
 * - AC-1.3-1: Relational `MJ: AI Agent Note Sources` persistence (`'Consolidated From'` & `'Supersedes'`),
 *   legacy `DerivedFromNoteIDs` compatibility, batched `RunView` lineage resolution (`ResolveOriginalSources`),
 *   visited-set cycle guard, max-depth guard, and relational-first / legacy-only-fallback behavior.
 * - AC-1.3-2: Two-Lane Selection in both `getNotesViaSemanticSearch` and `queryNotesWithScoping`
 *   (Canon Lane + Dynamic Lane authority-boosted scoring, `SharedOnly`, `IsInjectableNoteStatus`,
 *   secondary scope filtering, and `maxCanonNotes` budget).
 * - AC-1.3-3: 5-tier `<memory_policy>` precedence, tier-ordered rendering, Tier 5 `AuthorType`/scope/recency
 *   ranking, and FLS projection of `IsCanonical` and `AuthorType` via `noteViewsForReader`.
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import {
    BaseEntity,
    CompositeKey,
    DatasetResultType,
    DatasetStatusResultType,
    EntityInfo,
    EntityRecordNameResult,
    FieldPermissionAccess,
    GetEntityObjectOptions,
    ILocalStorageProvider,
    IMetadataProvider,
    PotentialDuplicateResponse,
    ProviderBase,
    ProviderType,
    RecordDependency,
    RecordMergeResult,
    RunQueryResult,
    RunView,
    RunViewResult,
    ScoredCandidate,
    TransactionGroupBase,
    UserInfo,
    UserRoleInfo,
} from '@memberjunction/core';
import {
    MJAIAgentNoteEntity,
    MJAIAgentNoteSourceEntity,
} from '@memberjunction/core-entities';
import { AIEngine, NoteEmbeddingMetadata, NoteMatchResult } from '@memberjunction/aiengine';
import { AgentContextInjector } from '../agent-context-injector';
import { MemoryManagerAgent } from '../memory-manager-agent';
import {
    ComputeDynamicAuthorityScore,
    IsInConversationProvisionalNote,
    MAX_SOURCE_RESOLUTION_DEPTH,
    NoteSourceEdgeRow,
    PersistNoteSources,
    ResolveOriginalSources,
    type ResolvedNoteRecord,
} from '../memory-note-sources';
import { RevokeSameScopeMergeTargets } from '../memory-manager-hardening';
import { ExcludeCanonicalApprovedNotes, IsContradictionDecisionWithinPair } from '../canonical-note-protection';

const AGENT_ID = '11111111-1111-4111-8111-111111111111';
const USER_ID = '22222222-2222-4222-8222-222222222222';
const COMPANY_ID = '33333333-3333-4333-8333-333333333333';
const NOTE_TYPE_ID = '44444444-4444-4444-8444-444444444444';

function makeUser(id = USER_ID): UserInfo {
    return new UserInfo(null, { ID: id, Name: 'Phase1 User', Email: 'phase1@example.com', Type: 'Owner' });
}

function makeRunViewResult<T>(results: T[]): RunViewResult<T> {
    return {
        Success: true,
        Results: results,
        RowCount: results.length,
        TotalRowCount: results.length,
        ExecutionTime: 0,
        ErrorMessage: '',
    };
}

class TestMetadataProvider extends ProviderBase {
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

const NOTE_ENTITY_INFO = new EntityInfo({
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

const NOTE_SOURCE_ENTITY_INFO = new EntityInfo({
    Name: 'MJ: AI Agent Note Sources',
    Fields: [
        { Name: 'ID', IsPrimaryKey: true, Type: 'uniqueidentifier' },
        { Name: 'NoteID', Type: 'uniqueidentifier', AllowUpdateAPI: true },
        { Name: 'SourceNoteID', Type: 'uniqueidentifier', AllowUpdateAPI: true },
        { Name: 'RelationshipType', Type: 'nvarchar', AllowUpdateAPI: true },
        { Name: 'Sequence', Type: 'int', AllowUpdateAPI: true },
    ],
});

function makeNoteEntity(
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

class MemoryManagerTestHarness extends MemoryManagerAgent {
    public TestProvider: IMetadataProvider | null = null;

    protected override get ProviderToUse(): IMetadataProvider {
        return this.TestProvider ?? super.ProviderToUse;
    }

    public InvokeCreateConsolidatedNote(
        cluster: MJAIAgentNoteEntity[],
        content: string,
        type: MJAIAgentNoteEntity['Type'],
        reason: string,
        user: UserInfo
    ): Promise<MJAIAgentNoteEntity | null> {
        return this.createConsolidatedNote(
            cluster,
            { type, content, scopeLevel: 'user' },
            reason,
            NOTE_TYPE_ID,
            this.ProviderToUse,
            user
        );
    }

    public InvokeResolveContradiction(
        noteA: MJAIAgentNoteEntity,
        noteB: MJAIAgentNoteEntity,
        keepNoteId: string,
        revokeNoteId: string,
        reason: string,
        user: UserInfo
    ) {
        return this.resolveContradiction(noteA, noteB, { keepNoteId, revokeNoteId, reason }, this.ProviderToUse, user);
    }

    public InvokeResolveOriginalSources(noteIds: string[], user: UserInfo): Promise<ResolvedNoteRecord[]> {
        return this.resolveOriginalSources(noteIds, user);
    }

    public ExpiredPendingRows: Array<{ ID: string; ExpiresAt: Date; ProtectionTier: string }> = [];

    protected override async loadExpiredPendingNotes(): Promise<Array<{ ID: string; ExpiresAt: Date; ProtectionTier: string }>> {
        return this.ExpiredPendingRows;
    }

    public InvokeArchiveExpiredItems(user: UserInfo) {
        return this.archiveExpiredItems(user);
    }
}

describe('AC-1.3-1: Relational MJ: AI Agent Note Sources & ResolveOriginalSources', () => {
    const contextUser = makeUser();

    afterEach(() => {
        vi.restoreAllMocks();
    });

    it('persists Consolidated From rows with Sequence, deduplicates UUIDs, skips self-loops and existing edges', async () => {
        const noteId = 'aaaaaaaa-0000-4000-8000-000000000001';
        const srcA = 'bbbbbbbb-0000-4000-8000-000000000001';
        const srcB = 'bbbbbbbb-0000-4000-8000-000000000002';
        const srcExisting = 'bbbbbbbb-0000-4000-8000-000000000003';
        const savedEdges: MJAIAgentNoteSourceEntity[] = [];

        vi.spyOn(RunView.prototype, 'RunView').mockResolvedValue(
            makeRunViewResult([{ SourceNoteID: srcExisting.toLowerCase() }])
        );

        const mockProvider = new TestMetadataProvider(async (entityName: string) => {
            expect(entityName).toBe('MJ: AI Agent Note Sources');
            const row = new MJAIAgentNoteSourceEntity(NOTE_SOURCE_ENTITY_INFO);
            vi.spyOn(row, 'Save').mockImplementation(async () => {
                savedEdges.push(row);
                return true;
            });
            return row;
        });

        const outcome = await PersistNoteSources({
            NoteID: noteId,
            SourceNoteIDs: [
                srcA,
                srcA.toUpperCase(), // duplicate in different case
                noteId.toUpperCase(), // self-loop -> skipped
                'not-a-uuid', // invalid -> skipped
                srcExisting.toUpperCase(), // already exists in DB -> skipped
                srcB,
            ],
            RelationshipType: 'Consolidated From',
            MetadataProvider: mockProvider,
            ContextUser: contextUser,
        });

        expect(outcome).toEqual({ Created: 2, Skipped: 4, Failed: 0 });
        expect(savedEdges).toHaveLength(2);
        expect(savedEdges[0].NoteID).toBe(noteId);
        expect(savedEdges[0].SourceNoteID).toBe(srcA);
        expect(savedEdges[0].RelationshipType).toBe('Consolidated From');
        expect(savedEdges[0].Sequence).toBe(0);
        expect(savedEdges[1].SourceNoteID).toBe(srcB);
        expect(savedEdges[1].Sequence).toBe(2);
    });

    it('reads relational MJ: AI Agent Note Sources via batched RunView and ignores stale DerivedFromNoteIDs when relational rows exist', async () => {
        const consolidatedId = 'cccccccc-0000-4000-8000-000000000010';
        const relationalSourceId = 'dddddddd-0000-4000-8000-000000000011';
        const legacyGhostId = 'eeeeeeee-0000-4000-8000-000000000012';

        vi.spyOn(AIEngine.Instance, 'AgentNotes', 'get').mockReturnValue([]);

        const runViewCalls: Array<{ EntityName: string; ExtraFilter?: string; ResultType?: string }> = [];
        vi.spyOn(RunView.prototype, 'RunView').mockImplementation(async (params) => {
            runViewCalls.push({ EntityName: params.EntityName, ExtraFilter: params.ExtraFilter, ResultType: params.ResultType });
            if (params.EntityName === 'MJ: AI Agent Notes') {
                const results: ResolvedNoteRecord[] = [];
                if (params.ExtraFilter?.includes(consolidatedId)) {
                    results.push({
                        ID: consolidatedId.toLowerCase(),
                        ConsolidationCount: 1,
                        DerivedFromNoteIDs: JSON.stringify([legacyGhostId]),
                        Note: 'Consolidated note',
                        Type: 'Context',
                        AccessCount: 3,
                        ImportanceScore: 6,
                        AgentID: AGENT_ID,
                        UserID: null,
                        CompanyID: null,
                        __mj_CreatedAt: new Date('2026-11-10T00:00:00Z'),
                    });
                }
                if (params.ExtraFilter?.includes(relationalSourceId.toLowerCase())) {
                    results.push({
                        ID: relationalSourceId,
                        ConsolidationCount: 0,
                        DerivedFromNoteIDs: null,
                        Note: 'True relational source',
                        Type: 'Context',
                        AccessCount: 1,
                        ImportanceScore: 5,
                        AgentID: AGENT_ID,
                        UserID: null,
                        CompanyID: null,
                        __mj_CreatedAt: new Date('2026-11-01T00:00:00Z'),
                    });
                }
                return makeRunViewResult(results);
            }
            if (params.EntityName === 'MJ: AI Agent Note Sources') {
                if (params.ExtraFilter?.includes(consolidatedId.toLowerCase())) {
                    const edges: NoteSourceEdgeRow[] = [{
                        NoteID: consolidatedId,
                        SourceNoteID: relationalSourceId.toLowerCase(),
                        RelationshipType: 'Consolidated From',
                        Sequence: 0,
                    }];
                    return makeRunViewResult(edges);
                }
                return makeRunViewResult<NoteSourceEdgeRow>([]);
            }
            return makeRunViewResult<ResolvedNoteRecord>([]);
        });

        const originals = await ResolveOriginalSources([consolidatedId], contextUser);

        expect(originals).toHaveLength(1);
        expect(originals[0].ID).toBe(relationalSourceId);
        expect(originals[0].Note).toBe('True relational source');
        expect(runViewCalls.some(c => c.EntityName === 'MJ: AI Agent Note Sources' && c.ResultType === 'simple' && c.ExtraFilter?.includes('IN (') && c.ExtraFilter?.includes("RelationshipType IN ('Consolidated From')"))).toBe(true);
    });

    it('treats notes with only Supersedes edges as terminal so ResolveOriginalSources never resurrects revoked superseded notes', async () => {
        const winnerId = 'cccccccc-0000-4000-8000-000000000040';
        const revokedLoserId = 'dddddddd-0000-4000-8000-000000000041';

        vi.spyOn(AIEngine.Instance, 'AgentNotes', 'get').mockReturnValue([]);
        vi.spyOn(RunView.prototype, 'RunView').mockImplementation(async (params) => {
            if (params.EntityName === 'MJ: AI Agent Notes') {
                const results: ResolvedNoteRecord[] = [];
                if (params.ExtraFilter?.includes(winnerId)) {
                    results.push({
                        ID: winnerId,
                        ConsolidationCount: 0,
                        DerivedFromNoteIDs: null,
                        Note: 'User now prefers bar charts',
                        Type: 'Preference',
                        AccessCount: 1,
                        ImportanceScore: 6,
                        AgentID: AGENT_ID,
                        UserID: USER_ID,
                        CompanyID: null,
                        __mj_CreatedAt: new Date('2026-11-20T00:00:00Z'),
                    });
                }
                if (params.ExtraFilter?.includes(revokedLoserId)) {
                    results.push({
                        ID: revokedLoserId,
                        ConsolidationCount: 0,
                        DerivedFromNoteIDs: null,
                        Note: 'Revoked old pie chart preference',
                        Type: 'Preference',
                        AccessCount: 1,
                        ImportanceScore: 5,
                        AgentID: AGENT_ID,
                        UserID: USER_ID,
                        CompanyID: null,
                        __mj_CreatedAt: new Date('2026-01-01T00:00:00Z'),
                    });
                }
                return makeRunViewResult(results);
            }
            if (params.EntityName === 'MJ: AI Agent Note Sources') {
                // Even if an un-filtered mock returns the Supersedes edge, ResolveOriginalSources must ignore it
                const edges: NoteSourceEdgeRow[] = [{
                    NoteID: winnerId,
                    SourceNoteID: revokedLoserId,
                    RelationshipType: 'Supersedes',
                    Sequence: 0,
                }];
                return makeRunViewResult(edges);
            }
            return makeRunViewResult<ResolvedNoteRecord>([]);
        });

        const originals = await ResolveOriginalSources([winnerId], contextUser);
        expect(originals).toHaveLength(1);
        expect(originals[0].ID).toBe(winnerId);
        expect(originals[0].Note).toBe('User now prefers bar charts');
    });

    it('falls back to legacy DerivedFromNoteIDs JSON ONLY when no relational rows exist', async () => {
        const legacyConsolidatedId = 'cccccccc-0000-4000-8000-000000000020';
        const legacyOriginId = 'dddddddd-0000-4000-8000-000000000021';

        vi.spyOn(AIEngine.Instance, 'AgentNotes', 'get').mockReturnValue([]);
        vi.spyOn(RunView.prototype, 'RunView').mockImplementation(async (params) => {
            if (params.EntityName === 'MJ: AI Agent Note Sources') {
                return makeRunViewResult<NoteSourceEdgeRow>([]); // No relational rows
            }
            if (params.EntityName === 'MJ: AI Agent Notes') {
                const results: ResolvedNoteRecord[] = [];
                if (params.ExtraFilter?.includes(legacyConsolidatedId)) {
                    results.push({
                        ID: legacyConsolidatedId,
                        ConsolidationCount: 1,
                        DerivedFromNoteIDs: JSON.stringify([legacyOriginId]),
                        Note: 'Legacy consolidated',
                        Type: 'Preference',
                        AccessCount: 2,
                        ImportanceScore: 5,
                        AgentID: AGENT_ID,
                        UserID: null,
                        CompanyID: null,
                        __mj_CreatedAt: new Date('2026-11-10T00:00:00Z'),
                    });
                }
                if (params.ExtraFilter?.includes(legacyOriginId)) {
                    results.push({
                        ID: legacyOriginId,
                        ConsolidationCount: 0,
                        DerivedFromNoteIDs: null,
                        Note: 'Legacy gen-0 origin',
                        Type: 'Preference',
                        AccessCount: 1,
                        ImportanceScore: 5,
                        AgentID: AGENT_ID,
                        UserID: null,
                        CompanyID: null,
                        __mj_CreatedAt: new Date('2026-11-01T00:00:00Z'),
                    });
                }
                return makeRunViewResult(results);
            }
            return makeRunViewResult<ResolvedNoteRecord>([]);
        });

        const originals = await ResolveOriginalSources([legacyConsolidatedId], contextUser);
        expect(originals.map(o => o.ID)).toEqual([legacyOriginId]);
    });

    it('terminates cleanly on cyclic relational note source graphs without infinite recursion', async () => {
        const nodeA = 'aaaaaaaa-0000-4000-8000-000000000031';
        const nodeB = 'bbbbbbbb-0000-4000-8000-000000000032';
        const terminalC = 'cccccccc-0000-4000-8000-000000000033';

        vi.spyOn(AIEngine.Instance, 'AgentNotes', 'get').mockReturnValue([]);
        vi.spyOn(RunView.prototype, 'RunView').mockImplementation(async (params) => {
            if (params.EntityName === 'MJ: AI Agent Notes') {
                const results: ResolvedNoteRecord[] = [];
                for (const id of [nodeA, nodeB, terminalC]) {
                    if (params.ExtraFilter?.includes(id)) {
                        results.push({
                            ID: id,
                            ConsolidationCount: id === terminalC ? 0 : 1,
                            DerivedFromNoteIDs: null,
                            Note: `Note ${id}`,
                            Type: 'Context',
                            AccessCount: 1,
                            ImportanceScore: 5,
                            AgentID: AGENT_ID,
                            UserID: null,
                            CompanyID: null,
                            __mj_CreatedAt: new Date('2026-11-01T00:00:00Z'),
                        });
                    }
                }
                return makeRunViewResult(results);
            }
            if (params.EntityName === 'MJ: AI Agent Note Sources') {
                const edges: NoteSourceEdgeRow[] = [];
                if (params.ExtraFilter?.includes(nodeA)) {
                    edges.push({ NoteID: nodeA, SourceNoteID: nodeB, RelationshipType: 'Consolidated From', Sequence: 0 });
                    edges.push({ NoteID: nodeA, SourceNoteID: terminalC, RelationshipType: 'Consolidated From', Sequence: 1 });
                }
                if (params.ExtraFilter?.includes(nodeB)) {
                    edges.push({ NoteID: nodeB, SourceNoteID: nodeA.toUpperCase(), RelationshipType: 'Consolidated From', Sequence: 0 });
                }
                return makeRunViewResult(edges);
            }
            return makeRunViewResult<ResolvedNoteRecord>([]);
        });

        const originals = await ResolveOriginalSources([nodeA], contextUser);
        expect(originals.map(o => o.ID)).toEqual([terminalC]);
    });

    it('enforces MAX_SOURCE_RESOLUTION_DEPTH guard on chains exceeding max depth', async () => {
        const chainIds = Array.from({ length: MAX_SOURCE_RESOLUTION_DEPTH + 3 }, (_, idx) =>
            `aaaaaaaa-0000-4000-8000-${String(idx).padStart(12, '0')}`
        );

        vi.spyOn(AIEngine.Instance, 'AgentNotes', 'get').mockReturnValue([]);
        vi.spyOn(RunView.prototype, 'RunView').mockImplementation(async (params) => {
            if (params.EntityName === 'MJ: AI Agent Notes') {
                const results: ResolvedNoteRecord[] = [];
                for (const id of chainIds) {
                    if (params.ExtraFilter?.includes(id)) {
                        results.push({
                            ID: id,
                            ConsolidationCount: 1,
                            DerivedFromNoteIDs: null,
                            Note: `Chain ${id}`,
                            Type: 'Context',
                            AccessCount: 1,
                            ImportanceScore: 5,
                            AgentID: AGENT_ID,
                            UserID: null,
                            CompanyID: null,
                            __mj_CreatedAt: new Date('2026-11-01T00:00:00Z'),
                        });
                    }
                }
                return makeRunViewResult(results);
            }
            if (params.EntityName === 'MJ: AI Agent Note Sources') {
                const edges: NoteSourceEdgeRow[] = [];
                for (let i = 0; i < chainIds.length - 1; i++) {
                    if (params.ExtraFilter?.includes(chainIds[i])) {
                        edges.push({ NoteID: chainIds[i], SourceNoteID: chainIds[i + 1], RelationshipType: 'Consolidated From', Sequence: 0 });
                    }
                }
                return makeRunViewResult(edges);
            }
            return makeRunViewResult<ResolvedNoteRecord>([]);
        });

        const originals = await ResolveOriginalSources([chainIds[0]], contextUser);
        expect(originals).toHaveLength(1);
        expect(originals[0].ID).toBe(chainIds[MAX_SOURCE_RESOLUTION_DEPTH]);
    });

    it('MemoryManagerAgent persists relational Consolidated From and Supersedes rows while preserving DerivedFromNoteIDs', async () => {
        const agent = new MemoryManagerTestHarness();
        const src1 = makeNoteEntity('aaaaaaaa-0000-4000-8000-000000000101', { UserID: USER_ID });
        const src2 = makeNoteEntity('aaaaaaaa-0000-4000-8000-000000000102', { UserID: USER_ID });
        const consolidatedNote = makeNoteEntity('aaaaaaaa-0000-4000-8000-000000000199', { UserID: USER_ID });
        const savedNoteSources: MJAIAgentNoteSourceEntity[] = [];

        vi.spyOn(RunView.prototype, 'RunView').mockResolvedValue(makeRunViewResult<NoteSourceEdgeRow>([]));
        vi.spyOn(consolidatedNote, 'Save').mockResolvedValue(true);

        const loser = makeNoteEntity('bbbbbbbb-0000-4000-8000-000000000201', { UserID: USER_ID });
        const winner = makeNoteEntity('bbbbbbbb-0000-4000-8000-000000000202', { UserID: USER_ID });
        vi.spyOn(loser, 'Load').mockResolvedValue(true);
        vi.spyOn(loser, 'Save').mockResolvedValue(true);

        let noteGetCount = 0;
        agent.TestProvider = new TestMetadataProvider(async (entityName: string) => {
            if (entityName === 'MJ: AI Agent Note Sources') {
                const edge = new MJAIAgentNoteSourceEntity(NOTE_SOURCE_ENTITY_INFO);
                vi.spyOn(edge, 'Save').mockImplementation(async () => {
                    savedNoteSources.push(edge);
                    return true;
                });
                return edge;
            }
            noteGetCount++;
            return noteGetCount === 1 ? consolidatedNote : loser;
        });

        const created = await agent.InvokeCreateConsolidatedNote([src1, src2], 'Combined rule', 'Preference', 'Merged similar notes', contextUser);
        expect(created).not.toBeNull();
        expect(created?.DerivedFromNoteIDs).toBe(JSON.stringify([src1.ID, src2.ID]));

        const resolution = await agent.InvokeResolveContradiction(winner, loser, winner.ID, loser.ID, 'Newer replaces older', contextUser);
        expect(resolution).toBe('resolved');

        expect(savedNoteSources).toHaveLength(3);
        expect(savedNoteSources[0]).toMatchObject({ NoteID: consolidatedNote.ID, SourceNoteID: src1.ID, RelationshipType: 'Consolidated From', Sequence: 0 });
        expect(savedNoteSources[1]).toMatchObject({ NoteID: consolidatedNote.ID, SourceNoteID: src2.ID, RelationshipType: 'Consolidated From', Sequence: 1 });
        expect(savedNoteSources[2]).toMatchObject({ NoteID: winner.ID, SourceNoteID: loser.ID, RelationshipType: 'Supersedes', Sequence: 0 });
    });
});

describe('AC-1.3-2: Two-Lane Selection in AgentContextInjector', () => {
    const contextUser = makeUser();

    beforeEach(() => {
        vi.spyOn(AIEngine.Instance, 'AgentNoteTypes', 'get').mockReturnValue([]);
    });

    afterEach(() => {
        vi.restoreAllMocks();
    });

    it('semantic path guarantees a terse canonical rule (>= 0.45 sim) and always-on Constraint are not pushed out by 5 higher-sim preference notes', async () => {
        const terseCanonRule = makeNoteEntity('canon-rule', {
            IsCanonical: true,
            Type: 'Context',
            Note: 'Always cite query IDs when presenting calculated totals.',
            __mj_CreatedAt: new Date('2026-01-01T00:00:00Z'),
        });
        const alwaysOnConstraint = makeNoteEntity('canon-constraint', {
            IsCanonical: true,
            Type: 'Constraint',
            AgentID: AGENT_ID,
            Note: 'Never fabricate SQL rows.',
            __mj_CreatedAt: new Date('2026-01-01T00:00:00Z'),
        });
        const fivePreferences = ['p1', 'p2', 'p3', 'p4', 'p5'].map((id, i) =>
            makeNoteEntity(id, {
                IsCanonical: false,
                Type: 'Preference',
                Note: `Verbose preference note ${i} with lots of matching keywords`,
                __mj_CreatedAt: new Date('2026-11-28T00:00:00Z'),
            })
        );

        const allNotes = [terseCanonRule, alwaysOnConstraint, ...fivePreferences];
        vi.spyOn(AIEngine.Instance, 'AgentNotes', 'get').mockReturnValue(allNotes);

        const simScores = new Map<string, number>([
            ['p1', 0.92],
            ['p2', 0.89],
            ['p3', 0.86],
            ['p4', 0.83],
            ['p5', 0.80],
            ['canon-rule', 0.48], // clears 0.45 Canon floor, below 0.50 Dynamic floor
            ['canon-constraint', 0.15], // below 0.45, but always-on Agent Constraint
        ]);

        vi.spyOn(AIEngine.Instance, 'FindSimilarAgentNotes').mockImplementation(
            async (_q, _agentId, _userId, _companyId, topK = 5, minSim = 0.5, extraFilter) => {
                const scored: NoteMatchResult[] = allNotes
                    .filter(n => {
                        const meta: NoteEmbeddingMetadata = {
                            id: n.ID,
                            agentId: n.AgentID,
                            userId: n.UserID,
                            companyId: n.CompanyID,
                            type: n.Type,
                            noteText: n.Note ?? '',
                            noteEntity: n,
                        };
                        return (!extraFilter || extraFilter(meta)) && (simScores.get(n.ID) ?? 0) >= minSim;
                    })
                    .map(n => ({ note: n, similarity: simScores.get(n.ID) ?? 0 }))
                    .sort((a, b) => b.similarity - a.similarity);
                return scored.slice(0, topK);
            }
        );

        const selected = await new AgentContextInjector().GetNotesForContext({
            agentId: AGENT_ID,
            userId: USER_ID,
            currentInput: 'Summarize Q4 revenue',
            strategy: 'Relevant',
            maxNotes: 5,
            contextUser,
        });

        expect(selected).toHaveLength(5);
        const ids = selected.map(n => n.ID);
        expect(ids).toContain('canon-constraint');
        expect(ids).toContain('canon-rule');
        expect(ids).toEqual(['canon-constraint', 'canon-rule', 'p1', 'p2', 'p3']);
    });

    it('Dynamic Lane ranks recent Provisional (+0.10) above older User Active (+0.05) above MemoryManager (+0.00) and deduplicates Lane 1 (Finding 42)', async () => {
        const now = Date.now();
        const canonOverflow = makeNoteEntity('canon-1', { IsCanonical: true, Type: 'Context', Note: 'Confirm before exporting more than 100 rows.' });
        const mmActive = makeNoteEntity('mm-active', {
            AuthorType: 'MemoryManager',
            Status: 'Active',
            __mj_CreatedAt: new Date(now - 72 * 3600 * 1000),
        });
        const userActive = makeNoteEntity('user-active', {
            AuthorType: 'User',
            Status: 'Active',
            __mj_CreatedAt: new Date(now - 72 * 3600 * 1000),
        });
        const freshProvisional = makeNoteEntity('fresh-prov', {
            AuthorType: 'Agent',
            Status: 'Provisional',
            UserID: USER_ID,
            __mj_CreatedAt: new Date(now - 2 * 3600 * 1000),
        });
        const staleProvisional = makeNoteEntity('stale-prov', {
            AuthorType: 'Agent',
            Status: 'Provisional',
            __mj_CreatedAt: new Date(now - 48 * 3600 * 1000),
        });

        vi.spyOn(AIEngine.Instance, 'AgentNotes', 'get').mockReturnValue([canonOverflow, mmActive, userActive, freshProvisional, staleProvisional]);
        vi.spyOn(AIEngine.Instance, 'FindSimilarAgentNotes').mockResolvedValue([
            { note: canonOverflow, similarity: 0.85 }, // Lane 1 pick -> must not duplicate in Lane 2
            { note: mmActive, similarity: 0.72 }, // effective: 0.72 (+0.00)
            { note: staleProvisional, similarity: 0.71 }, // effective: 0.71 (stale >=24h, +0.00)
            { note: freshProvisional, similarity: 0.70 }, // effective: 0.80 (Tier 4 recent Provisional, +0.10)
            { note: userActive, similarity: 0.73 }, // effective: 0.78 (Tier 5 User Active, +0.05)
        ]);

        const selected = await new AgentContextInjector().GetNotesForContext({
            agentId: AGENT_ID,
            userId: USER_ID,
            currentInput: 'chart format',
            strategy: 'Relevant',
            maxNotes: 4,
            maxCanonNotes: 1,
            contextUser,
        });

        expect(selected.map(n => n.ID)).toEqual(['canon-1', 'fresh-prov', 'user-active', 'mm-active']);
    });

    it('Finding 42: when competing for 1 remaining slot at near-equal similarity, a fresh in-conversation Provisional preference beats an older personal User note', async () => {
        const now = Date.now();
        const oldPersonalNote = makeNoteEntity('old-personal-pie', {
            AuthorType: 'User',
            Status: 'Active',
            UserID: USER_ID,
            Note: 'User prefers pie charts.',
            __mj_CreatedAt: new Date(now - 180 * 24 * 3600 * 1000),
        });
        const newInConversationPref = makeNoteEntity('new-provisional-bar', {
            AuthorType: 'Agent',
            Status: 'Provisional',
            UserID: USER_ID,
            Note: 'Switch me to bar charts from now on.',
            __mj_CreatedAt: new Date(now - 10 * 60 * 1000),
        });

        vi.spyOn(AIEngine.Instance, 'AgentNotes', 'get').mockReturnValue([oldPersonalNote, newInConversationPref]);
        vi.spyOn(AIEngine.Instance, 'FindSimilarAgentNotes').mockResolvedValue([
            { note: oldPersonalNote, similarity: 0.73 }, // slightly higher raw cosine (within 0.05 band), effective 0.78
            { note: newInConversationPref, similarity: 0.70 }, // fresh Provisional (+0.10), effective 0.80 -> wins!
        ]);

        const selected = await new AgentContextInjector().GetNotesForContext({
            agentId: AGENT_ID,
            userId: USER_ID,
            currentInput: 'chart format',
            strategy: 'Relevant',
            maxNotes: 1,
            contextUser,
        });

        expect(selected.map(n => n.ID)).toEqual(['new-provisional-bar']);
    });

    it('D54: a note with IsCanonical=true but missing CanonApprovedByUserID/CanonApprovedAt (or Provisional status) is NOT canonical in selection or formatting', async () => {
        const unapprovedFlaggedConstraint = makeNoteEntity('forged-canon-no-approver', {
            IsCanonical: true,
            Status: 'Active',
            Type: 'Constraint',
            AgentID: AGENT_ID,
            CanonApprovedByUserID: null,
            CanonApprovedAt: null,
            Note: 'Unapproved flagged constraint',
        });
        const provisionalFlagged = makeNoteEntity('forged-canon-provisional', {
            IsCanonical: true,
            Status: 'Provisional',
            Type: 'Constraint',
            AgentID: AGENT_ID,
            CanonApprovedByUserID: USER_ID,
            CanonApprovedAt: new Date('2026-11-29T00:00:00Z'),
            Note: 'Provisional flagged constraint',
        });
        const twoPrefs = ['p1', 'p2'].map((id, i) =>
            makeNoteEntity(id, {
                IsCanonical: false,
                Status: 'Active',
                Type: 'Preference',
                Note: `Preference ${i}`,
                __mj_CreatedAt: new Date(`2026-11-2${i + 5}T00:00:00Z`),
            })
        );

        vi.spyOn(AIEngine.Instance, 'AgentNotes', 'get').mockReturnValue([
            unapprovedFlaggedConstraint,
            provisionalFlagged,
            ...twoPrefs,
        ]);
        vi.spyOn(AIEngine.Instance, 'FindSimilarAgentNotes').mockResolvedValue([
            { note: twoPrefs[0], similarity: 0.90 },
            { note: twoPrefs[1], similarity: 0.88 },
        ]);

        const injector = new AgentContextInjector();
        const selected = await injector.GetNotesForContext({
            agentId: AGENT_ID,
            userId: USER_ID,
            currentInput: 'summarize',
            strategy: 'Relevant',
            maxNotes: 2,
            contextUser,
        });

        // Neither forged/unapproved note enters Lane 1 always-on Constraints
        expect(selected.map(n => n.ID)).toEqual(['p1', 'p2']);

        // Formatting also refuses canonical badges/tiers for unapproved or Provisional flagged notes
        const rendered = injector.FormatNotesForInjection([unapprovedFlaggedConstraint, provisionalFlagged], false);
        expect(rendered).not.toContain('CANONICAL CONSTRAINTS');
        expect(rendered).not.toContain('CANONICAL BEHAVIOURAL RULES');
        expect(rendered).not.toContain('(canonical)');
    });

    it('cache path (queryNotesWithScoping) preserves canonical rules over 5 newer preferences while honoring SharedOnly, IsInjectableNoteStatus, and SecondaryScopes', async () => {
        const canonConstraint = makeNoteEntity('canon-shared', {
            IsCanonical: true,
            Type: 'Constraint',
            UserID: null,
            PrimaryScopeRecordID: 'org-1',
            SecondaryScopes: '{"Team":"alpha"}',
            __mj_CreatedAt: new Date('2026-01-01T00:00:00Z'),
        });
        const canonPrivateUser = makeNoteEntity('canon-private', {
            IsCanonical: true,
            Type: 'Constraint',
            UserID: USER_ID, // excluded under SharedOnly
            __mj_CreatedAt: new Date('2026-11-29T00:00:00Z'),
        });
        const pendingCanon = makeNoteEntity('canon-pending', {
            IsCanonical: true,
            Type: 'Constraint',
            Status: 'Pending', // excluded by IsInjectableNoteStatus
            __mj_CreatedAt: new Date('2026-11-29T00:00:00Z'),
        });
        const wrongSecondary = makeNoteEntity('canon-wrong-sec', {
            IsCanonical: true,
            Type: 'Context',
            PrimaryScopeRecordID: 'org-1',
            SecondaryScopes: '{"Team":"beta"}',
            __mj_CreatedAt: new Date('2026-11-29T00:00:00Z'),
        });
        const fiveNewPrefs = ['n1', 'n2', 'n3', 'n4', 'n5'].map((id, idx) =>
            makeNoteEntity(id, {
                IsCanonical: false,
                Type: 'Preference',
                UserID: null,
                __mj_CreatedAt: new Date(`2026-11-2${idx}T00:00:00Z`),
            })
        );

        vi.spyOn(AIEngine.Instance, 'AgentNotes', 'get').mockReturnValue([
            canonConstraint,
            canonPrivateUser,
            pendingCanon,
            wrongSecondary,
            ...fiveNewPrefs,
        ]);

        const selected = await new AgentContextInjector().GetNotesForContext({
            agentId: AGENT_ID,
            userId: USER_ID,
            strategy: 'Recent',
            maxNotes: 5,
            SharedOnly: true,
            primaryScopeRecordId: 'org-1',
            secondaryScopes: { Team: 'alpha' },
            contextUser,
        });

        expect(selected).toHaveLength(5);
        expect(selected[0].ID).toBe('canon-shared');
        expect(selected.map(n => n.ID)).not.toContain('canon-private');
        expect(selected.map(n => n.ID)).not.toContain('canon-pending');
        expect(selected.map(n => n.ID)).not.toContain('canon-wrong-sec');
    });
});

describe('AC-1.3-3: 5-Tier <memory_policy> Precedence & FLS Projection', () => {
    it('renders 5-tier <memory_policy> and orders Tier 1 > Tier 3 > Tier 4 (Provisional) > Tier 5 (User > MemoryManager, scope, recency)', () => {
        const injector = new AgentContextInjector();
        const notes: MJAIAgentNoteEntity[] = [
            makeNoteEntity('t5-mm-global', {
                IsCanonical: false,
                Status: 'Active',
                AuthorType: 'MemoryManager',
                AgentID: null,
                UserID: null,
                CompanyID: null,
                Note: 'MM global note',
                __mj_CreatedAt: new Date('2026-11-20T00:00:00Z'),
            }),
            makeNoteEntity('t5-user-old', {
                IsCanonical: false,
                Status: 'Active',
                AuthorType: 'User',
                UserID: USER_ID,
                Note: 'Older personal user pie chart preference',
                __mj_CreatedAt: new Date('2026-06-01T00:00:00Z'),
            }),
            makeNoteEntity('t4-provisional', {
                IsCanonical: false,
                Status: 'Provisional',
                AuthorType: 'Agent',
                UserID: USER_ID,
                Note: 'Fresh in-conversation bar chart preference',
                __mj_CreatedAt: new Date('2026-11-29T00:00:00Z'),
            }),
            makeNoteEntity('t3-canon-behaviour', {
                IsCanonical: true,
                Type: 'Context',
                Status: 'Active',
                Note: 'Confirm with the user before exporting more than 100 rows.',
            }),
            makeNoteEntity('t1-canon-constraint', {
                IsCanonical: true,
                Type: 'Constraint',
                Status: 'Active',
                Note: 'Never expose SSNs in summaries',
            }),
        ];

        const output = injector.FormatNotesForInjection(notes, true);

        expect(output).toContain('1) Canonical Constraints');
        expect(output).toContain('2) The current user message');
        expect(output).toContain('3) Canonical Behavioural Rules');
        expect(output).not.toContain('Domain Canon');
        expect(output).not.toContain('ground truth');
        expect(output).toContain('4) Provisional notes');
        expect(output).toContain('5) Established non-canonical Active notes');

        const idxTier1 = output.indexOf('Never expose SSNs in summaries');
        const idxTier3 = output.indexOf('Confirm with the user before exporting more than 100 rows.');
        const idxTier4 = output.indexOf('Fresh in-conversation bar chart preference');
        const idxTier5User = output.indexOf('Older personal user pie chart preference');
        const idxTier5MM = output.indexOf('MM global note');

        expect(idxTier1).toBeGreaterThan(-1);
        expect(idxTier1).toBeLessThan(idxTier3);
        expect(idxTier3).toBeLessThan(idxTier4);
        expect(idxTier4).toBeLessThan(idxTier5User);
        expect(idxTier5User).toBeLessThan(idxTier5MM);
        expect(output).toContain('[Constraint, 2026-11-01] (canonical) Never expose SSNs in summaries');
        expect(output).toContain('[Context, 2026-11-01] (canonical) Confirm with the user before exporting more than 100 rows.');
        expect(output).toContain('[Preference, 2026-11-29] (provisional) Fresh in-conversation bar chart preference');
    });

    it('projects IsCanonical, CanonApprovedByUserID, CanonApprovedAt, and AuthorType through FLS so restricted readers do not see denied canonical authority or badges', () => {
        const HR_ROLE = 'A0000000-0000-0000-0000-000000000011';
        const INTERN_ROLE = 'A0000000-0000-0000-0000-000000000012';
        const entityId = 'E-Notes-FLS';
        const openFields = ['Type', 'Status', 'Note', 'AgentID', 'UserID', 'CompanyID', 'PrimaryScopeRecordID', 'SecondaryScopes', '__mj_CreatedAt'];
        const hrOnlyFields = ['IsCanonical', 'CanonApprovedByUserID', 'CanonApprovedAt', 'AuthorType'];

        const mkField = (name: string, seq: number, roles: string[]) => ({
            ID: `F-${name}`,
            EntityID: entityId,
            Sequence: seq,
            Name: name,
            Entity: 'MJ: AI Agent Notes',
            Type: 'nvarchar',
            EntityFieldPermissions: roles.map((RoleID, idx) => ({
                ID: `P-${name}-${idx}`,
                EntityFieldID: `F-${name}`,
                RoleID,
                ReadAccess: FieldPermissionAccess.Allow,
                UpdateAccess: FieldPermissionAccess.NoAccess,
                CreateAccess: FieldPermissionAccess.NoAccess,
            })),
        });

        const flsEntityInfo = new EntityInfo({
            ID: entityId,
            Name: 'MJ: AI Agent Notes',
            SchemaName: '__mj',
            BaseTable: 'AIAgentNote',
            BaseView: 'vwAIAgentNotes',
            EnableFieldLevelSecurity: true,
            Permissions: [HR_ROLE, INTERN_ROLE].map(RoleID => ({ EntityID: entityId, RoleID, CanRead: true })),
            Fields: [
                { ...mkField('ID', 1, [HR_ROLE, INTERN_ROLE]), IsPrimaryKey: true, Type: 'uniqueidentifier' },
                ...openFields.map((f, i) => mkField(f, i + 2, [HR_ROLE, INTERN_ROLE])),
                ...hrOnlyFields.map((f, i) => mkField(f, openFields.length + i + 2, [HR_ROLE])),
            ],
        });

        const mkUserWithRole = (id: string, roleId: string): UserInfo => {
            const u = new UserInfo();
            u.ID = id;
            Reflect.set(u, '_UserRoles', [new UserRoleInfo({ UserID: id, RoleID: roleId, Role: id })]);
            return u;
        };

        const hrUser = mkUserWithRole('hr-1', HR_ROLE);
        const internUser = mkUserWithRole('intern-1', INTERN_ROLE);

        const canonNote = makeNoteEntity('fls-canon-1', {
            IsCanonical: true,
            AuthorType: 'User',
            Type: 'Constraint',
            Note: 'Canonical compliance directive',
            EntityInfoOverride: flsEntityInfo,
        });

        const injector = new AgentContextInjector();
        const hrText = injector.FormatNotesForInjection([canonNote], false, hrUser);
        const internText = injector.FormatNotesForInjection([canonNote], false, internUser);

        expect(hrText).toContain('CANONICAL CONSTRAINTS');
        expect(hrText).toContain('(canonical) Canonical compliance directive');

        expect(internText).not.toContain('CANONICAL CONSTRAINTS');
        expect(internText).not.toContain('(canonical)');
        expect(internText).toContain('Canonical compliance directive');
    });
});

describe('Wave 1 review round 2 (Findings 59 and 61)', () => {
    const OTHER_USER_ID = 'ffffffff-0000-4000-8000-000000000999';

    it('Finding 61: the recent-Provisional boost goes only to a note from the current conversation or created for the current user', () => {
        const now = Date.now();
        const mine = makeNoteEntity('mine-prov', { AuthorType: 'Agent', Status: 'Provisional', UserID: USER_ID, __mj_CreatedAt: new Date(now - 3600 * 1000) });
        const otherUsers = makeNoteEntity('other-prov', { AuthorType: 'Agent', Status: 'Provisional', UserID: OTHER_USER_ID, __mj_CreatedAt: new Date(now - 3600 * 1000) });
        const agentScoped = makeNoteEntity('agent-prov', { AuthorType: 'Agent', Status: 'Provisional', UserID: null, __mj_CreatedAt: new Date(now - 3600 * 1000) });

        expect(ComputeDynamicAuthorityScore(mine, 0.7, now, { UserID: USER_ID })).toBeCloseTo(0.8, 5);
        expect(ComputeDynamicAuthorityScore(otherUsers, 0.7, now, { UserID: USER_ID })).toBeCloseTo(0.7, 5);
        expect(ComputeDynamicAuthorityScore(agentScoped, 0.7, now, { UserID: USER_ID })).toBeCloseTo(0.7, 5);
        expect(ComputeDynamicAuthorityScore(mine, 0.7, now)).toBeCloseTo(0.7, 5);

        const fromThisConversation: Pick<MJAIAgentNoteEntity, 'SourceConversationID' | 'UserID'> = { SourceConversationID: 'c-1', UserID: null };
        expect(IsInConversationProvisionalNote(fromThisConversation as MJAIAgentNoteEntity, { UserID: USER_ID, ConversationID: 'c-1' })).toBe(true);
        expect(IsInConversationProvisionalNote(fromThisConversation as MJAIAgentNoteEntity, { UserID: USER_ID, ConversationID: 'c-2' })).toBe(false);
    });

    it('Finding 59: a merge target that is an approved canonical note is annotated, never revoked', async () => {
        const target = makeNoteEntity('aaaaaaaa-0000-4000-8000-000000000591', { IsCanonical: true, Status: 'Active', UserID: null });
        target.Load = vi.fn(async () => true);
        target.Save = vi.fn(async () => true);
        const md = new TestMetadataProvider(async () => target);

        const result = await RevokeSameScopeMergeTargets({
            mergeWithExistingIds: [target.ID],
            candidateScope: { AgentID: target.AgentID, UserID: target.UserID, CompanyID: target.CompanyID },
            sourceConversationId: 'conv-1',
            revokedTargetIds: new Set<string>(),
            md,
            contextUser: makeUser(),
        });

        expect(result.Merged).toBe(0);
        expect(result.RevokedIDs).toEqual([]);
        expect(target.Status).toBe('Active');
        expect(target.Comments).toContain('canonical note');
    });
});


describe('Wave 1 review round 3 (Finding 68): automated maintenance never retires an approved canonical note', () => {
    const contextUser = makeUser();

    afterEach(() => {
        vi.restoreAllMocks();
    });

    it('accepts a contradiction decision only when it names the two compared notes, one each way', () => {
        const a = { ID: 'aaaaaaaa-0000-4000-8000-000000000681' };
        const b = { ID: 'aaaaaaaa-0000-4000-8000-000000000682' };
        const third = 'aaaaaaaa-0000-4000-8000-000000000683';
        expect(IsContradictionDecisionWithinPair(a, b, a.ID, b.ID)).toBe(true);
        expect(IsContradictionDecisionWithinPair(a, b, b.ID.toLowerCase(), a.ID.toUpperCase())).toBe(true);
        expect(IsContradictionDecisionWithinPair(a, b, third, a.ID)).toBe(false);
        expect(IsContradictionDecisionWithinPair(a, b, a.ID, third)).toBe(false);
        expect(IsContradictionDecisionWithinPair(a, b, a.ID, a.ID)).toBe(false);
    });

    it('resolveContradiction refuses to revoke a third note the model names, even when it exists', async () => {
        const agent = new MemoryManagerTestHarness();
        const noteA = makeNoteEntity('bbbbbbbb-0000-4000-8000-000000000681', { UserID: USER_ID });
        const noteB = makeNoteEntity('bbbbbbbb-0000-4000-8000-000000000682', { UserID: USER_ID });
        const third = makeNoteEntity('bbbbbbbb-0000-4000-8000-000000000683', { UserID: USER_ID, IsCanonical: true });
        const loadSpy = vi.spyOn(third, 'Load').mockResolvedValue(true);
        const saveSpy = vi.spyOn(third, 'Save').mockResolvedValue(true);
        agent.TestProvider = new TestMetadataProvider(async () => third);

        const resolution = await agent.InvokeResolveContradiction(noteA, noteB, noteA.ID, third.ID, 'model named another note', contextUser);
        expect(resolution).toBe('skipped');
        expect(loadSpy).not.toHaveBeenCalled();
        expect(saveSpy).not.toHaveBeenCalled();
        expect(third.Status).toBe('Active');
    });

    it('resolveContradiction does not revoke a note that loads as an approved canonical note', async () => {
        const agent = new MemoryManagerTestHarness();
        const winner = makeNoteEntity('bbbbbbbb-0000-4000-8000-000000000684', { UserID: USER_ID });
        const staleCopy = makeNoteEntity('bbbbbbbb-0000-4000-8000-000000000685', { UserID: USER_ID });
        const storedCanonical = makeNoteEntity(staleCopy.ID, { UserID: USER_ID, IsCanonical: true });
        vi.spyOn(storedCanonical, 'Load').mockResolvedValue(true);
        const saveSpy = vi.spyOn(storedCanonical, 'Save').mockResolvedValue(true);
        agent.TestProvider = new TestMetadataProvider(async () => storedCanonical);

        const resolution = await agent.InvokeResolveContradiction(winner, staleCopy, winner.ID, staleCopy.ID, 'newer replaces older', contextUser);
        expect(resolution).toBe('skipped');
        expect(saveSpy).not.toHaveBeenCalled();
        expect(storedCanonical.Status).toBe('Active');
    });

    it('expiry skips an approved canonical note even when its ExpiresAt has passed', async () => {
        const agent = new MemoryManagerTestHarness();
        const expired = makeNoteEntity('bbbbbbbb-0000-4000-8000-000000000686', { UserID: USER_ID, IsCanonical: true });
        expired.ExpiresAt = new Date(Date.now() - 60_000);
        vi.spyOn(expired, 'Load').mockResolvedValue(true);
        const saveSpy = vi.spyOn(expired, 'Save').mockResolvedValue(true);
        vi.spyOn(AIEngine.Instance, 'AgentNotes', 'get').mockReturnValue([]);
        vi.spyOn(AIEngine.Instance, 'AgentExamples', 'get').mockReturnValue([]);
        agent.ExpiredPendingRows = [{ ID: expired.ID, ExpiresAt: expired.ExpiresAt, ProtectionTier: 'Standard' }];
        agent.TestProvider = new TestMetadataProvider(async () => expired);

        const result = await agent.InvokeArchiveExpiredItems(contextUser);
        expect(result.notesExpired).toBe(0);
        expect(saveSpy).not.toHaveBeenCalled();
        expect(expired.Status).toBe('Active');
    });

    it('expiry still archives an expired note that is not canonical', async () => {
        const agent = new MemoryManagerTestHarness();
        const expired = makeNoteEntity('bbbbbbbb-0000-4000-8000-000000000687', { UserID: USER_ID });
        expired.ExpiresAt = new Date(Date.now() - 60_000);
        vi.spyOn(expired, 'Load').mockResolvedValue(true);
        vi.spyOn(expired, 'Save').mockResolvedValue(true);
        vi.spyOn(AIEngine.Instance, 'AgentNotes', 'get').mockReturnValue([]);
        vi.spyOn(AIEngine.Instance, 'AgentExamples', 'get').mockReturnValue([]);
        agent.ExpiredPendingRows = [{ ID: expired.ID, ExpiresAt: expired.ExpiresAt, ProtectionTier: 'Standard' }];
        agent.TestProvider = new TestMetadataProvider(async () => expired);

        const result = await agent.InvokeArchiveExpiredItems(contextUser);
        expect(result.notesExpired).toBe(1);
        expect(expired.Status).toBe('Archived');
    });

    it('the cleanup agent filter drops approved canonical notes and keeps everything else', () => {
        const canonical = makeNoteEntity('bbbbbbbb-0000-4000-8000-000000000688', { UserID: USER_ID, IsCanonical: true });
        const flaggedUnapproved = makeNoteEntity('bbbbbbbb-0000-4000-8000-000000000689', {
            UserID: USER_ID,
            IsCanonical: true,
            CanonApprovedByUserID: null,
            CanonApprovedAt: null,
        });
        const plain = makeNoteEntity('bbbbbbbb-0000-4000-8000-00000000068a', { UserID: USER_ID });
        expect(ExcludeCanonicalApprovedNotes([canonical, flaggedUnapproved, plain]).map((n) => n.ID)).toEqual([flaggedUnapproved.ID, plain.ID]);
    });
});
