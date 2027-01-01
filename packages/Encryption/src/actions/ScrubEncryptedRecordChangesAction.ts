import { ActionResultSimple, RunActionParams } from '@memberjunction/actions-base';
import { Metadata, WellKnownUserSource } from '@memberjunction/core';
import { RegisterClass } from '@memberjunction/global';
import { DEFAULT_SCRUB_BATCH_SIZE, RecordChangeEncryptionScrubber, type RecordChangeScrubResult } from '../RecordChangeEncryptionScrubber';

function describeResult(result: RecordChangeScrubResult): string {
    const failedIds = result.FailedRecordChangeIDs.length > 0
        ? ` Failed record change IDs: ${result.FailedRecordChangeIDs.join(', ')}.`
        : '';
    const counts = `Scanned ${result.RowsScanned} row(s), needing scrub: ${result.RowsNeedingScrub}, scrubbed: ${result.RowsScrubbed}, failed: ${result.RowsFailed} (DryRun=${result.DryRun}).`;
    return `${result.ErrorMessage ? `${result.ErrorMessage} ` : ''}${counts}${failedIds}`;
}

@RegisterClass(Object, 'Scrub Encrypted Record Changes')
export class ScrubEncryptedRecordChangesAction {
    public async Run(params: RunActionParams): Promise<ActionResultSimple> {
        const user = params.ContextUser;
        if (!user || (!user.IsOwner && !WellKnownUserSource.Instance.IsSystemUser(user))) {
            return {
                Success: false,
                ResultCode: 'PERMISSION_DENIED',
                Message: 'Only Owner or System users may scrub encrypted record change history.',
            };
        }

        const dryRunParam = params.Params.find((p) => p.Name.trim().toLowerCase() === 'dryrun')?.Value;
        const batchSizeParam = params.Params.find((p) => p.Name.trim().toLowerCase() === 'batchsize')?.Value;
        const entityNameParam = params.Params.find((p) => p.Name.trim().toLowerCase() === 'entityname')?.Value;

        const dryRun = dryRunParam === undefined || dryRunParam === null ? true : String(dryRunParam).toLowerCase() !== 'false';
        const batchSize = batchSizeParam != null ? Number(batchSizeParam) : DEFAULT_SCRUB_BATCH_SIZE;
        const entityName = typeof entityNameParam === 'string' && entityNameParam.trim().length > 0 ? entityNameParam.trim() : undefined;

        const scrubber = new RecordChangeEncryptionScrubber();
        const provider = Metadata.Provider; // global-provider-ok: action executes on server default provider
        const result = await scrubber.Scrub(provider, {
            DryRun: dryRun,
            BatchSize: Number.isFinite(batchSize) ? batchSize : DEFAULT_SCRUB_BATCH_SIZE,
            EntityName: entityName,
        });

        return {
            Success: result.Success,
            ResultCode: result.Success ? 'SUCCESS' : 'FAILED',
            Message: describeResult(result),
        };
    }
}
