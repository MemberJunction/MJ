/**
 * @fileoverview Server-side D41 blind-recommendation withholding for
 * `MJ: AI Agent Learning Cycle Proposals` AND `MJ: Record Changes` (Findings 595, 736, 737, 738 & 740).
 *
 * Guarantees enforced for ALL non-system human callers (including `Owner` stewards):
 * 1. **Fail-closed on missing user or unparseable `ReviewBrief`** (Finding 740): malformed non-empty
 *    `ReviewBrief` text is treated as blind-sampled; `PostRunView` without `contextUser` returns 0 rows.
 * 2. **Predicate / sort / aggregate refusal** (Finding 738): `ExtraFilter`, `OrderBy`, and `Aggregates`
 *    referencing withheld AI reviewer columns (`AIReviewerDecision`, `AIReviewerRationale`,
 *    `AIReviewerConfidence`, `AIReviewerModelID`, `ReviewBrief`) are refused for non-system callers
 *    outside internal server-engine proposal scopes.
 * 3. **Direct `InnerLoad`, `RunView`, AND single-record GraphQL redaction** (Findings 595 & 736):
 *    withholds all 4 AI reviewer columns and strips `ReviewBrief.Recommendation` while unsettled
 *    (`Draft` / `Awaiting Approval`); reveals once settled (`Applied` / `Rejected` / `Rolled Back`).
 * 4. **Redacted-entity save guard** (Finding 740): marks blind-sample-redacted entity instances so
 *    `MJAIAgentLearningCycleProposalEntityServer` refuses human `Save()` calls that would otherwise
 *    overwrite stored DB columns with `null` when delta updates are off.
 * 5. **`MJ: Record Changes` redaction** (Finding 737): strips the withheld AI reviewer fields from
 *    `FullRecordJSON` / `ChangesJSON` and nulls `ChangesDescription` on change rows belonging to an
 *    unsettled blind-sampled proposal (including for `Owner` callers).
 *
 * @module @memberjunction/core-entities-server
 */

import {
    BaseEntity,
    GetDataHooks,
    LogError,
    Metadata,
    RegisterDataHook,
    RunView,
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
    ClassifyReviewBriefBlindSample,
    GRAPH_PROPOSAL_AI_REVIEW_STAMP_OPERATION,
    GRAPH_PROPOSAL_OVERRULE_STAMP_OPERATION,
    GRAPH_PROPOSAL_SCORE_STAMP_OPERATION,
    GRAPH_PROPOSAL_SETTLEMENT_OPERATION,
    GRAPH_PROPOSAL_VERIFICATION_STAMP_OPERATION,
    GRAPH_PROPOSAL_WITHDRAW_OPERATION,
    PROPOSAL_LEDGER_ENTITY,
    type MJAIAgentLearningCycleProposalEntity,
} from '@memberjunction/core-entities';
import { EscapeSQLString, GetGlobalObjectStore, SafeJSONParse, UUIDMap, UUIDSet, UUIDsEqual } from '@memberjunction/global';
import { EntityNamesMatch, ResolveTargetEntityNameAsync, StripSyntheticFieldsFromRow } from './ArtifactSecurityHookHelpers';
import { ExtractSingleRecordIdFromChange, ReadRecordChangeRowField } from './GraphRecordChangePayloadHelpers';
import { IsProtectedHookSystemUser } from './ProtectedEntityReadHookHelper';

export const BLIND_SAMPLE_REDACTED_FIELDS = [
    'AIReviewerDecision',
    'AIReviewerRationale',
    'AIReviewerConfidence',
    'AIReviewerModelID',
] as const;

const BLIND_SAMPLE_REDACTED_FIELDS_LOWER = new Set<string>(
    BLIND_SAMPLE_REDACTED_FIELDS.map((f) => f.toLowerCase()),
);

const BLIND_SAMPLE_TRIGGER_FIELDS = new Set<string>([
    ...BLIND_SAMPLE_REDACTED_FIELDS,
    'ReviewBrief',
]);

/** Case-insensitive SQL column reference pattern for D41 withheld columns (Finding 738). */
const WITHHELD_SQL_COLUMN_PATTERN =
    /\b(AIReviewerDecision|AIReviewerRationale|AIReviewerConfidence|AIReviewerModelID|ReviewBrief)\b/i;

const UNSETTLED_STATUSES = new Set<string>(['Draft', 'Awaiting Approval']);

