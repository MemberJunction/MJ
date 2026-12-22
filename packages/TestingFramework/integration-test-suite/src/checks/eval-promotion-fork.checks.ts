/**
 * eval-promotion-fork.checks.ts — the 'eval-promotion-fork' deterministic server bundle (IT246).
 *
 * Exercises Contract A Slice A-S2 end-to-end against the real database & Remote Operations:
 *  - EPF1: `Testing.PreviewPromotion` is 100% write-free, scrubs PII, and produces a valid draft.
 *  - EPF2: Strict promotion schema validator rejects dirty PII, malformed JSON, invalid cohort/origin,
 *          and missing digests while canonicalizing idempotency keys.
 *  - EPF3: `Testing.ApplyProposal` persists a draft `MJ: Tests` + `MJ: Test Suite Tests` (`HeldOut`),
 *          enforces duplicate idempotency on repeat calls, and cleans up in teardown.
 *  - EPF4: `Testing.ForkDecision` forks a recorded Run Tape at step K with `swappedOverrides`,
 *          blocks mutating actions with zero side effects, and recomputes valid SHA-256 digests.
 *  - EPF5: Fail-closed authorization (`DisallowMagicLinkScope`, `GetScopeResourceIds`, minimal
 *          `AuthorizedWriteEntities`, and `FORBIDDEN` on missing permissions).
 */
import { randomUUID } from 'node:crypto';
import { CompositeKey, RunView, UserInfo } from '@memberjunction/core';
import type {
    MJTestEntity,
    MJTestSuiteEntity,
    MJTestSuiteTestEntity,
} from '@memberjunction/core-entities';
import { EscapeSQLString } from '@memberjunction/global';
import {
    BuildAgentRunTape,
    ComputePromotionIdempotencyKey,
    ComputeTapeDigest,
    EmptyRedactionHits,
    LoadTestingApplyProposalOperation,
    LoadTestingForkDecisionOperation,
    LoadTestingPreviewPromotionOperation,
    ReplayInterpreter,
    TestingApplyProposalServerOperation,
    TestingForkDecisionServerOperation,
    TestingPreviewPromotionServerOperation,
    ValidatePromotionDraft,
} from '@memberjunction/testing-engine';
import {
    TESTING_APPLY_PROPOSAL_WRITE_ENTITIES,
    type RunTape,
} from '@memberjunction/testing-engine-base';
import { Assert, AssertEqual, IntegrationCheckRegistry } from '@memberjunction/testing-integration';
import type { IntegrationCheckContext, NamedCheck } from '@memberjunction/testing-integration';

LoadTestingPreviewPromotionOperation();
LoadTestingApplyProposalOperation();
LoadTestingForkDecisionOperation();

const BUNDLE = 'eval-promotion-fork';

