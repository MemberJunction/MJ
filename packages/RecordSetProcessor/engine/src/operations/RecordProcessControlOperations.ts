/**
 * @fileoverview Record Process control Remote Operations — RunNow (on-demand execution) plus the
 * Pause / Resume / Cancel control surface (the run's `CancellationRequested` handshake). These are
 * the facade's only on-demand/control path (no bespoke resolvers).
 * @module @memberjunction/record-set-processor
 */

import { RegisterClass, SafeJSONParse, UUIDsEqual, type FieldRuleSet } from '@memberjunction/global';
import {
    BaseRemotableOperation,
    CheckBulkEditRuleSetAuthorization,
    DatabaseProviderBase,
    HasBulkEditAuthorization,
    IMetadataProvider,
    IsAnonymousUserIdentity,
    IsOwnerOrSystemUser,
    IsScopeLimitedBulkEditPrincipal,
    IsValidFieldRuleShape,
    RemoteOpServerContext,
    RunInEntityTransaction,
    UserInfo,
} from '@memberjunction/core';
import { MJProcessRunEntity, MJRecordProcessEntity } from '@memberjunction/core-entities';
import { MetadataProviderCapabilities } from '@memberjunction/record-set-processor-base';
import {
    RecordProcessRunNowOperation,
    RecordProcessPauseRunOperation,
    RecordProcessCancelRunOperation,
    RecordProcessResumeRunOperation,
    type RecordProcessRunNowInput,
    type RecordProcessRunNowOutput,
    type ProcessRunControlInput,
    type ProcessRunControlOutput,
} from '@memberjunction/core-entities';
import { RecordProcessExecutor } from '../RecordProcessExecutor';
import { RunWithProcessRunLock } from '../queue/ProcessRunLock';

const RUN_RECORD_PROCESSES_AUTH_NAME = 'Run Record Processes';

/**
 * Extracts explicit record selection count when a Bulk Edit user invokes a `FieldRules` process
 * over selected rows (`input.scope.Kind === 'records'` or `input.singleRecordID`).
 * Returns `null` for stored-scope or broad view/list/filter runs, which require `Run Record Processes`.
 */
function resolveExplicitBulkEditRecordCount(input: RecordProcessRunNowInput): number | null {
    if (input.scope) {
        if (input.scope.Kind !== 'records' || !Array.isArray(input.scope.RecordIDs) || input.scope.RecordIDs.length === 0) {
            return null;
        }
        return input.scope.RecordIDs.length;
    }
    if (typeof input.singleRecordID === 'string' && input.singleRecordID.trim().length > 0) {
        return 1;
    }
    return null;
}

/**
 * Parses `MJRecordProcessEntity.Configuration` in the exact top-level `FieldRuleSet` shape required
 * by {@link RecordProcessExecutor.BuildProcessor}. Fails closed (`null`) on malformed or empty configs.
 */
function parseCanonicalFieldRuleSet(configJson: string | null | undefined): FieldRuleSet | null {
    if (!configJson) return null;
    const parsed = SafeJSONParse<FieldRuleSet>(configJson);
    if (!parsed || !Array.isArray(parsed.Rules) || parsed.Rules.length === 0) {
        return null;
    }
    if (!parsed.Rules.every((rule) => IsValidFieldRuleShape(rule))) {
        return null;
    }
    return parsed;
}

/**
 * Server implementation of `RecordProcess.RunNow` — runs a Record Process on demand, honoring an optional
 * dry-run (compute-only preview) and runtime scope override (the rows a UI selected).
 */
