import { Metadata, TransactionGroupBase, TransactionItem, TransactionResult, LogError, type RLSSessionStamp, type UserInfo } from "@memberjunction/core";
import sql from 'mssql';
import { SQLServerDataProvider } from "./SQLServerDataProvider";
import { GenericDatabaseProvider } from "@memberjunction/generic-database-provider";
import { ApplySQLServerSessionStamp, ApplySQLServerUserAuditStamp } from "./rlsSessionStamping";

const SQLSERVER_RLS_STAMP_PARAM_COUNT = 8; // 8 canonical mj.* session keys bound when EnableRLSSessionStamping is true
const SQLSERVER_USER_AUDIT_STAMP_PARAM_COUNT = 1; // 1 mj.user_id session key bound for lightweight write-path user-audit stamping

function rlsStampKey(stamp: RLSSessionStamp): string {
    return JSON.stringify([
        stamp.UserID,
        stamp.RoleIDsCSV,
        stamp.UserEmail,
        stamp.ScopeResourceID,
        stamp.ScopeResourceType,
        stamp.ActingOrganizationID,
        stamp.ActingPersonID,
        stamp.ActingScopeID,
    ]);
}

type SqlGroupRowValue = string | number | boolean | Date | Uint8Array | object | null | undefined;
type SqlGroupRow = Record<string, SqlGroupRowValue>;

/**
 * SQL Server implementation of the TransactionGroupBase.
 *
 * When created via {@link SQLServerDataProvider.CreateTransactionGroup}, participates directly in
 * the owning provider's transaction lifecycle (`BeginTransaction` / `CommitTransaction` /
 * `RollbackTransaction`), supporting nested savepoints, `TransactionAffinity`, `RunAfterCommit`,
 * and per-request provider isolation.
 */
export class SQLServerTransactionGroup extends TransactionGroupBase {
    private readonly _provider?: SQLServerDataProvider;
    private _activeTransaction: sql.Transaction | null = null;
    private _activeProvider: SQLServerDataProvider | null = null;
    private _managedByProvider = false;
    private _groupTxOpen = false;

    public constructor(provider?: SQLServerDataProvider) {
        super();
        this._provider = provider;
    }

    private doesItemNeedUserAuditStamp(item: TransactionItem): boolean {
        return (
            item.BaseEntity?.EntityInfo?.HasUserAuditFields === true ||
            (item.OperationType === 'Delete' && item.BaseEntity?.EntityInfo?.CascadeDeletes === true)
        );
    }

    private applyItemSessionStamp(
        request: sql.Request,
        sqlText: string,
        sqlProvider: SQLServerDataProvider,
        contextUser: UserInfo | null | undefined,
        description: string,
        entityHasUserAudit: boolean
    ): string {
        if (sqlProvider.EnableRLSSessionStamping) {
            return ApplySQLServerSessionStamp(
                request,
                sqlText,
                sqlProvider.ResolveRLSSessionStamp(contextUser, description)
            );
        }
        if (sqlProvider.ShouldStampUserAuditOnWrites && entityHasUserAudit) {
            const userId = sqlProvider.ResolveUserAuditUserID(contextUser);
            return ApplySQLServerUserAuditStamp(request, sqlText, userId, true);
        }
        return sqlText;
    }

    private resolveProvider(items: TransactionItem[]): SQLServerDataProvider {
        if (this._provider) {
            return this._provider;
        }
        const entityProvider = items[0]?.BaseEntity?.ProviderToUse as SQLServerDataProvider | undefined;
        if (
            entityProvider &&
            typeof entityProvider.BeginTransaction === 'function' &&
            typeof entityProvider.ProcessEntityRows === 'function'
        ) {
            return entityProvider;
        }
        return <SQLServerDataProvider>Metadata.Provider; // global-provider-ok: legacy 0-arg fallback when no owning provider was supplied
    }

    private hasProviderTransactionLifecycle(provider: SQLServerDataProvider | null | undefined): provider is SQLServerDataProvider {
        return Boolean(
            provider &&
            typeof provider.BeginTransaction === 'function' &&
            typeof provider.CommitTransaction === 'function' &&
            typeof provider.RollbackTransaction === 'function'
        );
    }

