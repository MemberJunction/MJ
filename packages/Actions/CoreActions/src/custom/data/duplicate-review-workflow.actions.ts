/**
 * @fileoverview First-class MJ Flow workflow step actions and orchestrator entrypoint for
 * **Catalog Item C5: Duplicate Detection Review and Governed Merge**
 * (`DataGovernance.DuplicateReviewWorkflow` ->
 * `'Data Governance: Duplicate Review and Governed Merge Workflow'`).
 *
 * Orchestrates duplicate-run triage (threshold partitioning, opt-in high-confidence auto-merge,
 * steward review routing, and finalization) as an inspectable, Studio-customizable MJ Flow while
 * keeping ALL vector/fuzzy scoring (`DuplicateRecordDetector`) and transactional FK-rewiring /
 * IS-A validation (`DatabaseProviderBase.MergeRecords`) strictly compiled in TypeScript.
 *
 * Zero entity record field payloads or PII travel through Flow payloads or action logs; every
 * step loads authorized rows by `DuplicateRunID` through the caller's provider and `ContextUser`.
 *
 * @module @memberjunction/core-actions
 */

import { ActionParam, ActionResultSimple, RunActionParams } from '@memberjunction/actions-base';
import { BaseAction } from '@memberjunction/actions';
import {
    ExecuteConfiguredFlowWorkflow,
    type ConfiguredFlowAgentRunner,
    type ExecuteConfiguredFlowWorkflowResult,
} from '@memberjunction/ai-agents';
import {
    BaseEntity,
    CompositeKey,
    DatabaseProviderBase,
    EntityInfo,
    IMetadataProvider,
    LogError,
    LogStatus,
    RecordMergeRequest,
    RunView,
    UserInfo,
} from '@memberjunction/core';
import {
    MJDuplicateRunDetailEntity,
    MJDuplicateRunDetailMatchEntity,
    MJDuplicateRunEntity,
    MJEntityDocumentEntity,
} from '@memberjunction/core-entities';
import { EscapeSQLString, IsValidUUID, RegisterClass, SafeJSONParse, UUIDMap, UUIDsEqual } from '@memberjunction/global';

/** Global `MJ: Application Settings.Name` pointing duplicate review at a custom or shipped Flow workflow. */
export const DUPLICATE_REVIEW_WORKFLOW_SETTING_NAME = 'DataGovernance.DuplicateReviewWorkflow';

/** Canonical shipped Flow workflow agent name used when `DataGovernance.DuplicateReviewWorkflow` is unset or blank. */
export const DEFAULT_DUPLICATE_REVIEW_WORKFLOW_NAME = 'Data Governance: Duplicate Review and Governed Merge Workflow';

/** Default high-confidence probability threshold for opt-in automatic merging (98% similarity per C5 governance policy). */
export const DEFAULT_DUPLICATE_AUTO_MERGE_THRESHOLD = 0.98; // C5 governance threshold: >= 0.98 qualifies for opt-in auto-merge

/** Default minimum probability threshold for routing candidate duplicates to steward review (80% similarity per C5 policy). */
export const DEFAULT_DUPLICATE_REVIEW_THRESHOLD = 0.80; // C5 governance threshold: 0.80..0.9799 routes to steward review

/** Canonical action driver names for the Duplicate Review and Governed Merge Flow steps. */
export const DUPLICATE_REVIEW_WORKFLOW_ACTION_NAMES = {
    RunWorkflow: 'Data Governance: Run Duplicate Review Workflow',
    EvaluateMatches: 'Data Governance: Evaluate Duplicate Run Matches',
    AutoMergeHighConfidence: 'Data Governance: Auto-Merge High Confidence Matches',
    RouteStewardReview: 'Data Governance: Route Steward Duplicate Review',
    FinalizeReview: 'Data Governance: Finalize Duplicate Review',
} as const;

/** Non-PII typed payload flowing through `Data Governance: Duplicate Review and Governed Merge Workflow`. */
export interface DuplicateReviewWorkflowPayload extends Record<string, unknown> {
    DuplicateRunID: string;
    AutoMergeThreshold?: number;
    ReviewThreshold?: number;
    AllowAutoMerge?: boolean;
    DryRun?: boolean;
    // Step 1 outputs
    EvaluationCompleted?: boolean;
    EvaluationBlocked?: boolean;
    TotalCandidateCount?: number;
    HighConfidenceCount?: number;
    StewardReviewCount?: number;
    IgnoredCount?: number;
    // Step 2 outputs
    AutoMergeCompleted?: boolean;
    AutoMergeBlocked?: boolean;
    AutoMergePartialFailure?: boolean;
    AutoMergedCount?: number;
    FailedMergeCount?: number;
    // Step 3 outputs
    StewardReviewCompleted?: boolean;
    StewardReviewBlocked?: boolean;
    StewardReviewPartialFailure?: boolean;
    StewardQueuedCount?: number;
    // Step 4 outputs
    ReviewFinalized?: boolean;
    OverallSuccess?: boolean;
}

/** Input accepted by {@link RunDuplicateReviewWorkflow}. */
export interface RunDuplicateReviewWorkflowInput {
    Provider: IMetadataProvider;
    ContextUser: UserInfo;
    Payload: DuplicateReviewWorkflowPayload;
    ApplicationID?: string | null;
    ExplicitSettingValue?: string | null;
    AbortSignal?: AbortSignal;
    RunAgent?: ConfiguredFlowAgentRunner<DuplicateReviewWorkflowPayload>;
    OnUnseededFallback?: () => Promise<DuplicateReviewWorkflowPayload>;
}

/** Parsed LLM per-field survivor choice stored in `MJ: Duplicate Run Detail Matches.LLMProposedFieldMap`. */
export interface ProposedFieldChoice {
    readonly FieldName: string;
    readonly SourceRecordID: string;
}

/** Loaded candidate match pairing a source detail row with a pending match row. */
export interface DuplicateMatchCandidate {
    readonly MatchID: string;
    readonly DetailID: string;
    readonly SourceRecordID: string;
    readonly MatchRecordID: string;
    readonly EffectiveScore: number;
    readonly MatchProbability: number;
    readonly LLMRecommendation: MJDuplicateRunDetailMatchEntity['LLMRecommendation'];
    readonly LLMConfidence: number | null;
    readonly ProposedSurvivorRecordID: string | null;
    readonly ProposedFieldMapRaw: string | null;
}

/** Governance policy resolved from the duplicate run's `MJ: Entity Documents` row (if configured). */
export interface DuplicateDocumentGovernancePolicy {
    readonly EnableLLMReasoning: boolean;
    readonly AutomationLevel: MJEntityDocumentEntity['AutomationLevel'] | null;
    readonly AbsoluteMatchThresholdFloor: number | null;
}

/** Partitioned candidate summary for a duplicate detection run. */
export interface DuplicateMatchPartition {
    readonly Entity: EntityInfo;
    readonly Policy: DuplicateDocumentGovernancePolicy | null;
    readonly HighConfidence: ReadonlyArray<DuplicateMatchCandidate>;
    readonly StewardReview: ReadonlyArray<DuplicateMatchCandidate>;
    readonly Ignored: ReadonlyArray<DuplicateMatchCandidate>;
}

/** Outcome returned by {@link DataGovernanceEvaluateDuplicateMatchesAction.EvaluateMatches}. */
export interface DuplicateEvaluationOutcome {
    Success: boolean;
    Blocked: boolean;
    TotalCandidateCount: number;
    HighConfidenceCount: number;
    StewardReviewCount: number;
    IgnoredCount: number;
    Message: string;
    ResultCode: string;
}

/** Outcome returned by {@link DataGovernanceAutoMergeHighConfidenceAction.ExecuteAutoMerges}. */
export interface DuplicateAutoMergeOutcome {
    Success: boolean;
    Blocked: boolean;
    PartialFailure: boolean;
    AutoMergedCount: number;
    FailedMergeCount: number;
    DeferredToStewardCount: number;
    Message: string;
    ResultCode: string;
}