function makeFixtureTape(runId: string): RunTape {
    const built = BuildAgentRunTape({
        Run: {
            ID: runId,
            AgentID: randomUUID(),
            Status: 'Failed',
            Success: false,
            Message: 'User alice@example.com triggered refund with token sk-ant-api03-abcdefghijklmnopqrstuvwxyz123456',
            FinalPayload: JSON.stringify({ error: 'wrong routing' }),
            TotalCost: 0.03,
            TotalTokensUsed: 420,
        },
        Steps: [
            {
                ID: randomUUID(),
                StepNumber: 1,
                StepType: 'Prompt',
                StepName: 'Classify Request',
                Status: 'Completed',
                Success: true,
                InputData: JSON.stringify({ email: 'alice@example.com' }),
                OutputData: JSON.stringify({ intent: 'billing' }),
            },
            {
                ID: randomUUID(),
                StepNumber: 2,
                StepType: 'Actions',
                StepName: 'RefundCustomerOrder',
                Status: 'Completed',
                Success: true,
                InputData: JSON.stringify({ orderId: 'ORD-42' }),
                OutputData: JSON.stringify({ refunded: true }),
            },
        ],
    });
    // Mark synthetic fixture tape explicitly as 'Import' so it does not claim a nonexistent DB run.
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

async function deleteEntityById(
    ctx: IntegrationCheckContext,
    entityName: 'MJ: Test Suite Tests' | 'MJ: Tests' | 'MJ: Test Suites',
    id: string,
): Promise<void> {
    const entity = await ctx.Provider.GetEntityObject<MJTestEntity | MJTestSuiteEntity | MJTestSuiteTestEntity>(
        entityName,
        ctx.User,
    );
    const loaded = await entity.InnerLoad(CompositeKey.FromID(id));
    if (loaded) {
        await entity.Delete();
    }
}

export const EvalPromotionForkChecks: NamedCheck[] = [
    {
        Id: `${BUNDLE}.EPF1`,
        Name: 'Testing.PreviewPromotion is write-free and scrubs PII',
        RequiresMutation: false,
        Fn: async (ctx: IntegrationCheckContext) => {
            const runId = randomUUID();
            const tape = makeFixtureTape(runId);
            const op = new TestingPreviewPromotionServerOperation();
            const res = await op.ExecuteServer(
                {
                    Tape: tape,
                    Origin: 'CanaryLoss',
                    Name: 'IT246 Canary Leak ssn 123-45-6789',
                    InputDefinition: { email: 'secret@example.com' },
                },
                { provider: ctx.Provider, user: ctx.User, emitProgress: () => undefined },
            );

            Assert(res.Success && Boolean(res.Output), `PreviewPromotion failed: ${res.ErrorMessage ?? res.ResultCode}`);
            AssertEqual(res.Output!.WritesPerformed, 0, 'PreviewPromotion must perform zero writes');
            Assert(res.Output!.Valid, `Expected valid preview, got issues: ${JSON.stringify(res.Output!.Issues)}`);
            Assert(res.Output!.RedactionSummary?.VerifiedClean === true, 'Expected VerifiedClean=true');
            Assert(!res.Output!.Draft!.Name.includes('123-45-6789'), 'SSN must be scrubbed from draft Name');
            Assert(!JSON.stringify(res.Output!.Draft!.InputDefinition).includes('secret@example.com'), 'Email must be scrubbed from InputDefinition');
            AssertEqual(res.Output!.Draft!.SourceAttribution.origin, 'CanaryLoss', 'Origin attribution must be preserved');

            const rv = RunView.FromMetadataProvider(ctx.Provider);
            const check = await rv.RunView<{ ID: string }>({
                EntityName: 'MJ: Tests',
                Fields: ['ID'],
                ExtraFilter: `Configuration LIKE '%${EscapeSQLString(res.Output!.Draft!.IdempotencyKey)}%'`,
                ResultType: 'simple',
            }, ctx.User);
            Assert(check.Success, `RunView check failed: ${check.ErrorMessage}`);
            AssertEqual(check.Results.length, 0, 'PreviewPromotion must not insert any MJ: Tests rows');
        },
    },
    {
        Id: `${BUNDLE}.EPF2`,
        Name: 'Promotion schema validator rejects invalid drafts and normalizes idempotency keys',
        RequiresMutation: false,
        Fn: async () => {
            const runId = randomUUID();
            const digest = `sha256:${'a'.repeat(64)}`;
            const issues = ValidatePromotionDraft({
                Name: '',
                Description: 'bad draft',
                Status: 'BadStatus' as 'Pending',
                TypeName: 'Recorded Replay',
                Tags: ['it246'],
                InputDefinition: { raw: 'bad@example.com' },
                ExpectedOutcomes: {},
                Configuration: {
                    schemaVersion: 1,
                    replay: {
                        mode: 'RecordedReplay',
                        sourceEntity: 'MJ: AI Agent Runs',
                        sourceRunId: runId,
                        sourceDigestSha256: 'bad-digest',
                    },
                    sourceAttribution: { origin: 'Unknown' as 'Manual' },
                },
                Origin: 'Unknown' as 'Manual',
                TargetSuiteId: 'not-a-uuid',
                Cohort: 'Invalid' as 'Active',
                Weight: 0,
                IdempotencyKey: 'bad',
                SourceDigestSha256: digest,
                Redaction: {
                    ProfileId: 'mj-pii-strict-v2',
                    Hits: EmptyRedactionHits(),
                    VerifiedClean: false,
                    FlsRedactedFields: [],
                    RedactedPaths: [],
                },
            });
            const codes = new Set(issues.map((i) => i.Code));
            Assert(codes.has('MISSING_NAME'), 'Expected MISSING_NAME');
            Assert(codes.has('INVALID_COHORT'), 'Expected INVALID_COHORT');
            Assert(codes.has('INVALID_ORIGIN'), 'Expected INVALID_ORIGIN');
            Assert(codes.has('INVALID_SOURCE_DIGEST'), 'Expected INVALID_SOURCE_DIGEST');
            Assert(codes.has('PII_VERIFICATION_FAILED'), 'Expected PII_VERIFICATION_FAILED');
            Assert(codes.has('PII_RESIDUAL_DETECTED'), 'Expected PII_RESIDUAL_DETECTED');

            const kUpper = ComputePromotionIdempotencyKey({
                SourceEntity: 'MJ: AI Agent Runs',
                SourceRunId: runId.toUpperCase(),
                SourceDigestSha256: digest,
                Origin: 'Manual',
            });
            const kLower = ComputePromotionIdempotencyKey({
                SourceEntity: 'MJ: AI Agent Runs',
                SourceRunId: runId.toLowerCase(),
                SourceDigestSha256: digest,
                Origin: 'Manual',
            });
            AssertEqual(kUpper, kLower, 'Idempotency key must be UUID-case insensitive');
        },
    },
    {
        Id: `${BUNDLE}.EPF3`,
        Name: 'Testing.ApplyProposal persists draft test + HeldOut suite link with idempotency',
        RequiresMutation: true,
        Fn: async (ctx: IntegrationCheckContext) => {
            const suffix = randomUUID().slice(0, 8);
            const runId = randomUUID();
            const tape = makeFixtureTape(runId);
            const applyOp = new TestingApplyProposalServerOperation();

            let createdSuiteId: string | null = null;
            let createdTestId: string | null = null;
            let createdSuiteTestId: string | null = null;
            try {
                const suite = await ctx.Provider.GetEntityObject<MJTestSuiteEntity>('MJ: Test Suites', ctx.User);
                suite.NewRecord();
                suite.Name = `IT246 Promotion Suite ${suffix}`;
                suite.Status = 'Active';
                Assert(await suite.Save(), `Failed to create fixture suite: ${suite.LatestResult?.CompleteMessage}`);
                createdSuiteId = suite.ID;

                const first = await applyOp.ExecuteServer(
                    {
                        Tape: tape,
                        Origin: 'Manual',
                        Name: `IT246 Promoted Test ${suffix}`,
                        TargetSuiteId: createdSuiteId,
                        Cohort: 'HeldOut',
                        Weight: 2,
                        IsGate: true,
                    },
                    { provider: ctx.Provider, user: ctx.User, emitProgress: () => undefined },
                );
                Assert(first.Success && Boolean(first.Output?.Applied), `First ApplyProposal failed: ${first.ErrorMessage ?? first.ResultCode}`);
                Assert(!first.Output!.IsDuplicate, 'First apply must not be marked duplicate');
                createdTestId = first.Output!.TestId;
                createdSuiteTestId = first.Output!.SuiteTestId;
                Assert(Boolean(createdTestId && createdSuiteTestId), 'Expected persisted TestId and SuiteTestId');
                AssertEqual(first.Output!.Cohort, 'HeldOut', 'Expected HeldOut cohort');

                const second = await applyOp.ExecuteServer(
                    {
                        Tape: tape,
                        Origin: 'Manual',
                        Name: `IT246 Promoted Test ${suffix}`,
                        TargetSuiteId: createdSuiteId,
                        Cohort: 'HeldOut',
                    },
                    { provider: ctx.Provider, user: ctx.User, emitProgress: () => undefined },
                );
                Assert(second.Success && Boolean(second.Output?.IsDuplicate), 'Second identical ApplyProposal must detect duplicate');
                AssertEqual(second.Output!.TestId, createdTestId, 'Duplicate apply must return existing TestId');
            } finally {
                if (createdSuiteTestId) {
                    await deleteEntityById(ctx, 'MJ: Test Suite Tests', createdSuiteTestId);
                }
                if (createdTestId) {
                    await deleteEntityById(ctx, 'MJ: Tests', createdTestId);
                }
                if (createdSuiteId) {
                    await deleteEntityById(ctx, 'MJ: Test Suites', createdSuiteId);
                }
            }
        },
    },
    {
        Id: `${BUNDLE}.EPF4`,
        Name: 'Testing.ForkDecision blocks mutating actions with zero side effects and valid digest',
        RequiresMutation: false,
        Fn: async (ctx: IntegrationCheckContext) => {
            const tape = makeFixtureTape(randomUUID());
            const forkOp = new TestingForkDecisionServerOperation();
            const res = await forkOp.ExecuteServer(
                {
                    Tape: tape,
                    ForkedFromStep: 1,
                    SwappedOverrides: { modelId: 'candidate-model', policyId: 'strict-policy' },
                },
                { provider: ctx.Provider, user: ctx.User, emitProgress: () => undefined },
            );

            Assert(res.Success && Boolean(res.Output), `ForkDecision failed: ${res.ErrorMessage ?? res.ResultCode}`);
            AssertEqual(res.Output!.LiveMutatingActionsInvoked, 0, 'Must invoke zero live mutating actions');
            AssertEqual(res.Output!.ExternalSideEffectsCount, 0, 'Must cause zero external side effects');
            AssertEqual(res.Output!.BlockedMutatingActionsCount, 1, 'Expected RefundCustomerOrder to be blocked');
            Assert(res.Output!.DiffEvents.some((e) => e.EventKind === 'not_evaluated' && e.StepNumber === 1), 'Expected not_evaluated step 1 event when no evaluator runs');
            Assert(res.Output!.DiffEvents.some((e) => e.EventKind === 'blocked_side_effect' && e.StepNumber === 2), 'Expected blocked_side_effect step 2 event');
            Assert(new ReplayInterpreter().VerifyTapeDigest(res.Output!.ForkedTape), 'Forked tape SHA-256 digest must verify');
        },
    },
    {
        Id: `${BUNDLE}.EPF5`,
        Name: 'All promotion and fork operations enforce fail-closed authorization',
        RequiresMutation: false,
        Fn: async (ctx: IntegrationCheckContext) => {
            const previewOp = new TestingPreviewPromotionServerOperation();
            const applyOp = new TestingApplyProposalServerOperation();
            const forkOp = new TestingForkDecisionServerOperation();

            Assert(previewOp.DisallowMagicLinkScope, 'PreviewPromotion must disallow magic link');
            Assert(applyOp.DisallowMagicLinkScope, 'ApplyProposal must disallow magic link');
            Assert(forkOp.DisallowMagicLinkScope, 'ForkDecision must disallow magic link');
            AssertEqual(previewOp.AuthorizedWriteEntities.length, 0, 'PreviewPromotion must have empty AuthorizedWriteEntities');
            AssertEqual(forkOp.AuthorizedWriteEntities.length, 0, 'ForkDecision must have empty AuthorizedWriteEntities');
            AssertEqual(applyOp.AuthorizedWriteEntities.join(','), TESTING_APPLY_PROPOSAL_WRITE_ENTITIES.join(','), 'ApplyProposal must declare minimal AuthorizedWriteEntities');
            AssertEqual(previewOp.GetScopeResourceIds({ SourceRunId: 'not-a-uuid' }).length, 0, 'Invalid UUID must yield [] scope IDs');

            const magicUser = new UserInfo(ctx.Provider, {
                ID: ctx.User.ID,
                Name: ctx.User.Name,
                Email: ctx.User.Email,
                FirstName: ctx.User.FirstName,
                LastName: ctx.User.LastName,
                Type: 'User',
                IsActive: true,
                UserRoles: [],
                IsMagicLinkAnonymous: true,
            });
            const denied = await applyOp.ExecuteServer(
                { SourceEntity: 'MJ: AI Agent Runs', SourceRunId: randomUUID() },
                { provider: ctx.Provider, user: magicUser, emitProgress: () => undefined },
            );
            Assert(!denied.Success && denied.ResultCode === 'FORBIDDEN', `Expected FORBIDDEN for magic-link caller, got ${denied.ResultCode}`);
        },
    },
];

for (const check of EvalPromotionForkChecks) {
    IntegrationCheckRegistry.Instance.Register(check);
}