const SERVER_INTERNAL_PROPOSAL_OPS = [
    GRAPH_PROPOSAL_AI_REVIEW_STAMP_OPERATION,
    GRAPH_PROPOSAL_SETTLEMENT_OPERATION,
    GRAPH_PROPOSAL_OVERRULE_STAMP_OPERATION,
    GRAPH_PROPOSAL_SCORE_STAMP_OPERATION,
    GRAPH_PROPOSAL_VERIFICATION_STAMP_OPERATION,
    GRAPH_PROPOSAL_WITHDRAW_OPERATION,
] as const;

const GLOBAL_KEY_REDACTED_ENTITIES = '__MJ_BLIND_SAMPLE_REDACTED_PROPOSAL_ENTITIES__';

const syntheticFieldsByParams = new WeakMap<RunViewParams, string[]>();

interface ReviewBriefBlindEnvelope {
    IsRecommendationHidden?: boolean;
    Recommendation?: unknown;
    DisplayedRecommendation?: unknown;
    [key: string]: unknown;
}

function getRedactedEntitiesSet(): WeakSet<object> {
    const store = GetGlobalObjectStore();
    if (store) {
        const existing = store[GLOBAL_KEY_REDACTED_ENTITIES];
        if (existing instanceof WeakSet) {
            return existing;
        }
        const created = new WeakSet<object>();
        store[GLOBAL_KEY_REDACTED_ENTITIES] = created;
        return created;
    }
    return new WeakSet<object>();
}

/** Marks an in-memory proposal entity instance as blind-sample redacted (Finding 740). */
export function MarkEntityBlindSampleRedacted(entity: object): void {
    getRedactedEntitiesSet().add(entity);
}

/** True when `entity` was loaded with D41 blind-sample redaction applied (Finding 740). */
export function IsEntityBlindSampleRedacted(entity: object): boolean {
    return getRedactedEntitiesSet().has(entity);
}

/** True when a trusted internal server-engine proposal governance scope is active. */
export function HasActiveServerInternalProposalScope(): boolean {
    const internalFrame = ServerOperationScopeManager.Instance.GetActiveOperationFrame(
        SERVER_INTERNAL_PROPOSAL_OPS,
        PROPOSAL_LEDGER_ENTITY,
    );
    return Boolean(internalFrame && internalFrame.source === 'ServerEngine');
}

/**
 * True when `reviewBriefJson` encodes a D41 blind-sampled review (`IsRecommendationHidden === true`)
 * OR is non-empty malformed/unparseable text (fail closed, Finding 740).
 */
export function IsProposalBlindSampled(reviewBriefJson: string | null | undefined): boolean {
    const kind = ClassifyReviewBriefBlindSample(reviewBriefJson);
    return kind === 'blind' || kind === 'invalid';
}

/**
 * True when blind-sample AI recommendation fields MUST be withheld on the server for `contextUser`
 * (Findings 595 & 740). Applies to ALL human users including `Owner` stewards AND fails closed when
 * `contextUser` is missing; bypassed ONLY for the system user or an active server-engine governance scope.
 */
export function ShouldWithholdBlindSampledProposal(
    status: string | null | undefined,
    reviewBriefJson: string | null | undefined,
    contextUser: UserInfo | undefined,
): boolean {
    if (contextUser && IsProtectedHookSystemUser(contextUser)) {
        return false;
    }
    if (HasActiveServerInternalProposalScope()) {
        return false;
    }
    // Fail closed when status is missing/unsettled and ReviewBrief is blind-sampled or unparseable.
    if (status && !UNSETTLED_STATUSES.has(status)) {
        return false;
    }
    if (!IsProposalBlindSampled(reviewBriefJson)) {
        return false;
    }
    return true;
}

/** Redacts `ReviewBrief` JSON (failing closed to a stripped blind envelope on unparseable input, Finding 740). */
export function RedactReviewBriefJsonForBlindSample(reviewBriefJson: string | null | undefined): string | null {
    if (!reviewBriefJson || typeof reviewBriefJson !== 'string') {
        return null;
    }
    const trimmed = reviewBriefJson.trim();
    if (trimmed.length === 0) {
        return null;
    }
    const parsed = SafeJSONParse<ReviewBriefBlindEnvelope>(trimmed);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        // Finding 740: fail closed on unparseable ReviewBrief so raw text can never leak.
        return JSON.stringify({
            IsRecommendationHidden: true,
            Recommendation: null,
            DisplayedRecommendation: null,
        });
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
    const rec = row as Record<string, unknown>;
    const direct = rec[fieldName];
    if (typeof direct === 'string') {
        return direct;
    }
    const lower = fieldName.toLowerCase();
    for (const [k, v] of Object.entries(rec)) {
        if (k.trim().toLowerCase() === lower && typeof v === 'string') {
            return v;
        }
    }
    return null;
}

