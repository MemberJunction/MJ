/**
 * @fileoverview Dual-dialect parameterized SQL Server / PostgreSQL fixture claim store
 * and DDL / query builders for throwaway-DB world fixture claiming.
 * @module @memberjunction/testing-engine
 */

import { randomUUID } from 'node:crypto';
import type {
    WorldClaimFieldMap,
    WorldClaimGraphNodeSpec,
    WorldClaimHandle,
    WorldClaimOptions,
    WorldClaimPredicates,
    WorldClaimRecord,
    WorldClaimScalarValue,
    WorldClaimStatus,
} from '@memberjunction/testing-engine-base';
import {
    ApplyClaimTransition,
    ApplyTerminalTransition,
    BuildClaimHandle,
    BuildNodePredicates,
    DEFAULT_WORLD_CLAIM_LEASE_MS,
    ResolveClaimOptions,
    ResolveGraphOrder,
    ValidateCanonicalRegistration,
    WorldClaimTokenError,
    WorldPoolExhaustedError,
    WorldReadOnlyFixtureError,
    type WorldFixtureClaimStore,
} from './fixture-claim-core';

/** Default SQL table name used for throwaway-DB world fixture claim coordination. */
export const DEFAULT_WORLD_CLAIM_TABLE_NAME = '__mj_test_world_claim';

const SAFE_SQL_IDENTIFIER_PATTERN = /^[A-Za-z_][A-Za-z0-9_]*$/;
const SAFE_QUALIFIED_SQL_IDENTIFIER_PATTERN = /^[A-Za-z_][A-Za-z0-9_]*(?:\.[A-Za-z_][A-Za-z0-9_]*)?$/;

/** Supported SQL dialects for atomic fixture claim locking. */
export type SqlDialect = 'sqlserver' | 'postgresql';

/** Parameter value bound into a dialect claim query. */
export type SqlClaimParameterValue = string | number | boolean | null;

/** Parameterized SQL statement produced by {@link BuildClaimSql}. */
export interface BuiltClaimSqlQuery {
    Sql: string;
    Parameters: SqlClaimParameterValue[];
}

/** Row shape returned by the throwaway-DB claim table. */
export interface SqlClaimRow {
    EntityName: string;
    PrimaryKeyID: string;
    FieldsJson: string | WorldClaimFieldMap;
    Status: WorldClaimStatus;
    CanonicalReadOnly: boolean | number;
    ClaimedBy: string | null;
    ClaimToken: string | null;
    ClaimedAt: string | null;
    LeaseExpiresAt: string | null;
}

/** Thin query executor interface decoupling {@link SqlFixtureClaimStore} from concrete DB drivers. */
export interface SqlClaimQueryExecutor {
    Query<TRow = SqlClaimRow>(
        sql: string,
        parameters: ReadonlyArray<SqlClaimParameterValue>
    ): Promise<ReadonlyArray<TRow>>;

    /** Optional transaction wrapper for all-or-nothing multi-node `ClaimGraph` execution. */
    WithTransaction?<T>(operation: (transactionExecutor: SqlClaimQueryExecutor) => Promise<T>): Promise<T>;
}

/** Options accepted by {@link BuildClaimSql}. */
export interface BuildClaimSqlOptions {
    Dialect: SqlDialect;
    EntityName: string;
    Predicates: WorldClaimPredicates;
    OwnerId: string;
    ClaimToken: string;
    ClaimedAtIso: string;
    LeaseExpiresAtIso: string;
    TableName?: string;
    ExcludedPrimaryKeys?: ReadonlyArray<string>;
}

/** Construction options for {@link SqlFixtureClaimStore}. */
export interface SqlFixtureClaimStoreOptions {
    Dialect: SqlDialect;
    Executor: SqlClaimQueryExecutor;
    TableName?: string;
    DefaultLeaseMs?: number;
    Now?: () => number;
}

function validateTableName(tableName: string): string {
    if (!SAFE_QUALIFIED_SQL_IDENTIFIER_PATTERN.test(tableName)) {
        throw new Error(`Invalid SQL claim table identifier '${tableName}'.`);
    }
    return tableName;
}

function validatePredicateKey(key: string): string {
    if (!SAFE_SQL_IDENTIFIER_PATTERN.test(key)) {
        throw new Error(`Invalid SQL claim predicate key '${key}'.`);
    }
    return key;
}

