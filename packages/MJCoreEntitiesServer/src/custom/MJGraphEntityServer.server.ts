import {
    BaseEntity,
    CompositeKey,
    BaseEntityResult,
    DatabaseProviderBase,
    EntityDeleteOptions,
    EntitySaveOptions,
    IMetadataProvider,
    LogError,
    LogWarning,
    RunView,
    ServerOperationScopeManager,
    UserInfo,
    ValidationErrorInfo,
    ValidationErrorType,
    ValidationResult,
    WellKnownUserSource,
} from '@memberjunction/core';
import { EscapeSQLString, RegisterClass } from '@memberjunction/global';
import { MJGraphEntity, MJGraphPermissionEntity } from '@memberjunction/core-entities';
import { IsSetByTransactionVariable } from './anonymousOwnershipKeyGuard';
import {
    CheckGraphApproveAuthorization,
    IsGraphOwnerUser,
    RunInGraphCreatorBootstrapScope,
} from './graphPermissionGuard';
import { IsGraphLinkMetadataProvider } from './graphRlsCacheInvalidation';
import { IsPersonalGraphOwner, IsPersonalUserGraph } from '@memberjunction/core-entities';
import {
    EnforcePersonalGraphDirectLoadAsync,
    ExtractStoredGraphScope,
    InvalidatePersonalGraphScopeCache,
    PERSONAL_GRAPH_OWNER_ONLY_DENIED_MESSAGE,
    ValidatePersonalGraphEntityWriteAsync,
} from './personalGraphAgentBindingGuard';

const GRAPH_PERMISSIONS_ENTITY = 'MJ: Graph Permissions';
const GRAPH_TX_VAR_GUARDED_FIELDS = ['Name', 'GraphTypeID', 'Status', 'PublishNonHumanApprovals'] as const;

/** Refusal returned when a caller without per-graph Approve (or an agent run) attempts to change `PublishNonHumanApprovals` (D31 / Finding 380). */
export const PUBLISH_NON_HUMAN_APPROVALS_DENIED_MESSAGE =
    'Changing PublishNonHumanApprovals requires a direct person request from an Owner or a user holding Approve permission on this graph; agent runs and non-approvers are refused.';

/** Refusal returned when a caller without Owner or per-graph Approve attempts to update or delete a graph (Finding 393). */
export const GRAPH_WRITE_DENIED_MESSAGE =
    'Updating or deleting a graph requires Owner or Approve permission on this graph.';

interface TransactionalGraphProvider extends IMetadataProvider {
    BeginTransaction(): Promise<void>;
    CommitTransaction(): Promise<void>;
    RollbackTransaction(): Promise<void>;
}

const PROVIDER_TX_LOCKS = new WeakMap<object, Promise<void>>();

/**
 * Serializes graph create/delete transactions per provider instance so concurrent
 * `Promise.all(graphs.map(g => g.Save()))` calls against a shared `DatabaseProviderBase`
 * (which holds one physical transaction per provider instance) never interleave or clobber
 * each other's transaction/savepoint stack.
 */
async function withProviderTransactionLock<T>(provider: object, fn: () => Promise<T>): Promise<T> {
    const previous = PROVIDER_TX_LOCKS.get(provider) ?? Promise.resolve();
    let release!: () => void;
    const current = new Promise<void>((resolve) => {
        release = resolve;
    });
    const tail = previous.then(() => current);
    PROVIDER_TX_LOCKS.set(provider, tail);
    await previous;
    try {
        return await fn();
    } finally {
        release();
        if (PROVIDER_TX_LOCKS.get(provider) === tail) {
            PROVIDER_TX_LOCKS.delete(provider);
        }
    }
}

async function beginGraphTransaction(
    provider: TransactionalGraphProvider,
): Promise<{ Commit: () => Promise<void>; Rollback: () => Promise<void> }> {
    if (provider instanceof DatabaseProviderBase) {
        return provider.BeginEntityTransaction();
    }
    await provider.BeginTransaction();
    return {
        Commit: () => provider.CommitTransaction(),
        Rollback: () => provider.RollbackTransaction(),
    };
}