/** Redacts blind-sampled AI recommendation fields in-place on a loaded `MJAIAgentLearningCycleProposalEntity` and marks it non-savable by humans (Finding 740). */
export function RedactBlindSampledProposalEntity(entity: MJAIAgentLearningCycleProposalEntity): void {
    const redactedBrief = RedactReviewBriefJsonForBlindSample(entity.ReviewBrief);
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
    MarkEntityBlindSampleRedacted(entity);
}

/** Mutates a plain single-record GraphQL object IN PLACE to redact D41 blind-sample fields (Finding 736). */
export function RedactBlindSampledProposalRecordInPlace(record: Record<string, unknown>): void {
    for (const key of Object.keys(record)) {
        const lower = key.trim().toLowerCase();
        if (BLIND_SAMPLE_REDACTED_FIELDS_LOWER.has(lower)) {
            record[key] = null;
        } else if (lower === 'reviewbrief' && typeof record[key] === 'string') {
            record[key] = RedactReviewBriefJsonForBlindSample(record[key] as string);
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
    RedactBlindSampledProposalRecordInPlace(copy);
    return copy;
}

/** Returns the first withheld column referenced by `params.ExtraFilter`, `params.OrderBy`, or `params.Aggregates`, or `null` (Finding 738). */
export function FindWithheldBlindSampleColumnInQueryParams(params: RunViewParams): string | null {
    if (typeof params.ExtraFilter === 'string' && params.ExtraFilter.length > 0) {
        const match = WITHHELD_SQL_COLUMN_PATTERN.exec(params.ExtraFilter);
        if (match) return match[1];
    }
    if (typeof params.OrderBy === 'string' && params.OrderBy.length > 0) {
        const match = WITHHELD_SQL_COLUMN_PATTERN.exec(params.OrderBy);
        if (match) return match[1];
    }
    if (Array.isArray(params.Aggregates)) {
        for (const agg of params.Aggregates) {
            if (agg && typeof agg.expression === 'string') {
                const match = WITHHELD_SQL_COLUMN_PATTERN.exec(agg.expression);
                if (match) return match[1];
            }
        }
    }
    return null;
}

/**
 * `PreRunView` hook for `MJ: AI Agent Learning Cycle Proposals`:
 * 1. Refuses `ExtraFilter`, `OrderBy`, or `Aggregates` referencing withheld AI reviewer columns
 *    from any non-system caller outside internal server-engine scopes (Finding 738).
 * 2. Ensures narrow-`Fields` queries requesting any AI reviewer column also fetch `Status` and
 *    `ReviewBrief` so `PostRunView` enforces D41 blind-sample withholding (Finding 595).
 */
export const CanonProposalBlindSamplePreRunViewHook: PreRunViewHook = async (
    params: RunViewParams,
    contextUser: UserInfo | undefined,
    hookProvider?: IMetadataProvider,
): Promise<RunViewParams> => {
    if (!params) {
        return params;
    }
    if ((contextUser && IsProtectedHookSystemUser(contextUser)) || HasActiveServerInternalProposalScope()) {
        return params;
    }
    const provider = hookProvider ?? contextUser?.OwningProvider ?? Metadata.Provider;
    if (!provider || provider.ProviderType !== 'Database') {
        return params;
    }
    const entityName = await ResolveTargetEntityNameAsync(params, provider, contextUser);
    if (!entityName || !EntityNamesMatch(entityName, PROPOSAL_LEDGER_ENTITY, provider)) {
        return params;
    }

    // Finding 738: refuse predicates, sorts, and aggregates on withheld columns from non-system callers.
    const referencedWithheld = FindWithheldBlindSampleColumnInQueryParams(params);
    if (referencedWithheld) {
        throw new Error(
            `Querying, filtering, sorting, or aggregating on '${referencedWithheld}' on ${PROPOSAL_LEDGER_ENTITY} is prohibited for non-system callers to protect D41 blind-sample confidentiality (Finding 738).`,
        );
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
 * (including `Owner` stewards) on unsettled proposals, failing closed if `contextUser` is missing
 * (Findings 595 & 740).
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
    if (contextUser && IsProtectedHookSystemUser(contextUser)) {
        return result;
    }
    if (HasActiveServerInternalProposalScope()) {
        return result;
    }
    const provider = hookProvider ?? contextUser?.OwningProvider ?? Metadata.Provider;
    if (!provider || provider.ProviderType !== 'Database') {
        return result;
    }
    const entityName = await ResolveTargetEntityNameAsync(params, provider, contextUser);
    if (!entityName || !EntityNamesMatch(entityName, PROPOSAL_LEDGER_ENTITY, provider)) {
        return result;
    }
    // Finding 740: fail CLOSED when contextUser is missing on a protected proposals query!
    if (!contextUser) {
        LogError('CanonProposalBlindSamplePostRunViewHook: missing contextUser on proposals read; failing closed.');
        return { ...result, Results: [], RowCount: 0, TotalRowCount: 0 };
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

// ---------------------------------------------------------------------------
// Finding 737: Withhold blind-sampled AI reviewer fields from MJ: Record Changes
// (applies to ALL non-system callers, INCLUDING Owner stewards!)
// ---------------------------------------------------------------------------

function stripBlindFieldsFromRecordChangeJson(raw: unknown, isChangesDelta: boolean): string | null {
    if (typeof raw !== 'string' || raw.trim().length === 0) {
        return typeof raw === 'string' ? raw : null;
    }
    const parsed = SafeJSONParse<Record<string, unknown>>(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        // Fail closed on unparseable JSON payload.
        return null;
    }
    const copy: Record<string, unknown> = { ...parsed };
    for (const key of Object.keys(copy)) {
        const lower = key.trim().toLowerCase();
        if (BLIND_SAMPLE_REDACTED_FIELDS_LOWER.has(lower)) {
            if (isChangesDelta) {
                delete copy[key];
            } else {
                copy[key] = null;
            }
        } else if (lower === 'reviewbrief') {
            if (isChangesDelta) {
                delete copy[key];
            } else if (typeof copy[key] === 'string') {
                copy[key] = RedactReviewBriefJsonForBlindSample(copy[key] as string);
            } else {
                copy[key] = null;
            }
        }
    }
    return JSON.stringify(copy);
}

/** Redacts withheld AI reviewer fields from a single `MJ: Record Changes` row (plain object or `BaseEntity`). */
export function RedactBlindSampledRecordChangeRow(row: unknown): unknown {
    if (!row || typeof row !== 'object') {
        return row;
    }
    const nextFull = stripBlindFieldsFromRecordChangeJson(ReadRecordChangeRowField(row, 'FullRecordJSON'), false);
    const nextChanges = stripBlindFieldsFromRecordChangeJson(ReadRecordChangeRowField(row, 'ChangesJSON'), true);

    if (row instanceof BaseEntity) {
        const fullField = row.GetFieldByName('FullRecordJSON');
        if (fullField && fullField.Value !== nextFull) {
            fullField.Value = nextFull;
            fullField.ResetOldValue();
        }
        const changesField = row.GetFieldByName('ChangesJSON');
        if (changesField && changesField.Value !== nextChanges) {
            changesField.Value = nextChanges;
            changesField.ResetOldValue();
        }
        const descField = row.GetFieldByName('ChangesDescription');
        if (descField && descField.Value != null) {
            descField.Value = null;
            descField.ResetOldValue();
        }
        return row;
    }

    const copy: Record<string, unknown> = { ...(row as Record<string, unknown>) };
    for (const key of Object.keys(copy)) {
        const lower = key.trim().toLowerCase();
        if (lower === 'fullrecordjson') {
            copy[key] = nextFull;
        } else if (lower === 'changesjson') {
            copy[key] = nextChanges;
        } else if (lower === 'changesdescription') {
            copy[key] = null;
        }
    }
    return copy;
}

/**
 * Evaluates a batch of `MJ: Record Changes` rows and redacts `FullRecordJSON`, `ChangesJSON`, and
 * `ChangesDescription` on any row whose `EntityID` is `MJ: AI Agent Learning Cycle Proposals` AND
 * whose live proposal is unsettled and blind-sampled (or cannot be verified — fail closed, Finding 737).
 * Applies to ALL non-system callers INCLUDING `Owner` stewards.
 */
export async function RedactBlindSampledRecordChangeRows(
    rows: readonly unknown[],
    contextUser: UserInfo | undefined,
    provider: IMetadataProvider,
): Promise<{ readonly Rows: unknown[]; readonly Changed: boolean }> {
    if (rows.length === 0) {
        return { Rows: [...rows], Changed: false };
    }
    if (contextUser && IsProtectedHookSystemUser(contextUser)) {
        return { Rows: [...rows], Changed: false };
    }
    if (HasActiveServerInternalProposalScope()) {
        return { Rows: [...rows], Changed: false };
    }
    const proposalEntity = provider.EntityByName?.(PROPOSAL_LEDGER_ENTITY);
    if (!proposalEntity) {
        return { Rows: [...rows], Changed: false };
    }

    const proposalRowIndices: Array<{ Index: number; ProposalID: string | null }> = [];
    const proposalIdsToLookup = new UUIDSet();
    for (let i = 0; i < rows.length; i++) {
        const entityId = String(ReadRecordChangeRowField(rows[i], 'EntityID') ?? '').trim();
        if (!entityId || !UUIDsEqual(entityId, proposalEntity.ID)) {
            continue;
        }
        const rawRecId = ReadRecordChangeRowField(rows[i], 'RecordID');
        const proposalId = ExtractSingleRecordIdFromChange(proposalEntity, typeof rawRecId === 'string' ? rawRecId : null);
        proposalRowIndices.push({ Index: i, ProposalID: proposalId });
        if (proposalId) {
            proposalIdsToLookup.Add(proposalId);
        }
    }

    if (proposalRowIndices.length === 0) {
        return { Rows: [...rows], Changed: false };
    }

    const liveStateByProposalId = new UUIDMap<{ Status: string | null; ReviewBrief: string | null }>();
    let lookupFailed = false;
    if (proposalIdsToLookup.Size > 0) {
        try {
            const systemUser = (await WellKnownUserSource.Instance.GetSystemUser(provider)) ?? contextUser;
            if (!systemUser) {
                lookupFailed = true;
            } else {
                const idList = Array.from(proposalIdsToLookup)
                    .map((id) => `'${EscapeSQLString(id)}'`)
                    .join(',');
                const liveParams: RunViewParams = {
                    EntityName: PROPOSAL_LEDGER_ENTITY,
                    Fields: ['ID', 'Status', 'ReviewBrief'],
                    ExtraFilter: `[ID] IN (${idList})`,
                    ResultType: 'simple',
                    IgnoreMaxRows: true,
                    BypassCache: true,
                };
                const liveRes = await RunView.FromMetadataProvider(provider).RunView<
                    Pick<MJAIAgentLearningCycleProposalEntity, 'ID' | 'Status' | 'ReviewBrief'>
                >(liveParams, systemUser);
                if (!liveRes.Success) {
                    LogError(
                        `CanonProposalRecordChangesBlindRedactor: failed loading live proposal states; failing closed: ${liveRes.ErrorMessage ?? 'unknown error'}`,
                    );
                    lookupFailed = true;
                } else {
                    for (const p of liveRes.Results ?? []) {
                        if (p.ID) {
                            liveStateByProposalId.Set(p.ID, {
                                Status: p.Status ?? null,
                                ReviewBrief: p.ReviewBrief ?? null,
                            });
                        }
                    }
                }
            }
        } catch (err: unknown) {
            LogError(
                `CanonProposalRecordChangesBlindRedactor: error loading live proposal states; failing closed: ${err instanceof Error ? err.message : String(err)}`,
            );
            lookupFailed = true;
        }
    }

    const out = [...rows];
    let changed = false;
    for (const item of proposalRowIndices) {
        const live = item.ProposalID ? liveStateByProposalId.Get(item.ProposalID) : undefined;
        // Fail closed when lookup failed, RecordID could not be extracted, or live proposal row is missing.
        const mustRedact =
            lookupFailed ||
            !item.ProposalID ||
            !live ||
            ShouldWithholdBlindSampledProposal(live.Status, live.ReviewBrief, contextUser);
        if (mustRedact) {
            out[item.Index] = RedactBlindSampledRecordChangeRow(out[item.Index]);
            changed = true;
        }
    }
    return { Rows: out, Changed: changed };
}

/**
 * Idempotently registers D41 blind-sample `PreRunView`/`PostRunView` hooks for
 * `MJ: AI Agent Learning Cycle Proposals` (Findings 595, 738 & 740).
 *
 * `MJ: Record Changes` blind-sample redaction (Finding 737) is invoked inside
 * `GraphRecordChangesPreRunViewHook` / `GraphRecordChangesPostRunViewHook` so a single
 * `MJ: Record Changes` hook pair owns synthetic-field projection and stripping without
 * hook-ordering or `params`-identity collisions.
 */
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
