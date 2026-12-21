/**
 * @fileoverview Server-only security isolation for `MJ: AI Agent Proposal Blind Reviews`
 * (Decision A50 / Finding 752).
 *
 * Under Decision A50, a D41 blind-sampled proposal's AI reviewer decision, rationale, confidence,
 * and brief recommendation are NEVER written to `MJ: AI Agent Learning Cycle Proposals` until
 * settlement. Instead, they live strictly inside `MJ: AI Agent Proposal Blind Reviews`, which is
 * inaccessible to ALL non-system human callers (including `Owner` stewards) across every read and
 * write channel:
 * 1. `PreRunView` hook throws access denied for any non-system caller outside an active
 *    {@link GRAPH_PROPOSAL_BLIND_REVIEW_OPERATION} `ServerEngine` scope (blocking filters, sorts,
 *    aggregates, saved views, field-casing tricks, and `count_only` probes).
 * 2. `PostRunView` hook fails closed to 0 rows + `RegisterPostRunViewProtectedEntity` blocks
 *    raw-SQL / saved-query / differential-cache bypasses.
 * 3. `RegisterEntitySingleRecordReadChecker` returns `false` (`null` in GraphQL single-record
 *    queries) for every non-system caller.
 * 4. `MJAIAgentProposalBlindReviewEntityServer` refuses `InnerLoad`, `Save`, and `Delete` outside
 *    system user / server-engine scope.
 * 5. `FilterBlindReviewRecordChangeRows` strips any `MJ: Record Changes` rows targeting this entity
 *    for all non-system callers (belt-and-suspenders on top of `TrackRecordChanges = false`).
 *
 * @module @memberjunction/core-entities-server
 */

import {
    BaseEntity,
    BaseEntityResult,
    CompositeKey,
    EntityDeleteOptions,
    EntitySaveOptions,
    GetDataHooks,
    LogError,
    Metadata,
    RegisterDataHook,
    RegisterEntitySingleRecordReadChecker,
    RegisterPostRunViewProtectedEntity,
    ServerOperationScopeManager,
    ValidationErrorInfo,
    ValidationErrorType,
    ValidationResult,
    type IMetadataProvider,
    type PostRunViewHook,
    type PreRunViewHook,
    type RunViewParams,
    type RunViewResult,
    type UserInfo,
} from '@memberjunction/core';
import {
    GRAPH_PROPOSAL_BLIND_REVIEW_OPERATION,
    MJAIAgentProposalBlindReviewEntity,
    PROPOSAL_BLIND_REVIEW_ENTITY,
} from '@memberjunction/core-entities';
import { GetGlobalObjectStore, RegisterClass, UUIDsEqual } from '@memberjunction/global';
import { EntityNamesMatch, ResolveTargetEntityNameAsync } from './ArtifactSecurityHookHelpers';
import { ReadRecordChangeRowField } from './GraphRecordChangePayloadHelpers';
import { IsProtectedHookSystemUser } from './ProtectedEntityReadHookHelper';

/** Refusal message returned when a non-system caller attempts to access `MJ: AI Agent Proposal Blind Reviews`. */
export const BLIND_REVIEW_ACCESS_DENIED_MESSAGE =
    'Access denied: MJ: AI Agent Proposal Blind Reviews is a server-only D41 blind-sample holdout store and cannot be read or modified by non-system callers (Decision A50).';

/** True ONLY when an active `ServerEngine` frame authorizes access to `MJ: AI Agent Proposal Blind Reviews`. */
export function HasActiveServerBlindReviewAccessScope(): boolean {
    const frame = ServerOperationScopeManager.Instance.GetActiveOperationFrame(
        [GRAPH_PROPOSAL_BLIND_REVIEW_OPERATION],
        PROPOSAL_BLIND_REVIEW_ENTITY,
    );
    return Boolean(frame && frame.source === 'ServerEngine');
}

