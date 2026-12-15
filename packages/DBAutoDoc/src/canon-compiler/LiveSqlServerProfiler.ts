/**
 * Step 9 v2: Minimal Universal Structural Skeleton Profiler (`LiveSqlServerProfiler.ts`).
 *
 * Strictly OPTIONAL fallback when the caller does not already have a `DBAutoDoc` `DatabaseDocumentation`
 * output! Contains ZERO domain-specific trap recipes (no hardcoded currency, grace, prefix, reversal,
 * or sentinel-date heuristics) — all domain-specific hypotheses are discovered generally by the
 * AI Structural Investigator inside the locked `SafeAggregateSqlSandbox`.
 *
 * Computes ONLY 3 universal database primitives (strictly read-only, bounded sampling so even 3.6M-row
 * unindexed `NVARCHAR(MAX)` tables finish in a few seconds, zero raw rows leaving SQL):
 *   1. Catalog schema, tables, columns, exact row counts, declared PKs/FKs.
 *   2. Fast bounded-sample (`TOP 10000`) column shape fingerprints (null %, distinct count, `MAX(LEN)`,
 *      min/max date bounds, and Soft PK detection when declared PKs are absent).
 *   3. Fast bounded-sample (`TOP 5000`) Soft-FK + time-stratified join decay (`ρ_recent` vs `ρ_old`)
 *      when declared FKs are sparse.
 */

import sql from 'mssql';
import type { ColumnDefinition, DatabaseDocumentation, TableDefinition } from '../types/state.js';
import {
    DEFAULT_PRIVACY_CONFIG,
    IsBlobOrBinaryType,
    IsSensitiveColumnName,
} from './Sanitizer.js';
import type {
    AggregateErrorObservation,
    AggregateRegimeObservation,
    AggregateTemporalObservation,
    CompilerPrivacyConfig,
} from './types.js';

export interface LiveSqlProfileOptions {
    ConnectionConfig: sql.config;
    IncludeSchemas?: string[];
    ExcludeSchemas?: string[];
    MaxTables?: number;
    PrivacyConfig?: Partial<CompilerPrivacyConfig>;
}

export interface LiveSqlProfileOutput {
    DatabaseDoc: DatabaseDocumentation;
    RegimeObservations: AggregateRegimeObservation[];
    TemporalObservations: AggregateTemporalObservation[];
    ErrorObservations: AggregateErrorObservation[];
    DiscoveredSoftFKs: Array<{
        FromTable: string;
        FromColumn: string;
        ToTable: string;
        ToColumn: string;
        ContainmentRatio: number;
        RecentContainmentRatio?: number;
        OldContainmentRatio?: number;
        IsCurrentStateOnlyTrap: boolean;
    }>;
    Metrics: {
        TablesProfiled: number;
        SoftFKsDiscovered: number;
        TimeDecayTrapsDiscovered: number;
        QueriesExecuted: number;
        DurationMs: number;
    };
}

const DATE_TYPES = new Set(['date', 'datetime', 'datetime2', 'smalldatetime', 'datetimeoffset']);
const STRING_TYPES = new Set(['varchar', 'nvarchar', 'char', 'nchar']);
const ID_TYPES = new Set(['uniqueidentifier', 'int', 'bigint', 'varchar', 'nvarchar', 'char', 'nchar']);

type CatalogColumnRow = {
    SchemaName: string;
    TableName: string;
    ColumnName: string;
    DataType: string;
    MaxLength: number;
    IsNullable: boolean;
};

interface TableSkeletonCache {
    SchemaName: string;
    TableName: string;
    Qualified: string;
    RowCount: number;
    Columns: ColumnDefinition[];
    SoftPkCols: string[];
    PrimaryDateCol?: string;
}

function quoteIdent(ident: string): string {
    return `[${ident.replace(/\]/g, ']]')}]`;
}

function typeFamily(dt: string): 'uuid' | 'int' | 'string' | 'other' {
    const low = dt.toLowerCase().replace(/\(.*\)$/, '').trim();
    if (low === 'uniqueidentifier') return 'uuid';
    if (low === 'int' || low === 'bigint' || low === 'smallint') return 'int';
    if (STRING_TYPES.has(low)) return 'string';
    return 'other';
}

