import { CheckActionRunAuthorization } from '@memberjunction/actions-base';
import { UserCache } from '@memberjunction/generic-database-provider';
import { DatabaseProviderBase } from '@memberjunction/core';
import { createHash } from 'node:crypto';
import {
    BaseEntity,
    BaseEntityResult,
    DatabasePlatform,
    EntityDeleteOptions,
    EntitySaveOptions,
    EntityTransactionScope,
    ExecuteSQLOptions,
    IsOwnerOrSystemUser,
    LogError,
    RunInEntityTransaction,
    RunView,
    UserInfo,
    ValidationErrorInfo,
    ValidationErrorType,
    ValidationResult,
    WellKnownUserSource,
} from '@memberjunction/core';
import { EscapeSQLString, IsValidUUID, RegisterClass, SafeJSONParse, UUIDSet, UUIDsEqual } from '@memberjunction/global';
import {
    ComputeDirectAIAgentPermissions,
    MJActionEntity,
    type MJAIAgentEntity,
    type MJAIAgentPermissionEntity,
    MJUserRoutineEntity,
    MJUserRoutineEntity_IRoutineWakeConfiguration,
    MJUserRoutineRecipientEntity,
    MJUserRoutineRunEntity,
} from '@memberjunction/core-entities';
import { CronExpressionHelper, ComputeRoutineNextRunAt } from '@memberjunction/scheduling-engine';
import { IsSetByTransactionVariable } from './anonymousOwnershipKeyGuard';

/** Maximum depth when walking derived AI Agent `BaseAgentID` inheritance chains for routine `CanRun` checks. */
const MAX_ROUTINE_AGENT_INHERITANCE_DEPTH = 5;

/** Identity & target fields on `MJ: User Routines` that non-owner callers may not target via `'Use'` transaction variables. */
const ROUTINE_TX_VAR_GUARDED_FIELDS = ['ID', 'UserID', 'TargetType', 'TargetID'] as const;

type SqlParamValue = string | number | boolean | Date | null | undefined;
type TimestampInput = Date | string | number | boolean | object | null | undefined;

interface TransactionalSqlProvider {
    ExecuteSQL<T>(
        query: string,
        parameters?: SqlParamValue[],
        options?: ExecuteSQLOptions,
        contextUser?: UserInfo
    ): Promise<Array<T>>;
    SupportsEntityTransactions: true;
    BeginEntityTransaction: () => Promise<EntityTransactionScope>;
    PlatformKey?: DatabasePlatform;
    QuoteIdentifier?: (name: string) => string;
    QuoteSchemaAndView?: (schemaName: string, objectName: string) => string;
    BuildParameterPlaceholder?: (index: number) => string;
    ConfigData?: { MJCoreSchemaName?: string };
}

interface AtomicConditionalWriteProvider {
    SupportsAtomicConditionalWrite: true;
}

interface PersistedRoutineCasRow {
    ID: string;
    WakeConfiguration: string | null;
    __mj_UpdatedAt?: Date | string | null;
    Status?: string | null;
    NextRunAt?: Date | string | null;
}

interface LockResultRow {
    LockResult?: number | string | null;
}

interface AgentWakeCoalesceContext {
    newConfig: MJUserRoutineEntity_IRoutineWakeConfiguration;
    oldRevision: number;
    newRevision: number;
    oldWriteToken: string | null;
    newWriteToken: string | null;
    expectedUpdatedAtMs: number | null;
    lockResource: string;
    workstreamKey: string;
    applicationID: string | null;
}

/**
 * Server-side UserRoutine entity enforcing the scheduling + ownership invariants of the
 * User Routines feature (P1.5):
 *
 * 1. **NextRunAt maintenance** — on Save, when the schedule inputs changed (CronExpression /
 *    Timezone / StartAt dirty) or NextRunAt has never been computed, NextRunAt is recomputed
 *    via {@link ComputeRoutineNextRunAt} — the SAME cron helper the
 *    `UserRoutineDispatcherDriver` uses, including the StartAt floor. An **explicitly set**
 *    NextRunAt is always respected (the dispatcher's claim path advances it directly and
 *    must never be second-guessed here).
 * 2. **Validation** — `Validate()` rejects invalid cron expressions (and cron/timezone
 *    combinations that cannot produce a next occurrence) and any TargetType without a
 *    TargetID (the polymorphic reference has no FK, so this is the integrity backstop).
 * 3. **Ownership defense** — routines are private to their owner. Row-level security for
 *    these entities is not yet expressible via version-controlled metadata (RLS filter rows
 *    are migration-seeded reference data), so as defense-in-depth a non-Owner-type context
 *    user may only save routines they own. Owner-type users (including the system user the
 *    scheduler dispatches under) are exempt, which keeps the dispatcher's cross-user
 *    LastRunAt/NextRunAt bookkeeping working.
 * 4. **Owner attribution** — first save defaults `UserID` to the context user when unset
 *    (mirrors `MJAISkillEntityServer.CreatedByUserID`), so programmatic create paths
 *    (Create Record action, Remote Operations, scripts) attribute ownership correctly.
 * 5. **Atomic AgentWake Coalesce CAS** — enforces atomic compare-and-swap at the persistence
 *    boundary using transaction-scoped bucket locks (`sp_getapplock` / `pg_advisory_xact_lock`)
 *    + locked row reads + `ConcurrencyCheck: 'enforce'` on transactional SQL providers, or an
 *    explicit provider-enforced atomic conditional write capability. Providers lacking both
 *    fail closed (`Save()` logs an error and returns `false`) rather than risking lost wake events.
 */
