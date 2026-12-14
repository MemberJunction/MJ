/**
 * Approval fingerprints (#4789 A17): an approval names the definition approved, not the record.
 *
 * Pinned here: a fingerprint is stable when child rows come back in another order, changes with
 * any material field, ignores non-material fields, and changes when the context-token contract
 * version changes; and the regression Nakagawa-master asked for — approve D1, edit to D2 (stale),
 * restore D1 exactly (current again).
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

const { contract } = vi.hoisted(() => ({ contract: { version: 1 } }));
vi.mock('@memberjunction/core', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@memberjunction/core')>();
    return {
        ...actual,
        get CONTEXT_TOKEN_CONTRACT_VERSION(): number { return contract.version; },
    };
});

import {
    ApprovalStateOf,
    ComputeComponentFingerprintAsync,
    ComputeDashboardFingerprintAsync,
    ComputeQueryFingerprintAsync,
    ComputeUserViewFingerprintAsync,
    GetComponentApprovalStateAsync,
    GetDashboardApprovalStateAsync,
    GetQueryApprovalStateAsync,
    GetUserViewApprovalStateAsync,
    MarkFingerprintRecordedAfterApproval,
    RECORDING_WAIT_MS,
    APPROVE_QUERIES_AUTHORIZATION,
    UserCanApproveQueries,
} from '../custom/approvals';
import { BaseCanonFingerprintRecorder, CanonFingerprintRecording, type CanonFingerprintRecordRequest } from '../graph/canon-members/CanonFingerprintRecording';
import {
    AuthorizationInfo,
    AuthorizationRoleInfo,
    CODE_FALLBACK_LIMITS,
    LimitsConfigResolver,
    Metadata,
    ProviderBase,
    UserInfo,
    type DatasetResultType,
    type DatasetStatusResultType,
    type EntityRecordNameResult,
    type ILocalStorageProvider,
    type IMetadataProvider,
    type PotentialDuplicateResponse,
    type ProviderType,
    type RecordDependency,
    type RecordMergeResult,
    type RunQueryResult,
    type RunViewParams,
    type RunViewResult,
    type ScoredCandidate,
    type TransactionGroupBase,
} from '@memberjunction/core';
import { MJGlobal } from '@memberjunction/global';
import type { QueryDefinitionRows } from '../custom/approvals';

const PG = '4C4B5D2E-0000-4000-8000-000000000001';
const TSQL = '4c4b5d2e-0000-4000-8000-000000000002';

const D1 = { ID: 'q-1', SQL: 'SELECT * FROM Members WHERE ChapterID = {{ ChapterID | sqlNumber }}', UsesTemplate: true, ExternalDataSourceID: null };
const ROWS: QueryDefinitionRows = {
    SQLs: [
        { SQLDialectID: PG, SQL: 'SELECT * FROM "Members" WHERE "ChapterID" = {{ ChapterID | sqlNumber }}' },
        { SQLDialectID: TSQL, SQL: D1.SQL },
    ],
    Parameters: [
        { Name: 'ChapterID', Type: 'number', IsRequired: true, ValidationFilters: null, IsServerSet: true },
        { Name: 'Active', Type: 'boolean', IsRequired: false, ValidationFilters: '[{"name":"required"}]', IsServerSet: false },
    ],
};

function reversed(rows: QueryDefinitionRows): QueryDefinitionRows {
    return { SQLs: [...rows.SQLs].reverse(), Parameters: [...rows.Parameters].reverse() };
}

beforeEach(() => {
    contract.version = 1;
});

describe('ComputeQueryFingerprintAsync', () => {
    it('is the same when the dialect and parameter rows come back in another order, or with another ID case', async () => {
        const fp = await ComputeQueryFingerprintAsync(D1, ROWS);
        expect(await ComputeQueryFingerprintAsync(D1, reversed(ROWS))).toBe(fp);
        const lowered = { ...ROWS, SQLs: ROWS.SQLs.map(s => ({ ...s, SQLDialectID: s.SQLDialectID.toLowerCase() })) };
        expect(await ComputeQueryFingerprintAsync(D1, lowered)).toBe(fp);
        expect(fp).toMatch(/^[0-9a-f]{64}$/);
    });

    it('changes with every material field', async () => {
        const fp = await ComputeQueryFingerprintAsync(D1, ROWS);
        const param = (i: number, change: object) => ({ ...ROWS, Parameters: ROWS.Parameters.map((p, j) => (j === i ? { ...p, ...change } : p)) });
        const variants: Array<[string, Promise<string>]> = [
            ['SQL', ComputeQueryFingerprintAsync({ ...D1, SQL: `${D1.SQL} ORDER BY Name` }, ROWS)],
            ['UsesTemplate', ComputeQueryFingerprintAsync({ ...D1, UsesTemplate: false }, ROWS)],
            ['ExternalDataSourceID', ComputeQueryFingerprintAsync({ ...D1, ExternalDataSourceID: PG }, ROWS)],
            ['a dialect variant', ComputeQueryFingerprintAsync(D1, { ...ROWS, SQLs: [ROWS.SQLs[0]] })],
            ['a parameter name', ComputeQueryFingerprintAsync(D1, param(1, { Name: 'IsActive' }))],
            ['a parameter type', ComputeQueryFingerprintAsync(D1, param(0, { Type: 'string' }))],
            ['IsRequired', ComputeQueryFingerprintAsync(D1, param(1, { IsRequired: true }))],
            ['ValidationFilters', ComputeQueryFingerprintAsync(D1, param(1, { ValidationFilters: null }))],
            ['IsServerSet', ComputeQueryFingerprintAsync(D1, param(0, { IsServerSet: false }))],
        ];
        for (const [field, variant] of variants) {
            expect(await variant, field).not.toBe(fp);
        }
    });

    it('ignores fields that do not decide what runs', async () => {
        const fp = await ComputeQueryFingerprintAsync(D1, ROWS);
        const withDescription = { ...D1, Description: 'Members of a chapter', Name: 'Renamed', CacheEnabled: true };
        const withParamDescription = { ...ROWS, Parameters: ROWS.Parameters.map(p => ({ ...p, Description: 'x', SampleValue: '7' })) };
        expect(await ComputeQueryFingerprintAsync(withDescription, withParamDescription)).toBe(fp);
    });

    it('changes when the context-token contract version changes, with the query text unchanged', async () => {
        const before = await ComputeQueryFingerprintAsync(D1, ROWS);
        contract.version = 2;
        expect(await ComputeQueryFingerprintAsync(D1, ROWS)).not.toBe(before);
    });
});

describe('the approve D1, edit to D2, restore D1 regression', () => {
    it('is current for D1, stale for D2, and current again for D1 restored exactly', async () => {
        const approved = { ...D1, Status: 'Approved' as const, ApprovedFingerprint: await ComputeQueryFingerprintAsync(D1, ROWS) };
        expect(await GetQueryApprovalStateAsync(approved, ROWS)).toBe('Current');

        const d2 = { ...approved, SQL: D1.SQL.replace('Members', 'AllMembers') };
        expect(await GetQueryApprovalStateAsync(d2, ROWS)).toBe('Stale');
        const d2Param = { ...ROWS, Parameters: ROWS.Parameters.map(p => ({ ...p, IsServerSet: false })) };
        expect(await GetQueryApprovalStateAsync(approved, d2Param)).toBe('Stale');

        expect(await GetQueryApprovalStateAsync({ ...d2, SQL: D1.SQL }, reversed(ROWS))).toBe('Current');
    });

    it('is not approved when the status is not Approved, whatever the fingerprint', async () => {
        const fp = await ComputeQueryFingerprintAsync(D1, ROWS);
        expect(await GetQueryApprovalStateAsync({ ...D1, Status: 'Pending', ApprovedFingerprint: fp }, ROWS)).toBe('NotApproved');
        expect(ApprovalStateOf({ Status: 'Approved', ApprovedFingerprint: null }, fp)).toBe('Stale');
    });
});

describe('user views, dashboards and components', () => {
    const VIEW = { EntityID: 'E4238F34-2837-EF11-86D4-6045BDEE16E6', WhereClause: "Status='Active'", CustomWhereClause: false, SmartFilterWhereClause: null, Properties: null };
    const DASHBOARD = { Type: 'Config' as const, UIConfigDetails: '{"panels":[]}', Code: null, DriverClass: null };
    const COMPONENT = { Specification: '{"name":"Chart"}', Version: '1.0.0' };

    it('a view fingerprint follows its row-deciding fields only', async () => {
        const fp = await ComputeUserViewFingerprintAsync(VIEW);
        expect(await ComputeUserViewFingerprintAsync({ ...VIEW, EntityID: VIEW.EntityID.toLowerCase() })).toBe(fp);
        expect(await ComputeUserViewFingerprintAsync({ ...VIEW, Name: 'Renamed', GridState: '{}', SortState: '[]' } as typeof VIEW)).toBe(fp);
        for (const change of [{ WhereClause: "Status='Lapsed'" }, { CustomWhereClause: true }, { SmartFilterWhereClause: 'x=1' }, { Properties: '[]' }, { EntityID: TSQL }]) {
            expect(await ComputeUserViewFingerprintAsync({ ...VIEW, ...change }), JSON.stringify(change)).not.toBe(fp);
        }
        expect(await GetUserViewApprovalStateAsync({ ...VIEW, ApprovalStatus: 'Approved', ApprovedFingerprint: fp })).toBe('Current');
        expect(await GetUserViewApprovalStateAsync({ ...VIEW, WhereClause: '1=1', ApprovalStatus: 'Approved', ApprovedFingerprint: fp })).toBe('Stale');
    });

    it('a view fingerprint includes the alternate base view only when one is set', async () => {
        const fp = await ComputeUserViewFingerprintAsync(VIEW);
        expect(await ComputeUserViewFingerprintAsync({ ...VIEW, AlternateBaseView: null })).toBe(fp);
        expect(await ComputeUserViewFingerprintAsync({ ...VIEW, AlternateBaseView: '  ' })).toBe(fp);
        const withAlt = await ComputeUserViewFingerprintAsync({ ...VIEW, AlternateBaseView: 'Active' });
        expect(withAlt).not.toBe(fp);
        expect(await ComputeUserViewFingerprintAsync({ ...VIEW, AlternateBaseView: ' active ' })).toBe(withAlt);
        expect(await ComputeUserViewFingerprintAsync({ ...VIEW, AlternateBaseView: 'Archived' })).not.toBe(withAlt);
    });

    it('a dashboard fingerprint follows its configuration and code', async () => {
        const fp = await ComputeDashboardFingerprintAsync(DASHBOARD);
        expect(await ComputeDashboardFingerprintAsync({ ...DASHBOARD, Name: 'Renamed', Description: 'x' } as typeof DASHBOARD)).toBe(fp);
        for (const change of [{ UIConfigDetails: '{"panels":[1]}' }, { Code: 'x' }, { DriverClass: 'D' }, { Type: 'Code' as const }]) {
            expect(await ComputeDashboardFingerprintAsync({ ...DASHBOARD, ...change }), JSON.stringify(change)).not.toBe(fp);
        }
        expect(await GetDashboardApprovalStateAsync({ ...DASHBOARD, ApprovalStatus: 'Rejected', ApprovedFingerprint: fp })).toBe('NotApproved');
    });

    it('a component fingerprint follows its specification and version', async () => {
        const fp = await ComputeComponentFingerprintAsync(COMPONENT);
        expect(await ComputeComponentFingerprintAsync({ ...COMPONENT, Title: 'x', Description: 'y' } as typeof COMPONENT)).toBe(fp);
        expect(await ComputeComponentFingerprintAsync({ ...COMPONENT, Version: '1.0.1' })).not.toBe(fp);
        expect(await ComputeComponentFingerprintAsync({ ...COMPONENT, Specification: '{}' })).not.toBe(fp);
        expect(await GetComponentApprovalStateAsync({ ...COMPONENT, ApprovalStatus: 'Approved', ApprovedFingerprint: fp })).toBe('Current');
    });

    it('fingerprints of different kinds never collide, even from equal-looking values', async () => {
        const a = await ComputeComponentFingerprintAsync({ Specification: 'x', Version: 'y' });
        const b = await ComputeDashboardFingerprintAsync({ Type: 'Config', UIConfigDetails: 'x', Code: null, DriverClass: null });
        expect(a).not.toBe(b);
    });
});

/**
 * Who may approve a query (#6746): any user with Create on MJ: Queries saves a draft; approving
 * needs the `Queries: Approve` authorization. It must fail closed, so a deployment that has not
 * synced the authorization yet lets nobody but an Owner approve.
 */
