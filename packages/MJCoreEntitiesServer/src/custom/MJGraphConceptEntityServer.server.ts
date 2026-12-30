import { IsPersonalGraphOwner, IsPersonalUserGraph } from '@memberjunction/core-entities';
import {
    EnforcePersonalGraphDirectLoadAsync,
    ValidatePersonalGraphConceptWriteAsync,
} from './personalGraphAgentBindingGuard';
import { AsyncLocalStorage } from 'node:async_hooks';
import {
    AuthorizationInfo,
    BaseEntity,
    BaseEntityResult,
    CompositeKey,
    EntityDeleteOptions,
    type EntityFieldState,
    EntitySaveOptions,
    FieldValueCollection,
    IMetadataProvider,
    LogError,
    RunInEntityTransaction,
    RunView,
    ServerOperationScopeManager,
    UserInfo,
    ValidationErrorInfo,
    ValidationErrorType,
    ValidationResult,
} from '@memberjunction/core';
import {
    EscapeSQLString,
    GetGlobalObjectStore,
    NormalizeUUID,
    RegisterClass,
    UUIDsEqual,
} from '@memberjunction/global';
import {
    DetachProposalReferencesForGraphTarget,
    EvaluateUnbackedTaxonomyImportRatificationRefusal,
    GRAPH_PIPELINE_EDGE_APPROVAL_OPERATION,
    GRAPH_PIPELINE_EVIDENCE_RETRACTION_OPERATION,
    IsGraphBuildingEnabled,
    IsGraphDataProvider,
    IsPersonApprovedCanonConstraintConcept,
    MJContentSourceEntity,
    MJGraphConceptEntity,
    ResolveGraphOverlayTargetGraphIDs,
} from '@memberjunction/core-entities';
import { GetNonSystemUseTransactionVariables, IsSetByTransactionVariable } from './anonymousOwnershipKeyGuard';
import { EnforceGraphConceptDirectLoadVisibility, EnsureGraphConceptReadHookRegistered, IsRedactedConceptEntity, MarkConceptEntityRedacted, REDACTED_CONCEPT_WRITE_DENIED_MESSAGE } from './GraphConceptReadSecurityHook';
import { RecordInitialProvenanceConceptCreation } from './graphInitialProvenanceCheck';
import {
    AttachD62ConstraintScanWarning,
    ResolveConceptTypeNameForConstraintScan,
    ScanAndNotifyConflictingInstancesForConstraint,
} from './AgentConstraintConflictService';
import {
    CheckGraphApproveAuthorization,
    CheckGraphUseAuthorization,
} from './graphPermissionGuard';
import { DeleteContradictionSweepVerdictsForConcept } from './GraphContradictionSweepVerdictGuards.server';
import {
    ResolveProposalAutoApprovalScope,
    VerifyAutoApprovalInEntityServerAsync,
    type GraphProposalAutoApprovalScope,
} from './canonAutoPromotionServerGuard';
import { ApproveEdgesDenialReason } from './MJGraphEdgeEntityServer.server';

EnsureGraphConceptReadHookRegistered();

const GRAPH_CONCEPTS_ENTITY_NAME = 'MJ: Graph Concepts';

/**
 * Process-wide global store key for the post-save concept vector sync hook registered by
 * `@memberjunction/content-pipeline` (finding 121). Stored in `GetGlobalObjectStore()` so
 * `@memberjunction/core-entities-server` and `@memberjunction/content-pipeline` stay decoupled.
 */
export const GRAPH_CONCEPT_VECTOR_SYNC_HOOK_KEY = '___MJ_GRAPH_CONCEPT_VECTOR_SYNC_HOOK__';

/**
 * Process-wide global store key for the post-delete / deprecation concept vector cleanup hook
 * registered by `@memberjunction/content-pipeline` (finding 121).
 */
export const GRAPH_CONCEPT_VECTOR_DELETE_HOOK_KEY = '___MJ_GRAPH_CONCEPT_VECTOR_DELETE_HOOK__';

/**
 * Process-wide global store key backing the `AsyncLocalStorage` token used to suppress the
 * post-save vector sync hook during pipeline-managed writes (`EntityGraphOverlayStore.UpsertConcept`),
 * preventing double-embedding (finding 142).
 */
export const GRAPH_CONCEPT_VECTOR_SYNC_SUPPRESS_STORE_KEY = '___MJ_GRAPH_CONCEPT_VECTOR_SYNC_SUPPRESS_ALS__';

/** Global store key backing the short-TTL D58 graph-building-enabled lookup cache. */
const GRAPH_BUILDING_ENABLED_CACHE_KEY = '___MJ_GRAPH_BUILDING_ENABLED_CACHE__';

/** Short in-process TTL for `MJ: Content Sources` graph-building checks (D58, finding 142). */
const GRAPH_BUILDING_ENABLED_CACHE_TTL_MS = 30_000; // 30s bounds DB queries on batch edits while picking up config changes promptly

/** Page size for paginated `MJ: Content Sources` graph-building probes (Finding 142). */
const GRAPH_BUILDING_SOURCES_PAGE_SIZE = 200; // Paginates until exhausted so graphs with >200 sources are never silently truncated

/**
 * Fields on `MJ: Graph Concepts` whose modification alters the rendered embedding text and
 * therefore triggers post-save vector synchronization (finding 142). Status-only transitions
 * (e.g., `Proposed` -> `Approved`) are deliberately excluded so approval does ZERO embedding.
 */
export const CONCEPT_VECTOR_SYNC_FIELDS = [
    'Name',
    'ConceptTypeID',
    'Synonyms',
    'Description',
    'Specification',
] as const;

/** Post-save hook contract invoked after `MJGraphConceptEntityServer.Save()` succeeds. */
export type GraphConceptVectorSyncHandler = (
    concept: MJGraphConceptEntity,
    contextUser: UserInfo,
    provider: IMetadataProvider,
) => Promise<void>;

/** Post-delete / deprecation hook contract invoked to remove a concept's vector and ERD row. */
export type GraphConceptVectorDeleteHandler = (
    conceptID: string,
    graphID: string,
    contextUser: UserInfo,
    provider: IMetadataProvider,
) => Promise<void>;

/** Registers (or clears with `null`) the post-save concept vector sync handler. */
export function RegisterGraphConceptVectorSyncHandler(handler: GraphConceptVectorSyncHandler | null): void {
    const g = GetGlobalObjectStore();
    if (handler === null) {
        delete g[GRAPH_CONCEPT_VECTOR_SYNC_HOOK_KEY];
    } else {
        g[GRAPH_CONCEPT_VECTOR_SYNC_HOOK_KEY] = handler;
    }
}

/** Returns the currently registered post-save concept vector sync handler, if any. */
export function GetGraphConceptVectorSyncHandler(): GraphConceptVectorSyncHandler | null {
    const g = GetGlobalObjectStore();
    const candidate = g[GRAPH_CONCEPT_VECTOR_SYNC_HOOK_KEY];
    return typeof candidate === 'function' ? (candidate as GraphConceptVectorSyncHandler) : null;
}

/** Registers (or clears with `null`) the post-delete / deprecation concept vector cleanup handler. */
export function RegisterGraphConceptVectorDeleteHandler(handler: GraphConceptVectorDeleteHandler | null): void {
    const g = GetGlobalObjectStore();
    if (handler === null) {
        delete g[GRAPH_CONCEPT_VECTOR_DELETE_HOOK_KEY];
    } else {
        g[GRAPH_CONCEPT_VECTOR_DELETE_HOOK_KEY] = handler;
    }
}

