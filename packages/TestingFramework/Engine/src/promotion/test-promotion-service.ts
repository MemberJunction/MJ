/**
 * @fileoverview Strictly manual `TestPromotionService` promoting failing runs / Run Tapes
 * (including canary losing runs and manual recorded runs) into draft/saved `MJ: Tests` records
 * with optional `MJ: Test Suite Tests` membership & cohort assignment.
 *
 * Invariants:
 * 1. `PreviewPromotion` is 100% write-free (`WritesPerformed: 0`).
 * 2. `ApplyProposal` ALWAYS re-runs full scrubbing, digest verification, and schema validation
 *    on the server — never trusting a client-supplied preview.
 * 3. PII scrubbing reuses A-S1's `PIIScrubber` and `VerifyRunTapeClean` unconditionally.
 * 4. Duplicate/idempotency protection prevents silent duplicate test creation.
 * 5. Persistence executes atomically inside `RunInEntityTransaction(provider, ...)`.
 *
 * @module @memberjunction/testing-engine
 */

import {
    type IEntityDataProvider,
    type IMetadataProvider,
    RunInEntityTransaction,
    RunView,
    type UserInfo,
} from '@memberjunction/core';
import type {
    MJTestEntity,
    MJTestEntity_ITestConfiguration,
    MJTestSuiteTestEntity,
    MJTestSuiteTestEntity_ITestRunConfiguration,
    MJTestSuiteTestEntity_ITestSuiteTestConfiguration,
    MJTestTypeEntity,
} from '@memberjunction/core-entities';
import { EscapeSQLString, IsValidUUID } from '@memberjunction/global';
import type {
    PromotionApplyResult,
    PromotionAuditMetadata,
    PromotionCohort,
    PromotionOrigin,
    PromotionPreviewResult,
    PromotionProposalDraft,
    PromotionRedactionSummary,
    PromotionRequest,
    PromotionSchemaValidationIssue,
    PromotionTestStatus,
    RunTape,
    RunTapeValue,
} from '@memberjunction/testing-engine-base';
import { DEFAULT_REDACTION_PROFILE_ID, EmptyRedactionHits } from '../replay/pii-scrubber';
import { ReplayInterpreter } from '../replay/replay-interpreter';
import { LoadAndBuildRunTape } from '../replay/run-tape-builder';
import {
    ComputePromotionIdempotencyKey,
    CreatePromotionScrubber,
    MergeRedactionHits,
    RescrubRunTape,
    ScrubPromotionObject,
    ScrubPromotionText,
    ToRunTapeValue,
    ValidatePromotionDraft,
} from './test-promotion-validator';

const DEFAULT_PROMOTION_TYPE_NAME = 'Recorded Replay';
const DEFAULT_PROMOTION_STATUS: PromotionTestStatus = 'Pending';
const DEFAULT_PROMOTION_ORIGIN: PromotionOrigin = 'Manual';
const DEFAULT_PROMOTION_COHORT: PromotionCohort = 'Active';
const PROMOTION_SCHEMA_VERSION = 1; // Initial schemaVersion written to promoted test & suite-test Configuration objects
const DEFAULT_SUITE_SEQUENCE = 100; // Default sequence assigned when appending a promoted test to a suite
const MAX_DUPLICATE_SCAN_ROWS = 50; // Bounded duplicate check query limit for matching source digest/idempotency key

interface DuplicateMatch {
    ExistingTestId: string | null;
    ExistingSuiteTestId: string | null;
}

function asTransactionalProvider(
    provider: IMetadataProvider,
): Pick<IEntityDataProvider, 'SupportsEntityTransactions' | 'BeginEntityTransaction'> | undefined {
    if ('BeginEntityTransaction' in provider && typeof provider.BeginEntityTransaction === 'function') {
        return provider as Pick<IEntityDataProvider, 'SupportsEntityTransactions' | 'BeginEntityTransaction'>;
    }
    return undefined;
}

/** Parameters accepted by {@link TestPromotionService.PreviewPromotion} and {@link TestPromotionService.ApplyProposal}. */
export interface PromotionExecutionContext {
    Provider: IMetadataProvider;
    ContextUser: UserInfo;
}

