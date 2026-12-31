import type { AutoDocExportFile } from '../types.js';
import type { PIIColumnFinding, PIISecurityAdvisorState } from './types.js';

function markdownCell(value: string): string {
  return value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/[\r\n]+/g, ' ').replace(/[\\|`*[\]]/g, '\\$&');
}

function markdownRow(finding: PIIColumnFinding): string {
  const cells = [
    finding.SchemaName, finding.TableName, finding.ColumnName,
    finding.DetectedTypes.join(', '), finding.ComplianceTags.join(', '),
    String(finding.HitCount), String(finding.SampleCount), finding.HitRate.toFixed(3),
    String(finding.NamePrior), finding.Confidence.toFixed(3), finding.Recommendations ? 'Proposed' : 'Review'
  ];
  return '| ' + cells.map(markdownCell).join(' | ') + ' |';
}

/** Reports are derived exclusively from this plugin's saved aggregates. */
export function BuildComplianceReport(data?: PIISecurityAdvisorState): AutoDocExportFile[] {
  if (!data) return [];
  const markdown = [
    '# PII compliance inventory',
    '',
    `Profile **${data.Profile}** · Up to ${data.SampleRowsPerColumn} rows per column · ${data.AnalyzedAt}`,
    '',
    `${data.ColumnsAnalyzed} column${data.ColumnsAnalyzed === 1 ? '' : 's'} analyzed, ` +
      `${data.ColumnsFailed} failed, ${data.ColumnsDegraded} used fallback detection.`,
    '',
    'Tags identify possible review obligations. A sample cannot establish compliance or rule out sensitive data.',
    `The inventory includes hit rates of at least ${data.MinHitRate}. Confidence equals hit rate × name prior.`,
    `Metadata proposals require confidence of at least ${data.MinConfidence}. Review keys and protected fields manually.`,
    '',
    '| Schema | Table | Column | Types | Tags | Hits | Samples | Hit rate | Name prior | Confidence | Metadata |',
    '| --- | --- | --- | --- | --- | ---: | ---: | ---: | ---: | ---: | --- |',
    ...data.Findings.map(markdownRow),
    ''
  ].join('\n');
  return [
    { FileName: 'pii-compliance-report.md', Content: markdown },
    { FileName: 'pii-compliance-report.json', Content: JSON.stringify(data, null, 2) + '\n' }
  ];
}

// Match the shipped MJ meeting permissions. No Access grants nothing and lets an
// explicitly authorized role (including System) continue to grant access.
function permissionPatch(role: string) {
  const roleLookup = `@lookup:MJ: Roles.Name=${role}`;
  const access = role === 'System' ? 'Allow' : 'No Access';
  return {
    fields: {
      EntityFieldID: '@parent:ID', RoleID: roleLookup,
      ReadAccess: access, UpdateAccess: access, CreateAccess: access
    },
    primaryKey: { ID: `@lookup:MJ: Entity Field Permissions.EntityFieldID=@parent:ID&RoleID=${roleLookup}?create` }
  };
}

function fieldPatch(column: string) {
  return {
    fields: {
      Encrypt: true, AllowDecryptInAPI: false, SendEncryptedValue: false,
      EncryptionKeyID: '@lookup:MJ: Encryption Keys.Name=Base Encryption Key'
    },
    primaryKey: { ID: `@lookup:MJ: Entity Fields.EntityID=@parent:ID&Name=${column}` },
    relatedEntities: {
      'MJ: Entity Field Permissions': ['System', 'UI', 'Developer', 'Integration'].map(permissionPatch)
    }
  };
}

function entityPatch(lookup: string, columns: string[]) {
  return {
    _comments: [
      'Review the entity match, available ciphertext storage, existing encryption key and all custom role grants before sync.',
      'After sync, use Enable Field Encryption with each EntityFieldID to encrypt existing values.'
    ],
    fields: { EnableFieldLevelSecurity: true },
    primaryKey: { ID: lookup },
    relatedEntities: { 'MJ: Entity Fields': columns.map(fieldPatch) }
  };
}

/** A dot-prefixed patch for metadata/entities. No updates are applied by DBAutoDoc. */
export function BuildSecurityMetadata(data?: PIISecurityAdvisorState): AutoDocExportFile[] {
  if (!data) return [];
  const groups = new Map<string, string[]>();
  for (const finding of data.Findings) {
    if (!finding.Recommendations || finding.Confidence < data.MinConfidence) continue;
    const lookup = `@lookup:MJ: Entities.SchemaName=${finding.SchemaName}&BaseTable=${finding.TableName}`;
    const columns = groups.get(lookup) ?? [];
    columns.push(finding.ColumnName);
    groups.set(lookup, columns);
  }
  const patches = Array.from(groups, ([lookup, columns]) => entityPatch(lookup, columns));
  return [{ FileName: '.mj-security-metadata.json', Content: JSON.stringify(patches, null, 2) + '\n' }];
}
