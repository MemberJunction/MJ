/**
 * @fileoverview Server-side `PreRunView`/`PostRunView` and `InnerLoad` read-security hooks for:
 * - `MJ: AI Agent Learning Cycle Proposals` (Findings 417 & 429)
 * - `MJ: AI Agent Learning Cycle Proposal Sources` (Findings 417 & 429)
 * - `MJ: AI Agent Context Items` (Finding 429)
 *
 * Built on the shared {@link CreateProtectedEntityReadHooks} helper (Finding 431) so every hook
 * enforces row filtering, allow-list / joined-label blanking, exact visible `TotalRowCount` on
 * paged/empty/`count_only` queries, direct `InnerLoad` checks, and fail-closed error handling.
 *
 * All three entities are registered with `RegisterPostRunViewProtectedEntity` and blocked in the
 * saved-query gate (`GenericDatabaseProvider`) for non-Owner, non-system callers.
 *
 * @module @memberjunction/core-entities-server
 */

import { AsyncLocalStorage } from 'node:async_hooks';
import {
    AttachServerSecurityPredicate,
    BaseEntity,
    BaseEntityResult,
    CompositeKey,
    DatabaseProviderBase,
    EntityDeleteOptions,
    EntitySaveOptions,
    FormatVisibilityNodeKey,
    GetServerSecurityPredicates,
    IMetadataProvider,
    LogError,
    RegisterEntitySingleRecordReadChecker,
    ResolveVisibility,
    RunView,
    RunViewParams,
    ServerOperationScopeManager,
    UserInfo,
    ValidationErrorInfo,
    ValidationErrorType,
    ValidationResult,
    WellKnownUserSource,
    type VisibilityNodeRef,
} from '@memberjunction/core';
import { EscapeSQLString, GetGlobalObjectStore, NormalizeUUID, RegisterClass, SafeJSONParse, UUIDMap, UUIDSet, UUIDsEqual } from '@memberjunction/global';
import {
    type CanonExtractionReadMemo,
    EvaluateAuthorizationChecks,
    GetActiveCanonExtractionReadMemo,
    GetExtractionMemoProviderPrefix,
    GRAPH_APPROVE_EDGES_AUTHORIZATION,
    GRAPH_PROPOSAL_CREATE_INITIAL_SOURCES_OPERATION,
    GRAPH_PROPOSAL_DETACH_TARGET_OPERATION,
    GraphEngine,
    GetGraphPermissionProvider,
    LoadCoreVisibilityRules,
    MJAIAgentContextItemEntity,
    MJAIAgentLearningCycleProposalSourceEntity,
    type MJGraphConceptEntity,
    type MJGraphEdgeEntity,
    RegisterCanonExtractionReadMemoContextStore,
    RegisterProposalRedactedStateChecker,
} from '@memberjunction/core-entities';
import {
    BlankFieldsOnProtectedRow,
    CreateProtectedEntityReadHooks,
    DoesRunViewQueryProbeRestrictedColumns,
    type ProtectedRowDecision,
    ReadProtectedRowStringField,
} from './ProtectedEntityReadHookHelper';
import { EnsureCanonProposalBlindReviewSecurityRegistered } from './CanonProposalBlindSampleRedactor';
import { EnsureGraphEdgeContradictionReadSecurityRegistered } from './GraphEdgeContradictionReadSecurityHook';
import { IsProtectedHookExemptUser } from './ProtectedEntityReadHookHelper';

export const LEARNING_CYCLE_PROPOSALS_ENTITY = 'MJ: AI Agent Learning Cycle Proposals';
export const LEARNING_CYCLE_PROPOSAL_SOURCES_ENTITY = 'MJ: AI Agent Learning Cycle Proposal Sources';
export const AI_AGENT_CONTEXT_ITEMS_ENTITY = 'MJ: AI Agent Context Items';

const GRAPH_CONCEPTS_ENTITY = 'MJ: Graph Concepts';
const GRAPH_EDGES_ENTITY = 'MJ: Graph Edges';
const GRAPHS_ENTITY = 'MJ: Graphs';
const GRAPH_PERMISSIONS_ENTITY = 'MJ: Graph Permissions';

/**
 * Maximum number of `'Retrieved'` concept rows scanned by `AIAgentContextItemReadSecurityHook`'s
 * visible-count probe on paged or `count_only` queries (Finding 505 / D38).
 *
 * Rationale: `'Withheld'` rows are excluded in SQL and `'Injected'`/`'Cited'` rows never drop, so
 * only `'Retrieved'` rows with a `GraphConceptID` can be dropped in `PostRunView` (and default
 * deployments with `RecordRetrieved: false` have 0 matching rows). Fetching `limit + 1` rows bounds
 * memory and query time while covering large agent-run telemetry sets; exceeding the cap or
 * encountering a probe error fails closed (refuses) rather than truncating or returning `0`.
 *
 * Overridable via `MJ_CONTEXT_ITEM_RETRIEVED_PROBE_MAX_ROWS` (positive integer).
 */
export const CONTEXT_ITEM_RETRIEVED_PROBE_MAX_ROWS = 5000;
export const CONTEXT_ITEM_RETRIEVED_PROBE_MAX_ROWS_ENV = 'MJ_CONTEXT_ITEM_RETRIEVED_PROBE_MAX_ROWS';

export function ResolveContextItemRetrievedProbeMaxRows(): number {
    const raw = process.env[CONTEXT_ITEM_RETRIEVED_PROBE_MAX_ROWS_ENV];
    if (typeof raw === 'string' && raw.trim().length > 0) {
        const parsed = Number.parseInt(raw.trim(), 10);
        if (Number.isFinite(parsed) && parsed > 0) {
            return parsed;
        }
        LogError(
            `AIAgentContextItemReadSecurityHook: invalid ${CONTEXT_ITEM_RETRIEVED_PROBE_MAX_ROWS_ENV} value '${raw}'; falling back to default ${CONTEXT_ITEM_RETRIEVED_PROBE_MAX_ROWS}.`,
        );
    }
    return CONTEXT_ITEM_RETRIEVED_PROBE_MAX_ROWS;
}

const PROPOSAL_SOURCE_SAFE_ALLOWED_FIELDS = new Set<string>([
    'id',
    'proposalid',
    'role',
    'trusttieratsnapshot',
    'sourcenoteid',
    'sourceagentrunid',
    'sourceconversationdetailid',
    'sourcegraphconceptid',
    'sourcegraphedgeid',
    'sourceentityid',
    'sourcerecordid',
    '__mj_createdat',
    '__mj_updatedat',
]);

const PROPOSAL_SAFE_ALLOWED_FIELDS = new Set<string>([
    'id',
    'learningcycleid',
    'targetagentid',
    'companyid',
    'userid',
    'primaryscopeentityid',
    'primaryscoperecordid',
    'proposaltype',
    'samplerstrategy',
    'claimhash',
    'sourcetrustceiling',
    'distinctusercount',
    'crossmodelagreementcount',
    'issinglemodeloutlier',
    'gateprobability',
    'falsifierverdict',
    'verificationmethod',
    'replaytrialscount',
    'replaywinscount',
    'replaylossescount',
    'replaywindelta',
    'querycheckpassed',
    'problemkey',
    'predictedeffect',
    'observedeffect',
    'supersedesproposalid',
    'impactlevel',
    'confidencescore',
    'promotionroute',
    'reviewbydate',
    'proposingmodelid',
    'aireviewermodelid',
    'aireviewerdecision',
    'aireviewerconfidence',
    'aireviewedat',
    'status',
    'approvalrequestid',
    'appliednoteid',
    'appliedskillid',
    'appliedgraphconceptid',
    'appliedgraphedgeid',
    'appliedentityid',
    'appliedrecordid',
    'appliedat',
    'aireviewattemptcount',
    'aireviewstate',
    '__mj_createdat',
    '__mj_updatedat',
]);

/**
 * Returns `true` when a `RunView` over `MJ: AI Agent Learning Cycle Proposals` searches, loads a
 * stored view, aggregates, filters, or sorts on any text/JSON/virtual column redacted or stripped
 * under Decision A69 / A38 (such as `Title`, `Claim`, `Rationale`, `ProposedPayload`, or
 * `AppliedGraphConcept`), so keeping redacted rows would create a SQL-side existence oracle.
 */
export function DoesProposalQueryProbeRestrictedColumns(params: RunViewParams): boolean {
    return DoesRunViewQueryProbeRestrictedColumns(params, PROPOSAL_SAFE_ALLOWED_FIELDS);
}

/**
 * Returns `true` when a `RunView` over `MJ: AI Agent Learning Cycle Proposal Sources` searches,
 * loads a stored view, aggregates, filters, or sorts outside structural columns (such as the
 * virtual `Proposal` title column blanked when the parent proposal is A69-redacted), so keeping
 * redacted rows would create a SQL-side existence oracle.
 */
export function DoesProposalSourceQueryProbeRestrictedColumns(params: RunViewParams): boolean {
    return DoesRunViewQueryProbeRestrictedColumns(params, PROPOSAL_SOURCE_SAFE_ALLOWED_FIELDS);
}

export const PROPOSAL_REQUIRED_FIELDS = [
    'ID',
    'UserID',
    'PrimaryScopeEntityID',
    'PrimaryScopeRecordID',
    'AppliedGraphConceptID',
    'AppliedGraphEdgeID',
    'AppliedGraphConcept',
    'ProposalType',
    'ProblemKey',
    'ProposedPayload',
] as const;

/**
 * Decision A69 (Findings 1231 & 1237): EVERY text or JSON-with-text column on
 * `MJ: AI Agent Learning Cycle Proposals` blanked to `null` when a reader sees a contradiction
 * proposal row but cannot see BOTH endpoint concepts.
 */
const CONTRADICTION_PROPOSAL_BLANK_FIELDS = [
    'Title',
    'Claim',
    'Rationale',
    'TestablePrediction',
    'FalsifierCritique',
    'VerificationEvidence',
    'ProblemSummary',
    'EffectMetric',
    'EvaluationContext',
    'ReviewBrief',
    'AIReviewerRationale',
    'HumanOverruleReason',
    'AIReviewLastError',
    'GeneratorMetadata',
    'ImpactInputs',
    'ConfidenceInputs',
    'SecondaryScopes',
    'SupersedesProposal',
    'AppliedNote',
    'AppliedSkill',
    'AppliedGraphConcept',
] as const;

/**
 * Explicit allow-list of non-text structural keys retained inside `ProposedPayload` on a
 * restricted contradiction proposal (Finding 1237). Strips `description`, `higherAuthorityNote`,
 * and any other free-text or future concept-naming keys fail-closed.
 */
const CONTRADICTION_PROPOSED_PAYLOAD_ALLOWED_KEYS: ReadonlySet<string> = new Set([
    'proposalKind',
    'graphId',
    'edgeId',
    'edgeTypeId',
    'edgeTypeName',
    'sourceEntityId',
    'sourceRecordId',
    'targetEntityId',
    'targetRecordId',
    'weight',
    'confidence',
    'similarity',
]);

