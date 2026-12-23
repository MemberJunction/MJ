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
import { EscapeSQLString, IsValidUUID, UUIDsEqual } from '@memberjunction/global';
import type {
    InspectableRunEntity,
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
import { ReconstructAndVerifyForkedTape } from '../replay/decision-fork-runner';
import { DEFAULT_REDACTION_PROFILE_ID, EmptyRedactionHits } from '../replay/pii-scrubber';
import { ReplayInterpreter } from '../replay/replay-interpreter';
import { LoadAndBuildRunTape } from '../replay/run-tape-builder';
import { ComputeTapeDigest } from '../replay/run-tape-builder';
import {
    ComputePromotionIdempotencyKey,
    CreatePromotionScrubber,
    DeriveDeterministicPromotionTestId,
    MergeRedactionHits,
    RescrubRunTape,
    ScrubPromotionObject,
    ScrubPromotionText,
    ToRunTapeValue,
    ValidateCallerConfigurationOverride,
    ValidatePromotionDraft,
} from './test-promotion-validator';

const DEFAULT_PROMOTION_TYPE_NAME = 'Recorded Replay';
const DEFAULT_PROMOTION_STATUS: PromotionTestStatus = 'Pending';
const DEFAULT_PROMOTION_ORIGIN: PromotionOrigin = 'Manual';
const DEFAULT_PROMOTION_COHORT: PromotionCohort = 'Active';
const PROMOTION_SCHEMA_VERSION = 1; // Initial schemaVersion written to promoted test & suite-test Configuration objects
const DEFAULT_SUITE_SEQUENCE = 100; // Default sequence assigned when appending a promoted test to a suite
const MAX_DUPLICATE_SCAN_ROWS = 50; // Bounded duplicate check query limit for matching source digest/idempotency key

const LIVE_SOURCE_ENTITIES: ReadonlySet<string> = new Set([
    'MJ: AI Agent Runs',
    'MJ: AI Prompt Runs',
]);

function isLiveSourceEntity(entity: RunTape['SourceEntity']): entity is InspectableRunEntity {
    return LIVE_SOURCE_ENTITIES.has(entity);
}
const ALLOWED_COHORTS: ReadonlySet<PromotionCohort> = new Set([
    'Active',
    'HeldOut',
    'Calibration',
]);

interface DuplicateMatch {
    ExistingTestId: string | null;
    ExistingTestStatus: PromotionTestStatus | null;
    ExistingSuiteTestId: string | null;
    ExistingSuiteTestCohort: PromotionCohort | null;
}

interface ResolvedTapeResult {
    Tape: RunTape | null;
    FlsRedactedFields: string[];
    Issues: PromotionSchemaValidationIssue[];
    EmbedTape: boolean;
}

/**
 * Per-process serialization map keyed by `SourceDigestSha256` (matching duplicate detection);
 * entries are deleted in `finally`. Cross-instance concurrent applies are serialized by the
 * database primary-key constraint using the digest-derived deterministic `MJ: Tests.ID`.
 */
const inFlightPromotionLocks = new Map<string, Promise<void>>();

async function withPromotionKeyLock<T>(key: string, work: () => Promise<T>): Promise<T> {
    if (!key) {
        return work();
    }
    const previous = inFlightPromotionLocks.get(key) ?? Promise.resolve();
    let release!: () => void;
    const current = new Promise<void>((resolve) => {
        release = resolve;
    });
    const chained = previous.then(() => current, () => current);
    inFlightPromotionLocks.set(key, chained);
    await previous.catch(() => undefined);
    try {
        return await work();
    } finally {
        release();
        if (inFlightPromotionLocks.get(key) === chained) {
            inFlightPromotionLocks.delete(key);
        }
    }
}

function parseSuiteCohort(rawConfig: string | null | undefined): PromotionCohort | null {
    if (!rawConfig) {
        return null;
    }
    try {
        const parsed = JSON.parse(rawConfig) as MJTestSuiteTestEntity_ITestSuiteTestConfiguration;
        if (parsed.cohort && ALLOWED_COHORTS.has(parsed.cohort)) {
            return parsed.cohort;
        }
    } catch {
        // Ignore malformed historical Configuration JSON.
    }
    return null;
}

function snapshotAsEmbeddedReplayTape(tape: RunTape, originalEntity: RunTape['SourceEntity'], originalRunId: string): RunTape {
    const divergedSteps = tape.Steps.filter((s) => s.Diverged).map((s) => s.StepNumber);
    const snapshotSteps = tape.Steps.map((step) => ({
        ...step,
        Fidelity: 'RecordedReplay' as const,
        Diverged: false,
    }));
    const metadata: Record<string, RunTapeValue> = {
        ...tape.Metadata,
        provenance: tape.Fidelity === 'DecisionFork' ? 'DecisionFork' : 'Import',
        ...(originalEntity !== 'Import' ? { baseSourceEntity: originalEntity, baseSourceRunId: originalRunId } : {}),
        ...(tape.Fidelity === 'DecisionFork' ? { derivedFromFork: true } : {}),
        ...(divergedSteps.length > 0 ? { forkedDivergedSteps: divergedSteps } : {}),
    };
    const digest = ComputeTapeDigest(
        'Import',
        tape.SourceRunId,
        tape.RedactionProfileId,
        tape.InputSummary,
        tape.OutputSummary,
        snapshotSteps,
    );
    return {
        ...tape,
        SourceEntity: 'Import',
        SourceDigestSha256: digest,
        Fidelity: 'RecordedReplay',
        Steps: snapshotSteps,
        Metadata: metadata,
    };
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

function mapTestStatusToSuiteMembershipStatus(status: PromotionTestStatus): MJTestSuiteTestEntity['Status'] {
    if (status === 'Active') {
        return 'Active';
    }
    if (status === 'Disabled') {
        return 'Disabled';
    }
    return 'Skip';
}

function buildDefaultTags(tape: RunTape, origin: PromotionOrigin, extraTags?: string[]): string[] {
    const effectiveSource = tape.SourceEntity === 'Import' && typeof tape.Metadata?.baseSourceEntity === 'string'
        ? tape.Metadata.baseSourceEntity
        : tape.SourceEntity;
    const sourceTag = effectiveSource === 'MJ: AI Agent Runs'
        ? 'agent-run'
        : effectiveSource === 'MJ: AI Prompt Runs'
            ? 'prompt-run'
            : 'import';
    const tags = new Set<string>([
        'promoted',
        origin.toLowerCase(),
        sourceTag,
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
        const preflightIssues = this.validateRequestOverrides(request);
        const loaded = await this.resolveAndScrubTape(request, context);
        if (!loaded.Tape) {
            return {
                Valid: false,
                Issues: [...preflightIssues, ...loaded.Issues],
                Draft: null,
                IsDuplicate: false,
                ExistingTestId: null,
                ExistingSuiteTestId: null,
                RedactionSummary: null,
                WritesPerformed: 0,
            };
        }

        const draft = this.buildScrubbedDraft(request, loaded.Tape, loaded.FlsRedactedFields, loaded.EmbedTape);
        const issues = [
            ...preflightIssues,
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

        return withPromotionKeyLock(allowDuplicate ? '' : draft.SourceDigestSha256, async () => {
            const typeId = await this.resolveTestTypeId(draft.TypeName, context);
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

            const outcome = await RunInEntityTransaction(asTransactionalProvider(context.Provider), async () => {
                if (!allowDuplicate) {
                    const existing = await this.findExistingDuplicate(
                        draft.IdempotencyKey,
                        draft.SourceDigestSha256,
                        draft.TargetSuiteId,
                        context,
                    );
                    if (existing.ExistingTestId) {
                        return this.handleExistingDuplicate(existing, draft, preview.Issues, context);
                    }
                }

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
                    } satisfies PromotionApplyResult;
                }

                const testEntity = await context.Provider.GetEntityObject<MJTestEntity>('MJ: Tests', context.ContextUser);
                testEntity.NewRecord();
                if (!allowDuplicate) {
                    testEntity.ID = DeriveDeterministicPromotionTestId(draft.SourceDigestSha256);
                }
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
                    if (!allowDuplicate) {
                        const raced = await this.findExistingDuplicate(
                            draft.IdempotencyKey,
                            draft.SourceDigestSha256,
                            draft.TargetSuiteId,
                            context,
                        );
                        if (raced.ExistingTestId) {
                            return this.handleExistingDuplicate(raced, draft, preview.Issues, context);
                        }
                    }
                    throw new Error(`Failed to save promoted MJ: Tests record: ${testEntity.LatestResult?.CompleteMessage ?? 'unknown error'}`);
                }

                let suiteTestId: string | null = null;
                let persistedCohort: PromotionCohort | null = null;
                if (draft.TargetSuiteId) {
                    const link = await this.createSuiteMembershipLink(draft.TargetSuiteId, testEntity.ID, draft, context);
                    suiteTestId = link.SuiteTestId;
                    persistedCohort = link.Cohort;
                }

                return {
                    Applied: true,
                    TestId: testEntity.ID,
                    SuiteTestId: suiteTestId,
                    IsDuplicate: false,
                    IdempotencyKey: draft.IdempotencyKey,
                    Status: draft.Status,
                    Cohort: persistedCohort,
                    SourceDigestSha256: draft.SourceDigestSha256,
                    AuditMetadata: audit,
                    Issues: preview.Issues,
                } satisfies PromotionApplyResult;
            });

            return outcome;
        });
    }

    private async handleExistingDuplicate(
        existing: DuplicateMatch,
        draft: PromotionProposalDraft,
        baseIssues: PromotionSchemaValidationIssue[],
        context: PromotionExecutionContext,
    ): Promise<PromotionApplyResult> {
        const existingTestId = existing.ExistingTestId!;
        let suiteTestId = existing.ExistingSuiteTestId;
        let persistedCohort = draft.TargetSuiteId ? existing.ExistingSuiteTestCohort : null;
        let linkedNow = false;

        if (draft.TargetSuiteId && !suiteTestId) {
            const link = await this.createSuiteMembershipLink(draft.TargetSuiteId, existingTestId, draft, context);
            suiteTestId = link.SuiteTestId;
            persistedCohort = link.Cohort;
            linkedNow = true;
        }

        const issueMessage = linkedNow
            ? `Existing test '${existingTestId}' matched this promotion key/digest and was linked to suite '${draft.TargetSuiteId}' in cohort '${persistedCohort}'.`
            : `Existing test '${existingTestId}' already matches this promotion key/digest.`;

        return {
            Applied: true,
            TestId: existingTestId,
            SuiteTestId: suiteTestId,
            IsDuplicate: true,
            IdempotencyKey: draft.IdempotencyKey,
            Status: existing.ExistingTestStatus ?? draft.Status,
            Cohort: persistedCohort,
            SourceDigestSha256: draft.SourceDigestSha256,
            AuditMetadata: null,
            Issues: [
                ...baseIssues,
                {
                    Code: linkedNow ? 'DUPLICATE_LINKED_TO_SUITE' : 'DUPLICATE_PROMOTION_SKIPPED',
                    Field: 'IdempotencyKey',
                    Severity: 'warning',
                    Message: issueMessage,
                },
            ],
        };
    }

    private async createSuiteMembershipLink(
        suiteId: string,
        testId: string,
        draft: PromotionProposalDraft,
        context: PromotionExecutionContext,
    ): Promise<{ SuiteTestId: string; Cohort: PromotionCohort }> {
        const requestedCohort = draft.Cohort ?? DEFAULT_PROMOTION_COHORT;
        const suiteTest = await context.Provider.GetEntityObject<MJTestSuiteTestEntity>(
            'MJ: Test Suite Tests',
            context.ContextUser,
        );
        suiteTest.NewRecord();
        suiteTest.SuiteID = suiteId;
        suiteTest.TestID = testId;
        suiteTest.Sequence = await this.resolveNextSuiteSequence(suiteId, context);
        suiteTest.Status = mapTestStatusToSuiteMembershipStatus(draft.Status);
        const suiteTestConfig: MJTestSuiteTestEntity_ITestSuiteTestConfiguration = {
            schemaVersion: PROMOTION_SCHEMA_VERSION,
            cohort: requestedCohort,
            weight: draft.Weight ?? 1,
            isGate: draft.IsGate,
            isAdvisory: draft.IsAdvisory,
            tags: draft.Tags,
        };
        suiteTest.Configuration = JSON.stringify(suiteTestConfig);

        const savedLink = await suiteTest.Save();
        if (!savedLink) {
            // Handle concurrent UQ_TestSuiteTest_Suite_Test conflict by returning the persisted link.
            const existingLink = await this.findExistingSuiteLink(suiteId, testId, context);
            if (existingLink.SuiteTestId) {
                return {
                    SuiteTestId: existingLink.SuiteTestId,
                    Cohort: existingLink.Cohort ?? requestedCohort,
                };
            }
            throw new Error(`Failed to save MJ: Test Suite Tests link: ${suiteTest.LatestResult?.CompleteMessage ?? 'unknown error'}`);
        }
        return {
            SuiteTestId: suiteTest.ID,
            Cohort: parseSuiteCohort(suiteTest.Configuration) ?? requestedCohort,
        };
    }

    private validateRequestOverrides(request: PromotionRequest): PromotionSchemaValidationIssue[] {
        const issues: PromotionSchemaValidationIssue[] = ValidateCallerConfigurationOverride(request.Configuration);
        if (request.ApprovalRequestId !== undefined && request.ApprovalRequestId !== null && request.ApprovalRequestId !== '') {
            if (typeof request.ApprovalRequestId !== 'string' || !IsValidUUID(request.ApprovalRequestId.trim())) {
                issues.push({
                    Code: 'INVALID_APPROVAL_REQUEST_ID',
                    Field: 'ApprovalRequestId',
                    Severity: 'error',
                    Message: 'ApprovalRequestId must be a valid UUID.',
                });
            }
        }
        if (request.ForkAtStep !== undefined && request.ForkAtStep !== null) {
            issues.push({
                Code: 'FORK_MODE_UNSUPPORTED',
                Field: 'ForkAtStep',
                Severity: 'error',
                Message: 'DecisionFork replay mode is not executable by a test driver yet. Promote a forked tape or omit ForkAtStep.',
            });
        }
        return issues;
    }

    private async resolveAndScrubTape(
        request: PromotionRequest,
        context: PromotionExecutionContext,
    ): Promise<ResolvedTapeResult> {
        const issues: PromotionSchemaValidationIssue[] = [];
        if (request.Tape) {
            return this.resolveClientTape(request, context, issues);
        }

        if (!request.SourceEntity || !request.SourceRunId || !IsValidUUID(request.SourceRunId)) {
            issues.push({
                Code: 'MISSING_SOURCE',
                Field: 'SourceRunId',
                Severity: 'error',
                Message: 'Either a valid SourceEntity + SourceRunId UUID or a Run Tape is required.',
            });
            return { Tape: null, FlsRedactedFields: [], Issues: issues, EmbedTape: false };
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
            return { Tape: null, FlsRedactedFields: [], Issues: issues, EmbedTape: false };
        }
        return {
            Tape: loaded.Tape,
            FlsRedactedFields: loaded.RedactedFieldNames,
            Issues: issues,
            EmbedTape: false,
        };
    }

    private async resolveClientTape(
        request: PromotionRequest,
        context: PromotionExecutionContext,
        issues: PromotionSchemaValidationIssue[],
    ): Promise<ResolvedTapeResult> {
        const tape = request.Tape!;
        if (request.SourceRunId && (!IsValidUUID(request.SourceRunId) || !UUIDsEqual(request.SourceRunId, tape.SourceRunId))) {
            issues.push({
                Code: 'SOURCE_RUN_MISMATCH',
                Field: 'SourceRunId',
                Severity: 'error',
                Message: 'SourceRunId must match Tape.SourceRunId.',
            });
            return { Tape: null, FlsRedactedFields: [], Issues: issues, EmbedTape: false };
        }
        if (request.SourceEntity && request.SourceEntity !== tape.SourceEntity) {
            issues.push({
                Code: 'SOURCE_ENTITY_MISMATCH',
                Field: 'SourceEntity',
                Severity: 'error',
                Message: 'SourceEntity must match Tape.SourceEntity.',
            });
            return { Tape: null, FlsRedactedFields: [], Issues: issues, EmbedTape: false };
        }
        if (!IsValidUUID(tape.SourceRunId)) {
            issues.push({
                Code: 'INVALID_SOURCE_RUN_ID',
                Field: 'Tape.SourceRunId',
                Severity: 'error',
                Message: 'Tape.SourceRunId must be a valid UUID.',
            });
            return { Tape: null, FlsRedactedFields: [], Issues: issues, EmbedTape: false };
        }

        if (!this.interpreter.VerifyTapeDigest(tape)) {
            issues.push({
                Code: 'TAPE_DIGEST_INVALID',
                Field: 'Tape.SourceDigestSha256',
                Severity: 'error',
                Message: 'Supplied tape digest does not match tape contents.',
            });
            return { Tape: null, FlsRedactedFields: [], Issues: issues, EmbedTape: false };
        }

        if (tape.Metadata?.truncated === true) {
            issues.push({
                Code: 'TRUNCATED_TAPE_UNSUPPORTED',
                Field: 'Tape.Metadata.truncated',
                Severity: 'error',
                Message: 'Truncated Run Tapes cannot be promoted into Recorded Replay tests because omitted steps would fail integrity verification.',
            });
            return { Tape: null, FlsRedactedFields: [], Issues: issues, EmbedTape: false };
        }

        if (!isLiveSourceEntity(tape.SourceEntity)) {
            const rescrubbed = RescrubRunTape(tape, request.RedactionProfileId);
            const snapshot = snapshotAsEmbeddedReplayTape(rescrubbed.Tape, tape.SourceEntity, tape.SourceRunId);
            if (!this.interpreter.VerifyTapeDigest(snapshot)) {
                issues.push({
                    Code: 'TAPE_DIGEST_INVALID',
                    Field: 'Tape.SourceDigestSha256',
                    Severity: 'error',
                    Message: 'Embedded replay snapshot failed SHA-256 integrity verification.',
                });
                return { Tape: null, FlsRedactedFields: [], Issues: issues, EmbedTape: false };
            }
            return {
                Tape: snapshot,
                FlsRedactedFields: snapshot.Redaction.FlsRedactedFields,
                Issues: issues,
                EmbedTape: true,
            };
        }

        const loaded = await LoadAndBuildRunTape({
            SourceEntity: tape.SourceEntity,
            SourceRunId: tape.SourceRunId.trim(),
            Provider: context.Provider,
            ContextUser: context.ContextUser,
            RedactionProfileId: request.RedactionProfileId,
            IncludeSteps: true,
        });
        if (!loaded) {
            issues.push({
                Code: 'SOURCE_NOT_FOUND',
                Field: 'Tape.SourceRunId',
                Severity: 'error',
                Message: `Source run '${tape.SourceEntity}/${tape.SourceRunId}' was not found or is not accessible.`,
            });
            return { Tape: null, FlsRedactedFields: [], Issues: issues, EmbedTape: false };
        }

        if (tape.Fidelity === 'DecisionFork') {
            const verified = await ReconstructAndVerifyForkedTape(tape, loaded.Tape);
            if (!verified.Verified || !verified.ServerForkedTape) {
                issues.push({
                    Code: 'TAPE_PROVENANCE_MISMATCH',
                    Field: 'Tape.SourceDigestSha256',
                    Severity: 'error',
                    Message: verified.Reason ?? 'Forked tape does not match the authoritative server-reconstructed decision fork.',
                });
                return { Tape: null, FlsRedactedFields: [], Issues: issues, EmbedTape: false };
            }
            const snapshot = snapshotAsEmbeddedReplayTape(verified.ServerForkedTape, tape.SourceEntity, tape.SourceRunId);
            if (!this.interpreter.VerifyTapeDigest(snapshot)) {
                issues.push({
                    Code: 'TAPE_DIGEST_INVALID',
                    Field: 'Tape.SourceDigestSha256',
                    Severity: 'error',
                    Message: 'Embedded forked replay snapshot failed SHA-256 integrity verification.',
                });
                return { Tape: null, FlsRedactedFields: [], Issues: issues, EmbedTape: false };
            }
            return {
                Tape: snapshot,
                FlsRedactedFields: Array.from(new Set([
                    ...loaded.RedactedFieldNames,
                    ...snapshot.Redaction.FlsRedactedFields,
                ])),
                Issues: issues,
                EmbedTape: true,
            };
        }

        if (loaded.Tape.SourceDigestSha256 !== tape.SourceDigestSha256) {
            issues.push({
                Code: 'TAPE_PROVENANCE_MISMATCH',
                Field: 'Tape.SourceDigestSha256',
                Severity: 'error',
                Message: 'Supplied live-run tape does not match the authoritative server-built run tape.',
            });
            return { Tape: null, FlsRedactedFields: [], Issues: issues, EmbedTape: false };
        }

        return {
            Tape: loaded.Tape,
            FlsRedactedFields: loaded.RedactedFieldNames,
            Issues: issues,
            EmbedTape: false,
        };
    }

    private buildScrubbedDraft(
        request: PromotionRequest,
        tape: RunTape,
        flsRedactedFields: string[],
        embedTape: boolean,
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

        const trimmedApprovalId = typeof request.ApprovalRequestId === 'string' && IsValidUUID(request.ApprovalRequestId.trim())
            ? request.ApprovalRequestId.trim()
            : undefined;
        const sourceAttribution: NonNullable<MJTestSuiteTestEntity_ITestRunConfiguration['sourceAttribution']> = {
            origin,
            sourceRunId: tape.SourceRunId,
            ...(trimmedApprovalId ? { approvalRequestId: trimmedApprovalId } : {}),
        };

        const profileId = request.RedactionProfileId?.trim() || tape.RedactionProfileId || DEFAULT_REDACTION_PROFILE_ID;
        const callerConfig = request.Configuration && typeof request.Configuration === 'object' && !Array.isArray(request.Configuration)
            ? request.Configuration
            : undefined;
        const scrubbedTrials = callerConfig?.trials !== undefined
            ? ScrubPromotionObject(
                scrubber,
                ToRunTapeValue(callerConfig.trials) as Record<string, RunTapeValue>,
                'draft.configuration.trials',
                acc,
            )
            : undefined;

        const baseConfig: MJTestEntity_ITestConfiguration = {
            schemaVersion: typeof callerConfig?.schemaVersion === 'number'
                ? callerConfig.schemaVersion
                : PROMOTION_SCHEMA_VERSION,
            ...(scrubbedTrials !== undefined ? { trials: scrubbedTrials as MJTestEntity_ITestConfiguration['trials'] } : {}),
            replay: {
                mode: 'RecordedReplay',
                sourceEntity: tape.SourceEntity,
                sourceRunId: tape.SourceRunId,
                sourceDigestSha256: tape.SourceDigestSha256,
                redactionProfileId: profileId,
            },
            ...(embedTape ? { tape } : {}),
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

    private async findExistingSuiteLink(
        suiteId: string,
        testId: string,
        context: PromotionExecutionContext,
    ): Promise<{ SuiteTestId: string | null; Cohort: PromotionCohort | null }> {
        const rv = RunView.FromMetadataProvider(context.Provider);
        const linkRes = await rv.RunView<{ ID: string; Configuration?: string | null }>({
            EntityName: 'MJ: Test Suite Tests',
            Fields: ['ID', 'Configuration'],
            ExtraFilter: `SuiteID='${EscapeSQLString(suiteId)}' AND TestID='${EscapeSQLString(testId)}'`,
            MaxRows: 1,
            ResultType: 'simple',
        }, context.ContextUser);
        const row = linkRes.Success ? linkRes.Results?.[0] : undefined;
        return {
            SuiteTestId: row?.ID ?? null,
            Cohort: parseSuiteCohort(row?.Configuration),
        };
    }

    private async findExistingDuplicate(
        idempotencyKey: string,
        sourceDigestSha256: string,
        targetSuiteId: string | null,
        context: PromotionExecutionContext,
    ): Promise<DuplicateMatch> {
        const rv = RunView.FromMetadataProvider(context.Provider);
        const deterministicId = DeriveDeterministicPromotionTestId(sourceDigestSha256);
        const safeId = EscapeSQLString(deterministicId);
        const safeKey = EscapeSQLString(idempotencyKey);
        const safeDigest = EscapeSQLString(sourceDigestSha256);
        const res = await rv.RunView<{ ID: string; Status?: PromotionTestStatus; Configuration: string | null }>({
            EntityName: 'MJ: Tests',
            Fields: ['ID', 'Status', 'Configuration'],
            ExtraFilter: `ID='${safeId}' OR Configuration LIKE '%${safeKey}%' OR Configuration LIKE '%${safeDigest}%'`,
            MaxRows: MAX_DUPLICATE_SCAN_ROWS,
            ResultType: 'simple',
        }, context.ContextUser);

        if (!res.Success || !res.Results || res.Results.length === 0) {
            return {
                ExistingTestId: null,
                ExistingTestStatus: null,
                ExistingSuiteTestId: null,
                ExistingSuiteTestCohort: null,
            };
        }

        let matchedTestId: string | null = null;
        let matchedTestStatus: PromotionTestStatus | null = null;
        for (const row of res.Results) {
            if (UUIDsEqual(row.ID, deterministicId)) {
                matchedTestId = row.ID;
                matchedTestStatus = row.Status ?? null;
                break;
            }
            if (!row.Configuration) {
                continue;
            }
            try {
                const parsed = JSON.parse(row.Configuration) as MJTestEntity_ITestConfiguration;
                if (parsed.idempotencyKey === idempotencyKey || parsed.replay?.sourceDigestSha256 === sourceDigestSha256) {
                    matchedTestId = row.ID;
                    matchedTestStatus = row.Status ?? null;
                    break;
                }
            } catch {
                // Ignore malformed historical Configuration JSON during duplicate scanning.
            }
        }

        if (!matchedTestId || !targetSuiteId || !IsValidUUID(targetSuiteId)) {
            return {
                ExistingTestId: matchedTestId,
                ExistingTestStatus: matchedTestStatus,
                ExistingSuiteTestId: null,
                ExistingSuiteTestCohort: null,
            };
        }

        const link = await this.findExistingSuiteLink(targetSuiteId, matchedTestId, context);
        return {
            ExistingTestId: matchedTestId,
            ExistingTestStatus: matchedTestStatus,
            ExistingSuiteTestId: link.SuiteTestId,
            ExistingSuiteTestCohort: link.Cohort,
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