function buildDefaultName(tape: RunTape, origin: PromotionOrigin): string {
    const shortId = tape.SourceRunId.slice(0, 8);
    const label = origin === 'CanaryLoss'
        ? 'Canary Loss Regression'
        : origin === 'EvalArchitect'
            ? 'Eval Proposal'
            : origin === 'HarborImport'
                ? 'Harbor Import'
                : 'Recorded Run Regression';
    return `${label} (${shortId})`;
}

function buildDefaultDescription(tape: RunTape, origin: PromotionOrigin): string {
    return `Promoted from ${tape.SourceEntity} (${tape.SourceRunId}) via ${origin}. Digest ${tape.SourceDigestSha256}; ${tape.Steps.length} step(s).`;
}

function buildDefaultTags(tape: RunTape, origin: PromotionOrigin, extraTags?: string[]): string[] {
    const tags = new Set<string>([
        'promoted',
        origin.toLowerCase(),
        tape.SourceEntity === 'MJ: AI Agent Runs' ? 'agent-run' : 'prompt-run',
    ]);
    if (Array.isArray(extraTags)) {
        for (const t of extraTags) {
            if (typeof t === 'string' && t.trim().length > 0) {
                tags.add(t.trim().toLowerCase());
            }
        }
    }
    return Array.from(tags);
}

function buildDefaultInputDefinition(tape: RunTape): Record<string, RunTapeValue> {
    return {
        sourceEntity: tape.SourceEntity,
        sourceRunId: tape.SourceRunId,
        sourceDigestSha256: tape.SourceDigestSha256,
        inputSummary: ToRunTapeValue(tape.InputSummary),
        stepCount: tape.Steps.length,
    };
}

function buildDefaultExpectedOutcomes(tape: RunTape): Record<string, RunTapeValue> {
    return {
        expectedSuccess: tape.Success === true,
        outputSummary: ToRunTapeValue(tape.OutputSummary),
        sourceDigestSha256: tape.SourceDigestSha256,
        requireZeroSideEffects: true,
    };
}

function hasValidationErrors(issues: PromotionSchemaValidationIssue[]): boolean {
    return issues.some((i) => i.Severity === 'error');
}

function isDuplicateError(existing: DuplicateMatch): boolean {
    return existing.ExistingTestId !== null;
}

/**
 * Manual promotion service turning recorded execution runs / Run Tapes into strictly validated,
 * PII-scrubbed `MJ: Tests` drafts with optional `MJ: Test Suite Tests` membership.
 */
export class TestPromotionService {
    private readonly interpreter = new ReplayInterpreter();

    /**
     * Generates and validates a promotion proposal without writing any records to the database.
     * Guaranteed write-free (`WritesPerformed: 0`).
     */
    public async PreviewPromotion(
        request: PromotionRequest,
        context: PromotionExecutionContext,
    ): Promise<PromotionPreviewResult> {
        const loaded = await this.resolveAndScrubTape(request, context);
        if (!loaded.Tape) {
            return {
                Valid: false,
                Issues: loaded.Issues,
                Draft: null,
                IsDuplicate: false,
                ExistingTestId: null,
                ExistingSuiteTestId: null,
                RedactionSummary: null,
                WritesPerformed: 0,
            };
        }

        const draft = this.buildScrubbedDraft(request, loaded.Tape, loaded.FlsRedactedFields);
        const issues = [
            ...loaded.Issues,
            ...ValidatePromotionDraft(
                { ...draft, Origin: draft.SourceAttribution.origin },
                CreatePromotionScrubber(draft.Redaction.ProfileId),
            ),
        ];
        const duplicate = await this.findExistingDuplicate(
            draft.IdempotencyKey,
            draft.SourceDigestSha256,
            draft.TargetSuiteId,
            context,
        );

        return {
            Valid: !hasValidationErrors(issues),
            Issues: issues,
            Draft: draft,
            IsDuplicate: isDuplicateError(duplicate),
            ExistingTestId: duplicate.ExistingTestId,
            ExistingSuiteTestId: duplicate.ExistingSuiteTestId,
            RedactionSummary: draft.Redaction,
            WritesPerformed: 0,
        };
    }

