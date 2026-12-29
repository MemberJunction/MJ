import {
    BaseEntity,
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
@RegisterClass(BaseEntity, 'MJ: Communication Logs')
export class MJCommunicationLogEntityServer extends MJCommunicationLogEntity {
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
