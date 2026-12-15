/**
 * Step 9 v2 (Converged) — Live SQL Server Stage-2A Shannon Information Field Profiler.
 *
 * Strictly read-only, zero-PII (`k >= 10`), global-cached across overlapping Quotient Parts:
 *   1. Scans every unique table ONCE (`TOP 100000` bounded sample on mega-tables `> 150k` rows)
 *      to compute Univariate Entropy Residuals, Ordered Temporal Kinks, and in-RAM key sketches.
 *   2. Discovers candidate join edges via in-RAM key-sketch overlap guarded against spurious
 *      sequential-integer PK collisions (`ShouldTestNumericKeyPair`), then verifies exact edge
 *      survival via `LEFT JOIN (SELECT DISTINCT ...)` (never correlated `EXISTS`!).
 *   3. Computes intra-table, edge-survival (`E_{u->v}`), and 1-hop lifted catalog/hub functional
 *      dependencies (`I(X;Y)`, `H(Y|X)`, `U`, `AsymmetricSpreadBits`) via `AnalyzeContingencyInformation`,
 *      prioritizing binary `BIT` flags (`H_norm + 0.30 * isBit`) so asymmetric flags never starve.
 */

import sql from 'mssql';
import type { QuotientGraphV2 } from './InfoMapQuotientBuilder.js';
import { IsSensitiveColumnName } from './Sanitizer.js';
import {
    AnalyzeContingencyInformation,
    ComputeUnivariateEntropyResidual,
    DetectOrderedTemporalKinks,
    IsExcludedFromCategoricalProfiling,
    type BucketCount,
    type FunctionalInfoSignal,
    type OrgInformationField,
    type PartInformationField,
    type TemporalRegimeKink,
    type UnivariateEntropySignal,
    type VerifiedEdgeSurvival,
} from './ShannonInformationField.js';

export interface SqlServerInfoFieldOptions {
    /** Minimum k-anonymity floor for any bucket label (default 10). */
    KFloor?: number;
    /** Row threshold above which tables use bounded `TOP 100000` sampling (default 150000). */
    MegaTableRowThreshold?: number;
    /** Concurrency for global per-table profiling (default 6). */
    TableConcurrency?: number;
    /** Maximum verified edges evaluated per Part (default 18). */
    MaxEdgesPerPart?: number;
}

interface SqlColumnMeta {
    Name: string;
    DataType: string;
    MaxLen: number;
    IsNumeric: boolean;
    IsDate: boolean;
    IsBit: boolean;
    IsString: boolean;
    IsGuid: boolean;
    IsIdLike: boolean;
}

interface ColumnSummary {
    Col: SqlColumnMeta;
    NonNullRows: number;
    DistinctCount: number;
    NullPct: number;
    AvgLen?: number;
    MinVal?: string;
    MaxVal?: string;
    EntropyBits: number;
    NormEntropy: number;
    IsDeadOrConstant: boolean;
    IsKeyCandidate: boolean;
    IsLowCardAttr: boolean;
    IsPartialNullable: boolean;
}

interface CachedTableProfile {
    Table: string;
    Rows: number;
    Cols: SqlColumnMeta[];
    Summaries: Map<string, ColumnSummary>;
    UnivariateSignals: UnivariateEntropySignal[];
    TemporalKinks: TemporalRegimeKink[];
    Sketches: Array<{ Col: SqlColumnMeta; IsKeyCandidate: boolean; Keys: Set<string> }>;
}

const NUMERIC_TYPES = new Set([
    'int', 'bigint', 'smallint', 'tinyint', 'decimal', 'numeric', 'float', 'real', 'money', 'smallmoney',
]);
const DATE_TYPES = new Set(['date', 'datetime', 'datetime2', 'smalldatetime', 'datetimeoffset']);
const STRING_TYPES = new Set(['varchar', 'nvarchar', 'char', 'nchar', 'text', 'ntext']);
const SKIP_TYPES = new Set([
    'image', 'varbinary', 'binary', 'xml', 'geography', 'geometry', 'hierarchyid', 'timestamp', 'rowversion',
]);

function quoteIdent(name: string): string {
    return `[${name.replace(/\]/g, ']]')}]`;
}

function quoteTable(qualified: string): string {
    const cleaned = qualified.replace(/[\[\]]/g, '');
    const dot = cleaned.indexOf('.');
    const schema = dot === -1 ? 'dbo' : cleaned.slice(0, dot);
    const tbl = dot === -1 ? cleaned : cleaned.slice(dot + 1);
    return `${quoteIdent(schema)}.${quoteIdent(tbl)}`;
}