/** Returns the currently registered post-delete / deprecation concept vector cleanup handler, if any. */
export function GetGraphConceptVectorDeleteHandler(): GraphConceptVectorDeleteHandler | null {
    const g = GetGlobalObjectStore();
    const candidate = g[GRAPH_CONCEPT_VECTOR_DELETE_HOOK_KEY];
    return typeof candidate === 'function' ? (candidate as GraphConceptVectorDeleteHandler) : null;
}

function getConceptVectorSyncSuppressALS(): AsyncLocalStorage<boolean> {
    const g = GetGlobalObjectStore();
    if (!(g[GRAPH_CONCEPT_VECTOR_SYNC_SUPPRESS_STORE_KEY] instanceof AsyncLocalStorage)) {
        g[GRAPH_CONCEPT_VECTOR_SYNC_SUPPRESS_STORE_KEY] = new AsyncLocalStorage<boolean>();
    }
    return g[GRAPH_CONCEPT_VECTOR_SYNC_SUPPRESS_STORE_KEY] as AsyncLocalStorage<boolean>;
}

/**
 * Executes `work` with the `MJGraphConceptEntityServer.Save()` post-save vector sync hook
 * suppressed on this async execution context (finding 142 — eliminates double-embedding when
 * `GraphStage` persists concepts and syncs their precomputed vectors directly).
 */
export function RunWithSuppressedGraphConceptVectorSync<T>(work: () => Promise<T>): Promise<T> {
    return getConceptVectorSyncSuppressALS().run(true, work);
}

/** Returns `true` when the current async execution context is suppressing post-save concept vector sync. */
export function IsGraphConceptVectorSyncSuppressed(): boolean {
    return getConceptVectorSyncSuppressALS().getStore() === true;
}

interface GraphBuildingCacheEntry {
    readonly Enabled: boolean;
    readonly ExpiresAt: number;
}

function getGraphBuildingCache(): Map<string, GraphBuildingCacheEntry> {
    const g = GetGlobalObjectStore();
    if (!(g[GRAPH_BUILDING_ENABLED_CACHE_KEY] instanceof Map)) {
        g[GRAPH_BUILDING_ENABLED_CACHE_KEY] = new Map<string, GraphBuildingCacheEntry>();
    }
    return g[GRAPH_BUILDING_ENABLED_CACHE_KEY] as Map<string, GraphBuildingCacheEntry>;
}

/** Clears cached D58 graph-building-enabled answers (for one `graphID` or all graphs, e.g. in tests). */
export function InvalidateGraphBuildingEnabledCache(graphID?: string): void {
    const cache = getGraphBuildingCache();
    if (!graphID) {
        cache.clear();
        return;
    }
    cache.delete(NormalizeUUID(graphID));
}

function contentSourceEnablesGraphBuildingForGraph(
    source: Pick<MJContentSourceEntity, 'GraphID' | 'Configuration'>,
    graphID: string,
): boolean {
    if (!IsGraphBuildingEnabled(source.Configuration)) {
        return false;
    }
    const targets = ResolveGraphOverlayTargetGraphIDs(source.GraphID, source.Configuration);
    return targets.some((targetID) => UUIDsEqual(targetID, graphID));
}

async function hasGraphBuildingEnabledContentSource(
    graphID: string,
    contextUser: UserInfo,
    provider: IMetadataProvider,
): Promise<boolean> {
    if (!graphID || graphID.trim().length === 0) {
        return false;
    }
    const key = NormalizeUUID(graphID);
    const cache = getGraphBuildingCache();
    const now = Date.now();
    const cached = cache.get(key);
    if (cached && cached.ExpiresAt > now) {
        return cached.Enabled;
    }
    const safeID = EscapeSQLString(graphID);
    const rv = RunView.FromMetadataProvider(provider);
    let enabled = false;
    let startRow = 0;
    for (;;) {
        const res = await rv.RunView<Pick<MJContentSourceEntity, 'ID' | 'GraphID' | 'Configuration'>>(
            {
                EntityName: 'MJ: Content Sources',
                Fields: ['ID', 'GraphID', 'Configuration'],
                ExtraFilter: `GraphID = '${safeID}' OR Configuration LIKE '%${safeID}%'`,
                OrderBy: 'ID ASC',
                StartRow: startRow,
                MaxRows: GRAPH_BUILDING_SOURCES_PAGE_SIZE,
                ResultType: 'simple',
            },
            contextUser,
        );
        if (!res.Success) {
            const msg = `MJGraphConceptEntityServer: failed checking MJ: Content Sources graph building status for GraphID '${graphID}' at StartRow=${startRow}: ${res.ErrorMessage}`;
            LogError(msg);
            throw new Error(msg);
        }
        const rows = res.Results ?? [];
        if (rows.some((row) => contentSourceEnablesGraphBuildingForGraph(row, graphID))) {
            enabled = true;
            break;
        }
        if (rows.length < GRAPH_BUILDING_SOURCES_PAGE_SIZE) {
            break;
        }
        startRow += rows.length;
    }
    cache.set(key, { Enabled: enabled, ExpiresAt: now + GRAPH_BUILDING_ENABLED_CACHE_TTL_MS });
    return enabled;
}

/**
 * Server-owned D42 approval stamp columns on `MJ: Graph Concepts`.
 * These are governed fields maintained exclusively by the server and refused when supplied or modified by a client.
 */
export const CONCEPT_APPROVAL_STAMP_FIELDS = ['ApprovalMode', 'ApprovedByUserID', 'ApprovedAt'] as const;
export type ConceptApprovalStampField = (typeof CONCEPT_APPROVAL_STAMP_FIELDS)[number];

interface ServerApprovalStampSnapshot {
    readonly ApprovalMode: MJGraphConceptEntity['ApprovalMode'];
    readonly ApprovedByUserID: string | null;
    readonly ApprovedAtMs: number | null;
}

function isApprovedOrProvisionalConceptStatus(status: MJGraphConceptEntity['Status'] | null | undefined): boolean {
    return status === 'Approved' || status === 'Provisional';
}

function dateToMillis(value: unknown): number | null {
    if (value instanceof Date) {
        return Number.isNaN(value.getTime()) ? null : value.getTime();
    }
    if (typeof value === 'string' && value.trim().length > 0) {
        const parsed = Date.parse(value);
        return Number.isNaN(parsed) ? null : parsed;
    }
    return null;
}

/**
 * Columns exempt from field-edit governance on an existing `Approved`, `Deprecated`, or
 * `Provisional` `MJ: Graph Concepts` row: only `Status` (governed by status transition rules)
 * and `__mj*` system audit columns (plus read-only/virtual/primary-key metadata fields).
 *
 * Every other business column — including D42 approval stamp columns and any newly added schema column —
 * is governed by default.
 */
export const CONCEPT_UNGOVERNED_EXCLUSIONS = ['Status'] as const;
const CONCEPT_UNGOVERNED_EXCLUSIONS_LOWER: ReadonlySet<string> = new Set(
    CONCEPT_UNGOVERNED_EXCLUSIONS.map((name) => name.toLowerCase()),
);

/**
 * Returns `true` when `fieldName` is a governed business column on `MJ: Graph Concepts`.
 * Only columns in {@link CONCEPT_UNGOVERNED_EXCLUSIONS} and `__mj*` system audit columns are exempt;
 * every other column is governed.
 */
