/**
 * @fileoverview Shared strongly-typed Remote Operation contracts and client-callable
 * `BaseRemotableOperation` shells for:
 * - `Testing.PreviewPromotion` (100% write-free preview & strict validation)
 * - `Testing.ApplyProposal` (atomic persistence with server-side re-validation & PII scrub)
 * - `Testing.ForkDecision` (restricted non-mutating Run Tape decision fork)
 *
 * Server implementations live in `@memberjunction/testing-engine` and register via
 * `@RegisterClass(BaseRemotableOperation, <KEY>)` — zero custom GraphQL resolvers needed.
 *
 * @module @memberjunction/testing-engine-base
 */

import { BaseRemotableOperation } from '@memberjunction/core';
import { IsValidUUID } from '@memberjunction/global';
import type {
    DecisionForkRequest,
    DecisionForkResult,
    PromotionApplyResult,
    PromotionPreviewResult,
    PromotionRequest,
} from './promotion-and-fork.types';

/** Canonical Remote Operation key for write-free promotion preview. */
export const TESTING_PREVIEW_PROMOTION_OPERATION_KEY = 'Testing.PreviewPromotion' as const;

/** Canonical Remote Operation key for applying a validated promotion proposal. */
export const TESTING_APPLY_PROPOSAL_OPERATION_KEY = 'Testing.ApplyProposal' as const;

/** Canonical Remote Operation key for executing a restricted non-mutating decision fork. */
export const TESTING_FORK_DECISION_OPERATION_KEY = 'Testing.ForkDecision' as const;

/** Minimal entity write allowlist for `Testing.ApplyProposal`. */
export const TESTING_APPLY_PROPOSAL_WRITE_ENTITIES: ReadonlyArray<string> = [
    'MJ: Tests',
    'MJ: Test Suite Tests',
];

/** Input payload for `Testing.PreviewPromotion`. */
export type TestingPreviewPromotionInput = PromotionRequest;

/** Output payload for `Testing.PreviewPromotion`. */
export type TestingPreviewPromotionOutput = PromotionPreviewResult;

/** Input payload for `Testing.ApplyProposal`. */
export type TestingApplyProposalInput = PromotionRequest;

/** Output payload for `Testing.ApplyProposal`. */
export type TestingApplyProposalOutput = PromotionApplyResult;

/** Input payload for `Testing.ForkDecision`. */
export type TestingForkDecisionInput = DecisionForkRequest;

/** Output payload for `Testing.ForkDecision`. */
export type TestingForkDecisionOutput = DecisionForkResult;

/**
 * Extracts fail-closed scope resource IDs from a promotion request.
 * Returns `[]` unless every referenced ID (`SourceRunId` or `Tape.SourceRunId`, and optional
 * `TargetSuiteId`) is a valid UUID.
 */
export function ExtractPromotionScopeResourceIds(input: PromotionRequest): string[] {
    const rawRunId = typeof input?.SourceRunId === 'string' && input.SourceRunId.trim().length > 0
        ? input.SourceRunId.trim()
        : (typeof input?.Tape?.SourceRunId === 'string' ? input.Tape.SourceRunId.trim() : '');
    if (!rawRunId || !IsValidUUID(rawRunId)) {
        return [];
    }
    const ids: string[] = [rawRunId];
    if (input?.TargetSuiteId !== undefined && input.TargetSuiteId !== null && input.TargetSuiteId !== '') {
        const suiteId = typeof input.TargetSuiteId === 'string' ? input.TargetSuiteId.trim() : '';
        if (!suiteId || !IsValidUUID(suiteId)) {
            return [];
        }
        ids.push(suiteId);
    }
    return ids;
}

/**
 * Extracts fail-closed scope resource IDs from a decision fork request.
 * Returns `[]` unless the source run ID (`SourceRunId` or `Tape.SourceRunId`) is a valid UUID.
 */
export function ExtractDecisionForkScopeResourceIds(input: DecisionForkRequest): string[] {
    const rawRunId = typeof input?.SourceRunId === 'string' && input.SourceRunId.trim().length > 0
        ? input.SourceRunId.trim()
        : (typeof input?.Tape?.SourceRunId === 'string' ? input.Tape.SourceRunId.trim() : '');
    if (!rawRunId || !IsValidUUID(rawRunId)) {
        return [];
    }
    return [rawRunId];
}

/**
 * Client-callable base class for `Testing.PreviewPromotion`.
 * Strictly write-free (`AuthorizedWriteEntities = []`).
 */
export class TestingPreviewPromotionOperation extends BaseRemotableOperation<
    TestingPreviewPromotionInput,
    TestingPreviewPromotionOutput
