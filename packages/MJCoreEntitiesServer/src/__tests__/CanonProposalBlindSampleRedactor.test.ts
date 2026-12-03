import { describe, expect, it, vi, beforeEach } from 'vitest';
import {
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

const mockProvider = {
    ProviderType: 'Database',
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
} as unknown as IMetadataProvider;

describe('Decision A50 Blind Review Server-Only Isolation & Guards (Findings 728, 752, 754 & 761)', () => {
    beforeEach(() => {
        vi.restoreAllMocks();
        vi.spyOn(WellKnownUserSource.Instance, 'IsSystemUser').mockImplementation(
            (u) => Boolean(u && u.ID === SYSTEM_USER.ID),
        );
        vi.spyOn(WellKnownUserSource.Instance, 'GetSystemUser').mockResolvedValue(SYSTEM_USER);
    });

    it('Decision A50 (Finding 752): blocks PreRunView, PostRunView, and SingleRecordRead on MJ: AI Agent Proposal Blind Reviews for Owner, steward, and undefined user', async () => {
        expect(IsAuthorizedForBlindReviewStore(OWNER_USER)).toBe(false);
        expect(IsAuthorizedForBlindReviewStore(STEWARD_USER)).toBe(false);
        expect(IsAuthorizedForBlindReviewStore(undefined)).toBe(false);
        expect(IsAuthorizedForBlindReviewStore(SYSTEM_USER)).toBe(true);

        // PreRunView throws for Owner, steward, and undefined user (blocking filters, sorts, aggregates, saved views, field-casing tricks)
        for (const caller of [OWNER_USER, STEWARD_USER, undefined]) {
            await expect(
                CanonProposalBlindReviewPreRunViewHook(
                    { EntityName: PROPOSAL_BLIND_REVIEW_ENTITY, Fields: ['id', 'aireviewerdecision'], ResultType: 'simple' },
                    caller,
                    mockProvider,
                ),
            ).rejects.toThrow(/server-only D41 blind-sample holdout store/i);

            expect(
                await CheckSingleBlindReviewRecordForUser(mockProvider, caller, PROPOSAL_BLIND_REVIEW_ENTITY, {
                    ID: 'br-1',
                    ProposalID: PROPOSAL_OPEN_ID,
                    AIReviewerDecision: 'Approve',
                }),
            ).toBe(false);
        }

        // PostRunView fails closed to 0 rows for non-system callers
        const rawRes: RunViewResult<Record<string, unknown>> = {
            Success: true,
            Results: [{ ID: 'br-1', ProposalID: PROPOSAL_OPEN_ID, AIReviewerDecision: 'Approve' }],
            UserViewObject: null,
            RowCount: 1,
            TotalRowCount: 1,
            ExecutionTime: 1,
            ErrorMessage: '',
        };
        const ownerPost = await CanonProposalBlindReviewPostRunViewHook(
            { EntityName: PROPOSAL_BLIND_REVIEW_ENTITY, ResultType: 'simple' },
            rawRes,
            OWNER_USER,
            mockProvider,
        );
        expect(ownerPost.Results).toEqual([]);
        expect(ownerPost.RowCount).toBe(0);

        // System user and active ServerEngine GRAPH_PROPOSAL_BLIND_REVIEW_OPERATION scope ARE allowed
        await expect(
            CanonProposalBlindReviewPreRunViewHook(
                { EntityName: PROPOSAL_BLIND_REVIEW_ENTITY, ResultType: 'simple' },
                SYSTEM_USER,
                mockProvider,
            ),
        ).resolves.toBeDefined();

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
    });

    it('Decision A50 (Finding 752): blocks and strips MJ: Record Changes rows for MJ: AI Agent Proposal Blind Reviews even for Owner', async () => {
        // Explicit Record Changes filter targeting blind review EntityID is refused in PreRunView
        await expect(
            GraphRecordChangesPreRunViewHook(
                {
                    EntityName: 'MJ: Record Changes',
                    ExtraFilter: `[EntityID] = '${BLIND_ENTITY_ID}'`,
                    ResultType: 'simple',
                },
                OWNER_USER,
                mockProvider,
            ),
        ).rejects.toThrow(/server-only D41 blind-sample holdout store/i);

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
