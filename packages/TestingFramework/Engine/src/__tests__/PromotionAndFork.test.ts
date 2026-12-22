import { describe, expect, it, vi, beforeEach } from 'vitest';
import type { IMetadataProvider, UserInfo } from '@memberjunction/core';
import type { RunTape } from '@memberjunction/testing-engine-base';
import { BuildAgentRunTape } from '../replay/run-tape-builder';
import { DecisionForkRunner, DetectMutatingActionStep } from '../replay/decision-fork-runner';
import { ReplayInterpreter } from '../replay/replay-interpreter';
import { TestPromotionService } from '../promotion/test-promotion-service';
import {
    ComputePromotionIdempotencyKey,
    ValidatePromotionDraft,
} from '../promotion/test-promotion-validator';
import { EmptyRedactionHits } from '../replay/pii-scrubber';

const RUN_ID = '11111111-1111-4111-8111-111111111111';
const SUITE_ID = '22222222-2222-4222-8222-222222222222';
const USER_ID = '33333333-3333-4333-8333-333333333333';
const TEST_TYPE_ID = '44444444-4444-4444-8444-444444444444';

function makeAgentTape(): RunTape {
    return BuildAgentRunTape({
        Run: {
            ID: RUN_ID,
            AgentID: '55555555-5555-4555-8555-555555555555',
            Status: 'Failed',
            Success: false,
            Message: 'Contact alice@example.com with key sk-ant-api03-abcdefghijklmnopqrstuvwxyz123456',
            FinalPayload: JSON.stringify({ status: 'failed' }),
            TotalCost: 0.04,
            TotalTokensUsed: 500,
        },
        Steps: [
            {
                ID: '66666666-6666-4666-8666-666666666661',
                StepNumber: 1,
                StepType: 'Prompt',
                StepName: 'Classify Ticket',
                Status: 'Completed',
                Success: true,
                InputData: JSON.stringify({ email: 'alice@example.com' }),
                OutputData: JSON.stringify({ category: 'refund' }),
            },
            {
                ID: '66666666-6666-4666-8666-666666666662',
                StepNumber: 2,
                StepType: 'Actions',
                StepName: 'ReadCustomerAccount',
                Status: 'Completed',
                Success: true,
                InputData: JSON.stringify({ method: 'GET', id: 'acct-1' }),
                OutputData: JSON.stringify({ tier: 'gold' }),
            },
            {
                ID: '66666666-6666-4666-8666-666666666663',
                StepNumber: 3,
                StepType: 'Actions',
                StepName: 'RefundCustomerOrder',
                Status: 'Completed',
                Success: true,
                InputData: JSON.stringify({ orderId: 'ord-9' }),
                OutputData: JSON.stringify({ refunded: true }),
            },
        ],
    });
}

