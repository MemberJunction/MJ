/** Output of `RecordDigest.GetCitation`. */
export interface RecordDigestGetCitationOutput {
    /** True when caller is authorized for the parent digest and citation. */
    Authorized: boolean;
    /** Reason when Authorized is false. */
    DenialReason?: string | null;
    /** Citation payload when authorized. */
    Citation?: {
        ID: string;
        RecordDigestID: string;
        ClaimNumber: number;
        Sequence: number;
        SourceKey: string;
        SourceKind: string;
        OwnerApp: string;
        SourceEntityID?: string | null;
        SourceRecordID?: string | null;
        SourceURI?: string | null;
        EvidenceLocator?: string | null;
        ClaimText: string;
        ExcerptText: string;
        SourceDate?: string | null;
        ObservedAt: string;
        IdentityStatus: string;
        ConfidenceScore: number;
        TrustTier: string;
        AccessRuleLabel?: string | null;
        ConflictDisposition?: string | null;
    } | null;
}