/** Outcome returned by {@link DataGovernanceRouteStewardReviewAction.RouteStewardReview}. */
export interface DuplicateStewardReviewOutcome {
    Success: boolean;
    Blocked: boolean;
    PartialFailure: boolean;
    StewardQueuedCount: number;
    Message: string;
    ResultCode: string;
}

// ── Shared Helpers ──────────────────────────────────────────────────────────────────────────

function getParam(params: RunActionParams, name: string): ActionParam | undefined {
    const lower = name.toLowerCase();
    return params.Params?.find((p) => p.Name.trim().toLowerCase() === lower);
}

function getStringParam(params: RunActionParams, name: string): string | undefined {
    const raw = getParam(params, name)?.Value;
    if (raw == null) return undefined;
    const trimmed = String(raw).trim();
    return trimmed.length > 0 ? trimmed : undefined;
}

function getBooleanParam(params: RunActionParams, name: string, defaultValue: boolean): boolean {
    const raw = getParam(params, name)?.Value;
    if (raw == null) return defaultValue;
    if (typeof raw === 'boolean') return raw;
    if (typeof raw === 'number') return raw !== 0;
    const lower = String(raw).trim().toLowerCase();
    if (lower === 'true' || lower === '1' || lower === 'yes') return true;
    if (lower === 'false' || lower === '0' || lower === 'no') return false;
    return defaultValue;
}

function getNumberParam(params: RunActionParams, name: string, defaultValue: number): number {
    const raw = getParam(params, name)?.Value;
    if (raw == null || raw === '') return defaultValue;
    const parsed = typeof raw === 'number' ? raw : Number(raw);
    return Number.isFinite(parsed) ? parsed : defaultValue;
}

function clampThreshold(value: number, fallback: number): number {
    if (!Number.isFinite(value) || value <= 0 || value > 1) {
        return fallback;
    }
    return value;
}

function setOutputParam(params: RunActionParams, name: string, value: string | number | boolean): void {
    const existing = getParam(params, name);
    if (existing) {
        existing.Value = value;
        // FlowAgentType builds mapped inputs as Type='Input' and only extracts Type==='Output'||'Both'
        // back into the payload (flow-agent-type.ts:1583). Upgrade Input -> Both for two-way params!
        if (existing.Type === 'Input') {
            existing.Type = 'Both';
        }
    } else {
        params.Params.push({ Name: name, Value: value, Type: 'Output' });
    }
}

function resolveActionContext(
    params: RunActionParams,
    label: string,
): { readonly User: UserInfo; readonly Provider: IMetadataProvider } | { readonly ErrorResult: ActionResultSimple } {
    const user = params.ContextUser;
    const provider = params.Provider ?? user?.OwningProvider;
    if (!user || !provider) {
        return {
            ErrorResult: {
                Success: false,
                ResultCode: 'MISSING_CONTEXT',
                Message: `${label} requires an authenticated ContextUser with a metadata provider.`,
            },
        };
    }
    return { User: user, Provider: provider };
}

/**
 * Computes effective match confidence combining vector probability and optional LLM confidence.
 * When LLM confidence is present, takes the conservative minimum so weak LLM agreement cannot be
 * masked by high vector similarity (or vice versa).
 */
export function ComputeEffectiveDuplicateScore(
    matchProbability: number,
    llmConfidence: number | null | undefined,
): number {
    const base = Number.isFinite(matchProbability) ? matchProbability : 0;
    if (typeof llmConfidence === 'number' && Number.isFinite(llmConfidence)) {
        return Math.min(base, llmConfidence);
    }
    return base;
}

/**
 * Normalizes a {@link CompositeKey} into a case-folded comparison key so UUID casing differences
 * and prefixed (`ID|<guid>`) vs bare (`<guid>`) encodings compare identically.
 */
function canonicalCompositeKeyString(key: CompositeKey): string {
    return key.ToConcatenatedString().trim().toLowerCase();
}

/**
 * Returns true when `rawRef` (bare `<guid>`, prefixed `ID|<guid>`, URL segment, or composite
 * `", "`-joined `Values()` string produced by `DuplicateRecordDetector`) refers to `targetKey`.
 */
export function DoesRecordReferenceMatchKey(
    entity: EntityInfo,
    targetKey: CompositeKey,
    rawRef: string | null | undefined,
): boolean {
    const trimmed = rawRef?.trim();
    if (!trimmed) {
        return false;
    }
    if (targetKey.Values().trim().toLowerCase() === trimmed.toLowerCase()) {
        return true;
    }
    const parsedRef = CompositeKey.FromURLSegment(entity, trimmed);
    if (canonicalCompositeKeyString(parsedRef) === canonicalCompositeKeyString(targetKey)) {
        return true;
    }
    if (
        targetKey.KeyValuePairs.length === 1 &&
        parsedRef.KeyValuePairs.length === 1 &&
        IsValidUUID(String(targetKey.KeyValuePairs[0].Value ?? '')) &&
        IsValidUUID(String(parsedRef.KeyValuePairs[0].Value ?? ''))
    ) {
        return UUIDsEqual(String(targetKey.KeyValuePairs[0].Value), String(parsedRef.KeyValuePairs[0].Value));
    }
    return false;
}

/**
 * Resolves survivor and loser {@link CompositeKey}s for a duplicate pair, comparing prefixed
 * `RecordID`/`MatchRecordID` against bare or composite `LLMProposedSurvivorRecordID`.
 * Returns `null` when the pair is malformed or when a non-empty `ProposedSurvivorRecordID` matches
 * neither record in the pair (forcing Steward Review instead of deleting the wrong record).
 */
export function ResolveDuplicatePairKeys(
    entity: EntityInfo,
    candidate: Pick<DuplicateMatchCandidate, 'SourceRecordID' | 'MatchRecordID' | 'ProposedSurvivorRecordID'>,
): { readonly SurvivorKey: CompositeKey; readonly LoserKey: CompositeKey } | null {
    const sourceRaw = candidate.SourceRecordID.trim();
    const matchRaw = candidate.MatchRecordID.trim();
    if (!sourceRaw || !matchRaw) {
        return null;
    }
    const sourceKey = CompositeKey.FromURLSegment(entity, sourceRaw);
    const matchKey = CompositeKey.FromURLSegment(entity, matchRaw);
    if (canonicalCompositeKeyString(sourceKey) === canonicalCompositeKeyString(matchKey)) {
        return null;
    }

    const proposed = candidate.ProposedSurvivorRecordID?.trim();
    if (!proposed) {
        return { SurvivorKey: sourceKey, LoserKey: matchKey };
    }

    const matchesSource = DoesRecordReferenceMatchKey(entity, sourceKey, proposed);
    const matchesMatch = DoesRecordReferenceMatchKey(entity, matchKey, proposed);
    if (matchesMatch && !matchesSource) {
        return { SurvivorKey: matchKey, LoserKey: sourceKey };
    }
    if (matchesSource && !matchesMatch) {
        return { SurvivorKey: sourceKey, LoserKey: matchKey };
    }
    // Proposed survivor matched neither record (or matched ambiguously): refuse auto-merge.
    return null;
}

function parseProposedFieldChoices(raw: string | null | undefined): {
    readonly Valid: boolean;
    readonly Choices: ReadonlyArray<ProposedFieldChoice>;
} {
    if (!raw || raw.trim().length === 0) {
        return { Valid: true, Choices: [] };
    }
    const parsed = SafeJSONParse<unknown>(raw);
    if (!Array.isArray(parsed)) {
        return { Valid: false, Choices: [] };
    }
    const choices: ProposedFieldChoice[] = [];
    for (const item of parsed) {
        if (!item || typeof item !== 'object') {
            return { Valid: false, Choices: [] };
        }
        const fieldName = Reflect.get(item, 'FieldName');
        const sourceRecordId = Reflect.get(item, 'SourceRecordID');
        if (typeof fieldName !== 'string' || !fieldName.trim() || typeof sourceRecordId !== 'string' || !sourceRecordId.trim()) {
            return { Valid: false, Choices: [] };
        }
        choices.push({ FieldName: fieldName.trim(), SourceRecordID: sourceRecordId.trim() });
    }
    return { Valid: true, Choices: choices };
}

