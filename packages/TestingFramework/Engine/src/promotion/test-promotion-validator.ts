/**
 * @fileoverview Strict schema validator, PII-scrub helper, and deterministic idempotency
 * key builder for manual `MJ: Tests` promotion drafts.
 *
 * Always reuses A-S1's {@link PIIScrubber} and {@link VerifyRunTapeClean} — scrubbing is
 * never bypassed on any caller-supplied or derived field.
 *
 * @module @memberjunction/testing-engine
 */

import type { MJTestEntity_ITestConfiguration } from '@memberjunction/core-entities';
import { IsValidUUID } from '@memberjunction/global';
import type {
    PromotionCohort,
    PromotionOrigin,
    PromotionRedactionSummary,
    PromotionSchemaValidationIssue,
    PromotionTestStatus,
    RedactionHitsSummary,
    RunTape,
    RunTapeValue,
} from '@memberjunction/testing-engine-base';
import {
    CreateDefaultRedactionProfile,
    DEFAULT_REDACTION_PROFILE_ID,
    EmptyRedactionHits,
    PIIScrubber,
} from '../replay/pii-scrubber';
import {
    ComputeSha256Digest,
    ComputeStepDigest,
    ComputeTapeDigest,
} from '../replay/run-tape-builder';
import { VerifyRunTapeClean } from '../replay/replay-interpreter';

const SHA256_DIGEST_REGEX = /^sha256:[0-9a-f]{64}$/;
const MAX_TEST_NAME_LENGTH = 255; // Matches MJ: Tests.Name SQL column width nvarchar(255)
const MAX_TAG_LENGTH = 64; // Keeps tag chips compact and bounded in UI and metadata filters
const DEFAULT_SCHEMA_VERSION = 1; // Initial schemaVersion for promoted test Configuration objects

const ALLOWED_ORIGINS: ReadonlySet<PromotionOrigin> = new Set([
    'Manual',
    'EvalArchitect',
    'CanaryLoss',
    'HarborImport',
]);

const ALLOWED_COHORTS: ReadonlySet<PromotionCohort> = new Set([
    'Active',
    'HeldOut',
    'Calibration',
]);

/** Explicit allow-list of replay-safe `MJ: Test Types` names permitted during promotion. */
export const ALLOWED_PROMOTION_TYPE_NAMES: ReadonlySet<string> = new Set([
    'Recorded Replay',
]);

const ALLOWED_STATUSES: ReadonlySet<PromotionTestStatus> = new Set([
    'Pending',
    'Active',
    'Disabled',
]);

const ALLOWED_REPLAY_MODES: ReadonlySet<NonNullable<MJTestEntity_ITestConfiguration['replay']>['mode']> = new Set([
    'InspectOnly',
    'RecordedReplay',
    'DecisionFork',
    'SubstrateSandbox',
]);

const ALLOWED_SOURCE_ENTITIES: ReadonlySet<NonNullable<NonNullable<MJTestEntity_ITestConfiguration['replay']>['sourceEntity']>> = new Set([
    'MJ: AI Agent Runs',
    'MJ: AI Prompt Runs',
    'Import',
]);

/** Shape accepted by {@link ValidatePromotionDraft}. */
export interface PromotionDraftValidationInput {
    Name: string;
    Description: string;
    Status: PromotionTestStatus;
    TypeName: string;
    Tags: string[];
    InputDefinition: unknown;
    ExpectedOutcomes: unknown;
    Configuration: unknown;
    Origin: PromotionOrigin;
    TargetSuiteId: string | null;
    Cohort: PromotionCohort | null;
    Weight: number | null;
    IdempotencyKey: string;
    SourceDigestSha256: string;
    Redaction: PromotionRedactionSummary;
}

/**
 * Explicit allow-list of caller-supplied `request.Configuration` keys permitted during manual
 * test promotion. Driver/execution override keys (`tape`, `oracles`, `ReplayScript`,
 * `PendingReplayScript`, `stopAtStep`, etc.) and provenance keys (`replay`, `sourceAttribution`,
 * `idempotencyKey`, `promotionAudit`) are rejected.
 */
