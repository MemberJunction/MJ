import { describe, expect, it, vi, beforeEach } from 'vitest';
import {
    RunView,
    ServerOperationScopeManager,
    WellKnownUserSource,
    type IMetadataProvider,
    type RunViewParams,
    type RunViewResult,
    type UserInfo,
} from '@memberjunction/core';
import { GRAPH_PROPOSAL_AI_REVIEW_STAMP_OPERATION, PROPOSAL_LEDGER_ENTITY } from '@memberjunction/core-entities';
import {
    CanonProposalBlindSamplePostRunViewHook,
    CanonProposalBlindSamplePreRunViewHook,
    IsEntityBlindSampleRedacted,
    IsProposalBlindSampled,
    RedactBlindSampledProposalEntity,
    RedactBlindSampledProposalRow,
    ShouldWithholdBlindSampledProposal,
} from '../custom/CanonProposalBlindSampleRedactor';
import {
    GraphRecordChangesPostRunViewHook,
    GraphRecordChangesPreRunViewHook,
} from '../custom/GraphRecordChangesReadSecurityHook';
import { ValidateAuthoritativeAIReviewStampInDbAsync } from '../custom/canonProposalServerGuards';

const OWNER_USER = { ID: '11111111-1111-4111-8111-111111111111', Name: 'Owner Alice', Type: 'Owner', UserRoles: [] } as unknown as UserInfo;
const STEWARD_USER = { ID: '22222222-2222-4222-8222-222222222222', Name: 'Steward Bob', Type: 'User', UserRoles: [] } as unknown as UserInfo;
const SYSTEM_USER = { ID: '33333333-3333-4333-8333-333333333333', Name: 'System', Type: 'Owner', UserRoles: [] } as unknown as UserInfo;
const PROPOSAL_ENTITY_ID = 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee';
const PROPOSAL_OPEN_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const PROPOSAL_SETTLED_ID = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';

const BLIND_BRIEF = JSON.stringify({
    WhatIsProposed: { ProposalID: PROPOSAL_OPEN_ID, ProposalType: 'Create Canon Concept', Title: 'Test', Claim: 'Claim', TargetSummary: 'Target' },
    IsRecommendationHidden: true,
    Recommendation: { Decision: 'Approve', Rationale: 'Secret AI rationale', Confidence: 0.9, ReviewerModelID: 'm-rev', CalibratedConfidence: 0.88 },
    DisplayedRecommendation: null,
});

const VISIBLE_BRIEF = JSON.stringify({
    WhatIsProposed: { ProposalID: 'p-2', ProposalType: 'Create Canon Concept', Title: 'Test 2', Claim: 'Claim', TargetSummary: 'Target' },
    IsRecommendationHidden: false,
    Recommendation: { Decision: 'Approve', Rationale: 'Visible AI rationale', Confidence: 0.9, ReviewerModelID: 'm-rev', CalibratedConfidence: 0.88 },
    DisplayedRecommendation: { Decision: 'Approve', Rationale: 'Visible AI rationale', Confidence: 0.9, ReviewerModelID: 'm-rev', CalibratedConfidence: 0.88 },
});

const mockProvider = {
    ProviderType: 'Database',
    EntityByName: (name: string) => {
        if (name === PROPOSAL_LEDGER_ENTITY) {
            return { ID: PROPOSAL_ENTITY_ID, Name: PROPOSAL_LEDGER_ENTITY, PrimaryKeys: [{ Name: 'ID' }] };
        }
        if (name === 'MJ: Record Changes') {
            return { ID: 'ent-rc', Name: 'MJ: Record Changes', PrimaryKeys: [{ Name: 'ID' }] };
        }
        return undefined;
    },
    Entities: [
        { ID: PROPOSAL_ENTITY_ID, Name: PROPOSAL_LEDGER_ENTITY },
        { ID: 'ent-rc', Name: 'MJ: Record Changes' },
    ],
} as unknown as IMetadataProvider;