function isEntityDocumentPolicyAutoMergeEligible(
    candidate: DuplicateMatchCandidate,
    effectiveAutoMergeThreshold: number,
    policy: DuplicateDocumentGovernancePolicy | null,
): boolean {
    if (candidate.EffectiveScore < effectiveAutoMergeThreshold) {
        return false;
    }
    if (candidate.LLMRecommendation === 'NotDuplicate' || candidate.LLMRecommendation === 'Uncertain') {
        return false;
    }
    if (policy?.EnableLLMReasoning) {
        // Mirror DuplicateRecordDetector.IsAutoMergeEligible:
        // ReviewAll / LLMGated never auto-merge; AutoMergeAboveAbsolute requires an explicit 'Merge' verdict.
        if (policy.AutomationLevel !== 'AutoMergeAboveAbsolute') {
            return false;
        }
        if (candidate.LLMRecommendation !== 'Merge') {
            return false;
        }
    }
    return true;
}

/**
 * Loads a duplicate run (requiring `ProcessingStatus = 'Complete'` and non-rejected `ApprovalStatus`),
 * its `MJ: Entity Documents` governance policy, and partitions pending matches into `HighConfidence`,
 * `StewardReview`, and `Ignored` buckets strictly under `ContextUser` permissions.
 *
 * When `allowAutoMerge` is false (or entity/document policy forbids auto-merge, or a pair has an
 * unresolved survivor or malformed field map), strong matches are routed into `StewardReview` so
 * stewards never miss high-confidence duplicates.
 */
async function loadAndPartitionDuplicateRun(
    duplicateRunId: string,
    autoMergeThreshold: number,
    reviewThreshold: number,
    allowAutoMerge: boolean,
    user: UserInfo,
    provider: IMetadataProvider,
): Promise<{ readonly Partition: DuplicateMatchPartition } | { readonly Error: string }> {
    if (!IsValidUUID(duplicateRunId)) {
        return { Error: 'DuplicateRunID must be a valid UUID.' };
    }
    const rv = RunView.FromMetadataProvider(provider);
    const runRes = await rv.RunView<
        Pick<MJDuplicateRunEntity, 'ID' | 'EntityID' | 'EntityDocumentID' | 'ProcessingStatus' | 'ApprovalStatus'>
    >(
        {
            EntityName: 'MJ: Duplicate Runs',
            Fields: ['ID', 'EntityID', 'EntityDocumentID', 'ProcessingStatus', 'ApprovalStatus'],
            ExtraFilter: `ID = '${EscapeSQLString(duplicateRunId)}'`,
            MaxRows: 1,
            ResultType: 'simple',
        },
        user,
    );
    if (!runRes.Success) {
        return { Error: `Failed to load MJ: Duplicate Runs '${duplicateRunId}': ${runRes.ErrorMessage ?? 'unknown error'}` };
    }
    const runRow = runRes.Results[0];
    if (!runRow) {
        return { Error: `Duplicate run '${duplicateRunId}' was not found or is not accessible to the caller.` };
    }
    if (runRow.ProcessingStatus && runRow.ProcessingStatus !== 'Complete') {
        return {
            Error: `Duplicate run '${duplicateRunId}' has ProcessingStatus='${runRow.ProcessingStatus}' (must be 'Complete' before review/merge).`,
        };
    }
    if (runRow.ApprovalStatus === 'Rejected') {
        return {
            Error: `Duplicate run '${duplicateRunId}' has ApprovalStatus='Rejected' and cannot be reviewed or merged.`,
        };
    }

    const entity = provider.EntityByID(runRow.EntityID);
    if (!entity) {
        return { Error: `Target entity '${runRow.EntityID}' for duplicate run '${duplicateRunId}' was not found in metadata.` };
    }

    let docPolicy: DuplicateDocumentGovernancePolicy | null = null;
    if (runRow.EntityDocumentID && IsValidUUID(runRow.EntityDocumentID)) {
        const docRes = await rv.RunView<
            Pick<MJEntityDocumentEntity, 'ID' | 'EnableLLMReasoning' | 'AutomationLevel' | 'AbsoluteMatchThreshold'>
        >(
            {
                EntityName: 'MJ: Entity Documents',
                Fields: ['ID', 'EnableLLMReasoning', 'AutomationLevel', 'AbsoluteMatchThreshold'],
                ExtraFilter: `ID = '${EscapeSQLString(runRow.EntityDocumentID)}'`,
                MaxRows: 1,
                ResultType: 'simple',
            },
            user,
        );
        if (!docRes.Success) {
            return {
                Error: `Failed to load MJ: Entity Documents '${runRow.EntityDocumentID}' for governance policy: ${docRes.ErrorMessage ?? 'unknown error'}`,
            };
        }
        const docRow = docRes.Results[0];
        if (docRow) {
            const rawFloor = docRow.AbsoluteMatchThreshold;
            // Mirror MJDuplicateRunEntityServer: a 1.0 threshold is an unconfigured sentinel whose
            // server default floor is 0.95, preventing callers from lowering AutoMergeThreshold below 0.95.
            const FALLBACK_ABSOLUTE_THRESHOLD_FLOOR = 0.95; // Matches MJDuplicateRunEntityServer absolute threshold fallback
            const normalizedFloor =
                typeof rawFloor === 'number' && Number.isFinite(rawFloor) && rawFloor > 0 && rawFloor < 1
                    ? rawFloor
                    : FALLBACK_ABSOLUTE_THRESHOLD_FLOOR;
            docPolicy = {
                EnableLLMReasoning: Boolean(docRow.EnableLLMReasoning),
                AutomationLevel: docRow.AutomationLevel ?? null,
                AbsoluteMatchThresholdFloor: normalizedFloor,
            };
        }
    }

    // Never let a caller lower the auto-merge threshold below the entity document's configured absolute threshold.
    const effectiveAutoMergeThreshold = docPolicy?.AbsoluteMatchThresholdFloor != null
        ? Math.max(autoMergeThreshold, docPolicy.AbsoluteMatchThresholdFloor)
        : autoMergeThreshold;

    const detailsRes = await rv.RunView<Pick<MJDuplicateRunDetailEntity, 'ID' | 'DuplicateRunID' | 'RecordID' | 'MatchStatus'>>(
        {
            EntityName: 'MJ: Duplicate Run Details',
            Fields: ['ID', 'DuplicateRunID', 'RecordID', 'MatchStatus'],
            ExtraFilter: `DuplicateRunID = '${EscapeSQLString(duplicateRunId)}'`,
            IgnoreMaxRows: true,
            ResultType: 'simple',
        },
        user,
    );
    if (!detailsRes.Success) {
        return { Error: `Failed to load MJ: Duplicate Run Details: ${detailsRes.ErrorMessage ?? 'unknown error'}` };
    }

    const detailById = new UUIDMap<Pick<MJDuplicateRunDetailEntity, 'ID' | 'DuplicateRunID' | 'RecordID' | 'MatchStatus'>>();
    for (const detail of detailsRes.Results) {
        detailById.Set(detail.ID, detail);
    }

    const detailIds = Array.from(detailById.Keys()).filter((id) => IsValidUUID(id));
    if (detailIds.length === 0) {
        return {
            Partition: {
                Entity: entity,
                Policy: docPolicy,
                HighConfidence: [],
                StewardReview: [],
                Ignored: [],
            },
        };
    }

    // Batch IN-clause reads across SQL Server & PostgreSQL without referencing dialect-specific schema views.
    const MATCH_QUERY_BATCH_SIZE = 200; // Parameter-count safety batch size for IN-list queries across MSSQL & PostgreSQL
    type MatchRow = Pick<
        MJDuplicateRunDetailMatchEntity,
        | 'ID'
        | 'DuplicateRunDetailID'
        | 'MatchRecordID'
        | 'MatchProbability'
        | 'ApprovalStatus'
        | 'MergeStatus'
        | 'LLMRecommendation'
        | 'LLMConfidence'
        | 'LLMProposedSurvivorRecordID'
        | 'LLMProposedFieldMap'
    >;
    const allMatchRows: MatchRow[] = [];
    for (let offset = 0; offset < detailIds.length; offset += MATCH_QUERY_BATCH_SIZE) {
        const batch = detailIds.slice(offset, offset + MATCH_QUERY_BATCH_SIZE);
        const inList = batch.map((id) => `'${EscapeSQLString(id)}'`).join(',');
        const matchesRes = await rv.RunView<MatchRow>(
            {
                EntityName: 'MJ: Duplicate Run Detail Matches',
                Fields: [
                    'ID',
                    'DuplicateRunDetailID',
                    'MatchRecordID',
                    'MatchProbability',
                    'ApprovalStatus',
                    'MergeStatus',
                    'LLMRecommendation',
                    'LLMConfidence',
                    'LLMProposedSurvivorRecordID',
                    'LLMProposedFieldMap',
                ],
                ExtraFilter: `DuplicateRunDetailID IN (${inList}) AND ApprovalStatus = 'Pending' AND MergeStatus = 'Pending'`,
                IgnoreMaxRows: true,
                ResultType: 'simple',
            },
            user,
        );
        if (!matchesRes.Success) {
            return { Error: `Failed to load MJ: Duplicate Run Detail Matches: ${matchesRes.ErrorMessage ?? 'unknown error'}` };
        }
        allMatchRows.push(...matchesRes.Results);
    }

    const highConfidence: DuplicateMatchCandidate[] = [];
    const stewardReview: DuplicateMatchCandidate[] = [];
    const ignored: DuplicateMatchCandidate[] = [];

    for (const match of allMatchRows) {
        const detail = detailById.Get(match.DuplicateRunDetailID);
        if (!detail) {
            continue;
        }
        const effectiveScore = ComputeEffectiveDuplicateScore(match.MatchProbability, match.LLMConfidence);
        const candidate: DuplicateMatchCandidate = {
            MatchID: match.ID,
            DetailID: detail.ID,
            SourceRecordID: detail.RecordID,
            MatchRecordID: match.MatchRecordID,
            EffectiveScore: effectiveScore,
            MatchProbability: match.MatchProbability,
            LLMRecommendation: match.LLMRecommendation ?? null,
            LLMConfidence: match.LLMConfidence ?? null,
            ProposedSurvivorRecordID: match.LLMProposedSurvivorRecordID ?? null,
            ProposedFieldMapRaw: match.LLMProposedFieldMap ?? null,
        };

        if (candidate.LLMRecommendation === 'NotDuplicate' || effectiveScore < reviewThreshold) {
            ignored.push(candidate);
            continue;
        }

        const resolvedPair = ResolveDuplicatePairKeys(entity, candidate);
        const parsedFieldMap = parseProposedFieldChoices(candidate.ProposedFieldMapRaw);
        const autoMergeAllowedForCandidate =
            allowAutoMerge &&
            entity.AllowRecordMerge &&
            resolvedPair !== null &&
            parsedFieldMap.Valid &&
            isEntityDocumentPolicyAutoMergeEligible(candidate, effectiveAutoMergeThreshold, docPolicy);

        if (autoMergeAllowedForCandidate) {
            highConfidence.push(candidate);
        } else {
            // Route every qualifying candidate that is not auto-merged (including 0.99 matches when
            // AllowAutoMerge=false or policy is ReviewAll/LLMGated) to Steward Review so strong
            // duplicates are never silently dropped.
            stewardReview.push(candidate);
        }
    }

    return {
        Partition: {
            Entity: entity,
            Policy: docPolicy,
            HighConfidence: highConfidence,
            StewardReview: stewardReview,
            Ignored: ignored,
        },
    };
}