describe('UserCanApproveQueries', () => {
    const GRANT_ID = 'auth-approve-queries';
    const PARENT_ID = 'auth-query-admin';
    const DEVELOPER = 'role-developer';
    const UI_ROLE = 'role-ui';
    const ADMIN = 'role-query-admin';

    beforeEach(() => {
        vi.restoreAllMocks();
        vi.spyOn(Metadata, 'Provider', 'get').mockReturnValue({
            AuthorizationRoles: [
                new AuthorizationRoleInfo({ ID: 'ar-1', AuthorizationID: GRANT_ID, RoleID: DEVELOPER, Type: 'Allow' }),
                new AuthorizationRoleInfo({ ID: 'ar-2', AuthorizationID: PARENT_ID, RoleID: ADMIN, Type: 'Allow' }),
            ],
        } as never);
    });

    const grant = new AuthorizationInfo({ ID: GRANT_ID, Name: APPROVE_QUERIES_AUTHORIZATION, ParentID: null, IsActive: true });

    function user(roleIDs: string[], type = 'User'): UserInfo {
        return new UserInfo(null, { ID: 'u-1', Type: type, UserRoles: roleIDs.map((RoleID) => ({ UserID: 'u-1', RoleID })) });
    }

    it('lets a user whose role holds the authorization approve', () => {
        expect(UserCanApproveQueries(user([DEVELOPER]), { Authorizations: [grant] })).toBe(true);
    });

    it('refuses a user whose roles do not hold it', () => {
        expect(UserCanApproveQueries(user([UI_ROLE]), { Authorizations: [grant] })).toBe(false);
    });

    it('lets a holder of an ancestor authorization approve', () => {
        const parent = new AuthorizationInfo({ ID: PARENT_ID, Name: 'Query Administration', ParentID: null, IsActive: true });
        const child = new AuthorizationInfo({ ID: GRANT_ID, Name: APPROVE_QUERIES_AUTHORIZATION, ParentID: PARENT_ID, IsActive: true });
        expect(UserCanApproveQueries(user([ADMIN]), { Authorizations: [parent, child] })).toBe(true);
    });

    it('lets an Owner approve, who must never be locked out', () => {
        expect(UserCanApproveQueries(user([UI_ROLE], 'Owner'), { Authorizations: [grant] })).toBe(true);
    });

    it('fails closed when the authorization has not been synced, or there is no user or provider', () => {
        expect(UserCanApproveQueries(user([DEVELOPER]), { Authorizations: [] })).toBe(false);
        expect(UserCanApproveQueries(null, { Authorizations: [grant] })).toBe(false);
        expect(UserCanApproveQueries(user([DEVELOPER]), null)).toBe(false);
    });

    it('finds the authorization whatever its casing', () => {
        const lower = new AuthorizationInfo({ ID: GRANT_ID, Name: 'queries: approve', ParentID: null, IsActive: true });
        expect(UserCanApproveQueries(user([DEVELOPER]), { Authorizations: [lower] })).toBe(true);
    });
});