export function IsGovernedConceptFieldName(fieldName: string): boolean {
    const trimmed = fieldName.trim();
    if (trimmed.length === 0) {
        return false;
    }
    const lower = trimmed.toLowerCase();
    return !CONCEPT_UNGOVERNED_EXCLUSIONS_LOWER.has(lower) && !lower.startsWith('__mj');
}

/**
 * Minimal field-state projection inspected by {@link HasGovernedConceptFieldChanges}.
 */
export interface ConceptFieldStateView {
    readonly Name: string;
    readonly Dirty: boolean;
    readonly IsPrimaryKey?: boolean;
    readonly ReadOnly?: boolean;
    readonly EntityFieldInfo?: { readonly IsVirtual?: boolean } | null;
}

/**
 * Minimal entity surface inspected by {@link HasGovernedConceptFieldChanges}.
 */
export interface GovernedConceptFieldTarget {
    readonly IsSaved: boolean;
    readonly Fields: ReadonlyArray<ConceptFieldStateView>;
    readonly TransactionGroup?: {
        readonly Variables: ReadonlyArray<{
            readonly EntityObject: object;
            readonly Type: string;
            readonly FieldName: string;
        }>;
    } | null;
}

/**
 * True when an update to an existing concept dirties any updatable non-`Status`, non-`__mj*`
 * column, or targets one via a `'Use'` transaction variable.
 */
export function HasGovernedConceptFieldChanges(target: GovernedConceptFieldTarget): boolean {
    if (!target.IsSaved) {
        return false;
    }
    const dirtyFieldChanged = target.Fields.some(
        (field) =>
            field.Dirty === true &&
            !field.IsPrimaryKey &&
            !field.ReadOnly &&
            !field.EntityFieldInfo?.IsVirtual &&
            IsGovernedConceptFieldName(field.Name),
    );
    if (dirtyFieldChanged) {
        return true;
    }
    return Boolean(
        target.TransactionGroup?.Variables.some(
            (v) => v.EntityObject === target && v.Type === 'Use' && IsGovernedConceptFieldName(v.FieldName),
        ),
    );
}

/**
 * Inputs to {@link EvaluateGraphConceptApproval}: what is being saved on `MJ: Graph Concepts`,
 * prior stored state, caller, and the authorizations held by the caller's provider.
 */
export interface GraphConceptApprovalInput {
    /** `true` for an update of an existing row, `false` for a create. */
    readonly IsSaved: boolean;
    /** The stored `Status` before this save (`Field.OldValue`); ignored for a create. */
    readonly PreviousStatus: MJGraphConceptEntity['Status'] | null | undefined;
    /** The `Status` being saved. */
    readonly NextStatus: MJGraphConceptEntity['Status'] | null | undefined;
    /** `true` when an update dirties any governed (non-`Status`, non-`__mj*`) business column. */
    readonly GovernedFieldsChanged: boolean;
    /** `true` when `'Status'` or `'ID'` is targeted by a `'Use'` transaction variable (applied after `ValidateAsync`). */
    readonly StatusOrIdSetByVariable?: boolean;
    readonly User: UserInfo | undefined;
    readonly Authorizations: AuthorizationInfo[] | undefined;
    /**
     * `true` when the save runs inside the Content Pipeline's {@link GRAPH_PIPELINE_EDGE_APPROVAL_OPERATION}
     * server operation scope bound to this caller for `'MJ: Graph Concepts'`.
     */
    readonly InPipelineApprovalScope: boolean;
    /** Non-human approval mode authorized by an active Slice 5.3 proposal promotion scope (`'Policy' | 'AI Reviewer'`). */
    readonly ProposalAutoApprovalMode?: 'Policy' | 'AI Reviewer' | null;
}

function isEditableUnapprovedStatus(status: unknown): status is 'Draft' | 'Proposed' {
    return status === 'Draft' || status === 'Proposed';
}

/**
 * True when saving these concept values is a governance decision that `Graph: Approve Edges` must
 * authorize:
 * - binding `'Status'` or `'ID'` via a `'Use'` transaction variable (applied after `ValidateAsync` runs);
 * - creating a concept whose `Status` does not start `Draft` or `Proposed` (null/undefined uses the
 *   database column default `'Draft'`, so those stay ungated; `'Provisional'`, `'Approved'`, and
 *   `'Deprecated'` require it);
 * - changing `Status` into or out of `'Provisional'`, `'Approved'`, or `'Deprecated'` (only
 *   `Draft <-> Proposed` stays ungated);
 * - editing any governed field on a concept whose status is `'Provisional'`, `'Approved'`, or
 *   `'Deprecated'`.
 *
 * Fails closed when `IsSaved` is `true` and `PreviousStatus` is unknown.
 */
export function GraphConceptSaveNeedsApproval(input: GraphConceptApprovalInput): boolean {
    if (input.StatusOrIdSetByVariable) {
        return true;
    }
    if (!input.IsSaved) {
        const effectiveNext = input.NextStatus === null || input.NextStatus === undefined ? 'Draft' : input.NextStatus;
        return !isEditableUnapprovedStatus(effectiveNext);
    }
    if (!input.PreviousStatus) {
        return true;
    }
    if (input.PreviousStatus !== input.NextStatus) {
        return !(isEditableUnapprovedStatus(input.PreviousStatus) && isEditableUnapprovedStatus(input.NextStatus));
    }
    return !isEditableUnapprovedStatus(input.PreviousStatus) && input.GovernedFieldsChanged;
}

/**
 * True when the Content Pipeline `Graph` stage is creating a brand-new `Approved` concept inside its
 * {@link GRAPH_PIPELINE_EDGE_APPROVAL_OPERATION} server scope. Edits to existing concepts, status
 * transitions, deprecations, and variable-driven `Status`/`ID` mutations are never covered by this scope.
 */
export function IsPipelinePolicyApprovedConceptCreate(input: GraphConceptApprovalInput): boolean {
    return input.InPipelineApprovalScope && !input.IsSaved && input.NextStatus === 'Approved' && !input.StatusOrIdSetByVariable;
}

/** True when a Slice 5.3 governed proposal promotion scope promotes a saved unapproved concept to `Approved` or `Provisional` (D42 / Finding 588). */
export function IsProposalAutoApprovedConceptTransition(input: GraphConceptApprovalInput): boolean {
    return (
        input.ProposalAutoApprovalMode != null &&
        input.IsSaved &&
        !input.StatusOrIdSetByVariable &&
        isApprovedOrProvisionalConceptStatus(input.NextStatus) &&
        isEditableUnapprovedStatus(input.PreviousStatus)
    );
}

/**
 * Pure fail-closed gate for `MJ: Graph Concepts` approval, deprecation/rejection, and edits to
 * governed concepts (see {@link GraphConceptSaveNeedsApproval}).
 */
export function EvaluateGraphConceptApproval(input: GraphConceptApprovalInput): ValidationErrorInfo | null {
    if (
        !GraphConceptSaveNeedsApproval(input) ||
        IsPipelinePolicyApprovedConceptCreate(input) ||
        IsProposalAutoApprovedConceptTransition(input)
    ) {
        return null;
    }
    const denial = ApproveEdgesDenialReason(input.User, input.Authorizations);
    if (!denial) {
        return null;
    }
    return new ValidationErrorInfo(
        'Status',
        `Saving this graph concept as "${input.NextStatus ?? ''}" or modifying a governed concept ${denial}. ` +
            'Save new or unratified concepts as "Draft" or "Proposed" for a steward instead.',
        input.NextStatus,
        ValidationErrorType.Failure,
    );
}

