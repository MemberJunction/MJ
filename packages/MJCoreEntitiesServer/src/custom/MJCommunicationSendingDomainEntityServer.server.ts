import { BaseEntity, BaseEntityResult, EntitySaveOptions } from '@memberjunction/core';
import { GetTrustedSendingDomainTransition, TrustedSendingDomainTransition } from '@memberjunction/communication-engine';
import { MJCommunicationSendingDomainEntity } from '@memberjunction/core-entities';
import { RegisterClass } from '@memberjunction/global';

/**
 * The columns that say which domain was verified, with which provider and account. A `Verified`
 * status is a statement about exactly this combination, so it cannot outlive a change to any of them.
 */
const IDENTITY_FIELD_NAMES = ['Domain', 'CommunicationProviderID', 'CredentialID', 'ProviderDomainID'] as const satisfies ReadonlyArray<
    keyof MJCommunicationSendingDomainEntity
>;

/**
 * The columns a provider-side registration belongs to. A provider domain ID was issued for exactly
 * this domain name, provider and account.
 */
const REGISTRATION_SCOPE_FIELD_NAMES = ['Domain', 'CommunicationProviderID', 'CredentialID'] as const satisfies ReadonlyArray<
    keyof MJCommunicationSendingDomainEntity
>;

/** One stored DNS record, as far as this file needs to know it: an object with a `Validated` flag. */
type StoredDnsRecord = { Validated?: boolean } & Record<string, string | number | boolean | null | undefined>;

function isStoredDnsRecordList(value: unknown): value is StoredDnsRecord[] {
    return Array.isArray(value) && value.every((item) => typeof item === 'object' && item !== null && !Array.isArray(item));
}

/**
 * Returns the `DNSRecords` JSON with every record marked as not validated. A value that is not a
 * JSON array of records is returned unchanged: there is no validation in it to clear.
 */
export function ClearDnsRecordValidation(dnsRecordsJSON: string | null): string | null {
    if (!dnsRecordsJSON?.trim()) {
        return dnsRecordsJSON;
    }
    let parsed: unknown;
    try {
        parsed = JSON.parse(dnsRecordsJSON);
    } catch {
        return dnsRecordsJSON;
    }
    if (!isStoredDnsRecordList(parsed)) {
        return dnsRecordsJSON;
    }
    return JSON.stringify(parsed.map((record) => ({ ...record, Validated: false })));
}

/**
 * Server-side subclass for `MJ: Communication Sending Domains`.
 *
 * The send pipeline accepts a sender's domain when a row with that domain, provider and credential
 * is `Verified`, and `Revoked` is how an admin stops sends from a domain. This class keeps both
 * statuses meaning what they say, whoever saves the row:
 *
 * - **`Verified` is set only by a verification.** A save that creates a row as `Verified`, or
 *   changes a row to it, is refused unless it runs inside the verify scope
 *   (`Communications.VerifySendingDomain`).
 * - **A verification does not outlive what it checked.** When a saved row's domain name, provider,
 *   credential, provider domain ID or DNS records change, the row goes back to `Pending`, with
 *   `VerifiedAt` cleared and its DNS records marked as not validated. When the name, provider or
 *   credential changes, a provider domain ID the save did not itself supply is cleared too: it
 *   names the registration of the old combination.
 * - **`Revoked` is terminal.** A save that changes a `Revoked` row is refused. The one way back
 *   is the reinstate scope (`Communications.ReinstateSendingDomain`), which moves the row to
 *   `Pending`, so it sends again only after a fresh verification.
 */
@RegisterClass(BaseEntity, 'MJ: Communication Sending Domains')
export class MJCommunicationSendingDomainEntityServer extends MJCommunicationSendingDomainEntity {
    public override async Save(options?: EntitySaveOptions): Promise<boolean> {
        if (options?.ReplayOnly) {
            return super.Save(options);
        }
        const transition = GetTrustedSendingDomainTransition(this);
        const refusal = this.describeRefusal(transition);
        if (refusal) {
            this.recordOperationDenied(refusal);
            return false;
        }
        if (transition === undefined && this.verificationIsStale()) {
            this.resetVerification();
        }
        return super.Save(options);
    }

    /** Why this save is refused, or `null` when it may go ahead. */
    private describeRefusal(transition: TrustedSendingDomainTransition | undefined): string | null {
        const priorStatus = this.priorStatus();
        if (priorStatus === 'Revoked') {
            return this.describeRevokedRefusal(transition);
        }
        if (this.Status === 'Verified' && priorStatus !== 'Verified' && transition !== 'Verify') {
            return `Sending domain '${this.Domain}' cannot be saved as Verified. Run Verify DNS: a domain becomes Verified only when its verification succeeds.`;
        }
        return null;
    }

    private describeRevokedRefusal(transition: TrustedSendingDomainTransition | undefined): string | null {
        if (transition === 'Reinstate') {
            return this.Status === 'Pending'
                ? null
                : `Sending domain '${this.Domain}' can only be reinstated as Pending; it becomes Verified again through Verify DNS.`;
        }
        if (!this.Dirty) {
            return null;
        }
        return `Sending domain '${this.Domain}' is revoked and cannot be changed. Use Reinstate to bring it back into use.`;
    }

    /**
     * The status the row has in the database, or `null` for a new row. A saved row whose stored
     * status cannot be read counts as `Revoked`, so the check fails closed.
     */
    private priorStatus(): MJCommunicationSendingDomainEntity['Status'] | null {
        if (!this.IsSaved) {
            return null;
        }
        const field = this.GetFieldByName('Status');
        if (!field) {
            return 'Revoked';
        }
        return field.Dirty ? (field.OldValue as MJCommunicationSendingDomainEntity['Status']) : this.Status;
    }

    /** True when an ordinary save changes something an earlier verification was a statement about. */
    private verificationIsStale(): boolean {
        if (!this.IsSaved || this.Status === 'Revoked') {
            return false;
        }
        return this.anyChanged(IDENTITY_FIELD_NAMES) || this.anyChanged(['DNSRecords']);
    }

    private resetVerification(): void {
        // A provider domain ID this save did not supply still names the old registration.
        if (this.anyChanged(REGISTRATION_SCOPE_FIELD_NAMES) && !this.anyChanged(['ProviderDomainID'])) {
            this.ProviderDomainID = null;
        }
        this.Status = 'Pending';
        this.VerifiedAt = null;
        this.DNSRecords = ClearDnsRecordValidation(this.DNSRecords);
    }

    /** A field that cannot be looked up counts as changed, so the check fails closed. */
    private anyChanged(names: ReadonlyArray<keyof MJCommunicationSendingDomainEntity & string>): boolean {
        return names.some((name) => this.GetFieldByName(name)?.Dirty ?? true);
    }

    private recordOperationDenied(message: string): void {
        const entry = new BaseEntityResult();
        entry.Success = false;
        entry.Type = this.IsSaved ? 'update' : 'create';
        entry.Message = message;
        entry.StartedAt = new Date();
        entry.EndedAt = new Date();
        this.RegisterResultHistoryEntry(entry);
    }
}

export function LoadMJCommunicationSendingDomainEntityServer(): void {
    // Ensures bundler retains @RegisterClass side effect for MJCommunicationSendingDomainEntityServer.
}
