/**
 * @fileoverview Server-side D41 blind-recommendation withholding for
 * `MJ: AI Agent Learning Cycle Proposals` (Finding 595).
 *
 * When a proposal was selected into the D41 blind sample (`ReviewBrief.IsRecommendationHidden === true`)
 * AND has not yet been settled (`Status` is `'Draft'` or `'Awaiting Approval'`), this module
 * withholds `AIReviewerDecision`, `AIReviewerRationale`, `AIReviewerConfidence`, `AIReviewerModelID`,
 * and `ReviewBrief.Recommendation` on the server before returning rows to ANY human caller
 * (including `Owner` stewards). Once settled (`Applied`, `Rejected`, `Rolled Back`), full stored
 * fields are returned for post-hoc audit and blind-sample agreement measurement.
 *
 * Only the server system user (`WellKnownUserSource.IsSystemUser`) or an active internal
 * `ServerOperationScopeManager` proposal governance frame sees unredacted fields while unsettled.
 *
 * @module @memberjunction/core-entities-server
 */

import {
    BaseEntity,
    GetDataHooks,
    Metadata,
    RegisterDataHook,
    ServerOperationScopeManager,
    WellKnownUserSource,
    type IMetadataProvider,
    type PostRunViewHook,
    type PreRunViewHook,
    type RunViewParams,
    type RunViewResult,
    type UserInfo,
} from '@memberjunction/core';
import {
    GRAPH_PROPOSAL_AI_REVIEW_STAMP_OPERATION,
    GRAPH_PROPOSAL_OVERRULE_STAMP_OPERATION,
    GRAPH_PROPOSAL_SCORE_STAMP_OPERATION,
    GRAPH_PROPOSAL_SETTLEMENT_OPERATION,
    GRAPH_PROPOSAL_VERIFICATION_STAMP_OPERATION,
    GRAPH_PROPOSAL_WITHDRAW_OPERATION,
    PROPOSAL_LEDGER_ENTITY,
    type MJAIAgentLearningCycleProposalEntity,
} from '@memberjunction/core-entities';
import { SafeJSONParse } from '@memberjunction/global';
import { EntityNamesMatch, ResolveTargetEntityNameAsync, StripSyntheticFieldsFromRow } from './ArtifactSecurityHookHelpers';

const BLIND_SAMPLE_REDACTED_FIELDS = [
    'AIReviewerDecision',
    'AIReviewerRationale',
    'AIReviewerConfidence',
    'AIReviewerModelID',
] as const;

const BLIND_SAMPLE_TRIGGER_FIELDS = new Set<string>([
    ...BLIND_SAMPLE_REDACTED_FIELDS,
    'ReviewBrief',
]);

const UNSETTLED_STATUSES = new Set<string>(['Draft', 'Awaiting Approval']);

const SERVER_INTERNAL_PROPOSAL_OPS = [
    GRAPH_PROPOSAL_AI_REVIEW_STAMP_OPERATION,
    GRAPH_PROPOSAL_SETTLEMENT_OPERATION,
    GRAPH_PROPOSAL_OVERRULE_STAMP_OPERATION,
    GRAPH_PROPOSAL_SCORE_STAMP_OPERATION,
    GRAPH_PROPOSAL_VERIFICATION_STAMP_OPERATION,
    GRAPH_PROPOSAL_WITHDRAW_OPERATION,
] as const;

const syntheticFieldsByParams = new WeakMap<RunViewParams, string[]>();

interface ReviewBriefBlindEnvelope {
    IsRecommendationHidden?: boolean;
    Recommendation?: unknown;
    DisplayedRecommendation?: unknown;
    [key: string]: unknown;
}

/** True when `reviewBriefJson` encodes a D41 blind-sampled review (`IsRecommendationHidden === true`). */
export function IsProposalBlindSampled(reviewBriefJson: string | null | undefined): boolean {
    if (!reviewBriefJson || typeof reviewBriefJson !== 'string') {
        return false;
    }
    const parsed = SafeJSONParse<ReviewBriefBlindEnvelope>(reviewBriefJson);
    return parsed?.IsRecommendationHidden === true;
}

