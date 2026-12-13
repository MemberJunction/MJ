import { describe, expect, it, vi, beforeEach } from 'vitest';
import {
    DatabaseProviderBase,
    GetServerSecurityPredicates,
    RunView,
    ServerOperationScopeManager,
    WellKnownUserSource,
    type IMetadataProvider,
    type RunViewResult,
    type UserInfo,
} from '@memberjunction/core';
import {
    GRAPH_PROPOSAL_BLIND_REVIEW_OPERATION,
    GRAPH_PROPOSAL_PROVISIONAL_EXPIRY_OPERATION,
    PROPOSAL_BLIND_REVIEW_ENTITY,
    PROPOSAL_LEDGER_ENTITY,
    PROVISIONAL_EXPIRY_SAMPLER_STRATEGY,
    RATIFY_PROVISIONAL_ITEM_PROPOSAL_TYPE,
} from '@memberjunction/core-entities';
import {
    CanonProposalBlindReviewPostRunViewHook,
    CanonProposalBlindReviewPreRunViewHook,
    CheckSingleBlindReviewRecordForUser,
    FilterBlindReviewRecordChangeRows,
    IsAuthorizedForBlindReviewStore,
    MJAIAgentProposalBlindReviewEntityServer,
} from '../custom/CanonProposalBlindSampleRedactor';
import {
    GraphRecordChangesPostRunViewHook,
    GraphRecordChangesPreRunViewHook,
} from '../custom/GraphRecordChangesReadSecurityHook';
import {
    ValidateAuthoritativeAIReviewStampInDbAsync,
    ValidateCreateServerOnlyProposalFields,
} from '../custom/canonProposalServerGuards';

const OWNER_USER = { ID: '11111111-1111-4111-8111-111111111111', Name: 'Owner Alice', Type: 'Owner', UserRoles: [] } as unknown as UserInfo;
const STEWARD_USER = { ID: '22222222-2222-4222-8222-222222222222', Name: 'Steward Bob', Type: 'User', UserRoles: [] } as unknown as UserInfo;
const SYSTEM_USER = { ID: '33333333-3333-4333-8333-333333333333', Name: 'System', Type: 'Owner', UserRoles: [] } as unknown as UserInfo;
const BLIND_ENTITY_ID = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';
const PROPOSAL_ENTITY_ID = 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee';
const PROPOSAL_OPEN_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';

const mockProvider = Object.setPrototypeOf(
    {
        ProviderType: 'Database',
        QuoteIdentifier: (col: string) => `[${col}]`,
        EntityByName: (name: string) => {
            if (name === PROPOSAL_BLIND_REVIEW_ENTITY) {
                return { ID: BLIND_ENTITY_ID, Name: PROPOSAL_BLIND_REVIEW_ENTITY, PrimaryKeys: [{ Name: 'ID' }] };
            }
            if (name === PROPOSAL_LEDGER_ENTITY) {
                return { ID: PROPOSAL_ENTITY_ID, Name: PROPOSAL_LEDGER_ENTITY, PrimaryKeys: [{ Name: 'ID' }] };
            }
            if (name === 'MJ: Record Changes') {
                return { ID: 'ent-rc', Name: 'MJ: Record Changes', PrimaryKeys: [{ Name: 'ID' }] };
            }
            return undefined;
        },
        Entities: [
            { ID: BLIND_ENTITY_ID, Name: PROPOSAL_BLIND_REVIEW_ENTITY },
            { ID: PROPOSAL_ENTITY_ID, Name: PROPOSAL_LEDGER_ENTITY },
            { ID: 'ent-rc', Name: 'MJ: Record Changes' },
        ],
    },
    DatabaseProviderBase.prototype,
) as unknown as IMetadataProvider;

