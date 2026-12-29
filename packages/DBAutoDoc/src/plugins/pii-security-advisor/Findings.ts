import { CREDENTIAL_ENTITY_TYPES } from '@memberjunction/pii-protection';
import type { IPIIRecognizer, PIIDetectResult, PIIEntityType } from '@memberjunction/pii-protection';
import type { ColumnDefinition } from '../../types/state.js';
import type { PIIColumnFinding, PIIComplianceTag, PIISecurityAdvisorState } from './types.js';

const healthIdentifiers = new Set<PIIEntityType>([
  'US_SSN', 'US_NPI', 'EMAIL_ADDRESS', 'PHONE_NUMBER', 'IP_ADDRESS', 'US_DRIVER_LICENSE',
  'PERSON', 'LOCATION', 'DATE_TIME', 'MEDICAL_CONDITION', 'MEDICAL_MEDICATION', 'US_MBI', 'HEALTH_PLAN_ID', 'MRN'
]);
const credentials = new Set<PIIEntityType>(CREDENTIAL_ENTITY_TYPES);

function complianceTags(types: PIIEntityType[]): PIIComplianceTag[] {
  const tags: PIIComplianceTag[] = [];
  if (types.some(type => healthIdentifiers.has(type))) tags.push('HIPAA');
  if (types.includes('CREDIT_CARD')) tags.push('PCI_DSS');
  if (types.some(type => !credentials.has(type) && type !== 'ORGANIZATION')) tags.push('GDPR');
  return tags;
}

function namePrior(name: string, types: PIIEntityType[], recognizers: readonly IPIIRecognizer[]): number {
  // Match whole words, including camelCase and snake_case, to avoid matches like "pan" in "Company".
  const words = name.replace(/([a-z])([A-Z])/g, '$1 $2').replace(/([A-Z])([A-Z][a-z])/g, '$1 $2')
    .toLowerCase().replace(/[^a-z0-9]+/g, ' ');
  const matches = recognizers.some(recognizer => types.includes(recognizer.EntityType) &&
    recognizer.PositiveContextWords.some(term => ` ${words} `.includes(` ${term} `)));
  // An unrelated name discounts the rate by one quarter to keep generic text below the default patch threshold.
  return matches ? 1 : 0.75;
}

// Without MJ metadata, keep keys and known security infrastructure in the inventory for manual review.
const securityTables = new Set(['entity', 'entityfield', 'entitypermission', 'entityfieldpermission', 'role', 'user', 'userrole']);

function canPropose(schema: string, table: string, column: ColumnDefinition): boolean {
  if (column.isPrimaryKey || column.isCatalogPrimaryKey || column.isForeignKey || column.isCatalogForeignKey) return false;
  if (/^__mj_/i.test(column.name)) return false;
  if (schema.toLowerCase() === '__mj' && securityTables.has(table.toLowerCase())) return false;
  // @lookup has no quoting mechanism for criteria delimiters, nested references or null sentinels.
  return [schema, table, column.name].every(name =>
    name.length > 0 && name === name.trim() && !/^@|[&?\r\n]|^null$/i.test(name)
  );
}

/** Reduce one column's batch to aggregate evidence and a possible metadata recommendation. */
export function ClassifyColumn(
  schema: string, table: string, column: ColumnDefinition, results: PIIDetectResult[],
  recognizers: readonly IPIIRecognizer[], options: Pick<PIISecurityAdvisorState, 'MinConfidence' | 'MinHitRate'>
): PIIColumnFinding | undefined {
  const hits = results.filter(result => result.HasPII);
  if (hits.length === 0) return undefined;
  const hitRate = hits.length / results.length;
  if (hitRate < options.MinHitRate) return undefined;
  const types = [...new Set(hits.flatMap(result => result.Spans.map(span => span.EntityType)))].sort();
  const prior = namePrior(column.name, types, recognizers);
  const confidence = hitRate * prior;
  const finding: PIIColumnFinding = {
    SchemaName: schema, TableName: table, ColumnName: column.name, DetectedTypes: types,
    HitCount: hits.length, SampleCount: results.length, HitRate: hitRate,
    NamePrior: prior, Confidence: confidence, ComplianceTags: complianceTags(types)
  };
  if (confidence >= options.MinConfidence && canPropose(schema, table, column)) {
    finding.Recommendations = { Encrypt: true, AllowDecryptInAPI: false, EnableFieldLevelSecurity: true };
  }
  return finding;
}
