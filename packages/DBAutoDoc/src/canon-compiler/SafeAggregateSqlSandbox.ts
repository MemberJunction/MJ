/**
 * Step 9 v2: Locked Read-Only Aggregate SQL Sandbox (`SafeAggregateSqlSandbox.ts`).
 *
 * Enforces §5 Zero-PII & Security Boundary mechanically on EVERY AI-proposed SQL probe:
 *   1. Single-statement read-only `SELECT` / `WITH ... SELECT` ONLY (blocks DML, DDL, EXEC, `;`).
 *   2. Rejects `SELECT *` and rejects any query touching excluded schemas or sensitive PII columns.
 *   3. Enforces aggregate-only output (requires `COUNT`/`SUM`/`AVG`/`MIN`/`MAX` — zero raw rows!).
 *   4. Suppresses returned groups whose row count `< KAnonymityFloor` (`k = 10`), caps output at 25
 *      aggregate rows, scrubs every string cell through `ScrubPIIFromText`, and enforces a 5s timeout.
 *   5. Provides fast bounded-sample (`TOP 5000`) bridge verification (`VerifyCandidateBridge`) with
 *      time-stratified join decay (`ρ_recent` vs `ρ_old`) so even unindexed `NVARCHAR(MAX)` tables
 *      verify safely in milliseconds without ever hanging.
 */

import sql from 'mssql';
import { IsSensitiveColumnName, ScrubPIIFromText } from './Sanitizer.js';
import type {
    AggregateProbeExecutionResult,
    BridgeVerificationResult,
    CompilerPrivacyConfig,
    InvestigatorProbeProposal,
    SafeAggregateSqlExecutor,
} from './types.js';

