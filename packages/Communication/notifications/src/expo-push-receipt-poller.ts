import { LogError, LogStatus, RunView, type IMetadataProvider, type UserInfo } from '@memberjunction/core';
import type { MJUserPushDeviceEntity } from '@memberjunction/core-entities';
import { BaseSingleton, EscapeSQLString } from '@memberjunction/global';
import { UserCache } from '@memberjunction/generic-database-provider';

/** Minimum ticket age (15s) before querying Expo Receipts API so APNs/FCM feedback has settled. */
export const MIN_RECEIPT_POLL_AGE_MS = 15_000; // Expo recommends waiting ~15s+ before polling receipts
/** Maximum age (24h) before dropping an unacknowledged Expo ticket from memory. */
export const MAX_RECEIPT_TICKET_TTL_MS = 24 * 60 * 60 * 1000; // Expo retains push receipts for 24 hours
/** Upper bound on in-memory pending Expo push tickets to prevent unbounded memory growth. */
export const MAX_PENDING_RECEIPT_TICKETS = 5_000; // Bounded FIFO queue ceiling for pending receipt tickets
/** Default background poll interval (5 minutes) for checking pending Expo push receipts. */
export const DEFAULT_RECEIPT_POLL_INTERVAL_MS = 5 * 60 * 1000; // 5-minute periodic receipt sweep

/** Minimal Expo push receipt shape consumed by {@link ExpoPushReceiptPoller}. */
export interface PendingExpoPushReceipt {
    readonly status: 'ok' | 'error';
    readonly message?: string;
    readonly details?: Record<string, unknown>;
}

/** Result returned by a registered Expo receipt fetcher. */
export interface ExpoPushReceiptFetchResult {
    readonly Success: boolean;
    readonly Receipts: Record<string, PendingExpoPushReceipt>;
    readonly ErrorMessage?: string;
}

/** Pluggable fetcher wired by the host server (e.g. `GetExpoPushReceipts` from `@memberjunction/communication-expo-push`). */
export type ExpoPushReceiptFetcher = (
    ticketIds: readonly string[],
) => Promise<ExpoPushReceiptFetchResult>;

/** Tracked pending Expo push ticket awaiting async APNs/FCM receipt confirmation. */
export interface PendingExpoTicketEntry {
    readonly TicketId: string;
    readonly DeviceId: string;
    readonly UserId: string;
    readonly EnqueuedAtMs: number;
}

/** Summary returned by {@link ExpoPushReceiptPoller.PollPendingReceipts}. */
export interface ExpoPushReceiptPollSummary {
    readonly Polled: number;
    readonly Delivered: number;
    readonly Errors: number;
    readonly Deactivated: number;
    readonly Expired: number;
}

/**
 * Tracks Expo push ticket IDs issued by `NotificationEngine` and polls Expo's
 * `/push/getReceipts` API asynchronously so devices whose tokens failed downstream at
 * APNs/FCM (`DeviceNotRegistered`) are automatically deactivated (`IsActive = false`).
 */
export class ExpoPushReceiptPoller extends BaseSingleton<ExpoPushReceiptPoller> {
    private readonly pendingTickets = new Map<string, PendingExpoTicketEntry>();
    private receiptFetcher: ExpoPushReceiptFetcher | null = null;
    private pollTimer: ReturnType<typeof setInterval> | null = null;
    private pollInFlight = false;
    private providerOverride: IMetadataProvider | null = null;

    public constructor() {
        super();
    }

    public static get Instance(): ExpoPushReceiptPoller {
        return super.getInstance<ExpoPushReceiptPoller>();
    }

    /** Returns the number of currently queued Expo push tickets awaiting receipt confirmation. */
    public get PendingCount(): number {
        return this.pendingTickets.size;
    }

    /** Registers the host Expo receipt fetcher function (wired by `MJServer`). */
    public RegisterReceiptFetcher(fetcher: ExpoPushReceiptFetcher | null): void {
        this.receiptFetcher = fetcher;
    }

    /** Optional metadata provider override (primarily for tests or multi-provider servers). */
    public SetMetadataProvider(provider: IMetadataProvider | null): void {
        this.providerOverride = provider;
    }