function isTransactionalProvider(candidate: object | null | undefined): candidate is TransactionalGraphProvider {
    if (!candidate) {
        return false;
    }
    if (candidate instanceof DatabaseProviderBase) {
        return true;
    }
    return (
        IsGraphLinkMetadataProvider(candidate) &&
        'BeginTransaction' in candidate &&
        typeof candidate.BeginTransaction === 'function' &&
        'CommitTransaction' in candidate &&
        typeof candidate.CommitTransaction === 'function' &&
        'RollbackTransaction' in candidate &&
        typeof candidate.RollbackTransaction === 'function' &&
        'GetEntityObject' in candidate &&
        typeof candidate.GetEntityObject === 'function'
    );
}

/**
 * Server-side entity class for `MJ: Graphs` (Findings 363, 380, 382 / A27 / D31).
 *
 * Enforces:
 * 1. `PublishNonHumanApprovals` guard (D31 / Finding 380): only a direct person request
 *    (`ServerOperationScopeManager.IsInDirectClientCrud()`) from an `Owner` or a user holding
 *    per-graph `Approve` on this graph may enable or change `PublishNonHumanApprovals`. Refuses
 *    agent runs (`RunAsServerWork` / non-client-CRUD), transaction-variable bindings, and
 *    non-approvers (including explicit user-direct `'None'` denies).
 * 2. Creator auto-grant (A27 / Finding 363): every newly created graph writes an initial
 *    user-direct `Approve` row for `ContextCurrentUser` in the SAME database transaction as the
 *    graph (and logs a warning when skipped on replay/TransactionGroup/non-transactional providers,
 *    Finding 382).
 * 3. Atomic cascade cleanup on `Delete()`: verifies `Approve` (or `Owner`) up-front and deletes
 *    child `MJ: Graph Permissions` rows in the same transaction before deleting the graph.
 */
@RegisterClass(BaseEntity, 'MJ: Graphs')
export class MJGraphEntityServer extends MJGraphEntity {
    public override get DefaultSkipAsyncValidation(): boolean {
        return false;
    }

    public override async Load(ID: string, EntityRelationshipsToLoad?: string[]): Promise<boolean> {
        const key = CompositeKey.FromID(ID); // first-pk-ok: 'MJ: Graphs' has single GUID PK 'ID'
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
        return EnforcePersonalGraphDirectLoadAsync(this, 'MJ: Graphs');
    }

    public override async ValidateAsync(): Promise<ValidationResult> {
        const result = await super.ValidateAsync();
        if (!result.Success) {
            return result;
        }
        const guardErr = await this.evaluateGraphWriteGuardAsync();
        if (guardErr) {
            result.Errors.push(guardErr);
            result.Success = false;
        }
        return result;
    }

    public override async Save(options?: EntitySaveOptions): Promise<boolean> {
        const isCreate = !this.IsSaved;
        const creator = this.ContextCurrentUser;
        const provider = this.ProviderToUse;
        if (this.ID) {
            InvalidatePersonalGraphScopeCache(IsGraphLinkMetadataProvider(provider) ? provider : null, this.ID);
        }

        if (options?.ReplayOnly || options?.SkipAsyncValidation) {
            const guardErr = await this.evaluateGraphWriteGuardAsync();
            if (guardErr) {
                return this.refuseOperation(isCreate ? 'create' : 'update', guardErr.Message);
            }
        }

        if (!isCreate) {
            return super.Save(options);
        }

        // Personal User-Scoped Graphs are strictly owner-only via ScopeRecordID = user.ID and MUST NOT
        // create MJ: Graph Permissions rows (sharing is forbidden and UI users cannot write GraphPermission).
        if (IsGraphLinkMetadataProvider(provider) && IsPersonalUserGraph(this, provider)) {
            return super.Save(options);
        }

        if (options?.ReplayOnly || !creator?.ID) {
            // Finding 382: make skipped creator bootstrap grant visible on ReplayOnly / missing-creator saves.
            const reason = options?.ReplayOnly ? 'ReplayOnly save' : 'no creator ContextCurrentUser';
            LogWarning(
                `MJGraphEntityServer.Save: creating graph '${this.Name}' (${this.ID}) without automatic creator Approve grant (${reason}); only Owner can manage it until granted.`,
            );
            return super.Save(options);
        }

        if (this.TransactionGroup != null || !isTransactionalProvider(provider) || !provider.EntityByName(GRAPH_PERMISSIONS_ENTITY)) {
            // Finding 382: make skipped creator bootstrap grant visible rather than silent.
            const reason =
                this.TransactionGroup != null
                    ? 'TransactionGroup save'
                    : !isTransactionalProvider(provider)
                      ? 'non-transactional provider'
                      : `${GRAPH_PERMISSIONS_ENTITY} entity unavailable`;
            LogWarning(
                `MJGraphEntityServer.Save: creating graph '${this.Name}' (${this.ID}) without automatic creator Approve grant (${reason}); only Owner can manage it until granted.`,
            );
            return super.Save(options);
        }

        return withProviderTransactionLock(provider, async () => {
            const tx = await beginGraphTransaction(provider);
            try {
                const saved = await super.Save(options);
                if (!saved) {
                    await tx.Rollback();
                    return false;
                }

                const granted = await this.grantCreatorApprovePermission(provider, creator);
                if (!granted) {
                    await tx.Rollback();
                    return this.refuseCreate(
                        'Failed to grant initial Approve permission to the graph creator; graph creation was rolled back.',
                    );
                }

                await tx.Commit();
                return true;
            } catch (err: unknown) {
                try {
                    await tx.Rollback();
                } catch (rbErr: unknown) {
                    LogError(
                        `MJGraphEntityServer: rollback failed after error creating graph '${this.Name}': ${rbErr instanceof Error ? rbErr.message : String(rbErr)}`,
                    );
                }
                throw err;
            }
        });
    }