/**
 * True when blind-sample AI recommendation fields MUST be withheld on the server for `contextUser`
 * (Finding 595). Applies to ALL human users including `Owner` stewards; bypassed ONLY for the
 * system user or an active server-engine governance scope.
 */
export function ShouldWithholdBlindSampledProposal(
    status: string | null | undefined,
    reviewBriefJson: string | null | undefined,
    contextUser: UserInfo | undefined,
): boolean {
    if (!status || !UNSETTLED_STATUSES.has(status)) {
        return false;
    }
    if (!IsProposalBlindSampled(reviewBriefJson)) {
        return false;
    }
    if (contextUser && WellKnownUserSource.Instance.IsSystemUser(contextUser)) {
        return false;
    }
    const internalFrame = ServerOperationScopeManager.Instance.GetActiveOperationFrame(
        SERVER_INTERNAL_PROPOSAL_OPS,
        PROPOSAL_LEDGER_ENTITY,
    );
    if (internalFrame && internalFrame.source === 'ServerEngine') {
        return false;
    }
    return true;
}

function redactReviewBriefJson(reviewBriefJson: string | null | undefined): string | null {
    if (!reviewBriefJson || typeof reviewBriefJson !== 'string') {
        return null;
    }
    const parsed = SafeJSONParse<ReviewBriefBlindEnvelope>(reviewBriefJson);
    if (!parsed || typeof parsed !== 'object') {
        return reviewBriefJson;
    }
    return JSON.stringify({
        ...parsed,
        Recommendation: null,
        DisplayedRecommendation: null,
        IsRecommendationHidden: true,
    });
}

function readRowField(row: unknown, fieldName: string): string | null {
    if (!row || typeof row !== 'object') {
        return null;
    }
    if (row instanceof BaseEntity) {
        const f = row.GetFieldByName(fieldName);
        return typeof f?.Value === 'string' ? f.Value : null;
    }
    const val = (row as Record<string, unknown>)[fieldName];
    return typeof val === 'string' ? val : null;
}

/** Redacts blind-sampled AI recommendation fields in-place on a loaded `MJAIAgentLearningCycleProposalEntity`. */
export function RedactBlindSampledProposalEntity(entity: MJAIAgentLearningCycleProposalEntity): void {
    const redactedBrief = redactReviewBriefJson(entity.ReviewBrief);
    entity.AIReviewerDecision = null;
    entity.AIReviewerRationale = null;
    entity.AIReviewerConfidence = null;
    entity.AIReviewerModelID = null;
    if (redactedBrief !== null) {
        entity.ReviewBrief = redactedBrief;
    }
    for (const fieldName of [...BLIND_SAMPLE_REDACTED_FIELDS, 'ReviewBrief']) {
        const field = entity.GetFieldByName(fieldName);
        if (field) {
            field.ResetOldValue();
        }
    }
}

/** Returns a redacted copy of a plain RunView row, or redacts a `BaseEntity` row in-place. */
export function RedactBlindSampledProposalRow(row: unknown): unknown {
    if (!row || typeof row !== 'object') {
        return row;
    }
    if (row instanceof BaseEntity) {
        RedactBlindSampledProposalEntity(row as MJAIAgentLearningCycleProposalEntity);
        return row;
    }
    const copy: Record<string, unknown> = { ...(row as Record<string, unknown>) };
    for (const fieldName of BLIND_SAMPLE_REDACTED_FIELDS) {
        if (fieldName in copy) {
            copy[fieldName] = null;
        }
    }
    if ('ReviewBrief' in copy && typeof copy['ReviewBrief'] === 'string') {
        copy['ReviewBrief'] = redactReviewBriefJson(copy['ReviewBrief']);
    }
    return copy;
}

/**
 * `PreRunView` hook ensuring narrow-`Fields` queries on `MJ: AI Agent Learning Cycle Proposals`
 * that request any AI reviewer column also fetch `Status` and `ReviewBrief` so `PostRunView`
 * can enforce D41 blind-sample withholding (Finding 595).
 */