describe('DecisionForkRunner', () => {
    it('detects mutating action steps and preserves read-only steps', () => {
        const tape = makeAgentTape();
        expect(DetectMutatingActionStep(tape.Steps[0]).IsMutating).toBe(false);
        expect(DetectMutatingActionStep(tape.Steps[1]).IsMutating).toBe(false);
        expect(DetectMutatingActionStep(tape.Steps[2]).IsMutating).toBe(true);
    });

    it('forks at step 1 with swappedOverrides, blocks mutating actions, and recomputes digests', async () => {
        const tape = makeAgentTape();
        const runner = new DecisionForkRunner();
        const result = await runner.Fork(tape, 1, {
            modelId: 'model-b',
            promptId: 'prompt-b',
            policyId: 'policy-b',
            skillIds: ['skill-1', 'skill-2'],
        });

        expect(result.Success).toBe(true);
        expect(result.LiveMutatingActionsInvoked).toBe(0);
        expect(result.ExternalSideEffectsCount).toBe(0);
        expect(result.BlockedSteps).toEqual([3]);
        expect(result.BlockedMutatingActionsCount).toBe(1);
        expect(result.ForkedTape.Fidelity).toBe('DecisionFork');
        expect(result.ForkedTape.ModelId).toBe('model-b');

        const interpreter = new ReplayInterpreter();
        expect(interpreter.VerifyTapeDigest(result.ForkedTape)).toBe(true);

        const step1Event = result.DiffEvents.find((e) => e.StepNumber === 1);
        const step3Event = result.DiffEvents.find((e) => e.StepNumber === 3);
        expect(step1Event?.EventKind).toBe('overridden');
        expect(step3Event?.EventKind).toBe('blocked_side_effect');
        expect(step3Event?.BlockedReason).toContain('RefundCustomerOrder');
    });

    it('keeps prefix steps unchanged when forking at step 2', async () => {
        const tape = makeAgentTape();
        const runner = new DecisionForkRunner();
        const result = await runner.Fork(tape, 2, { modelId: 'model-b' });

        expect(result.Success).toBe(true);
        expect(result.DiffEvents[0].EventKind).toBe('unchanged');
        expect(result.StepOutcomes[0].ExecutionMode).toBe('RecordedPrefix');
        expect(result.BlockedSteps).toEqual([3]);
    });

    it('fails closed when no override is supplied or base digest mismatches', async () => {
        const tape = makeAgentTape();
        const runner = new DecisionForkRunner();

        const noOverride = await runner.Fork(tape, 1, {});
        expect(noOverride.Success).toBe(false);

        const badDigest = await runner.Fork(tape, 1, { modelId: 'm2' }, {
            ExpectedBaseDigestSha256: 'sha256:' + '0'.repeat(64),
        });
        expect(badDigest.Success).toBe(false);
    });

    it('supports pure in-memory evaluator and scrubs output PII', async () => {
        const tape = makeAgentTape();
        const runner = new DecisionForkRunner();
        const result = await runner.Fork(
            tape,
            1,
            { modelId: 'model-b' },
            {
                Evaluator: () => ({
                    Output: { message: 'contact bob@example.com' },
                    Success: true,
                }),
            },
        );
        expect(result.Success).toBe(true);
        expect(JSON.stringify(result.ForkedTape.Steps[0].Output)).not.toContain('bob@example.com');
    });
});