function unsupportedApprovalProviderMethod(): Error {
    return new Error('MockApprovalProvider: unexpected method invocation');
}

class MockApprovalProvider extends ProviderBase {
    private readonly runViewHandler: <T>(params: RunViewParams, contextUser?: UserInfo) => Promise<RunViewResult<T>>;

    constructor(runViewHandler: <T>(params: RunViewParams, contextUser?: UserInfo) => Promise<RunViewResult<T>>) {
        super();
        this.runViewHandler = runViewHandler;
    }

    public override get ProviderType(): ProviderType { return 'Database'; }
    public override get DatabaseConnection(): null { return null; }
    public override get InstanceConnectionString(): string { return 'mock-approval-provider'; }
    public override get LocalStorageProvider(): ILocalStorageProvider { throw unsupportedApprovalProviderMethod(); }
    protected override get AllowRefresh(): boolean { return false; }
    protected override get Metadata(): IMetadataProvider { return this; }
    public override async RunView<T>(params: RunViewParams, contextUser?: UserInfo): Promise<RunViewResult<T>> {
        return this.runViewHandler<T>(params, contextUser);
    }
    protected override InternalGetEntityRecordName(): Promise<string> { throw unsupportedApprovalProviderMethod(); }
    protected override InternalGetEntityRecordNames(): Promise<EntityRecordNameResult[]> { throw unsupportedApprovalProviderMethod(); }
    public override GetRecordFavoriteStatus(): Promise<boolean> { throw unsupportedApprovalProviderMethod(); }
    public override SetRecordFavoriteStatus(): Promise<void> { throw unsupportedApprovalProviderMethod(); }
    protected override InternalRunView<T>(): Promise<RunViewResult<T>> { throw unsupportedApprovalProviderMethod(); }
    protected override InternalRunViews<T>(): Promise<RunViewResult<T>[]> { throw unsupportedApprovalProviderMethod(); }
    protected override InternalRunQuery(): Promise<RunQueryResult> { throw unsupportedApprovalProviderMethod(); }
    protected override InternalRunQueries(): Promise<RunQueryResult[]> { throw unsupportedApprovalProviderMethod(); }
    protected override searchEntitiesSemanticPass(): Promise<ScoredCandidate[]> { throw unsupportedApprovalProviderMethod(); }
    protected override InternalExecuteQueryFromSpec(): Promise<RunQueryResult> { throw unsupportedApprovalProviderMethod(); }
    protected override GetCurrentUser(): Promise<UserInfo> { throw unsupportedApprovalProviderMethod(); }
    public override GetRecordDependencies(): Promise<RecordDependency[]> { throw unsupportedApprovalProviderMethod(); }
    public override GetRecordDuplicates(): Promise<PotentialDuplicateResponse> { throw unsupportedApprovalProviderMethod(); }
    public override MergeRecords(): Promise<RecordMergeResult> { throw unsupportedApprovalProviderMethod(); }
    public override GetDatasetByName(): Promise<DatasetResultType> { throw unsupportedApprovalProviderMethod(); }
    public override GetDatasetStatusByName(): Promise<DatasetStatusResultType> { throw unsupportedApprovalProviderMethod(); }
    public override CreateTransactionGroup(): Promise<TransactionGroupBase> { throw unsupportedApprovalProviderMethod(); }
}