export const ALLOWED_CALLER_CONFIGURATION_KEYS: ReadonlySet<string> = new Set([
    'schemaVersion',
    'trials',
]);

/** Merge two redaction hit summaries without mutating either input. */
export function MergeRedactionHits(a: RedactionHitsSummary, b: RedactionHitsSummary): RedactionHitsSummary {
    return {
        Emails: a.Emails + b.Emails,
        Ssns: a.Ssns + b.Ssns,
        Tokens: a.Tokens + b.Tokens,
        ApiKeys: a.ApiKeys + b.ApiKeys,
        Phones: a.Phones + b.Phones,
        CreditCards: a.CreditCards + b.CreditCards,
        SecretFields: a.SecretFields + b.SecretFields,
        Custom: a.Custom + b.Custom,
        Total: a.Total + b.Total,
    };
}

/** Computes non-negative per-category delta between two cumulative hit snapshots (`after - before`). */
export function SubtractRedactionHits(after: RedactionHitsSummary, before: RedactionHitsSummary): RedactionHitsSummary {
    return {
        Emails: Math.max(0, after.Emails - before.Emails),
        Ssns: Math.max(0, after.Ssns - before.Ssns),
        Tokens: Math.max(0, after.Tokens - before.Tokens),
        ApiKeys: Math.max(0, after.ApiKeys - before.ApiKeys),
        Phones: Math.max(0, after.Phones - before.Phones),
        CreditCards: Math.max(0, after.CreditCards - before.CreditCards),
        SecretFields: Math.max(0, after.SecretFields - before.SecretFields),
        Custom: Math.max(0, after.Custom - before.Custom),
        Total: Math.max(0, after.Total - before.Total),
    };
}

/**
 * Derives a deterministic RFC 4122 v5 UUID from a canonical promotion deduplication key
 * (`SourceDigestSha256`) so concurrent `ApplyProposal` calls serialize on the `MJ: Tests`
 * primary key constraint.
 */
