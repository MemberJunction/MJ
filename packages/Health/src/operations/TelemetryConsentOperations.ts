import { RegisterClass } from '@memberjunction/global';
import { BaseRemotableOperation, RemoteOperationError, RunView, type IMetadataProvider, type RemoteOpServerContext, type UserInfo } from '@memberjunction/core';
import {
    TelemetryGetConsentOperation,
    TelemetrySetConsentOperation,
    type MJTelemetryOutboundQueueEntity,
    type TelemetryConsentOutput,
    type TelemetryGetConsentInput,
    type TelemetrySetConsentInput,
} from '@memberjunction/core-entities';
import { TelemetryConsentStore, type TelemetryConsentState } from '../telemetry/TelemetryConsentStore';
import { TelemetrySchedulerRunning } from '../telemetry/TelemetrySchedulerStatus';
import { ResolveTelemetrySystemUser } from '../telemetry/TelemetrySystemUser';
import { AuthorizeTelemetryConsent } from './telemetry-auth';

const QUEUE_ENTITY = 'MJ: Telemetry Outbound Queues';

interface QueueSummary {
    PendingCount: number;
    DeadLetterCount: number;
    LastDeliveredAt: string | null;
}

/** Counts pending and dead-letter queue items and finds the latest delivery, in one RunViews call. */
async function loadQueueSummary(user: UserInfo, provider: IMetadataProvider): Promise<QueueSummary> {
    const rv = RunView.FromMetadataProvider(provider);
    const [pending, deadLetter, delivered] = await rv.RunViews<Pick<MJTelemetryOutboundQueueEntity, 'ID' | 'DeliveredAt'>>([
        { EntityName: QUEUE_ENTITY, Fields: ['ID'], ExtraFilter: `Status = 'Pending'`, ResultType: 'simple', BypassCache: true },
        { EntityName: QUEUE_ENTITY, Fields: ['ID'], ExtraFilter: `Status = 'DeadLetter'`, ResultType: 'simple', BypassCache: true },
        { EntityName: QUEUE_ENTITY, Fields: ['DeliveredAt'], ExtraFilter: 'DeliveredAt IS NOT NULL', OrderBy: 'DeliveredAt DESC', MaxRows: 1, ResultType: 'simple', BypassCache: true },
    ], user);
    for (const result of [pending, deadLetter, delivered]) {
        if (!result?.Success) throw new Error(`Could not load the telemetry queue: ${result?.ErrorMessage ?? 'unknown error'}`);
    }
    const lastDelivered = delivered.Results[0]?.DeliveredAt;
    return {
        PendingCount: pending.Results.length,
        DeadLetterCount: deadLetter.Results.length,
        LastDeliveredAt: lastDelivered ? new Date(lastDelivered).toISOString() : null,
    };
}

/** Maps the consent state to the operation output and adds the scheduler status and queue counts. */
async function buildConsentOutput(state: TelemetryConsentState, user: UserInfo, provider: IMetadataProvider): Promise<TelemetryConsentOutput> {
    const queue = await loadQueueSummary(user, provider);
    return {
        ConsentTier: state.ConsentTier,
        InstallID: state.InstallID,
        EndpointURL: state.EndpointURL,
        ManagedByEnvironment: state.ManagedByEnvironment,
        KeyRegistered: state.KeyRegistered,
        ConsentChangedAt: state.ConsentChangedAt ? state.ConsentChangedAt.toISOString() : null,
        SchedulerRunning: TelemetrySchedulerRunning(),
        ...queue,
    };
}

/** Reads the telemetry consent of this install. After the caller is authorized, reads as the system user. */
@RegisterClass(BaseRemotableOperation, 'Telemetry.GetConsent')
export class TelemetryGetConsentServerOperation extends TelemetryGetConsentOperation {
    protected override async Authorize(_input: TelemetryGetConsentInput, user: UserInfo, context?: RemoteOpServerContext): Promise<boolean> {
        return AuthorizeTelemetryConsent(user, context?.provider);
    }

    protected override async InternalExecute(_input: TelemetryGetConsentInput, provider: IMetadataProvider): Promise<TelemetryConsentOutput> {
        const systemUser = await ResolveTelemetrySystemUser(provider);
        return buildConsentOutput(await TelemetryConsentStore.Instance.GetState(systemUser, provider), systemUser, provider);
    }
}

/**
 * Sets the telemetry consent tier of this install. After the caller is authorized, saves as the
 * system user and records the caller as the one who changed the tier.
 */
@RegisterClass(BaseRemotableOperation, 'Telemetry.SetConsent')
export class TelemetrySetConsentServerOperation extends TelemetrySetConsentOperation {
    protected override async Authorize(_input: TelemetrySetConsentInput, user: UserInfo, context?: RemoteOpServerContext): Promise<boolean> {
        return AuthorizeTelemetryConsent(user, context?.provider);
    }

    protected override async InternalExecute(input: TelemetrySetConsentInput, provider: IMetadataProvider, user: UserInfo): Promise<TelemetryConsentOutput> {
        const systemUser = await ResolveTelemetrySystemUser(provider);
        let state: TelemetryConsentState;
        try {
            state = await TelemetryConsentStore.Instance.SetConsentTier(input.ConsentTier, user, systemUser, provider);
        } catch (err) {
            throw new RemoteOperationError('CONSENT_NOT_SAVED', err instanceof Error ? err.message : String(err));
        }
        return buildConsentOutput(state, systemUser, provider);
    }
}
