/**
 * Security unit tests for ProtectedEntityReadHookHelper (Findings 444 & 445):
 * - Finding 444: count probe runs as `contextUser` (NOT `systemUser`) so SQL RLS and caller
 *   role/API-key row filters remain enforced on Proposals, Context Items, and all protected entities.
 * - Finding 445: `EnforceDirectLoad` resolves the provider via `ResolveProtectedHookProvider`,
 *   returns `true` ONLY for a resolved non-Database provider, and fails closed (blanks the record
 *   and returns `false`) when no provider resolves (`null`).
 */
import { describe, it, expect, vi, afterEach } from 'vitest';
import {
    BaseEntity,
    EntityInfo,
    GetServerSecurityPredicates,
    IMetadataProvider,
    Metadata,
    RunViewParams,
    RunViewResult,
    UserInfo,
    WellKnownUserSource,
} from '@memberjunction/core';
import {
    CreateProtectedEntityReadHooks,
    PROTECTED_ENTITY_PROBE_MAX_ROWS_ENV,
} from '../custom/ProtectedEntityReadHookHelper';

const ENTITY_NAME = 'MJ: AI Agent Learning Cycle Proposals';
const CALLER_ID = '11111111-1111-4444-8444-000000000001';
const SYSTEM_ID = '99999999-9999-4444-8444-000000000009';

function makeUser(id: string, name: string, type = 'User', owningProvider?: IMetadataProvider): UserInfo {
    return new UserInfo(owningProvider ?? undefined, {
        ID: id,
        Name: name,
        Email: `${name.toLowerCase().replace(/\s+/g, '')}@example.com`,
        Type: type,
        UserRoles: [{ UserID: id, RoleID: 'role-ui', Role: 'UI' }],
    });
}

function makeEntityInfo(): EntityInfo {
    return new EntityInfo({
        ID: 'e-prop-444',
        Name: ENTITY_NAME,
        BaseTable: 'AIAgentLearningCycleProposal',
        BaseView: 'vwAIAgentLearningCycleProposals',
        Fields: [
            { ID: 'f1', EntityID: 'e-prop-444', Name: 'ID', Type: 'uniqueidentifier', IsPrimaryKey: true, Sequence: 1 },
            { ID: 'f2', EntityID: 'e-prop-444', Name: 'Title', Type: 'nvarchar', IsPrimaryKey: false, Sequence: 2 },
        ],
    });
}