@RegisterClass(BaseRemotableOperation, 'RecordProcess.RunNow')
export class RecordProcessRunNowServerOperation extends RecordProcessRunNowOperation {
    protected override async Authorize(
        input: RecordProcessRunNowInput,
        user: UserInfo,
        context?: RemoteOpServerContext,
    ): Promise<boolean> {
        if (!user || !user.ID || user.IsActive === false) return false;
        const provider = context?.provider;
        if (!provider || !input?.recordProcessID) return false;

        // Primary gate: holders of `Run Record Processes` (or ancestor `Record Processing`) may run any permitted process.
        if (HasBulkEditAuthorization(user, RUN_RECORD_PROCESSES_AUTH_NAME, provider)) {
            return true;
        }

        // Secondary scoped Bulk Edit allowance: strictly bounded to non-scope-limited principals running
        // a readable `FieldRules` process over an explicit record-key selection within their row cap & capabilities.
        if (IsScopeLimitedBulkEditPrincipal(user)) return false;

        const rowCount = resolveExplicitBulkEditRecordCount(input);
        if (rowCount === null) return false;

        const rp = await provider.GetEntityObject<MJRecordProcessEntity>('MJ: Record Processes', user);
        const loaded = await rp.Load(input.recordProcessID);
        if (!loaded || rp.WorkType !== 'FieldRules') return false;

        const targetEntity = rp.EntityID ? provider.EntityByID(rp.EntityID) : undefined;
        if (!targetEntity || targetEntity.AllowUpdateAPI === false || !targetEntity.GetUserPermisions(user).CanUpdate) {
            return false;
        }

        const ruleSet = parseCanonicalFieldRuleSet(rp.Configuration);
        if (!ruleSet) return false;

        const check = CheckBulkEditRuleSetAuthorization(ruleSet, rowCount, user, provider);
        return check.Authorized;
    }

    protected async InternalExecute(input: RecordProcessRunNowInput, provider: IMetadataProvider, user: UserInfo, context: RemoteOpServerContext): Promise<RecordProcessRunNowOutput> {
        if (!input?.recordProcessID) {
            throw new Error('recordProcessID is required');
        }
        const result = await new RecordProcessExecutor().RunByID(input.recordProcessID, {
            ContextUser: user,
            Provider: provider,
            TriggeredBy: 'OnDemand',
            SingleRecordID: input.singleRecordID,
            DryRun: input.dryRun,
            Scope: input.scope,
            OverwriteHumanValues: input.overwriteHumanValues === true,
            OnProgress: (p) =>
                context.emitProgress({
                    OperationKey: this.OperationKey,
                    Processed: p.Processed,
                    Total: p.Total ?? undefined,
                    Status: 'Running',
                    Message: `Processed ${p.Processed}${p.Total != null ? ` of ${p.Total}` : ''} record(s)`,
                    Payload: { Success: p.Success, Error: p.Error, Skipped: p.Skipped, CurrentRecordID: p.CurrentRecordID },
                }),
        });
        return {
            processRunID: result.ProcessRunID,
            status: result.Status,
            processed: result.Processed,
            success: result.Success,
            error: result.Error,
            skipped: result.Skipped,
            errorMessage: result.ErrorMessage,
            ...(result.WouldRefuse ? { wouldRefuse: result.WouldRefuse } : {}),
        };
    }
}

// ProcessRunControlInput / ProcessRunControlOutput are now CodeGen-emitted into @memberjunction/core-entities
// (generated/remote_operations.ts) from the MJ: Remote Operations rows, and imported above.

const ACTIVE_CANCELLABLE_STATUSES = ['Pending', 'Running'] as const;
// H1: Never pause or resume a Pending (unmaterialized) run — only Running/Paused runs participate in pause/resume!
const PAUSABLE_STATUSES = ['Running'] as const;
const CANCELLABLE_STATUSES = ['Pending', 'Running', 'Paused'] as const;
const RESUMABLE_STATUSES = ['Running', 'Paused'] as const;

type ProcessRunControlAction = 'Pause' | 'Cancel' | 'Resume';