/**
 * Resolves literal `{ FieldName, Value }` entries for `RecordMergeRequest.FieldMap` from live
 * loaded survivor & loser entities so LLM per-field survivor choices are never lost on delete.
 * Returns `null` if any choice references an unknown record ID or unreadable field (caller skips
 * auto-merge and leaves the pair for Steward Review).
 */
function resolveLiteralFieldMapFromLiveRecords(
    entity: EntityInfo,
    survivorKey: CompositeKey,
    loserKey: CompositeKey,
    survivorRecord: BaseEntity,
    loserRecord: BaseEntity,
    choices: ReadonlyArray<ProposedFieldChoice>,
): Array<{ FieldName: string; Value: unknown }> | null {
    const fieldMap: Array<{ FieldName: string; Value: unknown }> = [];
    for (const choice of choices) {
        let sourceRecord: BaseEntity | null = null;
        if (DoesRecordReferenceMatchKey(entity, survivorKey, choice.SourceRecordID)) {
            sourceRecord = survivorRecord;
        } else if (DoesRecordReferenceMatchKey(entity, loserKey, choice.SourceRecordID)) {
            sourceRecord = loserRecord;
        } else {
            return null;
        }
        const field = sourceRecord.GetFieldByName(choice.FieldName);
        if (!field) {
            return null;
        }
        const val = field.Value;
        // Skip empty/null values so we never overwrite populated survivor fields with blanks.
        if (val === null || val === undefined || (typeof val === 'string' && val.trim().length === 0)) {
            continue;
        }
        fieldMap.push({ FieldName: choice.FieldName, Value: val });
    }
    return fieldMap;
}

// ── Public Workflow Orchestrator Helper ─────────────────────────────────────────────────────

/**
 * Resolves and executes the org-configured duplicate review and governed merge Flow workflow
 * (`DataGovernance.DuplicateReviewWorkflow` ->
 * `'Data Governance: Duplicate Review and Governed Merge Workflow'`).
 */
export async function RunDuplicateReviewWorkflow(
    input: RunDuplicateReviewWorkflowInput,
): Promise<ExecuteConfiguredFlowWorkflowResult<DuplicateReviewWorkflowPayload>> {
    const autoMergeThreshold = clampThreshold(
        input.Payload.AutoMergeThreshold ?? DEFAULT_DUPLICATE_AUTO_MERGE_THRESHOLD,
        DEFAULT_DUPLICATE_AUTO_MERGE_THRESHOLD,
    );
    const rawReview = clampThreshold(
        input.Payload.ReviewThreshold ?? DEFAULT_DUPLICATE_REVIEW_THRESHOLD,
        DEFAULT_DUPLICATE_REVIEW_THRESHOLD,
    );
    const reviewThreshold = Math.min(rawReview, autoMergeThreshold);

    const payload: DuplicateReviewWorkflowPayload = {
        AllowAutoMerge: false,
        DryRun: false,
        ...input.Payload,
        AutoMergeThreshold: autoMergeThreshold,
        ReviewThreshold: reviewThreshold,
    };

    return ExecuteConfiguredFlowWorkflow<DuplicateReviewWorkflowPayload>({
        SettingName: DUPLICATE_REVIEW_WORKFLOW_SETTING_NAME,
        DefaultWorkflowName: DEFAULT_DUPLICATE_REVIEW_WORKFLOW_NAME,
        Provider: input.Provider,
        ContextUser: input.ContextUser,
        Payload: payload,
        ApplicationID: input.ApplicationID,
        ExplicitSettingValue: input.ExplicitSettingValue,
        AbortSignal: input.AbortSignal,
        RunAgent: input.RunAgent,
        OnUnseededFallback: input.OnUnseededFallback,
        TriggerSummary: `Run duplicate review and governed merge workflow for DuplicateRunID ${payload.DuplicateRunID}.`,
    });
}

