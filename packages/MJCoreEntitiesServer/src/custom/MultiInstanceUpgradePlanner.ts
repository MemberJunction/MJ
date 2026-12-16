import {
    DeriveInstanceCodeSlug,
    DeriveIntegrationSchemaName,
    INSTANCE_CODE_COLUMN_NAME,
    IsValidInstanceCode,
    TrimUnderscores,
} from '@memberjunction/core-entities';
import { GetDialect } from '@memberjunction/sql-dialect';

const SQL_IDENTIFIER_RE = /^[A-Za-z_][A-Za-z0-9_]*$/;
// Matches the InstanceCode slug validation limit in @memberjunction/core-entities (32 chars).
const INSTANCE_CODE_MAX_LENGTH = 32;
// Matches the DDLGenerator NVARCHAR(50) / VARCHAR(50) column width for __mj_integration_InstanceCode.
const INSTANCE_CODE_COLUMN_SQL_LENGTH = 50;
// Bounded disambiguation ceiling when auto-deriving unique slugs for duplicate connection names.
const MAX_SLUG_SUFFIX_ATTEMPTS = 1000;

export type UpgradeDatabasePlatform = 'sqlserver' | 'postgresql';

export interface LegacySharedConnectionInput {
    ID: string;
    Name: string;
    InstanceCode: string | null;
    StorageMode: string | null;
    IsActive?: boolean;
}

export interface LegacySharedTableInput {
    EntityID: string;
    EntityName: string;
    SchemaName: string;
    TableName: string;
    /** Natural primary key column names in EntityField.Sequence order (without __mj_integration_InstanceCode). */
    PrimaryKeyFields: string[];
    HasInstanceCodeColumn?: boolean;
}

export interface SharedUpgradePlanInput {
    IntegrationName: string;
    Platform: UpgradeDatabasePlatform;
    CoreSchema?: string;
    Connections: LegacySharedConnectionInput[];
    Tables: LegacySharedTableInput[];
    /** Optional explicit connection ID or Name -> target InstanceCode overrides. */
    ExplicitCodeMap?: Record<string, string>;
    /** Optional fallback InstanceCode for mirror-table rows with no CompanyIntegrationRecordMap match. */
    DefaultUnmappedInstanceCode?: string | null;
}

export interface PlannedConnectionAssignment {
    CompanyIntegrationID: string;
    ConnectionName: string;
    PreviousInstanceCode: string | null;
    AssignedInstanceCode: string;
    NeedsUpdate: boolean;
}

export interface SharedUpgradePlan {
    Valid: boolean;
    Errors: string[];
    Warnings: string[];
    SchemaName: string;
    Connections: PlannedConnectionAssignment[];
    TablesToUpgrade: LegacySharedTableInput[];
    SkippedAlreadyCompositeTables: string[];
    SQL: string;
}

interface AdditionalSchemaInfoEntry {
    TableName: string;
    PrimaryKey?: Array<{ FieldName: string; Description?: string }>;
    ForeignKeys?: Array<{
        FieldName: string;
        SchemaName: string;
        RelatedTable: string;
        RelatedField: string;
    }>;
    [key: string]: unknown;
}

type AdditionalSchemaInfoDoc = Record<string, AdditionalSchemaInfoEntry[]>;

function validateSqlIdentifier(name: string, label: string, errors: string[]): boolean {
    if (!name || !SQL_IDENTIFIER_RE.test(name)) {
        errors.push(`Invalid SQL identifier for ${label}: '${name}'.`);
        return false;
    }
    return true;
}

function resolveUniqueSlug(baseSlug: string, takenLower: Set<string>): string {
    if (!takenLower.has(baseSlug.toLowerCase())) {
        return baseSlug;
    }
    for (let i = 2; i < MAX_SLUG_SUFFIX_ATTEMPTS; i++) {
        const suffix = `_${i}`;
        const prefix = TrimUnderscores(baseSlug.slice(0, INSTANCE_CODE_MAX_LENGTH - suffix.length)) || 'conn';
        const candidate = `${prefix}${suffix}`;
        if (!takenLower.has(candidate.toLowerCase())) {
            return candidate;
        }
    }
    return baseSlug;
}

function lookupExplicitCode(
    conn: LegacySharedConnectionInput,
    explicitLower: Map<string, string>
): string | undefined {
    const byId = explicitLower.get(conn.ID.trim().toLowerCase());
    if (byId !== undefined) return byId;
    const byName = explicitLower.get((conn.Name ?? '').trim().toLowerCase());
    if (byName !== undefined) return byName;
    return undefined;
}