    /**
     * Guards graph updates and D31 `PublishNonHumanApprovals` (Findings 380 & 393):
     * 1. Refuses transaction-variable bindings on `Name`, `GraphTypeID`, `Status`, `PublishNonHumanApprovals`.
     * 2. Enforces D31 direct-client-CRUD + Owner/per-graph-Approve on `PublishNonHumanApprovals`.
     * 3. For ANY update of an existing graph (`this.IsSaved`), requires `Owner` OR explicit per-graph
     *    `Approve` on THIS graph (failing closed on missing user, missing metadata, or read errors).
     */
    private async evaluateGraphWriteGuardAsync(): Promise<ValidationErrorInfo | null> {
        for (const fieldName of GRAPH_TX_VAR_GUARDED_FIELDS) {
            if (IsSetByTransactionVariable(this, [fieldName])) {
                return new ValidationErrorInfo(
                    fieldName,
                    `${fieldName} on MJ: Graphs cannot be bound via transaction variables.`,
                    this.GetFieldByName(fieldName)?.Value ?? null,
                    ValidationErrorType.Failure,
                );
            }
        }
        const personalErr = await ValidatePersonalGraphEntityWriteAsync(this, this.IsSaved ? 'update' : 'create');
        if (personalErr) {
            return personalErr;
        }
        const d31Err = await this.evaluatePublishNonHumanApprovalsGuardAsync();
        if (d31Err) {
            return d31Err;
        }
        if (this.IsSaved) {
            const updateDenial = await this.checkPerGraphApproveForWriteAsync();
            if (updateDenial) {
                return new ValidationErrorInfo(
                    'ID',
                    updateDenial,
                    this.ID,
                    ValidationErrorType.Failure,
                );
            }
        }
        return null;
    }

    /**
     * Fails closed unless `ContextCurrentUser` is `Owner` or holds explicit per-graph `Approve` on
     * THIS graph (`this.ID`) (Finding 393).
     */
    private async checkPerGraphApproveForWriteAsync(): Promise<string | null> {
        const user = this.ContextCurrentUser;
        if (!user || !user.ID || user.IsActive === false) {
            return GRAPH_WRITE_DENIED_MESSAGE;
        }
        const providerForScope = IsGraphLinkMetadataProvider(this.ProviderToUse) ? this.ProviderToUse : null;
        const storedScope = ExtractStoredGraphScope(this);
        const storedScopeLike = { ScopeEntityID: storedScope.ScopeEntityID, ScopeRecordID: storedScope.ScopeRecordID };
        if (IsPersonalUserGraph(storedScopeLike, providerForScope)) {
            return IsPersonalGraphOwner(storedScopeLike, user, providerForScope)
                ? null
                : PERSONAL_GRAPH_OWNER_ONLY_DENIED_MESSAGE;
        }
        if (IsGraphOwnerUser(user)) {
            return null;
        }
        const provider = IsGraphLinkMetadataProvider(this.ProviderToUse) ? this.ProviderToUse : null;
        if (!provider || !provider.EntityByName(GRAPH_PERMISSIONS_ENTITY) || !this.ID) {
            return GRAPH_WRITE_DENIED_MESSAGE;
        }
        try {
            const denial = await CheckGraphApproveAuthorization(
                user,
                [this.ID],
                provider,
                'requires per-graph Approve permission on this graph',
            );
            return denial ? GRAPH_WRITE_DENIED_MESSAGE : null;
        } catch (err: unknown) {
            const msg = err instanceof Error ? err.message : String(err);
            LogError(`MJGraphEntityServer: per-graph Approve check failed closed for graph '${this.ID}': ${msg}`);
            return GRAPH_WRITE_DENIED_MESSAGE;
        }
    }

