import { BaseSingleton } from '@memberjunction/global';
import { PermissionDeniedError, RegisterForStartup } from '@memberjunction/core';
/**
 * @fileoverview `Build Record Digest` core Action and `RecordProcessorRegistry` registration
 * for `RecordProcess.WorkType = 'Record Digest'`.
 * @module @memberjunction/record-digests-engine
 */

import { BaseAction } from '@memberjunction/actions';
import type { ActionResultSimple, RunActionParams } from '@memberjunction/actions-base';
import { RegisterClass, SafeJSONParse } from '@memberjunction/global';
import {
    RecordProcessorRegistry,
    type IRecordProcessor,
    type RecordProcessorBuildContext,
    type RecordProcessorContext,
    type RecordRef,
    type RecordResult,
} from '@memberjunction/record-set-processor-base';
import { RecordDigestBuildError, RecordDigestEngine } from './RecordDigestEngine.js';

/** Core Action exposing `RecordDigestEngine.GetOrBuild` to agents, workflows, and schedules. */
@RegisterClass(BaseAction, 'Build Record Digest')
export class BuildRecordDigestAction extends BaseAction {
    protected override async InternalRunAction(params: RunActionParams): Promise<ActionResultSimple> {
        const getParam = (name: string): unknown =>
            params.Params.find((p) => p.Name.trim().toLowerCase() === name.toLowerCase())?.Value;

        const entityName = String(getParam('EntityName') ?? '').trim();
        const recordId = String(getParam('RecordID') ?? '').trim();
        const digestTypeKey = String(getParam('DigestTypeKey') ?? '').trim();
        const forceRefreshRaw = getParam('ForceRefresh');
        const maxAgeRaw = getParam('MaxAgeSeconds');

        if (!entityName || !recordId || !digestTypeKey) {
            return {
                Success: false,
                ResultCode: 'FAILED',
                Message: 'EntityName, RecordID, and DigestTypeKey are required.',
            };
        }

        try {
            const output = await RecordDigestEngine.Instance.GetOrBuild(
                {
                    EntityName: entityName,
                    RecordID: recordId,
                    DigestTypeKey: digestTypeKey,
                    ForceRefresh: forceRefreshRaw === true || String(forceRefreshRaw).toLowerCase() === 'true',
                    MaxAgeSeconds: maxAgeRaw != null && String(maxAgeRaw).trim() !== '' ? Number(maxAgeRaw) : undefined,
                },
                params.ContextUser,
            );
            params.Params.push(
                { Name: 'RecordDigestID', Value: output.RecordDigestID, Type: 'Output' },
                { Name: 'ArtifactVersionID', Value: output.ArtifactVersionID ?? '', Type: 'Output' },
                { Name: 'Status', Value: output.Status, Type: 'Output' },
                { Name: 'BuildSkippedReason', Value: output.BuildSkippedReason ?? '', Type: 'Output' },
            );
            return {
                Success: output.Status !== 'Failed',
                ResultCode: output.Status === 'Failed' ? 'FAILED' : 'SUCCESS',
                Message: output.BuildSkippedReason
                    ? `Record Digest ${output.Status} (v${output.VersionNumber}, skipped build: ${output.BuildSkippedReason})`
                    : `Record Digest ${output.Status} (v${output.VersionNumber})`,
            };
        } catch (error) {
            const msg = error instanceof Error ? error.message : String(error);
            return {
                Success: false,
                ResultCode: error instanceof PermissionDeniedError ? 'ACCESS_DENIED' : 'FAILED',
                Message: msg,
            };
        }
    }
}

/** `IRecordProcessor` adapter executing `RecordDigestEngine.GetOrBuild` for bulk Record Processes. */
export class RecordDigestRecordProcessor implements IRecordProcessor {
    private readonly digestTypeKey: string;
    private readonly forceRefresh: boolean;
    private readonly maxAgeSeconds?: number;

    public constructor(config: { DigestTypeKey: string; ForceRefresh?: boolean; MaxAgeSeconds?: number }) {
        this.digestTypeKey = config.DigestTypeKey;
        this.forceRefresh = config.ForceRefresh === true;
        this.maxAgeSeconds = config.MaxAgeSeconds;
    }