function isIdLikeColumn(name: string, dataType: string): boolean {
    if (dataType === 'uniqueidentifier') return true;
    const upper = name.toUpperCase();
    return (
        upper === 'ID' ||
        upper.endsWith('ID') ||
        upper.endsWith('_ID') ||
        upper.endsWith('NUMBER') ||
        upper.endsWith('NO') ||
        upper.endsWith('_NO') ||
        upper.endsWith('KEY')
    );
}

function castKeyExpr(alias: string, col: SqlColumnMeta): string {
    const ref = `${alias}.${quoteIdent(col.Name)}`;
    if (col.IsString) return col.MaxLen === -1 || col.MaxLen > 128 ? `LEFT(${ref}, 128)` : ref;
    return `CAST(${ref} AS nvarchar(128))`;
}

function groupExpr(alias: string, col: SqlColumnMeta): string {
    const ref = `${alias}.${quoteIdent(col.Name)}`;
    if (col.IsDate) return `CONVERT(varchar(10), ${ref}, 120)`;
    if (col.IsString) return col.MaxLen === -1 || col.MaxLen > 80 ? `LEFT(${ref}, 80)` : ref;
    return `CAST(${ref} AS nvarchar(80))`;
}

/**
 * Pure anti-collision guard preventing sequential integer surrogate PKs on unrelated tables
 * (e.g., `VehicleID = 1..20` vs `SurveyID = 1..20`) from creating false empirical join edges.
 */
export function ShouldTestNumericKeyPair(
    colNameA: string,
    colNameB: string,
    sketchSizeA: number,
    sketchSizeB: number,
): boolean {
    const normA = colNameA.toLowerCase().replace(/_/g, '');
    const normB = colNameB.toLowerCase().replace(/_/g, '');
    if (normA === normB && normA !== 'id') return true;
    if (sketchSizeA < 15 && sketchSizeB < 15) return false;
    const stemA = normA.replace(/(?:id|no|number|key)$/, '');
    const stemB = normB.replace(/(?:id|no|number|key)$/, '');
    return stemA.length >= 3 && stemB.length >= 3 && (stemA.includes(stemB) || stemB.includes(stemA));
}

