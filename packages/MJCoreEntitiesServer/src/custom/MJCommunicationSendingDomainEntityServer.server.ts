import { BaseEntity, EntitySaveOptions } from '@memberjunction/core';
import { MJCommunicationSendingDomainEntity } from '@memberjunction/core-entities';
import { RegisterClass } from '@memberjunction/global';

/**
 * The columns that say which domain was verified, with which provider and account. A `Verified`
 * status is a statement about exactly this combination, so it cannot outlive a change to any of them.
 */
const IDENTITY_FIELD_NAMES = ['Domain', 'CommunicationProviderID', 'CredentialID', 'ProviderDomainID'] as const satisfies ReadonlyArray<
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
 * is `Verified`. So when a saved row's domain name, provider, credential or provider domain ID
 * changes, the earlier verification no longer describes the row: this class puts it back to
 * `Pending`, clears `VerifiedAt` and marks its DNS records as not validated, whatever the caller
 * set. `Verified` is then reached again only through `Communications.VerifySendingDomain`.
 *
 * A `Revoked` row stays `Revoked`: editing it must not bring it back into use.
 */
@RegisterClass(BaseEntity, 'MJ: Communication Sending Domains')
export class MJCommunicationSendingDomainEntityServer extends MJCommunicationSendingDomainEntity {
    public override async Save(options?: EntitySaveOptions): Promise<boolean> {
        if (this.IsSaved && this.Status !== 'Revoked' && this.identityChanged()) {
            this.Status = 'Pending';
            this.VerifiedAt = null;
            this.DNSRecords = ClearDnsRecordValidation(this.DNSRecords);
        }
        return super.Save(options);
    }

    /** A field that cannot be looked up counts as changed, so the check fails closed. */
    private identityChanged(): boolean {
        return IDENTITY_FIELD_NAMES.some((name) => this.GetFieldByName(name)?.Dirty ?? true);
    }
}

export function LoadMJCommunicationSendingDomainEntityServer(): void {
    // Ensures bundler retains @RegisterClass side effect for MJCommunicationSendingDomainEntityServer.
}
