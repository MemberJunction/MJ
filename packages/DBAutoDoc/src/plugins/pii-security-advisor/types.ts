import type { PIIEntityType, PIIPolicyProfile } from '@memberjunction/pii-protection';

/** Options for the opt-in post-run scan. Both thresholds are fractions in [0, 1]. */
export type PIISecurityAdvisorConfig = {
  /** Maximum rows read per column. Defaults to 100. */
  SampleRowsPerColumn?: number;
  /** Detection policy passed to the local PII engine. Defaults to StructuredPII. */
  Profile?: PIIPolicyProfile;
  /** Minimum confidence for a proposed metadata change. */
  MinConfidence?: number;
  /** Minimum fraction of nonblank values with at least one hit for inclusion in the inventory. */
  MinHitRate?: number;
  /** Optional limit applied after selecting text columns in introspection order. */
  MaxColumnsPerTable?: number;
  ExcludeSchemas?: string[];
  /** Exclude a table in every schema or specify schema.table. */
  ExcludeTables?: string[];
};

/** Review categories indicate potential relevance, not a compliance determination. */
export type PIIComplianceTag = 'HIPAA' | 'PCI_DSS' | 'GDPR';

/** The only evidence retained for a column is aggregate. No examples, spans or descriptions. */
export interface PIIColumnFinding {
  SchemaName: string;
  TableName: string;
  ColumnName: string;
  DetectedTypes: PIIEntityType[];
  /** Rows with at least one detection, regardless of span count. */
  HitCount: number;
  SampleCount: number;
  HitRate: number;
  NamePrior: number;
  /** HitRate multiplied by NamePrior. */
  Confidence: number;
  ComplianceTags: PIIComplianceTag[];
  /** Omitted for inventory-only findings and fields requiring manual review. */
  Recommendations?: {
    Encrypt: true;
    AllowDecryptInAPI: false;
    EnableFieldLevelSecurity: true;
  };
}

/** Stored in state.plugins.PIISecurityAdvisor.Data. */
export interface PIISecurityAdvisorState {
  AnalyzedAt: string;
  Profile: PIIPolicyProfile;
  MinConfidence: number;
  MinHitRate: number;
  SampleRowsPerColumn: number;
  ColumnsAnalyzed: number;
  ColumnsFailed: number;
  ColumnsDegraded: number;
  Findings: PIIColumnFinding[];
}