/** True ONLY when the caller is the MJ system user or inside an active server-engine blind-review scope. */
export function IsAuthorizedForBlindReviewStore(contextUser: UserInfo | undefined): boolean {
    if (contextUser && IsProtectedHookSystemUser(contextUser)) {
        return true;
    }
    return HasActiveServerBlindReviewAccessScope();
}

function isBlindReviewEntityName(entityName: string | null | undefined, provider: IMetadataProvider | null | undefined): boolean {
    if (!entityName) return false;
    const lower = entityName.trim().toLowerCase();
    if (lower === PROPOSAL_BLIND_REVIEW_ENTITY.toLowerCase()) return true;
    if (!provider) return false;
    try {
        return EntityNamesMatch(entityName, PROPOSAL_BLIND_REVIEW_ENTITY, provider);
    } catch {
        // Bare test mock providers without initialized metadata cannot resolve aliases; direct name check above already ran.
        return false;
    }
}

function getBlindBlockedParamsSet(): WeakSet<RunViewParams> {
    const store = GetGlobalObjectStore();
    let set = store['___MJ_BLIND_REVIEW_BLOCKED_PARAMS'] as WeakSet<RunViewParams> | undefined;
    if (!set) {
        set = new WeakSet<RunViewParams>();
        store['___MJ_BLIND_REVIEW_BLOCKED_PARAMS'] = set;
    }
    return set;
}

/**
 * `PreRunView` hook neutralizing EVERY `RunView` query (filters, sorts, aggregates, saved views,
 * narrow `Fields`, `count_only`) on `MJ: AI Agent Proposal Blind Reviews` from non-system callers
 * (including `Owner` stewards, Decision A50 / Finding 792). Fails closed when no provider resolves
 * for an unresolved/blind target, rewriting `ExtraFilter` to `1 = 0` so SQL reads zero rows and
 * letting `PostRunView` return a clean failed `RunViewResult` instead of throwing out of `RunView`.
 */
export const CanonProposalBlindReviewPreRunViewHook: PreRunViewHook = async (
    params: RunViewParams,
    contextUser: UserInfo | undefined,
    hookProvider?: IMetadataProvider,
): Promise<RunViewParams> => {
    if (!params) {
        return params;
    }
    const rawEntityName = typeof params.EntityName === 'string' ? params.EntityName.trim() : '';
    const provider = hookProvider ?? contextUser?.OwningProvider ?? Metadata.Provider;
    if (!provider) {
        // Finding 792 & 810: fail closed when no provider resolves ONLY for explicit blind-review requests
        // (never neutralize unrelated RunView calls that omit EntityName, e.g. ViewID/ViewName lookups).
        if (rawEntityName && isBlindReviewEntityName(rawEntityName, null) && !IsAuthorizedForBlindReviewStore(contextUser)) {
            const blocked: RunViewParams = { ...params, ExtraFilter: '1 = 0', MaxRows: 0, BypassCache: true };
            getBlindBlockedParamsSet().add(blocked);
            return blocked;
        }
        return params;
    }
    if (provider.ProviderType !== 'Database') {
        return params;
    }
    const entityName = await ResolveTargetEntityNameAsync(params, provider, contextUser);
    if (!isBlindReviewEntityName(entityName, provider)) {
        return params;
    }
    if (IsAuthorizedForBlindReviewStore(contextUser)) {
        return params;
    }
    const blocked: RunViewParams = { ...params, ExtraFilter: '1 = 0', MaxRows: 0, BypassCache: true };
    getBlindBlockedParamsSet().add(blocked);
    return blocked;
};

/**
 * `PostRunView` fail-closed hook returning a clean failed `RunViewResult` with 0 rows on
 * `MJ: AI Agent Proposal Blind Reviews` for any non-system caller outside server-engine scope
 * (Decision A50 / Finding 792).
 */