    public async ProcessRecord(record: RecordRef, context: RecordProcessorContext): Promise<RecordResult> {
        const entityInfo = context.Provider.EntityByID(record.EntityID);
        if (!entityInfo) {
            return { Status: 'Failed', ErrorMessage: `Entity '${record.EntityID}' not found` };
        }
        if (context.DryRun) {
            return {
                Status: 'Succeeded',
                ResultPayload: {
                    DryRun: true,
                    EntityName: entityInfo.Name,
                    RecordID: record.RecordID,
                    DigestTypeKey: this.digestTypeKey,
                    ActualCostUSD: 0,
                    Status: 'DryRun',
                },
            };
        }
        try {
            const output = await RecordDigestEngine.Instance.GetOrBuild(
                {
                    EntityName: entityInfo.Name,
                    RecordID: record.RecordID,
                    DigestTypeKey: this.digestTypeKey,
                    ForceRefresh: this.forceRefresh,
                    MaxAgeSeconds: this.maxAgeSeconds,
                    // H2: Durable item-level idempotency key deduplicates builds across worker lease retries!
                    IdempotencyKey: context.DeliveryID ?? record.DeliveryID,
                },
                context.ContextUser,
                context.Provider,
                (context.MaxCostUSD != null || context.Signal || context.ProcessRunID)
                    ? { MaxCostUSD: context.MaxCostUSD, Signal: context.Signal, ProcessRunID: context.ProcessRunID }
                    : undefined,
            );
            if (output.Status === 'Unchanged' || output.BuildSkippedReason) {
                return { Status: 'Skipped', ResultPayload: output };
            }
            // H25: Cancelled or non-publishing Failed digest MUST NOT report Succeeded!
            if (output.Status === 'Cancelled') {
                return { Status: 'Failed', ErrorMessage: 'Record Digest build was cancelled', ResultPayload: output };
            }
            if (output.Status === 'Failed') {
                return { Status: 'Failed', ErrorMessage: output.ErrorMessage ?? 'Digest failed', ResultPayload: output };
            }
            return { Status: 'Succeeded', ResultPayload: output };
        } catch (error) {
            // H21: Preserve owner-attributed ActualCostUSD (and $0 for coalesced joiners) even on exceptions!
            const actualCost = error instanceof RecordDigestBuildError ? error.ActualCostUSD : 0;
            return {
                Status: 'Failed',
                ErrorMessage: error instanceof Error ? error.message : String(error),
                ResultPayload: {
                    ActualCostUSD: actualCost,
                    Status: 'Failed',
                    RecordDigestID: error instanceof RecordDigestBuildError ? error.RecordDigestID : undefined,
                },
            };
        }
    }
}

/** Registers the `'Record Digest'` work type on `RecordProcessorRegistry` idempotently. */
export function RegisterRecordDigestWorkType(): void {
    RecordProcessorRegistry.Instance.Register('Record Digest', (ctx: RecordProcessorBuildContext) => {
        const cfg = ctx.Configuration ? SafeJSONParse<Record<string, unknown>>(ctx.Configuration) : null;
        const digestTypeKey = typeof cfg?.['DigestTypeKey'] === 'string' ? cfg['DigestTypeKey'] : '';
        if (!digestTypeKey) {
            throw new Error(`Record Process '${ctx.RecordProcessName}': WorkType='Record Digest' requires Configuration.DigestTypeKey`);
        }
        return new RecordDigestRecordProcessor({
            DigestTypeKey: digestTypeKey,
            ForceRefresh: cfg?.['ForceRefresh'] === true,
            MaxAgeSeconds: typeof cfg?.['MaxAgeSeconds'] === 'number' ? cfg['MaxAgeSeconds'] : undefined,
        });
    });
}

/** Auto-registers the 'Record Digest' RecordProcess WorkType on MJ server startup. */
@RegisterForStartup()
export class RecordDigestWorkTypeStartup extends BaseSingleton<RecordDigestWorkTypeStartup> {
    public static get Instance(): RecordDigestWorkTypeStartup {
        return super.getInstance<RecordDigestWorkTypeStartup>();
    }

    public async HandleStartup(): Promise<void> {
        RegisterRecordDigestWorkType();
    }
}