/**
 * Pipeline evidence-retraction context supplied to {@link GraphConceptDeleteRefusal}.
 */
export interface GraphConceptPipelineRetractionContext {
    readonly InScope: boolean;
    readonly Origin: MJGraphConceptEntity['Origin'] | null | undefined;
}

/**
 * Refusal message for deleting an `MJ: Graph Concepts` row whose stored `Status` is `storedStatus`,
 * or `null` when allowed.
 *
 * - `'Draft'` and `'Proposed'` concepts may be deleted without `Graph: Approve Edges`.
 * - Pipeline-originated (`Origin === 'Inferred'`) concepts whose stored status is not `'Deprecated'`,
 *   not `'Rejected'`, and not unknown (`null`/`undefined`) may be deleted without `Graph: Approve Edges`
 *   only inside {@link GRAPH_PIPELINE_EVIDENCE_RETRACTION_OPERATION} (`pipelineRetraction.InScope === true`).
 * - `'Deprecated'` and `'Rejected'` tombstones (D68) and all curated (`'Declared'`) or unknown-status /
 *   unknown-origin concepts require `Graph: Approve Edges` (keeping `'Deprecated'` and `'Rejected'`
 *   tombstones intact so rejected concepts remain suppressed across re-runs).
 */
export function GraphConceptDeleteRefusal(
    storedStatus: MJGraphConceptEntity['Status'] | null | undefined,
    user: UserInfo | undefined,
    authorizations: AuthorizationInfo[] | undefined,
    pipelineRetraction?: GraphConceptPipelineRetractionContext,
): string | null {
    if (isEditableUnapprovedStatus(storedStatus)) {
        return null;
    }
    if (
        storedStatus != null &&
        storedStatus !== 'Deprecated' &&
        storedStatus !== 'Rejected' &&
        pipelineRetraction?.InScope &&
        pipelineRetraction.Origin === 'Inferred'
    ) {
        return null;
    }
    const denial = ApproveEdgesDenialReason(user, authorizations);
    if (!denial) {
        return null;
    }
    const label = storedStatus ? `"${storedStatus}"` : 'unknown-status';
    return `Deleting a ${label} graph concept is a governance decision and ${denial}.`;
}

/**
 * True while the current async call chain is inside {@link GRAPH_PIPELINE_EDGE_APPROVAL_OPERATION}
 * scoped to `'MJ: Graph Concepts'` for `user`. Client CRUD boundaries mask every outer scope.
 */
export function IsInGraphConceptPipelineApprovalScope(user: UserInfo | undefined): boolean {
    if (!user) {
        return false;
    }
    return ServerOperationScopeManager.Instance.IsOperationActive([GRAPH_PIPELINE_EDGE_APPROVAL_OPERATION], GRAPH_CONCEPTS_ENTITY_NAME, user);
}

/** Resolves an active Slice 5.3 auto-approval scope for a SAVED concept (Findings 587 & 588). */
export function ResolveGraphConceptProposalAutoApprovalScope(
    conceptId: string | null | undefined,
    isSaved: boolean,
    user: UserInfo | undefined,
): GraphProposalAutoApprovalScope | null {
    return ResolveProposalAutoApprovalScope(GRAPH_CONCEPTS_ENTITY_NAME, conceptId, isSaved, user);
}

/** Returns `'AI Reviewer'` or `'Policy'` when inside a Slice 5.3 auto-approval scope bound to this saved concept (D42 / Finding 588). */
export function ResolveGraphConceptProposalAutoApprovalMode(
    conceptId: string | null | undefined,
    isSaved: boolean,
    user: UserInfo | undefined,
): 'Policy' | 'AI Reviewer' | null {
    return ResolveProposalAutoApprovalScope(GRAPH_CONCEPTS_ENTITY_NAME, conceptId, isSaved, user)?.Mode ?? null;
}

/**
 * True while the current async call chain is inside {@link GRAPH_PIPELINE_EVIDENCE_RETRACTION_OPERATION}
 * scoped to `'MJ: Graph Concepts'` for `user`. Client CRUD boundaries mask every outer scope.
 */
export function IsInGraphConceptPipelineRetractionScope(user: UserInfo | undefined): boolean {
    if (!user) {
        return false;
    }
    return ServerOperationScopeManager.Instance.IsOperationActive(
        [GRAPH_PIPELINE_EVIDENCE_RETRACTION_OPERATION],
        GRAPH_CONCEPTS_ENTITY_NAME,
        user,
    );
}

/**
 * Server-side `MJ: Graph Concepts` entity enforcing Workstream 5a & D18/D19 governance:
 * - Creating an `Approved`, `Deprecated`, or `Provisional` concept, transitioning into/out of
 *   those statuses, editing any non-`Status`, non-`__mj*` business column on an `Approved`,
 *   `Deprecated`, or `Provisional` concept, or deleting a governed concept requires
 *   `Graph: Approve Edges` ({@link EvaluateGraphConceptApproval}, {@link GraphConceptDeleteRefusal});
 * - The Content Pipeline `Graph` stage (`EntityGraphOverlayStore.UpsertConcept`) is permitted to
 *   create new policy-approved concepts inside {@link GRAPH_PIPELINE_EDGE_APPROVAL_OPERATION}
 *   ({@link IsPipelinePolicyApprovedConceptCreate}), while never editing or deprecating existing
 *   governed concepts;
 * - The Content Pipeline evidence retractor (`GraphEvidenceRetractor`) is permitted to delete an
 *   `Inferred` (non-`Deprecated`) concept inside {@link GRAPH_PIPELINE_EVIDENCE_RETRACTION_OPERATION},
 *   while curated (`Declared`) `Approved`/`Provisional`/`Deprecated` concepts remain protected.
 */
@RegisterClass(BaseEntity, 'MJ: Graph Concepts')
export class MJGraphConceptEntityServer extends MJGraphConceptEntity {
    private _serverStampedApproval: ServerApprovalStampSnapshot | null = null;

    public override get DefaultSkipAsyncValidation(): boolean {
        return false;
    }

    public override async Load(ID: string, EntityRelationshipsToLoad?: string[]): Promise<boolean> {
        const key = CompositeKey.FromID(ID); // first-pk-ok: 'MJ: Graph Concepts' has single GUID PK 'ID'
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
        const provider = IsGraphDataProvider(this.ProviderToUse) ? this.ProviderToUse : null;
        const allowedPersonal = await EnforcePersonalGraphDirectLoadAsync(this, 'MJ: Graph Concepts');
        if (!allowedPersonal) {
            return false;
        }
        return EnforceGraphConceptDirectLoadVisibility(this, this.ContextCurrentUser, provider);
    }

    public override NewRecord(newValues?: FieldValueCollection): boolean {
        MarkConceptEntityRedacted(this, false);
        return super.NewRecord(newValues);
    }

    public override get EnforceSyncValidateOnTransactionVariable(): boolean {
        return true;
    }

    public override Validate(): ValidationResult {
        let result: ValidationResult;
        if (typeof super.Validate === 'function') {
            result = super.Validate();
        } else {
            result = new ValidationResult();
            result.Success = true;
        }
        const txVarError = this.evaluateTransactionVariableError();
        if (txVarError) {
            result.Errors.push(txVarError);
            result.Success = false;
        }
        return result;
    }

