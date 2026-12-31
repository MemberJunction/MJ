import { ActionResultSimple, RunActionParams } from '@memberjunction/actions-base';
import { Metadata, WellKnownUserSource } from '@memberjunction/core';
import { RegisterClass } from '@memberjunction/global';
import { RecordChangeEncryptionScrubber } from '../RecordChangeEncryptionScrubber';

const DEFAULT_BATCH_SIZE = 200; // Default keyset page size for ScrubEncryptedRecordChangesAction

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
        const batchSize = batchSizeParam != null ? Number(batchSizeParam) : DEFAULT_BATCH_SIZE;
        const entityName = typeof entityNameParam === 'string' && entityNameParam.trim().length > 0 ? entityNameParam.trim() : undefined;

        const scrubber = new RecordChangeEncryptionScrubber();
        const provider = Metadata.Provider; // global-provider-ok: action executes on server default provider
        const result = await scrubber.Scrub(provider, {
            DryRun: dryRun,
            BatchSize: Number.isFinite(batchSize) ? batchSize : DEFAULT_BATCH_SIZE,
            EntityName: entityName,
        });

        return {
            Success: result.Success,
            ResultCode: result.Success ? 'SUCCESS' : 'FAILED',
            Message: result.ErrorMessage ??
                `Scanned ${result.RowsScanned} row(s), needing scrub: ${result.RowsNeedingScrub}, scrubbed: ${result.RowsScrubbed}, failed: ${result.RowsFailed} (DryRun=${result.DryRun}).`,
        };
    }
}
