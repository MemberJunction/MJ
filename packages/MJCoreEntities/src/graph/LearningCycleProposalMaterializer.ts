/**
 * @fileoverview Deterministic Materializer & Settlement Handler for `MJ: AI Agent Learning Cycle Proposals`
 * (Slice 4.2, D43, D68, §5.3 non-resuming settlement).
 *
 * Settles proposals either directly (`SettleCanonProposal`) or synchronously from an answered
 * `MJ: AI Agent Requests` row (`SettleProposalFromAgentRequest`) without ever waking or re-running
 * any AI agent.
 *
 * Key guarantees:
 * - Rejecting a `Create Canon Concept` proposal sets the linked `MJ: Graph Concepts` row to
 *   `Status = 'Rejected'` (D68).
 * - Rejecting a `Create Graph Edge` or `Resolve Graph Contradiction` proposal sets the linked
 *   `MJ: Graph Edges` row to `Status = 'Rejected'`.
 * - Rejecting a `Deprecate Concept` (`Source Retraction`) proposal keeps the concept `Approved`.
 * - Approving transitions the linked graph row to `Approved` (or `Provisional`), or deprecates
 *   only when explicitly chosen on a `Deprecate Concept` proposal — always saving as `contextUser`
 *   so `MJGraphConceptEntityServer` / `MJGraphEdgeEntityServer` enforce per-graph `Approve`
 *   permissions and server-owned D42 approval stamps.
 *
 * @module @memberjunction/core-entities
 */

import {
    CompositeKey,
    type DatabasePlatform,
    type ExecuteSQLOptions,
    type IMetadataProvider,
    LogError,
    RunInEntityTransaction,
    RunView,
    ServerOperationScopeManager,
    type UserInfo,
    WellKnownUserSource,
} from '@memberjunction/core';
import { EscapeSQLString, GetGlobalObjectStore, IndexByUUID, IsValidUUID, NormalizeUUID, SafeJSONParse, UUIDSet, UUIDsEqual } from '@memberjunction/global';
import type {
    MJAIAgentLearningCycleProposalEntity,
    MJAIAgentNoteEntity,
    MJAIAgentRequestEntity,
    MJAISkillEntity,
    MJGraphConceptEntity,
    MJGraphEdgeEntity,
} from '../generated/entity_subclasses';
import {
    AGENT_REQUESTS_ENTITY,
    CANON_PROPOSAL_SETTLEMENT_SCHEMA_KEY,
    type CanonProposalSettlementMetadata,
    FindProposalForApprovalRequest,
    GRAPH_PROPOSAL_HUMAN_TASK_PROVIDER_SETTLEMENT_OPERATION,
    GRAPH_PROPOSAL_WITHDRAW_OPERATION,
    PROPOSAL_LEDGER_ENTITY,
    type ProposalJsonObject,
    type ProposalJsonValue,
} from './CanonProposalLedger';
import { EvaluateAuthorizationChecks } from '../custom/operations/EvaluateAuthorizationChecks';
import { GRAPH_PROPOSAL_SETTLEMENT_OPERATION, GraphEngine } from './GraphEngine';

const CONCEPT_ENTITY = 'MJ: Graph Concepts';
const EDGE_ENTITY = 'MJ: Graph Edges';
const NOTE_ENTITY = 'MJ: AI Agent Notes';
const SKILL_ENTITY = 'MJ: AI Skills';
const GRAPH_APPROVE_EDGES_AUTHORIZATION = 'Graph: Approve Edges';

/** Settlement decision applied to a ledger proposal. */
export type ProposalSettlementDecision = 'Approved' | 'Provisional' | 'Rejected';

/** Structured human edits or disposition answers parsed from `MJAIAgentRequest.ResponseData`. */
export interface ProposalSettlementResponseData {
    readonly decision?: string;
    readonly action?: string;
    readonly name?: string;
    readonly description?: string;
    readonly specification?: string;
    readonly synonyms?: string[];
    readonly humanOverruleReason?: string;
    readonly replacementSourceNote?: string;
}

/** Optional settlement inputs passed to {@link SettleCanonProposal}. */
export interface SettleCanonProposalOptions {
    readonly ResponseData?: ProposalSettlementResponseData | null;
    readonly HumanOverruleReason?: string | null;
    /**
     * Internal flag set by {@link SettleProposalFromAgentRequest} when settlement is driven by
     * `MJAIAgentRequestEntityServer.Save()`, which is already transitioning the linked approval
     * request to a terminal status. Direct {@link SettleCanonProposal} callers leave this unset so
     * any still-open linked approval request is closed atomically in the same transaction.
     */
    readonly SkipApprovalRequestClose?: boolean;
}

/** Outcome returned by {@link SettleCanonProposal} and {@link SettleProposalFromAgentRequest}. */
export interface ProposalSettlementResult {
    readonly Found: boolean;
    readonly Settled: boolean;
    readonly AlreadySettled: boolean;
    readonly ProposalID: string | null;
    readonly Decision: ProposalSettlementDecision | null;
    readonly ProposalStatus: MJAIAgentLearningCycleProposalEntity['Status'] | null;
    readonly TargetEntityName: string | null;
    readonly TargetRecordID: string | null;
    readonly TargetStatus: string | null;
    readonly ErrorMessage?: string;
}

interface ParsedConceptPayload {
    readonly graphId?: string;
    readonly conceptId?: string;
    readonly name?: string;
    readonly conceptTypeId?: string;
    readonly authorityTierId?: string | null;
    readonly parentId?: string | null;
    readonly description?: string;
    readonly specification?: string | null;
    readonly synonyms?: string[];
    readonly proposedSynonym?: string;
}

interface ParsedEdgePayload {
    readonly graphId?: string;
    readonly edgeTypeId?: string;
    readonly sourceEntityId?: string;
    readonly sourceRecordId?: string;
    readonly targetEntityId?: string;
    readonly targetRecordId?: string;
    readonly weight?: number;
    readonly confidence?: number | null;
    readonly description?: string | null;
    readonly attributes?: ProposalJsonObject | null;
}

type TransactableProvider = Parameters<typeof RunInEntityTransaction>[0];

type SqlParamValue = string | number | boolean | Date | null | undefined;

interface LockedSqlProvider {
    ExecuteSQL<T>(
        query: string,
        parameters?: SqlParamValue[],
        options?: ExecuteSQLOptions,
        contextUser?: UserInfo,
    ): Promise<Array<T>>;
    PlatformKey?: DatabasePlatform;
    QuoteIdentifier?: (name: string) => string;
    QuoteSchemaAndView?: (schemaName: string, objectName: string) => string;
    BuildParameterPlaceholder?: (index: number) => string;
    ConfigData?: { MJCoreSchemaName?: string };
}

function hasExecuteSQL(provider: IMetadataProvider): provider is IMetadataProvider & LockedSqlProvider {
    return 'ExecuteSQL' in provider && typeof (provider as Partial<LockedSqlProvider>).ExecuteSQL === 'function';
}

function quoteSqlCol(sqlProvider: LockedSqlProvider, name: string): string {
    if (typeof sqlProvider.QuoteIdentifier === 'function') {
        return sqlProvider.QuoteIdentifier(name);
    }
    return sqlProvider.PlatformKey === 'postgresql' ? `"${name}"` : `[${name}]`;
}

function quoteSqlSchemaAndTable(sqlProvider: LockedSqlProvider, schema: string, table: string): string {
    if (typeof sqlProvider.QuoteSchemaAndView === 'function') {
        return sqlProvider.QuoteSchemaAndView(schema, table);
    }
    return `${quoteSqlCol(sqlProvider, schema)}.${quoteSqlCol(sqlProvider, table)}`;
}

function sqlParamPlaceholder(sqlProvider: LockedSqlProvider, index: number): string {
    if (typeof sqlProvider.BuildParameterPlaceholder === 'function') {
        return sqlProvider.BuildParameterPlaceholder(index);
    }
    return sqlProvider.PlatformKey === 'postgresql' ? `$${index + 1}` : `@p${index}`;
}

