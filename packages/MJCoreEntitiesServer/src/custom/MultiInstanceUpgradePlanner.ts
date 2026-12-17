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
// SQL Server nonclustered index key byte ceiling caps NVARCHAR columns at 450 chars and VARCHAR/VARBINARY at 900 bytes.
const SQLSERVER_MAX_INDEXABLE_NVARCHAR_LENGTH = 450;
const SQLSERVER_MAX_INDEXABLE_VARCHAR_LENGTH = 900;

export type UpgradeDatabasePlatform = 'sqlserver' | 'postgresql';

export interface PrimaryKeyColumnMetadata {
    SqlType?: string | null;
    /** Column character/byte length (`-1` represents SQL Server MAX). */
    MaxLength?: number | null;
}

export interface LegacySharedConnectionInput {
    ID: string;
    Name: string;
    InstanceCode: string | null;
    StorageMode: string | null;
    IsActive?: boolean | null;
}

export interface LegacySharedTableInput {
    EntityID: string;
    EntityName: string;
    SchemaName: string;
    TableName: string;
    /** Natural primary key column names in EntityField.Sequence order (without __mj_integration_InstanceCode). */
    PrimaryKeyFields: string[];
    HasInstanceCodeColumn?: boolean;
    /** Optional per-column SQL type/length metadata keyed by PrimaryKeyFields column name. */
    PrimaryKeyColumnMeta?: Record<string, PrimaryKeyColumnMetadata>;
    /**
     * Optional list of CompanyIntegration IDs that actively map this table.
     * When provided on upgraded tables, only Shared connections mapping at least one upgraded table
     * are assigned InstanceCodes and stamped in Phase 5.
     */
    MappedCompanyIntegrationIDs?: string[];
}

export interface SharedUpgradePlanInput {
    IntegrationName: string;
    Platform: UpgradeDatabasePlatform;
    CoreSchema?: string;
    /**
     * All CompanyIntegration rows for this integration (including Per Instance connections so their
     * existing InstanceCodes are reserved against the cross-mode unique index).
     */
    Connections: LegacySharedConnectionInput[];
    Tables: LegacySharedTableInput[];
    /**
     * Optional explicit connection-to-InstanceCode overrides keyed by CompanyIntegration.ID
     * or CompanyIntegration.Name (case-insensitive).
     */
    ExplicitCodeMap?: Record<string, string>;
    /**
     * Optional fallback InstanceCode for mirror-table rows that have no matching
     * CompanyIntegrationRecordMap entry. Must match an assigned code on an upgraded connection.
     */
    DefaultUnmappedInstanceCode?: string | null;
}

export interface PlannedConnectionAssignment {
    CompanyIntegrationID: string;
    ConnectionName: string;
    PreviousInstanceCode: string | null;
    AssignedInstanceCode: string;
    /** True when the connection currently has InstanceCode = NULL and Phase 5 will stamp it. */
    NeedsUpdate: boolean;
}

export interface SharedUpgradePlanResult {
    Valid: boolean;
    Errors: string[];
    Warnings: string[];
    SchemaName: string;
    Connections: PlannedConnectionAssignment[];
    TablesToUpgrade: LegacySharedTableInput[];
    SkippedAlreadyCompositeTables: string[];
    SkippedUnmappedConnections: string[];
    SQL: string;
}

interface AdditionalSchemaPKEntry {
    FieldName: string;
    Description?: string;
}

interface AdditionalSchemaTableEntry {
    SchemaName?: string;
    TableName: string;
    PrimaryKey?: AdditionalSchemaPKEntry[];
    ForeignKeys?: unknown[];
    [key: string]: unknown;
}

interface AdditionalSchemaInfoDoc {
    Tables?: AdditionalSchemaTableEntry[];
    [schemaOrKey: string]: unknown;
}

function validateSqlIdentifier(value: string, label: string, errors: string[]): void {
    if (!value || !SQL_IDENTIFIER_RE.test(value)) {
        errors.push(`Invalid SQL identifier for ${label}: '${value}'.`);
    }
}

function resolveUniqueSlug(baseSlug: string, takenLower: Set<string>): string {
    const cleanBase = baseSlug || 'default';
    if (!takenLower.has(cleanBase.toLowerCase())) {
        return cleanBase;
    }
    for (let i = 2; i < MAX_SLUG_SUFFIX_ATTEMPTS; i++) {
        const suffix = `_${i}`;
        const prefix = TrimUnderscores(cleanBase.slice(0, INSTANCE_CODE_MAX_LENGTH - suffix.length)) || 'i';
        const candidate = `${prefix}${suffix}`;
        if (!takenLower.has(candidate.toLowerCase())) {
            return candidate;
        }
    }
    throw new Error(`Unable to derive a unique InstanceCode slug from '${cleanBase}'.`);
}