function quoteTableName(dialect: SqlDialect, tableName: string): string {
    const validated = validateTableName(tableName);
    const parts = validated.split('.');
    return dialect === 'sqlserver'
        ? parts.map((p) => `[${p}]`).join('.')
        : parts.map((p) => `"${p}"`).join('.');
}

function nextPlaceholder(dialect: SqlDialect, params: SqlClaimParameterValue[], value: SqlClaimParameterValue): string {
    params.push(value);
    return dialect === 'sqlserver' ? `@p${params.length}` : `$${params.length}`;
}

function toPredicateParamString(value: Exclude<WorldClaimScalarValue, null>): string {
    return String(value);
}

function appendPredicateClauses(
    dialect: SqlDialect,
    predicates: WorldClaimPredicates,
    params: SqlClaimParameterValue[],
    clauses: string[]
): void {
    for (const [rawKey, value] of Object.entries(predicates)) {
        const key = validatePredicateKey(rawKey);
        if (dialect === 'sqlserver') {
            const pathParam = nextPlaceholder(dialect, params, `$.${key}`);
            if (value === null) {
                clauses.push(`JSON_VALUE(FieldsJson, ${pathParam}) IS NULL`);
            } else {
                const valueParam = nextPlaceholder(dialect, params, toPredicateParamString(value));
                clauses.push(`JSON_VALUE(FieldsJson, ${pathParam}) = ${valueParam}`);
            }
        } else {
            const keyParam = nextPlaceholder(dialect, params, key);
            if (value === null) {
                clauses.push(`("FieldsJson"::jsonb ->> ${keyParam}) IS NULL`);
            } else {
                const valueParam = nextPlaceholder(dialect, params, toPredicateParamString(value));
                clauses.push(`("FieldsJson"::jsonb ->> ${keyParam}) = ${valueParam}`);
            }
        }
    }
}

function appendExcludedKeyClause(
    dialect: SqlDialect,
    excludedKeys: ReadonlyArray<string> | undefined,
    params: SqlClaimParameterValue[],
    clauses: string[]
): void {
    if (!excludedKeys || excludedKeys.length === 0) {
        return;
    }
    const placeholders = excludedKeys.map((pk) => nextPlaceholder(dialect, params, pk));
    const col = dialect === 'sqlserver' ? 'PrimaryKeyID' : '"PrimaryKeyID"';
    clauses.push(`${col} NOT IN (${placeholders.join(', ')})`);
}

/**
 * Builds a parameterized, concurrency-safe claim statement for SQL Server
 * (`WITH (UPDLOCK, ROWLOCK, READPAST)`) or PostgreSQL (`FOR UPDATE SKIP LOCKED`).
 * Zero predicate values or predicate keys are interpolated into the SQL text.
 */
