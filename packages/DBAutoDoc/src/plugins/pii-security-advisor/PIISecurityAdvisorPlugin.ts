import { z } from 'zod';
import { RegisterClass } from '@memberjunction/global';
import { IsValidPIIPolicyProfile, PIIProtectionEngine } from '@memberjunction/pii-protection';
import type { BaseAutoDocDriver } from '../../drivers/BaseAutoDocDriver.js';
import { QualityDialectFor, type QualityDialect } from '../../quality/QualityProbeSQL.js';
import type { ColumnDefinition, DatabaseDocumentation } from '../../types/state.js';
import { BaseAutoDocPlugin } from '../BaseAutoDocPlugin.js';
import type { AutoDocExporter, AutoDocPluginContext } from '../types.js';
import { BuildComplianceReport, BuildSecurityMetadata } from './Exporters.js';
import { ClassifyColumn } from './Findings.js';
import type { PIISecurityAdvisorConfig, PIISecurityAdvisorState } from './types.js';

export const PII_SECURITY_ADVISOR_PLUGIN_NAME = 'PIISecurityAdvisor';

// A batch of 100 gives percentage-point resolution with a bounded read per column.
// Include even one hit per full batch in the inventory. Reserve patches for strong evidence.
const optionsSchema = z.object({
  SampleRowsPerColumn: z.number().int().safe().positive().default(100),
  Profile: z.string().refine(IsValidPIIPolicyProfile).default('StructuredPII'),
  MinConfidence: z.number().min(0).max(1).default(0.8),
  MinHitRate: z.number().min(0).max(1).default(0.01),
  MaxColumnsPerTable: z.number().int().safe().nonnegative().optional(),
  ExcludeSchemas: z.array(z.string().trim().min(1).toLowerCase()).default([]),
  ExcludeTables: z.array(z.string().trim().min(1).toLowerCase()).default([])
} satisfies Record<keyof PIISecurityAdvisorConfig, z.ZodType>);

type Options = z.infer<typeof optionsSchema>;
interface Target {
  schema: string;
  table: string;
  column: ColumnDefinition;
}

/** Local, opt-in read-only scan. Only one column's samples are held at a time. */
@RegisterClass(BaseAutoDocPlugin, PII_SECURITY_ADVISOR_PLUGIN_NAME)
export class PIISecurityAdvisorPlugin extends BaseAutoDocPlugin {
  public override async OnPostRun(context: AutoDocPluginContext): Promise<void> {
    // A failed retry must not leave the previous run's proposals available for export.
    delete BaseAutoDocPlugin.EnsureSection(context, PII_SECURITY_ADVISOR_PLUGIN_NAME).Data;
    if (!context.Driver) throw new Error('PII Security Advisor needs an open database connection');
    const parsed = optionsSchema.safeParse(context.Options);
    if (!parsed.success) {
      throw new Error('Invalid PII Security Advisor option: ' + parsed.error.issues[0].path.join('.'));
    }
    const options = parsed.data;
    const dialect = QualityDialectFor(context.Driver.GetProviderName());
    const engine = new PIIProtectionEngine();
    const data: PIISecurityAdvisorState = {
      AnalyzedAt: new Date().toISOString(),
      Profile: options.Profile, SampleRowsPerColumn: options.SampleRowsPerColumn,
      MinConfidence: options.MinConfidence, MinHitRate: options.MinHitRate,
      ColumnsAnalyzed: 0, ColumnsFailed: 0, ColumnsDegraded: 0, Findings: []
    };
    for (const target of targets(context.State, dialect, options)) {
      try {
        await analyzeColumn(context.Driver, dialect, target, engine, data);
      } catch {
        // Driver and detector errors can quote the value. Even hook errors are persisted.
        data.ColumnsFailed++;
      }
    }
    this.SetData(context, PII_SECURITY_ADVISOR_PLUGIN_NAME, data);
    context.Log(`PII Security Advisor scanned ${data.ColumnsAnalyzed} column${data.ColumnsAnalyzed === 1 ? '' : 's'}, ` +
      `${data.ColumnsFailed} failed, ${data.ColumnsDegraded} used fallback detection, ` +
      `${data.Findings.length} finding${data.Findings.length === 1 ? '' : 's'}.`);
  }