/**
 * Applies a distinct RSP-1 control transition (`Pause`, `Cancel`, or `Resume`) under a row lock:
 * - `Pause` sets `ControlIntent = 'Pause'` (resumable), unless `Cancel` already won.
 * - `Cancel` sets `ControlIntent = 'Cancel'` (terminal, wins races) and immediately cancels a `Paused` run.
 * - `Resume` clears a resumable pause (`ControlIntent = 'None'`), refusing if `Cancel` was requested or terminal.
 */
async function applyControlAction(
    processRunID: string,
    action: ProcessRunControlAction,
    provider: IMetadataProvider,
    user: UserInfo,
): Promise<ProcessRunControlOutput> {
    if (!processRunID) {
        throw new Error('processRunID is required');
    }
    return RunWithProcessRunLock(processRunID, provider, user, (unit) => saveControlAction(processRunID, action, unit ?? provider, user));
}

/** Locks the run's row until the transaction ends. A provider that is not a database provider takes no lock. */
async function lockProcessRun(processRunID: string, provider: IMetadataProvider, user: UserInfo): Promise<void> {
    if (!(provider instanceof DatabaseProviderBase)) {
        return;
    }
    const entity = provider.EntityByName('MJ: Process Runs');
    if (!entity) {
        throw new Error("Entity 'MJ: Process Runs' not found in metadata");
    }
    const table = provider.QuoteSchemaAndView(entity.SchemaName, entity.BaseTable);
    const id = provider.QuoteIdentifier('ID');
    const where = `WHERE ${id} = ${provider.BuildParameterPlaceholder(0)}`;
    const sql = provider.PlatformKey === 'postgresql'
        ? `SELECT ${id} FROM ${table} ${where} FOR UPDATE`
        : `SELECT ${id} FROM ${table} WITH (UPDLOCK, ROWLOCK) ${where}`;
    await provider.ExecuteSQL<{ ID: string }>(sql, [processRunID], { description: 'Lock Process Run' }, user);
}

/** Loads the run and applies the RSP-1 control state transition safely. */
async function saveControlAction(
    processRunID: string,
    action: ProcessRunControlAction,
    provider: IMetadataProvider,
    user: UserInfo,
): Promise<ProcessRunControlOutput> {
    const run = await provider.GetEntityObject<MJProcessRunEntity>('MJ: Process Runs', user);
    if (!(await run.Load(processRunID))) {
        throw new Error(`Process Run '${processRunID}' not found`);
    }

    if (action === 'Pause') {
        if (!PAUSABLE_STATUSES.includes(run.Status as (typeof PAUSABLE_STATUSES)[number])) {
            return { status: run.Status };
        }
        // Terminal Cancel always wins races against Pause (RSP-1)
        if (run.ControlIntent === 'Cancel') {
            return { status: run.Status };
        }
        if (run.ControlIntent === 'Pause' && run.CancellationRequested) {
            return { status: run.Status };
        }
        run.ControlIntent = 'Pause';
        run.ControlGeneration = (run.ControlGeneration ?? 1) + 1;
        run.CancellationRequested = true;
    } else if (action === 'Cancel') {
        if (!CANCELLABLE_STATUSES.includes(run.Status as (typeof CANCELLABLE_STATUSES)[number])) {
            return { status: run.Status };
        }
        run.ControlIntent = 'Cancel';
        run.ControlGeneration = (run.ControlGeneration ?? 1) + 1;
        run.CancellationRequested = true;
        if (run.Status === 'Paused') {
            run.Status = 'Cancelled';
            run.EndTime = new Date();
        }
    } else {
        // Resume: refuse if terminal Cancel already won
        if (run.Status === 'Cancelled' || run.ControlIntent === 'Cancel') {
            return { status: run.Status };
        }
        if (!RESUMABLE_STATUSES.includes(run.Status as (typeof RESUMABLE_STATUSES)[number])) {
            return { status: run.Status };
        }
        if (run.ControlIntent === 'None' && !run.CancellationRequested && run.Status !== 'Paused') {
            return { status: run.Status };
        }
        run.ControlIntent = 'None';
        run.ControlGeneration = (run.ControlGeneration ?? 1) + 1;
        run.CancellationRequested = false;
        // H1: Refuse activating a queued run whose item materialization has not yet committed
        if (run.ExecutionMode === 'Queue' && run.TotalItemCount == null) {
            return { status: run.Status };
        }
        if (run.Status === 'Paused' && run.ExecutionMode === 'Queue') {
            run.Status = 'Running';
        }
    }

    if (!(await run.Save())) {
        throw new Error(`Failed updating Process Run '${processRunID}': ${run.LatestResult?.CompleteMessage ?? 'unknown error'}`);
    }
    return { status: run.Status };
}