export function BuildClaimSql(options: BuildClaimSqlOptions): BuiltClaimSqlQuery {
    const tableName = options.TableName ?? DEFAULT_WORLD_CLAIM_TABLE_NAME;
    const quotedTable = quoteTableName(options.Dialect, tableName);
    const params: SqlClaimParameterValue[] = [];
    const entityParam = nextPlaceholder(options.Dialect, params, options.EntityName);
    const nowParam = nextPlaceholder(options.Dialect, params, options.ClaimedAtIso);
    const clauses: string[] = [];

    appendPredicateClauses(options.Dialect, options.Predicates, params, clauses);
    appendExcludedKeyClause(options.Dialect, options.ExcludedPrimaryKeys, params, clauses);

    const ownerParam = nextPlaceholder(options.Dialect, params, options.OwnerId);
    const tokenParam = nextPlaceholder(options.Dialect, params, options.ClaimToken);
    const leaseExpiresParam = nextPlaceholder(options.Dialect, params, options.LeaseExpiresAtIso);
    const extraWhere = clauses.length > 0 ? `\n          AND ${clauses.join('\n          AND ')}` : '';

    if (options.Dialect === 'sqlserver') {
        const sql =
            `WITH NextClaim AS (\n` +
            `    SELECT TOP (1) *\n` +
            `    FROM ${quotedTable} WITH (UPDLOCK, ROWLOCK, READPAST)\n` +
            `    WHERE EntityName = ${entityParam}\n` +
            `      AND CanonicalReadOnly = 0\n` +
            `      AND (\n` +
            `          Status IN ('available', 'released')\n` +
            `          OR (Status = 'claimed' AND LeaseExpiresAt IS NOT NULL AND LeaseExpiresAt <= ${nowParam})\n` +
            `      )${extraWhere}\n` +
            `    ORDER BY PrimaryKeyID ASC\n` +
            `)\n` +
            `UPDATE NextClaim\n` +
            `SET Status = 'claimed',\n` +
            `    ClaimedBy = ${ownerParam},\n` +
            `    ClaimToken = ${tokenParam},\n` +
            `    ClaimedAt = ${nowParam},\n` +
            `    LeaseExpiresAt = ${leaseExpiresParam}\n` +
            `OUTPUT INSERTED.EntityName,\n` +
            `       INSERTED.PrimaryKeyID,\n` +
            `       INSERTED.FieldsJson,\n` +
            `       INSERTED.Status,\n` +
            `       INSERTED.CanonicalReadOnly,\n` +
            `       INSERTED.ClaimedBy,\n` +
            `       INSERTED.ClaimToken,\n` +
            `       INSERTED.ClaimedAt,\n` +
            `       INSERTED.LeaseExpiresAt;`;
        return { Sql: sql, Parameters: params };
    }

    const sql =
        `WITH next_claim AS (\n` +
        `    SELECT "EntityName", "PrimaryKeyID"\n` +
        `    FROM ${quotedTable}\n` +
        `    WHERE "EntityName" = ${entityParam}\n` +
        `      AND "CanonicalReadOnly" = FALSE\n` +
        `      AND (\n` +
        `          "Status" IN ('available', 'released')\n` +
        `          OR ("Status" = 'claimed' AND "LeaseExpiresAt" IS NOT NULL AND "LeaseExpiresAt" <= ${nowParam})\n` +
        `      )${extraWhere}\n` +
        `    ORDER BY "PrimaryKeyID" ASC\n` +
        `    FOR UPDATE SKIP LOCKED\n` +
        `    LIMIT 1\n` +
        `)\n` +
        `UPDATE ${quotedTable} AS t\n` +
        `SET "Status" = 'claimed',\n` +
        `    "ClaimedBy" = ${ownerParam},\n` +
        `    "ClaimToken" = ${tokenParam},\n` +
        `    "ClaimedAt" = ${nowParam},\n` +
        `    "LeaseExpiresAt" = ${leaseExpiresParam}\n` +
        `FROM next_claim\n` +
        `WHERE t."EntityName" = next_claim."EntityName"\n` +
        `  AND t."PrimaryKeyID" = next_claim."PrimaryKeyID"\n` +
        `RETURNING t."EntityName",\n` +
        `          t."PrimaryKeyID",\n` +
        `          t."FieldsJson",\n` +
        `          t."Status",\n` +
        `          t."CanonicalReadOnly",\n` +
        `          t."ClaimedBy",\n` +
        `          t."ClaimToken",\n` +
        `          t."ClaimedAt",\n` +
        `          t."LeaseExpiresAt";`;
    return { Sql: sql, Parameters: params };
}

/**
 * Generates idempotent DDL for the throwaway-DB world fixture claim table
 * (`__mj_test_world_claim` by default) for SQL Server or PostgreSQL.
 */
