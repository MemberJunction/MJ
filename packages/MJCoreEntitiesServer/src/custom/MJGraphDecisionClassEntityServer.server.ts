/**
 * @fileoverview Server-side `MJ: Graph Decision Classes` entity enforcing Frozen Test #12, D30,
 * and D41 governance invariants:
 *
 * 1. **Direct human client CRUD ONLY (Frozen Test #12):** Creating, updating, or deleting a
 *    `MJ: Graph Decision Classes` row (including `ReplayOnly` / `SkipAsyncValidation`) requires
 *    `ServerOperationScopeManager.Instance.IsInDirectClientCrud()` — refusing AI agent runs,
 *    `RunAsServerWork`, server operation scopes, and transaction variables.
 * 2. **Per-graph `Approve` or `Owner` authorization:** Caller must be an active `Owner` or hold
 *    explicit per-graph `Approve` permission on every affected `GraphID` (both old and new
 *    `GraphID` on reparenting; fails closed on explicit `'None'` denies, missing metadata, or
 *    permission lookup errors).
 * 3. **Server-owned audit stamps (`LastChangedByUserID`, `LastChangedAt`):** Client-supplied or
 *    client-modified values are refused; the server stamps both columns from `ContextCurrentUser`
 *    and current UTC time on every create and update.
 *
 * @module @memberjunction/core-entities-server
 */

import {
    BaseEntity,
    BaseEntityResult,
    EntityDeleteOptions,
    EntitySaveOptions,
    LogError,
    RunView,
    ServerOperationScopeManager,
    ValidationErrorInfo,
    ValidationErrorType,
    ValidationResult,
    WellKnownUserSource,
} from '@memberjunction/core';
import { EscapeSQLString, RegisterClass, UUIDsEqual } from '@memberjunction/global';
import { MJGraphDecisionClassEntity } from '@memberjunction/core-entities';
import { IsSetByTransactionVariable } from './anonymousOwnershipKeyGuard';
import {
    CheckGraphApproveAuthorization,
    CollectAffectedGraphIds,
    IsGraphOwnerUser,
    ResolveStoredGraphId,
} from './graphPermissionGuard';
import { IsGraphLinkMetadataProvider } from './graphRlsCacheInvalidation';

const GRAPH_PERMISSIONS_ENTITY = 'MJ: Graph Permissions';

/** Columns on `MJ: Graph Decision Classes` that may never be bound via transaction variables. */
export const DECISION_CLASS_TX_VAR_GUARDED_FIELDS = [
    'GraphID',
    'DecisionClass',
    'Mode',
    'LastChangedByUserID',
    'LastChangedAt',
] as const;

/** Server-owned audit stamp columns on `MJ: Graph Decision Classes` (refused if set or modified by a client). */
export const DECISION_CLASS_CHANGE_STAMP_FIELDS = ['LastChangedByUserID', 'LastChangedAt'] as const;
export type DecisionClassChangeStampField = (typeof DECISION_CLASS_CHANGE_STAMP_FIELDS)[number];

/** Refusal message returned when Frozen Test #12 direct-human-only or Approve checks fail. */
export const GRAPH_DECISION_CLASS_WRITE_DENIED_MESSAGE =
    'Changing MJ: Graph Decision Classes requires a direct human client request from an Owner or a user holding Approve permission on this graph; agent runs, server scopes, and non-approvers are refused (Frozen Test #12).';

interface DecisionClassChangeStampSnapshot {
    readonly LastChangedByUserID: string | null;
    readonly LastChangedAtMs: number | null;
}

function decisionClassDateToMillis(value: unknown): number | null {
    if (value instanceof Date) {
        return Number.isNaN(value.getTime()) ? null : value.getTime();
    }
    if (typeof value === 'string' && value.trim().length > 0) {
        const parsed = Date.parse(value);
        return Number.isNaN(parsed) ? null : parsed;
    }
    return null;
}

@RegisterClass(BaseEntity, 'MJ: Graph Decision Classes')
export class MJGraphDecisionClassEntityServer extends MJGraphDecisionClassEntity {
    private _serverStampedChange: DecisionClassChangeStampSnapshot | null = null;

    public override get DefaultSkipAsyncValidation(): boolean {
        return false;
    }

    public override async ValidateAsync(): Promise<ValidationResult> {
        const result = await super.ValidateAsync();
        if (!result.Success) {
            return result;
        }
        const error = await this.evaluateDecisionClassWriteGuardAsync();
        if (error) {
            result.Errors.push(error);
            result.Success = false;
            return result;
        }
        this.applyServerChangeStamp();
        return result;
    }

