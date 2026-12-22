import { describe, expect, it, vi, beforeEach } from 'vitest';
import type { IMetadataProvider, UserInfo } from '@memberjunction/core';
import type { MJTestEntity } from '@memberjunction/core-entities';
import type { RunTape, RunTapeStep } from '@memberjunction/testing-engine-base';
import { BuildAgentRunTape, ComputeTapeDigest, ComputeTapeDigestWithStepDigests } from '../replay/run-tape-builder';
import { DecisionForkRunner, DetectMutatingActionStep } from '../replay/decision-fork-runner';
import { ReplayInterpreter } from '../replay/replay-interpreter';
import { RecordedReplayDriver } from '../drivers/RecordedReplayDriver';
import { TestPromotionService } from '../promotion/test-promotion-service';
import {
    ComputePromotionIdempotencyKey,
    DeriveDeterministicPromotionTestId,
    RescrubRunTape,
    ValidatePromotionDraft,
} from '../promotion/test-promotion-validator';
import { EmptyRedactionHits } from '../replay/pii-scrubber';
import type { DriverExecutionContext } from '../types';

const RUN_ID = '11111111-1111-4111-8111-111111111111';
const SUITE_ID = '22222222-2222-4222-8222-222222222222';
const USER_ID = '33333333-3333-4333-8333-333333333333';
const TEST_TYPE_ID = '44444444-4444-4444-8444-444444444444';

const AGENT_RUN_ROW = {
    ID: RUN_ID,
    AgentID: '55555555-5555-4555-8555-555555555555',
    Status: 'Failed' as const,
    Success: false,
    Message: 'Contact alice@example.com with key sk-ant-api03-abcdefghijklmnopqrstuvwxyz123456',
    FinalPayload: JSON.stringify({ status: 'failed' }),
    TotalCost: 0.04,
    TotalTokensUsed: 500,
};

const AGENT_STEP_ROWS = [
    {
        ID: '66666666-6666-4666-8666-666666666661',
        AgentRunID: RUN_ID,
        StepNumber: 1,
        StepType: 'Prompt' as const,
        StepName: 'Classify Ticket',
        Status: 'Completed' as const,
        Success: true,
        InputData: JSON.stringify({ email: 'alice@example.com' }),
        OutputData: JSON.stringify({ category: 'refund' }),
    },
    {
        ID: '66666666-6666-4666-8666-666666666662',
        AgentRunID: RUN_ID,
        StepNumber: 2,
        StepType: 'Actions' as const,
        StepName: 'ReadCustomerAccount',
        Status: 'Completed' as const,
        Success: true,
        InputData: JSON.stringify({ method: 'GET', id: 'acct-1' }),
        OutputData: JSON.stringify({ tier: 'gold' }),
    },
    {
        ID: '66666666-6666-4666-8666-666666666663',
        AgentRunID: RUN_ID,
        StepNumber: 3,
        StepType: 'Actions' as const,
        StepName: 'RefundCustomerOrder',
        Status: 'Completed' as const,
        Success: true,
        InputData: JSON.stringify({ orderId: 'ord-9' }),
        OutputData: JSON.stringify({ refunded: true }),
    },
];

function makeAgentTape(): RunTape {
    return BuildAgentRunTape({
        Run: AGENT_RUN_ROW,
        Steps: AGENT_STEP_ROWS,
    });
}

function makeImportTape(): RunTape {
    const built = makeAgentTape();
    const digest = ComputeTapeDigest(
        'Import',
        built.SourceRunId,
        built.RedactionProfileId,
        built.InputSummary,
        built.OutputSummary,
        built.Steps,
    );
    return {
        ...built,
        SourceEntity: 'Import',
        SourceDigestSha256: digest,
    };
}

function makeSourceBackedRunView(extraHandler?: (params: { EntityName: string; ExtraFilter?: string }) => { Success: boolean; Results: unknown[] } | undefined) {
    return vi.fn().mockImplementation(async (params: { EntityName: string; ExtraFilter?: string }) => {
        if (extraHandler) {
            const custom = extraHandler(params);
            if (custom) {
                return custom;
            }
        }
        if (params.EntityName === 'MJ: AI Agent Runs') {
            return { Success: true, Results: [AGENT_RUN_ROW] };
        }
        if (params.EntityName === 'MJ: AI Agent Run Steps') {
            return { Success: true, Results: AGENT_STEP_ROWS };
        }
        if (params.EntityName === 'MJ: Test Types') {
            return { Success: true, Results: [{ ID: TEST_TYPE_ID, Name: 'Recorded Replay' }] };
        }
        return { Success: true, Results: [] };
    });
}