export function BuildClaimTableDdl(
    dialect: SqlDialect,
    tableName: string = DEFAULT_WORLD_CLAIM_TABLE_NAME
): string {
    const quotedTable = quoteTableName(dialect, tableName);
    const indexSuffix = validateTableName(tableName).replace(/\./g, '_');

    if (dialect === 'sqlserver') {
        return (
            `IF OBJECT_ID(N'${tableName}', N'U') IS NULL\n` +
            `BEGIN\n` +
            `    CREATE TABLE ${quotedTable} (\n` +
            `        EntityName NVARCHAR(255) NOT NULL,\n` +
            `        PrimaryKeyID NVARCHAR(255) NOT NULL,\n` +
            `        FieldsJson NVARCHAR(MAX) NOT NULL,\n` +
            `        Status NVARCHAR(32) NOT NULL,\n` +
            `        CanonicalReadOnly BIT NOT NULL CONSTRAINT DF_${indexSuffix}_ReadOnly DEFAULT (0),\n` +
            `        ClaimedBy NVARCHAR(255) NULL,\n` +
            `        ClaimToken NVARCHAR(128) NULL,\n` +
            `        ClaimedAt NVARCHAR(64) NULL,\n` +
            `        LeaseExpiresAt NVARCHAR(64) NULL,\n` +
            `        CONSTRAINT PK_${indexSuffix} PRIMARY KEY (EntityName, PrimaryKeyID),\n` +
            `        CONSTRAINT CK_${indexSuffix}_Status CHECK (Status IN ('available', 'claimed', 'mutated', 'released'))\n` +
            `    );\n` +
            `    CREATE INDEX IX_${indexSuffix}_Eligibility\n` +
            `        ON ${quotedTable} (EntityName, CanonicalReadOnly, Status, LeaseExpiresAt);\n` +
            `END;`
        );
    }

    return (
        `CREATE TABLE IF NOT EXISTS ${quotedTable} (\n` +
        `    "EntityName" VARCHAR(255) NOT NULL,\n` +
        `    "PrimaryKeyID" VARCHAR(255) NOT NULL,\n` +
        `    "FieldsJson" JSONB NOT NULL,\n` +
        `    "Status" VARCHAR(32) NOT NULL,\n` +
        `    "CanonicalReadOnly" BOOLEAN NOT NULL DEFAULT FALSE,\n` +
        `    "ClaimedBy" VARCHAR(255) NULL,\n` +
        `    "ClaimToken" VARCHAR(128) NULL,\n` +
        `    "ClaimedAt" VARCHAR(64) NULL,\n` +
        `    "LeaseExpiresAt" VARCHAR(64) NULL,\n` +
        `    CONSTRAINT "PK_${indexSuffix}" PRIMARY KEY ("EntityName", "PrimaryKeyID"),\n` +
        `    CONSTRAINT "CK_${indexSuffix}_Status" CHECK ("Status" IN ('available', 'claimed', 'mutated', 'released'))\n` +
        `);\n` +
        `CREATE INDEX IF NOT EXISTS "IX_${indexSuffix}_Eligibility"\n` +
        `    ON ${quotedTable} ("EntityName", "CanonicalReadOnly", "Status", "LeaseExpiresAt");`
    );
}

function mapSqlRowToRecord(row: SqlClaimRow): WorldClaimRecord {
    const parsedFields: WorldClaimFieldMap = typeof row.FieldsJson === 'string'
        ? (JSON.parse(row.FieldsJson) as WorldClaimFieldMap)
        : { ...row.FieldsJson };
    const record: WorldClaimRecord = {
        EntityName: row.EntityName,
        PrimaryKeyID: row.PrimaryKeyID,
        Fields: parsedFields,
        Status: row.Status,
        CanonicalReadOnly: row.CanonicalReadOnly === true || row.CanonicalReadOnly === 1,
    };
    if (row.ClaimedBy !== null) {
        record.ClaimedBy = row.ClaimedBy;
    }
    if (row.ClaimToken !== null) {
        record.ClaimToken = row.ClaimToken;
    }
    if (row.ClaimedAt !== null) {
        record.ClaimedAt = row.ClaimedAt;
    }
    if (row.LeaseExpiresAt !== null) {
        record.LeaseExpiresAt = row.LeaseExpiresAt;
    }
    return record;
}

/**
 * Dual-dialect SQL fixture claim store operating over a thin {@link SqlClaimQueryExecutor}.
 * Keeps zero hard coupling to any database driver package so both SQL Server and PostgreSQL
 * dialects are 100% unit-testable.
 */
export class SqlFixtureClaimStore implements WorldFixtureClaimStore {
    private readonly dialect: SqlDialect;
    private readonly executor: SqlClaimQueryExecutor;
    private readonly tableName: string;
    private readonly quotedTable: string;
    private readonly defaultLeaseMs: number;
    private readonly now: () => number;

    constructor(options: SqlFixtureClaimStoreOptions) {
        this.dialect = options.Dialect;
        this.executor = options.Executor;
        this.tableName = validateTableName(options.TableName ?? DEFAULT_WORLD_CLAIM_TABLE_NAME);
        this.quotedTable = quoteTableName(this.dialect, this.tableName);
        this.defaultLeaseMs = options.DefaultLeaseMs ?? DEFAULT_WORLD_CLAIM_LEASE_MS;
        this.now = options.Now ?? ((): number => Date.now());
    }