export const CanonProposalBlindReviewPostRunViewHook: PostRunViewHook = async (
    params: RunViewParams,
    result: RunViewResult<unknown>,
    contextUser: UserInfo | undefined,
    hookProvider?: IMetadataProvider,
): Promise<RunViewResult<unknown>> => {
    const wasPreBlocked = Boolean(params && getBlindBlockedParamsSet().has(params));
    if (wasPreBlocked) {
        getBlindBlockedParamsSet().delete(params);
        LogError('CanonProposalBlindReviewPostRunViewHook: unauthorized read blocked (Decision A50).');
        return {
            ...result,
            Success: false,
            ErrorMessage: BLIND_REVIEW_ACCESS_DENIED_MESSAGE,
            Results: [],
            RowCount: 0,
            TotalRowCount: 0,
        };
    }
    if (!result?.Success) {
        return result;
    }
    const rawEntityName = typeof params?.EntityName === 'string' ? params.EntityName.trim() : '';
    const provider = hookProvider ?? contextUser?.OwningProvider ?? Metadata.Provider;
    if (!provider) {
        // Finding 878: narrow no-provider fail-closed check to explicit blind-review requests, matching PreRunView.
        if (rawEntityName && isBlindReviewEntityName(rawEntityName, null) && !IsAuthorizedForBlindReviewStore(contextUser)) {
            LogError('CanonProposalBlindReviewPostRunViewHook: no provider resolved for blind-review read; failing closed (Decision A50 / Finding 878).');
            return {
                ...result,
                Success: false,
                ErrorMessage: BLIND_REVIEW_ACCESS_DENIED_MESSAGE,
                Results: [],
                RowCount: 0,
                TotalRowCount: 0,
            };
        }
        return result;
    }
    if (provider.ProviderType !== 'Database') {
        return result;
    }
    const entityName = await ResolveTargetEntityNameAsync(params, provider, contextUser);
    if (!isBlindReviewEntityName(entityName, provider)) {
        return result;
    }
    if (IsAuthorizedForBlindReviewStore(contextUser)) {
        return result;
    }
    LogError('CanonProposalBlindReviewPostRunViewHook: unauthorized read blocked (Decision A50).');
    return {
        ...result,
        Success: false,
        ErrorMessage: BLIND_REVIEW_ACCESS_DENIED_MESSAGE,
        Results: [],
        RowCount: 0,
        TotalRowCount: 0,
    };
};

/** Single-record GraphQL read checker denying every non-system caller (Decision A50). */
export async function CheckSingleBlindReviewRecordForUser(
    _provider: IMetadataProvider,
    user: UserInfo | undefined,
    _entityName: string,
    _record: Record<string, unknown>,
): Promise<boolean> {
    return IsAuthorizedForBlindReviewStore(user);
}

/**
 * Drops any `MJ: Record Changes` rows belonging to `MJ: AI Agent Proposal Blind Reviews` for
 * every non-system caller (including `Owner`), providing belt-and-suspenders defense even if
 * `TrackRecordChanges` were ever enabled on a database (Decision A50).
 */
export function FilterBlindReviewRecordChangeRows(
    rows: readonly unknown[],
    contextUser: UserInfo | undefined,
    provider: IMetadataProvider,
): { readonly Rows: unknown[]; readonly RemovedCount: number } {
    if (rows.length === 0 || IsAuthorizedForBlindReviewStore(contextUser)) {
        return { Rows: [...rows], RemovedCount: 0 };
    }
    const blindEntity = provider.EntityByName?.(PROPOSAL_BLIND_REVIEW_ENTITY);
    if (!blindEntity) {
        return { Rows: [...rows], RemovedCount: 0 };
    }
    const kept: unknown[] = [];
    let removed = 0;
    for (const row of rows) {
        const entityId = String(ReadRecordChangeRowField(row, 'EntityID') ?? '').trim();
        if (entityId && UUIDsEqual(entityId, blindEntity.ID)) {
            removed++;
            continue;
        }
        kept.push(row);
    }
    return { Rows: kept, RemovedCount: removed };
}

