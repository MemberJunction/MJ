import { RegisterClass } from '@memberjunction/global';
import { BaseScheduledJob, ScheduledJobExecutionContext } from '../BaseScheduledJob';
import { ValidationResult } from '@memberjunction/core';
import { MJScheduledJobEntity } from '@memberjunction/core-entities';
import { NotificationContent, ScheduledJobConfiguration, ScheduledJobResult } from '@memberjunction/scheduling-base-types';
import {
    DEFAULT_NOTETAKER_RETENTION_BATCH_SIZE,
    RunNotetakerAudioRetentionSweep,
} from '@memberjunction/ai-agents';

export interface NotetakerAudioRetentionJobConfiguration extends ScheduledJobConfiguration {
    MaxSessionsPerRun?: number;
}

/**
 * Scheduled job driver enforcing `MJ: Notetaker Sessions` audio & ephemeral shard retention
 * (Master Plan §8). Ships Disabled/opt-in via `metadata/scheduled-jobs/`.
 */
@RegisterClass(BaseScheduledJob, 'NotetakerAudioRetentionJanitorDriver')
export class NotetakerAudioRetentionJanitorDriver extends BaseScheduledJob {
    public async Execute(context: ScheduledJobExecutionContext): Promise<ScheduledJobResult> {
        const config = this.readConfiguration(context.Schedule);
        try {
            const sweep = await RunNotetakerAudioRetentionSweep(context.ContextUser, {
                MaxSessionsPerRun: config.MaxSessionsPerRun ?? DEFAULT_NOTETAKER_RETENTION_BATCH_SIZE,
            });
            return {
                Success: sweep.Failures.length === 0,
                ErrorMessage: sweep.Failures.length > 0 ? sweep.Failures.join('; ') : undefined,
                Details: {
                    SessionsShardsPurged: sweep.SessionsShardsPurged,
                    TotalShardsDeleted: sweep.TotalShardsDeleted,
                    RetainedAudioFilesDeleted: sweep.RetainedAudioFilesDeleted,
                    Failures: sweep.Failures,
                },
            };
        } catch (err) {
            const msg = err instanceof Error ? err.message : String(err);
            return { Success: false, ErrorMessage: msg };
        }
    }

    public ValidateConfiguration(_schedule: MJScheduledJobEntity): ValidationResult {
        const result = new ValidationResult();
        result.Success = true;
        return result;
    }

    public FormatNotification(
        _context: ScheduledJobExecutionContext,
        result: ScheduledJobResult
    ): NotificationContent {
        const d = (result.Details ?? {}) as {
            SessionsShardsPurged?: number;
            TotalShardsDeleted?: number;
            RetainedAudioFilesDeleted?: number;
            Failures?: string[];
        };
        const failureCount = d.Failures?.length ?? 0;
        return {
            Subject: `Notetaker audio retention janitor: ${d.TotalShardsDeleted ?? 0} shards, ${d.RetainedAudioFilesDeleted ?? 0} audio files purged`,
            Body: failureCount
                ? `Completed with ${failureCount} failure(s): ${d.Failures?.join('; ')}`
                : `Purged ${d.TotalShardsDeleted ?? 0} ephemeral shard(s) across ${d.SessionsShardsPurged ?? 0} session(s) and deleted ${d.RetainedAudioFilesDeleted ?? 0} expired audio file(s).`,
            Priority: failureCount > 0 ? 'High' : 'Low',
        };
    }

    private readConfiguration(schedule: MJScheduledJobEntity): NotetakerAudioRetentionJobConfiguration {
        const raw = schedule?.Configuration;
        if (!raw || typeof raw !== 'string') return {};
        try {
            const parsed = JSON.parse(raw) as NotetakerAudioRetentionJobConfiguration;
            return parsed && typeof parsed === 'object' ? parsed : {};
        } catch {
            return {};
        }
    }
}