// ── Entrypoint Action ───────────────────────────────────────────────────────────────────────

/**
 * Top-level action entrypoint resolving `DataGovernance.DuplicateReviewWorkflow` and running the
 * configured Duplicate Review and Governed Merge Flow workflow.
 */
@RegisterClass(BaseAction, DUPLICATE_REVIEW_WORKFLOW_ACTION_NAMES.RunWorkflow, 1)
export class DataGovernanceRunDuplicateReviewWorkflowAction extends BaseAction {
    protected override async InternalRunAction(params: RunActionParams): Promise<ActionResultSimple> {
        const ctx = resolveActionContext(params, DUPLICATE_REVIEW_WORKFLOW_ACTION_NAMES.RunWorkflow);
        if ('ErrorResult' in ctx) return ctx.ErrorResult;

        const duplicateRunId = getStringParam(params, 'DuplicateRunID');
        if (!duplicateRunId || !IsValidUUID(duplicateRunId)) {
            return {
                Success: false,
                ResultCode: 'INVALID_PARAMS',
                Message: 'DuplicateRunID must be a valid UUID.',
            };
        }

        const allowAutoMerge = getBooleanParam(params, 'AllowAutoMerge', false);
        const dryRun = getBooleanParam(params, 'DryRun', false);
        const autoMergeThreshold = clampThreshold(
            getNumberParam(params, 'AutoMergeThreshold', DEFAULT_DUPLICATE_AUTO_MERGE_THRESHOLD),
            DEFAULT_DUPLICATE_AUTO_MERGE_THRESHOLD,
        );
        const reviewThreshold = Math.min(
            clampThreshold(
                getNumberParam(params, 'ReviewThreshold', DEFAULT_DUPLICATE_REVIEW_THRESHOLD),
                DEFAULT_DUPLICATE_REVIEW_THRESHOLD,
            ),
            autoMergeThreshold,
        );

        const execResult = await this.ExecuteWorkflow(
            ctx.Provider,
            ctx.User,
            {
                DuplicateRunID: duplicateRunId,
                AutoMergeThreshold: autoMergeThreshold,
                ReviewThreshold: reviewThreshold,
                AllowAutoMerge: allowAutoMerge,
                DryRun: dryRun,
            },
            params.AbortSignal,
        );

        const outPayload = execResult.Payload;
        const autoMergedCount = typeof outPayload?.AutoMergedCount === 'number' ? outPayload.AutoMergedCount : 0;
        const stewardQueuedCount = typeof outPayload?.StewardQueuedCount === 'number' ? outPayload.StewardQueuedCount : 0;
        const failedMergeCount = typeof outPayload?.FailedMergeCount === 'number' ? outPayload.FailedMergeCount : 0;

        setOutputParam(params, 'AutoMergedCount', autoMergedCount);
        setOutputParam(params, 'StewardQueuedCount', stewardQueuedCount);
        setOutputParam(params, 'FailedMergeCount', failedMergeCount);

        if (execResult.DisabledBySetting) {
            return {
                Success: true,
                ResultCode: 'DISABLED_BY_SETTING',
                Message: execResult.ErrorMessage ?? 'Duplicate review workflow is disabled via application setting.',
            };
        }
        if (execResult.IsMisconfigured) {
            return {
                Success: false,
                ResultCode: 'MISCONFIGURED_WORKFLOW',
                Message: execResult.ErrorMessage ?? 'Configured duplicate review workflow is missing or inactive.',
            };
        }
        if (!execResult.Success) {
            return {
                Success: false,
                ResultCode: execResult.ErrorCode ?? 'WORKFLOW_FAILED',
                Message: execResult.ErrorMessage ?? 'Duplicate review workflow failed.',
            };
        }

        // Fail closed when any workflow stage reported a hard block or when the canonical workflow
        // terminated without reaching Finalize Duplicate Review.
        const blockedStage =
            outPayload?.EvaluationBlocked === true
                ? 'Evaluate Duplicate Run Matches'
                : outPayload?.AutoMergeBlocked === true
                  ? 'Auto-Merge High Confidence Matches'
                  : outPayload?.StewardReviewBlocked === true
                    ? 'Route Steward Duplicate Review'
                    : null;
        if (blockedStage) {
            return {
                Success: false,
                ResultCode: 'WORKFLOW_BLOCKED',
                Message: `Duplicate review workflow halted at blocked stage '${blockedStage}'.`,
            };
        }

        const isCanonicalWorkflow =
            (execResult.WorkflowAgentName ?? '').trim().toLowerCase() ===
            DEFAULT_DUPLICATE_REVIEW_WORKFLOW_NAME.toLowerCase();
        if (isCanonicalWorkflow && outPayload?.ReviewFinalized !== true) {
            return {
                Success: false,
                ResultCode: 'WORKFLOW_INCOMPLETE',
                Message: 'Canonical duplicate review workflow ended without finalizing.',
            };
        }

        const overallOk = outPayload?.OverallSuccess !== false && failedMergeCount === 0;
        return {
            Success: overallOk,
            ResultCode: overallOk ? 'SUCCESS' : 'PARTIAL_FAILURE',
            Message:
                `Duplicate review finished (autoMerged=${autoMergedCount}, stewardQueued=${stewardQueuedCount}, failedMerges=${failedMergeCount}).`,
        };
    }

    /** Overrideable hook allowing tests or host deployments to customize workflow dispatch. */
    protected async ExecuteWorkflow(
        provider: IMetadataProvider,
        contextUser: UserInfo,
        payload: DuplicateReviewWorkflowPayload,
        abortSignal?: AbortSignal,
    ): Promise<ExecuteConfiguredFlowWorkflowResult<DuplicateReviewWorkflowPayload>> {
        return RunDuplicateReviewWorkflow({
            Provider: provider,
            ContextUser: contextUser,
            Payload: payload,
            AbortSignal: abortSignal,
        });
    }
}

// ── Step 1: Evaluate Duplicate Run Matches ──────────────────────────────────────────────────

/**
 * Step 1 of `Data Governance: Duplicate Review and Governed Merge Workflow`.
 * Loads pending duplicate candidates for `DuplicateRunID` and partitions them into high-confidence
 * auto-merge, steward-review, and ignored buckets honoring `AllowAutoMerge` and entity document policy.
 */
@RegisterClass(BaseAction, DUPLICATE_REVIEW_WORKFLOW_ACTION_NAMES.EvaluateMatches, 1)
export class DataGovernanceEvaluateDuplicateMatchesAction extends BaseAction {
    protected override async InternalRunAction(params: RunActionParams): Promise<ActionResultSimple> {
        const ctx = resolveActionContext(params, DUPLICATE_REVIEW_WORKFLOW_ACTION_NAMES.EvaluateMatches);
        if ('ErrorResult' in ctx) return ctx.ErrorResult;

        const duplicateRunId = getStringParam(params, 'DuplicateRunID') ?? '';
        const allowAutoMerge = getBooleanParam(params, 'AllowAutoMerge', false);
        const autoMergeThreshold = clampThreshold(
            getNumberParam(params, 'AutoMergeThreshold', DEFAULT_DUPLICATE_AUTO_MERGE_THRESHOLD),
            DEFAULT_DUPLICATE_AUTO_MERGE_THRESHOLD,
        );
        const reviewThreshold = Math.min(
            clampThreshold(
                getNumberParam(params, 'ReviewThreshold', DEFAULT_DUPLICATE_REVIEW_THRESHOLD),
                DEFAULT_DUPLICATE_REVIEW_THRESHOLD,
            ),
            autoMergeThreshold,
        );

        let outcome: DuplicateEvaluationOutcome;
        try {
            outcome = await this.EvaluateMatches(
                duplicateRunId,
                autoMergeThreshold,
                reviewThreshold,
                allowAutoMerge,
                ctx.User,
                ctx.Provider,
            );
        } catch (err) {
            const msg = err instanceof Error ? err.message : String(err);
            LogError(`[C5 DuplicateReview] EvaluateMatches threw: ${msg}`);
            outcome = {
                Success: false,
                Blocked: true,
                TotalCandidateCount: 0,
                HighConfidenceCount: 0,
                StewardReviewCount: 0,
                IgnoredCount: 0,
                Message: msg,
                ResultCode: 'EVALUATION_ERROR',
            };
        }

        setOutputParam(params, 'EvaluationCompleted', outcome.Success && !outcome.Blocked);
        setOutputParam(params, 'EvaluationBlocked', outcome.Blocked);
        setOutputParam(params, 'TotalCandidateCount', outcome.TotalCandidateCount);
        setOutputParam(params, 'HighConfidenceCount', outcome.HighConfidenceCount);
        setOutputParam(params, 'StewardReviewCount', outcome.StewardReviewCount);
        setOutputParam(params, 'IgnoredCount', outcome.IgnoredCount);

        return {
            Success: outcome.Success,
            ResultCode: outcome.ResultCode,
            Message: outcome.Message,
        };
    }