const GLOBAL_KEY_INFLIGHT_SETTLEMENTS = '___MJ_CANON_INFLIGHT_PROPOSAL_SETTLEMENTS___';

function getInFlightSettlements(): Set<string> {
    const store = GetGlobalObjectStore();
    if (store) {
        const existing = store[GLOBAL_KEY_INFLIGHT_SETTLEMENTS];
        if (existing instanceof Set) {
            return existing as Set<string>;
        }
        const created = new Set<string>();
        store[GLOBAL_KEY_INFLIGHT_SETTLEMENTS] = created;
        return created;
    }
    return new Set<string>();
}

function toTransactableProvider(provider: IMetadataProvider): TransactableProvider {
    return 'SupportsEntityTransactions' in provider &&
        (provider as { SupportsEntityTransactions?: boolean }).SupportsEntityTransactions === true &&
        'BeginEntityTransaction' in provider
        ? (provider as TransactableProvider)
        : undefined;
}

/**
 * Extracts {@link CanonProposalSettlementMetadata} embedded in an `MJ: AI Agent Requests.ResponseSchema`
 * JSON string, if present and structurally valid.
 */
export function ParseProposalSettlementMetadata(
    responseSchema: string | null | undefined,
): CanonProposalSettlementMetadata | null {
    if (!responseSchema || responseSchema.trim().length === 0) {
        return null;
    }
    const parsed = SafeJSONParse<ProposalJsonObject>(responseSchema);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        return null;
    }
    const meta = parsed[CANON_PROPOSAL_SETTLEMENT_SCHEMA_KEY];
    if (!meta || typeof meta !== 'object' || Array.isArray(meta)) {
        return null;
    }
    const record = meta as ProposalJsonObject;
    if (typeof record.proposalId !== 'string' || record.proposalId.trim().length === 0) {
        return null;
    }
    return {
        proposalId: record.proposalId.trim(),
        proposalType: (typeof record.proposalType === 'string' ? record.proposalType : 'Create Canon Concept') as CanonProposalSettlementMetadata['proposalType'],
        graphId: typeof record.graphId === 'string' ? record.graphId : null,
        conceptId: typeof record.conceptId === 'string' ? record.conceptId : null,
        edgeId: typeof record.edgeId === 'string' ? record.edgeId : null,
    };
}

async function resolveSystemUser(provider: IMetadataProvider): Promise<UserInfo | null> {
    try {
        return (await WellKnownUserSource.Instance.GetSystemUser(provider)) ?? null;
    } catch (err: unknown) {
        const msg = err instanceof Error ? err.message : String(err);
        LogError(`LearningCycleProposalMaterializer.resolveSystemUser failed: ${msg}`);
        return null;
    }
}

function endpointRecordMatchExpr(
    provider: IMetadataProvider,
    columnName: 'SourceRecordID' | 'TargetRecordID',
    recordID: string,
): string {
    const platform = (provider as { PlatformKey?: string }).PlatformKey;
    return platform === 'postgresql'
        ? `LOWER([${columnName}]) = '${EscapeSQLString(recordID.trim().toLowerCase())}'`
        : `[${columnName}] = '${EscapeSQLString(recordID.trim())}'`;
}

function isOwnerOrGlobalGraphApprover(contextUser: UserInfo, provider: IMetadataProvider): boolean {
    if (contextUser.Type?.trim().toLowerCase() === 'owner') {
        return true;
    }
    const [check] = EvaluateAuthorizationChecks([GRAPH_APPROVE_EDGES_AUTHORIZATION], contextUser, provider.Authorizations ?? []);
    return Boolean(check && !check.Unknown && check.Allowed);
}

const SUPPORTED_GRAPH_PROPOSAL_TYPES: ReadonlySet<string> = new Set([
    'Create Canon Concept',
    'Create Graph Edge',
    'Resolve Graph Contradiction',
    'Add Synonym',
    'Revise Concept',
    'Update Concept Profile',
    'Deprecate Concept',
]);

/**
 * Authorizes `contextUser` to settle `proposal` strictly from server-derived targets (Findings 416/A34
 * & 463):
 * - For `Create Note` / `Promote To Canon`: loads the stored note; if the note itself is scoped to a
 *   graph (`PrimaryScopeEntityID === MJ: Graphs`), checks `CanUserApproveGraph` on THAT graph;
 *   otherwise requires Owner or global `Graph: Approve Edges` (never trusting `ProposedPayload.graphId`
 *   or `proposal.PrimaryScopeRecordID`).
 * - For `Draft Skill`: loads the stored skill and requires Owner or global `Graph: Approve Edges`.
 * - For graph proposals: derives target graph IDs from the stored concept/edge row(s) in DB (failing
 *   closed if referenced rows cannot be loaded), falling back to `PrimaryScopeRecordID`/`graphId` ONLY
 *   for brand-new concept/edge creation (and failing closed if both are set and disagree).
 */