@RegisterClass(BaseEntity, PROPOSAL_BLIND_REVIEW_ENTITY)
export class MJAIAgentProposalBlindReviewEntityServer extends MJAIAgentProposalBlindReviewEntity {
    public override get DefaultSkipAsyncValidation(): boolean {
        return false;
    }

    public override async Load(ID: string, EntityRelationshipsToLoad?: string[]): Promise<boolean> {
        const key = CompositeKey.FromID(ID); // first-pk-ok: 'MJ: AI Agent Proposal Blind Reviews' has single GUID PK 'ID'
        return this.InnerLoad(key, EntityRelationshipsToLoad);
    }

    public override async InnerLoad(
        compositeKey: CompositeKey,
        EntityRelationshipsToLoad?: string[],
    ): Promise<boolean> {
        if (!IsAuthorizedForBlindReviewStore(this.ContextCurrentUser)) {
            return this.refuseOperation();
        }
        return super.InnerLoad(compositeKey, EntityRelationshipsToLoad);
    }

    public override async ValidateAsync(): Promise<ValidationResult> {
        const result = await super.ValidateAsync();
        if (!IsAuthorizedForBlindReviewStore(this.ContextCurrentUser)) {
            result.Errors.push(
                new ValidationErrorInfo(
                    'ProposalID',
                    BLIND_REVIEW_ACCESS_DENIED_MESSAGE,
                    null,
                    ValidationErrorType.Failure,
                ),
            );
            result.Success = false;
        }
        return result;
    }

    public override async Save(options?: EntitySaveOptions): Promise<boolean> {
        if (!IsAuthorizedForBlindReviewStore(this.ContextCurrentUser)) {
            return this.refuseOperation(this.IsSaved ? 'update' : 'create');
        }
        return BaseEntity.prototype.Save.call(this, options);
    }

    public override async Delete(options?: EntityDeleteOptions): Promise<boolean> {
        if (!IsAuthorizedForBlindReviewStore(this.ContextCurrentUser)) {
            return this.refuseOperation('delete');
        }
        return BaseEntity.prototype.Delete.call(this, options);
    }

    private refuseOperation(type?: 'create' | 'update' | 'delete'): boolean {
        const res = new BaseEntityResult();
        res.Success = false;
        if (type) {
            res.Type = type;
        }
        res.Message = BLIND_REVIEW_ACCESS_DENIED_MESSAGE;
        res.Errors.push(
            new ValidationErrorInfo('ProposalID', BLIND_REVIEW_ACCESS_DENIED_MESSAGE, null, ValidationErrorType.Failure),
        );
        this.ResultHistory.push(res);
        return false;
    }
}

/** Idempotently registers Decision A50 server-only hooks & single-record checker on `MJ: AI Agent Proposal Blind Reviews`. */
export function EnsureCanonProposalBlindReviewSecurityRegistered(): void {
    const preHooks = GetDataHooks<PreRunViewHook>('PreRunView');
    if (!preHooks.includes(CanonProposalBlindReviewPreRunViewHook)) {
        RegisterDataHook('PreRunView', CanonProposalBlindReviewPreRunViewHook);
    }
    const postHooks = GetDataHooks<PostRunViewHook>('PostRunView');
    if (!postHooks.includes(CanonProposalBlindReviewPostRunViewHook)) {
        RegisterDataHook('PostRunView', CanonProposalBlindReviewPostRunViewHook);
    }
    RegisterPostRunViewProtectedEntity(PROPOSAL_BLIND_REVIEW_ENTITY);
    RegisterEntitySingleRecordReadChecker(PROPOSAL_BLIND_REVIEW_ENTITY, CheckSingleBlindReviewRecordForUser);
}

EnsureCanonProposalBlindReviewSecurityRegistered();
