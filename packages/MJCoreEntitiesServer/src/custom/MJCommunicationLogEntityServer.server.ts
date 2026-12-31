import {
    AgentExecutionContext,
    AttachServerSecurityPredicate,
    BaseEntity,
    CompositeKey,
    GetDataHooks,
    RegisterDataHook,
    RegisterEntitySingleRecordReadChecker,
    RegisterPostRunViewProtectedEntity,
    type PostRunViewHook,
    type PreRunViewHook,
    BaseEntityResult,
    EntityDeleteOptions,
    EntitySaveOptions,
    IEntityDataProvider,
    IMetadataProvider,
    Metadata,
    ServerOperationScopeManager,
    WellKnownUserSource,
} from '@memberjunction/core';
import { MJCommunicationLogEntity } from '@memberjunction/core-entities';
import {
    ContainsReservedIngressAttestation,
    ERASABLE_LOG_COLUMNS,
    IsTrustedCommsErasureActive,
    IsTrustedInboundCommsIngressActive,
} from '@memberjunction/communication-engine';
import { RegisterClass } from '@memberjunction/global';

/** Error code prefix returned when an unauthorized caller attempts to write or delete a Receiving communication log. */
export const INBOUND_LOG_FORGERY_REFUSED = 'INBOUND_LOG_FORGERY_REFUSED';

function asMetadataProvider(
    provider: IEntityDataProvider | IMetadataProvider | null | undefined
): IMetadataProvider | null {
    if (!provider || !('ProviderType' in provider)) {
        return null;
    }
    return provider;
}

/**
 * Server-side subclass for `MJ: Communication Logs`.
 *
 * Enforces that inbound (`Direction = 'Receiving'`) communication log rows and reserved
 * ingress-attestation metadata in `ComplianceDecision` can only be created or updated by
 * the verified server inbound ingress pipeline (`InboundCommsProcessor` executing as the
 * System user inside {@link RunWithTrustedInboundCommsIngress}), never by client callers,
 * regular users, or agents through generic entity saves or deletes.
 *
 * One other write to an inbound row is allowed: erasure of the sender's personal data
 * (`CommsActivityWorker.EraseEndpointPII`, as the System user inside
 * `RunWithTrustedCommsErasure`), and only when the save does nothing but null personal-data
 * columns of an existing row.
 */

/** Error code returned when an active AI agent attempts to read an inbound MJ: Communication Logs row directly. */
export const AGENT_INBOUND_COMMLOG_READ_BLOCKED = 'AGENT_INBOUND_COMMLOG_READ_BLOCKED';

function isReceivingDirectionValue(value: unknown): boolean {
    return typeof value === 'string' && value.trim().toLowerCase() === 'receiving';
}

function extractDirectionFromRow(row: unknown): unknown {
    if (!row || typeof row !== 'object') return undefined;
    const rec = row as Record<string, unknown>;
    if ('Direction' in rec) return rec['Direction'];
    if (typeof (row as { Get?: (k: string) => unknown }).Get === 'function') {
        return (row as { Get: (k: string) => unknown }).Get('Direction');
    }
    return undefined;
}

const CommLogAgentReadPreRunViewHook: PreRunViewHook = async (params, contextUser, provider) => {
    const frame = AgentExecutionContext.Instance.GetCurrent();
    if (!frame) return params;
    if (WellKnownUserSource.Instance.IsSystemUser(contextUser ?? frame.ContextUser ?? null)) {
        return params;
    }
    const entityName = (params.EntityName ?? '').trim().toLowerCase();
    if (entityName !== 'mj: communication logs') {
        return params;
    }
    // Block agents from querying raw inbound CommunicationLog rows (protects untrusted email/SMS prose)
    return AttachServerSecurityPredicate(params, "(Direction IS NULL OR Direction <> 'Receiving')");
};