describe('TestPromotionValidator & TestPromotionService', () => {
    const user = { ID: USER_ID, Name: 'Test User' } as UserInfo;

    beforeEach(() => {
        vi.restoreAllMocks();
    });

    it('rejects dirty PII, invalid origin/cohort/status, and malformed digests', () => {
        const tape = makeAgentTape();
        const issues = ValidatePromotionDraft({
            Name: '',
            Description: 'desc',
            Status: 'Invalid' as 'Pending',
            TypeName: 'Recorded Replay',
            Tags: ['ok'],
            InputDefinition: { raw: 'alice@example.com' },
            ExpectedOutcomes: {},
            Configuration: {
                schemaVersion: 1,
                replay: {
                    mode: 'RecordedReplay',
                    sourceEntity: 'MJ: AI Agent Runs',
                    sourceRunId: RUN_ID,
                    sourceDigestSha256: 'not-a-digest',
                },
                sourceAttribution: { origin: 'BogusOrigin' as 'Manual' },
            },
            Origin: 'BogusOrigin' as 'Manual',
            TargetSuiteId: 'not-a-uuid',
            Cohort: 'BogusCohort' as 'Active',
            Weight: -5,
            IdempotencyKey: 'bad-key',
            SourceDigestSha256: tape.SourceDigestSha256,
            Redaction: {
                ProfileId: 'mj-pii-strict-v2',
                Hits: EmptyRedactionHits(),
                VerifiedClean: false,
                FlsRedactedFields: [],
                RedactedPaths: [],
            },
        });
        const codes = new Set(issues.map((i) => i.Code));
        expect(codes.has('MISSING_NAME')).toBe(true);
        expect(codes.has('INVALID_STATUS')).toBe(true);
        expect(codes.has('INVALID_ORIGIN')).toBe(true);
        expect(codes.has('INVALID_SUITE_ID')).toBe(true);
        expect(codes.has('INVALID_COHORT')).toBe(true);
        expect(codes.has('INVALID_WEIGHT')).toBe(true);
        expect(codes.has('INVALID_SOURCE_DIGEST')).toBe(true);
        expect(codes.has('PII_VERIFICATION_FAILED')).toBe(true);
        expect(codes.has('PII_RESIDUAL_DETECTED')).toBe(true);
    });

    it('computes deterministic idempotency keys independent of UUID casing', () => {
        const digest = 'sha256:' + 'c'.repeat(64);
        const k1 = ComputePromotionIdempotencyKey({
            SourceEntity: 'MJ: AI Agent Runs',
            SourceRunId: RUN_ID.toUpperCase(),
            SourceDigestSha256: digest,
            Origin: 'CanaryLoss',
            TargetSuiteId: SUITE_ID.toUpperCase(),
        });
        const k2 = ComputePromotionIdempotencyKey({
            SourceEntity: 'MJ: AI Agent Runs',
            SourceRunId: RUN_ID.toLowerCase(),
            SourceDigestSha256: digest,
            Origin: 'CanaryLoss',
            TargetSuiteId: SUITE_ID.toLowerCase(),
        });
        expect(k1).toBe(k2);
    });

    it('PreviewPromotion is strictly write-free and scrubs edited fields', async () => {
        const tape = makeAgentTape();
        const getEntityObject = vi.fn();
        const provider = {
            GetEntityObject: getEntityObject,
            RunView: vi.fn().mockResolvedValue({ Success: true, Results: [] }),
        } as unknown as IMetadataProvider;

        const service = new TestPromotionService();
        const preview = await service.PreviewPromotion(
            {
                Tape: tape,
                Origin: 'CanaryLoss',
                Name: 'Leak test for ssn 123-45-6789',
                InputDefinition: { userEmail: 'secret@example.com' },
                TargetSuiteId: SUITE_ID,
                Cohort: 'HeldOut',
            },
            { Provider: provider, ContextUser: user },
        );

        expect(preview.WritesPerformed).toBe(0);
        expect(getEntityObject).not.toHaveBeenCalled();
        expect(preview.Valid).toBe(true);
        expect(preview.Draft?.Name).not.toContain('123-45-6789');
        expect(JSON.stringify(preview.Draft?.InputDefinition)).not.toContain('secret@example.com');
        expect(preview.Draft?.Cohort).toBe('HeldOut');
        expect(preview.Draft?.SourceAttribution.origin).toBe('CanaryLoss');
        expect(preview.RedactionSummary?.VerifiedClean).toBe(true);
    });

    it('ApplyProposal returns existing duplicate without creating a second row', async () => {
        const tape = makeAgentTape();
        const idempotencyKey = ComputePromotionIdempotencyKey({
            SourceEntity: tape.SourceEntity,
            SourceRunId: tape.SourceRunId,
            SourceDigestSha256: tape.SourceDigestSha256,
            Origin: 'Manual',
            TargetSuiteId: null,
        });
        const getEntityObject = vi.fn();
        const provider = {
            GetEntityObject: getEntityObject,
            RunView: vi.fn().mockResolvedValue({
                Success: true,
                Results: [
                    {
                        ID: TEST_TYPE_ID,
                        Configuration: JSON.stringify({ idempotencyKey }),
                    },
                ],
            }),
        } as unknown as IMetadataProvider;

        const service = new TestPromotionService();
        const applied = await service.ApplyProposal(
            { Tape: tape, Origin: 'Manual' },
            { Provider: provider, ContextUser: user },
        );

        expect(applied.Applied).toBe(true);
        expect(applied.IsDuplicate).toBe(true);
        expect(applied.TestId).toBe(TEST_TYPE_ID);
        expect(getEntityObject).not.toHaveBeenCalled();
    });
});