    /**
     * Records an Expo push ticket ID paired with its `MJ: User Push Devices` row ID so
     * asynchronous APNs/FCM errors can deactivate the exact stale device.
     */
    public RecordTicket(ticketId: string, deviceId: string, userId: string, nowMs: number = Date.now()): void {
        const cleanTicket = ticketId.trim();
        const cleanDevice = deviceId.trim();
        const cleanUser = userId.trim();
        if (!cleanTicket || !cleanDevice || !cleanUser) {
            return;
        }
        if (this.pendingTickets.size >= MAX_PENDING_RECEIPT_TICKETS && !this.pendingTickets.has(cleanTicket)) {
            const oldestKey = this.pendingTickets.keys().next().value;
            if (oldestKey) {
                this.pendingTickets.delete(oldestKey);
            }
        }
        this.pendingTickets.set(cleanTicket, {
            TicketId: cleanTicket,
            DeviceId: cleanDevice,
            UserId: cleanUser,
            EnqueuedAtMs: nowMs,
        });
    }

    /** Starts an unref'd background interval polling pending Expo push receipts. */
    public StartPolling(intervalMs: number = DEFAULT_RECEIPT_POLL_INTERVAL_MS): void {
        this.StopPolling();
        const safeInterval = Math.max(MIN_RECEIPT_POLL_AGE_MS, Math.floor(intervalMs));
        this.pollTimer = setInterval(() => {
            void this.PollPendingReceipts().catch((error: unknown) => {
                const msg = error instanceof Error ? error.message : String(error);
                LogError(`[ExpoPushReceiptPoller] Unhandled error during periodic receipt poll: ${msg}`);
            });
        }, safeInterval);
        if (typeof this.pollTimer.unref === 'function') {
            this.pollTimer.unref();
        }
    }

    /** Stops the background polling interval cleanly. */
    public StopPolling(): void {
        if (this.pollTimer !== null) {
            clearInterval(this.pollTimer);
            this.pollTimer = null;
        }
    }

    /** Clears queued tickets, fetcher, and timer (for isolated unit tests). */
    public ResetForTests(): void {
        this.StopPolling();
        this.pendingTickets.clear();
        this.receiptFetcher = null;
        this.providerOverride = null;
        this.pollInFlight = false;
    }

