/**
 * Fail-closed error thrown when `MetadataOverridePullProtector` cannot safely determine
 * whether a pulled field is overridden (missing `MJ: Metadata Overrides` metadata, failed
 * override lookup query, or corrupt root `StoredCoreValue`).
 *
 * Kept in its own dependency-free module so `RelatedEntityHandler` and `RecordProcessor`
 * can check `error instanceof MetadataOverridePullError` without pulling `@memberjunction/core-entities`.
 */
export class MetadataOverridePullError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'MetadataOverridePullError';
  }
}