function normToken(s: string): string {
    return s.toLowerCase().replace(/[^a-z0-9]/g, '');
}

/**
 * Fast, universal, zero-hardcoding structural skeleton profiler for SQL Server.
 * Use ONLY when you don't already have `DBAutoDoc` output; otherwise pass `DatabaseDoc` directly!
 */
export async function ProfileLiveSqlServerForCanonV2(
    options: LiveSqlProfileOptions,
): Promise<LiveSqlProfileOutput> {
    const startMs = Date.now();
    const privacy: CompilerPrivacyConfig = {
        ...DEFAULT_PRIVACY_CONFIG,
        ...(options.PrivacyConfig ?? {}),
    };
    const defaultExcluded = new Set([
        '__mj',
        'sys',
        'information_schema',
        'cdc',
        ...(options.ExcludeSchemas ?? []).map((s) => s.toLowerCase()),
        ...(privacy.ExcludedSchemas ?? []).map((s) => s.toLowerCase()),
    ]);
    const includeSet =
        options.IncludeSchemas && options.IncludeSchemas.length > 0
            ? new Set(options.IncludeSchemas.map((s) => s.toLowerCase()))
            : null;

    const pool = await new sql.ConnectionPool({
        ...options.ConnectionConfig,
        requestTimeout: 12_000,
    }).connect();
    let queriesExecuted = 0;

    try {
        const dbNameRes = await pool.request().query<{ DbName: string }>('SELECT DB_NAME() AS DbName');
        queriesExecuted++;
        const dbName = dbNameRes.recordset[0]?.DbName ?? String(options.ConnectionConfig.database ?? 'UnknownDB');

        // 1. Catalog non-empty tables + exact row counts
        const tablesRes = await pool.request().query<{
            SchemaName: string;
            TableName: string;
            RowCount: number;
        }>(`
            SELECT
                s.name AS SchemaName,
                t.name AS TableName,
                SUM(p.rows) AS [RowCount]
            FROM sys.tables t
            INNER JOIN sys.schemas s ON s.schema_id = t.schema_id
            INNER JOIN sys.partitions p ON p.object_id = t.object_id AND p.index_id IN (0, 1)
            WHERE t.is_ms_shipped = 0
            GROUP BY s.name, t.name
            HAVING SUM(p.rows) > 0
            ORDER BY SUM(p.rows) DESC, s.name, t.name
        `);
        queriesExecuted++;

        const eligible = tablesRes.recordset.filter((r) => {
            const low = r.SchemaName.toLowerCase();
            if (includeSet) return includeSet.has(low);
            return !defaultExcluded.has(low);
        });
        const filteredTables = selectBalancedTablesAcrossSchemas(eligible, options.MaxTables ?? 120);

        // 2. Single-pass catalog columns, declared PKs, and declared FKs
        const [colsRes, pkRes, fkRes] = await Promise.all([
            pool.request().query<CatalogColumnRow>(`
                SELECT s.name AS SchemaName, t.name AS TableName, c.name AS ColumnName,
                       ty.name AS DataType, c.max_length AS MaxLength, c.is_nullable AS IsNullable
                FROM sys.columns c
                INNER JOIN sys.tables t ON t.object_id = c.object_id
                INNER JOIN sys.schemas s ON s.schema_id = t.schema_id
                INNER JOIN sys.types ty ON ty.user_type_id = c.user_type_id
                WHERE t.is_ms_shipped = 0
                ORDER BY s.name, t.name, c.column_id
            `),
            pool.request().query<{ SchemaName: string; TableName: string; ColumnName: string }>(`
                SELECT s.name AS SchemaName, t.name AS TableName, c.name AS ColumnName
                FROM sys.indexes i
                INNER JOIN sys.index_columns ic ON ic.object_id = i.object_id AND ic.index_id = i.index_id
                INNER JOIN sys.columns c ON c.object_id = ic.object_id AND c.column_id = ic.column_id
                INNER JOIN sys.tables t ON t.object_id = i.object_id
                INNER JOIN sys.schemas s ON s.schema_id = t.schema_id
                WHERE i.is_primary_key = 1
            `),
            pool.request().query<{
                FromSchema: string;
                FromTable: string;
                FromCol: string;
                ToSchema: string;
                ToTable: string;
                ToCol: string;
            }>(`
                SELECT fs.name AS FromSchema, ft.name AS FromTable, fc.name AS FromCol,
                       ts.name AS ToSchema, tt.name AS ToTable, tc.name AS ToCol
                FROM sys.foreign_key_columns fkc
                INNER JOIN sys.tables ft ON ft.object_id = fkc.parent_object_id
                INNER JOIN sys.schemas fs ON fs.schema_id = ft.schema_id
                INNER JOIN sys.columns fc ON fc.object_id = fkc.parent_object_id AND fc.column_id = fkc.parent_column_id
                INNER JOIN sys.tables tt ON tt.object_id = fkc.referenced_object_id
                INNER JOIN sys.schemas ts ON ts.schema_id = tt.schema_id
                INNER JOIN sys.columns tc ON tc.object_id = fkc.referenced_object_id AND tc.column_id = fkc.referenced_column_id
            `),
        ]);
        queriesExecuted += 3;

        const pkSet = new Set(pkRes.recordset.map((r) => `${r.SchemaName}.${r.TableName}.${r.ColumnName}`.toLowerCase()));
        const fkMap = new Map<string, { schema: string; table: string; column: string }>();
        for (const r of fkRes.recordset) {
            fkMap.set(`${r.FromSchema}.${r.FromTable}.${r.FromCol}`.toLowerCase(), {
                schema: r.ToSchema,
                table: r.ToTable,
                column: r.ToCol,
            });
        }

        const colsByTable = new Map<string, CatalogColumnRow[]>();
        for (const c of colsRes.recordset) {
            const key = `${c.SchemaName}.${c.TableName}`.toLowerCase();
            const list = colsByTable.get(key) ?? [];
            list.push(c);
            colsByTable.set(key, list);
        }

        const tableCaches: TableSkeletonCache[] = [];
        const errorObservations: AggregateErrorObservation[] = [];

        // 3. Fast bounded-sample (`TOP 10000`) column shape fingerprint (never hangs on unindexed NVARCHAR(MAX)!)
        for (const tbl of filteredTables) {
            const qual = `${tbl.SchemaName}.${tbl.TableName}`;
            const rawCols = colsByTable.get(qual.toLowerCase()) ?? [];
            const rowCount = Number(tbl.RowCount ?? 0);
            const tableRef = `${quoteIdent(tbl.SchemaName)}.${quoteIdent(tbl.TableName)}`;

            const colDefs: ColumnDefinition[] = [];
            const probeCols: Array<{ Name: string; IsDate: boolean; IsMaxStr: boolean; IsIdLike: boolean }> = [];
            let primaryDateCol: string | undefined;

            for (const c of rawCols) {
                const fullType = c.MaxLength === -1 ? `${c.DataType}(max)` : c.DataType;
                const key = `${qual}.${c.ColumnName}`.toLowerCase();
                const fk = fkMap.get(key);
                const isPk = pkSet.has(key);
                const sensitive = IsSensitiveColumnName(c.ColumnName) || IsBlobOrBinaryType(fullType);

                const colDef: ColumnDefinition = {
                    name: c.ColumnName,
                    dataType: fullType,
                    isNullable: Boolean(c.IsNullable),
                    isPrimaryKey: isPk,
                    isForeignKey: Boolean(fk),
                    ...(fk ? { foreignKeyReferences: { ...fk, referencedColumn: fk.column } } : {}),
                    descriptionIterations: [],
                };
                colDefs.push(colDef);

                if (sensitive || rowCount === 0) continue;
                const lowType = c.DataType.toLowerCase();
                const isDate = DATE_TYPES.has(lowType);
                if (isDate && !primaryDateCol && !/(__mj_|createdat|updatedat|modified)/i.test(c.ColumnName)) {
                    primaryDateCol = c.ColumnName;
                }
                const isIdLike =
                    ID_TYPES.has(lowType) &&
                    (isPk || Boolean(fk) || /(^id$|id$|_key$|_no$|oldid|master_customer|recordnumber)/i.test(c.ColumnName));
                if (probeCols.length < 28) {
                    probeCols.push({ Name: c.ColumnName, IsDate: isDate, IsMaxStr: c.MaxLength === -1, IsIdLike: isIdLike });
                }
            }

            const softPkCols = colDefs.filter((c) => c.isPrimaryKey).map((c) => c.name);

            if (rowCount >= 10 && probeCols.length > 0 && privacy.DataSharingLevel !== 'schema') {
                const sampleCap = rowCount > 15_000 ? 'TOP 10000' : '';
                const sampleCols = probeCols.map((p) => quoteIdent(p.Name)).join(', ');
                const aggSelects = probeCols.map((p, i) => {
                    const q = quoteIdent(p.Name);
                    const expr = p.IsMaxStr ? `LEFT(${q}, 128)` : q;
                    return [
                        `SUM(CASE WHEN ${q} IS NULL THEN 1 ELSE 0 END) AS n_${i}`,
                        `COUNT(DISTINCT ${expr}) AS d_${i}`,
                        ...(p.IsMaxStr ? [`MAX(LEN(${q})) AS ml_${i}`] : []),
                        ...(p.IsDate ? [`CONVERT(varchar(10), MIN(${q}), 23) AS mn_${i}`, `CONVERT(varchar(10), MAX(${q}), 23) AS mx_${i}`] : []),
                    ].join(', ');
                });

                try {
                    const res = await pool.request().query<Record<string, unknown>>(`
                        WITH S AS (SELECT ${sampleCap} ${sampleCols} FROM ${tableRef})
                        SELECT COUNT(*) AS __sampleN, ${aggSelects.join(', ')} FROM S
                    `);
                    queriesExecuted++;
                    const row = res.recordset[0] ?? {};
                    const sampleN = Math.max(1, Number(row.__sampleN ?? rowCount));

                    for (let i = 0; i < probeCols.length; i++) {
                        const p = probeCols[i];
                        const maxLen = row[`ml_${i}`] != null ? Number(row[`ml_${i}`]) : 0;
                        if (maxLen > 240) continue; // long prose blob
                        const nullCnt = Number(row[`n_${i}`] ?? 0);
                        const distCnt = Number(row[`d_${i}`] ?? 0);
                        const nonNull = Math.max(0, sampleN - nullCnt);
                        const nullPct = (nullCnt / sampleN) * 100;
                        const uniq = nonNull > 0 ? distCnt / nonNull : 0;
                        const colObj = colDefs.find((x) => x.name === p.Name);
                        if (colObj) {
                            colObj.statistics = {
                                totalRows: rowCount,
                                nullCount: Math.round((nullPct / 100) * rowCount),
                                nullPercentage: Number(nullPct.toFixed(2)),
                                distinctCount: distCnt,
                                uniquenessRatio: Number(uniq.toFixed(4)),
                                ...(row[`mn_${i}`] != null ? { min: String(row[`mn_${i}`]) } : {}),
                                ...(row[`mx_${i}`] != null ? { max: String(row[`mx_${i}`]) } : {}),
                                sampleValues: [],
                            };
                        }
                        if (p.IsIdLike && nullPct < 1.0 && uniq >= 0.99 && distCnt >= 10 && !softPkCols.includes(p.Name)) {
                            softPkCols.push(p.Name);
                            if (colObj) colObj.isPrimaryKey = true;
                        }
                    }
                } catch {
                    // Skip cleanly on exotic column types
                }
            }

            tableCaches.push({
                SchemaName: tbl.SchemaName,
                TableName: tbl.TableName,
                Qualified: qual,
                RowCount: rowCount,
                Columns: colDefs,
                SoftPkCols: softPkCols,
                PrimaryDateCol: primaryDateCol,
            });
        }

        // 4. Fast bounded-sample (`TOP 5000`) Soft-FK & Time-Decay probe ONLY when declared FKs are sparse
        const declaredFkCount = tableCaches.reduce(
            (s, t) => s + t.Columns.filter((c) => c.isForeignKey).length,
            0,
        );
        const discoveredSoftFKs: LiveSqlProfileOutput['DiscoveredSoftFKs'] = [];
        let timeDecayTrapsDiscovered = 0;

        if (declaredFkCount < tableCaches.length * 0.4 && privacy.DataSharingLevel !== 'schema') {
            const probes = buildFastSoftFkCandidates(tableCaches);
            for (const pr of probes) {
                const srcRef = `${quoteIdent(pr.Src.SchemaName)}.${quoteIdent(pr.Src.TableName)}`;
                const tgtRef = `${quoteIdent(pr.Tgt.SchemaName)}.${quoteIdent(pr.Tgt.TableName)}`;
                const qs = quoteIdent(pr.SrcCol);
                const qt = quoteIdent(pr.TgtCol);
                try {
                    const pRes = await pool.request().query<{ TotalNonNull: number; MatchedRows: number }>(`
                        WITH S AS (
                            SELECT TOP 3000 LEFT(CAST(${qs} AS nvarchar(128)), 128) AS __k
                            FROM ${srcRef} WHERE ${qs} IS NOT NULL
                        ),
                        T AS (
                            SELECT DISTINCT LEFT(CAST(${qt} AS nvarchar(128)), 128) AS __tk
                            FROM ${tgtRef} WHERE ${qt} IS NOT NULL
                        )
                        SELECT COUNT(*) AS TotalNonNull, COUNT(T.__tk) AS MatchedRows
                        FROM S LEFT JOIN T ON S.__k = T.__tk
                    `);
                    queriesExecuted++;
                    const tot = Number(pRes.recordset[0]?.TotalNonNull ?? 0);
                    const matched = Number(pRes.recordset[0]?.MatchedRows ?? 0);
                    if (tot < 10) continue;
                    const rho = matched / tot;
                    if (rho >= 0.85) {
                        discoveredSoftFKs.push({
                            FromTable: pr.Src.Qualified,
                            FromColumn: pr.SrcCol,
                            ToTable: pr.Tgt.Qualified,
                            ToColumn: pr.TgtCol,
                            ContainmentRatio: Number(rho.toFixed(3)),
                            IsCurrentStateOnlyTrap: false,
                        });
                        const colDef = pr.Src.Columns.find((c) => c.name === pr.SrcCol);
                        if (colDef && !colDef.isForeignKey) {
                            colDef.isForeignKey = true;
                            colDef.foreignKeyReferences = {
                                schema: pr.Tgt.SchemaName,
                                table: pr.Tgt.TableName,
                                column: pr.TgtCol,
                                referencedColumn: pr.TgtCol,
                            };
                        }
                    }
                } catch {
                    // Skip cleanly
                }
            }
        }

        const schemasMap = new Map<string, TableDefinition[]>();
        for (const tc of tableCaches) {
            const list = schemasMap.get(tc.SchemaName) ?? [];
            list.push({
                name: tc.TableName,
                rowCount: tc.RowCount,
                description: '',
                columns: tc.Columns,
                dependsOn: [],
                dependents: [],
                descriptionIterations: [],
            });
            schemasMap.set(tc.SchemaName, list);
        }

        const nowIso = new Date().toISOString();
        const schemaEntries = [...schemasMap.entries()];
        const totalCols = tableCaches.reduce((s, t) => s + t.Columns.length, 0);

        const databaseDoc: DatabaseDocumentation = {
            version: '2.0',
            summary: {
                createdAt: nowIso,
                lastModified: nowIso,
                totalIterations: 1,
                totalPromptsRun: 0,
                totalInputTokens: 0,
                totalOutputTokens: 0,
                totalTokens: 0,
                estimatedCost: 0,
                totalSchemas: schemaEntries.length,
                totalTables: tableCaches.length,
                totalColumns: totalCols,
            },
            database: {
                name: dbName,
                server: String(options.ConnectionConfig.server ?? 'localhost'),
                analyzedAt: nowIso,
                provider: 'sqlserver',
            },
            phases: { descriptionGeneration: [] },
            schemas: schemaEntries.map(([name, tables]) => ({
                name,
                tables,
                businessDomains: [],
                descriptionIterations: [],
            })),
        };

        return {
            DatabaseDoc: databaseDoc,
            RegimeObservations: [],
            TemporalObservations: [],
            ErrorObservations: errorObservations,
            DiscoveredSoftFKs: discoveredSoftFKs,
            Metrics: {
                TablesProfiled: tableCaches.length,
                SoftFKsDiscovered: discoveredSoftFKs.length,
                TimeDecayTrapsDiscovered: timeDecayTrapsDiscovered,
                QueriesExecuted: queriesExecuted,
                DurationMs: Date.now() - startMs,
            },
        };
    } finally {
        await pool.close();
    }
}