    /** Inserts a fixture record if absent; never overwrites existing state or downgrades canonical records. */
    public async RegisterPoolRecord(record: WorldClaimRecord): Promise<void> {
        ValidateCanonicalRegistration(record);
        const existing = await this.getRecordWithExecutor(this.executor, record.EntityName, record.PrimaryKeyID);
        if (existing) {
            if (existing.CanonicalReadOnly && !record.CanonicalReadOnly) {
                throw new WorldReadOnlyFixtureError(
                    record.EntityName,
                    record.PrimaryKeyID,
                    `Cannot downgrade canonical read-only fixture '${record.EntityName}' (${record.PrimaryKeyID}) to a mutable pool record.`
                );
            }
            return;
        }
        const insertedRows = await this.insertIfAbsentRecord(this.executor, record);
        if (insertedRows === 0 && !record.CanonicalReadOnly) {
            const afterRace = await this.getRecordWithExecutor(this.executor, record.EntityName, record.PrimaryKeyID);
            if (afterRace?.CanonicalReadOnly) {
                throw new WorldReadOnlyFixtureError(
                    record.EntityName,
                    record.PrimaryKeyID,
                    `Cannot downgrade canonical read-only fixture '${record.EntityName}' (${record.PrimaryKeyID}) to a mutable pool record.`
                );
            }
        }
    }

    /** Atomically claims a single eligible mutable record using dialect-native row locking. */
    public async Claim(
        entityName: string,
        predicates: WorldClaimPredicates,
        options?: WorldClaimOptions
    ): Promise<WorldClaimHandle> {
        const { OwnerId, LeaseMs } = ResolveClaimOptions(options, undefined, this.defaultLeaseMs);
        const claimed = await this.claimSingleWithExecutor(this.executor, entityName, predicates, OwnerId, LeaseMs);
        if (claimed) {
            return BuildClaimHandle(this, claimed.Record, claimed.ClaimToken);
        }
        if (options?.Mint) {
            const minted = await options.Mint();
            if (minted.CanonicalReadOnly) {
                throw new WorldReadOnlyFixtureError(minted.EntityName, minted.PrimaryKeyID);
            }
            const { Updated, ClaimToken } = ApplyClaimTransition(minted, OwnerId, LeaseMs, this.now());
            await this.insertMintedRecord(this.executor, Updated);
            return BuildClaimHandle(this, Updated, ClaimToken);
        }
        const poolSize = await this.queryMutablePoolSize(this.executor, entityName);
        throw new WorldPoolExhaustedError(entityName, predicates, poolSize);
    }

    /** Atomically claims a graph of records with backtracking, rolling back earlier claims if any node fails. */
    public async ClaimGraph(
        nodes: ReadonlyArray<WorldClaimGraphNodeSpec>,
        options?: WorldClaimOptions
    ): Promise<Readonly<Record<string, WorldClaimHandle>>> {
        if (nodes.length === 0) {
            return {};
        }
        const { OwnerId, LeaseMs } = ResolveClaimOptions(options, undefined, this.defaultLeaseMs);
        const executeGraph = async (exec: SqlClaimQueryExecutor): Promise<Record<string, WorldClaimHandle>> => {
            const ordered = ResolveGraphOrder(nodes);
            const claimedByAlias: Record<string, WorldClaimRecord> = {};
            const acquired: Array<{ Alias: string; Record: WorldClaimRecord; ClaimToken: string }> = [];
            let deepestFailure: { Depth: number; EntityName: string; Predicates: WorldClaimPredicates } | undefined;

            const tryClaimAtIndex = async (idx: number): Promise<boolean> => {
                if (idx === ordered.length) {
                    return true;
                }
                const node = ordered[idx];
                const predicates = BuildNodePredicates(node, claimedByAlias);
                const triedAtLevel: string[] = [];

                while (true) {
                    const heldForEntity = acquired
                        .filter((item) => item.Record.EntityName === node.EntityName)
                        .map((item) => item.Record.PrimaryKeyID);
                    const excludedKeys = [...heldForEntity, ...triedAtLevel];
                    const result = await this.claimSingleWithExecutor(exec, node.EntityName, predicates, OwnerId, LeaseMs, excludedKeys);
                    if (!result) {
                        if (!deepestFailure || idx >= deepestFailure.Depth) {
                            deepestFailure = { Depth: idx, EntityName: node.EntityName, Predicates: predicates };
                        }
                        return false;
                    }
                    triedAtLevel.push(result.Record.PrimaryKeyID);
                    const entry = { Alias: node.Alias, Record: result.Record, ClaimToken: result.ClaimToken };
                    claimedByAlias[node.Alias] = result.Record;
                    acquired.push(entry);

                    if (await tryClaimAtIndex(idx + 1)) {
                        return true;
                    }
                    acquired.pop();
                    delete claimedByAlias[node.Alias];
                    await this.transitionWithExecutor(exec, entry.Record.EntityName, entry.Record.PrimaryKeyID, entry.ClaimToken, 'released');
                }
            };

            try {
                const matched = await tryClaimAtIndex(0);
                if (!matched) {
                    const failure = deepestFailure ?? {
                        Depth: 0,
                        EntityName: ordered[0].EntityName,
                        Predicates: ordered[0].Predicates,
                    };
                    const poolSize = await this.queryMutablePoolSize(exec, failure.EntityName);
                    throw new WorldPoolExhaustedError(failure.EntityName, failure.Predicates, poolSize);
                }
            } catch (error) {
                for (let i = acquired.length - 1; i >= 0; i--) {
                    const item = acquired[i];
                    await this.transitionWithExecutor(exec, item.Record.EntityName, item.Record.PrimaryKeyID, item.ClaimToken, 'released');
                }
                throw error;
            }

            const handles: Record<string, WorldClaimHandle> = {};
            for (const item of acquired) {
                handles[item.Alias] = BuildClaimHandle(this, item.Record, item.ClaimToken);
            }
            return handles;
        };

        return this.executor.WithTransaction ? this.executor.WithTransaction(executeGraph) : executeGraph(this.executor);
    }