@RegisterClass(BaseEntity, 'MJ: User Routines')
export class MJUserRoutineEntityServer extends MJUserRoutineEntity {
    public override get EnforceSyncValidateOnTransactionVariable(): boolean {
        return true;
    }

    public override async Save(options?: EntitySaveOptions): Promise<boolean> {
        if (typeof this.FlushJSONFieldObjects === 'function') {
            this.FlushJSONFieldObjects();
        }
        if (!this.IsSaved && !this.UserID && this.ContextCurrentUser) {
            this.UserID = this.ContextCurrentUser.ID;
        }
        this.applyNextRunAtIfNeeded();
        const coalesceContext = this.extractAgentWakeCoalesceContext();
        if (!coalesceContext) {
            return super.Save(options);
        }
        const sqlProvider = this.resolveTransactionalSqlProvider();
        if (sqlProvider) {
            return this.saveAgentWakeWithSqlLockAndCAS(sqlProvider, coalesceContext, options);
        }
        if (this.canExecuteAtomicConditionalWrite(this.ProviderToUse)) {
            return this.saveAgentWakeWithAtomicConditionalWrite(options);
        }
        return this.failClosedMissingAtomicCapability(coalesceContext);
    }

    private extractAgentWakeCoalesceContext(): AgentWakeCoalesceContext | null {
        if (this.RoutineType !== 'AgentWake') {
            return null;
        }
        const wakeField = this.GetFieldByName('WakeConfiguration');
        if (this.IsSaved && !wakeField?.Dirty) {
            return null;
        }
        const newConfig = this.WakeConfiguration
            ? SafeJSONParse<MJUserRoutineEntity_IRoutineWakeConfiguration>(this.WakeConfiguration)
            : null;
        if (!newConfig) {
            return null;
        }
        if (newConfig.resumeState?.['batchConsumed'] === true) {
            return null;
        }
        const newRevision = newConfig.resumeState?.['coalesceRevision'];
        if (typeof newRevision !== 'number' || !Number.isFinite(newRevision)) {
            return null;
        }
        const oldConfig = typeof wakeField?.OldValue === 'string'
            ? SafeJSONParse<MJUserRoutineEntity_IRoutineWakeConfiguration>(wakeField.OldValue)
            : null;
        const oldRevision = typeof oldConfig?.resumeState?.['coalesceRevision'] === 'number'
            ? oldConfig.resumeState['coalesceRevision']
            : 0;
        if (this.IsSaved && newRevision <= oldRevision) {
            return null;
        }

        const oldWriteToken = typeof oldConfig?.resumeState?.['coalesceWriteToken'] === 'string'
            ? oldConfig.resumeState['coalesceWriteToken']
            : null;
        const newWriteToken = typeof newConfig.resumeState?.['coalesceWriteToken'] === 'string'
            ? newConfig.resumeState['coalesceWriteToken']
            : null;
        const expectedUpdatedAtMs = this.parseTimestampMs(
            this.GetFieldByName('__mj_UpdatedAt')?.OldValue ?? this.__mj_UpdatedAt
        );
        const workstreamKey = (newConfig.workstreamKey ?? 'default').trim().toLowerCase();
        const rawAppId = newConfig.resumeState?.['applicationID'];
        const applicationID = typeof rawAppId === 'string' && rawAppId.trim().length > 0
            ? rawAppId.trim().toLowerCase()
            : null;
        const rawCoalesceKey = newConfig.resumeState?.['coalesceKey'];
        const bucketSegment = applicationID
            ?? (typeof rawCoalesceKey === 'string' && rawCoalesceKey.trim().length > 0
                ? rawCoalesceKey.trim().toLowerCase()
                : workstreamKey);
        const userSegment = (this.UserID ?? '').trim().toLowerCase();
        const targetSegment = (this.TargetID ?? '').trim().toLowerCase();
        const bucketKey = `${userSegment}:${targetSegment}:${bucketSegment}`;
        const lockHash = createHash('sha256').update(bucketKey).digest('hex').slice(0, 48);

        return {
            newConfig,
            oldRevision,
            newRevision,
            oldWriteToken,
            newWriteToken,
            expectedUpdatedAtMs,
            lockResource: `mj_wake_${lockHash}`,
            workstreamKey,
            applicationID,
        };
    }