    /**
     * Guards enabling or modifying `PublishNonHumanApprovals` (D31 / Finding 380):
     * - Refuses saves outside a direct human client CRUD boundary (blocks AI agent runs and server actions).
     * - Requires `Owner` OR explicit per-graph `Approve` on THIS graph (refuses direct `'None'` and read errors).
     */
    private async evaluatePublishNonHumanApprovalsGuardAsync(): Promise<ValidationErrorInfo | null> {
        const field = this.GetFieldByName('PublishNonHumanApprovals');
        const isCreateTurningOn = !this.IsSaved && Boolean(this.PublishNonHumanApprovals);
        const isUpdateChanging = this.IsSaved && Boolean(field?.Dirty);
        if (!isCreateTurningOn && !isUpdateChanging) {
            return null;
        }

        // Refuse AI agent runs (`base-agent.ts` wraps execution in `RunAsServerWork`, clearing
        // IsInDirectClientCrud) and any non-direct server/automation path.
        if (!ServerOperationScopeManager.Instance.IsInDirectClientCrud()) {
            return new ValidationErrorInfo(
                'PublishNonHumanApprovals',
                PUBLISH_NON_HUMAN_APPROVALS_DENIED_MESSAGE,
                this.PublishNonHumanApprovals,
                ValidationErrorType.Failure,
            );
        }

        const user = this.ContextCurrentUser;
        if (!user || !user.ID || user.IsActive === false) {
            return new ValidationErrorInfo(
                'PublishNonHumanApprovals',
                PUBLISH_NON_HUMAN_APPROVALS_DENIED_MESSAGE,
                this.PublishNonHumanApprovals,
                ValidationErrorType.Failure,
            );
        }
        if (IsGraphOwnerUser(user)) {
            return null;
        }
        if (!this.IsSaved) {
            // Unsaved new graph has no per-graph Approve grant yet; non-Owner must create with false then toggle.
            return new ValidationErrorInfo(
                'PublishNonHumanApprovals',
                PUBLISH_NON_HUMAN_APPROVALS_DENIED_MESSAGE,
                this.PublishNonHumanApprovals,
                ValidationErrorType.Failure,
            );
        }
        const denial = await this.checkPerGraphApproveForWriteAsync();
        if (denial) {
            return new ValidationErrorInfo(
                'PublishNonHumanApprovals',
                PUBLISH_NON_HUMAN_APPROVALS_DENIED_MESSAGE,
                this.PublishNonHumanApprovals,
                ValidationErrorType.Failure,
            );
        }
        return null;
    }

    private async grantCreatorApprovePermission(
        provider: TransactionalGraphProvider,
        creator: UserInfo,
    ): Promise<boolean> {
        const permEntityInfo = provider.EntityByName(GRAPH_PERMISSIONS_ENTITY);
        const creatorCanCreatePerm = Boolean(permEntityInfo?.GetUserPermisions(creator)?.CanCreate);
        let writerUser = creator;
        if (!creatorCanCreatePerm) {
            const systemUser = await WellKnownUserSource.Instance.GetSystemUser(provider).catch((err: unknown) => {
                LogError(
                    `MJGraphEntityServer: failed resolving system user for creator grant: ${err instanceof Error ? err.message : String(err)}`,
                );
                return null;
            });
            if (systemUser) {
                writerUser = systemUser;
            }
        }

        const perm = await provider.GetEntityObject<MJGraphPermissionEntity>(GRAPH_PERMISSIONS_ENTITY, writerUser);
        perm.NewRecord();
        perm.GraphID = this.ID;
        perm.UserID = creator.ID;
        perm.RoleID = null;
        perm.PermissionLevel = 'Approve';

        const saved = await RunInGraphCreatorBootstrapScope(this.ID, writerUser.ID, () => perm.Save());
        if (!saved) {
            const detail = perm.LatestResult?.CompleteMessage || perm.LatestResult?.Message || 'unknown error';
            LogError(
                `MJGraphEntityServer: failed saving creator Approve grant for graph '${this.ID}' and user '${creator.ID}': ${detail}`,
            );
        }
        return saved;
    }