    protected override BeginGroupTransaction(): Promise<void> {
        const items = this.PendingTransactions;
        if (items.length === 0) {
            return Promise.resolve();
        }
        const sqlProvider = this.resolveProvider(items);
        this._activeProvider = sqlProvider;
        if (this.hasProviderTransactionLifecycle(sqlProvider)) {
            this._managedByProvider = true;
            // Synchronous call in prefix so TransactionAffinity.Claim() binds Submit()'s async scope
            return sqlProvider.BeginTransaction().then(() => {
                const tx = sqlProvider.ActiveTransactionHandle;
                if (!tx) {
                    throw new Error('SQLServerTransactionGroup: provider.BeginTransaction() completed without an active transaction handle');
                }
                this._activeTransaction = tx;
                this._groupTxOpen = true;
            });
        }

        // Legacy standalone fallback (e.g. unit tests constructing SQLServerTransactionGroup() with a stub provider)
        this._managedByProvider = false;
        const pool: sql.ConnectionPool = items[0].ExtraData.dataSource;
        const transaction = new sql.Transaction(pool);
        return transaction.begin().then(() => {
            this._activeTransaction = transaction;
            this._groupTxOpen = true;
        });
    }

    protected override async CommitGroupTransaction(): Promise<void> {
        if (!this._groupTxOpen) {
            return;
        }
        this._groupTxOpen = false;
        const tx = this._activeTransaction;
        const provider = this._activeProvider;
        this._activeTransaction = null;
        this._activeProvider = null;
        if (this._managedByProvider && provider) {
            await provider.CommitTransaction();
        } else if (tx) {
            await tx.commit();
        }
    }

    protected override async RollbackGroupTransaction(): Promise<void> {
        if (!this._groupTxOpen) {
            return;
        }
        this._groupTxOpen = false;
        const tx = this._activeTransaction;
        const provider = this._activeProvider;
        this._activeTransaction = null;
        this._activeProvider = null;
        try {
            if (this._managedByProvider && provider) {
                await provider.RollbackTransaction();
            } else if (tx) {
                await tx.rollback();
            }
        } catch (rollbackError) {
            LogError(`Failed to rollback after operation error: ${rollbackError}`);
        }
    }

    private async executeOnTransaction<TRow>(
        transaction: sql.Transaction,
        sqlProvider: SQLServerDataProvider | null | undefined,
        description: string,
        run: (tx: sql.Transaction) => Promise<sql.IResult<TRow>>,
    ): Promise<sql.IResult<TRow>> {
        if (sqlProvider && typeof sqlProvider.ExecuteOnTransactionHandle === 'function') {
            return sqlProvider.ExecuteOnTransactionHandle(transaction, description, run);
        }
        return run(transaction);
    }

