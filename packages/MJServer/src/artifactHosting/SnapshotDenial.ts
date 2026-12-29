/** A completed authorization or lifecycle check proved the approval is no longer valid.
 * Unexpected provider, configuration and validation failures must remain retryable. */
export class SnapshotDenial extends Error {}