  public override GetExporters(): AutoDocExporter[] {
    return [
      {
        Format: 'pii-compliance-report',
        Description: 'Markdown and JSON inventories of detected PII by column',
        Generate: state => BuildComplianceReport(GetPIISecurityAdvisorData(state))
      },
      {
        Format: 'mj-security-metadata',
        Description: 'Reviewable MJ entity, encryption and field permission metadata',
        Generate: state => BuildSecurityMetadata(GetPIISecurityAdvisorData(state))
      }
    ];
  }
}

/** Fetch the saved aggregate inventory without accessing database rows. */
export function GetPIISecurityAdvisorData(state: DatabaseDocumentation): PIISecurityAdvisorState | undefined {
  return state.plugins?.[PII_SECURITY_ADVISOR_PLUGIN_NAME]?.Data as PIISecurityAdvisorState | undefined;
}

function* targets(state: DatabaseDocumentation, dialect: QualityDialect, options: Options): Generator<Target> {
  const schemas = new Set(options.ExcludeSchemas);
  const tables = new Set(options.ExcludeTables);
  for (const schema of state.schemas) {
    if (schemas.has(schema.name.toLowerCase())) continue;
    for (const table of schema.tables) {
      if (tables.has(table.name.toLowerCase()) || tables.has(`${schema.name}.${table.name}`.toLowerCase())) continue;
      let selected = 0;
      for (const column of table.columns) {
        if (selected === options.MaxColumnsPerTable) break;
        const family = dialect.TypeFamily(column.dataType);
        if (family !== 'text' && family !== 'fixedText' && family !== 'largeText') continue;
        selected++;
        yield { schema: schema.name, table: table.name, column };
      }
    }
  }
}

async function analyzeColumn(
  driver: BaseAutoDocDriver, dialect: QualityDialect, target: Target,
  engine: PIIProtectionEngine, data: PIISecurityAdvisorState
): Promise<void> {
  const { schema, table, column } = target;
  const values = await sampleValues(driver, dialect, target, data.SampleRowsPerColumn);
  if (values.length === 0) return;
  const results = await engine.DetectBatch(values, {
    Profile: data.Profile,
    ContextWords: [table, column.name, column.userDescription ?? column.description ?? ''],
    IncludeRawValue: false, IncludeTrace: false
  });
  const finding = ClassifyColumn(schema, table, column, results, engine.GetRecognizers(), data);
  if (finding) data.Findings.push(finding);
  if (results.some(result => result.Stage2Degraded)) data.ColumnsDegraded++;
  data.ColumnsAnalyzed++;
}

async function sampleValues(
  driver: BaseAutoDocDriver, dialect: QualityDialect, target: Target, limit: number
): Promise<string[]> {
  // The common driver API has no value parameters. The only literal is a validated positive
  // safe integer. All identifiers are individually delimited by the provider's own dialect.
  const column = dialect.Quote(target.column.name);
  const table = `${dialect.Quote(target.schema)}.${dialect.Quote(target.table)}`;
  const select = `${column} AS value FROM ${table} WHERE ${column} IS NOT NULL`;
  const sql = dialect.Provider === 'sqlserver' ? `SELECT TOP ${limit} ${select}` : `SELECT ${select} LIMIT ${limit}`;
  const response = await driver.executeQuery<{ value: string | null }>(sql);
  if (!response.success) throw new Error('Column sampling failed');
  return (response.data ?? []).slice(0, limit)
    .map(row => row.value)
    .filter((value): value is string => typeof value === 'string' && value.trim().length > 0);
}