describe('Decision A50 Blind Review Server-Only Isolation & Guards (Findings 728, 752, 754 & 761)', () => {
    beforeEach(() => {
        vi.restoreAllMocks();
        vi.spyOn(WellKnownUserSource.Instance, 'IsSystemUser').mockImplementation(
            (u) => Boolean(u && u.ID === SYSTEM_USER.ID),
        );
        vi.spyOn(WellKnownUserSource.Instance, 'GetSystemUser').mockResolvedValue(SYSTEM_USER);
    });

    it('Decision A50 (Findings 752 & 792): PreRunView neutralizes to 1=0, PostRunView returns clean failed RunViewResult, SingleRecordRead refuses, and missing provider fails closed', async () => {
        expect(IsAuthorizedForBlindReviewStore(OWNER_USER)).toBe(false);
        expect(IsAuthorizedForBlindReviewStore(STEWARD_USER)).toBe(false);
        expect(IsAuthorizedForBlindReviewStore(undefined)).toBe(false);
        expect(IsAuthorizedForBlindReviewStore(SYSTEM_USER)).toBe(true);

        const rawRes: RunViewResult<Record<string, unknown>> = {
            Success: true,
            Results: [{ ID: 'br-1', ProposalID: PROPOSAL_OPEN_ID, AIReviewerDecision: 'Approve' }],
            UserViewObject: null,
            RowCount: 1,
            TotalRowCount: 1,
            ExecutionTime: 1,
            ErrorMessage: '',
        };

        // Finding 792: PreRunView neutralizes to 1=0 / MaxRows=0 instead of throwing; PostRunView returns a clean failed RunViewResult
        for (const caller of [OWNER_USER, STEWARD_USER, undefined]) {
            const preParams = await CanonProposalBlindReviewPreRunViewHook(
                { EntityName: PROPOSAL_BLIND_REVIEW_ENTITY, Fields: ['id', 'aireviewerdecision'], ResultType: 'simple' },
                caller,
                mockProvider,
            );
            expect(preParams.ExtraFilter).toBe('1 = 0');
            expect(preParams.MaxRows).toBe(0);

            const postRes = await CanonProposalBlindReviewPostRunViewHook(
                preParams,
                { ...rawRes, Results: [], RowCount: 0, TotalRowCount: 0 },
                caller,
                mockProvider,
            );
            expect(postRes.Success).toBe(false);
            expect(postRes.ErrorMessage).toMatch(/Decision A50/i);
            expect(postRes.Results).toEqual([]);
            expect(postRes.RowCount).toBe(0);

            expect(
                await CheckSingleBlindReviewRecordForUser(mockProvider, caller, PROPOSAL_BLIND_REVIEW_ENTITY, {
                    ID: 'br-1',
                    ProposalID: PROPOSAL_OPEN_ID,
                    AIReviewerDecision: 'Approve',
                }),
            ).toBe(false);
        }

        // Direct PostRunView call without PreRunView also fails closed to Success: false + 0 rows
        const ownerPost = await CanonProposalBlindReviewPostRunViewHook(
            { EntityName: PROPOSAL_BLIND_REVIEW_ENTITY, ResultType: 'simple' },
            rawRes,
            OWNER_USER,
            mockProvider,
        );
        expect(ownerPost.Success).toBe(false);
        expect(ownerPost.ErrorMessage).toMatch(/Decision A50/i);
        expect(ownerPost.Results).toEqual([]);
        expect(ownerPost.RowCount).toBe(0);

        // Finding 792: missing provider MUST fail closed (never pass through!)
        const noProvPre = await CanonProposalBlindReviewPreRunViewHook(
            { EntityName: PROPOSAL_BLIND_REVIEW_ENTITY, ResultType: 'simple' },
            OWNER_USER,
            undefined,
        );
        expect(noProvPre.ExtraFilter).toBe('1 = 0');
        const noProvPost = await CanonProposalBlindReviewPostRunViewHook(
            noProvPre,
            rawRes,
            OWNER_USER,
            undefined,
        );
        expect(noProvPost.Success).toBe(false);
        expect(noProvPost.Results).toEqual([]);

        // System user and active ServerEngine GRAPH_PROPOSAL_BLIND_REVIEW_OPERATION scope ARE allowed
        const sysPre = await CanonProposalBlindReviewPreRunViewHook(
            { EntityName: PROPOSAL_BLIND_REVIEW_ENTITY, ResultType: 'simple' },
            SYSTEM_USER,
            mockProvider,
        );
        expect(sysPre.ExtraFilter).toBeUndefined();

        const scopedAllowed = await ServerOperationScopeManager.Instance.RunWithAuthority(
            {
                operationKey: GRAPH_PROPOSAL_BLIND_REVIEW_OPERATION,
                source: 'ServerEngine',
                allowedEntities: [PROPOSAL_BLIND_REVIEW_ENTITY],
                userId: SYSTEM_USER.ID,
            },
            () => CheckSingleBlindReviewRecordForUser(mockProvider, STEWARD_USER, PROPOSAL_BLIND_REVIEW_ENTITY, { ID: 'br-1' }),
        );
        expect(scopedAllowed).toBe(true);

        // Finding 967: unit-test MJAIAgentProposalBlindReviewEntityServer.InnerLoad directly for non-system refusal
        // (recording Decision A50 in LatestResult) vs system-user delegation to super.InnerLoad.
        const protoBase = Object.getPrototypeOf(MJAIAgentProposalBlindReviewEntityServer.prototype) as {
            InnerLoad: (...args: unknown[]) => Promise<boolean>;
        };
        const superLoadSpy = vi.spyOn(protoBase, 'InnerLoad').mockResolvedValue(true);

        const ownerEntity = Object.create(MJAIAgentProposalBlindReviewEntityServer.prototype) as MJAIAgentProposalBlindReviewEntityServer & {
            ContextCurrentUser: UserInfo;
            _resultHistory: unknown[];
        };
        Object.defineProperty(ownerEntity, 'ContextCurrentUser', { value: OWNER_USER, configurable: true });
        Object.defineProperty(ownerEntity, '_resultHistory', { value: [], configurable: true, writable: true });
        expect(await ownerEntity.InnerLoad({ KeyValuePairs: [{ FieldName: 'ID', Value: 'br-1' }] } as never)).toBe(false);
        expect(await ownerEntity.Load('br-1')).toBe(false);
        expect(superLoadSpy).not.toHaveBeenCalled();
        expect(ownerEntity.LatestResult?.CompleteMessage).toMatch(/Decision A50/i);

        const sysEntity = Object.create(MJAIAgentProposalBlindReviewEntityServer.prototype) as MJAIAgentProposalBlindReviewEntityServer & {
            ContextCurrentUser: UserInfo;
            _resultHistory: unknown[];
        };
        Object.defineProperty(sysEntity, 'ContextCurrentUser', { value: SYSTEM_USER, configurable: true });
        Object.defineProperty(sysEntity, '_resultHistory', { value: [], configurable: true, writable: true });
        expect(await sysEntity.InnerLoad({ KeyValuePairs: [{ FieldName: 'ID', Value: 'br-1' }] } as never)).toBe(true);
        expect(await sysEntity.Load('br-1')).toBe(true);
        expect(superLoadSpy).toHaveBeenCalledTimes(2);
    });

    it('Decision A50 (Findings 752, 771 & 810): neutralizes explicit blind Record Changes filter cleanly (no throw), injects SQL exclusion even for Owner & count_only, and strips blind review rows', async () => {
        // Finding 810: explicit Record Changes filter targeting blind review EntityID neutralizes in PreRunView (no throw)
        // and returns clean failed RunViewResult in PostRunView!
        const blockedParams = await GraphRecordChangesPreRunViewHook(
            {
                EntityName: 'MJ: Record Changes',
                ExtraFilter: `[EntityID] = '${BLIND_ENTITY_ID}'`,
                ResultType: 'simple',
            },
            OWNER_USER,
            mockProvider,
        );
        expect(blockedParams.ExtraFilter).toBe('1 = 0');
        expect(blockedParams.MaxRows).toBe(0);
        const blockedPost = await GraphRecordChangesPostRunViewHook(
            blockedParams,
            {
                Success: true,
                Results: [],
                UserViewObject: null,
                RowCount: 0,
                TotalRowCount: 0,
                ExecutionTime: 1,
                ErrorMessage: '',
            },
            OWNER_USER,
            mockProvider,
        );
        expect(blockedPost.Success).toBe(false);
        expect(blockedPost.ErrorMessage).toMatch(/server-only D41 blind-sample holdout store/i);

        // Findings 810 & 878: blind PreRunView AND PostRunView hooks with missing provider do NOT fail unrelated
        // RunViews without EntityName (only explicit blind-review requests fail closed when provider is absent).
        const unrelatedNoProvider = await CanonProposalBlindReviewPreRunViewHook(
            { ViewID: '00000000-0000-0000-0000-000000000099', ResultType: 'simple' },
            STEWARD_USER,
            undefined,
        );
        expect(unrelatedNoProvider.ExtraFilter).toBeUndefined();
        const unrelatedResult: RunViewResult<Record<string, unknown>> = {
            Success: true,
            Results: [{ ID: 'unrelated-1', Name: 'Saved View Row' }],
            UserViewObject: null,
            RowCount: 1,
            TotalRowCount: 1,
            ExecutionTime: 1,
            ErrorMessage: '',
        };
        const unrelatedNoProviderPost = await CanonProposalBlindReviewPostRunViewHook(
            unrelatedNoProvider,
            unrelatedResult,
            STEWARD_USER,
            undefined,
        );
        expect(unrelatedNoProviderPost.Success).toBe(true);
        expect(unrelatedNoProviderPost.Results).toEqual(unrelatedResult.Results);

        // Finding 771: even count_only query as Owner gets SQL predicate excluding blindEntity.ID
        // attached via the internal server-security predicate channel (leaving ExtraFilter untouched)!
        const originalExtraFilter = `[ChangesJSON] LIKE '%Approve%'`;
        const ownerCountPre = await GraphRecordChangesPreRunViewHook(
            {
                EntityName: 'MJ: Record Changes',
                ExtraFilter: originalExtraFilter,
                ResultType: 'count_only',
            },
            OWNER_USER,
            mockProvider,
        );
        expect(ownerCountPre.ExtraFilter).toBe(originalExtraFilter);
        expect(GetServerSecurityPredicates(ownerCountPre).join(' ')).toContain(`<> '${BLIND_ENTITY_ID}'`);

        const rcResult: RunViewResult<Record<string, unknown>> = {
            Success: true,
            Results: [
                { ID: 'rc-blind', EntityID: BLIND_ENTITY_ID, RecordID: 'ID|br-1', ChangesJSON: '{"AIReviewerDecision":"Approve"}' },
                { ID: 'rc-prop', EntityID: PROPOSAL_ENTITY_ID, RecordID: `ID|${PROPOSAL_OPEN_ID}`, ChangesJSON: '{"Title":"Visible"}' },
            ],
            UserViewObject: null,
            RowCount: 2,
            TotalRowCount: 2,
            ExecutionTime: 1,
            ErrorMessage: '',
        };
        const filtered = FilterBlindReviewRecordChangeRows(rcResult.Results, OWNER_USER, mockProvider);
        expect(filtered.RemovedCount).toBe(1);
        expect(filtered.Rows).toHaveLength(1);
        expect((filtered.Rows[0] as Record<string, unknown>)['ID']).toBe('rc-prop');

        const postRc = await GraphRecordChangesPostRunViewHook(
            { EntityName: 'MJ: Record Changes', ResultType: 'simple' },
            rcResult,
            OWNER_USER,
            mockProvider,
        );
        expect(postRc.Results).toHaveLength(1);
        expect((postRc.Results[0] as Record<string, unknown>)['ID']).toBe('rc-prop');
    });

    it('Findings 728 & 754: ValidateAuthoritativeAIReviewStampInDbAsync fails closed when provider is missing, DB AIReviewedAt is set, or Status != Awaiting Approval', async () => {
        const mockEntity = { ID: PROPOSAL_OPEN_ID, Status: 'Awaiting Approval', AIReviewedAt: new Date(), ContextCurrentUser: STEWARD_USER } as unknown as Parameters<typeof ValidateAuthoritativeAIReviewStampInDbAsync>[0];

        // Finding 754: missing provider MUST fail closed (never return null / allowed)!
        const noProviderErr = await ValidateAuthoritativeAIReviewStampInDbAsync(mockEntity, null);
        expect(noProviderErr?.Message).toMatch(/without a database provider/i);

        const rvProvider = { ...mockProvider, RunView: vi.fn() } as unknown as IMetadataProvider;

        vi.spyOn(RunView, 'FromMetadataProvider').mockReturnValue({
            RunView: vi.fn().mockResolvedValue({
                Success: true,
                Results: [{ ID: PROPOSAL_OPEN_ID, Status: 'Awaiting Approval', AIReviewedAt: new Date('2026-12-01T00:00:00Z') }],
            }),
        } as unknown as RunView);
        const alreadyReviewedErr = await ValidateAuthoritativeAIReviewStampInDbAsync(mockEntity, rvProvider);
        expect(alreadyReviewedErr?.Message).toMatch(/already AI-reviewed/i);

        vi.spyOn(RunView, 'FromMetadataProvider').mockReturnValue({
            RunView: vi.fn().mockResolvedValue({
                Success: true,
                Results: [{ ID: PROPOSAL_OPEN_ID, Status: 'Applied', AIReviewedAt: null }],
            }),
        } as unknown as RunView);
        const settledErr = await ValidateAuthoritativeAIReviewStampInDbAsync(mockEntity, rvProvider);
        expect(settledErr?.Message).toMatch(/stored Status is 'Applied'/i);

        vi.spyOn(RunView, 'FromMetadataProvider').mockReturnValue({
            RunView: vi.fn().mockResolvedValue({
                Success: true,
                Results: [{ ID: PROPOSAL_OPEN_ID, Status: 'Awaiting Approval', AIReviewedAt: null }],
            }),
        } as unknown as RunView);
        expect(await ValidateAuthoritativeAIReviewStampInDbAsync(mockEntity, rvProvider)).toBeNull();
    });

    it('Finding 761: ValidateCreateServerOnlyProposalFields refuses client-forged Ratify Provisional Item / Provisional Expiry outside ServerEngine scope', async () => {
        const makeDraft = (proposalType: string, samplerStrategy: string) =>
            ({
                ProposalType: proposalType,
                SamplerStrategy: samplerStrategy,
                ContextCurrentUser: STEWARD_USER,
                GetFieldByName: () => ({ Value: null, Dirty: false }),
            }) as unknown as Parameters<typeof ValidateCreateServerOnlyProposalFields>[0];

        // Client attempting to forge ratification proposal -> REFUSED
        const forgedErrors = ValidateCreateServerOnlyProposalFields(
            makeDraft(RATIFY_PROVISIONAL_ITEM_PROPOSAL_TYPE, PROVISIONAL_EXPIRY_SAMPLER_STRATEGY),
            null,
        );
        expect(forgedErrors.some((e) => /server-only/i.test(e.Message))).toBe(true);

        // Inside GRAPH_PROPOSAL_PROVISIONAL_EXPIRY_OPERATION ServerEngine scope -> ALLOWED when paired, REFUSED if mismatched
        const allowedErrors = await ServerOperationScopeManager.Instance.RunWithAuthority(
            {
                operationKey: GRAPH_PROPOSAL_PROVISIONAL_EXPIRY_OPERATION,
                source: 'ServerEngine',
                allowedEntities: [PROPOSAL_LEDGER_ENTITY],
                userId: STEWARD_USER.ID,
            },
            async () =>
                ValidateCreateServerOnlyProposalFields(
                    makeDraft(RATIFY_PROVISIONAL_ITEM_PROPOSAL_TYPE, PROVISIONAL_EXPIRY_SAMPLER_STRATEGY),
                    null,
                ),
        );
        expect(allowedErrors).toHaveLength(0);
    });
});
