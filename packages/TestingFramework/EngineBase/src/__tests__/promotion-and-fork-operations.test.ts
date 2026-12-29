import { describe, expect, it } from 'vitest';
import {
    TESTING_APPLY_PROPOSAL_OPERATION_KEY,
    TESTING_APPLY_PROPOSAL_WRITE_ENTITIES,
    TESTING_FORK_DECISION_OPERATION_KEY,
    TESTING_PREVIEW_PROMOTION_OPERATION_KEY,
    TestingApplyProposalOperation,
    TestingForkDecisionOperation,
    TestingPreviewPromotionOperation,
} from '../promotion-and-fork-operations';

const VALID_RUN_ID = '11111111-2222-4333-8444-555555555555';
const VALID_SUITE_ID = '22222222-3333-4444-8555-666666666666';

describe('Promotion and Fork Remote Operation contracts', () => {
    const previewOp = new TestingPreviewPromotionOperation();
    const applyOp = new TestingApplyProposalOperation();
    const forkOp = new TestingForkDecisionOperation();

    it('declares canonical keys, scopes, and minimal AuthorizedWriteEntities', () => {
        expect(previewOp.OperationKey).toBe(TESTING_PREVIEW_PROMOTION_OPERATION_KEY);
        expect(previewOp.RequiredScope).toBe('testing:read');
        expect(previewOp.AuthorizedWriteEntities).toEqual([]);
        expect(previewOp.DisallowMagicLinkScope).toBe(true);

        expect(applyOp.OperationKey).toBe(TESTING_APPLY_PROPOSAL_OPERATION_KEY);
        expect(applyOp.RequiredScope).toBe('testing:write');
        expect(applyOp.AuthorizedWriteEntities).toEqual(TESTING_APPLY_PROPOSAL_WRITE_ENTITIES);
        expect(applyOp.AuthorizedWriteEntities).toEqual(['MJ: Tests', 'MJ: Test Suite Tests']);
        expect(applyOp.ExposeAsAgentTool).toBe(false);
        expect(applyOp.ExposeAsMCPTool).toBe(false);
        expect(applyOp.DisallowMagicLinkScope).toBe(true);

        expect(forkOp.OperationKey).toBe(TESTING_FORK_DECISION_OPERATION_KEY);
        expect(forkOp.RequiredScope).toBe('testing:read');
        expect(forkOp.AuthorizedWriteEntities).toEqual([]);
        expect(forkOp.DisallowMagicLinkScope).toBe(true);
    });

    it('fails closed in GetScopeResourceIds for missing or invalid UUIDs', () => {
        expect(previewOp.GetScopeResourceIds({ SourceEntity: 'MJ: AI Agent Runs', SourceRunId: '' })).toEqual([]);
        expect(previewOp.GetScopeResourceIds({ SourceEntity: 'MJ: AI Agent Runs', SourceRunId: 'not-a-uuid' })).toEqual([]);
        expect(
            previewOp.GetScopeResourceIds({
                SourceEntity: 'MJ: AI Agent Runs',
                SourceRunId: VALID_RUN_ID,
                TargetSuiteId: 'bad-suite-id',
            }),
        ).toEqual([]);

        expect(applyOp.GetScopeResourceIds({ SourceRunId: 'invalid' })).toEqual([]);
        expect(forkOp.GetScopeResourceIds({ ForkedFromStep: 1, SwappedOverrides: { modelId: 'm1' }, SourceRunId: 'bad' })).toEqual([]);
    });

    it('returns trimmed valid UUIDs for promotion and fork scopes', () => {
        expect(
            previewOp.GetScopeResourceIds({
                SourceEntity: 'MJ: AI Agent Runs',
                SourceRunId: `  ${VALID_RUN_ID}  `,
                TargetSuiteId: ` ${VALID_SUITE_ID} `,
            }),
        ).toEqual([VALID_RUN_ID, VALID_SUITE_ID]);

        expect(
            forkOp.GetScopeResourceIds({
                SourceEntity: 'MJ: AI Prompt Runs',
                SourceRunId: ` ${VALID_RUN_ID} `,
                ForkedFromStep: 1,
                SwappedOverrides: { modelId: 'm2' },
            }),
        ).toEqual([VALID_RUN_ID]);
    });

    it('fails closed when SourceRunId and Tape.SourceRunId disagree (PR-5)', () => {
        const tapeForOtherRun = { SourceRunId: VALID_SUITE_ID } as unknown as NonNullable<
            Parameters<typeof previewOp.GetScopeResourceIds>[0]['Tape']
        >;

        expect(previewOp.GetScopeResourceIds({ SourceRunId: VALID_RUN_ID, Tape: tapeForOtherRun })).toEqual([]);
        expect(applyOp.GetScopeResourceIds({ SourceRunId: VALID_RUN_ID, Tape: tapeForOtherRun })).toEqual([]);
        expect(
            forkOp.GetScopeResourceIds({
                SourceRunId: VALID_RUN_ID,
                Tape: tapeForOtherRun,
                ForkedFromStep: 1,
                SwappedOverrides: { modelId: 'm1' },
            }),
        ).toEqual([]);

        const matchingTape = { SourceRunId: VALID_RUN_ID.toUpperCase() } as unknown as NonNullable<
            Parameters<typeof previewOp.GetScopeResourceIds>[0]['Tape']
        >;
        expect(previewOp.GetScopeResourceIds({ SourceRunId: VALID_RUN_ID.toLowerCase(), Tape: matchingTape })).toEqual([
            VALID_RUN_ID.toLowerCase(),
        ]);
    });
});