    /**
     * Re-validates and re-scrubs a promotion request server-side, checks permissions and
     * idempotency, and atomically persists `MJ: Tests` (+ optional `MJ: Test Suite Tests`).
     */
    public async ApplyProposal(
        request: PromotionRequest,
        context: PromotionExecutionContext,
    ): Promise<PromotionApplyResult> {
        const preview = await this.PreviewPromotion(request, context);
        const idempotencyKey = preview.Draft?.IdempotencyKey ?? '';
        if (!preview.Draft || !preview.Valid) {
            return {
                Applied: false,
                TestId: null,
                SuiteTestId: null,
                IsDuplicate: false,
                IdempotencyKey: idempotencyKey,
                Status: null,
                Cohort: null,
                SourceDigestSha256: preview.Draft?.SourceDigestSha256 ?? null,
                AuditMetadata: null,
                Issues: preview.Issues,
            };
        }

        const draft = preview.Draft;
        const allowDuplicate = request.AllowDuplicate === true;
        if (preview.IsDuplicate && !allowDuplicate && preview.ExistingTestId) {
            return {
                Applied: true,
                TestId: preview.ExistingTestId,
                SuiteTestId: preview.ExistingSuiteTestId,
                IsDuplicate: true,
                IdempotencyKey: draft.IdempotencyKey,
                Status: draft.Status,
                Cohort: draft.Cohort,
                SourceDigestSha256: draft.SourceDigestSha256,
                AuditMetadata: null,
                Issues: [
                    ...preview.Issues,
                    {
                        Code: 'DUPLICATE_PROMOTION_SKIPPED',
                        Field: 'IdempotencyKey',
                        Severity: 'warning',
                        Message: `Existing test '${preview.ExistingTestId}' already matches this promotion key/digest.`,
                    },
                ],
            };
        }

        const typeId = await this.resolveTestTypeId(draft.TypeName, context);
        if (!typeId) {
            return {
                Applied: false,
                TestId: null,
                SuiteTestId: null,
                IsDuplicate: false,
                IdempotencyKey: draft.IdempotencyKey,
                Status: null,
                Cohort: null,
                SourceDigestSha256: draft.SourceDigestSha256,
                AuditMetadata: null,
                Issues: [
                    ...preview.Issues,
                    {
                        Code: 'TEST_TYPE_NOT_FOUND',
                        Field: 'TypeName',
                        Severity: 'error',
                        Message: `MJ: Test Types record '${draft.TypeName}' was not found.`,
                    },
                ],
            };
        }

        const audit: PromotionAuditMetadata = {
            PromotedByUserId: context.ContextUser.ID,
            PromotedAt: new Date().toISOString(),
            Origin: draft.SourceAttribution.origin,
            SourceRunId: draft.SourceAttribution.sourceRunId ?? null,
            SourceDigestSha256: draft.SourceDigestSha256,
            RedactionProfileId: draft.Redaction.ProfileId,
            IdempotencyKey: draft.IdempotencyKey,
            ApprovalRequestId: draft.SourceAttribution.approvalRequestId ?? null,
        };

        const persisted = await RunInEntityTransaction(asTransactionalProvider(context.Provider), async () => {
            const testEntity = await context.Provider.GetEntityObject<MJTestEntity>('MJ: Tests', context.ContextUser);
            testEntity.NewRecord();
            testEntity.TypeID = typeId;
            testEntity.Name = draft.Name;
            testEntity.Description = draft.Description;
            testEntity.Status = draft.Status;
            testEntity.InputDefinition = JSON.stringify(draft.InputDefinition);
            testEntity.ExpectedOutcomes = JSON.stringify(draft.ExpectedOutcomes);
            testEntity.Tags = JSON.stringify(draft.Tags);
            const configWithAudit: MJTestEntity_ITestConfiguration = {
                ...draft.Configuration,
                promotionAudit: audit,
            };
            testEntity.Configuration = JSON.stringify(configWithAudit);

            const savedTest = await testEntity.Save();
            if (!savedTest) {
                throw new Error(`Failed to save promoted MJ: Tests record: ${testEntity.LatestResult?.CompleteMessage ?? 'unknown error'}`);
            }

            let suiteTestId: string | null = null;
            if (draft.TargetSuiteId) {
                const suiteTest = await context.Provider.GetEntityObject<MJTestSuiteTestEntity>(
                    'MJ: Test Suite Tests',
                    context.ContextUser,
                );
                suiteTest.NewRecord();
                suiteTest.SuiteID = draft.TargetSuiteId;
                suiteTest.TestID = testEntity.ID;
                suiteTest.Sequence = await this.resolveNextSuiteSequence(draft.TargetSuiteId, context);
                suiteTest.Status = draft.Status === 'Disabled' ? 'Disabled' : 'Active';
                const suiteTestConfig: MJTestSuiteTestEntity_ITestSuiteTestConfiguration = {
                    schemaVersion: PROMOTION_SCHEMA_VERSION,
                    cohort: draft.Cohort ?? DEFAULT_PROMOTION_COHORT,
                    weight: draft.Weight ?? 1,
                    isGate: draft.IsGate,
                    isAdvisory: draft.IsAdvisory,
                    tags: draft.Tags,
                };
                suiteTest.Configuration = JSON.stringify(suiteTestConfig);

                const savedLink = await suiteTest.Save();
                if (!savedLink) {
                    throw new Error(`Failed to save MJ: Test Suite Tests link: ${suiteTest.LatestResult?.CompleteMessage ?? 'unknown error'}`);
                }
                suiteTestId = suiteTest.ID;
            }

            return { testId: testEntity.ID, suiteTestId };
        });

        return {
            Applied: true,
            TestId: persisted.testId,
            SuiteTestId: persisted.suiteTestId,
            IsDuplicate: false,
            IdempotencyKey: draft.IdempotencyKey,
            Status: draft.Status,
            Cohort: draft.TargetSuiteId ? (draft.Cohort ?? DEFAULT_PROMOTION_COHORT) : null,
            SourceDigestSha256: draft.SourceDigestSha256,
            AuditMetadata: audit,
            Issues: preview.Issues,
        };
    }