describe('GetQueryApprovalStateAsync with RecordMissingFingerprint (Finding 63)', () => {
    beforeEach(() => {
        CanonFingerprintRecording.Instance.Reset();
    });

    it('records missing fingerprint via server recorder, awaits it, reloads stored approval, and evaluates Current or Stale', async () => {
        const storedFingerprint = await ComputeQueryFingerprintAsync(D1, ROWS);
        let dbFingerprint: string | null = null;
        let recorderFinished = false;

        class TestRecorder extends BaseCanonFingerprintRecorder {
            public override async RecordMissingFingerprint(_request: CanonFingerprintRecordRequest): Promise<boolean> {
                await new Promise((resolve) => setTimeout(resolve, 10));
                dbFingerprint = MarkFingerprintRecordedAfterApproval(storedFingerprint);
                recorderFinished = true;
                return true;
            }
        }
        MJGlobal.Instance.ClassFactory.Register(BaseCanonFingerprintRecorder, TestRecorder);

        const mockProvider = new MockApprovalProvider(async <T>() => ({
            Success: true,
            Results: [{ Status: 'Approved', ApprovedFingerprint: dbFingerprint }] as T[],
            UserView: null,
            RowCount: 1,
            TotalRowCount: 1,
            ExecutionTime: 0,
            ErrorMessage: '',
        }));

        const unedited = await GetQueryApprovalStateAsync(
            { ...D1, Status: 'Approved', ApprovedFingerprint: null },
            ROWS,
            { Provider: mockProvider, RecordMissingFingerprint: true },
        );
        expect(recorderFinished).toBe(true);
        expect(unedited).toBe('Current');

        const edited = await GetQueryApprovalStateAsync(
            { ...D1, SQL: `${D1.SQL} AND 1=1`, Status: 'Approved', ApprovedFingerprint: null },
            ROWS,
            { Provider: mockProvider, RecordMissingFingerprint: true },
        );
        expect(edited).toBe('Stale');
    });

    it('fails closed when no recorder writes a fingerprint (Stale), and refuses with its own reason when the reload fails', async () => {
        const spy = vi.spyOn(CanonFingerprintRecording.Instance, 'RecordMissingFingerprintAsync').mockResolvedValue(false);
        try {
            const failProvider = new MockApprovalProvider(async <T>() => ({
                Success: false,
                Results: [] as T[],
                UserView: null,
                RowCount: 0,
                TotalRowCount: 0,
                ExecutionTime: 0,
                ErrorMessage: 'db down',
            }));
            // Finding 70 (non-blocking): a failed re-read is not "the definition changed" — it refuses
            // with a reason that says the approval could not be verified.
            await expect(
                GetQueryApprovalStateAsync(
                    { ...D1, Status: 'Approved', ApprovedFingerprint: null },
                    ROWS,
                    { Provider: failProvider, RecordMissingFingerprint: true },
                ),
            ).rejects.toThrow(/cannot be verified: its stored approval could not be re-read after recording its fingerprint \(db down\)/);

            const narrowedProvider = new MockApprovalProvider(async <T>() => ({
                Success: true,
                Results: [{ Status: 'Approved' }] as T[],
                UserView: null,
                RowCount: 1,
                TotalRowCount: 1,
                ExecutionTime: 0,
                ErrorMessage: '',
            }));
            await expect(
                GetQueryApprovalStateAsync(
                    { ...D1, Status: 'Approved', ApprovedFingerprint: null },
                    ROWS,
                    { Provider: narrowedProvider, RecordMissingFingerprint: true },
                ),
            ).rejects.toThrow(/the approval columns were not returned/);

            const nullProvider = new MockApprovalProvider(async <T>() => ({
                Success: true,
                Results: [{ Status: 'Approved', ApprovedFingerprint: null }] as T[],
                UserView: null,
                RowCount: 1,
                TotalRowCount: 1,
                ExecutionTime: 0,
                ErrorMessage: '',
            }));
            expect(
                await GetQueryApprovalStateAsync(
                    { ...D1, Status: 'Approved', ApprovedFingerprint: null },
                    ROWS,
                    { Provider: nullProvider, RecordMissingFingerprint: true },
                ),
            ).toBe('Stale');
        } finally {
            spy.mockRestore();
        }
    });
});