const CommLogAgentReadPostRunViewHook: PostRunViewHook = async (params, results, contextUser) => {
    const frame = AgentExecutionContext.Instance.GetCurrent();
    if (!frame) return results;
    if (WellKnownUserSource.Instance.IsSystemUser(contextUser ?? frame.ContextUser ?? null)) {
        return results;
    }
    const entityName = (params.EntityName ?? '').trim().toLowerCase();
    if (entityName !== 'mj: communication logs') {
        return results;
    }
    if (!results?.Success || !Array.isArray(results.Results) || results.Results.length === 0) {
        return results;
    }
    const filtered = results.Results.filter((row) => !isReceivingDirectionValue(extractDirectionFromRow(row)));
    if (filtered.length === results.Results.length) {
        return results;
    }
    return {
        ...results,
        Results: filtered,
        RowCount: filtered.length,
        TotalRowCount: Math.min(results.TotalRowCount ?? filtered.length, filtered.length),
    };
};

/**
 * Registers the entity-layer agent read guard on `MJ: Communication Logs` so active AI agents
 * cannot read raw inbound (`Direction = 'Receiving'`) communication log bodies via `Run View`,
 * `Get Record`, or direct `Load`. Safe to call repeatedly (idempotent).
 */
export function RegisterCommunicationLogAgentReadGuard(): void {
    RegisterPostRunViewProtectedEntity('MJ: Communication Logs');
    RegisterEntitySingleRecordReadChecker(
        'MJ: Communication Logs',
        async (_provider, contextUser, _entityName, record) => {
            const frame = AgentExecutionContext.Instance.GetCurrent();
            if (!frame) return true;
            if (WellKnownUserSource.Instance.IsSystemUser(contextUser ?? frame.ContextUser ?? null)) {
                return true;
            }
            return !isReceivingDirectionValue(extractDirectionFromRow(record));
        }
    );
    const preHooks = GetDataHooks<PreRunViewHook>('PreRunView');
    if (!preHooks.includes(CommLogAgentReadPreRunViewHook)) {
        RegisterDataHook('PreRunView', CommLogAgentReadPreRunViewHook);
    }
    const postHooks = GetDataHooks<PostRunViewHook>('PostRunView');
    if (!postHooks.includes(CommLogAgentReadPostRunViewHook)) {
        RegisterDataHook('PostRunView', CommLogAgentReadPostRunViewHook);
    }
}

RegisterCommunicationLogAgentReadGuard();

@RegisterClass(BaseEntity, 'MJ: Communication Logs')
export class MJCommunicationLogEntityServer extends MJCommunicationLogEntity {
    public override async InnerLoad(CompositeKey: CompositeKey, EntityRelationshipsToLoad?: string[]): Promise<boolean> {
        const loaded = await super.InnerLoad(CompositeKey, EntityRelationshipsToLoad);
        if (!loaded) return false;
        const frame = AgentExecutionContext.Instance.GetCurrent();
        if (
            frame &&
            !WellKnownUserSource.Instance.IsSystemUser(this.ContextCurrentUser ?? frame.ContextUser ?? null) &&
            this.isReceivingDirection(this.Direction)
        ) {
            for (const f of this.Fields) {
                f.Value = null;
            }
            throw new Error(
                `[${AGENT_INBOUND_COMMLOG_READ_BLOCKED}] AI agents cannot directly load inbound MJ: Communication Logs rows (Direction='Receiving').`
            );
        }
        return true;
    }

    public override async Save(options?: EntitySaveOptions): Promise<boolean> {
        if (!options?.ReplayOnly) {
            const refusal = this.evaluateInboundWriteRefusal();
            if (refusal) {
                this.recordOperationDenied(this.IsSaved ? 'update' : 'create', refusal);
                return false;
            }
        }
        return super.Save(options);
    }

    public override async Delete(options?: EntityDeleteOptions): Promise<boolean> {
        if (!options?.ReplayOnly) {
            const refusal = this.evaluateInboundDeleteRefusal();
            if (refusal) {
                this.recordOperationDenied('delete', refusal);
                return false;
            }
        }
        return super.Delete(options);
    }