/**
 * Sanitizes `ProposedPayload` JSON for a restricted contradiction proposal (Decision A69 / Finding 1237),
 * retaining only structural non-text keys from {@link CONTRADICTION_PROPOSED_PAYLOAD_ALLOWED_KEYS}.
 * Returns `null` when the payload is absent or not a valid JSON object (fail closed).
 */
export function SanitizeRestrictedContradictionProposalPayload(rawPayload: string | null | undefined): string | null {
    if (!rawPayload || rawPayload.trim().length === 0) {
        return null;
    }
    const parsed = SafeJSONParse<unknown>(rawPayload);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        return null;
    }
    const sanitized: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(parsed as Record<string, unknown>)) {
        if (CONTRADICTION_PROPOSED_PAYLOAD_ALLOWED_KEYS.has(key)) {
            sanitized[key] = value;
        }
    }
    return JSON.stringify(sanitized);
}

const GLOBAL_KEY_REDACTED_PROPOSAL_ENTITIES = '__MJ_A69_REDACTED_PROPOSAL_ENTITIES__';

function getRedactedProposalEntitiesSet(): WeakSet<BaseEntity> {
    const store = GetGlobalObjectStore();
    if (!store) {
        return new WeakSet<BaseEntity>();
    }
    if (!(store[GLOBAL_KEY_REDACTED_PROPOSAL_ENTITIES] instanceof WeakSet)) {
        store[GLOBAL_KEY_REDACTED_PROPOSAL_ENTITIES] = new WeakSet<BaseEntity>();
    }
    return store[GLOBAL_KEY_REDACTED_PROPOSAL_ENTITIES] as WeakSet<BaseEntity>;
}

/** True when `entity` was A69-redacted on load (`InnerLoad` or `RunView('entity_object')`) (Finding 1248). */
export function IsProposalRedactedOnLoad(entity: BaseEntity): boolean {
    return getRedactedProposalEntitiesSet().has(entity);
}

const REDACTED_PROPOSAL_PROTECTED_FIELDS: readonly string[] = [...CONTRADICTION_PROPOSAL_BLANK_FIELDS, 'ProposedPayload'];

/** Refuses client edits to any A69-redacted field on a redacted-load proposal (Finding 1248). */
export function CheckRedactedProposalClientEditError(entity: BaseEntity): ValidationErrorInfo | null {
    for (const fieldName of REDACTED_PROPOSAL_PROTECTED_FIELDS) {
        const field = entity.GetFieldByName(fieldName);
        if (field?.Dirty) {
            return new ValidationErrorInfo(
                fieldName,
                `Cannot modify "${fieldName}" on a contradiction proposal whose text was redacted under visibility rules (A69).`,
                field.Value,
                ValidationErrorType.Failure,
            );
        }
    }
    return null;
}

/**
 * Reloads authoritative unredacted text/payload columns from the database as the system user before
 * saving a redacted-load contradiction proposal (Finding 1248). Fails closed if no system user is
 * available or the read fails so blanked/sanitized values are never written back to the database.
 */
export async function HydrateUnredactedProposalFieldsForSaveAsync(
    entity: BaseEntity,
    provider: IMetadataProvider,
): Promise<string | null> {
    const idVal = entity.GetFieldByName('ID')?.Value;
    const proposalId = typeof idVal === 'string' ? idVal.trim() : '';
    if (!proposalId) {
        return 'Cannot save redacted contradiction proposal without a saved ID.';
    }
    const systemUser = await WellKnownUserSource.Instance.GetSystemUser(provider);
    if (!systemUser) {
        const msg = `Cannot save redacted contradiction proposal '${proposalId}': no system user is available to reload unredacted proposal fields (A69).`;
        LogError(`CanonProposalAndContextReadSecurityHooks: ${msg}`);
        return msg;
    }
    try {
        const res = await RunView.FromMetadataProvider(provider).RunView<Record<string, unknown>>(
            {
                EntityName: LEARNING_CYCLE_PROPOSALS_ENTITY,
                Fields: ['ID', ...REDACTED_PROPOSAL_PROTECTED_FIELDS],
                ExtraFilter: `[ID] = '${EscapeSQLString(proposalId)}'`,
                MaxRows: 1,
                SkipTotalRowCount: true,
                ResultType: 'simple',
                BypassCache: true,
            },
            systemUser,
        );
        if (!res.Success || !res.Results?.[0]) {
            const msg = `Cannot save redacted contradiction proposal '${proposalId}': failed reloading authoritative fields (${res.ErrorMessage || 'row not found'}).`;
            LogError(`CanonProposalAndContextReadSecurityHooks: ${msg}`);
            return msg;
        }
        const stored = res.Results[0];
        for (const fieldName of REDACTED_PROPOSAL_PROTECTED_FIELDS) {
            const field = entity.GetFieldByName(fieldName);
            if (field && !field.ReadOnly && !field.EntityFieldInfo?.IsVirtual && fieldName in stored) {
                if (typeof field.ResetNeverSetFlag === 'function') {
                    field.ResetNeverSetFlag();
                }
                field.Value = stored[fieldName] ?? null;
                field.ResetOldValue();
            }
        }
        return null;
    } catch (err: unknown) {
        const msg = `Cannot save redacted contradiction proposal '${proposalId}': exception reloading authoritative fields: ${err instanceof Error ? err.message : String(err)}`;
        LogError(`CanonProposalAndContextReadSecurityHooks: ${msg}`);
        return msg;
    }
}

/** Re-applies A69 in-memory redaction to `entity` after a system-hydrated save completes (Finding 1248). */
export function ReapplyRestrictedContradictionProposalRedaction(entity: BaseEntity): void {
    redactRestrictedContradictionProposalRow(entity);
}

function redactRestrictedContradictionProposalRow(rawRow: unknown): unknown {
    const blanked = BlankFieldsOnProtectedRow(rawRow, CONTRADICTION_PROPOSAL_BLANK_FIELDS);
    if (blanked instanceof BaseEntity) {
        getRedactedProposalEntitiesSet().add(blanked);
    }
    const rawPayload = ReadProtectedRowStringField(blanked, 'ProposedPayload');
    if (rawPayload === null) {
        return blanked;
    }
    const sanitizedPayload = SanitizeRestrictedContradictionProposalPayload(rawPayload);
    if (blanked instanceof BaseEntity) {
        const field = blanked.GetFieldByName('ProposedPayload');
        if (field) {
            if (typeof field.ResetNeverSetFlag === 'function') {
                field.ResetNeverSetFlag();
            }
            field.Value = sanitizedPayload;
            field.ResetOldValue();
        }
        return blanked;
    }
    if (blanked && typeof blanked === 'object') {
        const rec = blanked as Record<string, unknown>;
        const payloadKey = Object.keys(rec).find((k) => k.trim().toLowerCase() === 'proposedpayload') ?? 'ProposedPayload';
        if (rec[payloadKey] === sanitizedPayload) {
            return blanked;
        }
        return { ...rec, [payloadKey]: sanitizedPayload };
    }
    return blanked;
}

export const PROPOSAL_SOURCE_REQUIRED_FIELDS = [
    'ID',
    'ProposalID',
    'Proposal',
    'SourceGraphConceptID',
    'SourceGraphEdgeID',
    'SourceGraphConcept',
] as const;

const CONTEXT_ITEM_REQUIRED_FIELDS = [
    'ID',
    'EventType',
    'GraphConceptID',
    'GraphConcept',
] as const;

interface ProposalPayloadGraphRef {
    graphId?: string;
    graphID?: string;
    conceptId?: string;
    conceptID?: string;
    conceptAID?: string;
    conceptBID?: string;
    sourceEntityId?: string;
    sourceEntityID?: string;
    sourceRecordId?: string;
    sourceRecordID?: string;
    targetEntityId?: string;
    targetEntityID?: string;
    targetRecordId?: string;
    targetRecordID?: string;
    proposalKind?: string;
}

type ConceptStatus = MJGraphConceptEntity['Status'];
type EdgeStatus = MJGraphEdgeEntity['Status'];

interface LiveConceptMeta {
    readonly GraphID: string;
    readonly Status: ConceptStatus | null;
}

// Finding 518: derive retracted statuses from generated entity field types instead of raw strings.
const RETRACTED_CONCEPT_STATUS_LIST = ['Deprecated', 'Rejected'] as const satisfies readonly ConceptStatus[];
const RETRACTED_CONCEPT_STATUSES: ReadonlySet<ConceptStatus> = new Set<ConceptStatus>(RETRACTED_CONCEPT_STATUS_LIST);

// Finding 500: treat retracted ('Rejected') edges the same as deleted edges on read.
const RETRACTED_EDGE_STATUS_LIST = ['Rejected'] as const satisfies readonly EdgeStatus[];
const RETRACTED_EDGE_STATUSES: ReadonlySet<EdgeStatus> = new Set<EdgeStatus>(RETRACTED_EDGE_STATUS_LIST);

interface LiveEdgeMeta {
    readonly GraphID: string;
    readonly Status: EdgeStatus | null;
    readonly EdgeType: string | null;
    readonly IsContradicts: boolean;
    readonly ConceptIds: string[];
}

interface ProposalRowMeta {
    readonly Index: number;
    readonly ProposalId: string | null;
    readonly ProposerUserId: string | null;
    readonly TargetGraphId: string | null;
    readonly ConceptId: string | null;
    readonly EdgeId: string | null;
    readonly ProposalType: string | null;
    readonly ProblemKey: string | null;
    readonly PayloadContradictionConceptIds: readonly string[];
}

async function resolveSystemReadUser(provider: IMetadataProvider, fallback: UserInfo): Promise<UserInfo> {
    try {
        const sys = await WellKnownUserSource.Instance.GetSystemUser(provider);
        return sys ?? fallback;
    } catch (err: unknown) {
        LogError(`CanonProposalAndContextReadSecurityHooks: failed resolving system user: ${err instanceof Error ? err.message : String(err)}`);
        return fallback;
    }
}

async function lookupConceptsGraphIds(
    conceptIds: readonly string[],
    provider: IMetadataProvider,
    readUser: UserInfo,
    markInternal: (p: RunViewParams) => void,
): Promise<UUIDMap<LiveConceptMeta>> {
    const out = new UUIDMap<LiveConceptMeta>();
    const unique = Array.from(new UUIDSet(conceptIds.filter((id) => id.trim().length > 0)));
    if (unique.length === 0 || !provider.EntityByName(GRAPH_CONCEPTS_ENTITY)) {
        return out;
    }
    const params: RunViewParams = {
        EntityName: GRAPH_CONCEPTS_ENTITY,
        Fields: ['ID', 'GraphID', 'Status'],
        ExtraFilter: `${quoteColForProvider(provider, 'ID')} IN (${unique.map((id) => `'${EscapeSQLString(id)}'`).join(',')})`,
        ResultType: 'simple',
        IgnoreMaxRows: true,
        BypassCache: true,
    };
    markInternal(params);
    const res = await RunView.FromMetadataProvider(provider).RunView<{ ID: string; GraphID: string; Status?: ConceptStatus | null }>(params, readUser);
    if (!res.Success) {
        throw new Error(`Failed loading concept metadata for proposal visibility check: ${res.ErrorMessage ?? 'unknown error'}`);
    }
    for (const row of res.Results ?? []) {
        if (row.ID && row.GraphID) {
            out.Set(row.ID, { GraphID: row.GraphID, Status: row.Status ?? null });
        }
    }
    return out;
}