/**
 * Parses repeatable CLI `--map <id-or-name>=<code>` arguments into an explicit lookup map.
 */
export function ParseExplicitCodeMapEntries(entries: readonly string[]): {
    Valid: boolean;
    Map: Record<string, string>;
    Errors: string[];
} {
    const map: Record<string, string> = {};
    const errors: string[] = [];
    for (const raw of entries) {
        const eqIdx = raw.lastIndexOf('=');
        if (eqIdx <= 0 || eqIdx === raw.length - 1) {
            errors.push(`Invalid --map entry '${raw}': expected 'key=code' format.`);
            continue;
        }
        const key = raw.slice(0, eqIdx).trim();
        const code = raw.slice(eqIdx + 1).trim();
        if (!key || !code) {
            errors.push(`Invalid --map entry '${raw}': both key and code must be non-empty.`);
            continue;
        }
        map[key] = code;
    }
    return { Valid: errors.length === 0, Map: map, Errors: errors };
}

/**
 * Builds an idempotent SQL upgrade migration plan that converts legacy single-PK Shared mirror
 * tables and their NULL-code CompanyIntegration rows to composite `(natural_pk, __mj_integration_InstanceCode)`
 * isolation in place without requiring a full re-sync.
 */
export function BuildSharedMultiInstanceUpgradePlan(input: SharedUpgradePlanInput): SharedUpgradePlan {
    const errors: string[] = [];
    const warnings: string[] = [];
    const coreSchema = (input.CoreSchema ?? '__mj').trim() || '__mj';
    const schemaName = DeriveIntegrationSchemaName(input.IntegrationName, null, 'Shared');

    validateSqlIdentifier(coreSchema, 'core schema', errors);

    if (input.DefaultUnmappedInstanceCode != null && input.DefaultUnmappedInstanceCode.trim().length > 0) {
        if (!IsValidInstanceCode(input.DefaultUnmappedInstanceCode.trim())) {
            errors.push(
                `Invalid InstanceCode '${input.DefaultUnmappedInstanceCode}' for DefaultUnmappedInstanceCode.`
            );
        }
    }

    const sharedConnections = input.Connections.filter(
        c => (c.StorageMode ?? 'Shared').trim() === 'Shared'
    );
    if (sharedConnections.length === 0) {
        errors.push(`No Shared-mode connections found for integration '${input.IntegrationName}'.`);
    }

    const tablesToUpgrade: LegacySharedTableInput[] = [];
    const skippedAlreadyCompositeTables: string[] = [];
    for (const table of input.Tables) {
        validateSqlIdentifier(table.SchemaName, 'table schema', errors);
        validateSqlIdentifier(table.TableName, 'table name', errors);
        if (!table.PrimaryKeyFields || table.PrimaryKeyFields.length === 0) {
            errors.push(`Table ${table.SchemaName}.${table.TableName} has no PrimaryKeyFields defined.`);
            continue;
        }
        const alreadyComposite = table.PrimaryKeyFields.some(
            pk => pk.toLowerCase() === INSTANCE_CODE_COLUMN_NAME.toLowerCase()
        );
        if (alreadyComposite) {
            skippedAlreadyCompositeTables.push(`${table.SchemaName}.${table.TableName}`);
            continue;
        }
        for (const pk of table.PrimaryKeyFields) {
            validateSqlIdentifier(pk, `primary key column on ${table.SchemaName}.${table.TableName}`, errors);
        }
        tablesToUpgrade.push(table);
    }

    if (tablesToUpgrade.length === 0 && errors.length === 0) {
        warnings.push(
            `All discovered tables for '${input.IntegrationName}' already include ${INSTANCE_CODE_COLUMN_NAME} in their primary key.`
        );
    }

    const explicitLower = new Map<string, string>();
    for (const [k, v] of Object.entries(input.ExplicitCodeMap ?? {})) {
        explicitLower.set(k.trim().toLowerCase(), v.trim());
    }

    const takenCodes = new Set<string>();
    const assignments: PlannedConnectionAssignment[] = [];

    // Pass 1: reserve already-assigned InstanceCodes on existing Shared connections.
    for (const conn of sharedConnections) {
        const existingCode = conn.InstanceCode?.trim() || null;
        if (existingCode) {
            const lower = existingCode.toLowerCase();
            if (takenCodes.has(lower)) {
                errors.push(`Duplicate InstanceCode '${existingCode}' already exists on connection '${conn.Name}'.`);
            }
            takenCodes.add(lower);
            assignments.push({
                CompanyIntegrationID: conn.ID,
                ConnectionName: conn.Name,
                PreviousInstanceCode: existingCode,
                AssignedInstanceCode: existingCode,
                NeedsUpdate: false,
            });
        }
    }

    // Pass 2: assign InstanceCodes to legacy NULL-code connections (explicit override or unique slug).
    const orderedAssignments: PlannedConnectionAssignment[] = [];
    const preAssignedById = new Map(assignments.map(a => [a.CompanyIntegrationID.toLowerCase(), a] as const));
    for (const conn of sharedConnections) {
        const existing = preAssignedById.get(conn.ID.toLowerCase());
        if (existing) {
            orderedAssignments.push(existing);
            continue;
        }
        const explicit = lookupExplicitCode(conn, explicitLower);
        let assigned: string;
        if (explicit !== undefined) {
            if (!IsValidInstanceCode(explicit)) {
                errors.push(
                    `Invalid InstanceCode '${explicit}' for connection '${conn.Name}' (${conn.ID}). Must be 1-${INSTANCE_CODE_MAX_LENGTH} lowercase alphanumeric or single-underscore characters starting and ending with a letter or digit.`
                );
                continue;
            }
            if (takenCodes.has(explicit.toLowerCase())) {
                errors.push(
                    `Duplicate InstanceCode '${explicit}' assigned to connection '${conn.Name}' (${conn.ID}).`
                );
                continue;
            }
            assigned = explicit;
        } else {
            const baseSlug = DeriveInstanceCodeSlug(conn.Name);
            assigned = resolveUniqueSlug(baseSlug, takenCodes);
        }
        takenCodes.add(assigned.toLowerCase());
        orderedAssignments.push({
            CompanyIntegrationID: conn.ID,
            ConnectionName: conn.Name,
            PreviousInstanceCode: null,
            AssignedInstanceCode: assigned,
            NeedsUpdate: true,
        });
    }

    if (errors.length > 0) {
        return {
            Valid: false,
            Errors: errors,
            Warnings: warnings,
            SchemaName: schemaName,
            Connections: orderedAssignments,
            TablesToUpgrade: tablesToUpgrade,
            SkippedAlreadyCompositeTables: skippedAlreadyCompositeTables,
            SQL: '',
        };
    }

    const sql = renderUpgradeSQL(
        input.IntegrationName,
        input.Platform,
        coreSchema,
        orderedAssignments,
        tablesToUpgrade,
        input.DefaultUnmappedInstanceCode?.trim() || null
    );

    return {
        Valid: true,
        Errors: [],
        Warnings: warnings,
        SchemaName: schemaName,
        Connections: orderedAssignments,
        TablesToUpgrade: tablesToUpgrade,
        SkippedAlreadyCompositeTables: skippedAlreadyCompositeTables,
        SQL: sql,
    };
}