    private async resolveAndScrubTape(
        request: PromotionRequest,
        context: PromotionExecutionContext,
    ): Promise<{ Tape: RunTape | null; FlsRedactedFields: string[]; Issues: PromotionSchemaValidationIssue[] }> {
        const issues: PromotionSchemaValidationIssue[] = [];
        if (request.Tape) {
            const rescrubbed = RescrubRunTape(request.Tape, request.RedactionProfileId);
            const digestOk = this.interpreter.VerifyTapeDigest(request.Tape) || this.interpreter.VerifyTapeDigest(rescrubbed.Tape);
            if (!digestOk) {
                issues.push({
                    Code: 'TAPE_DIGEST_INVALID',
                    Field: 'Tape.SourceDigestSha256',
                    Severity: 'warning',
                    Message: 'Supplied tape digest did not match un-rescrubbed bytes; verify provenance before activating.',
                });
            }
            return {
                Tape: rescrubbed.Tape,
                FlsRedactedFields: rescrubbed.Tape.Redaction.FlsRedactedFields,
                Issues: issues,
            };
        }

        if (!request.SourceEntity || !request.SourceRunId || !IsValidUUID(request.SourceRunId)) {
            issues.push({
                Code: 'MISSING_SOURCE',
                Field: 'SourceRunId',
                Severity: 'error',
                Message: 'Either a valid SourceEntity + SourceRunId UUID or a Run Tape is required.',
            });
            return { Tape: null, FlsRedactedFields: [], Issues: issues };
        }

        const loaded = await LoadAndBuildRunTape({
            SourceEntity: request.SourceEntity,
            SourceRunId: request.SourceRunId.trim(),
            Provider: context.Provider,
            ContextUser: context.ContextUser,
            RedactionProfileId: request.RedactionProfileId,
            IncludeSteps: true,
        });
        if (!loaded) {
            issues.push({
                Code: 'SOURCE_NOT_FOUND',
                Field: 'SourceRunId',
                Severity: 'error',
                Message: `Source run '${request.SourceEntity}/${request.SourceRunId}' was not found or is not accessible.`,
            });
            return { Tape: null, FlsRedactedFields: [], Issues: issues };
        }
        return {
            Tape: loaded.Tape,
            FlsRedactedFields: loaded.RedactedFieldNames,
            Issues: issues,
        };
    }

