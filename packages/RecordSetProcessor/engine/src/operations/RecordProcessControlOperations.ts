/**
 * @fileoverview Record Process control Remote Operations — RunNow (on-demand execution) plus the
 * Pause / Resume / Cancel control surface (the run's `CancellationRequested` handshake). These are
 * the facade's only on-demand/control path (no bespoke resolvers).
 * @module @memberjunction/record-set-processor
 */

import { RegisterClass, SafeJSONParse, type FieldRuleSet } from '@memberjunction/global';
import {
    BaseRemotableOperation,
    CheckBulkEditRuleSetAuthorization,
    HasBulkEditAuthorization,
    IMetadataProvider,
    IsScopeLimitedBulkEditPrincipal,
    IsValidFieldRuleShape,
    RemoteOpServerContext,
    UserInfo,
} from '@memberjunction/core';
import { MJProcessRunEntity, MJRecordProcessEntity } from '@memberjunction/core-entities';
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

/** Sets `CancellationRequested` on a run to the given value, returning the run's status. */
async function setCancellation(processRunID: string, value: boolean, provider: IMetadataProvider, user: UserInfo): Promise<ProcessRunControlOutput> {
    if (!processRunID) {
        throw new Error('processRunID is required');
    }
    const run = await provider.GetEntityObject<MJProcessRunEntity>('MJ: Process Runs', user);
    const loaded = await run.Load(processRunID);
    if (!loaded) {
        throw new Error(`Process Run '${processRunID}' not found`);
    }
    run.CancellationRequested = value;
    const saved = await run.Save();
    if (!saved) {
        throw new Error(`Failed updating Process Run '${processRunID}': ${run.LatestResult?.CompleteMessage ?? 'unknown error'}`);
    }
    return { status: run.Status };
}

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