function renderUpgradeSQL(
    integrationName: string,
    platform: UpgradeDatabasePlatform,
    coreSchema: string,
    connections: PlannedConnectionAssignment[],
    tables: LegacySharedTableInput[],
    defaultUnmappedCode: string | null
): string {
    const d = GetDialect(platform);
    const isSqlServer = platform === 'sqlserver';
    const batchSep = d.BatchSeparator();
    const qInstCol = d.QuoteIdentifier(INSTANCE_CODE_COLUMN_NAME);
    const qRecordMap = d.QuoteSchema(coreSchema, 'CompanyIntegrationRecordMap');
    const qCompanyIntegration = d.QuoteSchema(coreSchema, 'CompanyIntegration');
    const concatOp = d.ConcatOperator();
    const pipeLit = d.QuoteStringLiteral('|');
    const lines: string[] = [];

    const safeName = integrationName.replace(/[\r\n]+/g, ' ');
    lines.push('-- ============================================================================');
    lines.push(`-- Multi-Instance Shared Table In-Place Upgrade: ${safeName}`);
    lines.push(`-- Platform: ${platform}`);
    lines.push('-- Idempotent: safe to re-run. Apply this script, update additionalSchemaInfo.json,');
    lines.push('-- and run `mj codegen` to register composite primary keys and regenerate views.');
    lines.push('-- ============================================================================');
    lines.push('');

    // Phase 1: Ensure __mj_integration_InstanceCode column exists on every target table.
    if (tables.length > 0) {
        lines.push('-- Phase 1: Ensure __mj_integration_InstanceCode column exists on target tables');
        for (const table of tables) {
            const qTable = d.QuoteSchema(table.SchemaName, table.TableName);
            if (isSqlServer) {
                lines.push(
                    `IF COL_LENGTH(N'${qTable}', N'${INSTANCE_CODE_COLUMN_NAME}') IS NULL\n` +
                    `    ALTER TABLE ${qTable} ADD ${qInstCol} NVARCHAR(${INSTANCE_CODE_COLUMN_SQL_LENGTH}) NULL;`
                );
            } else {
                lines.push(
                    `ALTER TABLE ${qTable} ADD COLUMN IF NOT EXISTS ${qInstCol} VARCHAR(${INSTANCE_CODE_COLUMN_SQL_LENGTH}) NULL;`
                );
            }
        }
        if (batchSep) {
            lines.push(batchSep);
        }
        lines.push('');
    }

    // Phase 2: Backfill __mj_integration_InstanceCode from CompanyIntegrationRecordMap.
    if (tables.length > 0 && connections.length > 0) {
        lines.push('-- Phase 2: Backfill __mj_integration_InstanceCode per connection from CompanyIntegrationRecordMap');
        for (const table of tables) {
            const qTable = d.QuoteSchema(table.SchemaName, table.TableName);
            const keyExpr = table.PrimaryKeyFields
                .map(pk => d.CastToText(`t.${d.QuoteIdentifier(pk)}`))
                .join(` ${concatOp} ${pipeLit} ${concatOp} `);
            const qEntityID = d.QuoteStringLiteral(table.EntityID);

            for (const conn of connections) {
                const qCode = d.QuoteStringLiteral(conn.AssignedInstanceCode);
                const qCiID = d.QuoteStringLiteral(conn.CompanyIntegrationID);
                if (isSqlServer) {
                    lines.push(
                        `UPDATE t\n` +
                        `SET t.${qInstCol} = ${qCode}\n` +
                        `FROM ${qTable} AS t\n` +
                        `INNER JOIN ${qRecordMap} AS rm\n` +
                        `    ON rm.${d.QuoteIdentifier('EntityID')} = ${qEntityID}\n` +
                        `   AND rm.${d.QuoteIdentifier('CompanyIntegrationID')} = ${qCiID}\n` +
                        `   AND rm.${d.QuoteIdentifier('EntityRecordID')} = ${keyExpr}\n` +
                        `WHERE t.${qInstCol} IS NULL;`
                    );
                } else {
                    lines.push(
                        `UPDATE ${qTable} AS t\n` +
                        `SET ${qInstCol} = ${qCode}\n` +
                        `FROM ${qRecordMap} AS rm\n` +
                        `WHERE rm.${d.QuoteIdentifier('EntityID')} = ${qEntityID}\n` +
                        `  AND rm.${d.QuoteIdentifier('CompanyIntegrationID')} = ${qCiID}\n` +
                        `  AND rm.${d.QuoteIdentifier('EntityRecordID')} = ${keyExpr}\n` +
                        `  AND t.${qInstCol} IS NULL;`
                    );
                }
            }

            if (defaultUnmappedCode) {
                const qFallback = d.QuoteStringLiteral(defaultUnmappedCode);
                lines.push(
                    `UPDATE ${qTable}\n` +
                    `SET ${qInstCol} = ${qFallback}\n` +
                    `WHERE ${qInstCol} IS NULL;`
                );
            }
        }
        if (batchSep) {
            lines.push(batchSep);
        }
        lines.push('');
    }

    // Phase 3: Recreate leading-column non-unique Soft PK indexes (__mj_integration_InstanceCode first).
    if (tables.length > 0) {
        lines.push('-- Phase 3: Recreate leading-column non-unique Soft PK indexes');
        for (const table of tables) {
            const indexName = `IX_${table.SchemaName}_${table.TableName}_PK`;
            const orderedCols = [INSTANCE_CODE_COLUMN_NAME, ...table.PrimaryKeyFields];
            lines.push(d.DropIndexIfExists(table.SchemaName, table.TableName, indexName));
            lines.push(
                d.CreateIndexIfAbsent({
                    schema: table.SchemaName,
                    tableName: table.TableName,
                    indexName,
                    columns: orderedCols,
                    unique: false,
                })
            );
        }
        if (batchSep) {
            lines.push(batchSep);
        }
        lines.push('');
    }

    // Phase 4: Rewrite CompanyIntegrationRecordMap.EntityRecordID to composite <natural_key>|<code> format.
    if (tables.length > 0 && connections.length > 0) {
        lines.push('-- Phase 4: Update CompanyIntegrationRecordMap.EntityRecordID to include InstanceCode');
        const entityIdList = tables.map(t => d.QuoteStringLiteral(t.EntityID)).join(', ');
        const qEntRecordID = d.QuoteIdentifier('EntityRecordID');
        const qCompanyIntID = d.QuoteIdentifier('CompanyIntegrationID');
        const qEntID = d.QuoteIdentifier('EntityID');
        for (const conn of connections) {
            const suffix = `|${conn.AssignedInstanceCode}`;
            const qSuffix = d.QuoteStringLiteral(suffix);
            const qCiID = d.QuoteStringLiteral(conn.CompanyIntegrationID);
            lines.push(
                `UPDATE ${qRecordMap}\n` +
                `SET ${qEntRecordID} = ${qEntRecordID} ${concatOp} ${qSuffix}\n` +
                `WHERE ${qCompanyIntID} = ${qCiID}\n` +
                `  AND ${qEntID} IN (${entityIdList})\n` +
                `  AND RIGHT(${qEntRecordID}, ${suffix.length}) <> ${qSuffix};`
            );
        }
        if (batchSep) {
            lines.push(batchSep);
        }
        lines.push('');
    }

    // Phase 5: Stamp InstanceCode and StorageMode='Shared' onto CompanyIntegration rows.
    const connectionsToStamp = connections.filter(c => c.NeedsUpdate);
    if (connectionsToStamp.length > 0) {
        lines.push('-- Phase 5: Assign InstanceCode and StorageMode on legacy CompanyIntegration rows');
        const qCodeCol = d.QuoteIdentifier('InstanceCode');
        const qModeCol = d.QuoteIdentifier('StorageMode');
        const qIdCol = d.QuoteIdentifier('ID');
        const qSharedLit = d.QuoteStringLiteral('Shared');
        for (const conn of connectionsToStamp) {
            const qCode = d.QuoteStringLiteral(conn.AssignedInstanceCode);
            const qCiID = d.QuoteStringLiteral(conn.CompanyIntegrationID);
            lines.push(
                `UPDATE ${qCompanyIntegration}\n` +
                `SET ${qCodeCol} = ${qCode}, ${qModeCol} = ${qSharedLit}\n` +
                `WHERE ${qIdCol} = ${qCiID} AND ${qCodeCol} IS NULL;`
            );
        }
        if (batchSep) {
            lines.push(batchSep);
        }
        lines.push('');
    }

    return lines.join('\n');
}