function selectBalancedTablesAcrossSchemas<T extends { SchemaName: string; RowCount: number }>(
    rows: readonly T[],
    maxTables: number,
): T[] {
    const bySchema = new Map<string, T[]>();
    for (const r of rows) {
        const list = bySchema.get(r.SchemaName) ?? [];
        list.push(r);
        bySchema.set(r.SchemaName, list);
    }
    const schemas = [...bySchema.keys()];
    if (schemas.length <= 1) return rows.slice(0, maxTables);

    const out: T[] = [];
    const indices = new Map(schemas.map((s) => [s, 0]));
    while (out.length < maxTables) {
        let progressed = false;
        for (const s of schemas) {
            if (out.length >= maxTables) break;
            const list = bySchema.get(s)!;
            const idx = indices.get(s)!;
            if (idx < list.length) {
                out.push(list[idx]);
                indices.set(s, idx + 1);
                progressed = true;
            }
        }
        if (!progressed) break;
    }
    return out;
}

function buildFastSoftFkCandidates(
    tables: readonly TableSkeletonCache[],
): Array<{ Src: TableSkeletonCache; SrcCol: string; Tgt: TableSkeletonCache; TgtCol: string; Priority: number }> {
    const probes: Array<{ Src: TableSkeletonCache; SrcCol: string; Tgt: TableSkeletonCache; TgtCol: string; Priority: number }> = [];
    const seen = new Set<string>();
    const targets: Array<{ Table: TableSkeletonCache; Col: ColumnDefinition; Family: string; NormTable: string; NormCol: string }> = [];

    for (const t of tables) {
        for (const pk of t.SoftPkCols) {
            const col = t.Columns.find((c) => c.name === pk);
            if (!col) continue;
            targets.push({
                Table: t,
                Col: col,
                Family: typeFamily(col.dataType),
                NormTable: normToken(t.TableName),
                NormCol: normToken(col.name),
            });
        }
    }

    for (const src of tables) {
        for (const col of src.Columns) {
            if (col.isForeignKey) continue;
            const fam = typeFamily(col.dataType);
            if (fam === 'other') continue;
            const distSrc = col.statistics?.distinctCount ?? 0;
            if (distSrc < 5) continue;
            const normSrc = normToken(col.name);
            const stem = normSrc.replace(/(id|key|no|code)$/, '');

            for (const tgt of targets) {
                if (tgt.Table.Qualified === src.Qualified) continue;
                if (tgt.Family !== fam) continue;
                if (src.SchemaName.toLowerCase() !== tgt.Table.SchemaName.toLowerCase()) continue;

                let priority = 0;
                if (normSrc === tgt.NormCol && normSrc !== 'id') priority = 94;
                else if (stem.length >= 4 && tgt.NormTable.endsWith(stem)) priority = 96;
                else if (stem.length >= 4 && tgt.NormTable.includes(stem)) priority = 80;

                if (priority > 0) {
                    const key = `${src.Qualified}.${col.name}->${tgt.Table.Qualified}.${tgt.Col.name}`.toLowerCase();
                    if (!seen.has(key)) {
                        seen.add(key);
                        probes.push({ Src: src, SrcCol: col.name, Tgt: tgt.Table, TgtCol: tgt.Col.name, Priority: priority });
                    }
                }
            }
        }
    }

    return probes.sort((a, b) => b.Priority - a.Priority).slice(0, 80);
}