> {
    public readonly OperationKey = TESTING_PREVIEW_PROMOTION_OPERATION_KEY;
    public readonly RequiredScope = 'testing:read';
    public readonly AuthorizedWriteEntities: ReadonlyArray<string> = [];
    public readonly ExposeAsAgentTool = true;
    public readonly ExposeAsMCPTool = true;
    public readonly ToolDescription =
        'Builds and strictly validates a PII-scrubbed MJ: Tests promotion preview from a recorded run or Run Tape without performing any database writes.';
    public readonly ToolInputSchema = {
        type: 'object',
        properties: {
            SourceEntity: { type: 'string', enum: ['MJ: AI Agent Runs', 'MJ: AI Prompt Runs'] },
            SourceRunId: { type: 'string' },
            Origin: { type: 'string', enum: ['Manual', 'EvalArchitect', 'CanaryLoss', 'HarborImport'] },
            TargetSuiteId: { type: 'string' },
            Cohort: { type: 'string', enum: ['Active', 'HeldOut', 'Calibration'] },
            Name: { type: 'string' },
            Description: { type: 'string' },
            Status: { type: 'string', enum: ['Pending', 'Active', 'Disabled'] },
            Weight: { type: 'number' },
            IsGate: { type: 'boolean' },
            IsAdvisory: { type: 'boolean' },
        },
    };

    /** Promotion previews are forbidden over anonymous/scoped Magic Link sessions. */
    public override get DisallowMagicLinkScope(): boolean {
        return true;
    }

    /** Fail-closed scope declaration requiring valid UUIDs. */
    public override GetScopeResourceIds(input: TestingPreviewPromotionInput): string[] {
        return ExtractPromotionScopeResourceIds(input);
    }
}

/**
 * Client-callable base class for `Testing.ApplyProposal`.
 * Server subclass re-validates schema and re-runs PII scrubbing on every call.
 */
export class TestingApplyProposalOperation extends BaseRemotableOperation<
    TestingApplyProposalInput,
    TestingApplyProposalOutput
> {
    public readonly OperationKey = TESTING_APPLY_PROPOSAL_OPERATION_KEY;
    public readonly RequiredScope = 'testing:write';
    public readonly AuthorizedWriteEntities: ReadonlyArray<string> = TESTING_APPLY_PROPOSAL_WRITE_ENTITIES;
    public readonly ExposeAsAgentTool = false;
    public readonly ExposeAsMCPTool = false;
    public readonly ToolDescription =
        'Re-validates and atomically persists a manually approved, PII-scrubbed MJ: Tests record with optional MJ: Test Suite Tests membership and cohort assignment.';
    public readonly ToolInputSchema = {
        type: 'object',
        properties: {
            SourceEntity: { type: 'string', enum: ['MJ: AI Agent Runs', 'MJ: AI Prompt Runs'] },
            SourceRunId: { type: 'string' },
            Origin: { type: 'string', enum: ['Manual', 'EvalArchitect', 'CanaryLoss', 'HarborImport'] },
            TargetSuiteId: { type: 'string' },
            Cohort: { type: 'string', enum: ['Active', 'HeldOut', 'Calibration'] },
            Name: { type: 'string' },
            Description: { type: 'string' },
            Status: { type: 'string', enum: ['Pending', 'Active', 'Disabled'] },
            Weight: { type: 'number' },
            IsGate: { type: 'boolean' },
            IsAdvisory: { type: 'boolean' },
            IdempotencyKey: { type: 'string' },
            AllowDuplicate: { type: 'boolean' },
        },
    };

    /** Promotion writes are forbidden over anonymous/scoped Magic Link sessions. */
    public override get DisallowMagicLinkScope(): boolean {
        return true;
    }

    /** Fail-closed scope declaration requiring valid UUIDs. */
    public override GetScopeResourceIds(input: TestingApplyProposalInput): string[] {
        return ExtractPromotionScopeResourceIds(input);
    }
}

/**
 * Client-callable base class for `Testing.ForkDecision`.
 * Enforces non-destructive, zero-side-effect decision-fork replay.
 */
export class TestingForkDecisionOperation extends BaseRemotableOperation<
    TestingForkDecisionInput,
    TestingForkDecisionOutput
> {
    public readonly OperationKey = TESTING_FORK_DECISION_OPERATION_KEY;
    public readonly RequiredScope = 'testing:read';
    public readonly AuthorizedWriteEntities: ReadonlyArray<string> = [];
    public readonly ExposeAsAgentTool = true;
    public readonly ExposeAsMCPTool = true;
    public readonly ToolDescription =
        'Forks a PII-redacted Run Tape at a chosen step with swapped model/prompt/policy/skill overrides using strictly non-mutating replay semantics.';
    public readonly ToolInputSchema = {
        type: 'object',
        required: ['ForkedFromStep', 'SwappedOverrides'],
        properties: {
            SourceEntity: { type: 'string', enum: ['MJ: AI Agent Runs', 'MJ: AI Prompt Runs'] },
            SourceRunId: { type: 'string' },
            ForkedFromStep: { type: 'number' },
            SwappedOverrides: {
                type: 'object',
                properties: {
                    modelId: { type: 'string' },
                    promptId: { type: 'string' },
                    policyId: { type: 'string' },
                    skillIds: { type: 'array', items: { type: 'string' } },
                },
            },
            ExpectedBaseDigestSha256: { type: 'string' },
        },
    };

    /** Decision forks are forbidden over anonymous/scoped Magic Link sessions. */
    public override get DisallowMagicLinkScope(): boolean {
        return true;
    }

    /** Fail-closed scope declaration requiring a valid source run UUID. */
    public override GetScopeResourceIds(input: TestingForkDecisionInput): string[] {
        return ExtractDecisionForkScopeResourceIds(input);
    }
}