async function authorizeProposalSettlement(
    proposal: MJAIAgentLearningCycleProposalEntity,
    rawPayload: ProposalJsonObject,
    contextUser: UserInfo,
    provider: IMetadataProvider,
): Promise<void> {
    const readUser = (await resolveSystemUser(provider)) ?? contextUser;
    const graphsEntityID = provider.EntityByName?.('MJ: Graphs')?.ID ?? null;

    if (proposal.ProposalType === 'Create Note' || proposal.ProposalType === 'Promote To Canon') {
        if (!proposal.AppliedNoteID) {
            throw new Error(`Proposal '${proposal.ID}' (${proposal.ProposalType}) has no AppliedNoteID.`);
        }
        const note = await provider.GetEntityObject<MJAIAgentNoteEntity>(NOTE_ENTITY, readUser);
        if (!(await note.InnerLoad(CompositeKey.FromID(proposal.AppliedNoteID)))) { // first-pk-ok: single PK ID
            throw new Error(`Linked note '${proposal.AppliedNoteID}' for proposal '${proposal.ID}' not found.`);
        }
        if (
            graphsEntityID &&
            note.PrimaryScopeEntityID &&
            note.PrimaryScopeRecordID &&
            UUIDsEqual(note.PrimaryScopeEntityID, graphsEntityID)
        ) {
            const canApprove = await GraphEngine.Instance.CanUserApproveGraph(contextUser, note.PrimaryScopeRecordID, provider);
            if (!canApprove) {
                throw new Error(
                    `User '${contextUser.Name || contextUser.ID}' lacks Approve permission on graph '${note.PrimaryScopeRecordID}' to settle note proposal '${proposal.ID}'.`,
                );
            }
            return;
        }
        if (!isOwnerOrGlobalGraphApprover(contextUser, provider)) {
            throw new Error(
                `User '${contextUser.Name || contextUser.ID}' lacks Owner or "${GRAPH_APPROVE_EDGES_AUTHORIZATION}" authorization to settle non-graph-scoped note proposal '${proposal.ID}'.`,
            );
        }
        return;
    }

    if (proposal.ProposalType === 'Draft Skill') {
        if (!proposal.AppliedSkillID) {
            throw new Error(`Proposal '${proposal.ID}' (${proposal.ProposalType}) has no AppliedSkillID.`);
        }
        const skill = await provider.GetEntityObject<MJAISkillEntity>(SKILL_ENTITY, readUser);
        if (!(await skill.InnerLoad(CompositeKey.FromID(proposal.AppliedSkillID)))) { // first-pk-ok: single PK ID
            throw new Error(`Linked skill '${proposal.AppliedSkillID}' for proposal '${proposal.ID}' not found.`);
        }
        if (!isOwnerOrGlobalGraphApprover(contextUser, provider)) {
            throw new Error(
                `User '${contextUser.Name || contextUser.ID}' lacks Owner or "${GRAPH_APPROVE_EDGES_AUTHORIZATION}" authorization to settle skill proposal '${proposal.ID}'.`,
            );
        }
        return;
    }

    if (!SUPPORTED_GRAPH_PROPOSAL_TYPES.has(proposal.ProposalType)) {
        throw new Error(
            `Unsupported ProposalType '${String(proposal.ProposalType)}' on proposal '${proposal.ID}': refusing settlement rather than silently marking Applied.`,
        );
    }

    const graphIDs = new UUIDSet();
    const conceptIdsToCheck = new UUIDSet();
    const edgeIdsToCheck = new UUIDSet();
    if (proposal.AppliedGraphConceptID) {
        conceptIdsToCheck.Add(proposal.AppliedGraphConceptID);
    }
    if (proposal.AppliedGraphEdgeID) {
        edgeIdsToCheck.Add(proposal.AppliedGraphEdgeID);
    }
    const payloadConceptId = typeof rawPayload.conceptId === 'string' && rawPayload.conceptId.trim().length > 0 ? rawPayload.conceptId.trim() : null;
    const payloadEdgeId = typeof rawPayload.edgeId === 'string' && rawPayload.edgeId.trim().length > 0 ? rawPayload.edgeId.trim() : null;
    if (payloadConceptId && proposal.ProposalType !== 'Create Canon Concept') {
        conceptIdsToCheck.Add(payloadConceptId);
    }
    if (payloadEdgeId && proposal.ProposalType !== 'Create Graph Edge' && proposal.ProposalType !== 'Resolve Graph Contradiction') {
        edgeIdsToCheck.Add(payloadEdgeId);
    }

    for (const cid of conceptIdsToCheck) {
        const concept = await provider.GetEntityObject<MJGraphConceptEntity>(CONCEPT_ENTITY, readUser);
        if (!(await concept.InnerLoad(CompositeKey.FromID(cid))) || !concept.GraphID) { // first-pk-ok: single PK ID
            throw new Error(`Proposal '${proposal.ID}' references missing or unscoped concept '${cid}'; refusing settlement (fail closed).`);
        }
        graphIDs.Add(concept.GraphID);
    }
    for (const eid of edgeIdsToCheck) {
        const edge = await provider.GetEntityObject<MJGraphEdgeEntity>(EDGE_ENTITY, readUser);
        if (!(await edge.InnerLoad(CompositeKey.FromID(eid))) || !edge.GraphID) { // first-pk-ok: single PK ID
            throw new Error(`Proposal '${proposal.ID}' references missing or unscoped edge '${eid}'; refusing settlement (fail closed).`);
        }
        graphIDs.Add(edge.GraphID);
    }

    // Only brand-new concept/edge creation (no pre-existing concept/edge ID) may derive graph from scope/payload.
    if (graphIDs.Size === 0) {
        const scopeGraphId =
            graphsEntityID &&
            proposal.PrimaryScopeEntityID &&
            proposal.PrimaryScopeRecordID &&
            UUIDsEqual(proposal.PrimaryScopeEntityID, graphsEntityID)
                ? proposal.PrimaryScopeRecordID.trim()
                : null;
        const payloadGraphId = typeof rawPayload.graphId === 'string' && rawPayload.graphId.trim().length > 0 ? rawPayload.graphId.trim() : null;
        if (scopeGraphId && payloadGraphId && !UUIDsEqual(scopeGraphId, payloadGraphId)) {
            throw new Error(
                `Proposal '${proposal.ID}' has conflicting graph scope ('${scopeGraphId}' vs '${payloadGraphId}'); refusing settlement.`,
            );
        }
        if (scopeGraphId) {
            graphIDs.Add(scopeGraphId);
        } else if (payloadGraphId) {
            graphIDs.Add(payloadGraphId);
        }
    }

    if (graphIDs.Size === 0) {
        throw new Error(`Proposal '${proposal.ID}' has no server-resolvable target graph ID; refusing settlement (fail closed).`);
    }
    for (const graphId of graphIDs) {
        const canApprove = await GraphEngine.Instance.CanUserApproveGraph(contextUser, graphId, provider);
        if (!canApprove) {
            throw new Error(
                `User '${contextUser.Name || contextUser.ID}' lacks Approve permission on graph '${graphId}' to settle proposal '${proposal.ID}'.`,
            );
        }
    }
}

interface LedgerSettlementPatch {
    readonly Status: MJAIAgentLearningCycleProposalEntity['Status'];
    readonly AppliedAt?: Date | null;
    readonly HumanOverruleReason?: string | null;
    readonly AppliedGraphConceptID?: string | null;
    readonly AppliedGraphEdgeID?: string | null;
}

/**
 * Findings 480 & 499: locks and reads the proposal's stored `Status` inside the active settlement
 * transaction BEFORE applying any concept/edge/note/skill mutation and refuses whenever the stored
 * status is not `'Awaiting Approval'`.
 *
 * On transactional SQL providers (`ExecuteSQL` available), executes a row-locking read matching
 * `MJUserRoutineEntityServer` (`WITH (UPDLOCK, ROWLOCK)` on SQL Server, `FOR UPDATE` on PostgreSQL)
 * so concurrent settlements across processes serialize atomically at the database row lock and fail
 * closed on SQL failure or missing row. Falls back to `RunView` (`BypassCache: true`) only for
 * non-SQL in-memory unit-test mock providers.
 */
async function assertStoredProposalAwaitingApprovalInTx(
    proposalID: string,
    contextUser: UserInfo,
    provider: IMetadataProvider,
): Promise<void> {
    const readUser = (await resolveSystemUser(provider)) ?? contextUser;

    if (hasExecuteSQL(provider)) {
        if (!IsValidUUID(proposalID)) {
            throw new Error(`Proposal ID '${proposalID}' is not a valid UUID; refusing settlement.`);
        }
        const entityInfo = provider.EntityByName?.(PROPOSAL_LEDGER_ENTITY);
        const schema = provider.ConfigData?.MJCoreSchemaName || entityInfo?.SchemaName || '__mj';
        const baseTable = entityInfo?.BaseTable || 'AIAgentLearningCycleProposal';
        const tableRef = quoteSqlSchemaAndTable(provider, schema, baseTable);
        const colId = quoteSqlCol(provider, 'ID');
        const colStatus = quoteSqlCol(provider, 'Status');
        const p0 = sqlParamPlaceholder(provider, 0);
        const isPg = provider.PlatformKey === 'postgresql';
        const lockSql = isPg
            ? `SELECT ${colId}, ${colStatus} FROM ${tableRef} WHERE ${colId} = ${p0} FOR UPDATE`
            : `SELECT ${colId}, ${colStatus} FROM ${tableRef} WITH (UPDLOCK, ROWLOCK) WHERE ${colId} = ${p0}`;

        let rows: Array<Pick<MJAIAgentLearningCycleProposalEntity, 'ID' | 'Status'>>;
        try {
            rows = await provider.ExecuteSQL<Pick<MJAIAgentLearningCycleProposalEntity, 'ID' | 'Status'>>(
                lockSql,
                [proposalID],
                { isMutation: false, ignoreLogging: true },
                readUser,
            );
        } catch (err: unknown) {
            const msg = err instanceof Error ? err.message : String(err);
            LogError(`assertStoredProposalAwaitingApprovalInTx: locked status read failed for proposal '${proposalID}': ${msg}`);
            throw new Error(`Failed locking proposal '${proposalID}' during settlement: ${msg}`);
        }
        if (!Array.isArray(rows) || rows.length === 0) {
            throw new Error(`Proposal '${proposalID}' could not be locked or was not found during settlement.`);
        }
        const storedStatus = rows[0].Status;
        if (storedStatus !== 'Awaiting Approval') {
            throw new Error(
                `Proposal '${proposalID}' has status '${storedStatus}' and cannot be settled (only proposals in 'Awaiting Approval' status may be settled).`,
            );
        }
        return;
    }

    const res = await RunView.FromMetadataProvider(provider).RunView<
        Pick<MJAIAgentLearningCycleProposalEntity, 'ID' | 'Status'>
    >(
        {
            EntityName: PROPOSAL_LEDGER_ENTITY,
            Fields: ['ID', 'Status'],
            ExtraFilter: `[ID] = '${EscapeSQLString(proposalID)}'`,
            MaxRows: 1,
            ResultType: 'simple',
            BypassCache: true,
        },
        readUser,
    );
    if (!res.Success) {
        throw new Error(`Failed verifying stored status for proposal '${proposalID}' during settlement: ${res.ErrorMessage ?? 'unknown error'}`);
    }
    const stored = res.Results?.[0];
    if (!stored) {
        throw new Error(`Proposal '${proposalID}' could not be reloaded from storage during settlement.`);
    }
    if (stored.Status !== 'Awaiting Approval') {
        throw new Error(
            `Proposal '${proposalID}' has status '${stored.Status}' and cannot be settled (only proposals in 'Awaiting Approval' status may be settled).`,
        );
    }
}