    /** Marks a claimed record as `'mutated'` and merges updated fields. */
    public async MarkMutated(
        entityName: string,
        primaryKeyId: string,
        claimToken: string,
        updatedFields?: WorldClaimPredicates
    ): Promise<void> {
        await this.transitionWithExecutor(this.executor, entityName, primaryKeyId, claimToken, 'mutated', updatedFields);
    }

    /** Releases a claimed record back to `'released'` and merges updated fields. */
    public async Release(
        entityName: string,
        primaryKeyId: string,
        claimToken: string,
        updatedFields?: WorldClaimPredicates
    ): Promise<void> {
        await this.transitionWithExecutor(this.executor, entityName, primaryKeyId, claimToken, 'released', updatedFields);
    }

    /** Fetches a record snapshot from the SQL claim table by entity name and primary key. */
    public async GetRecord(entityName: string, primaryKeyId: string): Promise<WorldClaimRecord | undefined> {
        return this.getRecordWithExecutor(this.executor, entityName, primaryKeyId);
    }

    private async claimSingleWithExecutor(
        exec: SqlClaimQueryExecutor,
        entityName: string,
        predicates: WorldClaimPredicates,
        ownerId: string,
        leaseMs: number,
        excludedPrimaryKeys?: ReadonlyArray<string>
    ): Promise<{ Record: WorldClaimRecord; ClaimToken: string } | undefined> {
        const nowMs = this.now();
        const claimToken = randomUUID();
        const built = BuildClaimSql({
            Dialect: this.dialect,
            EntityName: entityName,
            Predicates: predicates,
            OwnerId: ownerId,
            ClaimToken: claimToken,
            ClaimedAtIso: new Date(nowMs).toISOString(),
            LeaseExpiresAtIso: new Date(nowMs + leaseMs).toISOString(),
            TableName: this.tableName,
            ExcludedPrimaryKeys: excludedPrimaryKeys,
        });
        const rows = await exec.Query<SqlClaimRow>(built.Sql, built.Parameters);
        if (rows.length === 0) {
            return undefined;
        }
        const record = mapSqlRowToRecord(rows[0]);
        return { Record: record, ClaimToken: record.ClaimToken ?? claimToken };
    }