export const CanonProposalBlindSamplePreRunViewHook: PreRunViewHook = async (
    params: RunViewParams,
    contextUser: UserInfo | undefined,
    hookProvider?: IMetadataProvider,
): Promise<RunViewParams> => {
    if (!params || !contextUser || WellKnownUserSource.Instance.IsSystemUser(contextUser)) {
        return params;
    }
    const provider = hookProvider ?? Metadata.Provider;
    if (!provider || provider.ProviderType !== 'Database') {
        return params;
    }
    const entityName = await ResolveTargetEntityNameAsync(params, provider, contextUser);
    if (!entityName || !EntityNamesMatch(entityName, PROPOSAL_LEDGER_ENTITY, provider)) {
        return params;
    }
    if (!Array.isArray(params.Fields) || params.Fields.length === 0) {
        return params;
    }
    const requestsAnyAIReviewerField = params.Fields.some((f) => BLIND_SAMPLE_TRIGGER_FIELDS.has(f));
    if (!requestsAnyAIReviewerField) {
        return params;
    }
    const existing = new Set(params.Fields);
    const needed: string[] = [];
    if (!existing.has('Status')) needed.push('Status');
    if (!existing.has('ReviewBrief')) needed.push('ReviewBrief');
    if (needed.length === 0) {
        return params;
    }
    const originalFields = [...params.Fields];
    const cloned: RunViewParams = { ...params, Fields: [...params.Fields, ...needed] };
    syntheticFieldsByParams.set(cloned, originalFields);
    return cloned;
};

/**
 * `PostRunView` hook enforcing server-side D41 blind-sample withholding for ALL non-system callers
 * (including `Owner` stewards) on unsettled proposals (Finding 595).
 */
export const CanonProposalBlindSamplePostRunViewHook: PostRunViewHook = async (
    params: RunViewParams,
    result: RunViewResult<unknown>,
    contextUser: UserInfo | undefined,
    hookProvider?: IMetadataProvider,
): Promise<RunViewResult<unknown>> => {
    const originalFields = syntheticFieldsByParams.get(params);
    if (originalFields) {
        syntheticFieldsByParams.delete(params);
    }
    if (!result?.Success || !Array.isArray(result.Results) || result.Results.length === 0) {
        return result;
    }
    if (!contextUser || WellKnownUserSource.Instance.IsSystemUser(contextUser)) {
        return result;
    }
    const provider = hookProvider ?? Metadata.Provider;
    if (!provider || provider.ProviderType !== 'Database') {
        return result;
    }
    const entityName = await ResolveTargetEntityNameAsync(params, provider, contextUser);
    if (!entityName || !EntityNamesMatch(entityName, PROPOSAL_LEDGER_ENTITY, provider)) {
        return result;
    }

    let changed = false;
    const processed = result.Results.map((row) => {
        const status = readRowField(row, 'Status');
        const reviewBrief = readRowField(row, 'ReviewBrief');
        let nextRow = row;
        if (ShouldWithholdBlindSampledProposal(status, reviewBrief, contextUser)) {
            nextRow = RedactBlindSampledProposalRow(row);
            changed = true;
        }
        if (originalFields && nextRow && typeof nextRow === 'object') {
            nextRow = StripSyntheticFieldsFromRow(nextRow, originalFields);
            changed = true;
        }
        return nextRow;
    });
    return changed ? { ...result, Results: processed } : result;
};

/** Idempotently registers the D41 blind-sample withholding `PreRunView`/`PostRunView` hooks (Finding 595). */
export function EnsureCanonProposalBlindSampleHooksRegistered(): void {
    const preHooks = GetDataHooks<PreRunViewHook>('PreRunView');
    if (!preHooks.includes(CanonProposalBlindSamplePreRunViewHook)) {
        RegisterDataHook('PreRunView', CanonProposalBlindSamplePreRunViewHook);
    }
    const postHooks = GetDataHooks<PostRunViewHook>('PostRunView');
    if (!postHooks.includes(CanonProposalBlindSamplePostRunViewHook)) {
        RegisterDataHook('PostRunView', CanonProposalBlindSamplePostRunViewHook);
    }
}
