/** Input for `RecordDigest.ResolveDisambiguation`. */
export interface RecordDigestResolveDisambiguationInput {
    /** RecordDigestID holding the ambiguous candidate. */
    RecordDigestID: string;
    /** Candidate identifier within PendingDisambiguationsJSON. */
    CandidateID: string;
    /** User disposition: confirm same person/entity or reject namesake. */
    Decision: 'ConfirmSame' | 'ConfirmDifferent';
    /** Optional rationale recorded with the resolution. */
    Notes?: string;
}