async function lookupEdgesMeta(
    edgeIds: readonly string[],
    conceptsEntityId: string | null,
    provider: IMetadataProvider,
    readUser: UserInfo,
    markInternal: (p: RunViewParams) => void,
): Promise<UUIDMap<LiveEdgeMeta>> {
    const out = new UUIDMap<LiveEdgeMeta>();
    const unique = Array.from(new UUIDSet(edgeIds.filter((id) => id.trim().length > 0)));
    if (unique.length === 0 || !provider.EntityByName(GRAPH_EDGES_ENTITY)) {
        return out;
    }
    const params: RunViewParams = {
        EntityName: GRAPH_EDGES_ENTITY,
        Fields: ['ID', 'GraphID', 'Status', 'EdgeType', 'SourceEntityID', 'SourceRecordID', 'TargetEntityID', 'TargetRecordID'],
        ExtraFilter: `${quoteColForProvider(provider, 'ID')} IN (${unique.map((id) => `'${EscapeSQLString(id)}'`).join(',')})`,
        ResultType: 'simple',
        IgnoreMaxRows: true,
        BypassCache: true,
    };
    markInternal(params);
    const res = await RunView.FromMetadataProvider(provider).RunView<{
        ID: string;
        GraphID: string;
        Status?: EdgeStatus | null;
        EdgeType?: string | null;
        SourceEntityID: string | null;
        SourceRecordID: string | null;
        TargetEntityID: string | null;
        TargetRecordID: string | null;
    }>(params, readUser);
    if (!res.Success) {
        throw new Error(`Failed loading edge metadata for proposal visibility check: ${res.ErrorMessage ?? 'unknown error'}`);
    }
    for (const row of res.Results ?? []) {
        if (!row.ID || !row.GraphID) continue;
        const cids: string[] = [];
        if (conceptsEntityId && row.SourceEntityID && UUIDsEqual(row.SourceEntityID, conceptsEntityId) && row.SourceRecordID?.trim()) {
            cids.push(row.SourceRecordID.trim());
        }
        if (conceptsEntityId && row.TargetEntityID && UUIDsEqual(row.TargetEntityID, conceptsEntityId) && row.TargetRecordID?.trim()) {
            cids.push(row.TargetRecordID.trim());
        }
        const edgeType = row.EdgeType ?? null;
        out.Set(row.ID, {
            GraphID: row.GraphID,
            Status: row.Status ?? null,
            EdgeType: edgeType,
            IsContradicts: (edgeType ?? '').trim().toLowerCase() === 'contradicts',
            ConceptIds: cids,
        });
    }
    return out;
}

/**
 * Batched visibility resolution for `conceptIds` via core `ResolveVisibility` (Findings 417 & 429).
 * Returns a `UUIDSet` containing ONLY the concept IDs that resolved strictly `'Allowed'`.
 */
async function resolveAllowedConceptIds(
    conceptIds: readonly string[],
    contextUser: UserInfo,
    provider: IMetadataProvider,
    caller: string,
): Promise<UUIDSet> {
    const allowed = new UUIDSet();
    const unique = Array.from(new UUIDSet(conceptIds.filter((id) => id.trim().length > 0)));
    if (unique.length === 0) {
        return allowed;
    }
    const conceptEntity = provider.EntityByName(GRAPH_CONCEPTS_ENTITY);
    if (!conceptEntity) {
        return allowed;
    }
    LoadCoreVisibilityRules();
    const refs: VisibilityNodeRef[] = unique.map((id) => ({
        EntityName: GRAPH_CONCEPTS_ENTITY,
        EntityID: conceptEntity.ID,
        RecordID: id,
    }));
    // Finding 472: never pass SkipBaseRowCheck — concepts were loaded as system user, so
    // ResolveVisibility must enforce the caller's base-row permissions on MJ: Graph Concepts.
    const decisions = await ResolveVisibility(refs, contextUser, {
        Provider: provider,
        Caller: caller,
    });
    for (const id of unique) {
        const key = FormatVisibilityNodeKey(
            { EntityName: GRAPH_CONCEPTS_ENTITY, EntityID: conceptEntity.ID, RecordID: id },
            provider,
        );
        if (decisions.get(key)?.Outcome === 'Allowed') {
            allowed.Add(id);
        }
    }
    return allowed;
}

function parseProposalMeta(rows: readonly unknown[], graphsEntityId: string | null, conceptsEntityId: string | null): ProposalRowMeta[] {
    const parsed: ProposalRowMeta[] = [];
    for (let i = 0; i < rows.length; i++) {
        const row = rows[i];
        const proposalId = ReadProtectedRowStringField(row, 'ID');
        const proposerUserId = ReadProtectedRowStringField(row, 'UserID');
        const primaryScopeEntityId = ReadProtectedRowStringField(row, 'PrimaryScopeEntityID');
        const primaryScopeRecordId = ReadProtectedRowStringField(row, 'PrimaryScopeRecordID');
        const appliedConceptId = ReadProtectedRowStringField(row, 'AppliedGraphConceptID');
        const appliedEdgeId = ReadProtectedRowStringField(row, 'AppliedGraphEdgeID');
        const rawPayload = ReadProtectedRowStringField(row, 'ProposedPayload');
        const payload = rawPayload ? SafeJSONParse<ProposalPayloadGraphRef>(rawPayload) : null;

        let targetGraphId: string | null = null;
        if (graphsEntityId && primaryScopeEntityId && UUIDsEqual(primaryScopeEntityId, graphsEntityId) && primaryScopeRecordId) {
            targetGraphId = primaryScopeRecordId;
        } else if (typeof payload?.graphId === 'string' && payload.graphId.trim().length > 0) {
            targetGraphId = payload.graphId.trim();
        } else if (typeof payload?.graphID === 'string' && payload.graphID.trim().length > 0) {
            targetGraphId = payload.graphID.trim();
        }

        const payloadConceptId =
            (typeof payload?.conceptId === 'string' && payload.conceptId.trim().length > 0 ? payload.conceptId.trim() : null) ??
            (typeof payload?.conceptID === 'string' && payload.conceptID.trim().length > 0 ? payload.conceptID.trim() : null);

        const proposalType = ReadProtectedRowStringField(row, 'ProposalType');
        const problemKey = ReadProtectedRowStringField(row, 'ProblemKey');
        const payloadContradictionConceptIdSet = new UUIDSet();
        const addEndpointConceptId = (val: unknown): void => {
            if (typeof val === 'string' && val.trim().length > 0) {
                payloadContradictionConceptIdSet.Add(val.trim());
            }
        };
        addEndpointConceptId(payload?.conceptAID);
        addEndpointConceptId(payload?.conceptBID);
        const srcEntId = payload?.sourceEntityId ?? payload?.sourceEntityID;
        const srcRecId = payload?.sourceRecordId ?? payload?.sourceRecordID;
        const tgtEntId = payload?.targetEntityId ?? payload?.targetEntityID;
        const tgtRecId = payload?.targetRecordId ?? payload?.targetRecordID;
        if (srcRecId && (!srcEntId || (conceptsEntityId && UUIDsEqual(srcEntId, conceptsEntityId)))) {
            addEndpointConceptId(srcRecId);
        }
        if (tgtRecId && (!tgtEntId || (conceptsEntityId && UUIDsEqual(tgtEntId, conceptsEntityId)))) {
            addEndpointConceptId(tgtRecId);
        }

        parsed.push({
            Index: i,
            ProposalId: proposalId,
            ProposerUserId: proposerUserId,
            TargetGraphId: targetGraphId,
            ConceptId: appliedConceptId ?? payloadConceptId,
            EdgeId: appliedEdgeId,
            ProposalType: proposalType,
            ProblemKey: problemKey,
            PayloadContradictionConceptIds: Array.from(payloadContradictionConceptIdSet),
        });
    }
    return parsed;
}

const GLOBAL_KEY_PROPOSAL_GRAPH_ACCESS_CACHE = '__MJ_CANON_PROPOSAL_GRAPH_ACCESS_CACHE__';

function getRequestGraphAccessCache(): WeakMap<RunViewParams, RequestGraphAccessEvaluator> {
    const store = GetGlobalObjectStore();
    if (store) {
        const existing = store[GLOBAL_KEY_PROPOSAL_GRAPH_ACCESS_CACHE];
        if (existing instanceof WeakMap) {
            return existing;
        }
        const created = new WeakMap<RunViewParams, RequestGraphAccessEvaluator>();
        store[GLOBAL_KEY_PROPOSAL_GRAPH_ACCESS_CACHE] = created;
        return created;
    }
    return new WeakMap<RunViewParams, RequestGraphAccessEvaluator>();
}

/**
 * Finding 505: per-request batched graph-access evaluator shared across `PreRunView`
 * (`buildProposalSqlSecurityPredicate`), `PostRunView` (`evaluateProposalRows` /
 * `proposalSourceHooks`), and paged visible-count probes.
 *
 * When `MJ: Graph Permissions` is present in metadata, resolves ALL readable/approvable graphs
 * for the caller in ONE batched `GraphPermissionProvider` query per request instead of running
 * `2 * G` per-graph queries on every read. When `MJ: Graph Permissions` is absent (minimal unit
 * fixtures), falls back to `GraphEngine.Instance.CanUserReadGraph` / `CanUserApproveGraph` while
 * still memoizing each `(graphId, action)` result for the duration of the request.
 */
class RequestGraphAccessEvaluator {
    private readonly _user: UserInfo;
    private readonly _provider: IMetadataProvider;
    private readonly _hasPermissionsEntity: boolean;
    private readonly _isOwner: boolean;
    private readonly _isInactiveOrMissing: boolean;
    private readonly _isGraphAdmin: boolean;
    private readonly _hasGlobalApproveEdges: boolean;

    private _userResourcesLoaded = false;
    private _userResourcesFailed = false;
    private readonly _readableFromResources = new UUIDSet();
    private readonly _approvableFromResources = new UUIDSet();

    private readonly _directDenyCheckedIds = new UUIDSet();
    private readonly _directDeniedIds = new UUIDSet();

    private readonly _fallbackReadCache = new UUIDMap<boolean>();
    private readonly _fallbackApproveCache = new UUIDMap<boolean>();

    public constructor(user: UserInfo, provider: IMetadataProvider) {
        this._user = user;
        this._provider = provider;
        this._hasPermissionsEntity = Boolean(provider.EntityByName?.(GRAPH_PERMISSIONS_ENTITY));
        this._isInactiveOrMissing = !user?.ID || user.IsActive === false;
        this._isOwner = !this._isInactiveOrMissing && user.Type?.trim().toLowerCase() === 'owner';
        this._isGraphAdmin = !this._isInactiveOrMissing && !this._isOwner && GraphEngine.Instance.IsGraphAdminUser(user);
        this._hasGlobalApproveEdges =
            !this._isInactiveOrMissing &&
            !this._isOwner &&
            !this._isGraphAdmin &&
            Boolean(
                provider.Authorizations?.length &&
                    EvaluateAuthorizationChecks([GRAPH_APPROVE_EDGES_AUTHORIZATION], user, provider.Authorizations)[0]
                        ?.Allowed === true,
            );
    }