    public override async ValidateAsync(): Promise<ValidationResult> {
        if (IsRedactedConceptEntity(this)) {
            const res = new ValidationResult();
            res.Success = false;
            res.Errors.push(new ValidationErrorInfo('Name', REDACTED_CONCEPT_WRITE_DENIED_MESSAGE, null, ValidationErrorType.Failure));
            return res;
        }
        const result = await super.ValidateAsync();
        if (!result.Success) {
            return result;
        }
        const personalConceptErr = await ValidatePersonalGraphConceptWriteAsync(
            this,
            this.ProviderToUse,
            this.IsSaved ? 'update' : 'create',
        );
        if (personalConceptErr) {
            result.Success = false;
            result.Errors.push(personalConceptErr);
            return result;
        }

        const stampError = this.evaluateClientApprovalStampError();
        if (stampError) {
            result.Errors.push(stampError);
            result.Success = false;
            return result;
        }

        const txVarError = this.evaluateTransactionVariableError();
        if (txVarError) {
            result.Errors.push(txVarError);
            result.Success = false;
            return result;
        }

        const error = await this.evaluateApprovalErrorAsync();
        if (error) {
            result.Errors.push(error);
            result.Success = false;
            return result;
        }

        const useError = await this.evaluateUseAccessErrorAsync();
        if (useError) {
            result.Errors.push(useError);
            result.Success = false;
            return result;
        }

        this.applyServerApprovalStamp();
        return result;
    }

    /** Enforces the same governance gate and D42 stamp lifecycle when `ReplayOnly` or `SkipAsyncValidation` would skip `ValidateAsync`. */
    public override async Save(options?: EntitySaveOptions): Promise<boolean> {
        if (IsRedactedConceptEntity(this)) {
            return this.refuseOperation(this.IsSaved ? 'update' : 'create', REDACTED_CONCEPT_WRITE_DENIED_MESSAGE);
        }
        // Unconditional Personal Graph owner + agent write-binding check across ALL Save paths (R1-H5).
        const personalSaveErr = await ValidatePersonalGraphConceptWriteAsync(
            this,
            this.ProviderToUse,
            this.IsSaved ? 'update' : 'create',
        );
        if (personalSaveErr) {
            return this.refuseOperation(this.IsSaved ? 'update' : 'create', personalSaveErr.Message);
        }
        const preSaveSnapshot = this.capturePreSaveSnapshot();
        if (options?.ReplayOnly || options?.SkipAsyncValidation) {
            const stampError = this.evaluateClientApprovalStampError();
            if (stampError) {
                return this.refuseOperation(this.IsSaved ? 'update' : 'create', stampError.Message);
            }
            const txVarError = this.evaluateTransactionVariableError();
            if (txVarError) {
                return this.refuseOperation(this.IsSaved ? 'update' : 'create', txVarError.Message);
            }
            const error = await this.evaluateApprovalErrorAsync();
            if (error) {
                return this.refuseOperation(this.IsSaved ? 'update' : 'create', error.Message);
            }
            const useError = await this.evaluateUseAccessErrorAsync();
            if (useError) {
                return this.refuseOperation(this.IsSaved ? 'update' : 'create', useError.Message);
            }
            this.applyServerApprovalStamp();
        }
        const isLeavingApproved =
            !options?.ReplayOnly &&
            this.IsSaved &&
            this.previousStatus() === 'Approved' &&
            this.Status !== 'Approved';
        const isDeprecating =
            !options?.ReplayOnly &&
            this.IsSaved &&
            this.previousStatus() !== 'Deprecated' &&
            this.Status === 'Deprecated';
        const shouldSyncVector =
            !options?.ReplayOnly &&
            !IsGraphConceptVectorSyncSuppressed() &&
            !isDeprecating &&
            this.Status !== 'Deprecated' &&
            this.hasVectorSyncRelevantChanges();
        const wasNewRecord = !this.IsSaved;
        const shouldScanD62ConceptConstraint =
            !options?.ReplayOnly &&
            this.Status === 'Approved' &&
            (wasNewRecord ||
                this.previousStatus() !== 'Approved' ||
                this.GetFieldByName('ApprovalMode')?.Dirty === true ||
                this.GetFieldByName('Name')?.Dirty === true ||
                this.GetFieldByName('Description')?.Dirty === true ||
                this.GetFieldByName('Specification')?.Dirty === true ||
                this.GetFieldByName('ConceptTypeID')?.Dirty === true);

        let saved = false;
        if (isLeavingApproved) {
            const provider = this.ProviderToUse;
            const txProvider =
                provider && 'SupportsEntityTransactions' in provider && 'BeginEntityTransaction' in provider
                    ? (provider as Parameters<typeof RunInEntityTransaction>[0])
                    : undefined;
            const saveAbort = Symbol('concept-save-aborted');
            const conceptId = this.ID;
            try {
                await RunInEntityTransaction(txProvider, async () => {
                    saved = await super.Save(options);
                    if (!saved) {
                        throw saveAbort;
                    }
                    // Finding 1349: stale contradiction sweep verdicts must not linger once a concept
                    // leaves Approved status (deprecated/reopened/re-proposed), and cleanup must stay atomic.
                    if (conceptId && IsGraphDataProvider(provider)) {
                        await DeleteContradictionSweepVerdictsForConcept(conceptId, this.ContextCurrentUser, provider);
                    }
                });
            } catch (err: unknown) {
                saved = false;
                this.restorePreSaveSnapshot(preSaveSnapshot);
                if (err === saveAbort) {
                    return false;
                }
                const message = err instanceof Error ? err.message : String(err);
                LogError(`MJGraphConceptEntityServer.Save verdict cleanup failed for concept '${conceptId}': ${message}`);
                return this.refuseOperation(this.IsSaved ? 'update' : 'create', message);
            }
        } else {
            saved = await super.Save(options);
        }
        if (saved) {
            this._serverStampedApproval = null;
            if (wasNewRecord && !options?.ReplayOnly && this.Origin === 'Inferred' && this.Status === 'Proposed') {
                RecordInitialProvenanceConceptCreation(this.ID, this.ContextCurrentUser);
            }
            if (isDeprecating) {
                await this.invokeVectorDeleteHook(this.ID, this.GraphID);
            } else if (shouldSyncVector) {
                await this.invokeVectorSyncHook();
            }
            if (shouldScanD62ConceptConstraint && IsGraphDataProvider(this.ProviderToUse)) {
                try {
                    const typeName = await ResolveConceptTypeNameForConstraintScan(
                        this.ConceptTypeID,
                        this.ContextCurrentUser,
                        this.ProviderToUse,
                    );
                    if (
                        IsPersonApprovedCanonConstraintConcept({
                            Status: this.Status,
                            ConceptType: typeName,
                            ApprovalMode: this.ApprovalMode,
                        })
                    ) {
                        const text = [this.Specification?.trim(), this.Description?.trim()].filter(Boolean).join(' ') || this.Name;
                        await ScanAndNotifyConflictingInstancesForConstraint(
                            {
                                Kind: 'GraphConcept',
                                ID: this.ID,
                                Title: this.Name,
                                Text: text,
                                GraphID: this.GraphID,
                            },
                            this.ContextCurrentUser,
                            this.ProviderToUse,
                        );
                    }
                } catch (scanErr: unknown) {
                    LogError(
                        `MJGraphConceptEntityServer: D62 constraint conflict scan failed after saving concept '${this.ID}': ${scanErr instanceof Error ? scanErr.message : String(scanErr)}`,
                    );
                    AttachD62ConstraintScanWarning(this, 'Status', this.Status, wasNewRecord);
                }
            }
        }
        return saved;
    }

    private hasVectorSyncRelevantChanges(): boolean {
        if (!this.IsSaved) {
            return true;
        }
        return CONCEPT_VECTOR_SYNC_FIELDS.some((fieldName) => this.GetFieldByName(fieldName)?.Dirty === true);
    }