/**
 * Persists the terminal ledger update inside the narrow, proposal-scoped
 * {@link GRAPH_PROPOSAL_SETTLEMENT_OPERATION} server authority frame using the MJ system user when
 * available (falling back to `contextUser`, NEVER skipping reload per Finding 480) so a plain
 * UI-role steward holding per-graph `Approve` succeeds without broader Update grants on
 * `MJ: AI Agent Learning Cycle Proposals` (Findings 415, 421 & 480).
 */
async function persistLedgerSettlement(
    proposal: MJAIAgentLearningCycleProposalEntity,
    patch: LedgerSettlementPatch,
    contextUser: UserInfo,
    provider: IMetadataProvider,
): Promise<void> {
    const reloadUser = (await resolveSystemUser(provider)) ?? contextUser;
    await ServerOperationScopeManager.Instance.RunWithAuthority(
        {
            operationKey: GRAPH_PROPOSAL_SETTLEMENT_OPERATION,
            source: 'ServerEngine',
            allowedEntities: [PROPOSAL_LEDGER_ENTITY],
            userId: contextUser.ID,
            targetRecordId: proposal.ID,
        },
        async () => {
            const target = await provider.GetEntityObject<MJAIAgentLearningCycleProposalEntity>(PROPOSAL_LEDGER_ENTITY, reloadUser);
            if (!(await target.InnerLoad(CompositeKey.FromID(proposal.ID)))) { // first-pk-ok: MJ: AI Agent Learning Cycle Proposals single PK ID
                throw new Error(`Proposal '${proposal.ID}' could not be reloaded for settlement update.`);
            }
            if (target.Status !== 'Awaiting Approval') {
                throw new Error(
                    `Proposal '${proposal.ID}' has status '${target.Status}' and cannot be settled (only proposals in 'Awaiting Approval' status may be settled).`,
                );
            }

            target.Status = patch.Status;
            if (patch.AppliedAt !== undefined) {
                target.AppliedAt = patch.AppliedAt;
            }
            if (patch.HumanOverruleReason !== undefined) {
                target.HumanOverruleReason = patch.HumanOverruleReason;
            }
            if (patch.AppliedGraphConceptID !== undefined) {
                target.AppliedGraphConceptID = patch.AppliedGraphConceptID;
            }
            if (patch.AppliedGraphEdgeID !== undefined) {
                target.AppliedGraphEdgeID = patch.AppliedGraphEdgeID;
            }

            if (!(await target.Save())) {
                throw new Error(
                    `Failed saving '${patch.Status}' status on proposal '${proposal.ID}': ${target.LatestResult?.CompleteMessage ?? 'unknown error'}`,
                );
            }

            proposal.Status = target.Status;
            proposal.AppliedAt = target.AppliedAt;
            proposal.HumanOverruleReason = target.HumanOverruleReason;
            proposal.AppliedGraphConceptID = target.AppliedGraphConceptID;
            proposal.AppliedGraphEdgeID = target.AppliedGraphEdgeID;
        },
    );
}

async function closeOrphanedApprovalRequestInTx(
    proposal: MJAIAgentLearningCycleProposalEntity,
    contextUser: UserInfo,
    provider: IMetadataProvider,
): Promise<void> {
    const requestID = proposal.ApprovalRequestID?.trim();
    if (!requestID || typeof provider.GetEntityObject !== 'function' || !provider.EntityByName?.(AGENT_REQUESTS_ENTITY)) {
        return;
    }
    const adminUser = (await resolveSystemUser(provider)) ?? contextUser;
    const request = await provider.GetEntityObject<MJAIAgentRequestEntity>(AGENT_REQUESTS_ENTITY, adminUser);
    if (!(await request.InnerLoad(CompositeKey.FromID(requestID)))) { // first-pk-ok: MJ: AI Agent Requests single PK ID
        return;
    }
    if (request.Status !== 'Requested') {
        return;
    }
    await ServerOperationScopeManager.Instance.RunWithAuthority(
        {
            operationKey: GRAPH_PROPOSAL_WITHDRAW_OPERATION,
            source: 'ServerEngine',
            allowedEntities: [AGENT_REQUESTS_ENTITY],
            userId: adminUser.ID,
            targetRecordId: request.ID,
        },
        async () => {
            request.Status = 'Canceled';
            if (!(await request.Save())) {
                throw new Error(
                    `Failed closing linked approval request '${request.ID}' after direct settlement of proposal '${proposal.ID}': ${request.LatestResult?.CompleteMessage ?? 'unknown error'}`,
                );
            }
        },
    );
}

/**
 * Deterministically settles `proposal` with `decision` (`'Approved'`, `'Provisional'`, or `'Rejected'`),
 * updating both the linked target record (concept, edge, note, or skill) and the proposal ledger row
 * atomically when the provider supports entity transactions.
 *
 * Security invariants enforced on EVERY settlement branch (Findings 415, 416/A34, 419/A35, 422, 424, 425):
 * 1. Human boundary (424): requires `ServerOperationScopeManager.Instance.IsInDirectClientCrud()`
 *    or `options.AnsweredByHumanTaskProvider === true` so automated server/agent code cannot stamp
 *    a person's approval.
 * 2. Proposer separation (416): the user who proposed the row can NEVER settle their own proposal.
 * 3. Per-graph Approve (416): `GraphEngine.Instance.CanUserApproveGraph(contextUser, graphId, provider)`
 *    must allow EVERY target graph of the proposal — failing closed if the target graph cannot be
 *    resolved — even on branches that do not write a graph row (`keep`, `attach_source`, `Reject`).
 */