    private buildScrubbedDraft(
        request: PromotionRequest,
        tape: RunTape,
        flsRedactedFields: string[],
    ): PromotionProposalDraft {
        const origin: PromotionOrigin = request.Origin ?? DEFAULT_PROMOTION_ORIGIN;
        const status: PromotionTestStatus = request.Status ?? DEFAULT_PROMOTION_STATUS;
        const typeName = request.TypeName?.trim() || DEFAULT_PROMOTION_TYPE_NAME;
        const targetSuiteId = request.TargetSuiteId?.trim() || null;
        const cohort: PromotionCohort | null = targetSuiteId
            ? (request.Cohort ?? DEFAULT_PROMOTION_COHORT)
            : (request.Cohort ?? null);

        const scrubber = CreatePromotionScrubber(request.RedactionProfileId ?? tape.RedactionProfileId);
        const acc = {
            hits: EmptyRedactionHits(),
            paths: [] as string[],
            verifiedClean: tape.Redaction.VerifiedClean,
        };

        const scrubbedName = ScrubPromotionText(
            scrubber,
            request.Name?.trim() || buildDefaultName(tape, origin),
            'draft.name',
            acc,
        );
        const scrubbedDescription = ScrubPromotionText(
            scrubber,
            request.Description?.trim() || buildDefaultDescription(tape, origin),
            'draft.description',
            acc,
        );
        const rawTags = buildDefaultTags(tape, origin, request.Tags);
        const scrubbedTags = rawTags.map((tag, idx) => ScrubPromotionText(scrubber, tag, `draft.tags[${idx}]`, acc));

        const scrubbedInput = ScrubPromotionObject(
            scrubber,
            request.InputDefinition ? ToRunTapeValue(request.InputDefinition) as Record<string, RunTapeValue> : buildDefaultInputDefinition(tape),
            'draft.inputDefinition',
            acc,
        );
        const scrubbedExpected = ScrubPromotionObject(
            scrubber,
            request.ExpectedOutcomes ? ToRunTapeValue(request.ExpectedOutcomes) as Record<string, RunTapeValue> : buildDefaultExpectedOutcomes(tape),
            'draft.expectedOutcomes',
            acc,
        );

        const idempotencyKey = request.IdempotencyKey?.trim() || ComputePromotionIdempotencyKey({
            SourceEntity: tape.SourceEntity,
            SourceRunId: tape.SourceRunId,
            SourceDigestSha256: tape.SourceDigestSha256,
            Origin: origin,
            TargetSuiteId: targetSuiteId,
            ForkAtStep: request.ForkAtStep,
        });

        const sourceAttribution: NonNullable<MJTestSuiteTestEntity_ITestRunConfiguration['sourceAttribution']> = {
            origin,
            sourceRunId: tape.SourceRunId,
            ...(request.ApprovalRequestId ? { approvalRequestId: request.ApprovalRequestId } : {}),
        };

        const profileId = request.RedactionProfileId?.trim() || tape.RedactionProfileId || DEFAULT_REDACTION_PROFILE_ID;
        const baseConfig: MJTestEntity_ITestConfiguration = {
            ...(request.Configuration ?? {}),
            schemaVersion: request.Configuration?.schemaVersion ?? PROMOTION_SCHEMA_VERSION,
            replay: {
                mode: request.ForkAtStep ? 'DecisionFork' : 'RecordedReplay',
                sourceEntity: tape.SourceEntity,
                sourceRunId: tape.SourceRunId,
                sourceDigestSha256: tape.SourceDigestSha256,
                redactionProfileId: profileId,
                ...(request.ForkAtStep ? { forkAtStep: request.ForkAtStep } : {}),
            },
            sourceAttribution,
            idempotencyKey,
        };

        const redaction: PromotionRedactionSummary = {
            ProfileId: profileId,
            Hits: MergeRedactionHits(tape.Redaction.Hits, acc.hits),
            VerifiedClean: acc.verifiedClean,
            FlsRedactedFields: Array.from(new Set([...tape.Redaction.FlsRedactedFields, ...flsRedactedFields])),
            RedactedPaths: Array.from(new Set([...tape.Redaction.RedactedPaths, ...acc.paths])),
        };

        return {
            Name: scrubbedName,
            Description: scrubbedDescription,
            Status: status,
            TypeName: typeName,
            Tags: Array.from(new Set(scrubbedTags)),
            InputDefinition: scrubbedInput,
            ExpectedOutcomes: scrubbedExpected,
            Configuration: baseConfig,
            SourceAttribution: sourceAttribution,
            TargetSuiteId: targetSuiteId,
            Cohort: cohort,
            Weight: request.Weight ?? null,
            IsGate: request.IsGate === true,
            IsAdvisory: request.IsAdvisory === true,
            IdempotencyKey: idempotencyKey,
            SourceDigestSha256: tape.SourceDigestSha256,
            Redaction: redaction,
        };
    }