    /**
     * Polls Expo's Push Receipts API for all eligible queued tickets (>= {@link MIN_RECEIPT_POLL_AGE_MS}
     * old), drops expired tickets (> 24h), and deactivates any device reporting `DeviceNotRegistered`.
     */
    public async PollPendingReceipts(
        contextUser?: UserInfo,
        options?: { readonly NowMs?: number; readonly Fetcher?: ExpoPushReceiptFetcher },
    ): Promise<ExpoPushReceiptPollSummary> {
        const empty: ExpoPushReceiptPollSummary = {
            Polled: 0,
            Delivered: 0,
            Errors: 0,
            Deactivated: 0,
            Expired: 0,
        };
        if (this.pollInFlight) {
            return empty;
        }
        const fetcher = options?.Fetcher ?? this.receiptFetcher;
        if (!fetcher || this.pendingTickets.size === 0) {
            return empty;
        }

        const nowMs = options?.NowMs ?? Date.now();
        let expired = 0;
        const eligible: PendingExpoTicketEntry[] = [];
        for (const [ticketId, entry] of Array.from(this.pendingTickets.entries())) {
            const ageMs = nowMs - entry.EnqueuedAtMs;
            if (ageMs > MAX_RECEIPT_TICKET_TTL_MS) {
                this.pendingTickets.delete(ticketId);
                expired += 1;
            } else if (ageMs >= MIN_RECEIPT_POLL_AGE_MS) {
                eligible.push(entry);
            }
        }

        if (eligible.length === 0) {
            return { ...empty, Expired: expired };
        }

        this.pollInFlight = true;
        try {
            let result: ExpoPushReceiptFetchResult;
            try {
                result = await fetcher(eligible.map((e) => e.TicketId));
            } catch (error: unknown) {
                const msg = error instanceof Error ? error.message : String(error);
                LogError(`[ExpoPushReceiptPoller] Receipt fetcher threw: ${msg}`);
                return { Polled: eligible.length, Delivered: 0, Errors: 0, Deactivated: 0, Expired: expired };
            }

            if (!result.Success) {
                LogError(
                    `[ExpoPushReceiptPoller] Receipt poll partially or fully failed: ${result.ErrorMessage ?? 'unknown error'}`,
                );
            }

            const receiptsMap = result.Receipts ?? {};
            let delivered = 0;
            let errors = 0;
            const devicesToDeactivate = new Map<string, string>();

            // Always process any partial receipts returned from earlier successful batches even if
            // a later batch failed; tickets missing from `receiptsMap` stay queued for retry.
            for (const entry of eligible) {
                const receipt = receiptsMap[entry.TicketId];
                if (!receipt) {
                    // Expo has not generated a receipt yet (or this batch failed); retain until TTL expires.
                    continue;
                }
                this.pendingTickets.delete(entry.TicketId);
                if (receipt.status === 'ok') {
                    delivered += 1;
                    continue;
                }
                errors += 1;
                const detailError =
                    typeof receipt.details?.error === 'string' ? receipt.details.error : '';
                const combinedMsg = `${receipt.message ?? 'Expo receipt error'}${detailError ? ` (${detailError})` : ''}`;
                if (
                    detailError.toLowerCase() === 'devicenotregistered' ||
                    combinedMsg.toLowerCase().includes('devicenotregistered')
                ) {
                    devicesToDeactivate.set(entry.DeviceId, combinedMsg);
                }
            }

            const deactivated =
                devicesToDeactivate.size > 0
                    ? await this.deactivateDevices(devicesToDeactivate, contextUser)
                    : 0;

            return {
                Polled: eligible.length,
                Delivered: delivered,
                Errors: errors,
                Deactivated: deactivated,
                Expired: expired,
            };
        } finally {
            this.pollInFlight = false;
        }
    }

    private async deactivateDevices(
        deviceErrors: Map<string, string>,
        explicitUser?: UserInfo,
    ): Promise<number> {
        const systemUser =
            explicitUser ??
            (typeof UserCache.Instance?.GetSystemUser === 'function'
                ? UserCache.Instance.GetSystemUser()
                : undefined);
        if (!systemUser) {
            return 0;
        }
        const ids = Array.from(deviceErrors.keys());
        const idList = ids.map((id) => `'${EscapeSQLString(id)}'`).join(',');
        try {
            const rv = this.providerOverride
                ? RunView.FromMetadataProvider(this.providerOverride)
                : new RunView();
            const res = await rv.RunView<MJUserPushDeviceEntity>(
                {
                    EntityName: 'MJ: User Push Devices',
                    ExtraFilter: `ID IN (${idList}) AND IsActive=1`,
                    ResultType: 'entity_object',
                },
                systemUser,
            );
            if (!res.Success || !res.Results || res.Results.length === 0) {
                return 0;
            }
            const now = new Date();
            let deactivatedCount = 0;
            for (const device of res.Results) {
                const reason = deviceErrors.get(device.ID) ?? 'DeviceNotRegistered (Expo receipt)';
                device.IsActive = false;
                device.LastError = reason;
                device.LastErrorAt = now;
                const saved = await device.Save();
                if (saved) {
                    deactivatedCount += 1;
                } else {
                    LogError(
                        `[ExpoPushReceiptPoller] Failed to deactivate device ${device.ID}: ` +
                            `${device.LatestResult?.CompleteMessage ?? 'unknown error'}`,
                    );
                }
            }
            if (deactivatedCount > 0) {
                LogStatus(
                    `[ExpoPushReceiptPoller] Deactivated ${deactivatedCount} push device(s) after async DeviceNotRegistered receipt.`,
                );
            }
            return deactivatedCount;
        } catch (error: unknown) {
            const message = error instanceof Error ? error.message : String(error);
            LogError(`[ExpoPushReceiptPoller] Failed to deactivate devices: ${message}`);
            return 0;
        }
    }
}