export async function SettleCanonProposal(
    proposal: MJAIAgentLearningCycleProposalEntity,
    decision: ProposalSettlementDecision,
    contextUser: UserInfo,
    provider: IMetadataProvider,
    options?: SettleCanonProposalOptions,
): Promise<ProposalSettlementResult> {
    // Findings 424 & 463: require a direct human client CRUD boundary OR a server-only verified
    // human-task provider authority frame scoped to this exact proposal's ApprovalRequestID.
    const providerFrame = proposal.ApprovalRequestID
        ? ServerOperationScopeManager.Instance.GetActiveOperationFrame(
              [GRAPH_PROPOSAL_HUMAN_TASK_PROVIDER_SETTLEMENT_OPERATION],
              PROPOSAL_LEDGER_ENTITY,
              contextUser,
          )
        : null;
    const answeredByVerifiedProvider = Boolean(
        providerFrame?.targetRecordId &&
            proposal.ApprovalRequestID &&
            UUIDsEqual(providerFrame.targetRecordId, proposal.ApprovalRequestID),
    );
    const isHumanBoundary =
        ServerOperationScopeManager.Instance.IsInDirectClientCrud() || answeredByVerifiedProvider;
    if (!isHumanBoundary) {
        throw new Error(
            `Proposal '${proposal.ID}' can only be settled from a direct human client request or a verified human-task provider response.`,
        );
    }

    // Finding 451: settlement refuses ANY starting proposal status other than 'Awaiting Approval'.
    if (proposal.Status !== 'Awaiting Approval') {
        throw new Error(
            `Proposal '${proposal.ID}' has status '${proposal.Status}' and cannot be settled (only proposals in 'Awaiting Approval' status may be settled).`,
        );
    }

    // Finding 452: never settle without an entity-transaction-capable provider.
    const txProvider = toTransactableProvider(provider);
    if (!txProvider) {
        throw new Error(
            `Refusing to settle proposal '${proposal.ID}' without an entity-transaction-capable provider.`,
        );
    }

    const rawPayload = SafeJSONParse<ProposalJsonObject>(proposal.ProposedPayload) ?? {};

    // Finding 416: proposer can NEVER settle their own proposal (no Owner exemption).
    const payloadProposerID = typeof rawPayload.proposedByUserId === 'string' ? rawPayload.proposedByUserId : null;
    if (
        (proposal.UserID && UUIDsEqual(proposal.UserID, contextUser.ID)) ||
        (payloadProposerID && UUIDsEqual(payloadProposerID, contextUser.ID))
    ) {
        throw new Error(
            `Proposal '${proposal.ID}' cannot be settled by the user who proposed it.`,
        );
    }

    // Findings 416 (A34) & 463: derive target graph / authorization strictly on the server before mutating.
    await authorizeProposalSettlement(proposal, rawPayload, contextUser, provider);

    // Findings 480 & 499: on SQL providers, cross-process atomicity is enforced inside the transaction
    // by the row-locking SQL read (WITH (UPDLOCK, ROWLOCK) / FOR UPDATE). For non-SQL in-memory unit-test
    // mocks lacking row locks, retain the in-process Set guard so concurrent mock calls still serialize.
    const executeSettlementTx = (): Promise<ProposalSettlementResult> =>
        RunInEntityTransaction(txProvider, async () => {
            await assertStoredProposalAwaitingApprovalInTx(proposal.ID, contextUser, provider);
            const result =
                decision === 'Rejected'
                    ? await settleRejected(proposal, contextUser, provider, options)
                    : await settleApprovedOrProvisional(proposal, decision, rawPayload, contextUser, provider, options);
            if (!options?.SkipApprovalRequestClose) {
                await closeOrphanedApprovalRequestInTx(proposal, contextUser, provider);
            }
            return result;
        });

    if (hasExecuteSQL(provider)) {
        return executeSettlementTx();
    }

    const inFlight = getInFlightSettlements();
    const proposalKey = NormalizeUUID(proposal.ID);
    if (inFlight.has(proposalKey)) {
        throw new Error(
            `Proposal '${proposal.ID}' is already being settled concurrently and cannot be settled twice.`,
        );
    }
    inFlight.add(proposalKey);
    try {
        return await executeSettlementTx();
    } finally {
        inFlight.delete(proposalKey);
    }
}

async function settleRejected(
    proposal: MJAIAgentLearningCycleProposalEntity,
    contextUser: UserInfo,
    provider: IMetadataProvider,
    options?: SettleCanonProposalOptions,
): Promise<ProposalSettlementResult> {
    let targetEntityName: string | null = null;
    let targetRecordID: string | null = null;
    let targetStatus: string | null = null;

    if (proposal.AppliedGraphConceptID && proposal.ProposalType === 'Create Canon Concept') {
        const concept = await loadConceptOrThrow(proposal.AppliedGraphConceptID, contextUser, provider);
        // Finding 422: only reject a concept whose current status is 'Proposed' or 'Draft'; refuse otherwise.
        if (concept.Status !== 'Proposed' && concept.Status !== 'Draft') {
            throw new Error(
                `Cannot reject concept '${concept.ID}' for proposal '${proposal.ID}': current status is '${concept.Status}' (only 'Proposed' or 'Draft' concepts may be rejected).`,
            );
        }
        targetEntityName = CONCEPT_ENTITY;
        targetRecordID = concept.ID;
        concept.Status = 'Rejected';
        if (!(await concept.Save())) {
            throw new Error(
                `Failed to mark linked concept '${concept.ID}' as Rejected for proposal '${proposal.ID}': ${concept.LatestResult?.CompleteMessage ?? 'unknown error'}`,
            );
        }
        targetStatus = concept.Status;
    } else if (
        proposal.AppliedGraphEdgeID &&
        (proposal.ProposalType === 'Create Graph Edge' || proposal.ProposalType === 'Resolve Graph Contradiction')
    ) {
        const edge = await loadEdgeOrThrow(proposal.AppliedGraphEdgeID, contextUser, provider);
        if (edge.Status !== 'Proposed') {
            throw new Error(
                `Cannot reject edge '${edge.ID}' for proposal '${proposal.ID}': current status is '${edge.Status}' (only 'Proposed' edges may be rejected).`,
            );
        }
        targetEntityName = EDGE_ENTITY;
        targetRecordID = edge.ID;
        edge.Status = 'Rejected';
        if (!(await edge.Save())) {
            throw new Error(
                `Failed to mark linked edge '${edge.ID}' as Rejected for proposal '${proposal.ID}': ${edge.LatestResult?.CompleteMessage ?? 'unknown error'}`,
            );
        }
        targetStatus = edge.Status;
    } else if (proposal.AppliedGraphConceptID && proposal.ProposalType === 'Deprecate Concept') {
        // Rejecting a Deprecate Concept / D43 Source Retraction proposal keeps the concept Approved.
        targetEntityName = CONCEPT_ENTITY;
        targetRecordID = proposal.AppliedGraphConceptID;
        targetStatus = 'Approved';
    }

    const overruleReason = options?.HumanOverruleReason ?? options?.ResponseData?.humanOverruleReason ?? null;
    await persistLedgerSettlement(
        proposal,
        {
            Status: 'Rejected',
            ...(overruleReason && overruleReason.trim().length > 0 ? { HumanOverruleReason: overruleReason.trim() } : {}),
        },
        contextUser,
        provider,
    );

    return {
        Found: true,
        Settled: true,
        AlreadySettled: false,
        ProposalID: proposal.ID,
        Decision: 'Rejected',
        ProposalStatus: proposal.Status,
        TargetEntityName: targetEntityName,
        TargetRecordID: targetRecordID,
        TargetStatus: targetStatus,
    };
}