    private evaluateInboundWriteRefusal(): string | null {
        const provider = asMetadataProvider(this.ProviderToUse) ?? Metadata.Provider;
        const contextUser = this.ContextCurrentUser ?? provider?.CurrentUser ?? null;
        const isSystem = WellKnownUserSource.Instance.IsSystemUser(contextUser);
        const isClientCrud = ServerOperationScopeManager.Instance.IsInDirectClientCrud();
        const isTrustedIngress = IsTrustedInboundCommsIngressActive(this);

        const priorDirection = this.readPriorDirection();
        const touchesReceiving =
            this.isReceivingDirection(this.Direction) || this.isReceivingDirection(priorDirection);

        if (touchesReceiving) {
            const isTrustedWrite = isTrustedIngress || this.isErasureScrub();
            if (!isSystem || isClientCrud || !isTrustedWrite) {
                return `[${INBOUND_LOG_FORGERY_REFUSED}] Inbound MJ: Communication Logs rows (Direction='Receiving') can only be written by the verified server inbound ingress pipeline.`;
            }
            return null;
        }

        // Even on non-Receiving rows, forbid smuggling reserved ingress-attestation keys into ComplianceDecision.
        if (
            (!isSystem || isClientCrud || !isTrustedIngress) &&
            ContainsReservedIngressAttestation(this.ComplianceDecision)
        ) {
            return `[${INBOUND_LOG_FORGERY_REFUSED}] Reserved inbound ingress attestation fields in ComplianceDecision can only be stamped by the verified server inbound ingress pipeline.`;
        }

        return null;
    }

    private evaluateInboundDeleteRefusal(): string | null {
        const provider = asMetadataProvider(this.ProviderToUse) ?? Metadata.Provider;
        const contextUser = this.ContextCurrentUser ?? provider?.CurrentUser ?? null;
        const isSystem = WellKnownUserSource.Instance.IsSystemUser(contextUser);
        const isClientCrud = ServerOperationScopeManager.Instance.IsInDirectClientCrud();

        const priorDirection = this.readPriorDirection();
        const touchesReceiving =
            this.isReceivingDirection(this.Direction) || this.isReceivingDirection(priorDirection);

        if (touchesReceiving && (!isSystem || isClientCrud)) {
            return `[${INBOUND_LOG_FORGERY_REFUSED}] Inbound MJ: Communication Logs rows (Direction='Receiving') cannot be deleted by non-System or client callers.`;
        }

        return null;
    }

    /**
     * True when this save is erasure scrubbing this exact row: inside the erasure scope, on a row
     * that already exists, changing nothing but personal-data columns, each to null. Anything
     * else inside the scope (a new row, another column, a value written) is not a scrub.
     */
    private isErasureScrub(): boolean {
        if (!IsTrustedCommsErasureActive(this) || !this.IsSaved) {
            return false;
        }
        const erasable: ReadonlyArray<string> = ERASABLE_LOG_COLUMNS;
        return this.Fields.filter((field) => field.Dirty).every(
            (field) => erasable.includes(field.Name) && field.Value === null
        );
    }

    private isReceivingDirection(direction: string | null | undefined): boolean {
        return typeof direction === 'string' && direction.trim().toLowerCase() === 'receiving';
    }

    private readPriorDirection(): string | null {
        if (!this.IsSaved || typeof this.GetFieldByName !== 'function') {
            return null;
        }
        const oldVal = this.GetFieldByName('Direction')?.OldValue;
        return typeof oldVal === 'string' ? oldVal : null;
    }

    private recordOperationDenied(type: 'create' | 'update' | 'delete', message: string): void {
        const entry = new BaseEntityResult();
        entry.Success = false;
        entry.Type = type;
        entry.Message = message;
        entry.StartedAt = new Date();
        entry.EndedAt = new Date();
        this.RegisterResultHistoryEntry(entry);
    }
}