    private async findExistingDuplicate(
        idempotencyKey: string,
        sourceDigestSha256: string,
        targetSuiteId: string | null,
        context: PromotionExecutionContext,
    ): Promise<DuplicateMatch> {
        const rv = RunView.FromMetadataProvider(context.Provider);
        const safeKey = EscapeSQLString(idempotencyKey);
        const safeDigest = EscapeSQLString(sourceDigestSha256);
        const res = await rv.RunView<{ ID: string; Configuration: string | null }>({
            EntityName: 'MJ: Tests',
            Fields: ['ID', 'Configuration'],
            ExtraFilter: `Configuration LIKE '%${safeKey}%' OR Configuration LIKE '%${safeDigest}%'`,
            MaxRows: MAX_DUPLICATE_SCAN_ROWS,
            ResultType: 'simple',
        }, context.ContextUser);

        if (!res.Success || !res.Results || res.Results.length === 0) {
            return { ExistingTestId: null, ExistingSuiteTestId: null };
        }

        let matchedTestId: string | null = null;
        for (const row of res.Results) {
            if (!row.Configuration) {
                continue;
            }
            try {
                const parsed = JSON.parse(row.Configuration) as MJTestEntity_ITestConfiguration;
                if (parsed.idempotencyKey === idempotencyKey || parsed.replay?.sourceDigestSha256 === sourceDigestSha256) {
                    matchedTestId = row.ID;
                    break;
                }
            } catch {
                // Ignore malformed historical Configuration JSON during duplicate scanning.
            }
        }

        if (!matchedTestId || !targetSuiteId || !IsValidUUID(targetSuiteId)) {
            return { ExistingTestId: matchedTestId, ExistingSuiteTestId: null };
        }

        const linkRes = await rv.RunView<{ ID: string }>({
            EntityName: 'MJ: Test Suite Tests',
            Fields: ['ID'],
            ExtraFilter: `SuiteID='${EscapeSQLString(targetSuiteId)}' AND TestID='${EscapeSQLString(matchedTestId)}'`,
            MaxRows: 1,
            ResultType: 'simple',
        }, context.ContextUser);
        return {
            ExistingTestId: matchedTestId,
            ExistingSuiteTestId: linkRes.Success && linkRes.Results?.[0] ? linkRes.Results[0].ID : null,
        };
    }

    private async resolveTestTypeId(typeName: string, context: PromotionExecutionContext): Promise<string | null> {
        const rv = RunView.FromMetadataProvider(context.Provider);
        const res = await rv.RunView<Pick<MJTestTypeEntity, 'ID' | 'Name'>>({
            EntityName: 'MJ: Test Types',
            Fields: ['ID', 'Name'],
            ExtraFilter: `Name='${EscapeSQLString(typeName)}'`,
            MaxRows: 1,
            ResultType: 'simple',
        }, context.ContextUser);
        if (res.Success && res.Results?.[0]) {
            return res.Results[0].ID;
        }
        return null;
    }

    private async resolveNextSuiteSequence(suiteId: string, context: PromotionExecutionContext): Promise<number> {
        const rv = RunView.FromMetadataProvider(context.Provider);
        const res = await rv.RunView<{ Sequence: number | null }>({
            EntityName: 'MJ: Test Suite Tests',
            Fields: ['Sequence'],
            ExtraFilter: `SuiteID='${EscapeSQLString(suiteId)}'`,
            OrderBy: 'Sequence DESC',
            MaxRows: 1,
            ResultType: 'simple',
        }, context.ContextUser);
        if (res.Success && res.Results?.[0] && typeof res.Results[0].Sequence === 'number') {
            return res.Results[0].Sequence + 1;
        }
        return DEFAULT_SUITE_SEQUENCE;
    }
}