    private async transitionWithExecutor(
        exec: SqlClaimQueryExecutor,
        entityName: string,
        primaryKeyId: string,
        claimToken: string,
        nextStatus: 'mutated' | 'released',
        updatedFields?: WorldClaimPredicates
    ): Promise<void> {
        const existing = await this.getRecordWithExecutor(exec, entityName, primaryKeyId);
        const updated = ApplyTerminalTransition(existing, entityName, primaryKeyId, claimToken, nextStatus, updatedFields);
        const params: SqlClaimParameterValue[] = [];
        const statusParam = nextPlaceholder(this.dialect, params, nextStatus);
        const fieldsParam = nextPlaceholder(this.dialect, params, JSON.stringify(updated.Fields));
        const entityParam = nextPlaceholder(this.dialect, params, entityName);
        const pkParam = nextPlaceholder(this.dialect, params, primaryKeyId);
        const tokenParam = nextPlaceholder(this.dialect, params, claimToken);

        const sql = this.dialect === 'sqlserver'
            ? `UPDATE ${this.quotedTable}\n` +
              `SET Status = ${statusParam}, FieldsJson = ${fieldsParam}, ClaimedBy = NULL, ClaimToken = NULL, ClaimedAt = NULL, LeaseExpiresAt = NULL\n` +
              `OUTPUT INSERTED.PrimaryKeyID\n` +
              `WHERE EntityName = ${entityParam} AND PrimaryKeyID = ${pkParam} AND Status = 'claimed' AND ClaimToken = ${tokenParam} AND CanonicalReadOnly = 0;`
            : `UPDATE ${this.quotedTable}\n` +
              `SET "Status" = ${statusParam}, "FieldsJson" = ${fieldsParam}::jsonb, "ClaimedBy" = NULL, "ClaimToken" = NULL, "ClaimedAt" = NULL, "LeaseExpiresAt" = NULL\n` +
              `WHERE "EntityName" = ${entityParam} AND "PrimaryKeyID" = ${pkParam} AND "Status" = 'claimed' AND "ClaimToken" = ${tokenParam} AND "CanonicalReadOnly" = FALSE\n` +
              `RETURNING "PrimaryKeyID";`;
        const updatedRows = await exec.Query<{ PrimaryKeyID: string }>(sql, params);
        if (updatedRows.length === 0) {
            throw new WorldClaimTokenError(
                entityName,
                primaryKeyId,
                `Claim token mismatch or lease lost while transitioning '${entityName}' (${primaryKeyId}) to '${nextStatus}'.`
            );
        }
    }

    private buildRecordParams(record: WorldClaimRecord): {
        Params: SqlClaimParameterValue[];
        EntityParam: string;
        PkParam: string;
        FieldsParam: string;
        StatusParam: string;
        ReadOnlyParam: string;
        OwnerParam: string;
        TokenParam: string;
        ClaimedAtParam: string;
        LeaseExpiresParam: string;
    } {
        const params: SqlClaimParameterValue[] = [];
        return {
            Params: params,
            EntityParam: nextPlaceholder(this.dialect, params, record.EntityName),
            PkParam: nextPlaceholder(this.dialect, params, record.PrimaryKeyID),
            FieldsParam: nextPlaceholder(this.dialect, params, JSON.stringify(record.Fields)),
            StatusParam: nextPlaceholder(this.dialect, params, record.Status),
            ReadOnlyParam: nextPlaceholder(
                this.dialect,
                params,
                this.dialect === 'sqlserver' ? (record.CanonicalReadOnly ? 1 : 0) : record.CanonicalReadOnly
            ),
            OwnerParam: nextPlaceholder(this.dialect, params, record.ClaimedBy ?? null),
            TokenParam: nextPlaceholder(this.dialect, params, record.ClaimToken ?? null),
            ClaimedAtParam: nextPlaceholder(this.dialect, params, record.ClaimedAt ?? null),
            LeaseExpiresParam: nextPlaceholder(this.dialect, params, record.LeaseExpiresAt ?? null),
        };
    }

    private async insertIfAbsentRecord(exec: SqlClaimQueryExecutor, record: WorldClaimRecord): Promise<number> {
        const p = this.buildRecordParams(record);
        const sql = this.dialect === 'sqlserver'
            ? `INSERT INTO ${this.quotedTable} (EntityName, PrimaryKeyID, FieldsJson, Status, CanonicalReadOnly, ClaimedBy, ClaimToken, ClaimedAt, LeaseExpiresAt)\n` +
              `OUTPUT INSERTED.PrimaryKeyID\n` +
              `SELECT ${p.EntityParam}, ${p.PkParam}, ${p.FieldsParam}, ${p.StatusParam}, ${p.ReadOnlyParam}, ${p.OwnerParam}, ${p.TokenParam}, ${p.ClaimedAtParam}, ${p.LeaseExpiresParam}\n` +
              `WHERE NOT EXISTS (\n` +
              `    SELECT 1 FROM ${this.quotedTable} WITH (UPDLOCK, HOLDLOCK)\n` +
              `    WHERE EntityName = ${p.EntityParam} AND PrimaryKeyID = ${p.PkParam}\n` +
              `);`
            : `INSERT INTO ${this.quotedTable} ("EntityName", "PrimaryKeyID", "FieldsJson", "Status", "CanonicalReadOnly", "ClaimedBy", "ClaimToken", "ClaimedAt", "LeaseExpiresAt")\n` +
              `VALUES (${p.EntityParam}, ${p.PkParam}, ${p.FieldsParam}::jsonb, ${p.StatusParam}, ${p.ReadOnlyParam}, ${p.OwnerParam}, ${p.TokenParam}, ${p.ClaimedAtParam}, ${p.LeaseExpiresParam})\n` +
              `ON CONFLICT ("EntityName", "PrimaryKeyID") DO NOTHING\n` +
              `RETURNING "PrimaryKeyID";`;
        const rows = await exec.Query<{ PrimaryKeyID: string }>(sql, p.Params);
        return rows.length;
    }