describe('GetQueryApprovalStateAsync: bounded wait for the recording (Finding 77)', () => {
    const rowWithoutFingerprint = () => new MockApprovalProvider(async <T>() => ({
        Success: true,
        Results: [{ Status: 'Approved', ApprovedFingerprint: null }] as T[],
        UserView: null,
        RowCount: 1,
        TotalRowCount: 1,
        ExecutionTime: 0,
        ErrorMessage: '',
    }));

    it('does not wait on a recording that never finishes (a lock the caller holds): it refuses with its own reason', async () => {
        const spy = vi.spyOn(CanonFingerprintRecording.Instance, 'RecordMissingFingerprintAsync').mockReturnValue(new Promise<boolean>(() => undefined));
        try {
            const started = Date.now();
            await expect(
                GetQueryApprovalStateAsync(
                    { ...D1, Status: 'Approved', ApprovedFingerprint: null },
                    ROWS,
                    { Provider: rowWithoutFingerprint(), RecordMissingFingerprint: true, RecordingWaitMs: 20 },
                ),
            ).rejects.toThrow(/cannot be verified: recording its missing fingerprint did not finish within 20 ms/);
            expect(Date.now() - started).toBeLessThan(2000);
        } finally {
            spy.mockRestore();
        }
    });

    it('decides from the row as the caller sees it when that row has a fingerprint by then', async () => {
        const spy = vi.spyOn(CanonFingerprintRecording.Instance, 'RecordMissingFingerprintAsync').mockReturnValue(new Promise<boolean>(() => undefined));
        try {
            const fp = await ComputeQueryFingerprintAsync(D1, ROWS);
            const seenByCaller = new MockApprovalProvider(async <T>() => ({
                Success: true,
                Results: [{ Status: 'Approved', ApprovedFingerprint: fp }] as T[],
                UserView: null,
                RowCount: 1,
                TotalRowCount: 1,
                ExecutionTime: 0,
                ErrorMessage: '',
            }));
            expect(
                await GetQueryApprovalStateAsync(
                    { ...D1, Status: 'Approved', ApprovedFingerprint: null },
                    ROWS,
                    { Provider: seenByCaller, RecordMissingFingerprint: true, RecordingWaitMs: 20 },
                ),
            ).toBe('Current');
        } finally {
            spy.mockRestore();
        }
    });

    it('defaults to RECORDING_WAIT_MS', () => {
        expect(RECORDING_WAIT_MS).toBe(5000);
        expect(CODE_FALLBACK_LIMITS.Tuning.QueryApprovalRecordingWaitMs).toBe(RECORDING_WAIT_MS);
        expect(LimitsConfigResolver.Resolve({ MjConfig: null }).Limits.Tuning.QueryApprovalRecordingWaitMs).toBe(RECORDING_WAIT_MS);
    });

    describe('the wait comes from LimitsConfigResolver when the caller names none (Finding 79)', () => {
        afterEach(() => {
            LimitsConfigResolver.Instance.ClearMjConfigLimits();
        });

        it('uses limits.Tuning.QueryApprovalRecordingWaitMs registered from mj.config.cjs', async () => {
            LimitsConfigResolver.Instance.RegisterMjConfigLimits({ Tuning: { QueryApprovalRecordingWaitMs: 25 } });
            const spy = vi.spyOn(CanonFingerprintRecording.Instance, 'RecordMissingFingerprintAsync').mockReturnValue(new Promise<boolean>(() => undefined));
            try {
                const started = Date.now();
                await expect(
                    GetQueryApprovalStateAsync(
                        { ...D1, Status: 'Approved', ApprovedFingerprint: null },
                        ROWS,
                        { Provider: rowWithoutFingerprint(), RecordMissingFingerprint: true },
                    ),
                ).rejects.toThrow(/did not finish within 25 ms/);
                expect(Date.now() - started).toBeLessThan(2000);
            } finally {
                spy.mockRestore();
            }
        });

        it('lets an explicit RecordingWaitMs win over the configured limit', async () => {
            LimitsConfigResolver.Instance.RegisterMjConfigLimits({ Tuning: { QueryApprovalRecordingWaitMs: 60_000 } });
            const spy = vi.spyOn(CanonFingerprintRecording.Instance, 'RecordMissingFingerprintAsync').mockReturnValue(new Promise<boolean>(() => undefined));
            try {
                await expect(
                    GetQueryApprovalStateAsync(
                        { ...D1, Status: 'Approved', ApprovedFingerprint: null },
                        ROWS,
                        { Provider: rowWithoutFingerprint(), RecordMissingFingerprint: true, RecordingWaitMs: 15 },
                    ),
                ).rejects.toThrow(/did not finish within 15 ms/);
            } finally {
                spy.mockRestore();
            }
        });
    });
});
