/**
 * @fileoverview Record Process control Remote Operations — RunNow (on-demand execution) plus the
 * Pause / Resume / Cancel control surface (the run's `CancellationRequested` handshake). These are
 * the facade's only on-demand/control path (no bespoke resolvers).
 * @module @memberjunction/record-set-processor
 */

import { RegisterClass } from '@memberjunction/global';
import { BaseRemotableOperation, DatabaseProviderBase, IMetadataProvider, RemoteOpServerContext, UserInfo } from '@memberjunction/core';
import { MJProcessRunEntity } from '@memberjunction/core-entities';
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

/**
 * Server implementation of `RecordProcess.RunNow` — runs a Record Process on demand, honoring an optional
 * dry-run (compute-only preview) and runtime scope override (the rows a UI selected). Extends the
 * client-safe {@link RecordProcessRunNowOperation} base in `-base` (which carries the key + typed I/O) and
 * supplies the server body; registered last so it wins server-side dispatch. Marked `LongRunning` (the
 * handle is a `ProcessRunID`).
 */
@RegisterClass(BaseRemotableOperation, 'RecordProcess.RunNow')
export class RecordProcessRunNowServerOperation extends RecordProcessRunNowOperation {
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
            // RO-3: forward the executor's per-batch progress as typed RemoteOpProgress, so an `attached`
            // caller's onProgress (and, over the wire, the progress channel) sees live run progress.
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
const RESUMABLE_STATUSES = ['Pending', 'Running', 'Paused'] as const;

/**
 * Updates `CancellationRequested` on a non-terminal run and returns its current status.
 * Uses a column-scoped conditional SQL UPDATE on `DatabaseProviderBase` so concurrent
 * completion writes (`Status`, `EndTime`, counts, `ResultSummary`) are never overwritten.
 */
async function setCancellation(processRunID: string, value: boolean, provider: IMetadataProvider, user: UserInfo): Promise<ProcessRunControlOutput> {
    if (!processRunID) {
        throw new Error('processRunID is required');
    }
    const run = await provider.GetEntityObject<MJProcessRunEntity>('MJ: Process Runs', user);
    const loaded = await run.Load(processRunID);
    if (!loaded) {
        throw new Error(`Process Run '${processRunID}' not found`);
    }
    const allowedStatuses: readonly string[] = value ? ACTIVE_CANCELLABLE_STATUSES : RESUMABLE_STATUSES;
    if (!allowedStatuses.includes(run.Status)) {
        return { status: run.Status };
    }

    if (provider instanceof DatabaseProviderBase) {
        const entity = provider.EntityByName('MJ: Process Runs');
        const schema = entity?.SchemaName || provider.MJCoreSchemaName || '__mj';
        const baseTable = entity?.BaseTable || 'ProcessRun';
        const tableRef = provider.QuoteSchemaAndView(schema, baseTable);
        const colCancel = provider.QuoteIdentifier('CancellationRequested');
        const colId = provider.QuoteIdentifier('ID');
        const colStatus = provider.QuoteIdentifier('Status');
        const idPlaceholder = provider.BuildParameterPlaceholder(0);
        const statusPlaceholders = allowedStatuses.map((_, i) => provider.BuildParameterPlaceholder(i + 1)).join(', ');
        const boolLiteral = provider.Dialect.BooleanLiteral(value);
        const sql = `UPDATE ${tableRef} SET ${colCancel} = ${boolLiteral} WHERE ${colId} = ${idPlaceholder} AND ${colStatus} IN (${statusPlaceholders})`;
        await provider.ExecuteSQL(sql, [processRunID, ...allowedStatuses], undefined, user);
        await run.Load(processRunID);
        return { status: run.Status };
    }

    if (run.CancellationRequested === value) {
        return { status: run.Status };
    }
    run.CancellationRequested = value;
    const saved = await run.Save();
    if (!saved) {
        throw new Error(`Failed updating Process Run '${processRunID}': ${run.LatestResult?.CompleteMessage ?? 'unknown error'}`);
    }
    return { status: run.Status };
}

// Each server operation extends its CodeGen-emitted base (which carries OperationKey / ExecutionMode /
// RequiredScope / RequiresSystemUser from metadata) and supplies only the InternalExecute body + @RegisterClass.

/** Requests a graceful pause of a running process (honored at the next checkpoint). */
@RegisterClass(BaseRemotableOperation, 'RecordProcess.PauseRun')
export class RecordProcessPauseRunServerOperation extends RecordProcessPauseRunOperation {
    protected async InternalExecute(input: ProcessRunControlInput, provider: IMetadataProvider, user: UserInfo): Promise<ProcessRunControlOutput> {
        return setCancellation(input.processRunID, true, provider, user);
    }
}

/** Requests cancellation of a running process (honored at the next checkpoint). */
@RegisterClass(BaseRemotableOperation, 'RecordProcess.CancelRun')
export class RecordProcessCancelRunServerOperation extends RecordProcessCancelRunOperation {
    protected async InternalExecute(input: ProcessRunControlInput, provider: IMetadataProvider, user: UserInfo): Promise<ProcessRunControlOutput> {
        return setCancellation(input.processRunID, true, provider, user);
    }
}

/** Clears a paused run's cancellation flag so it can be resumed by a subsequent run. */
@RegisterClass(BaseRemotableOperation, 'RecordProcess.ResumeRun')
export class RecordProcessResumeRunServerOperation extends RecordProcessResumeRunOperation {
    protected async InternalExecute(input: ProcessRunControlInput, provider: IMetadataProvider, user: UserInfo): Promise<ProcessRunControlOutput> {
        return setCancellation(input.processRunID, false, provider, user);
    }
}

/** Tree-shaking anchor — call from a server bootstrap to retain these operation registrations. */
export function LoadRecordProcessControlOperations(): void {
    // intentionally empty
}