describe('ProtectedEntityReadHookHelper (Findings 444 & 445)', () => {
    afterEach(() => {
        vi.restoreAllMocks();
    });

    it('Finding 444: count probe passes contextUser (NOT systemUser) on count_only, partial pages, and empty pages', async () => {
        const caller = makeUser(CALLER_ID, 'Restricted Caller');
        const systemUser = makeUser(SYSTEM_ID, 'System', 'Owner');
        const entityInfo = makeEntityInfo();

        const probeUsersSeen: Array<UserInfo | undefined> = [];
        const provider = {
            ProviderType: 'Database' as const,
            Entities: [entityInfo],
            EntityByName: (name: string) => (name.trim().toLowerCase() === ENTITY_NAME.toLowerCase() ? entityInfo : undefined),
            EntityByID: (id: string) => (id === entityInfo.ID ? entityInfo : undefined),
            RunView: async (_params: RunViewParams, contextUser?: UserInfo): Promise<RunViewResult> => {
                probeUsersSeen.push(contextUser);
                // Simulate SQL RLS: caller sees only 2 rows, whereas systemUser would see 5.
                const rows =
                    contextUser?.ID === caller.ID
                        ? [
                              { ID: 'p-1', Title: 'Visible 1' },
                              { ID: 'p-2', Title: 'Dropped by hook' },
                          ]
                        : [
                              { ID: 'p-1', Title: 'Visible 1' },
                              { ID: 'p-2', Title: 'Dropped by hook' },
                              { ID: 'p-3', Title: 'Other user RLS row 1' },
                              { ID: 'p-4', Title: 'Other user RLS row 2' },
                              { ID: 'p-5', Title: 'Other user RLS row 3' },
                          ];
                return {
                    Success: true,
                    Results: rows,
                    RowCount: rows.length,
                    TotalRowCount: rows.length,
                    ExecutionTime: 0,
                    ErrorMessage: '',
                    UserViewRunID: '',
                };
            },
        } as unknown as IMetadataProvider;

        vi.spyOn(WellKnownUserSource.Instance, 'GetSystemUser').mockResolvedValue(systemUser);

        const bundle = CreateProtectedEntityReadHooks({
            EntityName: ENTITY_NAME,
            LogTag: 'TestProposalHook444',
            RequiredFields: () => ['ID', 'Title'],
            EvaluateRows: async (rows) =>
                rows.map((r) =>
                    (r as Record<string, unknown>)['ID'] === 'p-2' ? { Action: 'Drop' as const } : { Action: 'Keep' as const },
                ),
        });

        // 1. count_only probe
        const countRes = await bundle.PostRunViewHook(
            { EntityName: ENTITY_NAME, ResultType: 'count_only' },
            { Success: true, Results: [], RowCount: 0, TotalRowCount: 2, ExecutionTime: 0, ErrorMessage: '', UserViewRunID: '' },
            caller,
            provider,
        );
        expect(countRes.TotalRowCount).toBe(1);

        // 2. Partial page probe (MaxRows: 1, raw TotalRowCount: 2)
        const pagedRes = await bundle.PostRunViewHook(
            { EntityName: ENTITY_NAME, MaxRows: 1, StartRow: 0, ResultType: 'simple' },
            { Success: true, Results: [{ ID: 'p-1', Title: 'Visible 1' }], RowCount: 1, TotalRowCount: 2, ExecutionTime: 0, ErrorMessage: '', UserViewRunID: '' },
            caller,
            provider,
        );
        expect(pagedRes.TotalRowCount).toBe(1);

        // 3. Empty page past end (StartRow: 50, raw TotalRowCount: 2)
        const emptyRes = await bundle.PostRunViewHook(
            { EntityName: ENTITY_NAME, MaxRows: 10, StartRow: 50, ResultType: 'simple' },
            { Success: true, Results: [], RowCount: 0, TotalRowCount: 2, ExecutionTime: 0, ErrorMessage: '', UserViewRunID: '' },
            caller,
            provider,
        );
        expect(emptyRes.TotalRowCount).toBe(1);

        // Every single count probe MUST have received `caller` (never `systemUser`)
        expect(probeUsersSeen).toHaveLength(3);
        for (const u of probeUsersSeen) {
            expect(u?.ID).toBe(caller.ID);
            expect(u?.ID).not.toBe(systemUser.ID);
        }
    });

    it('Finding 445: EnforceDirectLoad fails closed (blanks record and returns false) when no provider resolves, returns true only for resolved non-Database providers, and resolves OwningProvider when arg is null', async () => {
        const entityInfo = makeEntityInfo();
        const bundle = CreateProtectedEntityReadHooks({
            EntityName: ENTITY_NAME,
            LogTag: 'TestProposalHook445',
            RequiredFields: () => ['ID', 'Title'],
            EvaluateRows: async () => [{ Action: 'Drop' as const }],
        });

        const makeStubEntity = (): { entity: BaseEntity; newRecordSpy: ReturnType<typeof vi.fn> } => {
            const newRecordSpy = vi.fn();
            const stub = {
                EntityInfo: entityInfo,
                NewRecord: newRecordSpy,
            } as unknown as BaseEntity;
            return { entity: stub, newRecordSpy };
        };

        // 1. Null/unresolved provider (hookProvider=null, OwningProvider=undefined, Metadata.Provider=null) -> MUST blank record and return false!
        vi.spyOn(Metadata, 'Provider', 'get').mockReturnValue(null as unknown as IMetadataProvider);
        const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
        try {
            const callerWithoutProvider = makeUser(CALLER_ID, 'NoProviderUser');
            const { entity: nullProvEntity, newRecordSpy: nullProvBlank } = makeStubEntity();
            const allowedNull = await bundle.EnforceDirectLoad(nullProvEntity, callerWithoutProvider, null);
            expect(allowedNull).toBe(false);
            expect(nullProvBlank).toHaveBeenCalledTimes(1);
            expect(errSpy).toHaveBeenCalled();

            // 2. Resolved non-Database provider (e.g. client Network provider) -> returns true without blanking
            const networkProvider = { ProviderType: 'Network' as const } as unknown as IMetadataProvider;
            const { entity: netEntity, newRecordSpy: netBlank } = makeStubEntity();
            const allowedNet = await bundle.EnforceDirectLoad(netEntity, callerWithoutProvider, networkProvider);
            expect(allowedNet).toBe(true);
            expect(netBlank).not.toHaveBeenCalled();

            // 3. Explicit provider=null falls back to contextUser.OwningProvider (Database) via ResolveProtectedHookProvider and evaluates rows (dropping -> blank + false)
            const dbProvider = {
                ProviderType: 'Database' as const,
                Entities: [entityInfo],
                EntityByName: () => entityInfo,
                EntityByID: () => entityInfo,
            } as unknown as IMetadataProvider;
            const callerWithDbProvider = makeUser(CALLER_ID, 'DbProviderUser', 'User', dbProvider);
            const { entity: dbEntity, newRecordSpy: dbBlank } = makeStubEntity();
            const allowedDb = await bundle.EnforceDirectLoad(dbEntity, callerWithDbProvider, null);
            expect(allowedDb).toBe(false);
            expect(dbBlank).toHaveBeenCalledTimes(1);
        } finally {
            errSpy.mockRestore();
        }
    });

    it('Finding 458: NeverDropsRows skips count probes completely and BuildSqlSecurityPredicate attaches SQL predicate via Finding 427 Symbol channel', async () => {
        const caller = makeUser(CALLER_ID, 'Caller 458');
        const entityInfo = makeEntityInfo();
        let probeCalls = 0;
        const provider = {
            ProviderType: 'Database' as const,
            Entities: [entityInfo],
            EntityByName: (name: string) => (name.trim().toLowerCase() === ENTITY_NAME.toLowerCase() ? entityInfo : undefined),
            EntityByID: (id: string) => (id === entityInfo.ID ? entityInfo : undefined),
            RunView: async (): Promise<RunViewResult> => {
                probeCalls++;
                return { Success: true, Results: [], RowCount: 0, TotalRowCount: 0, ExecutionTime: 0, ErrorMessage: '', UserViewRunID: '' };
            },
        } as unknown as IMetadataProvider;

        const bundle = CreateProtectedEntityReadHooks({
            EntityName: ENTITY_NAME,
            LogTag: 'TestHook458',
            NeverDropsRows: true,
            RequiredFields: () => ['ID', 'Title'],
            BuildSqlSecurityPredicate: async () => `([EventType] IS NULL OR [EventType] <> 'Withheld')`,
            EvaluateRows: async (rows) => rows.map(() => ({ Action: 'Keep' as const })),
        });

        const preOut = await bundle.PreRunViewHook(
            { EntityName: ENTITY_NAME, MaxRows: 10, StartRow: 0, ResultType: 'simple' },
            caller,
            provider,
        );
        expect(GetServerSecurityPredicates(preOut)).toEqual([`([EventType] IS NULL OR [EventType] <> 'Withheld')`]);

        const countRes = await bundle.PostRunViewHook(
            { EntityName: ENTITY_NAME, ResultType: 'count_only' },
            { Success: true, Results: [], RowCount: 0, TotalRowCount: 42, ExecutionTime: 0, ErrorMessage: '', UserViewRunID: '' },
            caller,
            provider,
        );
        expect(countRes.TotalRowCount).toBe(42);

        const pageRes = await bundle.PostRunViewHook(
            { EntityName: ENTITY_NAME, MaxRows: 1, StartRow: 0, ResultType: 'simple' },
            { Success: true, Results: [{ ID: 'p-1', Title: 'Row 1' }], RowCount: 1, TotalRowCount: 42, ExecutionTime: 0, ErrorMessage: '', UserViewRunID: '' },
            caller,
            provider,
        );
        expect(pageRes.TotalRowCount).toBe(42);
        expect(probeCalls).toBe(0);
    });

    it('Finding 505: fails closed with Success=false on count-probe errors (never silently returning 0) and transfers/clears per-request state via OnParamsCloned/OnRequestComplete', async () => {
        const caller = makeUser(CALLER_ID, 'Caller 505');
        const entityInfo = makeEntityInfo();
        const clonedPairs: Array<[RunViewParams, RunViewParams]> = [];
        const completedParams: RunViewParams[] = [];

        const provider = {
            ProviderType: 'Database' as const,
            Entities: [entityInfo],
            EntityByName: (name: string) => (name.trim().toLowerCase() === ENTITY_NAME.toLowerCase() ? entityInfo : undefined),
            EntityByID: (id: string) => (id === entityInfo.ID ? entityInfo : undefined),
            RunView: async (): Promise<RunViewResult> => ({
                Success: false,
                Results: [],
                RowCount: 0,
                TotalRowCount: 0,
                ExecutionTime: 0,
                ErrorMessage: 'simulated probe outage',
                UserViewRunID: '',
            }),
        } as unknown as IMetadataProvider;

        const bundle = CreateProtectedEntityReadHooks({
            EntityName: ENTITY_NAME,
            LogTag: 'TestHook505',
            RequiredFields: () => ['ID', 'Title'],
            BuildSqlSecurityPredicate: async () => `1 = 1`,
            OnParamsCloned: (prev, next) => clonedPairs.push([prev, next]),
            OnRequestComplete: (p) => completedParams.push(p),
            EvaluateRows: async (rows) => rows.map(() => ({ Action: 'Keep' as const })),
        });

        const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
        try {
            const origParams: RunViewParams = { EntityName: ENTITY_NAME, MaxRows: 1, StartRow: 0, ResultType: 'simple' };
            const preParams = await bundle.PreRunViewHook(origParams, caller, provider);
            expect(clonedPairs).toHaveLength(1);
            expect(clonedPairs[0][0]).toBe(origParams);
            expect(clonedPairs[0][1]).toBe(preParams);

            const pagedOut = await bundle.PostRunViewHook(
                preParams,
                { Success: true, Results: [{ ID: 'p-1', Title: 'Row 1' }], RowCount: 1, TotalRowCount: 10, ExecutionTime: 0, ErrorMessage: '', UserViewRunID: '' },
                caller,
                provider,
            );
            expect(pagedOut.Success).toBe(false);
            expect(pagedOut.Results).toEqual([]);
            expect(pagedOut.RowCount).toBe(0);
            expect(pagedOut.TotalRowCount).toBe(0);
            expect(pagedOut.ErrorMessage).toContain('simulated probe outage');
            expect(completedParams).toEqual([preParams]);
        } finally {
            errSpy.mockRestore();
        }
    });

    it('Finding 527: defaultComputeVisibleCount bounds probe with MaxRows = limit + 1 (no IgnoreMaxRows) and fails closed on cap overflow or provider truncation', async () => {
        const caller = makeUser(CALLER_ID, 'Caller 527');
        const entityInfo = makeEntityInfo();
        const capturedProbes: RunViewParams[] = [];
        let probeResponse: RunViewResult = {
            Success: true,
            Results: [],
            RowCount: 0,
            TotalRowCount: 0,
            ExecutionTime: 0,
            ErrorMessage: '',
            UserViewRunID: '',
        };

        const provider = {
            ProviderType: 'Database' as const,
            Entities: [entityInfo],
            EntityByName: (name: string) => (name.trim().toLowerCase() === ENTITY_NAME.toLowerCase() ? entityInfo : undefined),
            EntityByID: (id: string) => (id === entityInfo.ID ? entityInfo : undefined),
            RunView: async (params: RunViewParams): Promise<RunViewResult> => {
                capturedProbes.push(params);
                return probeResponse;
            },
        } as unknown as IMetadataProvider;

        const bundle = CreateProtectedEntityReadHooks({
            EntityName: ENTITY_NAME,
            LogTag: 'TestHook527',
            RequiredFields: () => ['ID', 'Title'],
            EvaluateRows: async (rows) => rows.map(() => ({ Action: 'Keep' as const })),
        });

        const prevEnv = process.env[PROTECTED_ENTITY_PROBE_MAX_ROWS_ENV];
        process.env[PROTECTED_ENTITY_PROBE_MAX_ROWS_ENV] = '2';
        const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
        try {
            // 1. Within cap (2 rows <= 2): passes MaxRows = 3 and does NOT set IgnoreMaxRows
            capturedProbes.length = 0;
            probeResponse = {
                Success: true,
                Results: [
                    { ID: 'p-1', Title: 'Row 1' },
                    { ID: 'p-2', Title: 'Row 2' },
                ],
                RowCount: 2,
                TotalRowCount: 2,
                ExecutionTime: 0,
                ErrorMessage: '',
                UserViewRunID: '',
            };
            const okOut = await bundle.PostRunViewHook(
                { EntityName: ENTITY_NAME, ResultType: 'count_only' },
                { Success: true, Results: [], RowCount: 0, TotalRowCount: 2, ExecutionTime: 0, ErrorMessage: '', UserViewRunID: '' },
                caller,
                provider,
            );
            expect(okOut.Success).toBe(true);
            expect(okOut.TotalRowCount).toBe(2);
            expect(capturedProbes).toHaveLength(1);
            expect(capturedProbes[0].MaxRows).toBe(3);
            expect(capturedProbes[0].IgnoreMaxRows).toBeUndefined();

            // 2. Cap overflow (3 > 2 rows returned) -> FAILS CLOSED
            probeResponse = {
                Success: true,
                Results: [
                    { ID: 'p-1', Title: 'Row 1' },
                    { ID: 'p-2', Title: 'Row 2' },
                    { ID: 'p-3', Title: 'Row 3' },
                ],
                RowCount: 3,
                TotalRowCount: 3,
                ExecutionTime: 0,
                ErrorMessage: '',
                UserViewRunID: '',
            };
            const overflowOut = await bundle.PostRunViewHook(
                { EntityName: ENTITY_NAME, ResultType: 'count_only' },
                { Success: true, Results: [], RowCount: 0, TotalRowCount: 3, ExecutionTime: 0, ErrorMessage: '', UserViewRunID: '' },
                caller,
                provider,
            );
            expect(overflowOut.Success).toBe(false);
            expect(overflowOut.Results).toEqual([]);
            expect(overflowOut.ErrorMessage).toMatch(/maximum of 2 rows/i);

            // 3. Provider truncated below limit (1 row returned, TotalRowCount = 25) -> FAILS CLOSED
            probeResponse = {
                Success: true,
                Results: [{ ID: 'p-1', Title: 'Row 1' }],
                RowCount: 1,
                TotalRowCount: 25,
                ExecutionTime: 0,
                ErrorMessage: '',
                UserViewRunID: '',
            };
            const truncatedOut = await bundle.PostRunViewHook(
                { EntityName: ENTITY_NAME, ResultType: 'count_only' },
                { Success: true, Results: [], RowCount: 0, TotalRowCount: 25, ExecutionTime: 0, ErrorMessage: '', UserViewRunID: '' },
                caller,
                provider,
            );
            expect(truncatedOut.Success).toBe(false);
            expect(truncatedOut.Results).toEqual([]);
            expect(truncatedOut.ErrorMessage).toMatch(/truncated/i);
        } finally {
            errSpy.mockRestore();
            if (prevEnv === undefined) {
                delete process.env[PROTECTED_ENTITY_PROBE_MAX_ROWS_ENV];
            } else {
                process.env[PROTECTED_ENTITY_PROBE_MAX_ROWS_ENV] = prevEnv;
            }
        }
    });
});