    private async insertMintedRecord(exec: SqlClaimQueryExecutor, record: WorldClaimRecord): Promise<void> {
        const p = this.buildRecordParams(record);
        const sql = this.dialect === 'sqlserver'
            ? `INSERT INTO ${this.quotedTable} (EntityName, PrimaryKeyID, FieldsJson, Status, CanonicalReadOnly, ClaimedBy, ClaimToken, ClaimedAt, LeaseExpiresAt)\n` +
              `OUTPUT INSERTED.PrimaryKeyID\n` +
              `VALUES (${p.EntityParam}, ${p.PkParam}, ${p.FieldsParam}, ${p.StatusParam}, ${p.ReadOnlyParam}, ${p.OwnerParam}, ${p.TokenParam}, ${p.ClaimedAtParam}, ${p.LeaseExpiresParam});`
            : `INSERT INTO ${this.quotedTable} ("EntityName", "PrimaryKeyID", "FieldsJson", "Status", "CanonicalReadOnly", "ClaimedBy", "ClaimToken", "ClaimedAt", "LeaseExpiresAt")\n` +
              `VALUES (${p.EntityParam}, ${p.PkParam}, ${p.FieldsParam}::jsonb, ${p.StatusParam}, ${p.ReadOnlyParam}, ${p.OwnerParam}, ${p.TokenParam}, ${p.ClaimedAtParam}, ${p.LeaseExpiresParam})\n` +
              `ON CONFLICT ("EntityName", "PrimaryKeyID") DO NOTHING\n` +
              `RETURNING "PrimaryKeyID";`;
        const rows = await exec.Query<{ PrimaryKeyID: string }>(sql, p.Params);
        if (rows.length === 0) {
            throw new Error(
                `Minted fixture '${record.EntityName}' (${record.PrimaryKeyID}) collides with an existing record.`
            );
        }
    }

    private async getRecordWithExecutor(
        exec: SqlClaimQueryExecutor,
        entityName: string,
        primaryKeyId: string
    ): Promise<WorldClaimRecord | undefined> {
        const params: SqlClaimParameterValue[] = [];
        const entityParam = nextPlaceholder(this.dialect, params, entityName);
        const pkParam = nextPlaceholder(this.dialect, params, primaryKeyId);
        const sql = this.dialect === 'sqlserver'
            ? `SELECT EntityName, PrimaryKeyID, FieldsJson, Status, CanonicalReadOnly, ClaimedBy, ClaimToken, ClaimedAt, LeaseExpiresAt\n` +
              `FROM ${this.quotedTable} WHERE EntityName = ${entityParam} AND PrimaryKeyID = ${pkParam};`
            : `SELECT "EntityName", "PrimaryKeyID", "FieldsJson", "Status", "CanonicalReadOnly", "ClaimedBy", "ClaimToken", "ClaimedAt", "LeaseExpiresAt"\n` +
              `FROM ${this.quotedTable} WHERE "EntityName" = ${entityParam} AND "PrimaryKeyID" = ${pkParam};`;
        const rows = await exec.Query<SqlClaimRow>(sql, params);
        return rows.length > 0 ? mapSqlRowToRecord(rows[0]) : undefined;
    }

    private async queryMutablePoolSize(exec: SqlClaimQueryExecutor, entityName: string): Promise<number> {
        const params: SqlClaimParameterValue[] = [];
        const entityParam = nextPlaceholder(this.dialect, params, entityName);
        const sql = this.dialect === 'sqlserver'
            ? `SELECT COUNT(1) AS PoolSize FROM ${this.quotedTable} WHERE EntityName = ${entityParam} AND CanonicalReadOnly = 0;`
            : `SELECT COUNT(1) AS "PoolSize" FROM ${this.quotedTable} WHERE "EntityName" = ${entityParam} AND "CanonicalReadOnly" = FALSE;`;
        const rows = await exec.Query<{ PoolSize: number | string }>(sql, params);
        if (rows.length === 0) {
            return 0;
        }
        const parsed = Number(rows[0].PoolSize);
        return Number.isFinite(parsed) ? parsed : 0;
    }
}