    private async invokeVectorSyncHook(): Promise<void> {
        if (IsGraphConceptVectorSyncSuppressed()) {
            return;
        }
        const handler = GetGraphConceptVectorSyncHandler();
        if (!handler || !this.ContextCurrentUser || !IsGraphDataProvider(this.ProviderToUse)) {
            return;
        }
        try {
            const enabled = await hasGraphBuildingEnabledContentSource(
                this.GraphID,
                this.ContextCurrentUser,
                this.ProviderToUse,
            );
            if (!enabled) {
                return;
            }
            await handler(this, this.ContextCurrentUser, this.ProviderToUse);
        } catch (err) {
            // Do not break the concept save on a transient vector DB failure; GraphConcept.__mj_UpdatedAt
            // stays newer than ERD.EntityRecordUpdatedAt so EnsureCanonConceptsIndexedForGraph catches it up.
            LogError(
                `MJGraphConceptEntityServer: post-save vector sync failed for concept '${this.ID}': ` +
                    `${err instanceof Error ? err.message : String(err)}`,
            );
        }
    }

    private async invokeVectorDeleteHook(conceptID: string, graphID: string): Promise<void> {
        const handler = GetGraphConceptVectorDeleteHandler();
        if (!handler || !conceptID || !this.ContextCurrentUser || !IsGraphDataProvider(this.ProviderToUse)) {
            return;
        }
        try {
            await handler(conceptID, graphID, this.ContextCurrentUser, this.ProviderToUse);
        } catch (err) {
            LogError(
                `MJGraphConceptEntityServer: post-delete vector cleanup failed for concept '${conceptID}': ` +
                    `${err instanceof Error ? err.message : String(err)}`,
            );
        }
    }

    /**
     * Evaluates whether this concept record may be deleted in the current caller and operation
     * scope without mutating or deleting anything. Saved records read persisted `Status` and
     * `Origin` (`OldValue`) and never trust in-memory mutations.
     */
    public CheckDeleteRefusal(): string | null {
        const provider = this.ProviderToUse;
        const authorizations = IsGraphDataProvider(provider) ? provider.Authorizations : undefined;
        const storedStatus = this.IsSaved ? this.previousStatus() : this.Status;
        const storedOrigin = this.IsSaved ? this.previousOrigin() : this.Origin;
        return GraphConceptDeleteRefusal(storedStatus, this.ContextCurrentUser, authorizations, {
            InScope: IsInGraphConceptPipelineRetractionScope(this.ContextCurrentUser),
            Origin: storedOrigin,
        });
    }

    /**
     * Async variant of {@link CheckDeleteRefusal} that also evaluates per-graph `Approve` and `Use`
     * permissions via `MJ: Graph Permissions` (D3 / 5b).
     */
    public async CheckDeleteRefusalAsync(): Promise<string | null> {
        const provider = this.ProviderToUse;
        const graphProvider = IsGraphDataProvider(provider) ? provider : undefined;
        const authorizations = graphProvider?.Authorizations;
        const storedStatus = this.IsSaved ? this.previousStatus() : this.Status;
        const storedOrigin = this.IsSaved ? this.previousOrigin() : this.Origin;
        const inRetractionScope = IsInGraphConceptPipelineRetractionScope(this.ContextCurrentUser);
        const storedGraphId = this.storedGraphId();

        if (isEditableUnapprovedStatus(storedStatus)) {
            if (inRetractionScope) {
                return null;
            }
            const useErr = await CheckGraphUseAuthorization(this.ContextCurrentUser, [storedGraphId], graphProvider);
            return useErr ? useErr.Message : null;
        }
        if (
            storedStatus != null &&
            storedStatus !== 'Deprecated' &&
            storedStatus !== 'Rejected' &&
            inRetractionScope &&
            storedOrigin === 'Inferred'
        ) {
            return null;
        }
        const globalDenial = ApproveEdgesDenialReason(this.ContextCurrentUser, authorizations);
        const approvalDenial = await CheckGraphApproveAuthorization(
            this.ContextCurrentUser,
            [storedGraphId],
            graphProvider,
            globalDenial,
        );
        if (!approvalDenial) {
            return null;
        }
        const label = storedStatus ? `"${storedStatus}"` : 'unknown-status';
        return `Deleting a ${label} graph concept is a governance decision and ${approvalDenial}.`;
    }

    public override async Delete(options?: EntityDeleteOptions): Promise<boolean> {
        if (IsRedactedConceptEntity(this)) {
            return this.refuseOperation('delete', REDACTED_CONCEPT_WRITE_DENIED_MESSAGE);
        }
        // Unconditional Personal Graph owner + agent write-binding check on Delete BEFORE Owner shortcuts (R1-H5).
        const personalDelErr = await ValidatePersonalGraphConceptWriteAsync(this, this.ProviderToUse, 'delete');
        if (personalDelErr) {
            return this.refuseOperation('delete', personalDelErr.Message);
        }
        const refusal = await this.CheckDeleteRefusalAsync();
        if (refusal) {
            return this.refuseOperation('delete', refusal);
        }
        const conceptID = this.ID;
        const graphID = this.GraphID;
        let deleted = false;
        if (options?.ReplayOnly) {
            deleted = await super.Delete(options);
        } else {
            const provider = this.ProviderToUse;
            const txProvider =
                provider && 'SupportsEntityTransactions' in provider && 'BeginEntityTransaction' in provider
                    ? (provider as Parameters<typeof RunInEntityTransaction>[0])
                    : undefined;
            const deleteAbort = Symbol('concept-delete-aborted');
            try {
                await RunInEntityTransaction(txProvider, async () => {
                    // Findings 455 & 457: detach AppliedGraphConceptID / SourceGraphConceptID on linked
                    // proposal rows in the same tx (keeping proposals as history) before deleting, and
                    // clean up Q5 contradiction sweep verdicts referencing this concept (NO ACTION FKs).
                    if (conceptID && IsGraphDataProvider(provider)) {
                        await DetachProposalReferencesForGraphTarget('Concept', conceptID, this.ContextCurrentUser, provider);
                        await DeleteContradictionSweepVerdictsForConcept(conceptID, this.ContextCurrentUser, provider);
                    }
                    deleted = await super.Delete(options);
                    if (!deleted) {
                        throw deleteAbort;
                    }
                });
            } catch (err: unknown) {
                if (err === deleteAbort) {
                    return false;
                }
                const message = err instanceof Error ? err.message : String(err);
                LogError(`MJGraphConceptEntityServer.Delete failed for concept '${conceptID}': ${message}`);
                return this.refuseOperation('delete', message);
            }
        }
        if (deleted && !options?.ReplayOnly) {
            await this.invokeVectorDeleteHook(conceptID, graphID);
        }
        return deleted;
    }

    private affectedGraphIds(): Array<string | null | undefined> {
        const ids: Array<string | null | undefined> = [this.GraphID];
        const graphIdField = this.GetFieldByName('GraphID');
        if (this.IsSaved && graphIdField?.Dirty && typeof graphIdField.OldValue === 'string') {
            ids.push(graphIdField.OldValue);
        }
        return ids;
    }

    private storedGraphId(): string | null | undefined {
        const graphIdField = this.GetFieldByName('GraphID');
        if (this.IsSaved && typeof graphIdField?.OldValue === 'string' && graphIdField.OldValue.trim().length > 0) {
            return graphIdField.OldValue;
        }
        return this.GraphID;
    }