describe('DecisionForkRunner', () => {
    it('detects mutating action steps and preserves read-only steps', () => {
        const tape = makeAgentTape();
        expect(DetectMutatingActionStep(tape.Steps[0]).IsMutating).toBe(false);
        expect(DetectMutatingActionStep(tape.Steps[1]).IsMutating).toBe(false);
        expect(DetectMutatingActionStep(tape.Steps[2]).IsMutating).toBe(true);
    });

    it('fails closed for unclassified Actions, Tool, ClientTool, and Sub-Agent steps (PR-7)', () => {
        const baseStep = makeAgentTape().Steps[1];
        const mk = (StepType: RunTapeStep['StepType'], StepName: string, Input: RunTapeStep['Input'] = {}): RunTapeStep => ({
            ...baseStep,
            StepType,
            StepName,
            Input,
        });

        expect(DetectMutatingActionStep(mk('Actions', 'Add Contact')).IsMutating).toBe(true);
        expect(DetectMutatingActionStep(mk('Actions', 'Upload File')).IsMutating).toBe(true);
        expect(DetectMutatingActionStep(mk('Actions', 'Cancel Order')).IsMutating).toBe(true);
        expect(DetectMutatingActionStep(mk('Actions', 'Set Permissions')).IsMutating).toBe(true);
        expect(DetectMutatingActionStep(mk('Actions', 'Updates CRM')).IsMutating).toBe(true);
        expect(DetectMutatingActionStep(mk('Actions', 'MysteryCustomAction')).IsMutating).toBe(true);
        expect(DetectMutatingActionStep(mk('Tool', 'DeleteRecord')).IsMutating).toBe(true);
        expect(DetectMutatingActionStep(mk('Tool', 'UnclassifiedTool')).IsMutating).toBe(true);
        expect(DetectMutatingActionStep(mk('Sub-Agent', 'Send Email Agent')).IsMutating).toBe(true);
        expect(DetectMutatingActionStep(mk('Sub-Agent', 'Get Summary Agent')).IsMutating).toBe(true);
        expect(DetectMutatingActionStep(mk('ClientTool' as RunTapeStep['StepType'], 'OpenSettings')).IsMutating).toBe(true);

        // Positively identified read-only steps remain allowed.
        expect(DetectMutatingActionStep(mk('Actions', 'ReadCustomerAccount', { method: 'GET' })).IsMutating).toBe(false);
        expect(DetectMutatingActionStep(mk('Tool', 'LookupCustomer', { readOnly: true })).IsMutating).toBe(false);
        expect(DetectMutatingActionStep(mk('Sub-Agent', 'ReadOnlyResearchAgent', { readOnly: true })).IsMutating).toBe(false);
    });

    it('never passes mutating/unclassified steps to Evaluator (PR-7)', async () => {
        const tape = makeAgentTape();
        const evaluator = vi.fn(() => ({ Output: { ok: true }, Success: true }));
        const runner = new DecisionForkRunner();
        const result = await runner.Fork(tape, 3, { modelId: 'model-b' }, { Evaluator: evaluator });
        expect(result.Success).toBe(true);
        expect(evaluator).not.toHaveBeenCalled();
        expect(result.BlockedSteps).toEqual([3]);
    });

    it('forks at step 1 without evaluator, marks override as not_evaluated without fake divergence, and blocks mutating actions (PR-9)', async () => {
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
        expect(result.ForkedTape.Metadata.simulatedOnly).toBe(true);

        const interpreter = new ReplayInterpreter();
        expect(interpreter.VerifyTapeDigest(result.ForkedTape)).toBe(true);

        const step1Event = result.DiffEvents.find((e) => e.StepNumber === 1);
        const step3Event = result.DiffEvents.find((e) => e.StepNumber === 3);
        expect(step1Event?.EventKind).toBe('not_evaluated');
        expect(step1Event?.ChangedFields).toEqual([]);
        expect(step1Event?.ForkedOutput).toEqual(tape.Steps[0].Output);
        expect(result.ForkedTape.Steps[0].Diverged).toBe(false);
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
        expect(result.ForkedTape.Metadata.simulatedOnly).toBe(false);
        expect(result.DiffEvents[0].EventKind).toBe('overridden');
        expect(JSON.stringify(result.ForkedTape.Steps[0].Output)).not.toContain('bob@example.com');
    });

    it('preserves base OutputSummary on unevaluated fork and when the last step is blocked (PR-1)', async () => {
        const twoStepAgentTape = BuildAgentRunTape({
            Run: {
                ID: RUN_ID,
                AgentID: '55555555-5555-4555-8555-555555555555',
                Status: 'Completed',
                Success: true,
                Message: 'done',
                FinalPayload: JSON.stringify({ answer: 'FINAL' }),
            },
            Steps: [
                {
                    ID: '66666666-6666-4666-8666-666666666671',
                    AgentRunID: RUN_ID,
                    StepNumber: 1,
                    StepType: 'Prompt',
                    StepName: 'Plan',
                    Status: 'Completed',
                    Success: true,
                    InputData: JSON.stringify({ q: 'hi' }),
                    OutputData: JSON.stringify({ plan: 'pick' }),
                },
                {
                    ID: '66666666-6666-4666-8666-666666666672',
                    AgentRunID: RUN_ID,
                    StepNumber: 2,
                    StepType: 'Prompt',
                    StepName: 'Decide',
                    Status: 'Completed',
                    Success: true,
                    InputData: JSON.stringify({ plan: 'pick' }),
                    OutputData: JSON.stringify({ raw: 'Pick' }),
                },
            ],
        });
        const runner = new DecisionForkRunner();
        const interpreter = new ReplayInterpreter();

        // 1) Unevaluated fork must NEVER replace OutputSummary with last step output.
        const unevaluated = await runner.Fork(twoStepAgentTape, 2, { modelId: 'model-b' });
        expect(unevaluated.Success).toBe(true);
        expect(unevaluated.ForkedTape.OutputSummary).toEqual({
            finalPayload: { answer: 'FINAL' },
            message: 'done',
            errorMessage: null,
        });
        expect(unevaluated.ForkedTape.SourceDigestSha256).toBe(twoStepAgentTape.SourceDigestSha256);
        expect(interpreter.VerifyTapeDigest(unevaluated.ForkedTape)).toBe(true);

        // 2) Fork whose last step is blocked must NEVER promote the blocked placeholder to OutputSummary.
        const blockedTailTape = makeAgentTape();
        const blockedResult = await runner.Fork(blockedTailTape, 2, { modelId: 'model-b' });
        expect(blockedResult.Success).toBe(true);
        expect(blockedResult.BlockedSteps).toEqual([3]);
        expect(blockedResult.ForkedTape.OutputSummary).toEqual(blockedTailTape.OutputSummary);
        expect(JSON.stringify(blockedResult.ForkedTape.OutputSummary)).not.toContain('"blocked":true');
        expect(interpreter.VerifyTapeDigest(blockedResult.ForkedTape)).toBe(true);

        // 3) Evaluated fork changing the terminal step preserves the agent-run wrapper shape.
        const evaluated = await runner.Fork(
            twoStepAgentTape,
            2,
            { modelId: 'model-b' },
            { Evaluator: () => ({ Output: { raw: 'NewPick' }, Success: true }) },
        );
        expect(evaluated.Success).toBe(true);
        expect(evaluated.ForkedTape.OutputSummary).toEqual({
            finalPayload: { raw: 'NewPick' },
            message: 'done',
            errorMessage: null,
        });
        expect(interpreter.VerifyTapeDigest(evaluated.ForkedTape)).toBe(true);

        // 4) Evaluated fork returning identical terminal output keeps OutputSummary unchanged.
        const unchangedEval = await runner.Fork(
            twoStepAgentTape,
            2,
            { modelId: 'model-b' },
            { Evaluator: () => ({ Output: { raw: 'Pick' }, Success: true }) },
        );
        expect(unchangedEval.Success).toBe(true);
        expect(unchangedEval.ForkedTape.OutputSummary).toEqual(twoStepAgentTape.OutputSummary);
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
            EntityByName: vi.fn(() => undefined),
            RunView: makeSourceBackedRunView(),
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
            EntityByName: vi.fn(() => undefined),
            RunView: makeSourceBackedRunView((params) => {
                if (params.EntityName === 'MJ: Tests') {
                    return {
                        Success: true,
                        Results: [
                            {
                                ID: TEST_TYPE_ID,
                                Status: 'Active',
                                Configuration: JSON.stringify({ idempotencyKey }),
                            },
                        ],
                    };
                }
                return undefined;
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
        expect(applied.Status).toBe('Active');
        expect(applied.Cohort).toBeNull();
        expect(getEntityObject).not.toHaveBeenCalled();
    });

    it('rejects disallowed Configuration keys, unscrubbed Configuration PII, and non-UUID ApprovalRequestId (PR-1)', async () => {
        const tape = makeImportTape();
        const provider = {
            GetEntityObject: vi.fn(),
            EntityByName: vi.fn(() => undefined),
            RunView: makeSourceBackedRunView(),
        } as unknown as IMetadataProvider;

        const service = new TestPromotionService();
        const badConfigRes = await service.ApplyProposal(
            {
                Tape: tape,
                Configuration: {
                    apiKey: 'sk-ant-api03-abcdefghijklmnopqrstuvwxyz123456',
                    tape: { note: 'bob@example.com' },
                    oracles: [{ type: 'llm-judge' }],
                    ReplayScript: {},
                } as Record<string, unknown>,
                ApprovalRequestId: 'not-a-uuid',
            },
            { Provider: provider, ContextUser: user },
        );
        expect(badConfigRes.Applied).toBe(false);
        const codes = new Set(badConfigRes.Issues.map((i) => i.Code));
        expect(codes.has('DISALLOWED_CONFIGURATION_KEY')).toBe(true);
        expect(codes.has('INVALID_APPROVAL_REQUEST_ID')).toBe(true);

        // ValidatePromotionDraft itself also rejects residual PII placed directly in Configuration.
        const dirtyConfigIssues = ValidatePromotionDraft({
            Name: 'Clean test',
            Description: 'Clean desc',
            Status: 'Pending',
            TypeName: 'Recorded Replay',
            Tags: ['clean'],
            InputDefinition: {},
            ExpectedOutcomes: {},
            Configuration: {
                schemaVersion: 1,
                replay: {
                    mode: 'RecordedReplay',
                    sourceEntity: 'Import',
                    sourceRunId: RUN_ID,
                    sourceDigestSha256: tape.SourceDigestSha256,
                },
                sourceAttribution: { origin: 'Manual' },
                trials: { count: 1, maxConcurrency: 1, note: 'bob@example.com' },
            },
            Origin: 'Manual',
            TargetSuiteId: null,
            Cohort: null,
            Weight: null,
            IdempotencyKey: ComputePromotionIdempotencyKey({
                SourceEntity: 'Import',
                SourceRunId: RUN_ID,
                SourceDigestSha256: tape.SourceDigestSha256,
                Origin: 'Manual',
            }),
            SourceDigestSha256: tape.SourceDigestSha256,
            Redaction: {
                ProfileId: 'mj-pii-strict-v2',
                Hits: EmptyRedactionHits(),
                VerifiedClean: true,
                FlsRedactedFields: [],
                RedactedPaths: [],
            },
        });
        expect(dirtyConfigIssues.some((i) => i.Code === 'PII_RESIDUAL_DETECTED' && i.Field === 'Configuration')).toBe(true);
    });

    it('rejects tampered live-run tapes and forged provenance (PR-2)', async () => {
        const tape = makeAgentTape();
        const provider = {
            GetEntityObject: vi.fn(),
            EntityByName: vi.fn(() => undefined),
            RunView: makeSourceBackedRunView(),
        } as unknown as IMetadataProvider;
        const service = new TestPromotionService();

        // 1) Invalid digest (mutated output without updating digest) -> blocking error
        const tampered = structuredClone(tape);
        tampered.Steps[0].Output = { category: 'forged' };
        const badDigestPreview = await service.PreviewPromotion(
            { Tape: tampered },
            { Provider: provider, ContextUser: user },
        );
        expect(badDigestPreview.Valid).toBe(false);
        expect(badDigestPreview.Issues.some((i) => i.Code === 'TAPE_DIGEST_INVALID' && i.Severity === 'error')).toBe(true);

        // 2) Recomputed digest over forged input -> rejected against authoritative DB run
        const forgedTape: RunTape = {
            ...tape,
            InputSummary: { forged: true },
            SourceDigestSha256: ComputeTapeDigest(
                tape.SourceEntity,
                tape.SourceRunId,
                tape.RedactionProfileId,
                { forged: true },
                tape.OutputSummary,
                tape.Steps,
            ),
        };
        expect(forgedTape.SourceDigestSha256).not.toBe(tape.SourceDigestSha256);
        const forgedPreview = await service.PreviewPromotion(
            { Tape: forgedTape },
            { Provider: provider, ContextUser: user },
        );
        expect(forgedPreview.Valid).toBe(false);
        expect(forgedPreview.Issues.some((i) => i.Code === 'TAPE_PROVENANCE_MISMATCH' && i.Severity === 'error')).toBe(true);

        // 3) Live-run tape referencing nonexistent/inaccessible DB run -> rejected
        const missingProvider = {
            GetEntityObject: vi.fn(),
            EntityByName: vi.fn(() => undefined),
            RunView: vi.fn().mockResolvedValue({ Success: true, Results: [] }),
        } as unknown as IMetadataProvider;
        const missingPreview = await service.PreviewPromotion(
            { Tape: tape },
            { Provider: missingProvider, ContextUser: user },
        );
        expect(missingPreview.Valid).toBe(false);
        expect(missingPreview.Issues.some((i) => i.Code === 'SOURCE_NOT_FOUND' && i.Severity === 'error')).toBe(true);
    });

    it('links an existing duplicate test to a newly requested suite and returns persisted Cohort/Status (PR-3)', async () => {
        const tape = makeAgentTape();
        const savedLinks: Array<Record<string, unknown>> = [];
        const suiteTestId = '77777777-7777-4777-8777-777777777777';
        const getEntityObject = vi.fn().mockImplementation(async (entityName: string) => {
            expect(entityName).toBe('MJ: Test Suite Tests');
            const obj: Record<string, unknown> = {
                ID: suiteTestId,
                NewRecord: () => undefined,
                Save: async () => {
                    savedLinks.push({ ...obj });
                    return true;
                },
            };
            return obj;
        });
        const provider = {
            GetEntityObject: getEntityObject,
            EntityByName: vi.fn(() => undefined),
            RunView: makeSourceBackedRunView((params) => {
                if (params.EntityName === 'MJ: Tests') {
                    return {
                        Success: true,
                        Results: [
                            {
                                ID: TEST_TYPE_ID,
                                Status: 'Pending',
                                Configuration: JSON.stringify({
                                    replay: { sourceDigestSha256: tape.SourceDigestSha256 },
                                }),
                            },
                        ],
                    };
                }
                if (params.EntityName === 'MJ: Test Suite Tests') {
                    return { Success: true, Results: [] };
                }
                return undefined;
            }),
        } as unknown as IMetadataProvider;

        const service = new TestPromotionService();
        const result = await service.ApplyProposal(
            {
                Tape: tape,
                Origin: 'Manual',
                Status: 'Active',
                TargetSuiteId: SUITE_ID,
                Cohort: 'HeldOut',
            },
            { Provider: provider, ContextUser: user },
        );

        expect(result.Applied).toBe(true);
        expect(result.IsDuplicate).toBe(true);
        expect(result.TestId).toBe(TEST_TYPE_ID);
        expect(result.SuiteTestId).toBe(suiteTestId);
        expect(result.Cohort).toBe('HeldOut');
        expect(result.Status).toBe('Pending'); // real persisted test status, not requested 'Active'
        expect(savedLinks).toHaveLength(1);
        expect(savedLinks[0].TestID).toBe(TEST_TYPE_ID);
        expect(savedLinks[0].SuiteID).toBe(SUITE_ID);
    });

    it('rejects ForkAtStep without a forked tape and round-trips promoted fork tape through RecordedReplayDriver (PR-4)', async () => {
        const tape = makeAgentTape();
        const savedTests: Array<{ ID: string; Configuration: string; InputDefinition: string; ExpectedOutcomes: string; Status: string }> = [];

        const provider = {
            GetEntityObject: vi.fn().mockImplementation(async (entityName: string) => {
                if (entityName === 'MJ: Tests') {
                    const obj: Record<string, unknown> = {
                        ID: '',
                        Configuration: '',
                        InputDefinition: '',
                        ExpectedOutcomes: '',
                        Status: '',
                        NewRecord: () => undefined,
                        Save: async () => {
                            savedTests.push({
                                ID: String(obj.ID),
                                Configuration: String(obj.Configuration),
                                InputDefinition: String(obj.InputDefinition),
                                ExpectedOutcomes: String(obj.ExpectedOutcomes),
                                Status: String(obj.Status),
                            });
                            return true;
                        },
                    };
                    return obj;
                }
                throw new Error(`Unexpected entity ${entityName}`);
            }),
            EntityByName: vi.fn(() => undefined),
            RunView: makeSourceBackedRunView(),
        } as unknown as IMetadataProvider;

        const service = new TestPromotionService();

        // ForkAtStep on a non-fork promotion must be rejected rather than emitting 'DecisionFork'.
        const rejectedForkStep = await service.PreviewPromotion(
            { SourceEntity: 'MJ: AI Agent Runs', SourceRunId: RUN_ID, ForkAtStep: 2 },
            { Provider: provider, ContextUser: user },
        );
        expect(rejectedForkStep.Valid).toBe(false);
        expect(rejectedForkStep.Issues.some((i) => i.Code === 'FORK_MODE_UNSUPPORTED')).toBe(true);

        // Produce a fork tape and promote it end-to-end.
        const forkResult = await new DecisionForkRunner().Fork(tape, 1, { modelId: 'candidate-model' });
        expect(forkResult.Success).toBe(true);

        const promoted = await service.ApplyProposal(
            { Tape: forkResult.ForkedTape, Origin: 'Manual' },
            { Provider: provider, ContextUser: user },
        );
        expect(promoted.Applied).toBe(true);
        expect(savedTests).toHaveLength(1);

        const persistedConfig = JSON.parse(savedTests[0].Configuration) as Record<string, unknown>;
        expect((persistedConfig.replay as { mode: string; sourceEntity: string }).mode).toBe('RecordedReplay');
        expect((persistedConfig.replay as { mode: string; sourceEntity: string }).sourceEntity).toBe('Import');
        expect(persistedConfig.tape).toBeDefined();

        // Round-trip the persisted test straight through RecordedReplayDriver.
        const driver = new RecordedReplayDriver();
        driver.Provider = provider;
        const mockTest = {
            ID: savedTests[0].ID,
            Name: 'Promoted Fork Round-Trip',
            Configuration: savedTests[0].Configuration,
            InputDefinition: savedTests[0].InputDefinition,
            ExpectedOutcomes: savedTests[0].ExpectedOutcomes,
            Status: savedTests[0].Status,
        } as unknown as MJTestEntity;

        const validation = await driver.Validate(mockTest);
        expect(validation.valid).toBe(true);

        const execResult = await driver.Execute({
            test: mockTest,
            testRun: { ID: '88888888-8888-4888-8888-888888888888' },
            contextUser: user,
            oracleRegistry: new Map(),
            options: {},
        } as unknown as DriverExecutionContext);

        expect(execResult.status).toBe('Passed');
        expect((execResult.actualOutput as { digestVerified: boolean; externalSideEffectsCount: number }).digestVerified).toBe(true);
        expect((execResult.actualOutput as { digestVerified: boolean; externalSideEffectsCount: number }).externalSideEffectsCount).toBe(0);
    });

    it('reports exact non-inflated redaction hit counts for a single email (PR-6)', async () => {
        const cleanImportTape = BuildAgentRunTape({
            Run: {
                ID: RUN_ID,
                Status: 'Completed',
                Success: true,
                Message: 'clean',
                FinalPayload: JSON.stringify({ ok: true }),
            },
            Steps: [
                {
                    ID: '66666666-6666-4666-8666-666666666669',
                    StepNumber: 1,
                    StepType: 'Prompt',
                    StepName: 'Clean Step',
                    Status: 'Completed',
                    Success: true,
                    InputData: JSON.stringify({ text: 'hello' }),
                    OutputData: JSON.stringify({ text: 'world' }),
                },
            ],
        });
        const importTape: RunTape = {
            ...cleanImportTape,
            SourceEntity: 'Import',
            SourceDigestSha256: ComputeTapeDigest(
                'Import',
                cleanImportTape.SourceRunId,
                cleanImportTape.RedactionProfileId,
                cleanImportTape.InputSummary,
                cleanImportTape.OutputSummary,
                cleanImportTape.Steps,
            ),
        };
        const provider = {
            GetEntityObject: vi.fn(),
            EntityByName: vi.fn(() => undefined),
            RunView: makeSourceBackedRunView(),
        } as unknown as IMetadataProvider;

        const service = new TestPromotionService();
        const preview = await service.PreviewPromotion(
            {
                Tape: importTape,
                Name: 'Only one bob@example.com email here',
                Description: 'Clean description',
                Tags: ['exact-count'],
                InputDefinition: { note: 'no pii' },
                ExpectedOutcomes: { ok: true },
            },
            { Provider: provider, ContextUser: user },
        );
        expect(preview.RedactionSummary?.Hits.Emails).toBe(1);
        expect(preview.RedactionSummary?.Hits.Total).toBe(1);

        // Also check RescrubRunTape directly on a tape with one new email in one step.
        const dirtyTape: RunTape = {
            ...importTape,
            Steps: [
                {
                    ...importTape.Steps[0],
                    Input: { contact: 'carol@example.com' },
                },
            ],
        };
        const rescrubbed = RescrubRunTape(dirtyTape);
        expect(rescrubbed.Hits.Emails).toBe(1);
        expect(rescrubbed.Hits.Total).toBe(1);
    });

    it('serializes concurrent ApplyProposal calls with deterministic test ID across different target suites (PR-6, PR-8)', async () => {
        const suiteA = '22222222-2222-4222-8222-222222222221';
        const suiteB = '22222222-2222-4222-8222-222222222222';
        const tape = makeImportTape();
        const storedTests = new Map<string, { ID: string; Status: string; Configuration: string }>();
        const storedLinks: Array<{ ID: string; SuiteID: string; TestID: string; Status: string; Configuration: string }> = [];
        const expectedId = DeriveDeterministicPromotionTestId(tape.SourceDigestSha256);

        const provider = {
            GetEntityObject: vi.fn().mockImplementation(async (entityName: string) => {
                if (entityName === 'MJ: Tests') {
                    const obj: Record<string, unknown> = {
                        ID: '',
                        Status: '',
                        Configuration: '',
                        NewRecord: () => undefined,
                        Save: async () => {
                            await new Promise((r) => setTimeout(r, 10));
                            const id = String(obj.ID);
                            if (storedTests.has(id)) {
                                return false;
                            }
                            storedTests.set(id, {
                                ID: id,
                                Status: String(obj.Status),
                                Configuration: String(obj.Configuration),
                            });
                            return true;
                        },
                    };
                    return obj;
                }
                if (entityName === 'MJ: Test Suite Tests') {
                    const obj: Record<string, unknown> = {
                        ID: `77777777-7777-4777-8777-77777777777${storedLinks.length + 1}`,
                        SuiteID: '',
                        TestID: '',
                        Status: '',
                        Configuration: '',
                        NewRecord: () => undefined,
                        Save: async () => {
                            storedLinks.push({
                                ID: String(obj.ID),
                                SuiteID: String(obj.SuiteID),
                                TestID: String(obj.TestID),
                                Status: String(obj.Status),
                                Configuration: String(obj.Configuration),
                            });
                            return true;
                        },
                    };
                    return obj;
                }
                throw new Error(`Unexpected entity ${entityName}`);
            }),
            EntityByName: vi.fn(() => undefined),
            RunView: makeSourceBackedRunView((params) => {
                if (params.EntityName === 'MJ: Tests') {
                    return { Success: true, Results: Array.from(storedTests.values()) };
                }
                if (params.EntityName === 'MJ: Test Suite Tests') {
                    const matched = params.ExtraFilter
                        ? storedLinks.filter((l) => params.ExtraFilter!.includes(l.SuiteID))
                        : storedLinks;
                    return { Success: true, Results: matched };
                }
                return undefined;
            }),
        } as unknown as IMetadataProvider;

        const service = new TestPromotionService();
        const [first, second] = await Promise.all([
            service.ApplyProposal(
                { Tape: tape, Origin: 'Manual', TargetSuiteId: suiteA, Cohort: 'Active' },
                { Provider: provider, ContextUser: user },
            ),
            service.ApplyProposal(
                { Tape: tape, Origin: 'CanaryLoss', TargetSuiteId: suiteB, Cohort: 'HeldOut' },
                { Provider: provider, ContextUser: user },
            ),
        ]);

        expect(storedTests.size).toBe(1);
        expect(storedTests.has(expectedId)).toBe(true);
        expect(first.TestId).toBe(expectedId);
        expect(second.TestId).toBe(expectedId);
        expect([first.IsDuplicate, second.IsDuplicate].sort()).toEqual([false, true]);
        expect(storedLinks.map((l) => l.SuiteID).sort()).toEqual([suiteA, suiteB]);
    });

    it('rejects forged live-source DecisionFork tapes whose prefix or suffix diverges from server reconstruction (PR-2)', async () => {
        const tape = makeAgentTape();
        const realFork = await new DecisionForkRunner().Fork(tape, 2, { modelId: 'model-b' });
        expect(realFork.Success).toBe(true);

        // Recompute real per-step and tape digests so VerifyTapeDigest passes while provenance fails.
        const rebuilt = BuildAgentRunTape({
            Run: AGENT_RUN_ROW,
            Steps: [
                { ...AGENT_STEP_ROWS[0], OutputData: JSON.stringify({ category: 'forged-prefix' }) },
                AGENT_STEP_ROWS[1],
                AGENT_STEP_ROWS[2],
            ],
        });
        const spoofedFork: RunTape = {
            ...rebuilt,
            Fidelity: 'DecisionFork',
            ModelId: 'model-b',
            Metadata: {
                ...realFork.ForkedTape.Metadata,
                baseDigestSha256: tape.SourceDigestSha256,
            },
        };

        const provider = {
            GetEntityObject: vi.fn(),
            EntityByName: vi.fn(() => undefined),
            RunView: makeSourceBackedRunView(),
        } as unknown as IMetadataProvider;

        const preview = await new TestPromotionService().PreviewPromotion(
            { Tape: spoofedFork },
            { Provider: provider, ContextUser: user },
        );
        expect(preview.Valid).toBe(false);
        expect(preview.Issues.some((i) => i.Code === 'TAPE_PROVENANCE_MISMATCH')).toBe(true);
    });

    it('maps suite membership Status strictly: Pending->Skip, Active->Active, Disabled->Disabled (PR-3)', async () => {
        const tape = makeImportTape();
        const savedLinks: Array<{ Status: string }> = [];
        const provider = {
            GetEntityObject: vi.fn().mockImplementation(async (entityName: string) => {
                if (entityName === 'MJ: Tests') {
                    const obj: Record<string, unknown> = {
                        ID: '',
                        NewRecord: () => undefined,
                        Save: async () => true,
                    };
                    return obj;
                }
                if (entityName === 'MJ: Test Suite Tests') {
                    const obj: Record<string, unknown> = {
                        ID: `77777777-7777-4777-8777-77777777778${savedLinks.length}`,
                        Status: '',
                        NewRecord: () => undefined,
                        Save: async () => {
                            savedLinks.push({ Status: String(obj.Status) });
                            return true;
                        },
                    };
                    return obj;
                }
                throw new Error(`Unexpected entity ${entityName}`);
            }),
            EntityByName: vi.fn(() => undefined),
            RunView: makeSourceBackedRunView(),
        } as unknown as IMetadataProvider;

        const service = new TestPromotionService();
        for (const status of ['Pending', 'Active', 'Disabled'] as const) {
            const res = await service.ApplyProposal(
                {
                    Tape: tape,
                    Status: status,
                    TargetSuiteId: SUITE_ID,
                    AllowDuplicate: true,
                },
                { Provider: provider, ContextUser: user },
            );
            expect(res.Applied).toBe(true);
        }
        expect(savedLinks.map((l) => l.Status)).toEqual(['Skip', 'Active', 'Disabled']);
    });

    it('tags agent-run forks as agent-run, prompt-run forks as prompt-run, and imports as import (PR-7)', async () => {
        const provider = {
            GetEntityObject: vi.fn(),
            EntityByName: vi.fn(() => undefined),
            RunView: makeSourceBackedRunView(),
        } as unknown as IMetadataProvider;
        const service = new TestPromotionService();

        const agentFork = await new DecisionForkRunner().Fork(makeAgentTape(), 1, { modelId: 'm2' });
        const agentPreview = await service.PreviewPromotion(
            { Tape: agentFork.ForkedTape },
            { Provider: provider, ContextUser: user },
        );
        expect(agentPreview.Draft?.Tags).toContain('agent-run');
        expect(agentPreview.Draft?.Tags).not.toContain('prompt-run');

        const promptImport: RunTape = {
            ...makeImportTape(),
            Metadata: { baseSourceEntity: 'MJ: AI Prompt Runs' },
        };
        const promptPreview = await service.PreviewPromotion(
            { Tape: promptImport },
            { Provider: provider, ContextUser: user },
        );
        expect(promptPreview.Draft?.Tags).toContain('prompt-run');

        const trueImportPreview = await service.PreviewPromotion(
            { Tape: makeImportTape() },
            { Provider: provider, ContextUser: user },
        );
        expect(trueImportPreview.Draft?.Tags).toContain('import');
        expect(trueImportPreview.Draft?.Tags).not.toContain('prompt-run');
    });

    it('rejects truncated Import tapes so broken snapshots cannot be promoted (PR-8)', async () => {
        const full = makeImportTape();
        const retained = full.Steps.slice(0, 1);
        const omittedDigest = full.Steps[1].StepDigestSha256;
        const omittedDigest2 = full.Steps[2].StepDigestSha256;
        const truncated: RunTape = {
            ...full,
            Steps: retained,
            SourceDigestSha256: ComputeTapeDigestWithStepDigests(
                'Import',
                full.SourceRunId,
                full.RedactionProfileId,
                full.InputSummary,
                full.OutputSummary,
                [retained[0].StepDigestSha256, omittedDigest, omittedDigest2],
            ),
            Metadata: {
                truncated: true,
                totalStepCount: 3,
                omittedStepDigests: [omittedDigest, omittedDigest2],
            },
        };
        expect(new ReplayInterpreter().VerifyTapeDigest(truncated)).toBe(true);

        const provider = {
            GetEntityObject: vi.fn(),
            EntityByName: vi.fn(() => undefined),
            RunView: makeSourceBackedRunView(),
        } as unknown as IMetadataProvider;
        const preview = await new TestPromotionService().PreviewPromotion(
            { Tape: truncated },
            { Provider: provider, ContextUser: user },
        );
        expect(preview.Valid).toBe(false);
        expect(preview.Issues.some((i) => i.Code === 'TRUNCATED_TAPE_UNSUPPORTED')).toBe(true);
    });

    it('rejects non-replay TypeName overrides (PR-9)', async () => {
        const provider = {
            GetEntityObject: vi.fn(),
            EntityByName: vi.fn(() => undefined),
            RunView: makeSourceBackedRunView(),
        } as unknown as IMetadataProvider;
        const preview = await new TestPromotionService().PreviewPromotion(
            { Tape: makeImportTape(), TypeName: 'Agent Eval' },
            { Provider: provider, ContextUser: user },
        );
        expect(preview.Valid).toBe(false);
        expect(preview.Issues.some((i) => i.Code === 'INVALID_TYPE')).toBe(true);
    });
});
