/**
 * @fileoverview Cross-process pub/sub channel for scheduled job mutations.
 * @module @memberjunction/scheduling-engine
 */

import { ILocalStorageProvider, LogWarning } from '@memberjunction/core';
import { MJGlobal, UUIDsEqual } from '@memberjunction/global';

/**
 * Logical pub/sub channel on the shared cache provider (Redis) carrying notifications whenever
 * any process saves or deletes an `MJ: Scheduled Jobs` record.
 */
export const SCHEDULED_JOBS_CHANGED_CHANNEL = 'mj-scheduled-jobs-changed';

/**
 * Maximum time (ms) a save/delete waits for Redis to acknowledge publishing a scheduled-job
 * change notification. Bounded so a slow or degraded Redis connection never stalls entity writes.
 */
export const SCHEDULED_JOB_PUBLISH_TIMEOUT_MS = 2_000;

/**
 * Wire payload published on {@link SCHEDULED_JOBS_CHANGED_CHANNEL}.
 */
export interface ScheduledJobChangeMessage {
    /** `MJGlobal.Instance.ProcessUUID` of the publisher so it ignores its own echo. */
    Source: string;
    /** Mutation type that triggered the notification. */
    Action: 'save' | 'delete';
    /** Optional ID of the affected scheduled job. */
    JobID?: string;
}

/**
 * Parsed peer notification from {@link SCHEDULED_JOBS_CHANGED_CHANNEL}.
 */
export interface ParsedScheduledJobChange {
    Action: 'save' | 'delete';
    JobID?: string;
}

/**
 * Serializes a scheduled-job change notification for {@link SCHEDULED_JOBS_CHANGED_CHANNEL}.
 */
export function FormatScheduledJobChangeMessage(
    processUUID: string,
    action: 'save' | 'delete',
    jobId?: string
): string {
    const message: ScheduledJobChangeMessage = {
        Source: processUUID,
        Action: action,
        ...(jobId ? { JobID: jobId } : {}),
    };
    return JSON.stringify(message);
}

/**
 * Parses a raw message from {@link SCHEDULED_JOBS_CHANGED_CHANNEL}.
 * Returns `'own'` when the message originated from `ownProcessUUID`. Malformed payloads fall back
 * to `{ Action: 'save' }` so an unrecognized notification still triggers a safe reload.
 */
export function ParseScheduledJobChangeMessage(
    raw: string,
    ownProcessUUID: string
): ParsedScheduledJobChange | 'own' {
    let parsed: Partial<ScheduledJobChangeMessage> | null;
    try {
        parsed = JSON.parse(raw) as Partial<ScheduledJobChangeMessage> | null;
    } catch {
        return { Action: 'save' };
    }
    if (!parsed || typeof parsed !== 'object') {
        return { Action: 'save' };
    }
    if (typeof parsed.Source === 'string' && parsed.Source.length > 0 && UUIDsEqual(parsed.Source, ownProcessUUID)) {
        return 'own';
    }
    const action: 'save' | 'delete' = parsed.Action === 'delete' ? 'delete' : 'save';
    return typeof parsed.JobID === 'string' && parsed.JobID.length > 0
        ? { Action: action, JobID: parsed.JobID }
        : { Action: action };
}

/**
 * Publishes a scheduled-job change notification onto {@link SCHEDULED_JOBS_CHANGED_CHANNEL}
 * when `storage` is a shared pub/sub provider (such as Redis or TwoTierCacheStorageProvider).
 * Best-effort and bounded by `timeoutMs`; never throws so cache/pub-sub outages cannot fail writes.
 */
export async function PublishScheduledJobChange(
    storage: ILocalStorageProvider | null | undefined,
    action: 'save' | 'delete',
    jobId?: string,
    timeoutMs: number = SCHEDULED_JOB_PUBLISH_TIMEOUT_MS
): Promise<boolean> {
    if (
        !storage?.SharedAcrossProcesses ||
        storage.IsPubSubEnabled !== true ||
        typeof storage.PublishMessageAndWait !== 'function'
    ) {
        return false;
    }

    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
        const payload = FormatScheduledJobChangeMessage(MJGlobal.Instance.ProcessUUID, action, jobId);
        const timeout = new Promise<never>((_resolve, reject) => {
            timer = setTimeout(() => reject(new Error(`timed out after ${timeoutMs} ms`)), timeoutMs);
        });
        await Promise.race([
            storage.PublishMessageAndWait(SCHEDULED_JOBS_CHANGED_CHANNEL, payload),
            timeout,
        ]);
        return true;
    } catch (error) {
        LogWarning(
            `ScheduledJobs: could not publish cross-process ${action} notification ` +
            `(${error instanceof Error ? error.message : String(error)}); scheduler peers will reconcile on their fallback interval`,
            'Cache'
        );
        return false;
    } finally {
        clearTimeout(timer);
    }
}