async function authorizeProcessRunControl(
    processRunID: string | undefined,
    user: UserInfo,
    provider?: IMetadataProvider,
): Promise<boolean> {
    if (!user || !user.ID || user.IsActive === false || IsAnonymousUserIdentity(user)) {
        return false;
    }
    if (!provider || !processRunID) {
        return false;
    }
    if (IsOwnerOrSystemUser(user) || HasBulkEditAuthorization(user, RUN_RECORD_PROCESSES_AUTH_NAME, provider)) {
        return true;
    }
    const run = await provider.GetEntityObject<MJProcessRunEntity>('MJ: Process Runs', user);
    if (!(await run.Load(processRunID))) {
        return false;
    }
    return Boolean(run.StartedByUserID && UUIDsEqual(run.StartedByUserID, user.ID));
}

/** Requests a graceful, resumable pause of a running process (honored at the next checkpoint). */
@RegisterClass(BaseRemotableOperation, 'RecordProcess.PauseRun')
export class RecordProcessPauseRunServerOperation extends RecordProcessPauseRunOperation {
    protected override async Authorize(input: ProcessRunControlInput, user: UserInfo, context?: RemoteOpServerContext): Promise<boolean> {
        return authorizeProcessRunControl(input?.processRunID, user, context?.provider);
    }

    protected async InternalExecute(input: ProcessRunControlInput, provider: IMetadataProvider, user: UserInfo): Promise<ProcessRunControlOutput> {
        return applyControlAction(input.processRunID, 'Pause', provider, user);
    }
}

/** Requests terminal cancellation of a running or paused process (wins races against pause). */
@RegisterClass(BaseRemotableOperation, 'RecordProcess.CancelRun')
export class RecordProcessCancelRunServerOperation extends RecordProcessCancelRunOperation {
    protected override async Authorize(input: ProcessRunControlInput, user: UserInfo, context?: RemoteOpServerContext): Promise<boolean> {
        return authorizeProcessRunControl(input?.processRunID, user, context?.provider);
    }

    protected async InternalExecute(input: ProcessRunControlInput, provider: IMetadataProvider, user: UserInfo): Promise<ProcessRunControlOutput> {
        return applyControlAction(input.processRunID, 'Cancel', provider, user);
    }
}

/** Clears a paused run's pause intent so unfinished work can resume on the same ProcessRun. */
@RegisterClass(BaseRemotableOperation, 'RecordProcess.ResumeRun')
export class RecordProcessResumeRunServerOperation extends RecordProcessResumeRunOperation {
    protected override async Authorize(input: ProcessRunControlInput, user: UserInfo, context?: RemoteOpServerContext): Promise<boolean> {
        return authorizeProcessRunControl(input?.processRunID, user, context?.provider);
    }

    protected async InternalExecute(input: ProcessRunControlInput, provider: IMetadataProvider, user: UserInfo): Promise<ProcessRunControlOutput> {
        return applyControlAction(input.processRunID, 'Resume', provider, user);
    }
}

/** Tree-shaking anchor — call from a server bootstrap to retain these operation registrations. */
export function LoadRecordProcessControlOperations(): void {
    // intentionally empty
}