    /** Overrideable hook partitioning pending duplicate matches for a run. */
    protected async EvaluateMatches(
        duplicateRunId: string,
        autoMergeThreshold: number,
        reviewThreshold: number,
        allowAutoMerge: boolean,
        user: UserInfo,
        provider: IMetadataProvider,
    ): Promise<DuplicateEvaluationOutcome> {
        const loaded = await loadAndPartitionDuplicateRun(
            duplicateRunId,
            autoMergeThreshold,
            reviewThreshold,
            allowAutoMerge,
            user,
            provider,
        );
        if ('Error' in loaded) {
            return {
                Success: false,
                Blocked: true,
                TotalCandidateCount: 0,
                HighConfidenceCount: 0,
                StewardReviewCount: 0,
                IgnoredCount: 0,
                Message: loaded.Error,
                ResultCode: 'EVALUATION_BLOCKED',
            };
        }
        const { Partition } = loaded;
        const total =
            Partition.HighConfidence.length + Partition.StewardReview.length + Partition.Ignored.length;
        return {
            Success: true,
            Blocked: false,
            TotalCandidateCount: total,
            HighConfidenceCount: Partition.HighConfidence.length,
            StewardReviewCount: Partition.StewardReview.length,
            IgnoredCount: Partition.Ignored.length,
            Message: `Partitioned ${total} pending duplicate match(es) for entity '${Partition.Entity.Name}' (high=${Partition.HighConfidence.length}, steward=${Partition.StewardReview.length}, ignored=${Partition.Ignored.length}).`,
            ResultCode: 'SUCCESS',
        };
    }
}

// ── Step 2: Auto-Merge High Confidence Matches ──────────────────────────────────────────────

/**
 * Step 2 of `Data Governance: Duplicate Review and Governed Merge Workflow`.
 * Invokes compiled `DatabaseProviderBase.MergeRecords(...)` for verified high-confidence pairs
 * when `AllowAutoMerge === true` and entity/document governance permits it:
 * - Verifies BOTH survivor and loser records currently exist under `ContextUser` before merging
 *   (preventing merging a live record into an already-deleted record across re-runs).
 * - Resolves and applies `LLMProposedFieldMap` choices to `RecordMergeRequest.FieldMap` before
 *   deleting the loser record.
 * - Isolates per-pair lock-contention errors without crashing the batch.
 */
@RegisterClass(BaseAction, DUPLICATE_REVIEW_WORKFLOW_ACTION_NAMES.AutoMergeHighConfidence, 1)
export class DataGovernanceAutoMergeHighConfidenceAction extends BaseAction {
    protected override async InternalRunAction(params: RunActionParams): Promise<ActionResultSimple> {
        const ctx = resolveActionContext(params, DUPLICATE_REVIEW_WORKFLOW_ACTION_NAMES.AutoMergeHighConfidence);
        if ('ErrorResult' in ctx) return ctx.ErrorResult;

        const duplicateRunId = getStringParam(params, 'DuplicateRunID') ?? '';
        const allowAutoMerge = getBooleanParam(params, 'AllowAutoMerge', false);
        const dryRun = getBooleanParam(params, 'DryRun', false);
        const incomingStewardReviewCount = Math.max(0, Math.floor(getNumberParam(params, 'StewardReviewCount', 0)));
        const autoMergeThreshold = clampThreshold(
            getNumberParam(params, 'AutoMergeThreshold', DEFAULT_DUPLICATE_AUTO_MERGE_THRESHOLD),
            DEFAULT_DUPLICATE_AUTO_MERGE_THRESHOLD,
        );
        const reviewThreshold = Math.min(
            clampThreshold(
                getNumberParam(params, 'ReviewThreshold', DEFAULT_DUPLICATE_REVIEW_THRESHOLD),
                DEFAULT_DUPLICATE_REVIEW_THRESHOLD,
            ),
            autoMergeThreshold,
        );

        let outcome: DuplicateAutoMergeOutcome;
        try {
            outcome = await this.ExecuteAutoMerges(
                duplicateRunId,
                autoMergeThreshold,
                reviewThreshold,
                allowAutoMerge,
                dryRun,
                ctx.User,
                ctx.Provider,
            );
        } catch (err) {
            const msg = err instanceof Error ? err.message : String(err);
            LogError(`[C5 DuplicateReview] ExecuteAutoMerges threw: ${msg}`);
            outcome = {
                Success: false,
                Blocked: true,
                PartialFailure: false,
                AutoMergedCount: 0,
                FailedMergeCount: 0,
                DeferredToStewardCount: 0,
                Message: msg,
                ResultCode: 'AUTO_MERGE_ERROR',
            };
        }

        setOutputParam(params, 'AutoMergeCompleted', outcome.Success && !outcome.Blocked);
        setOutputParam(params, 'AutoMergeBlocked', outcome.Blocked);
        setOutputParam(params, 'AutoMergePartialFailure', outcome.PartialFailure);
        setOutputParam(params, 'AutoMergedCount', outcome.AutoMergedCount);
        setOutputParam(params, 'FailedMergeCount', outcome.FailedMergeCount);
        setOutputParam(params, 'StewardReviewCount', incomingStewardReviewCount + outcome.DeferredToStewardCount);

        return {
            Success: outcome.Success,
            ResultCode: outcome.ResultCode,
            Message: outcome.Message,
        };
    }