export function DeriveDeterministicPromotionTestId(dedupeKey: string): string {
    const digest = ComputeSha256Digest({
        kind: 'mj-test-promotion-id-v1',
        idempotencyKey: dedupeKey,
    });
    const hex = digest.slice('sha256:'.length, 'sha256:'.length + 32);
    const variantNibble = ((Number.parseInt(hex[16], 16) & 0x3) | 0x8).toString(16);
    return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-5${hex.slice(13, 16)}-${variantNibble}${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
}

/**
 * Validates caller-supplied `request.Configuration` against the explicit allow-list.
 * Returns blocking validation errors for non-objects or any disallowed/unknown key.
 */
export function ValidateCallerConfigurationOverride(rawConfig: unknown): PromotionSchemaValidationIssue[] {
    if (rawConfig === undefined || rawConfig === null) {
        return [];
    }
    if (!isPlainObject(rawConfig)) {
        return [{
            Code: 'INVALID_CONFIGURATION',
            Field: 'Configuration',
            Severity: 'error',
            Message: 'Configuration must be a plain JSON object.',
        }];
    }
    const issues: PromotionSchemaValidationIssue[] = [];
    for (const key of Object.keys(rawConfig)) {
        if (!ALLOWED_CALLER_CONFIGURATION_KEYS.has(key)) {
            issues.push({
                Code: 'DISALLOWED_CONFIGURATION_KEY',
                Field: `Configuration.${key}`,
                Severity: 'error',
                Message: `Configuration key '${key}' is not permitted in promotion requests. Allowed keys: ${Array.from(ALLOWED_CALLER_CONFIGURATION_KEYS).join(', ')}.`,
            });
        }
    }
    return issues;
}

/** Creates a fresh {@link PIIScrubber} for the requested (or default strict) profile. */
export function CreatePromotionScrubber(profileId?: string): PIIScrubber {
    const resolvedId = typeof profileId === 'string' && profileId.trim().length > 0
        ? profileId.trim()
        : DEFAULT_REDACTION_PROFILE_ID;
    return new PIIScrubber(CreateDefaultRedactionProfile(resolvedId));
}

/** Computes a deterministic SHA-256 idempotency key for a promoted source run/tape. */
export function ComputePromotionIdempotencyKey(params: {
    SourceEntity: string;
    SourceRunId: string;
    SourceDigestSha256: string;
    Origin: PromotionOrigin;
    TargetSuiteId?: string | null;
    ForkAtStep?: number;
}): string {
    return ComputeSha256Digest({
        kind: 'mj-test-promotion-v1',
        sourceEntity: params.SourceEntity,
        sourceRunId: params.SourceRunId.toLowerCase(),
        sourceDigestSha256: params.SourceDigestSha256,
        origin: params.Origin,
        targetSuiteId: params.TargetSuiteId ? params.TargetSuiteId.toLowerCase() : null,
        forkAtStep: params.ForkAtStep ?? null,
    });
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Converts an arbitrary JSON-compatible value into a {@link RunTapeValue}. */
export function ToRunTapeValue(value: unknown): RunTapeValue {
    if (value === null || value === undefined) {
        return null;
    }
    if (typeof value === 'string' || typeof value === 'boolean') {
        return value;
    }
    if (typeof value === 'number') {
        return Number.isFinite(value) ? value : String(value);
    }
    if (Array.isArray(value)) {
        return value.map((item) => ToRunTapeValue(item));
    }
    if (typeof value === 'object') {
        const result: Record<string, RunTapeValue> = {};
        for (const [k, v] of Object.entries(value)) {
            if (v !== undefined) {
                result[k] = ToRunTapeValue(v);
            }
        }
        return result;
    }
    return String(value);
}

/**
 * Deterministically scrubs a caller-supplied text value and aggregates delta hits/paths.
 */
export function ScrubPromotionText(
    scrubber: PIIScrubber,
    value: string,
    pathLabel: string,
    hitsAcc: { hits: RedactionHitsSummary; paths: string[]; verifiedClean: boolean },
): string {
    const beforeHits = scrubber.GetHits();
    const result = scrubber.ScrubValue(value, pathLabel);
    hitsAcc.hits = MergeRedactionHits(hitsAcc.hits, SubtractRedactionHits(result.Hits, beforeHits));
    for (const p of result.RedactedPaths) {
        if (!hitsAcc.paths.includes(p)) {
            hitsAcc.paths.push(p);
        }
    }
    if (!result.VerifiedClean) {
        hitsAcc.verifiedClean = false;
    }
    return typeof result.Value === 'string' ? result.Value : value;
}

/**
 * Deterministically scrubs a JSON object payload and aggregates delta hits/paths.
 */
export function ScrubPromotionObject(
    scrubber: PIIScrubber,
    value: Record<string, RunTapeValue>,
    pathLabel: string,
    hitsAcc: { hits: RedactionHitsSummary; paths: string[]; verifiedClean: boolean },
): Record<string, RunTapeValue> {
    const beforeHits = scrubber.GetHits();
    const result = scrubber.ScrubValue(value, pathLabel);
    hitsAcc.hits = MergeRedactionHits(hitsAcc.hits, SubtractRedactionHits(result.Hits, beforeHits));
    for (const p of result.RedactedPaths) {
        if (!hitsAcc.paths.includes(p)) {
            hitsAcc.paths.push(p);
        }
    }
    if (!result.VerifiedClean) {
        hitsAcc.verifiedClean = false;
    }
    return isPlainObject(result.Value) ? (result.Value as Record<string, RunTapeValue>) : {};
}

/**
 * Re-scrubs an incoming {@link RunTape} (used when a caller submits a pre-built tape) and
 * returns a clean copy plus updated redaction verification status and exact hit counts.
 * When rescrubbing modifies any content, step and tape digests are recomputed deterministically.
 */
export function RescrubRunTape(
    tape: RunTape,
    profileId?: string,
): { Tape: RunTape; Hits: RedactionHitsSummary; RedactedPaths: string[]; VerifiedClean: boolean; Modified: boolean } {
    const scrubber = CreatePromotionScrubber(profileId ?? tape.RedactionProfileId);
    let verifiedClean = true;

    const inputSummary = scrubber.ScrubValue(ToRunTapeValue(tape.InputSummary), 'tape.inputSummary');
    const outputSummary = scrubber.ScrubValue(ToRunTapeValue(tape.OutputSummary), 'tape.outputSummary');
    const metadataRes = scrubber.ScrubValue(ToRunTapeValue(tape.Metadata ?? {}), 'tape.metadata');
    if (!inputSummary.VerifiedClean || !outputSummary.VerifiedClean || !metadataRes.VerifiedClean) {
        verifiedClean = false;
    }

    let stepModified = false;
    const scrubbedSteps = tape.Steps.map((step, idx) => {
        const prefix = `tape.steps[${idx}]`;
        const hitsBeforeStep = scrubber.GetHits().Total;
        const nameRes = scrubber.ScrubValue(step.StepName, `${prefix}.stepName`);
        const input = scrubber.ScrubValue(ToRunTapeValue(step.Input), `${prefix}.input`);
        const output = scrubber.ScrubValue(ToRunTapeValue(step.Output), `${prefix}.output`);
        const start = scrubber.ScrubValue(ToRunTapeValue(step.PayloadAtStart), `${prefix}.payloadAtStart`);
        const end = scrubber.ScrubValue(ToRunTapeValue(step.PayloadAtEnd), `${prefix}.payloadAtEnd`);
        const errRes = step.ErrorMessage !== null
            ? scrubber.ScrubValue(step.ErrorMessage, `${prefix}.errorMessage`)
            : null;
        if (
            !nameRes.VerifiedClean
            || !input.VerifiedClean
            || !output.VerifiedClean
            || !start.VerifiedClean
            || !end.VerifiedClean
            || (errRes !== null && !errRes.VerifiedClean)
        ) {
            verifiedClean = false;
        }
        const hitsAfterStep = scrubber.GetHits().Total;
        const thisStepChanged = hitsAfterStep > hitsBeforeStep;
        if (thisStepChanged) {
            stepModified = true;
        }
        const updatedBase = {
            ...step,
            StepName: typeof nameRes.Value === 'string' ? nameRes.Value : step.StepName,
            Input: input.Value,
            Output: output.Value,
            PayloadAtStart: start.Value,
            PayloadAtEnd: end.Value,
            ErrorMessage: errRes === null ? null : (typeof errRes.Value === 'string' ? errRes.Value : step.ErrorMessage),
        };
        return {
            ...updatedBase,
            StepDigestSha256: thisStepChanged ? ComputeStepDigest(updatedBase) : step.StepDigestSha256,
        };
    });

    const newHits = scrubber.GetHits();
    const modified = newHits.Total > 0 || stepModified;
    const resolvedProfileId = tape.Redaction?.ProfileId || profileId || DEFAULT_REDACTION_PROFILE_ID;
    const recomputedDigest = modified
        ? ComputeTapeDigest(
            tape.SourceEntity,
            tape.SourceRunId,
            resolvedProfileId,
            inputSummary.Value,
            outputSummary.Value,
            scrubbedSteps,
        )
        : tape.SourceDigestSha256;

    const scrubbedTape: RunTape = {
        ...tape,
        SourceDigestSha256: recomputedDigest,
        InputSummary: inputSummary.Value,
        OutputSummary: outputSummary.Value,
        Metadata: isPlainObject(metadataRes.Value) ? (metadataRes.Value as Record<string, RunTapeValue>) : {},
        Steps: scrubbedSteps,
        Redaction: {
            ...tape.Redaction,
            ProfileId: resolvedProfileId,
            Hits: MergeRedactionHits(tape.Redaction?.Hits ?? EmptyRedactionHits(), newHits),
            RedactedPaths: Array.from(new Set([...(tape.Redaction?.RedactedPaths ?? []), ...scrubber.GetRedactedPaths()])),
            VerifiedClean: verifiedClean,
        },
    };
    const independentClean = VerifyRunTapeClean(scrubbedTape, scrubber);
    scrubbedTape.Redaction.VerifiedClean = verifiedClean && independentClean;
    return {
        Tape: scrubbedTape,
        Hits: scrubbedTape.Redaction.Hits,
        RedactedPaths: scrubbedTape.Redaction.RedactedPaths,
        VerifiedClean: scrubbedTape.Redaction.VerifiedClean,
        Modified: modified,
    };
}

function validateMetadataFields(
    input: PromotionDraftValidationInput,
    issues: PromotionSchemaValidationIssue[],
): void {
    const name = typeof input.Name === 'string' ? input.Name.trim() : '';
    if (!name) {
        issues.push({ Code: 'MISSING_NAME', Field: 'Name', Severity: 'error', Message: 'Promoted test Name is required.' });
    } else if (name.length > MAX_TEST_NAME_LENGTH) {
        issues.push({
            Code: 'NAME_TOO_LONG',
            Field: 'Name',
            Severity: 'error',
            Message: `Promoted test Name exceeds ${MAX_TEST_NAME_LENGTH} characters.`,
        });
    }
    if (!ALLOWED_STATUSES.has(input.Status)) {
        issues.push({
            Code: 'INVALID_STATUS',
            Field: 'Status',
            Severity: 'error',
            Message: `Invalid test Status '${String(input.Status)}'. Must be Pending, Active, or Disabled.`,
        });
    }
    if (!ALLOWED_ORIGINS.has(input.Origin)) {
        issues.push({
            Code: 'INVALID_ORIGIN',
            Field: 'Origin',
            Severity: 'error',
            Message: `Invalid sourceAttribution.origin '${String(input.Origin)}'.`,
        });
    }
    const normalizedTypeName = typeof input.TypeName === 'string' ? input.TypeName.trim() : '';
    if (!normalizedTypeName) {
        issues.push({
            Code: 'MISSING_TYPE',
            Field: 'TypeName',
            Severity: 'error',
            Message: 'Test TypeName is required.',
        });
    } else if (!ALLOWED_PROMOTION_TYPE_NAMES.has(normalizedTypeName)) {
        issues.push({
            Code: 'INVALID_TYPE',
            Field: 'TypeName',
            Severity: 'error',
            Message: `Test TypeName '${normalizedTypeName}' is not permitted for promotion. Allowed types: ${Array.from(ALLOWED_PROMOTION_TYPE_NAMES).join(', ')}.`,
        });
    }
    if (input.TargetSuiteId !== null && !IsValidUUID(input.TargetSuiteId)) {
        issues.push({
            Code: 'INVALID_SUITE_ID',
            Field: 'TargetSuiteId',
            Severity: 'error',
            Message: 'TargetSuiteId must be a valid UUID.',
        });
    }
    if (input.Cohort !== null && !ALLOWED_COHORTS.has(input.Cohort)) {
        issues.push({
            Code: 'INVALID_COHORT',
            Field: 'Cohort',
            Severity: 'error',
            Message: `Invalid Cohort '${String(input.Cohort)}'. Must be Active, HeldOut, or Calibration.`,
        });
    }
    if (input.Weight !== null && (typeof input.Weight !== 'number' || !Number.isFinite(input.Weight) || input.Weight <= 0)) {
        issues.push({
            Code: 'INVALID_WEIGHT',
            Field: 'Weight',
            Severity: 'error',
            Message: 'Weight must be a finite positive number.',
        });
    }
    for (const tag of input.Tags) {
        if (typeof tag !== 'string' || tag.trim().length === 0 || tag.length > MAX_TAG_LENGTH) {
            issues.push({
                Code: 'INVALID_TAG',
                Field: 'Tags',
                Severity: 'error',
                Message: `Each tag must be a non-empty string up to ${MAX_TAG_LENGTH} characters.`,
            });
            break;
        }
    }
}

function validateConfigurationObject(
    config: unknown,
    expectedDigest: string,
    issues: PromotionSchemaValidationIssue[],
): void {
    if (!isPlainObject(config)) {
        issues.push({
            Code: 'INVALID_CONFIGURATION',
            Field: 'Configuration',
            Severity: 'error',
            Message: 'Configuration must be a plain JSON object.',
        });
        return;
    }
    const schemaVersion = config.schemaVersion ?? DEFAULT_SCHEMA_VERSION;
    if (typeof schemaVersion !== 'number' || !Number.isInteger(schemaVersion) || schemaVersion < 1) {
        issues.push({
            Code: 'INVALID_SCHEMA_VERSION',
            Field: 'Configuration.schemaVersion',
            Severity: 'error',
            Message: 'Configuration.schemaVersion must be a positive integer.',
        });
    }
    const replay = config.replay;
    if (!isPlainObject(replay)) {
        issues.push({
            Code: 'MISSING_REPLAY_CONFIG',
            Field: 'Configuration.replay',
            Severity: 'error',
            Message: 'Configuration.replay provenance section is required for promoted tests.',
        });
    } else {
        const mode = replay.mode as NonNullable<MJTestEntity_ITestConfiguration['replay']>['mode'];
        if (!ALLOWED_REPLAY_MODES.has(mode)) {
            issues.push({
                Code: 'INVALID_REPLAY_MODE',
                Field: 'Configuration.replay.mode',
                Severity: 'error',
                Message: `Invalid replay mode '${String(replay.mode)}'.`,
            });
        }
        const sourceEntity = replay.sourceEntity as NonNullable<NonNullable<MJTestEntity_ITestConfiguration['replay']>['sourceEntity']>;
        if (!ALLOWED_SOURCE_ENTITIES.has(sourceEntity)) {
            issues.push({
                Code: 'INVALID_SOURCE_ENTITY',
                Field: 'Configuration.replay.sourceEntity',
                Severity: 'error',
                Message: `Invalid replay sourceEntity '${String(replay.sourceEntity)}'.`,
            });
        }
        const digest = typeof replay.sourceDigestSha256 === 'string' ? replay.sourceDigestSha256 : '';
        if (!SHA256_DIGEST_REGEX.test(digest)) {
            issues.push({
                Code: 'INVALID_SOURCE_DIGEST',
                Field: 'Configuration.replay.sourceDigestSha256',
                Severity: 'error',
                Message: 'sourceDigestSha256 must match sha256:<64 hex characters>.',
            });
        } else if (expectedDigest && digest !== expectedDigest) {
            issues.push({
                Code: 'DIGEST_MISMATCH',
                Field: 'Configuration.replay.sourceDigestSha256',
                Severity: 'error',
                Message: 'Configuration.replay.sourceDigestSha256 does not match the verified tape digest.',
            });
        }
        if (replay.forkAtStep !== undefined && (typeof replay.forkAtStep !== 'number' || !Number.isInteger(replay.forkAtStep) || replay.forkAtStep < 1)) {
            issues.push({
                Code: 'INVALID_FORK_STEP',
                Field: 'Configuration.replay.forkAtStep',
                Severity: 'error',
                Message: 'Configuration.replay.forkAtStep must be a positive integer.',
            });
        }
    }

    const attribution = config.sourceAttribution;
    if (!isPlainObject(attribution) || !ALLOWED_ORIGINS.has(attribution.origin as PromotionOrigin)) {
        issues.push({
            Code: 'INVALID_SOURCE_ATTRIBUTION',
            Field: 'Configuration.sourceAttribution.origin',
            Severity: 'error',
            Message: 'Configuration.sourceAttribution.origin must be Manual, EvalArchitect, CanaryLoss, or HarborImport.',
        });
    } else if (
        attribution.approvalRequestId !== undefined
        && attribution.approvalRequestId !== null
        && (typeof attribution.approvalRequestId !== 'string' || !IsValidUUID(attribution.approvalRequestId))
    ) {
        issues.push({
            Code: 'INVALID_APPROVAL_REQUEST_ID',
            Field: 'ApprovalRequestId',
            Severity: 'error',
            Message: 'ApprovalRequestId must be a valid UUID.',
        });
    }

    const trials = config.trials;
    if (trials !== undefined) {
        if (
            !isPlainObject(trials)
            || typeof trials.count !== 'number'
            || !Number.isInteger(trials.count)
            || trials.count < 1
            || typeof trials.maxConcurrency !== 'number'
            || !Number.isInteger(trials.maxConcurrency)
            || trials.maxConcurrency < 1
        ) {
            issues.push({
                Code: 'INVALID_TRIALS_CONFIG',
                Field: 'Configuration.trials',
                Severity: 'error',
                Message: 'Configuration.trials requires positive integer count and maxConcurrency.',
            });
        }
    }
}

function validatePayloadsAndPii(
    input: PromotionDraftValidationInput,
    scrubber: PIIScrubber,
    issues: PromotionSchemaValidationIssue[],
): void {
    if (!isPlainObject(input.InputDefinition)) {
        issues.push({
            Code: 'INVALID_INPUT_DEFINITION',
            Field: 'InputDefinition',
            Severity: 'error',
            Message: 'InputDefinition must be a plain JSON object.',
        });
    }
    if (!isPlainObject(input.ExpectedOutcomes)) {
        issues.push({
            Code: 'INVALID_EXPECTED_OUTCOMES',
            Field: 'ExpectedOutcomes',
            Severity: 'error',
            Message: 'ExpectedOutcomes must be a plain JSON object.',
        });
    }
    if (!SHA256_DIGEST_REGEX.test(input.SourceDigestSha256)) {
        issues.push({
            Code: 'INVALID_TAPE_DIGEST',
            Field: 'SourceDigestSha256',
            Severity: 'error',
            Message: 'SourceDigestSha256 must match sha256:<64 hex characters>.',
        });
    }
    if (!SHA256_DIGEST_REGEX.test(input.IdempotencyKey)) {
        issues.push({
            Code: 'INVALID_IDEMPOTENCY_KEY',
            Field: 'IdempotencyKey',
            Severity: 'error',
            Message: 'IdempotencyKey must be a canonical SHA-256 digest.',
        });
    }
    if (!input.Redaction?.VerifiedClean) {
        issues.push({
            Code: 'PII_VERIFICATION_FAILED',
            Field: 'Redaction.VerifiedClean',
            Severity: 'error',
            Message: 'Promoted draft failed PII redaction verification and cannot be saved.',
        });
    }
    const cleanChecks: Array<[string, unknown]> = [
        ['Name', input.Name],
        ['Description', input.Description],
        ['Tags', input.Tags],
        ['InputDefinition', input.InputDefinition],
        ['ExpectedOutcomes', input.ExpectedOutcomes],
        ['Configuration', input.Configuration],
    ];
    for (const [field, value] of cleanChecks) {
        if (!scrubber.VerifyClean(ToRunTapeValue(value))) {
            issues.push({
                Code: 'PII_RESIDUAL_DETECTED',
                Field: field,
                Severity: 'error',
                Message: `Residual PII or secret detected in '${field}' during post-scrub verification.`,
            });
        }
    }
}

/**
 * Runs strict schema, provenance, digest, and independent PII cleanliness validation
 * against a promotion draft. Returns all detected issues (errors block promotion).
 */
export function ValidatePromotionDraft(
    input: PromotionDraftValidationInput,
    scrubber?: PIIScrubber,
): PromotionSchemaValidationIssue[] {
    const issues: PromotionSchemaValidationIssue[] = [];
    const verifier = scrubber ?? CreatePromotionScrubber(input.Redaction?.ProfileId);
    validateMetadataFields(input, issues);
    validateConfigurationObject(input.Configuration, input.SourceDigestSha256, issues);
    validatePayloadsAndPii(input, verifier, issues);
    return issues;
}
