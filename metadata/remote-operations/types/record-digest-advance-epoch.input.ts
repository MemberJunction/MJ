/** Input for `RecordDigest.AdvanceEpoch` — advances a revocation epoch generation fail-closed. */
export interface RecordDigestAdvanceEpochInput {
    /** Epoch scope kind (Global, Entity, Role, App, Source, Subject, Consent, License, Purpose). */
    ScopeKind: string;
    /** Scope key identifier (e.g. role ID, app name, subject key, or source key). */
    ScopeKey: string;
    /** Audit reason for advancing the revocation epoch. */
    Reason: string;
}