    public Matches(user: UserInfo, provider: IMetadataProvider): boolean {
        return this._provider === provider && Boolean(this._user.ID && user.ID && UUIDsEqual(this._user.ID, user.ID));
    }

    /**
     * Preloads batched permission data for `graphIds` so subsequent `CanRead` / `CanApprove` calls
     * hit memory without issuing per-graph queries.
     */
    public async PreloadForGraphs(graphIds: readonly string[], logTag: string): Promise<void> {
        if (this._isInactiveOrMissing || this._isOwner || !this._hasPermissionsEntity) {
            return;
        }
        if (this._isGraphAdmin) {
            await this.ensureDirectDeniesLoaded(graphIds, logTag);
            return;
        }
        await this.ensureUserResourcesLoaded(logTag);
        if (this._hasGlobalApproveEdges) {
            const needDenyCheck = graphIds.filter((gid) => gid.trim().length > 0 && !this._approvableFromResources.Has(gid));
            if (needDenyCheck.length > 0) {
                await this.ensureDirectDeniesLoaded(needDenyCheck, logTag);
            }
        }
    }

    public async CanRead(graphId: string, logTag: string): Promise<boolean> {
        const trimmed = graphId.trim();
        if (!trimmed || this._isInactiveOrMissing) {
            return false;
        }
        if (this._isOwner) {
            return true;
        }
        if (this._hasPermissionsEntity) {
            if (this._isGraphAdmin) {
                await this.ensureDirectDeniesLoaded([trimmed], logTag);
                return !this._directDeniedIds.Has(trimmed);
            }
            await this.ensureUserResourcesLoaded(logTag);
            return !this._userResourcesFailed && this._readableFromResources.Has(trimmed);
        }
        const cached = this._fallbackReadCache.Get(trimmed);
        if (cached !== undefined) {
            return cached;
        }
        try {
            const allowed = await GraphEngine.Instance.CanUserReadGraph(this._user, trimmed, this._provider);
            this._fallbackReadCache.Set(trimmed, allowed);
            return allowed;
        } catch (err: unknown) {
            LogError(`${logTag}: CanUserReadGraph failed for '${trimmed}'; failing closed: ${err instanceof Error ? err.message : String(err)}`);
            this._fallbackReadCache.Set(trimmed, false);
            return false;
        }
    }

    public async CanApprove(graphId: string, logTag: string): Promise<boolean> {
        const trimmed = graphId.trim();
        if (!trimmed || this._isInactiveOrMissing) {
            return false;
        }
        if (this._isOwner) {
            return true;
        }
        if (this._hasPermissionsEntity) {
            if (this._isGraphAdmin) {
                await this.ensureDirectDeniesLoaded([trimmed], logTag);
                return !this._directDeniedIds.Has(trimmed);
            }
            await this.ensureUserResourcesLoaded(logTag);
            if (this._userResourcesFailed) {
                return false;
            }
            if (this._approvableFromResources.Has(trimmed)) {
                return true;
            }
            if (this._hasGlobalApproveEdges) {
                await this.ensureDirectDeniesLoaded([trimmed], logTag);
                return !this._directDeniedIds.Has(trimmed);
            }
            return false;
        }
        const cached = this._fallbackApproveCache.Get(trimmed);
        if (cached !== undefined) {
            return cached;
        }
        try {
            const allowed = await GraphEngine.Instance.CanUserApproveGraph(this._user, trimmed, this._provider);
            this._fallbackApproveCache.Set(trimmed, allowed);
            return allowed;
        } catch (err: unknown) {
            LogError(`${logTag}: CanUserApproveGraph failed for '${trimmed}'; failing closed: ${err instanceof Error ? err.message : String(err)}`);
            this._fallbackApproveCache.Set(trimmed, false);
            return false;
        }
    }

    private async ensureUserResourcesLoaded(logTag: string): Promise<void> {
        if (this._userResourcesLoaded) {
            return;
        }
        this._userResourcesLoaded = true;
        try {
            const permProvider = GetGraphPermissionProvider();
            const resources = await permProvider.GetUserResources(this._user, 'Graphs', this._provider);
            for (const r of resources) {
                if (r.Actions.includes('Read')) {
                    this._readableFromResources.Add(r.ResourceID);
                }
                if (r.Actions.includes('Admin')) {
                    this._approvableFromResources.Add(r.ResourceID);
                }
            }
        } catch (err: unknown) {
            this._userResourcesFailed = true;
            LogError(`${logTag}: failed loading batched graph permissions for user '${this._user.ID}'; failing closed: ${err instanceof Error ? err.message : String(err)}`);
        }
    }

    private async ensureDirectDeniesLoaded(graphIds: readonly string[], logTag: string): Promise<void> {
        const unseen: string[] = [];
        const seenBatch = new UUIDSet();
        for (const raw of graphIds) {
            const trimmed = raw.trim();
            if (trimmed.length > 0 && !this._directDenyCheckedIds.Has(trimmed) && !seenBatch.Has(trimmed)) {
                seenBatch.Add(trimmed);
                unseen.push(trimmed);
            }
        }
        if (unseen.length === 0) {
            return;
        }
        for (const id of unseen) {
            this._directDenyCheckedIds.Add(id);
        }
        try {
            const permProvider = GetGraphPermissionProvider();
            const denied = await permProvider.GetDirectUserDeniedGraphIds(this._user, unseen, this._provider);
            for (const id of denied) {
                this._directDeniedIds.Add(id);
            }
        } catch (err: unknown) {
            LogError(`${logTag}: failed checking direct graph denies for user '${this._user.ID}'; failing closed: ${err instanceof Error ? err.message : String(err)}`);
            for (const id of unseen) {
                this._directDeniedIds.Add(id);
            }
        }
    }
}

function getOrCreateRequestGraphAccess(
    params: RunViewParams,
    contextUser: UserInfo,
    provider: IMetadataProvider,
): RequestGraphAccessEvaluator {
    const cache = getRequestGraphAccessCache();
    const existing = cache.get(params);
    if (existing && existing.Matches(contextUser, provider)) {
        return existing;
    }
    const created = new RequestGraphAccessEvaluator(contextUser, provider);
    cache.set(params, created);
    return created;
}

function transferRequestGraphAccessCache(previousParams: RunViewParams, nextParams: RunViewParams): void {
    const cache = getRequestGraphAccessCache();
    const existing = cache.get(previousParams);
    if (existing) {
        cache.set(nextParams, existing);
        cache.delete(previousParams);
    }
}

function clearRequestGraphAccessCache(params: RunViewParams): void {
    getRequestGraphAccessCache().delete(params);
}

/**
 * Shared batched evaluator for `MJ: AI Agent Learning Cycle Proposals` rows (Findings 417, 429 & 505):
 * - Linked to a graph concept or edge: caller must have `Read` on the graph AND every linked
 *   concept must resolve `'Allowed'` in ONE batched `ResolveVisibility` call; otherwise DROP.
 * - Unlinked graph proposal (has target graph, no linked concept/edge) OR proposal targeting a
 *   deleted/retracted concept or edge: readable ONLY by its proposer (`UserID === contextUser.ID`)
 *   OR a holder of `Approve` on the target graph; otherwise DROP.
 * - Non-graph proposal (no graph scope and no linked concept/edge): kept unchanged.
 */
/** Redaction classification emitted by {@link evaluateProposalRowsDetailed} for Decision C15 / A69 / A38. */
export type ProposalRowRedactionKind = 'none' | 'a69_contradiction' | 'a38_applied_concept_name';

export interface DetailedProposalRowDecision {
    readonly Decision: ProtectedRowDecision;
    readonly RedactKind: ProposalRowRedactionKind;
}

async function evaluateProposalRows(
    rows: readonly unknown[],
    params: RunViewParams,
    contextUser: UserInfo,
    provider: IMetadataProvider,
    markInternal: (p: RunViewParams) => void,
): Promise<ProtectedRowDecision[]> {
    const detailed = await evaluateProposalRowsDetailed(rows, params, contextUser, provider, markInternal);
    return detailed.map((d) => d.Decision);
}

/**
 * Evaluates proposal visibility decisions while distinguishing A69 contradiction redactions from
 * A38 virtual `AppliedGraphConcept` blanking so `MJ: Record Changes` (Decision C15) can apply
 * strict allow-list redaction on redacted contradiction proposal audit rows.
 */
export async function EvaluateProposalRowsDetailedForRecordChanges(
    rows: readonly unknown[],
    contextUser: UserInfo,
    provider: IMetadataProvider,
    markInternal: (p: RunViewParams) => void,
): Promise<DetailedProposalRowDecision[]> {
    return evaluateProposalRowsDetailed(
        rows,
        { EntityName: LEARNING_CYCLE_PROPOSALS_ENTITY },
        contextUser,
        provider,
        markInternal,
    );
}