    private resolveTransactionalSqlProvider(): TransactionalSqlProvider | null {
        if (this.canExecuteTransactionalSql(this.ProviderToUse)) {
            return this.ProviderToUse;
        }
        if (!this.ProviderToUse && this.canExecuteTransactionalSql(this.RunViewProviderToUse)) {
            return this.RunViewProviderToUse;
        }
        return null;
    }

    private canExecuteTransactionalSql(candidate: object | null | undefined): candidate is TransactionalSqlProvider {
        if (!candidate) {
            return false;
        }
        return (
            typeof Reflect.get(candidate, 'ExecuteSQL') === 'function' &&
            Reflect.get(candidate, 'SupportsEntityTransactions') === true &&
            typeof Reflect.get(candidate, 'BeginEntityTransaction') === 'function'
        );
    }

    private canExecuteAtomicConditionalWrite(candidate: object | null | undefined): candidate is AtomicConditionalWriteProvider {
        if (!candidate) {
            return false;
        }
        return Reflect.get(candidate, 'SupportsAtomicConditionalWrite') === true;
    }

    private failClosedMissingAtomicCapability(_ctx: AgentWakeCoalesceContext): boolean {
        const message =
            `Cannot perform atomic AgentWake coalesced save on routine ${this.ID || '(new)'}: ` +
            `provider lacks transactional SQL bucket locking (ExecuteSQL + SupportsEntityTransactions + BeginEntityTransaction) ` +
            `and atomic conditional write capability.`;
        LogError(`[MJUserRoutineEntityServer] ${message}`);
        this.registerCoalesceConflict(message);
        return false;
    }

    private async saveAgentWakeWithAtomicConditionalWrite(options?: EntitySaveOptions): Promise<boolean> {
        try {
            const saveOptions = this.buildAtomicSaveOptions(options);
            return await super.Save(saveOptions);
        } catch (err) {
            const msg = err instanceof Error ? err.message : String(err);
            LogError(`[MJUserRoutineEntityServer] Atomic conditional write error on routine ${this.ID || '(new)'}: ${msg}`);
            this.registerCoalesceConflict(
                `Atomic AgentWake coalescing conditional write error on routine ${this.ID || '(new)'}: ${msg}`
            );
            return false;
        }
    }

    private async saveAgentWakeWithSqlLockAndCAS(
        sqlProvider: TransactionalSqlProvider,
        ctx: AgentWakeCoalesceContext,
        options?: EntitySaveOptions
    ): Promise<boolean> {
        let rejected = false;
        try {
            const saved = await RunInEntityTransaction(sqlProvider, async () => {
                const locked = await this.acquireSqlBucketLock(sqlProvider, ctx.lockResource);
                if (!locked) {
                    rejected = true;
                    return false;
                }
                const casPassed = await this.verifySqlCoalescePrecondition(sqlProvider, ctx);
                if (!casPassed) {
                    rejected = true;
                    return false;
                }
                const saveOptions = this.buildAtomicSaveOptions(options);
                return super.Save(saveOptions);
            });
            return rejected ? false : saved;
        } catch (err) {
            const msg = err instanceof Error ? err.message : String(err);
            LogError(`[MJUserRoutineEntityServer] Atomic AgentWake coalescing SQL lock/CAS error on routine ${this.ID || '(new)'}: ${msg}`);
            this.registerCoalesceConflict(
                `Atomic AgentWake coalescing SQL lock/CAS error on routine ${this.ID || '(new)'}: ${msg}`
            );
            return false;
        }
    }

    private buildAtomicSaveOptions(options?: EntitySaveOptions): EntitySaveOptions {
        const effective = options ? { ...options } : new EntitySaveOptions();
        if (!effective.ConcurrencyCheck) {
            effective.ConcurrencyCheck = 'enforce';
        }
        return effective;
    }

    private async acquireSqlBucketLock(
        sqlProvider: TransactionalSqlProvider,
        lockResource: string
    ): Promise<boolean> {
        const p0 = this.paramPlaceholder(sqlProvider, 0);
        if (sqlProvider.PlatformKey === 'postgresql') {
            await sqlProvider.ExecuteSQL<LockResultRow>(
                `SELECT pg_advisory_xact_lock(hashtextextended(${p0}, 0))`,
                [lockResource],
                { isMutation: false, ignoreLogging: true },
                this.ContextCurrentUser
            );
            return true;
        }
        const lockSql =
            `DECLARE @lockResult INT; ` +
            `EXEC @lockResult = sp_getapplock @Resource = ${p0}, @LockMode = 'Exclusive', @LockOwner = 'Transaction', @LockTimeout = 10000; ` +
            `SELECT @lockResult AS LockResult;`;
        const rows = await sqlProvider.ExecuteSQL<LockResultRow>(
            lockSql,
            [lockResource],
            { isMutation: false, ignoreLogging: true },
            this.ContextCurrentUser
        );
        if (!Array.isArray(rows) || rows.length === 0 || rows[0]?.LockResult == null) {
            this.registerCoalesceConflict(
                `Failed to acquire AgentWake bucket lock '${lockResource}' (sp_getapplock returned no LockResult).`
            );
            return false;
        }
        const code = Number(rows[0].LockResult);
        if (!Number.isFinite(code) || code < 0) {
            this.registerCoalesceConflict(
                `Failed to acquire AgentWake bucket lock '${lockResource}' (sp_getapplock returned ${code}).`
            );
            return false;
        }
        return true;
    }