describe('CanonProposalBlindSampleRedactor (Findings 595, 728, 735, 737, 738 & 740)', () => {
    beforeEach(() => {
        vi.restoreAllMocks();
        vi.spyOn(WellKnownUserSource.Instance, 'IsSystemUser').mockImplementation(
            (u) => Boolean(u && u.ID === SYSTEM_USER.ID),
        );
        vi.spyOn(WellKnownUserSource.Instance, 'GetSystemUser').mockResolvedValue(SYSTEM_USER);
    });

    it('withholds AI recommendation fields on unsettled blind-sampled AND unparseable ReviewBrief proposals; fails closed on missing user (Findings 595 & 740)', async () => {
        expect(IsProposalBlindSampled(BLIND_BRIEF)).toBe(true);
        expect(IsProposalBlindSampled(VISIBLE_BRIEF)).toBe(false);
        // Finding 740: unparseable non-empty ReviewBrief fails CLOSED (treated as blind-sampled)!
        expect(IsProposalBlindSampled('not valid json {')).toBe(true);
        expect(ShouldWithholdBlindSampledProposal('Awaiting Approval', 'not valid json {', OWNER_USER)).toBe(true);
        expect(ShouldWithholdBlindSampledProposal('Awaiting Approval', BLIND_BRIEF, undefined)).toBe(true);

        expect(ShouldWithholdBlindSampledProposal('Awaiting Approval', BLIND_BRIEF, OWNER_USER)).toBe(true);
        expect(ShouldWithholdBlindSampledProposal('Awaiting Approval', BLIND_BRIEF, STEWARD_USER)).toBe(true);
        expect(ShouldWithholdBlindSampledProposal('Draft', BLIND_BRIEF, OWNER_USER)).toBe(true);
        expect(ShouldWithholdBlindSampledProposal('Awaiting Approval', BLIND_BRIEF, SYSTEM_USER)).toBe(false);

        expect(ShouldWithholdBlindSampledProposal('Applied', BLIND_BRIEF, OWNER_USER)).toBe(false);
        expect(ShouldWithholdBlindSampledProposal('Rejected', BLIND_BRIEF, STEWARD_USER)).toBe(false);
        expect(ShouldWithholdBlindSampledProposal('Awaiting Approval', VISIBLE_BRIEF, STEWARD_USER)).toBe(false);

        // Finding 740: PostRunView with undefined contextUser MUST fail closed (0 rows returned)!
        const rawResult: RunViewResult<Record<string, unknown>> = {
            Success: true,
            Results: [{ ID: PROPOSAL_OPEN_ID, Status: 'Awaiting Approval', AIReviewerDecision: 'Approve', ReviewBrief: BLIND_BRIEF }],
            UserViewObject: null,
            RowCount: 1,
            TotalRowCount: 1,
            ExecutionTime: 1,
            ErrorMessage: '',
        };
        const noUserRes = await CanonProposalBlindSamplePostRunViewHook(
            { EntityName: PROPOSAL_LEDGER_ENTITY, ResultType: 'simple' },
            rawResult,
            undefined,
            mockProvider,
        );
        expect(noUserRes.Results).toEqual([]);
        expect(noUserRes.RowCount).toBe(0);
    });

    it('Finding 738: refuses ExtraFilter, OrderBy, and Aggregates referencing withheld AI reviewer columns from non-system callers', async () => {
        await expect(
            CanonProposalBlindSamplePreRunViewHook(
                { EntityName: PROPOSAL_LEDGER_ENTITY, ExtraFilter: "[AIReviewerDecision] = 'Approve'", ResultType: 'simple' },
                OWNER_USER,
                mockProvider,
            ),
        ).rejects.toThrow(/prohibited for non-system callers/i);

        await expect(
            CanonProposalBlindSamplePreRunViewHook(
                { EntityName: PROPOSAL_LEDGER_ENTITY, OrderBy: 'AIReviewerConfidence DESC', ResultType: 'simple' },
                STEWARD_USER,
                mockProvider,
            ),
        ).rejects.toThrow(/prohibited for non-system callers/i);

        await expect(
            CanonProposalBlindSamplePreRunViewHook(
                {
                    EntityName: PROPOSAL_LEDGER_ENTITY,
                    Aggregates: [{ expression: 'COUNT(AIReviewerDecision)', alias: 'cnt' }],
                    ResultType: 'simple',
                },
                OWNER_USER,
                mockProvider,
            ),
        ).rejects.toThrow(/prohibited for non-system callers/i);

        // System user and internal server-engine scope ARE permitted
        await expect(
            CanonProposalBlindSamplePreRunViewHook(
                { EntityName: PROPOSAL_LEDGER_ENTITY, ExtraFilter: "[AIReviewerDecision] = 'Approve'", ResultType: 'simple' },
                SYSTEM_USER,
                mockProvider,
            ),
        ).resolves.toBeDefined();

        await expect(
            ServerOperationScopeManager.Instance.RunWithAuthority(
                { operationKey: GRAPH_PROPOSAL_AI_REVIEW_STAMP_OPERATION, source: 'ServerEngine', allowedEntities: [PROPOSAL_LEDGER_ENTITY], userId: STEWARD_USER.ID },
                () =>
                    CanonProposalBlindSamplePreRunViewHook(
                        { EntityName: PROPOSAL_LEDGER_ENTITY, ExtraFilter: "[AIReviewerDecision] = 'Approve'", ResultType: 'simple' },
                        STEWARD_USER,
                        mockProvider,
                    ),
            ),
        ).resolves.toBeDefined();
    });

    it('redacts full and narrow-Fields RunView results server-side until settled and marks redacted entity instances non-savable (Findings 595 & 740)', async () => {
        const narrowParams: RunViewParams = {
            EntityName: PROPOSAL_LEDGER_ENTITY,
            Fields: ['ID', 'AIReviewerDecision', 'AIReviewerRationale'],
            ResultType: 'simple',
        };
        const preParams = await CanonProposalBlindSamplePreRunViewHook(narrowParams, OWNER_USER, mockProvider);
        expect(preParams.Fields).toContain('Status');
        expect(preParams.Fields).toContain('ReviewBrief');

        const rawResult: RunViewResult<Record<string, unknown>> = {
            Success: true,
            Results: [
                { ID: PROPOSAL_OPEN_ID, Status: 'Awaiting Approval', AIReviewerDecision: 'Approve', AIReviewerRationale: 'Secret AI rationale', ReviewBrief: BLIND_BRIEF },
                { ID: PROPOSAL_SETTLED_ID, Status: 'Applied', AIReviewerDecision: 'Approve', AIReviewerRationale: 'Now visible after settlement', ReviewBrief: BLIND_BRIEF },
            ],
            UserViewObject: null,
            RowCount: 2,
            TotalRowCount: 2,
            ExecutionTime: 1,
            ErrorMessage: '',
        };

        const postResult = (await CanonProposalBlindSamplePostRunViewHook(
            preParams,
            rawResult,
            OWNER_USER,
            mockProvider,
        )) as RunViewResult<Record<string, unknown>>;

        expect(postResult.Results[0]).toEqual({ ID: PROPOSAL_OPEN_ID, AIReviewerDecision: null, AIReviewerRationale: null });
        expect(postResult.Results[1]).toEqual({ ID: PROPOSAL_SETTLED_ID, AIReviewerDecision: 'Approve', AIReviewerRationale: 'Now visible after settlement' });

        // Malformed ReviewBrief fails closed when redacted
        const malformedRedacted = RedactBlindSampledProposalRow({
            ID: PROPOSAL_OPEN_ID,
            AIReviewerDecision: 'Approve',
            ReviewBrief: '{broken-json',
        }) as Record<string, unknown>;
        expect(malformedRedacted['AIReviewerDecision']).toBeNull();
        expect(JSON.parse(String(malformedRedacted['ReviewBrief']))).toEqual({
            IsRecommendationHidden: true,
            Recommendation: null,
            DisplayedRecommendation: null,
        });

        // Finding 740: RedactBlindSampledProposalEntity marks entity redacted so human Save() is refused
        const fakeEntity = {
            AIReviewerDecision: 'Approve',
            AIReviewerRationale: 'Secret',
            AIReviewerConfidence: 0.9,
            AIReviewerModelID: 'm-1',
            ReviewBrief: BLIND_BRIEF,
            GetFieldByName: () => ({ ResetOldValue: vi.fn() }),
        } as unknown as Parameters<typeof RedactBlindSampledProposalEntity>[0];
        expect(IsEntityBlindSampleRedacted(fakeEntity)).toBe(false);
        RedactBlindSampledProposalEntity(fakeEntity);
        expect(IsEntityBlindSampleRedacted(fakeEntity)).toBe(true);
        expect(fakeEntity.AIReviewerDecision).toBeNull();
    });

    it('Finding 737: withholds blind-sampled proposal fields from MJ: Record Changes for Owner & steward while unsettled, revealing after settlement', async () => {
        vi.spyOn(RunView, 'FromMetadataProvider').mockReturnValue({
            RunView: vi.fn().mockResolvedValue({
                Success: true,
                Results: [
                    { ID: PROPOSAL_OPEN_ID, Status: 'Awaiting Approval', ReviewBrief: BLIND_BRIEF },
                    { ID: PROPOSAL_SETTLED_ID, Status: 'Applied', ReviewBrief: BLIND_BRIEF },
                ],
            }),
        } as unknown as RunView);

        const rcResult: RunViewResult<Record<string, unknown>> = {
            Success: true,
            Results: [
                {
                    ID: 'rc-1',
                    EntityID: PROPOSAL_ENTITY_ID,
                    RecordID: `ID|${PROPOSAL_OPEN_ID}`,
                    FullRecordJSON: JSON.stringify({ ID: PROPOSAL_OPEN_ID, AIReviewerDecision: 'Approve', AIReviewerRationale: 'Secret', AIReviewerConfidence: 0.9, AIReviewerModelID: 'm-rev', ReviewBrief: BLIND_BRIEF }),
                    ChangesJSON: JSON.stringify({ AIReviewerDecision: { OldValue: null, NewValue: 'Approve' }, Title: { OldValue: 'A', NewValue: 'B' } }),
                    ChangesDescription: 'AIReviewerDecision changed from null to Approve',
                },
                {
                    ID: 'rc-2',
                    EntityID: PROPOSAL_ENTITY_ID,
                    RecordID: `ID|${PROPOSAL_SETTLED_ID}`,
                    FullRecordJSON: JSON.stringify({ ID: PROPOSAL_SETTLED_ID, AIReviewerDecision: 'Approve', AIReviewerRationale: 'Auditable' }),
                    ChangesJSON: JSON.stringify({ AIReviewerDecision: { OldValue: null, NewValue: 'Approve' } }),
                    ChangesDescription: 'AIReviewerDecision changed from null to Approve',
                },
            ],
            UserViewObject: null,
            RowCount: 2,
            TotalRowCount: 2,
            ExecutionTime: 1,
            ErrorMessage: '',
        };

        const rcParams: RunViewParams = {
            EntityName: 'MJ: Record Changes',
            Fields: ['ID', 'FullRecordJSON', 'ChangesJSON', 'ChangesDescription'],
            ResultType: 'simple',
        };
        const preRcParams = await GraphRecordChangesPreRunViewHook(rcParams, OWNER_USER, mockProvider);
        expect(preRcParams.Fields).toContain('EntityID');
        expect(preRcParams.Fields).toContain('RecordID');

        const postRc = (await GraphRecordChangesPostRunViewHook(
            preRcParams,
            rcResult,
            OWNER_USER,
            mockProvider,
        )) as RunViewResult<Record<string, unknown>>;

        const openRow = postRc.Results[0];
        expect(openRow['EntityID']).toBeUndefined();
        const openFull = JSON.parse(String(openRow['FullRecordJSON'])) as Record<string, unknown>;
        const openChanges = JSON.parse(String(openRow['ChangesJSON'])) as Record<string, unknown>;
        expect(openFull['AIReviewerDecision']).toBeNull();
        expect(openFull['AIReviewerRationale']).toBeNull();
        expect(openFull['AIReviewerConfidence']).toBeNull();
        expect(openFull['AIReviewerModelID']).toBeNull();
        expect(JSON.parse(String(openFull['ReviewBrief']))['Recommendation']).toBeNull();
        expect(openChanges['AIReviewerDecision']).toBeUndefined();
        expect(openChanges['Title']).toEqual({ OldValue: 'A', NewValue: 'B' });
        expect(openRow['ChangesDescription']).toBeNull();

        // Settled proposal change row stays intact for audit
        const settledRow = postRc.Results[1];
        expect(JSON.parse(String(settledRow['FullRecordJSON']))['AIReviewerDecision']).toBe('Approve');
        expect(settledRow['ChangesDescription']).toBe('AIReviewerDecision changed from null to Approve');
    });

    it('Findings 728 & 735: ValidateAuthoritativeAIReviewStampInDbAsync refuses re-review when DB AIReviewedAt is set or Status != Awaiting Approval', async () => {
        const mockEntity = { ID: PROPOSAL_OPEN_ID, Status: 'Awaiting Approval', AIReviewedAt: new Date(), ContextCurrentUser: STEWARD_USER } as unknown as Parameters<typeof ValidateAuthoritativeAIReviewStampInDbAsync>[0];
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
});