async function evaluateProposalRowsDetailed(
    rows: readonly unknown[],
    params: RunViewParams,
    contextUser: UserInfo,
    provider: IMetadataProvider,
    markInternal: (p: RunViewParams) => void,
    graphAccessOverride?: RequestGraphAccessEvaluator,
): Promise<DetailedProposalRowDecision[]> {
    const probesRestricted = DoesProposalQueryProbeRestrictedColumns(params);
    const graphsEntityId = provider.EntityByName(GRAPHS_ENTITY)?.ID ?? null;
    const conceptsEntityId = provider.EntityByName(GRAPH_CONCEPTS_ENTITY)?.ID ?? null;
    const metas = parseProposalMeta(rows, graphsEntityId, conceptsEntityId);

    const conceptIdsToLookup: string[] = [];
    const edgeIdsToLookup: string[] = [];
    for (const m of metas) {
        // Findings 465 (A38), 478 & 500: always look up every linked ConceptId and EdgeId so we
        // know whether the target still exists and is live vs. deleted or retracted.
        if (m.ConceptId) {
            conceptIdsToLookup.push(m.ConceptId);
        }
        if (m.EdgeId) {
            edgeIdsToLookup.push(m.EdgeId);
        }
    }

    const readUser = await resolveSystemReadUser(provider, contextUser);
    const [conceptMetaMap, edgeMetaMap] = await Promise.all([
        lookupConceptsGraphIds(conceptIdsToLookup, provider, readUser, markInternal),
        lookupEdgesMeta(edgeIdsToLookup, conceptsEntityId, provider, readUser, markInternal),
    ]);

    const conceptIdsToCheck = new UUIDSet();
    const graphIdsForReadCheck = new UUIDSet();
    const graphIdsForApproveCheck = new UUIDSet();

    interface ResolvedProposalRow {
        readonly Meta: ProposalRowMeta;
        readonly EffectiveGraphId: string | null;
        readonly LinkedConceptIds: string[];
        readonly HasLinkedGraphRow: boolean;
        readonly HasDeletedOrRetractedTarget: boolean;
        readonly IsContradictionProposal: boolean;
        readonly ContradictionEndpointConceptIds: string[];
    }

    const resolved: ResolvedProposalRow[] = metas.map((m) => {
        const edgeMeta = m.EdgeId ? edgeMetaMap.Get(m.EdgeId) : undefined;
        const conceptMeta = m.ConceptId ? conceptMetaMap.Get(m.ConceptId) : undefined;
        const effectiveGraphId = m.TargetGraphId ?? conceptMeta?.GraphID ?? edgeMeta?.GraphID ?? null;
        const linkedConceptIds: string[] = [];
        let hasDeletedOrRetractedTarget = false;
        if (m.ConceptId) {
            const isRetracted = Boolean(conceptMeta?.Status && RETRACTED_CONCEPT_STATUSES.has(conceptMeta.Status));
            if (conceptMeta && !isRetracted) {
                linkedConceptIds.push(m.ConceptId);
            } else {
                // Finding 478: treat retracted ('Deprecated'/'Rejected') concepts the same as deleted
                // so proposer & graph Approve holders retain visibility with AppliedGraphConcept blanked.
                hasDeletedOrRetractedTarget = true;
            }
        }
        if (m.EdgeId) {
            const isRetractedEdge = Boolean(edgeMeta?.Status && RETRACTED_EDGE_STATUSES.has(edgeMeta.Status));
            if (edgeMeta && !isRetractedEdge) {
                for (const cid of edgeMeta.ConceptIds) {
                    linkedConceptIds.push(cid);
                }
            } else {
                // Finding 500: treat retracted ('Rejected') edges the same as deleted edges.
                hasDeletedOrRetractedTarget = true;
            }
        }
        const isContradictionProposal = Boolean(
            edgeMeta?.IsContradicts ||
            m.ProposalType === 'Resolve Graph Contradiction' ||
            (m.ProblemKey ?? '').startsWith('canon:contradiction:') ||
            (m.ProblemKey ?? '').startsWith('canon:contradiction-sweep:'),
        );
        // Decision A69 (Finding 1231): always resolve endpoint visibility for contradiction proposals
        // (even after the Contradicts edge is Rejected) so Title and Claim are only returned when
        // the reader can see BOTH concepts.
        const contradictionEndpointConceptIds = isContradictionProposal
            ? (edgeMeta && edgeMeta.ConceptIds.length > 0 ? [...edgeMeta.ConceptIds] : [...m.PayloadContradictionConceptIds])
            : [];
        const hasLinkedGraphRow = Boolean(m.ConceptId || m.EdgeId);
        for (const cid of linkedConceptIds) {
            conceptIdsToCheck.Add(cid);
        }
        for (const cid of contradictionEndpointConceptIds) {
            conceptIdsToCheck.Add(cid);
        }
        if (effectiveGraphId) {
            if (hasLinkedGraphRow && !hasDeletedOrRetractedTarget) {
                graphIdsForReadCheck.Add(effectiveGraphId);
            } else {
                graphIdsForApproveCheck.Add(effectiveGraphId);
            }
        }
        return {
            Meta: m,
            EffectiveGraphId: effectiveGraphId,
            LinkedConceptIds: linkedConceptIds,
            HasLinkedGraphRow: hasLinkedGraphRow,
            HasDeletedOrRetractedTarget: hasDeletedOrRetractedTarget,
            IsContradictionProposal: isContradictionProposal,
            ContradictionEndpointConceptIds: contradictionEndpointConceptIds,
        };
    });

    // Finding 472: resolve all linked concepts in one batched ResolveVisibility call WITHOUT SkipBaseRowCheck.
    const allowedConceptIds = await resolveAllowedConceptIds(
        Array.from(conceptIdsToCheck),
        contextUser,
        provider,
        'CanonProposalReadSecurityHook',
    );

    const graphAccess = graphAccessOverride ?? getOrCreateRequestGraphAccess(params, contextUser, provider);
    const allNeededGraphIds = Array.from(new UUIDSet([...graphIdsForReadCheck, ...graphIdsForApproveCheck]));
    await graphAccess.PreloadForGraphs(allNeededGraphIds, 'CanonProposalReadSecurityHook');

    const graphReadCache = new UUIDMap<boolean>();
    for (const gid of graphIdsForReadCheck) {
        graphReadCache.Set(gid, await graphAccess.CanRead(gid, 'CanonProposalReadSecurityHook'));
    }

    const graphApproveCache = new UUIDMap<boolean>();
    for (const gid of graphIdsForApproveCheck) {
        graphApproveCache.Set(gid, await graphAccess.CanApprove(gid, 'CanonProposalReadSecurityHook'));
    }

    return resolved.map((entry, idx): DetailedProposalRowDecision => {
        const { Meta, EffectiveGraphId, LinkedConceptIds, HasLinkedGraphRow, HasDeletedOrRetractedTarget } = entry;
        if (!EffectiveGraphId && !HasLinkedGraphRow) {
            return { Decision: { Action: 'Keep' }, RedactKind: 'none' };
        }
        const canSeeBothContradictionEndpoints =
            entry.IsContradictionProposal &&
            entry.ContradictionEndpointConceptIds.length >= 2 &&
            entry.ContradictionEndpointConceptIds.every((cid) => allowedConceptIds.Has(cid));
        if (HasLinkedGraphRow && !HasDeletedOrRetractedTarget) {
            if (!EffectiveGraphId || graphReadCache.Get(EffectiveGraphId) !== true) {
                return { Decision: { Action: 'Drop' }, RedactKind: 'none' };
            }
            // Decision A69 (Finding 1237): ANY contradiction proposal (Proposed, Approved, or
            // Provisional edge) where the reader cannot see BOTH endpoint concepts is KEPT so it
            // still counts, with all text fields blanked and ProposedPayload stripped of judge text.
            if (entry.IsContradictionProposal) {
                if (canSeeBothContradictionEndpoints) {
                    return { Decision: { Action: 'Keep' }, RedactKind: 'none' };
                }
                if (probesRestricted) {
                    return { Decision: { Action: 'Drop' }, RedactKind: 'a69_contradiction' };
                }
                return {
                    Decision: { Action: 'Transform', Row: redactRestrictedContradictionProposalRow(rows[idx]) },
                    RedactKind: 'a69_contradiction',
                };
            }
            if (LinkedConceptIds.some((cid) => !allowedConceptIds.Has(cid))) {
                return { Decision: { Action: 'Drop' }, RedactKind: 'none' };
            }
            return { Decision: { Action: 'Keep' }, RedactKind: 'none' };
        }
        // Unlinked graph proposal OR proposal whose linked concept/edge was deleted/retracted (Findings 417, 465 & 500):
        // readable ONLY by its proposer (`UserID === contextUser.ID`) OR a holder of `Approve` on EffectiveGraphId,
        // with concept display fields blanked so the review trail survives without leaking deleted/unapproved concept text.
        const isProposer = Boolean(Meta.ProposerUserId && contextUser.ID && UUIDsEqual(Meta.ProposerUserId, contextUser.ID));
        const canApprove = EffectiveGraphId ? graphApproveCache.Get(EffectiveGraphId) === true : false;
        if (!isProposer && !canApprove) {
            return { Decision: { Action: 'Drop' }, RedactKind: 'none' };
        }
        // Defense-in-depth (Findings 429 & 465) + Decision A69 (Findings 1231 & 1237):
        // - For contradiction proposals, return text fields and judge payload ONLY to a reader who
        //   can see BOTH endpoint concepts; otherwise keep the row with all text blanked & payload sanitized.
        // - Blank AppliedGraphConcept label whenever the concept is absent or retracted.
        const rawRow = rows[idx];
        if (entry.IsContradictionProposal && !canSeeBothContradictionEndpoints) {
            if (probesRestricted) {
                return { Decision: { Action: 'Drop' }, RedactKind: 'a69_contradiction' };
            }
            return {
                Decision: { Action: 'Transform', Row: redactRestrictedContradictionProposalRow(rawRow) },
                RedactKind: 'a69_contradiction',
            };
        }
        if (ReadProtectedRowStringField(rawRow, 'AppliedGraphConcept')) {
            if (probesRestricted) {
                return { Decision: { Action: 'Drop' }, RedactKind: 'a38_applied_concept_name' };
            }
            return {
                Decision: { Action: 'Transform', Row: BlankFieldsOnProtectedRow(rawRow, ['AppliedGraphConcept']) },
                RedactKind: 'a38_applied_concept_name',
            };
        }
        return { Decision: { Action: 'Keep' }, RedactKind: 'none' };
    });
}

/**
 * Finding 507: quotes a SQL column identifier using the provider's typed `DatabaseProviderBase.QuoteIdentifier`.
 * Never falls back to SQL Server brackets `[col]` and uses no structural cast; throws to fail closed
 * if the provider does not inherit `DatabaseProviderBase`.
 */
function quoteColForProvider(provider: IMetadataProvider, columnName: string): string {
    if (provider instanceof DatabaseProviderBase) {
        return provider.QuoteIdentifier(columnName);
    }
    throw new Error(
        `CanonProposalAndContextReadSecurityHooks: provider lacks typed DatabaseProviderBase.QuoteIdentifier; cannot safely quote column '${columnName}'.`,
    );
}

/**
 * Findings 458 & 505: builds a server-authored SQL security predicate pushed through the Finding 427
 * `AttachServerSecurityPredicate` channel so Proposals queries filter out unauthorized graphs in
 * SQL before `PostRunView` executes, while leaving non-graph proposals and the caller's own
 * proposals untouched in SQL.
 *
 * Uses the request-scoped {@link RequestGraphAccessEvaluator} so all graphs are evaluated via ONE
 * batched permission query per request (reused by `PostRunView` and any paged count probe).
 */
async function buildProposalSqlSecurityPredicate(
    params: RunViewParams,
    contextUser: UserInfo,
    provider: IMetadataProvider,
): Promise<string | null> {
    const graphsEntityId = provider.EntityByName?.(GRAPHS_ENTITY)?.ID ?? null;
    if (!graphsEntityId) {
        return null;
    }
    const graphs = GraphEngine.Instance?.Graphs ?? [];
    if (graphs.length === 0) {
        return null;
    }

    const graphIds = graphs.map((g) => g?.ID).filter((id): id is string => typeof id === 'string' && id.trim().length > 0);
    const graphAccess = getOrCreateRequestGraphAccess(params, contextUser, provider);
    await graphAccess.PreloadForGraphs(graphIds, 'CanonProposalReadSecurityHook');

    const inaccessibleGraphIds: string[] = [];
    for (const gid of graphIds) {
        const canRead = await graphAccess.CanRead(gid, 'CanonProposalReadSecurityHook');
        if (canRead) {
            continue;
        }
        const canApprove = await graphAccess.CanApprove(gid, 'CanonProposalReadSecurityHook');
        if (!canApprove) {
            inaccessibleGraphIds.push(gid);
        }
    }

    if (inaccessibleGraphIds.length === 0) {
        return null;
    }

    const qScopeEntity = quoteColForProvider(provider, 'PrimaryScopeEntityID');
    const qScopeRecord = quoteColForProvider(provider, 'PrimaryScopeRecordID');
    const qUser = quoteColForProvider(provider, 'UserID');
    const escapedGraphsEntity = EscapeSQLString(graphsEntityId);
    const deniedList = inaccessibleGraphIds.map((id) => `'${EscapeSQLString(id)}'`).join(', ');
    const notDeniedGraph = `NOT (${qScopeEntity} = '${escapedGraphsEntity}' AND ${qScopeRecord} IN (${deniedList}))`;
    if (contextUser.ID) {
        // Proposer may still see their own unlinked/retracted-target proposals; PostRunView still checks linked concepts.
        return `(${notDeniedGraph} OR ${qUser} = '${EscapeSQLString(contextUser.ID)}')`;
    }
    return `(${notDeniedGraph})`;
}