    protected async HandleSubmit(): Promise<TransactionResult[]> {
        const returnResults: TransactionResult[] = [];
        const items = this.PendingTransactions;
        if (items.length > 0) {
            const openedLocally = !this._groupTxOpen;
            if (openedLocally) {
                await this.BeginGroupTransaction();
            }
            const sqlProvider = this._activeProvider ?? this.resolveProvider(items);
            const transaction = this._activeTransaction!;

            try {
                if (this.Variables.length > 0) {
                    // need to execute in order since there are dependencies between the transaction items for the given variables
                    for (const item of items) {
                        // execute the individual query
                        let result: SqlGroupRow[] | Error | undefined;
                        let bSuccess: boolean = false;
                        try {
                            const numValueSet = this.SetEntityValuesFromVariables(item.BaseEntity); // set the variables that this item needs
                            if (numValueSet > 0 && item.OperationType !== 'Delete') {
                                // for creates/updates where we set 1+ variable into the entity, we need to update the instruction
                                // GetSaveSQL is async because it may need to encrypt field values
                                const bCreate = item.OperationType === 'Create';
                                const spName = sqlProvider.GetCreateUpdateSPName(item.BaseEntity, bCreate);
                                const newInstruction = await sqlProvider.GetSaveSQL(item.BaseEntity, bCreate, spName, item.BaseEntity.ContextCurrentUser, transaction);
                                item.Instruction = newInstruction; // update the instruction with the new values
                            }

                            if (item.Vars && Array.isArray(item.Vars)) {
                                // Replace ? with @p0, @p1, etc. in the query
                                let paramIndex = 0;
                                item.Instruction = item.Instruction.replace(/\?/g, () => `@p${paramIndex++}`);
                            }

                            // Log the SQL statement before execution
                            const description = `${item.OperationType} ${item.ExtraData?.entityName || 'entity'} (Transaction Group)`;
                            await GenericDatabaseProvider.LogSQLStatement(
                                item.Instruction,
                                item.Vars,
                                description,
                                true, // isMutation
                                item.ExtraData?.simpleSQLFallback
                            );

                            const queryResult = await this.executeOnTransaction<SqlGroupRow>(
                                transaction,
                                sqlProvider,
                                description,
                                async (tx) => {
                                    const request = new sql.Request(tx);
                                    if (item.Vars && Array.isArray(item.Vars)) {
                                        item.Vars.forEach((value, index) => {
                                            request.input(`p${index}`, value);
                                        });
                                    }
                                    const sqlToRun = this.applyItemSessionStamp(
                                        request,
                                        item.Instruction,
                                        sqlProvider,
                                        item.BaseEntity?.ContextCurrentUser,
                                        description,
                                        this.doesItemNeedUserAuditStamp(item)
                                    );
                                    return request.query<SqlGroupRow>(sqlToRun);
                                },
                            );
                            const rawResult = queryResult.recordset;

                            if (rawResult && rawResult.length > 0) {
                                // Process the result to handle timezone conversions and decryption
                                const processedRows = await sqlProvider.ProcessEntityRows(rawResult, item.BaseEntity.EntityInfo, item.BaseEntity.ContextCurrentUser) as SqlGroupRow[];
                                result = processedRows;
                                this.SetVariableValuesFromEntity(item.BaseEntity, processedRows[0]); // set the variables that this item defines after the save is done
                            }
                            bSuccess = Array.isArray(result) && result.length > 0;
                        }
                        catch (e) {
                            const failure = e instanceof Error ? e : new Error(String(e));
                            result = failure;
                            bSuccess = false;

                            // Immediately rollback on first failure
                            await this.RollbackGroupTransaction();

                            // Create result for the failed operation
                            returnResults.push(new TransactionResult(item, result, bSuccess));

                            // Throw error immediately to stop processing
                            const errorMessage = e instanceof Error ? e.message : String(e);
                            throw new Error(`Transaction rolled back due to operation failure: ${errorMessage}`);
                        }
                        // save the results
                        returnResults.push(new TransactionResult(item, Array.isArray(result) && result.length > 0 ? result[0] : result, bSuccess));
                    }
                }
                else if (this.BatchedSubmit) {
                    await this.executeBatchedNoVars(items, transaction, sqlProvider, returnResults);
                }
                else {
                    // execute individually since there are no variable dependencies, but we want to avoid
                    // variable conflicts between different stored procedure calls that might use same variable names
                    for (const item of items) {
                        let result: SqlGroupRow[] | Error | null = null;
                        let bSuccess: boolean = false;
                        try {
                            const description = `${item.OperationType} ${item.ExtraData?.entityName || 'entity'} (Transaction Group)`;
                            let instructionToRun = item.Instruction;
                            if (item.Vars && Array.isArray(item.Vars)) {
                                let paramIndex = 0;
                                instructionToRun = item.Instruction.replace(/\?/g, () => `@p${paramIndex++}`);
                            }

                            await GenericDatabaseProvider.LogSQLStatement(
                                instructionToRun,
                                item.Vars,
                                description,
                                true, // isMutation
                                item.ExtraData?.simpleSQLFallback
                            );

                            const queryResult = await this.executeOnTransaction<SqlGroupRow>(
                                transaction,
                                sqlProvider,
                                description,
                                async (tx) => {
                                    const request = new sql.Request(tx);
                                    if (item.Vars && Array.isArray(item.Vars)) {
                                        item.Vars.forEach((value, index) => {
                                            request.input(`p${index}`, value);
                                        });
                                    }
                                    const sqlToRun = this.applyItemSessionStamp(
                                        request,
                                        instructionToRun,
                                        sqlProvider,
                                        item.BaseEntity?.ContextCurrentUser,
                                        description,
                                        this.doesItemNeedUserAuditStamp(item)
                                    );
                                    return request.query<SqlGroupRow>(sqlToRun);
                                },
                            );
                            const rawResult = queryResult.recordset;

                            if (rawResult && rawResult.length > 0) {
                                result = await sqlProvider.ProcessEntityRows(rawResult, item.BaseEntity.EntityInfo, item.BaseEntity.ContextCurrentUser) as SqlGroupRow[];
                            }
                            bSuccess = Array.isArray(result) && result.length > 0;
                        }
                        catch (e) {
                            const failure = e instanceof Error ? e : new Error(String(e));
                            result = failure;
                            bSuccess = false;

                            // Immediately rollback on first failure
                            await this.RollbackGroupTransaction();

                            // Create result for the failed operation
                            returnResults.push(new TransactionResult(item, result, bSuccess));

                            // Throw error immediately to stop processing
                            const errorMessage = e instanceof Error ? e.message : String(e);
                            throw new Error(`Transaction rolled back due to operation failure: ${errorMessage}`);
                        }
                        // save the results
                        returnResults.push(new TransactionResult(item, Array.isArray(result) && result.length > 0 ? result[0] : result, bSuccess));
                    }
                }

                if (openedLocally) {
                    await this.CommitGroupTransaction();
                }
            } catch (error) {
                await this.RollbackGroupTransaction();

                // Re-throw the original error (which may already indicate rollback occurred)
                if (error instanceof Error) {
                    throw error;
                } else {
                    throw new Error(`Transaction failed: ${String(error)}. All changes have been rolled back.`);
                }
            }
        }
        return returnResults;
    }