    private async evaluateApprovalErrorAsync(): Promise<ValidationErrorInfo | null> {
        const provider = this.ProviderToUse;
        if (!IsGraphDataProvider(provider)) {
            return new ValidationErrorInfo(
                'Status',
                'Graph concepts can only be validated against a metadata provider.',
                this.Status,
                ValidationErrorType.Failure,
            );
        }

        const autoScope = ResolveGraphConceptProposalAutoApprovalScope(this.ID, this.IsSaved, this.ContextCurrentUser);
        const approvalInput: GraphConceptApprovalInput = {
            IsSaved: this.IsSaved,
            PreviousStatus: this.previousStatus(),
            NextStatus: this.Status,
            GovernedFieldsChanged: HasGovernedConceptFieldChanges(this),
            StatusOrIdSetByVariable: IsSetByTransactionVariable(this, ['Status', 'ID']),
            User: this.ContextCurrentUser,
            Authorizations: provider.Authorizations,
            InPipelineApprovalScope: IsInGraphConceptPipelineApprovalScope(this.ContextCurrentUser),
            ProposalAutoApprovalMode: autoScope?.Mode ?? null,
        };
        if (approvalInput.StatusOrIdSetByVariable) {
            return new ValidationErrorInfo(
                'Status',
                'Status and ID on MJ: Graph Concepts cannot be bound via transaction variables.',
                this.Status,
                ValidationErrorType.Failure,
            );
        }
        if (!GraphConceptSaveNeedsApproval(approvalInput) || IsPipelinePolicyApprovedConceptCreate(approvalInput)) {
            return null;
        }
        // Findings 587, 588, 590, 593: NEVER trust an open auto-approval frame alone; enforce D30,
        // D32, D61, A36 Use, A43 target status, and proposal binding strictly from DB facts!
        if (autoScope) {
            return VerifyAutoApprovalInEntityServerAsync(
                {
                    Kind: 'Concept',
                    ID: this.ID,
                    GraphID: this.GraphID,
                    GraphIDChanged: Boolean(this.GetFieldByName('GraphID')?.Dirty),
                    IsSaved: this.IsSaved,
                    PreviousStatus: approvalInput.PreviousStatus,
                    NextStatus: approvalInput.NextStatus,
                    EntityContextUserID: this.ContextCurrentUser?.ID ?? null,
                },
                autoScope.Mode,
                autoScope.OperationToken,
                provider,
                autoScope.FrameUserID,
            );
        }
        const globalDenial = ApproveEdgesDenialReason(approvalInput.User, approvalInput.Authorizations);
        const denial = await CheckGraphApproveAuthorization(
            approvalInput.User,
            this.affectedGraphIds(),
            provider,
            globalDenial,
        );
        if (!denial) {
            if (this.IsSaved && approvalInput.PreviousStatus !== 'Approved' && approvalInput.NextStatus === 'Approved') {
                const oldApproverField = this.GetFieldByName('ApprovedByUserID')?.OldValue;
                const oldApproverId = typeof oldApproverField === 'string' ? oldApproverField : null;
                const refusal = await EvaluateUnbackedTaxonomyImportRatificationRefusal(
                    {
                        TargetKind: 'Concept',
                        TargetID: this.ID,
                        TargetGraphID: this.GraphID,
                        ActingUser: this.ContextCurrentUser,
                        KnownApprovedByUserID: oldApproverId,
                    },
                    provider,
                );
                if (refusal) {
                    return new ValidationErrorInfo('Status', refusal, approvalInput.NextStatus, ValidationErrorType.Failure);
                }
            }
            return null;
        }
        return new ValidationErrorInfo(
            'Status',
            `Saving this graph concept as "${approvalInput.NextStatus ?? ''}" or modifying a governed concept ${denial}. ` +
                'Save new or unratified concepts as "Draft" or "Proposed" for a steward instead.',
            approvalInput.NextStatus,
            ValidationErrorType.Failure,
        );
    }

    private async evaluateUseAccessErrorAsync(): Promise<ValidationErrorInfo | null> {
        if (IsSetByTransactionVariable(this, ['GraphID'])) {
            return new ValidationErrorInfo(
                'GraphID',
                'GraphID on MJ: Graph Concepts cannot be bound via transaction variables.',
                this.GraphID,
                ValidationErrorType.Failure,
            );
        }
        if (
            IsInGraphConceptPipelineApprovalScope(this.ContextCurrentUser) ||
            (this.IsSaved && ResolveGraphConceptProposalAutoApprovalMode(this.ID, this.IsSaved, this.ContextCurrentUser) !== null)
        ) {
            return null;
        }
        const provider = this.ProviderToUse;
        if (!IsGraphDataProvider(provider)) {
            return null;
        }
        return CheckGraphUseAuthorization(this.ContextCurrentUser, this.affectedGraphIds(), provider);
    }

    private evaluateTransactionVariableError(): ValidationErrorInfo | null {
        if (IsSetByTransactionVariable(this, ['GraphID'])) {
            return new ValidationErrorInfo(
                'GraphID',
                'GraphID on MJ: Graph Concepts cannot be bound via transaction variables.',
                this.GraphID,
                ValidationErrorType.Failure,
            );
        }
        if (IsSetByTransactionVariable(this, [...CONCEPT_APPROVAL_STAMP_FIELDS])) {
            return new ValidationErrorInfo(
                'ApprovalMode',
                'ApprovalMode, ApprovedByUserID, and ApprovedAt on MJ: Graph Concepts cannot be bound via transaction variables.',
                this.ApprovalMode,
                ValidationErrorType.Failure,
            );
        }
        if (IsSetByTransactionVariable(this, ['Status', 'ID'])) {
            return new ValidationErrorInfo(
                'Status',
                'Status and ID on MJ: Graph Concepts cannot be bound via transaction variables.',
                this.Status,
                ValidationErrorType.Failure,
            );
        }
        const effectiveStatus = !this.IsSaved && this.Status == null ? 'Draft' : this.Status;
        const allowCreatePayloadVars = !this.IsSaved && isEditableUnapprovedStatus(effectiveStatus);
        if (!allowCreatePayloadVars && GetNonSystemUseTransactionVariables(this).length > 0) {
            return new ValidationErrorInfo(
                'Status',
                'Non-system fields on saved or non-unapproved MJ: Graph Concepts cannot be bound via transaction variables.',
                this.Status,
                ValidationErrorType.Failure,
            );
        }
        return null;
    }

    private refuseOperation(type: BaseEntityResult['Type'], message: string): false {
        const result = new BaseEntityResult();
        result.Success = false;
        result.Type = type;
        result.Message = message;
        result.StartedAt = new Date();
        result.EndedAt = new Date();
        this.RegisterResultHistoryEntry(result);
        return false;
    }

    private previousStatus(): MJGraphConceptEntity['Status'] | null {
        const field = this.GetFieldByName('Status');
        if (field?.NotLoaded) {
            return null;
        }
        const oldValue: unknown = field?.OldValue;
        return oldValue === 'Approved' ||
            oldValue === 'Deprecated' ||
            oldValue === 'Draft' ||
            oldValue === 'Proposed' ||
            oldValue === 'Provisional' ||
            oldValue === 'Rejected'
            ? oldValue
            : null;
    }

