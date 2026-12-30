/**
 * @fileoverview Text that is equal for two metadata entries that name the same record by key.
 * Validation uses it to find conflicting entries, and push to find a later folder's entry for a record.
 * @module record-claim-key
 */
import { METADATA_KEYWORDS } from '../constants/metadata-keywords';
import type { RecordData } from './sync-engine';

const UUID_TEXT = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

/**
 * The comparison text of an entity's primary key as a metadata file writes it. Key fields are sorted, a
 * UUID matches in either case, and a lookup's flags (`?create`, `?allowDefer`) are left out: they say
 * what to do when the record is missing, not which record it is.
 */
export function RecordClaimKey(entityName: string, primaryKey: NonNullable<RecordData['primaryKey']>): string {
  const parts = Object.keys(primaryKey)
    .sort()
    .map((name) => [name, claimKeyValue(primaryKey[name])]);
  return `${entityName}:${JSON.stringify(parts)}`;
}

function claimKeyValue(value: unknown): unknown {
  if (typeof value !== 'string') {
    return value;
  }
  if (value.startsWith(METADATA_KEYWORDS.LOOKUP)) {
    // The first `?` starts the flags of the whole reference, nested lookups included (see lookup-reference)
    return value.split('?', 1)[0].trim();
  }
  return UUID_TEXT.test(value) ? value.toLowerCase() : value;
}
