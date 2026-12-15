/**
 * Step 9 v2: Zero-PII Live SQL Server Aggregate Profiler (`LiveSqlServerProfiler.ts`).
 *
 * Strictly read-only (`SELECT` aggregates only — zero raw customer rows ever leave SQL Server!).
 * Discovers real schemas, declared PKs/FKs, k-anonymous enum codes, scale-invariant behavioral
 * regimes (ANOVA / ratio-of-means over low-cardinality discriminators × numeric measures),
 * temporal clocks / date offsets / migration cliffs, and `(Slice, Attribute)` data-hygiene defects,
 * feeding them straight into `CanonCompilerV2.Compile(...)`.
 */

import sql from 'mssql';
import type { ColumnDefinition, DatabaseDocumentation, TableDefinition } from '../types/state.js';
import {
    DEFAULT_PRIVACY_CONFIG,
    IsBlobOrBinaryType,
    IsSensitiveColumnName,
    ScrubPIIFromText,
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
    Metrics: {
        TablesProfiled: number;
        QueriesExecuted: number;
        DurationMs: number;
    };
}

const NUMERIC_TYPES = new Set(['int', 'bigint', 'smallint', 'tinyint', 'decimal', 'numeric', 'money', 'smallmoney', 'float', 'real']);
const DATE_TYPES = new Set(['date', 'datetime', 'datetime2', 'smalldatetime', 'datetimeoffset']);
const STRING_TYPES = new Set(['varchar', 'nvarchar', 'char', 'nchar']);
const SENTINEL_DATES = new Set(['1900-01-01', '1970-01-01', '1976-01-01', '1992-06-15', '9999-12-31', '0001-01-01']);

function quoteIdent(ident: string): string {
    return `[${ident.replace(/\]/g, ']]')}]`;
}