async function profileSingleTable(
    pool: sql.ConnectionPool,
    qualifiedTable: string,
    kFloor: number,
    megaThreshold: number,
): Promise<CachedTableProfile> {
    const cleaned = qualifiedTable.replace(/[\[\]]/g, '');
    const dot = cleaned.indexOf('.');
    const schema = dot === -1 ? 'dbo' : cleaned.slice(0, dot);
    const table = dot === -1 ? cleaned : cleaned.slice(dot + 1);

    const [rowRes, colRes] = await Promise.all([
        pool.request().input('s', sql.NVarChar, schema).input('t', sql.NVarChar, table).query(`
            SELECT SUM(p.rows) AS n FROM sys.tables t
            JOIN sys.schemas s ON s.schema_id = t.schema_id
            JOIN sys.partitions p ON p.object_id = t.object_id AND p.index_id IN (0, 1)
            WHERE s.name = @s AND t.name = @t
        `),
        pool.request().input('s', sql.NVarChar, schema).input('t', sql.NVarChar, table).query(`
            SELECT c.name AS ColumnName, ty.name AS DataType, c.max_length AS MaxLen
            FROM sys.columns c
            JOIN sys.tables t ON t.object_id = c.object_id
            JOIN sys.schemas s ON s.schema_id = t.schema_id
            JOIN sys.types ty ON ty.user_type_id = c.user_type_id
            WHERE s.name = @s AND t.name = @t
            ORDER BY c.column_id
        `),
    ]);

    const rows = Number(rowRes.recordset[0]?.n ?? 0);
    const cols: SqlColumnMeta[] = [];
    for (const r of colRes.recordset as Array<{ ColumnName: string; DataType: string; MaxLen: number }>) {
        if (IsSensitiveColumnName(r.ColumnName)) continue;
        const dt = r.DataType.toLowerCase();
        if (SKIP_TYPES.has(dt)) continue;
        cols.push({
            Name: r.ColumnName,
            DataType: dt,
            MaxLen: Number(r.MaxLen),
            IsNumeric: NUMERIC_TYPES.has(dt),
            IsDate: DATE_TYPES.has(dt),
            IsBit: dt === 'bit',
            IsString: STRING_TYPES.has(dt),
            IsGuid: dt === 'uniqueidentifier',
            IsIdLike: isIdLikeColumn(r.ColumnName, dt),
        });
    }

    const summaries = new Map<string, ColumnSummary>();
    if (rows === 0 || cols.length === 0) {
        return { Table: qualifiedTable, Rows: rows, Cols: cols, Summaries: summaries, UnivariateSignals: [], TemporalKinks: [], Sketches: [] };
    }

    const qt = quoteTable(qualifiedTable);
    const sampled = rows > megaThreshold;
    const srcExpr = sampled ? `(SELECT TOP 100000 * FROM ${qt})` : qt;
    const effRows = sampled ? 100_000 : rows;

    const baseStats = new Map<string, { nn: number; dist: number; minV?: string; maxV?: string; avgLen?: number }>();
    for (let i = 0; i < cols.length; i += 14) {
        const chunk = cols.slice(i, i + 14);
        const selects: string[] = [];
        chunk.forEach((c, idx) => {
            const ref = quoteIdent(c.Name);
            const g = groupExpr('t', c);
            selects.push(`COUNT(${ref}) AS nn_${idx}`);
            if (c.IsBit) {
                selects.push(`COUNT(DISTINCT CAST(${ref} AS tinyint)) AS d_${idx}`);
            } else if (c.IsNumeric) {
                selects.push(`COUNT(DISTINCT ${ref}) AS d_${idx}`);
                selects.push(`CAST(MIN(${ref}) AS nvarchar(40)) AS mn_${idx}`);
                selects.push(`CAST(MAX(${ref}) AS nvarchar(40)) AS mx_${idx}`);
            } else if (c.IsDate) {
                selects.push(`COUNT(DISTINCT CONVERT(varchar(10), ${ref}, 120)) AS d_${idx}`);
                selects.push(`CONVERT(varchar(10), MIN(${ref}), 120) AS mn_${idx}`);
                selects.push(`CONVERT(varchar(10), MAX(${ref}), 120) AS mx_${idx}`);
            } else if (c.IsString) {
                selects.push(`COUNT(DISTINCT ${g}) AS d_${idx}`);
                selects.push(`AVG(CAST(LEN(${ref}) AS float)) AS al_${idx}`);
            } else {
                selects.push(`COUNT(DISTINCT ${g}) AS d_${idx}`);
            }
        });
        try {
            const r = await pool.request().query(`SELECT ${selects.join(', ')} FROM ${srcExpr} t`);
            const row = (r.recordset[0] ?? {}) as Record<string, unknown>;
            chunk.forEach((c, idx) => {
                baseStats.set(c.Name, {
                    nn: Number(row[`nn_${idx}`] ?? 0),
                    dist: Number(row[`d_${idx}`] ?? 0),
                    minV: row[`mn_${idx}`] != null ? String(row[`mn_${idx}`]) : undefined,
                    maxV: row[`mx_${idx}`] != null ? String(row[`mx_${idx}`]) : undefined,
                    avgLen: row[`al_${idx}`] != null ? Number(row[`al_${idx}`]) : undefined,
                });
            });
        } catch {
            for (const c of chunk) {
                try {
                    const r = await pool.request().query(`SELECT COUNT(${quoteIdent(c.Name)}) AS nn, COUNT(DISTINCT ${groupExpr('t', c)}) AS d FROM ${srcExpr} t`);
                    baseStats.set(c.Name, { nn: Number(r.recordset[0]?.nn ?? 0), dist: Number(r.recordset[0]?.d ?? 0) });
                } catch {
                    baseStats.set(c.Name, { nn: 0, dist: 0 });
                }
            }
        }
    }

    const univariateSignals: UnivariateEntropySignal[] = [];
    const temporalKinks: TemporalRegimeKink[] = [];
    let topKQueries = 0;
    let kinkQueries = 0;

    for (const c of cols) {
        const st = baseStats.get(c.Name) ?? { nn: 0, dist: 0 };
        const nullPct = effRows > 0 ? Number(((effRows - st.nn) / effRows).toFixed(4)) : 1;
        const isDead = st.nn === 0 || st.dist <= 1;
        const isNoiseText = IsExcludedFromCategoricalProfiling(c.Name) || (c.IsString && (st.avgLen ?? 0) > 42);
        const isKeyCandidate =
            st.nn > 0 &&
            st.dist / Math.max(1, st.nn) >= 0.92 &&
            (c.IsIdLike || c.IsGuid || (c.IsString && st.dist >= 10 && (st.avgLen ?? 0) <= 45));
        const isLowCardAttr =
            !isDead &&
            !isNoiseText &&
            !c.IsGuid &&
            !c.IsDate &&
            effRows >= 25 &&
            st.dist >= 2 &&
            st.dist <= 30 &&
            st.dist / Math.max(1, st.nn) <= 0.35 &&
            (!c.IsIdLike || st.dist <= 12);
        const isPartialNullable = nullPct >= 0.002 && nullPct <= 0.998 && !IsExcludedFromCategoricalProfiling(c.Name);

        let topBuckets: BucketCount[] = [];
        let entropyBits = 0;
        let normEntropy = 0;

        if (!isDead && effRows >= kFloor && topKQueries < 24 && (isLowCardAttr || (c.IsDate && st.dist >= 5) || (c.IsNumeric && !c.IsIdLike && st.dist >= 2))) {
            topKQueries++;
            try {
                const g = groupExpr('t', c);
                const r = await pool.request().query(`
                    SELECT TOP 25 ${g} AS v, COUNT(*) AS cnt
                    FROM ${srcExpr} t WHERE t.${quoteIdent(c.Name)} IS NOT NULL
                    GROUP BY ${g} ORDER BY cnt DESC
                `);
                topBuckets = (r.recordset as Array<{ v: unknown; cnt: number }>).map((row) => ({
                    Label: String(row.v ?? ''),
                    Count: Number(row.cnt),
                }));
            } catch {
                // skip
            }
        }

        const univ = ComputeUnivariateEntropyResidual({
            Table: qualifiedTable,
            Column: c.Name,
            DataType: c.DataType,
            TotalRows: rows,
            NonNullRows: st.nn,
            DistinctCount: st.dist,
            TopBuckets: topBuckets,
            MinVal: st.minV,
            MaxVal: st.maxV,
            KFloor: kFloor,
        });
        if (univ) {
            univariateSignals.push(univ);
            entropyBits = univ.EntropyBits;
            normEntropy = univ.NormalizedEntropy;
        } else if (topBuckets.length > 0 && st.nn > 0) {
            let h = 0;
            for (const b of topBuckets) {
                if (b.Count > 0) {
                    const p = b.Count / st.nn;
                    h -= p * Math.log2(p);
                }
            }
            entropyBits = Number(h.toFixed(3));
            normEntropy = Number((h / Math.log2(Math.max(2, st.dist))).toFixed(3));
        }

        if (c.IsDate && !isDead && st.nn >= 40 && st.dist >= 6 && kinkQueries < 4 && !c.Name.toUpperCase().startsWith('__MJ')) {
            kinkQueries++;
            try {
                const mr = await pool.request().query(`
                    SELECT CONVERT(varchar(7), t.${quoteIdent(c.Name)}, 120) AS ym, COUNT(*) AS cnt
                    FROM ${srcExpr} t WHERE t.${quoteIdent(c.Name)} IS NOT NULL
                    GROUP BY CONVERT(varchar(7), t.${quoteIdent(c.Name)}, 120)
                    ORDER BY ym ASC
                `);
                const monthly = (mr.recordset as Array<{ ym: string; cnt: number }>).map((m) => ({
                    Month: String(m.ym),
                    Count: Number(m.cnt),
                }));
                temporalKinks.push(...DetectOrderedTemporalKinks({ Table: qualifiedTable, Column: c.Name, MonthlyCounts: monthly }));
            } catch {
                // skip
            }
        }

        summaries.set(c.Name, {
            Col: c,
            NonNullRows: st.nn,
            DistinctCount: st.dist,
            NullPct: nullPct,
            AvgLen: st.avgLen,
            MinVal: st.minV,
            MaxVal: st.maxV,
            EntropyBits: entropyBits,
            NormEntropy: normEntropy,
            IsDeadOrConstant: isDead,
            IsKeyCandidate: isKeyCandidate,
            IsLowCardAttr: isLowCardAttr,
            IsPartialNullable: isPartialNullable,
        });
    }

    // Build bounded in-RAM key sketches ONCE per table (zero PII — ID/key columns only)
    const idCols = cols
        .filter((c) => {
            const s = summaries.get(c.Name);
            if (!s || s.IsDeadOrConstant || IsExcludedFromCategoricalProfiling(c.Name)) return false;
            if (c.Name.toUpperCase().startsWith('__MJ')) return false;
            return c.IsIdLike || s.IsKeyCandidate;
        })
        .slice(0, 7);

    const sketches: CachedTableProfile['Sketches'] = [];
    for (const c of idCols) {
        try {
            const r = await pool.request().query(`
                SELECT DISTINCT TOP 600 LOWER(LTRIM(RTRIM(${castKeyExpr('t', c)}))) AS k
                FROM ${srcExpr} t WHERE t.${quoteIdent(c.Name)} IS NOT NULL
            `);
            const keys = new Set<string>();
            for (const row of r.recordset as Array<{ k: unknown }>) {
                const sv = String(row.k ?? '').replace(/^0+(?=\d)/, '');
                if (sv.length > 0 && sv !== '0') keys.add(sv);
            }
            if (keys.size > 0) {
                sketches.push({ Col: c, IsKeyCandidate: summaries.get(c.Name)?.IsKeyCandidate ?? false, Keys: keys });
            }
        } catch {
            // skip
        }
    }

    return {
        Table: qualifiedTable,
        Rows: rows,
        Cols: cols,
        Summaries: summaries,
        UnivariateSignals: univariateSignals,
        TemporalKinks: temporalKinks,
        Sketches: sketches,
    };
}