async function settleApprovedOrProvisional(
    proposal: MJAIAgentLearningCycleProposalEntity,
    decision: 'Approved' | 'Provisional',
    rawPayload: ProposalJsonObject,
    contextUser: UserInfo,
    provider: IMetadataProvider,
    options?: SettleCanonProposalOptions,
): Promise<ProposalSettlementResult> {
    const responseData = options?.ResponseData ?? null;

    let targetEntityName: string | null = null;
    let targetRecordID: string | null = null;
    let targetStatus: string | null = null;
    let appliedConceptID = proposal.AppliedGraphConceptID;
    let appliedEdgeID = proposal.AppliedGraphEdgeID;

    switch (proposal.ProposalType) {
        case 'Create Canon Concept': {
            const target = await applyCreateConceptProposal(proposal, decision, rawPayload as ParsedConceptPayload, responseData, contextUser, provider);
            targetEntityName = CONCEPT_ENTITY;
            targetRecordID = target.ID;
            targetStatus = target.Status;
            appliedConceptID = target.ID;
            break;
        }
        case 'Create Graph Edge':
        case 'Resolve Graph Contradiction': {
            const target = await applyCreateEdgeProposal(proposal, decision, rawPayload as ParsedEdgePayload, contextUser, provider);
            targetEntityName = EDGE_ENTITY;
            targetRecordID = target.ID;
            targetStatus = target.Status;
            appliedEdgeID = target.ID;
            break;
        }
        case 'Add Synonym': {
            const target = await applyAddSynonymProposal(proposal, rawPayload as ParsedConceptPayload, responseData, contextUser, provider);
            targetEntityName = CONCEPT_ENTITY;
            targetRecordID = target.ID;
            targetStatus = target.Status;
            appliedConceptID = target.ID;
            break;
        }
        case 'Revise Concept':
        case 'Update Concept Profile': {
            const target = await applyReviseConceptProposal(proposal, rawPayload as ParsedConceptPayload, responseData, contextUser, provider);
            targetEntityName = CONCEPT_ENTITY;
            targetRecordID = target.ID;
            targetStatus = target.Status;
            appliedConceptID = target.ID;
            break;
        }
        case 'Deprecate Concept': {
            const action = responseData?.action?.trim().toLowerCase();
            const conceptID = proposal.AppliedGraphConceptID ?? (rawPayload as ParsedConceptPayload).conceptId;
            if (!conceptID) {
                throw new Error(`Proposal '${proposal.ID}' (${proposal.ProposalType}) has no target concept ID.`);
            }
            const concept = await loadConceptOrThrow(conceptID, contextUser, provider);
            targetEntityName = CONCEPT_ENTITY;
            targetRecordID = concept.ID;
            if (action === 'attach_source') {
                // Finding 416 (A34): verify via RunView that at least one live SourcedFrom edge exists
                // on this concept pointing to an existing readable source record; refuse if none exists.
                await verifyLiveSourcedFromEdgeExists(proposal.ID, concept, contextUser, provider);
                targetStatus = concept.Status;
            } else if (action === 'keep') {
                // Already authorized by explicit per-graph Approve check at entry to SettleCanonProposal.
                targetStatus = concept.Status;
            } else {
                concept.Status = 'Deprecated';
                if (!(await concept.Save())) {
                    throw new Error(
                        `Failed deprecating concept '${concept.ID}' for proposal '${proposal.ID}': ${concept.LatestResult?.CompleteMessage ?? 'unknown error'}`,
                    );
                }
                targetStatus = concept.Status;
            }
            appliedConceptID = concept.ID;
            break;
        }
        case 'Create Note':
        case 'Promote To Canon': {
            // Finding 425: guarded by the explicit per-graph Approve (or Owner) authorization verified on
            // the proposal's target graph at entry to SettleCanonProposal, plus entity Save() permissions
            // on `MJ: AI Agent Notes` under `contextUser`.
            if (!proposal.AppliedNoteID) {
                throw new Error(`Proposal '${proposal.ID}' (${proposal.ProposalType}) has no AppliedNoteID.`);
            }
            const note = await provider.GetEntityObject<MJAIAgentNoteEntity>(NOTE_ENTITY, contextUser);
            if (!(await note.InnerLoad(CompositeKey.FromID(proposal.AppliedNoteID)))) { // first-pk-ok: MJ: AI Agent Notes single PK ID
                throw new Error(`Linked note '${proposal.AppliedNoteID}' for proposal '${proposal.ID}' not found.`);
            }
            note.OriginProposalID = proposal.ID;
            if (proposal.ProposalType === 'Promote To Canon' && decision === 'Approved') {
                note.IsCanonical = true;
                note.Status = 'Active';
            }
            if (!(await note.Save())) {
                throw new Error(`Failed updating note '${note.ID}': ${note.LatestResult?.CompleteMessage ?? 'unknown error'}`);
            }
            targetEntityName = NOTE_ENTITY;
            targetRecordID = note.ID;
            targetStatus = note.Status;
            break;
        }
        case 'Draft Skill': {
            // Finding 425: guarded by the explicit per-graph Approve (or Owner) authorization verified on
            // the proposal's target graph at entry to SettleCanonProposal, plus entity Save() permissions
            // on `MJ: AI Skills` under `contextUser`.
            if (!proposal.AppliedSkillID) {
                throw new Error(`Proposal '${proposal.ID}' (${proposal.ProposalType}) has no AppliedSkillID.`);
            }
            const skill = await provider.GetEntityObject<MJAISkillEntity>(SKILL_ENTITY, contextUser);
            if (!(await skill.InnerLoad(CompositeKey.FromID(proposal.AppliedSkillID)))) { // first-pk-ok: MJ: AI Skills single PK ID
                throw new Error(`Linked skill '${proposal.AppliedSkillID}' for proposal '${proposal.ID}' not found.`);
            }
            skill.OriginProposalID = proposal.ID;
            if (decision === 'Approved') {
                skill.IsCanonical = true;
                skill.Status = 'Active';
            }
            if (!(await skill.Save())) {
                throw new Error(`Failed updating skill '${skill.ID}': ${skill.LatestResult?.CompleteMessage ?? 'unknown error'}`);
            }
            targetEntityName = SKILL_ENTITY;
            targetRecordID = skill.ID;
            targetStatus = skill.Status;
            break;
        }
        default: {
            // Finding 425: refuse unsupported/unknown ProposalType values — never silently mark Applied.
            throw new Error(
                `Unsupported ProposalType '${String(proposal.ProposalType)}' on proposal '${proposal.ID}': refusing settlement rather than silently marking Applied.`,
            );
        }
    }

    const overruleReason = options?.HumanOverruleReason ?? responseData?.humanOverruleReason ?? null;
    await persistLedgerSettlement(
        proposal,
        {
            Status: 'Applied',
            AppliedAt: new Date(),
            AppliedGraphConceptID: appliedConceptID,
            AppliedGraphEdgeID: appliedEdgeID,
            ...(overruleReason && overruleReason.trim().length > 0 ? { HumanOverruleReason: overruleReason.trim() } : {}),
        },
        contextUser,
        provider,
    );

    return {
        Found: true,
        Settled: true,
        AlreadySettled: false,
        ProposalID: proposal.ID,
        Decision: decision,
        ProposalStatus: proposal.Status,
        TargetEntityName: targetEntityName,
        TargetRecordID: targetRecordID,
        TargetStatus: targetStatus,
    };
}

/**
 * Verifies via `RunView` that `concept` has at least one live (`Status NOT IN ('Rejected', 'Deprecated')`)
 * `SourcedFrom` edge pointing to an existing readable source record before permitting D43 `attach_source`
 * settlement (Finding 416 / A34).
 */
async function verifyLiveSourcedFromEdgeExists(
    proposalID: string,
    concept: MJGraphConceptEntity,
    contextUser: UserInfo,
    provider: IMetadataProvider,
): Promise<void> {
    const rv = RunView.FromMetadataProvider(provider);
    const conceptEntityID = provider.EntityByName?.(CONCEPT_ENTITY)?.ID;
    const sourceEntityClause = conceptEntityID ? ` AND [SourceEntityID] = '${EscapeSQLString(conceptEntityID)}'` : '';
    const edgeRes = await rv.RunView<Pick<MJGraphEdgeEntity, 'ID' | 'TargetEntityID' | 'TargetRecordID' | 'Status'>>(
        {
            EntityName: EDGE_ENTITY,
            Fields: ['ID', 'TargetEntityID', 'TargetRecordID', 'Status'],
            ExtraFilter:
                `[GraphID] = '${EscapeSQLString(concept.GraphID)}'` +
                `${sourceEntityClause}` +
                ` AND ${endpointRecordMatchExpr(provider, 'SourceRecordID', concept.ID)}` +
                ` AND [EdgeType] = 'SourcedFrom'` +
                ` AND [Status] NOT IN ('Rejected', 'Deprecated')`,
            ResultType: 'simple',
            IgnoreMaxRows: true,
            BypassCache: true,
        },
        contextUser,
    );
    if (!edgeRes.Success) {
        throw new Error(
            `Cannot settle proposal '${proposalID}' as 'attach_source': failed checking SourcedFrom edges on concept '${concept.ID}': ${edgeRes.ErrorMessage}`,
        );
    }
    const candidates = edgeRes.Results ?? [];
    if (candidates.length === 0) {
        throw new Error(
            `Cannot settle proposal '${proposalID}' as 'attach_source': concept '${concept.ID}' has no live SourcedFrom edge.`,
        );
    }

    const entitiesById = IndexByUUID(provider.Entities ?? []);
    for (const edge of candidates) {
        if (!edge.TargetEntityID || !edge.TargetRecordID?.trim()) {
            continue;
        }
        const targetEntity =
            provider.EntityByID?.(edge.TargetEntityID) ??
            entitiesById.Get(edge.TargetEntityID);
        if (!targetEntity) {
            continue;
        }
        const pkFields = targetEntity.PrimaryKeys ?? [];
        const pkFieldNames = pkFields.map((pk) => pk.Name);
        if (pkFieldNames.length === 0) {
            continue;
        }
        let targetFilter: string;
        if (pkFieldNames.length === 1) {
            targetFilter = `[${pkFieldNames[0]}] = '${EscapeSQLString(edge.TargetRecordID.trim())}'`;
        } else {
            const compositeKey = new CompositeKey();
            compositeKey.LoadFromURLSegment(targetEntity, edge.TargetRecordID.trim());
            targetFilter = compositeKey.ToWhereClause();
        }
        const targetRes = await rv.RunView<Record<string, unknown>>(
            {
                EntityName: targetEntity.Name,
                Fields: pkFieldNames,
                ExtraFilter: targetFilter,
                MaxRows: 1,
                ResultType: 'simple',
                BypassCache: true,
            },
            contextUser,
        );
        if (targetRes.Success && (targetRes.Results?.length ?? 0) > 0) {
            return;
        }
    }

    throw new Error(
        `Cannot settle proposal '${proposalID}' as 'attach_source': no live SourcedFrom edge on concept '${concept.ID}' points to an existing readable source record.`,
    );
}