    /** Overrideable hook executing transactional `MergeRecords` per verified high-confidence pair. */
    protected async ExecuteAutoMerges(
        duplicateRunId: string,
        autoMergeThreshold: number,
        reviewThreshold: number,
        allowAutoMerge: boolean,
        dryRun: boolean,
        user: UserInfo,
        provider: IMetadataProvider,
    ): Promise<DuplicateAutoMergeOutcome> {
        if (!allowAutoMerge) {
            return {
                Success: true,
                Blocked: false,
                PartialFailure: false,
                AutoMergedCount: 0,
                FailedMergeCount: 0,
                DeferredToStewardCount: 0,
                Message: 'AllowAutoMerge is false; skipped automatic merging.',
                ResultCode: 'SKIPPED',
            };
        }

        const loaded = await loadAndPartitionDuplicateRun(
            duplicateRunId,
            autoMergeThreshold,
            reviewThreshold,
            allowAutoMerge,
            user,
            provider,
        );
        if ('Error' in loaded) {
            return {
                Success: false,
                Blocked: true,
                PartialFailure: false,
                AutoMergedCount: 0,
                FailedMergeCount: 0,
                DeferredToStewardCount: 0,
                Message: loaded.Error,
                ResultCode: 'AUTO_MERGE_BLOCKED',
            };
        }

        const { Entity, HighConfidence } = loaded.Partition;
        if (!Entity.AllowRecordMerge) {
            return {
                Success: false,
                Blocked: true,
                PartialFailure: false,
                AutoMergedCount: 0,
                FailedMergeCount: 0,
                DeferredToStewardCount: 0,
                Message: `Entity '${Entity.Name}' has AllowRecordMerge=false; refusing automatic merge.`,
                ResultCode: 'MERGE_NOT_ALLOWED',
            };
        }

        if (HighConfidence.length === 0) {
            return {
                Success: true,
                Blocked: false,
                PartialFailure: false,
                AutoMergedCount: 0,
                FailedMergeCount: 0,
                DeferredToStewardCount: 0,
                Message: 'No high-confidence duplicate matches eligible for auto-merge.',
                ResultCode: 'NO_CANDIDATES',
            };
        }

        if (dryRun) {
            return {
                Success: true,
                Blocked: false,
                PartialFailure: false,
                AutoMergedCount: 0,
                FailedMergeCount: 0,
                DeferredToStewardCount: 0,
                Message: `DryRun=true: suppressed ${HighConfidence.length} high-confidence merge(s) for '${Entity.Name}'.`,
                ResultCode: 'DRY_RUN',
            };
        }

        if (!(provider instanceof DatabaseProviderBase)) {
            return {
                Success: false,
                Blocked: true,
                PartialFailure: false,
                AutoMergedCount: 0,
                FailedMergeCount: 0,
                DeferredToStewardCount: 0,
                Message: 'Auto-merging duplicate records requires a server-side DatabaseProviderBase provider.',
                ResultCode: 'MISSING_DATABASE_PROVIDER',
            };
        }

        let mergedCount = 0;
        let failedCount = 0;
        let deferredToStewardCount = 0;
        const touchedRecordKeys = new Set<string>();

        for (const candidate of HighConfidence) {
            const pair = ResolveDuplicatePairKeys(Entity, candidate);
            if (!pair) {
                deferredToStewardCount++;
                continue;
            }
            const survivorCanon = canonicalCompositeKeyString(pair.SurvivorKey);
            const loserCanon = canonicalCompositeKeyString(pair.LoserKey);
            if (touchedRecordKeys.has(loserCanon) || touchedRecordKeys.has(survivorCanon)) {
                // Transitive overlap in this pass — defer cleanly to Steward Review so the pair is never missed.
                deferredToStewardCount++;
                continue;
            }

            // C2 liveness guard: verify BOTH survivor and loser records exist right now as ContextUser
            // before calling MergeRecords, so a re-run or concurrent steward merge can never merge a
            // live record into an already-deleted survivor.
            const liveRecords = await this.loadLivePair(Entity, pair.SurvivorKey, pair.LoserKey, user, provider);
            if (!liveRecords) {
                failedCount++;
                LogError(
                    `[C5 DuplicateReview] Skipping auto-merge for match ${candidate.MatchID}: survivor or loser record is missing or inaccessible.`,
                );
                await this.recordMatchMergeOutcome(candidate.MatchID, 'Error', null, user, provider);
                continue;
            }

            const parsedFieldChoices = parseProposedFieldChoices(candidate.ProposedFieldMapRaw);
            if (!parsedFieldChoices.Valid) {
                deferredToStewardCount++;
                continue;
            }
            let literalFieldMap: Array<{ FieldName: string; Value: unknown }> | undefined;
            if (parsedFieldChoices.Choices.length > 0) {
                const resolved = resolveLiteralFieldMapFromLiveRecords(
                    Entity,
                    pair.SurvivorKey,
                    pair.LoserKey,
                    liveRecords.Survivor,
                    liveRecords.Loser,
                    parsedFieldChoices.Choices,
                );
                if (resolved === null) {
                    // Could not safely map every LLM field choice — defer cleanly to Steward Review.
                    deferredToStewardCount++;
                    continue;
                }
                if (resolved.length > 0) {
                    literalFieldMap = resolved;
                }
            }

            const request = new RecordMergeRequest();
            request.EntityName = Entity.Name;
            request.SurvivingRecordCompositeKey = pair.SurvivorKey;
            request.RecordsToMerge = [pair.LoserKey];
            if (literalFieldMap && literalFieldMap.length > 0) {
                request.FieldMap = literalFieldMap;
            }

            try {
                const mergeRes = await provider.MergeRecords(request, user);
                if (mergeRes.Success) {
                    mergedCount++;
                    touchedRecordKeys.add(loserCanon);
                    touchedRecordKeys.add(survivorCanon);
                    await this.recordMatchMergeOutcome(
                        candidate.MatchID,
                        'Complete',
                        mergeRes.RecordMergeLogID ?? null,
                        user,
                        provider,
                    );
                } else {
                    failedCount++;
                    LogError(
                        `[C5 DuplicateReview] MergeRecords failed for match ${candidate.MatchID}: ${mergeRes.OverallStatus}`,
                    );
                    await this.recordMatchMergeOutcome(candidate.MatchID, 'Error', null, user, provider);
                }
            } catch (err) {
                failedCount++;
                const msg = err instanceof Error ? err.message : String(err);
                LogError(`[C5 DuplicateReview] MergeRecords threw for match ${candidate.MatchID}: ${msg}`);
                await this.recordMatchMergeOutcome(candidate.MatchID, 'Error', null, user, provider);
            }
        }

        const partialFailure = failedCount > 0;
        return {
            Success: true,
            Blocked: false,
            PartialFailure: partialFailure,
            AutoMergedCount: mergedCount,
            FailedMergeCount: failedCount,
            DeferredToStewardCount: deferredToStewardCount,
            Message: `Auto-merge pass finished for '${Entity.Name}': merged=${mergedCount}, deferredToSteward=${deferredToStewardCount}, failed=${failedCount}.`,
            ResultCode: partialFailure ? 'PARTIAL_FAILURE' : 'SUCCESS',
        };
    }

    private async loadLivePair(
        entity: EntityInfo,
        survivorKey: CompositeKey,
        loserKey: CompositeKey,
        user: UserInfo,
        provider: DatabaseProviderBase,
    ): Promise<{ readonly Survivor: BaseEntity; readonly Loser: BaseEntity } | null> {
        try {
            const [survivor, loser] = await Promise.all([
                provider.GetEntityObject<BaseEntity>(entity.Name, user),
                provider.GetEntityObject<BaseEntity>(entity.Name, user),
            ]);
            const [survivorLoaded, loserLoaded] = await Promise.all([
                survivor.InnerLoad(survivorKey),
                loser.InnerLoad(loserKey),
            ]);
            if (!survivorLoaded || !loserLoaded) {
                return null;
            }
            return { Survivor: survivor, Loser: loser };
        } catch (err) {
            LogError(
                `[C5 DuplicateReview] Failed verifying live records for '${entity.Name}': ${err instanceof Error ? err.message : String(err)}`,
            );
            return null;
        }
    }

    private async recordMatchMergeOutcome(
        matchId: string,
        mergeStatus: 'Complete' | 'Error',
        mergeLogId: string | null,
        user: UserInfo,
        provider: DatabaseProviderBase,
    ): Promise<void> {
        try {
            const matchEntity = await provider.GetEntityObject<MJDuplicateRunDetailMatchEntity>(
                'MJ: Duplicate Run Detail Matches',
                user,
            );
            const loaded = await matchEntity.Load(matchId);
            if (!loaded) return;
            matchEntity.ApprovalStatus = mergeStatus === 'Complete' ? 'Approved' : 'Pending';
            matchEntity.Action = 'Merge';
            matchEntity.MergeStatus = mergeStatus;
            if (mergeLogId && IsValidUUID(mergeLogId) && !UUIDsEqual(matchEntity.RecordMergeLogID ?? '', mergeLogId)) {
                matchEntity.RecordMergeLogID = mergeLogId;
            }
            if (mergeStatus === 'Complete') {
                matchEntity.MergedAt = new Date();
            }
            const saved = await matchEntity.Save();
            if (!saved) {
                LogError(
                    `[C5 DuplicateReview] Failed to update match status for ${matchId}: ${matchEntity.LatestResult?.Message ?? 'unknown'}`,
                );
            }
        } catch (err) {
            LogError(
                `[C5 DuplicateReview] Error persisting match merge status for ${matchId}: ${err instanceof Error ? err.message : String(err)}`,
            );
        }
    }
}

