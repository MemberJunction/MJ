/** RFC-4122 UUID pattern (case-insensitive). */
const RFC4122_UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Normalizes a single record key value: lowercases RFC-4122 UUIDs so SQL Server uppercase and
 * PostgreSQL lowercase GUIDs match, while preserving exact case for non-UUID keys (e.g. `'A'` vs `'a'`).
 */
export function NormalizeRecordKeyValue(value: string): string {
  const trimmed = value.trim();
  return RFC4122_UUID_REGEX.test(trimmed) ? trimmed.toLowerCase() : trimmed;
}

/**
 * Normalizes either a bare record ID or a `CompositeKey.ToConcatenatedString()` key
 * (`Field1|Val1||Field2|Val2`). Field names are normalized case-insensitively; RFC-4122 UUID
 * values are lowercased; non-UUID values preserve exact case so `'A'` never collides with `'a'`.
 */
export function NormalizeRecordKey(key: string): string {
  const trimmed = key.trim();
  if (!trimmed) {
    return '';
  }
  if (!trimmed.includes('|')) {
    return NormalizeRecordKeyValue(trimmed);
  }
  return trimmed
    .split('||')
    .map((segment) => {
      const sepIdx = segment.indexOf('|');
      if (sepIdx === -1) {
        return NormalizeRecordKeyValue(segment);
      }
      const fieldName = segment.slice(0, sepIdx).trim().toLowerCase();
      const fieldValue = NormalizeRecordKeyValue(segment.slice(sepIdx + 1));
      return `${fieldName}|${fieldValue}`;
    })
    .join('||');
}