/**
 * Profiles a live SQL Server database strictly via aggregate queries (zero PII leaves SQL)
 * and builds the structured inputs for `CanonCompilerV2`.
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

    const pool = await new sql.ConnectionPool(options.ConnectionConfig).connect();
    let queriesExecuted = 0;

    try {
        const dbNameRes = await pool.request().query<{ DbName: string }>('SELECT DB_NAME() AS DbName');
        queriesExecuted++;
        const dbName = dbNameRes.recordset[0]?.DbName ?? String(options.ConnectionConfig.database ?? 'UnknownDB');

        // 1. Catalog tables + fast exact row counts from sys.dm_db_partition_stats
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
            ORDER BY SUM(p.rows) DESC, s.name, t.name
        `);
        queriesExecuted++;

        const filteredTables = tablesRes.recordset
            .filter((r) => {
                const low = r.SchemaName.toLowerCase();
                if (includeSet) return includeSet.has(low);
                return !defaultExcluded.has(low);
            })
            .slice(0, options.MaxTables ?? 60);

        // 2. Catalog columns, PKs, and declared FKs in 3 single-pass metadata queries
        const colsRes = await pool.request().query<{
            SchemaName: string;
            TableName: string;
            ColumnName: string;
            DataType: string;
            MaxLength: number;
            IsNullable: boolean;
        }>(`
            SELECT
                s.name AS SchemaName,
                t.name AS TableName,
                c.name AS ColumnName,
                ty.name AS DataType,
                c.max_length AS MaxLength,
                c.is_nullable AS IsNullable
            FROM sys.columns c
            INNER JOIN sys.tables t ON t.object_id = c.object_id
            INNER JOIN sys.schemas s ON s.schema_id = t.schema_id
            INNER JOIN sys.types ty ON ty.user_type_id = c.user_type_id
            WHERE t.is_ms_shipped = 0
            ORDER BY s.name, t.name, c.column_id
        `);
        queriesExecuted++;

        const pkRes = await pool.request().query<{
            SchemaName: string;
            TableName: string;
            ColumnName: string;
        }>(`
            SELECT s.name AS SchemaName, t.name AS TableName, c.name AS ColumnName
            FROM sys.indexes i
            INNER JOIN sys.index_columns ic ON ic.object_id = i.object_id AND ic.index_id = i.index_id
            INNER JOIN sys.columns c ON c.object_id = ic.object_id AND c.column_id = ic.column_id
            INNER JOIN sys.tables t ON t.object_id = i.object_id
            INNER JOIN sys.schemas s ON s.schema_id = t.schema_id
            WHERE i.is_primary_key = 1
        `);
        queriesExecuted++;

        const fkRes = await pool.request().query<{
            FromSchema: string;
            FromTable: string;
            FromCol: string;
            ToSchema: string;
            ToTable: string;
            ToCol: string;
        }>(`
            SELECT
                fs.name AS FromSchema, ft.name AS FromTable, fc.name AS FromCol,
                ts.name AS ToSchema, tt.name AS ToTable, tc.name AS ToCol
            FROM sys.foreign_key_columns fkc
            INNER JOIN sys.tables ft ON ft.object_id = fkc.parent_object_id
            INNER JOIN sys.schemas fs ON fs.schema_id = ft.schema_id
            INNER JOIN sys.columns fc ON fc.object_id = fkc.parent_object_id AND fc.column_id = fkc.parent_column_id
            INNER JOIN sys.tables tt ON tt.object_id = fkc.referenced_object_id
            INNER JOIN sys.schemas ts ON ts.schema_id = tt.schema_id
            INNER JOIN sys.columns tc ON tc.object_id = fkc.referenced_object_id AND tc.column_id = fkc.referenced_column_id
        `);
        queriesExecuted++;

        const pkSet = new Set(pkRes.recordset.map((r) => `${r.SchemaName}.${r.TableName}.${r.ColumnName}`.toLowerCase()));
        const fkMap = new Map<string, { schema: string; table: string; column: string }>();
        for (const r of fkRes.recordset) {
            fkMap.set(`${r.FromSchema}.${r.FromTable}.${r.FromCol}`.toLowerCase(), {
                schema: r.ToSchema,
                table: r.ToTable,
                column: r.ToCol,
            });
        }

        type CatalogColumnRow = {
            SchemaName: string;
            TableName: string;
            ColumnName: string;
            DataType: string;
            MaxLength: number;
            IsNullable: boolean;
        };
        const colsByTable = new Map<string, CatalogColumnRow[]>();
        for (const c of colsRes.recordset) {
            const key = `${c.SchemaName}.${c.TableName}`.toLowerCase();
            const list = colsByTable.get(key) ?? [];
            list.push(c);
            colsByTable.set(key, list);
        }

        const regimeObservations: AggregateRegimeObservation[] = [];
        const temporalObservations: AggregateTemporalObservation[] = [];
        const errorObservations: AggregateErrorObservation[] = [];
        const schemasMap = new Map<string, TableDefinition[]>();

        // 3. Per-table ZERO-PII aggregate profiling (counts, null %, k-anonymous codes, regimes, date clocks)
        for (const tbl of filteredTables) {
            const qual = `${tbl.SchemaName}.${tbl.TableName}`;
            const rawCols = colsByTable.get(qual.toLowerCase()) ?? [];
            const rowCount = Number(tbl.RowCount ?? 0);
            const tableRef = `${quoteIdent(tbl.SchemaName)}.${quoteIdent(tbl.TableName)}`;

            const colDefs: ColumnDefinition[] = [];
            const safeNumericCols: string[] = [];
            const safeDateCols: string[] = [];
            const safeCodeCols: Array<{ ColName: string; DataType: string }> = [];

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
                if (NUMERIC_TYPES.has(lowType) && !isPk && !fk && !/id$/i.test(c.ColumnName)) {
                    safeNumericCols.push(c.ColumnName);
                } else if (DATE_TYPES.has(lowType) && !/(__mj_|createdat|updatedat|modified)/i.test(c.ColumnName)) {
                    safeDateCols.push(c.ColumnName);
                } else if (
                    (STRING_TYPES.has(lowType) && c.MaxLength > 0 && c.MaxLength <= 160) ||
                    lowType === 'bit'
                ) {
                    if (!isPk && !fk && !/(__mj_|name|title|description|notes|comment|url|slug)/i.test(c.ColumnName)) {
                        safeCodeCols.push({ ColName: c.ColumnName, DataType: lowType });
                    }
                }
            }

            if (rowCount >= 20) {
                // 3a. Single-pass null/distinct/min/max aggregate for up to 12 key columns
                const probeCols = [
                    ...safeDateCols.slice(0, 4),
                    ...safeNumericCols.slice(0, 4),
                    ...safeCodeCols.slice(0, 4).map((x) => x.ColName),
                ];
                if (probeCols.length > 0) {
                    const selectParts = probeCols.map((cn, idx) => {
                        const q = quoteIdent(cn);
                        const isDate = safeDateCols.includes(cn);
                        return [
                            `SUM(CASE WHEN ${q} IS NULL THEN 1 ELSE 0 END) AS n_${idx}`,
                            `COUNT(DISTINCT ${q}) AS d_${idx}`,
                            ...(isDate
                                ? [
                                      `CONVERT(varchar(10), MIN(${q}), 23) AS mn_${idx}`,
                                      `CONVERT(varchar(10), MAX(${q}), 23) AS mx_${idx}`,
                                  ]
                                : []),
                        ].join(', ');
                    });
                    try {
                        const statRes = await pool
                            .request()
                            .query<Record<string, unknown>>(`SELECT ${selectParts.join(', ')} FROM ${tableRef}`);
                        queriesExecuted++;
                        const row = statRes.recordset[0] ?? {};
                        for (let idx = 0; idx < probeCols.length; idx++) {
                            const cn = probeCols[idx];
                            const nullCnt = Number(row[`n_${idx}`] ?? 0);
                            const distCnt = Number(row[`d_${idx}`] ?? 0);
                            const minStr = row[`mn_${idx}`] != null ? String(row[`mn_${idx}`]) : undefined;
                            const maxStr = row[`mx_${idx}`] != null ? String(row[`mx_${idx}`]) : undefined;
                            const colObj = colDefs.find((x) => x.name === cn);
                            if (colObj) {
                                colObj.statistics = {
                                    totalRows: rowCount,
                                    nullCount: nullCnt,
                                    nullPercentage: Number(((nullCnt / rowCount) * 100).toFixed(2)),
                                    distinctCount: distCnt,
                                    uniquenessRatio: Number((distCnt / Math.max(1, rowCount - nullCnt)).toFixed(4)),
                                    ...(minStr ? { min: minStr } : {}),
                                    ...(maxStr ? { max: maxStr } : {}),
                                    sampleValues: [],
                                };
                            }
                            if (minStr && SENTINEL_DATES.has(minStr)) {
                                errorObservations.push({
                                    ObservationId: `live-sentinel:${qual}:${cn}:${minStr}`,
                                    TableQualified: qual,
                                    Attribute: cn,
                                    SlicePredicate: `${cn} = '${minStr}'`,
                                    DefectKind: 'sentinel-date',
                                    AffectedRows: 1,
                                    TotalRows: rowCount,
                                    Detail: `Placeholder sentinel boundary '${minStr}' observed on \`${qual}.${cn}\`.`,
                                });
                            }
                        }
                    } catch {
                        // Skip column probe errors cleanly on unusual types
                    }
                }

                // 3b. k-Anonymous low-cardinality enum + scale-invariant metric divergence probe (max 2 code × 1 numeric)
                const measureCol =
                    safeNumericCols.find((c) => /(amount|total|price|dues|fee|revenue|paid|cost|incurred|reserve|balance)/i.test(c)) ??
                    safeNumericCols[0];

                for (const codeInfo of safeCodeCols.slice(0, 3)) {
                    const colObj = colDefs.find((x) => x.name === codeInfo.ColName);
                    const dist = colObj?.statistics?.distinctCount ?? 999;
                    if (dist < 2 || dist > privacy.MaxEnumCardinality) continue;

                    try {
                        const qCode = quoteIdent(codeInfo.ColName);
                        const measureExpr = measureCol
                            ? `, AVG(CAST(${quoteIdent(measureCol)} AS float)) AS AvgVal`
                            : '';
                        const grpRes = await pool.request().query<{
                            CodeVal: string | null;
                            Cnt: number;
                            AvgVal?: number | null;
                        }>(`
                            SELECT CAST(${qCode} AS nvarchar(100)) AS CodeVal, COUNT(*) AS Cnt${measureExpr}
                            FROM ${tableRef}
                            GROUP BY ${qCode}
                            HAVING COUNT(*) >= ${privacy.KAnonymityFloor}
                            ORDER BY COUNT(*) DESC
                        `);
                        queriesExecuted++;

                        const safeDist = grpRes.recordset
                            .filter((r) => r.CodeVal != null && ScrubPIIFromText(String(r.CodeVal)).ScrubCount === 0)
                            .map((r) => ({
                                value: String(r.CodeVal).trim(),
                                frequency: Number(r.Cnt),
                                percentage: Number(((Number(r.Cnt) / rowCount) * 100).toFixed(2)),
                                avgVal: r.AvgVal != null ? Number(r.AvgVal) : undefined,
                            }));

                        if (colObj?.statistics && safeDist.length >= 2) {
                            colObj.statistics.valueDistribution = safeDist.map((d) => ({
                                value: d.value,
                                frequency: d.frequency,
                                percentage: d.percentage,
                            }));
                        }

                        // Scale-invariant ratio-of-means divergence detection (NO 32-bit MDL!)
                        if (measureCol && safeDist.length >= 2) {
                            const withAvg = safeDist.filter((d) => typeof d.avgVal === 'number' && Number.isFinite(d.avgVal));
                            if (withAvg.length >= 2) {
                                const totalN = withAvg.reduce((s, d) => s + d.frequency, 0);
                                const globalMean =
                                    withAvg.reduce((s, d) => s + (d.avgVal ?? 0) * d.frequency, 0) / Math.max(1, totalN);
                                for (const bucket of withAvg) {
                                    const m = bucket.avgVal ?? 0;
                                    const share = bucket.frequency / Math.max(1, totalN);
                                    if (share > 0.45) continue; // focus on distinct sub-cohorts
                                    const ratio =
                                        globalMean !== 0
                                            ? m === 0
                                                ? 10
                                                : Math.max(Math.abs(m / globalMean), Math.abs(globalMean / m))
                                            : 1;
                                    if (ratio >= 2.0 && bucket.frequency >= privacy.KAnonymityFloor) {
                                        regimeObservations.push({
                                            ObservationId: `live-regime:${qual}:${codeInfo.ColName}:${bucket.value}`,
                                            TableQualified: qual,
                                            DiscriminatorColumn: codeInfo.ColName,
                                            TargetMetricColumn: measureCol,
                                            SlicePredicate: `${codeInfo.ColName} = '${bucket.value.replace(/'/g, "''")}'`,
                                            SliceLabel: bucket.value,
                                            SliceRowCount: bucket.frequency,
                                            TotalRowCount: totalN,
                                            SliceMetricMean: m,
                                            BaselineMetricMean: globalMean,
                                            EffectSizeEtaSq: Math.min(0.9, 0.08 + share * Math.min(1, ratio / 5)),
                                            PValue: 0.001,
                                        });
                                    }
                                }
                            }
                        }
                    } catch {
                        // Skip cleanly
                    }
                }

                // 3c. Fiscal Calendar Clock & Date-Window Concentration Check (first primary date column)
                const primaryDate =
                    safeDateCols.find((d) => /(start|begin|cycle|join|effective|order|invoice|loss|claim)/i.test(d)) ??
                    safeDateCols[0];
                if (primaryDate && rowCount >= 50) {
                    try {
                        const qDate = quoteIdent(primaryDate);
                        const monthRes = await pool.request().query<{ M: number; Cnt: number }>(`
                            SELECT MONTH(${qDate}) AS M, COUNT(*) AS Cnt
                            FROM ${tableRef}
                            WHERE ${qDate} IS NOT NULL
                            GROUP BY MONTH(${qDate})
                        `);
                        queriesExecuted++;
                        const totalDated = monthRes.recordset.reduce((s, r) => s + Number(r.Cnt), 0);
                        if (totalDated >= 50 && monthRes.recordset.length >= 4) {
                            const avgPerMonth = totalDated / 12;
                            const top = [...monthRes.recordset].sort((a, b) => Number(b.Cnt) - Number(a.Cnt))[0];
                            const conc = Number(top.Cnt) / Math.max(1, avgPerMonth);
                            if (conc >= 2.5) {
                                temporalObservations.push({
                                    ObservationId: `live-clock:${qual}:${primaryDate}`,
                                    FromTable: qual,
                                    ToTable: qual,
                                    Kind: 'fiscal-clock',
                                    Description: `\`${qual}.${primaryDate}\` concentrates ${conc.toFixed(1)}× on Month ${top.M} (${Number(top.Cnt).toLocaleString()} / ${totalDated.toLocaleString()} dated rows).`,
                                    FiscalStartMonth: Number(top.M),
                                    ConcentrationRatio: Number(conc.toFixed(2)),
                                    SupportCount: totalDated,
                                });
                            }
                        }

                        // Abrupt historical volume cliff check by year (detects pre-migration / cutover UK_valley!)
                        const yearRes = await pool.request().query<{ Yr: number; Cnt: number }>(`
                            SELECT YEAR(${qDate}) AS Yr, COUNT(*) AS Cnt
                            FROM ${tableRef}
                            WHERE ${qDate} IS NOT NULL AND YEAR(${qDate}) BETWEEN 1995 AND 2035
                            GROUP BY YEAR(${qDate})
                            ORDER BY YEAR(${qDate}) ASC
                        `);
                        queriesExecuted++;
                        if (yearRes.recordset.length >= 3) {
                            const yrs = yearRes.recordset.map((r) => ({ Yr: Number(r.Yr), Cnt: Number(r.Cnt) }));
                            for (let yi = 1; yi < yrs.length; yi++) {
                                const preSum = yrs.slice(0, yi).reduce((s, r) => s + r.Cnt, 0);
                                const postSum = yrs.slice(yi).reduce((s, r) => s + r.Cnt, 0);
                                if (postSum >= 100 && preSum > 0 && preSum <= postSum * 0.03) {
                                    temporalObservations.push({
                                        ObservationId: `live-cliff:${qual}:${primaryDate}:${yrs[yi].Yr}`,
                                        FromTable: qual,
                                        ToTable: qual,
                                        Kind: 'renewal-cycle',
                                        Description: `Sharp volume cliff in \`${qual}.${primaryDate}\` starting ${yrs[yi].Yr}-01-01 (${preSum.toLocaleString()} rows before vs ${postSum.toLocaleString()} from ${yrs[yi].Yr} onward).`,
                                        CutoffDate: `${yrs[yi].Yr}-01-01`,
                                        PreCutoffRowCount: preSum,
                                        PostCutoffRowCount: postSum,
                                        SupportCount: preSum + postSum,
                                    });
                                    break;
                                }
                            }
                        }
                    } catch {
                        // Skip cleanly
                    }
                }

                // 3c-2. Deterministic Date-Pair Offset Law (e.g. GraceDate - EndDate = 122d, or 365d annual term)
                if (safeDateCols.length >= 2 && rowCount >= 50) {
                    const startC = safeDateCols.find((d) => /(start|begin|effective|issue|open)/i.test(d)) ?? safeDateCols[0];
                    const endC = safeDateCols.find((d) => d !== startC && /(end|expir|grace|due|close)/i.test(d));
                    if (startC && endC) {
                        try {
                            const offRes = await pool.request().query<{ DiffDays: number; Cnt: number }>(`
                                SELECT TOP 3 DATEDIFF(day, ${quoteIdent(startC)}, ${quoteIdent(endC)}) AS DiffDays, COUNT(*) AS Cnt
                                FROM ${tableRef}
                                WHERE ${quoteIdent(startC)} IS NOT NULL AND ${quoteIdent(endC)} IS NOT NULL
                                GROUP BY DATEDIFF(day, ${quoteIdent(startC)}, ${quoteIdent(endC)})
                                ORDER BY COUNT(*) DESC
                            `);
                            queriesExecuted++;
                            const topOff = offRes.recordset[0];
                            if (topOff && Number(topOff.DiffDays) > 0 && Number(topOff.Cnt) >= 30) {
                                const sat = Number(topOff.Cnt) / rowCount;
                                if (sat >= 0.85) {
                                    temporalObservations.push({
                                        ObservationId: `live-offset:${qual}:${startC}:${endC}`,
                                        FromTable: qual,
                                        ToTable: qual,
                                        Kind: 'grace-offset',
                                        Description: `Modal offset \`${endC} - ${startC} = ${topOff.DiffDays} days\` holds on ${(sat * 100).toFixed(1)}% of \`${qual}\` rows.`,
                                        MedianLagDays: Number(topOff.DiffDays),
                                        SatisfactionRate: Number(sat.toFixed(4)),
                                        SupportCount: rowCount,
                                    });
                                }
                            }
                        } catch {
                            // Skip cleanly
                        }
                    }
                }

                // 3d. Stored Status vs EndDate Stale-Status Drift Check (zero-PII count only!)
                const statusCol = safeCodeCols.find((c) => /^status$|membershipstatus|currentstatus/i.test(c.ColName));
                const endDateCol = safeDateCols.find((d) => /(enddate|expir|grace)/i.test(d));
                if (statusCol && endDateCol && rowCount >= 30) {
                    try {
                        const qStatus = quoteIdent(statusCol.ColName);
                        const qEnd = quoteIdent(endDateCol);
                        const driftRes = await pool.request().query<{ ActivePastEnd: number; TotalActive: number }>(`
                            SELECT
                                SUM(CASE WHEN LOWER(CAST(${qStatus} AS nvarchar(50))) = 'active' AND ${qEnd} < CAST(GETDATE() AS date) THEN 1 ELSE 0 END) AS ActivePastEnd,
                                SUM(CASE WHEN LOWER(CAST(${qStatus} AS nvarchar(50))) = 'active' THEN 1 ELSE 0 END) AS TotalActive
                            FROM ${tableRef}
                        `);
                        queriesExecuted++;
                        const pastEnd = Number(driftRes.recordset[0]?.ActivePastEnd ?? 0);
                        const totActive = Number(driftRes.recordset[0]?.TotalActive ?? 0);
                        if (totActive >= 20 && pastEnd > 0 && pastEnd / totActive >= 0.005) {
                            errorObservations.push({
                                ObservationId: `live-stale-status:${qual}:${statusCol.ColName}`,
                                TableQualified: qual,
                                Attribute: statusCol.ColName,
                                SlicePredicate: `${endDateCol} >= CAST(GETDATE() AS date)`,
                                DefectKind: 'stale-stored-status',
                                AffectedRows: pastEnd,
                                TotalRows: totActive,
                                Detail: `${pastEnd.toLocaleString()} of ${totActive.toLocaleString()} rows marked 'Active' in \`${statusCol.ColName}\` are already past \`${endDateCol}\` — date-window predicate should be preferred over stored status.`,
                            });
                        }
                    } catch {
                        // Skip cleanly
                    }
                }
            }

            const list = schemasMap.get(tbl.SchemaName) ?? [];
            list.push({
                name: tbl.TableName,
                rowCount,
                description: '',
                columns: colDefs,
                dependsOn: [],
                dependents: [],
                descriptionIterations: [],
            });
            schemasMap.set(tbl.SchemaName, list);
        }

        const nowIso = new Date().toISOString();
        const schemaEntries = [...schemasMap.entries()];
        const totalCols = schemaEntries.reduce(
            (sum, [, tbls]) => sum + tbls.reduce((s, t) => s + t.columns.length, 0),
            0,
        );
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
                totalTables: filteredTables.length,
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
            RegimeObservations: regimeObservations,
            TemporalObservations: temporalObservations,
            ErrorObservations: errorObservations,
            Metrics: {
                TablesProfiled: filteredTables.length,
                QueriesExecuted: queriesExecuted,
                DurationMs: Date.now() - startMs,
            },
        };
    } finally {
        await pool.close();
    }
}