// ── Step 3: Route Steward Duplicate Review ──────────────────────────────────────────────────

/**
 * Step 3 of `Data Governance: Duplicate Review and Governed Merge Workflow`.
 * Extensible steward review routing hook for candidates awaiting human verification (medium
 * confidence, `ReviewAll`/`LLMGated` policy, or all qualifying matches when `AllowAutoMerge=false`).
 * Subclass at priority 2 or swap in Workflow Studio with a `Human` approval step backed by
 * `BizAppsTasksHumanTaskProvider` to surface side-by-side diffs.
 */
@RegisterClass(BaseAction, DUPLICATE_REVIEW_WORKFLOW_ACTION_NAMES.RouteStewardReview, 1)
export class DataGovernanceRouteStewardReviewAction extends BaseAction {
    protected override async InternalRunAction(params: RunActionParams): Promise<ActionResultSimple> {
        const ctx = resolveActionContext(params, DUPLICATE_REVIEW_WORKFLOW_ACTION_NAMES.RouteStewardReview);
        if ('ErrorResult' in ctx) return ctx.ErrorResult;

        const duplicateRunId = getStringParam(params, 'DuplicateRunID') ?? '';
        const stewardReviewCount = Math.max(0, Math.floor(getNumberParam(params, 'StewardReviewCount', 0)));
        const dryRun = getBooleanParam(params, 'DryRun', false);

        let outcome: DuplicateStewardReviewOutcome;
        try {
            outcome = await this.RouteStewardReview(
                duplicateRunId,
                stewardReviewCount,
                dryRun,
                ctx.User,
                ctx.Provider,
            );
        } catch (err) {
            const msg = err instanceof Error ? err.message : String(err);
            LogError(`[C5 DuplicateReview] RouteStewardReview threw: ${msg}`);
            outcome = {
                Success: false,
                Blocked: true,
                PartialFailure: false,
                StewardQueuedCount: 0,
                Message: msg,
                ResultCode: 'STEWARD_ROUTE_ERROR',
            };
        }

        setOutputParam(params, 'StewardReviewCompleted', outcome.Success && !outcome.Blocked);
        setOutputParam(params, 'StewardReviewBlocked', outcome.Blocked);
        setOutputParam(params, 'StewardReviewPartialFailure', outcome.PartialFailure);
        setOutputParam(params, 'StewardQueuedCount', outcome.StewardQueuedCount);

        return {
            Success: outcome.Success,
            ResultCode: outcome.ResultCode,
            Message: outcome.Message,
        };
    }

    /** Overrideable hook dispatching steward review notifications or Human approval tasks. */
    protected async RouteStewardReview(
        duplicateRunId: string,
        stewardReviewCount: number,
        dryRun: boolean,
        _user: UserInfo,
        _provider: IMetadataProvider,
    ): Promise<DuplicateStewardReviewOutcome> {
        if (!IsValidUUID(duplicateRunId)) {
            return {
                Success: false,
                Blocked: true,
                PartialFailure: false,
                StewardQueuedCount: 0,
                Message: 'DuplicateRunID must be a valid UUID.',
                ResultCode: 'INVALID_PARAMS',
            };
        }
        if (stewardReviewCount <= 0) {
            return {
                Success: true,
                Blocked: false,
                PartialFailure: false,
                StewardQueuedCount: 0,
                Message: 'No candidate matches require steward review.',
                ResultCode: 'NO_CANDIDATES',
            };
        }
        if (dryRun) {
            return {
                Success: true,
                Blocked: false,
                PartialFailure: false,
                StewardQueuedCount: 0,
                Message: `DryRun=true: suppressed routing ${stewardReviewCount} candidate match(es) to steward review.`,
                ResultCode: 'DRY_RUN',
            };
        }

        LogStatus(
            `[C5 DuplicateReview] Duplicate run ${duplicateRunId}: ${stewardReviewCount} pending match(es) ready in steward review queue.`,
        );
        return {
            Success: true,
            Blocked: false,
            PartialFailure: false,
            StewardQueuedCount: stewardReviewCount,
            Message: `Queued ${stewardReviewCount} duplicate match(es) for steward review (override via priority-2 subclass or Studio Human step to dispatch tasks).`,
            ResultCode: 'SUCCESS',
        };
    }
}

// ── Step 4: Finalize Duplicate Review ───────────────────────────────────────────────────────

/**
 * Step 4 of `Data Governance: Duplicate Review and Governed Merge Workflow`.
 * Aggregates auto-merge and steward-review outcomes into the final run summary.
 */
@RegisterClass(BaseAction, DUPLICATE_REVIEW_WORKFLOW_ACTION_NAMES.FinalizeReview, 1)
export class DataGovernanceFinalizeDuplicateReviewAction extends BaseAction {
    protected override async InternalRunAction(params: RunActionParams): Promise<ActionResultSimple> {
        const ctx = resolveActionContext(params, DUPLICATE_REVIEW_WORKFLOW_ACTION_NAMES.FinalizeReview);
        if ('ErrorResult' in ctx) return ctx.ErrorResult;

        const duplicateRunId = getStringParam(params, 'DuplicateRunID') ?? '';
        const autoMergedCount = Math.max(0, Math.floor(getNumberParam(params, 'AutoMergedCount', 0)));
        const failedMergeCount = Math.max(0, Math.floor(getNumberParam(params, 'FailedMergeCount', 0)));
        const stewardQueuedCount = Math.max(0, Math.floor(getNumberParam(params, 'StewardQueuedCount', 0)));
        const autoMergePartialFailure = getBooleanParam(params, 'AutoMergePartialFailure', false);
        const stewardReviewPartialFailure = getBooleanParam(params, 'StewardReviewPartialFailure', false);

        const overallSuccess =
            !autoMergePartialFailure && !stewardReviewPartialFailure && failedMergeCount === 0;

        await this.OnFinalize(
            {
                DuplicateRunID: duplicateRunId,
                AutoMergedCount: autoMergedCount,
                FailedMergeCount: failedMergeCount,
                StewardQueuedCount: stewardQueuedCount,
                OverallSuccess: overallSuccess,
            },
            ctx.User,
            ctx.Provider,
        );

        setOutputParam(params, 'ReviewFinalized', true);
        setOutputParam(params, 'OverallSuccess', overallSuccess);

        return {
            Success: overallSuccess,
            ResultCode: overallSuccess ? 'SUCCESS' : 'PARTIAL_FAILURE',
            Message: `Finalized duplicate review for run ${duplicateRunId} (autoMerged=${autoMergedCount}, stewardQueued=${stewardQueuedCount}, failedMerges=${failedMergeCount}).`,
        };
    }

    /** Overrideable hook invoked when duplicate review finalizes (e.g., audit notifications). */
    protected async OnFinalize(
        summary: {
            readonly DuplicateRunID: string;
            readonly AutoMergedCount: number;
            readonly FailedMergeCount: number;
            readonly StewardQueuedCount: number;
            readonly OverallSuccess: boolean;
        },
        _user: UserInfo,
        _provider: IMetadataProvider,
    ): Promise<void> {
        LogStatus(
            `[C5 DuplicateReview] Finalized run ${summary.DuplicateRunID}: autoMerged=${summary.AutoMergedCount}, stewardQueued=${summary.StewardQueuedCount}, failed=${summary.FailedMergeCount}, ok=${summary.OverallSuccess}`,
        );
    }
}