    private async verifySqlCoalescePrecondition(
        sqlProvider: TransactionalSqlProvider,
        ctx: AgentWakeCoalesceContext
    ): Promise<boolean> {
        const schema = sqlProvider.ConfigData?.MJCoreSchemaName || this.EntityInfo?.SchemaName || '__mj';
        const baseTable = this.EntityInfo?.BaseTable || 'UserRoutine';
        const tableRef = this.quoteSchemaAndObject(sqlProvider, schema, baseTable);
        const colId = this.quoteCol(sqlProvider, 'ID');
        const colWakeCfg = this.quoteCol(sqlProvider, 'WakeConfiguration');
        const colUpdatedAt = this.quoteCol(sqlProvider, '__mj_UpdatedAt');
        const isPg = sqlProvider.PlatformKey === 'postgresql';
        const p0 = this.paramPlaceholder(sqlProvider, 0);

        if (this.IsSaved) {
            const sql = isPg
                ? `SELECT ${colId}, ${colWakeCfg}, ${colUpdatedAt} FROM ${tableRef} WHERE ${colId} = ${p0} FOR UPDATE`
                : `SELECT ${colId}, ${colWakeCfg}, ${colUpdatedAt} FROM ${tableRef} WITH (UPDLOCK, ROWLOCK) WHERE ${colId} = ${p0}`;
            const rows = await sqlProvider.ExecuteSQL<PersistedRoutineCasRow>(
                sql,
                [this.ID],
                { isMutation: false, ignoreLogging: true },
                this.ContextCurrentUser
            );
            if (!Array.isArray(rows) || rows.length === 0) {
                this.registerCoalesceConflict(
                    `Concurrent AgentWake coalescing conflict on routine ${this.ID}: target row no longer exists or locked verification read returned empty.`
                );
                return false;
            }
            return this.checkPersistedRowCasMatch(rows[0], ctx);
        }

        const colUserId = this.quoteCol(sqlProvider, 'UserID');
        const colRoutineType = this.quoteCol(sqlProvider, 'RoutineType');
        const colTargetType = this.quoteCol(sqlProvider, 'TargetType');
        const colTargetId = this.quoteCol(sqlProvider, 'TargetID');
        const colStatus = this.quoteCol(sqlProvider, 'Status');
        const colNextRunAt = this.quoteCol(sqlProvider, 'NextRunAt');
        const p1 = this.paramPlaceholder(sqlProvider, 1);
        const insertCheckSql = isPg
            ? `SELECT ${colId}, ${colWakeCfg} FROM ${tableRef} WHERE ${colUserId} = ${p0} AND ${colRoutineType} = 'AgentWake' AND ${colTargetType} = 'Agent' AND ${colTargetId} = ${p1} AND ${colStatus} = 'Active' AND ${colNextRunAt} IS NOT NULL FOR UPDATE`
            : `SELECT ${colId}, ${colWakeCfg} FROM ${tableRef} WITH (UPDLOCK, HOLDLOCK) WHERE ${colUserId} = ${p0} AND ${colRoutineType} = 'AgentWake' AND ${colTargetType} = 'Agent' AND ${colTargetId} = ${p1} AND ${colStatus} = 'Active' AND ${colNextRunAt} IS NOT NULL`;
        const rows = await sqlProvider.ExecuteSQL<PersistedRoutineCasRow>(
            insertCheckSql,
            [this.UserID, this.TargetID],
            { isMutation: false, ignoreLogging: true },
            this.ContextCurrentUser
        );
        if (!Array.isArray(rows)) {
            this.registerCoalesceConflict(
                `AgentWake coalescing SQL bucket verification read failed for routine ${this.ID || '(new)'}.`
            );
            return false;
        }
        return this.verifyNoExistingUnclaimedBucketRow(rows, ctx);
    }