// ---------------------------------------------------------------------------
// 1. MJ: AI Agent Learning Cycle Proposals (Findings 417, 429, 458 & 505)
// ---------------------------------------------------------------------------

const proposalHooks = CreateProtectedEntityReadHooks({
    EntityName: LEARNING_CYCLE_PROPOSALS_ENTITY,
    LogTag: 'CanonProposalReadSecurityHook',
    ExemptOwners: true,
    RequiredFields: () => PROPOSAL_REQUIRED_FIELDS,
    BuildSqlSecurityPredicate: buildProposalSqlSecurityPredicate,
    OnParamsCloned: transferRequestGraphAccessCache,
    OnRequestComplete: clearRequestGraphAccessCache,
    EvaluateRows: (rows, params, user, provider) =>
        evaluateProposalRows(rows, params, user, provider, (p) => proposalHooks.MarkInternalParams(p)),
});

export const CanonProposalPreRunViewHook = proposalHooks.PreRunViewHook;
export const CanonProposalPostRunViewHook = proposalHooks.PostRunViewHook;
export const EnforceProposalDirectLoadVisibility = proposalHooks.EnforceDirectLoad;

// ---------------------------------------------------------------------------
// 2. MJ: AI Agent Learning Cycle Proposal Sources (Findings 417 & 429)
// ---------------------------------------------------------------------------

export interface DetailedProposalSourceRowDecision {
    readonly Decision: ProtectedRowDecision;
    readonly RedactKind: 'none' | 'a69_contradiction';
}

export async function EvaluateProposalSourceRowsForRecordChanges(
    rows: readonly unknown[],
    contextUser: UserInfo,
    provider: IMetadataProvider,
    markInternal: (p: RunViewParams) => void,
): Promise<ProtectedRowDecision[]> {
    const detailed = await EvaluateProposalSourceRowsDetailedForRecordChanges(rows, contextUser, provider, markInternal);
    return detailed.map((d) => d.Decision);
}

export function EvaluateProposalSourceRowsDetailedForRecordChanges(
    rows: readonly unknown[],
    contextUser: UserInfo,
    provider: IMetadataProvider,
    markInternal: (p: RunViewParams) => void,
): Promise<DetailedProposalSourceRowDecision[]> {
    return evaluateProposalSourceRowsDetailed(rows, { EntityName: LEARNING_CYCLE_PROPOSAL_SOURCES_ENTITY }, contextUser, provider, markInternal);
}

async function evaluateProposalSourceRows(
    rows: readonly unknown[],
    params: RunViewParams,
    contextUser: UserInfo,
    provider: IMetadataProvider,
    markInternal?: (p: RunViewParams) => void,
): Promise<ProtectedRowDecision[]> {
    const detailed = await evaluateProposalSourceRowsDetailed(rows, params, contextUser, provider, markInternal);
    return detailed.map((d) => d.Decision);
}

async function evaluateProposalSourceRowsDetailed(
    rows: readonly unknown[],
    params: RunViewParams,
    contextUser: UserInfo,
    provider: IMetadataProvider,
    markInternal?: (p: RunViewParams) => void,
): Promise<DetailedProposalSourceRowDecision[]> {
    const markProposalInternal = markInternal ?? ((p: RunViewParams) => proposalHooks.MarkInternalParams(p));
    const markSourceInternal = markInternal ?? ((p: RunViewParams) => proposalSourceHooks.MarkInternalParams(p));
    const conceptsEntityId = provider.EntityByName(GRAPH_CONCEPTS_ENTITY)?.ID ?? null;
    const readUser = await resolveSystemReadUser(provider, contextUser);
    const graphAccess = getOrCreateRequestGraphAccess(params, contextUser, provider);
    const probesRestricted = DoesProposalSourceQueryProbeRestrictedColumns(params);

    const rowEntries = rows.map((row) => ({
        Row: row,
        ProposalId: ReadProtectedRowStringField(row, 'ProposalID'),
        SourceConceptId: ReadProtectedRowStringField(row, 'SourceGraphConceptID'),
        SourceEdgeId: ReadProtectedRowStringField(row, 'SourceGraphEdgeID'),
    }));

    const parentProposalIds = Array.from(
        new UUIDSet(rowEntries.map((e) => e.ProposalId).filter((id): id is string => Boolean(id))),
    );
    const visibleParentProposalIds = new UUIDSet();
    const a69RedactedParentProposalIds = new UUIDSet();
    if (parentProposalIds.length > 0 && provider.EntityByName(LEARNING_CYCLE_PROPOSALS_ENTITY)) {
        const pParams: RunViewParams = {
            EntityName: LEARNING_CYCLE_PROPOSALS_ENTITY,
            Fields: [...PROPOSAL_REQUIRED_FIELDS],
            ExtraFilter: `${quoteColForProvider(provider, 'ID')} IN (${parentProposalIds.map((id) => `'${EscapeSQLString(id)}'`).join(',')})`,
            ResultType: 'simple',
            IgnoreMaxRows: true,
            BypassCache: true,
        };
        markProposalInternal(pParams);
        const pRes = await RunView.FromMetadataProvider(provider).RunView<Record<string, unknown>>(pParams, readUser);
        if (!pRes.Success) {
            throw new Error(`Failed loading parent proposals for proposal-source security check: ${pRes.ErrorMessage ?? 'unknown error'}`);
        }
        const parentRows = Array.isArray(pRes.Results) ? pRes.Results : [];
        const parentDecisions = await evaluateProposalRowsDetailed(
            parentRows,
            { EntityName: LEARNING_CYCLE_PROPOSALS_ENTITY },
            contextUser,
            provider,
            markProposalInternal,
            graphAccess,
        );
        for (let i = 0; i < parentRows.length; i++) {
            const parentDecision = parentDecisions[i];
            if (parentDecision?.Decision.Action !== 'Drop') {
                const pid = ReadProtectedRowStringField(parentRows[i], 'ID');
                if (pid) {
                    visibleParentProposalIds.Add(pid);
                    if (parentDecision.RedactKind === 'a69_contradiction') {
                        a69RedactedParentProposalIds.Add(pid);
                    }
                }
            }
        }
    }

    const edgeIds = rowEntries.map((e) => e.SourceEdgeId).filter((id): id is string => Boolean(id));
    const edgeMetaMap = await lookupEdgesMeta(edgeIds, conceptsEntityId, provider, readUser, markSourceInternal);

    const conceptIds = new UUIDSet();
    const edgeGraphIds = new UUIDSet();
    for (const e of rowEntries) {
        if (e.SourceConceptId) {
            conceptIds.Add(e.SourceConceptId);
        }
        if (e.SourceEdgeId) {
            const em = edgeMetaMap.Get(e.SourceEdgeId);
            if (em) {
                edgeGraphIds.Add(em.GraphID);
                for (const cid of em.ConceptIds) {
                    conceptIds.Add(cid);
                }
            }
        }
    }

    const [allowedConceptIds, conceptMetaMap] = await Promise.all([
        resolveAllowedConceptIds(
            Array.from(conceptIds),
            contextUser,
            provider,
            'CanonProposalSourceReadSecurityHook',
        ),
        lookupConceptsGraphIds(Array.from(conceptIds), provider, readUser, markSourceInternal),
    ]);

    for (const [, cm] of conceptMetaMap) {
        edgeGraphIds.Add(cm.GraphID);
    }
    await graphAccess.PreloadForGraphs(Array.from(edgeGraphIds), 'CanonProposalSourceReadSecurityHook');
    const graphReadCache = new UUIDMap<boolean>();
    for (const gid of edgeGraphIds) {
        graphReadCache.Set(gid, await graphAccess.CanRead(gid, 'CanonProposalSourceReadSecurityHook'));
    }

    return rowEntries.map((entry): DetailedProposalSourceRowDecision => {
        if (!entry.ProposalId || !visibleParentProposalIds.Has(entry.ProposalId)) {
            return { Decision: { Action: 'Drop' }, RedactKind: 'none' };
        }
        if (entry.SourceConceptId) {
            const cm = conceptMetaMap.Get(entry.SourceConceptId);
            if (!cm || graphReadCache.Get(cm.GraphID) !== true || !allowedConceptIds.Has(entry.SourceConceptId)) {
                return { Decision: { Action: 'Drop' }, RedactKind: 'none' };
            }
        }
        if (entry.SourceEdgeId) {
            const em = edgeMetaMap.Get(entry.SourceEdgeId);
            const isRetractedEdge = Boolean(em?.Status && RETRACTED_EDGE_STATUSES.has(em.Status));
            if (
                !em ||
                isRetractedEdge ||
                graphReadCache.Get(em.GraphID) !== true ||
                em.ConceptIds.some((cid) => !allowedConceptIds.Has(cid))
            ) {
                return { Decision: { Action: 'Drop' }, RedactKind: 'none' };
            }
        }
        if (a69RedactedParentProposalIds.Has(entry.ProposalId)) {
            if (probesRestricted) {
                return { Decision: { Action: 'Drop' }, RedactKind: 'a69_contradiction' };
            }
            const blanked = BlankFieldsOnProtectedRow(entry.Row, ['Proposal']);
            return {
                Decision: blanked === entry.Row ? { Action: 'Keep' } : { Action: 'Transform', Row: blanked },
                RedactKind: 'a69_contradiction',
            };
        }
        return { Decision: { Action: 'Keep' }, RedactKind: 'none' };
    });
}

const proposalSourceHooks = CreateProtectedEntityReadHooks({
    EntityName: LEARNING_CYCLE_PROPOSAL_SOURCES_ENTITY,
    LogTag: 'CanonProposalSourceReadSecurityHook',
    ExemptOwners: true,
    RequiredFields: () => PROPOSAL_SOURCE_REQUIRED_FIELDS,
    OnParamsCloned: transferRequestGraphAccessCache,
    OnRequestComplete: clearRequestGraphAccessCache,
    EvaluateRows: (rows, params, contextUser, provider) =>
        evaluateProposalSourceRows(rows, params, contextUser, provider),
});

export const CanonProposalSourcePreRunViewHook = proposalSourceHooks.PreRunViewHook;
export const CanonProposalSourcePostRunViewHook = proposalSourceHooks.PostRunViewHook;
export const EnforceProposalSourceDirectLoadVisibility = proposalSourceHooks.EnforceDirectLoad;