/**
 * Computes the complete Global-Cached Zero-PII Shannon Information Field across a compiled `QuotientGraphV2`
 * against a live SQL Server connection pool.
 */
export async function ProfileSqlServerInformationField(
    pool: sql.ConnectionPool,
    databaseName: string,
    graph: QuotientGraphV2,
    options: SqlServerInfoFieldOptions = {},
): Promise<OrgInformationField> {
    const kFloor = options.KFloor ?? 10;
    const megaThreshold = options.MegaTableRowThreshold ?? 150_000;
    const concurrency = options.TableConcurrency ?? 6;
    const maxEdgesPerPart = options.MaxEdgesPerPart ?? 18;

    const activeParts = graph.Parts.filter((p) => !p.IsIsolated);
    const allTables = new Set<string>();
    const hubSpines = new Set<string>();
    for (const part of activeParts) {
        for (const u of part.Units) {
            if (u.Modality === 'table') {
                allTables.add(u.Title);
                if (u.PartSpan >= 3) hubSpines.add(u.Title);
            }
        }
    }

    // 1. Global per-table profile pass (each table scanned ONCE across all overlapping Parts!)
    const tableList = Array.from(allTables);
    const tableCache = new Map<string, CachedTableProfile>();
    let nextIdx = 0;
    const worker = async () => {
        while (nextIdx < tableList.length) {
            const tbl = tableList[nextIdx++];
            tableCache.set(tbl, await profileSingleTable(pool, tbl, kFloor, megaThreshold));
        }
    };
    await Promise.all(Array.from({ length: Math.min(concurrency, tableList.length) }, () => worker()));

    const globalEdgeCache = new Map<string, VerifiedEdgeSurvival | null>();
    const globalIntraCache = new Map<string, FunctionalInfoSignal[]>();

    const partFields: PartInformationField[] = [];
    for (const part of activeParts) {
        const partTables = part.Units.filter((u) => u.Modality === 'table').map((u) => u.Title);
        const expanded = new Set<string>(partTables);
        for (const hub of hubSpines) {
            if (expanded.has(hub)) continue;
            const linked = graph.Edges.some(
                (e) =>
                    (e.From === `tbl:${hub}` && partTables.includes(e.To.replace(/^tbl:/, ''))) ||
                    (e.To === `tbl:${hub}` && partTables.includes(e.From.replace(/^tbl:/, ''))),
            );
            if (linked) expanded.add(hub);
        }
        const tables = Array.from(expanded).filter((t) => tableCache.has(t));

        const deadByTable: Record<string, string[]> = {};
        const univSurprises: UnivariateEntropySignal[] = [];
        const partKinks: TemporalRegimeKink[] = [];

        for (const tbl of tables) {
            const cached = tableCache.get(tbl)!;
            const dead = cached.UnivariateSignals
                .filter((u) => u.AnomalyKind === 'dead-or-constant')
                .map((u) => (u.NonNullRows === 0 ? `${u.Column}(100% null)` : `${u.Column}(const=${u.MinVal ?? '1val'})`));
            if (dead.length > 0) deadByTable[tbl] = dead.slice(0, 14);
            for (const u of cached.UnivariateSignals) {
                if (u.AnomalyKind !== 'dead-or-constant') univSurprises.push(u);
            }
            partKinks.push(...cached.TemporalKinks);
        }
        univSurprises.sort((a, b) => b.AnomalyScoreBits - a.AnomalyScoreBits);
        partKinks.sort((a, b) => b.ScoreBits - a.ScoreBits);

        // 2. Fast in-RAM key-sketch overlap discovery
        const hitPairs: Array<{ u: string; cU: SqlColumnMeta; v: string; cV: SqlColumnMeta; score: number }> = [];
        for (let i = 0; i < tables.length; i++) {
            for (let j = i + 1; j < tables.length; j++) {
                const tA = tables[i];
                const tB = tables[j];
                const sA = tableCache.get(tA)!.Sketches;
                const sB = tableCache.get(tB)!.Sketches;
                const localHits: typeof hitPairs = [];
                for (const a of sA) {
                    for (const b of sB) {
                        const nA = a.Col.Name.toLowerCase().replace(/_/g, '');
                        const nB = b.Col.Name.toLowerCase().replace(/_/g, '');
                        const sameName = nA === nB && nA !== 'id';
                        if (!a.IsKeyCandidate && !b.IsKeyCandidate && !sameName) continue;
                        if (a.Col.IsNumeric && b.Col.IsNumeric && !ShouldTestNumericKeyPair(a.Col.Name, b.Col.Name, a.Keys.size, b.Keys.size)) {
                            continue;
                        }
                        const smaller = a.Keys.size <= b.Keys.size ? a.Keys : b.Keys;
                        const larger = a.Keys.size <= b.Keys.size ? b.Keys : a.Keys;
                        let hits = 0;
                        for (const k of smaller) if (larger.has(k)) hits++;
                        if (hits >= 3 || (hits >= 1 && (smaller.size <= 30 || sameName))) {
                            const score = hits + (sameName ? 500 : 0) + (a.IsKeyCandidate || b.IsKeyCandidate ? 100 : 0);
                            if (b.IsKeyCandidate && !a.IsKeyCandidate) localHits.push({ u: tA, cU: a.Col, v: tB, cV: b.Col, score });
                            else if (a.IsKeyCandidate && !b.IsKeyCandidate) localHits.push({ u: tB, cU: b.Col, v: tA, cV: a.Col, score });
                            else localHits.push({ u: tA, cU: a.Col, v: tB, cV: b.Col, score });
                        }
                    }
                }
                localHits.sort((x, y) => y.score - x.score);
                for (const ph of localHits.slice(0, 2)) hitPairs.push(ph);
            }
        }

        // 3. Exact edge survival via LEFT JOIN (SELECT DISTINCT ...) — globally cached!
        const verifiedEdges: VerifiedEdgeSurvival[] = [];
        const seenEdges = new Set<string>();
        const measureEdge = async (u: string, cU: SqlColumnMeta, v: string, cV: SqlColumnMeta): Promise<VerifiedEdgeSurvival | null> => {
            const key = `${u}.${cU.Name}->${v}.${cV.Name}`;
            if (seenEdges.has(key)) return null;
            seenEdges.add(key);
            if (globalEdgeCache.has(key)) return globalEdgeCache.get(key) ?? null;

            const cdU = tableCache.get(u)!;
            const srcU = cdU.Rows > megaThreshold ? `(SELECT TOP 100000 * FROM ${quoteTable(u)})` : quoteTable(u);
            try {
                const r = await pool.request().query(`
                    SELECT COUNT(*) AS tot, SUM(CASE WHEN t.k IS NOT NULL THEN 1 ELSE 0 END) AS matched
                    FROM ${srcU} a
                    LEFT JOIN (SELECT DISTINCT ${castKeyExpr('b', cV)} AS k FROM ${quoteTable(v)} b WHERE b.${quoteIdent(cV.Name)} IS NOT NULL) t
                      ON t.k = ${castKeyExpr('a', cU)}
                    WHERE a.${quoteIdent(cU.Name)} IS NOT NULL
                `);
                const tot = Number(r.recordset[0]?.tot ?? 0);
                const matched = Number(r.recordset[0]?.matched ?? 0);
                if (tot === 0 || matched === 0) {
                    globalEdgeCache.set(key, null);
                    return null;
                }
                const edge: VerifiedEdgeSurvival = {
                    FromTable: u,
                    FromCol: cU.Name,
                    ToTable: v,
                    ToCol: cV.Name,
                    FromRows: tot,
                    MatchedFromRows: matched,
                    SurvivalRate: Number((matched / tot).toFixed(4)),
                };
                globalEdgeCache.set(key, edge);
                return edge;
            } catch {
                globalEdgeCache.set(key, null);
                return null;
            }
        };

        hitPairs.sort((a, b) => b.score - a.score);
        for (const hp of hitPairs.slice(0, maxEdgesPerPart)) {
            const fwd = await measureEdge(hp.u, hp.cU, hp.v, hp.cV);
            if (fwd) {
                verifiedEdges.push(fwd);
                const rev = await measureEdge(hp.v, hp.cV, hp.u, hp.cU);
                if (rev) verifiedEdges.push(rev);
            }
        }

        // 4. Intra-table + Cross-table Edge Survival + Lifted Catalog Functional Signals
        const functionalSignals: FunctionalInfoSignal[] = [];

        for (const tbl of tables) {
            if (globalIntraCache.has(tbl)) {
                functionalSignals.push(...globalIntraCache.get(tbl)!);
                continue;
            }
            const cd = tableCache.get(tbl)!;
            if (cd.Rows < 30) {
                globalIntraCache.set(tbl, []);
                continue;
            }
            const tblSigs: FunctionalInfoSignal[] = [];
            const srcT = cd.Rows > megaThreshold ? `(SELECT TOP 100000 * FROM ${quoteTable(tbl)})` : quoteTable(tbl);
            const preds = Array.from(cd.Summaries.values())
                .filter((s) => s.IsLowCardAttr && s.EntropyBits >= 0.05)
                .sort((a, b) => b.NormEntropy + (b.Col.IsBit ? 0.3 : 0) - (a.NormEntropy + (a.Col.IsBit ? 0.3 : 0)))
                .slice(0, 5);
            const nullTargets = Array.from(cd.Summaries.values())
                .filter((s) => s.IsPartialNullable && (s.Col.IsIdLike || s.Col.IsDate))
                .slice(0, 4);

            for (const px of preds) {
                const xE = groupExpr('t', px.Col);
                for (const tz of nullTargets) {
                    if (tz.Col.Name === px.Col.Name) continue;
                    try {
                        const r = await pool.request().query(`
                            SELECT ${xE} AS x, CASE WHEN t.${quoteIdent(tz.Col.Name)} IS NULL THEN 'NULL' ELSE 'NOT_NULL' END AS y, COUNT(*) AS cnt
                            FROM ${srcT} t WHERE t.${quoteIdent(px.Col.Name)} IS NOT NULL
                            GROUP BY ${xE}, CASE WHEN t.${quoteIdent(tz.Col.Name)} IS NULL THEN 'NULL' ELSE 'NOT_NULL' END
                        `);
                        const sig = AnalyzeContingencyInformation({
                            Scope: 'intra-table',
                            Table: tbl,
                            PredictorX: px.Col.Name,
                            TargetY: `IS_NOT_NULL(${tz.Col.Name})`,
                            Cells: (r.recordset as Array<{ x: unknown; y: string; cnt: number }>).map((row) => ({
                                X: String(row.x),
                                Y: row.y,
                                Count: Number(row.cnt),
                            })),
                            KFloor: kFloor,
                        });
                        if (sig) tblSigs.push(sig);
                    } catch {
                        // skip
                    }
                }
            }
            globalIntraCache.set(tbl, tblSigs);
            functionalSignals.push(...tblSigs);
        }

        // Cross-table Edge Survival Indicators (`E_{u->v}`): detects 0%-vs-100% category exclusions & asymmetric flag contradictions!
        const interestingEdges = verifiedEdges.filter((e) => e.SurvivalRate >= 0.02 && e.SurvivalRate <= 0.98).slice(0, 10);
        for (const edge of interestingEdges) {
            const cdU = tableCache.get(edge.FromTable);
            const cdV = tableCache.get(edge.ToTable);
            if (!cdU || !cdV || cdU.Rows < 25) continue;
            const cU = cdU.Cols.find((c) => c.Name === edge.FromCol);
            const cV = cdV.Cols.find((c) => c.Name === edge.ToCol);
            if (!cU || !cV) continue;

            const srcU = cdU.Rows > megaThreshold ? `(SELECT TOP 100000 * FROM ${quoteTable(edge.FromTable)})` : quoteTable(edge.FromTable);
            const preds = Array.from(cdU.Summaries.values())
                .filter((s) => s.IsLowCardAttr)
                .sort((a, b) => b.NormEntropy + (b.Col.IsBit ? 0.35 : 0) - (a.NormEntropy + (a.Col.IsBit ? 0.35 : 0)))
                .slice(0, 4);

            for (const px of preds) {
                const xE = groupExpr('a', px.Col);
                try {
                    const r = await pool.request().query(`
                        SELECT ${xE} AS x, CASE WHEN t.k IS NOT NULL THEN 'MATCHED' ELSE 'UNMATCHED' END AS y, COUNT(*) AS cnt
                        FROM ${srcU} a
                        LEFT JOIN (SELECT DISTINCT ${castKeyExpr('b', cV)} AS k FROM ${quoteTable(edge.ToTable)} b WHERE b.${quoteIdent(cV.Name)} IS NOT NULL) t
                          ON t.k = ${castKeyExpr('a', cU)}
                        WHERE a.${quoteIdent(px.Col.Name)} IS NOT NULL
                        GROUP BY ${xE}, CASE WHEN t.k IS NOT NULL THEN 'MATCHED' ELSE 'UNMATCHED' END
                    `);
                    const sig = AnalyzeContingencyInformation({
                        Scope: 'edge-survival',
                        Table: edge.FromTable,
                        PredictorX: px.Col.Name,
                        TargetY: `HAS_EDGE(${edge.ToTable}.${edge.ToCol})`,
                        Cells: (r.recordset as Array<{ x: unknown; y: string; cnt: number }>).map((row) => ({
                            X: String(row.x),
                            Y: row.y,
                            Count: Number(row.cnt),
                        })),
                        KFloor: kFloor,
                    });
                    if (sig) functionalSignals.push(sig);
                } catch {
                    // skip
                }
            }
        }

        // 1-Hop Lifted Catalog / Hub Codes vs. Edge Survival (surfaces excluded categories across normalized lookup tables!)
        const catalogLiftsByTable = new Map<string, Array<{ edge: VerifiedEdgeSurvival; attrCol: SqlColumnMeta }>>();
        for (const e of verifiedEdges) {
            if (e.SurvivalRate < 0.5) continue;
            const cdTo = tableCache.get(e.ToTable);
            if (!cdTo || cdTo.Rows === 0) continue;
            const pkSummary = cdTo.Summaries.get(e.ToCol);
            if (!pkSummary?.IsKeyCandidate) continue;
            const isSmallCatalog = cdTo.Rows <= 500;
            const liftCols = cdTo.Cols.filter((c) => {
                const s = cdTo.Summaries.get(c.Name);
                if (!s || s.IsDeadOrConstant || c.IsGuid || c.IsDate || IsExcludedFromCategoricalProfiling(c.Name) || (s.AvgLen ?? 0) > 42) {
                    return false;
                }
                if (isSmallCatalog) return s.DistinctCount >= 2 && s.DistinctCount <= 30 && !c.IsIdLike && c.IsString;
                return s.IsLowCardAttr && s.DistinctCount <= 10 && !c.IsIdLike && c.IsString;
            });
            if (liftCols.length > 0) {
                const arr = catalogLiftsByTable.get(e.FromTable) ?? [];
                for (const lc of liftCols.slice(0, 2)) arr.push({ edge: e, attrCol: lc });
                catalogLiftsByTable.set(e.FromTable, arr);
            }
        }

        for (const edge of interestingEdges.slice(0, 6)) {
            const lifts = catalogLiftsByTable.get(edge.FromTable);
            if (!lifts || lifts.length === 0) continue;
            const cdU = tableCache.get(edge.FromTable);
            const cdV = tableCache.get(edge.ToTable);
            if (!cdU || !cdV || cdU.Rows < 25) continue;
            const cU = cdU.Cols.find((c) => c.Name === edge.FromCol);
            const cV = cdV.Cols.find((c) => c.Name === edge.ToCol);
            if (!cU || !cV) continue;
            const srcU = cdU.Rows > megaThreshold ? `(SELECT TOP 100000 * FROM ${quoteTable(edge.FromTable)})` : quoteTable(edge.FromTable);

            for (const lift of lifts.slice(0, 2)) {
                if (lift.edge.ToTable === edge.ToTable) continue;
                const cdCat = tableCache.get(lift.edge.ToTable);
                const cFromCat = cdU.Cols.find((c) => c.Name === lift.edge.FromCol);
                const cToCat = cdCat?.Cols.find((c) => c.Name === lift.edge.ToCol);
                if (!cdCat || !cFromCat || !cToCat) continue;
                const xE = groupExpr('cat', lift.attrCol);
                try {
                    const r = await pool.request().query(`
                        SELECT ${xE} AS x, CASE WHEN t.k IS NOT NULL THEN 'MATCHED' ELSE 'UNMATCHED' END AS y, COUNT(*) AS cnt
                        FROM ${srcU} a
                        INNER JOIN ${quoteTable(lift.edge.ToTable)} cat ON ${castKeyExpr('cat', cToCat)} = ${castKeyExpr('a', cFromCat)}
                        LEFT JOIN (SELECT DISTINCT ${castKeyExpr('b', cV)} AS k FROM ${quoteTable(edge.ToTable)} b WHERE b.${quoteIdent(cV.Name)} IS NOT NULL) t
                          ON t.k = ${castKeyExpr('a', cU)}
                        WHERE cat.${quoteIdent(lift.attrCol.Name)} IS NOT NULL
                        GROUP BY ${xE}, CASE WHEN t.k IS NOT NULL THEN 'MATCHED' ELSE 'UNMATCHED' END
                    `);
                    const sig = AnalyzeContingencyInformation({
                        Scope: cdCat.Rows <= 500 ? 'lifted-catalog' : 'lifted-hub',
                        Table: edge.FromTable,
                        PredictorX: `${lift.edge.ToTable}.${lift.attrCol.Name}`,
                        TargetY: `HAS_EDGE(${edge.ToTable}.${edge.ToCol})`,
                        Cells: (r.recordset as Array<{ x: unknown; y: string; cnt: number }>).map((row) => ({
                            X: String(row.x),
                            Y: row.y,
                            Count: Number(row.cnt),
                        })),
                        KFloor: kFloor,
                    });
                    if (sig) functionalSignals.push(sig);
                } catch {
                    // skip
                }
            }
        }

        functionalSignals.sort((a, b) => b.Score - a.Score);

        partFields.push({
            PartId: part.Id,
            PartLabel: part.Label,
            Tables: partTables,
            DeadOrConstantByTable: deadByTable,
            UnivariateSurprises: univSurprises.slice(0, 20),
            TemporalKinks: partKinks.slice(0, 12),
            VerifiedEdges: verifiedEdges,
            FunctionalSignals: functionalSignals.slice(0, 24),
        });
    }

    return {
        DatabaseName: databaseName,
        ComputedAt: new Date().toISOString(),
        Parts: partFields,
    };
}