    private checkPersistedRowCasMatch(
        row: PersistedRoutineCasRow,
        ctx: AgentWakeCoalesceContext
    ): boolean {
        const persistedConfig = row.WakeConfiguration
            ? SafeJSONParse<MJUserRoutineEntity_IRoutineWakeConfiguration>(row.WakeConfiguration)
            : null;
        const persistedRevision = typeof persistedConfig?.resumeState?.['coalesceRevision'] === 'number'
            ? persistedConfig.resumeState['coalesceRevision']
            : 0;
        const persistedWriteToken = typeof persistedConfig?.resumeState?.['coalesceWriteToken'] === 'string'
            ? persistedConfig.resumeState['coalesceWriteToken']
            : null;
        const persistedUpdatedAtMs = this.parseTimestampMs(row.__mj_UpdatedAt);

        if (persistedRevision !== ctx.oldRevision) {
            this.registerCoalesceConflict(
                `Concurrent AgentWake coalescing conflict on routine ${this.ID} (expected revision ${ctx.oldRevision}, found ${persistedRevision}).`
            );
            return false;
        }
        if (ctx.oldWriteToken !== null && persistedWriteToken !== null && persistedWriteToken !== ctx.oldWriteToken) {
            this.registerCoalesceConflict(
                `Concurrent AgentWake coalescing conflict on routine ${this.ID} (expected writeToken ${ctx.oldWriteToken}, found ${persistedWriteToken}).`
            );
            return false;
        }
        if (ctx.expectedUpdatedAtMs !== null && persistedUpdatedAtMs !== null && persistedUpdatedAtMs !== ctx.expectedUpdatedAtMs) {
            this.registerCoalesceConflict(
                `Concurrent AgentWake coalescing conflict on routine ${this.ID} (__mj_UpdatedAt timestamp mismatch).`
            );
            return false;
        }
        return true;
    }

    private verifyNoExistingUnclaimedBucketRow(
        rows: PersistedRoutineCasRow[],
        ctx: AgentWakeCoalesceContext
    ): boolean {
        for (const row of rows) {
            if (UUIDsEqual(row.ID, this.ID)) {
                continue;
            }
            const cfg = row.WakeConfiguration
                ? SafeJSONParse<MJUserRoutineEntity_IRoutineWakeConfiguration>(row.WakeConfiguration)
                : null;
            if (!cfg) {
                continue;
            }
            if (cfg.resumeState?.['batchConsumed'] === true) {
                continue;
            }
            if (this.configMatchesBucket(cfg, ctx)) {
                this.registerCoalesceConflict(
                    `Concurrent AgentWake coalescing conflict on new routine ${this.ID || '(new)'}: active bucket routine ${row.ID} already exists.`
                );
                return false;
            }
        }
        return true;
    }

    private registerCoalesceConflict(message: string): void {
        if (typeof this.RegisterResultHistoryEntry === 'function') {
            const result = new BaseEntityResult();
            result.Success = false;
            result.Type = this.IsSaved ? 'update' : 'create';
            result.Message = message;
            result.ConcurrencyConflict = { ConflictingFields: ['WakeConfiguration'] };
            result.StartedAt = new Date();
            result.EndedAt = new Date();
            this.RegisterResultHistoryEntry(result);
        }
    }

    private quoteCol(sqlProvider: TransactionalSqlProvider, name: string): string {
        if (typeof sqlProvider.QuoteIdentifier === 'function') {
            return sqlProvider.QuoteIdentifier(name);
        }
        return sqlProvider.PlatformKey === 'postgresql' ? `"${name}"` : `[${name}]`;
    }

    private quoteSchemaAndObject(sqlProvider: TransactionalSqlProvider, schema: string, obj: string): string {
        if (typeof sqlProvider.QuoteSchemaAndView === 'function') {
            return sqlProvider.QuoteSchemaAndView(schema, obj);
        }
        return `${this.quoteCol(sqlProvider, schema)}.${this.quoteCol(sqlProvider, obj)}`;
    }

    private paramPlaceholder(sqlProvider: TransactionalSqlProvider, index: number): string {
        if (typeof sqlProvider.BuildParameterPlaceholder === 'function') {
            return sqlProvider.BuildParameterPlaceholder(index);
        }
        return sqlProvider.PlatformKey === 'postgresql' ? `$${index + 1}` : `@p${index}`;
    }

    private parseTimestampMs(raw: TimestampInput): number | null {
        if (raw instanceof Date) {
            const ms = raw.getTime();
            return Number.isNaN(ms) ? null : ms;
        }
        if (typeof raw === 'string' && raw.trim().length > 0) {
            const ms = Date.parse(raw);
            return Number.isNaN(ms) ? null : ms;
        }
        return null;
    }

    private configMatchesBucket(
        cfg: Partial<MJUserRoutineEntity_IRoutineWakeConfiguration>,
        ctx: AgentWakeCoalesceContext
    ): boolean {
        const ws = (cfg.workstreamKey ?? 'default').trim().toLowerCase();
        if (ws === ctx.workstreamKey) {
            return true;
        }
        if (ctx.applicationID) {
            const rawApp = cfg.resumeState?.['applicationID'];
            if (typeof rawApp === 'string' && rawApp.trim().toLowerCase() === ctx.applicationID) {
                return true;
            }
        }
        return false;
    }

