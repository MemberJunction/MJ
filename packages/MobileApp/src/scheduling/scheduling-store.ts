/**
 * @fileoverview Reactive singleton store powering the Mobile Scheduling tab.
 *
 * Coordinates live unified availability (`Inbox.GetUnifiedAvailability`) and user-owned
 * booking links (`MJ: Scheduling Event Types`) with monotonic session/request guards and
 * clean user-switch reset (`Reset()`). Zero mock fixtures.
 */

import { useSyncExternalStore } from 'react';
import type { IMetadataProvider, UserInfo } from '@memberjunction/core';
import { BaseSingleton } from '@memberjunction/global';
import { FormatCalendarDateKey } from '@memberjunction/calendar-core';
import {
    LoadMobileSchedulingEventTypesFromMJ,
    LoadMobileUnifiedAvailabilityFromMJ,
    type MobileAvailabilityAccount,
    type MobileAvailabilityBusyBlock,
    type MobileAvailabilitySlot,
    type MobileSchedulingDurationMinutes,
    type MobileSchedulingEventTypeItem,
} from '@/data/services/mobile-scheduling';

export interface MobileSchedulingStoreSnapshot {
    readonly Available: boolean;
    readonly Loaded: boolean;
    readonly Loading: boolean;
    readonly Error: string | null;
    readonly DateIso: string;
    readonly TimeZone: string;
    readonly DurationMinutes: MobileSchedulingDurationMinutes;
    readonly Accounts: readonly MobileAvailabilityAccount[];
    readonly BusyBlocks: readonly MobileAvailabilityBusyBlock[];
    readonly RecommendedSlots: readonly MobileAvailabilitySlot[];
    readonly EventTypesAvailable: boolean;
    readonly EventTypes: readonly MobileSchedulingEventTypeItem[];
}

type StoreListener = () => void;

function buildInitialSnapshot(): MobileSchedulingStoreSnapshot {
    return {
        Available: false,
        Loaded: false,
        Loading: false,
        Error: null,
        DateIso: FormatCalendarDateKey(new Date()),
        TimeZone: 'UTC',
        DurationMinutes: 30,
        Accounts: [],
        BusyBlocks: [],
        RecommendedSlots: [],
        EventTypesAvailable: false,
        EventTypes: [],
    };
}

/** Process-wide reactive store managing real live Mobile Scheduling state. */
export class MobileSchedulingStore extends BaseSingleton<MobileSchedulingStore> {
    private snapshot: MobileSchedulingStoreSnapshot = buildInitialSnapshot();
    private readonly listeners = new Set<StoreListener>();
    private sessionGen = 0;
    private requestGen = 0;

    protected constructor() {
        super();
    }

    public static get Instance(): MobileSchedulingStore {
        return super.getInstance<MobileSchedulingStore>();
    }

    public GetSnapshot(): MobileSchedulingStoreSnapshot {
        return this.snapshot;
    }

    public Subscribe(listener: StoreListener): () => void {
        this.listeners.add(listener);
        return () => {
            this.listeners.delete(listener);
        };
    }

    /** Resets all scheduling state and invalidates in-flight requests (on sign-out / user switch). */
    public Reset(): void {
        this.sessionGen++;
        this.requestGen++;
        this.snapshot = buildInitialSnapshot();
        this.emit();
    }

    /** Injects a deterministic snapshot for unit tests. */
    public SetSnapshotForTesting(patch: Partial<MobileSchedulingStoreSnapshot>): void {
        this.snapshot = { ...this.snapshot, ...patch };
        this.emit();
    }

    /** Updates the target availability date (`YYYY-MM-DD`) and refreshes live slots. */
    public SetDateIso(dateIso: string): void {
        if (this.snapshot.DateIso === dateIso) return;
        this.snapshot = { ...this.snapshot, DateIso: dateIso };
        this.emit();
        void this.Refresh();
    }

    /** Updates the slot duration filter (`15 | 30 | 45 | 60` min) and refreshes live slots. */
    public SetDurationMinutes(duration: MobileSchedulingDurationMinutes): void {
        if (this.snapshot.DurationMinutes === duration) return;
        this.snapshot = { ...this.snapshot, DurationMinutes: duration };
        this.emit();
        void this.Refresh();
    }

    /** Fetches live unified availability and published booking links in parallel. */
    public async Refresh(provider?: IMetadataProvider, contextUser?: UserInfo): Promise<void> {
        const session = this.sessionGen;
        const reqGen = ++this.requestGen;
        this.snapshot = { ...this.snapshot, Loading: true, Error: null };
        this.emit();

        const [availRes, typesRes] = await Promise.all([
            LoadMobileUnifiedAvailabilityFromMJ(
                {
                    DateIso: this.snapshot.DateIso,
                    DurationMinutes: this.snapshot.DurationMinutes,
                    Perspective: 'Owner',
                },
                provider,
                contextUser,
            ),
            LoadMobileSchedulingEventTypesFromMJ(provider, contextUser),
        ]);

        if (session !== this.sessionGen || reqGen !== this.requestGen) {
            return;
        }

        const errorMessages = [availRes.Error, typesRes.Error].filter(
            (msg): msg is string => Boolean(msg && msg.trim()),
        );
        this.snapshot = {
            ...this.snapshot,
            Available: availRes.Available || typesRes.Available,
            Loaded: true,
            Loading: false,
            Error: errorMessages.length > 0 ? errorMessages.join(' ') : null,
            DateIso: availRes.DateIso || this.snapshot.DateIso,
            TimeZone: availRes.TimeZone || this.snapshot.TimeZone,
            Accounts: availRes.Accounts,
            BusyBlocks: availRes.BusyBlocks,
            RecommendedSlots: availRes.RecommendedSlots,
            EventTypesAvailable: typesRes.Available,
            EventTypes: typesRes.EventTypes,
        };
        this.emit();
    }

    private emit(): void {
        for (const listener of this.listeners) {
            listener();
        }
    }
}

const subscribeToScheduling = (listener: StoreListener): (() => void) =>
    MobileSchedulingStore.Instance.Subscribe(listener);
const getSchedulingSnapshot = (): MobileSchedulingStoreSnapshot =>
    MobileSchedulingStore.Instance.GetSnapshot();

/** React hook subscribing to {@link MobileSchedulingStore}. */
export function UseMobileSchedulingStore(): MobileSchedulingStoreSnapshot {
    return useSyncExternalStore(
        subscribeToScheduling,
        getSchedulingSnapshot,
        getSchedulingSnapshot,
    );
}