function lookupExplicitCode(
    conn: LegacySharedConnectionInput,
    explicitLower: Map<string, string>,
    matchedKeys: Set<string>
): string | undefined {
    const idKey = conn.ID.trim().toLowerCase();
    const byId = explicitLower.get(idKey);
    if (byId !== undefined) {
        matchedKeys.add(idKey);
        return byId;
    }
    const nameKey = conn.Name.trim().toLowerCase();
    const byName = explicitLower.get(nameKey);
    if (byName !== undefined) {
        matchedKeys.add(nameKey);
        return byName;
    }
    return undefined;
}

/**
 * Parses CLI `--map key=code` arguments into a normalized explicit override map.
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
            errors.push(`Invalid --map entry '${raw}'. Expected 'key=code' (<connectionID-or-Name>=<code>).`);
            continue;
        }
        const key = raw.slice(0, eqIdx).trim();
        const code = raw.slice(eqIdx + 1).trim();
        if (!key || !code) {
            errors.push(`Invalid --map entry '${raw}'. Both connection identifier and InstanceCode are required.`);
            continue;
        }
        map[key] = code;
    }
    return { Valid: errors.length === 0, Map: map, Errors: errors };
}

/**
 * Builds an idempotent, dialect-aware SQL migration plan to upgrade legacy Shared-mode
 * integration mirror tables from single-column natural keys to composite
 * `(natural_pk..., __mj_integration_InstanceCode)` isolation in place without a full re-sync.
 */