    public override async ValidateAsync(): Promise<ValidationResult> {
        const result = await super.ValidateAsync();
        if (!result.Success) return result;
        if (this.IsSaved && !['TargetType', 'TargetID', 'UserID'].some(name => this.GetFieldByName(name)?.Dirty)) return result;
        if (this.TargetType === 'Action') {
            if (!await this.ownerCanRunAction()) {
                result.Errors.push(new ValidationErrorInfo('TargetID', 'The routine owner cannot run this action.',
                    this.TargetID, ValidationErrorType.Failure));
                result.Success = false;
            }
        } else if (this.TargetType === 'Agent') {
            if (!await this.ownerCanRunAgent()) {
                result.Errors.push(new ValidationErrorInfo('TargetID', 'The routine owner cannot run this agent.',
                    this.TargetID, ValidationErrorType.Failure));
                result.Success = false;
            }
        }
        return result;
    }

    private async ownerCanRunAction(): Promise<boolean> {
        const caller = this.ContextCurrentUser;
        const id = this.UserID || (!this.IsSaved && caller?.ID);
        const provider = this.ProviderToUse;
        if (!id || !caller || !this.TargetID || !(provider instanceof DatabaseProviderBase)) return false;
        try {
            const owner = UUIDsEqual(caller.ID, id) ? caller : await UserCache.Instance.FindUser({ ID: id });
            if (!owner || !UUIDsEqual(owner.ID, id) || owner.IsActive === false) return false;
            const reader = UserCache.Instance.GetSystemUser();
            if (!reader) return false;
            const action = await provider.GetEntityObject<MJActionEntity>('MJ: Actions', reader);
            return await action.Load(this.TargetID) && action.Status === 'Active' &&
                !await CheckActionRunAuthorization([action.ID], owner, provider, reader);
        } catch {
            return false;
        }
    }

    /**
     * Enforces `M12`: verifies the prospective routine owner holds effective `CanRun` permission
     * (including the `BaseAgentID` ancestor `CanRun` invariant) on an active target `MJ: AI Agents`
     * row using provider-scoped reads so a user cannot schedule an agent they may only view.
     */
    private async ownerCanRunAgent(): Promise<boolean> {
        const caller = this.ContextCurrentUser;
        const id = this.UserID || (!this.IsSaved && caller?.ID);
        const provider = this.ProviderToUse;
        const targetAgentId = this.TargetID?.trim();
        if (!id || !caller || !targetAgentId || !IsValidUUID(targetAgentId) || !(provider instanceof DatabaseProviderBase)) {
            return false;
        }
        try {
            const owner = UUIDsEqual(caller.ID, id) ? caller : await UserCache.Instance.FindUser({ ID: id });
            if (!owner || !UUIDsEqual(owner.ID, id) || owner.IsActive === false) return false;
            const reader = UserCache.Instance.GetSystemUser() ?? (await WellKnownUserSource.Instance.GetSystemUser(provider));
            if (!reader) return false;

            const rv = RunView.FromMetadataProvider(provider);
            const agentChain: MJAIAgentEntity[] = [];
            const visited = new UUIDSet();
            let currentId: string | null = targetAgentId;

            while (currentId && agentChain.length <= MAX_ROUTINE_AGENT_INHERITANCE_DEPTH) {
                if (visited.Has(currentId) || !IsValidUUID(currentId)) {
                    return false;
                }
                visited.Add(currentId);
                const agentRes = await rv.RunView<MJAIAgentEntity>(
                    {
                        EntityName: 'MJ: AI Agents',
                        ExtraFilter: `ID='${EscapeSQLString(currentId)}'`,
                        MaxRows: 1,
                        SkipTotalRowCount: true,
                        ResultType: 'entity_object',
                    },
                    reader
                );
                if (!agentRes.Success || agentRes.Results.length === 0) {
                    return false;
                }
                const agent = agentRes.Results[0];
                agentChain.push(agent);
                currentId = agent.BaseAgentID ?? null;
            }
            if (currentId !== null) {
                return false;
            }

            const leafAgent = agentChain[0];
            if (!leafAgent || leafAgent.Status !== 'Active') {
                return false;
            }

            const idList = agentChain.map((a) => `'${EscapeSQLString(a.ID)}'`).join(',');
            const permRes = await rv.RunView<MJAIAgentPermissionEntity>(
                {
                    EntityName: 'MJ: AI Agent Permissions',
                    ExtraFilter: `AgentID IN (${idList})`,
                    ResultType: 'entity_object',
                },
                reader
            );
            if (!permRes.Success) {
                return false;
            }

            const userRoleIds = new UUIDSet(owner.UserRoles?.map((ur) => ur.RoleID) ?? []);
            const direct = ComputeDirectAIAgentPermissions(leafAgent, permRes.Results, owner, userRoleIds);
            if (!direct.canRun) {
                return false;
            }
            // Ancestor CanRun invariant: effective canRun on any derived agent requires canRun
            // on every ancestor along its BaseAgentID chain.
            for (let i = 1; i < agentChain.length; i++) {
                const ancPerms = ComputeDirectAIAgentPermissions(agentChain[i], permRes.Results, owner, userRoleIds);
                if (!ancPerms.canRun) {
                    return false;
                }
            }
            return true;
        } catch {
            return false;
        }
    }