    /** Enforces Frozen Test #12 and server audit stamps even when `ReplayOnly` or `SkipAsyncValidation` is set. */
    public override async Save(options?: EntitySaveOptions): Promise<boolean> {
        if (options?.ReplayOnly || options?.SkipAsyncValidation) {
            const error = await this.evaluateDecisionClassWriteGuardAsync();
            if (error) {
                return this.refuseOperation(this.IsSaved ? 'update' : 'create', error.Message);
            }
            this.applyServerChangeStamp();
        }
        const saved = await super.Save(options);
        if (saved) {
            this._serverStampedChange = null;
        }
        return saved;
    }

    /** Enforces Frozen Test #12 on delete (including `ReplayOnly`): direct human client CRUD + Owner/Approve. */
    public override async Delete(options?: EntityDeleteOptions): Promise<boolean> {
        const denial = await this.evaluateDirectHumanAndApproveAsync([ResolveStoredGraphId(this)]);
        if (denial) {
            return this.refuseOperation('delete', denial);
        }
        return super.Delete(options);
    }

    private async evaluateDecisionClassWriteGuardAsync(): Promise<ValidationErrorInfo | null> {
        for (const fieldName of DECISION_CLASS_TX_VAR_GUARDED_FIELDS) {
            if (IsSetByTransactionVariable(this, [fieldName])) {
                return new ValidationErrorInfo(
                    fieldName,
                    `${fieldName} on MJ: Graph Decision Classes cannot be bound via transaction variables.`,
                    this.GetFieldByName(fieldName)?.Value ?? null,
                    ValidationErrorType.Failure,
                );
            }
        }

        const stampErr = this.evaluateClientChangeStampError();
        if (stampErr) {
            return stampErr;
        }

        if (!this.GraphID || this.GraphID.trim().length === 0) {
            return new ValidationErrorInfo(
                'GraphID',
                'GraphID is required on MJ: Graph Decision Classes.',
                this.GraphID,
                ValidationErrorType.Failure,
            );
        }
        if (!this.DecisionClass || this.DecisionClass.trim().length === 0) {
            return new ValidationErrorInfo(
                'DecisionClass',
                'DecisionClass cannot be empty on MJ: Graph Decision Classes.',
                this.DecisionClass,
                ValidationErrorType.Failure,
            );
        }
        // Finding 762: 'Ratify Provisional Item' is hard-floored to 'Review' mode (never Auto / Auto With Audit).
        if (this.DecisionClass.trim().toLowerCase().startsWith('ratify provisional item') && this.Mode !== 'Review') {
            return new ValidationErrorInfo(
                'Mode',
                `DecisionClass '${this.DecisionClass}' is hard-floored to 'Review' mode and cannot be set to '${this.Mode}' (Finding 762).`,
                this.Mode,
                ValidationErrorType.Failure,
            );
        }

        const denial = await this.evaluateDirectHumanAndApproveAsync(CollectAffectedGraphIds(this));
        if (denial) {
            return new ValidationErrorInfo('Mode', denial, this.Mode, ValidationErrorType.Failure);
        }

        // Finding 617: enforce case-insensitive (GraphID, DecisionClass) uniqueness across both
        // SQL Server and PostgreSQL so case-only duplicates cannot coexist on PostgreSQL.
        const dupErr = await this.evaluateCaseInsensitiveUniquenessAsync();
        if (dupErr) {
            return dupErr;
        }
        return null;
    }

    private async evaluateCaseInsensitiveUniquenessAsync(): Promise<ValidationErrorInfo | null> {
        // Finding 982: fail closed if metadata/provider or system user is unavailable, and query
        // with server system-user authority so rows unreadable to the caller cannot hide duplicates.
        const provider = IsGraphLinkMetadataProvider(this.ProviderToUse) ? this.ProviderToUse : null;
        if (!provider || !provider.EntityByName?.('MJ: Graph Decision Classes')) {
            return new ValidationErrorInfo(
                'DecisionClass',
                `Cannot verify case-insensitive uniqueness for DecisionClass '${this.DecisionClass}' because 'MJ: Graph Decision Classes' metadata provider is unavailable (Finding 982).`,
                this.DecisionClass,
                ValidationErrorType.Failure,
            );
        }
        const sysUser = await WellKnownUserSource.Instance.GetSystemUser(provider);
        if (!sysUser) {
            return new ValidationErrorInfo(
                'DecisionClass',
                `Cannot verify case-insensitive uniqueness for DecisionClass '${this.DecisionClass}' because the MJ system user could not be resolved (Finding 982).`,
                this.DecisionClass,
                ValidationErrorType.Failure,
            );
        }
        const normalizedTarget = this.DecisionClass.trim().toLowerCase();
        const rv = RunView.FromMetadataProvider(provider);
        const res = await rv.RunView<Pick<MJGraphDecisionClassEntity, 'ID' | 'DecisionClass'>>(
            {
                EntityName: 'MJ: Graph Decision Classes',
                Fields: ['ID', 'DecisionClass'],
                ExtraFilter: `[GraphID] = '${EscapeSQLString(this.GraphID)}'`,
                ResultType: 'simple',
                IgnoreMaxRows: true,
                BypassCache: true,
            },
            sysUser,
        );
        if (!res.Success) {
            return new ValidationErrorInfo(
                'DecisionClass',
                `Failed verifying unique DecisionClass for graph '${this.GraphID}': ${res.ErrorMessage ?? 'unknown error'}`,
                this.DecisionClass,
                ValidationErrorType.Failure,
            );
        }
        const duplicate = (res.Results ?? []).find(
            (row) =>
                (!this.ID || !UUIDsEqual(row.ID, this.ID)) &&
                row.DecisionClass?.trim().toLowerCase() === normalizedTarget,
        );
        if (duplicate) {
            return new ValidationErrorInfo(
                'DecisionClass',
                `DecisionClass '${this.DecisionClass}' already exists on this graph (case-insensitive match with '${duplicate.DecisionClass}').`,
                this.DecisionClass,
                ValidationErrorType.Failure,
            );
        }
        return null;
    }