    private evaluateClientApprovalStampError(): ValidationErrorInfo | null {
        if (IsSetByTransactionVariable(this, [...CONCEPT_APPROVAL_STAMP_FIELDS])) {
            return new ValidationErrorInfo(
                'ApprovalMode',
                'ApprovalMode, ApprovedByUserID, and ApprovedAt are maintained by the server and cannot be bound via transaction variables.',
                this.ApprovalMode,
                ValidationErrorType.Failure,
            );
        }

        if (this.matchesLastServerStamp()) {
            return null;
        }

        if (!this.IsSaved) {
            if (this.ApprovalMode != null || this.GetFieldByName('ApprovalMode')?.Dirty) {
                return this.clientStampError('ApprovalMode', this.ApprovalMode);
            }
            if (this.ApprovedByUserID != null || this.GetFieldByName('ApprovedByUserID')?.Dirty) {
                return this.clientStampError('ApprovedByUserID', this.ApprovedByUserID);
            }
            if (this.ApprovedAt != null || this.GetFieldByName('ApprovedAt')?.Dirty) {
                return this.clientStampError('ApprovedAt', this.ApprovedAt);
            }
            return null;
        }

        for (const fieldName of CONCEPT_APPROVAL_STAMP_FIELDS) {
            const field = this.GetFieldByName(fieldName);
            if (field?.Dirty) {
                const value = fieldName === 'ApprovalMode'
                    ? this.ApprovalMode
                    : fieldName === 'ApprovedByUserID'
                        ? this.ApprovedByUserID
                        : this.ApprovedAt;
                return this.clientStampError(fieldName, value);
            }
        }
        return null;
    }

    private matchesLastServerStamp(): boolean {
        if (!this._serverStampedApproval) {
            return false;
        }
        return (
            (this.ApprovalMode ?? null) === (this._serverStampedApproval.ApprovalMode ?? null) &&
            (this.ApprovedByUserID ?? null) === (this._serverStampedApproval.ApprovedByUserID ?? null) &&
            dateToMillis(this.ApprovedAt) === this._serverStampedApproval.ApprovedAtMs
        );
    }

    private clientStampError(field: ConceptApprovalStampField, value: unknown): ValidationErrorInfo {
        return new ValidationErrorInfo(
            field,
            `"${field}" is a server-maintained approval stamp (D42) and cannot be set or modified by a client.`,
            value,
            ValidationErrorType.Failure,
        );
    }

    /**
     * Applies D42 approval stamp lifecycle rules after validation passes:
     * - Entering `Approved` or `Provisional` (or editing governed fields on one as a person):
     *   stamps `ApprovalMode = 'Policy'` (pipeline policy create) or `'Person'` (authorized human)
     *   along with `ApprovedByUserID` (null when non-human) and `ApprovedAt`.
     * - Leaving `Approved` or `Provisional` (e.g. `Draft`, `Proposed`, `Deprecated`):
     *   clears all three columns to `null`.
     */
    private applyServerApprovalStamp(): void {
        const previousStatus = this.IsSaved ? this.previousStatus() : null;
        const effectiveNextStatus = !this.IsSaved && this.Status == null ? 'Draft' : this.Status;
        const enteringOrStayingApproved = isApprovedOrProvisionalConceptStatus(effectiveNextStatus);
        const leavingApproved = this.IsSaved && isApprovedOrProvisionalConceptStatus(previousStatus) && !enteringOrStayingApproved;

        if (enteringOrStayingApproved) {
            const inPipelineScope = IsInGraphConceptPipelineApprovalScope(this.ContextCurrentUser);
            const isPipelineCreate = !this.IsSaved && effectiveNextStatus === 'Approved' && inPipelineScope;
            const proposalAutoMode = ResolveGraphConceptProposalAutoApprovalMode(this.ID, this.IsSaved, this.ContextCurrentUser);
            const isProposalAutoPromotion =
                proposalAutoMode !== null && (!this.IsSaved || isEditableUnapprovedStatus(previousStatus));
            const statusChanged = !this.IsSaved || previousStatus !== effectiveNextStatus;
            const governedChanged = this.IsSaved && HasGovernedConceptFieldChanges(this);

            if (isPipelineCreate || isProposalAutoPromotion) {
                const mode: NonNullable<MJGraphConceptEntity['ApprovalMode']> = isProposalAutoPromotion
                    ? proposalAutoMode!
                    : 'Policy';
                const now = new Date();
                this.ApprovalMode = mode;
                this.ApprovedByUserID = null;
                this.ApprovedAt = now;
                this._serverStampedApproval = {
                    ApprovalMode: mode,
                    ApprovedByUserID: null,
                    ApprovedAtMs: now.getTime(),
                };
            } else if ((statusChanged || governedChanged) && this.ContextCurrentUser?.ID) {
                const now = new Date();
                this.ApprovalMode = 'Person';
                this.ApprovedByUserID = this.ContextCurrentUser.ID;
                this.ApprovedAt = now;
                this._serverStampedApproval = {
                    ApprovalMode: 'Person',
                    ApprovedByUserID: this.ContextCurrentUser.ID,
                    ApprovedAtMs: now.getTime(),
                };
            }
            return;
        }

        if (leavingApproved) {
            this.ApprovalMode = null;
            this.ApprovedByUserID = null;
            this.ApprovedAt = null;
            this._serverStampedApproval = {
                ApprovalMode: null,
                ApprovedByUserID: null,
                ApprovedAtMs: null,
            };
        }
    }

    private capturePreSaveSnapshot(): {
        ServerStampedApproval: ServerApprovalStampSnapshot | null;
        ApprovalMode: MJGraphConceptEntity['ApprovalMode'];
        ApprovedByUserID: string | null;
        ApprovedAt: Date | null;
        FieldStates: Array<{
            Field: {
                RestoreState?: (state: EntityFieldState) => void;
            };
            State: EntityFieldState | null;
        }>;
    } {
        const fieldStates = this.Fields.map((field) => {
            const stateAware = field as unknown as {
                GetState?: () => EntityFieldState;
                RestoreState?: (state: EntityFieldState) => void;
            };
            return {
                Field: stateAware,
                State: typeof stateAware.GetState === 'function' ? stateAware.GetState() : null,
            };
        });
        return {
            ServerStampedApproval: this._serverStampedApproval
                ? { ...this._serverStampedApproval }
                : null,
            ApprovalMode: this.ApprovalMode,
            ApprovedByUserID: this.ApprovedByUserID,
            ApprovedAt: this.ApprovedAt,
            FieldStates: fieldStates,
        };
    }

    private restorePreSaveSnapshot(snapshot: ReturnType<MJGraphConceptEntityServer['capturePreSaveSnapshot']>): void {
        this._serverStampedApproval = snapshot.ServerStampedApproval
            ? { ...snapshot.ServerStampedApproval }
            : null;
        for (const entry of snapshot.FieldStates) {
            if (entry.State && typeof entry.Field.RestoreState === 'function') {
                entry.Field.RestoreState(entry.State);
            }
        }
        const approvalField = this.GetFieldByName('ApprovalMode') as { RestoreState?: unknown } | undefined;
        if (typeof approvalField?.RestoreState !== 'function') {
            this.ApprovalMode = snapshot.ApprovalMode;
            this.ApprovedByUserID = snapshot.ApprovedByUserID;
            this.ApprovedAt = snapshot.ApprovedAt;
        }
    }

    private previousOrigin(): MJGraphConceptEntity['Origin'] | null {
        const field = this.GetFieldByName('Origin');
        if (field?.NotLoaded) {
            return null;
        }
        const oldValue: unknown = field?.OldValue;
        return oldValue === 'Declared' || oldValue === 'Inferred' ? oldValue : null;
    }
}