export function BuildSharedMultiInstanceUpgradePlan(input: SharedUpgradePlanInput): SharedUpgradePlanResult {
    const errors: string[] = [];
    const warnings: string[] = [];
    const coreSchema = (input.CoreSchema ?? '__mj').trim() || '__mj';
    const schemaName = DeriveIntegrationSchemaName(input.IntegrationName, null, 'Shared');

    validateSqlIdentifier(coreSchema, 'core schema', errors);

    const trimmedFallback = input.DefaultUnmappedInstanceCode?.trim() || null;
    if (trimmedFallback) {
        if (!IsValidInstanceCode(trimmedFallback)) {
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
        const alreadyNote = skippedAlreadyCompositeTables.length > 0
            ? ` (${skippedAlreadyCompositeTables.length} table(s) already include ${INSTANCE_CODE_COLUMN_NAME} in their primary key)`
            : '';
        errors.push(
            `No legacy single-PK tables found in schema '${schemaName}' to upgrade for '${input.IntegrationName}'${alreadyNote}.`
        );
    }

    // Restrict stamping to Shared connections that actually map at least one upgraded table when
    // table-level mapping info is supplied, so connections mapped to separate custom schemas stay
    // unstamped and remain eligible for in-place Per Instance adoption.
    const hasMappingScope = tablesToUpgrade.some(t => Array.isArray(t.MappedCompanyIntegrationIDs));
    const mappedSharedIds = new Set<string>();
    if (hasMappingScope) {
        for (const table of tablesToUpgrade) {
            for (const ciId of table.MappedCompanyIntegrationIDs ?? []) {
                mappedSharedIds.add(ciId.toLowerCase());
            }
        }
    }

    const targetSharedConnections: LegacySharedConnectionInput[] = [];
    const skippedUnmappedConnections: string[] = [];
    for (const conn of sharedConnections) {
        if (hasMappingScope && !mappedSharedIds.has(conn.ID.toLowerCase())) {
            skippedUnmappedConnections.push(`${conn.Name} (${conn.ID})`);
            continue;
        }
        targetSharedConnections.push(conn);
    }
    if (skippedUnmappedConnections.length > 0) {
        warnings.push(
            `Skipped ${skippedUnmappedConnections.length} Shared connection(s) that do not map any upgraded table in '${schemaName}' ` +
            `(left unstamped so they remain free to adopt Per Instance mode): ${skippedUnmappedConnections.join(', ')}.`
        );
    }
    if (targetSharedConnections.length === 0 && sharedConnections.length > 0 && tablesToUpgrade.length > 0) {
        errors.push(
            `None of the Shared connections for '${input.IntegrationName}' map the legacy tables in '${schemaName}'.`
        );
    }

    const explicitLower = new Map<string, string>();
    const explicitRawKey = new Map<string, string>();
    for (const [k, v] of Object.entries(input.ExplicitCodeMap ?? {})) {
        const lower = k.trim().toLowerCase();
        explicitLower.set(lower, v.trim());
        explicitRawKey.set(lower, k.trim());
    }
    const matchedExplicitKeys = new Set<string>();

    // Pass 1: reserve ALL existing non-null InstanceCodes across EVERY storage mode (Shared AND
    // Per Instance, including skipped connections) because UQ_CompanyIntegration_IntegrationID_InstanceCode
    // enforces uniqueness across all modes for an IntegrationID.
    const takenCodes = new Set<string>();
    const preAssignedById = new Map<string, PlannedConnectionAssignment>();
    const targetIdsLower = new Set(targetSharedConnections.map(c => c.ID.toLowerCase()));
    for (const conn of input.Connections) {
        const existingCode = conn.InstanceCode?.trim() || null;
        if (!existingCode) continue;
        const lower = existingCode.toLowerCase();
        if (takenCodes.has(lower)) {
            errors.push(`Duplicate InstanceCode '${existingCode}' already exists on connection '${conn.Name}'.`);
        }
        takenCodes.add(lower);
        if (targetIdsLower.has(conn.ID.toLowerCase())) {
            // Check if user passed a --map entry for an already-coded connection
            const explicit = lookupExplicitCode(conn, explicitLower, matchedExplicitKeys);
            if (explicit !== undefined && explicit.toLowerCase() !== lower) {
                errors.push(
                    `Connection '${conn.Name}' (${conn.ID}) already has InstanceCode '${existingCode}' and cannot be remapped to '${explicit}'.`
                );
            }
            preAssignedById.set(conn.ID.toLowerCase(), {
                CompanyIntegrationID: conn.ID,
                ConnectionName: conn.Name,
                PreviousInstanceCode: existingCode,
                AssignedInstanceCode: existingCode,
                NeedsUpdate: false,
            });
        }
    }

    // Pass 2: assign InstanceCodes to legacy NULL-code target Shared connections.
    const orderedAssignments: PlannedConnectionAssignment[] = [];
    for (const conn of targetSharedConnections) {
        const existing = preAssignedById.get(conn.ID.toLowerCase());
        if (existing) {
            orderedAssignments.push(existing);
            continue;
        }
        const explicit = lookupExplicitCode(conn, explicitLower, matchedExplicitKeys);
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

    // Reject unmatched --map keys so typos are never silently ignored.
    for (const [lowerKey] of explicitLower) {
        if (!matchedExplicitKeys.has(lowerKey)) {
            errors.push(
                `Unmatched --map key '${explicitRawKey.get(lowerKey)}': no upgraded Shared connection matched this ID or Name.`
            );
        }
    }

    // Reject --default-unmapped-code values that do not belong to any upgraded connection.
    if (trimmedFallback && orderedAssignments.length > 0) {
        const assignedLower = new Set(orderedAssignments.map(a => a.AssignedInstanceCode.toLowerCase()));
        if (!assignedLower.has(trimmedFallback.toLowerCase())) {
            errors.push(
                `DefaultUnmappedInstanceCode '${trimmedFallback}' does not match any assigned InstanceCode on the upgraded connections (${orderedAssignments.map(a => a.AssignedInstanceCode).join(', ')}).`
            );
        }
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
            SkippedUnmappedConnections: skippedUnmappedConnections,
            SQL: '',
        };
    }

    const sql = renderUpgradeSQL(
        input.IntegrationName,
        input.Platform,
        coreSchema,
        orderedAssignments,
        tablesToUpgrade,
        trimmedFallback,
        warnings
    );

    return {
        Valid: true,
        Errors: [],
        Warnings: warnings,
        SchemaName: schemaName,
        Connections: orderedAssignments,
        TablesToUpgrade: tablesToUpgrade,
        SkippedAlreadyCompositeTables: skippedAlreadyCompositeTables,
        SkippedUnmappedConnections: skippedUnmappedConnections,
        SQL: sql,
    };
}

function getColumnMeta(table: LegacySharedTableInput, pk: string): PrimaryKeyColumnMetadata | undefined {
    if (!table.PrimaryKeyColumnMeta) return undefined;
    if (table.PrimaryKeyColumnMeta[pk]) return table.PrimaryKeyColumnMeta[pk];
    const lower = pk.toLowerCase();
    for (const [k, v] of Object.entries(table.PrimaryKeyColumnMeta)) {
        if (k.toLowerCase() === lower) return v;
    }
    return undefined;
}

function stripSqlTypeParams(sqlType: string | null | undefined): string {
    const trimmed = (sqlType ?? '').trim().toLowerCase();
    const parenIdx = trimmed.indexOf('(');
    return parenIdx >= 0 ? trimmed.slice(0, parenIdx).trim() : trimmed;
}

function classifySqlKeyType(sqlType: string | null | undefined): 'decimal' | 'float' | 'date' | 'default' {
    const t = stripSqlTypeParams(sqlType);
    if (t === 'decimal' || t === 'numeric' || t === 'money' || t === 'smallmoney') return 'decimal';
    if (t === 'float' || t === 'real' || t === 'double precision' || t === 'float4' || t === 'float8') return 'float';
    if (
        t === 'date' ||
        t === 'datetime' ||
        t === 'datetime2' ||
        t === 'datetimeoffset' ||
        t === 'smalldatetime' ||
        t === 'timestamp' ||
        t === 'timestamptz' ||
        t === 'timestamp without time zone' ||
        t === 'timestamp with time zone'
    ) {
        return 'date';
    }
    return 'default';
}

function buildSqlServerTrimTrailingZerosExpr(textExpr: string): string {
    const trimmed = `REPLACE(RTRIM(REPLACE(${textExpr}, N'0', N' ')), N' ', N'0')`;
    // Cast back to NVARCHAR(50) because REPLACE widens its return type to NVARCHAR(4000),
    // which bloats SQL Server hash-join memory grants on large decimal tables.
    return (
        `CAST(CASE WHEN CHARINDEX(N'.', ${textExpr}) = 0 THEN ${textExpr} ` +
        `ELSE CASE WHEN RIGHT(${trimmed}, 1) = N'.' THEN LEFT(${trimmed}, LEN(${trimmed}) - 1) ELSE ${trimmed} END END AS NVARCHAR(50))`
    );
}

/**
 * Builds one or more dialect-safe equality predicates matching `CompanyIntegrationRecordMap.EntityRecordID`
 * against the un-suffixed natural primary key column(s) of table alias `t`.
 * Returns separate predicates (rather than `A OR B`) so each emitted `UPDATE` executes with a
 * hash/merge join instead of an O(N^2) nested-loop scan on large numeric/date tables.
 */
function buildNaturalKeyMatchPredicates(
    platform: UpgradeDatabasePlatform,
    table: LegacySharedTableInput,
    warnings: string[],
    recordDateWarning: boolean
): string[] {
    const d = GetDialect(platform);
    const isSqlServer = platform === 'sqlserver';
    const concatOp = d.ConcatOperator();
    const pipeLit = d.QuoteStringLiteral('|');
    const rmCol = isSqlServer
        ? `rm.${d.QuoteIdentifier('EntityRecordID')} COLLATE DATABASE_DEFAULT`
        : `rm.${d.QuoteIdentifier('EntityRecordID')}`;

    const rawParts: string[] = [];
    const normParts: string[] = [];
    let hasAlternateNorm = false;
    let hasFloatKey = false;
    let hasDateKey = false;

    for (const pk of table.PrimaryKeyFields) {
        const colRef = `t.${d.QuoteIdentifier(pk)}`;
        const kind = classifySqlKeyType(getColumnMeta(table, pk)?.SqlType);
        // On SQL Server, avoid NVARCHAR(MAX) in join expressions because LOB types prevent
        // in-memory hash joins (turning large backfills into slow nested loops). NVARCHAR(800)
        // stays non-LOB and compact while comfortably exceeding CompanyIntegrationRecordMap.EntityRecordID (750).
        const sqlServerCastWidth = kind === 'decimal' || kind === 'float' || kind === 'date' ? '50' : '800';
        const rawCast = isSqlServer
            ? `CAST(${colRef} AS NVARCHAR(${sqlServerCastWidth}))`
            : d.CastToText(colRef);
        rawParts.push(rawCast);

        if (kind === 'decimal') {
            hasAlternateNorm = true;
            if (isSqlServer) {
                normParts.push(buildSqlServerTrimTrailingZerosExpr(rawCast));
            } else {
                normParts.push(`regexp_replace(regexp_replace(${rawCast}, '(\\.[0-9]*?[1-9])0+$', '\\1'), '\\.0+$', '')`);
            }
        } else if (kind === 'float') {
            hasFloatKey = true;
            hasAlternateNorm = true;
            if (isSqlServer) {
                normParts.push(`CONVERT(NVARCHAR(50), ${colRef}, 3)`);
            } else {
                normParts.push(`regexp_replace(regexp_replace(${rawCast}, '(\\.[0-9]*?[1-9])0+$', '\\1'), '\\.0+$', '')`);
            }
        } else if (kind === 'date') {
            hasDateKey = true;
            if (isSqlServer) {
                hasAlternateNorm = true;
                normParts.push(`CONVERT(NVARCHAR(50), ${colRef}, 126)`);
            } else {
                normParts.push(rawCast);
            }
        } else {
            normParts.push(rawCast);
        }
    }

    if (hasDateKey && recordDateWarning) {
        warnings.push(
            `Table ${table.SchemaName}.${table.TableName} uses a date/timestamp primary key column. ` +
            `Rows whose CompanyIntegrationRecordMap.EntityRecordID was stored via JavaScript Date.toString() ` +
            `may not match SQL date casts and will be reported in the final RemainingNullRows summary.`
        );
    }

    const joinExpr = (parts: string[]): string => {
        const joined = parts.join(` ${concatOp} ${pipeLit} ${concatOp} `);
        return isSqlServer ? `(${joined}) COLLATE DATABASE_DEFAULT` : joined;
    };

    const predicates: string[] = [];
    const pushUnique = (pred: string): void => {
        if (!predicates.includes(pred)) {
            predicates.push(pred);
        }
    };

    if (hasAlternateNorm) {
        pushUnique(`${rmCol} = ${joinExpr(normParts)}`);
    }
    pushUnique(`${rmCol} = ${joinExpr(rawParts)}`);

    // For single-column float PKs on SQL Server, compare exact IEEE-754 values via TRY_CAST so
    // decimals (1234567.891), integers (1234567), and tiny values (1e-12 vs 0) match with full
    // precision and hash-join speed; suffixed maps ('...|code') return NULL from TRY_CAST.
    if (isSqlServer && hasFloatKey && table.PrimaryKeyFields.length === 1) {
        const colRef = `t.${d.QuoteIdentifier(table.PrimaryKeyFields[0])}`;
        pushUnique(`TRY_CAST(rm.${d.QuoteIdentifier('EntityRecordID')} AS FLOAT) = ${colRef}`);
    }

    // For single-column date PKs on SQL Server, also match ISO-Z / YYYY-MM-DD formats via TRY_CONVERT.
    if (isSqlServer && hasDateKey && table.PrimaryKeyFields.length === 1) {
        const colRef = `t.${d.QuoteIdentifier(table.PrimaryKeyFields[0])}`;
        pushUnique(`TRY_CONVERT(DATETIME2, rm.${d.QuoteIdentifier('EntityRecordID')}) = ${colRef}`);
    }

    return predicates;
}

function getNonIndexableSqlServerKeyReason(table: LegacySharedTableInput): string | null {
    for (const pk of table.PrimaryKeyFields) {
        const meta = getColumnMeta(table, pk);
        if (!meta) continue;
        const sqlType = stripSqlTypeParams(meta.SqlType);
        if (sqlType === 'text' || sqlType === 'ntext' || sqlType === 'image' || sqlType === 'xml') {
            return `column '${pk}' has non-indexable SQL Server type '${sqlType}'`;
        }
        if (meta.MaxLength === -1) {
            return `column '${pk}' is MAX-length (${sqlType}(MAX)) and cannot be indexed on SQL Server (error 1919)`;
        }
        if ((sqlType === 'nvarchar' || sqlType === 'nchar') && meta.MaxLength != null && meta.MaxLength > SQLSERVER_MAX_INDEXABLE_NVARCHAR_LENGTH) {
            return `column '${pk}' (${sqlType}(${meta.MaxLength})) exceeds the SQL Server index key limit`;
        }
        if ((sqlType === 'varchar' || sqlType === 'char' || sqlType === 'varbinary') && meta.MaxLength != null && meta.MaxLength > SQLSERVER_MAX_INDEXABLE_VARCHAR_LENGTH) {
            return `column '${pk}' (${sqlType}(${meta.MaxLength})) exceeds the SQL Server index key limit`;
        }
    }
    return null;
}

function renderDropUniqueConstraintIfExists(
    platform: UpgradeDatabasePlatform,
    schemaName: string,
    tableName: string,
    constraintName: string
): string {
    const d = GetDialect(platform);
    const qTable = d.QuoteSchema(schemaName, tableName);
    const qConstraint = d.QuoteIdentifier(constraintName);
    if (platform === 'sqlserver') {
        const escapedName = constraintName.replace(/'/g, "''");
        return (
            `IF EXISTS (SELECT 1 FROM sys.key_constraints WHERE parent_object_id = OBJECT_ID(N'${qTable}') AND name = N'${escapedName}' AND type = 'UQ')\n` +
            `    ALTER TABLE ${qTable} DROP CONSTRAINT ${qConstraint};`
        );
    }
    return `ALTER TABLE ${qTable} DROP CONSTRAINT IF EXISTS ${qConstraint};`;
}

function connectionsForTable(
    table: LegacySharedTableInput,
    allUpgradedConnections: readonly PlannedConnectionAssignment[]
): readonly PlannedConnectionAssignment[] {
    if (!Array.isArray(table.MappedCompanyIntegrationIDs)) {
        return allUpgradedConnections;
    }
    const mappedSet = new Set(table.MappedCompanyIntegrationIDs.map(id => id.toLowerCase()));
    return allUpgradedConnections.filter(c => mappedSet.has(c.CompanyIntegrationID.toLowerCase()));
}

function renderUpgradeSQL(
    integrationName: string,
    platform: UpgradeDatabasePlatform,
    coreSchema: string,
    connections: PlannedConnectionAssignment[],
    tables: LegacySharedTableInput[],
    defaultUnmappedCode: string | null,
    warnings: string[]
): string {
    const d = GetDialect(platform);
    const isSqlServer = platform === 'sqlserver';
    const batchSep = d.BatchSeparator();
    const qInstCol = d.QuoteIdentifier(INSTANCE_CODE_COLUMN_NAME);
    const qRecordMap = d.QuoteSchema(coreSchema, 'CompanyIntegrationRecordMap');
    const qCompanyIntegration = d.QuoteSchema(coreSchema, 'CompanyIntegration');
    const concatOp = d.ConcatOperator();
    const lines: string[] = [];

    const safeName = integrationName.replace(/[\r\n]+/g, ' ');
    lines.push('-- ============================================================================');
    lines.push(`-- Multi-Instance Shared Table In-Place Upgrade: ${safeName}`);
    lines.push(`-- Platform: ${platform}`);
    lines.push('-- NOTE: This script is specific to this database because it embeds EntityID');
    lines.push('-- and CompanyIntegrationID values from this environment. Do not ship it as a');
    lines.push('-- generic migration to other databases — regenerate it per environment.');
    lines.push('-- Idempotent: safe to re-run. Apply this script, update additionalSchemaInfo.json,');
    lines.push('-- and run `mj codegen` to register composite primary keys and regenerate views.');
    lines.push('-- ============================================================================');
    lines.push('');

    if (isSqlServer) {
        lines.push('SET ANSI_NULLS ON;');
        lines.push('SET QUOTED_IDENTIFIER ON;');
        lines.push(batchSep);
        lines.push('');
    }

    // Phase 1: Ensure __mj_integration_InstanceCode column exists on every target table.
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

    // Phase 2: Backfill __mj_integration_InstanceCode from CompanyIntegrationRecordMap.
    lines.push('-- Phase 2: Backfill __mj_integration_InstanceCode per connection from CompanyIntegrationRecordMap');
    const keyPredicatesByEntity = new Map<string, string[]>();
    for (const table of tables) {
        const qTable = d.QuoteSchema(table.SchemaName, table.TableName);
        const keyPredicates = buildNaturalKeyMatchPredicates(platform, table, warnings, true);
        keyPredicatesByEntity.set(table.EntityID, keyPredicates);
        const qEntityID = d.QuoteStringLiteral(table.EntityID);
        const tableConns = connectionsForTable(table, connections);

        for (const conn of tableConns) {
            const qCode = d.QuoteStringLiteral(conn.AssignedInstanceCode);
            const qCiID = d.QuoteStringLiteral(conn.CompanyIntegrationID);
            for (const keyPredicate of keyPredicates) {
                if (isSqlServer) {
                    lines.push(
                        `UPDATE t\n` +
                        `SET t.${qInstCol} = ${qCode}\n` +
                        `FROM ${qTable} AS t\n` +
                        `INNER JOIN ${qRecordMap} AS rm\n` +
                        `    ON rm.${d.QuoteIdentifier('EntityID')} = ${qEntityID}\n` +
                        `   AND rm.${d.QuoteIdentifier('CompanyIntegrationID')} = ${qCiID}\n` +
                        `   AND ${keyPredicate}\n` +
                        `WHERE t.${qInstCol} IS NULL;`
                    );
                } else {
                    lines.push(
                        `UPDATE ${qTable} AS t\n` +
                        `SET ${qInstCol} = ${qCode}\n` +
                        `FROM ${qRecordMap} AS rm\n` +
                        `WHERE rm.${d.QuoteIdentifier('EntityID')} = ${qEntityID}\n` +
                        `  AND rm.${d.QuoteIdentifier('CompanyIntegrationID')} = ${qCiID}\n` +
                        `  AND ${keyPredicate}\n` +
                        `  AND t.${qInstCol} IS NULL;`
                    );
                }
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

    // Phase 3: Drop legacy UNIQUE constraints and recreate leading-column non-unique Soft PK indexes.
    lines.push('-- Phase 3: Drop legacy UNIQUE PK constraints and recreate leading-column non-unique Soft PK indexes');
    for (const table of tables) {
        const legacyUqName = `UQ_${table.SchemaName}_${table.TableName}_PK`;
        const indexName = `IX_${table.SchemaName}_${table.TableName}_PK`;
        const orderedCols = [INSTANCE_CODE_COLUMN_NAME, ...table.PrimaryKeyFields];
        lines.push(renderDropUniqueConstraintIfExists(platform, table.SchemaName, table.TableName, legacyUqName));
        lines.push(d.DropIndexIfExists(table.SchemaName, table.TableName, indexName));

        const skipReason = isSqlServer ? getNonIndexableSqlServerKeyReason(table) : null;
        if (skipReason) {
            warnings.push(`Skipped creating index ${indexName} on ${table.SchemaName}.${table.TableName}: ${skipReason}.`);
            lines.push(`-- Skipped index ${indexName} on ${table.SchemaName}.${table.TableName}: ${skipReason}`);
        } else {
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
    }
    if (batchSep) {
        lines.push(batchSep);
    }
    lines.push('');

    // Phase 4: Rewrite CompanyIntegrationRecordMap.EntityRecordID ONLY for rows whose mirror record
    // now carries that connection's InstanceCode. Joining to the stamped mirror row guarantees:
    //   1. Missed/unmatched rows keep their original map so re-runs can still repair them.
    //   2. Composite keys whose last segment equals the code (e.g. '3|us' with code 'us') still rewrite.
    //   3. Re-running after a clean run matches 0 rows because the suffixed ID no longer equals the old key.
    lines.push('-- Phase 4: Update CompanyIntegrationRecordMap.EntityRecordID for stamped mirror rows');
    const qEntRecordID = d.QuoteIdentifier('EntityRecordID');
    const qCompanyIntID = d.QuoteIdentifier('CompanyIntegrationID');
    const qEntID = d.QuoteIdentifier('EntityID');
    for (const table of tables) {
        const qTable = d.QuoteSchema(table.SchemaName, table.TableName);
        const qEntityID = d.QuoteStringLiteral(table.EntityID);
        const keyPredicates = keyPredicatesByEntity.get(table.EntityID) ?? buildNaturalKeyMatchPredicates(platform, table, warnings, false);
        const tableConns = connectionsForTable(table, connections);

        for (const conn of tableConns) {
            const qCode = d.QuoteStringLiteral(conn.AssignedInstanceCode);
            const qSuffix = d.QuoteStringLiteral(`|${conn.AssignedInstanceCode}`);
            const qCiID = d.QuoteStringLiteral(conn.CompanyIntegrationID);
            for (const keyPredicate of keyPredicates) {
                if (isSqlServer) {
                    lines.push(
                        `UPDATE rm\n` +
                        `SET rm.${qEntRecordID} = rm.${qEntRecordID} ${concatOp} ${qSuffix}\n` +
                        `FROM ${qRecordMap} AS rm\n` +
                        `INNER JOIN ${qTable} AS t\n` +
                        `    ON rm.${qEntID} = ${qEntityID}\n` +
                        `   AND rm.${qCompanyIntID} = ${qCiID}\n` +
                        `   AND t.${qInstCol} = ${qCode}\n` +
                        `   AND ${keyPredicate}\n` +
                        `WHERE rm.${qEntID} = ${qEntityID}\n` +
                        `  AND rm.${qCompanyIntID} = ${qCiID};`
                    );
                } else {
                    lines.push(
                        `UPDATE ${qRecordMap} AS rm\n` +
                        `SET ${qEntRecordID} = rm.${qEntRecordID} ${concatOp} ${qSuffix}\n` +
                        `FROM ${qTable} AS t\n` +
                        `WHERE rm.${qEntID} = ${qEntityID}\n` +
                        `  AND rm.${qCompanyIntID} = ${qCiID}\n` +
                        `  AND t.${qInstCol} = ${qCode}\n` +
                        `  AND ${keyPredicate};`
                    );
                }
            }
        }
    }
    if (batchSep) {
        lines.push(batchSep);
    }
    lines.push('');

    // Phase 5: Stamp InstanceCode and StorageMode='Shared' onto upgraded CompanyIntegration rows.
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

    // Phase 6: Verification summary reporting any mirror rows still missing __mj_integration_InstanceCode.
    lines.push('-- Phase 6: Verify no unintended NULL values remain in __mj_integration_InstanceCode');
    const summarySelects = tables.map(table => {
        const qTable = d.QuoteSchema(table.SchemaName, table.TableName);
        const qLabel = d.QuoteStringLiteral(`${table.SchemaName}.${table.TableName}`);
        return `SELECT ${qLabel} AS ${d.QuoteIdentifier('TableName')}, COUNT(*) AS ${d.QuoteIdentifier('RemainingNullRows')} FROM ${qTable} WHERE ${qInstCol} IS NULL`;
    });
    lines.push(`${summarySelects.join('\nUNION ALL\n')};`);
    if (batchSep) {
        lines.push(batchSep);
    }

    return lines.join('\n');
}

function mergePrimaryKeyEntries(
    entry: AdditionalSchemaTableEntry,
    table: LegacySharedTableInput
): boolean {
    const existingPKs = Array.isArray(entry.PrimaryKey) ? [...entry.PrimaryKey] : [];
    let changed = false;

    for (const pk of table.PrimaryKeyFields) {
        if (!existingPKs.some(p => p.FieldName.toLowerCase() === pk.toLowerCase())) {
            existingPKs.push({ FieldName: pk, Description: 'Primary key from source system' });
            changed = true;
        }
    }

    if (!existingPKs.some(p => p.FieldName.toLowerCase() === INSTANCE_CODE_COLUMN_NAME.toLowerCase())) {
        existingPKs.push({
            FieldName: INSTANCE_CODE_COLUMN_NAME,
            Description: 'Multi-instance isolation key',
        });
        changed = true;
    }

    if (changed) {
        entry.PrimaryKey = existingPKs;
    }
    return changed;
}

// Maximum sample rows returned by preflight collision and pipe-key diagnostic queries.
const PREFLIGHT_SAMPLE_LIMIT = 25;

/**
 * Builds a dialect-safe read-only query that finds any `(EntityID, EntityRecordID)` pairs
 * mapped by more than one upgraded Shared connection.
 */
export function BuildRecordMapCollisionCheckSQL(
    platform: UpgradeDatabasePlatform,
    coreSchema: string,
    entityIDs: readonly string[],
    companyIntegrationIDs: readonly string[]
): string {
    const d = GetDialect(platform);
    const qRecordMap = d.QuoteSchema(coreSchema, 'CompanyIntegrationRecordMap');
    const qEntID = d.QuoteIdentifier('EntityID');
    const qRecID = d.QuoteIdentifier('EntityRecordID');
    const qCiID = d.QuoteIdentifier('CompanyIntegrationID');
    const entList = entityIDs.map(id => d.QuoteStringLiteral(id)).join(', ');
    const ciList = companyIntegrationIDs.map(id => d.QuoteStringLiteral(id)).join(', ');
    const topClause = platform === 'sqlserver' ? `TOP (${PREFLIGHT_SAMPLE_LIMIT}) ` : '';
    const limitClause = platform === 'postgresql' ? `\nLIMIT ${PREFLIGHT_SAMPLE_LIMIT}` : '';
    return (
        `SELECT ${topClause}${qEntID}, ${qRecID}, COUNT(DISTINCT ${qCiID}) AS ${d.QuoteIdentifier('ConnectionCount')}\n` +
        `FROM ${qRecordMap}\n` +
        `WHERE ${qEntID} IN (${entList})\n` +
        `  AND ${qCiID} IN (${ciList})\n` +
        `GROUP BY ${qEntID}, ${qRecID}\n` +
        `HAVING COUNT(DISTINCT ${qCiID}) > 1` +
        limitClause
    );
}

/**
 * Builds a dialect-safe read-only query that finds any un-suffixed `EntityRecordID` values
 * containing literal pipe (`|`) characters beyond the expected composite-key separator count
 * (`PrimaryKeyFields.length - 1`), which would break `CompositeKey` splitting after upgrade.
 */
export function BuildPipeKeyCheckSQL(
    platform: UpgradeDatabasePlatform,
    coreSchema: string,
    table: LegacySharedTableInput,
    connections: readonly PlannedConnectionAssignment[]
): string {
    const d = GetDialect(platform);
    const qRecordMap = d.QuoteSchema(coreSchema, 'CompanyIntegrationRecordMap');
    const qEntID = d.QuoteIdentifier('EntityID');
    const qRecID = d.QuoteIdentifier('EntityRecordID');
    const qCiID = d.QuoteIdentifier('CompanyIntegrationID');
    const expectedPipes = Math.max(0, table.PrimaryKeyFields.length - 1);
    const ciList = connections.map(c => d.QuoteStringLiteral(c.CompanyIntegrationID)).join(', ');
    const isSqlServer = platform === 'sqlserver';
    // Append a trailing sentinel before LEN() on SQL Server because LEN() strips trailing spaces.
    const pipeCountExpr = isSqlServer
        ? `(LEN(${qRecID} + N'x') - LEN(REPLACE(${qRecID}, N'|', N'') + N'x'))`
        : `(LENGTH(${qRecID}) - LENGTH(REPLACE(${qRecID}, '|', '')))`;
    // Exclude rows already rewritten to '<key>|<code>' from a previous partial run.
    const notAlreadySuffixed = connections.map(c => {
        const suffix = `|${c.AssignedInstanceCode}`;
        const qSuffix = d.QuoteStringLiteral(suffix);
        return `RIGHT(${qRecID}, ${suffix.length}) <> ${qSuffix}`;
    });
    const topClause = isSqlServer ? `TOP (${PREFLIGHT_SAMPLE_LIMIT}) ` : '';
    const limitClause = !isSqlServer ? `\nLIMIT ${PREFLIGHT_SAMPLE_LIMIT}` : '';
    return (
        `SELECT ${topClause}${qEntID}, ${qRecID}\n` +
        `FROM ${qRecordMap}\n` +
        `WHERE ${qEntID} = ${d.QuoteStringLiteral(table.EntityID)}\n` +
        `  AND ${qCiID} IN (${ciList})\n` +
        `  AND ${pipeCountExpr} > ${expectedPipes}` +
        (notAlreadySuffixed.length > 0 ? `\n  AND (${notAlreadySuffixed.join(' AND ')})` : '') +
        limitClause
    );
}

/**
 * Updates `additionalSchemaInfo.json` content so every upgraded table includes
 * `__mj_integration_InstanceCode` in its soft `PrimaryKey` definition, while preserving
 * existing foreign keys and all other schemas untouched.
 * Supports both CodeGen formats: flat `{ "Tables": [...] }` and schema-as-key `{ "<schema>": [...] }`.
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

    if (Array.isArray(doc.Tables)) {
        for (const table of tables) {
            let entry = doc.Tables.find(
                e =>
                    ((e.SchemaName || 'dbo').toLowerCase() === table.SchemaName.toLowerCase()) &&
                    e.TableName.toLowerCase() === table.TableName.toLowerCase()
            );
            if (!entry) {
                entry = { SchemaName: table.SchemaName, TableName: table.TableName };
                doc.Tables.push(entry);
            }
            if (mergePrimaryKeyEntries(entry, table)) {
                modifiedTables.push(`${table.SchemaName}.${table.TableName}`);
            }
        }
        return {
            UpdatedJSON: JSON.stringify(doc, null, 2) + '\n',
            ModifiedTables: modifiedTables,
        };
    }

    for (const table of tables) {
        const schemaKey =
            Object.keys(doc).find(k => k.toLowerCase() === table.SchemaName.toLowerCase()) ??
            table.SchemaName;
        if (!Array.isArray(doc[schemaKey])) {
            doc[schemaKey] = [];
        }
        const entries = doc[schemaKey] as AdditionalSchemaTableEntry[];
        let entry = entries.find(e => e.TableName.toLowerCase() === table.TableName.toLowerCase());
        if (!entry) {
            entry = { TableName: table.TableName };
            entries.push(entry);
        }
        if (mergePrimaryKeyEntries(entry, table)) {
            modifiedTables.push(`${table.SchemaName}.${table.TableName}`);
        }
    }

    return {
        UpdatedJSON: JSON.stringify(doc, null, 2) + '\n',
        ModifiedTables: modifiedTables,
    };
}