    public override Validate(): ValidationResult {
        const result = super.Validate();
        this.validateSchedule(result);
        this.validateTarget(result);
        this.validateOwnership(result);
        result.Success = result.Success && result.Errors.length === 0;
        return result;
    }

    /**
     * Enforces owner-only delete (defense-in-depth, fail-closed when `ContextCurrentUser` is
     * missing; allows the owning user or Owner/System principals consistent with `Save()`) BEFORE
     * FK cleanup removes recipient and run bookkeeping rows hanging off the routine via `RoutineID`.
     * The underlying Agent Run / Prompt Run / Action Execution Log records the runs LINK to are
     * independent and remain — that's where the real telemetry/audit lives.
     */
    public override async Delete(options?: EntityDeleteOptions): Promise<boolean> {
        if (!this.enforceDeleteOwnership()) {
            return false;
        }
        const deps = await this.deleteDependents();
        if (!deps) {
            return false;
        }
        return super.Delete(options);
    }

    /**
     * Defense-in-depth ownership gate for `Delete()`: fails closed when no authenticated
     * `ContextCurrentUser` is present, exempts Owner/System principals, and compares against
     * the pre-save `UserID` (`OldValue ?? UserID`) so mutating `UserID` in memory cannot bypass it.
     */
    private enforceDeleteOwnership(): boolean {
        const user = this.ContextCurrentUser;
        if (!user) {
            this.registerDeleteOwnershipFailure(
                'Routines are private to their owner — an authenticated user context is required to delete a routine.',
            );
            return false;
        }
        if (
            IsOwnerOrSystemUser(user) ||
            WellKnownUserSource.Instance.IsSystemUser(user)
        ) {
            return true;
        }
        const preSaveOwnerId = (this.GetFieldByName('UserID')?.OldValue as string | null | undefined) ?? this.UserID;
        if (!preSaveOwnerId || !UUIDsEqual(preSaveOwnerId, user.ID)) {
            this.registerDeleteOwnershipFailure(
                'Routines are private to their owner — you can only delete routines you own.',
            );
            return false;
        }
        return true;
    }

    private registerDeleteOwnershipFailure(message: string): void {
        LogError(`[MJUserRoutineEntityServer] ${message}`);
        if (typeof this.RegisterResultHistoryEntry === 'function') {
            const result = new BaseEntityResult();
            result.Success = false;
            result.Type = 'delete';
            result.Message = message;
            result.StartedAt = new Date();
            result.EndedAt = new Date();
            this.RegisterResultHistoryEntry(result);
        }
    }

    /** Deletes recipient + run rows for this routine. Returns false (with LatestResult intact on the failing row) on the first failure. */
    private async deleteDependents(): Promise<boolean> {
        const rv = new RunView(this.RunViewProviderToUse);
        const [recipients, runs] = await rv.RunViews(
            [
                { EntityName: 'MJ: User Routine Recipients', ExtraFilter: `RoutineID='${this.ID}'`, ResultType: 'entity_object' },
                { EntityName: 'MJ: User Routine Runs', ExtraFilter: `RoutineID='${this.ID}'`, ResultType: 'entity_object' },
            ],
            this.ContextCurrentUser,
        );
        const rows: BaseEntity[] = [
            ...((recipients.Success ? recipients.Results : []) as MJUserRoutineRecipientEntity[]),
            ...((runs.Success ? runs.Results : []) as MJUserRoutineRunEntity[]),
        ];
        for (const row of rows) {
            if (!(await row.Delete())) {
                return false;
            }
        }
        return true;
    }

    /**
     * Recompute NextRunAt when the schedule changed or it was never computed — unless the
     * caller explicitly set NextRunAt on this save (dirty), which always wins (the
     * dispatcher's optimistic claim advances NextRunAt directly).
     */
    private applyNextRunAtIfNeeded(): void {
        // Only a dirty NON-NULL NextRunAt is an explicit claim/advance ("run now", the
        // dispatcher's optimistic claim) and wins. A null can never be a claim — and the
        // GraphQL create path marks every client-provided field dirty, including a
        // client's untouched null, so a null-dirty NextRunAt must not suppress the
        // initial computation (it previously left new UI-created routines unscheduled
        // until the dispatcher's seeding sweep).
        //
        // On an unsaved record a non-null NextRunAt is always the caller's explicit time. Field Dirty
        // cannot tell us so there: after NewRecord() a field's first write also becomes its OldValue,
        // so a one-shot built with a default cron that is then cleared reads as "schedule changed,
        // NextRunAt not dirty" and would be recomputed to null (no cron, no StartAt), after which the
        // dispatcher's post-run roll-up disables it.
        const explicitlySet = this.NextRunAt != null
            && (!this.IsSaved || this.GetFieldByName('NextRunAt')?.Dirty === true);
        if (explicitlySet) {
            return;
        }
        const scheduleChanged = ['CronExpression', 'Timezone', 'StartAt', 'ScheduleMode']
            .some(fieldName => this.GetFieldByName(fieldName)?.Dirty === true);
        if (this.NextRunAt != null && !scheduleChanged) {
            return;
        }
        try {
            this.NextRunAt = ComputeRoutineNextRunAt(
                this.CronExpression,
                this.Timezone,
                new Date(),
                this.StartAt,
                this.ScheduleMode ?? 'Recurring'
            );
        } catch {
            // Invalid cron/timezone — leave NextRunAt untouched; Validate() reports the
            // problem and fails the save with a meaningful message.
        }
    }

