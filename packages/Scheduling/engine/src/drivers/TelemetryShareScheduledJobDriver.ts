/**
 * @fileoverview Driver for the hourly telemetry send job
 * @module @memberjunction/scheduling-engine
 */

import { RegisterClass } from '@memberjunction/global';
import { ValidationResult } from '@memberjunction/core';
import type { MJScheduledJobEntity } from '@memberjunction/core-entities';
import { BaseTelemetrySchedulerStatus, DatabaseTelemetrySendPorts, RunTelemetrySend } from '@memberjunction/health';
import { NotificationContent, ScheduledJobResult } from '@memberjunction/scheduling-base-types';
import { BaseScheduledJob, ScheduledJobExecutionContext } from '../BaseScheduledJob';
import { SchedulingEngine } from '../ScheduledJobEngine';

/**
 * Builds the shared telemetry package for the last full hour, queues it, and delivers queued packages.
 * Does nothing while the consent tier is Off. Takes no configuration.
 *
 * Execution result details: `{ Skipped, Queued, Delivered, Failed }`.
 */
@RegisterClass(BaseScheduledJob, 'TelemetryShareScheduledJobDriver')
export class TelemetryShareScheduledJobDriver extends BaseScheduledJob {
    public async Execute(context: ScheduledJobExecutionContext): Promise<ScheduledJobResult> {
        try {
            const summary = await RunTelemetrySend(new DatabaseTelemetrySendPorts(context.ContextUser, context.Provider), new Date());
            this.log(`Telemetry send: skipped ${summary.Skipped}, queued ${summary.Queued}, delivered ${summary.Delivered}, failed ${summary.Failed}`);
            return {
                Success: true,
                Details: { Skipped: summary.Skipped, Queued: summary.Queued, Delivered: summary.Delivered, Failed: summary.Failed },
            };
        } catch (error) {
            const message = error instanceof Error ? error.message : String(error);
            this.logError(`Telemetry send failed: ${message}`, error);
            return { Success: false, ErrorMessage: `Telemetry send failed: ${message}` };
        }
    }

    public ValidateConfiguration(_schedule: MJScheduledJobEntity): ValidationResult {
        const result = new ValidationResult();
        result.Success = true;
        return result;
    }

    public FormatNotification(context: ScheduledJobExecutionContext, result: ScheduledJobResult): NotificationContent {
        const details = result.Details ?? {};
        const body = result.Success
            ? `Skipped: ${details.Skipped}\nQueued: ${details.Queued}\nDelivered: ${details.Delivered}\nFailed: ${details.Failed}`
            : `Error: ${result.ErrorMessage ?? 'unknown error'}`;
        return {
            Subject: 'Telemetry send',
            Body: body,
            Priority: 'Low',
            Metadata: { ScheduleID: context.Schedule.ID, RunID: context.Run.ID },
        };
    }
}

/** Tells the telemetry share layer whether this server polls for scheduled jobs. The only registration, so it has no key. */
@RegisterClass(BaseTelemetrySchedulerStatus, null, 0, true)
export class ScheduledJobEngineTelemetryStatus extends BaseTelemetrySchedulerStatus {
    public IsRunning(): boolean {
        return SchedulingEngine.Instance.IsPolling;
    }
}