    /**
     * Blank out string literals and comments, preserving length and line structure, so a regex can
     * scan SQL *code* without matching text that merely looks like code. Only used to locate
     * positions — every edit is applied to the original string at the offsets found here.
     */
    private static maskNonCode(sql: string): string {
        const out = sql.split('');
        let i = 0;
        while (i < sql.length) {
            const ch = sql[i];
            if (ch === "'") {
                out[i] = ' ';
                i++;
                while (i < sql.length) {
                    if (sql[i] === "'" && sql[i + 1] === "'") { out[i] = ' '; out[i + 1] = ' '; i += 2; continue; }
                    const end = sql[i] === "'";
                    out[i] = ' ';
                    i++;
                    if (end) break;
                }
                continue;
            }
            if (ch === '-' && sql[i + 1] === '-') {
                while (i < sql.length && sql[i] !== '\n') { out[i] = ' '; i++; }
                continue;
            }
            if (ch === '/' && sql[i + 1] === '*') {
                while (i < sql.length && !(sql[i] === '*' && sql[i + 1] === '/')) { if (sql[i] !== '\n') out[i] = ' '; i++; }
                if (i < sql.length) { out[i] = ' '; out[i + 1] = ' '; i += 2; }
                continue;
            }
            i++;
        }
        return out.join('');
    }