@RegisterClass(BaseEntity, LEARNING_CYCLE_PROPOSAL_SOURCES_ENTITY)
export class MJAIAgentLearningCycleProposalSourceEntityServer extends MJAIAgentLearningCycleProposalSourceEntity {
    public override get DefaultSkipAsyncValidation(): boolean {
        return false;
    }

    public override async Load(ID: string, EntityRelationshipsToLoad?: string[]): Promise<boolean> {
        const key = CompositeKey.FromID(ID); // first-pk-ok: 'MJ: AI Agent Learning Cycle Proposal Sources' has single GUID PK 'ID'
        return this.InnerLoad(key, EntityRelationshipsToLoad);
    }

    public override async InnerLoad(
        compositeKey: CompositeKey,
        EntityRelationshipsToLoad?: string[],
    ): Promise<boolean> {
        const loaded = await super.InnerLoad(compositeKey, EntityRelationshipsToLoad);
        if (!loaded) {
            return false;
        }
        const provider = isMetadataProvider(this.ProviderToUse) ? this.ProviderToUse : null;
        return EnforceProposalSourceDirectLoadVisibility(this, this.ContextCurrentUser, provider);
    }

    public override async ValidateAsync(): Promise<ValidationResult> {
        const result = await super.ValidateAsync();
        const freezeError = await this.evaluateParentProposalFreezeErrorAsync();
        if (freezeError) {
            result.Errors.push(freezeError);
            result.Success = false;
        }
        return result;
    }

    public override async Save(options?: EntitySaveOptions): Promise<boolean> {
        if (options?.ReplayOnly || options?.SkipAsyncValidation) {
            const freezeError = await this.evaluateParentProposalFreezeErrorAsync();
            if (freezeError) {
                return this.refuseSourceOperation(this.IsSaved ? 'update' : 'create', freezeError.Message);
            }
        }
        return super.Save(options);
    }

    /**
     * Finding 451: proposal sources are part of the immutable governance audit ledger and cannot be deleted.
     */
    public override async Delete(_options?: EntityDeleteOptions): Promise<boolean> {
        return this.refuseSourceOperation(
            'delete',
            'MJ: AI Agent Learning Cycle Proposal Sources is part of an immutable governance audit ledger and cannot be deleted.',
        );
    }

    /**
     * Findings 451, 482, 494 & 657: `MJ: AI Agent Learning Cycle Proposal Sources` rows are strictly
     * server-managed and immutable to direct clients:
     * - Creates require `GRAPH_PROPOSAL_CREATE_INITIAL_SOURCES_OPERATION` (`ServerEngine`,
     *   `targetRecordId === ProposalID`) on an unreviewed, non-terminal parent proposal.
     * - Updates require `GRAPH_PROPOSAL_DETACH_TARGET_OPERATION` (`ServerEngine`,
     *   `targetRecordId === ProposalID`), and `ProposalID` is immutable after creation.
     * - `Delete()` is unconditionally refused.
     */
    private async evaluateParentProposalFreezeErrorAsync(): Promise<ValidationErrorInfo | null> {
        const nextProposalId = this.ProposalID?.trim() ?? '';
        const proposalIdField = this.GetFieldByName('ProposalID');
        const rawOldProposalId = proposalIdField?.OldValue;
        const storedProposalId =
            this.IsSaved && typeof rawOldProposalId === 'string' && rawOldProposalId.trim().length > 0
                ? rawOldProposalId.trim()
                : nextProposalId;

        // Finding 482: ProposalID is strictly immutable on update so a source row can never be moved
        // out of a frozen proposal into an editable Draft proposal.
        if (this.IsSaved && proposalIdField?.Dirty) {
            const unchanged =
                storedProposalId.length > 0 &&
                nextProposalId.length > 0 &&
                UUIDsEqual(storedProposalId, nextProposalId);
            if (!unchanged) {
                return new ValidationErrorInfo(
                    'ProposalID',
                    'ProposalID on MJ: AI Agent Learning Cycle Proposal Sources is immutable and cannot be changed after creation.',
                    this.ProposalID,
                    ValidationErrorType.Failure,
                );
            }
        }

        const effectiveProposalId = this.IsSaved ? storedProposalId : nextProposalId;
        if (!effectiveProposalId) {
            return null;
        }
        const scopeMgr = ServerOperationScopeManager.Instance;
        if (this.IsSaved) {
            const detachFrame =
                scopeMgr.GetActiveOperationFrame([GRAPH_PROPOSAL_DETACH_TARGET_OPERATION], LEARNING_CYCLE_PROPOSAL_SOURCES_ENTITY) ??
                scopeMgr.GetActiveOperationFrame([GRAPH_PROPOSAL_DETACH_TARGET_OPERATION], LEARNING_CYCLE_PROPOSALS_ENTITY);
            // Findings 494 & 657: ProposalSource updates are strictly server-only (detach target with matching ProposalID).
            if (
                detachFrame &&
                detachFrame.source === 'ServerEngine' &&
                detachFrame.targetRecordId &&
                UUIDsEqual(detachFrame.targetRecordId, storedProposalId)
            ) {
                return null;
            }
            return new ValidationErrorInfo(
                'ProposalID',
                'MJ: AI Agent Learning Cycle Proposal Sources rows are server-managed and cannot be updated directly by clients (Finding 657).',
                this.ProposalID,
                ValidationErrorType.Failure,
            );
        }

        // Finding 657: ProposalSource creates are strictly server-only via RecordCanonProposal's
        // GRAPH_PROPOSAL_CREATE_INITIAL_SOURCES_OPERATION scope — NEVER direct client writes — and
        // NEVER permitted on an already-reviewed or terminal proposal.
        const createSourcesFrame = scopeMgr.GetActiveOperationFrame(
            [GRAPH_PROPOSAL_CREATE_INITIAL_SOURCES_OPERATION],
            LEARNING_CYCLE_PROPOSAL_SOURCES_ENTITY,
        );
        if (
            !createSourcesFrame ||
            createSourcesFrame.source !== 'ServerEngine' ||
            !createSourcesFrame.targetRecordId ||
            !UUIDsEqual(createSourcesFrame.targetRecordId, effectiveProposalId)
        ) {
            return new ValidationErrorInfo(
                'ProposalID',
                'MJ: AI Agent Learning Cycle Proposal Sources rows are server-managed and cannot be created directly by clients (Finding 657).',
                this.ProposalID,
                ValidationErrorType.Failure,
            );
        }

        const provider = isMetadataProvider(this.ProviderToUse) ? this.ProviderToUse : null;
        if (!provider || typeof (provider as { RunView?: unknown }).RunView !== 'function') {
            // Finding 682: fail closed when provider cannot verify parent proposal state!
            LogError(
                `MJAIAgentLearningCycleProposalSourceEntityServer: refusing ProposalSource create for proposal '${effectiveProposalId}' because provider lacks RunView to verify parent proposal state.`,
            );
            return new ValidationErrorInfo(
                'ProposalID',
                'Unable to verify parent proposal state because the metadata provider does not support RunView (fail closed).',
                this.ProposalID,
                ValidationErrorType.Failure,
            );
        }
        // Finding 1236: when RecordCanonProposal saves multiple initial ProposalSource rows for the
        // same brand-new proposal inside GRAPH_PROPOSAL_CREATE_INITIAL_SOURCES_OPERATION, reuse the
        // DB verification from the 1st source row within the active GraphStage.Run AsyncLocalStorage memo.
        const extractionMemo = GetActiveCanonExtractionReadMemo();
        const verifiedProposalKey = extractionMemo
            ? `${GetExtractionMemoProviderPrefix(provider)}${NormalizeUUID(effectiveProposalId)}`
            : null;
        if (extractionMemo && verifiedProposalKey && extractionMemo.VerifiedUnreviewedProposalKeys.has(verifiedProposalKey)) {
            return null;
        }
        const readUser = this.ContextCurrentUser
            ? await resolveSystemReadUser(provider, this.ContextCurrentUser)
            : await WellKnownUserSource.Instance.GetSystemUser(provider);
        if (!readUser) {
            return new ValidationErrorInfo(
                'ProposalID',
                'Unable to resolve user context to verify parent proposal state before attaching source.',
                this.ProposalID,
                ValidationErrorType.Failure,
            );
        }
        const pParams: RunViewParams = {
            EntityName: LEARNING_CYCLE_PROPOSALS_ENTITY,
            Fields: ['ID', 'Status', 'AIReviewedAt'],
            ExtraFilter: `${quoteColForProvider(provider, 'ID')} = '${EscapeSQLString(effectiveProposalId)}'`,
            MaxRows: 1,
            SkipTotalRowCount: true,
            ResultType: 'simple',
            BypassCache: true,
        };
        proposalHooks.MarkInternalParams(pParams);
        const pRes = await RunView.FromMetadataProvider(provider).RunView<{
            ID: string;
            Status: string;
            AIReviewedAt: Date | string | null;
        }>(pParams, readUser);
        const parent = pRes.Success ? pRes.Results?.[0] : undefined;
        if (!pRes.Success || !parent) {
            return new ValidationErrorInfo(
                'ProposalID',
                'Unable to load parent proposal to verify state before attaching source.',
                this.ProposalID,
                ValidationErrorType.Failure,
            );
        }
        const isTerminalOrReviewed =
            parent.AIReviewedAt != null ||
            parent.Status === 'Applied' ||
            parent.Status === 'Rejected' ||
            parent.Status === 'Rolled Back';
        if (isTerminalOrReviewed) {
            return new ValidationErrorInfo(
                'ProposalID',
                `Proposal sources cannot be added once the parent proposal has been reviewed or entered "${parent.Status}" status (Finding 657).`,
                this.ProposalID,
                ValidationErrorType.Failure,
            );
        }
        if (extractionMemo && verifiedProposalKey) {
            extractionMemo.VerifiedUnreviewedProposalKeys.add(verifiedProposalKey);
        }
        return null;
    }

    private refuseSourceOperation(type: BaseEntityResult['Type'], message: string): false {
        const res = new BaseEntityResult();
        res.Success = false;
        res.Type = type;
        res.StartedAt = new Date();
        res.EndedAt = new Date();
        res.Message = message;
        this.ResultHistory.push(res);
        return false;
    }
}

// ---------------------------------------------------------------------------
// 3. MJ: AI Agent Context Items (Findings 429 & 458)
// ---------------------------------------------------------------------------