/**
 * Finding 419 (A35): when approving a `Create Canon Concept` proposal, also approve its
 * `Inferred` + `Proposed` `SourcedFrom` edges in the SAME settlement transaction so subsequent
 * evidence retraction treats them as approved provenance.
 */
async function approveConceptProposedSourcedFromEdges(
    proposalID: string,
    concept: MJGraphConceptEntity,
    contextUser: UserInfo,
    provider: IMetadataProvider,
): Promise<void> {
    const rv = RunView.FromMetadataProvider(provider);
    const conceptEntityID = provider.EntityByName?.(CONCEPT_ENTITY)?.ID;
    const sourceEntityClause = conceptEntityID ? ` AND [SourceEntityID] = '${EscapeSQLString(conceptEntityID)}'` : '';
    const res = await rv.RunView<MJGraphEdgeEntity>(
        {
            EntityName: EDGE_ENTITY,
            ExtraFilter:
                `[GraphID] = '${EscapeSQLString(concept.GraphID)}'` +
                `${sourceEntityClause}` +
                ` AND ${endpointRecordMatchExpr(provider, 'SourceRecordID', concept.ID)}` +
                ` AND [EdgeType] = 'SourcedFrom'` +
                ` AND [Origin] = 'Inferred'` +
                ` AND [Status] = 'Proposed'`,
            ResultType: 'entity_object',
            IgnoreMaxRows: true,
            BypassCache: true,
        },
        contextUser,
    );
    if (!res.Success) {
        throw new Error(
            `Failed loading Proposed SourcedFrom edges for concept '${concept.ID}' during proposal '${proposalID}' approval: ${res.ErrorMessage}`,
        );
    }
    for (const edge of res.Results ?? []) {
        edge.Status = 'Approved';
        if (!(await edge.Save())) {
            throw new Error(
                `Failed approving SourcedFrom edge '${edge.ID}' for concept '${concept.ID}' in proposal '${proposalID}': ${edge.LatestResult?.CompleteMessage ?? 'unknown error'}`,
            );
        }
    }
}

async function applyCreateConceptProposal(
    proposal: MJAIAgentLearningCycleProposalEntity,
    decision: 'Approved' | 'Provisional',
    payload: ParsedConceptPayload,
    responseData: ProposalSettlementResponseData | null,
    contextUser: UserInfo,
    provider: IMetadataProvider,
): Promise<MJGraphConceptEntity> {
    let concept: MJGraphConceptEntity;
    if (proposal.AppliedGraphConceptID) {
        concept = await loadConceptOrThrow(proposal.AppliedGraphConceptID, contextUser, provider);
    } else {
        if (!payload.graphId || !payload.name || !payload.conceptTypeId) {
            throw new Error(`Proposal '${proposal.ID}' lacks AppliedGraphConceptID and complete concept creation payload.`);
        }
        concept = await provider.GetEntityObject<MJGraphConceptEntity>(CONCEPT_ENTITY, contextUser);
        concept.NewRecord();
        concept.GraphID = payload.graphId;
        concept.Name = payload.name;
        concept.ConceptTypeID = payload.conceptTypeId;
        concept.AuthorityTierID = payload.authorityTierId ?? null;
        concept.ParentID = payload.parentId ?? null;
        concept.Description = payload.description ?? proposal.Claim;
        concept.Specification = payload.specification ?? null;
        concept.Synonyms = payload.synonyms && payload.synonyms.length > 0 ? JSON.stringify(payload.synonyms) : null;
        concept.Origin = 'Inferred';
    }

    if (responseData?.name && responseData.name.trim().length > 0) {
        concept.Name = responseData.name.trim();
    }
    if (responseData?.description && responseData.description.trim().length > 0) {
        concept.Description = responseData.description.trim();
    }
    if (responseData?.specification !== undefined) {
        concept.Specification = responseData.specification;
    }
    if (Array.isArray(responseData?.synonyms)) {
        const cleaned = responseData.synonyms.map((s) => s.trim()).filter((s) => s.length > 0);
        concept.Synonyms = cleaned.length > 0 ? JSON.stringify(cleaned) : null;
    }

    concept.Status = decision;
    if (!(await concept.Save())) {
        throw new Error(
            `Failed saving concept '${concept.Name}' (${concept.ID}) as '${decision}' for proposal '${proposal.ID}': ${concept.LatestResult?.CompleteMessage ?? 'unknown error'}`,
        );
    }

    if (decision === 'Approved') {
        await approveConceptProposedSourcedFromEdges(proposal.ID, concept, contextUser, provider);
    }

    return concept;
}

async function applyCreateEdgeProposal(
    proposal: MJAIAgentLearningCycleProposalEntity,
    decision: 'Approved' | 'Provisional',
    payload: ParsedEdgePayload,
    contextUser: UserInfo,
    provider: IMetadataProvider,
): Promise<MJGraphEdgeEntity> {
    let edge: MJGraphEdgeEntity;
    if (proposal.AppliedGraphEdgeID) {
        edge = await loadEdgeOrThrow(proposal.AppliedGraphEdgeID, contextUser, provider);
    } else {
        if (
            !payload.graphId ||
            !payload.edgeTypeId ||
            !payload.sourceEntityId ||
            !payload.sourceRecordId ||
            !payload.targetEntityId ||
            !payload.targetRecordId
        ) {
            throw new Error(`Proposal '${proposal.ID}' lacks AppliedGraphEdgeID and complete edge creation payload.`);
        }
        edge = await provider.GetEntityObject<MJGraphEdgeEntity>(EDGE_ENTITY, contextUser);
        edge.NewRecord();
        edge.GraphID = payload.graphId;
        edge.EdgeTypeID = payload.edgeTypeId;
        edge.SourceEntityID = payload.sourceEntityId;
        edge.SourceRecordID = payload.sourceRecordId;
        edge.TargetEntityID = payload.targetEntityId;
        edge.TargetRecordID = payload.targetRecordId;
        edge.Weight = payload.weight ?? 1.0;
        edge.Confidence = payload.confidence ?? null;
        edge.Description = payload.description ?? proposal.Claim;
        edge.Attributes = payload.attributes ? JSON.stringify(payload.attributes) : null;
        edge.Origin = 'Inferred';
    }

    edge.Status = decision;
    if (!(await edge.Save())) {
        throw new Error(
            `Failed saving edge '${edge.ID}' as '${decision}' for proposal '${proposal.ID}': ${edge.LatestResult?.CompleteMessage ?? 'unknown error'}`,
        );
    }
    return edge;
}

