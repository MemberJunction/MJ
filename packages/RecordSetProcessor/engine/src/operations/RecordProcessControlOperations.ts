/**
 * @fileoverview Record Process control Remote Operations — RunNow (on-demand execution) plus the
 * Pause / Resume / Cancel control surface (the run's `CancellationRequested` handshake). These are
 * the facade's only on-demand/control path (no bespoke resolvers).
 * @module @memberjunction/record-set-processor
 */

import { RegisterClass, type FieldRuleSet } from '@memberjunction/global';
import {
    AuthorizationEvaluator,
    BaseRemotableOperation,
    IMetadataProvider,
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
const BULK_EDIT_QUICK_AUTH_NAME = 'Bulk Edit: Quick';
const BULK_EDIT_RULES_AUTH_NAME = 'Bulk Edit: Rules & Formulas';
const BULK_EDIT_AI_RULES_AUTH_NAME = 'Bulk Edit: AI Rules';

function hasNamedAuthorization(
    user: UserInfo,
    authName: string,
    provider: IMetadataProvider,
): boolean {
    const auths = provider.Authorizations;
    if (!Array.isArray(auths) || auths.length === 0) return false;
    const target = auths.find((a) => a.Name.toLowerCase() === authName.toLowerCase());
    if (!target || !target.IsActive) return false;
    return new AuthorizationEvaluator().UserCanExecuteWithAncestors(target, user, auths);
}

function requiredBulkEditAuthForFieldRulesConfig(configJson: string | null | undefined): string {
    if (!configJson) return BULK_EDIT_QUICK_AUTH_NAME;
    try {
        const parsed = JSON.parse(configJson) as { ruleSet?: FieldRuleSet; RuleSet?: FieldRuleSet; work?: { ruleSet?: FieldRuleSet; RuleSet?: FieldRuleSet } };
        const ruleSet = parsed.RuleSet ?? parsed.ruleSet ?? parsed.work?.RuleSet ?? parsed.work?.ruleSet;
        const rules = ruleSet?.Rules ?? [];
        let needsRulesAuth = false;
        for (const rule of rules) {
            if (rule.Source.Kind === 'prompt' || rule.Source.Kind === 'entityDocument') {
                return BULK_EDIT_AI_RULES_AUTH_NAME;
            }
            if (rule.Source.Kind !== 'static' || (rule.Condition && rule.Condition.trim().length > 0) || (rule.Transforms && rule.Transforms.length > 0)) {
                needsRulesAuth = true;
            }
        }
        return needsRulesAuth ? BULK_EDIT_RULES_AUTH_NAME : BULK_EDIT_QUICK_AUTH_NAME;
    } catch {
        return RUN_RECORD_PROCESSES_AUTH_NAME;
    }
}

/**
 * Server implementation of `RecordProcess.RunNow` — runs a Record Process on demand, honoring an optional
 * dry-run (compute-only preview) and runtime scope override (the rows a UI selected). Extends the
 * client-safe {@link RecordProcessRunNowOperation} base in `-base` (which carries the key + typed I/O) and
 * supplies the server body; registered last so it wins server-side dispatch. Marked `LongRunning` (the
 * handle is a `ProcessRunID`).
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
        if (hasNamedAuthorization(user, RUN_RECORD_PROCESSES_AUTH_NAME, provider)) {
            return true;
        }

        // Secondary scoped allowance: users with Bulk Edit capabilities may run FieldRules processes they can read.
        const rp = await provider.GetEntityObject<MJRecordProcessEntity>('MJ: Record Processes', user);
        const loaded = await rp.Load(input.recordProcessID);
        if (!loaded) return false;
        if (rp.WorkType !== 'FieldRules') return false;

        const requiredAuth = requiredBulkEditAuthForFieldRulesConfig(rp.Configuration);
        return hasNamedAuthorization(user, requiredAuth, provider);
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