const contextItemHooks = CreateProtectedEntityReadHooks({
    EntityName: AI_AGENT_CONTEXT_ITEMS_ENTITY,
    LogTag: 'AIAgentContextItemReadSecurityHook',
    ExemptOwners: true,
    RequiredFields: () => CONTEXT_ITEM_REQUIRED_FIELDS,
    // Finding 458: filter out 'Withheld' rows in SQL via Finding 427's server security predicate
    // channel so SQL TotalRowCount already excludes 'Withheld' rows with zero PostRunView transfer.
    BuildSqlSecurityPredicate: async (_params, _contextUser, provider): Promise<string> => {
        const qEvent = quoteColForProvider(provider, 'EventType');
        return `(${qEvent} IS NULL OR ${qEvent} <> 'Withheld')`;
    },
    // Findings 458 & 505: only 'Retrieved' rows with a GraphConceptID can be dropped in PostRunView
    // ('Withheld' is already excluded in SQL; 'Injected'/'Cited'/non-Canon rows only blank GraphConcept).
    // Query ONLY matching 'Retrieved' rows, bounded to `limit + 1` rows; throw on probe failure or
    // ceiling overflow so PostRunView fails closed instead of truncating or fabricating `0` (D38).
    ComputeVisibleCount: async (params, contextUser, provider, rawTotalCount): Promise<number> => {
        const baseTotal = typeof rawTotalCount === 'number' && Number.isFinite(rawTotalCount) ? rawTotalCount : 0;
        if (baseTotal <= 0) {
            return 0;
        }
        const maxProbeRows = ResolveContextItemRetrievedProbeMaxRows();
        const qEvent = quoteColForProvider(provider, 'EventType');
        const qConcept = quoteColForProvider(provider, 'GraphConceptID');
        let probeParams: RunViewParams = {
            EntityName: AI_AGENT_CONTEXT_ITEMS_ENTITY,
            ExtraFilter: params.ExtraFilter,
            ...(params.Filter !== undefined ? { Filter: params.Filter } : {}),
            ...(params.Parameters !== undefined ? { Parameters: params.Parameters } : {}),
            ...(params.OverrideExcludeFilter !== undefined ? { OverrideExcludeFilter: params.OverrideExcludeFilter } : {}),
            UserSearchString: params.UserSearchString,
            ViewID: params.ViewID,
            ViewName: params.ViewName,
            ViewEntity: params.ViewEntity,
            Fields: ['ID', 'GraphConceptID'],
            ResultType: 'simple',
            MaxRows: maxProbeRows + 1,
            BypassCache: true,
        };
        for (const pred of GetServerSecurityPredicates(params)) {
            probeParams = AttachServerSecurityPredicate(probeParams, pred);
        }
        probeParams = AttachServerSecurityPredicate(
            probeParams,
            `(${qEvent} = 'Retrieved' AND ${qConcept} IS NOT NULL)`,
        );
        contextItemHooks.MarkInternalParams(probeParams);
        const probeRes = await RunView.FromMetadataProvider(provider).RunView<Record<string, unknown>>(
            probeParams,
            contextUser,
        );
        if (!probeRes.Success) {
            throw new Error(
                `AIAgentContextItemReadSecurityHook: Retrieved-only visible-count probe failed: ${probeRes.ErrorMessage ?? 'unknown error'}`,
            );
        }
        const retrievedRows = Array.isArray(probeRes.Results) ? probeRes.Results : [];
        const probeTotalRowCount = typeof probeRes.TotalRowCount === 'number' ? probeRes.TotalRowCount : retrievedRows.length;
        if (retrievedRows.length > maxProbeRows || probeTotalRowCount > retrievedRows.length) {
            throw new Error(
                `AIAgentContextItemReadSecurityHook: Retrieved-only visible-count probe exceeded maximum of ${maxProbeRows} rows or was truncated (${retrievedRows.length} returned of ${probeTotalRowCount} total); narrow query filters to compute TotalRowCount.`,
            );
        }
        if (retrievedRows.length === 0) {
            // Fast path (Finding 458): 0 'Retrieved' concept rows -> 0 ResolveVisibility calls!
            return baseTotal;
        }
        const conceptIds = new UUIDSet();
        const rowConceptIds = retrievedRows.map((row) => ReadProtectedRowStringField(row, 'GraphConceptID'));
        for (const cid of rowConceptIds) {
            if (cid) conceptIds.Add(cid);
        }
        const allowedConceptIds =
            conceptIds.Size > 0
                ? await resolveAllowedConceptIds(
                      Array.from(conceptIds),
                      contextUser,
                      provider,
                      'AIAgentContextItemReadSecurityHook',
                  )
                : new UUIDSet();
        let droppedRetrieved = 0;
        for (const cid of rowConceptIds) {
            if (cid && !allowedConceptIds.Has(cid)) {
                droppedRetrieved++;
            }
        }
        return Math.max(0, baseTotal - droppedRetrieved);
    },
    EvaluateRows: async (rows, _params, contextUser, provider): Promise<ProtectedRowDecision[]> => {
        const conceptIds = new UUIDSet();
        const rowConceptIds = rows.map((row) => ReadProtectedRowStringField(row, 'GraphConceptID'));
        const rowEventTypes = rows.map((row) => ReadProtectedRowStringField(row, 'EventType'));
        for (let i = 0; i < rowConceptIds.length; i++) {
            const cid = rowConceptIds[i];
            if (cid && rowEventTypes[i] !== 'Withheld') {
                conceptIds.Add(cid);
            }
        }
        const allowedConceptIds =
            conceptIds.Size > 0
                ? await resolveAllowedConceptIds(
                      Array.from(conceptIds),
                      contextUser,
                      provider,
                      'AIAgentContextItemReadSecurityHook',
                  )
                : new UUIDSet();
        return rows.map((row, idx): ProtectedRowDecision => {
            const eventType = rowEventTypes[idx];
            // Frozen Test #7: a 'Withheld' row records that a concept was withheld from a reader;
            // non-Owner readers must NEVER see 'Withheld' rows (zero existence oracle regardless of
            // whether the concept was withheld by provenance, status, audience, or graph permission).
            if (eventType === 'Withheld') {
                return { Action: 'Drop' };
            }
            const cid = rowConceptIds[idx];
            if (!cid || allowedConceptIds.Has(cid)) {
                return { Action: 'Keep' };
            }
            if (eventType === 'Retrieved') {
                return { Action: 'Drop' };
            }
            const blanked = BlankFieldsOnProtectedRow(row, ['GraphConcept']);
            return blanked === row ? { Action: 'Keep' } : { Action: 'Transform', Row: blanked };
        });
    },
});

export const AIAgentContextItemPreRunViewHook = contextItemHooks.PreRunViewHook;
export const AIAgentContextItemPostRunViewHook = contextItemHooks.PostRunViewHook;
export const EnforceAIAgentContextItemDirectLoadVisibility = contextItemHooks.EnforceDirectLoad;

@RegisterClass(BaseEntity, AI_AGENT_CONTEXT_ITEMS_ENTITY)
export class MJAIAgentContextItemEntityServer extends MJAIAgentContextItemEntity {
    public override async Load(ID: string, EntityRelationshipsToLoad?: string[]): Promise<boolean> {
        const key = CompositeKey.FromID(ID); // first-pk-ok: 'MJ: AI Agent Context Items' has single GUID PK 'ID'
        return this.InnerLoad(key, EntityRelationshipsToLoad);
    }

    public override async InnerLoad(
        compositeKey: CompositeKey,
        EntityRelationshipsToLoad?: string[],
    ): Promise<boolean> {
        const loaded = await super.InnerLoad(compositeKey, EntityRelationshipsToLoad);
        if (!loaded) {
            return false;
        }
        const provider = isMetadataProvider(this.ProviderToUse) ? this.ProviderToUse : null;
        return EnforceAIAgentContextItemDirectLoadVisibility(this, this.ContextCurrentUser, provider);
    }
}

function isMetadataProvider(value: unknown): value is IMetadataProvider {
    return Boolean(value && typeof value === 'object' && 'ProviderType' in value && 'EntityByName' in value);
}

/**
 * Single-record GraphQL read authorization checker for `MJ: AI Agent Learning Cycle Proposals`
 * (Findings 736 & 752 / Decision A50):
 * Enforces the exact same row-visibility policy as `CanonProposalPostRunViewHook` for non-Owner
 * callers (returning `false` so `ResolverBase.MapFieldNamesToCodeNames` returns `null`, and
 * blanking `AppliedGraphConcept` in-place when required). Under Decision A50, blind-sampled AI
 * answers are never written to the ledger row until settlement, so no read-time redaction is needed.
 */
export async function CheckSingleProposalRecordVisibilityForUser(
    provider: IMetadataProvider,
    user: UserInfo,
    _entityName: string,
    record: Record<string, unknown>,
): Promise<boolean> {
    if (IsProtectedHookExemptUser(user, true)) {
        return true;
    }
    const decisions = await evaluateProposalRows(
        [record],
        { EntityName: LEARNING_CYCLE_PROPOSALS_ENTITY },
        user,
        provider,
        (p) => proposalHooks.MarkInternalParams(p),
    );
    const decision = decisions[0];
    if (!decision || decision.Action === 'Drop') {
        return false;
    }
    if (decision.Action === 'Transform' && decision.Row && typeof decision.Row === 'object') {
        const transformed = decision.Row as Record<string, unknown>;
        for (const key of Object.keys(record)) {
            if (key in transformed) {
                record[key] = transformed[key];
            }
        }
    }
    return true;
}

export async function CheckSingleProposalSourceRecordVisibilityForUser(
    provider: IMetadataProvider,
    user: UserInfo,
    _entityName: string,
    record: Record<string, unknown>,
): Promise<boolean> {
    if (IsProtectedHookExemptUser(user, true)) {
        return true;
    }
    const decisions = await evaluateProposalSourceRows(
        [record],
        { EntityName: LEARNING_CYCLE_PROPOSAL_SOURCES_ENTITY },
        user,
        provider,
        (p) => proposalSourceHooks.MarkInternalParams(p),
    );
    const decision = decisions[0];
    if (!decision || decision.Action === 'Drop') {
        return false;
    }
    if (decision.Action === 'Transform' && decision.Row && typeof decision.Row === 'object') {
        const transformed = decision.Row as Record<string, unknown>;
        for (const key of Object.keys(record)) {
            if (key in transformed) {
                record[key] = transformed[key];
            }
        }
    }
    return true;
}

/**
 * Registers `PreRunView`/`PostRunView` hooks, `PostRunView`-protected entity flags, and
 * single-record GraphQL read checkers for Canon proposal, context, and Decision A50 blind-review
 * entities (Findings 417, 429, 431, 736 & 752). Idempotent.
 */
export function EnsureCanonProposalAndContextReadHooksRegistered(): void {
    RegisterCanonExtractionReadMemoContextStore(new AsyncLocalStorage<CanonExtractionReadMemo>());
    RegisterProposalRedactedStateChecker(IsProposalRedactedOnLoad);
    proposalHooks.EnsureRegistered();
    proposalSourceHooks.EnsureRegistered();
    contextItemHooks.EnsureRegistered();
    EnsureGraphEdgeContradictionReadSecurityRegistered();
    EnsureCanonProposalBlindReviewSecurityRegistered();
    RegisterEntitySingleRecordReadChecker(
        LEARNING_CYCLE_PROPOSALS_ENTITY,
        (provider, user, targetEntity, record) =>
            CheckSingleProposalRecordVisibilityForUser(provider, user, targetEntity, record),
    );
    RegisterEntitySingleRecordReadChecker(
        LEARNING_CYCLE_PROPOSAL_SOURCES_ENTITY,
        (provider, user, targetEntity, record) =>
            CheckSingleProposalSourceRecordVisibilityForUser(provider, user, targetEntity, record),
    );
}

EnsureCanonProposalAndContextReadHooksRegistered();