    /**
     * Give one batch item its own variable namespace.
     *
     * T-SQL scopes `DECLARE` to the BATCH, not to a statement or a `BEGIN…END` block — there is no
     * block-level declaration scope. So concatenating N generated CRUD wrappers into one batch
     * declares each wrapper's locals N times and SQL Server rejects the whole thing with
     * `The variable name '@X' has already been declared. Variable names must be unique within a
     * query batch or stored procedure.` Every wrapper declares the same three (`@ResultTable`,
     * `@ID`, and `@ResultChangesTable` when the entity tracks record changes), so this fires for
     * ANY group of two or more items — which is every group worth batching.
     *
     * The sequential path never hit this because it sends each item as its own request; its own
     * comment says it executes items individually "to avoid variable conflicts between different
     * stored procedure calls that might use same variable names". Batching gave up that isolation,
     * so it has to reintroduce it here.
     *
     * Renaming is deliberately restricted to names this item DECLARES. A generated wrapper also
     * contains named ARGUMENTS to the procedures it calls (`EXEC … @EntityName='MJ: Tasks',
     * @RecordID=…`), and those are part of the callee's signature — renaming one produces
     * `@EntityName_mjb0 is not a parameter for procedure spCreateRecordChange_Internal`. The `@pN`
     * placeholders substituted above are likewise left alone: they are request-level parameters,
     * already globally numbered, and intentionally shared across the batch.
     *
     * Every name in a `DECLARE` list is recognised, including comma-separated continuations
     * (`DECLARE @a INT,\n    @b NVARCHAR(50)`), which is the shape `RenderSaveCallBinding` emits
     * for every save. Commas inside a type (`DECIMAL(18, 4)`, a table-variable column list) are
     * not separators. Until this was fixed only the FIRST name of a list was scoped and the rest
     * stayed distinct only because each item's save-call suffix happened to differ.
     */
    public static ScopeItemVariables(sql: string, index: number): string {
        const masked = SQLServerTransactionGroup.maskNonCode(sql);
        const declared = SQLServerTransactionGroup.collectDeclaredNames(masked);
        if (declared.size === 0) return sql;

        // Positions where an `@name` is a CALLEE'S PARAMETER NAME rather than a reference to one of
        // this item's locals. In `EXEC sp @ID = @ID`, the two tokens are unrelated: the left one
        // names a parameter in spCreateActionCategory's signature, the right one reads the local we
        // are renaming. Renaming the left produces `@ID_mjb2 is not a parameter for procedure
        // spCreateActionCategory` — trading the duplicate-declaration failure for a binding one.
        //
        // Position is what separates them, not spelling, and `followed by =` alone is not enough:
        // `SELECT @ID = [ID] FROM @ResultTable` is an ASSIGNMENT to the local and must be renamed.
        // So only argument lists count — spans running from an EXEC/EXECUTE to the statement end.
        const protectedStarts = new Set<number>();
        // An EXEC/EXECUTE argument list ends at `;` or at the next top-level T-SQL statement
        // keyword (in case a wrapper omits trailing semicolons after EXEC). Ignore `@` parameters,
        // bracketed identifiers, or dot-qualified members like `@Set`, `[End]`, or `t.Select`.
        const execEndPattern = /;|(?<![@.\[])\b(?:DECLARE|SELECT|INSERT|UPDATE|DELETE|SET|IF|ELSE|BEGIN|END|WHILE|RETURN|DROP|CREATE|ALTER|TRUNCATE|THROW|RAISERROR|PRINT|EXEC|EXECUTE)\b/gi;
        for (const execMatch of masked.matchAll(/\bEXEC(?:UTE)?\b/gi)) {
            const spanStart = execMatch.index! + execMatch[0].length;
            execEndPattern.lastIndex = spanStart;
            const endMatch = execEndPattern.exec(masked);
            const spanEnd = endMatch ? endMatch.index : masked.length;
            const span = masked.slice(spanStart, spanEnd);
            for (const arg of span.matchAll(/@([A-Za-z_][A-Za-z0-9_$#@]*)\s*=/g)) {
                protectedStarts.add(spanStart + arg.index!);
            }
        }

        const suffix = `_mjb${index}`;
        const edits: { start: number; end: number; text: string }[] = [];
        for (const m of masked.matchAll(/@([A-Za-z_][A-Za-z0-9_$#@]*)/g)) {
            const name = m[1];
            if (!declared.has(name.toLowerCase())) continue;
            const start = m.index!;
            if (protectedStarts.has(start)) continue;
            edits.push({ start, end: start + m[0].length, text: `@${name}${suffix}` });
        }
        let out = '';
        let cursor = 0;
        for (const e of edits) {
            out += sql.slice(cursor, e.start) + e.text;
            cursor = e.end;
        }
        return out + sql.slice(cursor);
    }

    /** @deprecated Use {@link ScopeItemVariables}. */
    public static scopeItemVariables(sql: string, index: number): string {
        return this.ScopeItemVariables(sql, index);
    }

    /**
     * The first character of the next token on the line starting at `pos`: spaces, tabs and CRs are
     * skipped, and null means the line ends (or holds only whitespace) first. A loop rather than the
     * sticky `/[ \t\r]*(\S)/y`, which CodeQL flags as polynomial on long whitespace runs.
     */
    private static firstTokenCharAt(text: string, pos: number): string | null {
        let i = pos;
        while (i < text.length && (text[i] === ' ' || text[i] === '\t' || text[i] === '\r')) i++;
        return i < text.length && !/\s/.test(text[i]) ? text[i] : null;
    }

    /**
     * Names declared by every `DECLARE` statement in `masked` (comments and strings already
     * blanked by {@link maskNonCode}), lower-cased. Walks the whole declaration list: a name is
     * declared when it directly follows `DECLARE` or a top-level comma. Parentheses are tracked so
     * commas inside `DECIMAL(18, 4)` or a table-variable column list do not start a new entry, and
     * `DECLARE @x INT = @y` does not claim `@y`. A list ends at `;`, at a blank line, or at a line
     * whose first token is neither `@` nor `,` — the next statement.
     */
    private static collectDeclaredNames(masked: string): Set<string> {
        const declared = new Set<string>();
        const nameAt = /@([A-Za-z_][A-Za-z0-9_$#@]*)/y;
        for (const d of masked.matchAll(/\bDECLARE\b/gi)) {
            let i = d.index! + d[0].length;
            let depth = 0;
            let expectName = true;
            while (i < masked.length) {
                const ch = masked[i];
                if (ch === '(') { depth++; i++; continue; }
                if (ch === ')') { depth = Math.max(0, depth - 1); i++; continue; }
                if (depth === 0 && ch === ';') break;
                if (depth === 0 && ch === ',') { expectName = true; i++; continue; }
                if (depth === 0 && ch === '\n') {
                    const next = SQLServerTransactionGroup.firstTokenCharAt(masked, i + 1);
                    if (next !== '@' && next !== ',') break;
                    i++;
                    continue;
                }
                if (ch === '@') {
                    nameAt.lastIndex = i;
                    const name = nameAt.exec(masked);
                    if (name) {
                        if (expectName) {
                            declared.add(name[1].toLowerCase());
                            expectName = false;
                        }
                        i = nameAt.lastIndex;
                        continue;
                    }
                }
                i++;
            }
        }
        return declared;
    }

    /**
     * The batched submit for variable-free groups — see {@link TransactionGroupBase.BatchedSubmit}.
     * Factored out so the wire behavior (one query, sentinel mapping, parameter renumbering,
     * whole-group failure) is directly unit-testable against a fake transaction.
     */
    /**
     * ── Opt-in batched submit: ONE round trip for the whole group ───────────────────────────
     *
     * The sequential path is ATOMIC but not BATCHED: each item's generated CRUD procedure call
     * is its own round trip inside the transaction, so a 100-item group costs 100 wire hops
     * whose wall time is dominated by per-statement overhead, not SQL. Measured on a live sync:
     * ~0.3ms of server execution inside a wall cost two orders of magnitude larger per statement.
     *
     * Here the items travel together as one multi-statement batch. Everything else is unchanged:
     * the same statements, the same order, the same single transaction, per-item results still
     * mapped back to their items.
     *
     * Result mapping cannot assume one recordset per item — a statement that returns no rows
     * produces NO recordset, so a positional zip drifts. Each item is therefore preceded by a
     * sentinel SELECT of its index; recordsets between sentinel k and sentinel k+1 belong to
     * item k.
     *
     * Parameters: one request carries ONE parameter namespace, so per-item `?` placeholders are
     * renumbered into a single global @p sequence.
     */
    /**
     * Maximum number of parameters allowed in a single batched TDS request.
     * SQL Server and tedious enforce a hard limit of 2,100 parameters per request.
     * Batches are chunked when cumulative parameters would exceed 1,800 to maintain
     * a safe operational margin below the server limit.
     */
    public static MaxBatchParameterCount: number = 1800;

    private async executeBatchedNoVars(
        items: TransactionItem[],
        transaction: sql.Transaction,
        sqlProvider: SQLServerDataProvider,
        returnResults: TransactionResult[]
    ): Promise<void> {
        // Chunk items when cumulative parameters would exceed MaxBatchParameterCount (1800)
        // to avoid SQL Server's 2100-parameter limit per request. When RLS session stamping is
        // enabled, reserve 8 parameters for the mj.* stamp and split whenever consecutive items
        // resolve different RLS identities so each chunk runs under one exact identity.
        const rlsStampEnabled = Boolean(sqlProvider.EnableRLSSessionStamping);
        const hasAnyAuditedItem = items.some(item => this.doesItemNeedUserAuditStamp(item));
        const userAuditStampEnabled = !rlsStampEnabled && Boolean(sqlProvider.ShouldStampUserAuditOnWrites) && hasAnyAuditedItem;
        const reservedParams = rlsStampEnabled
            ? SQLSERVER_RLS_STAMP_PARAM_COUNT
            : userAuditStampEnabled
                ? SQLSERVER_USER_AUDIT_STAMP_PARAM_COUNT
                : 0;
        const paramBudget = Math.max(1, SQLServerTransactionGroup.MaxBatchParameterCount - reservedParams);

        const chunks: Array<{ Items: TransactionItem[]; Stamp?: RLSSessionStamp; UserAuditUserID?: string | null }> = [];
        let currentChunk: TransactionItem[] = [];
        let currentParamCount = 0;
        let currentStamp: RLSSessionStamp | undefined;
        let currentUserAuditUserID: string | null | undefined;
        let currentStampKey: string | null = null;

        for (const item of items) {
            const itemParamCount = item.Vars && Array.isArray(item.Vars) ? item.Vars.length : 0;
            const itemStamp = rlsStampEnabled
                ? sqlProvider.ResolveRLSSessionStamp(
                    item.BaseEntity?.ContextCurrentUser,
                    `${item.OperationType} ${item.ExtraData?.entityName ?? item.BaseEntity?.EntityInfo?.Name ?? 'entity'} (Transaction Group, batched)`
                )
                : undefined;
            const itemUserAuditUserID = userAuditStampEnabled
                ? sqlProvider.ResolveUserAuditUserID(item.BaseEntity?.ContextCurrentUser)
                : undefined;
            const itemKey = rlsStampEnabled
                ? (itemStamp ? rlsStampKey(itemStamp) : null)
                : userAuditStampEnabled
                    ? (itemUserAuditUserID ?? '__NULL__')
                    : null;
            const stampChanged = (rlsStampEnabled || userAuditStampEnabled) && currentChunk.length > 0 && itemKey !== currentStampKey;

            if (currentChunk.length > 0 && (stampChanged || currentParamCount + itemParamCount > paramBudget)) {
                chunks.push({ Items: currentChunk, Stamp: currentStamp, UserAuditUserID: currentUserAuditUserID });
                currentChunk = [];
                currentParamCount = 0;
                currentStamp = undefined;
                currentUserAuditUserID = undefined;
                currentStampKey = null;
            }
            currentChunk.push(item);
            currentParamCount += itemParamCount;
            if (rlsStampEnabled && currentStamp === undefined) {
                currentStamp = itemStamp;
                currentStampKey = itemKey;
            } else if (userAuditStampEnabled && currentStampKey === null) {
                currentUserAuditUserID = itemUserAuditUserID ?? null;
                currentStampKey = itemKey;
            }
        }
        if (currentChunk.length > 0) {
            chunks.push({ Items: currentChunk, Stamp: currentStamp, UserAuditUserID: currentUserAuditUserID });
        }

        try {
            for (const chunk of chunks) {
                await this.executeBatchChunk(chunk.Items, transaction, sqlProvider, returnResults, chunk.Stamp, chunk.UserAuditUserID);
            }
        }
        catch (e) {
            // One statement to the server, so a failure fails all of it — the same outcome the
            // sequential path produces, which also rolls back on the first error. Per-item
            // attribution for the failing row is the caller's degradation path (re-apply
            // individually), exactly as before.
            if (this._groupTxOpen) {
                await this.RollbackGroupTransaction();
            } else {
                try {
                    await transaction.rollback();
                } catch (rollbackError) {
                    LogError(`Failed to rollback after batched operation error: ${rollbackError}`);
                }
            }
            returnResults.length = 0;
            for (const item of items)
                returnResults.push(new TransactionResult(item, e, false));
            const errorMessage = e instanceof Error ? e.message : String(e);
            throw new Error(`Transaction rolled back due to operation failure: ${errorMessage}`);
        }
    }

    private async executeBatchChunk(
        items: TransactionItem[],
        transaction: sql.Transaction,
        sqlProvider: SQLServerDataProvider,
        returnResults: TransactionResult[],
        chunkStamp?: RLSSessionStamp,
        chunkUserAuditUserID?: string | null
    ): Promise<void> {
        const SENTINEL = '__mj_batch_item';
        const parts: string[] = [];
        const globalParams: unknown[] = [];
        items.forEach((item, index) => {
            parts.push(`SELECT ${index} AS [${SENTINEL}];`);
            let instruction = item.Instruction;
            if (item.Vars && Array.isArray(item.Vars) && item.Vars.length > 0) {
                const vars = item.Vars;
                let local = 0;
                instruction = instruction.replace(/\?/g, () => {
                    const g = globalParams.length;
                    globalParams.push(vars[local]);
                    local++;
                    return `@p${g}`;
                });
            }
            instruction = SQLServerTransactionGroup.scopeItemVariables(instruction, index);
            parts.push(instruction.endsWith(';') ? instruction : `${instruction};`);
        });
        const batchSQL = parts.join('\n');

        // SQL logging is PER ITEM, matching the sequential path. `LogSQLStatement` feeds
        // migration capture, whose consumers replay statements one record at a time and read
        // each item's own `simpleSQLFallback` (the record-change-free form) — so logging the
        // combined text once under item 0's fallback would capture a batch nobody can replay
        // and attribute every row to the first entity. The batch itself is logged too, as a
        // single non-fallback entry, so a reader can still see what actually went over the
        // wire. No-ops entirely unless a SQL logging session is open.
        const batchDescription = `Batched ${items.length} operation(s) (Transaction Group)`;
        await GenericDatabaseProvider.LogSQLStatement(
            batchSQL,
            globalParams,
            batchDescription,
            true, // isMutation
            undefined
        );
        for (const item of items) {
            await GenericDatabaseProvider.LogSQLStatement(
                item.Instruction,
                item.Vars ?? undefined,
                `${item.OperationType} ${item.ExtraData?.entityName ?? item.BaseEntity.EntityInfo.Name} (Transaction Group, batched)`,
                true, // isMutation
                item.ExtraData?.simpleSQLFallback
            );
        }

        const queryResult = await this.executeOnTransaction<SqlGroupRow>(
            transaction,
            sqlProvider,
            batchDescription,
            async (tx) => {
                const request = new sql.Request(tx);
                globalParams.forEach((value, index) => request.input(`p${index}`, value));
                const sqlToRun = sqlProvider.EnableRLSSessionStamping && chunkStamp
                    ? ApplySQLServerSessionStamp(request, batchSQL, chunkStamp)
                    : (!sqlProvider.EnableRLSSessionStamping && sqlProvider.ShouldStampUserAuditOnWrites && items.some(item => this.doesItemNeedUserAuditStamp(item)))
                        ? ApplySQLServerUserAuditStamp(request, batchSQL, chunkUserAuditUserID ?? null, true)
                        : batchSQL;
                return request.query<SqlGroupRow>(sqlToRun);
            },
        );
        const multiSetResult = queryResult as { recordsets?: SqlGroupRow[][] };
        const sets: SqlGroupRow[][] =
            multiSetResult.recordsets
            ?? [queryResult.recordset ?? []];
        const perItem: (SqlGroupRow[] | undefined)[] = new Array(items.length).fill(undefined);
        let current = -1;
        for (const rs of sets) {
            const first = rs && rs[0];
            if (first !== undefined && Object.prototype.hasOwnProperty.call(first, SENTINEL)) {
                const idx = Number(first[SENTINEL]);
                if (Number.isFinite(idx)) current = idx;
                continue;
            }
            // OWNERSHIP RULE: an item owns the FIRST recordset after its sentinel, empty or
            // not. A generated CRUD procedure emits exactly one recordset, so the first is
            // the only one; taking it unconditionally means a procedure that returned zero
            // rows is reported as "no result" (Success false) rather than silently adopting
            // the NEXT item's rows. The PostgreSQL sibling skips empty results instead —
            // documented there for the same reason. Neither is reachable with generated
            // procedures; both are stated so the two cannot drift apart unnoticed.
            if (current >= 0 && current < items.length && perItem[current] === undefined) {
                perItem[current] = rs;
            }
        }
        for (let i = 0; i < items.length; i++) {
            const item = items[i];
            const raw = perItem[i];
            let result: SqlGroupRow | null = null;
            if (raw && raw.length > 0) {
                const processed = await sqlProvider.ProcessEntityRows(raw, item.BaseEntity.EntityInfo, item.BaseEntity.ContextCurrentUser) as SqlGroupRow[];
                result = processed && processed.length > 0 ? processed[0] : null;
            }
            returnResults.push(new TransactionResult(item, result, result != null));
        }
    }
}