    /**
     * Enforces per-graph `Approve` (or `Owner`) on EVERY delete path (Finding 393 — including
     * `TransactionGroup`, non-transactional providers, `ReplayOnly`, and graphs with zero visible
     * permission rows), then removes child `MJ: Graph Permissions` rows in the same DB transaction
     * before deleting the graph so `FK_GraphPermission_Graph` never orphans or blocks legitimate
     * graph deletion.
     */
    public override async Delete(options?: EntityDeleteOptions): Promise<boolean> {
        const actor = this.ContextCurrentUser;
        const provider = this.ProviderToUse;
        if (!this.IsSaved) {
            return super.Delete(options);
        }

        const personalDeleteErr = await ValidatePersonalGraphEntityWriteAsync(this, 'delete');
        if (personalDeleteErr) {
            return this.refuseOperation('delete', personalDeleteErr.Message);
        }
        if (this.ID) {
            InvalidatePersonalGraphScopeCache(IsGraphLinkMetadataProvider(provider) ? provider : null, this.ID);
        }
        // Finding 393: enforce per-graph Approve (or Owner) on EVERY delete path BEFORE any bypass!
        const deleteDenial = await this.checkPerGraphApproveForWriteAsync();
        if (deleteDenial) {
            return this.refuseOperation('delete', deleteDenial);
        }

        if (
            options?.ReplayOnly ||
            !actor?.ID ||
            this.TransactionGroup != null ||
            !isTransactionalProvider(provider) ||
            !provider.EntityByName(GRAPH_PERMISSIONS_ENTITY)
        ) {
            return super.Delete(options);
        }

        return withProviderTransactionLock(provider, async () => {
            const tx = await beginGraphTransaction(provider);
            try {
                const rv = RunView.FromMetadataProvider(provider);
                const permRes = await rv.RunView<MJGraphPermissionEntity>(
                    {
                        EntityName: GRAPH_PERMISSIONS_ENTITY,
                        ExtraFilter: `GraphID = '${EscapeSQLString(this.ID)}'`,
                        ResultType: 'entity_object',
                    },
                    actor,
                );
                if (!permRes.Success) {
                    await tx.Rollback();
                    return this.refuseOperation(
                        'delete',
                        `Failed loading graph permissions prior to deleting graph '${this.ID}': ${permRes.ErrorMessage}`,
                    );
                }
                const permRows = permRes.Results ?? [];

                // Delete child permissions inside the scoped transaction so deleting the actor's own
                // Approve row first cannot lock out deleting sibling permission rows on the same graph.
                const cascadeOk = await RunInGraphCreatorBootstrapScope(this.ID, actor.ID, async () => {
                    for (const perm of permRows) {
                        if (!(await perm.Delete())) {
                            const detail =
                                perm.LatestResult?.CompleteMessage || perm.LatestResult?.Message || 'permission delete refused';
                            await tx.Rollback();
                            this.refuseOperation('delete', detail);
                            return false;
                        }
                    }
                    return true;
                });
                if (!cascadeOk) {
                    return false;
                }

                const deleted = await super.Delete(options);
                if (!deleted) {
                    await tx.Rollback();
                    return false;
                }
                await tx.Commit();
                return true;
            } catch (err: unknown) {
                try {
                    await tx.Rollback();
                } catch (rbErr: unknown) {
                    LogError(
                        `MJGraphEntityServer: rollback failed after error deleting graph '${this.ID}': ${rbErr instanceof Error ? rbErr.message : String(rbErr)}`,
                    );
                }
                throw err;
            }
        });
    }

    private refuseCreate(message: string): false {
        return this.refuseOperation('create', message);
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
}