/**
 * Updates `additionalSchemaInfo.json` content so every upgraded table includes
 * `__mj_integration_InstanceCode` in its soft `PrimaryKey` definition, while preserving
 * existing foreign keys and all other schemas untouched.
 */
export function UpdateAdditionalSchemaInfoForSharedUpgrade(
    existingJson: string | null,
    tables: readonly LegacySharedTableInput[]
): { UpdatedJSON: string; ModifiedTables: string[] } {
    const doc: AdditionalSchemaInfoDoc =
        existingJson && existingJson.trim().length > 0
            ? (JSON.parse(existingJson) as AdditionalSchemaInfoDoc)
            : {};
    const modifiedTables: string[] = [];

    for (const table of tables) {
        const schemaKey =
            Object.keys(doc).find(k => k.toLowerCase() === table.SchemaName.toLowerCase()) ??
            table.SchemaName;
        if (!doc[schemaKey]) {
            doc[schemaKey] = [];
        }
        const entries = doc[schemaKey];
        let entry = entries.find(e => e.TableName.toLowerCase() === table.TableName.toLowerCase());
        if (!entry) {
            entry = { TableName: table.TableName };
            entries.push(entry);
        }

        const existingPKs = Array.isArray(entry.PrimaryKey) ? [...entry.PrimaryKey] : [];
        let changed = false;

        // Ensure all natural PK fields are present first.
        for (const pk of table.PrimaryKeyFields) {
            if (!existingPKs.some(p => p.FieldName.toLowerCase() === pk.toLowerCase())) {
                existingPKs.push({ FieldName: pk, Description: 'Primary key from source system' });
                changed = true;
            }
        }

        // Ensure __mj_integration_InstanceCode is appended.
        if (!existingPKs.some(p => p.FieldName.toLowerCase() === INSTANCE_CODE_COLUMN_NAME.toLowerCase())) {
            existingPKs.push({
                FieldName: INSTANCE_CODE_COLUMN_NAME,
                Description: 'Multi-instance isolation key',
            });
            changed = true;
        }

        if (changed) {
            entry.PrimaryKey = existingPKs;
            modifiedTables.push(`${table.SchemaName}.${table.TableName}`);
        }
    }

    return {
        UpdatedJSON: JSON.stringify(doc, null, 2) + '\n',
        ModifiedTables: modifiedTables,
    };
}