async function applyAddSynonymProposal(
    proposal: MJAIAgentLearningCycleProposalEntity,
    payload: ParsedConceptPayload,
    responseData: ProposalSettlementResponseData | null,
    contextUser: UserInfo,
    provider: IMetadataProvider,
): Promise<MJGraphConceptEntity> {
    const conceptID = proposal.AppliedGraphConceptID ?? payload.conceptId;
    if (!conceptID) {
        throw new Error(`Add Synonym proposal '${proposal.ID}' has no target concept ID.`);
    }
    const concept = await loadConceptOrThrow(conceptID, contextUser, provider);
    const existing = parseSynonymsArray(concept.Synonyms);
    const toAdd = [
        ...(payload.proposedSynonym ? [payload.proposedSynonym] : []),
        ...(payload.synonyms ?? []),
        ...(responseData?.synonyms ?? []),
    ]
        .map((s) => s.trim())
        .filter((s) => s.length > 0);
    const seen = new Set(existing.map((s) => s.toLowerCase()));
    seen.add(concept.Name.trim().toLowerCase());
    const merged = [...existing];
    for (const candidate of toAdd) {
        const key = candidate.toLowerCase();
        if (!seen.has(key)) {
            seen.add(key);
            merged.push(candidate);
        }
    }
    concept.Synonyms = merged.length > 0 ? JSON.stringify(merged) : null;
    if (!(await concept.Save())) {
        throw new Error(
            `Failed adding synonym to concept '${concept.ID}' for proposal '${proposal.ID}': ${concept.LatestResult?.CompleteMessage ?? 'unknown error'}`,
        );
    }
    return concept;
}

async function applyReviseConceptProposal(
    proposal: MJAIAgentLearningCycleProposalEntity,
    payload: ParsedConceptPayload,
    responseData: ProposalSettlementResponseData | null,
    contextUser: UserInfo,
    provider: IMetadataProvider,
): Promise<MJGraphConceptEntity> {
    const conceptID = proposal.AppliedGraphConceptID ?? payload.conceptId;
    if (!conceptID) {
        throw new Error(`${proposal.ProposalType} proposal '${proposal.ID}' has no target concept ID.`);
    }
    const concept = await loadConceptOrThrow(conceptID, contextUser, provider);
    if (responseData?.description ?? payload.description) {
        concept.Description = (responseData?.description ?? payload.description)!.trim();
    }
    if (responseData?.specification !== undefined) {
        concept.Specification = responseData.specification;
    } else if (payload.specification !== undefined) {
        concept.Specification = payload.specification;
    }
    if (Array.isArray(responseData?.synonyms)) {
        concept.Synonyms = responseData.synonyms.length > 0 ? JSON.stringify(responseData.synonyms) : null;
    } else if (Array.isArray(payload.synonyms)) {
        concept.Synonyms = payload.synonyms.length > 0 ? JSON.stringify(payload.synonyms) : null;
    }
    if (!(await concept.Save())) {
        throw new Error(
            `Failed revising concept '${concept.ID}' for proposal '${proposal.ID}': ${concept.LatestResult?.CompleteMessage ?? 'unknown error'}`,
        );
    }
    return concept;
}

/**
 * Synchronously settles the ledger proposal linked to an answered `MJ: AI Agent Requests` row
 * (`Status` = `'Approved' | 'Rejected' | 'Responded'`), without ever waking or re-running any agent.
 *
 * Finding 412: binds strictly by `proposal.ApprovalRequestID = request.ID` via
 * {@link FindProposalForApprovalRequest} — never falls back to `ResponseSchema` JSON metadata.
 */
export async function SettleProposalFromAgentRequest(
    request: Pick<MJAIAgentRequestEntity, 'ID' | 'Status' | 'Response' | 'ResponseSchema' | 'ResponseData'>,
    contextUser: UserInfo,
    provider: IMetadataProvider,
): Promise<ProposalSettlementResult> {
    const proposal = await FindProposalForApprovalRequest(request.ID, contextUser, provider);

    if (!proposal) {
        return {
            Found: false,
            Settled: false,
            AlreadySettled: false,
            ProposalID: null,
            Decision: null,
            ProposalStatus: null,
            TargetEntityName: null,
            TargetRecordID: null,
            TargetStatus: null,
            ErrorMessage: `No proposal ledger row is linked via ApprovalRequestID to request '${request.ID}'.`,
        };
    }

    const parsedData = request.ResponseData ? SafeJSONParse<ProposalSettlementResponseData>(request.ResponseData) : null;
    const decision = resolveDecisionFromRequest(request.Status, parsedData);
    if (!decision) {
        return {
            Found: true,
            Settled: false,
            AlreadySettled: false,
            ProposalID: proposal.ID,
            Decision: null,
            ProposalStatus: proposal.Status,
            TargetEntityName: resolveTargetEntityName(proposal),
            TargetRecordID: resolveTargetRecordID(proposal),
            TargetStatus: null,
            ErrorMessage: `Request '${request.ID}' status '${request.Status}' did not map to a settlement decision.`,
        };
    }

    try {
        return await SettleCanonProposal(proposal, decision, contextUser, provider, {
            ResponseData: parsedData,
            HumanOverruleReason: parsedData?.humanOverruleReason ?? request.Response ?? null,
            SkipApprovalRequestClose: true,
        });
    } catch (error: unknown) {
        const message = error instanceof Error ? error.message : String(error);
        LogError(`SettleProposalFromAgentRequest failed for request '${request.ID}' / proposal '${proposal.ID}': ${message}`);
        throw error;
    }
}

function resolveDecisionFromRequest(
    requestStatus: MJAIAgentRequestEntity['Status'],
    responseData: ProposalSettlementResponseData | null,
): ProposalSettlementDecision | null {
    if (requestStatus === 'Rejected') {
        return 'Rejected';
    }
    if (requestStatus === 'Approved') {
        return 'Approved';
    }
    if (requestStatus === 'Responded') {
        const rawDecision = (responseData?.decision ?? responseData?.action ?? '').trim().toLowerCase();
        if (rawDecision === 'reject' || rawDecision === 'rejected') {
            return 'Rejected';
        }
        if (rawDecision === 'provisional') {
            return 'Provisional';
        }
        if (
            rawDecision === 'approve' ||
            rawDecision === 'approved' ||
            rawDecision === 'deprecate' ||
            rawDecision === 'attach_source' ||
            rawDecision === 'keep'
        ) {
            return 'Approved';
        }
    }
    return null;
}

async function loadConceptOrThrow(
    conceptID: string,
    contextUser: UserInfo,
    provider: IMetadataProvider,
): Promise<MJGraphConceptEntity> {
    const concept = await provider.GetEntityObject<MJGraphConceptEntity>(CONCEPT_ENTITY, contextUser);
    if (!(await concept.InnerLoad(CompositeKey.FromID(conceptID)))) { // first-pk-ok: MJ: Graph Concepts single PK ID
        throw new Error(`Linked MJ: Graph Concepts record '${conceptID}' could not be loaded.`);
    }
    return concept;
}

async function loadEdgeOrThrow(
    edgeID: string,
    contextUser: UserInfo,
    provider: IMetadataProvider,
): Promise<MJGraphEdgeEntity> {
    const edge = await provider.GetEntityObject<MJGraphEdgeEntity>(EDGE_ENTITY, contextUser);
    if (!(await edge.InnerLoad(CompositeKey.FromID(edgeID)))) { // first-pk-ok: MJ: Graph Edges single PK ID
        throw new Error(`Linked MJ: Graph Edges record '${edgeID}' could not be loaded.`);
    }
    return edge;
}

function parseSynonymsArray(raw: string | null | undefined): string[] {
    if (!raw || raw.trim().length === 0) {
        return [];
    }
    const parsed = SafeJSONParse<ProposalJsonValue>(raw);
    if (!Array.isArray(parsed)) {
        return [];
    }
    return parsed.filter((v): v is string => typeof v === 'string' && v.trim().length > 0).map((v) => v.trim());
}

function resolveTargetEntityName(proposal: MJAIAgentLearningCycleProposalEntity): string | null {
    if (proposal.AppliedGraphConceptID) return CONCEPT_ENTITY;
    if (proposal.AppliedGraphEdgeID) return EDGE_ENTITY;
    if (proposal.AppliedNoteID) return NOTE_ENTITY;
    if (proposal.AppliedSkillID) return SKILL_ENTITY;
    return proposal.AppliedEntity ?? null;
}

function resolveTargetRecordID(proposal: MJAIAgentLearningCycleProposalEntity): string | null {
    return (
        proposal.AppliedGraphConceptID ??
        proposal.AppliedGraphEdgeID ??
        proposal.AppliedNoteID ??
        proposal.AppliedSkillID ??
        proposal.AppliedRecordID ??
        null
    );
}