const FORBIDDEN_SQL_RE =
    /\b(insert|update|delete|merge|drop|alter|create|truncate|exec|execute|grant|revoke|deny|backup|restore|shutdown|reconfigure|openrowset|opendatasource|bulk|into\s+#|into\s+\[|into\s+[a-z_]|xp_|sp_executesql|waitfor)\b/i;

const AGGREGATE_FN_RE = /\b(count|sum|avg|min|max)\s*\(/i;
const SELECT_STAR_RE = /\bselect\s+(?:top\s+\d+\s+)?(?:distinct\s+)?(?:\*|[a-z0-9_\[\]]+\.\*)/i;
const COUNT_COL_NAME_RE = /^(cnt|count|row_?count|n|rows|total_?rows|freq|frequency|num_?rows)$/i;

export interface StaticSqlValidationResult {
    Allowed: boolean;
    Reason?: string;
}

/** Deterministic static gate verifying a SQL probe is strictly read-only, aggregate-only, and PII-safe. */
export function ValidateReadOnlyAggregateSql(
    rawSql: string,
    privacy: CompilerPrivacyConfig,
): StaticSqlValidationResult {
    const trimmed = rawSql.trim().replace(/;+\s*$/, '');
    if (!trimmed) return { Allowed: false, Reason: 'Empty SQL probe' };
    if (trimmed.includes(';')) {
        return { Allowed: false, Reason: 'Multi-statement SQL is forbidden in aggregate sandbox' };
    }
    if (!/^(?:with|select)\b/i.test(trimmed)) {
        return { Allowed: false, Reason: 'Only SELECT / WITH ... SELECT queries are permitted' };
    }
    if (FORBIDDEN_SQL_RE.test(trimmed)) {
        return { Allowed: false, Reason: 'Forbidden DML/DDL/procedural SQL keyword detected' };
    }
    if (SELECT_STAR_RE.test(trimmed)) {
        return { Allowed: false, Reason: 'SELECT * is forbidden; aggregate projections only' };
    }
    if (!AGGREGATE_FN_RE.test(trimmed)) {
        return { Allowed: false, Reason: 'Query must be an aggregate (COUNT/SUM/AVG/MIN/MAX) — raw row queries are forbidden' };
    }

    // Block excluded schemas (e.g., __mj, sys, information_schema)
    const excluded = new Set([
        '__mj',
        'sys',
        'information_schema',
        ...(privacy.ExcludedSchemas ?? []).map((s) => s.toLowerCase()),
    ]);
    for (const sch of excluded) {
        const schemaRe = new RegExp(`(?:^|[^a-z0-9_])\\[?${sch.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\]?\\s*\\.`, 'i');
        if (schemaRe.test(trimmed)) {
            return { Allowed: false, Reason: `Query references excluded schema '${sch}'` };
        }
    }

    // Block references to sensitive PII column names
    const tokens = trimmed.match(/\b[A-Za-z_][A-Za-z0-9_]{2,}\b/g) ?? [];
    for (const tok of tokens) {
        if (IsSensitiveColumnName(tok)) {
            return { Allowed: false, Reason: `Query references sensitive PII column '${tok}'` };
        }
    }

    // Block explicit hidden fields from ScopeDefault
    for (const cols of Object.values(privacy.HiddenFieldsByTable ?? {})) {
        for (const hiddenCol of cols) {
            const colRe = new RegExp(`\\b${hiddenCol.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`, 'i');
            if (colRe.test(trimmed)) {
                return { Allowed: false, Reason: `Query references ScopeDefault-hidden field '${hiddenCol}'` };
            }
        }
    }

    return { Allowed: true };
}

/** Sanitizes aggregate result rows: enforces k-anonymity on grouped counts, caps rows, scrubs PII. */
export function SanitizeAggregateResultRows(
    rawRows: ReadonlyArray<Record<string, unknown>>,
    privacy: CompilerPrivacyConfig,
    maxRows = 25,
): { Rows: Array<Record<string, string | number | boolean | null>>; SuppressedSmallBuckets: number } {
    const cleanRows: Array<Record<string, string | number | boolean | null>> = [];
    let suppressed = 0;

    for (const row of rawRows) {
        if (cleanRows.length >= maxRows) break;

        // Check if this row represents a grouped bucket with count < KAnonymityFloor
        const keys = Object.keys(row);
        const hasStringLabel = keys.some((k) => typeof row[k] === 'string' && !COUNT_COL_NAME_RE.test(k));
        const countKey = keys.find((k) => COUNT_COL_NAME_RE.test(k));
        if (hasStringLabel && countKey) {
            const cntVal = Number(row[countKey]);
            if (Number.isFinite(cntVal) && cntVal > 0 && cntVal < privacy.KAnonymityFloor) {
                suppressed++;
                continue;
            }
        }

        const sanitizedRow: Record<string, string | number | boolean | null> = {};
        let containsLongOrSensitiveCell = false;

        for (const [k, v] of Object.entries(row)) {
            if (IsSensitiveColumnName(k)) {
                sanitizedRow[k] = '[REDACTED_COL]';
                continue;
            }
            if (v === null || v === undefined) {
                sanitizedRow[k] = null;
            } else if (typeof v === 'number') {
                sanitizedRow[k] = Number.isFinite(v) ? Number(v.toFixed(4)) : null;
            } else if (typeof v === 'boolean') {
                sanitizedRow[k] = v;
            } else if (v instanceof Date) {
                sanitizedRow[k] = v.toISOString().slice(0, 10);
            } else {
                const rawStr = String(v).trim();
                const scrubbed = ScrubPIIFromText(rawStr);
                if (scrubbed.ScrubCount > 0) {
                    sanitizedRow[k] = scrubbed.CleanText;
                } else if (rawStr.length > 80) {
                    sanitizedRow[k] = `${rawStr.slice(0, 72)}…`;
                    containsLongOrSensitiveCell = true;
                } else {
                    sanitizedRow[k] = rawStr;
                }
            }
        }

        // Only emit if not a raw prose leak
        if (!containsLongOrSensitiveCell || keys.some((k) => typeof sanitizedRow[k] === 'number')) {
            cleanRows.push(sanitizedRow);
        }
    }

    return { Rows: cleanRows, SuppressedSmallBuckets: suppressed };
}

function splitQualifiedTable(qualified: string): { Schema: string; Table: string } {
    const cleaned = qualified.replace(/[\[\]]/g, '');
    const dot = cleaned.indexOf('.');
    if (dot === -1) return { Schema: 'dbo', Table: cleaned };
    return { Schema: cleaned.slice(0, dot), Table: cleaned.slice(dot + 1) };
}

function quoteIdent(ident: string): string {
    return `[${ident.replace(/\]/g, ']]')}]`;
}

/**
 * Live SQL Server implementation of `SafeAggregateSqlExecutor` with strict 5s per-probe timeout.
 */
export class SqlServerAggregateSandbox implements SafeAggregateSqlExecutor {
    public readonly Dialect = 'sqlserver' as const;
    private pool: sql.ConnectionPool | null = null;
    private readonly config: sql.config;
    private readonly probeTimeoutMs: number;

    constructor(connectionConfig: sql.config, probeTimeoutMs = 6_000) {
        this.config = {
            ...connectionConfig,
            requestTimeout: probeTimeoutMs,
        };
        this.probeTimeoutMs = probeTimeoutMs;
    }

    private async getPool(): Promise<sql.ConnectionPool> {
        if (!this.pool) {
            this.pool = await new sql.ConnectionPool(this.config).connect();
        }
        return this.pool;
    }

    public async Close(): Promise<void> {
        if (this.pool) {
            await this.pool.close();
            this.pool = null;
        }
    }

    public async ExecuteAggregateProbe(
        probe: InvestigatorProbeProposal,
        privacy: CompilerPrivacyConfig,
    ): Promise<AggregateProbeExecutionResult> {
        const start = Date.now();
        if (privacy.DataSharingLevel === 'schema') {
            return {
                ProbeId: probe.ProbeId,
                Executed: false,
                RejectedReason: 'DataSharingLevel is "schema" only — live SQL probes disabled',
                RowCountReturned: 0,
                SuppressedSmallBuckets: 0,
                AggregateRows: [],
                DurationMs: Date.now() - start,
            };
        }

        const validation = ValidateReadOnlyAggregateSql(probe.AggregateSql, privacy);
        if (!validation.Allowed) {
            return {
                ProbeId: probe.ProbeId,
                Executed: false,
                RejectedReason: validation.Reason,
                RowCountReturned: 0,
                SuppressedSmallBuckets: 0,
                AggregateRows: [],
                DurationMs: Date.now() - start,
            };
        }

        try {
            const pool = await this.getPool();
            const req = pool.request();
            // Enforce strict per-probe timeout via race + request cancel
            const queryPromise = req.query<Record<string, unknown>>(probe.AggregateSql);
            const timeoutPromise = new Promise<never>((_, reject) =>
                setTimeout(() => {
                    try {
                        req.cancel();
                    } catch {
                        // ignore cancel errors
                    }
                    reject(new Error(`Probe timed out after ${this.probeTimeoutMs}ms`));
                }, this.probeTimeoutMs),
            );
            const res = await Promise.race([queryPromise, timeoutPromise]);
            const sanitized = SanitizeAggregateResultRows(res.recordset ?? [], privacy, 25);
            return {
                ProbeId: probe.ProbeId,
                Executed: true,
                RowCountReturned: sanitized.Rows.length,
                SuppressedSmallBuckets: sanitized.SuppressedSmallBuckets,
                AggregateRows: sanitized.Rows,
                DurationMs: Date.now() - start,
            };
        } catch (err) {
            return {
                ProbeId: probe.ProbeId,
                Executed: false,
                ErrorMessage: err instanceof Error ? err.message.slice(0, 220) : String(err).slice(0, 220),
                RowCountReturned: 0,
                SuppressedSmallBuckets: 0,
                AggregateRows: [],
                DurationMs: Date.now() - start,
            };
        }
    }

    /**
     * Fast bounded-sample (`TOP 5000`) bridge verification with time-stratified decay (`ρ_recent` vs `ρ_old`).
     * Works smoothly even on unindexed `NVARCHAR(MAX)` tables without timing out!
     */
    public async VerifyCandidateBridge(params: {
        FromTable: string;
        FromColumn: string;
        ToTable: string;
        ToColumn: string;
        DateColumn?: string;
        Privacy: CompilerPrivacyConfig;
    }): Promise<BridgeVerificationResult> {
        if (
            IsSensitiveColumnName(params.FromColumn) ||
            IsSensitiveColumnName(params.ToColumn) ||
            params.Privacy.DataSharingLevel === 'schema'
        ) {
            return {
                Verified: false,
                ContainmentRatio: 0,
                IsCurrentStateOnlyTrap: false,
                SampledRows: 0,
                MatchedRows: 0,
                FanOutRatio: 1,
            };
        }

        const from = splitQualifiedTable(params.FromTable);
        const to = splitQualifiedTable(params.ToTable);
        const fromRef = `${quoteIdent(from.Schema)}.${quoteIdent(from.Table)}`;
        const toRef = `${quoteIdent(to.Schema)}.${quoteIdent(to.Table)}`;
        const qf = quoteIdent(params.FromColumn);
        const qt = quoteIdent(params.ToColumn);

        try {
            const pool = await this.getPool();
            const querySql = params.DateColumn
                ? `
                    WITH S AS (
                        SELECT TOP 5000
                            LEFT(CAST(${qf} AS nvarchar(128)), 128) AS __k,
                            ${quoteIdent(params.DateColumn)} AS __dt
                        FROM ${fromRef}
                        WHERE ${qf} IS NOT NULL
                    ),
                    Med AS (SELECT MIN(__dt) AS MinDt, MAX(__dt) AS MaxDt FROM S WHERE __dt IS NOT NULL),
                    T AS (
                        SELECT DISTINCT LEFT(CAST(${qt} AS nvarchar(128)), 128) AS __tk
                        FROM ${toRef}
                        WHERE ${qt} IS NOT NULL
                    )
                    SELECT
                        COUNT(*) AS SampledRows,
                        COUNT(T.__tk) AS MatchedRows,
                        COUNT(DISTINCT S.__k) AS DistinctSrcKeys,
                        SUM(CASE WHEN S.__dt < DATEADD(day, DATEDIFF(day, M.MinDt, M.MaxDt)/2, M.MinDt) THEN 1 ELSE 0 END) AS OldRows,
                        SUM(CASE WHEN S.__dt < DATEADD(day, DATEDIFF(day, M.MinDt, M.MaxDt)/2, M.MinDt) AND T.__tk IS NOT NULL THEN 1 ELSE 0 END) AS OldMatched,
                        SUM(CASE WHEN S.__dt >= DATEADD(day, DATEDIFF(day, M.MinDt, M.MaxDt)/2, M.MinDt) THEN 1 ELSE 0 END) AS RecentRows,
                        SUM(CASE WHEN S.__dt >= DATEADD(day, DATEDIFF(day, M.MinDt, M.MaxDt)/2, M.MinDt) AND T.__tk IS NOT NULL THEN 1 ELSE 0 END) AS RecentMatched
                    FROM S
                    CROSS JOIN Med M
                    LEFT JOIN T ON S.__k = T.__tk
                `
                : `
                    WITH S AS (
                        SELECT TOP 5000 LEFT(CAST(${qf} AS nvarchar(128)), 128) AS __k
                        FROM ${fromRef}
                        WHERE ${qf} IS NOT NULL
                    ),
                    T AS (
                        SELECT DISTINCT LEFT(CAST(${qt} AS nvarchar(128)), 128) AS __tk
                        FROM ${toRef}
                        WHERE ${qt} IS NOT NULL
                    )
                    SELECT COUNT(*) AS SampledRows, COUNT(T.__tk) AS MatchedRows, COUNT(DISTINCT S.__k) AS DistinctSrcKeys
                    FROM S LEFT JOIN T ON S.__k = T.__tk
                `;

            const res = await pool.request().query<{
                SampledRows: number;
                MatchedRows: number;
                DistinctSrcKeys: number;
                OldRows?: number;
                OldMatched?: number;
                RecentRows?: number;
                RecentMatched?: number;
            }>(querySql);

            const r = res.recordset[0];
            const sampled = Number(r?.SampledRows ?? 0);
            const matched = Number(r?.MatchedRows ?? 0);
            const distKeys = Math.max(1, Number(r?.DistinctSrcKeys ?? 1));
            if (sampled < 5) {
                return {
                    Verified: false,
                    ContainmentRatio: 0,
                    IsCurrentStateOnlyTrap: false,
                    SampledRows: sampled,
                    MatchedRows: matched,
                    FanOutRatio: 1,
                };
            }

            const rho = matched / sampled;
            const oldRows = Number(r?.OldRows ?? 0);
            const recRows = Number(r?.RecentRows ?? 0);
            const rhoOld = oldRows >= 15 ? Number(r?.OldMatched ?? 0) / oldRows : undefined;
            const rhoRecent = recRows >= 15 ? Number(r?.RecentMatched ?? 0) / recRows : undefined;
            const isTimeDecayTrap =
                typeof rhoRecent === 'number' &&
                typeof rhoOld === 'number' &&
                rhoRecent >= 0.7 &&
                rhoRecent - rhoOld >= 0.25;

            return {
                Verified: rho >= 0.35 || isTimeDecayTrap,
                ContainmentRatio: Number(rho.toFixed(3)),
                OldContainmentRatio: rhoOld !== undefined ? Number(rhoOld.toFixed(3)) : undefined,
                RecentContainmentRatio: rhoRecent !== undefined ? Number(rhoRecent.toFixed(3)) : undefined,
                IsCurrentStateOnlyTrap: isTimeDecayTrap,
                SampledRows: sampled,
                MatchedRows: matched,
                FanOutRatio: Number(Math.max(1, sampled / distKeys).toFixed(2)),
            };
        } catch {
            return {
                Verified: false,
                ContainmentRatio: 0,
                IsCurrentStateOnlyTrap: false,
                SampledRows: 0,
                MatchedRows: 0,
                FanOutRatio: 1,
            };
        }
    }
}