    private async evaluateDirectHumanAndApproveAsync(
        graphIds: ReadonlyArray<string | null | undefined>,
    ): Promise<string | null> {
        // Frozen Test #12: refuse agent runs (RunAsServerWork), server scopes (RunWithAuthority),
        // and any path outside a direct human client CRUD boundary.
        if (!ServerOperationScopeManager.Instance.IsInDirectClientCrud()) {
            return GRAPH_DECISION_CLASS_WRITE_DENIED_MESSAGE;
        }

        const user = this.ContextCurrentUser;
        if (!user || !user.ID || user.IsActive === false) {
            return GRAPH_DECISION_CLASS_WRITE_DENIED_MESSAGE;
        }
        if (IsGraphOwnerUser(user)) {
            return null;
        }

        const provider = IsGraphLinkMetadataProvider(this.ProviderToUse) ? this.ProviderToUse : null;
        if (!provider || !provider.EntityByName(GRAPH_PERMISSIONS_ENTITY)) {
            return GRAPH_DECISION_CLASS_WRITE_DENIED_MESSAGE;
        }

        const validGraphIds = graphIds.filter((id): id is string => typeof id === 'string' && id.trim().length > 0);
        if (validGraphIds.length === 0) {
            return GRAPH_DECISION_CLASS_WRITE_DENIED_MESSAGE;
        }

        try {
            const denial = await CheckGraphApproveAuthorization(
                user,
                validGraphIds,
                provider,
                'requires per-graph Approve permission on this graph',
            );
            return denial ? GRAPH_DECISION_CLASS_WRITE_DENIED_MESSAGE : null;
        } catch (err: unknown) {
            const msg = err instanceof Error ? err.message : String(err);
            LogError(
                `MJGraphDecisionClassEntityServer: per-graph Approve check failed closed for graph(s) [${validGraphIds.join(', ')}]: ${msg}`,
            );
            return GRAPH_DECISION_CLASS_WRITE_DENIED_MESSAGE;
        }
    }

    private evaluateClientChangeStampError(): ValidationErrorInfo | null {
        if (this.matchesLastServerStamp()) {
            return null;
        }
        if (!this.IsSaved) {
            if (this.LastChangedByUserID != null || this.GetFieldByName('LastChangedByUserID')?.Dirty) {
                return this.clientStampError('LastChangedByUserID', this.LastChangedByUserID);
            }
            if (this.LastChangedAt != null || this.GetFieldByName('LastChangedAt')?.Dirty) {
                return this.clientStampError('LastChangedAt', this.LastChangedAt);
            }
            return null;
        }
        for (const fieldName of DECISION_CLASS_CHANGE_STAMP_FIELDS) {
            const field = this.GetFieldByName(fieldName);
            if (field?.Dirty) {
                const value = fieldName === 'LastChangedByUserID' ? this.LastChangedByUserID : this.LastChangedAt;
                return this.clientStampError(fieldName, value);
            }
        }
        return null;
    }

    private matchesLastServerStamp(): boolean {
        if (!this._serverStampedChange) {
            return false;
        }
        return (
            (this.LastChangedByUserID ?? null) === (this._serverStampedChange.LastChangedByUserID ?? null) &&
            decisionClassDateToMillis(this.LastChangedAt) === this._serverStampedChange.LastChangedAtMs
        );
    }

    private clientStampError(field: DecisionClassChangeStampField, value: unknown): ValidationErrorInfo {
        return new ValidationErrorInfo(
            field,
            `"${field}" on MJ: Graph Decision Classes is maintained by the server and cannot be set or modified by a client.`,
            value,
            ValidationErrorType.Failure,
        );
    }

    private applyServerChangeStamp(): void {
        const userId = this.ContextCurrentUser?.ID ?? null;
        if (!userId) {
            return;
        }
        const now = new Date();
        this.LastChangedByUserID = userId;
        this.LastChangedAt = now;
        this._serverStampedChange = {
            LastChangedByUserID: userId,
            LastChangedAtMs: now.getTime(),
        };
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