    /** Reject invalid cron expressions and cron/timezone combinations that cannot compute a next occurrence. */
    private validateSchedule(result: ValidationResult): void {
        const mode: MJUserRoutineEntity['ScheduleMode'] = this.ScheduleMode ?? 'Recurring';
        const hasCron = this.CronExpression != null && this.CronExpression.trim().length > 0;

        if (!hasCron) {
            if (mode === 'OneShot' || (mode === 'Adaptive' && this.RoutineType === 'AgentWake')) {
                return;
            }
            result.Errors.push(new ValidationErrorInfo(
                'CronExpression',
                `CronExpression is required when ScheduleMode is '${mode}'.`,
                this.CronExpression,
                ValidationErrorType.Failure
            ));
            return;
        }

        const cronResult = CronExpressionHelper.ValidateExpression(this.CronExpression!);
        if (!cronResult.Success) {
            result.Errors.push(...cronResult.Errors);
            return;
        }
        try {
            ComputeRoutineNextRunAt(this.CronExpression, this.Timezone, new Date(), this.StartAt, mode);
        } catch (error) {
            result.Errors.push(new ValidationErrorInfo(
                'CronExpression',
                `Cannot compute a next run time from CronExpression '${this.CronExpression}' with Timezone '${this.Timezone}': ` +
                `${error instanceof Error ? error.message : String(error)}`,
                this.CronExpression,
                ValidationErrorType.Failure
            ));
        }
    }

    /** The polymorphic TargetID has no FK — require it whenever a TargetType is set. */
    private validateTarget(result: ValidationResult): void {
        if (this.TargetType && !this.TargetID) {
            result.Errors.push(new ValidationErrorInfo(
                'TargetID',
                `TargetID is required — a routine with TargetType '${this.TargetType}' must reference a ${this.TargetType} record.`,
                this.TargetID,
                ValidationErrorType.Failure
            ));
        }
    }

    /**
     * Defense-in-depth ownership gate (`P1-7`): fails closed when `ContextCurrentUser` is missing,
     * blocks `'Use'` transaction variables targeting ownership or target fields, and requires both
     * the pre-save owner (`OldValue`) and new `UserID` to match `ContextCurrentUser.ID`. Only
     * non-anonymous Owner-type users and the System user are exempt.
     */
    private validateOwnership(result: ValidationResult): void {
        const user = this.ContextCurrentUser;
        if (!user) {
            result.Errors.push(new ValidationErrorInfo(
                'UserID',
                'Routines are private to their owner — an authenticated user context is required to save a routine.',
                this.UserID,
                ValidationErrorType.Failure
            ));
            return;
        }
        if (IsOwnerOrSystemUser(user) || WellKnownUserSource.Instance.IsSystemUser(user)) {
            return;
        }
        if (IsSetByTransactionVariable(this, ROUTINE_TX_VAR_GUARDED_FIELDS)) {
            result.Errors.push(new ValidationErrorInfo(
                'UserID',
                'Transaction variables cannot target ID, UserID, TargetType, or TargetID on MJ: User Routines.',
                this.UserID,
                ValidationErrorType.Failure
            ));
            return;
        }
        const preSaveOwnerId = (this.GetFieldByName('UserID')?.OldValue as string | null | undefined) ?? this.UserID;
        if (this.IsSaved && !preSaveOwnerId) {
            result.Errors.push(new ValidationErrorInfo(
                'UserID',
                'Routines are private to their owner — cannot verify routine ownership without UserID.',
                this.UserID,
                ValidationErrorType.Failure
            ));
            return;
        }
        const ownerIds = [preSaveOwnerId, this.UserID];
        if (ownerIds.some(ownerId => ownerId && !UUIDsEqual(ownerId, user.ID))) {
            result.Errors.push(new ValidationErrorInfo(
                'UserID',
                'Routines are private to their owner — you can only modify routines you own.',
                this.UserID,
                ValidationErrorType.Failure
            ));
        }
    }
}
